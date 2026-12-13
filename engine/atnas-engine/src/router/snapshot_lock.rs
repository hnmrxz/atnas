//! `snapshot.lock.*` — write-once (WORM) protection for individual snapshots.
//!
//! # Why this exists
//!
//! Retention deletes on a schedule, and any admin session can delete a snapshot
//! by hand. Both are correct features — and both are what ransomware, or a
//! stolen admin credential, uses to destroy the copies that would have allowed a
//! restore. A lock inverts the default for a chosen snapshot: **nothing deletes
//! it before an instant the operator picked**, not retention, not a hand-written
//! `snapshot.delete`. That turns "we have snapshots" into "we have snapshots
//! nobody can remove for the next N days", which is the only version that
//! survives a compromised credential.
//!
//! This is deliberately *not* an object-lock for backup targets (S3 Object Lock,
//! PBS, borg): those live on the target side and are tracked separately in
//! `atnas/FEATURE-PARITY.md`. This surface protects snapshots that already exist
//! on the appliance, which is the copy an attacker with the WebUI password would
//! otherwise delete first.
//!
//! # Semantics, stated once
//!
//! | action | rule |
//! |---|---|
//! | `snapshot.lock.set` | `until` must be in the future; a lock may be **extended**, never shortened |
//! | `snapshot.delete` | refuses an active lock and names the expiry and the reason |
//! | `snapshot_policy.preview` | locked snapshots are moved out of `delete` and reported as kept with reason `locked` |
//! | `snapshot_policy.apply` | same plan, so the executor cannot delete one even with `dry_run: false` |
//! | `snapshot.lock.release` | refuses while the lock is active; after expiry it is a cleanup call |
//!
//! The release rule is the whole point: a lock that the same credential can
//! remove is not a lock, it is a comment. Releasing early is therefore not
//! exposed at all — an operator who must remove a snapshot early deletes the
//! state file by hand on the appliance, which is an act with an audit trail
//! outside this process, not a one-click bypass inside it.
//!
//! # Storage
//!
//! One JSON document per appliance at `/var/lib/atnas/snapshot-locks.json`,
//! written atomically (temp file + rename) under one mutex, loaded lazily on
//! first use through [`atnas_common::load_singleton_or_recover`]. A corrupt file
//! is moved aside as `<name>.corrupt.<unix-ts>` and the subsystem starts empty —
//! a broken lock file must never block boot. Losing the file loses *protection*
//! (deletion becomes allowed again), never data.

use std::path::{Path, PathBuf};

use atnas_common::{Request, Response};
use chrono::{DateTime, TimeZone, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::*;
use crate::auth::Session;

// ── Constants ──────────────────────────────────────────────────────

/// Singleton state file, beside the other `/var/lib/atnas/*.json` documents.
pub(crate) const STATE_PATH: &str = "/var/lib/atnas/snapshot-locks.json";

/// Upper bound on stored locks. One lock per snapshot is the normal shape; this
/// ceiling only stops the document from growing without bound (it is returned to
/// the WebUI on every read and rewritten on every mutation).
pub(crate) const MAX_LOCKS: usize = 4096;

/// Longest accepted filesystem / subvolume / snapshot name, matching the
/// subvolume-name bound in `atnas-storage`. Names travel into error messages and
/// into the state file, so an absurd one is a validation error, not a payload.
const MAX_NAME_BYTES: usize = 200;

/// Longest accepted free-text reason. The reason is quoted back in the refusal
/// an operator sees when a delete is blocked, so it must stay one line.
const MAX_REASON_BYTES: usize = 200;

/// Longest accepted lock: ten years. Beyond that the value is a typo (a
/// millisecond timestamp, or a year 9999 wish) rather than a protection policy.
const MAX_HORIZON_SECS: i64 = 10 * 365 * 24 * 60 * 60;

/// Largest accepted `duration_days`, the same ten-year bound.
const MAX_DURATION_DAYS: u32 = 3_650;

/// The retention plan reason id a locked snapshot carries. Stable, translated by
/// the WebUI, and asserted by the tests.
pub(crate) const REASON_LOCKED: &str = "locked";

// ── Persisted + wire types ─────────────────────────────────────────

/// One lock, exactly as `snapshot.lock.list` returns it and as it is stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub(crate) struct SnapshotLock {
    /// Filesystem that contains the snapshot.
    pub filesystem: String,
    /// Parent subvolume of the snapshot. A lock is keyed on all three names
    /// because snapshot names are only unique within their parent.
    pub subvolume: String,
    /// Snapshot name, exactly as `snapshot.list` reports it.
    pub snapshot: String,
    /// Unix seconds. The snapshot cannot be deleted while `now < locked_until`.
    pub locked_until: i64,
    /// Why it is locked. Free text, shown in the refusal message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Unix seconds, when the lock was first created.
    pub created_at: i64,
    /// Unix seconds, when `locked_until` was last pushed forward. Equal to
    /// `created_at` for a lock that was never extended.
    #[serde(default)]
    pub extended_at: Option<i64>,
    /// Username that created or last extended the lock, when known. The engine
    /// records the RPC session's user; a scheduled/manual call without a session
    /// leaves it null.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_by: Option<String>,
}

