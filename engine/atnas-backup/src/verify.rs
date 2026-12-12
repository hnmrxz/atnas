//! Backup verification — a restore drill that proves a backup can be read
//! back, not merely that the job that wrote it exited 0.
//!
//! # What a backup is here
//!
//! A profile's target is a rustic (restic-compatible) repository. `backup.run`
//! archives the profile's sources into it and records the resulting snapshot id
//! on the run. A snapshot is a content-addressed tree of nodes; every regular
//! file's content is a list of encrypted, compressed data blobs. Reading a blob
//! back authenticates (AES-256 + Poly1305), decrypts and decompresses it, so
//! "the repository returned these bytes" is a stronger statement than "the file
//! exists".
//!
//! # What verification therefore is
//!
//! A bounded **restore drill**: pick one snapshot, restore a deterministic
//! sample of its regular files into a private state directory
//! (`/var/lib/atnas/backup-verify`, never a share), compare every restored file
//! with the source file *when the source is provably unchanged*, then delete
//! the restored copy. Nothing is written to the source, and the restore is
//! removed even when a mismatch is found.
//!
//! The honesty rules, which the report encodes and the state reflects:
//!
//! * **verified** — every regular file the snapshot records was restored from
//!   the repository and its restored byte length equalled the snapshot's
//!   recorded size, nothing was cut short by a bound, and every file that could
//!   still be compared with an unchanged source was byte-identical. The report
//!   still says how many were compared: a backup of files deleted since the run
//!   is restored and size-checked but not content-compared, and the state does
//!   not hide that.
//! * **sampled-verified** — the same checks passed, but a bound (file count,
//!   byte budget, wall clock) or the node-enumeration cap limited coverage, or
//!   a file was too large to restore within the read budget. The report carries
//!   the counts and the bound that stopped the drill.
//! * **unverifiable** — nothing could be read back (no snapshot, no regular
//!   files, every restore failed, or the last run failed and recorded no
//!   snapshot). No claim is made.
//! * **failed** — at least one file could not be restored, restored with the
//!   wrong length, or differed byte-for-byte from its unchanged source. This is
//!   the output the feature exists for; it is reported as a failed job and
//!   persisted on the run so the UI cannot show it as success.
//!
//! A source that no longer exists, or whose size/mtime moved after the backup,
//! is *skipped* and counted (`source_missing` / `source_changed`), never failed:
//! the backup legitimately holds the old version.

use std::fmt::Write as _;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use rustic_core::LsOptions;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tracing::warn;

use crate::{BackupError, BackupProfile, BackupRunResult, ResolvedTargetSecrets, creds, make_repo};

/// Root of the private state directory verification restores into. Outside
/// `/fs`, so a drill can never surface in a share, and never near user data.
pub const VERIFY_ROOT: &str = "/var/lib/atnas/backup-verify";

/// Files one drill may restore by default.
pub const DEFAULT_MAX_FILES: usize = 32;
/// Bytes one drill may restore by default (64 MiB).
pub const DEFAULT_MAX_BYTES: u64 = 64 * 1024 * 1024;
/// Wall clock one drill may take by default, in seconds.
pub const DEFAULT_MAX_SECONDS: u64 = 120;
/// A single restored file larger than this is skipped, so one huge file cannot
/// consume the whole read budget.
pub const DEFAULT_MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
/// Snapshot nodes (files and directories) one drill may enumerate.
pub const DEFAULT_MAX_NODES: usize = 30_000;

/// The bounds a drill actually ran under, echoed into the report so a client
/// can see exactly how much was covered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct VerificationBounds {
    pub max_files: usize,
    pub max_bytes: u64,
    pub max_seconds: u64,
    pub max_file_bytes: u64,
    pub max_nodes: usize,
}

impl Default for VerificationBounds {
    fn default() -> Self {
        Self {
            max_files: DEFAULT_MAX_FILES,
            max_bytes: DEFAULT_MAX_BYTES,
            max_seconds: DEFAULT_MAX_SECONDS,
            max_file_bytes: DEFAULT_MAX_FILE_BYTES,
            max_nodes: DEFAULT_MAX_NODES,
        }
    }
}

/// The verdict. `failed` is a data-integrity failure, not an operational one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum VerificationState {
    /// Every file in the snapshot was restored and checked; nothing was cut
    /// short by a bound.
    Verified,
    /// A bound limited coverage; everything actually checked passed.
    SampledVerified,
    /// A mismatch or an unreadable file: the backup did not restore intact.
    Failed,
    /// Nothing could be read back, so nothing is claimed.
    Unverifiable,
}

impl VerificationState {
    pub fn label(self) -> &'static str {
        match self {
            Self::Verified => "verified",
            Self::SampledVerified => "sampled_verified",
            Self::Failed => "failed",
            Self::Unverifiable => "unverifiable",
        }
    }
}

/// Compact record persisted on the run (`BackupRunResult::verification`), so the
/// Backups page can say "last verified …" without replaying the job.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct BackupVerificationRecord {
    pub verified_at: String,
    pub state: VerificationState,
    /// True when the result covers a sample rather than every file.
    pub sample: bool,
    pub snapshot_id: Option<String>,
    pub files_in_snapshot: usize,
    pub files_sampled: usize,
    pub files_compared: usize,
    pub files_matched: usize,
    pub files_mismatched: usize,
    pub bytes_verified: u64,
    /// One sentence: what was checked, what was skipped, and whether it was a
    /// sample.
    pub summary: String,
}

/// What happened to one sampled file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FileOutcome {
    /// Restored, size matched, and byte-identical to the unchanged source.
    Matched,
    /// Restored, but differs from the unchanged source.
    Mismatch,
    /// Restored and size-checked; the source is gone, so content was not compared.
    SourceMissing,
    /// Restored and size-checked; the source changed since the backup.
    SourceChanged,
    /// Restored and size-checked; no source path could be mapped for it.
    Unmapped,
    /// The repository could not return this file.
    RestoreError,
}

/// One row of the report.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct VerificationDetail {
    /// Path inside the snapshot, as the repository records it.
    pub path: String,
    pub outcome: FileOutcome,
    /// Size the snapshot recorded.
    pub expected_size: u64,
    /// Bytes actually restored, when a restore was attempted.
    pub restored_size: Option<u64>,
    /// Human-readable explanation for non-matched rows.
    pub note: String,
}

