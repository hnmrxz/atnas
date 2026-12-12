//! `search.universal` — one query, answered across the whole system.
//!
//! The command palette already answers "which page is X on?" from the nav tree
//! in the WebUI. This arm answers the other half of the question — "where is X?"
//! — with the four kinds of thing an operator actually looks for: files by name,
//! file *content*, apps and app templates. Pages are deliberately absent (see
//! below).
//!
//! ## Why `pages` is not searched here
//!
//! The engine has no page table: routes live in the WebUI (`$lib/navigation.ts`
//! and `$lib/permissions.ts`), and the same route is visible to one role and
//! hidden from another (a standard user only ever sees `/portal`, VMs disappear
//! on a host without `/dev/kvm`). Re-declaring that list in the engine would
//! create a second source of truth that can disagree with `PAGE_POLICY` — the
//! exact drift class this repository keeps closing. The WebUI already has the
//! viewer's *filtered* navigation (`resolveNavigation`), so page results are
//! produced there, at zero cost and with no possibility of surfacing a page the
//! viewer cannot open.
//!
//! ## What the file groups reuse
//!
//! Nothing is re-implemented: the bounded walk is
//! [`crate::file_search::search_directory`] — the same function behind
//! `GET /api/files/search`. Its vocabulary for a stopped walk (`"results"`,
//! `"scanned"`, `"depth"`, `"time"`) is reused verbatim, its scan/depth/duration
//! caps are shared, and its hit shape is carried through (`/fs`-relative path,
//! name, size, mtime) so the Files page can render a result with the code it
//! already has. What is new is only the *fan-out*: the same walk applied once
//! per accessible filesystem, under one shared deadline and one shared scan
//! budget, stopping as soon as the file group is full.
//!
//! The `content` group is the same walk with content inspection enabled
//! (`SearchLimits::content`), so it adds **no** entries, levels or wall clock of
//! its own: it shares the 50 000-entry scan cap, the 32-level depth cap and the
//! same 5-second deadline. Its one extra budget is bytes read
//! (`file_search::MAX_CONTENT_BYTES`, 256 MiB per call, shared across every
//! filesystem), and each file is read only up to 64 KiB, only if it is at most
//! 512 KiB, and only if its first 8 KiB look like text. A file we did not read
//! is never reported as "no match": the pass reports `content_bytes_read`,
//! `content_stopped` and its skip counters (`content_unreadable`,
//! `content_skipped`). Matching is a case-insensitive substring test, never a
//! regex (see `file_search`'s module docs for why).
//!
//! ## Bounds
//!
//! | bound | value | what it protects |
//! |---|---|---|
//! | total results | `limit` (default [`DEFAULT_LIMIT`], max [`MAX_LIMIT`]) | the answer stays a hint, not a listing |
//! | file hits | [`MAX_FILES`] | the only expensive group |
//! | content hits | [`MAX_CONTENT`] | one row per file, excerpt-sized |
//! | app hits | [`MAX_APPS`] | the palette's readability |
//! | template hits | [`MAX_TEMPLATES`] | the palette's readability |
//! | wall clock | [`MAX_DURATION_MS`] for the whole call | a slow Docker daemon or a 10 TB tree cannot hang the request |
//! | scan budget | `file_search::MAX_SCANNED` entries, shared by every filesystem | a search never walks the whole disk |
//! | depth | `file_search::MAX_DEPTH` levels below each mount | same |
//! | bytes read | `file_search::MAX_CONTENT_BYTES` (256 MiB), shared by the content pass | content search cannot become a bulk copy |
//! | per file | `file_search::MAX_CONTENT_FILE_BYTES` (512 KiB) and `CONTENT_PREFIX_BYTES` (64 KiB read) | one huge file cannot starve the answer |
//!
//! `limit` is split so every kind gets a look-in instead of one group filling the
//! answer: each of the three auxiliary groups reserves `limit / 5` slots (at
//! least one) and files take what is left, up to [`MAX_FILES`]. A caller that
//! asks for 1 therefore gets 1 result, and the default of 30 spends 12 on file
//! names, 6 on content matches, 6 on apps and 6 on templates. The applied caps
//! are echoed back in `bounds` so a caller can say "first N of M" instead of
//! pretending the answer is complete; the groups that hit a bound are listed in
//! `truncated_groups`, and `files_stopped` / `content_stopped` say which walk
//! bound stopped each file pass.
//!
//! ## Scope
//!
//! This arm touches filesystem *content*, so it is gated exactly like
//! `files.search` (which resolves its path through `safe_read_path_for_request`)
//! and like `router::downloads`:
//!
//! - an **owner-scoped** session is refused. Ownership is attached to
//!   subvolumes while a search spans arbitrary directories and snapshots, and
//!   the Files API refuses owner-scoped tokens for the same reason.
//! - a **filesystem-scoped** session searches only its own filesystem:
//!   [`roots_for`] drops every other mount, so a scoped token cannot even learn
//!   that a sibling filesystem's names exist.
//! - an **unscoped** session searches every *mounted* filesystem under `/fs`.
//!   External drives are not walked: they are read-only removable media reached
//!   through `@external` by the file browser, and a name search across them is a
//!   separate product decision rather than an implicit widening of this one.
//!
//! Group membership only: apps and templates are machine-wide metadata, the same
//! visibility `apps.list` and `apps.template.list` already give every management
//! role, so they are not filtered by the session's filesystem.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::*;
use crate::AppState;
use crate::app_templates::TemplateListing;
use crate::auth::Session;
use crate::file_search;

// ── Bounds ─────────────────────────────────────────────────────────

/// Total results returned when the caller does not ask for a size.
pub(crate) const DEFAULT_LIMIT: usize = 30;
/// Most results one call may ask for. The per-group maxima can still make the
/// answer smaller than this.
pub(crate) const MAX_LIMIT: usize = 60;
/// Most file hits in one answer. `file_search::MAX_LIMIT` (500) is the ceiling
/// for a focused search below one directory; a system-wide answer stays smaller
/// because it is a "where is it?" hint rather than a listing.
pub(crate) const MAX_FILES: usize = 30;
/// Most content hits in one answer. One row per file (not per matching line):
/// a hit is "this file mentions it", and the row's job is to show where.
pub(crate) const MAX_CONTENT: usize = 20;
/// Most app hits in one answer.
pub(crate) const MAX_APPS: usize = 10;
/// Most template hits in one answer.
pub(crate) const MAX_TEMPLATES: usize = 10;
/// Wall-clock budget for the whole call: templates, apps and every file walk.
pub(crate) const MAX_DURATION_MS: u64 = file_search::MAX_DURATION_MS;

/// Mirror of `main.rs`'s `FILES_ROOT`. Filesystem mount points live below it,
/// and hit paths are named relative to it so they match what `files.search`
/// returns and what the Files page accepts as `?path=`.
const FILES_ROOT: &str = "/fs";

// ── Request / result types ─────────────────────────────────────────