impl SnapshotLock {
    /// A lock is active until its instant passes. `>=` would keep an expired
    /// lock blocking for one extra second, which is not worth an off-by-one in
    /// the one rule that must be exactly right.
    pub(crate) fn is_active(&self, now: i64) -> bool {
        self.locked_until > now
    }

    /// Seconds of protection left; `0` when expired.
    pub(crate) fn remaining(&self, now: i64) -> i64 {
        (self.locked_until - now).max(0)
    }
}

/// A lock as `snapshot.lock.list` reports it: the stored record plus the two
/// derived fields a caller would otherwise have to compute.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub(crate) struct SnapshotLockView {
    pub filesystem: String,
    pub subvolume: String,
    pub snapshot: String,
    pub locked_until: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extended_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_by: Option<String>,
    /// `now < locked_until`. An expired lock is reported (so it can be cleaned
    /// up) but blocks nothing.
    pub active: bool,
    /// Seconds of protection left; `0` when expired.
    pub remaining_seconds: i64,
}

impl SnapshotLockView {
    fn new(lock: &SnapshotLock, now: i64) -> Self {
        Self {
            filesystem: lock.filesystem.clone(),
            subvolume: lock.subvolume.clone(),
            snapshot: lock.snapshot.clone(),
            locked_until: lock.locked_until,
            reason: lock.reason.clone(),
            created_at: lock.created_at,
            extended_at: lock.extended_at,
            created_by: lock.created_by.clone(),
            active: lock.is_active(now),
            remaining_seconds: lock.remaining(now),
        }
    }
}

/// The state document.
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub(crate) struct LockFile {
    #[serde(default)]
    pub locks: Vec<SnapshotLock>,
}

/// `snapshot.lock.set` params. Exactly one of `until` / `duration_days` must be
/// given; both is a validation error rather than a silent precedence rule.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub(crate) struct SetLockParams {
    pub filesystem: String,
    pub subvolume: String,
    pub snapshot: String,
    /// RFC 3339 instant, e.g. `2027-01-01T00:00:00Z`. Must be in the future.
    #[serde(default)]
    pub until: Option<String>,
    /// Convenience alternative to `until`: protection for N days from now.
    #[serde(default)]
    pub duration_days: Option<u32>,
    #[serde(default)]
    pub reason: Option<String>,
}

/// `snapshot.lock.release` params.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub(crate) struct LockKeyParams {
    pub filesystem: String,
    pub subvolume: String,
    pub snapshot: String,
}

/// `snapshot.lock.list` filters. Both optional: no filter lists everything.
#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
pub(crate) struct ListLocksParams {
    #[serde(default)]
    pub filesystem: Option<String>,
    #[serde(default)]
    pub subvolume: Option<String>,
}

// ── Validation and pure helpers ────────────────────────────────────

fn validate_name(field: &str, value: &str) -> Result<(), String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(format!("{field} must not be empty"));
    }
    if value.len() > MAX_NAME_BYTES {
        return Err(format!("{field} is longer than {MAX_NAME_BYTES} bytes"));
    }
    if value.contains('/') || value.contains('\\') || value.contains("..") {
        return Err(format!(
            "{field} must be a single name, not a path: {value}"
        ));
    }
    Ok(())
}

/// Parse an RFC 3339 instant. Rejects anything chrono cannot place on the
/// timeline, and rejects a value that is not in UTC-offset form.
pub(crate) fn parse_instant(text: &str) -> Result<i64, String> {
    let parsed = DateTime::parse_from_rfc3339(text.trim())
        .map_err(|error| format!("`until` is not an RFC 3339 instant ({error}): {text}"))?;
    Ok(parsed.with_timezone(&Utc).timestamp())
}

