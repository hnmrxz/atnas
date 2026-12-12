//! Browse a backup snapshot's tree, and restore selected files and directories
//! out of it into a live filesystem.
//!
//! # What is already here
//!
//! `verify.rs` proved a snapshot is readable: it opens the repository, walks the
//! snapshot with `repo.ls`, reads each file back through `repo.dump`, then deletes
//! what it wrote. That machinery is exactly what an operator needs to get a lost
//! file back, so this module reuses it rather than growing a second reader:
//!
//! * **browse** resolves one directory node with
//!   `repo.node_from_snapshot_and_path` and lists **one level** with
//!   `LsOptions { recursive: false }` — the same `ls` call verification uses, with
//!   the recursion turned off;
//! * **restore** enumerates the selected nodes with `repo.ls` and writes each
//!   regular file with `repo.dump`, in the same order and with the same per-file
//!   error accounting the drill uses. `verify.rs` is untouched.
//!
//! # Why a restore is bounded
//!
//! A snapshot can hold terabytes. "Restore this folder" from a browser is a UI
//! action, not a migration, so every restore runs under [`RestoreBounds`]: a file
//! count, a byte budget, a wall clock and an enumeration cap. A bound that stops
//! the restore is reported (`partial`, `stopped`) instead of being quietly
//! rounded up to success — the same honesty rule the verification report follows.
//!
//! # What a restore never does
//!
//! * It does not follow a symlink below the destination: every directory level is
//!   opened with `symlink_metadata` and a symlink or non-directory in the way is
//!   refused, so a link planted in the destination cannot redirect a root write.
//! * It does not follow a symlink at the final path either: the file is written
//!   through an exclusive create (no overwrite) or written to a temporary name
//!   and renamed over the target (overwrite), either of which replaces the
//!   directory entry rather than the thing a link points at.
//! * It replaces nothing unless `overwrite` was asked for. With overwrite off an
//!   existing destination is counted as `skipped` and named in that item's note.
//! * It does not abort the whole restore on one bad item: a selected path that
//!   does not exist, or a file the repository cannot read, fails that item, and
//!   the report names it while the other items still land.
//!
//! Destination *placement* — under `/fs`, inside a mounted filesystem, outside
//! the backup repository and the private state directory — is decided by the
//! engine's router before a job starts (`router/backup_restore.rs`), because that
//! is where the filesystem inventory lives. The worker repeats the `/fs` check as
//! defence in depth, taking the root as a parameter so tests can use a tempdir.

use std::path::{Component, Path, PathBuf};
use std::time::Instant;

use rustic_core::LsOptions;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::verify::VerifyProgress;
use crate::{BackupError, BackupProfile, ResolvedTargetSecrets, creds, make_repo};

/// Entries one browse may return, and one restore may enumerate.
pub const DEFAULT_MAX_ENTRIES: usize = 10_000;
/// Files one restore may write.
pub const DEFAULT_MAX_FILES: usize = 10_000;
/// Bytes one restore may write (32 GiB).
pub const DEFAULT_MAX_BYTES: u64 = 32 * 1024 * 1024 * 1024;
/// Wall clock one restore may take, in seconds (30 minutes).
pub const DEFAULT_MAX_SECONDS: u64 = 1_800;

/// The bounds a browse or restore runs under, echoed into the report so a client
/// can see exactly how much was covered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct RestoreBounds {
    pub max_files: usize,
    pub max_bytes: u64,
    pub max_seconds: u64,
    pub max_entries: usize,
}

impl Default for RestoreBounds {
    fn default() -> Self {
        Self {
            max_files: DEFAULT_MAX_FILES,
            max_bytes: DEFAULT_MAX_BYTES,
            max_seconds: DEFAULT_MAX_SECONDS,
            max_entries: DEFAULT_MAX_ENTRIES,
        }
    }
}

// ── Browse types ───────────────────────────────────────────────

/// One entry of a snapshot directory, with the same field names and semantics as
/// the snapshot page's listing (`name`, `is_dir`, `size`, `modified`) so the UI
/// reuses its rendering decisions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct SnapshotEntry {
    pub name: String,
    pub is_dir: bool,
    /// Bytes for a file, `0` for a directory.
    pub size: u64,
    /// Unix seconds; `0` when the snapshot records no modification time.
    pub modified: i64,
}

/// One step of the path shown above a listing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct SnapshotBreadcrumb {
    /// Display name: the snapshot label for the first crumb, then one component.
    pub name: String,
    /// Path relative to the snapshot root; empty for the first crumb.
    pub path: String,
}

/// One directory level of a snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct SnapshotListing {
    pub profile_id: String,
    /// Snapshot id (`hex`), as `backup.snapshots` reports it.
    pub snapshot: String,
    /// Short display label for the snapshot (id prefix and time).
    pub snapshot_label: String,
    /// Snapshot creation time, as the repository records it.
    pub snapshot_time: String,
    /// Directory listed, relative to the snapshot root (empty at the root).
    pub path: String,
    pub breadcrumbs: Vec<SnapshotBreadcrumb>,
    pub entries: Vec<SnapshotEntry>,
    /// True when the directory held more entries than [`RestoreBounds::max_entries`].
    pub truncated: bool,
}

// ── Restore types ──────────────────────────────────────────────

/// What happened to one selected path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RestoreItemState {
    /// Everything planned under this item was written.
    Restored,
    /// Some of it landed, some was skipped or failed.
    Partial,
    /// Nothing landed and nothing failed: every file already existed, or a bound
    /// stopped the restore before this item was reached.
    Skipped,
    /// This item could not be restored at all (a path missing from the snapshot,
    /// an unreadable file, a destination blocked).
    Failed,
}

impl RestoreItemState {
    pub fn label(self) -> &'static str {
        match self {
            Self::Restored => "restored",
            Self::Partial => "partial",
            Self::Skipped => "skipped",
            Self::Failed => "failed",
        }
    }
}

/// One row of a restore report: a selected path and what became of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct RestoreItem {
    /// Path inside the snapshot, as the operator selected it (normalized).
    pub path: String,
    /// Where it was (or would have been) written. Empty when it never resolved.
    pub destination: String,
    pub is_dir: bool,
    pub state: RestoreItemState,
    pub files_planned: usize,
    pub files_restored: usize,
    /// Files not written because the destination already exists and `overwrite`
    /// was off.
    pub files_skipped: usize,
    pub files_failed: usize,
    pub bytes_restored: u64,
    /// Human-readable explanation; empty when there is nothing to add.
    pub note: String,
}

/// The full report of one selective restore, returned by `backup.restore.status`
/// and attached to the job even when the job failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct BackupRestoreReport {
    pub snapshot: String,
    pub destination: String,
    pub overwrite: bool,
    /// A bound (or an enumeration cap) stopped the restore before every selected
    /// file was written.
    pub partial: bool,
    /// The first bound that stopped it: `""`, `files`, `bytes`, `time` or
    /// `entries`.
    pub stopped: String,
    pub bounds: RestoreBounds,
    pub items: Vec<RestoreItem>,
    pub files_planned: usize,
    pub files_restored: usize,
    pub files_skipped: usize,
    pub files_failed: usize,
    pub bytes_restored: u64,
    pub duration_ms: u64,
    /// One sentence: what was written, what was not, and why.
    pub summary: String,
}

