//! Characterization tests for issue #17: does a session scoped to one
//! filesystem leak whole-machine state through `device.list`,
//! `device.external.list` or `system.status`?
//!
//! What the code does today, pinned here and in the `#[cfg(test)]` modules of
//! `router/fs.rs` and `router/system.rs`:
//!
//! - `router/fs.rs:141` runs `scoped_inventory_access_error` (defined at
//!   `router/fs.rs:91`) *before* the arm table, so a session with `filesystem`
//!   and/or `owner` set is answered with a JSON-RPC error instead of the output
//!   of `list_devices_with_health` (`router/fs.rs:403`) or `external::list`
//!   (`router/fs.rs:409`).
//! - `router/system.rs:122` runs `system_inventory_access_error` (defined at
//!   `router/system.rs:1207`) before the `system.status` arm, so a scoped
//!   caller never reaches the 10-second shared cache read at
//!   `router/system.rs:132-137` and never receives the global `SystemStatus`
//!   that was built for an unscoped session.
//!
//! So the answer to the issue's open question is "no leak": the arm gates exist
//! and the prose ("Requires an unscoped session") matches them. What is stale is
//! the machine-readable contract. `x-nasty-access` used to publish `role_based`
//! for all three, because `registry::UNSCOPED_SESSION_REQUIRED_METHODS` is
//! derived from the two helpers the guard test knows how to scan
//! (`alert_requires_unscoped`, `backup_read_requires_unscoped`) while these
//! three are enforced by the two *inventory* helpers instead.
//!
//! These are characterization tests: they record current behaviour, including
//! the catalog gap. `issue17_published_access_level_lags_the_enforced_gate` is
//! deliberately written against today's wrong label; closing the gap in
//! `registry/mod.rs` should make it fail, at which point its assertion becomes
//! `root_equivalent`.
//!
//! Limitation, stated explicitly: the async arms are not called. `AppState` is a
//! fifty-field aggregate that only `main()` constructs, so no router arm can be
//! driven from a unit test without production-only scaffolding we are not
//! allowed to add. What is pinned instead is the verdict and message each arm
//! returns *before* touching state (in the per-file test modules) plus this
//! file's source-order proof that the verdict is reached before the arm can
//! execute.

use std::path::{Path, PathBuf};

fn router_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src/router")
}

fn read_source(file: &str) -> String {
    let path = router_dir().join(file);
    std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
}

fn position(source: &str, needle: &str) -> usize {
    source
        .find(needle)
        .unwrap_or_else(|| panic!("expected to find `{needle}` in the router source"))
}

/// Source text of one top-level `match` arm: from its `"<method>" =>` marker up
/// to the next arm at the same indentation.
fn arm_source<'a>(source: &'a str, method: &str) -> &'a str {
    let marker = format!("\n        \"{method}\" =>");
    let start = position(source, &marker) + 1;
    let rest = &source[start..];
    let end = rest.find("\n        \"").unwrap_or(rest.len());
    &rest[..end]
}

/// The registry description for one method, parsed out of `registry/methods.rs`
/// (a line-oriented scan, like `authorization_guard_tests::registry_entries`).
fn registry_description(method: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/registry/methods.rs");
    let source = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
    let mut lines = source.lines();
    let marker = format!("name: \"{method}\",");
    while let Some(line) = lines.next() {
        if line.trim() != marker.as_str() {
            continue;
        }
        for line in lines.by_ref() {
            let line = line.trim();
            if let Some(rest) = line.strip_prefix("desc: \"") {
                return rest.trim_end_matches(',').trim_end_matches('"').to_string();
            }
            if line.starts_with("role: MethodRole::") {
                break;
            }
        }
    }
    panic!("no registry entry for method `{method}`");
}

/// `device.list` and `device.external.list` both enumerate MACHINE disks, and
/// neither arm filters by session. The only thing that stops a scoped session
/// from receiving that inventory is the gate at the top of `fs::try_route`, so
/// the ordering is the security property: the gate must return before the arm
/// table is entered.
#[test]
fn the_device_inventory_gate_runs_before_both_device_arms() {
    let source = read_source("fs.rs");
    let gate = position(
        &source,
        "if let Some(message) = scoped_inventory_access_error(&req.method, session)",
    );
    let denial = gate + position(&source[gate..], "return Some(err(req, message));");
    let dispatch = position(&source, "Some(match req.method.as_str() {");

    assert!(
        gate < denial && denial < dispatch,
        "the scoped-inventory gate must return before the arm table is entered"
    );

    for arm in ["\"device.list\" => {", "\"device.external.list\" =>"] {
        let arm = position(&source, arm);
        assert!(
            denial < arm,
            "{arm} would be reachable by a scoped session: the gate returns at \
             byte {denial}, the arm starts at {arm}"
        );
    }

    // Why the gate is the only protection: the arm itself has no notion of a
    // session, it hands back every block device the machine has.
    let body = arm_source(&source, "device.list");
    assert!(
        !body.contains("session"),
        "device.list now consults the session; if it filters per scope, update \
         this test and registry/mod.rs together"
    );
    assert!(
        body.contains("list_devices_with_health"),
        "device.list no longer enumerates devices; the gate ordering above may \
         need to move with the arm's new shape"
    );
}

