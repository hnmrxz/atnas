//! ZIP creation and extraction behind the Files API.
//!
//! Two endpoints use this module: `POST /api/files/archive` (compress a
//! selection into `<destination>/<name>.zip`) and
//! `POST /api/files/archive/extract` (unpack an archive into a directory).
//! Both run as background jobs; a multi-gigabyte compress must not hold an
//! HTTP request open.
//!
//! # Why extraction is the dangerous half
//!
//! An archive is attacker-controlled data even when the operator picked it: it
//! may arrive from a download, a USB stick or a colleague's machine. ZIP gives
//! an entry arbitrary text for its name, so a naive extractor that joins names
//! onto a directory hands out `zip-slip`:
//!
//! ```text
//! ../../../../etc/cron.d/pwn        path traversal
//! /etc/cron.d/pwn                   absolute path
//! C:\Windows\evil.dll               drive-relative path (Windows-authored)
//! link -> /etc/shadow               symlink entry, written then followed
//! a.txt, a.txt                      duplicate names, second one clobbers
//! 42.zip                            one entry declaring 4 GiB from 42 KiB
//! ```
//!
//! Everything below is built on one rule: **an entry name is data, never a
//! path**. [`sanitise_entry_name`] normalises a name into single path
//! components and refuses the escaping forms outright; [`plan_extraction`]
//! turns a whole central directory into a plan before a single byte is
//! written. Any hostile entry rejects the **whole archive** — a half-extracted
//! archive that silently dropped entries would misrepresent what the operator
//! got. Per-entry skips exist only for benign collisions (`overwrite: false`
//! and the file is already there).
//!
//! File writes then go through [`crate::file_boundary`]: the destination
//! directory is pinned once, every parent is created through a pinned
//! descriptor, and each file is opened at the pinned `O_NOFOLLOW` path with
//! `create_new` (or `O_NOFOLLOW|O_TRUNC` when the caller opted into
//! overwriting). A concurrent symlink swap therefore cannot redirect a write,
//! and the archive itself cannot create one: symlink entries are rejected.
//!
//! # Caps
//!
//! Every cap is a constant below and each one is reported with a message that
//! names the limit, so the UI can say what happened instead of "failed".
//! Creation and extraction share them on purpose: an archive ATNAS writes must
//! be one ATNAS will read back.
//!
//! # The recycle bin
//!
//! Creation streams into a sibling temporary file and the caller publishes it
//! by link (see `main.rs`). Cleanup uses `std::fs::remove_file` on the pinned
//! descriptor path — the recycle bin only intercepts `DELETE /api/files`, so a
//! half-written temporary archive never appears in the bin.

use std::collections::BTreeSet;
use std::io;
use std::path::{Path, PathBuf};

use async_zip::base::read1::{ZipOptions, seek::ZipArchiveReader};
use futures_util::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::compat::TokioAsyncReadCompatExt;

use crate::file_boundary;

/// Most entries an archive may hold, in either direction.
///
/// A photo folder can exceed this, so it is a deliberate product limit rather
/// than a technical one: extracting 25 000 entries from a browser tab is an
/// operation the UI cannot report on usefully, and a hostile archive should not
/// get to spend minutes creating files before anything looks wrong.
pub const MAX_ENTRIES: usize = 5_000;

/// Largest single entry, uncompressed. Larger files belong in a copy job.
pub const MAX_ENTRY_BYTES: u64 = 8 * 1024 * 1024 * 1024;

/// Largest total expansion of one archive, uncompressed.
pub const MAX_TOTAL_BYTES: u64 = 64 * 1024 * 1024 * 1024;

/// Largest accepted archive file on disk.
pub const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024 * 1024;

/// Longest archive entry name, in bytes, including separators.
pub const MAX_NAME_BYTES: usize = 1024;

/// Longest single entry name component, in bytes (`NAME_MAX - 1`, leaving room
/// for the staging suffix batch rename adds).
pub const MAX_NAME_COMPONENT_BYTES: usize = 255;

/// Deepest entry path, in components.
pub const MAX_DEPTH: usize = 32;

/// Declared-expansion ceiling for one entry. A deflate bomb (42.zip) declares
/// ratios in the thousands; text logs can exceed 100:1 legitimately, so the
/// ratio only applies above [`RATIO_FLOOR_BYTES`].
pub const MAX_COMPRESSION_RATIO: u64 = 200;

/// Below this declared size a high ratio is just a small, highly compressible
/// file (a few KiB of zeroes), not a bomb.
pub const RATIO_FLOOR_BYTES: u64 = 64 * 1024 * 1024;

/// Chunk size for streaming entry payloads. Big enough to keep syscall overhead
/// and progress updates sane, small enough that a stalled entry shows progress.
const CHUNK_BYTES: usize = 256 * 1024;

/// The recycle bin directory name. An entry may not create or replace it: the
/// bin lives at the mount root, and an archive that plants
/// `.atnas-trash/…/entry.json` next to real deletions would corrupt the
/// restore path.
const TRASH_DIR_NAME: &str = crate::file_trash::TRASH_DIR_NAME;

/// What one archive operation reports back to the caller.
#[derive(Debug, thiserror::Error)]
pub enum ArchiveError {
    /// One entry is unacceptable. `reason` is a short phrase that completes
    /// "archive entry '<name>' …" — the message the operator reads.
    #[error("archive entry '{entry}' {reason}")]
    Entry { entry: String, reason: String },
    /// The archive as a whole is unacceptable, or the operation failed.
    #[error("{0}")]
    Invalid(String),
    /// An I/O failure while reading, writing or creating a directory.
    #[error("{0}")]
    Io(String),
}

impl ArchiveError {
    fn entry(entry: impl Into<String>, reason: impl Into<String>) -> Self {
        Self::Entry {
            entry: entry.into(),
            reason: reason.into(),
        }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::Invalid(message.into())
    }

    fn io(context: &str, error: io::Error) -> Self {
        Self::Io(format!("{context}: {error}"))
    }
}

/// One entry exactly as the archive's central directory declares it. Every
/// field is untrusted data.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeclaredEntry {
    pub name: String,
    /// Unix mode says `S_IFLNK`.
    pub is_symlink: bool,
    /// Trailing separator or `S_IFDIR`.
    pub is_dir: bool,
    pub compressed_bytes: u64,
    pub uncompressed_bytes: u64,
}

/// A name proven to stay inside the extraction root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SafeName {
    /// Normalised components, each a single non-`.` non-`..` name.
    pub components: Vec<String>,
    /// The normalised path as reported to the operator (`a/b/c.txt`).
    pub display: String,
}

