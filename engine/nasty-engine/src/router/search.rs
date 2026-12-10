//! `search.universal` — one query, answered across the whole system.
//!
//! The command palette already answers "which page is X on?" from the nav tree
//! in the WebUI. This arm answers the other half of the question — "where is X?"
//! — with the three kinds of thing an operator actually looks for: files, apps
//! and app templates. Pages are deliberately absent (see below).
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
//! ## What the file group reuses
//!
//! Nothing is re-implemented: the bounded name walk is
//! [`crate::file_search::search_directory`] — the same function behind
//! `GET /api/files/search`. Its vocabulary for a stopped walk (`"results"`,
//! `"scanned"`, `"depth"`, `"time"`) is reused verbatim, its scan/depth/duration
//! caps are shared, and its hit shape is carried through (`/fs`-relative path,
//! name, size, mtime) so the Files page can render a result with the code it
//! already has. What is new is only the *fan-out*: the same walk applied once
//! per accessible filesystem, under one shared deadline and one shared scan
//! budget, stopping as soon as the file group is full.
//!
//! ## Bounds
//!
//! | bound | value | what it protects |
//! |---|---|---|
//! | total results | `limit` (default [`DEFAULT_LIMIT`], max [`MAX_LIMIT`]) | the answer stays a hint, not a listing |
//! | file hits | [`MAX_FILES`] | the only expensive group |
//! | app hits | [`MAX_APPS`] | the palette's readability |
//! | template hits | [`MAX_TEMPLATES`] | the palette's readability |
//! | wall clock | [`MAX_DURATION_MS`] for the whole call | a slow Docker daemon or a 10 TB tree cannot hang the request |
//! | scan budget | `file_search::MAX_SCANNED` entries, shared by every filesystem | a search never walks the whole disk |
//! | depth | `file_search::MAX_DEPTH` levels below each mount | same |
//!
//! `limit` is split so every kind gets a look-in instead of one group filling the
//! answer: each cheap group reserves `limit / 5` slots (at least one) and files
//! take what is left, up to [`MAX_FILES`]. A caller that asks for 1 therefore
//! gets 1 result, and the default of 30 spends 18 on files, 6 on apps and 6 on
//! templates. The applied caps are echoed back in `bounds` so a caller can say
//! "first N of M" instead of pretending the answer is complete; the groups that
//! hit a bound are listed in `truncated_groups`.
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
    /// against file names, app names/images and template names/descriptions.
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
/// honestly ("first 18 file matches").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, JsonSchema)]
pub(crate) struct UniversalSearchBounds {
    /// Total result budget that was applied.
    pub limit: usize,
    /// Per-group caps that were applied.
    pub files: usize,
    pub apps: usize,
    pub templates: usize,
    /// Wall-clock budget for the whole call.
    pub max_duration_ms: u64,
    /// Directory entries one call may inspect, shared across filesystems.
    pub max_scanned: usize,
    /// Directory levels walked below each mount.
    pub max_depth: usize,
}

/// The grouped answer.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub(crate) struct UniversalSearchResult {
    /// The query as it was interpreted (trimmed).
    pub query: String,
    pub files: Vec<UniversalFileHit>,
    pub apps: Vec<UniversalAppHit>,
    pub templates: Vec<UniversalTemplateHit>,
    /// True when at least one group is incomplete. See `truncated_groups`.
    pub truncated: bool,
    /// Which groups hit a bound, in group order: `"files"`, `"apps"`,
    /// `"templates"`.
    pub truncated_groups: Vec<String>,
    /// Why the file walk stopped early, in `file_search`'s vocabulary
    /// (`"results"`, `"scanned"`, `"depth"`, `"time"`), or `""` when every
    /// accessible filesystem was searched to the end.
    pub files_stopped: String,
    /// Directory entries inspected by the file walk(s).
    pub scanned: usize,
    pub elapsed_ms: u64,
    pub bounds: UniversalSearchBounds,
}

// ── Bounds arithmetic ──────────────────────────────────────────────

/// The caps one call runs under. Invariant: `files + apps + templates <= limit`,
/// each cap is at most its `MAX_*` constant, and a non-empty query gets at least
/// one slot when `limit` allows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct GroupCaps {
    pub limit: usize,
    pub files: usize,
    pub apps: usize,
    pub templates: usize,
}

/// `limit` clamped into the accepted range.
pub(crate) fn clamp_limit(limit: Option<usize>) -> usize {
    limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT)
}

