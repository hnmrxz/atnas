//! Per-filesystem recycle bin ("trash") for the Files API.
//!
//! Deleting through `/api/files` moves the item here instead of unlinking it.
//! The layout sits below the mount root of the filesystem that held the item:
//!
//! ```text
//! <mount>/.atnas-trash/
//!     20261210T203854Z-8f14e45f/          id = <UTC timestamp>-<unique>
//!         .atnas-trash-entry.json         metadata: original path, who, when
//!         <original name>                 the moved file or directory
//! ```
//!
//! The id is the directory name, the metadata record is the only mapping back
//! to the original absolute path, and the payload keeps its original name so an
//! operator can still recognise it on disk.
//!
//! The entry directory is created with `create_dir` (never `create_dir_all`
//! below the bin), the metadata record is written before the payload is moved
//! in, and listing skips any entry whose record or payload is missing. A bin
//! that is unreadable, or an entry left half-written by a crash, therefore
//! cannot fail a browse, a search or the bin listing itself.
//!
//! The bin lives on the same mount as the item — [`mount_root`] walks up to the
//! highest ancestor with the same device id — so moving an item into it is a
//! same-filesystem `rename(2)` and cannot fail with `EXDEV`, and restoring it
//! is equally cheap.
//!
//! # The API's view of an entry
//!
//! The stable handle for an entry is its `id`: restore
//! (`POST /api/files/trash/restore`), purge (`POST /api/files/trash/purge`)
//! and the trash listing all speak it. An id is
//! validated by [`valid_id`] as a single path component *before* it is joined
//! onto a bin, and the delete/restore paths still resolve the leaf through
//! [`crate::file_boundary::pin_parent`], so neither a hand-edited record nor a
//! crafted id can name anything outside the bin.
//!
//! `GET /api/files/trash` additionally reports `path`: the entry directory
//! inside the bin (`<mount>/.atnas-trash/<id>`), as a convenience for an
//! operator scripting against the on-disk layout. It is an implementation
//! detail, is computed from the bin and the already-validated id (never read
//! from the metadata record), and a client that only uses `purge` never needs
//! it. The engine's stable interface stays the id.

use std::ffi::OsStr;
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

/// Reserved directory name for the recycle bin. It is excluded from browsing
/// and from search, and it can never be deleted into itself.
pub const TRASH_DIR_NAME: &str = ".atnas-trash";

/// Metadata record kept inside every entry directory.
const META_FILE_NAME: &str = ".atnas-trash-entry.json";
const META_TEMP_NAME: &str = ".atnas-trash-entry.json.tmp";

/// Payload name used when the deleted item is itself called like the metadata
/// record; the alternative would be the record overwriting the item.
const PAYLOAD_FALLBACK_NAME: &str = "entry";

/// Longest id accepted from a client. Generated ids are ~26 bytes; the cap
/// exists so a crafted id cannot be used to build a very long path.
const MAX_ID_LEN: usize = 96;

/// One recycle-bin entry: the mapping the bin exists for.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct TrashEntry {
    /// Directory name inside the bin; unique per filesystem.
    pub id: String,
    /// Original file name (the payload's name before deletion).
    pub name: String,
    /// Absolute path the item was deleted from, under the files root.
    pub original_path: String,
    /// Name the payload is stored under inside `id/`. Equal to `name` unless
    /// the original name collided with the metadata record.
    pub stored_name: String,
    /// `"file"` or `"dir"`.
    pub kind: String,
    /// Apparent size in bytes; 0 for a directory, matching `browse`.
    pub size: u64,
    /// Unix timestamp of the deletion.
    pub deleted_at: u64,
    /// Session username that deleted the item.
    pub deleted_by: String,
}

impl TrashEntry {
    pub fn is_dir(&self) -> bool {
        self.kind == "dir"
    }
}

/// What the API can tell an operator about a refused bin operation.
#[derive(Debug)]
pub enum TrashError {
    /// The id is not a well-formed bin id.
    InvalidId,
    /// No entry with that id exists in any of the bins searched.
    NotFound,
    /// The name cannot be used as a single path component.
    InvalidName,
    /// The directory the item came from no longer exists.
    ParentMissing,
    /// Something already occupies the original path.
    NameTaken,
    /// The recorded original path is not an absolute path under the root.
    OutsideFilesRoot,
    /// The path is (or contains) a recycle bin — bins cannot be nested.
    InsideTrash,
    /// A filesystem error, surfaced verbatim.
    Io(io::Error),
}