/// One entry scheduled for writing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlannedEntry {
    /// Index in the archive's central directory.
    pub index: usize,
    /// Raw entry name, for reports.
    pub name: String,
    pub components: Vec<String>,
    pub is_dir: bool,
    /// Declared uncompressed size; re-checked against the local header while
    /// copying, because a central directory may understate it.
    pub bytes: u64,
    /// `true` when the destination already holds a file at this path and the
    /// caller did not opt into overwriting; the writer reports it instead of
    /// touching it.
    pub skip: bool,
}

/// The whole archive, checked, before anything is created on disk.
#[derive(Debug, Default)]
pub struct ExtractionPlan {
    pub entries: Vec<PlannedEntry>,
    /// Entries skipped because a file already exists at the destination.
    pub skipped: Vec<String>,
    /// Directories the archive will create (explicit directory entries).
    pub dirs: usize,
    /// Declared uncompressed bytes for entries this plan will write.
    pub bytes: u64,
}

impl ExtractionPlan {
    /// Files the plan will write.
    #[cfg(test)]
    pub fn files(&self) -> usize {
        self.entries
            .iter()
            .filter(|entry| !entry.is_dir && !entry.skip)
            .count()
    }
}

/// What one extraction did.
#[derive(Debug, Default)]
pub struct ExtractOutcome {
    pub files: usize,
    pub dirs: usize,
    pub bytes: u64,
    /// Human-readable lines for files that were not written because they
    /// already existed (or because a directory sits in their place).
    pub skipped: Vec<String>,
}

/// What one creation did.
#[derive(Debug, Default)]
pub struct CreateOutcome {
    pub files: usize,
    pub dirs: usize,
    pub bytes: u64,
    /// Entries that were left out of the archive, with the reason. Symlinks are
    /// deliberately not followed into an archive: the link would either point
    /// at something outside the selection or dangle at the destination.
    pub warnings: Vec<String>,
}

/// Normalise one archive entry name into safe components.
///
/// Accepted and normalised: `\` separators (Windows-authored archives), `.`
/// components and empty components (`a//b`). Refused: absolute names (`/x`,
/// `C:\x`), `..` in any component, control characters (including NUL), empty
/// names, names that normalise to nothing, over-long names or components, and
/// anything inside the recycle bin.
pub fn sanitise_entry_name(raw: &str) -> Result<SafeName, ArchiveError> {
    let entry = || raw.to_string();
    if raw.is_empty() || raw == "/" || raw == "\\" {
        return Err(ArchiveError::entry(entry(), "is empty"));
    }
    if raw.chars().any(|c| c.is_control()) {
        return Err(ArchiveError::entry(
            entry(),
            "contains control characters, which cannot be represented safely",
        ));
    }
    // A trailing separator marks a directory; strip it before normalising so
    // `dir/` and `dir` reach the same duplicate check.
    let trimmed = raw.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return Err(ArchiveError::entry(
            entry(),
            "names the extraction directory itself",
        ));
    }
    // Check absoluteness before replacing separators so a leading backslash
    // (Windows UNC-ish authoring) is caught too.
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return Err(ArchiveError::entry(entry(), "is an absolute path"));
    }
    let normalised = trimmed.replace('\\', "/");
    if normalised.len() > MAX_NAME_BYTES {
        return Err(ArchiveError::entry(
            entry(),
            format!("is longer than {MAX_NAME_BYTES} bytes"),
        ));
    }
    let mut components: Vec<String> = Vec::new();
    for component in normalised.split('/') {
        match component {
            "" | "." => continue,
            ".." => {
                return Err(ArchiveError::entry(
                    entry(),
                    "escapes the destination (path traversal)",
                ));
            }
            name => {
                // `C:` as the first component is a drive-relative path, not a
                // directory named "C:".
                if components.is_empty()
                    && name.len() == 2
                    && name.ends_with(':')
                    && name.starts_with(|c: char| c.is_ascii_alphabetic())
                {
                    return Err(ArchiveError::entry(entry(), "is an absolute path"));
                }
                if name.len() > MAX_NAME_COMPONENT_BYTES {
                    return Err(ArchiveError::entry(
                        entry(),
                        format!("has a component longer than {MAX_NAME_COMPONENT_BYTES} bytes"),
                    ));
                }
                if name == TRASH_DIR_NAME {
                    return Err(ArchiveError::entry(
                        entry(),
                        "targets the recycle bin, which archives may not write into",
                    ));
                }
                components.push(name.to_string());
            }
        }
    }
    if components.is_empty() {
        return Err(ArchiveError::entry(
            entry(),
            "names the extraction directory itself",
        ));
    }
    if components.len() > MAX_DEPTH {
        return Err(ArchiveError::entry(
            entry(),
            format!("is nested deeper than {MAX_DEPTH} levels"),
        ));
    }
    Ok(SafeName {
        display: components.join("/"),
        components,
    })
}

/// Validate one path component of an archive ATNAS writes.
///
/// Creation is not the dangerous direction, but ATNAS's own extractor
/// normalises `\` to a separator and refuses control characters. Refusing to
/// write such a name keeps "compress then extract here" an exact round trip.
pub fn validate_source_component(name: &str) -> Result<(), ArchiveError> {
    if name.is_empty() || name == "." || name == ".." {
        return Err(ArchiveError::invalid(format!(
            "cannot archive a file named '{name}'"
        )));
    }
    if name.chars().any(|c| c.is_control()) {
        return Err(ArchiveError::invalid(format!(
            "cannot archive '{name}': the name contains control characters"
        )));
    }
    if name.contains('/') || name.contains('\\') {
        return Err(ArchiveError::invalid(format!(
            "cannot archive '{name}': the name contains a path separator"
        )));
    }
    if name.len() > MAX_NAME_COMPONENT_BYTES {
        return Err(ArchiveError::invalid(format!(
            "cannot archive a name longer than {MAX_NAME_COMPONENT_BYTES} bytes"
        )));
    }
    Ok(())
}

/// The validated name of the archive file itself. Returns the name with `.zip`
/// appended when the caller omitted the extension.
pub fn archive_file_name(requested: &str) -> Result<String, ArchiveError> {
    let name = requested.trim();
    if name.is_empty() {
        return Err(ArchiveError::invalid("an archive name is required"));
    }
    if name
        .chars()
        .any(|c| c.is_control() || c == '/' || c == '\\')
    {
        return Err(ArchiveError::invalid(
            "the archive name must be a single file name",
        ));
    }
    if name == "." || name == ".." || name == TRASH_DIR_NAME {
        return Err(ArchiveError::invalid("that archive name is not allowed"));
    }
    let name = if name.to_ascii_lowercase().ends_with(".zip") {
        name.to_string()
    } else {
        format!("{name}.zip")
    };
    if name.len() > MAX_NAME_COMPONENT_BYTES {
        return Err(ArchiveError::invalid(format!(
            "the archive name must be at most {MAX_NAME_COMPONENT_BYTES} bytes"
        )));
    }
    Ok(name)
}

