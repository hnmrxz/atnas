//! RPC arms for browsing a backup snapshot and restoring selected paths out of
//! it (`backup.browse`, `backup.restore`, `backup.restore.status`).
//!
//! Verification (`backup.verify`) answers "is this backup readable?". This module
//! answers the question an operator actually asks after losing a file: "show me
//! what is in it, and put these files back".
//!
//! ## What a backup is here, and what the engine reuses
//!
//! A profile's target is a restic-format repository opened through `rustic_core`
//! (`atnas_backup`). `verify.rs` already reads one back with `repo.ls` +
//! `repo.dump`; `atnas_backup::browse_restore` exposes exactly that machinery as
//! a one-level listing and a bounded, per-item restore. This module is the routing
//! and authorization half:
//!
//! | method | kind | what it does |
//! |---|---|---|
//! | `backup.browse` | read | one level of a snapshot tree, snapshot-page entry shape |
//! | `backup.restore` with `paths` | job | restore the selected files/directories into a destination |
//! | `backup.restore` without `paths` | job | the original whole-snapshot restore (unchanged) |
//! | `backup.restore.status` | read | the job plus its per-item report |
//!
//! ## Authorization, and the evidence for it
//!
//! * `snapshot_files.list` (browsing a bcachefs snapshot's contents) is
//!   `MethodRole::Any`; `snapshot_files.restore` (writing into the live tree) is
//!   `MethodRole::Operator`.
//! * Every `backup.*` read — `backup.snapshots`, `backup.profile.get`,
//!   `backup.verify.status` — is a read that refuses a scoped session, and every
//!   job starter or write (`backup.run`, `backup.verify`, `backup.restore`) is
//!   Operator, narrowed to Admin by the profile content gate when the profile
//!   reads or writes outside `/fs`.
//!
//! So `backup.browse` is a read (`MethodRole::Any`, in the unscoped read set) and
//! the selective restore keeps the existing `backup.restore` role (`Operator`,
//! gated by [`require_profile_access`]). Browsing reveals file names and structure
//! of backed-up data — no more than `snapshot_files.list` or the Files page
//! already reveal to the same roles — and restoring writes to a filesystem, which
//! is the same class of change as `snapshot_files.restore`.
//!
//! ## Where a restore may land
//!
//! [`destination_error_in`] is the whole list, applied **before** a job exists:
//!
//! * under `/fs/<filesystem>/…` — the jail is `atnas_backup::restore::validate_restore_dest`,
//!   the same helper the whole-snapshot restore already used;
//! * an existing directory, not the `/fs` root and not a bare mount root;
//! * never inside the profile's own repository (a local target can live under
//!   `/fs`), which would let a restore mutate the backups it came from;
//! * never inside the private state directory (`/var/lib/atnas`, including the
//!   verification drill's area) — those are the engine's own files, not user data.
//!
//! What the restore *does* below that destination — refusing to follow a symlink,
//! refusing to clobber without `overwrite`, and bounding itself — is enforced in
//! `atnas_backup::browse_restore`.

use std::path::{Path, PathBuf};

use atnas_backup::BackupTarget;
use atnas_backup::browse_restore::{BackupRestoreReport, SnapshotListing};
use atnas_backup::jobs::{BackupJob, BackupJobKind};
use atnas_common::{Request, Response};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::*;
use crate::AppState;
use crate::auth::Session;
use crate::router::backup::require_profile_access;

/// Root of the managed filesystem tree, mirroring `main.rs`'s `FILES_ROOT`.
const FS_ROOT: &str = "/fs";
/// Private engine state (profiles, verify drills, cacerts). Never a restore target.
const STATE_ROOT: &str = "/var/lib/atnas";

/// Params of `backup.browse` and (partly) `backup.restore`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct BackupLookupParams {
    /// Profile whose repository is read.
    #[serde(default)]
    pub profile_id: Option<String>,
    /// Alias for `profile_id`; every other `backup.*` RPC names it `id`.
    #[serde(default)]
    pub id: Option<String>,
    /// Snapshot id (from `backup.snapshots`). Omitted means the newest snapshot.
    #[serde(default)]
    pub snapshot: Option<String>,
    /// Alias for `snapshot`.
    #[serde(default)]
    pub snapshot_id: Option<String>,
    /// Alias for `snapshot`, matching `backup.verify`'s run-oriented spelling.
    #[serde(default)]
    pub run_id: Option<String>,
}

