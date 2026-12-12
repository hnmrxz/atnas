//! RPC arms for backup verification (`backup.verify*`), extracted from the
//! `backup.*` match so the backup router keeps one arm per existing operation.
//!
//! `backup.verify` starts a restore-drill job for a profile (or an explicit
//! snapshot of it) and returns the job handle. `backup.verify.status` returns
//! the job with its `BackupVerification` report.
//!
//! Authorization:
//! * `backup.verify` mirrors `backup.run`: the profile access helper refuses a
//!   scoped session and demands Admin when the profile reads or writes outside
//!   `/fs`.
//! * `backup.verify.status` is in `backup.rs`'s `backup_read_requires_unscoped`
//!   list, so the top-level check in `backup::try_route` refuses a scoped
//!   session before this module is reached.

use atnas_backup::{jobs::BackupJob, verify::BackupVerification};
use atnas_common::{Request, Response};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::*;
use crate::AppState;
use crate::auth::Session;
use crate::router::backup::require_profile_access;

/// Params of `backup.verify`.
#[derive(Deserialize)]
struct VerifyParams {
    /// Profile whose repository is drilled. `id` is accepted as an alias
    /// because every other `backup.*` RPC names it that way.
    #[serde(default)]
    profile_id: Option<String>,
    #[serde(default)]
    id: Option<String>,
    /// Snapshot id recorded by the run to verify. Omitted: the last run's
    /// snapshot, falling back to the newest snapshot in the repository.
    #[serde(default)]
    run_id: Option<String>,
    /// Alias for `run_id`; the WebUI may speak in snapshots.
    #[serde(default)]
    snapshot_id: Option<String>,
}

/// Params of `backup.verify.status`.
#[derive(Deserialize)]
struct StatusParams {
    job_id: String,
}

/// Result of `backup.verify.status`: the job (state, progress, timings) plus the
/// parsed report when the drill produced one. The report is present on a failed
/// job too — that is the point of the feature.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub(crate) struct VerifyStatus {
    pub job: BackupJob,
    pub report: Option<BackupVerification>,
}

fn snapshot_param(params: &VerifyParams) -> Option<String> {
    params
        .run_id
        .clone()
        .or_else(|| params.snapshot_id.clone())
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
}

pub(super) async fn try_route(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Option<Response> {
    Some(match req.method.as_str() {
        "backup.verify" => match verify_start(req, state, session).await {
            Ok(job) => ok(req, job),
            Err(response) => response,
        },
        "backup.verify.status" => match verify_status(req, state).await {
            Ok(status) => ok(req, status),
            Err(response) => response,
        },
        _ => return None,
    })
}

#[allow(clippy::result_large_err)]
async fn verify_start(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Result<BackupJob, Response> {
    let params: VerifyParams = parse_params(req).map_err(|error| err(req, error))?;
    let profile_id = params
        .profile_id
        .clone()
        .or_else(|| params.id.clone())
        .unwrap_or_default();
    if profile_id.trim().is_empty() {
        return Err(err(req, "profile_id is required"));
    }
    require_profile_access(state, session, &profile_id)
        .await
        .map_err(|message| err(req, message))?;
    state
        .backups
        .start_verify(&profile_id, snapshot_param(&params))
        .await
        .map_err(|error| err(req, error.to_rpc_error()))
}

#[allow(clippy::result_large_err)]
async fn verify_status(req: &Request, state: &AppState) -> Result<VerifyStatus, Response> {
    let params: StatusParams = parse_params(req).map_err(|error| err(req, error))?;
    let job = state
        .backups
        .jobs()
        .get(&params.job_id)
        .await
        .ok_or_else(|| err(req, format!("backup job not found: {}", params.job_id)))?;
    if job.kind != atnas_backup::jobs::BackupJobKind::Verify {
        return Err(err(
            req,
            format!("backup job {} is not a verification job", params.job_id),
        ));
    }
    let report = job
        .result
        .as_ref()
        .and_then(|value| serde_json::from_value::<BackupVerification>(value.clone()).ok());
    Ok(VerifyStatus { job, report })
}
