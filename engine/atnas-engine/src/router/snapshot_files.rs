//! `snapshot_files.*` — browse a past bcachefs snapshot as if it were a
//! directory, and pull one file or directory out of it into the live
//! filesystem. This is DSM's most-used data-protection feature: snapshots are
//! only worth taking if one file can be got back out of them.
//!
//! ## How snapshot contents are reachable on this engine (mechanism **a**)
//!
//! bcachefs snapshots are ordinary directories, not an archive format: every
//! snapshot is exposed by the kernel at `<mount_point>/<subvolume>@<snapshot>`.
//! `atnas_storage` proves that in one place and relies on it everywhere:
//!
//! * `engine/atnas-storage/src/subvolume.rs:48` — `fn snap_path(mount_point,
//!   subvol, snap)` returns exactly `"{mount_point}/{subvol}@{snap}"`;
//! * `engine/atnas-storage/src/subvolume.rs:2271` — creation runs
//!   `bcachefs subvolume snapshot -r <source> <snap_path>`, and `:2319`-`:2320`
//!   only ever *stats* that path to decide whether it exists;
//! * `engine/atnas-storage/src/subvolume.rs:1300`-`:1317` — every `Snapshot` in
//!   `snapshot.list` carries that same absolute `path`, which is what the
//!   WebUI already receives;
//! * `engine/atnas-engine/src/main.rs:4105` — the existing HTTP
//!   `POST /api/files/restore` takes a snapshot path from the client and reads
//!   it through `safe_path_for_request`, i.e. as an ordinary `/fs` path.
//!
//! So no `bcachefs` CLI call and no output parser is needed for reading: a
//! snapshot is a directory under `/fs`, exactly like the live tree. That is why
//! this module lives in the router instead of shelling out the way
//! `router/bcachefs.rs` does, and why there is no parser here to test.
//!
//! ## Why the client's snapshot name is never used to build a path
//!
//! The snapshot root used by both arms is the `path` the engine itself reports
//! from `snapshot.list`, looked up by exact name. A client-supplied name is only
//! ever a *lookup key*. [`validate_snapshot_name`] additionally rejects `..`,
//! absolute paths, separators, `@` and control characters before the lookup, so
//! a hostile name cannot reach the audit log, an error string, or — if a later
//! change ever starts concatenating it — a path.
//!
//! ## Restore is a job, not a request
//!
//! Pulling a 40 GB folder out of a snapshot takes minutes, so the RPC returns a
//! job immediately and the copy runs detached, on the same
//! `atnas_common::jobs` registry `fs.device.remove` and the WebUI's file copy
//! already use. `snapshot_files.restore.status` reports it, with byte progress
//! fed by `file_boundary::copy_regular_file`'s per-piece callback. There is no
//! size limit: the copy is bounded by the job, not by a request timeout.
//!
//! ## Safety rules, all enforced before the job starts
//!
//! | rule | why |
//! |---|---|
//! | destination must be under `/fs/<filesystem>/…` | a restore writes into the live tree; it may never touch the host |
//! | destination's parent must canonicalize inside the *same* filesystem's mount | `..`/symlink tricks and sibling filesystems are refused |
//! | destination may not be inside any snapshot of that filesystem | snapshots are read-only; changing one is `snapshot.rollback`, not a restore |
//! | `overwrite` defaults to `false`; an existing destination is refused without it | the point is not to clobber data that is newer than the snapshot |
//! | a source may not be a block subvolume's contents | `vol.img` is managed by the Subvolumes page |
//! | owner-scoped sessions are refused entirely | ownership is attached to subvolumes, and a snapshot path cannot be proven to belong to one (mirrors `main.rs`'s `file_path_in_scope`) |

#![allow(unused_imports, unused_variables)]

use std::path::{Component, Path, PathBuf};

use atnas_common::jobs::{Job, JobProgress, JobState};
use atnas_common::{ErrorCode, Request, Response};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::*;
use crate::AppState;
use crate::auth::Session;
use crate::file_boundary;

// ── Constants ──────────────────────────────────────────────────────

/// Root of the managed filesystem tree, mirroring `main.rs`'s `FILES_ROOT`.
const FILES_ROOT: &str = "/fs";

/// A block subvolume is a directory holding its backing image (see `main.rs`).
const BLOCK_FILE_NAME: &str = "vol.img";

/// Background job kind for a snapshot restore; reported by
/// `snapshot_files.restore.status`.
pub(crate) const SNAPSHOT_RESTORE_JOB: &str = "snapshot.restore";

/// Entries returned for one directory before the listing is truncated. A WS
/// JSON-RPC response is one frame, so a 500 000-entry folder must not try to
/// become one; `truncated` says so instead of silently dropping rows.
pub(crate) const MAX_LIST_ENTRIES: usize = 10_000;

/// Longest accepted snapshot name, matching
/// `atnas_storage::subvolume::validate_existing_snapshot_name`.
const MAX_SNAPSHOT_NAME_BYTES: usize = 200;

// ── Params and results ─────────────────────────────────────────────

#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct SnapshotFilesListParams {
    /// Filesystem that owns the snapshot.
    pub filesystem: String,
    /// Snapshot name, exactly as `snapshot.list` reported it.
    pub snapshot: String,
    /// Directory inside the snapshot, relative to its root. Omitted or empty
    /// means the snapshot root.
    #[serde(default)]
    pub path: Option<String>,
    /// Parent subvolume. Only needed when the same snapshot name exists on more
    /// than one subvolume of this filesystem; the error lists the candidates so
    /// the caller can retry with this set.
    #[serde(default)]
    pub subvolume: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct SnapshotFilesRestoreParams {
    /// Filesystem that owns the snapshot.
    pub filesystem: String,
    /// Snapshot name, exactly as `snapshot.list` reported it.
    pub snapshot: String,
    /// Path inside the snapshot: a regular file, directory or symlink, relative
    /// to the snapshot root.
    pub source_path: String,
    /// Absolute live destination (`/fs/<filesystem>/…`). For a directory source
    /// this is the directory to merge into; for a file it is the file itself.
    pub destination_path: String,
    /// Replace an existing destination. Default `false`: refuse instead of
    /// clobbering data that is newer than the snapshot.
    #[serde(default)]
    pub overwrite: bool,
    /// Parent subvolume, as for `snapshot_files.list`.
    #[serde(default)]
    pub subvolume: Option<String>,
}

/// One directory entry, with the same field names and semantics as the file
/// browser's `/api/files/browse` rows so the UI reuses its rendering decisions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct SnapshotEntry {
    pub name: String,
    pub is_dir: bool,
    /// Bytes for a file, `0` for a directory (as `files.browse` reports).
    pub size: u64,
    /// Unix seconds; `0` when the filesystem reported no modification time.
    pub modified: i64,
}

