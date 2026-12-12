//! `jobs.list`: the engine-wide long-running operations the registry knows about
//! (#1032), exposed for the app centre and the global task centre.
//!
//! Why this method exists at all: both surfaces need to answer "what is running,
//! what failed, and where do I go back to" without inventing a second job store.
//! `atnas_common::jobs::JobRegistry` is already that store — device removal,
//! snapshot restore, storage scans and file copies record into it, and the app
//! deploy paths in `router/apps.rs` now do too. This method only exposes it and
//! applies the visibility rule.
//!
//! Visibility, deliberately the same posture as `system.operations.list`:
//!
//! * a job with no owner (`user: None`) is a machine-wide operation — removing a
//!   device, scanning storage, deploying an app. Every authenticated session may
//!   see it, because the *effect* is machine-wide and `apps.list` /
//!   `system.operations.list` already name it to every session;
//! * a job with an owner (file copies) is that owner's business: the owner sees
//!   it, Admin sees it, and nobody else does.
//!
//! Ordering and limits: newest first, `limit` defaults to 100 and is capped at
//! 500. The registry itself prunes finished jobs after 24 h / 20 entries, so this
//! is a window on recent work, not a history.
//!
//! What this is NOT: a durable job log. An engine restart clears the registry,
//! and the underlying system state (a filesystem is mounted or it is not, an app
//! is deployed or it is not) stays the source of truth. That is why the WebUI
//! treats an empty list as "nothing ran recently", never as "nothing is deployed".

use atnas_common::jobs::Job;
use schemars::JsonSchema;
use serde::Deserialize;

use super::*;
use crate::AppState;
use crate::auth::{Role, Session};

/// Params for `jobs.list`.
#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
pub(crate) struct JobsListParams {
    /// Only jobs whose `kind` starts with this prefix, e.g. `apps.` for every app
    /// deploy. Omit for all jobs.
    #[serde(default)]
    pub kind: Option<String>,
    /// Maximum rows returned (default 100, capped at 500).
    #[serde(default)]
    pub limit: Option<u32>,
}

const DEFAULT_LIMIT: usize = 100;
const MAX_LIMIT: usize = 500;

/// The visibility rule, extracted so a test can state it without a session.
pub(super) fn visible_to(job: &Job, username: &str, role: &Role) -> bool {
    match job.user.as_deref() {
        None => true,
        Some(owner) => owner == username || *role == Role::Admin,
    }
}

pub(super) async fn try_route(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Option<Response> {
    Some(match req.method.as_str() {
        "jobs.list" => {
            let params = parse_params::<JobsListParams>(req).unwrap_or_default();
            let limit = params
                .limit
                .map(|n| (n as usize).min(MAX_LIMIT))
                .unwrap_or(DEFAULT_LIMIT);
            let prefix = params.kind.as_deref().filter(|p| !p.trim().is_empty());
            let mut jobs: Vec<Job> = state
                .jobs
                .list()
                .into_iter()
                .filter(|job| visible_to(job, &session.username, &session.role))
                .filter(|job| match prefix {
                    Some(prefix) => job.kind.starts_with(prefix),
                    None => true,
                })
                .collect();
            // Registry order is oldest first; a panel wants the newest first and
            // the limit to cut the tail, not the head.
            jobs.reverse();
            jobs.truncate(limit);
            ok(req, jobs)
        }
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use atnas_common::jobs::{Job, JobState};

    fn job(kind: &str, user: Option<&str>) -> Job {
        Job {
            id: "j".into(),
            kind: kind.into(),
            filesystem: "apps".into(),
            target: "jellyfin".into(),
            state: JobState::Running,
            started_at: 0,
            finished_at: None,
            error: None,
            cancel_requested: false,
            forced: false,
            user: user.map(str::to_string),
            progress: None,
        }
    }

    #[test]
    fn machine_wide_jobs_are_visible_to_everyone() {
        let machine_wide = job("apps.install", None);
        for role in [Role::Admin, Role::Operator, Role::ReadOnly, Role::User] {
            assert!(visible_to(&machine_wide, "anyone", &role));
        }
    }

    #[test]
    fn owned_jobs_are_the_owners_business() {
        let owned = job("files.copy", Some("alice"));
        assert!(visible_to(&owned, "alice", &Role::Operator));
        assert!(!visible_to(&owned, "bob", &Role::Operator));
        // Admin sees everything, because Admin can already read the file itself.
        assert!(visible_to(&owned, "bob", &Role::Admin));
    }

    #[test]
    fn the_default_limit_is_a_window_and_is_capped() {
        assert_eq!(DEFAULT_LIMIT, 100);
        assert_eq!(MAX_LIMIT, 500);
    }
}