impl std::fmt::Display for TrashError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidId => write!(formatter, "Invalid recycle-bin entry"),
            Self::NotFound => write!(formatter, "That item is no longer in the recycle bin"),
            Self::InvalidName => write!(formatter, "The name cannot be restored as a file name"),
            Self::ParentMissing => write!(
                formatter,
                "The original folder no longer exists, so the item cannot be put back"
            ),
            Self::NameTaken => write!(
                formatter,
                "A file or folder with that name already exists at the original location"
            ),
            Self::OutsideFilesRoot => {
                write!(formatter, "The recorded location is outside the files root")
            }
            Self::InsideTrash => write!(
                formatter,
                "Recycle-bin items cannot be moved into the recycle bin again"
            ),
            Self::Io(error) => error.fmt(formatter),
        }
    }
}

impl From<io::Error> for TrashError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// Where a bin entry was found: its own bin plus the record.
#[derive(Debug)]
pub struct FoundEntry {
    pub trash_root: PathBuf,
    pub record: TrashEntry,
}

/// The result of reading one bin directory.
#[derive(Debug, Default)]
pub struct TrashListing {
    pub entries: Vec<TrashEntry>,
    /// True when `limit` cut the listing short.
    pub truncated: bool,
}

/// True when `id` is shaped like an id this module generates: never empty, no
/// path separators, no dots, so joining it onto a bin path cannot escape.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_LEN
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

/// True when `path` is a recycle bin or lives below one. `files_root` bounds
/// the check, so a temp directory works in tests exactly as `/fs` does in the
/// engine. The path itself being the root is not "inside the bin".
pub fn is_trash_path(files_root: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(files_root) else {
        return true;
    };
    relative.components().any(|component| {
        matches!(component, Component::Normal(name) if name == OsStr::new(TRASH_DIR_NAME))
    })
}

/// The bin directory that belongs to the filesystem holding `target`.
pub fn trash_root_for(files_root: &Path, target: &Path) -> Result<PathBuf, TrashError> {
    if is_trash_path(files_root, target) {
        return Err(TrashError::InsideTrash);
    }
    Ok(trash_root_at(&mount_root(files_root, target)?))
}

/// The bin directory below an already-known mount root.
pub fn trash_root_at(mount_root: &Path) -> PathBuf {
    mount_root.join(TRASH_DIR_NAME)
}

/// The mount point that holds `target`: the highest ancestor of its parent
/// directory that still has the same device id, stopping at `files_root`.
///
/// Deletion never leaves the mount, so the item and the bin are always on one
/// filesystem and the move is a plain `rename(2)`.
pub fn mount_root(files_root: &Path, target: &Path) -> io::Result<PathBuf> {
    let start = match target.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.to_path_buf(),
        _ => return Err(invalid("path has no parent directory")),
    };
    mount_root_of(files_root, &start)
}

/// [`mount_root`] for a directory the caller already holds — what then listing
/// the bin of "the directory I am browsing" needs, so a nested mount point is
/// its own filesystem rather than its parent's.
pub fn mount_root_of(files_root: &Path, directory: &Path) -> io::Result<PathBuf> {
    let mut current = directory.to_path_buf();
    let device = std::fs::symlink_metadata(&current)?.dev();
    while let Some(parent) = current.parent() {
        if parent == files_root || !parent.starts_with(files_root) {
            break;
        }
        if std::fs::symlink_metadata(parent)?.dev() != device {
            break;
        }
        current = parent.to_path_buf();
    }
    Ok(current)
}