/// The full report returned by `backup.verify.status` and stored in the job.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct BackupVerification {
    pub state: VerificationState,
    pub verified_at: String,
    /// One sentence: what was checked, what was skipped, and whether this is a
    /// sample.
    pub summary: String,
    pub snapshot_id: Option<String>,
    /// The newest snapshot was chosen because no specific one was requested.
    #[serde(default)]
    pub defaulted_snapshot: bool,
    /// True when coverage was limited (bounds, enumeration cap, or skips).
    pub sample: bool,
    /// The bound that stopped the drill: `""`, `files`, `bytes`, `time` or
    /// `nodes`.
    pub stopped: String,
    pub bounds: VerificationBounds,
    pub files_in_snapshot: usize,
    pub files_sampled: usize,
    pub files_restored: usize,
    pub files_compared: usize,
    pub files_matched: usize,
    pub files_mismatched: usize,
    pub files_source_missing: usize,
    pub files_source_changed: usize,
    pub files_unmapped: usize,
    pub files_skipped_large: usize,
    pub files_unreadable: usize,
    pub bytes_restored: u64,
    pub bytes_verified: u64,
    pub entries_enumerated: usize,
    pub enumeration_truncated: bool,
    pub duration_ms: u64,
    pub details: Vec<VerificationDetail>,
}

impl BackupVerification {
    /// The subset that is persisted on the run.
    pub fn record(&self) -> BackupVerificationRecord {
        BackupVerificationRecord {
            verified_at: self.verified_at.clone(),
            state: self.state,
            sample: self.sample,
            snapshot_id: self.snapshot_id.clone(),
            files_in_snapshot: self.files_in_snapshot,
            files_sampled: self.files_sampled,
            files_compared: self.files_compared,
            files_matched: self.files_matched,
            files_mismatched: self.files_mismatched,
            bytes_verified: self.bytes_verified,
            summary: self.summary.clone(),
        }
    }
}

/// Counts accumulated by the drill.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct VerificationCounts {
    pub(crate) files_in_snapshot: usize,
    pub(crate) files_sampled: usize,
    pub(crate) files_restored: usize,
    pub(crate) files_compared: usize,
    pub(crate) files_matched: usize,
    pub(crate) files_mismatched: usize,
    pub(crate) files_source_missing: usize,
    pub(crate) files_source_changed: usize,
    pub(crate) files_unmapped: usize,
    pub(crate) files_skipped_large: usize,
    pub(crate) files_unreadable: usize,
    pub(crate) bytes_restored: u64,
    pub(crate) bytes_verified: u64,
}

/// The scope a request can honestly cover, decided from the run record and the
/// snapshot's size before anything is restored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScopePlan {
    /// Everything fits the bounds.
    Full,
    /// A bound will limit coverage; the value names the binding bound.
    Sampled(&'static str),
    /// There is nothing to verify, with the reason the report carries.
    Unverifiable(String),
}

/// Pure decision: given the profile's last run and the selected snapshot's
/// size, can verification cover the whole snapshot, only a sample, or nothing?
pub fn plan_scope(
    run: Option<&BackupRunResult>,
    files_in_snapshot: usize,
    bytes_in_snapshot: u64,
    bounds: &VerificationBounds,
) -> ScopePlan {
    if let Some(run) = run
        && !run.success
        && run.snapshot_id.is_none()
    {
        return ScopePlan::Unverifiable(
            "the last backup run failed and recorded no snapshot to verify".to_string(),
        );
    }
    if files_in_snapshot == 0 {
        return ScopePlan::Unverifiable(
            "the selected snapshot records no regular files to restore".to_string(),
        );
    }
    if files_in_snapshot > bounds.max_files {
        return ScopePlan::Sampled("files");
    }
    if bytes_in_snapshot > bounds.max_bytes {
        return ScopePlan::Sampled("bytes");
    }
    ScopePlan::Full
}

/// One regular file the snapshot records, and where it came from on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Candidate {
    /// Path relative to the snapshot root, as `repo.ls` reports it.
    pub(crate) path: String,
    /// Absolute source path when the node maps under one of the profile's
    /// sources; `None` means the file is restored and size-checked but cannot
    /// be content-compared.
    pub(crate) source_path: Option<PathBuf>,
    pub(crate) size: u64,
    pub(crate) mtime_secs: Option<i64>,
}

/// The deterministic subset one drill covers.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Sample {
    /// Indices into the candidate slice, in path order.
    pub(crate) indices: Vec<usize>,
    pub(crate) bytes: u64,
    pub(crate) skipped_large: usize,
    /// First bound that prevented full coverage: `""`, `files` or `bytes`.
    pub(crate) stopped: &'static str,
}

/// Pure, deterministic selection: candidates are ordered by path, then filled
/// until the file or byte budget would be exceeded. A file that does not fit
/// the remaining budget (or the per-file cap) is skipped and counted, and the
/// next smaller file may still be selected — the result depends only on the
/// candidate set and the bounds.
pub(crate) fn select_sample(candidates: &[Candidate], bounds: &VerificationBounds) -> Sample {
    let mut order: Vec<usize> = (0..candidates.len()).collect();
    order.sort_by(|left, right| candidates[*left].path.cmp(&candidates[*right].path));

    let mut sample = Sample::default();
    for index in order {
        if sample.indices.len() >= bounds.max_files {
            sample.stopped = "files";
            break;
        }
        let candidate = &candidates[index];
        if candidate.size > bounds.max_file_bytes
            || candidate.size > bounds.max_bytes.saturating_sub(sample.bytes)
        {
            sample.skipped_large += 1;
            if sample.stopped.is_empty() {
                sample.stopped = "bytes";
            }
            continue;
        }
        sample.bytes += candidate.size;
        sample.indices.push(index);
    }
    if !sample.indices.is_empty() && sample.stopped.is_empty() && sample.skipped_large > 0 {
        sample.stopped = "bytes";
    }
    sample
}

/// Pure decision from the counts the drill produced.
///
/// `failed` wins over everything: a mismatch is never downgraded to "sampled".
pub(crate) fn decide_state(
    counts: &VerificationCounts,
    enumeration_truncated: bool,
) -> VerificationState {
    if counts.files_mismatched > 0 || counts.files_unreadable > 0 {
        return VerificationState::Failed;
    }
    if counts.files_restored == 0 {
        return VerificationState::Unverifiable;
    }
    if !enumeration_truncated
        && counts.files_in_snapshot > 0
        && counts.files_restored == counts.files_in_snapshot
        && counts.files_sampled == counts.files_in_snapshot
    {
        return VerificationState::Verified;
    }
    VerificationState::SampledVerified
}

/// Shared progress handle for a running drill, mirroring `restore.rs`'s
/// `RestoreProgress`: the sync worker updates it, the async wrapper polls it
/// and writes the job's `progress_fraction` / `progress` text.
#[derive(Debug, Clone, Default)]
pub struct VerifyProgress {
    inner: Arc<VerifyProgressInner>,
}

#[derive(Debug, Default)]
struct VerifyProgressInner {
    done: AtomicU64,
    total: AtomicU64,
    bytes: AtomicU64,
    current: Mutex<String>,
}

