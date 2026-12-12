//! `share.access.*` — the users × shares access matrix.
//!
//! Why this is its own module: the computation lives in
//! [`atnas_sharing::share_access`] as a pure function, and this file is the only
//! place that touches the host (Samba's state, NSS/winbind, `stat`). Keeping the
//! two apart is what lets the matrix be tested exhaustively without a running
//! Samba — see the tests in the sharing crate.
//!
//! Both arms are deliberately narrow about what they claim:
//!
//! * the read is Admin + unscoped, because the response joins every share to
//!   every principal — the complete access graph, which no scoped credential
//!   and no lower role should be able to enumerate;
//! * the write only does what Samba can express (`valid_users` membership plus
//!   a share-level `read only` that must already agree) and refuses anything
//!   else with the reason, rather than approximating it.

use atnas_common::{Request, Response};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::*;
use crate::AppState;
use crate::auth::Session;
use atnas_sharing::share_access::{
    AccessModel, PosixFacts, Principal, PrincipalKind, PrincipalRow, ShareAccess, ShareContext,
    access_model, compute_matrix, forced_user, plan_membership,
};
use atnas_sharing::smb::{SmbShare, UpdateSmbShareRequest};

/// Bound on NSS/passdb lookups for principals that appear only in a share's
/// `valid_users` list. A pathological list must not turn one matrix read into
/// thousands of subprocesses.
const MAX_PRINCIPAL_LOOKUPS: usize = 64;

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ShareAccessMatrixParams {
    /// Optional filesystem name (`tank`, not `/fs/tank`). When present, only
    /// shares whose path is under `/fs/<filesystem>` become columns.
    #[serde(default)]
    pub filesystem: Option<String>,
}

/// One matrix column: a share and the facts the cells were computed from.
#[derive(Debug, Clone, Serialize, JsonSchema)]
pub struct ShareAccessColumn {
    pub id: String,
    pub name: String,
    pub path: String,
    pub enabled: bool,
    pub read_only: bool,
    pub guest_ok: bool,
    pub valid_users: Vec<String>,
    /// The identity every write on this share runs as (`force user`): the first
    /// non-group `valid_users` entry, `nobody` for a guest share, or null when
    /// the share carries no `force user` at all. This is why two listed users
    /// cannot be distinguished on the filesystem.
    pub forced_user: Option<String>,
    /// The share root's mode (`0o7777`-masked octal) when it could be read.
    pub mode: Option<String>,
    /// Whether the share root exists. `null` = the engine could not stat it.
    pub path_exists: Option<bool>,
}

