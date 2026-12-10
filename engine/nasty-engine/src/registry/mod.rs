//! In-engine RPC method registry.
//!
//! Each RPC method declares its metadata (name, role, params schema, result
//! schema, description) in [`methods::registry`]. The dispatcher in
//! `router::*` is the only authority on *how* a method runs; this module is
//! the single authority on *what* a method is — used by:
//!   - role enforcement (`is_universally_allowed`, `is_operator_allowed`)
//!   - the markdown docs generator (`--dump-docs`)
//!   - the OpenAPI emitter and `/api/docs` site (PR2)
//!
//! Building the registry walks every JsonSchema-derived type in the workspace,
//! so it's not free. Callers that need only role data should use
//! [`role_lookup`] (lazy, cached) instead of [`build_full_registry`].

use schemars::{JsonSchema, SchemaGenerator};
use serde_json::Value;

mod markdown;
mod methods;
mod openapi;
mod paths;

pub use openapi::render_openapi;
pub use paths::{HttpVerb, method_from_segments, translate};

#[cfg(test)]
mod tests;

pub use markdown::render_markdown;

/// Role required to invoke a method.
///
/// Distinct from [`crate::auth::Role`] (the user's role): this is the
/// *minimum* role needed to call the method.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MethodRole {
    /// Any authenticated management role: Admin, Operator, or ReadOnly.
    /// Standard User access is controlled by a separate explicit allowlist.
    Any,
    /// Operator or Admin. Subvolume/snapshot/share/vm/app management.
    Operator,
    /// Admin only. User management, system-level changes, destructive ops.
    Admin,
}

impl MethodRole {
    pub fn as_str(self) -> &'static str {
        match self {
            MethodRole::Any => "any",
            MethodRole::Operator => "operator",
            MethodRole::Admin => "admin",
        }
    }
}

/// Shape of a method's params.
pub enum MethodParams {
    /// No params accepted.
    None,
    /// Schema derived by schemars from a Rust type. May reference `$defs`.
    Schema(Value),
    /// Self-contained JSON Schema written inline. Used for the handful of
    /// one-off request shapes (`{"id": string}`, `{"name": string}`, …) that
    /// the engine parses ad-hoc via `require_str` rather than into a struct.
    AdHoc(Value),
}

pub struct Method {
    pub name: &'static str,
    pub desc: &'static str,
    pub role: MethodRole,
    pub params: MethodParams,
    /// JSON Schema for the result, or None if the method returns no value.
    pub result: Option<Value>,
}

/// Build the full registry, including JSON schemas. Expensive — walks every
/// JsonSchema type in the workspace. Cache the result if calling repeatedly.
pub fn build_full_registry() -> (SchemaGenerator, Vec<(&'static str, Vec<Method>)>) {
    let mut g = SchemaGenerator::default();
    let groups = methods::registry(&mut g);
    (g, groups)
}

// ── Helpers used by methods::registry ─────────────────────────────────

pub(crate) fn gen_schema<T: JsonSchema>(generator: &mut SchemaGenerator) -> Value {
    let schema = generator.root_schema_for::<T>();
    serde_json::to_value(&schema).unwrap()
}

/// Build a one-required-string-field JSON Schema for an AdHoc params shape.
pub(crate) fn ad_hoc_one(field: &'static str, desc: &'static str) -> Value {
    let mut props = serde_json::Map::new();
    props.insert(
        field.to_string(),
        serde_json::json!({"type": "string", "description": desc}),
    );
    serde_json::json!({
        "type": "object",
        "properties": props,
        "required": [field],
    })
}

/// Two-required-string-fields AdHoc schema.
pub(crate) fn ad_hoc_two(
    f1: &'static str,
    d1: &'static str,
    f2: &'static str,
    d2: &'static str,
) -> Value {
    let mut props = serde_json::Map::new();
    props.insert(
        f1.to_string(),
        serde_json::json!({"type": "string", "description": d1}),
    );
    props.insert(
        f2.to_string(),
        serde_json::json!({"type": "string", "description": d2}),
    );
    serde_json::json!({
        "type": "object",
        "properties": props,
        "required": [f1, f2],
    })
}

/// Methods whose arm narrows access to `EndpointAccess::RootEquivalent`:
/// admin AND an unscoped session, enforced per arm by `require_root_equivalent`.
///
/// This list exists so the OpenAPI document can publish a machine-readable
/// `x-nasty-access`. It is curated by hand, which is normally how such tables
/// rot — so `router::authorization_guard_tests` asserts it is *exactly* the set
/// of arms that call `require_root_equivalent*` plus the `router/fs.rs` matcher
/// table. Adding a gate without adding the name here fails the build, and so
/// does listing a name with no gate.
pub(crate) const ROOT_EQUIVALENT_METHODS: &[&str] = &[
    "apps.appdata.relocate",
    "apps.compose.get",
    "apps.container.logs",
    "apps.disable",
    "apps.enable",
    "auth.create_user",
    "auth.delete_user",
    "auth.oidc.test",
    "auth.oidc.update_config",
    "auth.token.create",
    "auth.token.delete",
    "auth.token.list",
    "auth.webauthn.reset_for_user",
    "device.external.mount",
    "device.external.unmount",
    "device.prepare.inspect",
    "device.set_io_scheduler",
    "device.set_type",
    "device.wipe",
    "firmware.check",
    "firmware.update",
    "fs.create",
    "fs.device.evacuate.cancel",
    "notifications.config.update",
    "service.rest_server.configure",
    "share.iscsi.add_lun",
    "share.iscsi.create",
    "share.nvmeof.add_namespace",
    "share.nvmeof.create",
    "share.smb.create",
    "share.smb.update",
    "snapshot.rollback",
    "system.firewall.custom.add",
    "system.logs",
    "system.maintenance.enter",
    "system.ssh.add_key",
    "system.ssh.remove_key",
    "system.ssh.set_password_auth",
    "system.ssh.status",
    "system.watchdog.config.update",
];

/// The `EndpointAccess` label published as `x-nasty-access`.
///
/// Only the two-level split a consumer can act on is published: `root_equivalent`
/// (role plus an unscoped session) versus `role_based`. Publishing all six
/// `EndpointAccess` variants would imply the UI can honour them, when only this
/// distinction is enforced consistently across every router arm today.
pub(crate) fn endpoint_access_for(method: &str) -> &'static str {
    if ROOT_EQUIVALENT_METHODS.contains(&method) {
        "root_equivalent"
    } else {
        "role_based"
    }
}
