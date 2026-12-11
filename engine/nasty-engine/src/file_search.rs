//! Bounded recursive file search: names, and optionally file *content*.
//!
//! The walk is deliberately small and hard-limited, because the caller is an
//! HTTP request: a search must answer quickly on a 10 TB tree instead of
//! walking it. Every bound is a constant below and every bound that stopped a
//! walk is reported back with the results, so the UI can say "showing the first
//! N matches" rather than pretending the answer is complete.
//!
//! ## Two kinds of match, one walk, one budget
//!
//! The walk always matches file and directory *names* (case-insensitive
//! substring). A caller may additionally ask for content matching through
//! [`SearchLimits::content`]; the inspection then happens **inside the same
//! walk**, so the content pass cannot add entries, depth or wall clock of its
//! own — it shares [`MAX_SCANNED`] entries, [`MAX_DEPTH`] levels and
//! [`MAX_DURATION_MS`] of wall clock with the name pass, and adds exactly one
//! budget of its own: [`MAX_CONTENT_BYTES`] bytes read in total.
//!
//! `GET /api/files/search` never enables content search: it passes
//! `content: None`, so that endpoint keeps its old cost and its old meaning.
//!
//! ## What content matching refuses to do
//!
//! - **It does not read a whole file.** A file larger than
//!   [`MAX_CONTENT_FILE_BYTES`] (512 KiB) is not inspected at all — it is
//!   counted as `skipped_large`, never reported as "no match", because it was
//!   never searched. A file that is inspected is read only up to
//!   [`CONTENT_PREFIX_BYTES`] (64 KiB), so a hit in a longer file carries
//!   `prefix_only: true`: the match is real, and the rest of the file was not
//!   read, so more matches may exist beyond the prefix.
//! - **It does not guess at text.** The first [`CONTENT_SNIFF_BYTES`] of a file
//!   are sniffed for a NUL byte, and a prefix that is not valid UTF-8 is treated
//!   the same way. This is a cheap, deliberately honest *heuristic*: a text file
//!   that contains a NUL will be skipped (a false negative), and a binary file
//!   with no NUL in its first 8 KiB and valid UTF-8 bytes will be searched (a
//!   false positive, whose only cost is CPU).
//! - **It does not interpret the query.** Matching is a case-insensitive
//!   substring test, never a regular expression: a regex compiled from
//!   operator input and evaluated against thousands of files would be both a
//!   complexity (backtracking is unbounded work per file) and a denial-of-service
//!   surface (the work per byte is not bounded by the caps above). A query of
//!   `.*` therefore matches the two literal characters `.` `*`, nothing more.
//! - **It never fails the search.** A file that cannot be opened or read
//!   (permission denied, vanished between listing and open) is skipped and
//!   counted in [`ContentStats::unreadable`].
//!
//! What the walk never does, with or without content: follow a symlink, descend
//! into a recycle bin, or cross a mount.

use std::collections::VecDeque;
use std::io::{self, Read};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::file_trash::TRASH_DIR_NAME;

/// Results returned when the caller does not ask for a size.
pub const DEFAULT_LIMIT: usize = 100;
/// Most results any caller may ask for. Every hit already costs one `stat`.
pub const MAX_LIMIT: usize = 500;
/// Longest accepted query, in characters.
pub const MAX_QUERY_LEN: usize = 200;
/// Deepest directory level walked below the start directory.
pub const MAX_DEPTH: usize = 32;
/// Most directory entries inspected by one search.
pub const MAX_SCANNED: usize = 50_000;
/// Wall-clock budget for one search, in milliseconds. Shared by the name walk
/// and the content pass; content inspection does not get extra time.
pub const MAX_DURATION_MS: u64 = 5_000;

/// Largest file whose content is inspected, in bytes (512 KiB).
///
/// Content search reads bytes, so it cannot be bounded by a directory walk
/// alone: one multi-gigabyte file would consume the whole search. A file above
/// this cap is not read at all and is counted in
/// [`ContentStats::skipped_large`] — the answer says "not searched", never
/// "no match".
pub const MAX_CONTENT_FILE_BYTES: u64 = 512 * 1024;
/// How much of each file is read, in bytes (64 KiB). A match found in that
/// prefix of a longer file is reported with `prefix_only: true`.
pub const CONTENT_PREFIX_BYTES: usize = 64 * 1024;
/// Total bytes one search may read across every file (256 MiB). Separate from
/// the entry and time budgets, and shared across every root of one call.
pub const MAX_CONTENT_BYTES: u64 = 256 * 1024 * 1024;
/// Bytes sniffed for a NUL when deciding whether a file is text (8 KiB).
pub const CONTENT_SNIFF_BYTES: usize = 8 * 1024;
/// Longest excerpt returned with a content hit, in characters.
pub const MAX_EXCERPT_CHARS: usize = 200;

/// The bounds one search runs under. Defaults are the constants above; the
/// tests shrink them to exercise each stop condition.
#[derive(Debug, Clone, Copy)]
pub struct SearchLimits {
    pub limit: usize,
    pub max_depth: usize,
    pub max_scanned: usize,
    pub max_duration_ms: u64,
    /// `None` (the default) means "names only", which is what
    /// `GET /api/files/search` asks for. `Some(_)` adds content matching to the
    /// same walk under the budgets in [`ContentLimits`].
    pub content: Option<ContentLimits>,
}

impl Default for SearchLimits {
    fn default() -> Self {
        Self {
            limit: DEFAULT_LIMIT,
            max_depth: MAX_DEPTH,
            max_scanned: MAX_SCANNED,
            max_duration_ms: MAX_DURATION_MS,
            content: None,
        }
    }
}