/// The caps one extraction runs under. Production uses [`Default`]; tests
/// shrink a single field to exercise a stop condition without building a
/// 5 000-entry archive.
#[derive(Debug, Clone, Copy)]
pub struct ArchiveLimits {
    pub max_entries: usize,
    pub max_entry_bytes: u64,
    pub max_total_bytes: u64,
    pub max_archive_bytes: u64,
    pub max_compression_ratio: u64,
}

impl Default for ArchiveLimits {
    fn default() -> Self {
        Self {
            max_entries: MAX_ENTRIES,
            max_entry_bytes: MAX_ENTRY_BYTES,
            max_total_bytes: MAX_TOTAL_BYTES,
            max_archive_bytes: MAX_ARCHIVE_BYTES,
            max_compression_ratio: MAX_COMPRESSION_RATIO,
        }
    }
}

/// Build the extraction plan for a whole central directory, or refuse the
/// archive.
///
/// The order matters: count and size caps are checked before names so a bomb
/// is reported as a bomb, and every name is normalised before duplicate
/// detection so `a/../a.txt` cannot hide a collision with `a.txt`.
///
/// `exists` is called with the candidate absolute destination path and decides
/// whether a file already sits there. Directories are never skipped: merging
/// into an existing tree is what extracting a folder archive means.
pub fn plan_extraction(
    declared: &[DeclaredEntry],
    destination: &Path,
    overwrite: bool,
    limits: ArchiveLimits,
    exists: &mut dyn FnMut(&Path) -> bool,
) -> Result<ExtractionPlan, ArchiveError> {
    if declared.len() > limits.max_entries {
        return Err(ArchiveError::invalid(format!(
            "archive declares {} entries; the limit is {}",
            declared.len(),
            limits.max_entries
        )));
    }

    let mut plan = ExtractionPlan::default();
    let mut seen: BTreeSet<Vec<String>> = BTreeSet::new();
    let mut declared_total = 0u64;

    for (index, entry) in declared.iter().enumerate() {
        if entry.is_symlink {
            return Err(ArchiveError::entry(
                entry.name.clone(),
                "is a symbolic link, which archives may not create",
            ));
        }
        let safe = sanitise_entry_name(&entry.name)?;
        if !seen.insert(safe.components.clone()) {
            return Err(ArchiveError::entry(
                entry.name.clone(),
                format!(
                    "duplicates another entry ('{}'), so extracting it would be ambiguous",
                    safe.display
                ),
            ));
        }
        if entry.uncompressed_bytes > limits.max_entry_bytes {
            return Err(ArchiveError::entry(
                entry.name.clone(),
                format!(
                    "is larger than the {} byte per-file limit",
                    limits.max_entry_bytes
                ),
            ));
        }
        // A deflate bomb: a small entry that declares a huge expansion. Small
        // highly-compressible files are normal, so the ratio only counts above
        // the floor.
        if entry.uncompressed_bytes > RATIO_FLOOR_BYTES
            && entry.compressed_bytes > 0
            && entry.uncompressed_bytes / entry.compressed_bytes > limits.max_compression_ratio
        {
            return Err(ArchiveError::entry(
                entry.name.clone(),
                format!(
                    "declares a compression ratio above {}:1, which looks like a decompression bomb",
                    limits.max_compression_ratio
                ),
            ));
        }
        declared_total = declared_total.saturating_add(entry.uncompressed_bytes);
        if declared_total > limits.max_total_bytes {
            return Err(ArchiveError::invalid(format!(
                "archive expands to more than the {} byte limit",
                limits.max_total_bytes
            )));
        }

        let is_dir = entry.is_dir;
        let skip = if is_dir || overwrite {
            false
        } else {
            let candidate = join_components(destination, &safe.components);
            // `symlink_metadata` (not `exists`) so a dangling symlink counts as
            // occupied: writing "through" it would be the zip-slip we are here
            // to prevent.
            exists(&candidate)
        };

        if skip {
            plan.skipped.push(safe.display.clone());
        } else {
            plan.bytes = plan.bytes.saturating_add(entry.uncompressed_bytes);
        }
        if is_dir {
            plan.dirs += 1;
        }
        plan.entries.push(PlannedEntry {
            index,
            name: entry.name.clone(),
            components: safe.components,
            is_dir,
            bytes: entry.uncompressed_bytes,
            skip,
        });
    }

    // A file entry that is also an ancestor of another entry (`a` plus `a/b`)
    // cannot be created: the second write would need `a` to be a directory.
    let files: BTreeSet<Vec<String>> = plan
        .entries
        .iter()
        .filter(|entry| !entry.is_dir)
        .map(|entry| entry.components.clone())
        .collect();
    for entry in &plan.entries {
        for depth in 1..entry.components.len() {
            if files.contains(&entry.components[..depth]) {
                return Err(ArchiveError::entry(
                    entry.name.clone(),
                    format!(
                        "is nested under an entry that is a file ('{}')",
                        entry.components[..depth].join("/")
                    ),
                ));
            }
        }
    }

    Ok(plan)
}

/// Join validated components onto a root. Components never contain a
/// separator, so this cannot leave `root`.
fn join_components(root: &Path, components: &[String]) -> PathBuf {
    let mut path = root.to_path_buf();
    for component in components {
        path.push(component);
    }
    path
}

/// Progress for one archive job: the entry now being written, and how many
/// payload bytes that entry contributed.
#[derive(Debug, Clone)]
pub struct ArchiveProgress {
    pub current: String,
    pub bytes: u64,
    /// Set once when the operation knows how much work is ahead (the plan's
    /// declared size); None for every later update.
    pub total: Option<u64>,
}

fn read_options(limits: ArchiveLimits) -> ZipOptions {
    ZipOptions {
        // Bound the payload of any single entry at the reader level too, in
        // case a central directory understates a size.
        max_uncompressed_size_per_file: limits.max_entry_bytes,
        max_compressed_size_per_file: limits.max_total_bytes,
        max_extra_field_size_per_file: 4 * 1024,
        max_extra_field_num_per_file: 16,
        // Deliberately looser than `MAX_ENTRIES`: the count limit is checked
        // after opening so the operator reads "the limit is 5000", not a
        // library error. The central directory itself stays bounded.
        max_cd_num_files: 64 * 1024,
        max_cd_num_files_load: 64 * 1024,
        max_cd_size_in_bytes: 16 * 1024 * 1024,
        ..ZipOptions::untrusted()
    }
}

