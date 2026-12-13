//! `snapshot_policy.*` — retention policies for bcachefs snapshots.
//!
//! ATNAS can create snapshots (`snapshot.create`), browse them
//! (`snapshot_files.*`) and delete them one at a time (`snapshot.delete`). What
//! it could not do is *forget* them: every snapshot anyone ever took stayed
//! forever, so the only workable policy was "somebody remembers to delete
//! snapshots by hand". This module is the policy that does the remembering, in
//! the shape Synology's Snapshot Replication popularised: "keep the last N, and
//! thin out the older ones".
//!
//! # The policy model
//!
//! One policy per `(filesystem, subvolume)` pair. It is a rule, not a schedule:
//!
//! | field | meaning |
//! |---|---|
//! | `keep_last` | keep the `keep_last` most recent snapshots unconditionally (`0` = none) |
//! | `keep_daily` | keep the newest snapshot of each of the N most recent **days that contain snapshots** |
//! | `keep_weekly` | same, per ISO week (`keep_weekly: 4` is about a month of weeks) |
//! | `keep_monthly` | same, per calendar month |
//!
//! The kept set is the **union** of the selections; every other snapshot of that
//! subvolume is a candidate for deletion. The buckets are the classic GFS
//! ("grandfather / father / son") thinning: seven dailies, four weeklies and six
//! monthlies keep a long history in a handful of snapshots.
//!
//! ## Buckets are counted over the snapshots that exist, not over the calendar
//!
//! "The last N days" means the N most recent days **that have a snapshot**, not
//! the last N calendar days ending today. If a subvolume was not snapshotted for
//! a month, `keep_daily: 7` still keeps seven days of history instead of losing
//! everything older than a week. This is also what makes the plan a pure
//! function of the snapshot list: `preview` cannot drift from `apply` because
//! there is no clock in the computation.
//!
//! ## Which snapshots a policy will even consider
//!
//! A policy only ever considers snapshots that
//!
//! 1. belong to its own `(filesystem, subvolume)`, and
//! 2. have a timestamp it can establish.
//!
//! The timestamp comes from the **engine's own inventory** (`Snapshot::created_at`,
//! which `atnas-storage` reads from bcachefs) and, only when that is absent, from
//! a trailing `YYYYMMDD-HHMMSS` in the snapshot name — the suffix
//! `router::scheduler::snapshot_name` produces. A snapshot whose timestamp
//! cannot be established (an arbitrary name such as `before-upgrade`, or a
//! foreign name like `@GMT-2026.12.10`) is reported as **unmanaged** and is
//! **never** deleted. Deleting a snapshot whose age is unknown would be guessing
//! with somebody's data.
//!
//! ## Tie-breaking
//!
//! Snapshots are ordered by `(timestamp, name)`, ascending. Two consequences,
//! both deliberate and both tested:
//!
//! * `created_at` has one-second resolution, so two snapshots can share an
//!   instant; the **name** breaks the tie (descending, i.e. the lexicographically
//!   greater name counts as "newer"). That makes "newest" a total, deterministic
//!   order instead of something that depends on how bcachefs listed the rows.
//! * The plan does not depend on the input order at all: the same snapshot set in
//!   a different order produces the identical plan.
//!
//! # Safety: a retention policy deletes data irreversibly
//!
//! Six rules, each with the mechanism that enforces it:
//!
//! | rule | mechanism |
//! |---|---|
//! | `preview` never deletes | [`plan_retention`] is a pure function; the preview arm has no delete call at all |
//! | an accidental `apply` does not delete | [`ApplyParams::dry_run`] defaults to `true`; deletions happen only when the caller sent `"dry_run": false` explicitly ([`ApplyParams::wants_deletion`]) |
//! | the newest snapshot of a subvolume is never deleted | it is always kept with reason `newest`, **and** [`delete_candidates`] re-checks `protected_newest` before every call, so a future change to the planner cannot silently delete it |
//! | deletions per run are capped | [`MAX_DELETIONS_PER_RUN`]; the remainder is reported as `deferred` instead of being silently dropped |
//! | every deletion is audited with the policy that caused it | [`run_policy_with`] writes one `snapshot_policy.delete_snapshot` audit line per deleted snapshot and `snapshot_policy.delete_failed` per failure, naming filesystem, subvolume, snapshot, its timestamp and the rule |
//! | a policy cannot touch a snapshot it did not list itself | the deletion argument is the **name** the engine's own `snapshot.list` returned; no path is ever built from a name, and `atnas-storage`'s `delete_snapshot` re-validates it |
//!
//! Two more conservative choices worth stating:
//!
//! * A **paused** policy (`enabled: false`) still previews what it would do, but
//!   `apply` refuses with an error. Pausing is how an operator stops a scheduled
//!   policy without losing its numbers.
//! * A policy that would keep nothing at all (`keep_last: 0` **and** every bucket
//!   `0`/absent) is refused at `set` time. "Delete every snapshot except the
//!   newest" is expressible as `keep_last: 1`; requiring that spelling keeps an
//!   empty dialog from becoming a data-loss policy.
//!
//! # Scheduling
//!
//! No poller of its own. `router::scheduler` grew one action
//! (`Action::SnapshotPolicy`, id `snapshot_policy`, params
//! `{"filesystem": "tank", "subvolume"?: "data"}`) instead, so a policy is
//! applied by the task scheduler the WebUI already exposes:
//!
//! ```text
//! scheduler.create { name: "Nightly retention", schedule: "daily 04:30",
//!                    action: "snapshot_policy", params: {"filesystem": "tank"} }
//! ```
//!
//! With `subvolume` omitted the run applies every enabled policy on the
//! filesystem, which is the one task an operator actually wants. A scheduled run
//! is a deliberate, configured destructive action (the operator wrote the task),
//! so the executor passes the guard explicitly; every deletion it performs is
//! still audited individually.
//!
//! # Persistence
//!
//! One document per appliance at `/var/lib/atnas/snapshot-policies.json`, written
//! atomically (temp file + rename) under one mutex, loaded lazily on first use
//! through [`atnas_common::load_singleton_or_recover`]. A corrupt file is moved
//! aside as `<name>.corrupt.<unix-ts>` and the subsystem starts empty — a broken
//! policy file must never block boot, and it must never be silently overwritten
//! before the operator can look at it.

#![allow(unused_imports, unused_variables)]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use atnas_common::{Request, Response};
use chrono::{DateTime, Datelike, NaiveDate, NaiveDateTime, TimeZone, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::*;
use crate::AppState;
use crate::auth::{Role, Session};

// ── Constants ──────────────────────────────────────────────────────

/// Singleton state file, beside the other `/var/lib/atnas/*.json` documents.
pub(crate) const STATE_PATH: &str = "/var/lib/atnas/snapshot-policies.json";

/// Upper bound on stored policies. One policy per subvolume, so this is a
/// generous ceiling that mostly exists so the document cannot grow without
/// bound (it is returned to the WebUI and persisted on every mutation).
pub(crate) const MAX_POLICIES: usize = 256;

/// Largest accepted `keep_last`. A thousand snapshots of one subvolume is beyond
/// any practical retention plan; the bound exists so a typo is a validation
/// error instead of an unbounded allocation.
pub(crate) const MAX_KEEP_LAST: u32 = 1_000;

/// Largest accepted GFS bucket count (daily / weekly / monthly). 1000 months is
/// over eighty years — this is only a sanity bound.
pub(crate) const MAX_PERIODS: u32 = 1_000;

/// How many snapshots one `apply` (or one scheduled run of one policy) may
/// delete. A policy bug, or a hand-edited state file, must not be able to delete
/// five years of snapshots in one call; the rest is reported as `deferred` and
/// the next run continues. Deleting the *oldest* candidates first means a capped
/// run always thins the far past and leaves the backlog next to the retention
/// window.
pub(crate) const MAX_DELETIONS_PER_RUN: usize = 64;

/// Longest accepted filesystem name, matching the subvolume-name bound in
/// `atnas-storage`.
const MAX_FILESYSTEM_NAME_BYTES: usize = 200;

// Retention-reason ids. These are the wire vocabulary the WebUI translates; the
// strings are stable and asserted by the tests.
const REASON_NEWEST: &str = "newest";
const REASON_KEEP_LAST: &str = "keep_last";
const REASON_KEEP_DAILY: &str = "keep_daily";
const REASON_KEEP_WEEKLY: &str = "keep_weekly";
const REASON_KEEP_MONTHLY: &str = "keep_monthly";
const REASON_OUTSIDE: &str = "outside_retention";

/// Display order for a kept snapshot's reasons, so a plan rendered twice is
/// byte-identical.
fn reason_rank(reason: &str) -> u8 {
    match reason {
        REASON_NEWEST => 0,
        REASON_KEEP_LAST => 1,
        REASON_KEEP_DAILY => 2,
        REASON_KEEP_WEEKLY => 3,
        REASON_KEEP_MONTHLY => 4,
        _ => 5,
    }
}

// ── Persisted + wire types ─────────────────────────────────────────

/// One retention policy, exactly as `snapshot_policy.list` returns it and as it
/// is stored in the JSON state file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub(crate) struct SnapshotPolicy {
    /// Filesystem that owns the subvolume.
    pub filesystem: String,
    /// Subvolume the policy applies to (a snapshot of another subvolume is never
    /// touched).
    pub subvolume: String,
    /// Keep the newest N snapshots unconditionally.
    pub keep_last: u32,
    /// Keep the newest snapshot of each of the N most recent days that contain
    /// snapshots. Absent / `null` / `0` disables the bucket.
    #[serde(default)]
    pub keep_daily: Option<u32>,
    /// Same, per ISO week (Monday-based, `2026-W15`).
    #[serde(default)]
    pub keep_weekly: Option<u32>,
    /// Same, per calendar month.
    #[serde(default)]
    pub keep_monthly: Option<u32>,
    /// A paused policy previews but refuses to apply, and a scheduled run skips
    /// it.
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    /// Unix seconds, when this policy was created.
    pub created_at: i64,
    /// Unix seconds, when its numbers were last changed.
    pub updated_at: i64,
    /// Unix seconds of the last non-dry-run `apply` that ran the policy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_apply: Option<i64>,
    /// One-line outcome of that apply (`deleted 7, failed 0, deferred 0`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_apply_detail: Option<String>,
}

fn default_enabled() -> bool {
    true
}