impl BackupRestoreReport {
    /// True when at least one file or item could not be restored. Skips are not
    /// failures: refusing to clobber is the requested behaviour, not an error.
    pub fn failed(&self) -> bool {
        self.files_failed > 0
            || self
                .items
                .iter()
                .any(|item| item.state == RestoreItemState::Failed)
    }
}

// ── Pure path helpers ──────────────────────────────────────────

/// Normalize a client path *inside* a snapshot into a clean relative path.
///
/// Mirrors `snapshot_files.rs`'s `snapshot_relative_path`: empty components, `.`
/// and a trailing slash are collapsed; a leading `/`, any `..` and control
/// characters are refused rather than reinterpreted. A path that cannot escape
/// is the first line of defence — the repository lookup is the second.
pub fn snapshot_relative_path(raw: &str) -> Result<PathBuf, String> {
    let cleaned = raw.trim().replace('\\', "/");
    if cleaned.is_empty() {
        return Ok(PathBuf::new());
    }
    if cleaned.starts_with('/') {
        return Err("path must be relative to the snapshot root (no leading '/')".to_string());
    }
    let mut out = PathBuf::new();
    for component in cleaned.split('/') {
        if component.is_empty() || component == "." {
            continue;
        }
        if component == ".." {
            return Err("path must not contain '..'".to_string());
        }
        if component.chars().any(char::is_control) {
            return Err("path must not contain control characters".to_string());
        }
        out.push(component);
    }
    Ok(out)
}