/// Cheap synchronous check that `path` looks like a ZIP archive.
///
/// Why this exists separately from `extract_zip`: the HTTP handler starts a job, and
/// a job that can only fail wastes the operator's time and buries the reason in the
/// job list. Reading the first four bytes costs one syscall and lets the caller refuse
/// with a 400 straight away. It is a *signature* check, not a full validation - a file
/// that starts with a ZIP header and is truncated still fails later, with a real error.
pub fn looks_like_zip(path: &std::path::Path) -> std::io::Result<bool> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut magic = [0u8; 4];
    match file.read_exact(&mut magic) {
        Ok(()) => Ok(matches!(
            magic,
            // Local file header, empty archive (end of central directory), and the
            // spanned/split archive marker.
            [0x50, 0x4b, 0x03, 0x04] | [0x50, 0x4b, 0x05, 0x06] | [0x50, 0x4b, 0x07, 0x08]
        )),
        // A file shorter than four bytes cannot be an archive.
        Err(ref e) if e.kind() == std::io::ErrorKind::UnexpectedEof => Ok(false),
        Err(e) => Err(e),
    }
}

/// Extract `archive` into `destination`.
///
/// The archive is planned in full before anything is written; a hostile entry
/// returns an error and leaves the destination untouched. Benign collisions
/// (a file already there, `overwrite: false`) are skipped and reported.
pub async fn extract_zip(
    archive: &Path,
    destination: &Path,
    overwrite: bool,
    limits: ArchiveLimits,
    progress: &mut (dyn FnMut(ArchiveProgress) + Send),
) -> Result<ExtractOutcome, ArchiveError> {
    let metadata = std::fs::symlink_metadata(archive)
        .map_err(|e| ArchiveError::io(&format!("stat {}", archive.display()), e))?;
    if !metadata.is_file() {
        return Err(ArchiveError::invalid("the archive is not a regular file"));
    }
    if metadata.len() > limits.max_archive_bytes {
        return Err(ArchiveError::invalid(format!(
            "the archive is larger than the {} byte limit",
            limits.max_archive_bytes
        )));
    }
    // The handler canonicalizes the destination, so pinning it proves nothing
    // in its ancestry is a symlink; the archive is pinned the same way so a
    // swap cannot point the reader at another file after the checks above.
    file_boundary::pin_directory(destination)
        .map_err(|e| ArchiveError::io(&format!("open {}", destination.display()), e))?;
    let (_archive_pin, pinned_archive) = file_boundary::pin_parent(archive)
        .map_err(|e| ArchiveError::io(&format!("open {}", archive.display()), e))?;

    let file = tokio::fs::File::open(&pinned_archive)
        .await
        .map_err(|e| ArchiveError::io(&format!("open {}", archive.display()), e))?;
    let mut zip = ZipArchiveReader::open_with_options(
        tokio::io::BufReader::new(file).compat(),
        read_options(limits),
    )
    .await
    .map_err(|e| ArchiveError::invalid(format!("not a readable ZIP archive: {e}")))?;

    let mut declared = Vec::with_capacity(zip.cdrs().len());
    for cdr in zip.cdrs() {
        let name = match cdr.insecure_file_name.as_str() {
            Some(name) => name.to_string(),
            None => {
                return Err(ArchiveError::entry(
                    "<invalid UTF-8>",
                    "has a name that is not valid UTF-8",
                ));
            }
        };
        // The mode lives in the high half of the external attributes; 0 means
        // "no Unix mode", which is not a symlink.
        let mode = (cdr.cdrh.exter_attr >> 16) as u16;
        let kind = mode & 0o170000;
        declared.push(DeclaredEntry {
            is_symlink: kind == 0o120000,
            is_dir: name.ends_with('/') || kind == 0o040000,
            compressed_bytes: cdr.cdrh.compressed_size.into(),
            uncompressed_bytes: cdr.cdrh.uncompressed_size.into(),
            name,
        });
    }

    let plan = plan_extraction(&declared, destination, overwrite, limits, &mut |path| {
        std::fs::symlink_metadata(path).is_ok()
    })?;
    let mut outcome = ExtractOutcome {
        skipped: plan.skipped.clone(),
        ..ExtractOutcome::default()
    };
    // Tell the job how big the job actually is: the archive's own size is a
    // compression ratio away from what will appear on disk.
    progress(ArchiveProgress {
        current: String::new(),
        bytes: 0,
        total: Some(plan.bytes),
    });

    // Directories already proven to exist (or created) by this extraction, so a
    // 5 000-entry archive does not re-walk its parents 5 000 times.
    let mut ready: BTreeSet<Vec<String>> = BTreeSet::new();
    let mut buffer = vec![0u8; CHUNK_BYTES];
    let mut written_total = 0u64;

    for entry in &plan.entries {
        if entry.is_dir {
            ensure_directory(destination, &entry.components, &mut ready)?;
            outcome.dirs += 1;
            progress(ArchiveProgress {
                current: entry.name.clone(),
                bytes: 0,
                total: None,
            });
            continue;
        }
        if entry.skip {
            progress(ArchiveProgress {
                current: entry.name.clone(),
                bytes: 0,
                total: None,
            });
            continue;
        }
        let parent = &entry.components[..entry.components.len() - 1];
        ensure_directory(destination, parent, &mut ready)?;

        let mut reader = zip
            .file(entry.index)
            .await
            .map_err(|e| ArchiveError::invalid(format!("read '{}': {e}", entry.name)))?;
        // Re-read the size from the local header: zip64 and lying central
        // directories make the declared value advisory only.
        let size = reader
            .lf()
            .uncompressed_size()
            .map_err(|e| ArchiveError::invalid(format!("read '{}': {e}", entry.name)))?;
        if size > limits.max_entry_bytes {
            return Err(ArchiveError::entry(
                entry.name.clone(),
                format!(
                    "is larger than the {} byte per-file limit",
                    limits.max_entry_bytes
                ),
            ));
        }

        let target = join_components(destination, &entry.components);
        let (_parent_pin, _pinned_target) = file_boundary::pin_parent(&target)
            .map_err(|e| ArchiveError::io(&format!("open {}", target.display()), e))?;
        let file_name = entry
            .components
            .last()
            .expect("planned entry has a file name");
        let entry_name = std::ffi::OsStr::new(file_name);
        let opened = open_destination(&_parent_pin, entry_name, overwrite).await;
        let mut output = match opened {
            Ok(file) => file,
            Err(e) => {
                return Err(ArchiveError::io(&format!("create {}", target.display()), e));
            }
        };

        let mut entry_bytes = 0u64;
        loop {
            let read = reader
                .read(&mut buffer)
                .await
                .map_err(|e| ArchiveError::invalid(format!("read '{}': {e}", entry.name)))?;
            if read == 0 {
                break;
            }
            entry_bytes += read as u64;
            written_total += read as u64;
            if entry_bytes > limits.max_entry_bytes {
                return Err(ArchiveError::entry(
                    entry.name.clone(),
                    format!(
                        "grew beyond its declared size; the per-file limit is {}",
                        limits.max_entry_bytes
                    ),
                ));
            }
            if written_total > limits.max_total_bytes {
                return Err(ArchiveError::invalid(format!(
                    "extraction exceeded the {} byte total limit",
                    limits.max_total_bytes
                )));
            }
            tokio::io::AsyncWriteExt::write_all(&mut output, &buffer[..read])
                .await
                .map_err(|e| ArchiveError::io(&format!("write {}", target.display()), e))?;
            progress(ArchiveProgress {
                current: entry.name.clone(),
                bytes: read as u64,
                total: None,
            });
        }
        tokio::io::AsyncWriteExt::flush(&mut output)
            .await
            .map_err(|e| ArchiveError::io(&format!("write {}", target.display()), e))?;
        outcome.files += 1;
        outcome.bytes += entry_bytes;
    }

    Ok(outcome)
}