/// Resolve `until` / `duration_days` into one Unix instant, applying every bound
/// the surface promises: future, at most ten years out, exactly one input given.
pub(crate) fn resolve_until(
    now: i64,
    until: Option<&str>,
    duration_days: Option<u32>,
) -> Result<i64, String> {
    match (until, duration_days) {
        (Some(_), Some(_)) => Err("give either `until` or `duration_days`, not both".to_string()),
        (None, None) => Err("a lock needs `until` (RFC 3339) or `duration_days`".to_string()),
        (Some(text), None) => {
            let instant = parse_instant(text)?;
            if instant <= now {
                return Err(format!(
                    "`until` must be in the future: it is {} seconds in the past",
                    now - instant
                ));
            }
            if instant - now > MAX_HORIZON_SECS {
                return Err(format!(
                    "`until` is more than {MAX_HORIZON_SECS} seconds away (ten years); a lock that \
                     long is a typo"
                ));
            }
            Ok(instant)
        }
        (None, Some(days)) => {
            if days == 0 {
                return Err("`duration_days` must be at least 1".to_string());
            }
            if days > MAX_DURATION_DAYS {
                return Err(format!(
                    "`duration_days` must be at most {MAX_DURATION_DAYS}"
                ));
            }
            Ok(now + i64::from(days) * 24 * 60 * 60)
        }
    }
}

/// Build the record a `set` call stores. Pure, so the extension rule is testable
/// without a state file.
///
/// Extension is one-way on purpose: `locked_until` may move forward, never back.
/// Shortening an active lock is exactly the bypass this feature exists to
/// prevent, so it is refused with a message naming the current expiry.
pub(crate) fn prepare_lock(
    current: Option<&SnapshotLock>,
    params: &SetLockParams,
    now: i64,
    actor: Option<&str>,
) -> Result<SnapshotLock, String> {
    validate_name("filesystem", &params.filesystem)?;
    validate_name("subvolume", &params.subvolume)?;
    validate_name("snapshot", &params.snapshot)?;
    let reason = match params.reason.as_deref() {
        Some(text) => {
            let text = text.trim();
            if text.is_empty() {
                None
            } else if text.len() > MAX_REASON_BYTES {
                return Err(format!("`reason` is longer than {MAX_REASON_BYTES} bytes"));
            } else {
                Some(text.to_string())
            }
        }
        None => None,
    };
    let until = resolve_until(now, params.until.as_deref(), params.duration_days)?;

    match current {
        None => Ok(SnapshotLock {
            filesystem: params.filesystem.trim().to_string(),
            subvolume: params.subvolume.trim().to_string(),
            snapshot: params.snapshot.trim().to_string(),
            locked_until: until,
            reason,
            created_at: now,
            extended_at: None,
            created_by: actor.map(str::to_string),
        }),
        Some(existing) => {
            if existing.is_active(now) && until <= existing.locked_until {
                return Err(format!(
                    "the lock on {} already lasts until {}; a lock can be extended but never \
                     shortened",
                    existing.snapshot,
                    render_instant(existing.locked_until)
                ));
            }
            Ok(SnapshotLock {
                filesystem: existing.filesystem.clone(),
                subvolume: existing.subvolume.clone(),
                snapshot: existing.snapshot.clone(),
                locked_until: until,
                // Keeping the first reason means the *next* operator sees why the
                // protection was put there originally, not the latest override.
                reason: existing.reason.clone().or(reason),
                created_at: existing.created_at,
                extended_at: Some(now),
                created_by: actor
                    .map(str::to_string)
                    .or_else(|| existing.created_by.clone()),
            })
        }
    }
}

/// Human-readable instant for error messages and audit lines.
pub(crate) fn render_instant(unix: i64) -> String {
    match Utc.timestamp_opt(unix, 0).single() {
        Some(instant) => instant.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        None => format!("{unix}"),
    }
}

/// The refusal an operator sees when deletion is blocked. Built once so the
/// delete path and its tests quote the same sentence.
pub(crate) fn refusal(lock: &SnapshotLock, now: i64) -> String {
    let remaining = lock.remaining(now);
    let reason = lock
        .reason
        .as_deref()
        .map(|text| format!(", reason: {text}"))
        .unwrap_or_default();
    format!(
        "snapshot '{}' is locked until {} ({} seconds left{reason}); release it after that instant \
         or extend the lock - a lock cannot be removed while it is active",
        lock.snapshot,
        render_instant(lock.locked_until),
        remaining
    )
}

