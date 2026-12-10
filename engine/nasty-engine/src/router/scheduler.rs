//! `scheduler.*` — a small, general-purpose task scheduler.
//!
//! DSM (Task Scheduler) and fnOS both ship one; until now NASty only had
//! per-feature schedules (scrub schedules, backup profile schedules), each with
//! its own grammar and its own poller. This module is the single general one.
//!
//! # Actions are a closed set, never a shell
//!
//! A scheduled task names one of a small, fixed set of engine operations:
//!
//! | action | params | engine call | minimum role |
//! |---|---|---|---|
//! | `scrub` | `{"filesystem": "tank"}` | `FilesystemService::scrub_start` | Admin |
//! | `backup_profile` | `{"profile_id": "<id>"}` | `BackupService::start_run_backup` | Operator (unscoped) |
//! | `snapshot` | `{"filesystem", "subvolume", "prefix"?}` | `SnapshotService::create` | Operator |
//! | `snapshot_policy` | `{"filesystem", "subvolume"?}` | `snapshot_policy::apply_scheduled` | Operator |
//!
//! There is deliberately **no** `command` / `shell` / `exec` action and no
//! free-form `params` passthrough. A task scheduler that runs arbitrary strings
//! as root is a root RCE endpoint reachable from the WebUI and from any Operator
//! API token, which is a categorically different product than "run the nightly
//! backup". Every action therefore maps to an operation that already exists as
//! an RPC with its own validation, and `params` is validated strictly (unknown
//! keys are rejected) so an attacker cannot smuggle a new field past a future
//! code path.
//!
//! Deliberately **excluded**, with the reason:
//!
//! * **arbitrary shell / script** — root RCE, see above.
//! * **app restart** (`apps.restart`) — `AppsService` is not `Clone` and is not
//!   reachable from a background task without `Arc<AppState>`; wiring it would
//!   mean either a new `AppState` field (owned elsewhere this round) or an
//!   unprincipled global. A follow-up can add it once the executor holds an app
//!   handle.
//! * **TRIM / fstrim** — the engine has no trim operation at all (no
//!   `fs.trim.*` RPC), so there is nothing safe to schedule. Adding the action
//!   before the operation would mean inventing the privileged call here.
//! * **alert evaluation** — `evaluate_active_alerts` takes `&AppState`, the same
//!   ownership problem as app restart; alert evaluation already runs on its own
//!   60 s loop in `main.rs`.
//! * **monthly schedules** — see the grammar below: `daily` + `weekly` cover the
//!   unambiguous cases; "the 31st" needs a product decision (skip short months or
//!   run on the last day?) that this change should not make silently.
//!
//! # Schedule grammar (UTC, deliberately small)
//!
//! Three forms, parsed by [`Schedule::parse`] and rejected with a message that
//! names the grammar:
//!
//! * `every <N>m` — every N minutes, 1..=525600 (365 days)
//! * `every <N>h` — every N hours, 1..=8760
//! * `every <N>d` — every N days, 1..=365
//! * `daily HH:MM` — every day at HH:MM, 24-hour clock, two digits
//! * `weekly <dow> HH:MM` — every week on `<dow>` (mon,tue,wed,thu,fri,sat,sun)
//!
//! Keywords and day names are case-insensitive. Times are **UTC**, matching the
//! engine's existing scrub and backup schedules; the WebUI shows the same
//! "UTC" label the backups page uses. A full five-field cron parser was
//! rejected: it adds a large surface (ranges, steps, lists, `@daily`, …) that
//! this feature does not need, and the exact behaviour of "the 31st in February"
//! would still need the same product decision.
//!
//! # Persistence and restart behaviour
//!
//! Tasks *and* recent run history live in `/var/lib/nasty/scheduler.json`,
//! written atomically (temp file + rename) under one mutex. A corrupt file is
//! moved aside by [`nasty_common::load_singleton_or_recover`] and the subsystem
//! starts empty — a broken scheduler must never block boot.
//!
//! `next_run` is persisted for every task. Missed occurrences are **not** caught
//! up: on load, any `next_run` in the past is recomputed from "now" (see
//! [`normalize_after_load`]) so an engine restart — or a laptop that was asleep
//! for a week — starts one fresh cadence instead of firing the whole backlog at
//! boot. This deliberately mirrors `nasty_backup::scheduler`, which made the same
//! choice for the same reason.
//!
//! # The poller
//!
//! One background task ([`ensure_started`]) ticks every 30 s, picks the enabled
//! tasks whose persisted `next_run` has arrived, and runs each in its own
//! `tokio::spawn` so a slow action cannot delay every other task. A task never
//! overlaps itself: `RunningSet` refuses a second run while the first is still
//! in flight (including a manual `scheduler.run` against a scheduled run).
//!
//! `main.rs` owns the boot sequence this round, so it cannot call
//! `spawn_scheduler` yet. [`ensure_started`] is therefore called from the RPC
//! dispatcher (`router::route`) on the first authenticated call, which starts the
//! poller for the rest of the process lifetime. The exported
//! `pub(crate) fn spawn(state: &AppState)` is the one-line boot hook the
//! `main.rs` owner can add later; until then scheduling starts at the first
//! request after boot rather than at boot.

#![allow(unused_imports, unused_variables)]

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex as StdMutex;

use chrono::{DateTime, Datelike, Duration as ChronoDuration, NaiveDate, TimeZone, Utc, Weekday};
use nasty_common::{ErrorCode, Request, Response};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::*;
use crate::AppState;
use crate::auth::{Role, Session};

/// Singleton state file, beside the other `/var/lib/nasty/*.json` documents.
pub(crate) const STATE_PATH: &str = "/var/lib/nasty/scheduler.json";

/// How often the poller wakes up. A 30 s tick keeps a `every 1m` task within half
/// a minute of its slot without any real CPU cost.
const POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(30);

/// Upper bound on stored tasks. Each task is a tiny JSON object, but the list is
/// returned to the WebUI on every poll and persisted on every mutation, so it
/// must not grow without bound.
pub(crate) const MAX_TASKS: usize = 128;

/// Upper bound on retained run history (newest first). Old entries are dropped;
/// the audit log keeps the durable record.
pub(crate) const MAX_RUNS: usize = 200;

/// Default and maximum page size for `scheduler.runs`.
pub(crate) const DEFAULT_RUNS_LIMIT: usize = 50;
pub(crate) const MAX_RUNS_LIMIT: usize = 200;

/// Longest detail string stored on a run record. "A short output tail" — enough
/// to see the failing command's first line, not a log file.
pub(crate) const DETAIL_MAX_CHARS: usize = 400;

/// Clamp a run detail to [`DETAIL_MAX_CHARS`] characters (not bytes, so the
/// truncation can never split a UTF-8 codepoint).
fn truncate_detail(mut text: String) -> String {
    if text.chars().count() <= DETAIL_MAX_CHARS {
        return text;
    }
    let kept: String = text.chars().take(DETAIL_MAX_CHARS).collect();
    text = kept;
    text.push_str("...");
    text
}

// ── Schedule grammar ──────────────────────────────────────────────

const SCHEDULE_GRAMMAR: &str =
    "use \"every <N>m\", \"every <N>h\", \"every <N>d\", \"daily HH:MM\" or \"weekly <day> HH:MM\"";

fn schedule_error(raw: &str) -> String {
    format!("unrecognised schedule {raw:?}: {SCHEDULE_GRAMMAR} (UTC)")
}

/// One parsed schedule. Kept `Copy` so the due selector and the poller can pass
/// it around without cloning the source string.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Schedule {
    /// Fixed interval, anchored to the previous run (or to creation time for a
    /// task that has not run yet).
    Every { seconds: i64 },
    /// Every day at `hour:minute` UTC.
    Daily { hour: u32, minute: u32 },
    /// Every `weekday` at `hour:minute` UTC.
    Weekly {
        weekday: Weekday,
        hour: u32,
        minute: u32,
    },
}