/// The bounds of the content pass. Independent of [`SearchLimits`] because the
/// caller sizes the content group separately, but it never adds time or entries
/// to the walk: both are still governed by [`SearchLimits`].
#[derive(Debug, Clone, Copy)]
pub struct ContentLimits {
    /// Most content hits to collect.
    pub max_hits: usize,
    /// Largest file that may be inspected at all.
    pub max_file_bytes: u64,
    /// How many bytes of each file to read.
    pub prefix_bytes: usize,
    /// Total bytes this search may read across every file.
    pub max_total_bytes: u64,
}

impl Default for ContentLimits {
    fn default() -> Self {
        Self {
            // A caller that enables content search without sizing it gets a
            // small, useful group; the router sizes it from the result budget.
            max_hits: 20,
            max_file_bytes: MAX_CONTENT_FILE_BYTES,
            prefix_bytes: CONTENT_PREFIX_BYTES,
            max_total_bytes: MAX_CONTENT_BYTES,
        }
    }
}

/// What the content pass did, including what it refused to read. A search that
/// claims to have searched "the files" but silently skipped half of them is
/// exactly the dishonesty these counters exist to prevent.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ContentStats {
    /// Files whose bytes were read and searched for the term.
    pub inspected: usize,
    /// Files skipped before matching: a NUL in the sniffed prefix, or a prefix
    /// that is not valid UTF-8.
    pub skipped_non_text: usize,
    /// Files skipped unread because they are larger than `max_file_bytes`.
    pub skipped_large: usize,
    /// Entries that are not regular files (sockets, FIFOs, devices). They are
    /// never opened: opening a FIFO blocks until a writer appears, which would
    /// hang the walk past its own deadline.
    pub skipped_not_regular: usize,
    /// Files that could not be opened or read (permission, vanished, I/O).
    pub unreadable: usize,
    /// Bytes read from disk in total, including bytes of files that turned out
    /// to be binary.
    pub bytes_read: u64,
}

/// One file whose content contains the query.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContentHit {
    /// The hit's path in the same `/fs`-relative form [`SearchHit::path`] uses.
    pub path: String,
    pub name: String,
    /// 1-based line number of the first match inside the read prefix.
    pub line: usize,
    /// The matching line, trimmed and bounded to [`MAX_EXCERPT_CHARS`]
    /// characters, with the match inside it. Plain text, never HTML: the UI is
    /// responsible for highlighting it as text.
    pub excerpt: String,
    /// True when the file is longer than the bytes read, i.e. the match is in
    /// the prefix and the rest of the file was not searched.
    pub prefix_only: bool,
}

/// One match, shaped like a `browse` entry plus the path that names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchHit {
    /// The hit's own path in the same `/fs`-relative form `browse` returns, so
    /// the UI can offer "go to the containing folder" and reuse its renderer.
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    /// Apparent size; 0 for a directory, matching `browse`.
    pub size: u64,
    /// Unix timestamp of the last modification, 0 when unknown.
    pub modified: u64,
}

/// What one search found, and which bound stopped it.
#[derive(Debug, Default)]
pub struct SearchOutcome {
    pub hits: Vec<SearchHit>,
    /// Directory entries inspected.
    pub scanned: usize,
    /// Why the walk stopped early: `"results"`, `"scanned"`, `"depth"`,
    /// `"time"`, or `""` when the whole tree below the root was searched.
    pub stopped: &'static str,
    /// One entry per file whose content matched, at most
    /// `ContentLimits::max_hits`. Empty when content search was not enabled.
    pub content_hits: Vec<ContentHit>,
    /// What the content pass did, including what it skipped.
    pub content: ContentStats,
    /// Why the content pass stopped early: `"results"` (hit cap), `"bytes"`
    /// (total read budget), `"time"` (the shared deadline), or `""` when every
    /// eligible file was inspected. Independent of [`Self::stopped`]: the name
    /// walk keeps going after content inspection gives up.
    pub content_stopped: &'static str,
    pub limit: usize,
    pub max_depth: usize,
    pub max_scanned: usize,
}

impl SearchOutcome {
    /// True when the *name* answer is incomplete. Content truncation is
    /// [`Self::content_stopped`], because the two can stop for different
    /// reasons and the caller reports them separately.
    pub fn truncated(&self) -> bool {
        !self.stopped.is_empty()
    }
}

/// Case-insensitive substring match on the name. An empty query matches
/// nothing rather than everything, so a cleared search box is never a scan.
pub fn matches_name(name: &str, query: &str) -> bool {
    name_contains(&name.to_lowercase(), &normalise_query(query))
}

/// [`matches_name`] for a walker that has already lower-cased the name and
/// normalised the query — the per-entry work stays one `contains`.
fn name_contains(lowered_name: &str, normalised_query: &str) -> bool {
    !normalised_query.is_empty() && lowered_name.contains(normalised_query)
}

/// The query as the walker uses it: trimmed, lower-cased, capped in length.
pub fn normalise_query(query: &str) -> String {
    query
        .trim()
        .chars()
        .take(MAX_QUERY_LEN)
        .flat_map(char::to_lowercase)
        .collect()
}