/// Render a relative path with `/` separators, the form the repository lookup
/// (`SNAP:PATH`) expects.
fn snapshot_path_string(relative: &Path) -> String {
    relative
        .components()
        .filter_map(|component| match component {
            Component::Normal(name) => Some(name.to_string_lossy().to_string()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Human description of a path inside a snapshot; the root is named, not blank.
fn describe_snapshot_path(relative: &Path) -> String {
    if relative.as_os_str().is_empty() {
        "the snapshot root".to_string()
    } else {
        snapshot_path_string(relative)
    }
}

/// Breadcrumb trail for a directory inside a snapshot: the snapshot label first
/// (path `""`), then one crumb per component. The engine builds it so the engine
/// and the UI cannot disagree about what `path` means.
fn breadcrumbs(snapshot_label: &str, relative: &Path) -> Vec<SnapshotBreadcrumb> {
    let mut trail = vec![SnapshotBreadcrumb {
        name: snapshot_label.to_string(),
        path: String::new(),
    }];
    let mut walked: Vec<String> = Vec::new();
    for component in relative.components() {
        let Component::Normal(name) = component else {
            continue;
        };
        let name = name.to_string_lossy().to_string();
        walked.push(name.clone());
        trail.push(SnapshotBreadcrumb {
            name,
            path: walked.join("/"),
        });
    }
    trail
}

/// Directories first, then case-insensitive by name — the file browser's order —
/// then truncated to `max_entries`.
fn sort_and_cap(mut entries: Vec<SnapshotEntry>, max_entries: usize) -> (Vec<SnapshotEntry>, bool) {
    entries.sort_by(|left, right| {
        right
            .is_dir
            .cmp(&left.is_dir)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    let truncated = entries.len() > max_entries;
    entries.truncate(max_entries);
    (entries, truncated)
}

/// The first bound that prevents adding one more `size`-byte file, or `None`.
///
/// Pure so the caps are testable without a 10 000-file snapshot: the file cap wins
/// over the byte cap because it is the cheaper statement to verify.
fn bound_blocks(
    bounds: &RestoreBounds,
    planned_files: usize,
    planned_bytes: u64,
    size: u64,
) -> Option<&'static str> {
    if planned_files >= bounds.max_files {
        return Some("files");
    }
    if planned_bytes.saturating_add(size) > bounds.max_bytes {
        return Some("bytes");
    }
    None
}

/// One planned write: which selected item it belongs to, its path relative to the
/// destination root, and where its node sits in the enumeration vector.
#[derive(Debug, Clone)]
struct PlannedFile {
    item: usize,
    relative: PathBuf,
    node: usize,
}

/// Accumulated state for one selected path while the restore runs.
#[derive(Debug)]
struct ItemAccum {
    path: String,
    destination: PathBuf,
    is_dir: bool,
    error: Option<String>,
    notes: Vec<String>,
    files_planned: usize,
    files_restored: usize,
    files_skipped: usize,
    files_failed: usize,
    dirs_created: usize,
    dirs_failed: usize,
    bytes_restored: u64,
    bound_stopped: bool,
}

impl ItemAccum {
    fn new(raw: &str) -> Self {
        Self {
            path: raw.trim().to_string(),
            destination: PathBuf::new(),
            is_dir: false,
            error: None,
            notes: Vec::new(),
            files_planned: 0,
            files_restored: 0,
            files_skipped: 0,
            files_failed: 0,
            dirs_created: 0,
            dirs_failed: 0,
            bytes_restored: 0,
            bound_stopped: false,
        }
    }

    fn state(&self) -> RestoreItemState {
        if self.error.is_some() || self.dirs_failed > 0 {
            if self.files_restored > 0 {
                return RestoreItemState::Partial;
            }
            return RestoreItemState::Failed;
        }
        if self.files_failed > 0 {
            if self.files_restored > 0 {
                return RestoreItemState::Partial;
            }
            return RestoreItemState::Failed;
        }
        if self.files_skipped > 0 {
            if self.files_restored > 0 {
                return RestoreItemState::Partial;
            }
            return RestoreItemState::Skipped;
        }
        if self.files_restored > 0 || self.dirs_created > 0 {
            return RestoreItemState::Restored;
        }
        // Nothing planned and nothing written: a bound stopped the restore before
        // this item, or the item is an empty directory that was not created.
        RestoreItemState::Skipped
    }

    fn note(&self) -> String {
        let mut parts: Vec<String> = Vec::new();
        if let Some(error) = &self.error {
            parts.push(error.clone());
        }
        parts.extend(self.notes.iter().cloned());
        if self.bound_stopped {
            parts
                .push("a restore bound stopped the work before this item was finished".to_string());
        }
        if self.dirs_created > 0 && self.files_planned == 0 && self.error.is_none() {
            parts.push("directory restored".to_string());
        }
        parts.join("; ")
    }
}

// ── Browse ─────────────────────────────────────────────────────

/// List one directory level of a snapshot's tree.
///
/// `requested_snapshot` accepts anything rustic understands (`latest` included).
/// `requested_path` is relative to the snapshot root; `""` means the root.
/// All repository work is synchronous so it can run on a bulk worker.
pub(crate) fn browse_snapshot(
    profile: &BackupProfile,
    resolved: &ResolvedTargetSecrets,
    password: &str,
    requested_snapshot: Option<&str>,
    requested_path: &str,
    bounds: RestoreBounds,
) -> Result<SnapshotListing, BackupError> {
    let repo = make_repo(profile, resolved)?;
    let repo = repo
        .open(&creds(password))
        .map_err(|error| BackupError::Failed(format!("open: {error}")))?;
    let snapshot = repo
        .get_snapshot_from_str(requested_snapshot.unwrap_or("latest"), |_| true)
        .map_err(|error| BackupError::Failed(format!("snapshot not found: {error}")))?;
    let snapshot_hex = snapshot.id.to_hex().to_string();
    let snapshot_time = snapshot.time.to_string();
    let snapshot_label = label_for(&snapshot_hex, &snapshot_time);
    let relative = snapshot_relative_path(requested_path).map_err(BackupError::Failed)?;
    let relative_string = snapshot_path_string(&relative);

    let repo = repo
        .to_indexed()
        .map_err(|error| BackupError::Failed(format!("index: {error}")))?;
    let node = repo
        .node_from_snapshot_and_path(&snapshot, &relative_string)
        .map_err(|error| {
            BackupError::Failed(format!(
                "{} does not exist in this snapshot: {error}",
                describe_snapshot_path(&relative)
            ))
        })?;
    if !node.is_dir() {
        return Err(BackupError::Failed(format!(
            "{} is not a directory",
            describe_snapshot_path(&relative)
        )));
    }

    // One level only: `LsOptions` is `#[non_exhaustive]`, so the recursion flag is
    // turned off on a default value rather than in a struct literal.
    let mut options = LsOptions::default();
    options.recursive = false;
    let mut entries = Vec::new();
    let streamer = repo
        .ls(&node, &options)
        .map_err(|error| BackupError::Failed(format!("list snapshot: {error}")))?;
    for item in streamer {
        let (path, entry) =
            item.map_err(|error| BackupError::Failed(format!("list snapshot: {error}")))?;
        entries.push(SnapshotEntry {
            name: path.to_string_lossy().to_string(),
            is_dir: entry.is_dir(),
            size: if entry.is_dir() { 0 } else { entry.meta.size },
            modified: entry
                .meta
                .mtime
                .as_ref()
                .map(|time| time.as_second())
                .unwrap_or(0),
        });
    }
    let (entries, truncated) = sort_and_cap(entries, bounds.max_entries);

    Ok(SnapshotListing {
        profile_id: profile.id.clone(),
        snapshot: snapshot_hex,
        snapshot_label: snapshot_label.clone(),
        snapshot_time,
        path: relative_string,
        breadcrumbs: breadcrumbs(&snapshot_label, &relative),
        entries,
        truncated,
    })
}

/// Short, deterministic label: an id prefix a human can compare, plus the time.
fn label_for(snapshot_hex: &str, snapshot_time: &str) -> String {
    let short = snapshot_hex.get(..8).unwrap_or(snapshot_hex);
    format!("snapshot {short} ({snapshot_time})")
}

// ── Restore ────────────────────────────────────────────────────

/// Restore the named files/directories out of a snapshot into `destination`.
///
/// `destination` is the folder that receives each selected item **under its own
/// name** (`appdata/notes.txt` → `<destination>/notes.txt`; `appdata/nested` →
/// `<destination>/nested/…`), which is the shape a "restore to this folder"
/// action promises. Two selected paths with the same final name would collide, so
/// the second one is refused with a note naming the first — never silently
/// merged.
///
/// `fs_root` is the root every destination must resolve under; production passes
/// `/fs`, tests pass a tempdir. `progress` feeds the job's fraction and text.
///
/// All repository and filesystem work is synchronous so it can run on a bulk
/// worker. Returns a report rather than an error for per-item failures: one
/// unreadable path must not hide the files that did land.
#[allow(clippy::too_many_arguments)]
pub(crate) fn restore_paths(
    profile: &BackupProfile,
    resolved: &ResolvedTargetSecrets,
    password: &str,
    snapshot_id: &str,
    requested: &[String],
    destination: &Path,
    overwrite: bool,
    bounds: RestoreBounds,
    fs_root: &Path,
    progress: &VerifyProgress,
) -> Result<BackupRestoreReport, BackupError> {
    let started = Instant::now();
    if requested.is_empty() {
        return Err(BackupError::Failed(
            "select at least one file or directory to restore".to_string(),
        ));
    }

    // Destination jail, repeated here (the router is the authority): the folder
    // must exist, be a directory, and canonicalize inside the filesystem root.
    let root = fs_root
        .canonicalize()
        .map_err(|error| BackupError::Failed(format!("filesystem root: {error}")))?;
    let destination = destination
        .canonicalize()
        .map_err(|error| BackupError::Failed(format!("destination: {error}")))?;
    if !destination.is_dir() {
        return Err(BackupError::Failed(
            "the destination must be an existing directory".to_string(),
        ));
    }
    if !destination.starts_with(&root) {
        return Err(BackupError::Failed(
            "the destination must be inside an ATNAS filesystem under /fs".to_string(),
        ));
    }
    // Never write into the repository the restore is reading from: a local target
    // can live under /fs, and mutating the backups is not a restore. The router
    // checks this too; repeating it here closes the window between the two.
    if let crate::BackupTarget::Local { path } = &profile.target {
        let repository = Path::new(path)
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(path));
        if destination == repository || destination.starts_with(&repository) {
            return Err(BackupError::Failed(
                "the destination is inside the backup repository; pick a folder outside the repository"
                    .to_string(),
            ));
        }
    }

    let repo = make_repo(profile, resolved)?;
    let repo = repo
        .open(&creds(password))
        .map_err(|error| BackupError::Failed(format!("open: {error}")))?;
    let snapshot = repo
        .get_snapshot_from_str(snapshot_id, |_| true)
        .map_err(|error| BackupError::Failed(format!("snapshot not found: {error}")))?;
    let snapshot_hex = snapshot.id.to_hex().to_string();
    let repo = repo
        .to_indexed()
        .map_err(|error| BackupError::Failed(format!("index: {error}")))?;

    // ── plan: resolve each selected path, enumerate what it holds ──
    let mut items: Vec<ItemAccum> = Vec::with_capacity(requested.len());
    // Nodes are kept in an inferred Vec (rustic does not expose `Node` by name);
    // `PlannedFile::node` indexes into it, exactly like `verify.rs`.
    let mut nodes: Vec<_> = Vec::new();
    let mut plan: Vec<PlannedFile> = Vec::new();
    let mut planned_bytes = 0_u64;
    let mut stopped = String::new();
    let mut entries_enumerated = 0_usize;
    // Selected destination names, in selection order, for the collision check.
    let mut claimed: Vec<(String, String)> = Vec::new();
    // Directories to create, including empty ones: (item index, path below dest).
    let mut directories: Vec<(usize, PathBuf)> = Vec::new();

    'items: for raw in requested {
        let mut item = ItemAccum::new(raw);
        let relative = match snapshot_relative_path(raw) {
            Ok(relative) => relative,
            Err(error) => {
                item.error = Some(error);
                items.push(item);
                continue;
            }
        };
        if relative.as_os_str().is_empty() {
            item.error = Some(
                "the snapshot root cannot be restored; select files or directories inside it"
                    .to_string(),
            );
            items.push(item);
            continue;
        }
        let leaf = relative
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();
        if let Some((_, other)) = claimed.iter().find(|(name, _)| *name == leaf) {
            item.error = Some(format!(
                "another selected item would land at the same destination name {leaf:?} (it was {other}); restore one of them at a time"
            ));
            items.push(item);
            continue;
        }
        let snapshot_path = snapshot_path_string(&relative);
        let node = match repo.node_from_snapshot_and_path(&snapshot, &snapshot_path) {
            Ok(node) => node,
            Err(error) => {
                item.error = Some(format!(
                    "{snapshot_path} does not exist in this snapshot: {error}"
                ));
                items.push(item);
                continue;
            }
        };
        let item_index = items.len();
        claimed.push((leaf.clone(), snapshot_path.clone()));
        item.destination = destination.join(&leaf);
        item.is_dir = node.is_dir();

        if node.is_file() {
            let size = node.meta.size;
            if let Some(bound) = bound_blocks(&bounds, plan.len(), planned_bytes, size) {
                stopped = bound.to_string();
                item.bound_stopped = true;
                items.push(item);
                break 'items;
            }
            planned_bytes += size;
            item.files_planned = 1;
            nodes.push(node);
            plan.push(PlannedFile {
                item: item_index,
                relative: PathBuf::from(&leaf),
                node: nodes.len() - 1,
            });
            items.push(item);
            continue;
        }
        if !node.is_dir() {
            item.error =
                Some("not a regular file or directory; only those can be restored".to_string());
            items.push(item);
            continue;
        }

        directories.push((item_index, PathBuf::from(&leaf)));
        let mut streamer = match repo.ls(&node, &LsOptions::default()) {
            Ok(streamer) => streamer,
            Err(error) => {
                item.error = Some(format!("list {snapshot_path}: {error}"));
                items.push(item);
                continue;
            }
        };
        let mut walk_stopped = false;
        for entry in streamer.by_ref() {
            let (child_relative, child) = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    item.error = Some(format!("list {snapshot_path}: {error}"));
                    break;
                }
            };
            entries_enumerated += 1;
            if entries_enumerated > bounds.max_entries {
                stopped = "entries".to_string();
                item.bound_stopped = true;
                walk_stopped = true;
                break;
            }
            let child_path = PathBuf::from(&leaf).join(&child_relative);
            if child.is_dir() {
                directories.push((item_index, child_path));
                continue;
            }
            if !child.is_file() {
                item.notes.push(format!(
                    "{} is not a regular file; skipped",
                    child_path.display()
                ));
                continue;
            }
            let size = child.meta.size;
            if let Some(bound) = bound_blocks(&bounds, plan.len(), planned_bytes, size) {
                stopped = bound.to_string();
                item.bound_stopped = true;
                walk_stopped = true;
                break;
            }
            planned_bytes += size;
            item.files_planned += 1;
            nodes.push(child);
            plan.push(PlannedFile {
                item: item_index,
                relative: child_path,
                node: nodes.len() - 1,
            });
        }
        items.push(item);
        if walk_stopped || !stopped.is_empty() {
            break 'items;
        }
    }

    // Any selection a bound prevented us from even looking at is reported as an
    // item that was skipped — never dropped from the report.
    if !stopped.is_empty() {
        for raw in requested.iter().skip(items.len()) {
            let mut item = ItemAccum::new(raw);
            item.bound_stopped = true;
            items.push(item);
        }
    }

    // ── create the directories (empty ones too) ──
    for (item_index, relative) in &directories {
        if items[*item_index].error.is_some() {
            continue;
        }
        if started.elapsed().as_secs() >= bounds.max_seconds {
            // A planning bound already decided the verdict; keep the first reason.
            if stopped.is_empty() {
                stopped = "time".to_string();
            }
            break;
        }
        match ensure_dir_beneath(&destination, relative) {
            Ok(_) => items[*item_index].dirs_created += 1,
            Err(error) => {
                items[*item_index].dirs_failed += 1;
                items[*item_index]
                    .notes
                    .push(format!("could not create {}: {error}", relative.display()));
            }
        }
    }

    // ── write the files, one at a time, one failure at a time ──
    if !plan.is_empty() {
        progress.set_total(plan.len() as u64);
    }
    for file in &plan {
        if started.elapsed().as_secs() >= bounds.max_seconds {
            if stopped.is_empty() {
                stopped = "time".to_string();
            }
            break;
        }
        let display = file.relative.to_string_lossy().to_string();
        progress.start_file(&display);
        let parent = file.relative.parent().unwrap_or(Path::new(""));
        let Some(leaf) = file.relative.file_name().map(|name| name.to_owned()) else {
            progress.finish_file(0);
            continue;
        };
        let directory = match ensure_dir_beneath(&destination, parent) {
            Ok(directory) => directory,
            Err(error) => {
                let item = &mut items[file.item];
                item.files_failed += 1;
                item.notes.push(format!(
                    "could not create the destination folder for {}: {error}",
                    file.relative.display()
                ));
                progress.finish_file(0);
                continue;
            }
        };
        let target = directory.join(&leaf);
        // A directory in the way is never replaced by a file; that would be a
        // data loss the operator did not ask for.
        if std::fs::symlink_metadata(&target).is_ok_and(|meta| meta.is_dir()) {
            let item = &mut items[file.item];
            item.files_failed += 1;
            item.notes.push(format!(
                "{} is a directory; a file cannot replace it",
                file.relative.display()
            ));
            progress.finish_file(0);
            continue;
        }
        let write = write_node(&target, &directory, overwrite, |writer| {
            repo.dump(&nodes[file.node], writer)
                .map_err(|error| format!("repository read failed: {error}"))
        });
        match write {
            Ok(WriteOutcome::Written(bytes)) => {
                let item = &mut items[file.item];
                item.files_restored += 1;
                item.bytes_restored += bytes;
                progress.finish_file(bytes);
            }
            Ok(WriteOutcome::Skipped) => {
                let item = &mut items[file.item];
                item.files_skipped += 1;
                item.notes.push(format!(
                    "{} already exists; overwrite is off",
                    file.relative.display()
                ));
                progress.finish_file(0);
            }
            Err(error) => {
                let item = &mut items[file.item];
                item.files_failed += 1;
                item.notes
                    .push(format!("{}: {error}", file.relative.display()));
                progress.finish_file(0);
            }
        }
    }

    Ok(build_report(
        snapshot_hex,
        destination,
        overwrite,
        bounds,
        items,
        plan.len(),
        stopped,
        started,
    ))
}

/// What a single file write did.
enum WriteOutcome {
    Written(u64),
    /// The destination exists and `overwrite` is off.
    Skipped,
}

/// Write one snapshot file to `target` without following a symlink.
///
/// With `overwrite` off the file is created exclusively (`O_EXCL`), so a
/// concurrently created file or symlink makes the write fail instead of being
/// written through; that failure is reported as [`WriteOutcome::Skipped`] because
/// refusing to clobber is the requested behaviour. With `overwrite` on the bytes
/// land in a temporary file in the same directory and are renamed over the
/// target, which replaces the directory entry — a symlink at the target is
/// replaced, never followed. A failed write removes the partial file.
fn write_node<F>(
    target: &Path,
    directory: &Path,
    overwrite: bool,
    dump: F,
) -> Result<WriteOutcome, String>
where
    F: FnOnce(&mut std::fs::File) -> Result<(), String>,
{
    if !overwrite && std::fs::symlink_metadata(target).is_ok() {
        return Ok(WriteOutcome::Skipped);
    }
    let temp = directory.join(format!(".atnas-restore-{}.tmp", uuid::Uuid::new_v4()));
    let write_path = if overwrite { temp.as_path() } else { target };
    let mut file = match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(write_path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            return Ok(WriteOutcome::Skipped);
        }
        Err(error) => return Err(format!("create the destination: {error}")),
    };
    if let Err(error) = dump(&mut file) {
        drop(file);
        let _ = std::fs::remove_file(write_path);
        return Err(error);
    }
    let written = file.metadata().map(|meta| meta.len());
    drop(file);
    let bytes = match written {
        Ok(bytes) => bytes,
        Err(error) => {
            let _ = std::fs::remove_file(write_path);
            return Err(format!("stat the restored file: {error}"));
        }
    };
    if overwrite && let Err(error) = std::fs::rename(&temp, target) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("replace the destination: {error}"));
    }
    Ok(WriteOutcome::Written(bytes))
}

