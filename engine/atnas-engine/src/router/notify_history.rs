//! `system.notifications.*` — what the engine sent to a human, and whether it
//! arrived.
//!
//! `system.alerts` answers "what is wrong right now"; this domain answers the
//! other half of the incident question: "was anyone told, and did the channel
//! take it?". The store itself lives in `atnas_system::notifications` next to
//! the channel configuration, because the dispatcher writes it there.
//!
//! Both arms are root-equivalent. The history names recipients — masked, but
//! still "who gets paged" — and a test send delivers real mail/messages to
//! those recipients, so it is an Admin mutation, not an Operator read.

use atnas_common::{Request, Response};

use super::*;
use crate::auth::Session;
use atnas_system::notifications::NotificationHistoryParams;

pub(super) async fn try_route(req: &Request, session: &Session) -> Option<Response> {
    let response = match req.method.as_str() {
        "system.notifications.history" => {
            if let Some(denied) =
                require_root_equivalent_read(req, session, "global_notification_delivery_history")
            {
                denied
            } else {
                // Every filter is optional: "the last page of everything" is a
                // useful default, and a caller that sends no params at all
                // (REST GET without a body) gets it instead of an error.
                let params = match &req.params {
                    Some(value) => {
                        match serde_json::from_value::<NotificationHistoryParams>(value.clone()) {
                            Ok(params) => params,
                            Err(error) => return Some(invalid(req, error)),
                        }
                    }
                    None => NotificationHistoryParams::default(),
                };
                ok(req, atnas_system::notifications::history(&params).await)
            }
        }
        "system.notifications.test" => {
            if let Some(denied) =
                require_root_equivalent(req, session, "global_notification_delivery")
            {
                denied
            } else {
                match require_str(req, "channel_id") {
                    // Failures are returned as a normal result so the UI can
                    // render the channel's own error text inline; a JSON-RPC
                    // error here would only produce a generic toast. A channel
                    // id that does not exist is still an error.
                    Ok(channel_id) => {
                        match atnas_system::notifications::test_saved_channel_with_result(
                            channel_id,
                        )
                        .await
                        {
                            Ok(result) => ok(req, result),
                            Err(error) => err(req, error),
                        }
                    }
                    Err(response) => response,
                }
            }
        }
        _ => return None,
    };
    Some(response)
}

#[cfg(test)]
mod tests {
    use super::try_route;
    use crate::auth::{Role, Session};
    use atnas_common::Request;

    fn session(role: Role, filesystem: bool, owner: bool) -> Session {
        Session {
            token: "token".into(),
            username: "user".into(),
            role,
            file_principal: None,
            filesystem: filesystem.then(|| "tank".into()),
            owner: owner.then(|| "token-a".into()),
            created_at: 0,
            must_change_password: false,
            client_ip: None,
        }
    }

    fn request(method: &str, params: serde_json::Value) -> Request {
        serde_json::from_value(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params,
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn delivery_history_and_test_sends_are_admin_only() {
        // The history names recipients and a test send talks to a real
        // channel, so an Operator must not reach either.
        for method in ["system.notifications.history", "system.notifications.test"] {
            let request = request(method, serde_json::json!({ "channel_id": "nope" }));

            for (denied, expected) in [
                (
                    session(Role::Admin, true, false),
                    "Scoped credentials cannot access this endpoint",
                ),
                (
                    session(Role::Admin, false, true),
                    "Scoped credentials cannot access this endpoint",
                ),
                (session(Role::Operator, false, false), "Permission denied"),
                (session(Role::ReadOnly, false, false), "Permission denied"),
            ] {
                let response = try_route(&request, &denied).await.unwrap();
                assert_eq!(response.error.unwrap().message, expected, "{method}");
            }
        }
    }

    #[tokio::test]
    async fn an_unscoped_admin_reads_the_history() {
        let request = request(
            "system.notifications.history",
            serde_json::json!({ "limit": 1 }),
        );
        let response = try_route(&request, &session(Role::Admin, false, false))
            .await
            .unwrap();

        assert!(response.error.is_none(), "{:?}", response.error);
        let result = response.result.expect("history result");
        assert!(result["records"].is_array());
        assert_eq!(result["capacity"], 500);
    }

    #[tokio::test]
    async fn an_unknown_method_falls_through_to_the_system_router() {
        let request = request("system.notifications.other", serde_json::json!({}));
        assert!(
            try_route(&request, &session(Role::Admin, false, false))
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn an_unknown_channel_is_reported_not_panicked() {
        // Never reaches a channel: the id is resolved from the saved config
        // first, so a typo is an error the caller can fix.
        let request = request(
            "system.notifications.test",
            serde_json::json!({ "channel_id": "definitely-not-a-channel" }),
        );
        let response = try_route(&request, &session(Role::Admin, false, false))
            .await
            .unwrap();

        let error = response.error.expect("unknown channel must be reported");
        assert!(error.message.contains("not found"), "{}", error.message);
    }
}