impl VerifyProgress {
    pub fn new() -> Self {
        Self::default()
    }

    /// Publish how many files the drill intends to restore.
    pub fn set_total(&self, total: u64) {
        self.inner.total.store(total, Ordering::Relaxed);
    }

    /// Name the file currently being restored.
    pub fn start_file(&self, path: &str) {
        if let Ok(mut current) = self.inner.current.lock() {
            current.clear();
            current.push_str(path);
        }
    }

    /// Record one finished file.
    pub fn finish_file(&self, bytes: u64) {
        self.inner.done.fetch_add(1, Ordering::Relaxed);
        self.inner.bytes.fetch_add(bytes, Ordering::Relaxed);
    }

    /// Fraction of the planned files that have been processed, in `[0, 1]`.
    pub fn fraction(&self) -> f64 {
        let total = self.inner.total.load(Ordering::Relaxed);
        if total == 0 {
            return 0.0;
        }
        (self.inner.done.load(Ordering::Relaxed) as f64 / total as f64).clamp(0.0, 1.0)
    }

    /// One-line, engineer-facing progress string (`12/32 files · <path>`).
    pub fn describe(&self) -> String {
        let done = self.inner.done.load(Ordering::Relaxed);
        let total = self.inner.total.load(Ordering::Relaxed);
        let bytes = self.inner.bytes.load(Ordering::Relaxed);
        let current = self
            .inner
            .current
            .lock()
            .map(|current| current.clone())
            .unwrap_or_default();
        let mut text = format!("{done}/{total} files, {bytes} bytes restored");
        if !current.is_empty() {
            let _ = write!(text, " — {current}");
        }
        text
    }
}

/// What one drill observed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct DrillOutcome {
    pub(crate) counts: VerificationCounts,
    pub(crate) details: Vec<VerificationDetail>,
    /// `""` or `time`: added to the sample's own stop reason.
    pub(crate) stopped: &'static str,
}

/// Removes the temporary restore directory on every exit path, including a
/// mismatch or a panic unwinding through the drill.
struct CleanupDir(PathBuf);

impl Drop for CleanupDir {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_dir_all(&self.0)
            && error.kind() != std::io::ErrorKind::NotFound
        {
            warn!(
                "backup verification: could not remove temporary restore {}: {error}",
                self.0.display()
            );
        }
    }
}

/// Run the restore-and-compare loop. `restore` writes one snapshot file's
/// bytes to the given path and returns the number of bytes written; production
/// reads it from the repository, tests copy from a directory standing in for a
/// restored copy.
pub(crate) fn run_drill<F>(
    candidates: &[Candidate],
    sample: &Sample,
    bounds: &VerificationBounds,
    workdir: &Path,
    started: Instant,
    progress: &VerifyProgress,
    restore: F,
) -> Result<DrillOutcome, String>
where
    F: Fn(usize, &Candidate, &Path) -> Result<u64, String>,
{
    std::fs::create_dir_all(workdir).map_err(|error| {
        format!(
            "could not create verification state directory {}: {error}",
            workdir.display()
        )
    })?;
    set_private_permissions(workdir);
    let _cleanup = CleanupDir(workdir.to_path_buf());

    progress.set_total(sample.indices.len() as u64);
    let mut outcome = DrillOutcome::default();
    outcome.counts.files_in_snapshot = candidates.len();
    outcome.counts.files_sampled = sample.indices.len();
    outcome.counts.files_skipped_large = sample.skipped_large;

    for (position, index) in sample.indices.iter().enumerate() {
        if started.elapsed().as_secs() >= bounds.max_seconds {
            outcome.stopped = "time";
            break;
        }
        let candidate = &candidates[*index];
        progress.start_file(&candidate.path);
        let dest = workdir.join(format!("f{position:06}"));
        match restore(*index, candidate, &dest) {
            Ok(restored_len) => {
                outcome.counts.files_restored += 1;
                outcome.counts.bytes_restored += restored_len;
                progress.finish_file(restored_len);
                check_restored(candidate, restored_len, &dest, &mut outcome);
            }
            Err(error) => {
                outcome.counts.files_unreadable += 1;
                progress.finish_file(0);
                outcome.details.push(VerificationDetail {
                    path: candidate.path.clone(),
                    outcome: FileOutcome::RestoreError,
                    expected_size: candidate.size,
                    restored_size: None,
                    note: error,
                });
            }
        }
        if let Err(error) = std::fs::remove_file(&dest)
            && error.kind() != std::io::ErrorKind::NotFound
        {
            // A leftover file inside the private state directory is not a
            // verification failure; the directory guard still removes it.
            warn!(
                "backup verification: could not remove restored file {}: {error}",
                dest.display()
            );
        }
    }

    Ok(outcome)
}

/// Classify one successfully restored file: length, source freshness, content.
fn check_restored(
    candidate: &Candidate,
    restored_len: u64,
    restored_path: &Path,
    outcome: &mut DrillOutcome,
) {
    if restored_len != candidate.size {
        outcome.counts.files_mismatched += 1;
        outcome.details.push(VerificationDetail {
            path: candidate.path.clone(),
            outcome: FileOutcome::Mismatch,
            expected_size: candidate.size,
            restored_size: Some(restored_len),
            note: format!(
                "restored {restored_len} bytes, the snapshot records {}",
                candidate.size
            ),
        });
        return;
    }

    let Some(source_path) = candidate.source_path.as_deref() else {
        outcome.counts.files_unmapped += 1;
        outcome.details.push(detail(
            candidate,
            FileOutcome::Unmapped,
            restored_len,
            "the snapshot path does not map under the profile's recorded sources",
        ));
        return;
    };

    let source_meta = match std::fs::metadata(source_path) {
        Ok(meta) => meta,
        Err(error) => {
            outcome.counts.files_source_missing += 1;
            outcome.details.push(detail(
                candidate,
                FileOutcome::SourceMissing,
                restored_len,
                &format!("source file is gone ({error}); restored content was not compared"),
            ));
            return;
        }
    };

    let source_mtime = source_meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs() as i64);
    let unchanged = source_meta.len() == candidate.size
        && match (candidate.mtime_secs, source_mtime) {
            (None, _) => true,
            (Some(recorded), Some(actual)) => recorded == actual,
            (Some(_), None) => false,
        };
    if !unchanged {
        outcome.counts.files_source_changed += 1;
        outcome.details.push(detail(
            candidate,
            FileOutcome::SourceChanged,
            restored_len,
            "source changed after the backup; restored content was not compared",
        ));
        return;
    }

    match first_difference(source_path, restored_path) {
        Ok(None) => {
            outcome.counts.files_compared += 1;
            outcome.counts.files_matched += 1;
            outcome.counts.bytes_verified += candidate.size;
            outcome.details.push(detail(
                candidate,
                FileOutcome::Matched,
                restored_len,
                "byte-identical to the unchanged source",
            ));
        }
        Ok(Some(offset)) => {
            outcome.counts.files_compared += 1;
            outcome.counts.files_mismatched += 1;
            outcome.details.push(VerificationDetail {
                path: candidate.path.clone(),
                outcome: FileOutcome::Mismatch,
                expected_size: candidate.size,
                restored_size: Some(restored_len),
                note: format!("differs from the unchanged source at byte {offset}"),
            });
        }
        Err(error) => {
            // A source that cannot be read after all is not a backup failure.
            outcome.counts.files_source_missing += 1;
            outcome.details.push(detail(
                candidate,
                FileOutcome::SourceMissing,
                restored_len,
                &format!("could not read the source to compare it: {error}"),
            ));
        }
    }
}