/// Params of `backup.browse`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct BackupBrowseParams {
    #[serde(flatten)]
    pub lookup: BackupLookupParams,
    /// Directory inside the snapshot, relative to its root. Omitted means the root.
    #[serde(default)]
    pub path: Option<String>,
}

/// Params of `backup.restore`.
///
/// Two shapes share one method: the original whole-snapshot restore
/// (`snapshot`/`dest`, no `paths`) and the selective restore (`paths` plus a
/// destination folder). `paths` decides which one runs.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct BackupRestoreParams {
    #[serde(flatten)]
    pub lookup: BackupLookupParams,
    /// Files and directories to restore, relative to the snapshot root. Empty or
    /// absent means "restore the whole snapshot" (the legacy shape).
    #[serde(default)]
    pub paths: Vec<String>,
    /// Folder to restore into. Each selected path lands under its own name.
    #[serde(default)]
    pub destination: Option<String>,
    /// Alias for `destination`, kept for the legacy whole-snapshot restore.
    #[serde(default)]
    pub dest: Option<String>,
    /// Replace existing files. Default `false`: refuse instead of clobbering older
    /// or newer data, and report the skipped files.
    #[serde(default)]
    pub overwrite: Option<bool>,
    /// Alias for `overwrite` used by the whole-snapshot restore.
    #[serde(default)]
    pub allow_overwrite: Option<bool>,
}

/// Params of `backup.restore.status`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct RestoreStatusParams {
    /// Job identifier returned by `backup.restore`.
    pub job_id: String,
}

/// Result of `backup.restore.status`: the job plus the parsed report. The report
/// is present on a failed job too — naming what could not be restored is the
/// point.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub(crate) struct RestoreStatus {
    pub job: BackupJob,
    pub report: Option<BackupRestoreReport>,
}

fn profile_id_of(lookup: &BackupLookupParams) -> String {
    lookup
        .profile_id
        .as_deref()
        .or(lookup.id.as_deref())
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn snapshot_of(lookup: &BackupLookupParams) -> Option<String> {
    lookup
        .snapshot
        .clone()
        .or_else(|| lookup.snapshot_id.clone())
        .or_else(|| lookup.run_id.clone())
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
}

// ── Destination validation (pure but for the filesystem probes) ────

/// Validate and resolve a selective-restore destination.
///
/// `fs_root` and `state_root` are parameters so the rules are testable against a
/// tempdir; production passes [`FS_ROOT`] and [`STATE_ROOT`].
///
/// Order matters for the message the operator sees: the `/fs` jail first (that is
/// the boundary that can never be waived), then "must be an existing directory",
/// then the two places a restore must never write: the repository it came from
/// and the engine's private state.
pub(crate) fn destination_error_in(
    requested: &str,
    profile: &atnas_backup::BackupProfile,
    fs_root: &Path,
    state_root: &Path,
) -> Result<PathBuf, String> {
    let requested = requested.trim();
    if requested.is_empty() {
        return Err("destination is required".to_string());
    }
    // The Files-page boundary helper (`/fs` jail, canonicalized, symlink and `..`
    // resolving before the prefix check). `true` skips the non-empty gate: per-file
    // overwrite is the restore's decision, not the folder's contents.
    let resolved =
        atnas_backup::restore::validate_restore_dest(Path::new(requested), fs_root, true)
            .map_err(|error| error.to_string())?;

    let canonical_root = fs_root
        .canonicalize()
        .map_err(|error| format!("filesystem root {}: {error}", fs_root.display()))?;
    if resolved == canonical_root {
        return Err("a restore cannot target the filesystem root".to_string());
    }
    let relative = resolved
        .strip_prefix(&canonical_root)
        .map_err(|_| "destination must be inside an ATNAS filesystem under /fs".to_string())?;
    // Strictly below `/fs/<filesystem>`: restoring straight into a mount root
    // would scatter selected items across the top of the volume.
    if relative.components().count() < 2 {
        return Err(format!(
            "destination must be a folder inside {} (not the filesystem root itself)",
            resolved.display()
        ));
    }
    if !resolved.is_dir() {
        return Err(format!(
            "destination folder {} does not exist or is not a directory",
            resolved.display()
        ));
    }

    // The engine's own state, and the repository this restore reads from, are
    // never user data and must never receive a restored file.
    let state = state_root
        .canonicalize()
        .unwrap_or_else(|_| state_root.to_path_buf());
    if resolved == state || resolved.starts_with(&state) {
        return Err(format!(
            "destination {} is inside the engine's private state directory; restore into a filesystem instead",
            resolved.display()
        ));
    }
    if let BackupTarget::Local { path } = &profile.target {
        let repository = Path::new(path)
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(path));
        if resolved == repository || resolved.starts_with(&repository) {
            return Err(format!(
                "destination {} is inside the backup repository itself; pick a folder outside the repository",
                resolved.display()
            ));
        }
    }
    Ok(resolved)
}