/// Build the report from the accumulated state.
#[allow(clippy::too_many_arguments)]
fn build_report(
    snapshot: String,
    destination: PathBuf,
    overwrite: bool,
    bounds: RestoreBounds,
    items: Vec<ItemAccum>,
    files_planned: usize,
    stopped: String,
    started: Instant,
) -> BackupRestoreReport {
    let files_restored: usize = items.iter().map(|item| item.files_restored).sum();
    let files_skipped: usize = items.iter().map(|item| item.files_skipped).sum();
    let files_failed: usize = items.iter().map(|item| item.files_failed).sum();
    let bytes_restored: u64 = items.iter().map(|item| item.bytes_restored).sum();
    let partial = !stopped.is_empty();
    let rows: Vec<RestoreItem> = items
        .iter()
        .map(|item| RestoreItem {
            path: item.path.clone(),
            destination: item.destination.to_string_lossy().to_string(),
            is_dir: item.is_dir,
            state: item.state(),
            files_planned: item.files_planned,
            files_restored: item.files_restored,
            files_skipped: item.files_skipped,
            files_failed: item.files_failed,
            bytes_restored: item.bytes_restored,
            note: item.note(),
        })
        .collect();
    let failed: Vec<&str> = rows
        .iter()
        .filter(|row| row.state == RestoreItemState::Failed)
        .map(|row| row.path.as_str())
        .collect();
    let summary = summarize(&SummaryFacts {
        items: &rows,
        files_planned,
        files_restored,
        files_skipped,
        files_failed,
        bytes_restored,
        partial,
        stopped: &stopped,
        failed: &failed,
        snapshot: &snapshot,
        destination: &destination,
    });

    BackupRestoreReport {
        snapshot,
        destination: destination.to_string_lossy().to_string(),
        overwrite,
        partial,
        stopped,
        bounds,
        items: rows,
        files_planned,
        files_restored,
        files_skipped,
        files_failed,
        bytes_restored,
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        summary,
    }
}

