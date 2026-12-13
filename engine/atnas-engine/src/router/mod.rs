use std::path::Path;

use atnas_common::{ErrorCode, Request, Response};
use tracing::debug;

mod alerts;
pub(crate) mod apps;
mod audit;
mod auth;
mod backup;
// `backup.browse` / `backup.restore` (both shapes) / `backup.restore.status`:
// the snapshot-browsing and selective-restore arms live beside the backup
// router, and `registry::methods` derives its schemas from these structs, so the
// module is crate-visible.
pub(crate) mod backup_restore;
// `backup.verify` / `backup.verify.status`: the restore-drill arms live beside
// the backup router, and `registry::methods` derives its schema from
// `VerifyStatus`, so the module is crate-visible.
pub(crate) mod backup_verify;
mod bcachefs;
mod dc;
mod domain;
pub(crate) mod downloads;
mod fs;
mod guestshare;
// Engine-wide long-running operations (jobs.list, #1032): the read side that
// the app centre and the task centre share.
mod jobs;
mod notifications;
// Notification delivery history + recorded test sends (`system.notifications.*`).
// Kept apart from `notifications.rs` (which serves `notifications.*`): the
// history store lives in `atnas_system::notifications`, but the read is an
// Admin-only audit surface of its own.
mod notify_history;
pub(crate) mod scheduler;
// One query across files, apps and app templates. `pub(crate)` so
// `registry::methods` can derive the params/result schemas from the same
// structs the arm deserializes and serializes.
pub(crate) mod search;
// `pub(crate)` so `registry::methods` can derive the result schema from the same
// struct the arm serializes.
pub(crate) mod sensors;
mod service;
// Active login sessions (`system.sessions.*`): list the signed-in browsers and
// revoke one or all of them. `pub(crate)` so `registry::methods` can derive its
// params/result schemas from the same structs the arms deserialize.
pub(crate) mod sessions;
pub(crate) mod share;
// Users × shares access matrix (`share.access.*`). `pub(crate)` so
// `registry::methods` derives the params/result schemas from the same structs
// the arms use.
pub(crate) mod share_access;
mod smb;
mod snapshot;
// `pub(crate)` so `registry::methods` can derive the params/result schemas from
// the same structs the arm deserializes (as `downloads` already does).
pub(crate) mod snapshot_files;
// `snapshot.lock.*` — write-once protection for individual snapshots. Its own
// module because it owns a state file, and `pub(crate)` so `registry::methods`
// can derive the params/result schemas from the structs the arms use.
pub(crate) mod snapshot_lock;
pub(crate) mod snapshot_policy;
// Storage usage analysis (`storage_report.*`): a bounded, job-backed walk that
// answers "where did the space go?". `pub(crate)` so `registry::methods` can
// derive the params/result schemas from the same structs the arm uses.
pub(crate) mod storage_report;
mod subvolume;
mod system;
mod vm;

#[cfg(test)]
mod authorization_guard_tests;

/// Issue #17 characterization: the global inventory reads and the session
/// scope. Test-only; carries no production code.
#[cfg(test)]
mod scoped_inventory_tests;

pub(crate) use fs::bind_address_pending;
pub(crate) use vm::{CreateVmDiskRequest, VmDiskCandidate};

use crate::AppState;
use crate::auth::{Role, Session};

/// Methods every authenticated management role can call.
/// Standard users are evaluated separately by `is_user_allowed`.
/// Two categories:
///   1. Pure reads (`is_read_only`).
///   2. Mutations that only affect the caller's own session/account —
///      logging out, changing your own password. Putting these in
///      `is_read_only` would be misleading (they DO write), so the
///      role-check pipes through this wider predicate instead.
fn is_universally_allowed(method: &str) -> bool {
    is_read_only(method)
        || matches!(
            method,
            // Without these, ReadOnly and Operator users literally
            // couldn't log out or change their own password — the
            // engine would deny them with "Permission denied".
            "auth.logout" | "auth.change_password"
            // Self-managed WebAuthn credentials (#289 PR #1). Same
            // logic as change_password: every authenticated user
            // gets to manage their own security keys, regardless
            // of role.
            | "auth.webauthn.register.start"
            | "auth.webauthn.register.finish"
            | "auth.webauthn.delete"
            // Per-user dashboard layout. A self-scoped preference, not an
            // administrative change: `dashboard.layout.set` keys the write on
            // `session.username` and never takes a username from params, so a
            // caller can only ever rewrite its own document. Leaving it out
            // would deny ReadOnly users persistence for their *own* dashboard
            // with no security benefit — the same reasoning as change_password.
            | "dashboard.layout.set"
            // Per-user photo albums and favourites. Exactly the same shape:
            // every `photos.albums.*` / `photos.favorites.set` arm keys its
            // store on `session.username` (`crate::photo_albums`), so an
            // Operator curating a holiday album can never touch the Admin's.
            // Without these, a ReadOnly account — which can already *see* the
            // whole photo library through `/api/files` — could not star a
            // photo or build an album of its own.
            | "photos.albums.create"
            | "photos.albums.rename"
            | "photos.albums.delete"
            | "photos.albums.add_items"
            | "photos.albums.remove_items"
            | "photos.favorites.set"
            // Session hygiene is self-service. `system.sessions.revoke` on your
            // own session is the same act as `auth.logout` (which every role may
            // call), and `revoke_all` without a username can only sweep your own
            // sessions for a non-Admin. `AuthService` refuses another user's
            // session unless the caller is an unscoped Admin, so widening the
            // central gate here does not widen what a ReadOnly or Operator can
            // actually revoke.
            | "system.sessions.revoke"
            | "system.sessions.revoke_all"
        )
}

/// Standard users are intentionally disconnected from suffix heuristics. A
/// new `.list` or `.get` method is denied until it is explicitly reviewed and
/// added here.
fn is_user_allowed(method: &str) -> bool {
    matches!(
        method,
        "auth.me"
            | "auth.logout"
            | "auth.change_password"
            | "auth.webauthn.config"
            | "auth.webauthn.list"
            | "auth.webauthn.register.start"
            | "auth.webauthn.register.finish"
            | "auth.webauthn.delete"
            | "audit.mine"
    )
}

/// Methods an operator token is allowed to call (in addition to
/// everything in `is_universally_allowed`).
fn is_operator_allowed(method: &str) -> bool {
    is_universally_allowed(method)
        || matches!(
            method,
            "subvolume.create"
                | "subvolume.delete"
                | "subvolume.attach"
                | "subvolume.detach"
                | "subvolume.resize"
                | "subvolume.update"
                | "subvolume.clone"
                | "subvolume.set_properties"
                | "subvolume.remove_properties"
                | "snapshot.create"
                | "snapshot.delete"
                | "snapshot.clone"
                // Restoring a file out of a snapshot writes into the live
                // filesystem — the same class of change as a file upload, which
                // is Operator territory (`EndpointAccess::Mutation`). The read
                // half, `snapshot_files.list`, is a `.list` read.
                | "snapshot_files.restore"
                | "share.nfs.create"
                | "share.nfs.update"
                | "share.nfs.delete"
                // Guest-share management exposes capability metadata and
                // root-backed actions, so every method is operator/admin-only.
                | "guestshare.list"
                | "guestshare.get"
                | "guestshare.create"
                | "guestshare.revoke"
                | "guestshare.remove"
                | "share.smb.create"
                | "share.smb.update"
                | "share.smb.delete"
                // The access matrix is an Admin *read*, but its one write
                // (`share.access.set`) is the same change class as
                // `share.smb.update` — membership of a share's `valid users` —
                // so it stays in Operator territory. Reading the matrix is
                // Admin-only, which is what keeps the complete access graph out
                // of reach; editing one cell of it is not a bigger act than
                // editing the share.
                | "share.access.set"
                | "smb.user.create"
                | "smb.user.delete"
                | "smb.user.set_password"
                // Operator can create, delete, AND manage members of
                // SMB groups — the old list only had `delete`, which
                // meant operators could tear groups down they had no
                // way to build up.
                | "smb.group.create"
                | "smb.group.delete"
                | "smb.group.add_member"
                | "smb.group.remove_member"
                | "share.iscsi.create"
                | "share.iscsi.delete"
                | "share.iscsi.add_lun"
                | "share.iscsi.remove_lun"
                | "share.iscsi.add_acl"
                | "share.iscsi.remove_acl"
                | "share.iscsi.add_portal"
                | "share.iscsi.remove_portal"
                | "share.iscsi.set_portals"
                | "share.nvmeof.create"
                | "share.nvmeof.delete"
                | "share.nvmeof.add_namespace"
                | "share.nvmeof.remove_namespace"
                | "share.nvmeof.add_port"
                | "share.nvmeof.remove_port"
                | "share.nvmeof.add_host"
                | "share.nvmeof.remove_host"
                | "vm.create"
                | "vm.disk.create"
                | "vm.disk.candidates"
                | "vm.update"
                // `vm.delete` was admin-only; operator could spin up
                // VMs they had no way to tear down. Closes the same
                // create-vs-delete asymmetry as smb.group above.
                | "vm.delete"
                | "vm.start"
                | "vm.stop"
                | "vm.kill"
                | "vm.snapshot"
                | "vm.clone"
                | "apps.install"
                | "apps.update"
                | "apps.config"
                | "apps.inspect"
                | "apps.remove"
                | "apps.stop"
                | "apps.start"
                | "apps.restart"
                | "apps.pull"
                | "apps.prune"
                | "apps.ingress.set"
                | "apps.ingress.remove"
                // Docker network management (#435, #438). Registered as
                // MethodRole::Operator since the feature shipped, but never
                // added here — same drift class as `backup.restore` below,
                // surfaced by the new `operator_role_methods_are_operator_allowed`
                // guard test. Pre-existing gap, unrelated to backup/restore;
                // fixing here because the guard test now enforces it.
                | "apps.networks.create"
                | "apps.networks.remove"
                // Data backup lifecycle is operator territory in a NAS
                // appliance — the same role manages shares and apps.
                // `router::backup` adds a content-aware Admin gate when a
                // profile reads system state outside `/fs`; otherwise an
                // Operator could send arbitrary root-readable files to a
                // repository they control.
                | "backup.profile.create"
                | "backup.profile.update"
                | "backup.profile.delete"
                | "backup.run"
                | "backup.repo.check"
                | "backup.repo.init"
                | "backup.restore"
                // The restore drill only reads the repository and the source
                // files, and writes into a private state directory; but it does
                // open the repository and can consume a bulk worker, so it sits
                // with the other backup job starters rather than with reads.
                | "backup.verify"
                // Service-protocol toggles (NFS/SMB/iSCSI/NVMe-oF
                // server services + SSH/mDNS/SMART). Operators were
                // creating shares for protocols they couldn't turn
                // on — the share would land on disk but no server
                // was listening. Same coupling as share CRUD.
                | "service.protocol.enable"
                | "service.protocol.disable"
                | "alert.acknowledge"
                // HTTP(S) downloads write into a mounted filesystem, which is
                // operator territory in the same way file upload and shares are.
                // `router::downloads` additionally confines a session to its own
                // filesystem and refuses owner-scoped credentials.
                | "downloads.start"
                | "downloads.cancel"
                | "downloads.remove"
                // General task scheduler. The closed action set maps onto
                // operations whose roles already live here: Operator manages
                // backup-profile and snapshot tasks, while an action the engine
                // declares Admin (`scrub`) is additionally gated inside
                // `router::scheduler`.
                | "scheduler.create"
                | "scheduler.update"
                | "scheduler.delete"
                | "scheduler.run"
                // Snapshot retention deletes snapshots — the same data-loss
                // class as `snapshot.delete`, which is Operator, and confined to
                // the session's own filesystem by the arm. `snapshot_policy.set`
                // and `.delete` only edit a rule; nothing is deleted until an
                // `apply` (or a scheduled run) asks for it explicitly.
                | "snapshot_policy.set"
                | "snapshot_policy.delete"
                | "snapshot_policy.apply"
                // VM disk-image import. Operator already has
                // `vm.create` etc.; without import they can't
                // populate the disk to boot from.
                | "vm.images.ensure"
                // Phone-backup state (`photos.backup.*`). Operator for the same
                // reason file upload is: these two methods report on uploads
                // that Operator performed, and a ReadOnly account cannot upload
                // a byte. The owner is `session.username` in the module, so an
                // Operator can only ever write its own device rows and hashes —
                // see `crate::photo_backup`.
                | "photos.backup.device.register"
                | "photos.backup.record"
        )
}

/// Extract a string param from JSON-RPC params
pub(super) fn str_param<'a>(request: &'a Request, key: &str) -> Option<&'a str> {
    request
        .params
        .as_ref()
        .and_then(|p| p.get(key))
        .and_then(|v| v.as_str())
}

/// Parse typed params from JSON-RPC request
pub(super) fn parse_params<T: serde::de::DeserializeOwned>(request: &Request) -> Result<T, String> {
    request
        .params
        .as_ref()
        .ok_or_else(|| "missing params".to_string())
        .and_then(|p| serde_json::from_value(p.clone()).map_err(|e| e.to_string()))
}

/// Check if a method is read-only (safe for ReadOnly role)
/// Whether a raw WebSocket request may run alongside others on its connection.
/// Unparseable requests are not read-only; they get their error from the
/// serial path like any other non-read.
pub(crate) fn runs_concurrently(raw: &str) -> bool {
    serde_json::from_str::<Request>(raw).is_ok_and(|request| is_read_only(&request.method))
}