impl SnapshotPolicy {
    /// The rule in one line, used by the audit lines and by `last_apply_detail`
    /// so a deletion can always be traced back to the numbers that caused it.
    pub(crate) fn describe(&self) -> String {
        fn bucket(value: Option<u32>) -> String {
            match value {
                Some(count) if count > 0 => count.to_string(),
                _ => "off".to_string(),
            }
        }
        format!(
            "keep_last={},keep_daily={},keep_weekly={},keep_monthly={},enabled={}",
            self.keep_last,
            bucket(self.keep_daily),
            bucket(self.keep_weekly),
            bucket(self.keep_monthly),
            self.enabled
        )
    }
}

/// Key comparison without allocating the pair, for lookups.
fn policy_matches(policy: &SnapshotPolicy, filesystem: &str, subvolume: &str) -> bool {
    policy.filesystem == filesystem && policy.subvolume == subvolume
}

/// Where a plan entry's timestamp came from, so a surprising plan can be
/// explained ("the inventory had no creation time, so the name was parsed").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TimestampSource {
    /// `Snapshot::created_at`, read from bcachefs by `atnas-storage`.
    Inventory,
    /// A trailing `YYYYMMDD-HHMMSS` in the snapshot name.
    Name,
}

/// One snapshot in a plan: kept (with its reasons) or a deletion candidate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub(crate) struct PlanEntry {
    /// Snapshot name, exactly as `snapshot.list` reported it. Never a path.
    pub name: String,
    /// The instant the policy used, as Unix seconds.
    pub created_at: i64,
    /// Where that instant came from.
    pub timestamp_source: TimestampSource,
    /// `newest` / `keep_last` / `keep_daily` / `keep_weekly` / `keep_monthly`
    /// for a kept snapshot (several at once is normal), `outside_retention` for a
    /// deletion candidate.
    pub reasons: Vec<String>,
}

/// The answer to "which snapshots would this policy keep, and which would it
/// delete?", computed against the real snapshot list and touching nothing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub(crate) struct RetentionPlan {
    pub filesystem: String,
    pub subvolume: String,
    /// The policy is paused: the plan is still what an apply *would* do.
    pub enabled: bool,
    pub keep_last: u32,
    pub keep_daily: Option<u32>,
    pub keep_weekly: Option<u32>,
    pub keep_monthly: Option<u32>,
    /// Every snapshot of this subvolume the engine reported.
    pub total_snapshots: usize,
    /// How many of those the policy could date (and therefore judge).
    pub considered: usize,
    /// Kept snapshots, **newest first**.
    pub kept: Vec<PlanEntry>,
    /// Deletion candidates, **oldest first** (the order `apply` uses).
    pub delete: Vec<PlanEntry>,
    /// Snapshots with no establishable timestamp. Never deleted, listed so the
    /// operator can see what the policy deliberately stepped around.
    pub unmanaged: Vec<String>,
    /// The newest considered snapshot: always kept, whatever the rule says.
    pub protected_newest: Option<String>,
}

impl RetentionPlan {
    /// Names of the deletion candidates, in plan order. Test-only: production
    /// code iterates `delete` so it cannot forget the newest-snapshot guard.
    #[cfg(test)]
    pub(crate) fn delete_names(&self) -> Vec<String> {
        self.delete.iter().map(|entry| entry.name.clone()).collect()
    }
}

/// One deletion that failed, with the engine's error text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub(crate) struct DeletionFailure {
    pub name: String,
    pub error: String,
}

/// The outcome of an `apply`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub(crate) struct ApplyReport {
    /// `true` when nothing was deleted because the caller did not ask for it.
    pub dry_run: bool,
    /// The plan the run used — the same shape `preview` returns, so a report can
    /// be explained without a second call.
    pub plan: RetentionPlan,
    /// Snapshots actually deleted, oldest first.
    pub deleted: Vec<PlanEntry>,
    /// Deletion attempts that failed (a snapshot that vanished, a permissions
    /// problem), with the error text.
    pub failed: Vec<DeletionFailure>,
    /// Candidates left for the next run because [`MAX_DELETIONS_PER_RUN`] was
    /// reached.
    pub deferred: usize,
}

impl ApplyReport {
    /// One-line outcome, stored on the policy and echoed into the scheduler's run
    /// detail.
    pub(crate) fn summary(&self) -> String {
        format!(
            "deleted {}, failed {}, deferred {}",
            self.deleted.len(),
            self.failed.len(),
            self.deferred
        )
    }
}

// ── Request params ─────────────────────────────────────────────────

/// `snapshot_policy.set` — set or replace the policy for one subvolume.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct SetPolicyParams {
    pub filesystem: String,
    pub subvolume: String,
    /// Newest N kept unconditionally. `0` is allowed if a bucket keeps something.
    pub keep_last: u32,
    /// Newest snapshot per day, for the last N days that have snapshots.
    #[serde(default)]
    pub keep_daily: Option<u32>,
    #[serde(default)]
    pub keep_weekly: Option<u32>,
    #[serde(default)]
    pub keep_monthly: Option<u32>,
    /// Defaults to `true`: a new policy is armed for scheduled runs, but it never
    /// deletes anything until something applies it.
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

/// `snapshot_policy.delete` / `.preview` — the policy's key.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct PolicyKeyParams {
    pub filesystem: String,
    pub subvolume: String,
}

/// `snapshot_policy.get` — optional filters; both absent means "every policy
/// visible to this session".
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct GetPolicyParams {
    #[serde(default)]
    pub filesystem: Option<String>,
    #[serde(default)]
    pub subvolume: Option<String>,
}

/// `snapshot_policy.apply`.
///
/// `dry_run` is deliberately **not** a `bool` with a `false` default: an absent
/// field parses to `None`, and only `Some(false)` — the caller having literally
/// written `"dry_run": false` — authorises deletion. `dry_run: true`, an absent
/// field, or a typo therefore all do the safe thing.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct ApplyParams {
    pub filesystem: String,
    pub subvolume: String,
    #[serde(default)]
    pub dry_run: Option<bool>,
}

impl ApplyParams {
    /// The accidental-call guard. True only for an explicit `false`.
    pub(crate) fn wants_deletion(&self) -> bool {
        self.dry_run == Some(false)
    }
}

// ── Pure validation / preparation ──────────────────────────────────

/// Filesystem names become part of an error message and an audit line, and are
/// later handed to the storage layer. Refuse anything that could not be one.
fn validate_filesystem(name: &str) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("filesystem must not be empty".to_string());
    }
    if trimmed.len() > MAX_FILESYSTEM_NAME_BYTES {
        return Err(format!(
            "filesystem name exceeds {MAX_FILESYSTEM_NAME_BYTES} bytes"
        ));
    }
    if trimmed.contains('/') || trimmed.contains('@') || trimmed.contains('\\') {
        return Err(format!(
            "invalid filesystem name {trimmed:?}: it must be one path component"
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err("filesystem name must not contain control characters".to_string());
    }
    Ok(())
}

fn check_count(field: &str, value: u32, max: u32) -> Result<(), String> {
    if value > max {
        return Err(format!("{field} must be at most {max}"));
    }
    Ok(())
}

/// `0` and `None` both mean "bucket disabled"; normalising keeps the stored
/// document, and therefore a policy comparison, stable regardless of which
/// spelling the caller used.
fn normalize_bucket(value: Option<u32>) -> Option<u32> {
    value.filter(|count| *count > 0)
}

/// Validate and materialise a policy from a request, preserving `created_at`
/// when the policy already exists. Pure, so the whole validation table is
/// testable without an engine or a state file.
pub(crate) fn prepare_policy(
    current: Option<&SnapshotPolicy>,
    params: &SetPolicyParams,
    now: DateTime<Utc>,
) -> Result<SnapshotPolicy, String> {
    let filesystem = params.filesystem.trim();
    validate_filesystem(filesystem)?;
    let subvolume = params.subvolume.trim();
    atnas_storage::subvolume::validate_subvolume_name(subvolume)
        .map_err(|error| format!("invalid subvolume {subvolume:?}: {error}"))?;

    check_count("keep_last", params.keep_last, MAX_KEEP_LAST)?;
    for (field, value) in [
        ("keep_daily", params.keep_daily),
        ("keep_weekly", params.keep_weekly),
        ("keep_monthly", params.keep_monthly),
    ] {
        if let Some(count) = value {
            check_count(field, count, MAX_PERIODS)?;
        }
    }

    let keep_daily = normalize_bucket(params.keep_daily);
    let keep_weekly = normalize_bucket(params.keep_weekly);
    let keep_monthly = normalize_bucket(params.keep_monthly);

    // Refuse a rule that keeps nothing but the intrinsically protected newest
    // snapshot: "keep only the latest" is `keep_last: 1`, and making the operator
    // say that keeps an empty form from becoming a data-loss policy.
    if params.keep_last == 0
        && keep_daily.is_none()
        && keep_weekly.is_none()
        && keep_monthly.is_none()
    {
        return Err(
            "a retention policy must keep at least one snapshot: set `keep_last` to 1 (keep only \
             the latest) or give keep_daily / keep_weekly / keep_monthly a value above zero"
                .to_string(),
        );
    }

    let stamp = now.timestamp();
    Ok(SnapshotPolicy {
        filesystem: filesystem.to_string(),
        subvolume: subvolume.to_string(),
        keep_last: params.keep_last,
        keep_daily,
        keep_weekly,
        keep_monthly,
        enabled: params.enabled,
        created_at: current.map_or(stamp, |policy| policy.created_at),
        updated_at: stamp,
        last_apply: current.and_then(|policy| policy.last_apply),
        last_apply_detail: current.and_then(|policy| policy.last_apply_detail.clone()),
    })
}

// ── Timestamps ─────────────────────────────────────────────────────

/// A trailing `YYYYMMDD-HHMMSS` in a snapshot name, which is what
/// `router::scheduler::snapshot_name` produces (`nightly-20261210-223000`).
///
/// Deliberately strict: exactly 15 bytes, the separator must be a `-` at index 8,
/// the rest must be ASCII digits, and the suffix must start the name or be
/// preceded by `-`, `_` or `.`. A name that merely *contains* digits (`data-2`)
/// is not a timestamp, and guessing an age for it would be worse than treating it
/// as unmanaged.
fn parse_name_timestamp(name: &str) -> Option<NaiveDateTime> {
    let trimmed = name.trim();
    let tail = trimmed.get(trimmed.len().checked_sub(15)?..)?;
    let head = &trimmed[..trimmed.len() - 15];
    if !head.is_empty() && !matches!(head.chars().next_back(), Some('-') | Some('_') | Some('.')) {
        return None;
    }
    let bytes = tail.as_bytes();
    if bytes.len() != 15 || bytes[8] != b'-' {
        return None;
    }
    if bytes
        .iter()
        .enumerate()
        .any(|(index, byte)| index != 8 && !byte.is_ascii_digit())
    {
        return None;
    }
    let digits = |range: std::ops::Range<usize>| -> Option<u32> {
        std::str::from_utf8(&bytes[range]).ok()?.parse().ok()
    };
    let year = digits(0..4)?;
    let month = digits(4..6)?;
    let day = digits(6..8)?;
    let hour = digits(9..11)?;
    let minute = digits(11..13)?;
    let second = digits(13..15)?;
    NaiveDate::from_ymd_opt(i32::try_from(year).ok()?, month, day)?
        .and_hms_opt(hour, minute, second)
}

/// The instant a policy judges a snapshot by, plus where it came from.
///
/// `created_at` wins because it is the authority (bcachefs' own creation time). A
/// non-positive value is treated as absent — epoch zero is not a creation time,
/// it is a missing field that an older inventory filled with `0`.
fn snapshot_instant(
    snapshot: &atnas_storage::subvolume::Snapshot,
) -> Option<(DateTime<Utc>, TimestampSource)> {
    if let Some(seconds) = snapshot.created_at
        && seconds > 0
        && let Some(instant) = Utc.timestamp_opt(seconds, 0).single()
    {
        return Some((instant, TimestampSource::Inventory));
    }
    let named = parse_name_timestamp(&snapshot.name)?;
    Some((Utc.from_utc_datetime(&named), TimestampSource::Name))
}

// ── The plan (pure) ────────────────────────────────────────────────

/// A snapshot the policy can judge.
#[derive(Debug, Clone)]
struct Candidate {
    name: String,
    instant: DateTime<Utc>,
    source: TimestampSource,
}

impl Candidate {
    fn entry(&self, reasons: Vec<String>) -> PlanEntry {
        PlanEntry {
            name: self.name.clone(),
            created_at: self.instant.timestamp(),
            timestamp_source: self.source,
            reasons,
        }
    }
}

/// Totally ordered by `(timestamp, name)`; see the tie-breaking note in the
/// module docs.
fn candidate_order(left: &Candidate, right: &Candidate) -> std::cmp::Ordering {
    left.instant
        .cmp(&right.instant)
        .then_with(|| left.name.cmp(&right.name))
}

/// A GFS period. Deriving `Ord` over the (year, index-within-year) pair makes
/// "the N most recent periods" a plain sort, with no reliance on string
/// formatting happening to sort chronologically.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum BucketKey {
    Day(i32, u32),
    Week(i32, u32),
    Month(i32, u32),
}