/// Walk `root` looking for names containing `query`.
///
/// `display_root` is how the root is named to the user (`browse`'s `path`
/// field); hit paths are built from it, so a search result is navigable exactly
/// like a listing row.
pub fn search_directory(
    root: &Path,
    display_root: &str,
    query: &str,
    limits: SearchLimits,
) -> io::Result<SearchOutcome> {
    let query = normalise_query(query);
    let limit = limits.limit.clamp(1, MAX_LIMIT);
    let mut outcome = SearchOutcome {
        limit,
        max_depth: limits.max_depth,
        max_scanned: limits.max_scanned,
        ..SearchOutcome::default()
    };
    if query.is_empty() {
        return Ok(outcome);
    }
    let metadata = std::fs::symlink_metadata(root)?;
    if !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::NotADirectory,
            "search root is not a directory",
        ));
    }
    let device = metadata.dev();
    let deadline = Instant::now() + Duration::from_millis(limits.max_duration_ms);

    // The content pass lives inside this walk on purpose: it may not add
    // entries, levels or time of its own, only the bytes it reads.
    let mut content = limits.content.map(|content_limits| ContentSearcher {
        needle: &query,
        limits: content_limits,
        display_root,
        deadline,
        remaining_bytes: content_limits.max_total_bytes,
        stats: ContentStats::default(),
        hits: Vec::new(),
        stopped: "",
    });

    // Breadth first: a shallow match is the likelier intent, and BFS reaches
    // it before spending the scan budget on a deep subtree.
    let mut queue: VecDeque<(PathBuf, String, usize)> = VecDeque::new();
    queue.push_back((root.to_path_buf(), String::new(), 0));

    'walk: while let Some((directory, relative, depth)) = queue.pop_front() {
        let Ok(items) = std::fs::read_dir(&directory) else {
            // An unreadable subtree is skipped, never fatal: the search aims
            // to answer, not to fail on one bad directory.
            continue;
        };
        for item in items {
            if outcome.scanned >= limits.max_scanned {
                outcome.stopped = "scanned";
                break 'walk;
            }
            if outcome.scanned.is_multiple_of(256) && Instant::now() > deadline {
                outcome.stopped = "time";
                break 'walk;
            }
            let Ok(item) = item else {
                continue;
            };
            outcome.scanned += 1;
            let Ok(file_type) = item.file_type() else {
                continue;
            };
            // A symlink is neither listed nor followed: it could point out of
            // the mount, and following it could loop.
            if file_type.is_symlink() {
                continue;
            }
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            if file_type.is_dir() && name == TRASH_DIR_NAME {
                continue;
            }
            let Ok(metadata) = item.metadata() else {
                continue;
            };
            if metadata.dev() != device {
                // A nested mount is another filesystem's tree: never walk it.
                continue;
            }
            let child = if relative.is_empty() {
                name.clone()
            } else {
                format!("{relative}/{name}")
            };
            let is_dir = metadata.is_dir();
            if matches_name(&name, &query) {
                outcome.hits.push(SearchHit {
                    path: display_path(display_root, &child),
                    name: name.clone(),
                    is_dir,
                    size: if is_dir { 0 } else { metadata.len() },
                    modified: metadata
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                        .map(|age| age.as_secs())
                        .unwrap_or(0),
                });
                if outcome.hits.len() >= limit {
                    outcome.stopped = "results";
                    break 'walk;
                }
            }
            // Content is inspected for files only, and only while the content
            // pass still has budget. It never stops the name walk.
            if !is_dir
                && let Some(searcher) = content.as_mut()
                && searcher.stopped.is_empty()
            {
                searcher.inspect(&item.path(), &child, &name, &metadata);
            }
            if is_dir {
                if depth + 1 > limits.max_depth {
                    if outcome.stopped.is_empty() {
                        outcome.stopped = "depth";
                    }
                } else {
                    queue.push_back((item.path(), child, depth + 1));
                }
            }
        }
    }
    if let Some(searcher) = content {
        outcome.content_hits = searcher.hits;
        outcome.content = searcher.stats;
        outcome.content_stopped = searcher.stopped;
    }
    Ok(outcome)
}

/// The content pass of one walk. Owns its counters and its hits so the walk's
/// borrow of `outcome` stays limited to name hits.
struct ContentSearcher<'a> {
    /// Normalised (lower-cased) query.
    needle: &'a str,
    limits: ContentLimits,
    display_root: &'a str,
    deadline: Instant,
    remaining_bytes: u64,
    stats: ContentStats,
    hits: Vec<ContentHit>,
    stopped: &'static str,
}