/// `system.status` is served from a shared 10-second cache. A scoped caller
/// must be refused above that cache: below it, the cached `SystemStatus` is the
/// one built for whichever unscoped session missed last, which is exactly the
/// cross-session leak the issue describes.
#[test]
fn the_status_gate_runs_before_the_shared_status_cache() {
    let source = read_source("system.rs");
    let gate = position(
        &source,
        "if let Some(message) = system_inventory_access_error(&req.method, session)",
    );
    let denial = gate + position(&source[gate..], "return Some(err(req, message));");
    let cache = position(&source, "let cache = state.status_cache.lock().await;");
    let cached_clone = position(&source, "return Some(ok(req, cached.clone()));");
    let arm = position(&source, "\"system.status\" => {");

    assert!(
        gate < denial,
        "the system-inventory gate must return a denial"
    );
    assert!(
        denial < cache,
        "the scoped-session denial must happen before the status cache is read \
         (cache at byte {cache}, denial at {denial})"
    );
    assert!(
        denial < arm && cache < cached_clone,
        "system.status must read its cache below the denial"
    );

    // The cached payload is the GLOBAL aggregate, built without a session.
    let build = position(
        &source,
        "let (status, revision) = build_system_status(state).await;",
    );
    assert!(
        cache < build,
        "system.status no longer rebuilds through build_system_status(state); \
         re-check that the cached value is still global state"
    );
}

/// The real defect behind #17: the arms and the prose agree (an unscoped
/// session is required) but the published `x-nasty-access` value does not.
///
/// This test pins today's contradiction so it cannot be mistaken for a leak in
/// the arms and so that fixing the catalog is an explicit, visible change.
#[test]
fn issue17_published_access_level_lags_the_enforced_gate() {
    for method in ["device.list", "device.external.list", "system.status"] {
        let description = registry_description(method);
        assert!(
            description.contains("Requires an unscoped session"),
            "{method}'s description no longer states the unscoped requirement: \
             {description}"
        );
        // Enforced as an unscoped-only read (see the two gate tests above) AND now
        // published that way. Until the catalog fix these three were the blind spot:
        // the field said role_based while the arm refused every scoped session.
        assert_eq!(
            crate::registry::endpoint_access_for(method),
            "root_equivalent",
            "{method} refuses every scoped session, so x-nasty-access must say so"
        );
        assert!(
            crate::registry::UNSCOPED_SESSION_REQUIRED_METHODS.contains(&method),
            "{method} is enforced as unscoped-only but is missing from the published list"
        );
    }

    // Control: a method enforced by a helper the guard test already scans *is*
    // published correctly. The three above are the blind spot, not the pattern.
    assert_eq!(
        crate::registry::endpoint_access_for("backup.status"),
        "root_equivalent"
    );
    assert!(crate::registry::UNSCOPED_SESSION_REQUIRED_METHODS.contains(&"backup.status"));
}

/// The rest of the read surface with the same shape as the three methods in the
/// title: the response is built from machine- or other-filesystem-wide state and
/// the arm never consults `session.filesystem` / `session.owner`, so a
/// filesystem-scoped Admin token still receives it today.
///
/// This is an inventory for the follow-up decision, not an endorsement. Two
/// entries deserve naming:
/// - `system.disks` lists every drive, including members of pools the token
///   cannot otherwise see; `system.stats` reports every block device.
/// - `fs.dependents` takes the filesystem name straight from params. Only
///   owner-scoped sessions are refused (`router/fs.rs:91-96`), so a
///   filesystem-scoped token can name a sibling filesystem and learn which
///   subvolumes, apps, VMs and shares live on it.
#[test]
fn machine_wide_reads_that_still_do_not_consult_the_session_scope() {
    for (file, method) in [
        ("system.rs", "system.info"),
        ("system.rs", "system.health"),
        ("system.rs", "system.stats"),
        ("system.rs", "system.disks"),
        ("system.rs", "system.metrics.history"),
        ("system.rs", "system.hardware.summary"),
        ("system.rs", "firmware.devices"),
        ("service.rs", "service.protocol.list"),
        ("apps.rs", "apps.list"),
        ("fs.rs", "fs.dependents"),
    ] {
        let source = read_source(file);
        let arm = arm_source(&source, method);
        assert!(
            !arm.contains("session.filesystem") && !arm.contains("session.owner"),
            "{method} now consults the session scope; update this inventory \
             (router/{file}) instead of leaving a stale claim here"
        );
    }
}