/// Params of `search.universal`.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct UniversalSearchParams {
    /// Text to look for. Trimmed, matched case-insensitively as a substring
    /// against file names, file *content*, app names/images and template
    /// names/descriptions. Never compiled as a regular expression.
    pub query: String,
    /// Total result budget. Defaults to [`DEFAULT_LIMIT`], clamped to
    /// 1..=[`MAX_LIMIT`].
    #[serde(default)]
    pub limit: Option<usize>,
}

/// One file match, shaped like a `files.search` hit plus the filesystem it is on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct UniversalFileHit {
    /// Filesystem name the hit lives on (`tank`, …).
    pub filesystem: String,
    /// `/fs`-relative path, e.g. `tank/docs/report.pdf`.
    pub path: String,
    /// Final path component.
    pub name: String,
    pub is_dir: bool,
    /// Apparent size; 0 for a directory, matching `files.search`.
    pub size: u64,
    /// Unix timestamp of the last modification, 0 when unknown.
    pub modified: u64,
}

/// One installed-app match.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct UniversalAppHit {
    pub name: String,
    pub image: String,
    /// `running`, `stopped`, `restarting`, `created` or `exited`.
    pub status: String,
    /// `simple` or `compose`.
    pub kind: String,
}

/// One file whose *content* matches, with just enough context to recognise it.
///
/// The excerpt is plain text: the engine never returns HTML (that is how an
/// engine hands an XSS to a UI). Highlighting the match is the WebUI's job, on
/// text it renders as text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct UniversalContentHit {
    /// Filesystem name the hit lives on (`tank`, …).
    pub filesystem: String,
    /// `/fs`-relative path, exactly like [`UniversalFileHit::path`].
    pub path: String,
    pub name: String,
    /// 1-based line number of the first match inside the read prefix.
    pub line: usize,
    /// The matching line, trimmed and bounded to
    /// `file_search::MAX_EXCERPT_CHARS` (200) characters, containing the match.
    pub excerpt: String,
    /// True when the file is longer than the bytes that were read: the match is
    /// real, and more matches (or none) may exist beyond the 64 KiB prefix.
    pub prefix_only: bool,
}

/// A string the WebUI can render in either language, with no locale guessing in
/// the engine. Same pair `apps.template.list` publishes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct UniversalLocalizedText {
    pub en: String,
    pub zh: String,
}

/// One app-template match.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct UniversalTemplateHit {
    pub id: String,
    /// Directory name under the templates root; the id a broken template is
    /// still addressable by.
    pub slug: String,
    pub name: UniversalLocalizedText,
    pub description: UniversalLocalizedText,
    /// False when the template's metadata did not parse — it is still findable
    /// (by id/slug) and still listed, exactly like `apps.template.list` does.
    pub valid: bool,
}

/// The bounds this answer ran under, echoed back so a client can label it
/// honestly ("first 12 file matches").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct UniversalSearchBounds {
    /// Total result budget that was applied.
    pub limit: usize,
    /// Per-group caps that were applied.
    pub files: usize,
    pub content: usize,
    pub apps: usize,
    pub templates: usize,
    /// Wall-clock budget for the whole call.
    pub max_duration_ms: u64,
    /// Directory entries one call may inspect, shared across filesystems and by
    /// both file passes.
    pub max_scanned: usize,
    /// Directory levels walked below each mount.
    pub max_depth: usize,
    /// Bytes the content pass may read in total.
    pub max_content_bytes: u64,
    /// Largest file the content pass may inspect.
    pub max_content_file_bytes: u64,
    /// How much of each file the content pass reads.
    pub content_prefix_bytes: usize,
}

/// The grouped answer.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub(crate) struct UniversalSearchResult {
    /// The query as it was interpreted (trimmed).
    pub query: String,
    pub files: Vec<UniversalFileHit>,
    pub content: Vec<UniversalContentHit>,
    pub apps: Vec<UniversalAppHit>,
    pub templates: Vec<UniversalTemplateHit>,
    /// True when at least one group is incomplete. See `truncated_groups`.
    pub truncated: bool,
    /// Which groups hit a bound, in group order: `"files"`, `"content"`,
    /// `"apps"`, `"templates"`.
    pub truncated_groups: Vec<String>,
    /// Why the name walk stopped early, in `file_search`'s vocabulary
    /// (`"results"`, `"scanned"`, `"depth"`, `"time"`), or `""` when every
    /// accessible filesystem was searched to the end.
    pub files_stopped: String,
    /// Why content inspection stopped early: `"results"` (its own cap),
    /// `"bytes"` (the read budget), `"time"` (the shared deadline), or `""`.
    pub content_stopped: String,
    /// Directory entries inspected by the file walk(s), both passes together.
    pub scanned: usize,
    /// Bytes the content pass actually read.
    pub content_bytes_read: u64,
    /// Files that could not be read (permission, vanished) and were skipped.
    pub content_unreadable: usize,
    /// Files not inspected as text: larger than the per-file cap, a NUL in the
    /// sniffed head, not valid UTF-8, or not a regular file at all.
    pub content_skipped: usize,
    pub elapsed_ms: u64,
    pub bounds: UniversalSearchBounds,
}

// ── Bounds arithmetic ──────────────────────────────────────────────

/// The caps one call runs under. Invariant: `files + content + apps + templates
/// <= limit`, each cap is at most its `MAX_*` constant, and a non-empty query
/// gets at least one slot when `limit` allows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct GroupCaps {
    pub limit: usize,
    pub files: usize,
    pub content: usize,
    pub apps: usize,
    pub templates: usize,
}

/// `limit` clamped into the accepted range.
pub(crate) fn clamp_limit(limit: Option<usize>) -> usize {
    limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT)
}

/// Split the total budget across the groups.
///
/// The three auxiliary groups (content matching, the in-memory app list and the
/// template library) reserve `limit / 5` slots each — at least one, so a small
/// budget still shows every kind — and files take the remainder, capped at
/// [`MAX_FILES`]. Files keep the largest single share on purpose: "where is X?"
/// is usually a file question, and the name walk is the cheapest way to answer
/// it. Below three slots there is no room for every kind, so the budget goes to
/// files: a one-slot answer is the file the operator is looking for.
pub(crate) fn group_caps(limit: usize) -> GroupCaps {
    let limit = limit.clamp(1, MAX_LIMIT);
    if limit < 3 {
        return GroupCaps {
            limit,
            files: limit,
            content: 0,
            apps: 0,
            templates: 0,
        };
    }
    let reserve = (limit / 5).max(1);
    let apps = MAX_APPS.min(reserve).min(limit - 2);
    let templates = MAX_TEMPLATES.min(reserve).min(limit - 1 - apps);
    let content = MAX_CONTENT.min(reserve).min(limit - 1 - apps - templates);
    let files = MAX_FILES.min(limit - apps - templates - content);
    GroupCaps {
        limit,
        files,
        content,
        apps,
        templates,
    }
}

// ── Scoping ────────────────────────────────────────────────────────

/// The scope verdict before any state is touched. Mirrors `router::downloads`
/// and the Files API: an owner-scoped session may not search file content, a
/// filesystem-scoped one is confined by [`roots_for`].
pub(crate) fn scope_refusal(session: &Session) -> Option<&'static str> {
    session.owner.as_ref().map(|_| {
        "access denied: owner-scoped sessions cannot search files — ownership is \
         attached to subvolumes, and a search spans every directory"
    })
}

