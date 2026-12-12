//! Active login sessions (`system.sessions.*`): see every signed-in browser and
//! revoke one or all of them.
//!
//! Scope of the word "session" here: these are the interactive login sessions
//! held in `AuthService::sessions` — the rows `/api/login` creates, validated on
//! every request from the `atnas_session` (or legacy `nasty_session`) cookie.
//! API tokens are a different credential: they are hashed at rest, survive a
//! restart, and are managed through `auth.token.*`. They never appear in this
//! list and cannot call these methods.
//!
//! Two deliberate properties:
//!
//! * The list is Admin-only *and* unscoped. It names every user on the box and
//!   their source addresses, which is the same class of payload as `audit.list`
//!   — not a routine authenticated read. `is_read_only` therefore carves
//!   `system.sessions.list` out (see `router/mod.rs`), and the arm narrows it to
//!   root-equivalent exactly like `auth.token.list`.
//! * The id published per row is `sha256:<hex>` of the session token. It names a
//!   session for revocation and cannot authenticate anything, so the API never
//!   carries a bearer secret in either direction. `AuthService` documents the
//!   same invariant at the store.
//!
//! Revocation is idempotent: an unknown id is `revoked: 0`, never a 500. A
//! successful revocation is audited by `AuthService` with the acting user, the
//! target user, and whether it was a self-revocation.

#![allow(unused_imports, unused_variables)]

use atnas_common::{ErrorCode, Request, Response};
use schemars::JsonSchema;
use serde::Deserialize;

use super::*;
use crate::AppState;
use crate::auth::Session;

/// Params for `system.sessions.revoke`.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub(crate) struct RevokeSessionParams {
    /// Session id from `system.sessions.list` (`sha256:<hex>` of the token).
    /// Never the token itself — a token is not accepted here.
    pub id: String,
}

/// Params for `system.sessions.revoke_all`.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub(crate) struct RevokeAllSessionsParams {
    /// Keep the caller's own session. Defaults to `true`: this method is the
    /// "sign out everywhere else" panic button, and a bare call must not sign
    /// the operator out of the browser they are clicking in.
    #[serde(default = "default_except_current")]
    pub except_current: bool,
    /// Restrict the sweep to one user. Omit to sweep every user (Admin only);
    /// any role can always sweep its own sessions.
    #[serde(default)]
    pub username: Option<String>,
}

/// The safe default, shared with `serde` and asserted by the tests below.
const fn default_except_current() -> bool {
    true
}

impl Default for RevokeAllSessionsParams {
    fn default() -> Self {
        Self {
            except_current: default_except_current(),
            username: None,
        }
    }
}

pub(super) async fn try_route(
    req: &Request,
    state: &AppState,
    session: &Session,
) -> Option<Response> {
    Some(match req.method.as_str() {
        "system.sessions.list" => {
            // Same gate as `auth.token.list` / `system.ssh.status`: the payload
            // is host-wide identity material, so a filesystem-scoped Admin is
            // not allowed to read it either.
            if let Some(response) =
                require_root_equivalent_read(req, session, "global_session_admin")
            {
                return Some(response);
            }
            match state.auth.list_login_sessions(session).await {
                Ok(sessions) => ok(req, sessions),
                Err(e) => err(req, e),
            }
        }
        "system.sessions.revoke" => match parse_params::<RevokeSessionParams>(req) {
            Ok(params) => match state.auth.revoke_login_session(session, &params.id).await {
                Ok(report) => ok(req, report),
                Err(e) => err(req, e),
            },
            Err(e) => invalid(req, e),
        },
        "system.sessions.revoke_all" => {
            // An absent params object is the same request as `{}`: the safe
            // default, not a parse error. A client that means to sign itself
            // out too must say so.
            let params = match req.params.as_ref() {
                None => RevokeAllSessionsParams::default(),
                Some(_) => match parse_params::<RevokeAllSessionsParams>(req) {
                    Ok(params) => params,
                    Err(e) => return Some(invalid(req, e)),
                },
            };
            match state
                .auth
                .revoke_login_sessions(session, params.except_current, params.username.as_deref())
                .await
            {
                Ok(report) => ok(req, report),
                Err(e) => err(req, e),
            }
        }
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revoke_all_defaults_to_keeping_the_caller_signed_in() {
        // The default is the whole safety story of the panic button: a bare
        // `system.sessions.revoke_all` (no params, or `{}`) must keep the caller.
        assert!(RevokeAllSessionsParams::default().except_current);
        let parsed: RevokeAllSessionsParams =
            serde_json::from_value(serde_json::json!({})).expect("empty params parse");
        assert!(parsed.except_current);
        assert!(parsed.username.is_none());
        // Signing yourself out has to be requested.
        let explicit: RevokeAllSessionsParams =
            serde_json::from_value(serde_json::json!({ "except_current": false }))
                .expect("explicit params parse");
        assert!(!explicit.except_current);
    }

    #[test]
    fn every_arm_exists_in_the_dispatcher_source() {
        // `route()` only sends `system.sessions.*` here because of the earlier
        // prefix check in `router/mod.rs`; a rename in one place and not the
        // other would leave the arm dead. Pin the names here.
        let source = include_str!("sessions.rs");
        for arm in [
            "\"system.sessions.list\" => {",
            "\"system.sessions.revoke\" => ",
            "\"system.sessions.revoke_all\" => {",
        ] {
            assert!(source.contains(arm), "missing arm: {arm}");
        }
    }
}