fn is_read_only(method: &str) -> bool {
    // Suffix heuristics catch the vast majority of pure reads without
    // forcing every new endpoint to be enumerated below. `.list` /
    // `.get` were here from the start; `.status` was added after
    // `fs.tpm.status` triggered a refresh-loop on the Filesystems
    // page (its event-bus broadcast classified it as a write because
    // it didn't match any of the read suffixes or the explicit list,
    // every refresh fired another refresh, the page's `isBusy()`
    // progress bar blinked indefinitely). Every `.status` endpoint
    // in the codebase reports state without mutating it
    // (`fs.scrub.status`, `system.update.status`, `apps.status`,
    // `system.ssh.status`, `system.nut.status`, `system.acme.status`,
    // `system.firewall.status`, `system.tls.host_statuses`,
    // `fs.reconcile.status`, …), so this is safe.
    //
    // Carve-outs that must NOT match the suffix heuristics: the registry
    // declares `domain.user.list` / `domain.group.list` as Admin, but their
    // `.list` suffix would otherwise slip them into the universally-allowed
    // read set. They spawn `wbinfo` to enumerate Active Directory principals
    // (users/groups) out of the joined directory, so they are privileged
    // reads gated on Admin, not routine reads. Returning false here defers
    // enforcement to the role check (Admin only), matching the registry.
    if matches!(
        method,
        "domain.user.list"
            | "domain.group.list"
            // Same trap for DC mode: these enumerate the hosted directory
            // and are Admin-gated in the registry — the `.list` suffix must
            // not slip them into the ReadOnly set.
            | "dc.user.list"
            | "dc.group.list"
            | "dc.computer.list"
            // `auth.token.list` returns metadata for ALL API tokens
            // (declared Admin, and `list_api_tokens` self-guards on
            // Role::Admin). Its `.list` suffix would otherwise slip it
            // into the universally-allowed read set — carve it out so
            // the central gate agrees with the impl and the declared
            // role, instead of relying on the inline check alone.
            | "auth.token.list"
            // Registry metadata is Admin-only and its `.list` suffix must not
            // bypass the registry role plus the unscoped-session gate.
            | "apps.registry_credentials.list"
            // Guest-share management is not a general authenticated read.
            // The router also requires an unscoped Operator/Admin session.
            | "guestshare.list"
            | "guestshare.get"
            // `system.custom_config.get` returns the raw contents of the
            // operator's `/etc/nixos/custom.nix` — system-level NixOS config that
            // can hold sensitive settings. Its `.get` suffix would otherwise slip
            // it into the universally-allowed read set; keep it Admin-only.
            | "system.custom_config.get"
            | "system.webui.get"
            // These return container environment, raw Docker metadata,
            // compose source, or notification endpoint details that can
            // contain credentials.
            | "apps.config"
            | "apps.inspect"
            | "apps.compose.get"
            | "notifications.config.get"
            // Global audit records contain other users' identities, client
            // addresses, denied operations, and mutation details.
            | "audit.list"
            // The live-session listing names every signed-in user and their
            // source address — the same class of payload as `audit.list`. Its
            // `.list` suffix must not hand it to a ReadOnly session; the arm
            // additionally narrows it to an unscoped Admin.
            | "system.sessions.list"
    ) {
        return false;
    }
    method.ends_with(".list")
        || method.ends_with(".get")
        || method.ends_with(".status")
        || matches!(
            method,
            "system.info"
                | "system.health"
                | "system.hardware.iommu"
                | "system.hardware.summary"
                // hwmon temperatures/fans/voltages: a pure sysfs read, and the
                // dashboard's sensor card is meant for every management role.
                | "system.sensors"
                | "system.secure_boot.enrollment.status"
                | "system.secure_boot.readiness"
                | "system.passthrough.get"
                | "system.rdma.status"
                | "system.stats"
                | "system.disks"
                | "system.network.get"
                | "system.network.pending"
                | "system.network.nm_preview"
                | "system.logs.units"
                | "system.ssh.status"
                | "system.alerts"
                | "system.settings.get"
                | "system.tuning.get"
                | "system.nut.config.get"
                | "system.nut.apply_status"
                | "system.nut.status"
                | "system.watchdog.config.get"
                | "system.tailscale.get"
                | "system.acme.status"
                | "system.tls.local_ca_root"
                | "system.tls.host_statuses"
                | "system.metrics.history"
                | "system.metrics.prometheus"
                | "alert.rules.list"
                | "device.list"
                | "auth.me"
                | "auth.list_users"
                | "fs.dependents"
                | "fs.locked_dependents"
                | "fs.usage"
                | "fs.scrub.status"
                | "fs.reconcile.status"
                | "bcachefs.usage"
                | "service.protocol.list"
                | "subvolume.list_all"
                | "subvolume.list_dependents"
                | "subvolume.find_by_property"
                | "subvolume.children"
                | "smb.user.list"
                | "smb.group.list"
                | "service.rest_server.config"
                | "service.base_names.get"
                | "system.update.version"
                | "system.update.check"
                | "system.update.check_cached"
                | "backup.secrets_status"
                | "system.update.status"
                | "system.update.build_dir.get"
                | "system.reboot_required"
                | "system.generations.list"
                | "system.version.get"
                | "system.version.tagged_release_notice"
                | "system.log.level"
                | "system.settings.timezones"
                | "audit.mine"
                | "apps.check_ports"
                | "apps.check_devices"
                | "apps.check_volumes"
                | "apps.check_compose"
                | "apps.status"
                // Live CPU / mem / network stats per container.
                // Pure read; the WebUI polls it from the Apps page
                // and ReadOnly users need it for the dashboard to
                // populate.
                | "apps.stats"
                | "apps.logs"
                | "apps.compose.logs"
                | "apps.container.logs"
                | "system.firewall.status"
                | "vm.capabilities"
                | "vm.images.import_info"
                | "firmware.available"
                | "firmware.constraints"
                | "firmware.devices"
                | "apps.inspect_image"
                | "apps.caddy.routes"
                | "apps.ingress.check_conflict"
                | "bcachefs.timestats"
                | "bcachefs.top"
                | "backup.profile.list"
                | "backup.profile.get"
                | "backup.status"
                | "backup.snapshots"
                | "backup.jobs.list"
                | "backup.jobs.get"
                // Browsing a backup snapshot's tree is a read (file names, sizes and
                // structure) — the same class as `backup.snapshots` and
                // `snapshot_files.list`. `backup.browse` does not end in a read
                // suffix, so it must be listed here or the registry's `Any` role and
                // the central gate would disagree.
                | "backup.browse"
                // Run *history* for the task scheduler is a read, even though its
                // `.runs` suffix does not match the `.list`/`.get`/`.status`
                // heuristics. The mutation methods in the same domain
                // (`scheduler.create|update|delete|run`) stay writes.
                | "scheduler.runs"
                // Universal search is a pure read across files, apps and
                // templates. Its name ends in neither the `.list`/`.get`/
                // `.status` suffixes nor a mutation verb, so without this entry
                // only Admin could search — while the registry declares it
                // `Any`, and the arm implements the scope rules itself.
                | "search.universal"
                // Storage usage analysis. `storage_report.start` and
                // `.largest` end in neither `.list`/`.get`/`.status` nor a
                // mutation verb, so without these entries only Admin could scan
                // — while the registry declares all three `Any`. They are reads:
                // a scan inspects names and sizes and writes nothing. The cost is
                // real but bounded (depth / entry / duration caps, two concurrent
                // scans), and "why is my pool full?" is a question every
                // management role asks — ReadOnly can already browse the same
                // names through `/files`.
                | "storage_report.start"
                | "storage_report.largest"
                // `snapshot_policy.preview` computes a plan and deletes nothing,
                // but its name does not match the read suffixes. It must be a
                // read: it is the method an operator is meant to call freely
                // before deciding, and auditing/broadcasting it as a mutation
                // would make the answer look like a change.
                | "snapshot_policy.preview"
                // Asking "do I already have these hashes?" is a read: it
                // returns this account's own index entries and writes nothing.
                // Its name ends in `.duplicates`, which is neither a read suffix
                // nor a mutation verb, so without this entry only Admin could
                // ask — while the registry declares it `Any`, because dedupe is
                // exactly the question a ReadOnly account's phone can ask.
                | "photos.backup.duplicates"
                | "auth.oidc.config_status"
                | "auth.webauthn.config"
                | "auth.webauthn.list"
        )
}

/// Derive the collection name for a mutation method, or None if read-only.
fn collection_for_method(method: &str) -> Option<&'static str> {
    match method {
        "vm.disk.create" => Some("subvolume"),
        m if m.starts_with("fs.") && !is_read_only(m) => Some("filesystem"),
        m if m.starts_with("device.") && !is_read_only(m) => Some("filesystem"),
        m if m.starts_with("subvolume.") && !is_read_only(m) => Some("subvolume"),
        m if m.starts_with("snapshot.") && !is_read_only(m) => Some("snapshot"),
        m if m.starts_with("share.nfs.") && !is_read_only(m) => Some("share.nfs"),
        m if m.starts_with("share.smb.") && !is_read_only(m) => Some("share.smb"),
        m if m.starts_with("share.iscsi.") && !is_read_only(m) => Some("share.iscsi"),
        m if m.starts_with("share.nvmeof.") && !is_read_only(m) => Some("share.nvmeof"),
        m if m.starts_with("service.protocol.") && !is_read_only(m) => Some("protocol"),
        m if m.starts_with("system.settings.") && !is_read_only(m) => Some("settings"),
        m if m.starts_with("system.tuning.") && !is_read_only(m) => Some("tuning"),
        m if m.starts_with("system.nut.") && !is_read_only(m) => Some("nut"),
        m if m.starts_with("system.watchdog.") && !is_read_only(m) => Some("watchdog"),
        m if m.starts_with("system.tailscale.") && !is_read_only(m) => Some("tailscale"),
        m if m.starts_with("alert.") && !is_read_only(m) => Some("alert"),
        m if m.starts_with("scheduler.") && !is_read_only(m) => Some("scheduler"),
        // A retention run deletes snapshots, so the Snapshots page (and the
        // scheduler page's snapshot views) must refresh.
        m if m.starts_with("snapshot_policy.") && !is_read_only(m) => Some("snapshot"),
        _ => None,
    }
}

/// Hard upper bound on the byte length of an audit detail.
///
/// The audit log is append-only (only logrotate trims it), so a caller must not
/// be able to inflate it by posting a huge parameter blob. 200 bytes fits a
/// handful of `key=value` pairs, which is all an auditor needs.
const AUDIT_DETAIL_MAX_BYTES: usize = 200;

/// Appended to a detail that hit [`AUDIT_DETAIL_MAX_BYTES`], so a reader can
/// tell a genuinely short request from a truncated one.
const AUDIT_DETAIL_TRUNCATED: &str = "...[truncated]";

/// Replacement for a parameter value that is credential material.
const AUDIT_DETAIL_REDACTED: &str = "<redacted>";

/// Fragments that mark a parameter name as credential material. Matched
/// case-insensitively as substrings, so `password`, `new_password`,
/// `client_secret`, `api_token`, `public_key` and `passphrase` all redact.
const AUDIT_DETAIL_SECRET_FRAGMENTS: [&str; 6] = [
    "password",
    "secret",
    "token",
    "key",
    "credential",
    "passphrase",
];

/// Extract a human-readable summary from mutation params for audit logging.
///
/// Operations whose params carry one obvious identifier (a subvolume name, a
/// filesystem, a path, ...) record just that identifier — that is what the
/// existing events rely on. Everything else used to record an empty detail, so
/// `system.network.update`, `system.firewall.custom.add/remove`,
/// `system.settings.update` and friends left an audit line saying *that*
/// something changed but not *what*. Those fall back to
/// [`audit_param_summary`].
///
/// Known limit of the identifier fast-path: a method that carries both an
/// identifier and the parameter naming the change (e.g. `fs.device.set_state`
/// with `filesystem` + `state`) still records only the identifier. Capturing
/// that needs a per-method field projection, which is a separate change from
/// this generic fallback.
fn audit_detail(request: &Request) -> String {
    // The dashboard layout is an opaque, per-user document. Summarising it
    // like an ordinary parameter blob would copy view names from one user's
    // dashboard into the shared, append-only audit log — the one place an
    // admin can read content the layout API deliberately keeps private to its
    // owner — and every debounced save would append another slice of it.
    // Record that the layout changed, not what it contained.
    if request.method == "dashboard.layout.set" {
        return "layout".to_string();
    }
    let params = match request.params.as_ref() {
        Some(p) => p,
        None => return String::new(),
    };

    // Try common identifier fields in order of specificity
    for key in [
        "name",
        "username",
        "filesystem",
        "target",
        "id",
        "path",
        "host_path",
    ] {
        if let Some(val) = params.get(key).and_then(|v| v.as_str()) {
            return truncate_audit_detail(val.to_string());
        }
    }

    // For device operations, show the device
    if let Some(val) = params.get("device").and_then(|v| v.as_str()) {
        return truncate_audit_detail(val.to_string());
    }

    // SSH key material is credential material: record a fingerprint so the log
    // can answer "which key was installed" without storing the key itself.
    // R1b: `system.ssh.add_key` used to audit an empty detail, so an operator
    // granting host access left no usable trail.
    if let Some(val) = params.get("key").and_then(|v| v.as_str()) {
        return format!("key_sha256:{}", short_sha256_hex(val));
    }

    // R4: no single identifier to project, so summarize the params instead of
    // recording nothing.
    audit_param_summary(params)
}

/// Compact, deterministic summary of every parameter in a mutation request.
///
/// Pairs are sorted by name, credential material is redacted, and the result is
/// capped at [`AUDIT_DETAIL_MAX_BYTES`]. Returns an empty string when there is
/// nothing to say (`params` absent, not an object, or an empty object), which
/// preserves the previous "no meaningful detail" behaviour for those calls.
fn audit_param_summary(params: &serde_json::Value) -> String {
    let map = match params.as_object() {
        Some(map) => map,
        None => return String::new(),
    };

    let mut pairs: Vec<(String, String)> = map
        .iter()
        .map(|(key, value)| {
            let rendered = if audit_key_is_secret(key) {
                AUDIT_DETAIL_REDACTED.to_string()
            } else {
                audit_value_summary(value)
            };
            (key.clone(), rendered)
        })
        .collect();
    // serde_json's default map is a BTreeMap, but sorting explicitly keeps the
    // ordering independent of that (i.e. also correct if `preserve_order` is
    // ever enabled) and guarantees identical requests produce identical lines.
    pairs.sort_by(|left, right| left.0.cmp(&right.0));

    let summary = pairs
        .iter()
        .map(|(key, rendered)| format!("{key}={rendered}"))
        .collect::<Vec<_>>()
        .join(",");
    truncate_audit_detail(summary)
}

/// Render one parameter value for the summary: plain strings stay unquoted,
/// structured values go through [`sanitize_audit_json`] so nested secrets are
/// redacted too.
fn audit_value_summary(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => text.clone(),
        other => sanitize_audit_json(other).to_string(),
    }
}

/// Recursively redact credential keys inside a structured value, so a nested
/// `{"password": "..."}` cannot slip past the top-level key check.
fn sanitize_audit_json(value: &serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Object(map) => serde_json::Value::Object(
            map.iter()
                .map(|(key, inner)| {
                    let rendered = if audit_key_is_secret(key) {
                        serde_json::Value::String(AUDIT_DETAIL_REDACTED.to_string())
                    } else {
                        sanitize_audit_json(inner)
                    };
                    (key.clone(), rendered)
                })
                .collect(),
        ),
        serde_json::Value::Array(items) => {
            serde_json::Value::Array(items.iter().map(sanitize_audit_json).collect())
        }
        other => other.clone(),
    }
}

/// Whether a parameter name looks like credential material. Over-redaction is
/// intentional: a missing secret in the log is harmless, a leaked one is not.
fn audit_key_is_secret(key: &str) -> bool {
    let lowered = key.to_ascii_lowercase();
    AUDIT_DETAIL_SECRET_FRAGMENTS
        .iter()
        .any(|fragment| lowered.contains(fragment))
}