fn day_key(instant: &DateTime<Utc>) -> BucketKey {
    BucketKey::Day(instant.year(), instant.ordinal())
}

fn week_key(instant: &DateTime<Utc>) -> BucketKey {
    let week = instant.iso_week();
    BucketKey::Week(week.year(), week.week())
}

fn month_key(instant: &DateTime<Utc>) -> BucketKey {
    BucketKey::Month(instant.year(), instant.month())
}

/// Indices (into the ascending-ordered slice) of the newest snapshot of each of
/// the `keep` most recent periods that contain a snapshot.
///
/// Because the slice is ascending, the last writer for a key is that period's
/// newest snapshot. Periods are then taken from the most recent down, so a gap in
/// the snapshot history costs nothing: `keep_weekly: 4` is four weeks that have
/// snapshots, not four calendar weeks.
fn newest_per_period(
    ordered: &[Candidate],
    keep: u32,
    key: fn(&DateTime<Utc>) -> BucketKey,
) -> Vec<usize> {
    if keep == 0 || ordered.is_empty() {
        return Vec::new();
    }
    let mut newest: BTreeMap<BucketKey, usize> = BTreeMap::new();
    for (index, candidate) in ordered.iter().enumerate() {
        newest.insert(key(&candidate.instant), index);
    }
    let mut periods: Vec<(BucketKey, usize)> = newest.into_iter().collect();
    periods.sort_by_key(|left| std::cmp::Reverse(left.0));
    periods
        .into_iter()
        .take(usize::try_from(keep).unwrap_or(usize::MAX))
        .map(|(_, index)| index)
        .collect()
}

/// Record that `name` is kept for `reason`.
fn mark_kept(reasons: &mut BTreeMap<String, Vec<String>>, name: &str, reason: &str) {
    reasons
        .entry(name.to_string())
        .or_default()
        .push(reason.to_string());
}

/// Compute what a policy keeps and what it would delete.
///
/// Pure: the same snapshot list and the same rule always produce the same plan,
/// which is the property that lets `preview` and `apply` be proven to agree.
pub(crate) fn plan_retention(
    snapshots: &[atnas_storage::subvolume::Snapshot],
    policy: &SnapshotPolicy,
) -> RetentionPlan {
    let mut considered: Vec<Candidate> = Vec::new();
    let mut unmanaged: Vec<String> = Vec::new();
    let mut total = 0_usize;

    for snapshot in snapshots {
        if !policy_matches(policy, &snapshot.filesystem, &snapshot.subvolume) {
            continue;
        }
        total += 1;
        match snapshot_instant(snapshot) {
            Some((instant, source)) => considered.push(Candidate {
                name: snapshot.name.clone(),
                instant,
                source,
            }),
            None => unmanaged.push(snapshot.name.clone()),
        }
    }

    considered.sort_by(candidate_order);
    unmanaged.sort();

    // Kept name -> the reasons it is kept for. A snapshot can be kept for several
    // reasons at once (it is the newest *and* the newest of its month).
    let mut reasons: BTreeMap<String, Vec<String>> = BTreeMap::new();

    // 1. The newest snapshot is kept unconditionally. This is the one rule a
    //    policy may never override, so it is applied before (and independently of)
    //    every other selection.
    let protected_newest = considered.last().map(|candidate| candidate.name.clone());
    if let Some(newest) = considered.last() {
        mark_kept(&mut reasons, &newest.name, REASON_NEWEST);
    }

    // 2. keep_last: the newest N, unconditionally.
    let keep_last = usize::try_from(policy.keep_last).unwrap_or(usize::MAX);
    let start = considered.len().saturating_sub(keep_last);
    for candidate in &considered[start..] {
        mark_kept(&mut reasons, &candidate.name, REASON_KEEP_LAST);
    }

    // 3. GFS buckets, each computed over the whole set (the union with keep_last
    //    is intentional: a bucket whose newest snapshot is already kept simply
    //    adds nothing, which is the standard thinning behaviour).
    type Selector = fn(&DateTime<Utc>) -> BucketKey;
    let buckets: [(Option<u32>, Selector, &str); 3] = [
        (policy.keep_daily, day_key, REASON_KEEP_DAILY),
        (policy.keep_weekly, week_key, REASON_KEEP_WEEKLY),
        (policy.keep_monthly, month_key, REASON_KEEP_MONTHLY),
    ];
    for (bucket, selector, reason) in buckets {
        let Some(count) = bucket else { continue };
        for index in newest_per_period(&considered, count, selector) {
            mark_kept(&mut reasons, &considered[index].name, reason);
        }
    }

    for entries in reasons.values_mut() {
        entries.sort_by_key(|reason| reason_rank(reason));
        entries.dedup();
    }

    // Kept newest first, deletion candidates oldest first.
    let kept: Vec<PlanEntry> = considered
        .iter()
        .rev()
        .filter_map(|candidate| {
            reasons
                .get(&candidate.name)
                .map(|reasons| candidate.entry(reasons.clone()))
        })
        .collect();
    let delete: Vec<PlanEntry> = considered
        .iter()
        .filter(|candidate| !reasons.contains_key(&candidate.name))
        .map(|candidate| candidate.entry(vec![REASON_OUTSIDE.to_string()]))
        .collect();

    RetentionPlan {
        filesystem: policy.filesystem.clone(),
        subvolume: policy.subvolume.clone(),
        enabled: policy.enabled,
        keep_last: policy.keep_last,
        keep_daily: policy.keep_daily,
        keep_weekly: policy.keep_weekly,
        keep_monthly: policy.keep_monthly,
        total_snapshots: total,
        considered: considered.len(),
        protected_newest,
        kept,
        delete,
        unmanaged,
    }
}

// ── Execution (kept injectable so the safety rules are testable) ───

/// Delete the plan's candidates, in the plan's order, up to `cap` attempts.
///
/// Returns `(deleted, failed, deferred)`. `deferred` counts candidates the cap
/// left for a later run. The newest snapshot is filtered again here, on the
/// theory that the executor should not trust the planner with the one invariant
/// that must never break.
pub(crate) async fn delete_candidates<F, Fut>(
    plan: &RetentionPlan,
    cap: usize,
    mut delete: F,
) -> (Vec<PlanEntry>, Vec<DeletionFailure>, usize)
where
    F: FnMut(&str) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let mut deleted: Vec<PlanEntry> = Vec::new();
    let mut failed: Vec<DeletionFailure> = Vec::new();
    let mut deferred = 0_usize;

    for entry in &plan.delete {
        if plan.protected_newest.as_deref() == Some(entry.name.as_str()) {
            // Defence in depth: the planner always keeps the newest, so this can
            // only fire if a future change breaks that. Refuse anyway.
            tracing::error!(
                "snapshot_policy: refusing to delete the newest snapshot {} of {}/{}",
                entry.name,
                plan.filesystem,
                plan.subvolume
            );
            continue;
        }
        if deleted.len() + failed.len() >= cap {
            deferred += 1;
            continue;
        }
        match delete(&entry.name).await {
            Ok(()) => deleted.push(entry.clone()),
            Err(error) => failed.push(DeletionFailure {
                name: entry.name.clone(),
                error,
            }),
        }
    }

    (deleted, failed, deferred)
}

/// Compute the plan and (only when the caller asked for it) execute it.
///
/// Move actively locked snapshots out of the deletion candidates.
///
/// Retention is the *scheduled* deleter, so a lock that only blocked
/// `snapshot.delete` would be a lock with a hole in it: the nightly policy would
/// remove the snapshot anyway, on the same appliance and with no operator in the
/// loop. Every plan therefore passes through this function, and a locked
/// snapshot is kept with the reason `locked` — `preview` shows that, and the
/// executor never sees it as a candidate.
///
/// A lock whose instant has passed protects nothing and is not consulted: an
/// expired lock is a record to clean up, not a rule.
pub(crate) fn apply_locks(
    mut plan: RetentionPlan,
    locked: &std::collections::BTreeMap<String, i64>,
    now: i64,
) -> RetentionPlan {
    if locked.is_empty() {
        return plan;
    }
    let mut kept = std::mem::take(&mut plan.kept);
    let mut deleted = Vec::with_capacity(plan.delete.len());
    for mut entry in std::mem::take(&mut plan.delete) {
        match locked.get(&entry.name) {
            Some(until) if *until > now => {
                entry.reasons = vec![super::snapshot_lock::REASON_LOCKED.to_string()];
                kept.push(entry);
            }
            _ => deleted.push(entry),
        }
    }
    // `plan.kept` is documented newest-first and the tests assert the order, so
    // the entries moved here must not break it.
    kept.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then_with(|| left.name.cmp(&right.name))
    });
    plan.kept = kept;
    plan.delete = deleted;
    plan
}