/// The fields of a mounted filesystem a search needs. A separate struct from
/// `atnas_storage::filesystem::Filesystem` because the walk needs exactly three
/// fields, and tests can build one without a real filesystem.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SearchMount {
    pub name: String,
    pub mounted: bool,
    pub mount_point: Option<String>,
}

impl SearchMount {
    pub(crate) fn from_filesystem(filesystem: &atnas_storage::filesystem::Filesystem) -> Self {
        Self {
            name: filesystem.name.clone(),
            mounted: filesystem.mounted,
            mount_point: filesystem.mount_point.clone(),
        }
    }
}

/// A directory the walk starts from, and how its hits are named.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SearchRoot {
    /// Filesystem name, reported with every hit.
    pub filesystem: String,
    pub path: PathBuf,
    /// How a hit below this root is named to the caller: `/fs`-relative, exactly
    /// like `files.search` returns paths and the Files page deep-links them.
    pub display: String,
}

/// The mount points a session may search.
///
/// A filesystem-scoped session gets only its own; an unscoped one gets every
/// mounted filesystem. Two things are always dropped:
///
/// - a filesystem that is not mounted (there is nothing to walk);
/// - a mount point outside `/fs` (the Files API could not open a hit there, so
///   returning one would be a link to nowhere).
pub(crate) fn roots_for(mounts: &[SearchMount], scope: Option<&str>) -> Vec<SearchRoot> {
    mounts
        .iter()
        .filter(|mount| mount.mounted)
        .filter(|mount| scope.is_none_or(|name| mount.name == name))
        .filter_map(|mount| {
            let path = PathBuf::from(mount.mount_point.as_deref()?);
            let display = path
                .strip_prefix(FILES_ROOT)
                .ok()?
                .to_string_lossy()
                .to_string();
            Some(SearchRoot {
                filesystem: mount.name.clone(),
                path,
                display,
            })
        })
        .collect()
}

// ── Matching: apps and templates ───────────────────────────────────

/// Case-insensitive substring match, same rule as `file_search::matches_name`.
fn text_matches(text: &str, normalised_query: &str) -> bool {
    !normalised_query.is_empty() && text.to_lowercase().contains(normalised_query)
}

/// Every app whose name or image matches. Unbounded by design: the installed-app
/// list is small, and truncation happens in one place ([`assemble`]) so the
/// reporting cannot disagree with the cut.
pub(crate) fn matching_apps(apps: &[atnas_apps::App], query: &str) -> Vec<UniversalAppHit> {
    let normalised = file_search::normalise_query(query);
    if normalised.is_empty() {
        return Vec::new();
    }
    apps.iter()
        .filter(|app| text_matches(&app.name, &normalised) || text_matches(&app.image, &normalised))
        .map(|app| UniversalAppHit {
            name: app.name.clone(),
            image: app.image.clone(),
            status: app.status.clone(),
            kind: app.kind.clone(),
        })
        .collect()
}

/// Every template whose localized name or description matches — both locales at
/// once, so a Chinese operator on an English UI finds a template by 相册 exactly
/// as `apps.template.list` + the gallery's own filter already do. A template
/// whose `template.json` did not parse has no localized text; it stays findable
/// by its id/slug rather than disappearing from search.
pub(crate) fn matching_templates(
    templates: &[TemplateListing],
    query: &str,
) -> Vec<UniversalTemplateHit> {
    let normalised = file_search::normalise_query(query);
    if normalised.is_empty() {
        return Vec::new();
    }
    templates
        .iter()
        .filter(|listing| match &listing.template {
            Some(metadata) => {
                text_matches(&metadata.name.en, &normalised)
                    || text_matches(&metadata.name.zh, &normalised)
                    || text_matches(&metadata.description.en, &normalised)
                    || text_matches(&metadata.description.zh, &normalised)
            }
            None => {
                text_matches(&listing.id, &normalised) || text_matches(&listing.slug, &normalised)
            }
        })
        .map(|listing| {
            let empty = || UniversalLocalizedText {
                en: String::new(),
                zh: String::new(),
            };
            UniversalTemplateHit {
                id: listing.id.clone(),
                slug: listing.slug.clone(),
                name: listing
                    .template
                    .as_ref()
                    .map(|metadata| UniversalLocalizedText {
                        en: metadata.name.en.clone(),
                        zh: metadata.name.zh.clone(),
                    })
                    .unwrap_or_else(|| UniversalLocalizedText {
                        en: listing.id.clone(),
                        zh: listing.id.clone(),
                    }),
                description: listing
                    .template
                    .as_ref()
                    .map(|metadata| UniversalLocalizedText {
                        en: metadata.description.en.clone(),
                        zh: metadata.description.zh.clone(),
                    })
                    .unwrap_or_else(empty),
                valid: listing.valid,
            }
        })
        .collect()
}

// ── Matching: files ────────────────────────────────────────────────

/// What the file fan-out found: names, content, and why either pass stopped.
#[derive(Debug, Default)]
pub(crate) struct FileWalkOutcome {
    pub hits: Vec<UniversalFileHit>,
    pub scanned: usize,
    /// `file_search`'s stop vocabulary, `""` when every root was walked to the
    /// end. The first bound that stopped a walk is the one reported.
    pub stopped: &'static str,
    pub content: Vec<UniversalContentHit>,
    /// Bytes the content pass read, across every root.
    pub content_bytes_read: u64,
    /// `""` when every eligible file on every root was inspected, otherwise the
    /// content pass's stop vocabulary (`"results"`, `"bytes"`, `"time"`).
    pub content_stopped: &'static str,
    pub content_unreadable: usize,
    /// Files not inspected as text (per-file cap, NUL sniff, invalid UTF-8).
    pub content_skipped: usize,
}