fn detail(
    candidate: &Candidate,
    outcome: FileOutcome,
    restored_len: u64,
    note: &str,
) -> VerificationDetail {
    VerificationDetail {
        path: candidate.path.clone(),
        outcome,
        expected_size: candidate.size,
        restored_size: Some(restored_len),
        note: note.to_string(),
    }
}

/// Compare two files without loading either into memory. Returns the offset of
/// the first differing byte, or `None` when they are byte-identical.
fn first_difference(left: &Path, right: &Path) -> std::io::Result<Option<u64>> {
    let mut left_file = std::fs::File::open(left)?;
    let mut right_file = std::fs::File::open(right)?;
    let mut left_buf = [0_u8; 64 * 1024];
    let mut right_buf = [0_u8; 64 * 1024];
    let mut offset = 0_u64;
    loop {
        let left_read = left_file.read(&mut left_buf)?;
        let right_read = right_file.read(&mut right_buf)?;
        let common = left_read.min(right_read);
        if let Some(index) = left_buf[..common]
            .iter()
            .zip(right_buf[..common].iter())
            .position(|(a, b)| a != b)
        {
            return Ok(Some(offset + index as u64));
        }
        if left_read != right_read {
            return Ok(Some(offset + common as u64));
        }
        if left_read == 0 {
            return Ok(None);
        }
        offset += left_read as u64;
    }
}

fn set_private_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Err(error) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)) {
        warn!(
            "backup verification: could not set permissions on {}: {error}",
            path.display()
        );
    }
}

/// Map a snapshot-relative node path to the absolute source path, when it lies
/// under one of the profile's recorded sources.
fn source_path_for(relative: &Path, sources: &[String]) -> Option<PathBuf> {
    let absolute = Path::new("/").join(relative);
    let mapped = sources.iter().any(|source| {
        let trimmed = source.trim_end_matches('/');
        let source = Path::new(trimmed);
        absolute == source || absolute.starts_with(source)
    });
    mapped.then_some(absolute)
}

/// Build the report from the drill and the decisions around it.
#[allow(clippy::too_many_arguments)]
fn build_report(
    snapshot_id: String,
    defaulted_snapshot: bool,
    bounds: VerificationBounds,
    entries_enumerated: usize,
    enumeration_truncated: bool,
    sample_stopped: &'static str,
    outcome: DrillOutcome,
    started: Instant,
) -> BackupVerification {
    let stopped = if !outcome.stopped.is_empty() {
        outcome.stopped
    } else if enumeration_truncated {
        "nodes"
    } else {
        sample_stopped
    };
    let state = decide_state(&outcome.counts, enumeration_truncated);
    let counts = outcome.counts;
    // Coverage is a property of the drill, not of its verdict: a failed drill
    // that only looked at a bounded sample must still be reported as a sample.
    let sample = counts.files_sampled < counts.files_in_snapshot
        || enumeration_truncated
        || counts.files_skipped_large > 0
        || !stopped.is_empty();
    let first_bad = outcome
        .details
        .iter()
        .find(|detail| detail.outcome == FileOutcome::Mismatch)
        .map(|detail| detail.path.as_str());
    let summary = summarize(
        state,
        &counts,
        enumeration_truncated,
        stopped,
        sample,
        first_bad,
    );

    BackupVerification {
        state,
        verified_at: chrono::Utc::now().to_rfc3339(),
        summary,
        snapshot_id: Some(snapshot_id),
        defaulted_snapshot,
        sample,
        stopped: stopped.to_string(),
        bounds,
        files_in_snapshot: counts.files_in_snapshot,
        files_sampled: counts.files_sampled,
        files_restored: counts.files_restored,
        files_compared: counts.files_compared,
        files_matched: counts.files_matched,
        files_mismatched: counts.files_mismatched,
        files_source_missing: counts.files_source_missing,
        files_source_changed: counts.files_source_changed,
        files_unmapped: counts.files_unmapped,
        files_skipped_large: counts.files_skipped_large,
        files_unreadable: counts.files_unreadable,
        bytes_restored: counts.bytes_restored,
        bytes_verified: counts.bytes_verified,
        entries_enumerated,
        enumeration_truncated,
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        details: outcome.details,
    }
}

fn summarize(
    state: VerificationState,
    counts: &VerificationCounts,
    enumeration_truncated: bool,
    stopped: &str,
    sample: bool,
    first_bad: Option<&str>,
) -> String {
    let mut text = String::new();
    match state {
        VerificationState::Failed => {
            let _ = write!(
                text,
                "VERIFICATION FAILED: {} of {} checked regular files did not restore intact",
                counts.files_mismatched + counts.files_unreadable,
                counts.files_sampled
            );
            if let Some(path) = first_bad {
                let _ = write!(text, "; first mismatch: {path}");
            }
        }
        VerificationState::Unverifiable => {
            text.push_str("unverifiable: nothing could be restored from the snapshot");
        }
        VerificationState::Verified => {
            let _ = write!(
                text,
                "all {} regular files in the snapshot were restored and size-checked; {} compared against the unchanged source and matched",
                counts.files_restored, counts.files_matched
            );
        }
        VerificationState::SampledVerified => {
            let _ = write!(
                text,
                "sampled verification: restored {} of {} regular files; {} compared against the unchanged source and matched",
                counts.files_restored, counts.files_in_snapshot, counts.files_matched
            );
        }
    }
    if state != VerificationState::Unverifiable {
        if counts.files_source_changed > 0
            || counts.files_source_missing > 0
            || counts.files_unmapped > 0
        {
            let _ = write!(
                text,
                "; skipped comparison for {} changed, {} missing and {} unmapped source file(s)",
                counts.files_source_changed, counts.files_source_missing, counts.files_unmapped
            );
        }
        if counts.files_skipped_large > 0 {
            let _ = write!(
                text,
                "; {} file(s) were too large to restore within the read budget",
                counts.files_skipped_large
            );
        }
        if enumeration_truncated {
            text.push_str("; the snapshot node enumeration cap was reached");
        } else if stopped == "time" && state != VerificationState::Verified {
            text.push_str("; the wall-clock budget stopped the drill");
        }
        if sample {
            text.push_str("; this covers a sample, not every file in the snapshot");
        }
    }
    text
}

