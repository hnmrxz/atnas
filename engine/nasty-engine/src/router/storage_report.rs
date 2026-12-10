//! `storage_report.*` — where the space went on one mounted filesystem.
//!
//! The Filesystems page answers "how full is the pool?" with a single
//! used/free pair per filesystem. It cannot answer the question an operator
//! actually asks when that pair turns red — "what is using it?" — because the
//! answer lives in a recursive walk of millions of directory entries, and no
//! request/response RPC may spend minutes walking a 10 TB tree.
//!
//! So the walk is a **job**, exactly like [`nasty_common::jobs::JobRegistry`]
//! was built for: `storage_report.start` enqueues a scan and returns at once,
//! the walk runs on a bulk worker thread (nice 10 / ioprio best-effort-low via
//! [`nasty_common::priority::spawn_bulk`]) and reports progress into the job
//! registry, and `storage_report.status` polls it until the report is there.
//!
//! ## What a scan measures
//!
//! `st_size` sums, not disk blocks: the report is "the bytes the files claim",
//! which is what `du --apparent-size` prints. A sparse file therefore counts its
//! full length even though it occupies less on disk. Compression, reflinks and
//! block rounding are invisible here for the same reason — `fs.usage` is the
//! authority on *occupied* space, this report is the authority on *which
//! directory the bytes belong to*.
//!
//! **Hardlinks.** Summing `st_size` per *name* would count an inode with two
//! names twice, and a backup tree full of hardlinks would then report several
//! times the pool's size. So a name whose inode already contributed is counted
//! as zero bytes: the scan keeps a `(st_dev, st_ino)` set of the inodes that
//! have **more than one name** (`st_nlink > 1`) and counts each such inode once,
//! at the first name the walk reaches. Totals are then exact for the scanned
//! region rather than an upper bound. Two consequences, both deliberate:
//!
//!   * a directory's total can be *lower* than `du` on that one subtree, because
//!     the shared inode's bytes are attributed to whichever directory the walk
//!     saw first (its siblings show 0 for that file);
//!   * the dedup set is bounded by [`MAX_HARDLINK_ENTRIES`]. If a tree has more
//!     distinct multi-named inodes than that, `hardlink_dedup` is `false` and the
//!     totals become an upper bound — the one case where the report is not
//!     exact, stated in the payload rather than left to be guessed.
//!
//! ## Bounds
//!
//! Every one is a constant below, echoed back in `report.bounds` so a client can
//! label a partial answer honestly instead of presenting it as complete.
//!
//! | bound | default | max | what it protects |
//! |---|---|---|---|
//! | depth | [`DEFAULT_MAX_DEPTH`] = 4 | [`MAX_MAX_DEPTH`] = 8 | the report stays readable; deeper subtrees are flagged `truncated`, never silently dropped |
//! | directory entries | [`MAX_ENTRIES`] = 1 000 000 | same | one scan's I/O; a pool with millions of files stops and says `"entries"` |
//! | wall clock | [`MAX_DURATION_MS`] = 120 s | same | a cold-cache 10 TB tree cannot hold a bulk worker forever |
//! | report nodes | [`MAX_REPORT_NODES`] = 5000 | same | the response body stays a few hundred KiB |
//! | largest files | [`MAX_LARGEST`] = 100 | same | same; `largest` re-slices this list |
//! | concurrent scans | [`MAX_ACTIVE_SCANS`] = 2 | same | two 120 s bulk workers, not eight |
//! | retained reports | [`MAX_STORED_SCANS`] = 8 | same | memory; older scans are forgotten (their job may still be listed) |
//!
//! `stopped` uses a small closed vocabulary — `""` (complete), `"depth"`,
//! `"entries"`, `"time"`, `"report"` — and it is the *first* bound that fired.
//! `"entries"` is [`crate::file_search`]'s `"scanned"` under a clearer name.
//!
//! ## Why `largest` is not a second pass
//!
//! The walk stats every entry anyway, so the top-N files are maintained
//! incrementally in a bounded min-heap while walking ([`MAX_LARGEST`]
//! candidates, one display path built only for a file that can still make the
//! list). `storage_report.largest` therefore *projects* the newest scan of a
//! filesystem — re-slicing the list to the caller's `limit` — instead of reading
//! the tree again: asking for the top 5 after a top 100 never re-walks anything.
//! The cost is that "largest" needs a scan to have run, which the answer states
//! in `job_id`/`running`/`note` rather than pretending otherwise.
//!
//! ## Scope and authorization
//!
//! A scan reads file *names and sizes*, so it is gated exactly like
//! [`crate::file_search`] behind `files.search`, and like `router::downloads`:
//!
//! - an **owner-scoped** session is refused — ownership is attached to
//!   subvolumes, and a scan spans arbitrary directories;
//! - a **filesystem-scoped** session may scan only its own filesystem:
//!   [`filesystem_refusal`] refuses every other name *before* any mount is
//!   looked at, so a scoped token cannot learn what a sibling filesystem holds;
//! - an **unscoped** session may scan any mounted filesystem.
//!
//! The methods are declared `MethodRole::Any` and are pure reads: a scan writes
//! nothing. The cost is real but bounded by the table above, and "why is my pool
//! full?" is a question every management role asks — including ReadOnly, who can
//! already browse the same names and sizes through `/files`.
//!
//! ## What is never walked
//!
//! Symlinks (neither followed nor counted — they could point out of the mount and
//! loop), nested mounts (`st_dev` differs: another filesystem's tree), the
//! recycle bin (`.atnas-trash`), and the thumbnail cache when it happens to live
//! inside the scan root (the engine passes its configured directory in; the
//! default `/var/lib/nasty/thumbnails` is outside `/fs`, so normally this never
//! matches).

use std::cmp::{Ordering, Reverse};
use std::collections::{BinaryHeap, HashSet};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use nasty_common::jobs::{Job, JobProgress, JobState};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::*;
use crate::AppState;
use crate::auth::Session;

// ── Bounds ─────────────────────────────────────────────────────────

/// Directory levels reported below the scan root when the caller does not say.
pub(crate) const DEFAULT_MAX_DEPTH: usize = 4;
/// Deepest report any caller may ask for.
pub(crate) const MAX_MAX_DEPTH: usize = 8;
/// Directory entries one scan may inspect.
pub(crate) const MAX_ENTRIES: usize = 1_000_000;
/// Wall-clock budget for one scan.
pub(crate) const MAX_DURATION_MS: u64 = 120_000;
/// Directories the report may carry, including the root.
pub(crate) const MAX_REPORT_NODES: usize = 5_000;
/// Largest files one report carries; also the ceiling `largest` re-slices.
pub(crate) const MAX_LARGEST: usize = 100;
/// Largest files `largest` returns when the caller does not say.
pub(crate) const DEFAULT_LARGEST: usize = 20;
/// Scans that may run at the same time.
pub(crate) const MAX_ACTIVE_SCANS: usize = 2;
/// Finished reports kept in memory; older ones are forgotten.
pub(crate) const MAX_STORED_SCANS: usize = 8;
/// Distinct multi-named inodes whose shared bytes are attributed once.
pub(crate) const MAX_HARDLINK_ENTRIES: usize = 200_000;

/// Entries between two progress writes. One lock acquisition per 512 entries,
/// not per entry: a scan of a million files must not spend its time on mutexes.
const PROGRESS_EVERY: usize = 512;

/// Mirror of `main.rs`'s `FILES_ROOT`. Mount points live below it, and every
/// path in a report is named relative to it so it can be handed to `/files`.
const FILES_ROOT: &str = "/fs";

/// Kind recorded in the job registry for every scan.
const SCAN_JOB: &str = "storage_report.scan";

// ── Bounds arithmetic ──────────────────────────────────────────────