/// One step of the path shown above the listing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct Breadcrumb {
    /// Display name: the snapshot (`subvolume@snapshot`) for the first crumb,
    /// then the directory component.
    pub name: String,
    /// Path relative to the snapshot root; empty for the first crumb.
    pub path: String,
}

#[derive(Debug, Clone, Serialize, JsonSchema)]
pub(crate) struct SnapshotListing {
    pub filesystem: String,
    pub snapshot: String,
    /// Subvolume the snapshot belongs to.
    pub subvolume: String,
    /// Directory listed, relative to the snapshot root (empty at the root).
    pub path: String,
    /// `subvolume@snapshot` — the label the UI puts on the first crumb.
    pub snapshot_label: String,
    pub breadcrumbs: Vec<Breadcrumb>,
    pub entries: Vec<SnapshotEntry>,
    /// True when the directory holds more than [`MAX_LIST_ENTRIES`] entries and
    /// the tail was dropped.
    pub truncated: bool,
}

// ── Snapshot name and in-snapshot path validation (pure) ───────────

/// A snapshot name is a single path component.
///
/// The path this module actually reads is the one `snapshot.list` reports, so
/// this is defence in depth rather than the mechanism that keeps the read inside
/// the snapshot. It still matters: a name carrying `..` or `/` would be echoed
/// into an audit line and an error message, and a future refactor that starts
/// joining the name would silently become a traversal.
///
/// A leading `.` is allowed on purpose: `atnas_storage` deliberately keeps
/// legacy names like `.before` usable (`validate_existing_snapshot_name`'s doc
/// comment), and refusing them here would make an existing snapshot
/// unbrowsable. `..` and `.` as *complete* names are still refused.
fn validate_snapshot_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("snapshot name is required".to_string());
    }
    if name.len() > MAX_SNAPSHOT_NAME_BYTES {
        return Err(format!(
            "snapshot name exceeds {MAX_SNAPSHOT_NAME_BYTES} bytes"
        ));
    }
    if name == "." || name == ".." {
        return Err(format!("invalid snapshot name {name:?}"));
    }
    if name.contains('/') || name.contains('\\') {
        return Err("snapshot name must be one path component (no path separators)".to_string());
    }
    if name.contains('@') {
        return Err(
            "snapshot name must not contain '@' (reserved for subvolume@snapshot)".to_string(),
        );
    }
    if name.chars().any(char::is_control) {
        return Err("snapshot name must not contain control characters".to_string());
    }
    Ok(())
}