/// The inputs [`summarize`] turns into one sentence (a struct so the function
/// does not need eight positional parameters).
struct SummaryFacts<'a> {
    items: &'a [RestoreItem],
    files_planned: usize,
    files_restored: usize,
    files_skipped: usize,
    files_failed: usize,
    bytes_restored: u64,
    partial: bool,
    stopped: &'a str,
    failed: &'a [&'a str],
    snapshot: &'a str,
    destination: &'a Path,
}

/// One sentence naming what was written, what was not, and why. Plain English:
/// this string is operator-facing, and the WebUI shows it verbatim.
fn summarize(facts: &SummaryFacts<'_>) -> String {
    use std::fmt::Write as _;
    let mut text = String::new();
    if facts.partial {
        text.push_str("partial restore: ");
    }
    let short = facts.snapshot.get(..8).unwrap_or(facts.snapshot);
    let _ = write!(
        text,
        "restored {} of {} selected file(s) ({} bytes) from snapshot {short} into {}",
        facts.files_restored,
        facts.files_planned,
        facts.bytes_restored,
        facts.destination.display()
    );
    if facts.files_skipped > 0 {
        let _ = write!(
            text,
            "; {} file(s) skipped because they already exist and overwrite is off",
            facts.files_skipped
        );
    }
    if facts.files_failed > 0 {
        let _ = write!(
            text,
            "; {} file(s) could not be restored",
            facts.files_failed
        );
    }
    if !facts.failed.is_empty() {
        let _ = write!(
            text,
            "; {} of {} selected item(s) failed: {}",
            facts.failed.len(),
            facts.items.len(),
            facts.failed.join(", ")
        );
    }
    if !facts.stopped.is_empty() {
        let _ = write!(
            text,
            "; the {} bound stopped the restore before every selected file was written",
            facts.stopped
        );
    }
    text
}

// ── Filesystem helpers (no symlink following below the destination) ──