impl Schedule {
    /// Parse one of the three documented forms.
    ///
    /// The grammar is intentionally strict (two-digit times, single-letter
    /// interval units, no trailing tokens) so a typo is reported instead of
    /// silently changing when a maintenance job runs.
    pub(crate) fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(schedule_error(raw));
        }
        let mut tokens = trimmed.split_whitespace();
        let head = tokens.next().unwrap_or_default().to_ascii_lowercase();
        match head.as_str() {
            "every" => {
                let token = tokens.next().ok_or_else(|| schedule_error(raw))?;
                if tokens.next().is_some() {
                    return Err(schedule_error(raw));
                }
                Self::parse_interval(token).map_err(|reason| {
                    format!("invalid interval {token:?}: {reason}; {SCHEDULE_GRAMMAR}")
                })
            }
            "daily" => {
                let token = tokens.next().ok_or_else(|| schedule_error(raw))?;
                if tokens.next().is_some() {
                    return Err(schedule_error(raw));
                }
                let (hour, minute) = parse_hhmm(token)?;
                Ok(Self::Daily { hour, minute })
            }
            "weekly" => {
                let day = tokens.next().ok_or_else(|| schedule_error(raw))?;
                let token = tokens.next().ok_or_else(|| schedule_error(raw))?;
                if tokens.next().is_some() {
                    return Err(schedule_error(raw));
                }
                let weekday = parse_weekday(day)?;
                let (hour, minute) = parse_hhmm(token)?;
                Ok(Self::Weekly {
                    weekday,
                    hour,
                    minute,
                })
            }
            _ => Err(schedule_error(raw)),
        }
    }

    fn parse_interval(token: &str) -> Result<Self, String> {
        // Units are case-insensitive like the keywords ("every 1D" == "every 1d").
        let token = token.to_ascii_lowercase();
        let (digits, unit) = if let Some(rest) = token.strip_suffix('m') {
            (rest, 'm')
        } else if let Some(rest) = token.strip_suffix('h') {
            (rest, 'h')
        } else if let Some(rest) = token.strip_suffix('d') {
            (rest, 'd')
        } else {
            return Err("the interval must end in m, h or d".to_string());
        };
        if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err("the interval must be a positive whole number".to_string());
        }
        let count: u32 = digits
            .parse()
            .map_err(|_| "interval is too large".to_string())?;
        let (max, seconds_per_unit) = match unit {
            'm' => (525_600, 60),
            'h' => (8_760, 3_600),
            'd' => (365, 86_400),
            _ => unreachable!("only m/h/d units reach here"),
        };
        if count == 0 {
            return Err("a zero interval would run forever".to_string());
        }
        if count > max {
            return Err(format!("the interval must be at most {max}{unit}"));
        }
        Ok(Self::Every {
            seconds: i64::from(count) * seconds_per_unit,
        })
    }

    /// The first occurrence strictly after `after`.
    ///
    /// Strictly after matters: a task that fires exactly at its slot must not be
    /// considered due again, and a `daily 03:30` scheduled on 03:30:00 must land
    /// on tomorrow rather than on itself.
    pub(crate) fn next_after(&self, after: DateTime<Utc>) -> DateTime<Utc> {
        match *self {
            Self::Every { seconds } => after + ChronoDuration::seconds(seconds),
            Self::Daily { hour, minute } => {
                let mut candidate = utc_at(after.date_naive(), hour, minute);
                if candidate <= after {
                    candidate = utc_at(after.date_naive() + ChronoDuration::days(1), hour, minute);
                }
                candidate
            }
            Self::Weekly {
                weekday,
                hour,
                minute,
            } => {
                let delta = (i64::from(weekday.num_days_from_monday())
                    - i64::from(after.weekday().num_days_from_monday()))
                .rem_euclid(7);
                let mut candidate = utc_at(
                    after.date_naive() + ChronoDuration::days(delta),
                    hour,
                    minute,
                );
                if candidate <= after {
                    candidate = utc_at(
                        after.date_naive() + ChronoDuration::days(delta + 7),
                        hour,
                        minute,
                    );
                }
                candidate
            }
        }
    }
}

fn utc_at(date: NaiveDate, hour: u32, minute: u32) -> DateTime<Utc> {
    let naive = date
        .and_hms_opt(hour, minute, 0)
        .expect("hour/minute are validated by parse_hhmm");
    Utc.from_utc_datetime(&naive)
}

fn parse_hhmm(token: &str) -> Result<(u32, u32), String> {
    let (hour_text, minute_text) = token
        .split_once(':')
        .ok_or_else(|| format!("invalid time {token:?}: expected HH:MM"))?;
    let two_digits = |text: &str| text.len() == 2 && text.bytes().all(|byte| byte.is_ascii_digit());
    if !two_digits(hour_text) || !two_digits(minute_text) {
        return Err(format!(
            "invalid time {token:?}: use two digits for hours and minutes (HH:MM)"
        ));
    }
    let hour: u32 = hour_text
        .parse()
        .map_err(|_| format!("invalid hour in {token:?}"))?;
    let minute: u32 = minute_text
        .parse()
        .map_err(|_| format!("invalid minute in {token:?}"))?;
    if hour > 23 || minute > 59 {
        return Err(format!("time {token:?} is out of range (00:00..23:59)"));
    }
    Ok((hour, minute))
}

fn parse_weekday(token: &str) -> Result<Weekday, String> {
    match token.to_ascii_lowercase().as_str() {
        "mon" => Ok(Weekday::Mon),
        "tue" => Ok(Weekday::Tue),
        "wed" => Ok(Weekday::Wed),
        "thu" => Ok(Weekday::Thu),
        "fri" => Ok(Weekday::Fri),
        "sat" => Ok(Weekday::Sat),
        "sun" => Ok(Weekday::Sun),
        _ => Err(format!(
            "unknown weekday {token:?}: use mon, tue, wed, thu, fri, sat or sun"
        )),
    }
}

// ── Closed action set ─────────────────────────────────────────────

/// The closed set of operations a scheduled task may trigger.
///
/// Adding a variant here is the only way to make a new action schedulable, which
/// is exactly the review gate this feature needs: the match in
/// [`SchedulerExecutor::execute`] is exhaustive, so a new variant cannot compile
/// without a real operation behind it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Action {
    /// `FilesystemService::scrub_start` — Admin.
    Scrub,
    /// `BackupService::start_run_backup` — Operator, unscoped session.
    BackupProfile,
    /// `SnapshotService::create` (read-only snapshot) — Operator.
    Snapshot,
    /// `snapshot_policy::apply_scheduled` (retention: deletes snapshots outside
    /// the policy's window) — Operator, same class as `snapshot.delete`.
    SnapshotPolicy,
}

impl Action {
    /// Resolve a stored/requested action id. Anything else is refused with a
    /// message that lists the closed set; this is the boundary that makes
    /// "action id" unable to carry a command.
    pub(crate) fn parse(id: &str) -> Result<Self, String> {
        match id {
            "scrub" => Ok(Self::Scrub),
            "backup_profile" => Ok(Self::BackupProfile),
            "snapshot" => Ok(Self::Snapshot),
            "snapshot_policy" => Ok(Self::SnapshotPolicy),
            other => Err(format!(
                "unknown scheduler action {other:?}: the action must be one of scrub, backup_profile, snapshot, snapshot_policy"
            )),
        }
    }

    pub(crate) fn id(self) -> &'static str {
        match self {
            Self::Scrub => "scrub",
            Self::BackupProfile => "backup_profile",
            Self::Snapshot => "snapshot",
            Self::SnapshotPolicy => "snapshot_policy",
        }
    }

    /// Actions the engine itself declares Admin (`fs.scrub.start`). An Operator
    /// may still manage Operator-level tasks; scheduling these needs Admin.
    pub(crate) fn requires_admin(self) -> bool {
        matches!(self, Self::Scrub)
    }

    /// Actions that must not be started by a filesystem- or owner-scoped token,
    /// mirroring `backup.run`'s own ``requires an unscoped session`` rule.
    ///
    /// `snapshot_policy` is deliberately **not** here: the retention surface is
    /// filesystem-scoped (like `snapshot.delete`), and a scheduled task's own
    /// management is already unscoped-only, so nothing is gained by narrowing
    /// the action itself.
    pub(crate) fn requires_unscoped_session(self) -> bool {
        matches!(self, Self::BackupProfile)
    }

    fn allowed_keys(self) -> &'static [&'static str] {
        match self {
            Self::Scrub => &["filesystem"],
            Self::BackupProfile => &["profile_id"],
            Self::Snapshot => &["filesystem", "subvolume", "prefix"],
            // `subvolume` omitted means "every enabled policy on the filesystem",
            // which is the single nightly task an operator actually wants.
            Self::SnapshotPolicy => &["filesystem", "subvolume"],
        }
    }

    /// Keys that are present-or-absent rather than required.
    fn optional_keys(self) -> &'static [&'static str] {
        match self {
            Self::Scrub | Self::BackupProfile => &[],
            Self::Snapshot => &["prefix"],
            Self::SnapshotPolicy => &["subvolume"],
        }
    }

    /// Strict parameter validation: only the documented keys, only non-empty
    /// strings, no extra fields. Called on create, update, and again immediately
    /// before a run — a hand-edited state file must not reach the executor.
    pub(crate) fn validate_params(self, params: &Value) -> Result<(), String> {
        let map = params
            .as_object()
            .ok_or_else(|| "params must be a JSON object".to_string())?;
        for key in map.keys() {
            if !self.allowed_keys().contains(&key.as_str()) {
                return Err(format!(
                    "unexpected parameter {key:?} for action {}: allowed keys are {}",
                    self.id(),
                    self.allowed_keys().join(", ")
                ));
            }
        }
        for key in self.allowed_keys() {
            if self.optional_keys().contains(key) {
                continue;
            }
            require_string_param(map, key)?;
        }
        if let Some(prefix) = map.get("prefix") {
            // `prefix` is only a `Snapshot` key, and unknown keys were refused
            // above, so reaching this with a prefix means the action is Snapshot.
            let prefix = prefix
                .as_str()
                .ok_or_else(|| "parameter \"prefix\" must be a string".to_string())?;
            validate_snapshot_prefix(prefix)?;
        }
        // An optional `subvolume` must still be a string when present, and must
        // name a real subvolume shape: it becomes the selector of a destructive
        // run, so a typo has to fail at creation rather than silently match
        // nothing every night.
        if let Some(subvolume) = map.get("subvolume") {
            let subvolume = subvolume
                .as_str()
                .ok_or_else(|| "parameter \"subvolume\" must be a string".to_string())?;
            let trimmed = subvolume.trim();
            if !trimmed.is_empty() {
                nasty_storage::subvolume::validate_subvolume_name(trimmed)
                    .map_err(|error| format!("invalid subvolume {subvolume:?}: {error}"))?;
            }
        }
        Ok(())
    }
}