impl ContentSearcher<'_> {
    /// Inspect one entry that is not a directory. Never returns an error: an
    /// unreadable file is skipped and counted, and a bound that stops the pass
    /// is recorded in `stopped` instead of failing the search.
    fn inspect(&mut self, path: &Path, relative: &str, name: &str, metadata: &std::fs::Metadata) {
        if !metadata.is_file() {
            // Sockets, FIFOs and devices are never opened: `File::open` on a
            // FIFO blocks until a writer appears, which would hang this walk
            // past its own deadline. Counted so the answer does not pretend
            // they were searched.
            self.stats.skipped_not_regular += 1;
            return;
        }
        let file_len = metadata.len();
        if self.hits.len() >= self.limits.max_hits {
            self.stopped = "results";
            return;
        }
        if self.remaining_bytes == 0 {
            self.stopped = "bytes";
            return;
        }
        if Instant::now() > self.deadline {
            self.stopped = "time";
            return;
        }
        if file_len > self.limits.max_file_bytes {
            // Refused before any read: the answer reports `skipped_large`, so a
            // caller cannot read this as "the file does not contain the term".
            self.stats.skipped_large += 1;
            return;
        }
        if file_len == 0 {
            return;
        }
        let want = (self.limits.prefix_bytes as u64)
            .min(file_len)
            .min(self.remaining_bytes) as usize;
        let bytes = match read_prefix(path, want) {
            Ok(bytes) => bytes,
            Err(_) => {
                // Permission denied, removed between listing and open, EIO: one
                // file we could not read, never a failed search.
                self.stats.unreadable += 1;
                return;
            }
        };
        self.remaining_bytes = self.remaining_bytes.saturating_sub(bytes.len() as u64);
        self.stats.bytes_read += bytes.len() as u64;

        // The honest, cheap text heuristic, in this order: a NUL in the sniffed
        // head, then "must be valid UTF-8". Either one makes the file "not text"
        // and skips it — a false negative for exotic text files, never a crash.
        let sniffed = &bytes[..bytes.len().min(CONTENT_SNIFF_BYTES)];
        if sniffed.contains(&0) {
            self.stats.skipped_non_text += 1;
            return;
        }
        let text = match std::str::from_utf8(&bytes) {
            Ok(text) => text,
            // A prefix cut can split the last multi-byte character; that is not
            // a binary file, so keep the complete characters before the cut.
            Err(error) if error.error_len().is_none() => {
                match std::str::from_utf8(&bytes[..error.valid_up_to()]) {
                    Ok(text) => text,
                    Err(_) => {
                        self.stats.skipped_non_text += 1;
                        return;
                    }
                }
            }
            Err(_) => {
                self.stats.skipped_non_text += 1;
                return;
            }
        };
        self.stats.inspected += 1;

        let Some(match_offset) = find_case_insensitive(text, self.needle) else {
            return;
        };
        // One hit per file: the first match. A file is a place, and the palette
        // row for it shows where to look; hundreds of hits for the same file
        // would crowd out other files.
        let line = text[..match_offset].matches('\n').count() + 1;
        let excerpt = excerpt_around(text, match_offset, self.needle.chars().count());
        self.hits.push(ContentHit {
            path: display_path(self.display_root, relative),
            name: name.to_string(),
            line,
            excerpt,
            // The match is in the prefix and the file continues past it, so
            // more matches may exist beyond what was read.
            prefix_only: (bytes.len() as u64) < file_len,
        });
    }
}