#[derive(Debug, Clone, Serialize, JsonSchema)]
pub struct ShareAccessMatrix {
    pub principals: Vec<PrincipalRow>,
    pub shares: Vec<ShareAccessColumn>,
    pub model: AccessModel,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ShareAccessSetParams {
    /// Share id (as returned by `share.smb.list`).
    pub id: String,
    /// Principal, in `valid users` spelling: `alice`, `@staff`, `CORP\alice`.
    pub principal: String,
    /// Target access: `read`, `write`, or `none`.
    pub access: ShareAccess,
}

#[derive(Debug, Clone, Serialize, JsonSchema)]
pub struct ShareAccessChange {
    pub share_id: String,
    pub principal: String,
    pub access: ShareAccess,
    /// False when the requested access was already in effect.
    pub changed: bool,
    /// The `valid_users` list after the change (unchanged when `changed` is
    /// false).
    pub valid_users: Vec<String>,
    pub forced_user_before: Option<String>,
    pub forced_user_after: Option<String>,
    /// Set when the edit changes more than the requested cell.
    pub note: Option<String>,
}

pub(super) async fn try_route(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Option<Response> {
    Some(match req.method.as_str() {
        "share.access.matrix" => {
            // The matrix is the complete access graph. An unscoped Admin is the
            // narrowest credential that can be shown all of it, and a scoped one
            // would see a silently partial answer.
            if let Some(response) =
                require_root_equivalent_read(req, session, "share_access_matrix")
            {
                return Some(response);
            }
            matrix(req, state).await
        }
        "share.access.set" => set(req, state, session).await,
        _ => return None,
    })
}

async fn matrix(req: &Request, state: &AppState) -> Response {
    // `filesystem` is optional, and JSON-RPC clients send either no params, a
    // JSON `null`, or `{}` for "no filter" — all three mean the whole matrix.
    let params = match req.params.clone() {
        Some(value) if !value.is_null() => {
            match serde_json::from_value::<ShareAccessMatrixParams>(value) {
                Ok(params) => params,
                Err(error) => return invalid(req, error),
            }
        }
        _ => ShareAccessMatrixParams { filesystem: None },
    };

    // Strict: a share whose state file cannot be read must not silently vanish
    // from a permission answer.
    let listed = match state.smb.list_strict().await {
        Ok(shares) => shares,
        Err(error) => return err(req, error),
    };

    let mut contexts: Vec<ShareContext> = Vec::with_capacity(listed.len());
    let mut columns: Vec<ShareAccessColumn> = Vec::with_capacity(listed.len());
    for share in listed {
        if !share_in_filesystem(&share, params.filesystem.as_deref()) {
            continue;
        }
        let posix = posix_facts(&share.path).await;
        columns.push(ShareAccessColumn {
            id: share.id.clone(),
            name: share.name.clone(),
            path: share.path.clone(),
            enabled: share.enabled,
            read_only: share.read_only,
            guest_ok: share.guest_ok,
            valid_users: share.valid_users.clone(),
            forced_user: forced_user(&share).map(str::to_string),
            mode: posix.and_then(|facts| {
                if facts.path_exists {
                    Some(format!("{:04o}", facts.mode))
                } else {
                    None
                }
            }),
            path_exists: posix.map(|facts| facts.path_exists),
        });
        contexts.push(ShareContext { share, posix });
    }

    let principals = match collect_principals(state, &contexts).await {
        Ok(principals) => principals,
        Err(error) => return err(req, error),
    };

    let principals = compute_matrix(&contexts, &principals);
    ok(
        req,
        ShareAccessMatrix {
            principals,
            shares: columns,
            model: access_model(),
        },
    )
}

async fn set(req: &Request, state: &AppState, session: &Session) -> Response {
    if let Some(response) =
        require_protocol(state, req, atnas_system::protocol::Protocol::Smb).await
    {
        return response;
    }
    let params = match parse_params::<ShareAccessSetParams>(req) {
        Ok(params) => params,
        Err(error) => return invalid(req, error),
    };
    let target = match state.smb.get(&params.id).await {
        Ok(share) => share,
        Err(error) => return err(req, error),
    };
    // Editing a share's principals is the same class of change as
    // `share.smb.update`, so it inherits that arm's path-scope check: a
    // filesystem-scoped credential may only rewrite shares it owns.
    if let Err(error) = super::share::authorize_path_source(state, session, &target.path).await {
        return err(req, error);
    }

    let principal = match requested_principal(state, &params.principal).await {
        Ok(principal) => principal,
        Err(message) => return err(req, message),
    };
    let change = match plan_membership(&target, &principal, params.access) {
        Ok(change) => change,
        Err(refusal) => return err(req, refusal.message()),
    };

    if change.changed {
        let request = UpdateSmbShareRequest {
            id: target.id.clone(),
            name: None,
            comment: None,
            read_only: None,
            browseable: None,
            guest_ok: None,
            valid_users: Some(change.valid_users.clone()),
            extra_params: None,
            time_machine: None,
            time_machine_max_size_gib: None,
            enabled: None,
        };
        if let Err(error) = state.smb.update(request).await {
            return err(req, error);
        }
    }

    let note = change.forced_user_moves().then(|| {
        format!(
            "every write on this share now runs as {} instead of {}",
            describe_identity(change.forced_user_after.as_deref()),
            describe_identity(change.forced_user_before.as_deref())
        )
    });

    ok(
        req,
        ShareAccessChange {
            share_id: target.id,
            principal: params.principal,
            access: params.access,
            changed: change.changed,
            valid_users: change.valid_users,
            forced_user_before: change.forced_user_before,
            forced_user_after: change.forced_user_after,
            note,
        },
    )
}

fn describe_identity(identity: Option<&str>) -> String {
    match identity {
        Some(name) => format!("'{name}'"),
        None => "the connecting user".to_string(),
    }
}

/// Resolve the principal named by the request into the shape the planner needs.
///
/// A local user must resolve through NSS/winbind, which also proves the account
/// exists — otherwise the edit would write a dead `valid_users` entry. A domain
/// principal cannot be verified from here (winbind only answers for a joined
/// domain), so it is accepted as spelled and the response stays about the
/// config.
async fn requested_principal(state: &AppState, raw: &str) -> Result<Principal, String> {
    let entry = raw.trim();
    if entry.is_empty() {
        return Err("principal must not be empty".to_string());
    }
    if let Some(name) = entry.strip_prefix('@') {
        if name.is_empty() {
            return Err("group principal must name a group after '@'".to_string());
        }
        return Ok(Principal::group(name));
    }
    if entry.contains('\\') {
        return Ok(Principal::domain(entry));
    }
    let authorization = state
        .smb
        .principal_authorization(entry)
        .await
        .map_err(|error| {
            format!("no such SMB principal '{entry}': {error}. Create the account first")
        })?;
    Ok(Principal::user(entry, Some(authorization.groups)))
}

/// Order is part of the answer: users first (that is who an operator looks for),
/// then groups, then names that only exist as a string in the config, with the
/// anonymous row last. Alphabetical inside each band, case-insensitively.
fn kind_rank(kind: PrincipalKind) -> u8 {
    match kind {
        PrincipalKind::User => 0,
        PrincipalKind::Group => 1,
        PrincipalKind::Domain => 2,
        PrincipalKind::Guest => 3,
    }
}

async fn collect_principals(
    state: &AppState,
    contexts: &[ShareContext],
) -> Result<Vec<Principal>, String> {
    let mut principals: Vec<Principal> = Vec::new();

    let users = state.smb.list_users().await.map_err(|e| e.to_string())?;
    for user in users {
        let groups = state
            .smb
            .principal_authorization(&user.username)
            .await
            .ok()
            .map(|authorization| authorization.groups);
        principals.push(Principal::user(user.username, groups));
    }

    let groups = state.smb.list_groups().await.map_err(|e| e.to_string())?;
    for group in groups {
        let principal = Principal::group(&group.name);
        if !principals.iter().any(|existing| {
            existing
                .principal
                .eq_ignore_ascii_case(&principal.principal)
        }) {
            principals.push(principal);
        }
    }

    // Names that appear only in a share's `valid_users`: a host account, an AD
    // principal, or a group outside the ATNAS-managed GID range. They are real
    // match targets for Samba, so they must be rows.
    let mut lookups = 0;
    for context in contexts {
        for entry in &context.share.valid_users {
            if principals
                .iter()
                .any(|existing| existing.principal.eq_ignore_ascii_case(entry))
            {
                continue;
            }
            let mut principal = principal_from_entry(entry);
            if principal.kind == PrincipalKind::User && lookups < MAX_PRINCIPAL_LOOKUPS {
                lookups += 1;
                principal.groups = state
                    .smb
                    .principal_authorization(entry)
                    .await
                    .ok()
                    .map(|authorization| authorization.groups);
            }
            principals.push(principal);
        }
    }

    principals.push(Principal::anonymous());
    principals.sort_by(|a, b| {
        kind_rank(a.kind)
            .cmp(&kind_rank(b.kind))
            .then_with(|| a.principal.to_lowercase().cmp(&b.principal.to_lowercase()))
    });
    Ok(principals)
}

/// Best-effort principal shape for a raw `valid_users` entry.
fn principal_from_entry(entry: &str) -> Principal {
    if entry.starts_with('@') {
        return Principal::group(entry.trim_start_matches('@'));
    }
    if entry.contains('\\') {
        return Principal::domain(entry);
    }
    Principal::user(entry, None)
}

fn share_in_filesystem(share: &SmbShare, filesystem: Option<&str>) -> bool {
    let Some(filesystem) = filesystem else {
        return true;
    };
    let root = format!("/fs/{filesystem}");
    share.path == root || share.path.starts_with(&format!("{root}/"))
}

/// `stat` the share root. `None` = the facts could not be gathered at all (not
/// the same as "missing"), and then the cells stay config-derived.
async fn posix_facts(path: &str) -> Option<PosixFacts> {
    use std::os::unix::fs::MetadataExt;
    match tokio::fs::metadata(path).await {
        Ok(metadata) => Some(PosixFacts::directory(metadata.mode())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(PosixFacts::missing()),
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn share(path: &str) -> SmbShare {
        SmbShare {
            id: "s".to_string(),
            name: "share".to_string(),
            path: path.to_string(),
            comment: None,
            read_only: false,
            browseable: true,
            guest_ok: false,
            valid_users: Vec::new(),
            extra_params: std::collections::HashMap::new(),
            time_machine: false,
            time_machine_max_size_gib: None,
            enabled: true,
        }
    }

    #[test]
    fn filesystem_filter_matches_whole_components_only() {
        let s = share("/fs/tank/docs");
        assert!(share_in_filesystem(&s, None));
        assert!(share_in_filesystem(&s, Some("tank")));
        assert!(!share_in_filesystem(&s, Some("tan")));
        assert!(!share_in_filesystem(&s, Some("tank2")));
        assert!(share_in_filesystem(&share("/fs/tank"), Some("tank")));
        assert!(!share_in_filesystem(&share("/fs/other/docs"), Some("tank")));
        // A path outside /fs never matches a filesystem filter.
        assert!(!share_in_filesystem(&share("/srv/x"), Some("tank")));
    }

    #[test]
    fn raw_valid_users_entries_map_to_the_right_principal_kind() {
        let user = principal_from_entry("alice");
        assert_eq!(user.kind, PrincipalKind::User);
        assert_eq!(user.principal, "alice");
        assert_eq!(user.groups, None);

        let group = principal_from_entry("@staff");
        assert_eq!(group.kind, PrincipalKind::Group);
        assert_eq!(group.principal, "@staff");
        assert_eq!(group.groups, Some(Vec::new()));

        // An AD group's nesting is not resolvable here.
        let ad_group = principal_from_entry("@CORP\\domain users");
        assert_eq!(ad_group.kind, PrincipalKind::Group);
        assert_eq!(ad_group.groups, None);

        let domain = principal_from_entry("CORP\\alice");
        assert_eq!(domain.kind, PrincipalKind::Domain);
        assert_eq!(domain.groups, None);
    }

    #[test]
    fn principal_bands_put_people_first_and_the_anonymous_row_last() {
        let mut principals = [
            Principal::anonymous(),
            Principal::domain("CORP\\zoe"),
            Principal::group("staff"),
            Principal::user("bob", Some(vec![])),
            Principal::user("Alice", Some(vec![])),
        ];
        principals.sort_by(|a, b| {
            kind_rank(a.kind)
                .cmp(&kind_rank(b.kind))
                .then_with(|| a.principal.to_lowercase().cmp(&b.principal.to_lowercase()))
        });
        let order: Vec<&str> = principals
            .iter()
            .map(|principal| principal.principal.as_str())
            .collect();
        assert_eq!(order, vec!["Alice", "bob", "@staff", "CORP\\zoe", "guest"]);
    }

    #[test]
    fn set_params_accept_the_published_access_names() {
        let params: ShareAccessSetParams = serde_json::from_value(serde_json::json!({
            "id": "abc",
            "principal": "@staff",
            "access": "write",
        }))
        .expect("published access name must deserialize");
        assert_eq!(params.id, "abc");
        assert_eq!(params.principal, "@staff");
        assert_eq!(params.access, ShareAccess::Write);

        // An unknown level is rejected instead of being coerced to a default.
        assert!(
            serde_json::from_value::<ShareAccessSetParams>(serde_json::json!({
                "id": "abc",
                "principal": "alice",
                "access": "full",
            }))
            .is_err()
        );
    }

    #[test]
    fn matrix_params_are_optional() {
        let params: ShareAccessMatrixParams =
            serde_json::from_value(serde_json::json!({})).expect("empty params");
        assert_eq!(params.filesystem, None);
        let params: ShareAccessMatrixParams = serde_json::from_value(serde_json::json!({
            "filesystem": "tank"
        }))
        .unwrap();
        assert_eq!(params.filesystem.as_deref(), Some("tank"));
    }

    #[test]
    fn identity_notes_read_like_a_sentence() {
        assert_eq!(describe_identity(Some("alice")), "'alice'");
        assert_eq!(describe_identity(None), "the connecting user");
    }
}