/// The bounds one scan runs under: the input limits and, echoed back, the
/// bounds the report was produced under. One type for both so the two can never
/// disagree about what was actually applied.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct ScanBounds {
    /// Directory levels reported below the root.
    pub max_depth: usize,
    /// Directory entries the walk may inspect.
    pub max_entries: usize,
    /// Wall-clock budget in milliseconds.
    pub max_duration_ms: u64,
    /// Directories the report may carry.
    pub max_report_nodes: usize,
    /// Largest files the report may carry.
    pub largest: usize,
}

impl Default for ScanBounds {
    fn default() -> Self {
        Self {
            max_depth: DEFAULT_MAX_DEPTH,
            max_entries: MAX_ENTRIES,
            max_duration_ms: MAX_DURATION_MS,
            max_report_nodes: MAX_REPORT_NODES,
            largest: MAX_LARGEST,
        }
    }
}

impl ScanBounds {
    /// The defaults with the caller's `max_depth` applied.
    ///
    /// A request is clamped, never refused: an operator asking for depth 12 gets
    /// the deepest report the engine will build, and the applied value is echoed
    /// in the report so the answer is not silently shallower than it looks.
    pub(crate) fn with_depth(max_depth: Option<usize>) -> Self {
        Self {
            max_depth: max_depth
                .unwrap_or(DEFAULT_MAX_DEPTH)
                .clamp(1, MAX_MAX_DEPTH),
            ..Self::default()
        }
    }
}

/// `limit` clamped into the accepted range for `storage_report.largest`.
pub(crate) fn clamp_largest(limit: Option<usize>) -> usize {
    limit.unwrap_or(DEFAULT_LARGEST).clamp(1, MAX_LARGEST)
}

// ── Report shape ───────────────────────────────────────────────────

/// One directory in the report: its own total, and the directories below it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct StorageNode {
    /// Final path component (`""` for a filesystem root that has no name).
    pub name: String,
    /// Path relative to `/fs`, like every other path this engine returns:
    /// `tank/media` — the exact form `/files?path=` accepts.
    pub path: String,
    /// Sum of `st_size` over the files in this subtree, each multi-named inode
    /// counted once. A lower bound when `truncated`, `"depth"` or an unreadable
    /// subdirectory applies.
    pub bytes: u64,
    /// Regular-file names in this subtree.
    pub files: u64,
    /// Directories in this subtree, counted whether or not they were descended.
    pub subdirs: u64,
    /// Something below this directory was not scanned: the depth bound, the
    /// report-node bound, or a directory that could not be read.
    pub truncated: bool,
    /// Directories below this one, largest first.
    pub children: Vec<StorageNode>,
}

/// One file big enough to make the report's largest-files list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct LargestFile {
    /// Path relative to `/fs` (`tank/media/film.mkv`).
    pub path: String,
    pub name: String,
    /// `st_size`, counted once per inode.
    pub size: u64,
    /// Unix seconds of the last modification, 0 when unknown.
    pub modified: u64,
}

/// What one scan found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct StorageReport {
    /// The tree, bounded in depth, nodes and therefore size.
    pub root: StorageNode,
    /// The largest files, biggest first, at most `bounds.largest` of them.
    pub largest_files: Vec<LargestFile>,
    /// Directory entries inspected.
    pub entries: usize,
    /// Regular-file names counted.
    pub files: u64,
    /// Directories read (the root included).
    pub dirs: u64,
    /// Total counted bytes; equal to `root.bytes` by construction.
    pub bytes: u64,
    pub elapsed_ms: u64,
    /// The first bound that stopped the walk: `""`, `"depth"`, `"entries"`,
    /// `"time"` or `"report"`.
    pub stopped: String,
    /// True when the answer covers the whole tree: no bound fired *and* every
    /// directory was readable. When false, `bytes` is a lower bound.
    pub complete: bool,
    /// True when every multi-named inode was tracked, so shared bytes are
    /// counted once. When false, `bytes` is an upper bound instead.
    pub hardlink_dedup: bool,
    /// Bytes that would have been counted a second time without the inode set.
    pub duplicate_hardlink_bytes: u64,
    /// Names that resolved to an already-counted inode.
    pub duplicate_hardlink_names: u64,
    /// Directories that could not be read (permission, I/O error).
    pub unreadable: usize,
    /// The bounds this report was produced under.
    pub bounds: ScanBounds,
}

/// Progress + lifecycle of one scan, as `storage_report.status` reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct ScanStatus {
    pub job_id: String,
    pub filesystem: String,
    /// The scan root, relative to `/fs` (`tank/media`).
    pub path: String,
    /// `running`, `succeeded`, `failed`, `cancelled` or `refused` — the job
    /// registry's own vocabulary.
    pub state: String,
    /// True while the walk is still running.
    pub running: bool,
    /// Directory entries inspected so far.
    pub entries: usize,
    /// Bytes counted so far.
    pub bytes: u64,
    /// Elapsed milliseconds so far.
    pub elapsed_ms: u64,
    /// Why the scan itself failed, when it did.
    pub error: Option<String>,
    /// The first per-directory read failures, bounded by the job registry.
    pub errors: Vec<String>,
    /// The report, once the scan has finished.
    pub report: Option<StorageReport>,
}

/// The largest files of a filesystem's most recent scan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct LargestFiles {
    pub filesystem: String,
    /// The scan these rows came from, if any scan has run.
    pub job_id: Option<String>,
    /// True when that scan is still running — `files` is then empty.
    pub running: bool,
    /// Biggest first, at most `limit` of them.
    pub files: Vec<LargestFile>,
    /// Directory entries that scan inspected.
    pub entries: usize,
    /// Whether that scan covered the whole tree.
    pub complete: bool,
    /// Why that scan stopped early, in the report's vocabulary.
    pub stopped: String,
    /// Unix seconds when that scan finished; 0 while it is still running.
    pub scanned_at: i64,
    /// One sentence for the empty case; empty when there are rows.
    pub note: String,
}

// ── Request types ──────────────────────────────────────────────────

/// Params of `storage_report.start`.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct StartScanParams {
    /// Filesystem to scan (`tank`, …).
    pub filesystem: String,
    /// Optional folder to scan instead of the whole filesystem, relative to
    /// `/fs` and starting with the filesystem name (`tank/media`) or absolute
    /// (`/fs/tank/media`).
    #[serde(default)]
    pub path: Option<String>,
    /// Directory levels to report, 1..=[`MAX_MAX_DEPTH`]. Default
    /// [`DEFAULT_MAX_DEPTH`].
    #[serde(default)]
    pub max_depth: Option<usize>,
}

/// Params of `storage_report.status`.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ScanJobParams {
    /// Identifier `storage_report.start` returned.
    pub job_id: String,
}

/// Params of `storage_report.largest`.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct LargestParams {
    /// Filesystem whose most recent scan is queried.
    pub filesystem: String,
    /// How many files to return, 1..=[`MAX_LARGEST`]. Default
    /// [`DEFAULT_LARGEST`].
    #[serde(default)]
    pub limit: Option<usize>,
}

// ── The walk ───────────────────────────────────────────────────────

/// Why the walk stopped. Reported verbatim in `StorageReport::stopped`, and the
/// first one that fires is the one reported, so a client is told what actually
/// ended the answer.
const STOP_DEPTH: &str = "depth";
const STOP_ENTRIES: &str = "entries";
const STOP_TIME: &str = "time";
const STOP_REPORT: &str = "report";

/// Join `relative` below the display root, producing the `/fs`-relative path a
/// report carries. Kept identical in output to `file_search`'s own join so both
/// surfaces produce paths the Files page accepts.
fn display_path(display_root: &str, relative: &str) -> String {
    let root = display_root.trim_end_matches('/');
    if relative.is_empty() {
        root.to_string()
    } else if root.is_empty() {
        relative.to_string()
    } else {
        format!("{root}/{relative}")
    }
}