/// Walk every root for names containing `query`, and — while the same walk is
/// already visiting each file — for content containing it.
///
/// `cap` bounds the *total* file hits and `content_cap` the *total* content
/// hits; each pass stops collecting as soon as its cap is reached (there is no
/// point walking for rows the caller will never see). Both passes share one
/// deadline, one scan budget and one byte budget, which is what keeps this a
/// single bounded search rather than two: the content pass gets the bytes that
/// are left, never extra time. A root that cannot be read is skipped, never
/// fatal — the same rule `file_search::search_directory` applies to an
/// unreadable subdirectory.
pub(crate) fn walk_files(
    roots: &[SearchRoot],
    query: &str,
    cap: usize,
    content_cap: usize,
    deadline: Instant,
) -> FileWalkOutcome {
    let mut outcome = FileWalkOutcome::default();
    if file_search::normalise_query(query).is_empty() {
        return outcome;
    }
    // The byte budget is shared by every root, like the scan budget.
    let mut content_bytes_left = file_search::MAX_CONTENT_BYTES;
    for root in roots {
        // Both groups can be full independently, and each may outlive the other:
        // a root for which only the name group is full is still walked (for
        // content), and vice versa. The walk is only abandoned once neither
        // group can gain anything.
        let names_done = cap == 0 || outcome.hits.len() >= cap;
        let content_done = content_cap == 0
            || outcome.content.len() >= content_cap
            || content_bytes_left == 0
            || !outcome.content_stopped.is_empty();
        if names_done && content_done {
            break;
        }
        let slots = cap.saturating_sub(outcome.hits.len());
        let content_slots = content_cap.saturating_sub(outcome.content.len());
        if content_cap > 0 && content_slots == 0 && outcome.content_stopped.is_empty() {
            // The content group is full: say so, even if no single walk stopped
            // on it (a later root would otherwise look complete).
            outcome.content_stopped = "results";
        }
        let remaining_scan = file_search::MAX_SCANNED.saturating_sub(outcome.scanned);
        if remaining_scan == 0 {
            outcome.stopped = "scanned";
            break;
        }
        let remaining_ms = deadline
            .saturating_duration_since(Instant::now())
            .as_millis()
            .max(1) as u64;
        // Content is offered to the walk only while it still has both slots and
        // bytes; once either is gone the walk keeps going for names alone.
        let content =
            (content_slots > 0 && content_bytes_left > 0 && outcome.content_stopped.is_empty())
                .then(|| file_search::ContentLimits {
                    max_hits: content_slots,
                    max_total_bytes: content_bytes_left,
                    ..file_search::ContentLimits::default()
                });
        let limits = file_search::SearchLimits {
            // The walker has no "names off" mode, so a root visited only for its
            // content still asks for one name hit; `assemble` drops it and
            // reports the file group as truncated.
            limit: slots.max(1),
            max_depth: file_search::MAX_DEPTH,
            max_scanned: remaining_scan,
            max_duration_ms: remaining_ms,
            content,
        };
        match file_search::search_directory(&root.path, &root.display, query, limits) {
            Ok(walk) => {
                outcome.scanned += walk.scanned;
                outcome
                    .hits
                    .extend(walk.hits.into_iter().map(|hit| UniversalFileHit {
                        filesystem: root.filesystem.clone(),
                        path: hit.path,
                        name: hit.name,
                        is_dir: hit.is_dir,
                        size: hit.size,
                        modified: hit.modified,
                    }));
                outcome.content_bytes_read += walk.content.bytes_read;
                content_bytes_left = content_bytes_left.saturating_sub(walk.content.bytes_read);
                outcome.content_unreadable += walk.content.unreadable;
                outcome.content_skipped += walk.content.skipped_non_text
                    + walk.content.skipped_large
                    + walk.content.skipped_not_regular;
                outcome
                    .content
                    .extend(
                        walk.content_hits
                            .into_iter()
                            .map(|hit| UniversalContentHit {
                                filesystem: root.filesystem.clone(),
                                path: hit.path,
                                name: hit.name,
                                line: hit.line,
                                excerpt: hit.excerpt,
                                prefix_only: hit.prefix_only,
                            }),
                    );
                if !walk.content_stopped.is_empty() && outcome.content_stopped.is_empty() {
                    outcome.content_stopped = walk.content_stopped;
                }
                if !walk.stopped.is_empty() {
                    // The first bound that stopped a name walk is the one
                    // reported, and it does not end the fan-out by itself: the
                    // content group may still have room on another root.
                    outcome.stopped = walk.stopped;
                }
            }
            Err(error) => {
                tracing::warn!(
                    "search.universal: skipping {} ({}): {error}",
                    root.path.display(),
                    root.filesystem
                );
            }
        }
    }
    outcome
}

// ── Assembly ───────────────────────────────────────────────────────

/// Everything the collectors found, before the caps are applied.
#[derive(Debug, Default)]
pub(crate) struct GroupParts {
    pub files: Vec<UniversalFileHit>,
    pub content: Vec<UniversalContentHit>,
    pub apps: Vec<UniversalAppHit>,
    pub templates: Vec<UniversalTemplateHit>,
    /// True when the name walk stopped on a bound of its own (scan, depth or
    /// time), which is incomplete even if the per-group cap was not reached.
    pub files_walk_truncated: bool,
    pub files_stopped: String,
    /// True when the content pass stopped on a bound of its own.
    pub content_walk_truncated: bool,
    pub content_stopped: String,
    pub content_bytes_read: u64,
    pub content_unreadable: usize,
    pub content_skipped: usize,
    pub scanned: usize,
}

/// Apply the caps, in group order, and report which groups lost rows.
///
/// The one place that truncates, so `truncated` and the returned rows cannot
/// disagree. Groups fill files → content → apps → templates, which is the order
/// the palette renders them in; the total budget is enforced last as a safety
/// net (the caps are already sized so it is not needed).
pub(crate) fn assemble(
    query: &str,
    caps: GroupCaps,
    parts: GroupParts,
    elapsed_ms: u64,
) -> UniversalSearchResult {
    let GroupParts {
        files,
        content,
        apps,
        templates,
        files_walk_truncated,
        files_stopped,
        content_walk_truncated,
        content_stopped,
        content_bytes_read,
        content_unreadable,
        content_skipped,
        scanned,
    } = parts;

    let mut truncated_groups: Vec<String> = Vec::new();
    let note = |groups: &mut Vec<String>, group: &str| {
        if !groups.iter().any(|existing| existing == group) {
            groups.push(group.to_string());
        }
    };

    let mut remaining = caps.limit;

    let file_slots = caps.files.min(remaining);
    let file_count = files.len();
    let files: Vec<UniversalFileHit> = files.into_iter().take(file_slots).collect();
    if files_walk_truncated || file_count > file_slots {
        note(&mut truncated_groups, "files");
    }
    remaining -= files.len();

    let content_slots = caps.content.min(remaining);
    let content_count = content.len();
    let content: Vec<UniversalContentHit> = content.into_iter().take(content_slots).collect();
    if content_walk_truncated || content_count > content_slots {
        note(&mut truncated_groups, "content");
    }
    remaining -= content.len();

    let app_slots = caps.apps.min(remaining);
    let app_count = apps.len();
    let apps: Vec<UniversalAppHit> = apps.into_iter().take(app_slots).collect();
    if app_count > app_slots {
        note(&mut truncated_groups, "apps");
    }
    remaining -= apps.len();

    let template_slots = caps.templates.min(remaining);
    let template_count = templates.len();
    let templates: Vec<UniversalTemplateHit> = templates.into_iter().take(template_slots).collect();
    if template_count > template_slots {
        note(&mut truncated_groups, "templates");
    }

    UniversalSearchResult {
        query: query.to_string(),
        files,
        content,
        apps,
        templates,
        truncated: !truncated_groups.is_empty(),
        truncated_groups,
        files_stopped,
        content_stopped,
        scanned,
        content_bytes_read,
        content_unreadable,
        content_skipped,
        elapsed_ms,
        bounds: UniversalSearchBounds {
            limit: caps.limit,
            files: caps.files,
            content: caps.content,
            apps: caps.apps,
            templates: caps.templates,
            max_duration_ms: MAX_DURATION_MS,
            max_scanned: file_search::MAX_SCANNED,
            max_depth: file_search::MAX_DEPTH,
            max_content_bytes: file_search::MAX_CONTENT_BYTES,
            max_content_file_bytes: file_search::MAX_CONTENT_FILE_BYTES,
            content_prefix_bytes: file_search::CONTENT_PREFIX_BYTES,
        },
    }
}