/// Everything the deletion touches is injected: the snapshot list and a
/// `delete(name)` closure. That is what makes "default params delete nothing" and
/// "preview and apply agree" properties a unit test can prove instead of a claim
/// in a comment.
pub(crate) async fn apply_with<F, Fut>(
    snapshots: &[atnas_storage::subvolume::Snapshot],
    policy: &SnapshotPolicy,
    params: &ApplyParams,
    locked: &std::collections::BTreeMap<String, i64>,
    delete: F,
) -> Result<ApplyReport, String>
where
    F: FnMut(&str) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    if !policy.enabled {
        return Err(format!(
            "the snapshot retention policy for {}/{} is paused; enable it before applying \
             (`snapshot_policy.preview` still shows what it would delete)",
            policy.filesystem, policy.subvolume
        ));
    }
    let plan = apply_locks(
        plan_retention(snapshots, policy),
        locked,
        Utc::now().timestamp(),
    );
    if !params.wants_deletion() {
        return Ok(ApplyReport {
            dry_run: true,
            plan,
            deleted: Vec::new(),
            failed: Vec::new(),
            deferred: 0,
        });
    }
    let (deleted, failed, deferred) = delete_candidates(&plan, MAX_DELETIONS_PER_RUN, delete).await;
    Ok(ApplyReport {
        dry_run: false,
        plan,
        deleted,
        failed,
        deferred,
    })
}

/// Run one policy against the live engine and audit every deletion.
///
/// `allow_orphan_cleanup` mirrors `snapshot.delete`: only an Admin session may
/// delete a snapshot whose parent subvolume is gone. A refused orphan is recorded
/// in `failed`, never silently skipped.
pub(crate) async fn run_policy_with(
    engine: &atnas_snapshot::SnapshotService,
    policy: &SnapshotPolicy,
    params: &ApplyParams,
    actor: &str,
    client_ip: &str,
    allow_orphan_cleanup: bool,
) -> Result<ApplyReport, String> {
    let snapshots = engine
        .list(&policy.filesystem, None)
        .await
        .map_err(|error| error.to_string())?;

    // Locks are read once, per run, and handed to the pure planner: the plan a
    // scheduled run executes is therefore the plan `preview` shows, locks
    // included.
    let locked = super::snapshot_lock::service()
        .active_for_subvolume(
            &policy.filesystem,
            &policy.subvolume,
            Utc::now().timestamp(),
        )
        .await;

    let filesystem = policy.filesystem.clone();
    let subvolume = policy.subvolume.clone();
    let rule = policy.describe();
    let report = apply_with(&snapshots, policy, params, &locked, |name: &str| {
        let request = atnas_storage::subvolume::DeleteSnapshotRequest {
            filesystem: filesystem.clone(),
            subvolume: subvolume.clone(),
            name: name.to_string(),
        };
        async move {
            engine
                .delete(request, None, allow_orphan_cleanup)
                .await
                .map_err(|error| error.to_string())
        }
    })
    .await?;

    // One audit line per deletion, naming the policy that caused it. This is the
    // durable record for a scheduled run too, where no session is behind the call
    // and the RPC dispatcher never sees it.
    for entry in &report.deleted {
        crate::auth::audit(
            "snapshot_policy.delete_snapshot",
            actor,
            client_ip,
            &format!(
                "filesystem={} subvolume={} snapshot={} created_at={} policy={rule}",
                report.plan.filesystem, report.plan.subvolume, entry.name, entry.created_at
            ),
        );
    }
    for failure in &report.failed {
        crate::auth::audit(
            "snapshot_policy.delete_failed",
            actor,
            client_ip,
            &format!(
                "filesystem={} subvolume={} snapshot={} policy={rule} error={}",
                report.plan.filesystem, report.plan.subvolume, failure.name, failure.error
            ),
        );
    }

    if !report.dry_run {
        service()
            .record_apply(
                &report.plan.filesystem,
                &report.plan.subvolume,
                Utc::now().timestamp(),
                &report.summary(),
            )
            .await;
    }
    Ok(report)
}

/// The executor behind the scheduler's `snapshot_policy` action.
///
/// `subvolume: Some(..)` runs exactly that policy (a missing or paused policy is
/// an error, because the task names it). `subvolume: None` runs every enabled
/// policy on the filesystem, which is the "apply retention everywhere nightly"
/// task; an empty set is a no-op with an explanatory success, not a failure.
pub(crate) async fn apply_scheduled(
    engine: &atnas_snapshot::SnapshotService,
    filesystem: &str,
    subvolume: Option<&str>,
    actor: &str,
    client_ip: &str,
) -> Result<String, String> {
    let policies: Vec<SnapshotPolicy> = match subvolume {
        Some(subvolume) => match service().get(filesystem, subvolume).await {
            None => {
                return Err(format!(
                    "no snapshot retention policy for {filesystem}/{subvolume}"
                ));
            }
            Some(policy) if !policy.enabled => {
                return Err(format!(
                    "the snapshot retention policy for {filesystem}/{subvolume} is paused"
                ));
            }
            Some(policy) => vec![policy],
        },
        None => service()
            .filtered(Some(filesystem), None)
            .await
            .into_iter()
            .filter(|policy| policy.enabled)
            .collect(),
    };

    if policies.is_empty() {
        return Ok(format!(
            "no enabled snapshot retention policy on {filesystem}"
        ));
    }

    // A scheduled run is a configured destructive action, so it asks for the
    // deletion explicitly instead of relying on a default.
    let params = ApplyParams {
        filesystem: filesystem.to_string(),
        subvolume: subvolume.unwrap_or_default().to_string(),
        dry_run: Some(false),
    };
    let mut deleted = 0_usize;
    let mut failed = 0_usize;
    let mut deferred = 0_usize;
    let mut errors: Vec<String> = Vec::new();

    for policy in &policies {
        match run_policy_with(engine, policy, &params, actor, client_ip, false).await {
            Ok(report) => {
                deleted += report.deleted.len();
                failed += report.failed.len();
                deferred += report.deferred;
            }
            Err(error) => errors.push(format!(
                "{}/{}: {error}",
                policy.filesystem, policy.subvolume
            )),
        }
    }

    if !errors.is_empty() {
        return Err(format!(
            "retention applied to {} of {} policies on {filesystem}; errors: {}",
            policies.len() - errors.len(),
            policies.len(),
            errors.join("; ")
        ));
    }
    Ok(format!(
        "applied {} policies on {filesystem}: deleted {deleted}, failed {failed}, deferred {deferred}",
        policies.len()
    ))
}

// ── Service: state and persistence ─────────────────────────────────

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PolicyFile {
    #[serde(default)]
    pub policies: Vec<SnapshotPolicy>,
}

struct Inner {
    loaded: bool,
    file: PolicyFile,
}

/// The policy singleton. Constructed without I/O; the state file is read on first
/// use, which is what makes a corrupt file a lazy, logged recovery instead of a
/// boot failure.
pub(crate) struct SnapshotPolicyService {
    path: PathBuf,
    inner: tokio::sync::Mutex<Inner>,
}

static SERVICE: std::sync::OnceLock<SnapshotPolicyService> = std::sync::OnceLock::new();

pub(crate) fn service() -> &'static SnapshotPolicyService {
    SERVICE.get_or_init(|| SnapshotPolicyService::new(STATE_PATH))
}

impl SnapshotPolicyService {
    pub(crate) fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            inner: tokio::sync::Mutex::new(Inner {
                loaded: false,
                file: PolicyFile::default(),
            }),
        }
    }

    async fn locked(&self) -> tokio::sync::MutexGuard<'_, Inner> {
        let mut inner = self.inner.lock().await;
        if !inner.loaded {
            inner.file = atnas_common::load_singleton_or_recover(&self.path).await;
            inner.loaded = true;
        }
        inner
    }

    /// Every policy, optionally narrowed by filesystem and subvolume.
    pub(crate) async fn filtered(
        &self,
        filesystem: Option<&str>,
        subvolume: Option<&str>,
    ) -> Vec<SnapshotPolicy> {
        let inner = self.locked().await;
        let mut out: Vec<SnapshotPolicy> = inner
            .file
            .policies
            .iter()
            .filter(|policy| filesystem.is_none_or(|name| policy.filesystem == name))
            .filter(|policy| subvolume.is_none_or(|name| policy.subvolume == name))
            .cloned()
            .collect();
        out.sort_by(|left, right| {
            left.filesystem
                .cmp(&right.filesystem)
                .then_with(|| left.subvolume.cmp(&right.subvolume))
        });
        out
    }

    pub(crate) async fn get(&self, filesystem: &str, subvolume: &str) -> Option<SnapshotPolicy> {
        self.locked()
            .await
            .file
            .policies
            .iter()
            .find(|policy| policy_matches(policy, filesystem, subvolume))
            .cloned()
    }

    /// Set or replace the policy for one subvolume.
    pub(crate) async fn set(&self, params: &SetPolicyParams) -> Result<SnapshotPolicy, String> {
        let mut inner = self.locked().await;
        let filesystem = params.filesystem.trim();
        let subvolume = params.subvolume.trim();
        let current = inner
            .file
            .policies
            .iter()
            .find(|policy| policy_matches(policy, filesystem, subvolume))
            .cloned();
        let policy = prepare_policy(current.as_ref(), params, Utc::now())?;

        let mut next = inner.file.clone();
        match next
            .policies
            .iter()
            .position(|existing| policy_matches(existing, &policy.filesystem, &policy.subvolume))
        {
            Some(index) => next.policies[index] = policy.clone(),
            None => {
                if next.policies.len() >= MAX_POLICIES {
                    return Err(format!(
                        "cannot store more than {MAX_POLICIES} snapshot retention policies; delete one first"
                    ));
                }
                next.policies.push(policy.clone());
            }
        }
        save_file(&self.path, &next).await?;
        inner.file = next;
        Ok(policy)
    }

    pub(crate) async fn delete(&self, filesystem: &str, subvolume: &str) -> Result<(), String> {
        let mut inner = self.locked().await;
        let position = inner
            .file
            .policies
            .iter()
            .position(|policy| policy_matches(policy, filesystem, subvolume))
            .ok_or_else(|| format!("no snapshot retention policy for {filesystem}/{subvolume}"))?;
        let mut next = inner.file.clone();
        next.policies.remove(position);
        save_file(&self.path, &next).await?;
        inner.file = next;
        Ok(())
    }

    /// Record that a non-dry-run apply ran. Best-effort by design: if the state
    /// file cannot be written, the deletions already happened and their audit
    /// lines are already on disk, so failing the RPC here would be misleading.
    async fn record_apply(&self, filesystem: &str, subvolume: &str, at: i64, detail: &str) {
        let mut inner = self.locked().await;
        let Some(policy) = inner
            .file
            .policies
            .iter_mut()
            .find(|policy| policy_matches(policy, filesystem, subvolume))
        else {
            return;
        };
        policy.last_apply = Some(at);
        policy.last_apply_detail = Some(detail.to_string());
        if let Err(error) = save_file(&self.path, &inner.file).await {
            tracing::warn!(
                "snapshot_policy: could not persist last_apply for {filesystem}/{subvolume}: {error}"
            );
        }
    }
}