/// Cap `text` at [`AUDIT_DETAIL_MAX_BYTES`], cutting on a UTF-8 boundary and
/// appending an explicit marker.
fn truncate_audit_detail(mut text: String) -> String {
    if text.len() <= AUDIT_DETAIL_MAX_BYTES {
        return text;
    }
    let keep = AUDIT_DETAIL_MAX_BYTES - AUDIT_DETAIL_TRUNCATED.len();
    let cut = (0..=keep)
        .rev()
        .find(|&index| text.is_char_boundary(index))
        .unwrap_or(0);
    text.truncate(cut);
    text.push_str(AUDIT_DETAIL_TRUNCATED);
    text
}

/// First 16 hex characters of the SHA-256 of `value`, matching the `sha256:`
/// prefix style used for API tokens in `auth.rs`.
fn short_sha256_hex(value: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(value.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(16);
    for byte in digest.iter().take(8) {
        use std::fmt::Write;
        write!(&mut out, "{byte:02x}").unwrap();
    }
    out
}

/// Route a JSON-RPC request to the appropriate handler
pub async fn handle_rpc_request(raw: &str, state: &AppState, session: &Session) -> String {
    let request: Request = match serde_json::from_str(raw) {
        Ok(r) => r,
        Err(_) => {
            let resp = Response::error(
                serde_json::Value::Null,
                ErrorCode::ParseError,
                "Failed to parse JSON-RPC request",
            );
            return serde_json::to_string(&resp).unwrap();
        }
    };

    debug!("RPC call: {} (user: {})", request.method, session.username);

    // Force password change — only allow auth methods until the password is changed
    if session.must_change_password
        && !matches!(
            request.method.as_str(),
            "auth.change_password" | "auth.me" | "auth.logout"
        )
    {
        let resp = Response::error(
            request.id,
            ErrorCode::InternalError,
            "Password change required",
        );
        return serde_json::to_string(&resp).unwrap();
    }

    // Enforce role permissions.
    //
    // ReadOnly used to map to `is_read_only` directly, which meant
    // ReadOnly users couldn't log out or change their own password —
    // both are mutations and so didn't qualify as "read-only". The
    // wider `is_universally_allowed` predicate handles the read-set
    // plus the small set of self-only mutations every authenticated
    // user is allowed.
    let denied = match session.role {
        Role::Admin => false,
        Role::ReadOnly => !is_universally_allowed(&request.method),
        Role::Operator => !is_operator_allowed(&request.method),
        Role::User => !is_user_allowed(&request.method),
    };
    if denied {
        // Record role-based denials so an attempted role-escalation
        // (or a misconfigured client) leaves a trail. Read methods are
        // never denied here (is_universally_allowed covers them), so
        // this can't fire on routine browser polling — every entry
        // represents an intentional mutation the session role couldn't
        // perform.
        crate::auth::audit(
            "permission_denied",
            &session.username,
            session.client_ip.as_deref().unwrap_or("unknown"),
            &format!("method={} role={:?}", request.method, session.role),
        );
        let resp = Response::error(request.id, ErrorCode::InternalError, "Permission denied");
        return serde_json::to_string(&resp).unwrap();
    }

    let t0 = std::time::Instant::now();
    let operation = crate::diagnostics::operation(&request.method);
    let sequence = atnas_common::diagnostics::next_sequence();
    if !request.method.starts_with("system.diagnostics.")
        && let Ok(elapsed) =
            atnas_common::diagnostics::RECEIVED.try_with(|received| received.elapsed())
    {
        atnas_common::diagnostics::record(
            sequence,
            operation,
            "received_to_backend",
            elapsed,
            "ok",
        );
    }
    let response = atnas_common::diagnostics::REQUEST
        .scope((sequence, operation), route(&request, state, session))
        .await;
    let elapsed = t0.elapsed();
    if elapsed.as_millis() > 5000 {
        tracing::error!(
            "RPC very slow: {} took {}ms",
            request.method,
            elapsed.as_millis()
        );
    } else if elapsed.as_millis() > 1000 {
        tracing::warn!(
            "RPC slow: {} took {}ms",
            request.method,
            elapsed.as_millis()
        );
    } else {
        debug!("RPC done: {} in {}ms", request.method, elapsed.as_millis());
    }

    // Audit log + broadcast event on successful mutations
    if response.error.is_none() {
        // Auth mutations are already audited in auth.rs — skip them here
        if !is_read_only(&request.method) && !request.method.starts_with("auth.") {
            let detail = audit_detail(&request);
            crate::auth::audit(
                &request.method,
                &session.username,
                session.client_ip.as_deref().unwrap_or("unknown"),
                &detail,
            );
        }
        if let Some(collection) = collection_for_method(&request.method) {
            let _ = state.events.send(collection.to_string());
        }
    }

    let serialize_start = std::time::Instant::now();
    let mut wire = serde_json::to_string(&response).unwrap();
    let serialization = serialize_start.elapsed();
    // Append the optional transport extension without cloning a potentially
    // large response into serde_json::Value and serializing it a second time.
    wire.pop();
    wire.push_str(",\"_timing\":");
    wire.push_str(&serde_json::to_string(&serde_json::json!({"sequence": sequence, "epoch": crate::diagnostics::epoch(), "backend_ms": t0.elapsed().as_millis() as u64})).unwrap());
    wire.push('}');
    if !request.method.starts_with("system.diagnostics.") {
        atnas_common::diagnostics::record(
            sequence,
            operation,
            "backend",
            t0.elapsed(),
            if response.error.is_some() {
                "error"
            } else {
                "ok"
            },
        );
        atnas_common::diagnostics::record(
            sequence,
            operation,
            "response_serialization",
            serialization,
            "ok",
        );
    }
    wire
}

async fn route(req: &Request, state: &AppState, session: &Session) -> Response {
    // Arm the general task scheduler on the first authenticated request. The
    // scheduler owns its own 30 s poller; `main.rs` (owned by a parallel change
    // this round) will call `scheduler::spawn(state)` at boot, and until then
    // this is what keeps scheduled tasks running after a restart.
    scheduler::ensure_started(state);
    // Each domain module owns a slice of the original 231-arm match. We
    // dispatch by method prefix (one segment at most) — every method we
    // serve has a `<domain>.<rest>` shape, so a single split is enough.
    // Domains that own multiple prefixes (e.g. fs + device) declare so in
    // their `try_route` by accepting both.
    let prefix = req
        .method
        .split_once('.')
        .map(|(p, _)| p)
        .unwrap_or(req.method.as_str());
    let resp = match prefix {
        "auth" => auth::try_route(req, state, session).await,
        "audit" => audit::try_route(req, session).await,
        "alert" | "telemetry" => alerts::try_route(req, state, session).await,
        "notifications" => notifications::try_route(req, session).await,
        "backup" => backup::try_route(req, state, session).await,
        "fs" | "device" => fs::try_route(req, state, session).await,
        "bcachefs" => bcachefs::try_route(req, state, session).await,
        "subvolume" => subvolume::try_route(req, state, session).await,
        // `snapshot.*` also serves `snapshot.lock.*`, so a miss in the snapshot
        // domain falls through to the lock module instead of answering "unknown
        // method".
        "snapshot" => match snapshot::try_route(req, state, session).await {
            Some(response) => Some(response),
            None => snapshot_lock::try_route(req, state, session).await,
        },
        // Snapshot *contents* (browse a past snapshot, restore one entry out of
        // it) is its own domain: it is rooted at the snapshot directory rather
        // than at the subvolume, and it is the only snapshot surface that reads
        // and writes ordinary files.
        "snapshot_files" => snapshot_files::try_route(req, state, session).await,
        // Snapshot *retention*: "keep the last N, thin out the older ones". Its
        // own domain because a policy is keyed on `(filesystem, subvolume)`,
        // outlives any one snapshot, and deletes data on a schedule.
        "snapshot_policy" => snapshot_policy::try_route(req, state, session).await,
        "share" => share::try_route(req, state, session).await,
        "guestshare" => guestshare::try_route(req, state, session).await,
        "jobs" => jobs::try_route(req, state, session).await,
        "smb" => smb::try_route(req, state, session).await,
        "domain" => domain::try_route(req, state, session).await,
        "dc" => dc::try_route(req, state, session).await,
        "service" => service::try_route(req, state, session).await,
        "system" => {
            // `system.alerts` lives in the alerts module; everything else
            // is system. Try alerts first and fall back.
            if req.method == "system.alerts" {
                alerts::try_route(req, state, session).await
            } else if req.method.starts_with("system.notifications.") {
                // "Did the alert reach me?" — delivery history and recorded
                // test sends, an Admin read/mutation of their own.
                notify_history::try_route(req, session).await
            } else if req.method.starts_with("system.sessions.") {
                // Active login sessions. Their own module because the store is
                // `AuthService`'s session vector, not `atnas_system` state.
                sessions::try_route(req, state, session).await
            } else {
                system::try_route(req, state, session).await
            }
        }
        // Per-user dashboard layout (`dashboard.layout.get` / `.set`) is a
        // preference pair served by the system router: it shares that module's
        // settings-adjacent storage and needs no state of its own.
        "dashboard" => system::try_route(req, state, session).await,
        "firmware" => system::try_route(req, state, session).await,
        "vm" => vm::try_route(req, state, session).await,
        "apps" => apps::try_route(req, state, session).await,
        "downloads" => downloads::try_route(req, state, session).await,
        "scheduler" => scheduler::try_route(req, state, session).await,
        // Universal search (`search.universal`): files, apps and templates in
        // one answer. It touches filesystem content, so the arm refuses
        // owner-scoped sessions and confines a filesystem-scoped one to its own
        // filesystem — see `router/search.rs`.
        "search" => search::try_route(req, state, session).await,
        // Storage usage analysis (`storage_report.*`): a job-backed scan of one
        // mounted filesystem. It reads file names and sizes, so it is scoped
        // exactly like `files.search` — owner-scoped refused, filesystem-scoped
        // confined — see `router/storage_report.rs`.
        "storage_report" => storage_report::try_route(req, state, session).await,
        // Photo albums, favourites and phone-backup state (`photos.*`): per-user
        // curation and per-user backup records. Every method in both modules
        // keys its store on `session.username` and never on a parameter, so this
        // needs no domain state and no per-role narrowing beyond what the
        // modules themselves declare — see `crate::photo_albums` and
        // `crate::photo_backup`. Albums are tried first: they own
        // `photos.albums.*` / `photos.favorites.*`, the backup module owns
        // `photos.backup.*`, and both return `None` for anything else.
        "photos" => match crate::photo_albums::try_route(req, session).await {
            Some(response) => Some(response),
            None => crate::photo_backup::try_route(req, session).await,
        },
        _ => None,
    };
    resp.unwrap_or_else(|| {
        Response::error(
            req.id.clone(),
            ErrorCode::MethodNotFound,
            format!("Unknown method: {}", req.method),
        )
    })
}

// ── Helpers ──────────────────────────────────────────────────────

pub(super) fn ok(req: &Request, val: impl serde::Serialize) -> Response {
    Response::success(req.id.clone(), serde_json::to_value(val).unwrap())
}

pub(super) fn err(req: &Request, e: impl std::fmt::Display) -> Response {
    Response::error(req.id.clone(), ErrorCode::InternalError, e.to_string())
}

pub(super) fn invalid(req: &Request, msg: impl std::fmt::Display) -> Response {
    Response::error(
        req.id.clone(),
        ErrorCode::InvalidParams,
        format!("Invalid params: {msg}"),
    )
}

fn require_endpoint_access(
    req: &Request,
    session: &Session,
    access: crate::auth::EndpointAccess,
    reason: &str,
    audit_allowed: bool,
) -> Option<Response> {
    match crate::auth::authorize_session(session, access) {
        Ok(()) => {
            if audit_allowed {
                crate::auth::audit(
                    "root_equivalent_requested",
                    &session.username,
                    session.client_ip.as_deref().unwrap_or("unknown"),
                    &format!("method={} reason={reason}", req.method),
                );
            }
            None
        }
        Err(denied) => {
            crate::auth::audit(
                "permission_denied",
                &session.username,
                session.client_ip.as_deref().unwrap_or("unknown"),
                &format!(
                    "method={} role={:?} reason={reason}",
                    req.method, session.role
                ),
            );
            Some(err(req, denied.message()))
        }
    }
}

/// Gate payloads that turn an otherwise Operator-level method into a
/// root-equivalent operation. Keep this check beside dispatch so every caller
/// gets the same scope enforcement and audit trail.
pub(super) fn require_root_equivalent(
    req: &Request,
    session: &Session,
    reason: &str,
) -> Option<Response> {
    require_endpoint_access(
        req,
        session,
        crate::auth::EndpointAccess::RootEquivalent,
        reason,
        true,
    )
}

/// Gate a sensitive read as root-equivalent without emitting the mutation-style
/// success preflight event. The dispatcher audits the successful RPC once.
pub(super) fn require_root_equivalent_read(
    req: &Request,
    session: &Session,
    reason: &str,
) -> Option<Response> {
    require_endpoint_access(
        req,
        session,
        crate::auth::EndpointAccess::RootEquivalent,
        reason,
        false,
    )
}

pub(super) fn require_unscoped_mutation(
    req: &Request,
    session: &Session,
    reason: &str,
) -> Option<Response> {
    require_endpoint_access(
        req,
        session,
        crate::auth::EndpointAccess::UnscopedMutation,
        reason,
        false,
    )
}

/// Return an error response if the given protocol is not enabled.
pub(super) async fn require_protocol(
    state: &AppState,
    req: &Request,
    proto: atnas_system::protocol::Protocol,
) -> Option<Response> {
    if !state.protocols.is_enabled(proto).await {
        Some(Response::error(
            req.id.clone(),
            ErrorCode::InternalError,
            format!(
                "{} protocol is not enabled — enable it first via service.protocol.enable",
                proto.display_name()
            ),
        ))
    } else {
        None
    }
}

/// Gate an RDMA-transport request (iSER portal, NVMe-oF rdma port) on
/// the per-box RDMA opt-in, and load the transport's kernel module on
/// the way through so a stale unload can't fail the configfs write.
pub(super) async fn require_rdma(req: &Request, module: &str) -> Option<Response> {
    if !atnas_system::rdma::enabled().await {
        return Some(Response::error(
            req.id.clone(),
            ErrorCode::InternalError,
            "RDMA transport is disabled on this box — enable RDMA on the Sharing page first (requires an RDMA-capable NIC)",
        ));
    }
    if let Err(e) = atnas_system::rdma::ensure_module(module).await {
        return Some(Response::error(req.id.clone(), ErrorCode::InternalError, e));
    }
    None
}

#[allow(clippy::result_large_err)]
pub(super) fn require_str<'a>(req: &'a Request, key: &str) -> Result<&'a str, Response> {
    str_param(req, key).ok_or_else(|| {
        Response::error(
            req.id.clone(),
            ErrorCode::InvalidParams,
            format!("Missing required param: {key}"),
        )
    })
}