// ── RPC surface ────────────────────────────────────────────────────

/// Run the search. The only non-pure step is gathering the inputs; the grouping,
/// capping and reporting live in [`assemble`] so they can be tested without an
/// `AppState`.
// `Response` is `atnas_common`'s shared JSON-RPC error type, returned by every
// handler and router arm; boxing it here would ripple through all of them.
#[allow(clippy::result_large_err)]
async fn universal_search(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Result<UniversalSearchResult, Response> {
    if let Some(message) = scope_refusal(session) {
        return Err(err(req, message));
    }
    let params: UniversalSearchParams = parse_params(req).map_err(|e| invalid(req, e))?;
    let query = params.query.trim().to_string();
    if query.is_empty() {
        return Err(invalid(req, "query must not be empty"));
    }
    if query.chars().count() > file_search::MAX_QUERY_LEN {
        return Err(invalid(
            req,
            format!(
                "query must be at most {} characters",
                file_search::MAX_QUERY_LEN
            ),
        ));
    }

    let caps = group_caps(clamp_limit(params.limit));
    let started = Instant::now();
    let deadline = started + Duration::from_millis(MAX_DURATION_MS);

    // Cheap groups first: they are in-memory or a handful of files, and the
    // file walk gets whatever wall clock they leave behind.
    let library = crate::app_templates::TemplateLibrary::load(&state.template_dir).await;
    let templates = matching_templates(&library.listings(), &query);

    let apps = match state.apps.list().await {
        Ok(apps) => matching_apps(&apps, &query),
        // One unavailable data source must not turn "where is X?" into an error:
        // the other groups still answer. The failure is logged, and the UI shows
        // an empty app group rather than a broken palette.
        Err(error) => {
            tracing::warn!("search.universal: listing apps failed: {error}");
            Vec::new()
        }
    };

    let mounts = match state.filesystems.list().await {
        Ok(filesystems) => filesystems
            .iter()
            .map(SearchMount::from_filesystem)
            .collect::<Vec<_>>(),
        Err(error) => return Err(err(req, error)),
    };
    let roots = roots_for(&mounts, session.filesystem.as_deref());

    let remaining = deadline.saturating_duration_since(Instant::now());
    let walk = if roots.is_empty() {
        FileWalkOutcome::default()
    } else if remaining.is_zero() {
        FileWalkOutcome {
            stopped: "time",
            ..FileWalkOutcome::default()
        }
    } else {
        let walk_deadline = Instant::now() + remaining;
        let walk_query = query.clone();
        // Blocking I/O off the async runtime: the walk stats thousands of
        // entries, and now reads a bounded prefix of each text file, and must
        // not stall every other request on this worker.
        tokio::task::spawn_blocking(move || {
            walk_files(&roots, &walk_query, caps.files, caps.content, walk_deadline)
        })
        .await
        .map_err(|error| err(req, format!("search worker failed: {error}")))?
    };

    Ok(assemble(
        &query,
        caps,
        GroupParts {
            files: walk.hits,
            content: walk.content,
            apps,
            templates,
            files_walk_truncated: !walk.stopped.is_empty(),
            files_stopped: walk.stopped.to_string(),
            content_walk_truncated: !walk.content_stopped.is_empty(),
            content_stopped: walk.content_stopped.to_string(),
            content_bytes_read: walk.content_bytes_read,
            content_unreadable: walk.content_unreadable,
            content_skipped: walk.content_skipped,
            scanned: walk.scanned,
        },
        started.elapsed().as_millis() as u64,
    ))
}

pub(super) async fn try_route(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Option<Response> {
    Some(match req.method.as_str() {
        "search.universal" => match universal_search(req, state, session).await {
            Ok(result) => ok(req, result),
            Err(response) => response,
        },
        _ => return None,
    })
}

// ── Tests ──────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_templates::{Localized, TemplateMetadata};
    use crate::auth::Role;

    fn write(path: &std::path::Path, bytes: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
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

    fn mount(name: &str, mounted: bool, point: Option<&str>) -> SearchMount {
        SearchMount {
            name: name.to_string(),
            mounted,
            mount_point: point.map(str::to_string),
        }
    }

    /// `App` has five required fields and defaults for the rest, so the shortest
    /// honest fake is a JSON literal through its own `Deserialize` impl.
    fn app(name: &str, image: &str) -> atnas_apps::App {
        serde_json::from_value(serde_json::json!({
            "name": name,
            "image": image,
            "status": "running",
            "created": "2026-01-01T00:00:00Z",
            "kind": "simple",
        }))
        .expect("a minimal App record must deserialize")
    }

    fn template(id: &str, name_en: &str, name_zh: &str) -> TemplateListing {
        TemplateListing {
            id: id.to_string(),
            slug: id.to_string(),
            valid: true,
            problems: Vec::new(),
            template: Some(TemplateMetadata {
                id: id.to_string(),
                version: 1,
                name: Localized {
                    en: name_en.to_string(),
                    zh: name_zh.to_string(),
                },
                description: Localized {
                    en: format!("{name_en} description"),
                    zh: format!("{name_zh}描述"),
                },
                category: "media".to_string(),
                icon: "icon.svg".to_string(),
                upstream: "https://example.com".to_string(),
                hardware_accel: Vec::new(),
                params: Vec::new(),
                ports: Vec::new(),
                volumes: Vec::new(),
                notes: None,
            }),
        }
    }

    fn broken_template(id: &str) -> TemplateListing {
        TemplateListing {
            id: id.to_string(),
            slug: id.to_string(),
            valid: false,
            problems: vec!["template.json: unexpected end of input".to_string()],
            template: None,
        }
    }

    fn far_deadline() -> Instant {
        Instant::now() + Duration::from_secs(60)
    }

    // ── Bounds ──

    #[test]
    fn caps_fit_the_total_and_their_own_maxima() {
        for limit in 1..=MAX_LIMIT {
            let caps = group_caps(limit);
            assert_eq!(caps.limit, limit);
            assert!(
                caps.files + caps.content + caps.apps + caps.templates <= limit,
                "limit {limit} over-allocated: {caps:?}"
            );
            assert!(caps.files <= MAX_FILES);
            assert!(caps.content <= MAX_CONTENT);
            assert!(caps.apps <= MAX_APPS);
            assert!(caps.templates <= MAX_TEMPLATES);
            // Files are the group the answer is usually about, so they never get
            // a smaller share than an auxiliary group, and strictly more from the
            // point where the split has room to say so.
            assert!(caps.files >= caps.content, "limit {limit}: {caps:?}");
            assert!(caps.files >= caps.apps, "limit {limit}: {caps:?}");
            if limit >= 5 {
                assert!(caps.files > caps.content, "limit {limit}: {caps:?}");
                assert!(caps.files > caps.apps, "limit {limit}: {caps:?}");
            }
        }
        // The default budget keeps the largest single share for file names.
        let caps = group_caps(DEFAULT_LIMIT);
        assert_eq!(
            caps,
            GroupCaps {
                limit: 30,
                files: 12,
                content: 6,
                apps: 6,
                templates: 6
            }
        );
        // A one-slot budget is honoured exactly.
        let tiny = group_caps(1);
        assert_eq!(tiny.files + tiny.content + tiny.apps + tiny.templates, 1);
    }

    #[test]
    fn limit_is_defaulted_and_clamped() {
        assert_eq!(clamp_limit(None), DEFAULT_LIMIT);
        assert_eq!(clamp_limit(Some(0)), 1);
        assert_eq!(clamp_limit(Some(5)), 5);
        assert_eq!(clamp_limit(Some(MAX_LIMIT + 100)), MAX_LIMIT);
    }

    #[test]
    fn every_group_is_capped_and_the_groups_that_hit_a_bound_are_reported() {
        let caps = group_caps(30);
        let parts = GroupParts {
            files: (0..40)
                .map(|index| UniversalFileHit {
                    filesystem: "tank".into(),
                    path: format!("tank/file-{index}.txt"),
                    name: format!("file-{index}.txt"),
                    is_dir: false,
                    size: 1,
                    modified: 0,
                })
                .collect(),
            content: (0..40)
                .map(|index| UniversalContentHit {
                    filesystem: "tank".into(),
                    path: format!("tank/config-{index}.conf"),
                    name: format!("config-{index}.conf"),
                    line: 3,
                    excerpt: "hostname = atnas".into(),
                    prefix_only: false,
                })
                .collect(),
            apps: (0..15)
                .map(|index| UniversalAppHit {
                    name: format!("app-{index}"),
                    image: "example/app".into(),
                    status: "running".into(),
                    kind: "simple".into(),
                })
                .collect(),
            templates: (0..12)
                .map(|index| UniversalTemplateHit {
                    id: format!("template-{index}"),
                    slug: format!("template-{index}"),
                    name: UniversalLocalizedText {
                        en: "Template".into(),
                        zh: "模板".into(),
                    },
                    description: UniversalLocalizedText {
                        en: String::new(),
                        zh: String::new(),
                    },
                    valid: true,
                })
                .collect(),
            files_walk_truncated: true,
            files_stopped: "results".into(),
            content_walk_truncated: true,
            content_stopped: "bytes".into(),
            content_bytes_read: 4_096,
            content_unreadable: 2,
            content_skipped: 5,
            scanned: 123,
        };

        let result = assemble("file", caps, parts, 7);

        assert_eq!(result.files.len(), caps.files);
        assert_eq!(result.content.len(), caps.content);
        assert_eq!(result.apps.len(), caps.apps);
        assert_eq!(result.templates.len(), caps.templates);
        assert!(
            result.files.len() + result.content.len() + result.apps.len() + result.templates.len()
                <= 30
        );
        assert!(result.truncated);
        assert_eq!(
            result.truncated_groups,
            vec![
                "files".to_string(),
                "content".to_string(),
                "apps".to_string(),
                "templates".to_string()
            ]
        );
        assert_eq!(result.files_stopped, "results");
        assert_eq!(result.content_stopped, "bytes");
        assert_eq!(result.content_bytes_read, 4_096);
        assert_eq!(result.content_unreadable, 2);
        assert_eq!(result.content_skipped, 5);
        assert_eq!(result.scanned, 123);
        assert_eq!(result.elapsed_ms, 7);
        assert_eq!(result.bounds.limit, 30);
        assert_eq!(result.bounds.files, caps.files);
        assert_eq!(result.bounds.content, caps.content);
        assert_eq!(
            result.bounds.max_content_bytes,
            file_search::MAX_CONTENT_BYTES
        );
        assert_eq!(
            result.bounds.max_content_file_bytes,
            file_search::MAX_CONTENT_FILE_BYTES
        );
        assert_eq!(
            result.bounds.content_prefix_bytes,
            file_search::CONTENT_PREFIX_BYTES
        );
        assert_eq!(result.query, "file");
    }

    #[test]
    fn a_group_that_fits_is_not_reported_as_truncated() {
        let caps = group_caps(30);
        let parts = GroupParts {
            files: vec![UniversalFileHit {
                filesystem: "tank".into(),
                path: "tank/a.txt".into(),
                name: "a.txt".into(),
                is_dir: false,
                size: 1,
                modified: 0,
            }],
            content: vec![UniversalContentHit {
                filesystem: "tank".into(),
                path: "tank/a.txt".into(),
                name: "a.txt".into(),
                line: 1,
                excerpt: "hostname = atnas".into(),
                prefix_only: false,
            }],
            apps: Vec::new(),
            templates: Vec::new(),
            files_walk_truncated: false,
            files_stopped: String::new(),
            content_walk_truncated: false,
            content_stopped: String::new(),
            content_bytes_read: 12,
            content_unreadable: 0,
            content_skipped: 0,
            scanned: 3,
        };
        let result = assemble("a", caps, parts, 1);
        assert!(!result.truncated);
        assert!(result.truncated_groups.is_empty());
        assert_eq!(result.files_stopped, "");
        assert_eq!(result.content_stopped, "");
        assert_eq!(result.content.len(), 1);
        assert_eq!(result.content_bytes_read, 12);
    }

    #[test]
    fn a_query_matching_nothing_is_an_answer_and_not_an_error() {
        let caps = group_caps(DEFAULT_LIMIT);
        let result = assemble("zzzz", caps, GroupParts::default(), 0);
        assert!(result.files.is_empty());
        assert!(result.content.is_empty());
        assert!(result.apps.is_empty());
        assert!(result.templates.is_empty());
        assert!(!result.truncated);
        assert!(result.truncated_groups.is_empty());
        assert_eq!(result.query, "zzzz");
        assert_eq!(result.scanned, 0);
        assert_eq!(result.content_bytes_read, 0);
    }

    // ── Files ──

    #[test]
    fn the_file_group_comes_from_the_bounded_walk_and_names_hits_from_the_mount() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("report.txt"), b"x");
        write(&root.path().join("docs/2026 report.pdf"), b"xy");
        write(&root.path().join("docs/trip/photo.jpg"), b"xyz");
        let roots = vec![SearchRoot {
            filesystem: "tank".into(),
            path: root.path().to_path_buf(),
            display: "tank".into(),
        }];

        let outcome = walk_files(&roots, "report", 10, 0, far_deadline());

        let mut paths: Vec<&str> = outcome.hits.iter().map(|hit| hit.path.as_str()).collect();
        paths.sort_unstable();
        assert_eq!(paths, vec!["tank/docs/2026 report.pdf", "tank/report.txt"]);
        assert!(outcome.hits.iter().all(|hit| hit.filesystem == "tank"));
        let file = outcome
            .hits
            .iter()
            .find(|hit| hit.name == "report.txt")
            .unwrap();
        assert!(!file.is_dir);
        assert_eq!(file.size, 1);
        assert!(file.modified > 0);
        assert_eq!(outcome.stopped, "");
        assert!(outcome.scanned > 0);
    }

    #[test]
    fn the_file_group_stops_at_its_cap_and_says_results() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..10 {
            write(&root.path().join(format!("needle-{index}.txt")), b"x");
        }
        let roots = vec![SearchRoot {
            filesystem: "tank".into(),
            path: root.path().to_path_buf(),
            display: "tank".into(),
        }];
        let outcome = walk_files(&roots, "needle", 3, 0, far_deadline());
        assert_eq!(outcome.hits.len(), 3);
        assert_eq!(outcome.stopped, "results");

        let result = assemble(
            "needle",
            group_caps(DEFAULT_LIMIT),
            GroupParts {
                files: outcome.hits,
                files_walk_truncated: true,
                files_stopped: outcome.stopped.to_string(),
                scanned: outcome.scanned,
                ..GroupParts::default()
            },
            0,
        );
        assert!(result.truncated);
        assert_eq!(result.truncated_groups, vec!["files".to_string()]);
    }

    #[test]
    fn a_blank_query_walks_nothing() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("a.txt"), b"x");
        let roots = vec![SearchRoot {
            filesystem: "tank".into(),
            path: root.path().to_path_buf(),
            display: "tank".into(),
        }];
        let outcome = walk_files(&roots, "   ", 10, 0, far_deadline());
        assert!(outcome.hits.is_empty());
        assert_eq!(outcome.scanned, 0);
    }

    #[test]
    fn a_full_file_group_does_not_stop_the_content_group_on_another_filesystem() {
        // Two "filesystems". The first fills the name group with files whose
        // *names* match; the second has no name match at all but contains the
        // term inside its files. The two groups are capped independently, so
        // filling one must not silence the other — that is what "one walk,
        // shared budget" has to mean in practice.
        let names = tempfile::tempdir().unwrap();
        for index in 0..5 {
            write(
                &names.path().join(format!("atnas-home-{index}.conf")),
                b"nothing interesting\n",
            );
        }
        let content = tempfile::tempdir().unwrap();
        for index in 0..5 {
            write(
                &content.path().join(format!("config-{index}.conf")),
                b"hostname = atnas-home\n",
            );
        }
        let roots = vec![
            SearchRoot {
                filesystem: "tank".into(),
                path: names.path().to_path_buf(),
                display: "tank".into(),
            },
            SearchRoot {
                filesystem: "backup".into(),
                path: content.path().to_path_buf(),
                display: "backup".into(),
            },
        ];

        let outcome = walk_files(&roots, "atnas-home", 2, 3, far_deadline());

        assert_eq!(outcome.hits.len(), 2, "the name group is full");
        assert_eq!(outcome.stopped, "results");
        assert_eq!(outcome.content.len(), 3, "the content group keeps going");
        assert_eq!(outcome.content_stopped, "results");
        assert!(
            outcome.content.iter().all(|hit| hit.filesystem == "backup"),
            "the content hits come from the second root"
        );
    }

    #[test]
    fn an_unreadable_mount_is_skipped_instead_of_failing_the_search() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("needle.txt"), b"x");
        let roots = vec![
            SearchRoot {
                filesystem: "gone".into(),
                path: root.path().join("does-not-exist"),
                display: "gone".into(),
            },
            SearchRoot {
                filesystem: "tank".into(),
                path: root.path().to_path_buf(),
                display: "tank".into(),
            },
        ];
        let outcome = walk_files(&roots, "needle", 10, 0, far_deadline());
        assert_eq!(outcome.hits.len(), 1);
        assert_eq!(outcome.hits[0].path, "tank/needle.txt");
    }

    // ── Content ──

    #[test]
    fn the_content_group_comes_from_the_same_walk_and_carries_line_and_excerpt() {
        let root = tempfile::tempdir().unwrap();
        write(
            &root.path().join("etc/hosts.conf"),
            b"# managed by atnas\n127.0.0.1 localhost\n10.0.0.5 atnas-home\n",
        );
        write(&root.path().join("readme.txt"), b"nothing to see\n");
        // The name of the matching file does not contain the query: this is a
        // content hit, not a name hit.
        let roots = vec![SearchRoot {
            filesystem: "tank".into(),
            path: root.path().to_path_buf(),
            display: "tank".into(),
        }];

        let outcome = walk_files(&roots, "ATNAS-HOME", 10, 10, far_deadline());

        assert!(outcome.hits.is_empty(), "the query matches no file name");
        assert_eq!(outcome.content.len(), 1);
        let hit = &outcome.content[0];
        assert_eq!(hit.filesystem, "tank");
        assert_eq!(hit.path, "tank/etc/hosts.conf");
        assert_eq!(hit.name, "hosts.conf");
        assert_eq!(hit.line, 3);
        assert!(hit.excerpt.contains("atnas-home"), "{}", hit.excerpt);
        assert!(!hit.prefix_only);
        assert_eq!(outcome.content_stopped, "");
        assert!(outcome.content_bytes_read > 0);
        assert_eq!(outcome.content_unreadable, 0);
    }

    #[test]
    fn content_is_off_unless_the_caller_asks_for_it() {
        // `GET /api/files/search` passes `content_cap == 0`: the same walk must
        // read no file content at all, which is what keeps that endpoint cheap.
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("hosts.conf"), b"atnas-home\n");
        let roots = vec![SearchRoot {
            filesystem: "tank".into(),
            path: root.path().to_path_buf(),
            display: "tank".into(),
        }];
        let outcome = walk_files(&roots, "atnas-home", 10, 0, far_deadline());
        assert!(outcome.content.is_empty());
        assert_eq!(outcome.content_bytes_read, 0);
        assert_eq!(outcome.content_stopped, "");
    }

    #[test]
    fn the_content_group_stops_at_its_cap_and_says_results() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..5 {
            write(
                &root.path().join(format!("hosts-{index}.conf")),
                b"hostname = atnas-home\n",
            );
        }
        let roots = vec![SearchRoot {
            filesystem: "tank".into(),
            path: root.path().to_path_buf(),
            display: "tank".into(),
        }];

        let outcome = walk_files(&roots, "atnas-home", 10, 2, far_deadline());

        assert_eq!(outcome.content.len(), 2);
        assert_eq!(outcome.content_stopped, "results");
        // The name walk keeps going after the content group is full.
        assert!(outcome.scanned >= 5);

        let result = assemble(
            "atnas-home",
            group_caps(DEFAULT_LIMIT),
            GroupParts {
                content: outcome.content,
                content_walk_truncated: !outcome.content_stopped.is_empty(),
                content_stopped: outcome.content_stopped.to_string(),
                scanned: outcome.scanned,
                ..GroupParts::default()
            },
            0,
        );
        assert!(result.truncated);
        assert_eq!(result.truncated_groups, vec!["content".to_string()]);
        assert_eq!(result.content_stopped, "results");
    }

    #[test]
    fn a_query_with_regex_metacharacters_is_matched_literally() {
        // No regex, ever: `.*` is the two characters `.` `*`, so it matches a
        // file that literally contains `.*` and no other file.
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join("regex.txt"), b"pattern = .*\n");
        write(&root.path().join("plain.txt"), b"hello world\n");
        let roots = vec![SearchRoot {
            filesystem: "tank".into(),
            path: root.path().to_path_buf(),
            display: "tank".into(),
        }];

        let outcome = walk_files(&roots, ".*", 10, 10, far_deadline());
        assert_eq!(outcome.content.len(), 1, "{:?}", outcome.content);
        assert_eq!(outcome.content[0].path, "tank/regex.txt");

        // A regex that would match "hello" if it were compiled is literal too.
        let caret = walk_files(&roots, "^hello", 10, 10, far_deadline());
        assert!(caret.content.is_empty());
        let dot_star_hello = walk_files(&roots, "hello.*", 10, 10, far_deadline());
        assert!(dot_star_hello.content.is_empty());
    }

    #[test]
    fn content_search_is_confined_by_the_same_scope_as_the_name_walk() {
        // The owner-scoped refusal is the same verdict, before any file is read.
        assert!(scope_refusal(&session(None, Some("alice"))).is_some());
        assert!(scope_refusal(&session(Some("tank"), None)).is_none());

        // A filesystem-scoped session resolves to its own mount only, so the
        // content pass on those roots cannot see the sibling filesystem even
        // though its file contains the same term.
        let mounts = vec![
            mount("tank", true, Some("/fs/tank")),
            mount("backup", true, Some("/fs/backup")),
        ];
        assert_eq!(
            roots_for(&mounts, Some("tank"))
                .iter()
                .map(|root| root.filesystem.as_str())
                .collect::<Vec<_>>(),
            vec!["tank"]
        );

        let tank = tempfile::tempdir().unwrap();
        let backup = tempfile::tempdir().unwrap();
        write(&tank.path().join("hosts.conf"), b"hostname = atnas-home\n");
        write(
            &backup.path().join("hosts.conf"),
            b"hostname = atnas-home\n",
        );
        let scoped_roots = vec![SearchRoot {
            filesystem: "tank".into(),
            path: tank.path().to_path_buf(),
            display: "tank".into(),
        }];

        let outcome = walk_files(&scoped_roots, "atnas-home", 10, 10, far_deadline());
        assert_eq!(outcome.content.len(), 1);
        assert_eq!(outcome.content[0].filesystem, "tank");
        assert_eq!(outcome.content[0].path, "tank/hosts.conf");
        assert!(
            backup.path().join("hosts.conf").exists(),
            "the sibling filesystem's file exists and is simply not in scope"
        );
    }

    // ── Apps and templates ──

    #[test]
    fn apps_match_on_name_or_image_in_any_case() {
        let apps = vec![
            app("immich", "ghcr.io/immich-app/immich-server"),
            app("photosync", "ghcr.io/example/syncer"),
            app("jellyfin", "jellyfin/jellyfin"),
        ];
        let names = |query: &str| -> Vec<String> {
            matching_apps(&apps, query)
                .into_iter()
                .map(|hit| hit.name)
                .collect()
        };
        assert_eq!(names("IMMICH"), vec!["immich"]);
        // An image-only hit is still a hit: the operator typed part of the image.
        assert_eq!(names("jellyfin/jellyfin"), vec!["jellyfin"]);
        assert_eq!(names("example"), vec!["photosync"]);
        assert_eq!(names("nope"), Vec::<String>::new());
        assert_eq!(names("  "), Vec::<String>::new());
        let hit = matching_apps(&apps, "immich").remove(0);
        assert_eq!(hit.image, "ghcr.io/immich-app/immich-server");
        assert_eq!(hit.status, "running");
        assert_eq!(hit.kind, "simple");
    }

    #[test]
    fn templates_match_the_localized_name_and_description_in_both_locales() {
        let templates = vec![
            template("immich", "Immich Photos", "Immich 相册"),
            template("jellyfin", "Jellyfin", "Jellyfin 媒体中心"),
        ];
        let names = |query: &str| -> Vec<String> {
            matching_templates(&templates, query)
                .into_iter()
                .map(|hit| hit.id)
                .collect()
        };
        assert_eq!(names("immich"), vec!["immich"]);
        assert_eq!(names("相册"), vec!["immich"], "the Chinese name must match");
        assert_eq!(names("媒体中心"), vec!["jellyfin"]);
        // The description is searched too, and it exists in both locales.
        assert_eq!(names("description"), vec!["immich", "jellyfin"]);
        assert_eq!(names("zzzz"), Vec::<String>::new());

        let hit = matching_templates(&templates, "immich").remove(0);
        assert_eq!(hit.name.en, "Immich Photos");
        assert_eq!(hit.name.zh, "Immich 相册");
        assert!(hit.valid);
    }

    #[test]
    fn a_broken_template_stays_findable_by_its_id() {
        let templates = vec![broken_template("brokenapp")];
        let hits = matching_templates(&templates, "brokenapp");
        assert_eq!(hits.len(), 1);
        assert!(!hits[0].valid);
        assert_eq!(hits[0].name.en, "brokenapp");
        assert_eq!(hits[0].description.en, "");
        assert!(matching_templates(&templates, "nothing").is_empty());
    }

    // ── Scope ──

    #[test]
    fn a_filesystem_scoped_session_searches_only_its_own_filesystem() {
        let mounts = vec![
            mount("tank", true, Some("/fs/tank")),
            mount("backup", true, Some("/fs/backup")),
        ];
        let all = roots_for(&mounts, None);
        assert_eq!(
            all.iter()
                .map(|root| root.display.as_str())
                .collect::<Vec<_>>(),
            vec!["tank", "backup"]
        );
        let scoped = roots_for(&mounts, Some("tank"));
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0].filesystem, "tank");
        assert_eq!(scoped[0].path, PathBuf::from("/fs/tank"));
        // A scope naming a filesystem that is not mounted searches nothing —
        // still an empty answer, never a different filesystem.
        assert!(roots_for(&mounts, Some("gone")).is_empty());
    }

    #[test]
    fn unmounted_and_off_root_mounts_are_never_walked() {
        let mounts = vec![
            mount("tank", false, Some("/fs/tank")),
            mount("removable", true, Some("/media/usb")),
            mount("no-point", true, None),
            mount("ok", true, Some("/fs/ok")),
        ];
        let roots = roots_for(&mounts, None);
        assert_eq!(roots.len(), 1);
        assert_eq!(roots[0].display, "ok");
    }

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
    fn the_method_is_an_ordinary_management_read() {
        // The central gate must classify this as a read: it ends in neither
        // `.list`/`.get`/`.status` nor a mutation suffix, so without the
        // explicit entry only Admin could call it and
        // `declared_roles_match_effective_gate` would fail (the registry says
        // `Any`, which is what every management role needs to search).
        assert!(crate::router::is_read_only("search.universal"));
        assert!(crate::router::is_universally_allowed("search.universal"));
        assert!(crate::router::is_operator_allowed("search.universal"));
        // A standard user reaches the file portal through the HTTP API, not the
        // management RPC surface — the deny-by-default allowlist stays untouched.
        assert!(!crate::router::is_user_allowed("search.universal"));
    }
}