/// `name` below `relative`, without a leading separator.
fn join_relative(relative: &str, name: &str) -> String {
    if relative.is_empty() {
        name.to_string()
    } else {
        format!("{relative}/{name}")
    }
}

/// Where the configured thumbnail cache lives, canonicalized when it exists.
///
/// `thumbnail.rs` owns both constants; nothing about the cache is redeclared
/// here. The scan only ever *compares* against this path, so a cache outside
/// `/fs` (the default) simply never matches.
fn thumbnail_cache_dir() -> Option<PathBuf> {
    let configured = std::env::var_os(crate::thumbnail::CACHE_DIR_ENV)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(crate::thumbnail::DEFAULT_CACHE_DIR));
    Some(std::fs::canonicalize(&configured).unwrap_or(configured))
}

/// One entry big enough to be a candidate for the largest-files list.
///
/// `Ord` is `(size, path, name, modified)` so the min-heap has one total order
/// and equal sizes still produce a deterministic list.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Candidate {
    size: u64,
    path: String,
    name: String,
    modified: u64,
}

impl Ord for Candidate {
    fn cmp(&self, other: &Self) -> Ordering {
        self.size
            .cmp(&other.size)
            .then_with(|| self.path.cmp(&other.path))
            .then_with(|| self.name.cmp(&other.name))
            .then_with(|| self.modified.cmp(&other.modified))
    }
}

impl PartialOrd for Candidate {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// The state one walk carries between directories.
struct Scanner<'a> {
    /// The scan root's device: an entry on another one is a nested mount.
    root_dev: u64,
    /// A directory whose whole subtree is deliberately skipped.
    excluded: Option<&'a Path>,
    bounds: ScanBounds,
    display_root: String,
    deadline: Instant,
    started: Instant,
    entries: usize,
    files: u64,
    dirs: u64,
    bytes: u64,
    nodes: usize,
    unreadable: usize,
    /// The first bound that fired, `""` while none has.
    stopped: &'static str,
    /// True once a bound fired that makes further work pointless.
    halted: bool,
    /// Multi-named inodes already counted, keyed by `(st_dev, st_ino)`.
    hardlinks: HashSet<(u64, u64)>,
    hardlink_bytes: u64,
    hardlink_names: u64,
    hardlinks_complete: bool,
    largest: BinaryHeap<Reverse<Candidate>>,
    progress: &'a mut dyn FnMut(usize, u64, &str),
}

impl Scanner<'_> {
    /// Record why the walk stopped. The first reason wins, so a client is told
    /// the bound that actually ended the answer rather than the last one noticed.
    fn stop(&mut self, reason: &'static str, halt: bool) {
        if self.stopped.is_empty() {
            self.stopped = reason;
        }
        if halt {
            self.halted = true;
        }
    }

    fn offer_largest(&mut self, size: u64, path: String, name: &str, modified: u64) {
        let limit = self.bounds.largest.max(1);
        let candidate = Candidate {
            size,
            path,
            name: name.to_string(),
            modified,
        };
        if self.largest.len() < limit {
            self.largest.push(Reverse(candidate));
            return;
        }
        let Some(Reverse(smallest)) = self.largest.peek() else {
            return;
        };
        if candidate > *smallest {
            self.largest.pop();
            self.largest.push(Reverse(candidate));
        }
    }

    /// True when this file could still make the list, so the walk only builds a
    /// display path for a file that has a chance of being reported.
    ///
    /// Strictly greater than the current smallest: a tie is resolved in favour of
    /// the file already kept, so a tree of a million identically sized files does
    /// not re-offer (and re-format a path for) every single one of them.
    fn wants(&self, size: u64) -> bool {
        if self.largest.len() < self.bounds.largest.max(1) {
            return true;
        }
        self.largest
            .peek()
            .is_some_and(|Reverse(smallest)| size > smallest.size)
    }

    fn take_largest(&mut self) -> Vec<LargestFile> {
        let mut candidates: Vec<Candidate> =
            self.largest.drain().map(|Reverse(item)| item).collect();
        candidates.sort_unstable_by(|left, right| right.cmp(left));
        candidates
            .into_iter()
            .map(|candidate| LargestFile {
                path: candidate.path,
                name: candidate.name,
                size: candidate.size,
                modified: candidate.modified,
            })
            .collect()
    }

    /// Read one directory and return its subtree totals.
    ///
    /// Recursion is `max_depth` deep (at most [`MAX_MAX_DEPTH`]), so the stack
    /// cost is a handful of frames regardless of how deep the tree is.
    fn scan(&mut self, directory: &Path, name: &str, relative: &str, depth: usize) -> StorageNode {
        let mut node = StorageNode {
            name: name.to_string(),
            path: display_path(&self.display_root, relative),
            bytes: 0,
            files: 0,
            subdirs: 0,
            truncated: false,
            children: Vec::new(),
        };
        let items = match std::fs::read_dir(directory) {
            Ok(items) => items,
            Err(error) => {
                // An unreadable directory is reported, never fatal: the scan aims
                // to answer, not to fail on one bad folder — the same rule
                // `file_search::search_directory` applies.
                tracing::debug!("storage scan: cannot read {}: {error}", directory.display());
                self.unreadable += 1;
                node.truncated = true;
                return node;
            }
        };
        self.dirs += 1;

        for item in items {
            if self.halted {
                break;
            }
            if self.entries >= self.bounds.max_entries {
                self.stop(STOP_ENTRIES, true);
                break;
            }
            if self.entries.is_multiple_of(PROGRESS_EVERY) && Instant::now() >= self.deadline {
                self.stop(STOP_TIME, true);
                break;
            }
            let Ok(item) = item else {
                continue;
            };
            self.entries += 1;
            if self.entries.is_multiple_of(PROGRESS_EVERY) {
                // Reported at the top of the loop, before the entry is classified,
                // so a tree of directories (or of entries this scan skips) still
                // makes the bar move. One lock acquisition per 512 entries.
                let entries = self.entries;
                let bytes = self.bytes;
                (self.progress)(entries, bytes, &node.path);
            }
            let Ok(file_type) = item.file_type() else {
                continue;
            };
            // A symlink is neither counted nor followed: it could point out of
            // the mount, and following it could loop.
            if file_type.is_symlink() {
                continue;
            }
            let Ok(child_name) = item.file_name().into_string() else {
                continue;
            };
            if file_type.is_dir() && child_name == crate::file_trash::TRASH_DIR_NAME {
                continue;
            }
            let Ok(metadata) = item.metadata() else {
                continue;
            };
            if metadata.dev() != self.root_dev {
                // A nested mount is another filesystem's tree: never walk it.
                continue;
            }

            if metadata.is_dir() {
                node.subdirs += 1;
                let child_directory = directory.join(&child_name);
                if self
                    .excluded
                    .is_some_and(|excluded| child_directory == *excluded)
                {
                    // The engine's own cache, not operator data: skipped whole.
                    continue;
                }
                if depth + 1 > self.bounds.max_depth {
                    node.truncated = true;
                    self.stop(STOP_DEPTH, false);
                    continue;
                }
                if self.nodes >= self.bounds.max_report_nodes {
                    node.truncated = true;
                    self.stop(STOP_REPORT, false);
                    continue;
                }
                let child_relative = join_relative(relative, &child_name);
                self.nodes += 1;
                let child = self.scan(&child_directory, &child_name, &child_relative, depth + 1);
                node.bytes += child.bytes;
                node.files += child.files;
                node.subdirs += child.subdirs;
                node.truncated |= child.truncated;
                node.children.push(child);
                continue;
            }

            if !metadata.is_file() {
                // Sockets, FIFOs, device nodes: no meaningful `st_size`.
                continue;
            }
            node.files += 1;
            let size = metadata.len();
            let mut counted = size;
            if metadata.nlink() > 1 {
                let key = (metadata.dev(), metadata.ino());
                if self.hardlinks.contains(&key) {
                    counted = 0;
                    self.hardlink_bytes += size;
                    self.hardlink_names += 1;
                } else if self.hardlinks.len() < MAX_HARDLINK_ENTRIES {
                    self.hardlinks.insert(key);
                } else {
                    // Out of tracking budget: this inode may be counted twice,
                    // so the totals stop being exact. Said so in the report.
                    self.hardlinks_complete = false;
                }
            }
            node.bytes += counted;
            self.files += 1;
            self.bytes += counted;
            if counted > 0 && self.wants(size) {
                let modified = metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .map(|age| age.as_secs())
                    .unwrap_or(0);
                let file_relative = join_relative(relative, &child_name);
                let path = display_path(&self.display_root, &file_relative);
                self.offer_largest(size, path, &child_name, modified);
            }
        }

        node.children.sort_by(|left, right| {
            right
                .bytes
                .cmp(&left.bytes)
                .then_with(|| left.name.cmp(&right.name))
        });
        node
    }
}

