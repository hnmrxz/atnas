//! Bounded recursive name search behind `GET /api/files/search`.
//!
//! The walk is deliberately small and hard-limited, because the caller is an
//! HTTP request: a search must answer quickly on a 10 TB tree instead of
//! walking it. Every bound is a constant below and every bound that stopped a
//! walk is reported back with the results, so the UI can say "showing the first
//! N matches" rather than pretending the answer is complete.
//!
//! What it does: case-insensitive substring match on the file *name* below one
//! directory. What it never does: read file contents, follow a symlink, descend
//! into a recycle bin, or cross a mount.

use std::collections::VecDeque;
use std::io;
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
/// Wall-clock budget for one search, in milliseconds.
pub const MAX_DURATION_MS: u64 = 5_000;

/// The bounds one search runs under. Defaults are the constants above; the
/// tests shrink them to exercise each stop condition.
#[derive(Debug, Clone, Copy)]
pub struct SearchLimits {
    pub limit: usize,
    pub max_depth: usize,
    pub max_scanned: usize,
    pub max_duration_ms: u64,
}

impl Default for SearchLimits {
    fn default() -> Self {
        Self {
            limit: DEFAULT_LIMIT,
            max_depth: MAX_DEPTH,
            max_scanned: MAX_SCANNED,
            max_duration_ms: MAX_DURATION_MS,
        }
    }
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
    pub limit: usize,
    pub max_depth: usize,
    pub max_scanned: usize,
}

impl SearchOutcome {
    /// True when the answer is incomplete.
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
    Ok(outcome)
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
}