/// Read at most `want` bytes from the start of `path`.
fn read_prefix(path: &Path, want: usize) -> io::Result<Vec<u8>> {
    let file = std::fs::File::open(path)?;
    let mut reader = file.take(want as u64);
    let mut bytes = Vec::with_capacity(want.min(CONTENT_SNIFF_BYTES));
    reader.read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// Case-insensitive substring search, returning the byte offset **in
/// `haystack`** of the first match.
///
/// `needle` must already be lower-cased ([`normalise_query`]). Lower-casing can
/// change a character's byte length (for example `İ` → `i̇`), so the match
/// offset in the lower-cased string is mapped back by walking the original
/// character by character and accumulating the lower-cased lengths. This is the
/// only exact mapping; searching a lower-cased copy and reporting that offset
/// would slice the excerpt in the wrong place for such text.
///
/// There is deliberately no regex here: see the module docs.
pub fn find_case_insensitive(haystack: &str, needle: &str) -> Option<usize> {
    if needle.is_empty() {
        return None;
    }
    let lowered = haystack.to_lowercase();
    let target = lowered.find(needle)?;
    let mut lowered_offset = 0usize;
    for (original_offset, character) in haystack.char_indices() {
        let lowered_len: usize = character.to_lowercase().map(char::len_utf8).sum();
        if lowered_offset + lowered_len > target {
            return Some(original_offset);
        }
        lowered_offset += lowered_len;
    }
    None
}

/// The matching line, trimmed and bounded to [`MAX_EXCERPT_CHARS`] characters,
/// always containing the match. When the line is longer than the bound, a window
/// around the match is returned and the cut side(s) are marked with `…`.
pub fn excerpt_around(text: &str, match_offset: usize, query_chars: usize) -> String {
    let line_start = text[..match_offset]
        .rfind('\n')
        .map(|index| index + 1)
        .unwrap_or(0);
    let line_end = text[match_offset..]
        .find('\n')
        .map(|index| match_offset + index)
        .unwrap_or(text.len());
    // `\r` belongs to the line ending, not to the excerpt.
    let raw_line = &text[line_start..line_end];
    let leading_bytes = raw_line.len() - raw_line.trim_start().len();
    let line = raw_line.trim();
    // Where the match sits inside the trimmed line, in characters. The query is
    // trimmed and non-empty, so the match never starts inside the whitespace
    // that trimming removed.
    let match_char = raw_line[..match_offset - line_start]
        .chars()
        .count()
        .saturating_sub(raw_line[..leading_bytes].chars().count());

    if line.chars().count() <= MAX_EXCERPT_CHARS {
        return line.to_string();
    }

    let characters: Vec<char> = line.chars().collect();
    let match_char = match_char.min(characters.len().saturating_sub(1));
    let query_chars = query_chars.clamp(1, MAX_EXCERPT_CHARS);
    let mut end = (match_char + query_chars + MAX_EXCERPT_CHARS / 4).min(characters.len());
    let mut start = end.saturating_sub(MAX_EXCERPT_CHARS);
    if start > match_char {
        start = match_char;
    }
    end = (start + MAX_EXCERPT_CHARS).min(characters.len());
    // A query long enough to fill the excerpt on its own must still be whole.
    let needed_end = (match_char + query_chars).min(characters.len());
    if end < needed_end {
        end = needed_end;
        start = end.saturating_sub(MAX_EXCERPT_CHARS);
    }

    let mut window: Vec<char> = characters[start..end].to_vec();
    // Mark a cut without spending an extra character of the bound, and never
    // overwrite a character that belongs to the match.
    if start > 0 && start < match_char {
        window[0] = '…';
    }
    if end < characters.len() && end > match_char + query_chars {
        let last = window.len() - 1;
        window[last] = '…';
    }
    window.into_iter().collect()
}

/// Join a hit's path below the root onto the root's display path.
fn display_path(display_root: &str, relative: &str) -> String {
    let root = display_root.trim_end_matches('/');
    if root.is_empty() {
        relative.to_string()
    } else {
        format!("{root}/{relative}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, bytes: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    #[test]
    fn matching_is_case_insensitive_substring_on_the_name() {
        assert!(matches_name("Report.PDF", "report"));
        assert!(matches_name("report", "PORT"));
        assert!(matches_name("2026-holiday-photos", "holiday"));
        assert!(matches_name("héllo", "HÉL"));
        assert!(!matches_name("report", "reports"));
        assert!(!matches_name("", "x"));
        // A blank query is not a wildcard.
        assert!(!matches_name("anything", ""));
        assert!(!matches_name("anything", "   "));
    }

    #[test]
    fn query_is_trimmed_lowered_and_capped() {
        assert_eq!(normalise_query("  RePort \n"), "report");
        assert_eq!(
            normalise_query(&"a".repeat(MAX_QUERY_LEN + 50)).len(),
            MAX_QUERY_LEN
        );
        assert_eq!(normalise_query(""), "");
    }

    #[test]
    fn finds_names_at_depth_and_names_them_from_the_display_root() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("report.txt"), b"x");
        write(&root.path().join("docs/2026 report.pdf"), b"xy");
        write(&root.path().join("docs/trip/photo.jpg"), b"xyz");

        let outcome =
            search_directory(root.path(), "tank", "report", SearchLimits::default()).unwrap();
        assert_eq!(outcome.stopped, "");
        assert!(!outcome.truncated());
        let mut paths: Vec<&str> = outcome.hits.iter().map(|hit| hit.path.as_str()).collect();
        paths.sort_unstable();
        assert_eq!(paths, vec!["tank/docs/2026 report.pdf", "tank/report.txt"]);
        let report = outcome
            .hits
            .iter()
            .find(|hit| hit.name == "report.txt")
            .unwrap();
        assert!(!report.is_dir);
        assert_eq!(report.size, 1);
        assert!(report.modified > 0);

        // The root itself has no path of its own at the top level.
        let at_top = search_directory(root.path(), "", "photo", SearchLimits::default()).unwrap();
        assert_eq!(at_top.hits.len(), 1);
        assert_eq!(at_top.hits[0].path, "docs/trip/photo.jpg");
        assert_eq!(at_top.hits[0].size, 3);
    }

    #[test]
    fn directories_are_matches_too_and_carry_no_size() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("Project Files/a.txt"), b"x");
        let outcome =
            search_directory(root.path(), "tank", "project", SearchLimits::default()).unwrap();
        assert_eq!(outcome.hits.len(), 1);
        assert!(outcome.hits[0].is_dir);
        assert_eq!(outcome.hits[0].size, 0);
    }

    #[test]
    fn the_result_limit_stops_the_walk_and_says_so() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..10 {
            write(&root.path().join(format!("needle-{index}.txt")), b"x");
        }
        let outcome = search_directory(
            root.path(),
            "tank",
            "needle",
            SearchLimits {
                limit: 3,
                ..SearchLimits::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.hits.len(), 3);
        assert_eq!(outcome.stopped, "results");
        assert!(outcome.truncated());
        assert_eq!(outcome.limit, 3);
    }

    #[test]
    fn a_tree_wider_than_the_scan_cap_stops_and_reports_truncation() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..40 {
            write(&root.path().join(format!("file-{index}.txt")), b"x");
        }
        let outcome = search_directory(
            root.path(),
            "tank",
            "anything",
            SearchLimits {
                max_scanned: 10,
                ..SearchLimits::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.scanned, 10, "the cap is exactly what it says");
        assert_eq!(outcome.stopped, "scanned");
        assert!(outcome.truncated());
        assert!(outcome.hits.is_empty());
        assert_eq!(outcome.max_scanned, 10);
    }

    #[test]
    fn a_tree_deeper_than_the_depth_cap_stops_and_reports_truncation() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("needle.txt"), b"x");
        write(&root.path().join("d1/needle.txt"), b"x");
        write(&root.path().join("d1/d2/needle.txt"), b"x");
        write(&root.path().join("d1/d2/d3/needle.txt"), b"x");
        write(&root.path().join("d1/d2/d3/d4/needle.txt"), b"x");

        let outcome = search_directory(
            root.path(),
            "tank",
            "needle",
            SearchLimits {
                max_depth: 2,
                ..SearchLimits::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.stopped, "depth");
        assert!(outcome.truncated());
        let mut names: Vec<&str> = outcome.hits.iter().map(|hit| hit.path.as_str()).collect();
        names.sort_unstable();
        assert_eq!(
            names,
            vec![
                "tank/d1/d2/needle.txt",
                "tank/d1/needle.txt",
                "tank/needle.txt"
            ],
            "only the levels within the cap are searched"
        );

        // With the default depth the same tree is complete.
        let all = search_directory(root.path(), "tank", "needle", SearchLimits::default()).unwrap();
        assert_eq!(all.hits.len(), 5);
        assert_eq!(all.stopped, "");
    }

    #[test]
    fn the_recycle_bin_is_never_searched() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("needle-live.txt"), b"x");
        write(
            &root.path().join(".atnas-trash/id/needle-deleted.txt"),
            b"x",
        );
        let outcome =
            search_directory(root.path(), "tank", "needle", SearchLimits::default()).unwrap();
        assert_eq!(outcome.hits.len(), 1);
        assert_eq!(outcome.hits[0].name, "needle-live.txt");
    }

    #[test]
    fn symlinks_are_neither_listed_nor_followed() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        write(&outside.path().join("needle-secret.txt"), b"x");
        std::os::unix::fs::symlink(outside.path(), root.path().join("link")).unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("needle-secret.txt"),
            root.path().join("needle-link.txt"),
        )
        .unwrap();
        write(&root.path().join("needle-real.txt"), b"x");

        let outcome =
            search_directory(root.path(), "tank", "needle", SearchLimits::default()).unwrap();
        assert_eq!(
            outcome
                .hits
                .iter()
                .map(|hit| hit.name.as_str())
                .collect::<Vec<_>>(),
            vec!["needle-real.txt"]
        );
    }

    #[test]
    fn a_blank_query_scans_nothing_and_a_file_root_is_refused() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("a.txt"), b"x");
        let blank = search_directory(root.path(), "tank", "  ", SearchLimits::default()).unwrap();
        assert!(blank.hits.is_empty());
        assert_eq!(
            blank.scanned, 0,
            "a blank query must not walk the tree at all"
        );
        assert_eq!(blank.stopped, "");

        let file = root.path().join("a.txt");
        assert!(search_directory(&file, "tank", "a", SearchLimits::default()).is_err());
        assert!(
            search_directory(
                &root.path().join("missing"),
                "tank",
                "a",
                SearchLimits::default()
            )
            .is_err()
        );
    }

    // ── Content search ──

    fn search_content(root: &Path, query: &str, content: ContentLimits) -> SearchOutcome {
        search_directory(
            root,
            "tank",
            query,
            SearchLimits {
                content: Some(content),
                ..SearchLimits::default()
            },
        )
        .unwrap()
    }

    #[test]
    fn the_default_walk_never_reads_content() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("atnas-home.conf"), b"plain text\n");
        write(&root.path().join("hosts.conf"), b"hostname = atnas-home\n");
        let outcome =
            search_directory(root.path(), "tank", "atnas-home", SearchLimits::default()).unwrap();
        assert!(SearchLimits::default().content.is_none());
        // Only the *name* matched; the file whose content mentions the term was
        // not read, which is what keeps the HTTP endpoint's cost unchanged.
        assert_eq!(outcome.hits.len(), 1);
        assert_eq!(outcome.hits[0].name, "atnas-home.conf");
        assert!(outcome.content_hits.is_empty());
        assert_eq!(outcome.content.bytes_read, 0);
        assert_eq!(outcome.content.inspected, 0);
        assert_eq!(outcome.content_stopped, "");
    }

    #[test]
    fn content_matches_reach_the_answer_with_line_and_excerpt() {
        let root = tempfile::tempdir().unwrap();
        let hosts = b"# managed by atnas\n127.0.0.1 localhost\n10.0.0.5 atnas-home\n".to_vec();
        let readme = b"nothing to see here\n".to_vec();
        write(&root.path().join("etc/hosts.conf"), &hosts);
        write(&root.path().join("readme.txt"), &readme);

        let outcome = search_content(root.path(), "ATNAS-HOME", ContentLimits::default());

        // Case-insensitive, and no file *name* contains the query: this is a
        // content hit, not a name hit.
        assert!(outcome.hits.is_empty());
        assert_eq!(outcome.content_hits.len(), 1);
        let hit = &outcome.content_hits[0];
        assert_eq!(hit.path, "tank/etc/hosts.conf");
        assert_eq!(hit.name, "hosts.conf");
        assert_eq!(hit.line, 3);
        assert_eq!(hit.excerpt, "10.0.0.5 atnas-home");
        assert!(!hit.prefix_only, "both files were shorter than the prefix");
        assert_eq!(outcome.content.inspected, 2);
        assert_eq!(
            outcome.content.bytes_read,
            (hosts.len() + readme.len()) as u64
        );
        assert_eq!(outcome.content_stopped, "");
    }

    #[test]
    fn a_line_number_counts_from_one_and_the_excerpt_is_the_matching_line() {
        let root = tempfile::tempdir().unwrap();
        write(
            &root.path().join("first.conf"),
            b"the needle is on the first line\nsecond\n",
        );
        write(
            &root.path().join("third.conf"),
            b"one\ntwo\n   the needle is on the third line   \nfour\n",
        );

        let outcome = search_content(root.path(), "needle", ContentLimits::default());

        let mut lines: Vec<(String, usize)> = outcome
            .content_hits
            .iter()
            .map(|hit| (hit.name.clone(), hit.line))
            .collect();
        lines.sort_unstable();
        assert_eq!(
            lines,
            vec![("first.conf".to_string(), 1), ("third.conf".to_string(), 3)]
        );
        // The excerpt is trimmed and contains no other line.
        let third = outcome
            .content_hits
            .iter()
            .find(|hit| hit.name == "third.conf")
            .unwrap();
        assert_eq!(third.excerpt, "the needle is on the third line");
    }

    #[test]
    fn a_binary_file_is_skipped_by_the_nul_sniff_and_counted() {
        let root = tempfile::tempdir().unwrap();
        // The term is in the file's first bytes, before the NUL: a naive reader
        // would report it. The sniff refuses the file before matching.
        let mut binary = b"hostname = atnas-home\n".to_vec();
        binary.extend_from_slice(&[0u8; 4]);
        binary.extend_from_slice(&[0xff, 0xfe, 0x00, 0x01]);
        write(&root.path().join("blob.bin"), &binary);
        write(&root.path().join("text.conf"), b"hostname = atnas-home\n");

        let outcome = search_content(root.path(), "atnas-home", ContentLimits::default());

        assert_eq!(outcome.content_hits.len(), 1);
        assert_eq!(outcome.content_hits[0].name, "text.conf");
        assert_eq!(outcome.content.skipped_non_text, 1);
        assert_eq!(outcome.content.inspected, 1);
        // The bytes were read (and paid for) before the sniff gave up.
        assert!(outcome.content.bytes_read >= binary.len() as u64);
    }

    #[test]
    fn a_file_above_the_per_file_cap_is_never_read_and_is_counted() {
        let root = tempfile::tempdir().unwrap();
        // The term appears only *beyond* the 512 KiB per-file cap, so no
        // implementation that respects the cap can find it. What the answer must
        // not do is claim the file was searched and has no match: the file is
        // refused before any read and counted as `skipped_large`.
        let mut huge = vec![b'x'; MAX_CONTENT_FILE_BYTES as usize];
        huge.extend_from_slice(b"\nhostname = atnas-home\n");
        assert!(huge.len() as u64 > MAX_CONTENT_FILE_BYTES);
        write(&root.path().join("huge.log"), &huge);

        let outcome = search_content(root.path(), "atnas-home", ContentLimits::default());

        assert!(
            outcome.content_hits.is_empty(),
            "a file over the cap is not read at all, so it cannot match"
        );
        assert_eq!(outcome.content.skipped_large, 1);
        assert_eq!(outcome.content.inspected, 0);
        assert_eq!(outcome.content.bytes_read, 0);
    }

    #[test]
    fn a_hit_in_the_prefix_of_a_longer_file_is_marked_prefix_only() {
        let root = tempfile::tempdir().unwrap();
        let short = b"hostname = atnas-home\n".to_vec();
        let mut long = b"hostname = atnas-home\n".to_vec();
        long.resize(CONTENT_PREFIX_BYTES + 4_096, b'.');
        assert!(long.len() as u64 <= MAX_CONTENT_FILE_BYTES);
        assert!(long.len() > CONTENT_PREFIX_BYTES);
        write(&root.path().join("long.conf"), &long);
        write(&root.path().join("short.conf"), &short);

        let outcome = search_content(root.path(), "atnas-home", ContentLimits::default());

        assert_eq!(outcome.content_hits.len(), 2);
        let long_hit = outcome
            .content_hits
            .iter()
            .find(|hit| hit.name == "long.conf")
            .unwrap();
        let short_hit = outcome
            .content_hits
            .iter()
            .find(|hit| hit.name == "short.conf")
            .unwrap();
        assert!(
            long_hit.prefix_only,
            "the match is in the read prefix and the file continues past it"
        );
        assert!(
            !short_hit.prefix_only,
            "a file that fits in the prefix was read completely"
        );
        // Only the prefix was read from the long file, plus the whole short one.
        assert_eq!(
            outcome.content.bytes_read,
            CONTENT_PREFIX_BYTES as u64 + short.len() as u64
        );
    }

    #[test]
    fn reading_a_path_that_is_not_a_readable_file_is_an_io_error() {
        let root = tempfile::tempdir().unwrap();
        // A directory opens but cannot be read as a stream.
        assert!(read_prefix(root.path(), 16).is_err());
        assert!(read_prefix(&root.path().join("missing"), 16).is_err());
    }

    #[test]
    fn a_file_that_cannot_be_read_is_skipped_and_counted() {
        use std::os::unix::fs::PermissionsExt;

        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("locked.conf"), b"hostname = atnas-home\n");
        write(&root.path().join("open.conf"), b"hostname = atnas-home\n");
        let locked = root.path().join("locked.conf");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        // This gate runs as root, which ignores mode bits. Assert the skip where
        // the kernel actually refuses the read, and the other documented
        // behaviour (the name walk is untouched) everywhere. The unreadable
        // branch is also covered without permissions by the test above.
        let refused = std::fs::File::open(&locked).is_err();

        let outcome = search_content(root.path(), "atnas-home", ContentLimits::default());

        assert!(
            outcome.hits.is_empty(),
            "the query matches no file name; this is a content-only scenario"
        );
        assert!(
            outcome.scanned >= 2,
            "the unreadable file does not stop the walk"
        );
        assert!(outcome.content.bytes_read > 0);
        if refused {
            assert_eq!(outcome.content.unreadable, 1);
            assert_eq!(outcome.content_hits.len(), 1);
            assert_eq!(outcome.content_hits[0].name, "open.conf");
        } else {
            assert_eq!(outcome.content.unreadable, 0);
            assert_eq!(outcome.content_hits.len(), 2);
        }
        // Leave the temporary directory removable for non-root runs.
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o644)).ok();
    }

    #[test]
    fn symlinks_are_not_followed_for_content_either() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        write(
            &outside.path().join("secret.conf"),
            b"hostname = atnas-private\n",
        );
        std::os::unix::fs::symlink(
            outside.path().join("secret.conf"),
            root.path().join("secret-link.conf"),
        )
        .unwrap();
        write(&root.path().join("local.conf"), b"hostname = atnas-local\n");

        let outcome = search_content(root.path(), "atnas-private", ContentLimits::default());

        assert!(
            outcome.content_hits.is_empty(),
            "the link points outside the mount and is never opened"
        );
        assert_eq!(outcome.hits.len(), 0, "nor is it listed by name");
        // Only the local file was inspected.
        assert_eq!(outcome.content.inspected, 1);
    }

    #[test]
    fn entries_that_are_not_regular_files_are_never_opened() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("real.conf"), b"hostname = atnas-home\n");
        // A UNIX socket is the deterministic stand-in for "not a regular file":
        // it exists in the listing, it is not a directory, and opening it fails
        // (a FIFO is the dangerous case — `File::open` on one blocks until a
        // writer appears, which is exactly why the content pass never opens
        // anything but a regular file).
        let socket = root.path().join("engine.sock");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();

        let outcome = search_content(root.path(), "atnas-home", ContentLimits::default());

        assert_eq!(outcome.content.skipped_not_regular, 1);
        assert_eq!(outcome.content.inspected, 1);
        assert_eq!(outcome.content_hits.len(), 1);
        assert_eq!(outcome.content_hits[0].name, "real.conf");
        assert_eq!(outcome.content.unreadable, 0, "it was never opened at all");
    }

    #[test]
    fn the_byte_budget_stops_inspection_and_keeps_what_was_found() {
        let root = tempfile::tempdir().unwrap();
        for name in ["a.conf", "b.conf", "c.conf"] {
            let mut bytes = b"hostname = atnas-home\n".to_vec();
            bytes.resize(1_024, b'.');
            write(&root.path().join(name), &bytes);
        }

        let outcome = search_content(
            root.path(),
            "atnas-home",
            ContentLimits {
                max_total_bytes: 2_048,
                prefix_bytes: 1_024,
                ..ContentLimits::default()
            },
        );

        assert_eq!(outcome.content_stopped, "bytes");
        assert_eq!(outcome.content.bytes_read, 2_048, "the budget is exact");
        assert_eq!(
            outcome.content_hits.len(),
            2,
            "the hits found before the budget ran out are still returned"
        );
        // The name walk is not affected by the content budget.
        assert_eq!(outcome.stopped, "");
        assert!(outcome.scanned >= 3);
    }

    #[test]
    fn the_content_hit_cap_stops_inspection_but_not_the_name_walk() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..5 {
            write(
                &root.path().join(format!("note-{index}.conf")),
                b"hostname = atnas-home\n",
            );
        }
        // A name match that sits anywhere in the read_dir order: the walk must
        // still reach it after content inspection has given up.
        write(&root.path().join("atnas-home.conf"), b"plain\n");

        let outcome = search_content(
            root.path(),
            "atnas-home",
            ContentLimits {
                max_hits: 2,
                ..ContentLimits::default()
            },
        );

        assert_eq!(outcome.content_hits.len(), 2);
        assert_eq!(outcome.content_stopped, "results");
        assert_eq!(outcome.hits.len(), 1, "the name walk kept going");
        assert_eq!(outcome.hits[0].name, "atnas-home.conf");
        // `inspected` is order-dependent and must NOT be asserted as an exact value:
        // read_dir order is not stable (it differs between ext4 and tmpfs, which is how
        // this test flaked), so the non-matching `atnas-home.conf` may be seen before or
        // after the two hits. Two hits stop the inspection, so the count is 2 or 3 - and
        // both are correct behaviour.
        assert!(
            (2..=3).contains(&outcome.content.inspected),
            "inspected {} files; expected 2 (both hits first) or 3 (the non-match seen first)",
            outcome.content.inspected
        );
    }

    #[test]
    fn a_query_with_regex_metacharacters_is_matched_literally() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("literal.txt"), b"mode = .*\n");
        write(&root.path().join("other.txt"), b"hello world\n");

        let literal = search_content(root.path(), ".*", ContentLimits::default());
        assert_eq!(
            literal.content_hits.len(),
            1,
            "`.*` is two literal characters, so it matches one file"
        );
        assert_eq!(literal.content_hits[0].name, "literal.txt");

        // If the query were compiled as a regex these would match `other.txt`.
        assert!(
            search_content(root.path(), "h.llo", ContentLimits::default())
                .content_hits
                .is_empty()
        );
        assert!(
            search_content(root.path(), "^hello", ContentLimits::default())
                .content_hits
                .is_empty()
        );
        assert!(
            search_content(root.path(), "hello.*", ContentLimits::default())
                .content_hits
                .is_empty()
        );
    }

    #[test]
    fn an_excerpt_is_bounded_contains_the_match_and_reports_its_line() {
        let text = "first line\nsecond line\n  the needle is here  \nfourth\n";
        let offset = text.find("needle").unwrap();
        assert_eq!(excerpt_around(text, offset, 6), "the needle is here");

        // A line longer than the bound keeps the match and marks the cut sides.
        let long = format!("{}needle{}", "a".repeat(500), "b".repeat(500));
        let excerpt = excerpt_around(&long, 500, 6);
        assert!(
            excerpt.chars().count() <= MAX_EXCERPT_CHARS,
            "excerpt was {} characters",
            excerpt.chars().count()
        );
        assert!(excerpt.contains("needle"));
        assert!(excerpt.starts_with('…'), "{excerpt}");
        assert!(excerpt.ends_with('…'), "{excerpt}");
    }

    #[test]
    fn case_insensitive_search_returns_the_offset_in_the_original_text() {
        assert_eq!(find_case_insensitive("Hello World", "world"), Some(6));
        assert_eq!(find_case_insensitive("Hello", "hello"), Some(0));
        assert_eq!(find_case_insensitive("Hello", "nope"), None);
        // An empty needle is not "match everything".
        assert_eq!(find_case_insensitive("abc", ""), None);
        // A character whose lower-cased form is longer must not shift the
        // answer: `İ` becomes `i̇` (3 bytes), so a naive lowered-offset would
        // point one byte too far into the original text.
        assert_eq!(
            find_case_insensitive("İstanbul", "stanbul"),
            Some("İ".len())
        );
    }
}