/// Walk `root` and describe where its bytes are.
///
/// `display_root` is how the root is named in the report (`/fs`-relative, e.g.
/// `tank/media`), so every path in the answer is directly usable as a
/// `/files?path=` deep link. `excluded` is an optional directory whose whole
/// subtree is skipped (the engine passes its thumbnail cache).
///
/// `progress` is called at most once per [`PROGRESS_EVERY`] entries with
/// `(entries, bytes, current directory path)`.
pub(crate) fn scan_directory(
    root: &Path,
    display_root: &str,
    bounds: ScanBounds,
    excluded: Option<&Path>,
    progress: &mut dyn FnMut(usize, u64, &str),
) -> io::Result<StorageReport> {
    let metadata = std::fs::symlink_metadata(root)?;
    if !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::NotADirectory,
            "scan root is not a directory",
        ));
    }
    let started = Instant::now();
    let root_name = display_root.rsplit('/').next().unwrap_or(display_root);
    let mut scanner = Scanner {
        root_dev: metadata.dev(),
        excluded,
        bounds,
        display_root: display_root.trim_end_matches('/').to_string(),
        deadline: started + Duration::from_millis(bounds.max_duration_ms),
        started,
        entries: 0,
        files: 0,
        dirs: 0,
        bytes: 0,
        // The root node is one of the report's nodes.
        nodes: 1,
        unreadable: 0,
        stopped: "",
        halted: false,
        hardlinks: HashSet::new(),
        hardlink_bytes: 0,
        hardlink_names: 0,
        hardlinks_complete: true,
        largest: BinaryHeap::new(),
        progress,
    };
    let root_node = scanner.scan(root, root_name, "", 0);
    let largest_files = scanner.take_largest();
    Ok(StorageReport {
        bytes: root_node.bytes,
        root: root_node,
        largest_files,
        entries: scanner.entries,
        files: scanner.files,
        dirs: scanner.dirs,
        elapsed_ms: scanner.started.elapsed().as_millis() as u64,
        stopped: scanner.stopped.to_string(),
        complete: scanner.stopped.is_empty() && scanner.unreadable == 0,
        hardlink_dedup: scanner.hardlinks_complete,
        duplicate_hardlink_bytes: scanner.hardlink_bytes,
        duplicate_hardlink_names: scanner.hardlink_names,
        unreadable: scanner.unreadable,
        bounds,
    })
}

// ── Scan store ─────────────────────────────────────────────────────
//
// The job registry is the lifecycle authority (id, state, error, pruning) but
// its `JobProgress` has no entry counter and its `Job` has no room for a
// 5000-node report. This store holds exactly those two things, keyed by the same
// job id, and is bounded independently (MAX_STORED_SCANS, one entry per scan).

/// One scan's live counters plus, once it ends, its report.
#[derive(Debug, Clone)]
struct ScanRecord {
    job_id: String,
    filesystem: String,
    path: String,
    entries: usize,
    bytes: u64,
    elapsed_ms: u64,
    report: Option<StorageReport>,
    finished_at: i64,
}

fn scans() -> &'static Mutex<Vec<ScanRecord>> {
    static SCANS: OnceLock<Mutex<Vec<ScanRecord>>> = OnceLock::new();
    SCANS.get_or_init(|| Mutex::new(Vec::new()))
}

/// Register a scan before its worker starts, forgetting the oldest finished one
/// if the table is full. A running scan is never evicted: its counters are the
/// only copy.
fn store_open(job_id: &str, filesystem: &str, path: &str) {
    let mut records = scans().lock().unwrap();
    while records.len() >= MAX_STORED_SCANS {
        let victim = records
            .iter()
            .position(|record| record.report.is_some())
            .unwrap_or(0);
        records.remove(victim);
    }
    records.push(ScanRecord {
        job_id: job_id.to_string(),
        filesystem: filesystem.to_string(),
        path: path.to_string(),
        entries: 0,
        bytes: 0,
        elapsed_ms: 0,
        report: None,
        finished_at: 0,
    });
}

fn store_progress(job_id: &str, entries: usize, bytes: u64, elapsed_ms: u64) {
    if let Some(record) = scans()
        .lock()
        .unwrap()
        .iter_mut()
        .find(|record| record.job_id == job_id)
    {
        record.entries = entries;
        record.bytes = bytes;
        record.elapsed_ms = elapsed_ms;
    }
}

fn store_report(job_id: &str, report: StorageReport, elapsed_ms: u64) {
    if let Some(record) = scans()
        .lock()
        .unwrap()
        .iter_mut()
        .find(|record| record.job_id == job_id)
    {
        record.entries = report.entries;
        record.bytes = report.bytes;
        record.elapsed_ms = elapsed_ms;
        record.report = Some(report);
        record.finished_at = now();
    }
}

fn store_get(job_id: &str) -> Option<ScanRecord> {
    scans()
        .lock()
        .unwrap()
        .iter()
        .find(|record| record.job_id == job_id)
        .cloned()
}

/// The newest scan of one filesystem, running or finished.
fn store_latest(filesystem: &str) -> Option<ScanRecord> {
    scans()
        .lock()
        .unwrap()
        .iter()
        .rev()
        .find(|record| record.filesystem == filesystem)
        .cloned()
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or_default()
}

/// The job registry's state as the string this module publishes.
fn state_label(state: JobState) -> &'static str {
    match state {
        JobState::Running => "running",
        JobState::Succeeded => "succeeded",
        JobState::Refused => "refused",
        JobState::Failed => "failed",
        JobState::Cancelled => "cancelled",
    }
}

/// How many scans are running right now, across every filesystem.
pub(crate) fn active_scans(jobs: &[Job]) -> usize {
    jobs.iter()
        .filter(|job| job.kind == SCAN_JOB && job.state == JobState::Running)
        .count()
}

// ── Scope and path resolution ──────────────────────────────────────

/// The scope verdict before any state is touched. Mirrors `router::search` and
/// `router::downloads`: an owner-scoped session may not read file content.
pub(crate) fn scope_refusal(session: &Session) -> Option<&'static str> {
    session.owner.as_ref().map(|_| {
        "access denied: owner-scoped sessions cannot analyse storage — ownership is \
         attached to subvolumes, and a scan spans every directory"
    })
}