/// Run a full verification: open the repository, choose a snapshot, enumerate
/// its files, restore a bounded sample, compare, clean up, report.
///
/// `restore_root` is the private state directory the sample is restored into;
/// production passes [`VERIFY_ROOT`], tests pass a tempdir so the drill cannot
/// write outside its sandbox.
///
/// All repository and filesystem work is synchronous so it can run on a bulk
/// worker; the caller resolves secrets first.
pub(crate) fn verify_snapshot(
    profile: &BackupProfile,
    resolved: &ResolvedTargetSecrets,
    password: &str,
    requested_snapshot: Option<&str>,
    bounds: VerificationBounds,
    restore_root: &Path,
    progress: &VerifyProgress,
) -> Result<BackupVerification, BackupError> {
    let started = Instant::now();
    let defaulted_snapshot = requested_snapshot.is_none();

    let repo = make_repo(profile, resolved)?;
    let repo = repo
        .open(&creds(password))
        .map_err(|error| BackupError::Failed(format!("open: {error}")))?;
    // "latest" is understood by rustic and resolves to the newest snapshot.
    let snapshot = repo
        .get_snapshot_from_str(requested_snapshot.unwrap_or("latest"), |_| true)
        .map_err(|error| BackupError::Failed(format!("snapshot not found: {error}")))?;
    let snapshot_hex = snapshot.id.to_hex().to_string();
    let repo = repo
        .to_indexed()
        .map_err(|error| BackupError::Failed(format!("index: {error}")))?;
    let root = repo
        .node_from_snapshot_path(&snapshot_hex, |_| true)
        .map_err(|error| BackupError::Failed(format!("snapshot root: {error}")))?;

    let mut candidates: Vec<Candidate> = Vec::new();
    let mut nodes = Vec::new();
    let mut entries_enumerated = 0_usize;
    let mut enumeration_truncated = false;
    let streamer = repo
        .ls(&root, &LsOptions::default())
        .map_err(|error| BackupError::Failed(format!("list snapshot: {error}")))?;
    for item in streamer {
        let (path, node) =
            item.map_err(|error| BackupError::Failed(format!("list snapshot: {error}")))?;
        entries_enumerated += 1;
        if entries_enumerated > bounds.max_nodes {
            enumeration_truncated = true;
            break;
        }
        if !node.is_file() {
            continue;
        }
        candidates.push(Candidate {
            path: path.to_string_lossy().to_string(),
            source_path: source_path_for(&path, &profile.sources),
            size: node.meta.size,
            mtime_secs: node.meta.mtime.as_ref().map(|time| time.as_second()),
        });
        nodes.push(node);
    }

    let bytes_in_snapshot: u64 = candidates.iter().map(|candidate| candidate.size).sum();
    let plan = plan_scope(
        if requested_snapshot.is_some() {
            None
        } else {
            profile.last_run.as_ref()
        },
        candidates.len(),
        bytes_in_snapshot,
        &bounds,
    );
    if let ScopePlan::Unverifiable(reason) = plan {
        return Ok(unverifiable_report(
            snapshot_hex,
            defaulted_snapshot,
            bounds,
            entries_enumerated,
            enumeration_truncated,
            candidates.len(),
            reason,
            started,
        ));
    }

    let sample = select_sample(&candidates, &bounds);
    let workdir = restore_root.join(uuid::Uuid::new_v4().to_string());
    let outcome = run_drill(
        &candidates,
        &sample,
        &bounds,
        &workdir,
        started,
        progress,
        |index, _candidate, dest| {
            let mut file = std::fs::File::create(dest)
                .map_err(|error| format!("could not create {}: {error}", dest.display()))?;
            repo.dump(&nodes[index], &mut file)
                .map_err(|error| format!("repository read failed: {error}"))?;
            file.flush()
                .map_err(|error| format!("could not flush {}: {error}", dest.display()))?;
            file.metadata()
                .map(|meta| meta.len())
                .map_err(|error| format!("could not stat {}: {error}", dest.display()))
        },
    )
    .map_err(BackupError::Failed)?;

    Ok(build_report(
        snapshot_hex,
        defaulted_snapshot,
        bounds,
        entries_enumerated,
        enumeration_truncated,
        sample.stopped,
        outcome,
        started,
    ))
}