/// Fetch JSON from the atnas-metrics service.
pub(super) async fn fetch_metrics_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    path: &str,
) -> Result<T, String> {
    let url = format!("{}{path}", crate::METRICS_BASE);
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("metrics service unavailable: {e}"))?
        .error_for_status()
        .map_err(|e| format!("metrics service error: {e}"))?;
    resp.json::<T>()
        .await
        .map_err(|e| format!("metrics parse error: {e}"))
}

/// Check if a block device is already exported by another block protocol.
/// Returns an error message if the device is in use, None if it's free.
pub(super) async fn check_block_device_conflict(
    state: &AppState,
    device_path: &str,
    exclude_protocol: &str,
) -> Option<String> {
    let identity = match state
        .subvolumes
        .block_volume_id_for_device(device_path)
        .await
    {
        Ok(identity) => identity,
        Err(error) => return Some(error.to_string()),
    };
    // Reserve VM disks even while stopped. The shared mutation lock held by
    // callers prevents a simultaneous VM attach and protocol export.
    if exclude_protocol != "vm" {
        let managed = match state.subvolumes.list_all(None, None).await {
            Ok(v) => v,
            Err(e) => return Some(format!("cannot verify VM backing inventory: {e}")),
        };
        let candidate = managed.iter().find(|sv| {
            identity
                .as_ref()
                .is_some_and(|id| sv.block_volume_id.as_ref() == Some(id))
                || sv
                    .block_device
                    .as_deref()
                    .is_some_and(|path| vm::paths_match(path, device_path))
        });
        match state.vms.list_strict().await {
            Ok(vms) => {
                for status in vms {
                    if status.config.disks.iter().any(|disk| {
                        candidate.map_or_else(
                            || {
                                vm::paths_match(
                                    disk.source.as_deref().unwrap_or(&disk.path),
                                    device_path,
                                )
                            },
                            |sv| vm::disk_matches_subvolume(disk, sv),
                        )
                    }) {
                        return Some(format!(
                            "device {device_path} is reserved by VM '{}' (including stopped VMs)",
                            status.config.name
                        ));
                    }
                }
            }
            Err(e) => return Some(format!("cannot verify VM disk usage: {e}")),
        }
    }
    if exclude_protocol != "iscsi" {
        match state.iscsi.list().await {
            Ok(targets) => {
                for target in &targets {
                    for lun in &target.luns {
                        if lun.backstore_path == device_path
                            || identity.as_ref().is_some_and(|identity| {
                                lun.backing_volume.as_ref() == Some(identity)
                            })
                        {
                            return Some(format!(
                                "device {} is already exported via iSCSI (target '{}')",
                                device_path, target.iqn
                            ));
                        }
                    }
                }
            }
            Err(error) => {
                return Some(format!(
                    "cannot verify iSCSI device conflicts because state failed to load: {error}"
                ));
            }
        }
    }

    if exclude_protocol != "nvmeof" {
        match state.nvmeof.list().await {
            Ok(subsystems) => {
                for sub in &subsystems {
                    for ns in &sub.namespaces {
                        if ns.device_path == device_path
                            || identity.as_ref().is_some_and(|identity| {
                                ns.backing_volume.as_ref() == Some(identity)
                            })
                        {
                            return Some(format!(
                                "device {} is already exported via NVMe-oF (subsystem '{}')",
                                device_path, sub.nqn
                            ));
                        }
                    }
                }
            }
            Err(error) => {
                return Some(format!(
                    "cannot verify NVMe-oF device conflicts because state failed to load: {error}"
                ));
            }
        }
    }

    None
}

// ── VM image management ─────────────────────────────────────────

#[derive(serde::Serialize)]
pub(super) struct VmImageListResult {
    subvolume_exists: bool,
    images: Vec<serde_json::Value>,
}

/// List all VM images from `vms/images` directories across all
/// filesystems. The classifier in `vm_disk_import` is the single
/// source of truth for what counts as a VM image — including
/// compressed shapes like `.qcow2.xz`.
pub(super) async fn list_vm_images(state: &AppState) -> VmImageListResult {
    let filesystems = match state.filesystems.list().await {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!("list_vm_images: filesystems.list() failed: {e}");
            Vec::new()
        }
    };
    let mut images = Vec::new();
    let mut subvolume_exists = false;

    for fs in &filesystems {
        if !fs.mounted {
            continue;
        }
        let Some(ref mp) = fs.mount_point else {
            continue;
        };
        let dir = format!("{mp}/vms/images");
        if !std::path::Path::new(&dir).is_dir() {
            continue;
        }
        subvolume_exists = true;

        if let Ok(mut entries) = tokio::fs::read_dir(&dir).await {
            while let Ok(Some(entry)) = entries.next_entry().await {
                let path = entry.path();
                let name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or_default();
                let Some(kind) = crate::vm_disk_import::classify_vm_image(name) else {
                    continue;
                };
                // Skip the hidden tmp files an in-flight decompression
                // leaves behind so they don't pollute the picker.
                if name.starts_with(".atnas-import.") {
                    continue;
                }
                let size = tokio::fs::metadata(&path)
                    .await
                    .map(|m| m.len())
                    .unwrap_or(0);
                images.push(serde_json::json!({
                    "name": name,
                    "path": path.to_string_lossy(),
                    "filesystem": fs.name,
                    "size_bytes": size,
                    "format": kind.format,
                    "compression": kind.compression,
                }));
            }
        }
    }

    VmImageListResult {
        subvolume_exists,
        images,
    }
}

/// Ensure the `vms/images` directory exists on a filesystem. Creates it if missing.
/// Migrates from legacy `.nasty/images` path if present.
pub(super) async fn ensure_images_subvolume(
    state: &AppState,
    filesystem: &str,
) -> Result<String, String> {
    let mount_point = state
        .filesystems
        .get(filesystem)
        .await
        .map_err(|e| e.to_string())?
        .mount_point
        .ok_or_else(|| "filesystem not mounted".to_string())?;

    let images_path = format!("{mount_point}/vms/images");
    let legacy_path = format!("{mount_point}/.nasty/images");

    // Migrate legacy path
    if !std::path::Path::new(&images_path).exists() && std::path::Path::new(&legacy_path).exists() {
        tokio::fs::create_dir_all(format!("{mount_point}/vms"))
            .await
            .map_err(|e| format!("failed to create vms dir: {e}"))?;
        if let Err(e) = tokio::fs::rename(&legacy_path, &images_path).await {
            tracing::warn!(
                "Failed to migrate VM images from {legacy_path}: {e}, using legacy path"
            );
            return Ok(legacy_path);
        }
        tracing::info!("Migrated VM images from {legacy_path} to {images_path}");
    }

    tokio::fs::create_dir_all(&images_path)
        .await
        .map_err(|e| format!("failed to create vms/images: {e}"))?;

    Ok(images_path)
}

// ── Subvolume in-use check ───────────────────────────────────────

fn configured_apps_storage_role(
    config: &atnas_apps::AppsConfig,
    subvolume_path: &str,
) -> Option<&'static str> {
    if config
        .storage_path
        .as_deref()
        .is_some_and(|path| Path::new(path) == Path::new(subvolume_path))
    {
        return Some("Docker storage");
    }
    if config
        .appdata_path
        .as_deref()
        .is_some_and(|path| Path::new(path) == Path::new(subvolume_path))
    {
        return Some("application data storage");
    }
    None
}

/// Check if a subvolume is in use by Apps, a VM, or a sharing service.
/// Returns an error message if in use, None if safe to delete.
pub(super) async fn check_subvolume_in_use(
    state: &AppState,
    filesystem: &str,
    name: &str,
) -> Option<String> {
    let sv = match state.subvolumes.get(filesystem, name, None).await.ok() {
        Some(sv) => sv,
        None => return None,
    };
    let block_device = sv.block_device.as_deref();
    let block_volume_id = sv.block_volume_id.as_ref();
    let subvol_path = &sv.path;

    match atnas_apps::AppsService::load_config_strict() {
        Ok(config) => {
            if let Some(role) = configured_apps_storage_role(&config, subvol_path) {
                return Some(format!(
                    "subvolume is configured as Apps {role}. Disable Apps or move its storage first."
                ));
            }
        }
        Err(error) => {
            return Some(format!(
                "cannot verify Apps storage dependencies because state failed to load: {error}"
            ));
        }
    }
    if state.apps.active_appdata_relocation_path().await.as_deref() == Some(subvol_path) {
        return Some(
            "subvolume is the target of an active appdata relocation. Wait for the move to finish."
                .to_string(),
        );
    }

    // ── Block device checks (VMs, iSCSI, NVMe-oF) ──

    if let Some(bd) = block_device {
        // Check VMs
        if let Ok(vms) = state.vms.list().await {
            for vm in &vms {
                for disk in &vm.config.disks {
                    if disk.path == bd {
                        return Some(format!(
                            "subvolume is in use as a disk by VM '{}'. Detach the disk first.",
                            vm.config.name
                        ));
                    }
                }
            }
        }
    }

    // Sharing state persists immutable block identities, so these checks remain
    // valid even while the backing volume is detached or loop numbers changed.
    match state.iscsi.list().await {
        Ok(targets) => {
            for target in &targets {
                for lun in &target.luns {
                    if block_device.is_some_and(|device| lun.backstore_path == device)
                        || block_volume_id
                            .is_some_and(|identity| lun.backing_volume.as_ref() == Some(identity))
                    {
                        return Some(format!(
                            "subvolume is in use by iSCSI target '{}'. Delete the target first.",
                            target.iqn
                        ));
                    }
                }
            }
        }
        Err(error) => {
            return Some(format!(
                "cannot verify iSCSI dependencies because state failed to load: {error}"
            ));
        }
    }

    match state.nvmeof.list().await {
        Ok(subsystems) => {
            for subsys in &subsystems {
                for ns in &subsys.namespaces {
                    if block_device.is_some_and(|device| ns.device_path == device)
                        || block_volume_id
                            .is_some_and(|identity| ns.backing_volume.as_ref() == Some(identity))
                    {
                        return Some(format!(
                            "subvolume is in use by NVMe-oF subsystem '{}'. Delete the subsystem first.",
                            subsys.nqn
                        ));
                    }
                }
            }
        }
        Err(error) => {
            return Some(format!(
                "cannot verify NVMe-oF dependencies because state failed to load: {error}"
            ));
        }
    }

    // ── Path-based checks (NFS, SMB shares) ──

    if let Ok(nfs_shares) = state.nfs.list().await {
        for share in &nfs_shares {
            if share.path == *subvol_path || share.path.starts_with(&format!("{subvol_path}/")) {
                return Some(format!(
                    "subvolume is shared via NFS (path: {}). Delete the NFS share first.",
                    share.path
                ));
            }
        }
    }

    if let Ok(smb_shares) = state.smb.list().await {
        for share in &smb_shares {
            if share.path == *subvol_path || share.path.starts_with(&format!("{subvol_path}/")) {
                return Some(format!(
                    "subvolume is shared via SMB as '{}'. Delete the SMB share first.",
                    share.name
                ));
            }
        }
    }

    None
}

/// Check if a filesystem has any subvolumes with dependencies that would prevent destruction.
pub(super) async fn check_filesystem_in_use(state: &AppState, name: &str) -> Option<String> {
    // Get all subvolumes on this filesystem
    let subvols = match state.subvolumes.list_all(None, None).await {
        Ok(subvols) => subvols,
        Err(error) => {
            return Some(format!(
                "filesystem '{name}' cannot be destroyed: cannot verify subvolume dependencies: {error}"
            ));
        }
    };
    let fs_subvols: Vec<_> = subvols.iter().filter(|sv| sv.filesystem == name).collect();

    // Check each subvolume for dependencies
    for sv in &fs_subvols {
        if let Some(reason) = check_subvolume_in_use(state, name, &sv.name).await {
            return Some(format!(
                "filesystem '{}' cannot be destroyed: subvolume '{}' is in use — {}",
                name, sv.name, reason
            ));
        }
    }

    match atnas_apps::AppsService::load_config_strict() {
        Ok(config) => {
            let filesystem_path = Path::new("/fs").join(name);
            if [
                config.storage_path.as_deref(),
                config.appdata_path.as_deref(),
            ]
            .into_iter()
            .flatten()
            .any(|path| Path::new(path).starts_with(&filesystem_path))
            {
                return Some(format!(
                    "filesystem '{name}' cannot be destroyed: configured Apps storage is on this filesystem. Disable Apps or move its storage first."
                ));
            }
            if state
                .apps
                .active_appdata_relocation_path()
                .await
                .is_some_and(|path| Path::new(&path).starts_with(&filesystem_path))
            {
                return Some(format!(
                    "filesystem '{name}' cannot be destroyed: it contains an active appdata relocation target. Wait for the move to finish."
                ));
            }
        }
        Err(error) => {
            return Some(format!(
                "filesystem '{name}' cannot be destroyed: cannot verify Apps storage dependencies: {error}"
            ));
        }
    }

    None
}

// ── VM storage integration ──────────────────────────────────────

/// Resolve VM disk paths to filesystem/subvolume pairs by matching
/// against all block subvolumes' attached loop devices.
pub(super) async fn resolve_vm_disks(
    state: &AppState,
    vm: &atnas_vm::VmConfig,
) -> Vec<atnas_vm::VmDiskSubvolume> {
    let all_subvols = state
        .subvolumes
        .list_all(None, None)
        .await
        .unwrap_or_default();
    let mut resolved = Vec::new();
    for disk in &vm.disks {
        for sv in &all_subvols {
            if let Some(ref bd) = sv.block_device
                && bd == &disk.path
            {
                resolved.push(atnas_vm::VmDiskSubvolume {
                    filesystem: sv.filesystem.clone(),
                    subvolume: sv.name.clone(),
                    device: disk.path.clone(),
                });
                break;
            }
        }
    }
    resolved
}