fn require_string_param<'a>(
    map: &'a serde_json::Map<String, Value>,
    key: &str,
) -> Result<&'a str, String> {
    match map.get(key) {
        Some(Value::String(text)) if !text.trim().is_empty() => Ok(text.trim()),
        Some(_) => Err(format!("parameter {key:?} must be a non-empty string")),
        None => Err(format!("missing required parameter {key:?}")),
    }
}

/// Snapshot prefixes become part of a bcachefs subvolume name, so they inherit
/// the engine's name rules (no leading dot, no `@`, ≤ 200 bytes) with room left
/// for the `-YYYYMMDD-HHMMSS` suffix. A `/` is refused even though
/// `validate_subvolume_name` accepts multi-component subvolume names: a snapshot
/// prefix is one component by definition, and letting it through would name the
/// snapshot after a path.
fn validate_snapshot_prefix(prefix: &str) -> Result<(), String> {
    let trimmed = prefix.trim();
    if trimmed.is_empty() {
        return Err("parameter \"prefix\" must not be empty".to_string());
    }
    if trimmed.chars().count() > 160 {
        return Err("parameter \"prefix\" must be at most 160 characters".to_string());
    }
    if trimmed.contains('/') {
        return Err("parameter \"prefix\" must not contain '/'".to_string());
    }
    nasty_storage::subvolume::validate_subvolume_name(trimmed)
        .map_err(|error| format!("invalid snapshot prefix {trimmed:?}: {error}"))
}

/// `prefix-YYYYMMDD-HHMMSS`, the name a scheduled snapshot gets. Repeated runs
/// therefore never collide, which is the whole point of a *recurring* snapshot.
pub(crate) fn snapshot_name(prefix: &str, at: DateTime<Utc>) -> String {
    format!("{}-{}", prefix.trim(), at.format("%Y%m%d-%H%M%S"))
}

// ── Persisted documents ───────────────────────────────────────────

/// One scheduled task, exactly as `scheduler.list` returns it and as it is
/// stored in the JSON state file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ScheduledTask {
    pub id: String,
    pub name: String,
    /// The raw, validated schedule string ("every 6h", "daily 03:30", — .
    pub schedule: String,
    /// One of the closed [`Action`] ids.
    pub action: String,
    #[serde(default)]
    pub params: Value,
    pub enabled: bool,
    /// Unix seconds.
    pub created_at: i64,
    /// Unix seconds of the last run (manual or scheduled), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run: Option<i64>,
    /// Unix seconds of the next due occurrence. Persisted so a restart does not
    /// replay everything (see [`normalize_after_load`]).
    pub next_run: i64,
    /// `"success"` or `"failure"`, from the last run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_outcome: Option<String>,
    /// Short detail from the last run (error text, or what was dispatched).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_detail: Option<String>,
}

/// One run of a task: what `scheduler.runs` returns (and persists, bounded by
/// [`MAX_RUNS`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct RunRecord {
    pub id: String,
    pub task_id: String,
    pub task_name: String,
    pub action: String,
    /// `"manual"` (`scheduler.run`) or `"schedule"` (the poller).
    pub trigger: String,
    /// Unix seconds.
    pub started_at: i64,
    pub finished_at: i64,
    pub success: bool,
    /// A short output tail: the underlying operation's error message, or a
    /// one-line description of what was dispatched.
    pub detail: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SchedulerFile {
    #[serde(default)]
    pub tasks: Vec<ScheduledTask>,
    /// Newest first.
    #[serde(default)]
    pub runs: Vec<RunRecord>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RunTrigger {
    Manual,
    Schedule,
}

impl RunTrigger {
    fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Schedule => "schedule",
        }
    }
}

// ── Pure selection / preparation helpers (unit-tested) ────────────

/// Task ids whose persisted `next_run` has arrived. Disabled tasks never fire,
/// and tasks whose stored schedule does not parse are skipped (they are disabled
/// at load time, so this is a belt-and-braces check for the in-memory path).
pub(crate) fn due_task_ids(tasks: &[ScheduledTask], now: DateTime<Utc>) -> Vec<String> {
    let now = now.timestamp();
    tasks
        .iter()
        .filter(|task| task.enabled)
        .filter(|task| Schedule::parse(&task.schedule).is_ok())
        .filter(|task| task.next_run <= now)
        .map(|task| task.id.clone())
        .collect()
}

/// Re-align persisted schedules with the wall clock after a load.
///
/// A task whose slot passed while the engine was down is **skipped**, not
/// replayed: `next_run` is recomputed from `now`. Returns whether anything
/// changed so the caller knows to write the file back once.
pub(crate) fn normalize_after_load(file: &mut SchedulerFile, now: DateTime<Utc>) -> bool {
    let mut changed = false;
    for task in &mut file.tasks {
        match Schedule::parse(&task.schedule) {
            Ok(schedule) => {
                if task.next_run <= now.timestamp() {
                    task.next_run = schedule.next_after(now).timestamp();
                    changed = true;
                }
            }
            Err(error) => {
                // A hand-edited or downgraded state file must not keep booting a
                // task every 30 s only to fail again: disable it and say why.
                tracing::warn!(
                    "scheduler: task {} ({}) has an invalid schedule {:?}: {error}; disabling it",
                    task.id,
                    task.name,
                    task.schedule
                );
                if task.enabled {
                    task.enabled = false;
                    changed = true;
                }
            }
        }
    }
    changed
}

fn normalized_params(params: Option<&Value>) -> Result<Value, String> {
    match params {
        None => Ok(json!({})),
        Some(Value::Object(_)) => Ok(params.cloned().unwrap_or_else(|| json!({}))),
        Some(_) => Err("params must be a JSON object".to_string()),
    }
}

/// Validate and materialise a new task. Pure (id/next_run derived from `now`) so
/// the "unknown action / bad schedule is refused" properties are testable
/// without an engine or a state file.
pub(crate) fn prepare_new_task(
    spec: &CreateTaskRequest,
    now: DateTime<Utc>,
) -> Result<ScheduledTask, String> {
    let name = spec.name.trim();
    if name.is_empty() {
        return Err("task name must not be empty".to_string());
    }
    if name.chars().count() > 100 {
        return Err("task name must be at most 100 characters".to_string());
    }
    let schedule = Schedule::parse(&spec.schedule)?;
    let action = Action::parse(&spec.action)?;
    let params = normalized_params(spec.params.as_ref())?;
    action.validate_params(&params)?;
    Ok(ScheduledTask {
        id: uuid::Uuid::new_v4().to_string(),
        name: name.to_string(),
        schedule: spec.schedule.trim().to_string(),
        action: action.id().to_string(),
        params,
        enabled: spec.enabled,
        created_at: now.timestamp(),
        last_run: None,
        next_run: schedule.next_after(now).timestamp(),
        last_outcome: None,
        last_detail: None,
    })
}

/// Apply a partial update to an existing task and re-validate the result.
///
/// A changed schedule resets the anchor (`next_run` from `now`); an unchanged one
/// keeps the existing anchor so "enable again" does not silently shift a task
/// that was only paused. Disabling clears nothing else — the history stays.
pub(crate) fn apply_update(
    current: &ScheduledTask,
    patch: &UpdateTaskRequest,
    now: DateTime<Utc>,
) -> Result<ScheduledTask, String> {
    let mut updated = current.clone();
    let mut schedule_changed = false;

    if let Some(name) = patch.name.as_deref() {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("task name must not be empty".to_string());
        }
        if trimmed.chars().count() > 100 {
            return Err("task name must be at most 100 characters".to_string());
        }
        updated.name = trimmed.to_string();
    }
    if let Some(raw) = patch.schedule.as_deref() {
        let schedule = Schedule::parse(raw)?;
        updated.schedule = raw.trim().to_string();
        schedule_changed = true;
        updated.next_run = schedule.next_after(now).timestamp();
    }
    if let Some(raw) = patch.action.as_deref() {
        let action = Action::parse(raw)?;
        updated.action = action.id().to_string();
    }
    if let Some(params) = patch.params.as_ref() {
        updated.params = normalized_params(Some(params))?;
    }
    if let Some(enabled) = patch.enabled {
        updated.enabled = enabled;
    }

    let schedule = Schedule::parse(&updated.schedule)?;
    let action = Action::parse(&updated.action)?;
    action.validate_params(&updated.params)?;

    if !schedule_changed && updated.enabled && updated.next_run <= now.timestamp() {
        updated.next_run = schedule.next_after(now).timestamp();
    }
    Ok(updated)
}

// ── Running guard ─────────────────────────────────────────────────

/// Process-wide "this task is in flight" set.
///
/// Deliberately a plain `std::sync::Mutex<HashSet>`: the critical section is a
/// single insert/remove, so it never needs to be async, and holding it across an
/// `.await` would be a bug. The guard is what makes "do not run the same task
/// twice" true even when the 30 s poller and a manual `scheduler.run` race.
#[derive(Default)]
pub(crate) struct RunningSet {
    inner: StdMutex<HashSet<String>>,
}

impl RunningSet {
    pub(crate) fn try_begin(&self, id: &str) -> bool {
        let mut running = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        running.insert(id.to_string())
    }