/// Move `target` into the recycle bin of its filesystem and return the record.
///
/// `deleted_at` is passed in so a test (and the audit log) can pin the clock.
pub fn move_to_trash(
    files_root: &Path,
    target: &Path,
    deleted_by: &str,
    deleted_at: u64,
) -> Result<TrashEntry, TrashError> {
    let trash_root = trash_root_for(files_root, target)?;
    // Deleting the mount root itself, or the bin, would move the bin into
    // itself. `is_storage_root_live` already refuses the first case at the
    // handler; this keeps the store safe on its own.
    if trash_root.starts_with(target) {
        return Err(TrashError::InsideTrash);
    }
    let Some(name) = target.file_name().and_then(OsStr::to_str) else {
        return Err(TrashError::InvalidName);
    };
    let name = name.to_string();
    let metadata = std::fs::symlink_metadata(target)?;
    let kind = if metadata.is_dir() { "dir" } else { "file" };
    let size = if metadata.is_dir() { 0 } else { metadata.len() };
    let stored_name = if name == META_FILE_NAME || name == META_TEMP_NAME {
        PAYLOAD_FALLBACK_NAME.to_string()
    } else {
        name.clone()
    };
    let original_path = target.to_string_lossy().to_string();

    create_bin(&trash_root)?;
    let mut collisions = 0;
    loop {
        let id = new_id(deleted_at);
        let entry_dir = trash_root.join(&id);
        match std::fs::create_dir(&entry_dir) {
            Ok(()) => {
                let record = TrashEntry {
                    id,
                    name,
                    original_path,
                    stored_name,
                    kind: kind.to_string(),
                    size,
                    deleted_at,
                    deleted_by: deleted_by.to_string(),
                };
                if let Err(error) = write_record(&entry_dir, &record) {
                    let _ = std::fs::remove_dir_all(&entry_dir);
                    return Err(TrashError::Io(error));
                }
                let payload = entry_dir.join(&record.stored_name);
                return match rename_noreplace(target, &payload) {
                    Ok(()) => Ok(record),
                    Err(error) => {
                        // Do not leave an empty shell behind when the move
                        // itself failed: the item is still where it was.
                        let _ = std::fs::remove_dir_all(&entry_dir);
                        Err(TrashError::Io(error))
                    }
                };
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists && collisions < 8 => {
                collisions += 1;
            }
            Err(error) => return Err(TrashError::Io(error)),
        }
    }
}

/// Read one bin directory, newest first. Unreadable and half-written entries
/// are skipped: a damaged bin still lists what is intact.
pub fn list_trash(trash_root: &Path, limit: usize) -> TrashListing {
    let mut entries = Vec::new();
    let mut truncated = false;
    let directory = match std::fs::read_dir(trash_root) {
        Ok(directory) => directory,
        // A bin that was never created is an empty bin.
        Err(_) => return TrashListing { entries, truncated },
    };
    for item in directory.flatten() {
        if entries.len() >= limit {
            truncated = true;
            break;
        }
        let Ok(file_type) = item.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let Ok(id) = item.file_name().into_string() else {
            continue;
        };
        if !valid_id(&id) {
            continue;
        }
        let entry_dir = item.path();
        let Some(record) = read_record(&entry_dir) else {
            continue;
        };
        if record.id != id || !payload_exists(&entry_dir, &record) {
            continue;
        }
        entries.push(record);
    }
    entries.sort_by(|a, b| {
        b.deleted_at
            .cmp(&a.deleted_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    TrashListing { entries, truncated }
}

/// Locate one entry by id across the bins given. Ids are only unique within a
/// bin, so callers pass every bin the session may look at.
pub fn find_entry(trash_roots: &[PathBuf], id: &str) -> Option<FoundEntry> {
    if !valid_id(id) {
        return None;
    }
    for trash_root in trash_roots {
        let entry_dir = trash_root.join(id);
        if !is_directory(&entry_dir) {
            continue;
        }
        let Some(record) = read_record(&entry_dir) else {
            continue;
        };
        if record.id != id || !payload_exists(&entry_dir, &record) {
            continue;
        }
        return Some(FoundEntry {
            trash_root: trash_root.clone(),
            record,
        });
    }
    None
}

/// Move an entry's payload back to `parent/name`.
///
/// `parent` is the already-authorized, canonical parent directory: the handler
/// resolves it through the same path boundary the delete path uses, so a
/// crafted id or a hand-edited record cannot restore outside the files root.
/// The move itself is `RENAME_NOREPLACE`, so a file that appears between the
/// check and the move is an error rather than a silent overwrite.
pub fn restore_entry(found: &FoundEntry, parent: &Path, name: &str) -> Result<PathBuf, TrashError> {
    let mut components = Path::new(name).components();
    if !matches!(components.next(), Some(Component::Normal(_))) || components.next().is_some() {
        return Err(TrashError::InvalidName);
    }
    let entry_dir = found.trash_root.join(&found.record.id);
    let payload = entry_dir.join(&found.record.stored_name);
    if !payload_exists(&entry_dir, &found.record) {
        return Err(TrashError::NotFound);
    }
    let destination = parent.join(name);
    // Pin the parent so a directory swapped for a symlink between the
    // authorization check and the move cannot redirect the restore.
    let Ok((_pinned_parent, pinned_destination)) = crate::file_boundary::pin_parent(&destination)
    else {
        return Err(TrashError::ParentMissing);
    };
    match rename_noreplace(&payload, &pinned_destination) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            return Err(TrashError::NameTaken);
        }
        Err(error) => return Err(TrashError::Io(error)),
    }
    let _ = std::fs::remove_dir_all(&entry_dir);
    Ok(destination)
}

/// Permanently delete exactly one bin entry: its payload and its entry
/// directory, and nothing else.
///
/// The caller locates the entry through [`find_entry`], which only returns ids
/// that already passed [`valid_id`]. The check is repeated here so the store's
/// own invariant does not depend on a caller, and the final path is resolved
/// through [`crate::file_boundary::pin_parent`]: the bin directory is pinned
/// (no symlinked ancestor), and only the validated id is appended to it, so a
/// bin swapped for a symlink after the lookup cannot redirect the removal.
/// `remove_dir_all` does not follow a symlink *inside* the entry either.
///
/// A missing payload or entry is [`TrashError::NotFound`], never a fabricated
/// success: a concurrent purge/restore of the same entry reports "already
/// gone" rather than deleting a sibling.
pub fn purge_entry(found: &FoundEntry) -> Result<(), TrashError> {
    if !valid_id(&found.record.id) {
        return Err(TrashError::InvalidId);
    }
    let entry_dir = found.trash_root.join(&found.record.id);
    if !is_directory(&entry_dir) || !payload_exists(&entry_dir, &found.record) {
        return Err(TrashError::NotFound);
    }
    let Ok((_pinned_bin, pinned_entry)) = crate::file_boundary::pin_parent(&entry_dir) else {
        // The bin (or an ancestor) is gone or is no longer a plain directory:
        // resolving it would target something we cannot prove is the entry.
        return Err(TrashError::NotFound);
    };
    match std::fs::remove_dir_all(&pinned_entry) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Err(TrashError::NotFound),
        Err(error) => Err(TrashError::Io(error)),
    }
}

/// Permanently delete everything in one bin. Returns how many children were
/// removed. A bin that does not exist yet is not an error.
pub fn empty_trash(trash_root: &Path) -> io::Result<usize> {
    let directory = match std::fs::read_dir(trash_root) {
        Ok(directory) => directory,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error),
    };
    let mut removed = 0;
    for item in directory.flatten() {
        let Ok(file_type) = item.file_type() else {
            continue;
        };
        let path = item.path();
        let result = if file_type.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
        if result.is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

/// `YYYYMMDDTHHMMSSZ-<8 hex>`: sortable by time and unique enough that two
/// deletions in the same second get different directories.
fn new_id(deleted_at: u64) -> String {
    let stamp = chrono::DateTime::<chrono::Utc>::from_timestamp(deleted_at as i64, 0)
        .map(|at| at.format("%Y%m%dT%H%M%SZ").to_string())
        .unwrap_or_else(|| format!("{deleted_at}"));
    let unique = uuid::Uuid::new_v4().simple().to_string();
    format!("{stamp}-{}", &unique[..8])
}

fn create_bin(trash_root: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    match std::fs::create_dir(trash_root) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    if !is_directory(trash_root) {
        return Err(io::Error::new(
            io::ErrorKind::NotADirectory,
            "the recycle bin path exists but is not a directory",
        ));
    }
    // Private on purpose: a recycle bin is not a share. 0700 (rather than the
    // 0777 a new folder gets) keeps deleted content out of SMB/NFS reach.
    let _ = std::fs::set_permissions(trash_root, std::fs::Permissions::from_mode(0o700));
    Ok(())
}

fn write_record(entry_dir: &Path, record: &TrashEntry) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(record).map_err(io::Error::other)?;
    let temp = entry_dir.join(META_TEMP_NAME);
    std::fs::write(&temp, &bytes)?;
    // Rename over the record so a reader never sees half a JSON document.
    std::fs::rename(&temp, entry_dir.join(META_FILE_NAME))
}

fn read_record(entry_dir: &Path) -> Option<TrashEntry> {
    let bytes = std::fs::read(entry_dir.join(META_FILE_NAME)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// A record is only usable while its payload is still there — a half-written
/// entry (metadata without payload) is invisible instead of broken.
fn payload_exists(entry_dir: &Path, record: &TrashEntry) -> bool {
    !record.stored_name.is_empty()
        && !record.stored_name.contains('/')
        && record.stored_name != "."
        && record.stored_name != ".."
        && entry_dir
            .join(&record.stored_name)
            .symlink_metadata()
            .is_ok()
}

fn is_directory(path: &Path) -> bool {
    path.symlink_metadata()
        .map(|metadata| metadata.is_dir())
        .unwrap_or(false)
}

/// `rename(2)` that refuses to replace an existing destination.
///
/// `RENAME_NOREPLACE` makes "restore must not overwrite" atomic; where the
/// kernel (or a seccomp filter) does not provide `renameat2`, the check-then-
/// rename fallback is the best available and still refuses in every case that
/// can be observed without a race.
fn rename_noreplace(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(target_os = "linux")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let from_c = CString::new(from.as_os_str().as_bytes())
            .map_err(|_| invalid("source path contains a NUL byte"))?;
        let to_c = CString::new(to.as_os_str().as_bytes())
            .map_err(|_| invalid("destination path contains a NUL byte"))?;
        let result = unsafe {
            libc::renameat2(
                libc::AT_FDCWD,
                from_c.as_ptr(),
                libc::AT_FDCWD,
                to_c.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        if result == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(libc::ENOSYS) {
            return Err(error);
        }
    }
    if to.symlink_metadata().is_ok() {
        return Err(io::Error::from(io::ErrorKind::AlreadyExists));
    }
    std::fs::rename(from, to)
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn deleted_at() -> u64 {
        1_800_000_000
    }

    /// A temp directory standing in for one filesystem mounted at `/fs/tank`.
    fn filesystem() -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("docs")).unwrap();
        root
    }

    fn trash_of(root: &Path) -> PathBuf {
        trash_root_at(&mount_root(root, &root.join("docs/file.txt")).unwrap())
    }

    #[test]
    fn id_round_trips_into_metadata_and_out_again() {
        let root = filesystem();
        let target = root.path().join("docs/report.txt");
        std::fs::write(&target, b"hello").unwrap();

        let record = move_to_trash(root.path(), &target, "alice", deleted_at()).unwrap();

        // The id names a directory, is shaped like `<stamp>-<unique>`, and the
        // payload moved out of the live tree intact.
        assert!(valid_id(&record.id));
        let stamp = chrono::DateTime::<chrono::Utc>::from_timestamp(deleted_at() as i64, 0)
            .unwrap()
            .format("%Y%m%dT%H%M%SZ")
            .to_string();
        assert!(record.id.starts_with(&stamp), "{}", record.id);
        assert_eq!(record.id.len(), stamp.len() + 1 + 8);
        assert!(!target.exists());
        let entry_dir = trash_of(root.path()).join(&record.id);
        assert!(entry_dir.is_dir());
        assert_eq!(
            std::fs::read(entry_dir.join("report.txt")).unwrap(),
            b"hello"
        );

        // The record survives a JSON round-trip and maps id -> original path.
        let raw = std::fs::read(entry_dir.join(META_FILE_NAME)).unwrap();
        let parsed: TrashEntry = serde_json::from_slice(&raw).unwrap();
        assert_eq!(parsed, record);
        assert_eq!(parsed.original_path, target.to_string_lossy());
        assert_eq!(parsed.name, "report.txt");
        assert_eq!(parsed.stored_name, "report.txt");
        assert_eq!(parsed.kind, "file");
        assert_eq!(parsed.size, 5);
        assert_eq!(parsed.deleted_at, deleted_at());
        assert_eq!(parsed.deleted_by, "alice");
        assert!(!parsed.is_dir());

        // Listing and id lookup find the same record.
        let listing = list_trash(&trash_of(root.path()), 10);
        assert_eq!(listing.entries, vec![record.clone()]);
        assert!(!listing.truncated);
        let found = find_entry(&[trash_of(root.path())], &record.id).unwrap();
        assert_eq!(found.record, record);

        // And restoring puts the bytes back at the original name.
        let destination = restore_entry(&found, &root.path().join("docs"), &record.name).unwrap();
        assert_eq!(destination, target);
        assert_eq!(std::fs::read(&target).unwrap(), b"hello");
        assert!(!entry_dir.exists());
        assert!(list_trash(&trash_of(root.path()), 10).entries.is_empty());
    }

    #[test]
    fn directories_are_recorded_as_directories() {
        let root = filesystem();
        let target = root.path().join("docs/holiday");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("a.jpg"), b"x").unwrap();

        let record = move_to_trash(root.path(), &target, "bob", deleted_at()).unwrap();
        assert_eq!(record.kind, "dir");
        assert!(record.is_dir());
        assert_eq!(record.size, 0, "directories carry no size, like browse");
        assert!(!target.exists());

        let found = find_entry(&[trash_of(root.path())], &record.id).unwrap();
        restore_entry(&found, &root.path().join("docs"), &record.name).unwrap();
        assert_eq!(std::fs::read(target.join("a.jpg")).unwrap(), b"x");
    }

    #[test]
    fn an_item_named_like_the_record_keeps_its_bytes() {
        let root = filesystem();
        let target = root.path().join("docs").join(META_FILE_NAME);
        std::fs::write(&target, b"not a record").unwrap();

        let record = move_to_trash(root.path(), &target, "alice", deleted_at()).unwrap();
        assert_eq!(record.name, META_FILE_NAME);
        assert_eq!(record.stored_name, PAYLOAD_FALLBACK_NAME);
        // The record itself parses, and the payload is the original file.
        let entry_dir = trash_of(root.path()).join(&record.id);
        assert_eq!(read_record(&entry_dir).unwrap(), record);
        assert_eq!(
            std::fs::read(entry_dir.join(PAYLOAD_FALLBACK_NAME)).unwrap(),
            b"not a record"
        );
    }

    #[test]
    fn restore_refuses_a_name_that_is_taken_again() {
        let root = filesystem();
        let target = root.path().join("docs/report.txt");
        std::fs::write(&target, b"first").unwrap();
        let record = move_to_trash(root.path(), &target, "alice", deleted_at()).unwrap();
        // A new file with the same name appears at the original location.
        std::fs::write(&target, b"second").unwrap();

        let found = find_entry(&[trash_of(root.path())], &record.id).unwrap();
        let error = restore_entry(&found, &root.path().join("docs"), &record.name).unwrap_err();
        assert!(matches!(error, TrashError::NameTaken), "{error}");
        assert_eq!(
            std::fs::read(&target).unwrap(),
            b"second",
            "not overwritten"
        );
        // The entry is still in the bin, so the operator can retry.
        assert!(find_entry(&[trash_of(root.path())], &record.id).is_some());
    }

    #[test]
    fn restore_refuses_a_parent_that_is_gone() {
        let root = filesystem();
        // `docs` stands in for the filesystem (so the bin lives in it), and the
        // deleted file sits one directory deeper: that directory is the one
        // that can disappear.
        let folder = root.path().join("docs/holiday");
        std::fs::create_dir(&folder).unwrap();
        let target = folder.join("report.txt");
        std::fs::write(&target, b"data").unwrap();
        let record = move_to_trash(root.path(), &target, "alice", deleted_at()).unwrap();
        std::fs::remove_dir(&folder).unwrap();

        let found = find_entry(&[trash_of(root.path())], &record.id).unwrap();
        let error = restore_entry(&found, &folder, &record.name).unwrap_err();
        assert!(matches!(error, TrashError::ParentMissing), "{error}");
        // The item is still safe in the bin; a restore can be retried once the
        // folder is back.
        std::fs::create_dir(&folder).unwrap();
        let found = find_entry(&[trash_of(root.path())], &record.id).unwrap();
        restore_entry(&found, &folder, &record.name).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"data");
    }

    #[test]
    fn restore_refuses_a_name_that_is_not_one_component() {
        let root = filesystem();
        let target = root.path().join("docs/report.txt");
        std::fs::write(&target, b"data").unwrap();
        let record = move_to_trash(root.path(), &target, "alice", deleted_at()).unwrap();
        let found = find_entry(&[trash_of(root.path())], &record.id).unwrap();

        for name in ["../escape", "a/b", "..", "."] {
            let error = restore_entry(&found, &root.path().join("docs"), name).unwrap_err();
            assert!(matches!(error, TrashError::InvalidName), "{name}: {error}");
        }
        // Nothing was created next to the filesystem root.
        assert!(!root.path().join("escape").exists());
    }

    #[test]
    fn a_crafted_id_never_names_a_path_outside_the_bin() {
        let root = filesystem();
        let target = root.path().join("docs/report.txt");
        std::fs::write(&target, b"data").unwrap();
        move_to_trash(root.path(), &target, "alice", deleted_at()).unwrap();

        for id in ["..", "../docs", "../../etc/passwd", "a/b", ".hidden", ""] {
            assert!(!valid_id(id), "{id} must not be a valid id");
            assert!(
                find_entry(&[trash_of(root.path())], id).is_none(),
                "{id} must not resolve"
            );
        }
        assert!(valid_id("20261210T203854Z-8f14e45f"));
    }

    #[test]
    fn trash_paths_are_recognised_and_bins_never_nest() {
        let root = filesystem();
        assert!(!is_trash_path(root.path(), &root.path().join("docs/a")));
        assert!(is_trash_path(
            root.path(),
            &root.path().join(TRASH_DIR_NAME)
        ));
        assert!(is_trash_path(
            root.path(),
            &root.path().join(TRASH_DIR_NAME).join("id/file")
        ));
        assert!(
            is_trash_path(root.path(), Path::new("/etc/passwd")),
            "a path outside the root is never treated as a live path"
        );

        // Deleting the bin into itself is refused, so no id can move the bin.
        let bin = root.path().join(TRASH_DIR_NAME);
        std::fs::create_dir(&bin).unwrap();
        let error = move_to_trash(root.path(), &bin, "alice", deleted_at()).unwrap_err();
        assert!(matches!(error, TrashError::InsideTrash), "{error}");
        assert!(bin.is_dir());
    }

    #[test]
    fn a_half_written_entry_is_skipped_not_fatal() {
        let root = filesystem();
        let bin = trash_of(root.path());

        // Metadata without a payload: what a crash between the two writes
        // leaves behind.
        let orphan = bin.join("20260101T000000Z-deadbeef");
        std::fs::create_dir_all(&orphan).unwrap();
        std::fs::write(
            orphan.join(META_FILE_NAME),
            serde_json::to_vec(&TrashEntry {
                id: "20260101T000000Z-deadbeef".to_string(),
                name: "gone.txt".to_string(),
                original_path: root.path().join("docs/gone.txt").display().to_string(),
                stored_name: "gone.txt".to_string(),
                kind: "file".to_string(),
                size: 3,
                deleted_at: 1_767_225_600,
                deleted_by: "alice".to_string(),
            })
            .unwrap(),
        )
        .unwrap();
        // A directory with no record at all, and a stray junk name.
        std::fs::create_dir_all(bin.join("not-an-id!")).unwrap();
        std::fs::create_dir_all(bin.join("20260101T000000Z-cafebabe")).unwrap();

        let listing = list_trash(&bin, 10);
        assert!(listing.entries.is_empty(), "{:?}", listing.entries);
        assert!(find_entry(std::slice::from_ref(&bin), "20260101T000000Z-deadbeef").is_none());

        // Listing a bin that does not exist is empty, not an error.
        assert!(
            list_trash(&root.path().join("missing"), 10)
                .entries
                .is_empty()
        );
        // …and emptying one is a no-op.
        assert_eq!(empty_trash(&root.path().join("missing")).unwrap(), 0);
    }

    #[test]
    fn listing_is_newest_first_and_bounded() {
        let root = filesystem();
        for (index, name) in ["a.txt", "b.txt", "c.txt"].iter().enumerate() {
            let target = root.path().join("docs").join(name);
            std::fs::write(&target, b"x").unwrap();
            move_to_trash(root.path(), &target, "alice", deleted_at() + index as u64).unwrap();
        }
        let bin = trash_of(root.path());
        let listing = list_trash(&bin, 10);
        assert_eq!(listing.entries.len(), 3);
        assert!(!listing.truncated);
        assert!(
            listing
                .entries
                .windows(2)
                .all(|pair| pair[0].deleted_at >= pair[1].deleted_at)
        );

        let bounded = list_trash(&bin, 2);
        assert_eq!(bounded.entries.len(), 2);
        assert!(bounded.truncated);
    }

    #[test]
    fn empty_removes_every_child_of_the_bin() {
        let root = filesystem();
        for name in ["a.txt", "b"] {
            let target = root.path().join("docs").join(name);
            if name == "b" {
                std::fs::create_dir(&target).unwrap();
                std::fs::write(target.join("inner.txt"), b"x").unwrap();
            } else {
                std::fs::write(&target, b"x").unwrap();
            }
            move_to_trash(root.path(), &target, "alice", deleted_at()).unwrap();
        }
        let bin = trash_of(root.path());
        assert_eq!(empty_trash(&bin).unwrap(), 2);
        assert!(list_trash(&bin, 10).entries.is_empty());
        assert!(root.path().join("docs").is_dir());
    }

    #[test]
    fn purge_removes_only_the_named_entry_and_its_sibling_still_restores() {
        let root = filesystem();
        let bin = trash_of(root.path());
        let mut records = Vec::new();
        for (name, bytes) in [
            ("keep.txt", b"keep".as_slice()),
            ("drop.txt", b"drop".as_slice()),
        ] {
            let target = root.path().join("docs").join(name);
            std::fs::write(&target, bytes).unwrap();
            records.push(move_to_trash(root.path(), &target, "alice", deleted_at()).unwrap());
        }
        let keep = records
            .iter()
            .find(|r| r.name == "keep.txt")
            .unwrap()
            .clone();
        let drop = records
            .iter()
            .find(|r| r.name == "drop.txt")
            .unwrap()
            .clone();

        // Purge exactly one entry, through the same lookup the API uses.
        let found = find_entry(std::slice::from_ref(&bin), &drop.id).unwrap();
        purge_entry(&found).unwrap();

        // Exactly that directory is gone.
        assert!(!bin.join(&drop.id).exists(), "the purged entry is gone");
        // The sibling still lists...
        let listing = list_trash(&bin, 10);
        assert_eq!(listing.entries.len(), 1, "{:?}", listing.entries);
        assert_eq!(listing.entries[0].id, keep.id);
        // ...and it is intact on disk, not merely visible in the listing: its
        // payload still restores, byte for byte.
        assert!(
            bin.join(&keep.id).is_dir(),
            "the sibling entry directory is untouched"
        );
        let sibling = find_entry(std::slice::from_ref(&bin), &keep.id).unwrap();
        let restored = restore_entry(&sibling, &root.path().join("docs"), "keep.txt").unwrap();
        assert_eq!(std::fs::read(restored).unwrap(), b"keep");
        // The purged item can never be restored, and the restored one left the bin.
        assert!(find_entry(std::slice::from_ref(&bin), &drop.id).is_none());
        assert!(!bin.join(&keep.id).exists());
        assert!(list_trash(&bin, 10).entries.is_empty());
    }

    #[test]
    fn purge_refuses_a_record_whose_id_is_not_one_component() {
        let root = filesystem();
        let target = root.path().join("docs/report.txt");
        std::fs::write(&target, b"data").unwrap();
        let record = move_to_trash(root.path(), &target, "alice", deleted_at()).unwrap();
        let bin = trash_of(root.path());

        // A hand-edited (or in-memory) record is not trusted either: the id is
        // re-validated before it is joined onto the bin.
        for id in ["../docs", "a/b", "..", ""] {
            let doctored = FoundEntry {
                trash_root: bin.clone(),
                record: TrashEntry {
                    id: id.to_string(),
                    ..record.clone()
                },
            };
            assert!(
                matches!(purge_entry(&doctored), Err(TrashError::InvalidId)),
                "{id:?} must be refused"
            );
        }
        // None of those attempts deleted anything.
        assert!(find_entry(std::slice::from_ref(&bin), &record.id).is_some());
        assert!(root.path().join("docs").is_dir());
    }

    #[test]
    fn a_bin_below_a_nested_mount_stays_on_that_mount() {
        // Two "filesystems" made from temp dirs: the same shape as /fs/<a> and
        // /fs/<b> read through `files_root` = the temp root.
        let container = tempfile::tempdir().unwrap();
        let first = container.path().join("first");
        let second = container.path().join("second");
        std::fs::create_dir_all(first.join("docs")).unwrap();
        std::fs::create_dir_all(second.join("docs")).unwrap();

        let target = second.join("docs/file.txt");
        std::fs::write(&target, b"x").unwrap();
        let record = move_to_trash(container.path(), &target, "alice", deleted_at()).unwrap();
        // The item went to its own filesystem's bin, not to the container's.
        assert!(!first.join(TRASH_DIR_NAME).exists());
        assert!(second.join(TRASH_DIR_NAME).join(&record.id).is_dir());
    }
}