/// Open a fresh destination file without following a symlink at the final
/// component. This uses `openat` on the pinned parent descriptor rather than a
/// `/proc/self/fd` path: the descriptor-relative call is the same no-escape
/// guarantee and does not depend on resolving procfs magic links from the
/// extraction task. `O_EXCL` is what makes "never overwrite" true even against
/// a file that appeared after planning.
async fn open_destination(
    parent: &file_boundary::PinnedDirectory,
    name: &std::ffi::OsStr,
    overwrite: bool,
) -> io::Result<tokio::fs::File> {
    let file = parent.open_child_write(name, overwrite)?;
    Ok(tokio::fs::File::from_std(file))
}

/// Create (or verify) every directory in `components` below `destination`,
/// descriptor-relative so a symlink swapped in for an ancestor cannot redirect
/// the creation.
fn ensure_directory(
    destination: &Path,
    components: &[String],
    ready: &mut BTreeSet<Vec<String>>,
) -> Result<(), ArchiveError> {
    for depth in 1..=components.len() {
        let prefix = &components[..depth];
        if ready.contains(prefix) {
            continue;
        }
        let path = join_components(destination, prefix);
        let (_pin, _pinned) = file_boundary::pin_parent(&path)
            .map_err(|e| ArchiveError::io(&format!("open {}", path.display()), e))?;
        let name = prefix.last().expect("directory prefix is non-empty");
        let child_name = std::ffi::OsStr::new(name);
        match _pin.create_dir_child(child_name) {
            Ok(()) => {
                // The mkdir handler opens up new directories for SMB/NFS: the
                // engine runs as root, so a 0755 root-owned directory rejects
                // every write from the sharing layer (#519). Extraction has the
                // same problem, so the same fix.
                if let Err(e) = _pin.chmod_dir_child(child_name, 0o777) {
                    tracing::warn!(
                        "chmod 0777 {} failed: {e} — SMB/NFS writes into the extracted folder may be denied",
                        path.display()
                    );
                }
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(ArchiveError::io(&format!("create {}", path.display()), e)),
        }
        // `symlink_metadata` does not follow the final component, so a symlink
        // that appeared where a directory must be is caught here instead of
        // being written through.
        match _pin.child_is_dir(child_name) {
            Ok(true) => {}
            Ok(false) => {
                return Err(ArchiveError::entry(
                    prefix.join("/"),
                    "needs to be a directory, but the destination holds a file there",
                ));
            }
            Err(e) => return Err(ArchiveError::io(&format!("stat {}", path.display()), e)),
        }
        ready.insert(prefix.to_vec());
    }
    Ok(())
}

/// Write `sources` into a new ZIP at `temp_path`.
///
/// The caller owns publishing: this only produces a complete file at
/// `temp_path`, and removes it again if creation fails. `progress` receives the
/// entry name and the payload bytes just written.
pub async fn create_zip(
    sources: &[PathBuf],
    temp_path: &Path,
    limits: ArchiveLimits,
    progress: &mut (dyn FnMut(ArchiveProgress) + Send),
) -> Result<CreateOutcome, ArchiveError> {
    if sources.is_empty() {
        return Err(ArchiveError::invalid("nothing to compress"));
    }
    let (_temp_pin, pinned_temp) = file_boundary::pin_parent(temp_path)
        .map_err(|e| ArchiveError::io(&format!("open {}", temp_path.display()), e))?;

    let created = create_zip_inner(sources, &pinned_temp, limits, progress).await;
    match created {
        Ok(outcome) => Ok(outcome),
        Err(error) => {
            // Our own half-written temporary file: unlink it directly. The
            // recycle bin only intercepts DELETE /api/files, so this never
            // lands in the bin.
            let _ = std::fs::remove_file(&pinned_temp);
            Err(error)
        }
    }
}

async fn create_zip_inner(
    sources: &[PathBuf],
    pinned_temp: &Path,
    limits: ArchiveLimits,
    progress: &mut (dyn FnMut(ArchiveProgress) + Send),
) -> Result<CreateOutcome, ArchiveError> {
    use async_zip::{Compression, ZipEntryBuilder};

    let file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(pinned_temp)
        .await
        .map_err(|e| ArchiveError::io(&format!("create {}", pinned_temp.display()), e))?;
    let mut zip = async_zip::tokio::write::ZipFileWriter::with_tokio(file);

    let mut outcome = CreateOutcome::default();
    let mut written_total = 0u64;
    let mut roots: BTreeSet<String> = BTreeSet::new();

    for source in sources {
        let name = source
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| ArchiveError::invalid(format!("cannot archive {}", source.display())))?
            .to_string();
        validate_source_component(&name)?;
        if !roots.insert(name.clone()) {
            return Err(ArchiveError::invalid(format!(
                "two selected items are both named '{name}'"
            )));
        }
        let node = file_boundary::open_root_beneath(Path::new("/"), source)
            .map_err(|e| ArchiveError::io(&format!("open {}", source.display()), e))?;

        // Depth-first walk, descriptor-relative: every child is reopened from
        // its parent's descriptor, so a symlink swapped in for an ancestor
        // cannot slip outside the selection.
        let mut stack = vec![(node, name, 0usize)];
        while let Some((node, entry_name, depth)) = stack.pop() {
            if depth > MAX_DEPTH {
                return Err(ArchiveError::entry(
                    entry_name,
                    format!("is nested deeper than {MAX_DEPTH} levels"),
                ));
            }
            match node {
                file_boundary::BoundaryNode::File(file) => {
                    let size = file.metadata().map(|meta| meta.len()).unwrap_or(0);
                    if size > limits.max_entry_bytes {
                        return Err(ArchiveError::entry(
                            entry_name,
                            format!(
                                "is larger than the {} byte per-file limit",
                                limits.max_entry_bytes
                            ),
                        ));
                    }
                    written_total = written_total.saturating_add(size);
                    if written_total > limits.max_total_bytes {
                        return Err(ArchiveError::invalid(format!(
                            "the selection is larger than the {} byte limit",
                            limits.max_total_bytes
                        )));
                    }
                    let builder =
                        ZipEntryBuilder::new(entry_name.clone().into(), Compression::Deflate)
                            .unix_permissions(0o644);
                    let mut entry = zip
                        .write_entry_stream(builder)
                        .await
                        .map_err(|e| ArchiveError::io("write archive entry", io_error(e)))?;
                    let mut reader = tokio::fs::File::from_std(file);
                    let mut buffer = vec![0u8; CHUNK_BYTES];
                    loop {
                        use tokio::io::AsyncReadExt as _;
                        let read = reader
                            .read(&mut buffer)
                            .await
                            .map_err(|e| ArchiveError::io(&format!("read {entry_name}"), e))?;
                        if read == 0 {
                            break;
                        }
                        // `EntryStreamWriter` is a futures-io writer.
                        AsyncWriteExt::write_all(&mut entry, &buffer[..read])
                            .await
                            .map_err(|e| ArchiveError::io("write archive entry", e))?;
                        progress(ArchiveProgress {
                            current: entry_name.clone(),
                            bytes: read as u64,
                            total: None,
                        });
                    }
                    entry
                        .close()
                        .await
                        .map_err(|e| ArchiveError::io("write archive entry", io_error(e)))?;
                    outcome.files += 1;
                    outcome.bytes += size;
                }
                file_boundary::BoundaryNode::Directory(directory) => {
                    // Directory entries keep empty directories alive across the
                    // round trip; a file's parents are created on demand when
                    // extracting.
                    let builder =
                        ZipEntryBuilder::new(format!("{entry_name}/").into(), Compression::Stored)
                            .unix_permissions(0o755);
                    zip.write_entry_whole(builder, &[])
                        .await
                        .map_err(|e| ArchiveError::io("write archive entry", io_error(e)))?;
                    outcome.dirs += 1;
                    progress(ArchiveProgress {
                        current: format!("{entry_name}/"),
                        bytes: 0,
                        total: None,
                    });

                    let remaining = limits
                        .max_entries
                        .saturating_sub(outcome.files + outcome.dirs);
                    let mut names = match directory.entry_names(remaining) {
                        Ok(names) => names,
                        // `entry_names` stops at the limit instead of listing a
                        // directory with a million files; that is the same cap
                        // this module applies, so report it in its own words.
                        Err(e) if e.kind() == io::ErrorKind::InvalidData => {
                            return Err(ArchiveError::invalid(format!(
                                "the selection has more than {} entries; compress fewer items at once",
                                limits.max_entries
                            )));
                        }
                        Err(e) => {
                            return Err(ArchiveError::io(&format!("list {entry_name}"), e));
                        }
                    };
                    // Stable archive order: the same selection produces the
                    // same central directory every time.
                    names.sort();
                    for child in names {
                        let child_name = match child.to_str() {
                            Some(name) => name.to_string(),
                            None => {
                                outcome.warnings.push(format!(
                                    "skipped a name in {entry_name} that is not valid UTF-8"
                                ));
                                continue;
                            }
                        };
                        if let Err(error) = validate_source_component(&child_name) {
                            outcome
                                .warnings
                                .push(format!("skipped {entry_name}/{child_name}: {error}"));
                            continue;
                        }
                        match directory.open_child(&child) {
                            Ok(node) => {
                                stack.push((node, format!("{entry_name}/{child_name}"), depth + 1))
                            }
                            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                                // Removed while we walked: report, do not fail.
                                outcome
                                    .warnings
                                    .push(format!("{entry_name}/{child_name} disappeared"));
                            }
                            Err(_) => {
                                // A symlink, socket or device: not archived.
                                outcome.warnings.push(format!(
                                    "skipped {entry_name}/{child_name}: not a regular file or directory"
                                ));
                            }
                        }
                    }
                }
            }
            if outcome.files + outcome.dirs > limits.max_entries {
                return Err(ArchiveError::invalid(format!(
                    "the selection has more than {} entries; compress fewer items at once",
                    limits.max_entries
                )));
            }
        }
    }

    zip.close()
        .await
        .map_err(|e| ArchiveError::io("finish archive", io_error(e)))?;
    Ok(outcome)
}