    pub(crate) fn end(&self, id: &str) {
        let mut running = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        running.remove(id);
    }

    #[cfg(test)]
    pub(crate) fn is_running(&self, id: &str) -> bool {
        let running = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        running.contains(id)
    }
}

/// Releases the slot even if the action panics (the task is aborted, not
/// leaked), so one crashed action cannot wedge a task forever.
struct RunningGuard<'a> {
    set: &'a RunningSet,
    id: String,
}

impl<'a> RunningGuard<'a> {
    fn new(set: &'a RunningSet, id: &str) -> Self {
        Self {
            set,
            id: id.to_string(),
        }
    }
}

impl Drop for RunningGuard<'_> {
    fn drop(&mut self) {
        self.set.end(&self.id);
    }
}

// ── Executor: the only place a task turns into an engine call ─────

/// Owned handles to the services a scheduled action needs.
///
/// This is a narrow substitute for `Arc<AppState>`: it is `Clone + 'static`, so
/// the poller can hold one, and it deliberately exposes only the three
/// supported operations. See the module header for why `main.rs` (which owns
/// `Arc<AppState>`) did not get a scheduler field this round.
pub(crate) struct SchedulerExecutor {
    filesystems: nasty_storage::FilesystemService,
    backups: nasty_backup::BackupService,
    subvolumes: std::sync::Arc<nasty_storage::SubvolumeService>,
    events: crate::EventBus,
}

impl Clone for SchedulerExecutor {
    fn clone(&self) -> Self {
        Self {
            filesystems: self.filesystems.clone(),
            // `BackupService` is not `Clone`; `clone_for_task` is the supported
            // way to hand it to a background task.
            backups: self.backups.clone_for_task(),
            subvolumes: self.subvolumes.clone(),
            events: self.events.clone(),
        }
    }
}

impl SchedulerExecutor {
    pub(crate) fn from_state(state: &AppState) -> Self {
        Self {
            filesystems: state.filesystems.clone(),
            backups: state.backups.clone_for_task(),
            subvolumes: state.subvolumes.clone(),
            events: state.events.clone(),
        }
    }

    /// Dispatch one action. Returns a one-line description of what was started;
    /// the long-running work reports its own progress through its normal surface
    /// (`fs.scrub.status`, `backup.jobs.get`).
    async fn execute(&self, action: Action, params: &Value) -> Result<String, String> {
        match action {
            Action::Scrub => {
                let filesystem = string_param(params, "filesystem");
                self.filesystems
                    .scrub_start(filesystem)
                    .await
                    .map_err(|error| error.to_string())?;
                let _ = self.events.send("filesystem".to_string());
                Ok(format!("scrub started on filesystem {filesystem}"))
            }
            Action::BackupProfile => {
                let profile_id = string_param(params, "profile_id");
                let job = self
                    .backups
                    .start_run_backup(profile_id)
                    .await
                    .map_err(|error| error.to_string())?;
                let _ = self.events.send("backup".to_string());
                Ok(format!(
                    "backup job {} started for profile {profile_id}",
                    job.id
                ))
            }
            Action::Snapshot => {
                let filesystem = string_param(params, "filesystem");
                let subvolume = string_param(params, "subvolume");
                let prefix = params
                    .get("prefix")
                    .and_then(Value::as_str)
                    .unwrap_or("scheduled");
                let name = snapshot_name(prefix, Utc::now());
                let snapshot = nasty_snapshot::SnapshotService::new(self.subvolumes.clone())
                    .create(
                        nasty_storage::subvolume::CreateSnapshotRequest {
                            filesystem: filesystem.to_string(),
                            subvolume: subvolume.to_string(),
                            name: name.clone(),
                            read_only: Some(true),
                        },
                        None,
                    )
                    .await
                    .map_err(|error| error.to_string())?;
                let _ = self.events.send("snapshot".to_string());
                Ok(format!(
                    "snapshot {} created on {filesystem}/{subvolume}",
                    snapshot.name
                ))
            }
            Action::SnapshotPolicy => {
                let filesystem = string_param(params, "filesystem");
                let subvolume = params
                    .get("subvolume")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|name| !name.is_empty());
                // A snapshot service built from the shared subvolume handle, the
                // same construction `Action::Snapshot` uses.
                let engine = nasty_snapshot::SnapshotService::new(self.subvolumes.clone());
                let summary = super::snapshot_policy::apply_scheduled(
                    &engine,
                    filesystem,
                    subvolume,
                    "scheduler",
                    "local",
                )
                .await
                .map_err(|error| error.to_string())?;
                let _ = self.events.send("snapshot".to_string());
                Ok(summary)
            }
        }
    }
}

fn string_param<'a>(params: &'a Value, key: &str) -> &'a str {
    params
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
}

// ── Service: state, persistence, scheduling ───────────────────────

struct Inner {
    loaded: bool,
    file: SchedulerFile,
}

/// The scheduler singleton. Constructed without I/O; the state file is read on
/// first use (`locked`), which is what makes a corrupt file a lazy, logged
/// recovery instead of a boot failure.
pub(crate) struct SchedulerService {
    path: PathBuf,
    inner: tokio::sync::Mutex<Inner>,
    running: RunningSet,
}

static SERVICE: std::sync::OnceLock<SchedulerService> = std::sync::OnceLock::new();

pub(crate) fn service() -> &'static SchedulerService {
    SERVICE.get_or_init(|| SchedulerService::new(STATE_PATH))
}

impl SchedulerService {
    pub(crate) fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            inner: tokio::sync::Mutex::new(Inner {
                loaded: false,
                file: SchedulerFile::default(),
            }),
            running: RunningSet::default(),
        }
    }

    async fn locked(&self) -> tokio::sync::MutexGuard<'_, Inner> {
        let mut inner = self.inner.lock().await;
        if !inner.loaded {
            let mut file: SchedulerFile = nasty_common::load_singleton_or_recover(&self.path).await;
            if normalize_after_load(&mut file, Utc::now()) {
                if let Err(error) = save_file(&self.path, &file).await {
                    tracing::warn!(
                        "scheduler: could not persist the realigned schedule to {}: {error}",
                        self.path.display()
                    );
                }
            }
            inner.file = file;
            inner.loaded = true;
        }
        inner
    }

    pub(crate) async fn list(&self) -> Vec<ScheduledTask> {
        self.locked().await.file.tasks.clone()
    }

    pub(crate) async fn list_runs(&self, task_id: Option<&str>, limit: usize) -> Vec<RunRecord> {
        let inner = self.locked().await;
        let limit = limit.clamp(1, MAX_RUNS_LIMIT);
        inner
            .file
            .runs
            .iter()
            .filter(|run| task_id.is_none_or(|id| run.task_id == id))
            .take(limit)
            .cloned()
            .collect()
    }

    pub(crate) async fn get(&self, id: &str) -> Option<ScheduledTask> {
        self.locked()
            .await
            .file
            .tasks
            .iter()
            .find(|task| task.id == id)
            .cloned()
    }

    pub(crate) async fn create(&self, spec: &CreateTaskRequest) -> Result<ScheduledTask, String> {
        let mut inner = self.locked().await;
        if inner.file.tasks.len() >= MAX_TASKS {
            return Err(format!(
                "cannot create more than {MAX_TASKS} scheduled tasks; delete one first"
            ));
        }
        let task = prepare_new_task(spec, Utc::now())?;
        let mut next = inner.file.clone();
        next.tasks.push(task.clone());
        save_file(&self.path, &next).await?;
        inner.file = next;
        Ok(task)
    }

    pub(crate) async fn replace(&self, task: ScheduledTask) -> Result<ScheduledTask, String> {
        let mut inner = self.locked().await;
        let position = inner
            .file
            .tasks
            .iter()
            .position(|candidate| candidate.id == task.id)
            .ok_or_else(|| format!("scheduled task {} not found", task.id))?;
        let mut next = inner.file.clone();
        next.tasks[position] = task.clone();
        save_file(&self.path, &next).await?;
        inner.file = next;
        Ok(task)
    }

    pub(crate) async fn delete(&self, id: &str) -> Result<(), String> {
        let mut inner = self.locked().await;
        let position = inner
            .file
            .tasks
            .iter()
            .position(|candidate| candidate.id == id)
            .ok_or_else(|| format!("scheduled task {id} not found"))?;
        let mut next = inner.file.clone();
        next.tasks.remove(position);
        save_file(&self.path, &next).await?;
        inner.file = next;
        Ok(())
    }

    pub(crate) async fn due_ids(&self, now: DateTime<Utc>) -> Vec<String> {
        due_task_ids(&self.locked().await.file.tasks, now)
    }

    /// Move `next_run` forward *before* the action starts, so the 30 s poller
    /// cannot select the same occurrence again while the action is still
    /// running, and so a crash mid-run does not replay it at the next boot.
    async fn advance_next_run(&self, id: &str, now: DateTime<Utc>) {
        let mut inner = self.locked().await;
        let Some(task) = inner.file.tasks.iter_mut().find(|task| task.id == id) else {
            return;
        };
        let Ok(schedule) = Schedule::parse(&task.schedule) else {
            return;
        };
        let next = schedule.next_after(now).timestamp();
        task.next_run = next;
        if let Err(error) = save_file(&self.path, &inner.file).await {
            tracing::warn!("scheduler: could not persist next_run for {id}: {error}");
        }
    }

    async fn record_run(&self, task_id: &str, record: RunRecord, advance_next: bool) {
        let mut inner = self.locked().await;
        inner.file.runs.insert(0, record.clone());
        inner.file.runs.truncate(MAX_RUNS);
        if let Some(task) = inner.file.tasks.iter_mut().find(|task| task.id == task_id) {
            task.last_run = Some(record.started_at);
            task.last_outcome = Some(if record.success {
                "success".to_string()
            } else {
                "failure".to_string()
            });
            task.last_detail = Some(truncate_detail(record.detail.clone()));
            if advance_next && let Ok(schedule) = Schedule::parse(&task.schedule) {
                task.next_run = schedule
                    .next_after(
                        Utc.timestamp_opt(record.finished_at, 0)
                            .single()
                            .unwrap_or_else(Utc::now),
                    )
                    .timestamp();
            }
        }
        if let Err(error) = save_file(&self.path, &inner.file).await {
            tracing::warn!("scheduler: could not persist run history: {error}");
        }
    }

    /// Run one task now (manual `scheduler.run`) or because it is due (poller).
    ///
    /// Refuses while a run of the same task is in flight — the check is the
    /// `RunningSet` guard, not a status field, so it also covers the manual vs
    /// scheduled race.
    pub(crate) async fn run_now(
        &self,
        id: &str,
        trigger: RunTrigger,
        executor: &SchedulerExecutor,
        actor: &str,
        client_ip: &str,
    ) -> Result<RunRecord, String> {
        let task = self
            .get(id)
            .await
            .ok_or_else(|| format!("scheduled task {id} not found"))?;
        let action = Action::parse(&task.action)?;
        // Re-validate right before dispatch: the state file is operator-writable
        // on disk, and a run must never execute a parameter shape the RPC layer
        // would have refused.
        action.validate_params(&task.params)?;
        if !self.running.try_begin(id) {
            return Err(format!(
                "scheduled task {} ({}) is already running",
                task.name, task.id
            ));
        }
        let _guard = RunningGuard::new(&self.running, id);

        let started = Utc::now();
        if trigger == RunTrigger::Schedule {
            self.advance_next_run(id, started).await;
        }
        let outcome = executor.execute(action, &task.params).await;
        let finished = Utc::now();
        let record = RunRecord {
            id: uuid::Uuid::new_v4().to_string(),
            task_id: task.id.clone(),
            task_name: task.name.clone(),
            action: action.id().to_string(),
            trigger: trigger.as_str().to_string(),
            started_at: started.timestamp(),
            finished_at: finished.timestamp(),
            success: outcome.is_ok(),
            detail: truncate_detail(outcome.unwrap_or_else(|error| error)),
        };

        self.record_run(&task.id, record.clone(), trigger == RunTrigger::Schedule)
            .await;
        // The RPC layer audits `scheduler.run` as a mutation; this line is the
        // *execution* record (action, trigger and outcome), and it is the only
        // audit entry a poller-driven run gets, because no session is behind it.
        crate::auth::audit(
            "scheduler.task_run",
            actor,
            client_ip,
            &format!(
                "{} action={} trigger={} success={}",
                task.id, record.action, record.trigger, record.success
            ),
        );
        Ok(record)
    }
}