/// Snapshot all block subvolumes belonging to a VM.
pub(super) async fn vm_snapshot(
    state: &AppState,
    req: &atnas_vm::SnapshotVmRequest,
    filesystem_filter: Option<&str>,
    owner_filter: Option<&str>,
) -> Result<Vec<atnas_vm::VmDiskSubvolume>, String> {
    let vm_status = state.vms.get(&req.id).await.map_err(|e| e.to_string())?;
    let disks = resolve_vm_disks(state, &vm_status.config).await;

    if disks.is_empty() {
        return Err("no block subvolumes found for this VM".to_string());
    }

    for disk in &disks {
        if filesystem_filter.is_some_and(|filesystem| filesystem != disk.filesystem) {
            return Err("access denied".to_string());
        }
        state
            .subvolumes
            .get(&disk.filesystem, &disk.subvolume, owner_filter)
            .await
            .map_err(|e| e.to_string())?;
        atnas_storage::subvolume::validate_snapshot_name(&disk.subvolume, &req.name)
            .map_err(|e| e.to_string())?;
    }

    // VM should ideally be stopped or paused for consistent snapshots
    if vm_status.running {
        // Send sync to guest via QMP if possible (best-effort)
        let _ = atnas_vm::qmp::execute(
            &format!("/run/atnas/vm/{}.qmp", req.id),
            "guest-fsfreeze-freeze",
            None,
        )
        .await;
    }

    for disk in &disks {
        let snap_req = atnas_storage::subvolume::CreateSnapshotRequest {
            filesystem: disk.filesystem.clone(),
            subvolume: disk.subvolume.clone(),
            name: req.name.clone(),
            read_only: Some(true),
        };
        state
            .snapshots
            .create(snap_req, owner_filter)
            .await
            .map_err(|e| {
                format!(
                    "failed to snapshot {}/{}: {e}",
                    disk.filesystem, disk.subvolume
                )
            })?;
    }

    // Thaw if we froze
    if vm_status.running {
        let _ = atnas_vm::qmp::execute(
            &format!("/run/atnas/vm/{}.qmp", req.id),
            "guest-fsfreeze-thaw",
            None,
        )
        .await;
    }

    Ok(disks)
}