/// Production wrapper: the real `/fs` and state directory.
fn destination_error(
    requested: &str,
    profile: &atnas_backup::BackupProfile,
) -> Result<PathBuf, String> {
    destination_error_in(
        requested,
        profile,
        Path::new(FS_ROOT),
        Path::new(STATE_ROOT),
    )
}

// ── RPC surface ────────────────────────────────────────────────────

/// `backup.restore`. Dispatched from `router::backup`'s arm so the two shapes of
/// this one method stay in a single place.
pub(super) async fn restore_start(req: &Request, state: &AppState, session: &Session) -> Response {
    let params: BackupRestoreParams = match parse_params(req) {
        Ok(params) => params,
        Err(error) => return invalid(req, error),
    };
    let profile_id = profile_id_of(&params.lookup);
    if profile_id.is_empty() {
        return err(req, "profile_id is required");
    }
    // One gate for both shapes: the profile access helper refuses a scoped
    // session and demands Admin when the profile reads or writes outside /fs.
    if let Err(message) = require_profile_access(state, session, &profile_id).await {
        return err(req, message);
    }
    let Some(snapshot_id) = snapshot_of(&params.lookup) else {
        return err(req, "snapshot (or snapshot_id) is required");
    };
    let destination = params
        .destination
        .clone()
        .or_else(|| params.dest.clone())
        .unwrap_or_default();
    let overwrite = params.overwrite.or(params.allow_overwrite).unwrap_or(false);

    if params.paths.is_empty() {
        // Legacy whole-snapshot restore: unchanged semantics.
        if destination.trim().is_empty() {
            return err(req, "destination (or dest) is required");
        }
        return match state
            .backups
            .start_restore(&profile_id, &snapshot_id, destination.trim(), overwrite)
            .await
        {
            Ok(job) => ok(req, job),
            Err(error) => err(req, error.to_rpc_error()),
        };
    }

    let profile = match state.backups.get_profile(&profile_id).await {
        Ok(profile) => profile,
        Err(error) => return err(req, error.to_rpc_error()),
    };
    let destination = match destination_error(&destination, &profile) {
        Ok(destination) => destination,
        Err(message) => return err(req, message),
    };
    match state
        .backups
        .start_selective_restore(
            &profile_id,
            &snapshot_id,
            params.paths,
            destination,
            overwrite,
        )
        .await
    {
        Ok(job) => ok(req, job),
        Err(error) => err(req, error.to_rpc_error()),
    }
}