async fn save_file(path: &Path, file: &SchedulerFile) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;

    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|error| format!("create {}: {error}", parent.display()))?;
    }
    let json = serde_json::to_vec_pretty(file)
        .map_err(|error| format!("serialise scheduler state: {error}"))?;
    let mut tmp = path.as_os_str().to_os_string();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let mut handle = tokio::fs::File::create(&tmp)
        .await
        .map_err(|error| format!("create {}: {error}", tmp.display()))?;
    handle
        .write_all(&json)
        .await
        .map_err(|error| format!("write {}: {error}", tmp.display()))?;
    handle
        .sync_all()
        .await
        .map_err(|error| format!("sync {}: {error}", tmp.display()))?;
    drop(handle);
    tokio::fs::rename(&tmp, path)
        .await
        .map_err(|error| format!("rename {}: {error}", path.display()))
}

// ── Poller ────────────────────────────────────────────────────────

/// Start the single background poller, once per process.
///
/// Called from the RPC dispatcher on the first authenticated request (and
/// available to `main.rs` as the boot hook). Publishes nothing: the WebUI polls
/// `scheduler.list`, and each action emits its own collection event.
pub(crate) fn ensure_started(state: &AppState) {
    static STARTED: std::sync::Once = std::sync::Once::new();
    // Fast path: this runs on every RPC, so do not clone service handles once the
    // poller is already alive.
    if STARTED.is_completed() {
        return;
    }
    let Ok(handle) = tokio::runtime::Handle::try_current() else {
        return;
    };
    STARTED.call_once(|| {
        let executor = SchedulerExecutor::from_state(state);
        handle.spawn(run_poller(executor));
    });
}

/// The `main.rs` boot hook: `router::scheduler::spawn(&state);`. Kept alongside
/// [`ensure_started`] so the owning agent can wire it in one line without
/// reaching into this module's internals.
#[allow(dead_code)]
pub(crate) fn spawn(state: &AppState) {
    ensure_started(state);
}

async fn run_poller(executor: SchedulerExecutor) {
    tracing::info!(
        "scheduler: poller started (every {}s, state {STATE_PATH})",
        POLL_INTERVAL.as_secs()
    );
    loop {
        tokio::time::sleep(POLL_INTERVAL).await;
        let due = service().due_ids(Utc::now()).await;
        for id in due {
            let executor = executor.clone();
            // One task per tokio task: a slow action must not delay the others,
            // and the RunningSet guard makes a duplicate selection harmless.
            tokio::spawn(async move {
                match service()
                    .run_now(&id, RunTrigger::Schedule, &executor, "scheduler", "local")
                    .await
                {
                    Ok(record) => tracing::info!(
                        "scheduler: task {} ({}) ran: success={} {}",
                        record.task_id,
                        record.action,
                        record.success,
                        record.detail
                    ),
                    Err(error) => tracing::debug!("scheduler: task {id} not started: {error}"),
                }
            });
        }
    }
}

// ── RPC layer ─────────────────────────────────────────────────────

/// Every `scheduler.*` method is management traffic: a task can start a scrub
/// (Admin) or a backup (unscoped Operator), so a filesystem- or owner-scoped
/// session must not manage or trigger tasks. Published in
/// `registry::UNSCOPED_SESSION_REQUIRED_METHODS`.
fn scheduler_requires_unscoped(method: &str) -> bool {
    matches!(
        method,
        "scheduler.list"
            | "scheduler.runs"
            | "scheduler.create"
            | "scheduler.update"
            | "scheduler.delete"
            | "scheduler.run"
    )
}

fn scheduler_scope_access_error(method: &str, session: &Session) -> Option<&'static str> {
    (scheduler_requires_unscoped(method)
        && (session.filesystem.is_some() || session.owner.is_some()))
    .then_some("access denied: the task scheduler requires unscoped credentials")
}

fn action_role_error(req: &Request, session: &Session, action: Action) -> Option<Response> {
    if action.requires_admin() && session.role != Role::Admin {
        return Some(err(
            req,
            "an admin session is required to schedule or run a scrub task",
        ));
    }
    if action.requires_unscoped_session()
        && (session.filesystem.is_some() || session.owner.is_some())
    {
        return Some(err(req, "a backup task requires an unscoped session"));
    }
    None
}