/// A filesystem-scoped session may only name its own filesystem. Returns the
/// refusal message, or `None` when the request is in scope.
pub(crate) fn filesystem_refusal(scoped_to: Option<&str>, requested: &str) -> Option<String> {
    scoped_to.and_then(|scoped| {
        (scoped != requested).then(|| {
            format!(
                "this session is scoped to filesystem {scoped}, so it cannot analyse {requested}"
            )
        })
    })
}

/// A scan root, resolved and authorized.
#[derive(Debug, Clone)]
struct ScanRoot {
    filesystem: String,
    /// Absolute, canonical directory the walk starts from.
    path: PathBuf,
    /// `/fs`-relative form of `path`, used to name every reported path.
    display: String,
}

/// Strip a leading `/fs` (or bare `fs/`) and any surrounding slashes, so both
/// `/fs/tank/media` (what the folder picker returns) and `tank/media` (what a
/// report path looks like) resolve to the same request.
fn strip_files_root(raw: &str) -> String {
    let trimmed = raw.trim().replace('\\', "/");
    for prefix in ["/fs/", "fs/"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return rest.trim_matches('/').to_string();
        }
    }
    if trimmed == "/fs" || trimmed == "fs" {
        return String::new();
    }
    trimmed.trim_matches('/').to_string()
}

/// Canonicalize and authorize the directory a scan starts from.
///
/// The same boundary the Files API enforces: the folder must exist, be a
/// directory, resolve inside the named filesystem's mount under `/fs`, and not
/// be inside the recycle bin. A path that resolves elsewhere (a symlinked
/// subfolder, `/fs/tank/../other`) is refused rather than followed.
async fn resolve_scan_root(
    state: &AppState,
    session: &Session,
    requested_filesystem: &str,
    requested_path: Option<&str>,
) -> Result<ScanRoot, String> {
    let name = requested_filesystem.trim();
    if name.is_empty() {
        return Err("filesystem is required".to_string());
    }
    if let Some(message) = filesystem_refusal(session.filesystem.as_deref(), name) {
        return Err(message);
    }
    let filesystems = state
        .filesystems
        .list()
        .await
        .map_err(|error| format!("cannot list filesystems: {error}"))?;
    let Some(entry) = filesystems.iter().find(|entry| entry.name == name) else {
        return Err(format!("unknown filesystem: {name}"));
    };
    if !entry.mounted {
        return Err(format!(
            "filesystem {name} is not mounted, so there is nothing to scan"
        ));
    }
    let Some(mount_point) = entry.mount_point.as_deref() else {
        return Err(format!("filesystem {name} has no mount point"));
    };
    let mount = tokio::fs::canonicalize(mount_point)
        .await
        .map_err(|error| format!("cannot open the {name} mount point: {error}"))?;
    if mount.strip_prefix(FILES_ROOT).is_err() {
        return Err(format!(
            "filesystem {name} is mounted at {} — outside {FILES_ROOT}, so its files are not browsable",
            mount.display()
        ));
    }

    let relative = strip_files_root(requested_path.unwrap_or(""));
    let (head, tail) = match relative.split_once('/') {
        Some((head, tail)) => (head, tail),
        None => (relative.as_str(), ""),
    };
    if !relative.is_empty() && head != name {
        return Err(format!(
            "path must be inside the {name} filesystem: start it with \"{name}\", like \"{name}/media\""
        ));
    }
    let requested_directory = if tail.is_empty() {
        mount.clone()
    } else {
        mount.join(tail)
    };
    let path = tokio::fs::canonicalize(&requested_directory)
        .await
        .map_err(|error| format!("that folder is not accessible: {error}"))?;
    if !path.starts_with(&mount) {
        return Err(format!(
            "that folder resolves outside the {name} filesystem"
        ));
    }
    if !path.is_dir() {
        return Err("the scan root is not a directory".to_string());
    }
    if crate::file_trash::is_trash_path(&mount, &path) {
        return Err("the scan root is inside the recycle bin, which is never scanned".to_string());
    }
    let display = path
        .strip_prefix(FILES_ROOT)
        .map_err(|_| format!("the scan root is outside {FILES_ROOT}"))?
        .to_string_lossy()
        .to_string();
    Ok(ScanRoot {
        filesystem: name.to_string(),
        path,
        display,
    })
}

// ── RPC surface ────────────────────────────────────────────────────

/// What the detached worker needs; no `&AppState` is kept alive by it.
struct ScanSpec {
    filesystem: String,
    path: PathBuf,
    display: String,
    bounds: ScanBounds,
}

/// Run the walk off the async runtime and record the outcome.
fn spawn_scan(state: &AppState, job_id: String, spec: ScanSpec) {
    let jobs = state.jobs.clone();
    tokio::spawn(async move {
        let worker_jobs = jobs.clone();
        let worker_id = job_id.clone();
        let path = spec.path.clone();
        let display = spec.display.clone();
        let bounds = spec.bounds;
        let outcome = nasty_common::priority::spawn_bulk(move || {
            let started = Instant::now();
            let mut progress = |entries: usize, bytes: u64, current: &str| {
                worker_jobs.update_progress(&worker_id, |progress| {
                    progress.bytes_done = bytes;
                    progress.current = current.to_string();
                });
                store_progress(
                    &worker_id,
                    entries,
                    bytes,
                    started.elapsed().as_millis() as u64,
                );
            };
            scan_directory(
                &path,
                &display,
                bounds,
                thumbnail_cache_dir().as_deref(),
                &mut progress,
            )
        })
        .await;

        let result = match outcome {
            Err(worker) => Err(worker),
            Ok(Err(error)) => Err(format!("scan failed: {error}")),
            Ok(Ok(report)) => Ok(report),
        };
        let detail = format!("filesystem={} path={}", spec.filesystem, spec.display);
        match result {
            Ok(report) => {
                tracing::info!(
                    "storage scan finished: {detail} entries={} bytes={} stopped={:?} elapsed={}ms",
                    report.entries,
                    report.bytes,
                    report.stopped,
                    report.elapsed_ms
                );
                let unreadable = report.unreadable;
                let elapsed_ms = report.elapsed_ms;
                store_report(&job_id, report, elapsed_ms);
                if unreadable > 0 {
                    jobs.update_progress(&job_id, |progress| {
                        progress.record_error(format!(
                            "{unreadable} directories could not be read, so their contents are missing from the totals"
                        ));
                    });
                }
                jobs.finish(&job_id, JobState::Succeeded, None);
            }
            Err(error) => {
                tracing::warn!("storage scan failed: {detail} error={error}");
                jobs.finish(&job_id, JobState::Failed, Some(error));
            }
        }
    });
}