/// Split the total budget across the groups.
///
/// The two cheap groups (matching an in-memory app list and a template library)
/// reserve `limit / 5` slots each — at least one, so a small budget still shows
/// every kind — and files take the remainder, capped at [`MAX_FILES`]. Files
/// dominate on purpose: "where is X?" is usually a file question, and the file
/// group is the only one whose cost grows with the size of the box. Below three
/// slots there is no room for every kind, so the budget goes to files: a one-slot
/// answer is the file the operator is looking for.
pub(crate) fn group_caps(limit: usize) -> GroupCaps {
    let limit = limit.clamp(1, MAX_LIMIT);
    if limit < 3 {
        return GroupCaps {
            limit,
            files: limit,
            apps: 0,
            templates: 0,
        };
    }
    let reserve = (limit / 5).max(1);
    let apps = MAX_APPS.min(reserve).min(limit - 2);
    let templates = MAX_TEMPLATES.min(reserve).min(limit - 1 - apps);
    let files = MAX_FILES.min(limit - apps - templates);
    GroupCaps {
        limit,
        files,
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
/// `nasty_storage::filesystem::Filesystem` because the walk needs exactly three
/// fields, and tests can build one without a real filesystem.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SearchMount {
    pub name: String,
    pub mounted: bool,
    pub mount_point: Option<String>,
}

impl SearchMount {
    pub(crate) fn from_filesystem(filesystem: &nasty_storage::filesystem::Filesystem) -> Self {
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
pub(crate) fn matching_apps(apps: &[nasty_apps::App], query: &str) -> Vec<UniversalAppHit> {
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

/// What the file fan-out found.
#[derive(Debug, Default)]
pub(crate) struct FileWalkOutcome {
    pub hits: Vec<UniversalFileHit>,
    pub scanned: usize,
    /// `file_search`'s stop vocabulary, `""` when every root was walked to the
    /// end. The first bound that stopped a walk is the one reported.
    pub stopped: &'static str,
}

/// Walk every root for names containing `query`, under one deadline and one
/// shared scan budget.
///
/// `cap` bounds the *total* file hits; the walk stops as soon as it is reached
/// (there is no point walking for rows the caller will never see). A root that
/// cannot be read is skipped, never fatal — the same rule
/// `file_search::search_directory` applies to an unreadable subdirectory.
pub(crate) fn walk_files(
    roots: &[SearchRoot],
    query: &str,
    cap: usize,
    deadline: Instant,
) -> FileWalkOutcome {
    let mut outcome = FileWalkOutcome::default();
    if cap == 0 || file_search::normalise_query(query).is_empty() {
        return outcome;
    }
    for root in roots {
        let slots = cap.saturating_sub(outcome.hits.len());
        if slots == 0 {
            // The answer is full: say so, even though no single walk stopped.
            outcome.stopped = "results";
            break;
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
        let limits = file_search::SearchLimits {
            limit: slots,
            max_depth: file_search::MAX_DEPTH,
            max_scanned: remaining_scan,
            max_duration_ms: remaining_ms,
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
                if !walk.stopped.is_empty() {
                    outcome.stopped = walk.stopped;
                    if walk.stopped == "results" {
                        break;
                    }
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
    pub apps: Vec<UniversalAppHit>,
    pub templates: Vec<UniversalTemplateHit>,
    /// True when the file walk stopped on a bound of its own (scan, depth or
    /// time), which is incomplete even if the per-group cap was not reached.
    pub files_walk_truncated: bool,
    pub files_stopped: String,
    pub scanned: usize,
}

/// Apply the caps, in group order, and report which groups lost rows.
///
/// The one place that truncates, so `truncated` and the returned rows cannot
/// disagree. Groups fill files → apps → templates; the total budget is enforced
/// last as a safety net (the caps are already sized so it is not needed).
pub(crate) fn assemble(
    query: &str,
    caps: GroupCaps,
    parts: GroupParts,
    elapsed_ms: u64,
) -> UniversalSearchResult {
    let GroupParts {
        files,
        apps,
        templates,
        files_walk_truncated,
        files_stopped,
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
        apps,
        templates,
        truncated: !truncated_groups.is_empty(),
        truncated_groups,
        files_stopped,
        scanned,
        elapsed_ms,
        bounds: UniversalSearchBounds {
            limit: caps.limit,
            files: caps.files,
            apps: caps.apps,
            templates: caps.templates,
            max_duration_ms: MAX_DURATION_MS,
            max_scanned: file_search::MAX_SCANNED,
            max_depth: file_search::MAX_DEPTH,
        },
    }
}

// ── RPC surface ────────────────────────────────────────────────────

/// Run the search. The only non-pure step is gathering the inputs; the grouping,
/// capping and reporting live in [`assemble`] so they can be tested without an
/// `AppState`.
// `Response` is `nasty_common`'s shared JSON-RPC error type, returned by every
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
        // entries and must not stall every other request on this worker.
        tokio::task::spawn_blocking(move || {
            walk_files(&roots, &walk_query, caps.files, walk_deadline)
        })
        .await
        .map_err(|error| err(req, format!("search worker failed: {error}")))?
    };

    Ok(assemble(
        &query,
        caps,
        GroupParts {
            files: walk.hits,
            apps,
            templates,
            files_walk_truncated: !walk.stopped.is_empty(),
            files_stopped: walk.stopped.to_string(),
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
    fn app(name: &str, image: &str) -> nasty_apps::App {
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
                caps.files + caps.apps + caps.templates <= limit,
                "limit {limit} over-allocated: {caps:?}"
            );
            assert!(caps.files <= MAX_FILES);
            assert!(caps.apps <= MAX_APPS);
            assert!(caps.templates <= MAX_TEMPLATES);
            // Files are the group the answer is usually about, so they never get
            // a smaller share than a cheap group, and strictly more from the
            // point where the split has room to say so.
            assert!(caps.files >= caps.apps, "limit {limit}: {caps:?}");
            if limit >= 5 {
                assert!(caps.files > caps.apps, "limit {limit}: {caps:?}");
            }
        }
        // The default budget spends most of itself on files.
        let caps = group_caps(DEFAULT_LIMIT);
        assert_eq!(
            caps,
            GroupCaps {
                limit: 30,
                files: 18,
                apps: 6,
                templates: 6
            }
        );
        // A one-slot budget is honoured exactly.
        let tiny = group_caps(1);
        assert_eq!(tiny.files + tiny.apps + tiny.templates, 1);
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
            scanned: 123,
        };

        let result = assemble("file", caps, parts, 7);

        assert_eq!(result.files.len(), caps.files);
        assert_eq!(result.apps.len(), caps.apps);
        assert_eq!(result.templates.len(), caps.templates);
        assert!(result.files.len() + result.apps.len() + result.templates.len() <= 30);
        assert!(result.truncated);
        assert_eq!(
            result.truncated_groups,
            vec![
                "files".to_string(),
                "apps".to_string(),
                "templates".to_string()
            ]
        );
        assert_eq!(result.files_stopped, "results");
        assert_eq!(result.scanned, 123);
        assert_eq!(result.elapsed_ms, 7);
        assert_eq!(result.bounds.limit, 30);
        assert_eq!(result.bounds.files, caps.files);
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
            apps: Vec::new(),
            templates: Vec::new(),
            files_walk_truncated: false,
            files_stopped: String::new(),
            scanned: 3,
        };
        let result = assemble("a", caps, parts, 1);
        assert!(!result.truncated);
        assert!(result.truncated_groups.is_empty());
        assert_eq!(result.files_stopped, "");
    }

    #[test]
    fn a_query_matching_nothing_is_an_answer_and_not_an_error() {
        let caps = group_caps(DEFAULT_LIMIT);
        let result = assemble("zzzz", caps, GroupParts::default(), 0);
        assert!(result.files.is_empty());
        assert!(result.apps.is_empty());
        assert!(result.templates.is_empty());
        assert!(!result.truncated);
        assert!(result.truncated_groups.is_empty());
        assert_eq!(result.query, "zzzz");
        assert_eq!(result.scanned, 0);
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

        let outcome = walk_files(&roots, "report", 10, far_deadline());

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
        let outcome = walk_files(&roots, "needle", 3, far_deadline());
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
        let outcome = walk_files(&roots, "   ", 10, far_deadline());
        assert!(outcome.hits.is_empty());
        assert_eq!(outcome.scanned, 0);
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
        let outcome = walk_files(&roots, "needle", 10, far_deadline());
        assert_eq!(outcome.hits.len(), 1);
        assert_eq!(outcome.hits[0].path, "tank/needle.txt");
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