async fn save_file(path: &Path, file: &PolicyFile) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;

    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|error| format!("create {}: {error}", parent.display()))?;
    }
    let json = serde_json::to_vec_pretty(file)
        .map_err(|error| format!("serialise snapshot policies: {error}"))?;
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

// ── Authorization ──────────────────────────────────────────────────

/// Owner-scoped sessions are refused outright.
///
/// Ownership is attached to subvolumes, while this API can delete snapshots of
/// any subvolume of a filesystem and reports plans across them; proving that a
/// `(filesystem, subvolume)` pair belongs to one owner is not something this
/// surface can do. `router::snapshot_files` refuses owner-scoped sessions for the
/// same reason.
fn owner_scope_error(session: &Session) -> Option<&'static str> {
    session.owner.as_deref().map(
        |_| "access denied: owner-scoped credentials cannot manage snapshot retention policies",
    )
}

/// A filesystem-scoped session may only read or change its own filesystem.
fn filesystem_scope_error(session: &Session, filesystem: &str) -> Option<&'static str> {
    match session.filesystem.as_deref() {
        Some(scoped) if scoped != filesystem => Some("access denied"),
        _ => None,
    }
}

fn scope_error(req: &Request, session: &Session, filesystem: &str) -> Option<Response> {
    owner_scope_error(session)
        .or_else(|| filesystem_scope_error(session, filesystem))
        .map(|message| err(req, message))
}

// ── RPC surface ────────────────────────────────────────────────────