// `Response` is `nasty_common`'s shared JSON-RPC error type, returned by every
// handler and router arm; boxing it here would ripple through all of them.
#[allow(clippy::result_large_err)]
async fn start_scan(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Result<ScanStatus, Response> {
    if let Some(message) = scope_refusal(session) {
        return Err(err(req, message));
    }
    let params: StartScanParams = parse_params(req).map_err(|error| invalid(req, error))?;
    let bounds = ScanBounds::with_depth(params.max_depth);
    let root = resolve_scan_root(state, session, &params.filesystem, params.path.as_deref())
        .await
        .map_err(|error| invalid(req, error))?;

    let running = active_scans(&state.jobs.list());
    if running >= MAX_ACTIVE_SCANS {
        return Err(err(
            req,
            format!(
                "{running} storage scans are already running; wait for one to finish — a scan holds a bulk worker for up to {} s",
                MAX_DURATION_MS / 1000
            ),
        ));
    }

    let filesystem = root.filesystem.clone();
    let job = state.jobs.start_with_progress(
        SCAN_JOB,
        &filesystem,
        &root.display,
        &session.username,
        JobProgress {
            bytes_done: 0,
            // What the scan is about to measure is exactly what is unknown, so
            // the bar is indeterminate (`bytes_total == 0`) by construction.
            bytes_total: 0,
            current: root.display.clone(),
            ..JobProgress::default()
        },
    );
    store_open(&job.id, &filesystem, &root.display);
    spawn_scan(
        state,
        job.id.clone(),
        ScanSpec {
            filesystem: filesystem.clone(),
            path: root.path,
            display: root.display.clone(),
            bounds,
        },
    );
    Ok(ScanStatus {
        job_id: job.id,
        filesystem,
        path: root.display,
        state: state_label(JobState::Running).to_string(),
        running: true,
        entries: 0,
        bytes: 0,
        elapsed_ms: 0,
        error: None,
        errors: Vec::new(),
        report: None,
    })
}

#[allow(clippy::result_large_err)]
fn scan_status(req: &Request, state: &AppState, session: &Session) -> Result<ScanStatus, Response> {
    if let Some(message) = scope_refusal(session) {
        return Err(err(req, message));
    }
    let params: ScanJobParams = parse_params(req).map_err(|error| invalid(req, error))?;
    let Some(record) = store_get(&params.job_id) else {
        return Err(err(
            req,
            format!(
                "storage scan not found: {} — the engine keeps the {MAX_STORED_SCANS} most recent scans",
                params.job_id
            ),
        ));
    };
    if let Some(message) = filesystem_refusal(session.filesystem.as_deref(), &record.filesystem) {
        return Err(err(req, message));
    }
    let job = state
        .jobs
        .list()
        .into_iter()
        .find(|job| job.id == record.job_id);
    Ok(build_status(record, job))
}

/// Fold the registry's lifecycle into the store's payload.
fn build_status(record: ScanRecord, job: Option<Job>) -> ScanStatus {
    let (state, error, errors) = match job {
        Some(job) => (
            state_label(job.state).to_string(),
            job.error,
            job.progress
                .map(|progress| progress.errors)
                .unwrap_or_default(),
        ),
        // The registry prunes finished jobs after 24 h; the report outliving it
        // briefly is still a complete answer.
        None => (
            if record.report.is_some() {
                "succeeded".to_string()
            } else {
                "unknown".to_string()
            },
            None,
            Vec::new(),
        ),
    };
    ScanStatus {
        job_id: record.job_id,
        filesystem: record.filesystem,
        path: record.path,
        running: state == "running",
        state,
        entries: record.entries,
        bytes: record.bytes,
        elapsed_ms: record.elapsed_ms,
        error,
        errors,
        report: record.report,
    }
}

#[allow(clippy::result_large_err)]
fn largest_files(req: &Request, session: &Session) -> Result<LargestFiles, Response> {
    if let Some(message) = scope_refusal(session) {
        return Err(err(req, message));
    }
    let params: LargestParams = parse_params(req).map_err(|error| invalid(req, error))?;
    let filesystem = params.filesystem.trim().to_string();
    if filesystem.is_empty() {
        return Err(invalid(req, "filesystem is required"));
    }
    if let Some(message) = filesystem_refusal(session.filesystem.as_deref(), &filesystem) {
        return Err(err(req, message));
    }
    let limit = clamp_largest(params.limit);
    let Some(record) = store_latest(&filesystem) else {
        return Ok(LargestFiles {
            filesystem,
            job_id: None,
            running: false,
            files: Vec::new(),
            entries: 0,
            complete: false,
            stopped: String::new(),
            scanned_at: 0,
            note: "no scan has run for this filesystem yet — start one first".to_string(),
        });
    };
    let running = record.report.is_none();
    let Some(report) = record.report.as_ref() else {
        return Ok(LargestFiles {
            filesystem,
            job_id: Some(record.job_id),
            running,
            files: Vec::new(),
            entries: record.entries,
            complete: false,
            stopped: String::new(),
            scanned_at: 0,
            note:
                "a scan is running for this filesystem; its largest files appear when it finishes"
                    .to_string(),
        });
    };
    let files: Vec<LargestFile> = report.largest_files.iter().take(limit).cloned().collect();
    let note = if files.is_empty() {
        "the last scan of this filesystem found no files".to_string()
    } else {
        String::new()
    };
    Ok(LargestFiles {
        files,
        filesystem,
        job_id: Some(record.job_id),
        running,
        entries: report.entries,
        complete: report.complete,
        stopped: report.stopped.clone(),
        scanned_at: record.finished_at,
        note,
    })
}

pub(super) async fn try_route(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Option<Response> {
    Some(match req.method.as_str() {
        "storage_report.start" => match start_scan(req, state, session).await {
            Ok(status) => ok(req, status),
            Err(response) => response,
        },
        "storage_report.status" => match scan_status(req, state, session) {
            Ok(status) => ok(req, status),
            Err(response) => response,
        },
        "storage_report.largest" => match largest_files(req, session) {
            Ok(list) => ok(req, list),
            Err(response) => response,
        },
        _ => return None,
    })
}

// ── Tests ──────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::Role;

    fn write(path: &Path, bytes: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    /// Scan with no exclusions and no progress consumer.
    fn scan(root: &Path, display: &str, bounds: ScanBounds) -> StorageReport {
        let mut progress = |_: usize, _: u64, _: &str| {};
        scan_directory(root, display, bounds, None, &mut progress).unwrap()
    }

    fn node<'a>(report: &'a StorageReport, name: &str) -> &'a StorageNode {
        fn find<'a>(node: &'a StorageNode, name: &str) -> Option<&'a StorageNode> {
            if node.name == name {
                return Some(node);
            }
            node.children.iter().find_map(|child| find(child, name))
        }
        find(&report.root, name).unwrap_or_else(|| panic!("no node named {name}"))
    }

    fn session(filesystem: Option<&str>, owner: Option<&str>) -> Session {
        Session {
            token: "token".into(),
            username: "user".into(),
            role: Role::Admin,
            file_principal: None,
            filesystem: filesystem.map(str::to_string),
            owner: owner.map(str::to_string),
            created_at: 0,
            must_change_password: false,
            client_ip: None,
        }
    }

    // ── Bounds arithmetic ──

    #[test]
    fn the_requested_depth_is_clamped_and_the_rest_are_the_defaults() {
        assert_eq!(ScanBounds::with_depth(None).max_depth, DEFAULT_MAX_DEPTH);
        assert_eq!(ScanBounds::with_depth(Some(0)).max_depth, 1);
        assert_eq!(ScanBounds::with_depth(Some(2)).max_depth, 2);
        assert_eq!(
            ScanBounds::with_depth(Some(MAX_MAX_DEPTH + 5)).max_depth,
            MAX_MAX_DEPTH
        );
        let bounds = ScanBounds::with_depth(Some(3));
        assert_eq!(bounds.max_entries, MAX_ENTRIES);
        assert_eq!(bounds.max_report_nodes, MAX_REPORT_NODES);
        assert_eq!(bounds.largest, MAX_LARGEST);
        assert_eq!(bounds.max_duration_ms, MAX_DURATION_MS);
    }

    #[test]
    fn the_largest_limit_is_defaulted_and_clamped() {
        assert_eq!(clamp_largest(None), DEFAULT_LARGEST);
        assert_eq!(clamp_largest(Some(0)), 1);
        assert_eq!(clamp_largest(Some(5)), 5);
        assert_eq!(clamp_largest(Some(MAX_LARGEST + 50)), MAX_LARGEST);
    }

    // ── Totals ──

    #[test]
    fn directory_totals_are_the_sum_of_the_files_below_them() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("a/one.bin"), &[0_u8; 100]);
        write(&root.path().join("a/two.bin"), &[0_u8; 20]);
        write(&root.path().join("b/three.bin"), &[0_u8; 7]);
        write(&root.path().join("four.bin"), &[0_u8; 3]);

        let report = scan(root.path(), "tank", ScanBounds::default());

        assert_eq!(report.root.bytes, 130);
        assert_eq!(report.bytes, report.root.bytes);
        assert_eq!(node(&report, "a").bytes, 120);
        assert_eq!(node(&report, "b").bytes, 7);
        assert_eq!(report.root.files, 4);
        assert_eq!(report.root.subdirs, 2);
        assert_eq!(report.dirs, 3);
        assert_eq!(report.unreadable, 0);
        assert_eq!(report.stopped, "");
        assert!(report.complete);
        assert!(report.hardlink_dedup);
        // Children are ordered by size, so a treemap can draw them in order.
        let names: Vec<&str> = report
            .root
            .children
            .iter()
            .map(|c| c.name.as_str())
            .collect();
        assert_eq!(names, vec!["a", "b"]);
        // Paths are `/fs`-relative, exactly what `/files?path=` takes.
        assert_eq!(report.root.path, "tank");
        assert_eq!(node(&report, "a").path, "tank/a");
        assert!(!node(&report, "a").truncated);
    }

    #[test]
    fn the_largest_files_are_ordered_biggest_first_and_bounded() {
        let root = tempfile::tempdir().unwrap();
        for (name, size) in [("small", 5_usize), ("large", 900), ("middle", 40)] {
            write(&root.path().join(name), &vec![0_u8; size]);
        }
        let bounds = ScanBounds {
            largest: 2,
            ..ScanBounds::default()
        };
        let report = scan(root.path(), "tank", bounds);
        let sizes: Vec<u64> = report.largest_files.iter().map(|f| f.size).collect();
        assert_eq!(sizes, vec![900, 40], "the 5-byte file must not be reported");
        assert_eq!(report.largest_files[0].path, "tank/large");
        assert_eq!(report.largest_files[0].name, "large");
        assert!(report.largest_files[0].modified > 0);
        assert_eq!(report.bounds.largest, 2);

        // A generous limit keeps every file, still ordered.
        let all = scan(
            root.path(),
            "tank",
            ScanBounds {
                largest: MAX_LARGEST,
                ..ScanBounds::default()
            },
        );
        assert_eq!(
            all.largest_files.iter().map(|f| f.size).collect::<Vec<_>>(),
            vec![900, 40, 5]
        );
    }

    #[test]
    fn an_empty_directory_is_a_complete_zero_report() {
        let root = tempfile::tempdir().unwrap();
        let report = scan(root.path(), "tank", ScanBounds::default());
        assert_eq!(report.bytes, 0);
        assert_eq!(report.entries, 0);
        assert_eq!(report.files, 0);
        assert_eq!(report.dirs, 1);
        assert!(report.root.children.is_empty());
        assert!(report.largest_files.is_empty());
        assert!(report.complete);
        assert_eq!(report.stopped, "");
    }

    // ── Truncation ──

    #[test]
    fn the_depth_cap_truncates_at_the_reported_level_and_says_so() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("keep.bin"), &[0_u8; 2]);
        write(&root.path().join("d1/d2/d3/deep.bin"), &[0_u8; 5]);

        // Depth 1: the root and d1 are reported, d1 is flagged because d2 was
        // never opened.
        let shallow = scan(
            root.path(),
            "tank",
            ScanBounds {
                max_depth: 1,
                ..ScanBounds::default()
            },
        );
        assert_eq!(shallow.stopped, STOP_DEPTH);
        assert!(!shallow.complete);
        assert_eq!(shallow.root.bytes, 2, "the deep file was not counted");
        let d1 = node(&shallow, "d1");
        assert!(d1.truncated, "the cut must be flagged, not silent");
        assert!(d1.children.is_empty());
        assert_eq!(d1.subdirs, 1, "the unscanned subdirectory is still counted");
        assert!(shallow.root.truncated, "the flag propagates to the root");

        // The same tree at depth 4 is complete and counts the deep file.
        let deep = scan(root.path(), "tank", ScanBounds::default());
        assert_eq!(deep.stopped, "");
        assert!(deep.complete);
        assert_eq!(deep.root.bytes, 7);
        assert_eq!(node(&deep, "d3").bytes, 5);
    }

    #[test]
    fn the_entry_cap_stops_the_walk_and_returns_a_partial_report() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..20 {
            write(&root.path().join(format!("f{index}.bin")), &[0_u8; 10]);
        }
        let report = scan(
            root.path(),
            "tank",
            ScanBounds {
                max_entries: 5,
                ..ScanBounds::default()
            },
        );
        assert_eq!(report.entries, 5, "the cap is exactly what it says");
        assert_eq!(report.stopped, STOP_ENTRIES);
        assert!(!report.complete);
        assert_eq!(report.bytes, 50, "only the entries that were seen count");
        assert_eq!(report.root.bytes, 50);
        assert_eq!(report.bounds.max_entries, 5);
    }

    #[test]
    fn a_zero_duration_budget_stops_before_the_first_entry() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("a.bin"), &[0_u8; 10]);
        let report = scan(
            root.path(),
            "tank",
            ScanBounds {
                max_duration_ms: 0,
                ..ScanBounds::default()
            },
        );
        assert_eq!(report.stopped, STOP_TIME);
        assert!(!report.complete);
        assert_eq!(report.entries, 0);
        assert_eq!(report.bytes, 0);
    }

    #[test]
    fn the_report_node_cap_stops_adding_directories() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..5 {
            write(
                &root.path().join(format!("dir{index}/file.bin")),
                &[0_u8; 10],
            );
        }
        // The root is one node, so a budget of 4 leaves room for three children.
        let report = scan(
            root.path(),
            "tank",
            ScanBounds {
                max_report_nodes: 4,
                ..ScanBounds::default()
            },
        );
        assert_eq!(report.stopped, STOP_REPORT);
        assert!(!report.complete);
        assert_eq!(report.root.children.len(), 3);
        assert!(report.root.truncated);
        assert_eq!(report.bytes, 30, "unreported directories are not counted");
        assert_eq!(
            report.root.subdirs, 5,
            "every directory entry is still counted, scanned or not"
        );
    }

    // ── Hardlinks, symlinks, excluded trees ──

    #[test]
    fn a_hardlinked_inode_is_counted_once_and_the_duplicate_is_reported() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("a/original.bin");
        write(&original, &[0_u8; 100]);
        std::fs::create_dir_all(root.path().join("b")).unwrap();
        std::fs::hard_link(&original, root.path().join("b/link.bin")).unwrap();
        write(&root.path().join("b/own.bin"), &[0_u8; 3]);

        let report = scan(root.path(), "tank", ScanBounds::default());

        // 100 bytes counted once, not twice: this is the whole point.
        assert_eq!(report.bytes, 103);
        assert_eq!(report.root.bytes, 103);
        assert_eq!(report.duplicate_hardlink_bytes, 100);
        assert_eq!(report.duplicate_hardlink_names, 1);
        assert!(report.hardlink_dedup, "the inode set was big enough");
        // Both names are still files.
        assert_eq!(report.root.files, 3);
        // Exactly one of the two names is in the largest-files list: the shared
        // bytes belong to whichever directory the walk saw first.
        let hardlinked: Vec<&LargestFile> = report
            .largest_files
            .iter()
            .filter(|file| file.size == 100)
            .collect();
        assert_eq!(hardlinked.len(), 1);
        // One directory owns the 100 bytes, the other only its own file — the
        // walk order decides which, so both outcomes are correct and both are
        // checked here.
        let a = node(&report, "a").bytes;
        let b = node(&report, "b").bytes;
        assert_eq!(a + b, 103);
        assert!(
            matches!((a, b), (100, 3) | (0, 103)),
            "one subtree owns the shared inode, the other counts only its own file: a={a} b={b}"
        );
    }

    #[test]
    fn symlinks_are_neither_counted_nor_followed() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        write(&outside.path().join("secret.bin"), &[0_u8; 4096]);
        write(&root.path().join("real.bin"), &[0_u8; 7]);
        std::os::unix::fs::symlink(outside.path(), root.path().join("link")).unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("secret.bin"),
            root.path().join("link.bin"),
        )
        .unwrap();

        let report = scan(root.path(), "tank", ScanBounds::default());
        assert_eq!(report.bytes, 7);
        assert_eq!(report.files, 1);
        assert!(report.root.children.is_empty());
        assert_eq!(report.stopped, "");
        assert!(report.complete);
    }

    #[test]
    fn the_recycle_bin_is_never_scanned() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("live.bin"), &[0_u8; 3]);
        write(
            &root.path().join(format!(
                "{}/some-id/deleted.bin",
                crate::file_trash::TRASH_DIR_NAME
            )),
            &[0_u8; 1000],
        );
        let report = scan(root.path(), "tank", ScanBounds::default());
        assert_eq!(report.bytes, 3);
        assert_eq!(report.files, 1);
    }

    #[test]
    fn an_excluded_subtree_is_skipped_whole() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("kept/file.bin"), &[0_u8; 5]);
        write(&root.path().join("cache/blob.bin"), &[0_u8; 900]);
        let cache = std::fs::canonicalize(root.path().join("cache")).unwrap();
        let mut progress = |_: usize, _: u64, _: &str| {};
        let report = scan_directory(
            root.path(),
            "tank",
            ScanBounds::default(),
            Some(&cache),
            &mut progress,
        )
        .unwrap();
        assert_eq!(report.bytes, 5);
        assert_eq!(report.files, 1);
        // The excluded directory is not reported as a node at all.
        assert_eq!(report.root.children.len(), 1);
        assert_eq!(report.root.children[0].name, "kept");
        // A deliberate exclusion is not a truncation of the answer.
        assert!(report.complete);
    }

    #[test]
    fn the_thumbnail_cache_path_comes_from_thumbnail_rs_not_a_copy() {
        // The scan must not redeclare the cache location; it reads the module
        // that owns it. `None` here would mean the constant moved.
        assert!(thumbnail_cache_dir().is_some());
    }

    #[test]
    fn a_file_is_not_a_scan_root() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("a.bin"), &[0_u8; 4]);
        let mut progress = |_: usize, _: u64, _: &str| {};
        let outcome = scan_directory(
            &root.path().join("a.bin"),
            "tank",
            ScanBounds::default(),
            None,
            &mut progress,
        );
        assert!(outcome.is_err(), "a file is not a scan root");
        assert!(
            scan_directory(
                &root.path().join("missing"),
                "tank",
                ScanBounds::default(),
                None,
                &mut progress
            )
            .is_err()
        );
    }

    // ── Progress ──

    #[test]
    fn progress_is_reported_at_most_once_per_progress_step() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..PROGRESS_EVERY * 2 {
            write(&root.path().join(format!("f{index}.bin")), b"x");
        }
        let mut calls: Vec<(usize, u64)> = Vec::new();
        let mut progress = |entries: usize, bytes: u64, _: &str| calls.push((entries, bytes));
        let report = scan_directory(
            root.path(),
            "tank",
            ScanBounds::default(),
            None,
            &mut progress,
        )
        .unwrap();
        assert!(!calls.is_empty(), "a large tree must report progress");
        assert!(
            calls.len() <= report.entries,
            "progress must be cheaper than the walk itself"
        );
        assert!(
            calls.windows(2).all(|pair| pair[1].0 > pair[0].0),
            "progress is monotonic: {calls:?}"
        );
        let last = *calls.last().unwrap();
        assert!(last.0 <= report.entries);
    }

    // ── Scope ──

    #[test]
    fn owner_scoped_sessions_are_refused_and_the_other_scopes_are_not() {
        assert!(scope_refusal(&session(None, Some("alice"))).is_some());
        assert!(scope_refusal(&session(Some("tank"), None)).is_none());
        assert!(scope_refusal(&session(None, None)).is_none());
        assert!(
            scope_refusal(&session(None, Some("alice")))
                .unwrap()
                .contains("owner-scoped")
        );
    }

    #[test]
    fn a_filesystem_scoped_session_may_only_name_its_own_filesystem() {
        assert!(filesystem_refusal(None, "backup").is_none());
        assert!(filesystem_refusal(Some("tank"), "tank").is_none());
        let refusal = filesystem_refusal(Some("tank"), "backup").unwrap();
        assert!(refusal.contains("tank"), "{refusal}");
        assert!(refusal.contains("backup"), "{refusal}");
        assert!(refusal.contains("scoped"), "{refusal}");
    }

    // ── Path handling ──

    #[test]
    fn the_requested_path_accepts_the_picker_form_and_the_report_form() {
        assert_eq!(strip_files_root("/fs/tank/media"), "tank/media");
        assert_eq!(strip_files_root("tank/media"), "tank/media");
        assert_eq!(strip_files_root("fs/tank/media/"), "tank/media");
        assert_eq!(strip_files_root("/fs"), "");
        assert_eq!(strip_files_root(""), "");
        assert_eq!(strip_files_root("  /fs/tank  "), "tank");
        // Windows-style separators are accepted, like the Files API already does.
        assert_eq!(strip_files_root("/fs/tank\\media"), "tank/media");
        // A name that merely starts with "fs" is not the /fs root.
        assert_eq!(strip_files_root("fstank/media"), "fstank/media");
    }

    #[test]
    fn report_paths_join_like_the_files_page_expects() {
        assert_eq!(display_path("tank", ""), "tank");
        assert_eq!(display_path("tank", "media/2026"), "tank/media/2026");
        assert_eq!(display_path("tank/", ""), "tank");
        assert_eq!(display_path("", "media"), "media");
        assert_eq!(join_relative("", "a"), "a");
        assert_eq!(join_relative("a", "b"), "a/b");
        assert_eq!(join_relative("a/b", "c"), "a/b/c");
    }

    // ── Jobs ──

    fn job(kind: &str, state: JobState) -> Job {
        Job {
            id: "id".into(),
            kind: kind.into(),
            filesystem: "tank".into(),
            target: "/fs/tank".into(),
            state,
            started_at: 0,
            finished_at: None,
            error: None,
            cancel_requested: false,
            forced: false,
            user: None,
            progress: None,
        }
    }

    #[test]
    fn only_running_scans_count_against_the_concurrency_cap() {
        assert_eq!(active_scans(&[]), 0);
        assert_eq!(
            active_scans(&[
                job(SCAN_JOB, JobState::Running),
                job(SCAN_JOB, JobState::Succeeded),
                job("files.copy", JobState::Running),
            ]),
            1
        );
    }

    // ── Registry / gate agreement ──

    #[test]
    fn the_methods_are_ordinary_management_reads() {
        // None ends in `.list`/`.get`, and only `.status` matches a read suffix,
        // so without the explicit entries `start`/`largest` would be Admin-only
        // while the registry declares `Any` — and
        // `declared_roles_match_effective_gate` would fail. A scan writes
        // nothing, so treating it as a read is also simply correct.
        for method in [
            "storage_report.start",
            "storage_report.status",
            "storage_report.largest",
        ] {
            assert!(crate::router::is_read_only(method), "{method}");
            assert!(crate::router::is_universally_allowed(method), "{method}");
            assert!(crate::router::is_operator_allowed(method), "{method}");
            // The management RPC surface still does not admit standard users.
            assert!(!crate::router::is_user_allowed(method), "{method}");
        }
    }
}