/// Clone a VM: create a new VM config with COW-cloned disk subvolumes.
pub(super) async fn vm_clone(
    state: &AppState,
    req: &atnas_vm::CloneVmRequest,
) -> Result<atnas_vm::VmConfig, String> {
    let vm_status = state.vms.get(&req.id).await.map_err(|e| e.to_string())?;

    if vm_status.running {
        return Err("stop the VM before cloning".to_string());
    }

    let disks = resolve_vm_disks(state, &vm_status.config).await;

    let clone_names = disks
        .iter()
        .map(|disk| {
            let name = format!("{}-{}", disk.subvolume, req.new_name);
            atnas_storage::subvolume::validate_subvolume_name(&name)
                .map(|()| name)
                .map_err(|e| e.to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;

    // Clone each block subvolume
    let mut new_disks = Vec::new();
    for (disk, clone_name) in disks.iter().zip(clone_names) {
        let clone_req = atnas_storage::subvolume::CloneSubvolumeRequest {
            filesystem: disk.filesystem.clone(),
            name: disk.subvolume.clone(),
            new_name: clone_name.clone(),
        };
        let cloned = state
            .subvolumes
            .clone_subvolume(clone_req, None)
            .await
            .map_err(|e| {
                format!(
                    "failed to clone {}/{}: {e}",
                    disk.filesystem, disk.subvolume
                )
            })?;

        new_disks.push(atnas_vm::VmDisk {
            path: cloned.block_device.unwrap_or_default(),
            // Captured from the fresh loop device by VmService::create
            // (which runs backfill_disk_sources) so the clone survives a
            // reboot the same way (#592).
            source: None,
            interface: "virtio".to_string(),
            readonly: false,
            cache: None,
            aio: None,
            discard: None,
            iops_rd: None,
            iops_wr: None,
        });
    }

    // Create new VM config based on the source, with cloned disks
    let src = &vm_status.config;
    let create_req = atnas_vm::CreateVmRequest {
        name: req.new_name.clone(),
        cpus: Some(src.cpus),
        memory_mib: Some(src.memory_mib),
        disks: if new_disks.is_empty() {
            None
        } else {
            Some(new_disks)
        },
        networks: Some(src.networks.clone()),
        passthrough_devices: None, // Don't clone passthrough — can't share devices
        usb_devices: None,         // Same reasoning — only one VM at a time can own a USB device
        cdroms: None,
        boot_iso: None,
        boot_order: Some(src.boot_order.clone()),
        uefi: Some(src.uefi),
        description: Some(format!("Clone of {}", src.name)),
        autostart: Some(false),
    };

    state
        .vms
        .create(create_req)
        .await
        .map_err(|e| e.to_string())
}

/// Evaluate the full alert ruleset against live system state and return any
/// firing alerts. Used by both the `system.alerts` RPC handler (which adds a
/// 20s cache for cheap WebUI polling) and the background notifier in
/// `spawn_alert_notifier` (which previously depended on a browser polling to
/// populate that same cache — meaning alerts only fired when an admin had
/// the dashboard open).
///
/// Errors fetching individual signals are swallowed and the corresponding
/// alert family is treated as "no data" so a metrics-service blip doesn't
/// silence everything else.
pub(crate) async fn evaluate_active_alerts(
    state: &AppState,
) -> (Vec<atnas_system::alerts::AlertOccurrence>, u64) {
    let _guard = state.alerts.lock_evaluation().await;
    let alerts = evaluate_active_alerts_inner(state).await;
    (alerts, state.alerts.revision())
}

pub(crate) async fn acknowledge_active_alert(
    state: &AppState,
    instance_id: &str,
    username: &str,
) -> Result<atnas_system::alerts::AlertAcknowledgement, String> {
    let _guard = state.alerts.lock_evaluation().await;
    let active = evaluate_active_alerts_inner(state).await;
    if !active.iter().any(|alert| alert.instance_id == instance_id) {
        return Err("alert is no longer active".into());
    }
    state.alerts.acknowledge(instance_id, username).await
}

#[derive(Default)]
struct AlertCoverage {
    unavailable_metrics: std::collections::HashSet<atnas_system::alerts::AlertMetric>,
    unavailable_sources: std::collections::HashSet<(atnas_system::alerts::AlertMetric, String)>,
    observed_smart_attributes: std::collections::HashMap<String, std::collections::HashSet<u32>>,
}

impl AlertCoverage {
    fn mark_metric(&mut self, metric: atnas_system::alerts::AlertMetric) {
        self.unavailable_metrics.insert(metric);
    }

    fn mark_source(
        &mut self,
        metric: atnas_system::alerts::AlertMetric,
        source: impl Into<String>,
    ) {
        self.unavailable_sources.insert((metric, source.into()));
    }

    fn observe_smart_attributes(
        &mut self,
        source: String,
        attribute_ids: impl Iterator<Item = u32>,
    ) {
        self.observed_smart_attributes
            .insert(source, attribute_ids.collect());
    }

    fn is_observed(&self, alert: &atnas_system::alerts::ActiveAlert) -> bool {
        if self.unavailable_metrics.contains(&alert.metric) {
            return false;
        }
        let source = if alert.metric == atnas_system::alerts::AlertMetric::SmartAttribute {
            alert
                .source
                .rsplit_once('#')
                .map_or(alert.source.as_str(), |(device, _)| device)
        } else {
            &alert.source
        };
        if self
            .unavailable_sources
            .contains(&(alert.metric.clone(), source.to_string()))
        {
            return false;
        }
        if alert.metric == atnas_system::alerts::AlertMetric::SmartAttribute
            && let Some(observed) = self.observed_smart_attributes.get(source)
        {
            return alert
                .source
                .rsplit_once('#')
                .and_then(|(_, id)| id.parse().ok())
                .is_some_and(|id| observed.contains(&id));
        }
        true
    }
}

pub(crate) async fn evaluate_active_alerts_inner(
    state: &AppState,
) -> Vec<atnas_system::alerts::AlertOccurrence> {
    use atnas_system::alerts;

    let backup_failures: Vec<alerts::BackupFailure> = state
        .backups
        .list_profiles()
        .await
        .into_iter()
        .filter_map(|profile| {
            let last_run = profile.last_run?;
            (!last_run.success).then_some(alerts::BackupFailure {
                profile_id: profile.id,
                profile_name: profile.name,
                timestamp: last_run.timestamp,
                message: last_run.message,
            })
        })
        .collect();

    // System stats — required for CPU/memory/temp rules. If the metrics
    // service is down, evaluating those rules without data is meaningless;
    // return an empty alert set rather than fabricating false positives.
    let stats =
        match fetch_metrics_json::<atnas_system::SystemStats>(&state.metrics_client, "/api/stats")
            .await
        {
            Ok(v) => v,
            Err(e) => {
                tracing::warn!("alert evaluation: stats fetch failed: {e}");
                let active = state
                    .alerts
                    .evaluate_backup_failures(&backup_failures)
                    .await;
                return state
                    .alerts
                    .reconcile_active(active, |alert| {
                        alert.metric == alerts::AlertMetric::BackupFailure
                    })
                    .await;
            }
        };

    let mut coverage = AlertCoverage::default();

    let filesystems = match state.filesystems.list().await {
        Ok(v) => v,
        Err(e) => {
            for metric in [
                alerts::AlertMetric::FsUsagePercent,
                alerts::AlertMetric::BcachefsDegraded,
                alerts::AlertMetric::BcachefsDeviceError,
                alerts::AlertMetric::BcachefsDeviceState,
                alerts::AlertMetric::BcachefsIOErrors,
                alerts::AlertMetric::BcachefsScrubErrors,
                alerts::AlertMetric::BcachefsReconcileStalled,
            ] {
                coverage.mark_metric(metric);
            }
            tracing::warn!(
                "alert evaluation: filesystems.list() failed: {e} — \
                 fs-level alerts will be skipped this cycle"
            );
            Vec::new()
        }
    };
    let disk_health: Vec<atnas_system::DiskHealth> = if state
        .protocols
        .is_enabled(atnas_system::protocol::Protocol::Smart)
        .await
    {
        match fetch_metrics_json(&state.metrics_client, "/api/disks").await {
            Ok(disks) => disks,
            Err(e) => {
                for metric in [
                    alerts::AlertMetric::DiskTemperature,
                    alerts::AlertMetric::SmartHealth,
                    alerts::AlertMetric::SmartAttribute,
                ] {
                    coverage.mark_metric(metric);
                }
                tracing::warn!(
                    "alert evaluation: disk metrics fetch failed: {e} — \
                     SMART alerts will retain their last known state"
                );
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };

    for disk in &disk_health {
        let label = match &disk.transport {
            Some(transport) => format!("{} [{}]", disk.device, transport),
            None => disk.device.clone(),
        };
        if disk.temperature_c.is_none() {
            coverage.mark_source(alerts::AlertMetric::DiskTemperature, label.clone());
        }
        if disk.smart_status == "UNAVAILABLE" {
            coverage.mark_source(alerts::AlertMetric::SmartHealth, label.clone());
            coverage.mark_source(alerts::AlertMetric::SmartAttribute, label);
        } else if disk.rotational.is_none()
            || (disk.rotational == Some(true) && disk.attributes.is_empty())
        {
            coverage.mark_source(alerts::AlertMetric::SmartAttribute, label);
        } else if disk.rotational == Some(true) {
            coverage.observe_smart_attributes(
                label,
                disk.attributes.iter().map(|attribute| attribute.id),
            );
        }
    }

    let fs_usage_list: Vec<alerts::FsUsage> = filesystems
        .iter()
        .map(|p| alerts::FsUsage {
            name: p.name.clone(),
            used_bytes: p.used_bytes,
            total_bytes: p.total_bytes,
        })
        .collect();

    let disk_summary: Vec<alerts::DiskHealthSummary> = disk_health
        .into_iter()
        .map(|d| {
            // Pre-filter the critical-attribute set here so the alert
            // evaluator stays a pure data-in / data-out function with
            // no knowledge of attribute IDs. Skip when the drive's
            // SMART is UNAVAILABLE — `attributes` is empty by
            // construction in that case, but the filter still costs
            // a closure allocation per attribute and per drive, so
            // the early-out matters when N drives × ~30 attributes.
            // Gate the critical-attribute set to spinning disks — the
            // table is HDD failure data and false-fires on SSDs (#503).
            // See alerts::collect_critical_ata_attrs.
            let critical_attrs_with_value =
                alerts::collect_critical_ata_attrs(&d.smart_status, d.rotational, &d.attributes);
            alerts::DiskHealthSummary {
                device: d.device,
                transport: d.transport,
                temperature_c: d.temperature_c,
                disk_type: alerts::DiskType::from_smart(
                    d.nvme.is_some() || d.native_interface.as_deref() == Some("nvme"),
                    d.rotational,
                ),
                health_passed: d.health_passed,
                smart_status: d.smart_status,
                critical_attrs_with_value,
            }
        })
        .collect();

    // Run bcachefs health checks for every mounted filesystem in parallel.
    let mut health_tasks = tokio::task::JoinSet::new();
    for fs in filesystems.iter().filter(|fs| fs.mounted) {
        let fs_service = state.filesystems.clone();
        let fs = fs.clone();
        health_tasks.spawn(async move {
            let degraded = fs.options.degraded.unwrap_or(false);
            let devices: Vec<alerts::BcachefsDeviceHealth> = fs
                .devices
                .iter()
                .map(|d| alerts::BcachefsDeviceHealth {
                    path: d.path.clone(),
                    state: d.state.clone().unwrap_or_else(|| "rw".into()),
                    has_errors: d.has_data.as_deref().is_some_and(|s| s.contains("error")),
                })
                .collect();

            let (io_error_count, scrub_result, reconcile_result) = tokio::join!(
                read_bcachefs_error_count(&fs.uuid),
                fs_service.scrub_status(&fs.name),
                fs_service.reconcile_status(&fs.name),
            );
            let mut unavailable = Vec::new();
            if !io_error_count.1 {
                unavailable.push(alerts::AlertMetric::BcachefsIOErrors);
            }
            if scrub_result.is_err() {
                unavailable.push(alerts::AlertMetric::BcachefsScrubErrors);
            }

            let scrub_errors = match scrub_result {
                Ok(s) => {
                    s.last_error_kind.is_some()
                        || matches!(
                            s.last_outcome,
                            Some(atnas_storage::filesystem::ScrubOutcome::Errors)
                        )
                }
                Err(_) => false,
            };

            let reconcile_stalled = match reconcile_result {
                // An operator-disabled reconcile is expected to sit on
                // pending work indefinitely — never a stall (#487).
                Ok(s) if s.enabled => {
                    let sample = alerts::parse_reconcile_sample(&s.raw);
                    let progress = if sample.pending.is_some() && !sample.active {
                        read_reconcile_progress(&fs.uuid).await
                    } else {
                        ReconcileProgressSample::Unavailable
                    };
                    if sample.pending.is_some()
                        && !sample.active
                        && progress == ReconcileProgressSample::Unavailable
                    {
                        unavailable.push(alerts::AlertMetric::BcachefsReconcileStalled);
                    }
                    reconcile_stall_check(&fs.name, &sample, progress)
                }
                Ok(_) => {
                    clear_reconcile_tracker(&fs.name);
                    false
                }
                Err(_) => {
                    unavailable.push(alerts::AlertMetric::BcachefsReconcileStalled);
                    clear_reconcile_tracker(&fs.name);
                    false
                }
            };

            (
                alerts::BcachefsHealth {
                    fs_name: fs.name.clone(),
                    degraded,
                    devices,
                    io_error_count: io_error_count.0,
                    scrub_errors,
                    reconcile_stalled,
                },
                unavailable,
            )
        });
    }
    let mut bcachefs_health = Vec::new();
    while let Some(result) = health_tasks.join_next().await {
        if let Ok((health, unavailable)) = result {
            for metric in unavailable {
                coverage.mark_source(metric, health.fs_name.clone());
            }
            bcachefs_health.push(health);
        } else {
            for metric in [
                alerts::AlertMetric::BcachefsDegraded,
                alerts::AlertMetric::BcachefsDeviceError,
                alerts::AlertMetric::BcachefsDeviceState,
                alerts::AlertMetric::BcachefsIOErrors,
                alerts::AlertMetric::BcachefsScrubErrors,
                alerts::AlertMetric::BcachefsReconcileStalled,
            ] {
                coverage.mark_metric(metric);
            }
        }
    }

    // Kernel error counters from the metrics service.
    let kernel_summary: atnas_common::metrics_types::KernelErrorSummary =
        match fetch_metrics_json(&state.metrics_client, "/api/kernel_errors").await {
            Ok(summary) => summary,
            Err(e) => {
                coverage.mark_metric(alerts::AlertMetric::KernelErrors);
                tracing::warn!(
                    "alert evaluation: kernel metrics fetch failed: {e} — \
                     kernel alerts will retain their last known state"
                );
                Default::default()
            }
        };
    let kernel_alert = alerts::KernelErrorAlert {
        total_count: kernel_summary.total_count,
        categories: kernel_summary
            .by_category
            .iter()
            .map(|c| c.category.clone())
            .collect(),
    };

    let mut certificates = Vec::new();
    let (certificate_statuses, certificate_inventory_complete) =
        atnas_system::settings::list_host_tls_statuses_with_coverage().await;
    if !certificate_inventory_complete {
        coverage.mark_metric(alerts::AlertMetric::CertificateExpiryDays);
        coverage.mark_metric(alerts::AlertMetric::CertificateRenewalFailure);
    }
    for status in certificate_statuses {
        // Direct-IP access uses Caddy's short-lived internal CA and is
        // intentionally excluded from public ACME expiry alerts.
        if status.host.parse::<std::net::IpAddr>().is_ok() {
            continue;
        }
        if status.expires_in_days.is_none() {
            coverage.mark_source(
                alerts::AlertMetric::CertificateExpiryDays,
                status.host.clone(),
            );
        }
        if !status.renewal_observed {
            coverage.mark_source(
                alerts::AlertMetric::CertificateRenewalFailure,
                status.host.clone(),
            );
        }
        certificates.push(alerts::CertificateHealth {
            host: status.host,
            expires_in_days: status.expires_in_days,
            renewal_error: status.renewal_error,
        });
    }

    let (mut active, unavailable_disk_metrics) = state
        .alerts
        .evaluate(
            &stats,
            &fs_usage_list,
            &disk_summary,
            &bcachefs_health,
            &kernel_alert,
            &certificates,
        )
        .await;
    active.extend(
        state
            .alerts
            .evaluate_backup_failures(&backup_failures)
            .await,
    );
    for metric in unavailable_disk_metrics {
        coverage.mark_metric(metric);
    }

    // Mount failures recorded at boot stay live until the engine is
    // restarted. Enrich the alert with current state: a locked
    // encrypted FS gets a "unlock to mount" message instead of the
    // generic "check disk connectivity" hint, since the user can
    // recover from this through the WebUI without touching cables
    // or logs (issue #87). Filesystems that have since been mounted
    // by the user drop out entirely.
    let mount_failures = state.mount_failures.lock().await;
    if !mount_failures.is_empty() {
        let current_fses = match state.filesystems.list().await {
            Ok(v) => v,
            Err(e) => {
                for name in mount_failures.iter() {
                    coverage.mark_source(alerts::AlertMetric::BcachefsDegraded, name.clone());
                }
                tracing::warn!(
                    "mount-failure alert enrichment: filesystems.list() failed: {e} — \
                     using empty fs set, alerts may show stale state"
                );
                Vec::new()
            }
        };
        for name in mount_failures.iter() {
            let fs = current_fses.iter().find(|f| &f.name == name);
            // Already mounted (user fixed it via UI) — drop the alert.
            if fs.is_some_and(|f| f.mounted) {
                continue;
            }
            let (rule_name, severity, message) = match fs {
                Some(f) if f.options.encrypted == Some(true) => (
                    "Encrypted filesystem locked",
                    alerts::AlertSeverity::Warning,
                    format!("Filesystem \"{name}\" is encrypted and locked — unlock it to mount."),
                ),
                _ => (
                    "Filesystem failed to mount",
                    alerts::AlertSeverity::Critical,
                    format!(
                        "Filesystem \"{name}\" failed to mount after boot. Check disk connectivity and logs."
                    ),
                ),
            };
            active.push(alerts::ActiveAlert {
                rule_id: "mount-failure".into(),
                rule_name: rule_name.into(),
                severity,
                metric: alerts::AlertMetric::BcachefsDegraded,
                message,
                current_value: 1.0,
                threshold: 0.0,
                source: name.clone(),
            });
        }
    }
    drop(mount_failures);

    state
        .alerts
        .reconcile_active(active, |alert| coverage.is_observed(alert))
        .await
}

/// How long reconcile must have pending work with no pending-counter or
/// `moving_ctxts` progress before it counts as stalled (#487, #735). Generous
/// on purpose: bcachefs paces background work in throttled bursts with long
/// `waiting` gaps, and a heavily-loaded pool can legitimately go many minutes
/// without the counters moving.
const RECONCILE_STALL_WINDOW: std::time::Duration = std::time::Duration::from_secs(30 * 60);
const RECONCILE_PROGRESS_READ_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(1);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ReconcileProgress {
    keys_moved: u64,
    bytes_seen: u64,
    bytes_moved: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ReconcileProgressSample {
    Available(Option<ReconcileProgress>),
    Unavailable,
}

#[derive(Debug)]
struct ReconcileTrackerEntry {
    pending: String,
    progress: ReconcileProgressSample,
    unchanged_since: std::time::Instant,
}

/// Per-filesystem pending and real movement counters, plus when both were
/// last observed to change. Process-lifetime state for the stall detector;
/// an engine restart just restarts the window.
static RECONCILE_STALL_TRACKER: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, ReconcileTrackerEntry>>,
> = std::sync::LazyLock::new(Default::default);
static RECONCILE_PROGRESS_READS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashSet<String>>,
> = std::sync::LazyLock::new(Default::default);

struct ReconcileProgressReadGuard {
    uuid: String,
}

impl ReconcileProgressReadGuard {
    fn acquire(uuid: &str) -> Option<Self> {
        let mut reads = RECONCILE_PROGRESS_READS.lock().unwrap();
        reads.insert(uuid.to_string()).then(|| Self {
            uuid: uuid.to_string(),
        })
    }
}

impl Drop for ReconcileProgressReadGuard {
    fn drop(&mut self) {
        RECONCILE_PROGRESS_READS.lock().unwrap().remove(&self.uuid);
    }
}

fn reconcile_progress(
    contexts: &[atnas_storage::filesystem::MoveCtx],
) -> Option<ReconcileProgress> {
    let mut progress = None;
    for context in contexts
        .iter()
        .filter(|context| context.kind == "reconcile")
    {
        let aggregate = progress.get_or_insert(ReconcileProgress {
            keys_moved: 0,
            bytes_seen: 0,
            bytes_moved: 0,
        });
        aggregate.keys_moved = aggregate.keys_moved.saturating_add(context.keys_moved);
        aggregate.bytes_seen = aggregate.bytes_seen.saturating_add(context.bytes_seen);
        aggregate.bytes_moved = aggregate.bytes_moved.saturating_add(context.bytes_moved);
    }
    progress
}

async fn read_reconcile_progress(uuid: &str) -> ReconcileProgressSample {
    let Some(guard) = ReconcileProgressReadGuard::acquire(uuid) else {
        return ReconcileProgressSample::Unavailable;
    };
    let path = format!(
        "{}/internal/moving_ctxts",
        atnas_storage::filesystem::fs_sysfs_dir(uuid)
    );
    let read = tokio::task::spawn_blocking(move || {
        let _guard = guard;
        std::fs::read_to_string(path)
    });
    match tokio::time::timeout(RECONCILE_PROGRESS_READ_TIMEOUT, read).await {
        Ok(Ok(Ok(raw))) => ReconcileProgressSample::Available(reconcile_progress(
            &atnas_storage::filesystem::parse_moving_ctxts(&raw),
        )),
        // Older kernels without moving_ctxts retain the legacy pending-only
        // detector. Other failures are unknown rather than proof of no progress.
        Ok(Ok(Err(error))) if error.kind() == std::io::ErrorKind::NotFound => {
            ReconcileProgressSample::Available(None)
        }
        Ok(Ok(Err(_))) | Ok(Err(_)) | Err(_) => ReconcileProgressSample::Unavailable,
    }
}

/// Stall decision for one reconcile sample (#487, #735): pending work exists,
/// the thread isn't actively progressing, and neither the pending counters nor
/// `internal/moving_ctxts` progress has changed for the full window.
fn reconcile_stall_check(
    fs_name: &str,
    sample: &atnas_system::alerts::ReconcileSample,
    progress: ReconcileProgressSample,
) -> bool {
    reconcile_stall_check_at(
        fs_name,
        sample,
        progress,
        std::time::Instant::now(),
        RECONCILE_STALL_WINDOW,
    )
}

fn reconcile_stall_check_at(
    fs_name: &str,
    sample: &atnas_system::alerts::ReconcileSample,
    progress: ReconcileProgressSample,
    now: std::time::Instant,
    window: std::time::Duration,
) -> bool {
    let mut tracker = RECONCILE_STALL_TRACKER.lock().unwrap();
    let Some(fingerprint) = sample.pending.as_ref().filter(|_| !sample.active) else {
        tracker.remove(fs_name);
        return false;
    };
    match tracker.get_mut(fs_name) {
        Some(previous) if previous.pending != *fingerprint => {
            previous.pending = fingerprint.clone();
            previous.progress = progress;
            previous.unchanged_since = now;
            false
        }
        Some(previous) => match progress {
            ReconcileProgressSample::Unavailable => false,
            _ if previous.progress == progress => {
                now.saturating_duration_since(previous.unchanged_since) >= window
            }
            _ => {
                previous.progress = progress;
                previous.unchanged_since = now;
                false
            }
        },
        None => {
            tracker.insert(
                fs_name.to_string(),
                ReconcileTrackerEntry {
                    pending: fingerprint.clone(),
                    progress,
                    unchanged_since: now,
                },
            );
            false
        }
    }
}

fn clear_reconcile_tracker(fs_name: &str) {
    RECONCILE_STALL_TRACKER.lock().unwrap().remove(fs_name);
}

/// Read bcachefs error counters from sysfs. The completeness flag prevents a
/// partial zero from resolving an alert while retaining any confirmed errors.
pub(super) async fn read_bcachefs_error_count(uuid: &str) -> (u64, bool) {
    let counters_dir = format!("{}/counters", atnas_storage::filesystem::fs_sysfs_dir(uuid));
    let mut total = 0u64;
    let mut complete = true;
    for name in ["io_read_errors", "io_write_errors", "io_checksum_errors"] {
        let path = format!("{counters_dir}/{name}");
        match tokio::fs::read_to_string(&path).await {
            Ok(value) => match value.trim().parse::<u64>() {
                Ok(value) => total += value,
                Err(_) => complete = false,
            },
            Err(_) => complete = false,
        }
    }
    (total, complete)
}

#[cfg(test)]
mod tests {
    use super::{
        AUDIT_DETAIL_MAX_BYTES, AUDIT_DETAIL_REDACTED, AUDIT_DETAIL_TRUNCATED, AlertCoverage,
        ReconcileProgress, ReconcileProgressSample, audit_detail, clear_reconcile_tracker,
        collection_for_method, configured_apps_storage_role, is_operator_allowed, is_read_only,
        is_universally_allowed, is_user_allowed, reconcile_progress, reconcile_stall_check_at,
        runs_concurrently,
    };

    #[test]
    fn ssh_key_add_audits_a_fingerprint_not_the_key() {
        // R1b: installing a root SSH key must leave an identifiable trail. The
        // audit detail carries a hash prefix so the log answers "which key was
        // installed" without storing credential material.
        let key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyMaterial operator@laptop";
        let req = atnas_common::Request {
            jsonrpc: "2.0".into(),
            method: "system.ssh.add_key".into(),
            params: Some(serde_json::json!({ "key": key })),
            id: serde_json::json!(1),
        };
        let detail = audit_detail(&req);
        assert!(
            detail.starts_with("key_sha256:"),
            "expected a fingerprint, got {detail:?}"
        );
        assert_eq!(detail.len(), "key_sha256:".len() + 16);
        assert!(
            !detail.contains("AAAAC3NzaC1lZDI1NTE5"),
            "the audit detail must not leak key material: {detail:?}"
        );
        assert!(!detail.contains("operator@laptop"));
        // Same input hashes to the same fingerprint, so repeats are detectable.
        assert_eq!(audit_detail(&req), detail);
        // And a different key is distinguishable.
        let other = atnas_common::Request {
            jsonrpc: "2.0".into(),
            method: "system.ssh.add_key".into(),
            params: Some(serde_json::json!({ "key": "ssh-rsa AAAAB3other" })),
            id: serde_json::json!(2),
        };
        assert_ne!(audit_detail(&other), detail);
    }

    #[test]
    fn audit_detail_still_prefers_identifier_fields() {
        // Guard the ordering: adding the `key` branch must not shadow the fields
        // that existing events rely on.
        let req = atnas_common::Request {
            jsonrpc: "2.0".into(),
            method: "fs.device.remove".into(),
            params: Some(serde_json::json!({ "filesystem": "tank", "device": "/dev/sdb" })),
            id: serde_json::json!(1),
        };
        assert_eq!(audit_detail(&req), "tank");
    }

    /// A request shaped the way the router receives it off the wire.
    fn audit_request(method: &str, params: serde_json::Value) -> atnas_common::Request {
        serde_json::from_value(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params,
        }))
        .unwrap()
    }

    #[test]
    fn mutation_audit_contains_change_summary() {
        // R4 (A0.5-4): these methods change host state but carry no single
        // identifier, so their audit detail used to be "". Now they summarize
        // the params instead: sorted by key, compact, deterministic.
        let cases = [
            (
                "system.network.update",
                serde_json::json!({
                    "iface": "eth0", "dhcp": true, "mtu": 9000, "dns": ["1.1.1.1"]
                }),
                "dhcp=true,dns=[\"1.1.1.1\"],iface=eth0,mtu=9000",
            ),
            (
                "system.firewall.custom.add",
                serde_json::json!({
                    "label": "web", "transport": "tcp", "from": 80, "to": 80,
                    "source": "10.0.0.0/8", "enabled": true
                }),
                "enabled=true,from=80,label=web,source=10.0.0.0/8,to=80,transport=tcp",
            ),
            (
                "system.settings.update",
                serde_json::json!({
                    "hostname": "nas", "smb": { "workgroup": "HOME", "enabled": true }
                }),
                // Structured values are re-serialized with sorted keys.
                "hostname=nas,smb={\"enabled\":true,\"workgroup\":\"HOME\"}",
            ),
        ];
        for (method, params, expected) in cases {
            let detail = audit_detail(&audit_request(method, params.clone()));
            assert_eq!(detail, expected, "unexpected summary for {method}");
            // Identical requests must produce byte-identical lines.
            assert_eq!(audit_detail(&audit_request(method, params)), detail);
        }
    }

    /// The layout document itself must never reach the audit log: it is
    /// private to the user who wrote it, and the log is shared.
    #[test]
    fn dashboard_layout_audit_records_the_change_not_the_document() {
        let detail = audit_detail(&audit_request(
            "dashboard.layout.set",
            serde_json::json!({
                "layout": {
                    "version": 7,
                    "preset": "custom",
                    "customViews": [{ "name": "Alice personal" }],
                }
            }),
        ));
        assert_eq!(detail, "layout");
        assert!(!detail.contains("Alice"), "layout content leaked: {detail}");
    }

    #[test]
    fn audit_summary_order_ignores_request_key_order() {
        let first = audit_detail(&audit_request(
            "system.network.update",
            serde_json::json!({ "iface": "eth0", "mtu": 9000 }),
        ));
        let second = audit_detail(&audit_request(
            "system.network.update",
            serde_json::json!({ "mtu": 9000, "iface": "eth0" }),
        ));
        assert_eq!(first, second);
        assert_eq!(first, "iface=eth0,mtu=9000");
    }

    #[test]
    fn audit_detail_redacts_secret_parameters() {
        let secrets = [
            ("password", "hunter2"),
            ("new_password", "hunter2-new"),
            ("token", "tok_live_123"),
            ("client_secret", "cs_abc"),
            ("passphrase", "correct horse battery staple"),
            ("api_key", "sk_live_xyz"),
        ];
        for (key, secret) in secrets {
            let mut params = serde_json::Map::new();
            params.insert(key.to_string(), serde_json::json!(secret));
            params.insert("hostname".to_string(), serde_json::json!("nas"));
            let detail = audit_detail(&audit_request(
                "system.settings.update",
                serde_json::Value::Object(params),
            ));
            assert!(
                detail.contains(&format!("{key}={AUDIT_DETAIL_REDACTED}")),
                "{key} was not redacted: {detail:?}"
            );
            assert!(
                !detail.contains(secret),
                "the literal secret for {key} leaked: {detail:?}"
            );
        }

        // Several sensitive keys at once, plus a nested object: everything
        // redacts, and the summary stays sorted by key.
        let detail = audit_detail(&audit_request(
            "system.settings.update",
            serde_json::json!({
                "password": "hunter2",
                "token": "tok_live_123",
                "client_secret": "cs_abc",
                "passphrase": "correct horse",
                "label": "web",
                "smb": { "password": "nested-secret", "user": "u" },
            }),
        ));
        assert_eq!(
            detail,
            format!(
                "client_secret={REDACTED},label=web,passphrase={REDACTED},password={REDACTED},\
                 smb={{\"password\":\"{REDACTED}\",\"user\":\"u\"}},token={REDACTED}",
                REDACTED = AUDIT_DETAIL_REDACTED
            )
        );
        for secret in [
            "hunter2",
            "tok_live_123",
            "cs_abc",
            "correct horse",
            "nested-secret",
        ] {
            assert!(
                !detail.contains(secret),
                "secret {secret:?} leaked: {detail:?}"
            );
        }
    }

    #[test]
    fn audit_detail_keeps_key_fingerprint_with_sibling_params() {
        // R1b must survive R4: the generic summary must not turn the `key`
        // fingerprint back into raw key material.
        let key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyMaterial operator@laptop";
        let detail = audit_detail(&audit_request(
            "system.ssh.add_key",
            serde_json::json!({ "key": key, "comment": "laptop" }),
        ));
        assert!(detail.starts_with("key_sha256:"), "{detail:?}");
        assert_eq!(detail.len(), "key_sha256:".len() + 16);
        assert!(!detail.contains("AAAAC3NzaC1lZDI1NTE5"), "{detail:?}");
        assert!(!detail.contains("operator@laptop"), "{detail:?}");
        assert!(!detail.contains("comment"), "{detail:?}");
    }

    #[test]
    fn audit_detail_identifier_fields_are_unchanged() {
        // The summary must not fire when one identifier answers "what changed":
        // these shapes are what existing audit events rely on.
        let cases = [
            (
                "system.network.update",
                serde_json::json!({ "name": "eth0", "mtu": 9000 }),
                "eth0",
            ),
            (
                "fs.device.remove",
                serde_json::json!({ "filesystem": "tank", "device": "/dev/sdb" }),
                "tank",
            ),
            (
                "apps.fix_volume_perms",
                serde_json::json!({ "host_path": "/appdata/example", "uid": 1000, "gid": 1000 }),
                "/appdata/example",
            ),
            (
                "subvolume.delete",
                serde_json::json!({ "path": "/fs/tank/data" }),
                "/fs/tank/data",
            ),
        ];
        for (method, params, expected) in cases {
            assert_eq!(
                audit_detail(&audit_request(method, params)),
                expected,
                "method {method}"
            );
        }
    }

    #[test]
    fn audit_detail_truncates_oversized_params() {
        // A caller must not be able to inflate the audit log with a huge blob.
        let detail = audit_detail(&audit_request(
            "system.firewall.custom.add",
            serde_json::json!({ "label": "web", "payload": "x".repeat(10_000) }),
        ));
        assert!(detail.starts_with("label=web,payload="), "{detail:?}");
        assert!(detail.ends_with(AUDIT_DETAIL_TRUNCATED), "{detail:?}");
        assert!(
            detail.len() <= AUDIT_DETAIL_MAX_BYTES,
            "{} bytes",
            detail.len()
        );

        // Truncation must cut on a UTF-8 boundary, not mid-codepoint. With a
        // 5-byte prefix and 2-byte characters the cap does not land on a
        // boundary, so this exercises the backtracking path.
        let detail = audit_detail(&audit_request(
            "system.settings.update",
            serde_json::json!({ "note": "é".repeat(500) }),
        ));
        assert!(detail.ends_with(AUDIT_DETAIL_TRUNCATED), "{detail:?}");
        assert!(
            detail.len() <= AUDIT_DETAIL_MAX_BYTES,
            "{} bytes",
            detail.len()
        );
        let body = detail
            .strip_suffix(AUDIT_DETAIL_TRUNCATED)
            .expect("truncation marker");
        assert!(body.starts_with("note=é"), "{body:?}");
        assert!(
            body.trim_start_matches("note=").chars().all(|c| c == 'é'),
            "cut inside a multi-byte character: {body:?}"
        );

        // The identifier fast-path is bounded too: a huge `name` is also a huge
        // param blob.
        let detail = audit_detail(&audit_request(
            "system.network.update",
            serde_json::json!({ "name": "n".repeat(10_000) }),
        ));
        assert!(
            detail.len() <= AUDIT_DETAIL_MAX_BYTES,
            "{} bytes",
            detail.len()
        );
        assert!(detail.ends_with(AUDIT_DETAIL_TRUNCATED), "{detail:?}");
    }

    #[test]
    fn audit_detail_stays_empty_when_nothing_meaningful_changed() {
        for params in [
            serde_json::json!({}),
            serde_json::json!(["not", "an", "object"]),
        ] {
            assert_eq!(
                audit_detail(&audit_request("system.settings.update", params)),
                ""
            );
        }
        let no_params = atnas_common::Request {
            jsonrpc: "2.0".into(),
            method: "system.settings.update".into(),
            params: None,
            id: serde_json::json!(1),
        };
        assert_eq!(audit_detail(&no_params), "");
    }

    #[test]
    fn configured_apps_storage_paths_are_protected() {
        let config = atnas_apps::AppsConfig {
            enabled: true,
            storage_path: Some("/fs/tank/apps".into()),
            appdata_path: Some("/fs/tank/appdata".into()),
        };

        assert_eq!(
            configured_apps_storage_role(&config, "/fs/tank/apps"),
            Some("Docker storage")
        );
        assert_eq!(
            configured_apps_storage_role(&config, "/fs/tank/appdata"),
            Some("application data storage")
        );
        assert_eq!(
            configured_apps_storage_role(&config, "/fs/tank/unrelated"),
            None
        );
    }

    #[test]
    fn vm_disk_creation_emits_a_subvolume_event() {
        assert_eq!(collection_for_method("vm.disk.create"), Some("subvolume"));
    }

    #[test]
    fn device_status_reads_do_not_emit_events() {
        // The Filesystems page refreshes on "filesystem" events and polls
        // this status, so emitting here made every refresh trigger another.
        assert_eq!(collection_for_method("fs.device.remove.status"), None);
        assert_eq!(
            collection_for_method("fs.device.remove"),
            Some("filesystem")
        );
        assert_eq!(
            collection_for_method("fs.device.evacuate"),
            Some("filesystem")
        );
    }

    #[test]
    fn audit_detail_includes_host_path_mutations() {
        let request: atnas_common::Request = serde_json::from_value(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "apps.fix_volume_perms",
            "params": {"host_path": "/appdata/example", "uid": 1000, "gid": 1000}
        }))
        .unwrap();
        assert_eq!(audit_detail(&request), "/appdata/example");
    }

    fn smart_attribute_alert(source: &str) -> atnas_system::alerts::ActiveAlert {
        atnas_system::alerts::ActiveAlert {
            rule_id: "smart-attribute".into(),
            rule_name: "SMART attribute warning".into(),
            severity: atnas_system::alerts::AlertSeverity::Warning,
            metric: atnas_system::alerts::AlertMetric::SmartAttribute,
            message: "SMART attribute is non-zero".into(),
            current_value: 1.0,
            threshold: 0.0,
            source: source.into(),
        }
    }

    #[test]
    fn smart_attribute_resolution_requires_the_specific_attribute() {
        let mut coverage = AlertCoverage::default();
        coverage.observe_smart_attributes("/dev/sda".into(), [5, 197].into_iter());

        assert!(coverage.is_observed(&smart_attribute_alert("/dev/sda#5")));
        assert!(!coverage.is_observed(&smart_attribute_alert("/dev/sda#198")));
        assert!(coverage.is_observed(&smart_attribute_alert("/dev/sdb#198")));
    }

    #[test]
    fn reconcile_progress_uses_only_reconcile_movement_counters() {
        let contexts = atnas_storage::filesystem::parse_moving_ctxts(
            "scrub: active\n  keys moved: 999\nreconcile_work: active\n  keys moved: 11\n  bytes seen: 2K\n  bytes moved: 1K\n",
        );

        assert_eq!(
            reconcile_progress(&contexts),
            Some(ReconcileProgress {
                keys_moved: 11,
                bytes_seen: 2 * 1024,
                bytes_moved: 1024,
            })
        );
    }

    #[test]
    fn reconcile_movement_resets_stall_window_when_pending_is_unchanged() {
        let fs_name = "reconcile-movement-test";
        clear_reconcile_tracker(fs_name);
        let sample = atnas_system::alerts::ReconcileSample {
            pending: Some("pending: 900 GiB".into()),
            active: false,
        };
        let start = std::time::Instant::now();
        let window = std::time::Duration::from_secs(30 * 60);
        let initial = ReconcileProgressSample::Available(Some(ReconcileProgress {
            keys_moved: 10,
            bytes_seen: 1_000,
            bytes_moved: 500,
        }));

        assert!(!reconcile_stall_check_at(
            fs_name, &sample, initial, start, window
        ));
        assert!(reconcile_stall_check_at(
            fs_name,
            &sample,
            initial,
            start + window,
            window,
        ));

        let advanced = ReconcileProgressSample::Available(Some(ReconcileProgress {
            keys_moved: 11,
            bytes_seen: 1_000,
            bytes_moved: 500,
        }));
        assert!(!reconcile_stall_check_at(
            fs_name,
            &sample,
            advanced,
            start + window,
            window,
        ));
        assert!(reconcile_stall_check_at(
            fs_name,
            &sample,
            advanced,
            start + window + window,
            window,
        ));
        clear_reconcile_tracker(fs_name);
    }

    #[test]
    fn unavailable_reconcile_progress_does_not_reset_or_fire_stall_timer() {
        let fs_name = "reconcile-progress-unavailable-test";
        clear_reconcile_tracker(fs_name);
        let sample = atnas_system::alerts::ReconcileSample {
            pending: Some("pending: 900 GiB".into()),
            active: false,
        };
        let start = std::time::Instant::now();
        let window = std::time::Duration::from_secs(30 * 60);
        let progress = ReconcileProgressSample::Available(Some(ReconcileProgress {
            keys_moved: 10,
            bytes_seen: 1_000,
            bytes_moved: 500,
        }));

        assert!(!reconcile_stall_check_at(
            fs_name, &sample, progress, start, window
        ));
        assert!(!reconcile_stall_check_at(
            fs_name,
            &sample,
            ReconcileProgressSample::Unavailable,
            start + window,
            window,
        ));
        assert!(reconcile_stall_check_at(
            fs_name,
            &sample,
            progress,
            start + window,
            window,
        ));
        clear_reconcile_tracker(fs_name);
    }

    #[test]
    fn pending_changes_reset_timer_while_reconcile_progress_is_unavailable() {
        let fs_name = "reconcile-pending-change-unavailable-test";
        clear_reconcile_tracker(fs_name);
        let first = atnas_system::alerts::ReconcileSample {
            pending: Some("pending: 900 GiB".into()),
            active: false,
        };
        let second = atnas_system::alerts::ReconcileSample {
            pending: Some("pending: 800 GiB".into()),
            active: false,
        };
        let start = std::time::Instant::now();
        let window = std::time::Duration::from_secs(30 * 60);
        let progress = ReconcileProgressSample::Available(Some(ReconcileProgress {
            keys_moved: 10,
            bytes_seen: 1_000,
            bytes_moved: 500,
        }));

        assert!(!reconcile_stall_check_at(
            fs_name, &first, progress, start, window
        ));
        assert!(!reconcile_stall_check_at(
            fs_name,
            &second,
            ReconcileProgressSample::Unavailable,
            start + window,
            window,
        ));
        assert!(!reconcile_stall_check_at(
            fs_name,
            &second,
            progress,
            start + window,
            window,
        ));
        clear_reconcile_tracker(fs_name);
    }

    #[test]
    fn missing_moving_ctxts_falls_back_to_pending_only_stall_detection() {
        let fs_name = "reconcile-progress-unsupported-test";
        clear_reconcile_tracker(fs_name);
        let sample = atnas_system::alerts::ReconcileSample {
            pending: Some("pending: 900 GiB".into()),
            active: false,
        };
        let start = std::time::Instant::now();
        let window = std::time::Duration::from_secs(30 * 60);
        let unsupported = ReconcileProgressSample::Available(None);

        assert!(!reconcile_stall_check_at(
            fs_name,
            &sample,
            unsupported,
            start,
            window,
        ));
        assert!(reconcile_stall_check_at(
            fs_name,
            &sample,
            unsupported,
            start + window,
            window,
        ));
        clear_reconcile_tracker(fs_name);
    }

    #[test]
    fn standard_user_rpc_policy_is_explicit_and_deny_by_default() {
        for method in [
            "auth.me",
            "auth.logout",
            "auth.change_password",
            "auth.webauthn.config",
            "auth.webauthn.list",
            "auth.webauthn.register.start",
            "auth.webauthn.register.finish",
            "auth.webauthn.delete",
            "audit.mine",
        ] {
            assert!(is_user_allowed(method), "expected {method} to be allowed");
        }
        for method in [
            "audit.list",
            "auth.list_users",
            "fs.list",
            "share.smb.list",
            "system.network.pending",
            "system.network.nm_preview",
            "new.feature.list",
            "auth.token.create",
            "auth.webauthn.reset_for_user",
        ] {
            assert!(!is_user_allowed(method), "expected {method} to be denied");
        }
    }

    /// Regression for the Filesystems-page refresh loop on .71:
    /// before this fix, `fs.tpm.status` was classified as a write
    /// because it didn't match `.get` / `.list` / the explicit
    /// matches!() list. The router's event bus broadcasted a
    /// "filesystem" event for every "write," the page's event
    /// handler re-ran `refresh()`, refresh() called
    /// `fs.tpm.status` again, repeat — the in-flight RPC bar
    /// blinked indefinitely.
    #[test]
    fn fs_tpm_status_is_read_only() {
        assert!(is_read_only("fs.tpm.status"));
    }

    #[test]
    fn scrub_schedule_role_classification_matches_api_semantics() {
        assert!(is_read_only("fs.scrub.schedule.get"));
        assert!(!is_read_only("fs.scrub.schedule.update"));
    }

    #[test]
    fn network_inspection_methods_are_management_reads() {
        for method in ["system.network.pending", "system.network.nm_preview"] {
            assert!(is_read_only(method));
            assert!(is_universally_allowed(method));
            assert!(is_operator_allowed(method));
            assert!(!is_user_allowed(method));
        }

        for method in [
            "system.network.update",
            "system.network.confirm",
            "system.network.nm_apply",
        ] {
            assert!(!is_read_only(method));
            assert!(!is_operator_allowed(method));
            assert!(!is_user_allowed(method));
        }
    }

    #[test]
    fn only_reads_run_concurrently_on_a_connection() {
        let call = |method: &str| format!(r#"{{"jsonrpc":"2.0","id":1,"method":"{method}"}}"#);
        assert!(runs_concurrently(&call("fs.list")));
        assert!(runs_concurrently(&call("system.update.status")));
        assert!(!runs_concurrently(&call("fs.device.remove")));
        assert!(!runs_concurrently(&call("subvolume.create")));
        assert!(!runs_concurrently("not json"));
    }

    /// Every status endpoint in the codebase is a pure read.
    /// Pinning the suffix heuristic so a new `.status` endpoint
    /// can't accidentally trigger the same refresh loop.
    #[test]
    fn status_suffix_is_read_only() {
        for m in [
            "fs.tpm.status",
            "fs.scrub.status",
            "fs.reconcile.status",
            "system.update.status",
            "system.ssh.status",
            "system.nut.status",
            "system.acme.status",
            "system.firewall.status",
            "apps.status",
        ] {
            assert!(is_read_only(m), "expected {m} to be read-only");
        }
    }

    /// Writes must still be classified as writes — the event bus
    /// depends on this to broadcast and the WebUI depends on the
    /// broadcasts to refresh after mutations. Don't accidentally
    /// over-broaden the read-only heuristic.
    #[test]
    fn writes_stay_writes() {
        for m in [
            "fs.tpm.bind",
            "fs.tpm.unbind",
            "device.set_io_scheduler",
            "fs.create",
            "fs.destroy",
            "fs.forget",
            "fs.mount",
            "fs.unmount",
            "fs.unlock",
            "fs.lock",
            "fs.scrub.schedule.update",
            "fs.device.add",
            "fs.device.remove",
            "subvolume.create",
            "snapshot.create",
            "share.nfs.add",
            "service.protocol.enable",
            "system.settings.set",
        ] {
            assert!(!is_read_only(m), "expected {m} to be a write");
        }
    }

    /// The dashboard layout pair is a self-scoped preference, not an
    /// administrative change: the arms key both calls on `session.username`,
    /// so one management role can never read or rewrite another's dashboard.
    /// That is what justifies letting every management role — including
    /// ReadOnly — persist its own layout, while standard users stay excluded
    /// (`is_user_allowed` is an explicit allowlist).
    #[test]
    fn dashboard_layout_is_a_self_scoped_preference_pair() {
        assert!(is_read_only("dashboard.layout.get"));
        assert!(is_universally_allowed("dashboard.layout.get"));
        assert!(!is_read_only("dashboard.layout.set"));
        assert!(is_universally_allowed("dashboard.layout.set"));
        assert!(is_operator_allowed("dashboard.layout.set"));
        assert!(!is_user_allowed("dashboard.layout.get"));
        assert!(!is_user_allowed("dashboard.layout.set"));
    }

    #[test]
    fn registry_credential_metadata_is_not_a_suffix_based_public_read() {
        assert!(!is_read_only("apps.registry_credentials.list"));
        assert!(!is_operator_allowed("apps.registry_credentials.list"));
    }

    /// Photo albums and favourites are the same self-scoped shape as the
    /// dashboard layout: every arm keys its store on `session.username` and
    /// never on a request parameter (`crate::photo_albums`), so no management
    /// role can reach another account's curation. Both reads are ordinary
    /// `.list` reads; the six mutations are in the self-scoped allowlist so a
    /// ReadOnly account can curate its *own* albums, while standard users stay
    /// excluded by the explicit `is_user_allowed` allowlist — exactly like
    /// `dashboard.layout.*`.
    #[test]
    fn photo_album_curation_is_a_self_scoped_preference() {
        assert!(is_read_only("photos.albums.list"));
        assert!(is_read_only("photos.favorites.list"));
        assert!(is_universally_allowed("photos.albums.list"));
        assert!(is_universally_allowed("photos.favorites.list"));

        for method in [
            "photos.albums.create",
            "photos.albums.rename",
            "photos.albums.delete",
            "photos.albums.add_items",
            "photos.albums.remove_items",
            "photos.favorites.set",
        ] {
            assert!(!is_read_only(method), "{method} must be a write");
            assert!(
                is_universally_allowed(method),
                "{method} is self-scoped and must be allowed for every management role"
            );
            assert!(
                is_operator_allowed(method),
                "{method} must stay operator-allowed"
            );
            assert!(
                !is_user_allowed(method),
                "{method} is a management surface, like the dashboard layout"
            );
        }
        assert!(!is_user_allowed("photos.albums.list"));
        assert!(!is_user_allowed("photos.favorites.list"));
    }

    /// Phone-backup state is the same per-user shape, with one deliberate
    /// difference: its two writers are Operator, not "any management role",
    /// because a backup record without the ability to upload a byte would be a
    /// record of nothing (`files.upload` is `EndpointAccess::Mutation`).
    /// `duplicates` is a read whose name carries no `.list`/`.get`/`.status`
    /// suffix, so it only stays available to ReadOnly through the explicit
    /// entry in `is_read_only` — asserted here so a rename cannot quietly
    /// demote it to an Admin-only call.
    #[test]
    fn photo_backup_state_is_per_user_and_operator_owned() {
        assert!(is_read_only("photos.backup.status"));
        assert!(is_read_only("photos.backup.duplicates"));
        assert!(is_universally_allowed("photos.backup.status"));
        assert!(is_universally_allowed("photos.backup.duplicates"));

        for method in ["photos.backup.device.register", "photos.backup.record"] {
            assert!(!is_read_only(method), "{method} must be a write");
            assert!(
                is_operator_allowed(method),
                "{method} reports on an upload, so it belongs with files.upload"
            );
            assert!(
                !is_universally_allowed(method),
                "{method} must not be callable by a ReadOnly account that cannot upload"
            );
            assert!(!is_user_allowed(method), "{method} is a management surface");
        }
        assert!(!is_user_allowed("photos.backup.status"));
        assert!(!is_user_allowed("photos.backup.duplicates"));
    }

    /// Domain principal enumeration is Admin-gated in the registry, so it
    /// must NOT be classified as a routine read despite its `.list` suffix
    /// — otherwise ReadOnly/Operator users could enumerate directory
    /// principals via wbinfo. Enforcement defers to the Admin role check.
    #[test]
    fn domain_principal_search_is_not_read_only() {
        assert!(!is_read_only("domain.user.list"));
        assert!(!is_read_only("domain.group.list"));
        assert!(!is_read_only("dc.user.list"));
        assert!(!is_read_only("dc.group.list"));
        assert!(!is_read_only("dc.computer.list"));
        assert!(is_read_only("dc.status")); // status is a safe read
    }

    #[test]
    fn custom_config_contents_are_admin_only() {
        assert!(!is_read_only("system.custom_config.get"));
        assert!(!is_operator_allowed("system.custom_config.get"));
    }

    #[test]
    fn guest_share_management_is_operator_only() {
        for method in [
            "guestshare.list",
            "guestshare.get",
            "guestshare.create",
            "guestshare.revoke",
            "guestshare.remove",
        ] {
            assert!(!is_read_only(method));
            assert!(is_operator_allowed(method));
        }
    }

    #[test]
    fn secret_bearing_app_reads_require_management_roles() {
        for method in ["apps.config", "apps.inspect"] {
            assert!(!is_read_only(method));
            assert!(is_operator_allowed(method));
        }
        assert!(!is_read_only("apps.compose.get"));
        assert!(!is_operator_allowed("apps.compose.get"));
    }

    #[test]
    fn system_journal_contents_are_admin_only_but_unit_metadata_is_readable() {
        assert!(!is_read_only("system.logs"));
        assert!(!is_operator_allowed("system.logs"));
        assert!(is_read_only("system.logs.units"));
        assert!(is_universally_allowed("system.logs.units"));
    }

    #[test]
    fn maintenance_entry_is_admin_only() {
        assert!(!is_read_only("system.maintenance.enter"));
        assert!(!is_universally_allowed("system.maintenance.enter"));
        assert!(!is_operator_allowed("system.maintenance.enter"));
    }

    #[test]
    fn firmware_mutations_are_admin_only() {
        for method in ["firmware.check", "firmware.update"] {
            assert!(!is_read_only(method));
            assert!(!is_universally_allowed(method));
            assert!(!is_operator_allowed(method));
        }
    }

    #[test]
    fn iscsi_portal_mutations_are_operator_allowed() {
        for method in [
            "share.iscsi.add_portal",
            "share.iscsi.remove_portal",
            "share.iscsi.set_portals",
        ] {
            assert!(!is_read_only(method));
            assert!(is_operator_allowed(method));
        }
    }

    /// The .list / .get suffix matches that existed before this
    /// PR continue to work — the suffix list is additive.
    #[test]
    fn list_and_get_suffixes_remain_read_only() {
        assert!(is_read_only("fs.list"));
        assert!(is_read_only("device.list"));
        assert!(is_read_only("subvolume.get"));
        assert!(is_read_only("snapshot.get"));
        assert!(is_read_only("fs.get"));
    }

    /// Registry↔allowlist consistency guard.
    ///
    /// The registry's `role: MethodRole::Operator` on a method is a
    /// *declaration* of intent — it doesn't enforce anything by itself.
    /// Enforcement happens here, in `is_operator_allowed`'s hand-maintained
    /// `matches!` list. `backup.restore` shipped with `role:
    /// MethodRole::Operator` in the registry but was never added to this
    /// allowlist, so Operators got "Permission denied" and only Admins
    /// could restore — the registry and the enforcement path silently
    /// drifted apart. This test closes that gap for every method, not
    /// just backup.restore: any future method registered as Operator-role
    /// that's missing from `is_operator_allowed` now fails CI instead of
    /// shipping.
    #[test]
    fn operator_role_methods_are_operator_allowed() {
        use crate::registry::{MethodRole, build_full_registry};

        let (_g, groups) = build_full_registry();
        let mut missing = Vec::new();
        for (_, methods) in &groups {
            for m in methods {
                if m.role == MethodRole::Operator && !is_operator_allowed(m.name) {
                    missing.push(m.name);
                }
            }
        }
        assert!(
            missing.is_empty(),
            "methods registered as MethodRole::Operator but missing from \
             is_operator_allowed's allowlist: {missing:?}"
        );
    }

    /// Full bidirectional guard: for EVERY registered method, the role the
    /// central gate actually enforces must equal the role the registry
    /// declares. `MethodRole` is only documentation/OpenAPI metadata — the
    /// real gate is `is_universally_allowed` / `is_operator_allowed` (see
    /// the `denied` match in the dispatcher). They drift silently: a `.list`
    /// suffix can slip an Admin method into the read set (escalation), an
    /// allowlist entry can outlive its declared role, and a status method
    /// that doesn't end in `.status` can lock out the role that's supposed
    /// to call it. This asserts the two agree in both directions for all
    /// methods, so any future drift fails here instead of shipping.
    ///
    /// Methods whose *arm* adds its own inline role check (e.g.
    /// `auth.token.list` self-guards on Admin) must still line the central
    /// gate up with the declared role — defense in depth, not a substitute —
    /// so they are carved into `is_read_only` rather than exempted here.
    #[test]
    fn declared_roles_match_effective_gate() {
        use crate::registry::{MethodRole, build_full_registry};

        // The minimum role the central gate actually lets through.
        fn effective(method: &str) -> MethodRole {
            if is_universally_allowed(method) {
                MethodRole::Any
            } else if is_operator_allowed(method) {
                MethodRole::Operator
            } else {
                MethodRole::Admin
            }
        }

        let (_g, groups) = build_full_registry();
        let mut mismatches = Vec::new();
        for (_, methods) in &groups {
            for m in methods {
                let eff = effective(m.name);
                if eff != m.role {
                    mismatches.push(format!(
                        "{} declared {:?} but the gate enforces {:?}",
                        m.name, m.role, eff
                    ));
                }
            }
        }
        assert!(
            mismatches.is_empty(),
            "registry role declarations diverge from the enforced gate \
             (fix the declaration or the allowlist/read-set so they agree):\n{}",
            mismatches.join("\n")
        );
    }
}