/// An `unverifiable` report for a snapshot that was opened but has nothing (or
/// nothing usable) to check.
#[allow(clippy::too_many_arguments)]
fn unverifiable_report(
    snapshot_id: String,
    defaulted_snapshot: bool,
    bounds: VerificationBounds,
    entries_enumerated: usize,
    enumeration_truncated: bool,
    files_in_snapshot: usize,
    reason: String,
    started: Instant,
) -> BackupVerification {
    BackupVerification {
        state: VerificationState::Unverifiable,
        verified_at: chrono::Utc::now().to_rfc3339(),
        summary: format!("unverifiable: {reason}"),
        snapshot_id: Some(snapshot_id),
        defaulted_snapshot,
        sample: false,
        stopped: String::new(),
        bounds,
        files_in_snapshot,
        files_sampled: 0,
        files_restored: 0,
        files_compared: 0,
        files_matched: 0,
        files_mismatched: 0,
        files_source_missing: 0,
        files_source_changed: 0,
        files_unmapped: 0,
        files_skipped_large: 0,
        files_unreadable: 0,
        bytes_restored: 0,
        bytes_verified: 0,
        entries_enumerated,
        enumeration_truncated,
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        details: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, bytes: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    fn run(success: bool, snapshot_id: Option<&str>) -> BackupRunResult {
        BackupRunResult {
            timestamp: "2026-12-10T00:00:00Z".into(),
            success,
            message: String::new(),
            duration_secs: 1,
            bytes_added: None,
            files_new: None,
            files_changed: None,
            snapshot_id: snapshot_id.map(str::to_string),
            verification: None,
        }
    }

    fn candidate(path: &str, source: &Path, size: u64, mtime_secs: i64) -> Candidate {
        Candidate {
            path: path.to_string(),
            source_path: Some(source.to_path_buf()),
            size,
            mtime_secs: Some(mtime_secs),
        }
    }

    fn mtime_secs(path: &Path) -> i64 {
        std::fs::metadata(path)
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64
    }

    fn bounds(max_files: usize, max_bytes: u64) -> VerificationBounds {
        VerificationBounds {
            max_files,
            max_bytes,
            ..VerificationBounds::default()
        }
    }

    /// The fake restored copy: a directory mirroring the candidates' paths.
    fn copy_restore(
        root: std::path::PathBuf,
    ) -> impl Fn(usize, &Candidate, &Path) -> Result<u64, String> {
        move |_, candidate, dest| {
            let from = root.join(&candidate.path);
            let bytes = std::fs::read(&from)
                .map_err(|error| format!("fake restore {}: {error}", from.display()))?;
            let mut file = std::fs::File::create(dest)
                .map_err(|error| format!("create {}: {error}", dest.display()))?;
            file.write_all(&bytes)
                .map_err(|error| format!("write {}: {error}", dest.display()))?;
            Ok(bytes.len() as u64)
        }
    }

    /// Build a source tree and a matching "restored copy", returning candidates
    /// and the fake restored root.
    fn fixture() -> (tempfile::TempDir, tempfile::TempDir, Vec<Candidate>) {
        let source = tempfile::tempdir().unwrap();
        let restored = tempfile::tempdir().unwrap();
        let files: [(&str, &[u8]); 3] = [
            ("appdata/notes.txt", &b"hello world"[..]),
            ("appdata/data.bin", &[7_u8; 300][..]),
            ("appdata/empty.txt", &b""[..]),
        ];
        let mut candidates = Vec::new();
        for (relative, bytes) in files {
            let source_file = source.path().join(relative);
            write(&source_file, bytes);
            write(&restored.path().join(relative), bytes);
            candidates.push(candidate(
                relative,
                &source_file,
                bytes.len() as u64,
                mtime_secs(&source_file),
            ));
        }
        (source, restored, candidates)
    }

    // ── The scope decision ──

    #[test]
    fn a_whole_snapshot_that_fits_the_bounds_is_full() {
        let plan = plan_scope(Some(&run(true, Some("a"))), 10, 1024, &bounds(32, 4096));
        assert_eq!(plan, ScopePlan::Full);
    }

    #[test]
    fn too_many_files_makes_the_scope_sampled() {
        let plan = plan_scope(Some(&run(true, Some("a"))), 100, 1024, &bounds(32, 4096));
        assert_eq!(plan, ScopePlan::Sampled("files"));
    }

    #[test]
    fn too_many_bytes_makes_the_scope_sampled() {
        let plan = plan_scope(Some(&run(true, Some("a"))), 4, 8192, &bounds(32, 4096));
        assert_eq!(plan, ScopePlan::Sampled("bytes"));
    }

    #[test]
    fn an_empty_snapshot_is_unverifiable() {
        let plan = plan_scope(None, 0, 0, &bounds(32, 4096));
        match plan {
            ScopePlan::Unverifiable(reason) => assert!(reason.contains("no regular files")),
            other => panic!("expected unverifiable, got {other:?}"),
        }
    }

    #[test]
    fn a_failed_run_without_a_snapshot_has_nothing_to_verify() {
        let plan = plan_scope(Some(&run(false, None)), 5, 100, &bounds(32, 4096));
        match plan {
            ScopePlan::Unverifiable(reason) => assert!(reason.contains("failed")),
            other => panic!("expected unverifiable, got {other:?}"),
        }
        // A failed run that still recorded a snapshot is verifiable.
        assert_eq!(
            plan_scope(Some(&run(false, Some("a"))), 5, 100, &bounds(32, 4096)),
            ScopePlan::Full
        );
        // No recorded run at all is not a reason to refuse.
        assert_eq!(plan_scope(None, 5, 100, &bounds(32, 4096)), ScopePlan::Full);
    }

    // ── Bounds / sample selection ──

    #[test]
    fn the_file_cap_selects_a_deterministic_sample_and_reports_it() {
        let candidates: Vec<Candidate> = (0..10)
            .map(|index| Candidate {
                path: format!("dir/file{index:02}.bin"),
                source_path: None,
                size: 10,
                mtime_secs: Some(0),
            })
            .collect();
        let sample = select_sample(&candidates, &bounds(3, 1_000));
        assert_eq!(sample.indices.len(), 3);
        assert_eq!(sample.stopped, "files");
        assert_eq!(sample.bytes, 30);
        // Sorting by path means indices 0,1,2 are chosen regardless of input order.
        assert_eq!(sample.indices, vec![0, 1, 2]);
    }

    #[test]
    fn the_byte_cap_skips_what_does_not_fit_and_says_so() {
        let candidates = vec![
            Candidate {
                path: "a".into(),
                source_path: None,
                size: 10,
                mtime_secs: None,
            },
            Candidate {
                path: "b".into(),
                source_path: None,
                size: 10,
                mtime_secs: None,
            },
            Candidate {
                path: "c".into(),
                source_path: None,
                size: 10,
                mtime_secs: None,
            },
        ];
        let sample = select_sample(&candidates, &bounds(32, 15));
        assert_eq!(sample.indices, vec![0]);
        assert_eq!(sample.bytes, 10);
        assert_eq!(sample.skipped_large, 2);
        assert_eq!(sample.stopped, "bytes");
    }

    #[test]
    fn a_file_larger_than_the_per_file_cap_is_skipped_not_read() {
        let mut bounds = bounds(32, 1024);
        bounds.max_file_bytes = 100;
        let candidates = vec![
            Candidate {
                path: "a".into(),
                source_path: None,
                size: 200,
                mtime_secs: None,
            },
            Candidate {
                path: "b".into(),
                source_path: None,
                size: 50,
                mtime_secs: None,
            },
        ];
        let sample = select_sample(&candidates, &bounds);
        assert_eq!(sample.indices, vec![1]);
        assert_eq!(sample.skipped_large, 1);
    }

    #[test]
    fn everything_fitting_is_not_a_sample() {
        let candidates: Vec<Candidate> = (0..2)
            .map(|index| Candidate {
                path: format!("f{index}"),
                source_path: None,
                size: 10,
                mtime_secs: None,
            })
            .collect();
        let sample = select_sample(&candidates, &bounds(32, 1_000));
        assert_eq!(sample.indices.len(), 2);
        assert_eq!(sample.skipped_large, 0);
        assert_eq!(sample.stopped, "");
    }

    // ── The drill: identical content verifies, one changed byte fails ──

    #[test]
    fn identical_content_verifies_and_the_temporary_restore_is_removed() {
        let (_source, restored, candidates) = fixture();
        let work = tempfile::tempdir().unwrap();
        let workdir = work.path().join("drill");
        let sample = select_sample(&candidates, &VerificationBounds::default());
        let progress = VerifyProgress::new();
        let outcome = run_drill(
            &candidates,
            &sample,
            &VerificationBounds::default(),
            &workdir,
            Instant::now(),
            &progress,
            copy_restore(restored.path().to_path_buf()),
        )
        .unwrap();
        assert_eq!(outcome.counts.files_restored, 3);
        assert_eq!(outcome.counts.files_compared, 3);
        assert_eq!(outcome.counts.files_matched, 3);
        assert_eq!(outcome.counts.files_mismatched, 0);
        assert_eq!(
            decide_state(&outcome.counts, false),
            VerificationState::Verified
        );
        assert!(!workdir.exists(), "temporary restore must be removed");
    }

    #[test]
    fn one_changed_byte_fails_verification() {
        let (_source, restored, candidates) = fixture();
        // Flip one byte of the "restored" copy (same length, so only the content
        // check can catch it).
        let victim = restored.path().join("appdata/data.bin");
        let mut bytes = std::fs::read(&victim).unwrap();
        bytes[97] ^= 0xFF;
        std::fs::write(&victim, &bytes).unwrap();

        let work = tempfile::tempdir().unwrap();
        let workdir = work.path().join("drill");
        let sample = select_sample(&candidates, &VerificationBounds::default());
        let outcome = run_drill(
            &candidates,
            &sample,
            &VerificationBounds::default(),
            &workdir,
            Instant::now(),
            &VerifyProgress::new(),
            copy_restore(restored.path().to_path_buf()),
        )
        .unwrap();

        assert_eq!(outcome.counts.files_mismatched, 1);
        assert_eq!(outcome.counts.files_matched, 2);
        assert_eq!(
            decide_state(&outcome.counts, false),
            VerificationState::Failed
        );
        let mismatch = outcome
            .details
            .iter()
            .find(|detail| detail.outcome == FileOutcome::Mismatch)
            .expect("a mismatch row must be reported");
        assert_eq!(mismatch.path, "appdata/data.bin");
        assert!(mismatch.note.contains("byte 97"), "{}", mismatch.note);
        assert!(!workdir.exists(), "temporary restore must be removed");
    }

    #[test]
    fn a_restored_length_mismatch_fails() {
        let (_source, _restored, candidates) = fixture();
        let work = tempfile::tempdir().unwrap();
        let workdir = work.path().join("drill");
        let sample = select_sample(&candidates, &VerificationBounds::default());
        let outcome = run_drill(
            &candidates,
            &sample,
            &VerificationBounds::default(),
            &workdir,
            Instant::now(),
            &VerifyProgress::new(),
            |_, candidate, dest| {
                let bytes = vec![0_u8; candidate.size as usize + 1];
                std::fs::write(dest, &bytes).map_err(|error| error.to_string())?;
                Ok(bytes.len() as u64)
            },
        )
        .unwrap();
        assert_eq!(outcome.counts.files_mismatched, 3);
        assert_eq!(
            decide_state(&outcome.counts, false),
            VerificationState::Failed
        );
        assert!(
            outcome
                .details
                .iter()
                .all(|detail| detail.outcome == FileOutcome::Mismatch)
        );
        assert!(!workdir.exists());
    }

    #[test]
    fn a_changed_source_is_skipped_not_failed() {
        let (_source, restored, candidates) = fixture();
        // Rewrite the source so it is provably not the version that was backed
        // up; the restored copy stays what the snapshot holds.
        let source_file = Path::new(candidates[1].source_path.as_ref().unwrap());
        std::fs::write(source_file, b"rewritten after the backup").unwrap();
        let mut shifted = candidates.clone();
        shifted[1].mtime_secs = Some(0);

        let work = tempfile::tempdir().unwrap();
        let workdir = work.path().join("drill");
        let sample = select_sample(&shifted, &VerificationBounds::default());
        let outcome = run_drill(
            &shifted,
            &sample,
            &VerificationBounds::default(),
            &workdir,
            Instant::now(),
            &VerifyProgress::new(),
            copy_restore(restored.path().to_path_buf()),
        )
        .unwrap();

        assert_eq!(outcome.counts.files_mismatched, 0);
        assert_eq!(outcome.counts.files_source_changed, 1);
        assert_eq!(outcome.counts.files_compared, 2);
        assert!(
            outcome
                .details
                .iter()
                .any(|detail| detail.outcome == FileOutcome::SourceChanged)
        );
        assert!(!workdir.exists());
    }

    #[test]
    fn a_missing_source_is_skipped_not_failed() {
        let (_source, restored, candidates) = fixture();
        std::fs::remove_file(candidates[0].source_path.as_ref().unwrap()).unwrap();

        let work = tempfile::tempdir().unwrap();
        let workdir = work.path().join("drill");
        let sample = select_sample(&candidates, &VerificationBounds::default());
        let outcome = run_drill(
            &candidates,
            &sample,
            &VerificationBounds::default(),
            &workdir,
            Instant::now(),
            &VerifyProgress::new(),
            copy_restore(restored.path().to_path_buf()),
        )
        .unwrap();

        assert_eq!(outcome.counts.files_mismatched, 0);
        assert_eq!(outcome.counts.files_source_missing, 1);
        assert_eq!(outcome.counts.files_restored, 3);
        assert!(!workdir.exists());
    }

    #[test]
    fn a_file_without_a_mapped_source_is_restored_and_reported_unmapped() {
        let (_source, restored, mut candidates) = fixture();
        candidates[0].source_path = None;
        let work = tempfile::tempdir().unwrap();
        let workdir = work.path().join("drill");
        let sample = select_sample(&candidates, &VerificationBounds::default());
        let outcome = run_drill(
            &candidates,
            &sample,
            &VerificationBounds::default(),
            &workdir,
            Instant::now(),
            &VerifyProgress::new(),
            copy_restore(restored.path().to_path_buf()),
        )
        .unwrap();
        assert_eq!(outcome.counts.files_unmapped, 1);
        assert_eq!(outcome.counts.files_restored, 3);
        assert!(!workdir.exists());
    }

    #[test]
    fn a_restore_error_fails_and_still_cleans_up() {
        let (_source, _restored, candidates) = fixture();
        let work = tempfile::tempdir().unwrap();
        let workdir = work.path().join("drill");
        let sample = select_sample(&candidates, &VerificationBounds::default());
        let outcome = run_drill(
            &candidates,
            &sample,
            &VerificationBounds::default(),
            &workdir,
            Instant::now(),
            &VerifyProgress::new(),
            |_, _candidate, _dest| Err("repository blob missing".to_string()),
        )
        .unwrap();
        assert_eq!(outcome.counts.files_unreadable, 3);
        assert_eq!(outcome.counts.files_restored, 0);
        assert_eq!(
            decide_state(&outcome.counts, false),
            VerificationState::Failed
        );
        assert!(!workdir.exists(), "temporary restore must be removed");
    }

    #[test]
    fn the_wall_clock_bound_stops_the_drill() {
        let (_source, restored, candidates) = fixture();
        let work = tempfile::tempdir().unwrap();
        let workdir = work.path().join("drill");
        let sample = select_sample(&candidates, &VerificationBounds::default());
        let tight = VerificationBounds {
            max_seconds: 0,
            ..VerificationBounds::default()
        };
        let outcome = run_drill(
            &candidates,
            &sample,
            &tight,
            &workdir,
            Instant::now(),
            &VerifyProgress::new(),
            copy_restore(restored.path().to_path_buf()),
        )
        .unwrap();
        assert_eq!(outcome.stopped, "time");
        assert_eq!(outcome.counts.files_restored, 0);
        assert_eq!(
            decide_state(&outcome.counts, false),
            VerificationState::Unverifiable
        );
        assert!(!workdir.exists());
    }

    #[test]
    fn bounds_limit_the_drill_and_the_state_says_sampled() {
        let (_source, restored, candidates) = fixture();
        let work = tempfile::tempdir().unwrap();
        let workdir = work.path().join("drill");
        let bounded = bounds(2, 1_000_000);
        let sample = select_sample(&candidates, &bounded);
        let outcome = run_drill(
            &candidates,
            &sample,
            &bounded,
            &workdir,
            Instant::now(),
            &VerifyProgress::new(),
            copy_restore(restored.path().to_path_buf()),
        )
        .unwrap();
        let mut counts = outcome.counts;
        counts.files_in_snapshot = candidates.len();
        assert_eq!(counts.files_sampled, 2);
        assert_eq!(counts.files_in_snapshot, 3);
        assert_eq!(
            decide_state(&counts, false),
            VerificationState::SampledVerified
        );
        assert!(!workdir.exists());
    }

    #[test]
    fn a_report_records_what_was_checked_and_what_was_skipped() {
        let (_source, restored, candidates) = fixture();
        let work = tempfile::tempdir().unwrap();
        let workdir = work.path().join("drill");
        let bounded = bounds(2, 1_000_000);
        let sample = select_sample(&candidates, &bounded);
        let mut outcome = run_drill(
            &candidates,
            &sample,
            &bounded,
            &workdir,
            Instant::now(),
            &VerifyProgress::new(),
            copy_restore(restored.path().to_path_buf()),
        )
        .unwrap();
        outcome.counts.files_in_snapshot = candidates.len();
        let report = build_report(
            "abcdef".to_string(),
            false,
            bounded,
            10,
            false,
            sample.stopped,
            outcome,
            Instant::now(),
        );
        assert_eq!(report.state, VerificationState::SampledVerified);
        assert!(report.sample);
        assert_eq!(report.files_in_snapshot, 3);
        assert_eq!(report.files_sampled, 2);
        assert_eq!(report.files_restored, 2);
        assert_eq!(report.files_compared, 2);
        assert_eq!(report.files_matched, 2);
        assert_eq!(report.stopped, "files");
        assert!(report.summary.contains("sampled verification"));
        let record = report.record();
        assert_eq!(record.state, VerificationState::SampledVerified);
        assert!(record.sample);
        assert!(record.verified_at.contains('T'));
    }

    /// End-to-end: build a real rustic repository from a real temp source and
    /// run the production drill against it. The tests above abstract the
    /// repository away; this one exercises opening the repo, resolving the
    /// snapshot, the `ls` path layout, the encrypted blob read, source mapping
    /// and cleanup for real.
    #[test]
    fn a_real_repository_snapshot_is_verified_and_a_changed_source_fails() {
        use rustic_backend::BackendOptions;
        use rustic_core::{
            BackupOptions, ConfigOptions, Credentials, KeyOptions, PathList, Repository,
            RepositoryOptions, SnapshotOptions,
        };

        let source = tempfile::tempdir().unwrap();
        write(
            &source.path().join("appdata/notes.txt"),
            b"hello from a real snapshot",
        );
        write(&source.path().join("appdata/data.bin"), &[9_u8; 5_000]);
        let repo_dir = tempfile::tempdir().unwrap();
        let source_path = source.path().to_string_lossy().to_string();
        let repo_path = repo_dir.path().to_string_lossy().to_string();

        let backends = BackendOptions::default()
            .repository(&repo_path)
            .to_backends()
            .unwrap();
        let repo = Repository::new(&RepositoryOptions::default(), &backends)
            .unwrap()
            .init(
                &Credentials::password("test-pass"),
                &KeyOptions::default(),
                &ConfigOptions::default(),
            )
            .unwrap()
            .to_indexed_ids()
            .unwrap();
        let snapshot = SnapshotOptions::default().to_snapshot().unwrap();
        let source_list = PathList::from_iter([source.path().to_path_buf()]);
        repo.backup(&BackupOptions::default(), &source_list, snapshot)
            .unwrap();

        let profile: BackupProfile = serde_json::from_value(serde_json::json!({
            "id": "real",
            "name": "real",
            "enabled": true,
            "sources": [source_path],
            "target": { "type": "local", "path": repo_path }
        }))
        .unwrap();
        let work = tempfile::tempdir().unwrap();
        let report = verify_snapshot(
            &profile,
            &ResolvedTargetSecrets::default(),
            "test-pass",
            None,
            VerificationBounds::default(),
            work.path(),
            &VerifyProgress::new(),
        )
        .unwrap();
        assert_eq!(
            report.state,
            VerificationState::Verified,
            "{}",
            report.summary
        );
        assert_eq!(report.files_in_snapshot, 2);
        assert_eq!(report.files_restored, 2);
        assert_eq!(report.files_compared, 2);
        assert_eq!(report.files_matched, 2);
        assert_eq!(report.files_mismatched, 0);
        assert!(report.snapshot_id.is_some());
        assert_eq!(
            std::fs::read_dir(work.path()).unwrap().count(),
            0,
            "the restored copy must be removed"
        );

        // Make the source differ from the archived content while keeping the
        // size and mtime the snapshot recorded, so the drill's "unchanged"
        // heuristic still compares and must FAIL.
        let victim = source.path().join("appdata/notes.txt");
        let original_mtime = std::fs::metadata(&victim).unwrap().modified().unwrap();
        let mut bytes = std::fs::read(&victim).unwrap();
        bytes[0] ^= 0xFF;
        std::fs::write(&victim, &bytes).unwrap();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&victim)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(original_mtime))
            .unwrap();

        let failed = verify_snapshot(
            &profile,
            &ResolvedTargetSecrets::default(),
            "test-pass",
            None,
            VerificationBounds::default(),
            work.path(),
            &VerifyProgress::new(),
        )
        .unwrap();
        assert_eq!(
            failed.state,
            VerificationState::Failed,
            "{}",
            failed.summary
        );
        assert_eq!(failed.files_mismatched, 1);
        assert_eq!(failed.files_matched, 1);
        assert!(failed.summary.contains("VERIFICATION FAILED"));
        assert_eq!(
            std::fs::read_dir(work.path()).unwrap().count(),
            0,
            "the restored copy must be removed after a mismatch too"
        );
    }
}