#[allow(clippy::result_large_err)]
async fn browse(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Result<SnapshotListing, Response> {
    let params: BackupBrowseParams = parse_params(req).map_err(|error| invalid(req, error))?;
    let profile_id = profile_id_of(&params.lookup);
    if profile_id.is_empty() {
        return Err(err(req, "profile_id is required"));
    }
    require_profile_access(state, session, &profile_id)
        .await
        .map_err(|message| err(req, message))?;
    state
        .backups
        .browse_snapshot(&profile_id, snapshot_of(&params.lookup), params.path)
        .await
        .map_err(|error| err(req, error.to_rpc_error()))
}

#[allow(clippy::result_large_err)]
async fn restore_status(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Result<RestoreStatus, Response> {
    let params: RestoreStatusParams = parse_params(req).map_err(|error| invalid(req, error))?;
    let job = state
        .backups
        .jobs()
        .get(&params.job_id)
        .await
        .ok_or_else(|| err(req, format!("backup job not found: {}", params.job_id)))?;
    if job.kind != BackupJobKind::RestoreFiles {
        return Err(err(
            req,
            format!(
                "backup job {} is not a selective restore job",
                params.job_id
            ),
        ));
    }
    require_profile_access(state, session, &job.profile_id)
        .await
        .map_err(|message| err(req, message))?;
    let report = job
        .result
        .as_ref()
        .and_then(|value| serde_json::from_value::<BackupRestoreReport>(value.clone()).ok());
    Ok(RestoreStatus { job, report })
}

pub(super) async fn try_route(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Option<Response> {
    Some(match req.method.as_str() {
        "backup.browse" => match browse(req, state, session).await {
            Ok(listing) => ok(req, listing),
            Err(response) => response,
        },
        "backup.restore.status" => match restore_status(req, state, session).await {
            Ok(status) => ok(req, status),
            Err(response) => response,
        },
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(target: BackupTarget) -> atnas_backup::BackupProfile {
        serde_json::from_value(serde_json::json!({
            "id": "profile",
            "name": "Profile",
            "enabled": true,
            "sources": ["/fs/tank/appdata"],
            "target": target,
        }))
        .unwrap()
    }

    fn local_target(path: &str) -> BackupTarget {
        BackupTarget::Local {
            path: path.to_string(),
        }
    }

    /// A stand-in `/fs` with one mounted filesystem and the folders the tests use.
    fn fixture() -> (tempfile::TempDir, tempfile::TempDir) {
        let fs_root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(fs_root.path().join("tank/restored")).unwrap();
        std::fs::create_dir_all(fs_root.path().join("tank/appdata")).unwrap();
        std::fs::create_dir_all(fs_root.path().join("tank/backups/repo")).unwrap();
        let state = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(state.path().join("backup-verify/drill")).unwrap();
        (fs_root, state)
    }

    fn destination(
        requested: &str,
        target: BackupTarget,
        fs_root: &Path,
        state: &Path,
    ) -> Result<PathBuf, String> {
        destination_error_in(requested, &profile(target), fs_root, state)
    }

    #[test]
    fn a_destination_outside_a_mounted_filesystem_is_refused() {
        let (fs_root, state) = fixture();
        let target = local_target(&fs_root.path().join("tank/backups/repo").to_string_lossy());
        for hostile in [
            "",
            "/etc",
            "/fs/tank",
            "/fs",
            "/var/lib/atnas",
            "relative/path",
        ] {
            assert!(
                destination(hostile, target.clone(), fs_root.path(), state.path()).is_err(),
                "accepted destination {hostile:?}"
            );
        }
        // Traversal and non-normal components are refused, not resolved.
        for hostile in [
            "/fs/tank/../etc/file",
            "/fs/tank/./restored",
            "/fs/tank//restored",
        ] {
            let requested = if hostile.starts_with('/') {
                hostile.to_string()
            } else {
                format!("/{hostile}")
            };
            assert!(
                destination(&requested, target.clone(), fs_root.path(), state.path()).is_err(),
                "accepted non-normal destination {requested:?}"
            );
        }

        let resolved = destination(
            &fs_root.path().join("tank/restored").to_string_lossy(),
            target,
            fs_root.path(),
            state.path(),
        )
        .unwrap();
        assert!(resolved.is_dir());
    }

    #[test]
    fn a_destination_inside_the_state_directory_is_refused() {
        let (fs_root, state) = fixture();
        // The state directory itself.
        let error = destination(
            &state.path().to_string_lossy(),
            local_target("/fs/tank/backups/repo"),
            fs_root.path(),
            state.path(),
        )
        .unwrap_err();
        assert!(error.contains("/fs"), "{error}");

        // A state directory *inside* the jail: the explicit check, not the `/fs`
        // one, must leave the state alone.
        let nested_state = fs_root.path().join("tank/.state");
        std::fs::create_dir_all(nested_state.join("backup-verify")).unwrap();
        let error = destination(
            &nested_state.join("backup-verify").to_string_lossy(),
            local_target("/fs/tank/backups/repo"),
            fs_root.path(),
            &nested_state,
        )
        .unwrap_err();
        assert!(error.contains("private state directory"), "{error}");
    }

    #[test]
    fn a_destination_inside_the_repository_is_refused() {
        let (fs_root, state) = fixture();
        let repository = fs_root.path().join("tank/backups/repo");
        let target = local_target(&repository.to_string_lossy());
        // A folder that already exists inside the repository: the refusal must be
        // the repository rule, not "does not exist".
        std::fs::create_dir_all(repository.join("restored")).unwrap();
        let error = destination(
            &repository.join("restored").to_string_lossy(),
            target.clone(),
            fs_root.path(),
            state.path(),
        )
        .unwrap_err();
        assert!(error.contains("backup repository"), "{error}");
        // The repository itself is refused as well.
        assert!(
            destination(
                &repository.to_string_lossy(),
                target.clone(),
                fs_root.path(),
                state.path()
            )
            .is_err()
        );
        // A sibling folder is fine.
        assert!(
            destination(
                &fs_root.path().join("tank/restored").to_string_lossy(),
                target,
                fs_root.path(),
                state.path()
            )
            .is_ok()
        );
    }

    #[test]
    fn a_missing_destination_folder_is_refused() {
        let (fs_root, state) = fixture();
        let error = destination(
            &fs_root.path().join("tank/absent").to_string_lossy(),
            local_target("/fs/tank/backups/repo"),
            fs_root.path(),
            state.path(),
        )
        .unwrap_err();
        assert!(error.contains("not a directory"), "{error}");
    }

    #[test]
    fn a_symlink_escape_is_refused_by_the_files_page_boundary_helper() {
        let (fs_root, state) = fixture();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), fs_root.path().join("tank/escape")).unwrap();
        let error = destination(
            &fs_root
                .path()
                .join("tank/escape/restored")
                .to_string_lossy(),
            local_target("/fs/tank/backups/repo"),
            fs_root.path(),
            state.path(),
        )
        .unwrap_err();
        assert!(
            error.contains("filesystem") || error.contains("outside"),
            "{error}"
        );
    }

    #[test]
    fn profile_and_snapshot_aliases_are_all_accepted() {
        // The two shapes the WebUI and existing clients speak.
        let params: BackupRestoreParams = serde_json::from_value(serde_json::json!({
            "id": "p",
            "snapshot_id": "abc",
            "dest": "/fs/tank/restored",
            "allow_overwrite": true
        }))
        .unwrap();
        assert_eq!(profile_id_of(&params.lookup), "p");
        assert_eq!(snapshot_of(&params.lookup).as_deref(), Some("abc"));
        assert_eq!(
            params
                .destination
                .clone()
                .or(params.dest.clone())
                .as_deref(),
            Some("/fs/tank/restored")
        );
        assert_eq!(params.overwrite.or(params.allow_overwrite), Some(true));
        assert!(params.paths.is_empty());

        let params: BackupRestoreParams = serde_json::from_value(serde_json::json!({
            "profile_id": "p",
            "run_id": "abc",
            "snapshot": "def",
            "paths": ["appdata/notes.txt"],
            "destination": "/fs/tank/restored",
            "overwrite": false
        }))
        .unwrap();
        assert_eq!(profile_id_of(&params.lookup), "p");
        // An explicit snapshot beats the run alias.
        assert_eq!(snapshot_of(&params.lookup).as_deref(), Some("def"));
        assert_eq!(params.paths, vec!["appdata/notes.txt".to_string()]);
        assert_eq!(params.overwrite, Some(false));
    }

    #[test]
    fn the_new_arms_are_classified_where_the_registry_says() {
        // `backup.browse` is a read: it must not be audited as a mutation, and the
        // central gate must let every management role through (the arm narrows a
        // scoped session via the profile access helper).
        assert!(super::super::is_read_only("backup.browse"));
        assert!(super::super::is_read_only("backup.restore.status"));
        // The selective restore writes into the live tree: operator territory,
        // exactly like `snapshot_files.restore` and the whole-snapshot restore.
        assert!(!super::super::is_read_only("backup.restore"));
        assert!(super::super::is_operator_allowed("backup.restore"));
    }
}