/// Create `root/relative` one component at a time, refusing to walk through a
/// symlink or a non-directory. Returns the resolved directory path.
///
/// `root` is the destination the router already canonicalized, so only components
/// *below* it can be attacker-influenced — and those are exactly the ones checked
/// here before anything is created.
fn ensure_dir_beneath(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    let mut current = root.to_path_buf();
    for component in relative.components() {
        let Component::Normal(name) = component else {
            return Err(format!(
                "{} is not a normal path component",
                relative.display()
            ));
        };
        let next = current.join(name);
        match std::fs::symlink_metadata(&next) {
            Ok(meta) if meta.is_dir() => current = next,
            Ok(_) => {
                return Err(format!(
                    "{} is not a directory; refusing to write through it",
                    next.display()
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                std::fs::create_dir(&next)
                    .map_err(|error| format!("mkdir {}: {error}", next.display()))?;
                current = next;
            }
            Err(error) => return Err(format!("inspect {}: {error}", next.display())),
        }
    }
    Ok(current)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustic_backend::BackendOptions;
    use rustic_core::{
        BackupOptions, ConfigOptions, Credentials, KeyOptions, PathList, Repository,
        RepositoryOptions, SnapshotOptions,
    };

    // ── pure path handling ──

    #[test]
    fn in_snapshot_paths_are_relative_components_only() {
        assert_eq!(snapshot_relative_path("").unwrap(), PathBuf::new());
        assert_eq!(
            snapshot_relative_path(" photos ").unwrap(),
            PathBuf::from("photos")
        );
        assert_eq!(
            snapshot_relative_path("photos//2026/./img.jpg").unwrap(),
            PathBuf::from("photos/2026/img.jpg")
        );
        assert_eq!(
            snapshot_relative_path("photos/2026/").unwrap(),
            PathBuf::from("photos/2026")
        );
        for hostile in [
            "/etc/passwd",
            "..",
            "../..",
            "photos/../../etc",
            "x/\0y",
            "line\nbreak",
        ] {
            assert!(
                snapshot_relative_path(hostile).is_err(),
                "accepted hostile path {hostile:?}"
            );
        }
    }

    #[test]
    fn breadcrumbs_start_at_the_snapshot_and_end_at_the_directory() {
        let trail = breadcrumbs("snapshot abc", &PathBuf::from("appdata/2026"));
        assert_eq!(
            trail,
            vec![
                SnapshotBreadcrumb {
                    name: "snapshot abc".into(),
                    path: String::new()
                },
                SnapshotBreadcrumb {
                    name: "appdata".into(),
                    path: "appdata".into()
                },
                SnapshotBreadcrumb {
                    name: "2026".into(),
                    path: "appdata/2026".into()
                },
            ]
        );
        let root = breadcrumbs("snapshot abc", &PathBuf::new());
        assert_eq!(root.len(), 1);
        assert_eq!(root[0].path, "");
    }

    #[test]
    fn listing_is_sorted_directories_first_then_case_insensitively() {
        let entry = |name: &str, is_dir: bool| SnapshotEntry {
            name: name.to_string(),
            is_dir,
            size: if is_dir { 0 } else { 7 },
            modified: 0,
        };
        let (sorted, truncated) = sort_and_cap(
            vec![
                entry("beta.txt", false),
                entry("Zeta", true),
                entry("Alpha.txt", false),
                entry("alpha", true),
            ],
            100,
        );
        assert!(!truncated);
        assert_eq!(
            sorted
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            vec!["alpha", "Zeta", "Alpha.txt", "beta.txt"]
        );
        let (capped, truncated) = sort_and_cap(
            (0..5)
                .map(|index| SnapshotEntry {
                    name: format!("f{index}"),
                    is_dir: false,
                    size: 0,
                    modified: 0,
                })
                .collect(),
            2,
        );
        assert!(truncated);
        assert_eq!(capped.len(), 2);
    }

    #[test]
    fn the_file_and_byte_caps_each_stop_a_plan() {
        let bounds = RestoreBounds {
            max_files: 2,
            max_bytes: 100,
            ..RestoreBounds::default()
        };
        assert_eq!(bound_blocks(&bounds, 0, 0, 10), None);
        assert_eq!(bound_blocks(&bounds, 2, 20, 10), Some("files"));
        assert_eq!(bound_blocks(&bounds, 1, 95, 10), Some("bytes"));
        // A single file larger than the whole byte budget is refused, not written.
        assert_eq!(bound_blocks(&bounds, 0, 0, 101), Some("bytes"));
    }

    #[test]
    fn a_symlink_in_the_destination_is_refused_not_followed() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("real")).unwrap();
        ensure_dir_beneath(root.path(), Path::new("real/nested")).unwrap();
        assert!(root.path().join("real/nested").is_dir());

        // A symlink pointing outside the destination is a non-directory component.
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path().join("link")).unwrap();
        let error = ensure_dir_beneath(root.path(), Path::new("link/escape")).unwrap_err();
        assert!(error.contains("not a directory"), "{error}");
        assert!(!outside.path().join("escape").exists());

        // A file in the way is refused too.
        std::fs::write(root.path().join("file"), b"x").unwrap();
        assert!(ensure_dir_beneath(root.path(), Path::new("file/x")).is_err());
    }

    // ── real repository fixture ──

    /// Back up a small real tree into a real rustic repository. Mirrors
    /// `verify.rs`'s end-to-end fixture so both features are exercised against the
    /// same kind of repository the appliance builds.
    struct Fixture {
        _source: tempfile::TempDir,
        _repo_dir: tempfile::TempDir,
        profile: BackupProfile,
        /// Path prefix the snapshot records for the source tree (`tmp/.tmpAbC`),
        /// because a backup archives absolute paths relative to `/`.
        prefix: String,
        password: &'static str,
    }

    impl Fixture {
        /// A path inside this fixture's snapshot.
        fn at(&self, suffix: &str) -> String {
            format!("{}/{suffix}", self.prefix)
        }
    }

    fn fixture() -> Fixture {
        let source = tempfile::tempdir().unwrap();
        write(
            &source.path().join("appdata/notes.txt"),
            b"hello from a real snapshot",
        );
        write(&source.path().join("appdata/data.bin"), &[9_u8; 5_000]);
        write(
            &source.path().join("appdata/nested/deep.txt"),
            b"deep inside the tree",
        );
        std::fs::create_dir_all(source.path().join("appdata/empty")).unwrap();
        write(&source.path().join("other/second.txt"), b"second root file");
        write(
            &source.path().join("other/notes.txt"),
            b"another notes file",
        );

        let repo_dir = tempfile::tempdir().unwrap();
        let source_path = source.path().to_string_lossy().to_string();
        let repo_path = repo_dir.path().to_string_lossy().to_string();
        let prefix = source
            .path()
            .strip_prefix("/")
            .unwrap()
            .to_string_lossy()
            .to_string();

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

        Fixture {
            _source: source,
            _repo_dir: repo_dir,
            profile,
            prefix,
            password: "test-pass",
        }
    }

    fn write(path: &Path, bytes: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    /// A filesystem root standing in for `/fs`, with one mounted filesystem.
    fn fs_root() -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("tank/restored")).unwrap();
        root
    }

    fn browse(fixture: &Fixture, path: &str) -> SnapshotListing {
        browse_snapshot(
            &fixture.profile,
            &ResolvedTargetSecrets::default(),
            fixture.password,
            None,
            path,
            RestoreBounds::default(),
        )
        .unwrap()
    }

    fn restore(
        fixture: &Fixture,
        root: &Path,
        paths: &[String],
        destination: &Path,
        overwrite: bool,
        bounds: RestoreBounds,
    ) -> BackupRestoreReport {
        restore_paths(
            &fixture.profile,
            &ResolvedTargetSecrets::default(),
            fixture.password,
            "latest",
            paths,
            destination,
            overwrite,
            bounds,
            root,
            &VerifyProgress::new(),
        )
        .unwrap()
    }

    // ── browse ──

    #[test]
    fn a_real_snapshot_tree_browses_one_level_at_a_time() {
        let fixture = fixture();
        let root = browse(&fixture, "");
        // A backup archives absolute paths, so the snapshot root holds `tmp`.
        assert_eq!(root.path, "");
        let names: Vec<&str> = root
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect();
        assert_eq!(names, vec!["tmp"]);
        assert!(root.entries[0].is_dir);
        assert!(!root.truncated);
        assert_eq!(root.breadcrumbs.len(), 1);
        assert_eq!(root.breadcrumbs[0].path, "");

        let prefix_listing = browse(&fixture, &fixture.prefix);
        let names: Vec<&str> = prefix_listing
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect();
        assert_eq!(names, vec!["appdata", "other"]);

        let appdata = browse(&fixture, &fixture.at("appdata"));
        let names: Vec<&str> = appdata
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect();
        // Directories first, then case-insensitive by name.
        assert_eq!(names, vec!["empty", "nested", "data.bin", "notes.txt"]);
        let notes = appdata
            .entries
            .iter()
            .find(|entry| entry.name == "notes.txt")
            .unwrap();
        assert_eq!(notes.size, b"hello from a real snapshot".len() as u64);
        assert!(notes.modified > 0, "the snapshot records an mtime");
        let data = appdata
            .entries
            .iter()
            .find(|entry| entry.name == "data.bin")
            .unwrap();
        assert_eq!(data.size, 5_000);
        let empty = appdata
            .entries
            .iter()
            .find(|entry| entry.name == "empty")
            .unwrap();
        assert!(empty.is_dir);
        assert_eq!(empty.size, 0);
        assert_eq!(
            appdata
                .breadcrumbs
                .iter()
                .map(|crumb| crumb.path.clone())
                .collect::<Vec<_>>(),
            vec![
                String::new(),
                "tmp".to_string(),
                fixture.prefix.clone(),
                format!("{}/appdata", fixture.prefix),
            ]
        );

        // A file is not a directory: browsing it is an error, not a listing.
        let error = browse_snapshot(
            &fixture.profile,
            &ResolvedTargetSecrets::default(),
            fixture.password,
            None,
            &fixture.at("appdata/notes.txt"),
            RestoreBounds::default(),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("not a directory"), "{error}");

        // A path that does not exist says so instead of returning an empty folder.
        let error = browse_snapshot(
            &fixture.profile,
            &ResolvedTargetSecrets::default(),
            fixture.password,
            None,
            &fixture.at("appdata/missing"),
            RestoreBounds::default(),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("does not exist in this snapshot"), "{error}");

        // An entry cap is reported instead of silently shortening the listing.
        let capped = browse_snapshot(
            &fixture.profile,
            &ResolvedTargetSecrets::default(),
            fixture.password,
            None,
            &fixture.prefix,
            RestoreBounds {
                max_entries: 1,
                ..RestoreBounds::default()
            },
        )
        .unwrap();
        assert!(capped.truncated);
        assert_eq!(capped.entries.len(), 1);
    }

    // ── restore: the feature the operator actually wanted ──

    #[test]
    fn one_file_restores_with_the_same_bytes() {
        let fixture = fixture();
        let fs = fs_root();
        let destination = fs.path().join("tank/restored");
        let report = restore(
            &fixture,
            fs.path(),
            &[fixture.at("appdata/notes.txt")],
            &destination,
            false,
            RestoreBounds::default(),
        );
        assert!(!report.failed(), "{}", report.summary);
        assert_eq!(report.files_planned, 1);
        assert_eq!(report.files_restored, 1);
        assert_eq!(report.files_failed, 0);
        assert_eq!(report.items.len(), 1);
        assert_eq!(report.items[0].state, RestoreItemState::Restored);
        assert_eq!(
            report.items[0].destination,
            destination.join("notes.txt").to_string_lossy()
        );
        assert_eq!(
            std::fs::read(destination.join("notes.txt")).unwrap(),
            b"hello from a real snapshot"
        );
        assert_eq!(
            report.bytes_restored,
            b"hello from a real snapshot".len() as u64
        );
        assert!(
            report.summary.contains("restored 1 of 1"),
            "{}",
            report.summary
        );
    }

    #[test]
    fn a_directory_restores_its_structure_including_empty_dirs() {
        let fixture = fixture();
        let fs = fs_root();
        let destination = fs.path().join("tank/restored");
        let report = restore(
            &fixture,
            fs.path(),
            &[fixture.at("appdata")],
            &destination,
            false,
            RestoreBounds::default(),
        );
        assert!(!report.failed(), "{}", report.summary);
        assert_eq!(report.items[0].state, RestoreItemState::Restored);
        // Three files under appdata: the empty directory is created too.
        assert_eq!(report.files_planned, 3);
        assert_eq!(report.files_restored, 3);
        assert_eq!(
            std::fs::read(destination.join("appdata/notes.txt")).unwrap(),
            b"hello from a real snapshot"
        );
        assert_eq!(
            std::fs::read(destination.join("appdata/data.bin")).unwrap(),
            &[9_u8; 5_000][..]
        );
        assert_eq!(
            std::fs::read(destination.join("appdata/nested/deep.txt")).unwrap(),
            b"deep inside the tree"
        );
        assert!(destination.join("appdata/empty").is_dir());
    }

    #[test]
    fn two_selected_items_land_side_by_side_under_their_own_names() {
        let fixture = fixture();
        let fs = fs_root();
        let destination = fs.path().join("tank/restored");
        let report = restore(
            &fixture,
            fs.path(),
            &[
                fixture.at("appdata/notes.txt"),
                fixture.at("other/second.txt"),
            ],
            &destination,
            false,
            RestoreBounds::default(),
        );
        assert!(!report.failed(), "{}", report.summary);
        assert_eq!(report.items.len(), 2);
        assert_eq!(
            std::fs::read(destination.join("notes.txt")).unwrap(),
            b"hello from a real snapshot"
        );
        assert_eq!(
            std::fs::read(destination.join("second.txt")).unwrap(),
            b"second root file"
        );
    }

    // ── refusals ──

    #[test]
    fn a_destination_outside_the_filesystem_root_is_refused() {
        let fixture = fixture();
        let outside = tempfile::tempdir().unwrap();
        let error = restore_paths(
            &fixture.profile,
            &ResolvedTargetSecrets::default(),
            fixture.password,
            "latest",
            &[fixture.at("appdata/notes.txt")],
            outside.path(),
            false,
            RestoreBounds::default(),
            fs_root().path(),
            &VerifyProgress::new(),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("inside an ATNAS filesystem"), "{error}");
        assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
    }

    #[test]
    fn an_existing_file_is_skipped_without_overwrite_and_replaced_with_it() {
        let fixture = fixture();
        let fs = fs_root();
        let destination = fs.path().join("tank/restored");
        std::fs::write(destination.join("notes.txt"), b"newer than the backup").unwrap();

        let report = restore(
            &fixture,
            fs.path(),
            &[fixture.at("appdata/notes.txt")],
            &destination,
            false,
            RestoreBounds::default(),
        );
        assert_eq!(report.files_skipped, 1);
        assert_eq!(report.files_restored, 0);
        assert_eq!(report.items[0].state, RestoreItemState::Skipped);
        assert!(
            report.items[0].note.contains("already exists"),
            "{}",
            report.items[0].note
        );
        assert!(!report.failed(), "skipping is not a failure");
        assert_eq!(
            std::fs::read(destination.join("notes.txt")).unwrap(),
            b"newer than the backup"
        );

        let report = restore(
            &fixture,
            fs.path(),
            &[fixture.at("appdata/notes.txt")],
            &destination,
            true,
            RestoreBounds::default(),
        );
        assert_eq!(report.files_restored, 1);
        assert_eq!(
            std::fs::read(destination.join("notes.txt")).unwrap(),
            b"hello from a real snapshot"
        );
    }

    #[test]
    fn a_path_missing_from_the_snapshot_fails_its_item_without_aborting_the_others() {
        let fixture = fixture();
        let fs = fs_root();
        let destination = fs.path().join("tank/restored");
        let report = restore(
            &fixture,
            fs.path(),
            &[
                fixture.at("appdata/notes.txt"),
                fixture.at("appdata/gone.txt"),
                fixture.at("other/second.txt"),
            ],
            &destination,
            false,
            RestoreBounds::default(),
        );
        assert!(report.failed());
        assert_eq!(report.items.len(), 3);
        assert_eq!(report.items[0].state, RestoreItemState::Restored);
        assert_eq!(report.items[1].state, RestoreItemState::Failed);
        assert!(
            report.items[1]
                .note
                .contains("does not exist in this snapshot"),
            "{}",
            report.items[1].note
        );
        assert_eq!(report.items[2].state, RestoreItemState::Restored);
        assert_eq!(
            std::fs::read(destination.join("second.txt")).unwrap(),
            b"second root file"
        );
        assert!(report.summary.contains("gone.txt"), "{}", report.summary);
        assert!(report.summary.contains("failed"), "{}", report.summary);
    }

    #[test]
    fn more_files_than_the_cap_restores_a_partial_counted_result() {
        let fixture = fixture();
        let fs = fs_root();
        let destination = fs.path().join("tank/restored");
        let bounds = RestoreBounds {
            max_files: 2,
            ..RestoreBounds::default()
        };
        let report = restore(
            &fixture,
            fs.path(),
            &[fixture.at("appdata")],
            &destination,
            false,
            bounds,
        );
        assert!(report.partial);
        assert_eq!(report.stopped, "files");
        assert_eq!(report.files_restored, 2);
        assert_eq!(report.files_planned, 2);
        assert_eq!(report.items[0].state, RestoreItemState::Restored);
        assert!(
            report.items[0].note.contains("bound"),
            "{}",
            report.items[0].note
        );
        assert!(
            report.summary.contains("partial restore"),
            "{}",
            report.summary
        );
        assert!(report.summary.contains("files bound"), "{}", report.summary);
        // Exactly two files landed, not four.
        let landed = walk_files(&destination);
        assert_eq!(landed, 2, "{landed:?}");
    }

    #[test]
    fn the_wall_clock_bound_stops_before_writing_anything() {
        let fixture = fixture();
        let fs = fs_root();
        let destination = fs.path().join("tank/restored");
        let bounds = RestoreBounds {
            max_seconds: 0,
            ..RestoreBounds::default()
        };
        let report = restore(
            &fixture,
            fs.path(),
            &[fixture.at("appdata")],
            &destination,
            false,
            bounds,
        );
        assert!(report.partial);
        assert_eq!(report.stopped, "time");
        assert_eq!(report.files_restored, 0);
        assert!(!report.failed(), "a bound is not a failure");
    }

    #[test]
    fn two_selected_paths_that_would_collide_are_refused_by_name() {
        let fixture = fixture();
        let fs = fs_root();
        let destination = fs.path().join("tank/restored");
        // Both selected files are named the same; only the first may claim the
        // destination name.
        let report = restore(
            &fixture,
            fs.path(),
            &[
                fixture.at("appdata/notes.txt"),
                fixture.at("other/notes.txt"),
            ],
            &destination,
            false,
            RestoreBounds::default(),
        );
        assert_eq!(report.items.len(), 2);
        assert_eq!(report.items[0].state, RestoreItemState::Restored);
        assert_eq!(report.items[1].state, RestoreItemState::Failed);
        assert!(
            report.items[1].note.contains("same destination name"),
            "{}",
            report.items[1].note
        );
    }

    #[test]
    fn the_snapshot_root_cannot_be_selected_for_restore() {
        let fixture = fixture();
        let fs = fs_root();
        let report = restore(
            &fixture,
            fs.path(),
            &[String::new()],
            &fs.path().join("tank/restored"),
            false,
            RestoreBounds::default(),
        );
        assert!(report.failed());
        assert!(
            report.items[0].note.contains("snapshot root"),
            "{}",
            report.items[0].note
        );
    }

    #[test]
    fn restoring_into_a_symlinked_subfolder_is_refused() {
        let fixture = fixture();
        let fs = fs_root();
        let destination = fs.path().join("tank/restored");
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), destination.join("appdata")).unwrap();
        let report = restore(
            &fixture,
            fs.path(),
            &[fixture.at("appdata")],
            &destination,
            true,
            RestoreBounds::default(),
        );
        assert!(report.failed(), "{}", report.summary);
        assert_eq!(
            std::fs::read_dir(outside.path()).unwrap().count(),
            0,
            "nothing may be written through the symlink"
        );
    }

    #[test]
    fn a_destination_inside_the_repository_is_refused_by_the_worker() {
        let fixture = fixture();
        let fs = fs_root();
        let destination = fs.path().join("tank/restored");
        // Point the profile's local target at the destination folder itself: the
        // worker must refuse before it opens a repository.
        let mut profile = fixture.profile.clone();
        profile.target = crate::BackupTarget::Local {
            path: destination.to_string_lossy().to_string(),
        };
        let error = restore_paths(
            &profile,
            &ResolvedTargetSecrets::default(),
            fixture.password,
            "latest",
            &[fixture.at("appdata/notes.txt")],
            &destination,
            false,
            RestoreBounds::default(),
            fs.path(),
            &VerifyProgress::new(),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("backup repository"), "{error}");
    }

    fn walk_files(root: &Path) -> usize {
        let mut count = 0;
        let mut stack = vec![root.to_path_buf()];
        while let Some(directory) = stack.pop() {
            let Ok(entries) = std::fs::read_dir(&directory) else {
                continue;
            };
            for entry in entries.flatten() {
                match entry.file_type() {
                    Ok(kind) if kind.is_dir() => stack.push(entry.path()),
                    Ok(_) => count += 1,
                    Err(_) => {}
                }
            }
        }
        count
    }
}