/// `async_zip` errors are not `std::io::Error`; map the display text.
fn io_error(error: async_zip::error::ZipError) -> io::Error {
    io::Error::other(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_zip::{Compression, ZipEntryBuilder};

    fn limits() -> ArchiveLimits {
        ArchiveLimits::default()
    }

    /// Write a real ZIP on disk so the tests exercise the parser AV1 ships
    /// against, not a hand-rolled fixture.
    async fn write_zip(path: &Path, entries: &[(&str, &[u8], Option<u16>)]) {
        use async_zip::base::write::ZipFileWriter;
        let file = tokio::fs::File::create(path).await.unwrap();
        let mut zip = ZipFileWriter::with_tokio(file);
        for (name, data, mode) in entries {
            let mut builder = ZipEntryBuilder::new((*name).into(), Compression::Stored);
            if let Some(mode) = mode {
                builder = builder.unix_permissions(*mode);
            }
            zip.write_entry_whole(builder, data).await.unwrap();
        }
        // `close` returns the writer wrapped in a futures-io `Compat`, so the file is
        // released when that value drops. The previous version dropped it and moved on;
        // under parallel test load `extract_zip` could reopen the path before the writes
        // had landed and the test failed with "unable to locate the end of central
        // directory record" - a flake that reads like a bug in the extractor rather than
        // a missing fsync in a test helper. Closing first and fsyncing through a fresh
        // handle makes the helper's contract "the file is on disk when this returns".
        drop(zip.close().await.unwrap());
        if let Ok(handle) = tokio::fs::File::open(path).await {
            let _ = handle.sync_all().await;
        }
    }

    fn declared(name: &str) -> DeclaredEntry {
        DeclaredEntry {
            name: name.to_string(),
            is_symlink: false,
            is_dir: name.ends_with('/'),
            compressed_bytes: 10,
            uncompressed_bytes: 10,
        }
    }

    #[test]
    fn entry_names_are_normalised_inside_the_destination() {
        assert_eq!(
            sanitise_entry_name("docs/report.txt").unwrap().display,
            "docs/report.txt"
        );
        // Windows separators and duplicated separators are normalised, not
        // rejected: real archives are authored on other systems.
        assert_eq!(
            sanitise_entry_name("docs\\report.txt").unwrap().display,
            "docs/report.txt"
        );
        assert_eq!(sanitise_entry_name("a//b/./c").unwrap().display, "a/b/c");
        assert_eq!(
            sanitise_entry_name("folder/").unwrap().components,
            vec!["folder".to_string()]
        );
    }

    #[test]
    fn entry_names_that_escape_are_rejected() {
        for (name, needle) in [
            ("../evil", "escapes the destination"),
            ("docs/../../evil", "escapes the destination"),
            ("docs/..\\evil", "escapes the destination"),
            ("..", "escapes the destination"),
            ("/abs/evil", "absolute path"),
            ("\\abs\\evil", "absolute path"),
            ("C:\\evil", "absolute path"),
            ("C:/evil", "absolute path"),
            ("", "is empty"),
            ("/", "is empty"),
            ("a/\u{0}b", "control characters"),
            (".atnas-trash/2026/x", "recycle bin"),
        ] {
            let error = sanitise_entry_name(name).unwrap_err().to_string();
            assert!(
                error.contains(needle),
                "{name} -> {error} (expected {needle})"
            );
        }
    }

    #[test]
    fn entry_names_respect_length_and_depth_caps() {
        assert!(sanitise_entry_name(&"a".repeat(MAX_NAME_BYTES + 1)).is_err());
        assert!(sanitise_entry_name(&"a".repeat(MAX_NAME_COMPONENT_BYTES + 1)).is_err());
        assert!(sanitise_entry_name("a".repeat(MAX_NAME_COMPONENT_BYTES).as_str()).is_ok());
        let deep = (0..=MAX_DEPTH)
            .map(|i| format!("d{i}"))
            .collect::<Vec<_>>()
            .join("/");
        assert!(sanitise_entry_name(&deep).is_err());
    }

    #[test]
    fn plan_rejects_zip_slip_absolute_symlink_and_duplicates() {
        let dest = Path::new("/tmp/destination");
        let mut exists = |_: &Path| false;
        for entry in [
            declared("../evil"),
            declared("/abs/evil"),
            DeclaredEntry {
                is_symlink: true,
                ..declared("link")
            },
        ] {
            let error = plan_extraction(&[entry], dest, false, limits(), &mut exists)
                .unwrap_err()
                .to_string();
            assert!(
                error.contains("escapes the destination")
                    || error.contains("absolute path")
                    || error.contains("symbolic link"),
                "{error}"
            );
        }
        let error = plan_extraction(
            &[declared("a.txt"), declared("./a.txt")],
            dest,
            false,
            limits(),
            &mut exists,
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("duplicates another entry"), "{error}");
    }

    #[test]
    fn plan_enforces_count_size_and_bomb_caps() {
        let dest = Path::new("/tmp/destination");
        let mut exists = |_: &Path| false;

        let many: Vec<DeclaredEntry> = (0..MAX_ENTRIES + 1)
            .map(|i| declared(&format!("f{i}.txt")))
            .collect();
        let error = plan_extraction(&many, dest, false, limits(), &mut exists)
            .unwrap_err()
            .to_string();
        assert!(error.contains("entries; the limit is"), "{error}");

        let huge = DeclaredEntry {
            uncompressed_bytes: MAX_ENTRY_BYTES + 1,
            ..declared("huge.bin")
        };
        let error = plan_extraction(&[huge], dest, false, limits(), &mut exists)
            .unwrap_err()
            .to_string();
        assert!(error.contains("per-file limit"), "{error}");

        // 42.zip: 42 KiB declaring 4 GiB.
        let bomb = DeclaredEntry {
            compressed_bytes: 42 * 1024,
            uncompressed_bytes: 4 * 1024 * 1024 * 1024,
            ..declared("bomb.bin")
        };
        let error = plan_extraction(&[bomb], dest, false, limits(), &mut exists)
            .unwrap_err()
            .to_string();
        assert!(error.contains("decompression bomb"), "{error}");
    }

    #[test]
    fn plan_skips_existing_files_only_without_overwrite() {
        let dest = Path::new("/tmp/destination");
        let entries = [declared("keep.txt"), declared("new.txt")];
        let mut exists = |path: &Path| path.ends_with("keep.txt");

        let plan = plan_extraction(&entries, dest, false, limits(), &mut exists).unwrap();
        assert_eq!(plan.skipped, vec!["keep.txt".to_string()]);
        assert_eq!(plan.files(), 1);
        assert_eq!(plan.bytes, 10);

        let overwritten = plan_extraction(&entries, dest, true, limits(), &mut exists).unwrap();
        assert!(overwritten.skipped.is_empty());
        assert_eq!(overwritten.files(), 2);

        // Directories merge: an existing directory is not a skip.
        let mut dir_exists = |_: &Path| true;
        let dirs = plan_extraction(
            &[declared("folder/")],
            dest,
            false,
            limits(),
            &mut dir_exists,
        )
        .unwrap();
        assert!(dirs.skipped.is_empty());
    }

    #[test]
    fn plan_rejects_a_file_that_is_also_a_parent() {
        let dest = Path::new("/tmp/destination");
        let mut exists = |_: &Path| false;
        let error = plan_extraction(
            &[declared("a"), declared("a/b")],
            dest,
            false,
            limits(),
            &mut exists,
        )
        .unwrap_err()
        .to_string();
        assert!(
            error.contains("is nested under an entry that is a file"),
            "{error}"
        );
    }

    #[test]
    fn archive_names_stay_single_files() {
        assert_eq!(archive_file_name("backup").unwrap(), "backup.zip");
        assert_eq!(archive_file_name("backup.ZIP").unwrap(), "backup.ZIP");
        for bad in ["", "  ", "a/b", "a\\b", "../", ".", "..", ".atnas-trash"] {
            assert!(archive_file_name(bad).is_err(), "{bad} must be refused");
        }
    }

    #[tokio::test]
    async fn extraction_rejects_zip_slip_on_disk_and_writes_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let outside = tmp.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        let destination = tmp.path().join("dest");
        std::fs::create_dir(&destination).unwrap();
        let archive = tmp.path().join("evil.zip");
        write_zip(
            &archive,
            &[
                ("../evil", b"pwned", None),
                ("/abs/evil", b"pwned", None),
                ("link", b"/etc/passwd", Some(0o120777)),
            ],
        )
        .await;

        let error = extract_zip(&archive, &destination, false, limits(), &mut |_| {})
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("escapes the destination"), "{error}");
        assert!(!outside.join("evil").exists());
        assert!(!destination.join("evil").exists());
        assert!(
            std::fs::read_dir(&destination).unwrap().next().is_none(),
            "a refused archive must not leave anything behind"
        );
    }

    #[tokio::test]
    async fn extraction_rejects_symlink_and_absolute_entries_separately() {
        let tmp = tempfile::tempdir().unwrap();
        let destination = tmp.path().join("dest");
        std::fs::create_dir(&destination).unwrap();

        let symlink_zip = tmp.path().join("symlink.zip");
        write_zip(&symlink_zip, &[("link", b"/etc/passwd", Some(0o120777))]).await;
        let error = extract_zip(&symlink_zip, &destination, false, limits(), &mut |_| {})
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("symbolic link"), "{error}");

        let absolute_zip = tmp.path().join("absolute.zip");
        write_zip(&absolute_zip, &[("/abs/evil", b"pwned", None)]).await;
        let error = extract_zip(&absolute_zip, &destination, false, limits(), &mut |_| {})
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("absolute path"), "{error}");
    }

    #[tokio::test]
    async fn extraction_rejects_an_entry_flood() {
        let tmp = tempfile::tempdir().unwrap();
        let destination = tmp.path().join("dest");
        std::fs::create_dir(&destination).unwrap();
        let archive = tmp.path().join("flood.zip");

        // 10 000 entries, above the 5 000 cap.
        let names: Vec<String> = (0..10_000).map(|i| format!("f{i}.txt")).collect();
        {
            use async_zip::base::write::ZipFileWriter;
            let file = tokio::fs::File::create(&archive).await.unwrap();
            let mut zip = ZipFileWriter::with_tokio(file);
            for name in &names {
                let builder = ZipEntryBuilder::new(name.clone().into(), Compression::Stored);
                zip.write_entry_whole(builder, b"").await.unwrap();
            }
            zip.close().await.unwrap();
        }

        let error = extract_zip(&archive, &destination, false, limits(), &mut |_| {})
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("entries; the limit is 5000"), "{error}");
        assert!(std::fs::read_dir(&destination).unwrap().next().is_none());
    }

    #[tokio::test]
    async fn extraction_skips_existing_files_until_overwrite_is_granted() {
        let tmp = tempfile::tempdir().unwrap();
        let destination = tmp.path().join("dest");
        std::fs::create_dir(&destination).unwrap();
        std::fs::write(destination.join("a.txt"), b"old").unwrap();
        let archive = tmp.path().join("a.zip");
        write_zip(
            &archive,
            &[("a.txt", b"new", None), ("b.txt", b"new", None)],
        )
        .await;

        let outcome = extract_zip(&archive, &destination, false, limits(), &mut |_| {})
            .await
            .unwrap();
        assert_eq!(outcome.skipped, vec!["a.txt".to_string()]);
        assert_eq!(std::fs::read(destination.join("a.txt")).unwrap(), b"old");
        assert_eq!(std::fs::read(destination.join("b.txt")).unwrap(), b"new");

        let outcome = extract_zip(&archive, &destination, true, limits(), &mut |_| {})
            .await
            .unwrap();
        assert!(outcome.skipped.is_empty());
        assert_eq!(outcome.files, 2);
        assert_eq!(std::fs::read(destination.join("a.txt")).unwrap(), b"new");
    }

    #[tokio::test]
    async fn extraction_never_writes_through_an_existing_symlink() {
        let tmp = tempfile::tempdir().unwrap();
        let destination = tmp.path().join("dest");
        std::fs::create_dir(&destination).unwrap();
        let secret = tmp.path().join("secret");
        std::fs::write(&secret, b"do not touch").unwrap();
        std::os::unix::fs::symlink(&secret, destination.join("a.txt")).unwrap();
        let archive = tmp.path().join("a.zip");
        write_zip(&archive, &[("a.txt", b"new", None)]).await;

        // Without overwrite the existing (symlinked) path is skipped…
        let outcome = extract_zip(&archive, &destination, false, limits(), &mut |_| {})
            .await
            .unwrap();
        assert_eq!(outcome.skipped, vec!["a.txt".to_string()]);
        // …and with overwrite the O_NOFOLLOW open refuses instead of following
        // the link out of the destination.
        let error = extract_zip(&archive, &destination, true, limits(), &mut |_| {})
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("create"), "{error}");
        assert_eq!(std::fs::read(&secret).unwrap(), b"do not touch");
    }

    #[tokio::test]
    async fn creation_round_trips_a_tree_including_empty_directories() {
        let tmp = tempfile::tempdir().unwrap();
        let source = tmp.path().join("photos");
        std::fs::create_dir_all(source.join("trip")).unwrap();
        std::fs::create_dir_all(source.join("empty")).unwrap();
        std::fs::write(source.join("a.txt"), b"hello").unwrap();
        std::fs::write(source.join("trip/b.bin"), vec![7u8; 4096]).unwrap();
        // A symlink is reported and left out, never followed.
        std::os::unix::fs::symlink("/etc/passwd", source.join("escape")).unwrap();

        let temp_zip = tmp.path().join(".staging.zip");
        let outcome = create_zip(
            std::slice::from_ref(&source),
            &temp_zip,
            limits(),
            &mut |_| {},
        )
        .await
        .unwrap();
        assert_eq!(outcome.files, 2);
        assert!(outcome.warnings.iter().any(|w| w.contains("escape")));

        let destination = tmp.path().join("out");
        std::fs::create_dir(&destination).unwrap();
        let extracted = extract_zip(&temp_zip, &destination, false, limits(), &mut |_| {})
            .await
            .unwrap();
        assert_eq!(extracted.files, 2);
        assert_eq!(extracted.dirs, 3, "photos/, photos/trip and photos/empty");
        assert_eq!(
            std::fs::read(destination.join("photos/a.txt")).unwrap(),
            b"hello"
        );
        assert_eq!(
            std::fs::read(destination.join("photos/trip/b.bin")).unwrap(),
            vec![7u8; 4096]
        );
        assert!(destination.join("photos/empty").is_dir());
        assert!(!destination.join("photos/escape").exists());
    }

    #[tokio::test]
    async fn creation_refuses_two_sources_with_the_same_name() {
        let tmp = tempfile::tempdir().unwrap();
        let one = tmp.path().join("one/report.txt");
        let two = tmp.path().join("two/report.txt");
        std::fs::create_dir_all(one.parent().unwrap()).unwrap();
        std::fs::create_dir_all(two.parent().unwrap()).unwrap();
        std::fs::write(&one, b"one").unwrap();
        std::fs::write(&two, b"two").unwrap();
        let temp_zip = tmp.path().join(".staging.zip");
        let error = create_zip(&[one, two], &temp_zip, limits(), &mut |_| {})
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("both named 'report.txt'"), "{error}");
        assert!(
            !temp_zip.exists(),
            "a failed creation removes its staging file"
        );
    }

    #[tokio::test]
    async fn creation_refuses_an_entry_flood_before_writing_much() {
        let tmp = tempfile::tempdir().unwrap();
        let source = tmp.path().join("many");
        std::fs::create_dir(&source).unwrap();
        for i in 0..MAX_ENTRIES + 10 {
            std::fs::write(source.join(format!("f{i}")), b"").unwrap();
        }
        let temp_zip = tmp.path().join(".staging.zip");
        let error = create_zip(&[source], &temp_zip, limits(), &mut |_| {})
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("entries"), "{error}");
        assert!(!temp_zip.exists());
    }
}