/// Normalize a client path *inside* a snapshot into a clean relative path.
///
/// Accepted and collapsed: empty components (`a//b`), `.` components, a trailing
/// slash and surrounding whitespace. Refused: a leading `/` (a caller that means
/// `/etc/passwd` gets an error instead of a silently reinterpreted path), any
/// `..` component, and control characters. The result is always relative, so
/// joining it onto the snapshot root cannot leave that root without a symlink —
/// and the canonicalized prefix check catches the symlink case.
fn snapshot_relative_path(raw: &str) -> Result<PathBuf, String> {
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

/// Breadcrumb trail for a directory inside a snapshot: the snapshot itself first
/// (path `""`), then one crumb per component. Built here rather than in the page
/// so the engine and the UI cannot disagree about what `path` means.
fn breadcrumbs(snapshot_label: &str, relative: &Path) -> Vec<Breadcrumb> {
    let mut trail = vec![Breadcrumb {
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
        trail.push(Breadcrumb {
            name,
            path: walked.join("/"),
        });
    }
    trail
}

/// Directories first, then case-insensitive by name — the file browser's order
/// (`main.rs`'s browse handler), then truncated to [`MAX_LIST_ENTRIES`].
fn sort_and_cap(mut entries: Vec<SnapshotEntry>) -> (Vec<SnapshotEntry>, bool) {
    entries.sort_by(|left, right| {
        right
            .is_dir
            .cmp(&left.is_dir)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    let truncated = entries.len() > MAX_LIST_ENTRIES;
    entries.truncate(MAX_LIST_ENTRIES);
    (entries, truncated)
}

// ── Destination validation (pure + one lstat) ──────────────────────

/// Lexical half of the destination boundary: an absolute path strictly inside
/// `/fs/<filesystem>/`.
///
/// Checked on the raw string rather than through `Path::components`, because
/// `components()` silently drops an interior `.` and a doubled separator — a
/// boundary that has to be explained is better refused than normalized. The
/// canonicalized check in [`start_restore`] is the authority; this one exists so
/// a caller gets a precise message instead of a filesystem error, and so a
/// lexical prefix is never trusted for a path containing `..`
/// (`/fs/tank/../etc` starts with `/fs/tank`).
fn destination_in_filesystem(requested: &str, filesystem: &str) -> Result<PathBuf, String> {
    let cleaned = requested.trim().replace('\\', "/");
    let cleaned = cleaned.trim_end_matches('/');
    if cleaned.is_empty() {
        return Err("destination_path is required".to_string());
    }
    if !cleaned.starts_with('/') {
        return Err(format!(
            "destination_path must be an absolute path under {FILES_ROOT}/{filesystem}"
        ));
    }
    let outside = || format!("destination_path must be under {FILES_ROOT}/{filesystem}");
    let rest = cleaned.strip_prefix(FILES_ROOT).ok_or_else(outside)?;
    let non_normal =
        || "destination_path must not contain '.', '..' or empty components".to_string();

    let mut parts: Vec<&str> = Vec::new();
    let trimmed = rest.strip_prefix('/').unwrap_or(rest);
    if !trimmed.is_empty() {
        for part in trimmed.split('/') {
            if part.is_empty() || part == "." || part == ".." {
                return Err(non_normal());
            }
            if part.chars().any(char::is_control) {
                return Err("destination_path must not contain control characters".to_string());
            }
            parts.push(part);
        }
    }
    let Some((first, below)) = parts.split_first() else {
        // `/fs` is the mount root of every filesystem, never one filesystem.
        return Err(outside());
    };
    if *first != filesystem {
        return Err(outside());
    }
    if below.is_empty() {
        // `/fs/<filesystem>` is the mount root: nothing may be written *as* it,
        // and its parent (`/fs`) is outside the filesystem entirely.
        return Err(format!(
            "destination_path must name a file or directory inside {FILES_ROOT}/{filesystem}, not the filesystem root"
        ));
    }
    let mut path = PathBuf::from(FILES_ROOT);
    for part in parts {
        path.push(part);
    }
    Ok(path)
}

/// Is `path` inside one of `snapshot_roots` (or equal to one)?
///
/// `Path::starts_with` compares whole components, so `docs@week-1` does not
/// match `docs@week-10`. Restoring into a snapshot is refused for every snapshot
/// of the filesystem, not only the source one: they are all read-only, and the
/// supported way to change one is `snapshot.rollback`.
fn inside_snapshot(path: &Path, snapshot_roots: &[PathBuf]) -> bool {
    snapshot_roots
        .iter()
        .any(|root| path == root.as_path() || path.starts_with(root))
}

/// Refuse to clobber. `overwrite` is `false` unless the caller asked for it, in
/// which case an existing destination is replaced (a directory is merged, never
/// deleted).
fn check_destination_free(destination: &Path, overwrite: bool) -> Result<(), String> {
    if overwrite {
        return Ok(());
    }
    match std::fs::symlink_metadata(destination) {
        Ok(_) => Err(format!(
            "{} already exists; pass overwrite: true to replace it",
            destination.display()
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("cannot check {}: {error}", destination.display())),
    }
}

// ── Copy engine (sync; runs on a bulk worker) ─────────────────────

/// Does `dir` (or any parent up to `stop_at`) hold a `vol.img`? Block subvolume
/// contents are managed by the Subvolumes page, never by a file restore.
fn has_backing_image(dir: &Path, stop_at: &Path) -> bool {
    let mut current = Some(dir);
    while let Some(path) = current {
        if std::fs::symlink_metadata(path.join(BLOCK_FILE_NAME)).is_ok() {
            return true;
        }
        if path == stop_at {
            break;
        }
        current = path.parent().filter(|parent| parent.starts_with(stop_at));
    }
    false
}

fn read_dir_pinned(
    dir: &Path,
) -> Result<(file_boundary::PinnedDirectory, std::fs::ReadDir), String> {
    let pinned = file_boundary::pin_directory(dir)
        .map_err(|error| format!("open {}: {error}", dir.display()))?;
    let entries = std::fs::read_dir(pinned.path())
        .map_err(|error| format!("read_dir {}: {error}", dir.display()))?;
    Ok((pinned, entries))
}

/// Create (or merge into) `dir`, replacing a non-directory leaf only when
/// overwriting. Never deletes a directory: a merge means "the snapshot's files
/// win, live-only files stay", not "delete what the snapshot lacks".
fn ensure_directory(dir: &Path, overwrite: bool) -> Result<(), String> {
    let (_keep, pinned) = file_boundary::pin_parent(dir)
        .map_err(|error| format!("open {}: {error}", dir.display()))?;
    match std::fs::symlink_metadata(&pinned) {
        Ok(meta) if meta.is_dir() => Ok(()),
        Ok(_) => {
            if !overwrite {
                return Err(format!(
                    "{} already exists and is not a directory; pass overwrite: true to replace it",
                    dir.display()
                ));
            }
            std::fs::remove_file(&pinned)
                .map_err(|error| format!("remove {}: {error}", dir.display()))?;
            std::fs::create_dir(&pinned)
                .map_err(|error| format!("mkdir {}: {error}", dir.display()))
        }
        Err(_) => std::fs::create_dir(&pinned)
            .map_err(|error| format!("mkdir {}: {error}", dir.display())),
    }
}

fn copy_symlink(src: &Path, dst: &Path, overwrite: bool) -> Result<(), String> {
    let error = |e: std::io::Error| format!("symlink {} -> {}: {e}", src.display(), dst.display());
    let (_src_keep, pinned_src) = file_boundary::pin_parent(src).map_err(error)?;
    let (_dst_keep, pinned_dst) = file_boundary::pin_parent(dst).map_err(error)?;
    if let Ok(meta) = std::fs::symlink_metadata(&pinned_dst) {
        if !overwrite {
            return Err(format!(
                "{} already exists; pass overwrite: true to replace it",
                dst.display()
            ));
        }
        if meta.is_dir() {
            return Err(format!(
                "{} is a directory; a symlink cannot replace it",
                dst.display()
            ));
        }
        std::fs::remove_file(&pinned_dst).map_err(error)?;
    }
    let target = std::fs::read_link(&pinned_src).map_err(error)?;
    std::os::unix::fs::symlink(&target, &pinned_dst).map_err(error)
}

/// Copy one regular file. Both parents are pinned and neither end is followed
/// when it is a symlink, so a concurrent swap cannot redirect the write
/// (`main.rs`'s `copy_file_sync` does the same for the file API).
fn copy_leaf(
    src: &Path,
    dst: &Path,
    overwrite: bool,
    bytes: &mut dyn FnMut(u64),
) -> Result<(), String> {
    let error = |e: std::io::Error| format!("copy {} -> {}: {e}", src.display(), dst.display());
    let (_src_keep, pinned_src) = file_boundary::pin_parent(src).map_err(error)?;
    let (_dst_keep, pinned_dst) = file_boundary::pin_parent(dst).map_err(error)?;
    if let Ok(meta) = std::fs::symlink_metadata(&pinned_dst) {
        if meta.is_dir() {
            // Replacing a directory tree with one file would be a data loss the
            // caller did not ask for; deleting a directory is the Files page's
            // job, where the action is explicit.
            return Err(format!(
                "{} is a directory; a file cannot replace it",
                dst.display()
            ));
        }
        if !overwrite {
            return Err(format!(
                "{} already exists; pass overwrite: true to replace it",
                dst.display()
            ));
        }
        if !meta.is_file() {
            // A symlink (or anything else) in the way is removed, never written
            // through: `copy_regular_file` opens with O_NOFOLLOW.
            std::fs::remove_file(&pinned_dst).map_err(error)?;
        }
    }
    file_boundary::copy_regular_file(&pinned_src, &pinned_dst, overwrite, bytes).map_err(error)
}

/// Recursively copy `src` to `dst` with restore semantics: an existing
/// destination directory is merged into, files are overwritten (or refused
/// without `overwrite`), symlinks are recreated rather than dereferenced, and a
/// live-only file the snapshot does not contain is left alone.
///
/// Iterative (stack-based, like `main.rs`'s copy) so a deep tree cannot overflow
/// the stack. A single failing entry is reported through `errors` and the walk
/// continues, because one unreadable file should not abandon a folder restore;
/// the job ends failed when `errors` recorded anything.
fn copy_tree_sync(
    src: &Path,
    dst: &Path,
    overwrite: bool,
    bytes: &mut dyn FnMut(u64),
    current: &mut dyn FnMut(&Path),
    errors: &mut dyn FnMut(String),
) -> Result<(), String> {
    let mut stack: Vec<(PathBuf, PathBuf)> = vec![(src.to_path_buf(), dst.to_path_buf())];
    while let Some((src_dir, dst_dir)) = stack.pop() {
        if let Err(error) = ensure_directory(&dst_dir, overwrite) {
            errors(error);
            continue;
        }
        let (_src_pin, entries) = match read_dir_pinned(&src_dir) {
            Ok(listing) => listing,
            Err(error) => {
                errors(error);
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    errors(format!("next_entry {}: {error}", src_dir.display()));
                    break;
                }
            };
            let entry_src = src_dir.join(entry.file_name());
            let entry_dst = dst_dir.join(entry.file_name());
            // `DirEntry::metadata` does not follow symlinks, which is what the
            // three-way branch below needs.
            let result = match entry.metadata() {
                Err(error) => Err(format!("metadata {}: {error}", entry_src.display())),
                Ok(meta) if meta.is_dir() => {
                    stack.push((entry_src, entry_dst));
                    Ok(())
                }
                Ok(meta) if meta.file_type().is_symlink() => {
                    copy_symlink(&entry_src, &entry_dst, overwrite)
                }
                Ok(_) => {
                    current(&entry_src);
                    copy_leaf(&entry_src, &entry_dst, overwrite, bytes)
                }
            };
            if let Err(error) = result {
                errors(error);
            }
        }
    }
    Ok(())
}

// ── Authorization ─────────────────────────────────────────────────

/// Read access follows the file browser: a filesystem-scoped token may browse its
/// own filesystem and nothing else; an owner-scoped token is refused outright,
/// because ownership is attached to subvolumes while a snapshot path is an
/// arbitrary directory (`main.rs`'s `file_path_in_scope` refuses for the same
/// reason).
fn access_error(session: &Session, filesystem: &str) -> Option<&'static str> {
    if session.owner.is_some() {
        return Some("access denied: owner-scoped credentials cannot browse snapshot contents");
    }
    match session.filesystem.as_deref() {
        Some(scoped) if scoped != filesystem => Some("access denied"),
        _ => None,
    }
}

// ── Engine-side resolution ────────────────────────────────────────

/// Look the snapshot up in the engine's own inventory and return its
/// authoritative path plus every snapshot root of the filesystem.
///
/// The client's `snapshot` string is a lookup key only — the path used for every
/// read comes from `snapshot.list` (`atnas-storage/src/subvolume.rs:1312`).
async fn resolve_snapshot(
    state: &AppState,
    filesystem: &str,
    snapshot: &str,
    subvolume: Option<&str>,
) -> Result<(atnas_storage::subvolume::Snapshot, Vec<PathBuf>), String> {
    validate_snapshot_name(snapshot)?;
    if let Some(subvolume) = subvolume {
        // The engine's single source of truth for subvolume names, which also
        // bounds the combined `subvolume@snapshot` length.
        atnas_storage::subvolume::validate_existing_snapshot_name(subvolume, snapshot)
            .map_err(|error| error.to_string())?;
    }
    let snapshots = state
        .snapshots
        .list(filesystem, None)
        .await
        .map_err(|error| error.to_string())?;
    let roots: Vec<PathBuf> = snapshots
        .iter()
        .map(|entry| PathBuf::from(&entry.path))
        .collect();
    let mut matching: Vec<atnas_storage::subvolume::Snapshot> = snapshots
        .into_iter()
        .filter(|entry| entry.name == snapshot)
        .collect();
    if let Some(subvolume) = subvolume {
        matching.retain(|entry| entry.subvolume == subvolume);
    }
    match matching.len() {
        0 => Err(format!(
            "snapshot {snapshot:?} does not exist in filesystem {filesystem:?}"
        )),
        1 => Ok((matching.remove(0), roots)),
        _ => {
            let mut owners: Vec<String> =
                matching.into_iter().map(|entry| entry.subvolume).collect();
            owners.sort();
            Err(format!(
                "snapshot {snapshot:?} exists on more than one subvolume ({}); pass `subvolume` to choose one",
                owners.join(", ")
            ))
        }
    }
}

/// Canonical snapshot roots, so a canonicalized destination can be compared
/// against them. A root that no longer canonicalizes is kept verbatim — the
/// snapshot inventory is stale then, and the lexical comparison still refuses
/// the obvious case.
async fn canonical_snapshot_roots(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut out = Vec::with_capacity(roots.len());
    for root in roots {
        match tokio::fs::canonicalize(root).await {
            Ok(path) => out.push(path),
            Err(_) => out.push(root.clone()),
        }
    }
    out
}

/// The mount point of a mounted filesystem, canonicalized.
async fn filesystem_mount_point(state: &AppState, filesystem: &str) -> Result<PathBuf, String> {
    let filesystem = state
        .filesystems
        .get(filesystem)
        .await
        .map_err(|error| error.to_string())?;
    let mount_point = filesystem
        .mount_point
        .ok_or_else(|| format!("filesystem {:?} is not mounted", filesystem.name))?;
    tokio::fs::canonicalize(&mount_point)
        .await
        .map_err(|error| format!("mount point {mount_point} is not accessible: {error}"))
}

/// Split a validated relative path into (parent components, final component).
fn split_last(relative: &Path) -> (PathBuf, Option<std::ffi::OsString>) {
    let parent = relative.parent().unwrap_or(Path::new("")).to_path_buf();
    let leaf = relative.file_name().map(|name| name.to_owned());
    (parent, leaf)
}

/// Resolve a directory *inside* a snapshot for listing.
///
/// The joined path is canonicalized — following symlinks — and the result must
/// still be inside the snapshot, so a symlink stored in the snapshot that points
/// at `/etc` is refused here instead of listed.
async fn resolve_snapshot_directory(
    snapshot_path: &str,
    relative: &Path,
) -> Result<(PathBuf, PathBuf), String> {
    let root = tokio::fs::canonicalize(snapshot_path)
        .await
        .map_err(|error| format!("snapshot {snapshot_path} is not accessible: {error}"))?;
    let joined = if relative.as_os_str().is_empty() {
        root.clone()
    } else {
        root.join(relative)
    };
    let canonical = tokio::fs::canonicalize(&joined).await.map_err(|error| {
        format!(
            "{} does not exist in this snapshot: {error}",
            relative.display()
        )
    })?;
    if !canonical.starts_with(&root) {
        return Err(format!(
            "{} resolves outside the snapshot; refusing to read it",
            relative.display()
        ));
    }
    if has_backing_image(&canonical, &root) {
        return Err(
            "cannot browse a block subvolume's contents — manage it on the Subvolumes page"
                .to_string(),
        );
    }
    let metadata = tokio::fs::metadata(&canonical)
        .await
        .map_err(|error| format!("stat {}: {error}", canonical.display()))?;
    if !metadata.is_dir() {
        return Err(format!("{} is not a directory", relative.display()));
    }
    Ok((root, canonical))
}

/// Resolve one entry (file, directory or symlink) inside a snapshot for restore.
///
/// Unlike [`resolve_snapshot_directory`] this does not follow the *final*
/// component: restoring a symlink must recreate the link, not the bytes it
/// points at. Intermediate components are canonicalized and checked, so a
/// symlinked directory that leads out of the snapshot is still refused.
async fn resolve_snapshot_entry(
    snapshot_path: &str,
    relative: &Path,
) -> Result<(PathBuf, PathBuf, std::fs::Metadata), String> {
    let root = tokio::fs::canonicalize(snapshot_path)
        .await
        .map_err(|error| format!("snapshot {snapshot_path} is not accessible: {error}"))?;
    let (parent_relative, leaf) = split_last(relative);
    let parent = if parent_relative.as_os_str().is_empty() {
        root.clone()
    } else {
        tokio::fs::canonicalize(root.join(&parent_relative))
            .await
            .map_err(|error| {
                format!(
                    "{} does not exist in this snapshot: {error}",
                    parent_relative.display()
                )
            })?
    };
    if !parent.starts_with(&root) {
        return Err(format!(
            "{} resolves outside the snapshot; refusing to read it",
            parent_relative.display()
        ));
    }
    let entry = match leaf {
        Some(leaf) => parent.join(leaf),
        None => parent.clone(),
    };
    if has_backing_image(&entry, &root) {
        return Err(
            "cannot restore a block subvolume's contents — manage it on the Subvolumes page"
                .to_string(),
        );
    }
    let metadata = tokio::fs::symlink_metadata(&entry)
        .await
        .map_err(|error| format!("stat {}: {error}", entry.display()))?;
    Ok((root, entry, metadata))
}

// ── `snapshot_files.list` ─────────────────────────────────────────

async fn list_files(
    state: &AppState,
    params: SnapshotFilesListParams,
) -> Result<SnapshotListing, String> {
    let (snapshot, _roots) = resolve_snapshot(
        state,
        &params.filesystem,
        &params.snapshot,
        params.subvolume.as_deref(),
    )
    .await?;
    let relative = snapshot_relative_path(params.path.as_deref().unwrap_or(""))?;
    let (_root, directory) = resolve_snapshot_directory(&snapshot.path, &relative).await?;

    let mut entries = Vec::new();
    let mut reader = tokio::fs::read_dir(&directory)
        .await
        .map_err(|error| format!("read_dir {}: {error}", directory.display()))?;
    loop {
        let entry = match reader.next_entry().await {
            Ok(Some(entry)) => entry,
            Ok(None) => break,
            // A partially readable directory is reported, never silently
            // returned as a shorter listing.
            Err(error) => return Err(format!("read_dir {}: {error}", directory.display())),
        };
        let name = entry.file_name().to_string_lossy().to_string();
        // The recycle bin is a live-filesystem concept, so it should never be in a
        // snapshot; skip it for symmetry with `files.browse` anyway.
        if name == crate::file_trash::TRASH_DIR_NAME {
            continue;
        }
        let meta = entry.metadata().await.ok();
        let is_dir = meta.as_ref().is_some_and(|meta| meta.is_dir());
        entries.push(SnapshotEntry {
            name,
            is_dir,
            size: if is_dir {
                0
            } else {
                meta.as_ref().map(|meta| meta.len()).unwrap_or(0)
            },
            modified: meta
                .as_ref()
                .and_then(|meta| meta.modified().ok())
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_secs() as i64)
                .unwrap_or(0),
        });
    }

    let (entries, truncated) = sort_and_cap(entries);
    let snapshot_label = format!("{}@{}", snapshot.subvolume, snapshot.name);
    Ok(SnapshotListing {
        filesystem: params.filesystem,
        snapshot: snapshot.name,
        subvolume: snapshot.subvolume,
        path: relative.to_string_lossy().to_string(),
        snapshot_label: snapshot_label.clone(),
        breadcrumbs: breadcrumbs(&snapshot_label, &relative),
        entries,
        truncated,
    })
}

// ── `snapshot_files.restore` ──────────────────────────────────────

/// Everything the detached worker needs: plain paths, resolved and validated
/// before the job exists.
struct RestoreSpec {
    filesystem: String,
    snapshot_label: String,
    relative: String,
    source: PathBuf,
    destination: PathBuf,
    overwrite: bool,
    is_dir: bool,
    /// The source is a symlink and must be recreated, not dereferenced:
    /// `copy_regular_file` opens with O_NOFOLLOW, so a link passed to it fails
    /// instead of quietly copying whatever it points at.
    is_symlink: bool,
}

async fn start_restore(
    state: &AppState,
    session: &Session,
    params: SnapshotFilesRestoreParams,
) -> Result<Job, String> {
    let (snapshot, roots) = resolve_snapshot(
        state,
        &params.filesystem,
        &params.snapshot,
        params.subvolume.as_deref(),
    )
    .await?;
    let relative = snapshot_relative_path(&params.source_path)?;
    if relative.as_os_str().is_empty() {
        return Err(
            "source_path must name a file or directory inside the snapshot, not its root"
                .to_string(),
        );
    }
    let (_snapshot_root, source, metadata) =
        resolve_snapshot_entry(&snapshot.path, &relative).await?;
    if !metadata.is_dir() && !metadata.is_file() && !metadata.file_type().is_symlink() {
        return Err(format!(
            "{} is not a regular file, directory or symlink; refusing to restore it",
            relative.display()
        ));
    }

    // ── destination ──
    let destination = destination_in_filesystem(&params.destination_path, &params.filesystem)?;
    let leaf = destination
        .file_name()
        .ok_or_else(|| "destination_path must name a file or directory".to_string())?
        .to_owned();
    let requested_parent = destination
        .parent()
        .ok_or_else(|| "destination_path must name a file or directory".to_string())?
        .to_path_buf();
    let mount_point = filesystem_mount_point(state, &params.filesystem).await?;
    let parent = tokio::fs::canonicalize(&requested_parent)
        .await
        .map_err(|error| {
            format!(
                "destination folder {} does not exist: {error}",
                requested_parent.display()
            )
        })?;
    if !parent.starts_with(&mount_point) {
        return Err(format!(
            "destination folder {} is outside the {} filesystem",
            requested_parent.display(),
            params.filesystem
        ));
    }
    // Refuse every snapshot of this filesystem, raw and canonicalized: a
    // destination inside the source snapshot (or any other one) is a write into
    // read-only data, and `snapshot.rollback` is the supported way to do that.
    let mut snapshot_roots = canonical_snapshot_roots(&roots).await;
    snapshot_roots.extend(roots);
    let final_destination = parent.join(&leaf);
    if inside_snapshot(&parent, &snapshot_roots)
        || inside_snapshot(&final_destination, &snapshot_roots)
    {
        return Err(format!(
            "{} is inside a snapshot; snapshots are read-only — restore into the live tree, or clone/roll the snapshot back",
            requested_parent.display()
        ));
    }
    if has_backing_image(&parent, &mount_point) {
        return Err(
            "cannot restore into a block subvolume's contents — manage it on the Subvolumes page"
                .to_string(),
        );
    }
    if !parent.is_dir() {
        return Err(format!(
            "destination folder {} is not a directory",
            requested_parent.display()
        ));
    }
    check_destination_free(&final_destination, params.overwrite)?;

    let filesystem = params.filesystem.clone();
    let snapshot_label = format!("{}@{}", snapshot.subvolume, snapshot.name);
    let job = state.jobs.start_with_progress(
        SNAPSHOT_RESTORE_JOB,
        &filesystem,
        &final_destination.to_string_lossy(),
        &session.username,
        JobProgress {
            bytes_done: 0,
            // A file's size is known up front; a tree's is not, and totalling it
            // would double the walk. `0` means "unknown", so the UI shows
            // indeterminate progress with the bytes done so far.
            bytes_total: if metadata.is_file() {
                metadata.len()
            } else {
                0
            },
            current: relative.to_string_lossy().to_string(),
            ..JobProgress::default()
        },
    );
    spawn_restore(
        state,
        session,
        job.id.clone(),
        RestoreSpec {
            filesystem,
            snapshot_label,
            relative: relative.to_string_lossy().to_string(),
            source,
            destination: final_destination,
            overwrite: params.overwrite,
            is_dir: metadata.is_dir(),
            is_symlink: metadata.file_type().is_symlink(),
        },
    );
    Ok(job)
}

fn spawn_restore(state: &AppState, session: &Session, job_id: String, spec: RestoreSpec) {
    let jobs = state.jobs.clone();
    let events = state.events.clone();
    let user = session.username.clone();
    let ip = session
        .client_ip
        .clone()
        .unwrap_or_else(|| "unknown".to_string());
    tokio::spawn(async move {
        let worker_jobs = jobs.clone();
        let worker_id = job_id.clone();
        let source = spec.source.clone();
        let destination = spec.destination.clone();
        let destination_detail = spec.destination.clone();
        let is_dir = spec.is_dir;
        let is_symlink = spec.is_symlink;
        let overwrite = spec.overwrite;
        let outcome = atnas_common::priority::spawn_bulk(move || {
            let mut bytes = |copied: u64| {
                worker_jobs.update_progress(&worker_id, |progress| progress.bytes_done += copied);
            };
            let mut errors = |error: String| {
                worker_jobs.update_progress(&worker_id, |progress| progress.record_error(error));
            };
            let mut current = |path: &Path| {
                worker_jobs.update_progress(&worker_id, |progress| {
                    progress.current = path.display().to_string();
                });
            };
            if is_dir {
                copy_tree_sync(
                    &source,
                    &destination,
                    overwrite,
                    &mut bytes,
                    &mut current,
                    &mut errors,
                )
            } else if is_symlink {
                copy_symlink(&source, &destination, overwrite)
            } else {
                copy_leaf(&source, &destination, overwrite, &mut bytes)
            }
        })
        .await;
        // `spawn_bulk` fails only when the worker thread cannot run; the copy's
        // own per-entry failures were recorded through the `errors` hook.
        let (entry_errors, first_error) = jobs
            .list()
            .into_iter()
            .find(|job| job.id == job_id)
            .and_then(|job| job.progress)
            .map_or((0_u64, None), |progress| {
                (progress.error_count, progress.errors.first().cloned())
            });
        let (outcome, error) = match outcome {
            Err(worker) => (JobState::Failed, Some(worker)),
            Ok(Err(copy_error)) => (JobState::Failed, Some(copy_error)),
            Ok(Ok(())) if entry_errors == 0 => (JobState::Succeeded, None),
            Ok(Ok(())) => {
                let noun = if entry_errors == 1 { "error" } else { "errors" };
                let detail = first_error.unwrap_or_default();
                (
                    JobState::Failed,
                    Some(format!(
                        "{entry_errors} {noun} during the restore: {detail}"
                    )),
                )
            }
        };
        let detail = format!(
            "filesystem={} from={}:{} to={}",
            spec.filesystem,
            spec.snapshot_label,
            spec.relative,
            destination_detail.display()
        );
        match &error {
            None => {
                tracing::info!("Snapshot restore finished: {detail}");
                crate::auth::audit("snapshot_files.restore", &user, &ip, &detail);
            }
            Some(error) => {
                tracing::warn!("Snapshot restore failed: {detail} error={error}");
                crate::auth::audit(
                    "snapshot_files.restore_failed",
                    &user,
                    &ip,
                    &format!("{detail} error={error}"),
                );
            }
        }
        jobs.finish(&job_id, outcome, error);
        // The restore landed in the live tree, so the Files page must refresh.
        let _ = events.send("files".to_string());
    });
}

// ── RPC surface ───────────────────────────────────────────────────

pub(super) async fn try_route(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Option<Response> {
    Some(match req.method.as_str() {
        "snapshot_files.list" => match parse_params::<SnapshotFilesListParams>(req) {
            Ok(params) => match access_error(session, &params.filesystem) {
                Some(message) => err(req, message),
                None => match list_files(state, params).await {
                    Ok(listing) => ok(req, listing),
                    Err(error) => err(req, error),
                },
            },
            Err(error) => invalid(req, error),
        },
        "snapshot_files.restore" => match parse_params::<SnapshotFilesRestoreParams>(req) {
            Ok(params) => match access_error(session, &params.filesystem) {
                Some(message) => err(req, message),
                None => match start_restore(state, session, params).await {
                    Ok(job) => ok(req, job),
                    Err(error) => err(req, error),
                },
            },
            Err(error) => invalid(req, error),
        },
        // Only the starter sees a restore: the job names the destination path
        // (the same rule as `GET /api/files/jobs`).
        "snapshot_files.restore.status" => match require_str(req, "filesystem") {
            Ok(filesystem) => match access_error(session, filesystem) {
                Some(message) => err(req, message),
                None => {
                    let jobs: Vec<Job> = state
                        .jobs
                        .list()
                        .into_iter()
                        .filter(|job| {
                            job.kind == SNAPSHOT_RESTORE_JOB
                                && job.filesystem == filesystem
                                && job.user.as_deref() == Some(session.username.as_str())
                        })
                        .collect();
                    ok(req, jobs)
                }
            },
            Err(response) => response,
        },
        _ => return None,
    })
}

// ── Tests ─────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    // ── snapshot name resolution ──

    /// The rejection the feature's safety rests on: a snapshot name from the
    /// client may never be a path.
    #[test]
    fn snapshot_names_cannot_escape_into_a_directory() {
        for name in [
            "..",
            ".",
            "../etc",
            "../../../../etc/passwd",
            "a/../../b",
            "/etc/passwd",
            "/",
            "docs/../../secret",
            "photos@week-1",
            "docs\\secret",
            "with\0nul",
            "line\nbreak",
            "",
        ] {
            assert!(
                validate_snapshot_name(name).is_err(),
                "accepted hostile snapshot name {name:?}"
            );
        }
        // Real names, including the legacy leading-dot shape storage keeps
        // usable, must still work.
        for name in ["daily-2026-12-10", ".before", "before-upgrade", "a"] {
            assert!(
                validate_snapshot_name(name).is_ok(),
                "rejected legitimate snapshot name {name:?}"
            );
        }
        assert!(validate_snapshot_name(&"a".repeat(MAX_SNAPSHOT_NAME_BYTES)).is_ok());
        assert!(validate_snapshot_name(&"a".repeat(MAX_SNAPSHOT_NAME_BYTES + 1)).is_err());
    }

    // ── paths inside a snapshot ──

    #[test]
    fn in_snapshot_paths_are_relative_components_only() {
        assert_eq!(snapshot_relative_path("").unwrap(), PathBuf::new());
        assert_eq!(
            snapshot_relative_path("photos").unwrap(),
            PathBuf::from("photos")
        );
        assert_eq!(
            snapshot_relative_path("photos/2026/img.jpg").unwrap(),
            PathBuf::from("photos/2026/img.jpg")
        );
        // Lenient shapes that cannot escape are normalized.
        assert_eq!(
            snapshot_relative_path("photos//2026/./img.jpg").unwrap(),
            PathBuf::from("photos/2026/img.jpg")
        );
        assert_eq!(
            snapshot_relative_path("photos/2026/").unwrap(),
            PathBuf::from("photos/2026")
        );
        // Escapes and absolute paths are refused, not reinterpreted.
        for hostile in [
            "/etc/passwd",
            "..",
            "../..",
            "photos/../../etc",
            "a/../..",
            "x/\0y",
        ] {
            assert!(
                snapshot_relative_path(hostile).is_err(),
                "accepted hostile in-snapshot path {hostile:?}"
            );
        }
    }

    // ── breadcrumbs (the tree position the UI renders) ──

    #[test]
    fn breadcrumbs_start_at_the_snapshot_and_end_at_the_directory() {
        let trail = breadcrumbs("docs@daily", &PathBuf::from("photos/2026"));
        assert_eq!(
            trail,
            vec![
                Breadcrumb {
                    name: "docs@daily".into(),
                    path: String::new()
                },
                Breadcrumb {
                    name: "photos".into(),
                    path: "photos".into()
                },
                Breadcrumb {
                    name: "2026".into(),
                    path: "photos/2026".into()
                },
            ]
        );
        // The root has exactly one crumb, and its path is the empty string.
        let root = breadcrumbs("docs@daily", &PathBuf::new());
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
        let (sorted, truncated) = sort_and_cap(vec![
            entry("beta.txt", false),
            entry("Zeta", true),
            entry("Alpha.txt", false),
            entry("alpha", true),
        ]);
        assert!(!truncated);
        assert_eq!(
            sorted
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            vec!["alpha", "Zeta", "Alpha.txt", "beta.txt"]
        );
    }

    #[test]
    fn a_huge_directory_is_truncated_instead_of_breaking_one_frame() {
        let entries = (0..MAX_LIST_ENTRIES + 5)
            .map(|index| SnapshotEntry {
                name: format!("file-{index:06}"),
                is_dir: false,
                size: 0,
                modified: 0,
            })
            .collect();
        let (capped, truncated) = sort_and_cap(entries);
        assert!(truncated);
        assert_eq!(capped.len(), MAX_LIST_ENTRIES);
        assert_eq!(capped[0].name, "file-000000");
    }

    // ── destination boundary ──

    #[test]
    fn a_destination_outside_its_filesystem_is_refused() {
        // Not absolute, outside /fs, another filesystem, and the mount root.
        for hostile in [
            "",
            "tank/media",
            "/etc/passwd",
            "/fs/other/media/file.txt",
            "/fs/tank-other/media/file.txt",
            "/fs",
            "/fs/tank",
        ] {
            assert!(
                destination_in_filesystem(hostile, "tank").is_err(),
                "accepted out-of-filesystem destination {hostile:?}"
            );
        }
        // Traversal and non-normal components are refused, never resolved.
        for hostile in [
            "/fs/tank/../etc/file.txt",
            "/fs/tank/./file.txt",
            "/fs/tank//file.txt",
        ] {
            assert!(
                destination_in_filesystem(hostile, "tank").is_err(),
                "accepted non-normal destination {hostile:?}"
            );
        }
        assert_eq!(
            destination_in_filesystem("/fs/tank/media/file.txt", "tank").unwrap(),
            PathBuf::from("/fs/tank/media/file.txt")
        );
        assert_eq!(
            destination_in_filesystem("/fs/tank/media", "tank").unwrap(),
            PathBuf::from("/fs/tank/media")
        );
    }

    #[test]
    fn a_destination_inside_any_snapshot_is_refused() {
        let roots = vec![
            PathBuf::from("/fs/tank/docs@daily"),
            PathBuf::from("/fs/tank/docs@week-10"),
        ];
        assert!(inside_snapshot(
            &PathBuf::from("/fs/tank/docs@daily"),
            &roots
        ));
        assert!(inside_snapshot(
            &PathBuf::from("/fs/tank/docs@daily/notes.txt"),
            &roots
        ));
        assert!(inside_snapshot(
            &PathBuf::from("/fs/tank/docs@week-10/2026"),
            &roots
        ));
        // Component-wise: a live name that merely starts with a snapshot's name
        // is a different directory.
        assert!(!inside_snapshot(
            &PathBuf::from("/fs/tank/docs@week-100/notes.txt"),
            &roots
        ));
        assert!(!inside_snapshot(
            &PathBuf::from("/fs/tank/docs/notes.txt"),
            &roots
        ));
    }

    #[test]
    fn an_existing_destination_is_refused_without_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        let existing = tmp.path().join("report.txt");
        std::fs::write(&existing, b"newer than the snapshot").unwrap();

        let error = check_destination_free(&existing, false).unwrap_err();
        assert!(error.contains("already exists"), "{error}");
        assert!(error.contains("overwrite"), "{error}");
        // Overwriting is the caller's explicit decision, and a missing
        // destination is always fine.
        assert!(check_destination_free(&existing, true).is_ok());
        assert!(check_destination_free(&tmp.path().join("absent"), false).is_ok());
    }

    // ── the copy engine ──

    fn copy_tree_into(src: &Path, dst: &Path, overwrite: bool) -> (u64, Vec<String>) {
        let mut copied = 0_u64;
        let mut errors = Vec::new();
        let mut no_current = |_: &Path| {};
        copy_tree_sync(
            src,
            dst,
            overwrite,
            &mut |bytes| copied += bytes,
            &mut no_current,
            &mut |error| errors.push(error),
        )
        .unwrap();
        (copied, errors)
    }

    /// A snapshot is read-only, but its contents are ordinary files: the copy
    /// must reproduce a directory tree, and it must not silently replace newer
    /// live files.
    #[test]
    fn restoring_a_directory_copies_the_tree_and_respects_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let snapshot = root.join("docs@daily");
        let live = root.join("docs");
        std::fs::create_dir_all(snapshot.join("photos/2026")).unwrap();
        std::fs::create_dir_all(snapshot.join("empty")).unwrap();
        std::fs::write(snapshot.join("photos/2026/img.jpg"), b"snapshot bytes").unwrap();
        std::fs::write(snapshot.join("notes.txt"), b"old notes").unwrap();

        // Merge into a live folder that already holds a newer file and a
        // live-only file: the snapshot's files land, the live-only file survives.
        std::fs::create_dir_all(live.join("photos")).unwrap();
        std::fs::write(live.join("notes.txt"), b"newer notes").unwrap();
        std::fs::write(live.join("live-only.txt"), b"keep me").unwrap();

        let (copied, errors) = copy_tree_into(&snapshot, &live, true);
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            copied,
            (b"snapshot bytes".len() + b"old notes".len()) as u64
        );
        assert_eq!(
            std::fs::read(live.join("photos/2026/img.jpg")).unwrap(),
            b"snapshot bytes"
        );
        assert_eq!(std::fs::read(live.join("notes.txt")).unwrap(), b"old notes");
        assert_eq!(
            std::fs::read(live.join("live-only.txt")).unwrap(),
            b"keep me"
        );
        assert!(live.join("empty").is_dir());

        // Without overwrite the existing files are refused, and each refusal is
        // reported per entry rather than aborting the whole restore.
        let (_, errors) = copy_tree_into(&snapshot, &live, false);
        assert_eq!(errors.len(), 2, "{errors:?}");
        assert!(
            errors.iter().all(|error| error.contains("already exists")),
            "{errors:?}"
        );
        assert_eq!(std::fs::read(live.join("notes.txt")).unwrap(), b"old notes");
    }

    #[test]
    fn restoring_one_file_never_follows_a_symlink_nor_replaces_a_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let snapshot = root.join("docs@daily");
        std::fs::create_dir_all(&snapshot).unwrap();
        std::fs::write(snapshot.join("report.txt"), b"from the snapshot").unwrap();

        let live = root.join("live");
        std::fs::create_dir_all(live.join("report.txt")).unwrap();
        let error = copy_leaf(
            &snapshot.join("report.txt"),
            &live.join("report.txt"),
            true,
            &mut |_| {},
        )
        .unwrap_err();
        assert!(error.contains("is a directory"), "{error}");

        std::fs::remove_dir(live.join("report.txt")).unwrap();
        std::os::unix::fs::symlink("/etc/passwd", live.join("report.txt")).unwrap();
        // A symlink in the way is replaced, never written through.
        copy_leaf(
            &snapshot.join("report.txt"),
            &live.join("report.txt"),
            true,
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(
            std::fs::read(live.join("report.txt")).unwrap(),
            b"from the snapshot"
        );
        assert!(!live.join("report.txt").is_symlink());

        // Without overwrite an existing file is refused.
        let error = copy_leaf(
            &snapshot.join("report.txt"),
            &live.join("report.txt"),
            false,
            &mut |_| {},
        )
        .unwrap_err();
        assert!(error.contains("already exists"), "{error}");
    }

    #[test]
    fn restoring_a_symlink_recreates_it_without_following_it() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let snapshot = root.join("docs@daily");
        let live = root.join("live");
        std::fs::create_dir_all(&snapshot).unwrap();
        std::fs::create_dir_all(&live).unwrap();
        std::os::unix::fs::symlink("../elsewhere/target", snapshot.join("link")).unwrap();

        copy_symlink(&snapshot.join("link"), &live.join("link"), false).unwrap();
        assert_eq!(
            std::fs::read_link(live.join("link")).unwrap(),
            PathBuf::from("../elsewhere/target")
        );
        let error = copy_symlink(&snapshot.join("link"), &live.join("link"), false).unwrap_err();
        assert!(error.contains("already exists"), "{error}");
        copy_symlink(&snapshot.join("link"), &live.join("link"), true).unwrap();
    }

    #[test]
    fn a_directory_can_be_restored_over_a_file_only_with_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let src = root.join("src");
        let dst = root.join("dst");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(&dst, b"in the way").unwrap();

        assert!(ensure_directory(&dst, false).is_err());
        ensure_directory(&dst, true).unwrap();
        assert!(dst.is_dir());
        // Merging into an existing directory is always fine.
        ensure_directory(&dst, false).unwrap();
    }

    #[test]
    fn a_block_subvolume_directory_is_recognized_from_any_depth() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let block = root.join("vms/disk1");
        std::fs::create_dir_all(block.join("nested")).unwrap();
        std::fs::write(block.join(BLOCK_FILE_NAME), b"image").unwrap();

        assert!(!has_backing_image(&root, &root));
        assert!(has_backing_image(&block, &root));
        assert!(has_backing_image(&block.join("nested"), &root));
        // Outside the walk's root nothing is claimed.
        assert!(!has_backing_image(&root, &block));
    }
}