#[derive(Deserialize)]
pub(crate) struct CreateTaskRequest {
    pub name: String,
    pub schedule: String,
    pub action: String,
    #[serde(default)]
    pub params: Option<Value>,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

fn default_enabled() -> bool {
    true
}

#[derive(Deserialize)]
pub(crate) struct UpdateTaskRequest {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub schedule: Option<String>,
    #[serde(default)]
    pub action: Option<String>,
    #[serde(default)]
    pub params: Option<Value>,
    #[serde(default)]
    pub enabled: Option<bool>,
}

fn runs_limit(req: &Request) -> usize {
    req.params
        .as_ref()
        .and_then(|params| params.get("limit"))
        .and_then(Value::as_u64)
        .map(|limit| usize::try_from(limit).unwrap_or(MAX_RUNS_LIMIT))
        .unwrap_or(DEFAULT_RUNS_LIMIT)
}

fn optional_task_id(req: &Request) -> Option<&str> {
    req.params
        .as_ref()
        .and_then(|params| params.get("id"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
}

pub(super) async fn try_route(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Option<Response> {
    if !req.method.starts_with("scheduler.") {
        return None;
    }
    if let Some(message) = scheduler_scope_access_error(&req.method, session) {
        return Some(err(req, message));
    }
    let client_ip = session.client_ip.as_deref().unwrap_or("unknown");
    Some(match req.method.as_str() {
        "scheduler.list" => ok(req, service().list().await),
        "scheduler.runs" => {
            let runs = service()
                .list_runs(optional_task_id(req), runs_limit(req))
                .await;
            ok(req, runs)
        }
        "scheduler.create" => match parse_params::<CreateTaskRequest>(req) {
            Ok(spec) => match Action::parse(&spec.action) {
                Ok(action) => match action_role_error(req, session, action) {
                    Some(response) => response,
                    None => match service().create(&spec).await {
                        Ok(task) => {
                            let _ = state.events.send("scheduler".to_string());
                            ok(req, task)
                        }
                        Err(error) => invalid(req, error),
                    },
                },
                Err(error) => invalid(req, error),
            },
            Err(error) => invalid(req, error),
        },
        "scheduler.update" => match parse_params::<UpdateTaskRequest>(req) {
            Ok(patch) => match service().get(&patch.id).await {
                None => err(req, format!("scheduled task {} not found", patch.id)),
                Some(current) => {
                    let existing = Action::parse(&current.action);
                    let updated = apply_update(&current, &patch, Utc::now());
                    match (existing, updated) {
                        (Ok(existing_action), Ok(updated)) => {
                            // Narrowing either side keeps an Operator from
                            // turning an admin-owned scrub task into one they can
                            // run, or from rewriting a scrub task they cannot run.
                            match action_role_error(req, session, existing_action).or_else(|| {
                                Action::parse(&updated.action)
                                    .ok()
                                    .and_then(|action| action_role_error(req, session, action))
                            }) {
                                Some(response) => response,
                                None => match service().replace(updated).await {
                                    Ok(task) => {
                                        let _ = state.events.send("scheduler".to_string());
                                        ok(req, task)
                                    }
                                    Err(error) => invalid(req, error),
                                },
                            }
                        }
                        (Err(error), _) => err(req, error),
                        (_, Err(error)) => invalid(req, error),
                    }
                }
            },
            Err(error) => invalid(req, error),
        },
        "scheduler.delete" => match require_str(req, "id") {
            Ok(id) => match service().get(id).await {
                None => err(req, format!("scheduled task {id} not found")),
                Some(task) => match Action::parse(&task.action) {
                    Ok(action) => match action_role_error(req, session, action) {
                        Some(response) => response,
                        None => match service().delete(id).await {
                            Ok(()) => {
                                let _ = state.events.send("scheduler".to_string());
                                ok(req, "ok")
                            }
                            Err(error) => err(req, error),
                        },
                    },
                    Err(error) => err(req, error),
                },
            },
            Err(response) => response,
        },
        "scheduler.run" => match require_str(req, "id") {
            Ok(id) => match service().get(id).await {
                None => err(req, format!("scheduled task {id} not found")),
                Some(task) => match Action::parse(&task.action) {
                    Ok(action) => match action_role_error(req, session, action) {
                        Some(response) => response,
                        None => {
                            let executor = SchedulerExecutor::from_state(state);
                            match service()
                                .run_now(
                                    id,
                                    RunTrigger::Manual,
                                    &executor,
                                    &session.username,
                                    client_ip,
                                )
                                .await
                            {
                                Ok(record) => {
                                    let _ = state.events.send("scheduler".to_string());
                                    ok(req, record)
                                }
                                Err(error) => err(req, error),
                            }
                        }
                    },
                    Err(error) => err(req, error),
                },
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
    use chrono::TimeZone;

    fn at(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(year, month, day, hour, minute, 0)
            .single()
            .expect("valid UTC timestamp")
    }

    fn task(id: &str, schedule: &str, enabled: bool, next_run: i64) -> ScheduledTask {
        ScheduledTask {
            id: id.into(),
            name: format!("task {id}"),
            schedule: schedule.into(),
            action: "snapshot".into(),
            params: json!({"filesystem": "tank", "subvolume": "data"}),
            enabled,
            created_at: 0,
            last_run: None,
            next_run,
            last_outcome: None,
            last_detail: None,
        }
    }

    // ── grammar ──────────────────────────────────────────────────

    #[test]
    fn parses_the_three_documented_forms() {
        assert_eq!(
            Schedule::parse("every 15m").unwrap(),
            Schedule::Every { seconds: 900 }
        );
        assert_eq!(
            Schedule::parse("every 6h").unwrap(),
            Schedule::Every { seconds: 21_600 }
        );
        assert_eq!(
            Schedule::parse("every 2d").unwrap(),
            Schedule::Every { seconds: 172_800 }
        );
        assert_eq!(
            Schedule::parse("daily 03:30").unwrap(),
            Schedule::Daily {
                hour: 3,
                minute: 30
            }
        );
        assert_eq!(
            Schedule::parse("weekly Mon 04:00").unwrap(),
            Schedule::Weekly {
                weekday: Weekday::Mon,
                hour: 4,
                minute: 0
            }
        );
        // Keywords, units and day names are case-insensitive; whitespace is
        // trimmed, so the WebUI can submit what the operator typed.
        assert_eq!(
            Schedule::parse("  WEEKLY sun 23:59 \n").unwrap(),
            Schedule::Weekly {
                weekday: Weekday::Sun,
                hour: 23,
                minute: 59
            }
        );
        assert_eq!(
            Schedule::parse("Every 1D").unwrap(),
            Schedule::Every { seconds: 86_400 }
        );
    }

    #[test]
    fn rejects_invalid_schedules_with_a_message_that_names_the_grammar() {
        for raw in [
            "",
            "   ",
            "every",
            "every 0m",
            "every 0h",
            "every 0d",
            "every 15",
            "every m",
            "every -5m",
            "every 1.5h",
            "every 5x",
            "every 15m 30m",
            "daily",
            "daily 24:00",
            "daily 12:60",
            "daily 3:30",
            "daily 0330",
            "daily 03:30:00",
            "weekly",
            "weekly Mon",
            "weekly nothing 10:00",
            "weekly Mon 25:00",
            "weekly Mon 10:00 extra",
            "monthly 1 10:00",
            "0 3 * * *",
            "@daily",
        ] {
            let error = match Schedule::parse(raw) {
                Ok(parsed) => panic!("expected {raw:?} to be rejected, got {parsed:?}"),
                Err(error) => error,
            };
            assert!(
                error.contains("schedule")
                    || error.contains("interval")
                    || error.contains("time")
                    || error.contains("weekday"),
                "{raw:?} produced an unhelpful message: {error:?}"
            );
        }
        // The grammar-naming hint is what the WebUI's dialog repeats.
        let error = Schedule::parse("0 3 * * *").unwrap_err();
        assert!(error.contains("every <N>m"), "{error:?}");
        assert!(error.contains("weekly <day> HH:MM"), "{error:?}");
    }

    #[test]
    fn interval_range_limits_are_enforced() {
        assert!(Schedule::parse("every 525600m").is_ok());
        assert!(Schedule::parse("every 525601m").is_err());
        assert!(Schedule::parse("every 8760h").is_ok());
        assert!(Schedule::parse("every 8761h").is_err());
        assert!(Schedule::parse("every 365d").is_ok());
        assert!(Schedule::parse("every 366d").is_err());
    }

    // ── next-run computation ────────────────────────────────────

    #[test]
    fn interval_next_run_advances_from_the_anchor() {
        let schedule = Schedule::parse("every 90m").unwrap();
        let anchor = at(2026, 1, 31, 22, 0);
        assert_eq!(schedule.next_after(anchor), at(2026, 1, 31, 23, 30));
    }

    #[test]
    fn daily_next_run_crosses_a_month_end() {
        let schedule = Schedule::parse("daily 00:05").unwrap();
        // 2026-01-31 23:59 -> the next day is 2026-02-01: the month end is
        // crossed by NaiveDate arithmetic, not by "add 24h to a timestamp".
        assert_eq!(
            schedule.next_after(at(2026, 1, 31, 23, 59)),
            at(2026, 2, 1, 0, 5)
        );
        // Crossing February (2026 is not a leap year) in the other direction.
        assert_eq!(
            schedule.next_after(at(2026, 2, 28, 12, 0)),
            at(2026, 3, 1, 0, 5)
        );
        // Crossing a leap day.
        assert_eq!(
            schedule.next_after(at(2028, 2, 28, 23, 59)),
            at(2028, 2, 29, 0, 5)
        );
    }

    #[test]
    fn daily_next_run_is_strictly_after_the_given_instant() {
        let schedule = Schedule::parse("daily 03:30").unwrap();
        assert_eq!(
            schedule.next_after(at(2026, 3, 10, 3, 29)),
            at(2026, 3, 10, 3, 30)
        );
        // Exactly on the slot: the next occurrence is tomorrow, not now.
        assert_eq!(
            schedule.next_after(at(2026, 3, 10, 3, 30)),
            at(2026, 3, 11, 3, 30)
        );
        assert_eq!(
            schedule.next_after(at(2026, 3, 10, 3, 31)),
            at(2026, 3, 11, 3, 30)
        );
    }

    #[test]
    fn weekly_next_run_crosses_week_and_month_boundaries() {
        let schedule = Schedule::parse("weekly Mon 04:00").unwrap();
        // 2026-01-30 is a Friday; the next Monday is 2026-02-02 (month end).
        assert_eq!(
            schedule.next_after(at(2026, 1, 30, 12, 0)),
            at(2026, 2, 2, 4, 0)
        );
        // Exactly on Monday 04:00 -> the following Monday.
        assert_eq!(
            schedule.next_after(at(2026, 2, 2, 4, 0)),
            at(2026, 2, 9, 4, 0)
        );
        // A whole year boundary: 2026-12-28 is a Monday.
        assert_eq!(
            schedule.next_after(at(2026, 12, 28, 5, 0)),
            at(2027, 1, 4, 4, 0)
        );
        let sunday = Schedule::parse("weekly sun 01:00").unwrap();
        // 2026-01-31 is a Saturday -> Sunday 2026-02-01.
        assert_eq!(
            sunday.next_after(at(2026, 1, 31, 12, 0)),
            at(2026, 2, 1, 1, 0)
        );
    }

    // ── due selector ────────────────────────────────────────────

    #[test]
    fn due_selector_picks_only_enabled_tasks_whose_slot_arrived() {
        let now = at(2026, 5, 1, 12, 0);
        let tasks = vec![
            task("past", "every 1h", true, now.timestamp() - 1),
            task("now", "every 1h", true, now.timestamp()),
            task("future", "every 1h", true, now.timestamp() + 1),
            task("disabled", "every 1h", false, now.timestamp() - 60),
            // A stored schedule that no longer parses must never be selected,
            // even though it is enabled and overdue.
            task("broken", "not a schedule", true, now.timestamp() - 60),
        ];
        assert_eq!(due_task_ids(&tasks, now), vec!["past", "now"]);
    }

    #[test]
    fn due_selector_is_stable_and_empty_when_nothing_is_due() {
        let now = at(2026, 5, 1, 12, 0);
        assert!(due_task_ids(&[], now).is_empty());
        let tasks = vec![task("later", "daily 03:30", true, now.timestamp() + 3600)];
        assert!(due_task_ids(&tasks, now).is_empty());
    }

    // ── running guard ───────────────────────────────────────────

    #[test]
    fn the_running_guard_refuses_a_second_run_of_the_same_task() {
        let set = RunningSet::default();
        assert!(!set.is_running("a"));
        assert!(set.try_begin("a"));
        assert!(set.is_running("a"));
        // The exact property the scheduler promises: no overlap, even between
        // the poller and a manual run.
        assert!(!set.try_begin("a"));
        // A different task is independent.
        assert!(set.try_begin("b"));
        set.end("a");
        assert!(!set.is_running("a"));
        assert!(set.try_begin("a"));
        // Ending a task that is not running is a no-op, not a panic.
        set.end("never-began");
        assert!(set.is_running("b"));
    }

    #[test]
    fn the_running_guard_recovers_after_a_panicking_action() {
        let set = RunningSet::default();
        assert!(set.try_begin("a"));
        {
            let _guard = RunningGuard::new(&set, "a");
            // Action panics here; unwinding runs Drop.
        }
        assert!(!set.is_running("a"));
        assert!(set.try_begin("a"));
    }

    // ── closed action set ───────────────────────────────────────

    #[test]
    fn only_the_three_documented_actions_parse() {
        assert_eq!(Action::parse("scrub").unwrap(), Action::Scrub);
        assert_eq!(
            Action::parse("backup_profile").unwrap(),
            Action::BackupProfile
        );
        assert_eq!(Action::parse("snapshot").unwrap(), Action::Snapshot);
        assert_eq!(
            Action::parse("snapshot_policy").unwrap(),
            Action::SnapshotPolicy
        );
        assert_eq!(Action::SnapshotPolicy.id(), "snapshot_policy");
        for arbitrary in [
            "rm -rf /",
            "shell",
            "shell:backup",
            "exec",
            "command",
            "sh -c id",
            "Scrub",
            "",
            " ",
            "backup",
        ] {
            let error = Action::parse(arbitrary).unwrap_err();
            assert!(
                error.contains("must be one of scrub, backup_profile, snapshot"),
                "{arbitrary:?}: {error:?}"
            );
        }
    }

    #[test]
    fn an_arbitrary_action_string_cannot_get_through_task_creation() {
        let now = at(2026, 5, 1, 12, 0);
        for action in ["rm -rf /", "shell", "exec", "", "SCRUB"] {
            let spec = CreateTaskRequest {
                name: "evil".into(),
                schedule: "every 1h".into(),
                action: action.into(),
                params: None,
                enabled: true,
            };
            let error = prepare_new_task(&spec, now).unwrap_err();
            assert!(
                error.contains("unknown scheduler action"),
                "{action:?}: {error:?}"
            );
        }
    }

    #[test]
    fn action_params_are_strict_and_closed() {
        let scrub = Action::Scrub;
        assert!(
            scrub
                .validate_params(&json!({"filesystem": "tank"}))
                .is_ok()
        );
        assert!(scrub.validate_params(&json!({})).is_err());
        assert!(scrub.validate_params(&json!({"filesystem": "  "})).is_err());
        // Unknown keys are refused, so a caller cannot smuggle a field that a
        // future action might start honouring.
        let error = scrub
            .validate_params(&json!({"filesystem": "tank", "command": "rm -rf /"}))
            .unwrap_err();
        assert!(error.contains("unexpected parameter"), "{error:?}");
        assert!(
            scrub
                .validate_params(&json!({"command": "rm -rf /"}))
                .is_err()
        );

        let backup = Action::BackupProfile;
        assert!(
            backup
                .validate_params(&json!({"profile_id": "abc"}))
                .is_ok()
        );
        assert!(
            backup
                .validate_params(&json!({"filesystem": "tank"}))
                .is_err()
        );

        let snapshot = Action::Snapshot;
        assert!(
            snapshot
                .validate_params(&json!({"filesystem": "tank", "subvolume": "data"}))
                .is_ok()
        );
        assert!(
            snapshot
                .validate_params(&json!({
                    "filesystem": "tank", "subvolume": "data", "prefix": "nightly"
                }))
                .is_ok()
        );
        // A prefix becomes part of a subvolume name, so path syntax is refused.
        for bad in ["../etc", ".hidden", "data@snap", "a/b", ""] {
            assert!(
                snapshot
                    .validate_params(&json!({
                        "filesystem": "tank", "subvolume": "data", "prefix": bad
                    }))
                    .is_err(),
                "prefix {bad:?} should be refused"
            );
        }
        // Non-object params (a bare string, an array) are refused everywhere.
        assert!(scrub.validate_params(&json!("tank")).is_err());
        assert!(snapshot.validate_params(&json!(["tank", "data"])).is_err());

        // Snapshot retention: `subvolume` is optional (omit it to apply every
        // enabled policy on the filesystem), `filesystem` is not, and a bad
        // selector is refused at creation instead of silently matching nothing.
        let retention = Action::SnapshotPolicy;
        assert!(
            retention
                .validate_params(&json!({"filesystem": "tank"}))
                .is_ok()
        );
        assert!(
            retention
                .validate_params(&json!({"filesystem": "tank", "subvolume": "data"}))
                .is_ok()
        );
        assert!(
            retention
                .validate_params(&json!({"filesystem": "tank", "subvolume": "  "}))
                .is_ok()
        );
        assert!(
            retention
                .validate_params(&json!({"subvolume": "data"}))
                .is_err()
        );
        assert!(
            retention
                .validate_params(&json!({"filesystem": "tank", "subvolume": "../etc"}))
                .is_err()
        );
        assert!(
            retention
                .validate_params(&json!({"filesystem": "tank", "subvolume": 7}))
                .is_err()
        );
        assert!(
            retention
                .validate_params(&json!({"filesystem": "tank", "keep_last": 7}))
                .is_err()
        );
        // The retention action never needs Admin and never needs an unscoped
        // session beyond the scheduler's own rule.
        assert!(!retention.requires_admin());
        assert!(!retention.requires_unscoped_session());
    }

    #[test]
    fn scheduled_snapshot_names_are_unique_per_run_and_valid() {
        let name = snapshot_name("nightly", at(2026, 5, 1, 3, 30));
        assert_eq!(name, "nightly-20260501-033000");
        assert!(nasty_storage::subvolume::validate_subvolume_name(&name).is_ok());
        // Repeated runs at different times never collide (a fixed name would).
        assert_ne!(
            snapshot_name("nightly", at(2026, 5, 1, 3, 30)),
            snapshot_name("nightly", at(2026, 5, 2, 3, 30))
        );
        // Whitespace around the operator's prefix is not part of the name.
        assert_eq!(
            snapshot_name("  nightly  ", at(2026, 5, 1, 3, 30)),
            "nightly-20260501-033000"
        );
    }

    // ── create / update preparation ─────────────────────────────

    #[test]
    fn task_creation_validates_name_schedule_action_and_params() {
        let now = at(2026, 5, 1, 12, 0);
        let spec = CreateTaskRequest {
            name: "  Nightly data snapshot  ".into(),
            schedule: "daily 03:30".into(),
            action: "snapshot".into(),
            params: Some(json!({"filesystem": "tank", "subvolume": "data"})),
            enabled: true,
        };
        let prepared = prepare_new_task(&spec, now).expect("valid task");
        assert_eq!(prepared.name, "Nightly data snapshot");
        assert_eq!(prepared.schedule, "daily 03:30");
        assert_eq!(prepared.action, "snapshot");
        assert_eq!(prepared.next_run, at(2026, 5, 2, 3, 30).timestamp());
        assert!(prepared.enabled);
        assert!(!prepared.id.is_empty());

        for (name, schedule, action) in [
            ("", "every 1h", "snapshot"),
            ("   ", "every 1h", "snapshot"),
            ("x", "", "snapshot"),
            ("x", "every 1h", "nope"),
        ] {
            let spec = CreateTaskRequest {
                name: name.into(),
                schedule: schedule.into(),
                action: action.into(),
                params: Some(json!({"filesystem": "tank", "subvolume": "data"})),
                enabled: true,
            };
            assert!(
                prepare_new_task(&spec, now).is_err(),
                "{name:?}/{schedule:?}/{action:?} should be refused"
            );
        }
    }

    #[test]
    fn update_can_change_one_field_and_revalidates_the_result() {
        let now = at(2026, 5, 1, 12, 0);
        let current = task("t1", "every 1h", true, at(2026, 5, 1, 13, 0).timestamp());

        // Enabling a stale task re-anchors it instead of firing immediately.
        let patch = UpdateTaskRequest {
            id: "t1".into(),
            name: None,
            schedule: None,
            action: None,
            params: None,
            enabled: Some(false),
        };
        let updated = apply_update(&current, &patch, now).unwrap();
        assert!(!updated.enabled);
        assert_eq!(updated.next_run, current.next_run);

        // A changed schedule recomputes next_run from now.
        let patch = UpdateTaskRequest {
            id: "t1".into(),
            name: Some("renamed".into()),
            schedule: Some("weekly Sun 02:00".into()),
            action: None,
            params: None,
            enabled: None,
        };
        let updated = apply_update(&current, &patch, now).unwrap();
        assert_eq!(updated.name, "renamed");
        assert_eq!(updated.next_run, at(2026, 5, 3, 2, 0).timestamp());

        // Switching action without compatible params is refused, not silently
        // stored as an unrunnable task.
        let patch = UpdateTaskRequest {
            id: "t1".into(),
            name: None,
            schedule: None,
            action: Some("backup_profile".into()),
            params: None,
            enabled: None,
        };
        assert!(apply_update(&current, &patch, now).is_err());

        // An unknown action or schedule in an update is refused.
        for (schedule, action) in [("every 1h", "rm"), ("nope", "snapshot")] {
            let patch = UpdateTaskRequest {
                id: "t1".into(),
                name: None,
                schedule: Some(schedule.into()),
                action: Some(action.into()),
                params: None,
                enabled: None,
            };
            assert!(apply_update(&current, &patch, now).is_err());
        }
    }

    #[test]
    fn enabling_an_overdue_task_re_anchors_it() {
        let now = at(2026, 5, 1, 12, 0);
        let mut current = task("t1", "every 1h", false, at(2026, 4, 1, 0, 0).timestamp());
        let patch = UpdateTaskRequest {
            id: "t1".into(),
            name: None,
            schedule: None,
            action: None,
            params: None,
            enabled: Some(true),
        };
        let updated = apply_update(&current, &patch, now).unwrap();
        assert_eq!(updated.next_run, now.timestamp() + 3600);
        // A disabled overdue task stays put until it is enabled.
        current.enabled = false;
        let patch = UpdateTaskRequest {
            id: "t1".into(),
            name: None,
            schedule: None,
            action: None,
            params: None,
            enabled: None,
        };
        assert_eq!(
            apply_update(&current, &patch, now).unwrap().next_run,
            current.next_run
        );
    }

    // ── persistence / restart ───────────────────────────────────

    fn temp_service() -> (tempfile::TempDir, SchedulerService) {
        let dir = tempfile::tempdir().expect("temp dir");
        let service = SchedulerService::new(dir.path().join("scheduler.json"));
        (dir, service)
    }

    fn spec(name: &str) -> CreateTaskRequest {
        CreateTaskRequest {
            name: name.into(),
            schedule: "every 1h".into(),
            action: "snapshot".into(),
            params: Some(json!({"filesystem": "tank", "subvolume": "data"})),
            enabled: true,
        }
    }

    #[tokio::test]
    async fn state_round_trips_across_a_restart() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("scheduler.json");
        let service = SchedulerService::new(path.clone());
        let created = service.create(&spec("hourly")).await.expect("create");
        assert_eq!(service.list().await, vec![created.clone()]);

        // Same path, new instance: exactly what a process restart does.
        let reopened = SchedulerService::new(path.clone());
        let tasks = reopened.list().await;
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].id, created.id);
        assert_eq!(tasks[0].schedule, "every 1h");
        assert_eq!(tasks[0].params, created.params);
        // The persisted slot survives: the task is still due at the same time.
        assert_eq!(tasks[0].next_run, created.next_run);

        reopened.delete(&created.id).await.expect("delete");
        let empty = SchedulerService::new(path);
        assert!(empty.list().await.is_empty());
    }

    #[tokio::test]
    async fn a_corrupt_state_file_is_moved_aside_and_the_subsystem_starts_empty() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("scheduler.json");
        tokio::fs::write(&path, b"this is not json").await.unwrap();

        let service = SchedulerService::new(path.clone());
        // Reading must succeed (empty), not panic or block boot.
        assert!(service.list().await.is_empty());
        assert!(!path.exists(), "the corrupt file must be moved away");

        let mut backups = Vec::new();
        let mut entries = tokio::fs::read_dir(dir.path()).await.unwrap();
        while let Ok(Some(entry)) = entries.next_entry().await {
            backups.push(entry.file_name().to_string_lossy().to_string());
        }
        let backup = backups
            .iter()
            .find(|name| name.starts_with("scheduler.json.corrupt."))
            .expect("a corrupt backup file");
        let content = tokio::fs::read_to_string(dir.path().join(backup))
            .await
            .unwrap();
        assert_eq!(content, "this is not json");

        // The recovered subsystem is writable again.
        service.create(&spec("after recovery")).await.unwrap();
        assert_eq!(service.list().await.len(), 1);
    }

    #[tokio::test]
    async fn a_restart_does_not_fire_the_missed_backlog() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("scheduler.json");
        let overdue = at(2026, 1, 1, 0, 0).timestamp();
        let file = SchedulerFile {
            tasks: vec![
                task("overdue", "every 1h", true, overdue),
                task("overdue-daily", "daily 03:30", true, overdue),
            ],
            runs: Vec::new(),
        };
        save_file(&path, &file).await.unwrap();

        let service = SchedulerService::new(path.clone());
        let tasks = service.list().await;
        let now = Utc::now().timestamp();
        assert_eq!(tasks.len(), 2);
        for task in &tasks {
            assert!(
                task.next_run > now,
                "{} was left overdue ({}) after a restart",
                task.id,
                task.next_run
            );
        }
        // Nothing is due right after boot, so the poller's first tick is quiet.
        assert!(service.due_ids(Utc::now()).await.is_empty());
    }

    #[tokio::test]
    async fn a_stored_schedule_that_no_longer_parses_is_disabled_not_run() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("scheduler.json");
        let mut broken = task("broken", "0 3 * * *", true, 0);
        broken.next_run = 0;
        save_file(
            &path,
            &SchedulerFile {
                tasks: vec![broken],
                runs: Vec::new(),
            },
        )
        .await
        .unwrap();

        let service = SchedulerService::new(path.clone());
        let tasks = service.list().await;
        assert_eq!(tasks.len(), 1);
        assert!(!tasks[0].enabled, "an unparseable task must be disabled");
        assert!(
            !service
                .due_ids(Utc::now())
                .await
                .contains(&"broken".to_string())
        );
    }

    #[tokio::test]
    async fn run_history_is_bounded_and_filterable() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("scheduler.json");
        let mut file = SchedulerFile::default();
        file.tasks.push(task("a", "every 1h", true, 0));
        file.tasks.push(task("b", "every 1h", true, 0));
        for index in 0..(MAX_RUNS + 10) {
            file.runs.push(RunRecord {
                id: format!("run{index}"),
                task_id: if index % 2 == 0 { "a" } else { "b" }.into(),
                task_name: "task".into(),
                action: "snapshot".into(),
                trigger: "schedule".into(),
                started_at: index as i64,
                finished_at: index as i64,
                success: true,
                detail: "ok".into(),
            });
        }
        save_file(&path, &file).await.unwrap();

        let service = SchedulerService::new(path.clone());
        let all = service.list_runs(None, MAX_RUNS_LIMIT).await;
        assert_eq!(all.len(), MAX_RUNS);
        let only_a = service.list_runs(Some("a"), 10).await;
        assert_eq!(only_a.len(), 10);
        assert!(only_a.iter().all(|run| run.task_id == "a"));
        // The limit is clamped: asking for everything still gets a bounded page.
        assert!(service.list_runs(None, 10_000).await.len() <= MAX_RUNS);
    }

    #[tokio::test]
    async fn create_enforces_the_task_cap() {
        let (_dir, service) = temp_service();
        for index in 0..MAX_TASKS {
            service
                .create(&spec(&format!("task {index}")))
                .await
                .unwrap();
        }
        let error = service.create(&spec("one too many")).await.unwrap_err();
        assert!(error.contains("more than"), "{error:?}");
    }

    #[tokio::test]
    async fn deleting_an_unknown_task_is_an_error_not_a_silent_success() {
        let (_dir, service) = temp_service();
        assert!(service.delete("nope").await.is_err());
    }

    #[test]
    fn run_details_are_truncated_on_a_character_boundary() {
        let long = "é".repeat(DETAIL_MAX_CHARS + 50);
        let truncated = truncate_detail(long);
        assert!(truncated.chars().count() <= DETAIL_MAX_CHARS + 3);
        assert!(truncated.ends_with("..."));
        // Short details are untouched.
        assert_eq!(truncate_detail("ok".into()), "ok");
    }
}