// ── Service ────────────────────────────────────────────────────────

struct Inner {
    loaded: bool,
    file: LockFile,
}

/// The lock singleton. Constructed without I/O; the state file is read on first
/// use, which is what makes a corrupt file a lazy, logged recovery instead of a
/// boot failure.
pub(crate) struct SnapshotLockService {
    path: PathBuf,
    inner: tokio::sync::Mutex<Inner>,
}

static SERVICE: std::sync::OnceLock<SnapshotLockService> = std::sync::OnceLock::new();

pub(crate) fn service() -> &'static SnapshotLockService {
    SERVICE.get_or_init(|| SnapshotLockService::new(Path::new(STATE_PATH)))
}

impl SnapshotLockService {
    fn new(path: &Path) -> Self {
        Self {
            path: path.to_path_buf(),
            inner: tokio::sync::Mutex::new(Inner {
                loaded: false,
                file: LockFile::default(),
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

    /// Every lock, newest expiry first, optionally narrowed by filesystem and/or
    /// subvolume.
    pub(crate) async fn list(
        &self,
        filesystem: Option<&str>,
        subvolume: Option<&str>,
        now: i64,
    ) -> Vec<SnapshotLockView> {
        let inner = self.locked().await;
        let mut out: Vec<SnapshotLockView> = inner
            .file
            .locks
            .iter()
            .filter(|lock| filesystem.is_none_or(|name| lock.filesystem == name))
            .filter(|lock| subvolume.is_none_or(|name| lock.subvolume == name))
            .map(|lock| SnapshotLockView::new(lock, now))
            .collect();
        out.sort_by(|left, right| {
            right
                .locked_until
                .cmp(&left.locked_until)
                .then_with(|| left.filesystem.cmp(&right.filesystem))
                .then_with(|| left.subvolume.cmp(&right.subvolume))
                .then_with(|| left.snapshot.cmp(&right.snapshot))
        });
        out
    }

    /// The active lock on one snapshot, if any. Expired records are ignored:
    /// they are history, not protection.
    pub(crate) async fn active(
        &self,
        filesystem: &str,
        subvolume: &str,
        snapshot: &str,
        now: i64,
    ) -> Option<SnapshotLock> {
        let inner = self.locked().await;
        inner
            .file
            .locks
            .iter()
            .find(|lock| {
                lock.filesystem == filesystem
                    && lock.subvolume == subvolume
                    && lock.snapshot == snapshot
                    && lock.is_active(now)
            })
            .cloned()
    }

    /// Every active lock on one subvolume as `snapshot name -> locked_until`.
    /// This is the shape the retention planner consumes.
    pub(crate) async fn active_for_subvolume(
        &self,
        filesystem: &str,
        subvolume: &str,
        now: i64,
    ) -> std::collections::BTreeMap<String, i64> {
        let inner = self.locked().await;
        inner
            .file
            .locks
            .iter()
            .filter(|lock| {
                lock.filesystem == filesystem && lock.subvolume == subvolume && lock.is_active(now)
            })
            .map(|lock| (lock.snapshot.clone(), lock.locked_until))
            .collect()
    }

    /// Create a lock, or extend the existing one.
    pub(crate) async fn set(
        &self,
        params: &SetLockParams,
        now: i64,
        actor: Option<&str>,
    ) -> Result<SnapshotLock, String> {
        let mut inner = self.locked().await;
        let filesystem = params.filesystem.trim().to_string();
        let subvolume = params.subvolume.trim().to_string();
        let snapshot = params.snapshot.trim().to_string();
        let current = inner
            .file
            .locks
            .iter()
            .find(|lock| {
                lock.filesystem == filesystem
                    && lock.subvolume == subvolume
                    && lock.snapshot == snapshot
            })
            .cloned();
        let lock = prepare_lock(current.as_ref(), params, now, actor)?;

        let mut next = inner.file.clone();
        match next.locks.iter().position(|existing| {
            existing.filesystem == lock.filesystem
                && existing.subvolume == lock.subvolume
                && existing.snapshot == lock.snapshot
        }) {
            Some(index) => next.locks[index] = lock.clone(),
            None => {
                if next.locks.len() >= MAX_LOCKS {
                    return Err(format!(
                        "cannot store more than {MAX_LOCKS} snapshot locks; release an expired one \
                         first"
                    ));
                }
                next.locks.push(lock.clone());
            }
        }
        save_file(&self.path, &next).await?;
        inner.file = next;
        Ok(lock)
    }

    /// Remove a lock record. Refuses while the lock is still active — see the
    /// module docs for why that is the whole point.
    pub(crate) async fn release(
        &self,
        filesystem: &str,
        subvolume: &str,
        snapshot: &str,
        now: i64,
    ) -> Result<(), String> {
        let mut inner = self.locked().await;
        let position = inner
            .file
            .locks
            .iter()
            .position(|lock| {
                lock.filesystem == filesystem
                    && lock.subvolume == subvolume
                    && lock.snapshot == snapshot
            })
            .ok_or_else(|| format!("no lock on {filesystem}/{subvolume}/{snapshot}"))?;
        let existing = inner.file.locks[position].clone();
        if existing.is_active(now) {
            return Err(format!(
                "the lock on '{}' cannot be released before {} - release it after that instant",
                existing.snapshot,
                render_instant(existing.locked_until)
            ));
        }
        let mut next = inner.file.clone();
        next.locks.remove(position);
        save_file(&self.path, &next).await?;
        inner.file = next;
        Ok(())
    }
}

async fn save_file(path: &Path, file: &LockFile) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;

    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|error| format!("create {}: {error}", parent.display()))?;
    }
    let json = serde_json::to_vec_pretty(file)
        .map_err(|error| format!("serialise snapshot locks: {error}"))?;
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

// ── RPC arms ───────────────────────────────────────────────────────

/// A filesystem-scoped session may only see or change its own filesystem.
fn filesystem_scope_denied(scope: Option<&str>, requested: &str) -> bool {
    scope.is_some_and(|filesystem| filesystem != requested)
}

fn owner_scope_error(session: &Session) -> Option<&'static str> {
    session
        .owner
        .as_deref()
        .map(|_| "access denied: owner-scoped credentials cannot manage snapshot locks")
}

pub(super) async fn try_route(
    req: &Request,
    _state: &AppState,
    session: &Session,
) -> Option<Response> {
    let now = Utc::now().timestamp();
    let client_ip = session.client_ip.as_deref().unwrap_or("unknown");
    Some(match req.method.as_str() {
        "snapshot.lock.list" => {
            let params: ListLocksParams = match parse_params(req) {
                Ok(params) => params,
                Err(e) => return Some(invalid(req, e)),
            };
            let filesystem = params.filesystem.as_deref().map(str::trim);
            if let Some(name) = filesystem {
                if filesystem_scope_denied(session.filesystem.as_deref(), name) {
                    return Some(err(req, "access denied"));
                }
            } else if session.filesystem.is_some() {
                // A filesystem-scoped credential may not enumerate other
                // filesystems by omitting the filter.
                return Some(err(
                    req,
                    "access denied: a filesystem-scoped credential must name its filesystem",
                ));
            }
            let locks = service()
                .list(filesystem, params.subvolume.as_deref().map(str::trim), now)
                .await;
            ok(req, locks)
        }
        "snapshot.lock.set" => {
            let params: SetLockParams = match parse_params(req) {
                Ok(params) => params,
                Err(e) => return Some(invalid(req, e)),
            };
            if filesystem_scope_denied(session.filesystem.as_deref(), params.filesystem.trim()) {
                return Some(err(req, "access denied"));
            }
            if let Some(response) = owner_scope_error(session) {
                return Some(err(req, response));
            }
            match service().set(&params, now, Some(&session.username)).await {
                Ok(lock) => {
                    // A lock is a data-protection act: it belongs in the audit
                    // log beside the deletions it will refuse, not only in the
                    // process log.
                    crate::auth::audit(
                        "snapshot_lock.set",
                        &session.username,
                        client_ip,
                        &format!(
                            "{}/{}/{} locked until {} (reason: {})",
                            lock.filesystem,
                            lock.subvolume,
                            lock.snapshot,
                            render_instant(lock.locked_until),
                            lock.reason.as_deref().unwrap_or("none")
                        ),
                    );
                    ok(req, SnapshotLockView::new(&lock, now))
                }
                Err(e) => invalid(req, e),
            }
        }
        "snapshot.lock.release" => {
            let params: LockKeyParams = match parse_params(req) {
                Ok(params) => params,
                Err(e) => return Some(invalid(req, e)),
            };
            if filesystem_scope_denied(session.filesystem.as_deref(), params.filesystem.trim()) {
                return Some(err(req, "access denied"));
            }
            if let Some(response) = owner_scope_error(session) {
                return Some(err(req, response));
            }
            match service()
                .release(
                    params.filesystem.trim(),
                    params.subvolume.trim(),
                    params.snapshot.trim(),
                    now,
                )
                .await
            {
                Ok(()) => {
                    crate::auth::audit(
                        "snapshot_lock.release",
                        &session.username,
                        client_ip,
                        &format!(
                            "lock record removed for {}/{}/{} (it had expired, so the snapshot was \
                             already deletable)",
                            params.filesystem.trim(),
                            params.subvolume.trim(),
                            params.snapshot.trim()
                        ),
                    );
                    ok(req, "ok")
                }
                Err(e) => err(req, e),
            }
        }
        _ => return None,
    })
}

// ── Tests ──────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn params(until: Option<&str>, days: Option<u32>) -> SetLockParams {
        SetLockParams {
            filesystem: "tank".to_string(),
            subvolume: "photos".to_string(),
            snapshot: "photos-20260101-000000".to_string(),
            until: until.map(str::to_string),
            duration_days: days,
            reason: Some("ransomware hold".to_string()),
        }
    }

    #[test]
    fn a_lock_needs_one_instant_source() {
        assert!(resolve_until(1000, None, None).is_err());
        assert!(resolve_until(1000, Some("2027-01-01T00:00:00Z"), Some(30)).is_err());
        assert!(resolve_until(1000, None, Some(30)).is_ok());
        // `until` alone is fine when it is inside the ten-year horizon
        // (1_000_000_000 is 2001-09-09, so 2005 is about four years out).
        assert!(resolve_until(1_000_000_000, Some("2005-01-01T00:00:00Z"), None).is_ok());
    }

    #[test]
    fn a_past_instant_is_refused() {
        let error = resolve_until(1_000_000, Some("1970-01-01T00:00:01Z"), None)
            .expect_err("a past instant must be refused");
        assert!(error.contains("future"), "{error}");
    }

    #[test]
    fn ten_years_is_the_horizon() {
        assert!(resolve_until(0, None, Some(MAX_DURATION_DAYS)).is_ok());
        assert!(resolve_until(0, None, Some(MAX_DURATION_DAYS + 1)).is_err());
        assert!(resolve_until(0, None, Some(0)).is_err());
    }

    #[test]
    fn duration_days_lands_on_the_right_second() {
        assert_eq!(
            resolve_until(1_000, None, Some(2)).unwrap(),
            1_000 + 2 * 86_400
        );
    }

    #[test]
    fn names_must_not_be_paths() {
        let mut bad = params(None, Some(1));
        bad.snapshot = "../../etc/passwd".to_string();
        assert!(prepare_lock(None, &bad, 1_000, None).is_err());
        let mut empty = params(None, Some(1));
        empty.subvolume = "   ".to_string();
        assert!(prepare_lock(None, &empty, 1_000, None).is_err());
    }

    #[test]
    fn a_new_lock_starts_at_now_and_keeps_the_actor() {
        let lock = prepare_lock(None, &params(None, Some(7)), 1_000, Some("admin")).unwrap();
        assert_eq!(lock.created_at, 1_000);
        assert_eq!(lock.extended_at, None);
        assert_eq!(lock.locked_until, 1_000 + 7 * 86_400);
        assert_eq!(lock.created_by.as_deref(), Some("admin"));
        assert!(lock.is_active(1_000));
        assert!(!lock.is_active(lock.locked_until));
    }

    #[test]
    fn an_active_lock_can_be_extended_but_not_shortened() {
        let existing = prepare_lock(None, &params(None, Some(30)), 1_000, None).unwrap();
        let shorter = prepare_lock(Some(&existing), &params(None, Some(1)), 2_000, None)
            .expect_err("shortening an active lock must be refused");
        assert!(shorter.contains("never"), "{shorter}");
        let same = prepare_lock(Some(&existing), &params(None, Some(30)), 1_000, None)
            .expect_err("an equal expiry is not an extension");
        assert!(same.contains("never"), "{same}");
        let longer = prepare_lock(Some(&existing), &params(None, Some(60)), 2_000, None).unwrap();
        assert_eq!(longer.locked_until, 2_000 + 60 * 86_400);
        assert_eq!(
            longer.created_at, 1_000,
            "the first creation instant is preserved"
        );
        assert_eq!(longer.extended_at, Some(2_000));
    }

    #[test]
    fn an_expired_lock_may_be_replaced_with_any_future_instant() {
        let existing = SnapshotLock {
            filesystem: "tank".to_string(),
            subvolume: "photos".to_string(),
            snapshot: "photos-20260101-000000".to_string(),
            locked_until: 1_000,
            reason: Some("old".to_string()),
            created_at: 10,
            extended_at: None,
            created_by: None,
        };
        let replaced = prepare_lock(Some(&existing), &params(None, Some(1)), 5_000, None).unwrap();
        assert_eq!(replaced.locked_until, 5_000 + 86_400);
        assert_eq!(
            replaced.reason.as_deref(),
            Some("old"),
            "the original reason survives"
        );
    }

    #[test]
    fn the_refusal_names_the_expiry_and_the_reason() {
        let lock = prepare_lock(None, &params(None, Some(10)), 1_000, None).unwrap();
        let message = refusal(&lock, 2_000);
        assert!(message.contains("locked until"), "{message}");
        assert!(message.contains("ransomware hold"), "{message}");
        assert!(message.contains("seconds left"), "{message}");
    }

    #[test]
    fn render_instant_is_rfc3339_utc() {
        assert_eq!(render_instant(0), "1970-01-01T00:00:00Z");
    }

    #[test]
    fn views_carry_the_derived_fields() {
        let lock = prepare_lock(None, &params(None, Some(1)), 1_000, Some("admin")).unwrap();
        let active = SnapshotLockView::new(&lock, 1_000);
        assert!(active.active);
        assert_eq!(active.remaining_seconds, 86_400);
        let expired = SnapshotLockView::new(&lock, lock.locked_until + 1);
        assert!(!expired.active);
        assert_eq!(expired.remaining_seconds, 0);
    }

    #[tokio::test]
    async fn the_state_file_round_trips_and_never_shortens() {
        let dir = std::env::temp_dir().join(format!("atnas-locks-{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&dir).await;
        let path = dir.join("snapshot-locks.json");
        let service = SnapshotLockService::new(&path);
        let stored = service
            .set(&params(None, Some(30)), 1_000, Some("admin"))
            .await
            .unwrap();
        assert_eq!(stored.locked_until, 1_000 + 30 * 86_400);

        let reopened = SnapshotLockService::new(&path);
        let listed = reopened.list(Some("tank"), None, 1_000).await;
        assert_eq!(listed.len(), 1);
        assert!(listed[0].active);

        let active = reopened
            .active("tank", "photos", "photos-20260101-000000", 1_000)
            .await
            .expect("the lock must be found after a reload");
        assert_eq!(active.locked_until, stored.locked_until);

        // Expired: no longer active, but still listed for cleanup.
        assert!(
            reopened
                .active(
                    "tank",
                    "photos",
                    "photos-20260101-000000",
                    stored.locked_until
                )
                .await
                .is_none()
        );
        assert_eq!(
            reopened.list(None, None, stored.locked_until).await.len(),
            1
        );

        // Releasing while active is refused; after expiry it succeeds.
        assert!(
            reopened
                .release("tank", "photos", "photos-20260101-000000", 1_000)
                .await
                .is_err()
        );
        reopened
            .release(
                "tank",
                "photos",
                "photos-20260101-000000",
                stored.locked_until + 1,
            )
            .await
            .expect("an expired lock can be released");
        assert!(reopened.list(None, None, 0).await.is_empty());

        let _ = tokio::fs::remove_dir_all(&dir).await;
    }

    #[tokio::test]
    async fn active_for_subvolume_maps_names_to_expiries() {
        let dir = std::env::temp_dir().join(format!("atnas-locks-map-{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&dir).await;
        let service = SnapshotLockService::new(&dir.join("snapshot-locks.json"));
        service
            .set(&params(None, Some(30)), 1_000, None)
            .await
            .unwrap();
        let map = service.active_for_subvolume("tank", "photos", 2_000).await;
        assert_eq!(
            map.get("photos-20260101-000000").copied(),
            Some(1_000 + 30 * 86_400)
        );
        assert!(
            service
                .active_for_subvolume("tank", "other", 2_000)
                .await
                .is_empty()
        );
        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}