pub(super) async fn try_route(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Option<Response> {
    let client_ip = session.client_ip.as_deref().unwrap_or("unknown");
    Some(match req.method.as_str() {
        // Two spellings of the same read: `list` is everything visible, `get`
        // narrows by filesystem and/or subvolume. Both return a list so the UI has
        // one loader and one result type.
        "snapshot_policy.list" => match owner_scope_error(session) {
            Some(message) => err(req, message),
            None => ok(
                req,
                service()
                    .filtered(session.filesystem.as_deref(), None)
                    .await,
            ),
        },
        "snapshot_policy.get" => match parse_params::<GetPolicyParams>(req) {
            Ok(params) => {
                let requested = params.filesystem.as_deref().map(str::trim);
                if let Some(message) = owner_scope_error(session) {
                    return Some(err(req, message));
                }
                if let (Some(scoped), Some(wanted)) = (session.filesystem.as_deref(), requested)
                    && scoped != wanted
                {
                    return Some(err(req, "access denied"));
                }
                let filesystem = requested.or(session.filesystem.as_deref());
                let subvolume = params.subvolume.as_deref().map(str::trim);
                ok(req, service().filtered(filesystem, subvolume).await)
            }
            Err(error) => invalid(req, error),
        },
        "snapshot_policy.set" => match parse_params::<SetPolicyParams>(req) {
            Ok(params) => match scope_error(req, session, params.filesystem.trim()) {
                Some(response) => response,
                None => match service().set(&params).await {
                    Ok(policy) => {
                        let _ = state.events.send("snapshot".to_string());
                        ok(req, policy)
                    }
                    Err(error) => invalid(req, error),
                },
            },
            Err(error) => invalid(req, error),
        },
        "snapshot_policy.delete" => match parse_params::<PolicyKeyParams>(req) {
            Ok(params) => match scope_error(req, session, params.filesystem.trim()) {
                Some(response) => response,
                None => match service()
                    .delete(params.filesystem.trim(), params.subvolume.trim())
                    .await
                {
                    Ok(()) => {
                        let _ = state.events.send("snapshot".to_string());
                        ok(req, "ok")
                    }
                    Err(error) => err(req, error),
                },
            },
            Err(error) => invalid(req, error),
        },
        // The explainability half of the feature: this arm has no delete call at
        // all, so no input can make it remove a snapshot.
        "snapshot_policy.preview" => match parse_params::<PolicyKeyParams>(req) {
            Ok(params) => match scope_error(req, session, params.filesystem.trim()) {
                Some(response) => response,
                None => {
                    let filesystem = params.filesystem.trim().to_string();
                    let subvolume = params.subvolume.trim().to_string();
                    match service().get(&filesystem, &subvolume).await {
                        None => err(
                            req,
                            format!("no snapshot retention policy for {filesystem}/{subvolume}"),
                        ),
                        Some(policy) => match state.snapshots.list(&filesystem, None).await {
                            Ok(snapshots) => {
                                let now = Utc::now().timestamp();
                                let locked = super::snapshot_lock::service()
                                    .active_for_subvolume(&filesystem, &subvolume, now)
                                    .await;
                                ok(
                                    req,
                                    apply_locks(plan_retention(&snapshots, &policy), &locked, now),
                                )
                            }
                            Err(error) => err(req, error.to_string()),
                        },
                    }
                }
            },
            Err(error) => invalid(req, error),
        },
        "snapshot_policy.apply" => match parse_params::<ApplyParams>(req) {
            Ok(params) => match scope_error(req, session, params.filesystem.trim()) {
                Some(response) => response,
                None => {
                    let filesystem = params.filesystem.trim().to_string();
                    let subvolume = params.subvolume.trim().to_string();
                    match service().get(&filesystem, &subvolume).await {
                        None => err(
                            req,
                            format!("no snapshot retention policy for {filesystem}/{subvolume}"),
                        ),
                        Some(policy) => match run_policy_with(
                            &state.snapshots,
                            &policy,
                            &params,
                            &session.username,
                            client_ip,
                            session.role == Role::Admin,
                        )
                        .await
                        {
                            Ok(report) => {
                                if !report.dry_run {
                                    let _ = state.events.send("snapshot".to_string());
                                }
                                ok(req, report)
                            }
                            Err(error) => err(req, error),
                        },
                    }
                }
            },
            Err(error) => invalid(req, error),
        },
        _ => return None,
    })
}

// ── Tests ─────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use atnas_storage::subvolume::Snapshot;

    // ── helpers ──────────────────────────────────────────────────

    fn snapshot(name: &str, created_at: Option<i64>) -> Snapshot {
        Snapshot {
            name: name.to_string(),
            subvolume: "data".to_string(),
            filesystem: "tank".to_string(),
            path: format!("/fs/tank/data@{name}"),
            read_only: true,
            parent: Some("data".to_string()),
            block_device: None,
            created_at,
        }
    }

    /// `2026-01-01 03:00 UTC` plus `day` days, as Unix seconds.
    fn epoch(day: u32) -> i64 {
        Utc.with_ymd_and_hms(2026, 1, 1, 3, 0, 0)
            .single()
            .expect("valid timestamp")
            .timestamp()
            + i64::from(day) * 86_400
    }

    /// `count` consecutive daily snapshots from 2026-01-01, named the way
    /// `router::scheduler::snapshot_name` names them.
    fn daily(count: u32) -> Vec<Snapshot> {
        (0..count)
            .map(|day| {
                let instant = Utc
                    .timestamp_opt(epoch(day), 0)
                    .single()
                    .expect("valid timestamp");
                snapshot(
                    &format!("daily-{}", instant.format("%Y%m%d-%H%M%S")),
                    Some(epoch(day)),
                )
            })
            .collect()
    }

    /// 100 consecutive daily snapshots, 2026-01-01 .. 2026-04-10.
    fn hundred_daily() -> Vec<Snapshot> {
        daily(100)
    }

    fn policy(
        keep_last: u32,
        daily: Option<u32>,
        weekly: Option<u32>,
        monthly: Option<u32>,
    ) -> SnapshotPolicy {
        SnapshotPolicy {
            filesystem: "tank".to_string(),
            subvolume: "data".to_string(),
            keep_last,
            keep_daily: daily,
            keep_weekly: weekly,
            keep_monthly: monthly,
            enabled: true,
            created_at: 0,
            updated_at: 0,
            last_apply: None,
            last_apply_detail: None,
        }
    }

    fn kept_names(plan: &RetentionPlan) -> Vec<&str> {
        plan.kept.iter().map(|entry| entry.name.as_str()).collect()
    }

    fn deleted_names(plan: &RetentionPlan) -> Vec<&str> {
        plan.delete
            .iter()
            .map(|entry| entry.name.as_str())
            .collect()
    }

    fn apply_params(dry_run: Option<bool>) -> ApplyParams {
        ApplyParams {
            filesystem: "tank".to_string(),
            subvolume: "data".to_string(),
            dry_run,
        }
    }

    /// No locks, for the tests that are about retention and not about locks.
    fn no_locks() -> std::collections::BTreeMap<String, i64> {
        std::collections::BTreeMap::new()
    }

    // ── the rule: keep_last ──────────────────────────────────────

    #[test]
    fn keep_last_keeps_exactly_the_newest_n() {
        let snapshots: Vec<Snapshot> = (0..5)
            .map(|index| snapshot(&format!("snap-{index}"), Some(1_000 + index)))
            .collect();
        let plan = plan_retention(&snapshots, &policy(3, None, None, None));
        assert_eq!(
            kept_names(&plan),
            vec!["snap-4", "snap-3", "snap-2"],
            "keep_last keeps the newest N, newest first"
        );
        assert_eq!(deleted_names(&plan), vec!["snap-0", "snap-1"]);
        assert_eq!(plan.protected_newest.as_deref(), Some("snap-4"));
        // The newest is kept for two independent reasons.
        assert_eq!(plan.kept[0].reasons, vec![REASON_NEWEST, REASON_KEEP_LAST]);
        // The oldest candidates carry the deletion reason.
        assert_eq!(plan.delete[0].reasons, vec![REASON_OUTSIDE]);
    }

    #[test]
    fn keep_last_larger_than_the_snapshot_count_keeps_everything() {
        let snapshots: Vec<Snapshot> = (0..3)
            .map(|index| snapshot(&format!("snap-{index}"), Some(1_000 + index)))
            .collect();
        let plan = plan_retention(&snapshots, &policy(50, None, None, None));
        assert_eq!(plan.kept.len(), 3);
        assert!(plan.delete.is_empty());
    }

    #[test]
    fn keep_last_zero_still_protects_the_newest_snapshot() {
        // `keep_last: 0` with only a monthly bucket: the newest snapshot is kept
        // by the invariant, and the bucket happens to select it too.
        let snapshots: Vec<Snapshot> = (0..4)
            .map(|index| snapshot(&format!("snap-{index}"), Some(1_000 + index)))
            .collect();
        let plan = plan_retention(&snapshots, &policy(0, None, None, Some(1)));
        assert_eq!(kept_names(&plan), vec!["snap-3"]);
        assert_eq!(
            plan.kept[0].reasons,
            vec![REASON_NEWEST, REASON_KEEP_MONTHLY]
        );
        assert_eq!(plan.delete.len(), 3);
        assert!(!deleted_names(&plan).contains(&"snap-3"));
    }

    // ── the rule: GFS thinning over 100 daily snapshots ─────────

    #[test]
    fn a_hundred_daily_snapshots_thin_to_the_documented_windows() {
        // 2026-01-01 .. 2026-04-10, one snapshot per day at 03:00 UTC.
        // keep_last = 7  -> 2026-04-04 .. 2026-04-10.
        // keep_daily = 7 -> the same seven days (one snapshot each), so the union
        //                   adds nothing.
        // keep_weekly = 4 -> the newest snapshot of the 4 most recent ISO weeks:
        //                   W15 -> Apr 10 (already kept), W14 -> Apr 5 (already
        //                   kept), W13 -> Mar 29, W12 -> Mar 22.
        // keep_monthly = 6 -> only four months exist (Jan, Feb, Mar, Apr), so the
        //                   newest of each: Apr 10 (kept), Mar 31, Feb 28, Jan 31.
        let snapshots = hundred_daily();
        let plan = plan_retention(&snapshots, &policy(7, Some(7), Some(4), Some(6)));

        assert_eq!(plan.total_snapshots, 100);
        assert_eq!(plan.considered, 100);
        assert!(plan.unmanaged.is_empty());
        assert_eq!(
            kept_names(&plan),
            vec![
                "daily-20260410-030000",
                "daily-20260409-030000",
                "daily-20260408-030000",
                "daily-20260407-030000",
                "daily-20260406-030000",
                "daily-20260405-030000",
                "daily-20260404-030000",
                "daily-20260331-030000",
                "daily-20260329-030000",
                "daily-20260322-030000",
                "daily-20260228-030000",
                "daily-20260131-030000",
            ]
        );
        assert_eq!(plan.delete.len(), 88);
        // `delete` is oldest first, so a capped run thins the far past first.
        assert_eq!(plan.delete[0].name, "daily-20260101-030000");
        assert_eq!(plan.delete[87].name, "daily-20260403-030000");
        // Kept + deleted always accounts for everything considered.
        assert_eq!(plan.kept.len() + plan.delete.len(), plan.considered);
    }

    #[test]
    fn buckets_over_a_gap_use_the_periods_that_have_snapshots() {
        // Three snapshots: Jan 1, Mar 1 and Jun 1 2026. "keep the last 2 days that
        // have snapshots" keeps two of them; it does not consult the wall clock and
        // conclude that only June is recent.
        let snapshots = vec![
            snapshot("a", Some(epoch(0))),
            snapshot("b", Some(epoch(59))),
            snapshot("c", Some(epoch(151))),
        ];
        let plan = plan_retention(&snapshots, &policy(1, Some(2), None, None));
        assert_eq!(kept_names(&plan), vec!["c", "b"]);
        assert_eq!(deleted_names(&plan), vec!["a"]);
    }

    // ── the invariant: the newest snapshot is never deleted ─────

    #[test]
    fn the_newest_snapshot_is_never_a_deletion_candidate() {
        let snapshots = hundred_daily();
        // Every combination a UI could submit, including the aggressive ones.
        for (keep_last, daily, weekly, monthly) in [
            (0, Some(1), None, None),
            (1, None, None, None),
            (0, None, None, Some(1)),
            (7, Some(1), Some(1), Some(1)),
            (100, None, None, None),
        ] {
            let plan = plan_retention(&snapshots, &policy(keep_last, daily, weekly, monthly));
            let newest = snapshots.last().expect("snapshots").name.clone();
            assert_eq!(
                plan.protected_newest.as_deref(),
                Some(newest.as_str()),
                "policy {keep_last}/{daily:?}/{weekly:?}/{monthly:?}"
            );
            assert!(
                !plan.delete.iter().any(|entry| entry.name == newest),
                "the newest snapshot was a deletion candidate for {keep_last}/{daily:?}/{weekly:?}/{monthly:?}"
            );
            assert_eq!(
                plan.kept.first().map(|entry| entry.name.as_str()),
                Some(newest.as_str()),
                "the newest snapshot must be the first kept entry"
            );
        }
    }

    #[tokio::test]
    async fn the_executor_refuses_to_delete_the_newest_even_if_a_plan_lists_it() {
        // Defence in depth: build a plan by hand with the protected snapshot in
        // `delete`, which `plan_retention` never does, and prove the executor still
        // refuses. A future planner bug must not be able to delete it.
        let entry = |name: &str| PlanEntry {
            name: name.to_string(),
            created_at: 1,
            timestamp_source: TimestampSource::Inventory,
            reasons: vec![REASON_OUTSIDE.to_string()],
        };
        let plan = RetentionPlan {
            filesystem: "tank".to_string(),
            subvolume: "data".to_string(),
            enabled: true,
            keep_last: 1,
            keep_daily: None,
            keep_weekly: None,
            keep_monthly: None,
            total_snapshots: 2,
            considered: 2,
            kept: Vec::new(),
            delete: vec![entry("newest"), entry("older")],
            unmanaged: Vec::new(),
            protected_newest: Some("newest".to_string()),
        };
        let mut asked: Vec<String> = Vec::new();
        let (deleted, failed, deferred) =
            delete_candidates(&plan, MAX_DELETIONS_PER_RUN, |name: &str| {
                asked.push(name.to_string());
                async { Ok::<(), String>(()) }
            })
            .await;
        assert_eq!(asked, vec!["older".to_string()]);
        assert_eq!(deleted.len(), 1);
        assert!(failed.is_empty());
        assert_eq!(deferred, 0);
    }

    // ── unmanaged names ────────────────────────────────────────

    #[test]
    fn unparseable_names_are_never_deleted() {
        // No `created_at`, no timestamp-shaped name: the policy cannot date them
        // and must not guess.
        let snapshots = vec![
            snapshot("before-upgrade", None),
            snapshot("nightly-manual", None),
            snapshot(".before", None),
            snapshot("daily-20260101-030000", Some(epoch(0))),
            snapshot("daily-20260102-030000", Some(epoch(1))),
        ];
        let plan = plan_retention(&snapshots, &policy(1, None, None, None));
        assert_eq!(plan.total_snapshots, 5);
        assert_eq!(plan.considered, 2);
        assert_eq!(
            plan.unmanaged,
            vec![".before", "before-upgrade", "nightly-manual"],
            "unmanaged names are reported, sorted, and never judged"
        );
        assert_eq!(kept_names(&plan), vec!["daily-20260102-030000"]);
        assert_eq!(deleted_names(&plan), vec!["daily-20260101-030000"]);
        for name in &plan.unmanaged {
            assert!(!plan.delete.iter().any(|entry| &entry.name == name));
        }
    }

    #[test]
    fn a_timestamp_falls_back_to_the_name_suffix_only_when_the_inventory_has_none() {
        let snapshots = vec![
            // Inventory time wins even though the name says January.
            snapshot("nightly-20260101-000000", Some(epoch(10))),
            // No inventory time: the trailing suffix is used.
            snapshot("nightly-20260102-030000", None),
        ];
        let plan = plan_retention(&snapshots, &policy(1, None, None, None));
        assert_eq!(plan.kept.len(), 1);
        assert_eq!(
            plan.kept[0].timestamp_source,
            TimestampSource::Inventory,
            "the inventory is the authority"
        );
        assert_eq!(plan.delete.len(), 1);
        assert_eq!(plan.delete[0].timestamp_source, TimestampSource::Name);
        assert_eq!(plan.delete[0].created_at, epoch(1));
    }

    #[test]
    fn name_timestamp_parsing_is_strict_about_shape() {
        // Accepted: the scheduler's own suffix, at the start or after a separator.
        for name in [
            "20260101-030000",
            "nightly-20260101-030000",
            "snap_20260101-030000",
            "a.b-20260101-030000",
        ] {
            assert!(
                parse_name_timestamp(name).is_some(),
                "expected {name:?} to parse"
            );
        }
        assert_eq!(
            parse_name_timestamp("nightly-20260101-030000"),
            NaiveDate::from_ymd_opt(2026, 1, 1).and_then(|date| date.and_hms_opt(3, 0, 0))
        );
        // Refused: wrong shape, impossible dates, digits glued to text, short
        // names, and the empty string.
        for name in [
            "",
            "daily",
            "daily-2026-01-01",
            "daily-2026010-030000",
            "daily-20260101-03000",
            "daily-20260101-0300000",
            "daily-20261301-030000",
            "daily-20260132-030000",
            "before-20260101-030000x",
            "x20260101-030000",
            "data-2",
        ] {
            assert!(
                parse_name_timestamp(name).is_none(),
                "expected {name:?} to be treated as unparseable"
            );
        }
    }

    // ── determinism and ties ───────────────────────────────────

    #[test]
    fn ties_are_resolved_deterministically_and_independently_of_input_order() {
        // Two snapshots share a `created_at` second; the name breaks the tie, so
        // "newest" is total. Neither the input order nor a repeat run may change
        // the answer.
        let shared = epoch(5);
        let snapshots = vec![
            snapshot("b-second", Some(shared)),
            snapshot("a-second", Some(shared)),
            snapshot("c-third", Some(epoch(6))),
        ];
        let rule = policy(1, None, None, None);
        let plan = plan_retention(&snapshots, &rule);

        let mut reversed = snapshots.clone();
        reversed.reverse();
        let shuffled = plan_retention(&reversed, &rule);
        assert_eq!(plan, shuffled, "a plan must not depend on input order");
        assert_eq!(plan, plan_retention(&snapshots, &rule));

        // `c-third` is the newest; of the tied pair the lexicographically greater
        // name is the newer one, so `a-second` is deleted.
        assert_eq!(plan.protected_newest.as_deref(), Some("c-third"));
        assert_eq!(deleted_names(&plan), vec!["a-second", "b-second"]);
    }

    // ── other subvolumes are untouched ─────────────────────────

    #[test]
    fn a_policy_only_judges_its_own_filesystem_and_subvolume() {
        let mut other_subvolume = snapshot("elsewhere-20260101-030000", Some(epoch(0)));
        other_subvolume.subvolume = "photos".to_string();
        let mut other_filesystem = snapshot("elsewhere2-20260101-030000", Some(epoch(0)));
        other_filesystem.filesystem = "other".to_string();
        let snapshots = vec![
            other_subvolume,
            other_filesystem,
            snapshot("mine-20260102-030000", Some(epoch(1))),
        ];
        let plan = plan_retention(&snapshots, &policy(1, None, None, None));
        assert_eq!(plan.total_snapshots, 1);
        assert_eq!(kept_names(&plan), vec!["mine-20260102-030000"]);
        assert!(plan.delete.is_empty());
    }

    // ── preview and apply agree ────────────────────────────────

    #[tokio::test]
    async fn preview_and_apply_compute_the_exact_same_set() {
        // Below the per-run cap, so one `apply` really can execute the whole
        // plan and "the same set" is checkable end to end.
        let snapshots = daily(40);
        let rule = policy(7, Some(7), Some(4), Some(6));
        let preview = plan_retention(&snapshots, &rule);
        assert!(preview.delete.len() < MAX_DELETIONS_PER_RUN);

        let mut asked: Vec<String> = Vec::new();
        let report = apply_with(
            &snapshots,
            &rule,
            &apply_params(Some(false)),
            &no_locks(),
            |name: &str| {
                asked.push(name.to_string());
                async { Ok::<(), String>(()) }
            },
        )
        .await
        .expect("apply");

        assert!(!report.dry_run);
        assert_eq!(report.plan, preview, "apply must use the previewed plan");
        assert_eq!(
            report.plan.delete_names(),
            preview.delete_names(),
            "the same set, in the same order"
        );
        assert_eq!(
            asked,
            preview.delete_names(),
            "apply asks to delete exactly the planned snapshots"
        );
        assert_eq!(report.deleted.len(), preview.delete.len());
        assert_eq!(report.deferred, 0);
    }

    #[tokio::test]
    async fn apply_over_the_cap_executes_exactly_the_planned_prefix() {
        // The 100-snapshot plan wants 88 deletions, more than one run may do.
        // One apply must execute precisely the oldest 64 of the plan (the plan
        // order, nothing invented) and report the remainder as deferred.
        let snapshots = hundred_daily();
        let rule = policy(7, Some(7), Some(4), Some(6));
        let preview = plan_retention(&snapshots, &rule);
        assert_eq!(preview.delete.len(), 88);

        let mut asked: Vec<String> = Vec::new();
        let report = apply_with(
            &snapshots,
            &rule,
            &apply_params(Some(false)),
            &no_locks(),
            |name: &str| {
                asked.push(name.to_string());
                async { Ok::<(), String>(()) }
            },
        )
        .await
        .expect("apply");

        assert_eq!(report.plan, preview);
        assert_eq!(
            asked,
            preview.delete_names()[..MAX_DELETIONS_PER_RUN].to_vec(),
            "the capped run deletes the oldest planned candidates, in plan order"
        );
        assert_eq!(report.deleted.len(), MAX_DELETIONS_PER_RUN);
        assert_eq!(report.deferred, 88 - MAX_DELETIONS_PER_RUN);
    }

    // ── the accidental-call guard ──────────────────────────────

    #[test]
    fn apply_requires_an_explicit_false_and_defaults_to_a_dry_run() {
        // The guard itself, without an engine: only `Some(false)` authorises a
        // deletion, so an absent field, `true`, or a typo all do the safe thing.
        assert!(!apply_params(None).wants_deletion());
        assert!(!apply_params(Some(true)).wants_deletion());
        assert!(apply_params(Some(false)).wants_deletion());

        // And the wire shape: an `apply` call that omits `dry_run` parses to
        // `None`, not to `false`.
        let parsed: ApplyParams =
            serde_json::from_value(serde_json::json!({"filesystem": "tank", "subvolume": "data"}))
                .expect("parse");
        assert_eq!(parsed.dry_run, None);
        assert!(!parsed.wants_deletion());
        let parsed: ApplyParams = serde_json::from_value(serde_json::json!({
            "filesystem": "tank", "subvolume": "data", "dry_run": true
        }))
        .expect("parse");
        assert!(!parsed.wants_deletion());
        let parsed: ApplyParams = serde_json::from_value(serde_json::json!({
            "filesystem": "tank", "subvolume": "data", "dry_run": false
        }))
        .expect("parse");
        assert!(parsed.wants_deletion());
    }

    #[tokio::test]
    async fn apply_with_default_params_deletes_nothing() {
        let snapshots = hundred_daily();
        let rule = policy(1, None, None, None);
        let mut asked: Vec<String> = Vec::new();
        // Default params: `dry_run` absent. The closure must never be called.
        let report = apply_with(
            &snapshots,
            &rule,
            &apply_params(None),
            &no_locks(),
            |name: &str| {
                asked.push(name.to_string());
                async { Ok::<(), String>(()) }
            },
        )
        .await
        .expect("dry run");
        assert!(report.dry_run);
        assert!(
            asked.is_empty(),
            "nothing may be deleted without dry_run: false"
        );
        assert!(report.deleted.is_empty());
        assert_eq!(report.deferred, 0);
        // The plan is still reported, so the caller sees what it *would* do.
        assert_eq!(report.plan.delete.len(), 99);
        assert_eq!(report.plan.kept.len(), 1);
    }

    #[tokio::test]
    async fn a_paused_policy_previews_but_refuses_to_apply() {
        let snapshots = hundred_daily();
        let mut rule = policy(1, None, None, None);
        rule.enabled = false;
        let preview = plan_retention(&snapshots, &rule);
        assert!(!preview.enabled);
        assert_eq!(preview.delete.len(), 99);

        let mut asked: Vec<String> = Vec::new();
        let error = apply_with(
            &snapshots,
            &rule,
            &apply_params(Some(false)),
            &no_locks(),
            |name: &str| {
                asked.push(name.to_string());
                async { Ok::<(), String>(()) }
            },
        )
        .await
        .expect_err("a paused policy must not apply");
        assert!(error.contains("paused"), "{error:?}");
        assert!(asked.is_empty());
    }

    // ── failure handling and the per-run cap ───────────────────

    #[tokio::test]
    async fn a_failed_deletion_is_reported_and_the_run_continues() {
        let snapshots: Vec<Snapshot> = (0..5)
            .map(|index| snapshot(&format!("snap-{index}"), Some(1_000 + index)))
            .collect();
        let mut asked: Vec<String> = Vec::new();
        let report = apply_with(
            &snapshots,
            &policy(1, None, None, None),
            &apply_params(Some(false)),
            &no_locks(),
            |name: &str| {
                asked.push(name.to_string());
                let failing = name == "snap-1";
                async move {
                    if failing {
                        Err("bcachefs: snapshot is busy".to_string())
                    } else {
                        Ok(())
                    }
                }
            },
        )
        .await
        .expect("apply");

        assert_eq!(report.deleted.len(), 3);
        assert_eq!(report.failed.len(), 1);
        assert_eq!(report.failed[0].name, "snap-1");
        assert!(report.failed[0].error.contains("busy"));
        assert_eq!(asked.len(), 4, "every candidate was attempted");
        assert!(report.summary().contains("failed 1"));
    }

    #[tokio::test]
    async fn deletions_are_capped_per_run_and_the_rest_is_deferred() {
        let total = MAX_DELETIONS_PER_RUN + 10;
        let snapshots: Vec<Snapshot> = (0..total)
            .map(|index| snapshot(&format!("snap-{index:04}"), Some(1_000 + index as i64)))
            .collect();
        let rule = policy(1, None, None, None);
        let plan = plan_retention(&snapshots, &rule);
        assert_eq!(plan.delete.len(), total - 1);

        let mut asked: Vec<String> = Vec::new();
        let report = apply_with(
            &snapshots,
            &rule,
            &apply_params(Some(false)),
            &no_locks(),
            |name: &str| {
                asked.push(name.to_string());
                async { Ok::<(), String>(()) }
            },
        )
        .await
        .expect("apply");

        assert_eq!(report.deleted.len(), MAX_DELETIONS_PER_RUN);
        assert_eq!(report.deferred, total - 1 - MAX_DELETIONS_PER_RUN);
        assert_eq!(asked.len(), MAX_DELETIONS_PER_RUN);
        // Oldest first: the cap thins the far past and leaves the backlog next to
        // the retention window.
        assert_eq!(asked[0], "snap-0000");
        let expected_last = format!("snap-{:04}", MAX_DELETIONS_PER_RUN - 1);
        assert_eq!(
            report.deleted.last().map(|entry| entry.name.as_str()),
            Some(expected_last.as_str())
        );
    }

    // ── validation ─────────────────────────────────────────────

    #[test]
    fn policy_preparation_validates_every_field() {
        let now = Utc.with_ymd_and_hms(2026, 5, 1, 12, 0, 0).single().unwrap();
        let base = |keep_last: u32| SetPolicyParams {
            filesystem: "tank".to_string(),
            subvolume: "data".to_string(),
            keep_last,
            keep_daily: None,
            keep_weekly: None,
            keep_monthly: None,
            enabled: true,
        };

        let prepared = prepare_policy(None, &base(7), now).expect("valid");
        assert_eq!(prepared.keep_last, 7);
        assert!(prepared.enabled);
        assert_eq!(prepared.created_at, now.timestamp());
        assert_eq!(prepared.updated_at, now.timestamp());

        // Trimming: the stored policy carries the trimmed name.
        let mut params = base(7);
        params.filesystem = "  tank  ".to_string();
        params.subvolume = "  data  ".to_string();
        assert_eq!(
            prepare_policy(None, &params, now).unwrap().filesystem,
            "tank"
        );

        // A rule that keeps nothing is refused: "keep only the latest" is
        // keep_last: 1, not an empty form.
        assert!(prepare_policy(None, &base(0), now).is_err());
        // ... but any live bucket satisfies it.
        let mut params = base(0);
        params.keep_monthly = Some(6);
        assert!(prepare_policy(None, &params, now).is_ok());

        // Zero buckets normalise to "disabled".
        let mut params = base(3);
        params.keep_daily = Some(0);
        params.keep_weekly = Some(4);
        let prepared = prepare_policy(None, &params, now).unwrap();
        assert_eq!(prepared.keep_daily, None);
        assert_eq!(prepared.keep_weekly, Some(4));

        // Bounds.
        let mut params = base(MAX_KEEP_LAST);
        assert!(prepare_policy(None, &params, now).is_ok());
        params.keep_last = MAX_KEEP_LAST + 1;
        assert!(prepare_policy(None, &params, now).is_err());
        let mut params = base(1);
        params.keep_daily = Some(MAX_PERIODS + 1);
        assert!(prepare_policy(None, &params, now).is_err());

        // Hostile names never reach the state file (or an audit line).
        let long = "x".repeat(300);
        for (filesystem, subvolume) in [
            ("", "data"),
            ("   ", "data"),
            ("tank/../etc", "data"),
            ("tank", ""),
            ("tank", "../data"),
            ("tank", "data@snap"),
            ("tank", "a//b"),
            ("tank", "with\nnewline"),
            ("tank", long.as_str()),
        ] {
            let mut params = base(1);
            params.filesystem = filesystem.to_string();
            params.subvolume = subvolume.to_string();
            assert!(
                prepare_policy(None, &params, now).is_err(),
                "accepted hostile key {filesystem:?}/{subvolume:?}"
            );
        }
    }

    #[test]
    fn replacing_a_policy_keeps_its_created_at() {
        let now = Utc.with_ymd_and_hms(2026, 5, 1, 12, 0, 0).single().unwrap();
        let mut existing = policy(7, Some(7), None, None);
        existing.created_at = 1_000;
        existing.last_apply = Some(2_000);
        existing.last_apply_detail = Some("deleted 3, failed 0, deferred 0".to_string());

        let params = SetPolicyParams {
            filesystem: "tank".to_string(),
            subvolume: "data".to_string(),
            keep_last: 14,
            keep_daily: Some(7),
            keep_weekly: Some(4),
            keep_monthly: Some(6),
            enabled: false,
        };
        let replaced = prepare_policy(Some(&existing), &params, now).unwrap();
        assert_eq!(replaced.created_at, 1_000, "creation time survives an edit");
        assert_eq!(replaced.updated_at, now.timestamp());
        assert_eq!(replaced.keep_last, 14);
        assert_eq!(replaced.keep_weekly, Some(4));
        assert!(!replaced.enabled);
        assert_eq!(
            replaced.last_apply,
            Some(2_000),
            "the last-apply stamp survives an edit"
        );
    }

    // ── persistence ────────────────────────────────────────────

    fn policy_params(keep_last: u32) -> SetPolicyParams {
        SetPolicyParams {
            filesystem: "tank".to_string(),
            subvolume: "data".to_string(),
            keep_last,
            keep_daily: Some(7),
            keep_weekly: Some(4),
            keep_monthly: Some(6),
            enabled: true,
        }
    }

    #[tokio::test]
    async fn policies_round_trip_across_a_restart() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("snapshot-policies.json");
        let service = SnapshotPolicyService::new(path.clone());
        assert!(service.filtered(None, None).await.is_empty());

        let stored = service.set(&policy_params(7)).await.expect("set");
        assert_eq!(service.get("tank", "data").await, Some(stored.clone()));
        // Replacing, not duplicating.
        let replaced = service.set(&policy_params(14)).await.expect("replace");
        assert_eq!(replaced.keep_last, 14);
        assert_eq!(service.filtered(None, None).await.len(), 1);

        // Same path, new instance: exactly what a process restart does.
        let reopened = SnapshotPolicyService::new(path.clone());
        let policies = reopened.filtered(None, None).await;
        assert_eq!(policies.len(), 1);
        assert_eq!(policies[0].keep_last, 14);
        assert_eq!(policies[0].keep_daily, Some(7));

        // Filters.
        assert_eq!(reopened.filtered(Some("tank"), None).await.len(), 1);
        assert!(reopened.filtered(Some("other"), None).await.is_empty());
        assert!(reopened.filtered(None, Some("photos")).await.is_empty());

        reopened.delete("tank", "data").await.expect("delete");
        assert!(
            SnapshotPolicyService::new(path)
                .filtered(None, None)
                .await
                .is_empty()
        );
        // Deleting a policy that is not there is an error, not a silent success.
        assert!(reopened.delete("tank", "data").await.is_err());
    }

    #[tokio::test]
    async fn a_corrupt_state_file_is_moved_aside_and_the_subsystem_starts_empty() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("snapshot-policies.json");
        tokio::fs::write(&path, b"this is not json").await.unwrap();

        let service = SnapshotPolicyService::new(path.clone());
        // Reading must succeed (empty), not panic or block boot.
        assert!(service.filtered(None, None).await.is_empty());
        assert!(!path.exists(), "the corrupt file must be moved away");

        let mut backups = Vec::new();
        let mut entries = tokio::fs::read_dir(dir.path()).await.unwrap();
        while let Ok(Some(entry)) = entries.next_entry().await {
            backups.push(entry.file_name().to_string_lossy().to_string());
        }
        let backup = backups
            .iter()
            .find(|name| name.starts_with("snapshot-policies.json.corrupt."))
            .expect("a corrupt backup file");
        let content = tokio::fs::read_to_string(dir.path().join(backup))
            .await
            .unwrap();
        assert_eq!(content, "this is not json", "the original bytes are kept");

        // The recovered subsystem is writable again.
        service
            .set(&policy_params(7))
            .await
            .expect("set after recovery");
        assert_eq!(service.filtered(None, None).await.len(), 1);
    }

    #[tokio::test]
    async fn the_last_apply_stamp_is_persisted() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("snapshot-policies.json");
        let service = SnapshotPolicyService::new(path.clone());
        service.set(&policy_params(7)).await.expect("set");
        service
            .record_apply("tank", "data", 4_242, "deleted 3, failed 0, deferred 0")
            .await;
        // An unknown key is a no-op, not a panic.
        service.record_apply("tank", "missing", 1, "x").await;

        let reopened = SnapshotPolicyService::new(path);
        let policy = reopened.get("tank", "data").await.expect("policy");
        assert_eq!(policy.last_apply, Some(4_242));
        assert_eq!(
            policy.last_apply_detail.as_deref(),
            Some("deleted 3, failed 0, deferred 0")
        );
    }

    #[tokio::test]
    async fn the_policy_cap_is_enforced() {
        // Seed the file directly rather than through 256 `set` calls: each set
        // fsyncs the whole document, and a 256-write storm in a unit test is
        // needless I/O pressure on the rest of the suite.
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("snapshot-policies.json");
        let now = Utc::now();
        let mut file = PolicyFile::default();
        for index in 0..MAX_POLICIES {
            let mut params = policy_params(1);
            params.subvolume = format!("data-{index}");
            file.policies
                .push(prepare_policy(None, &params, now).expect("valid policy"));
        }
        save_file(&path, &file).await.expect("seed");

        let service = SnapshotPolicyService::new(path.clone());
        assert_eq!(service.filtered(None, None).await.len(), MAX_POLICIES);
        let error = service.set(&policy_params(1)).await.unwrap_err();
        assert!(error.contains("more than"), "{error:?}");
        // Replacing an existing policy still works at the cap.
        let mut params = policy_params(2);
        params.subvolume = "data-0".to_string();
        service.set(&params).await.expect("replace at the cap");
    }

    // ── describe ───────────────────────────────────────────────

    #[test]
    fn describe_names_the_rule_a_deletion_came_from() {
        let rule = policy(7, Some(7), Some(4), None);
        assert_eq!(
            rule.describe(),
            "keep_last=7,keep_daily=7,keep_weekly=4,keep_monthly=off,enabled=true"
        );
        assert!(
            policy(1, None, None, None)
                .describe()
                .contains("keep_monthly=off")
        );
    }

    // ── locks ───────────────────────────────────────────────────

    #[test]
    fn a_locked_snapshot_is_kept_not_deleted() {
        // 10 daily snapshots, keep 3 → 7 candidates. Lock the oldest: it must
        // move to `kept` and drop out of the deletion list entirely.
        let snapshots = daily(10);
        let rule = policy(3, None, None, None);
        let plan = plan_retention(&snapshots, &rule);
        assert_eq!(plan.delete.len(), 7);
        let oldest = plan.delete[0].name.clone();
        let oldest_at = plan.delete[0].created_at;

        let mut locked = std::collections::BTreeMap::new();
        locked.insert(oldest.clone(), 9_999_999_999i64);
        let plan = apply_locks(plan, &locked, 1_000);

        assert_eq!(plan.delete.len(), 6);
        assert!(!plan.delete.iter().any(|entry| entry.name == oldest));
        let kept = plan
            .kept
            .iter()
            .find(|entry| entry.name == oldest)
            .expect("the locked snapshot is kept");
        assert_eq!(
            kept.reasons,
            vec![super::super::snapshot_lock::REASON_LOCKED.to_string()]
        );
        assert_eq!(kept.created_at, oldest_at);
    }

    #[test]
    fn an_expired_lock_protects_nothing() {
        let snapshots = daily(10);
        let rule = policy(3, None, None, None);
        let plan = plan_retention(&snapshots, &rule);
        let oldest = plan.delete[0].name.clone();

        let mut locked = std::collections::BTreeMap::new();
        locked.insert(oldest.clone(), 500i64); // expired relative to `now`
        let plan = apply_locks(plan, &locked, 1_000);

        assert_eq!(
            plan.delete.len(),
            7,
            "an expired lock is history, not a rule"
        );
        assert!(plan.delete.iter().any(|entry| entry.name == oldest));
    }

    #[test]
    fn keeping_locked_entries_keeps_newest_first_order() {
        let snapshots = daily(12);
        let rule = policy(2, None, None, None);
        let plan = plan_retention(&snapshots, &rule);
        // Lock three olds so the merged `kept` list has to be re-sorted.
        let mut locked = std::collections::BTreeMap::new();
        for entry in plan.delete.iter().take(3) {
            locked.insert(entry.name.clone(), 9_999_999_999i64);
        }
        let plan = apply_locks(plan, &locked, 1_000);
        assert!(plan.kept.len() >= 3);
        for pair in plan.kept.windows(2) {
            assert!(
                pair[0].created_at >= pair[1].created_at,
                "kept must stay newest-first: {} before {}",
                pair[0].name,
                pair[1].name
            );
        }
    }

    #[test]
    fn apply_locks_is_a_no_op_without_locks() {
        let snapshots = daily(10);
        let rule = policy(3, None, None, None);
        let plan = plan_retention(&snapshots, &rule);
        assert_eq!(apply_locks(plan.clone(), &no_locks(), 1_000), plan);
    }
}
