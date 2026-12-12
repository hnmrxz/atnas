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
//! the machine-readable contract. `x-atnas-access` used to publish `role_based`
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
//!
//! Issue #18 continues below: `MACHINE_READS` is a hand-written classification of
//! every whole-machine read a filesystem-scoped session can reach today, and the
//! tests after it keep that table level with the code. Read the section banner
//! before editing it.

use std::collections::{BTreeMap, BTreeSet};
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
/// session is required) but the published `x-atnas-access` value does not.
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
            "{method} refuses every scoped session, so x-atnas-access must say so"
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

// ===========================================================================
// Issue #18: which whole-machine reads a filesystem-scoped session still sees
// ===========================================================================
//
// The #17 tests above ask a narrow question ("do these three gated methods
// leak?"). This half answers the question #18 has to decide: for EVERY
// whole-machine read, what does a session scoped to one filesystem get today,
// and which line of code decides it?
//
// The table is hand-written on purpose. A name pattern over `registry/methods.rs`
// produces a list that is correct only until someone adds an arm - the failure
// mode this repo keeps hitting (hand-transcribed counts, prose that contradicts
// the contract). A row per method forces the next author to say out loud whether
// their new whole-machine read is a leak. What is mechanical is the checking:
// every row must still exist in the registry, every method in the documented
// families must have a row, every ALLOWED row must still be reachable by a
// scoped session, and every REFUSED row must still be refused by the gate that
// names it.
//
// Adding a whole-machine read therefore means: add a row AND a characterization
// test here, and extend `WATCHED_METHODS` / `WATCHED_PREFIXES` if the new name
// falls in a family this table is responsible for.

/// Whether a session scoped to one filesystem (`session.filesystem = Some(_)`,
/// `session.owner = None`, which is what an API token bound to `/fs/<name>` gets)
/// reaches the method today.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Verdict {
    /// Refused before the arm runs; the caller receives a JSON-RPC error.
    Refused,
    /// The arm runs and the caller receives a response.
    Allowed,
}

/// For an allowed method, what the response is built from.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Scope {
    /// Whole-machine data: the arm never looks at the session's scope.
    WholeMachine,
    /// Only the session's own filesystem: the arm filters by it.
    FilteredToOwnFilesystem,
    /// The method takes a filesystem name. The session's own name is served; any
    /// other name is refused by the pre-arm `filesystem_param` gate.
    OwnNameRefusedSibling,
}

struct MachineRead {
    method: &'static str,
    /// Router file under `src/router/` that dispatches the method.
    router: &'static str,
    verdict: Verdict,
    scope: Scope,
    /// The code that decides, named by symbol so it cannot rot with line numbers.
    enforcing: &'static str,
    /// What issue #18 has to settle for this method.
    decision: &'static str,
}

/// Every whole-machine read named by issue #18, plus the two aggregate reads that
/// already narrow to the session (the shape a fix would take). This is a decision
/// document, not a contract: each row records what the code does TODAY and what
/// is still open.
const MACHINE_READS: &[MachineRead] = &[
    MachineRead {
        method: "device.list",
        router: "fs.rs",
        verdict: Verdict::Refused,
        scope: Scope::WholeMachine,
        enforcing: "fs.rs `scoped_inventory_access_error`, evaluated at the top of \
                    `fs::try_route`, refuses any session with `filesystem` or `owner` set \
                    before the arm table; the `device.list` arm (`list_devices_with_health`) \
                    is never reached.",
        decision: "#18 option 2 would delete this refusal and expose pools/partitions to a \
                   scoped token; options 1 and 3 keep it. Published `root_equivalent`.",
    },
    MachineRead {
        method: "device.external.list",
        router: "fs.rs",
        verdict: Verdict::Refused,
        scope: Scope::WholeMachine,
        enforcing: "fs.rs `scoped_inventory_access_error`, evaluated at the top of \
                    `fs::try_route`, refuses any session with `filesystem` or `owner` set \
                    before the arm table; the `device.external.list` arm (`external_inputs`) \
                    is never reached.",
        decision: "same decision as `device.list`; the two share one gate.",
    },
    MachineRead {
        method: "system.status",
        router: "system.rs",
        verdict: Verdict::Refused,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `system_inventory_access_error`, evaluated at the top of \
                    `system::try_route`, refuses any scoped session ABOVE the 10-second \
                    shared status cache, so a scoped caller never receives the global \
                    `SystemStatus` built for another session.",
        decision: "#18 option 2 would let a scoped token read the sidebar aggregate; options \
                   1 and 3 keep the refusal. Published `root_equivalent`.",
    },
    MachineRead {
        method: "system.disks",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.disks\"` arm: no session check at all; proxies the \
                    metrics sidecar's `/api/disks` into `Vec<DiskHealth>`.",
        decision: "#18 must choose option 1 (gate it) or option 3 (state the scope in the \
                   description). Each `DiskHealth` carries model, serial, firmware and \
                   controller PCI address, so option 2 (open `device.list` instead) accepts \
                   drive fingerprinting by design.",
    },
    MachineRead {
        method: "system.stats",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.stats\"` arm: no session check; proxies the metrics \
                    sidecar's `/api/stats` into `SystemStats` (CPU, memory, NICs, per-disk \
                    I/O).",
        decision: "#18 option 1 or 3. Per-disk I/O names drives the token cannot otherwise \
                   enumerate.",
    },
    MachineRead {
        method: "system.info",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.info\"` arm: `state.system.info()`, no session check.",
        decision: "#18 option 1 or 3. Hostname/OS/uptime identify the machine, not the \
                   caller's filesystem.",
    },
    MachineRead {
        method: "system.health",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.health\"` arm: `state.system.health()`, no session \
                    check.",
        decision: "#18 option 1 or 3. Same shape as `system.info`.",
    },
    MachineRead {
        method: "system.custom_config.get",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.custom_config.get\"` arm: `custom_config_get()`, no \
                    session check. The registry role (Admin) still applies, but a \
                    filesystem-scoped Admin token exists.",
        decision: "#18 option 1 or 3. Returns the operator's `/etc/nixos/custom.nix` - \
                   machine configuration, not filesystem data.",
    },
    MachineRead {
        method: "system.hardware.iommu",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.hardware.iommu\"` arm: \
                    `atnas_system::hardware::iommu_groups()`, no session check.",
        decision: "#18 option 1 or 3. IOMMU groups enumerate every PCI device.",
    },
    MachineRead {
        method: "system.hardware.summary",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.hardware.summary\"` arm: \
                    `atnas_system::hardware::system_summary()`, no session check.",
        decision: "#18 option 1 or 3. DMI, memory DIMMs (serial-bearing) and USB devices.",
    },
    MachineRead {
        method: "system.sensors",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.sensors\"` arm: `sensors::report()`, no session check. \
                    Reads `/sys/class/hwmon` and is cached for 5 s.",
        decision: "#18 option 1 or 3. Chip names, labels and live temperatures/fan speeds/rail \
                  voltages for the whole machine. Follows `system.hardware.summary` deliberately: \
                  both are host hardware state rather than filesystem data, and the dashboard \
                  sensor card is rendered for every role that can see the dashboard.",
    },
    MachineRead {
        method: "system.rdma.status",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.rdma.status\"` arm: `atnas_system::rdma::status()`, \
                    no session check.",
        decision: "#18 option 1 or 3.",
    },
    MachineRead {
        method: "system.passthrough.get",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.passthrough.get\"` arm: \
                    `atnas_system::passthrough::load()`, no session check.",
        decision: "#18 option 1 or 3. The vfio-pci claim list names host PCI devices.",
    },
    MachineRead {
        method: "system.network.get",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.network.get\"` arm: `state.network.get(mgmt)`. It \
                    reads `session.client_ip` for the management-interface hint, but never \
                    `session.filesystem` / `session.owner`, so the scope is not applied.",
        decision: "#18 option 1 or 3. Interface addresses and link state are machine-wide.",
    },
    MachineRead {
        method: "system.metrics.prometheus",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.metrics.prometheus\"` arm: proxies the sidecar's \
                    `/metrics` text, no session check.",
        decision: "#18 option 1 or 3.",
    },
    MachineRead {
        method: "system.metrics.history",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"system.metrics.history\"` arm: proxies `/api/history`, no \
                    session check.",
        decision: "#18 option 1 or 3. History is per resource name, including other \
                   filesystems' pools and NICs.",
    },
    MachineRead {
        method: "firmware.devices",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "system.rs `\"firmware.devices\"` arm: `state.firmware.list_devices()`, no \
                    session check.",
        decision: "#18 option 1 or 3. Every fwupd device with vendor and installed firmware.",
    },
    MachineRead {
        method: "service.protocol.list",
        router: "service.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "service.rs `\"service.protocol.list\"` arm: `state.protocols.list()`, no \
                    session check. The file's pre-arm gates cover protocol mutations only.",
        decision: "#18 option 1 or 3. Which sharing protocols are enabled is machine state.",
    },
    MachineRead {
        method: "apps.list",
        router: "apps.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "apps.rs `\"apps.list\"` arm: `state.apps.list()`, no session check. \
                    `apps::preflight_access_error` gates only `apps.fix_volume_perms` and \
                    `apps.registry_credentials.*`.",
        decision: "#18 option 1 or 3. Every app on the machine, with host paths and ports.",
    },
    MachineRead {
        method: "apps.get",
        router: "apps.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "apps.rs `\"apps.get\"` arm: `require_str(req, \"name\")` then \
                    `state.apps.get(name)`, no session check. Compare `apps.inspect`, whose \
                    arm does call `existing_app_access_error`.",
        decision: "#18 option 1 or 3. Reads another tenant's app record by name.",
    },
    MachineRead {
        method: "apps.status",
        router: "apps.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "apps.rs `\"apps.status\"` arm: `state.apps.status()`, no session check.",
        decision: "#18 option 1 or 3.",
    },
    MachineRead {
        method: "apps.stats",
        router: "apps.rs",
        verdict: Verdict::Allowed,
        scope: Scope::WholeMachine,
        enforcing: "apps.rs `\"apps.stats\"` arm: `state.apps.stats()`, no session check.",
        decision: "#18 option 1 or 3. Per-app CPU/memory/IO for every app.",
    },
    MachineRead {
        method: "fs.dependents",
        router: "fs.rs",
        verdict: Verdict::Allowed,
        scope: Scope::OwnNameRefusedSibling,
        enforcing: "fs.rs `filesystem_param` maps this method to the `name` param; the \
                    `try_route` gate calls `filesystem_scope_denied(session.filesystem, \
                    str_param(req, name))` and refuses any name that differs from the \
                    session's filesystem BEFORE the arm. Owner-scoped sessions are refused \
                    as well, through `scoped_inventory_access_error` + \
                    `owner_scoped_fs_read`.",
        decision: "The sibling-filesystem leak issue #18 describes does NOT exist today: the \
                   arm ignores the session, but the pre-arm gate checks the name. The \
                   remaining question is option 3 - whether the machine-readable contract \
                   should say so - because `x-atnas-access` is `role_based`.",
    },
    MachineRead {
        method: "system.operations.list",
        router: "system.rs",
        verdict: Verdict::Allowed,
        scope: Scope::FilteredToOwnFilesystem,
        enforcing: "system.rs `\"system.operations.list\"` arm passes \
                    `session.filesystem.as_deref()` into `build_operations()`, which filters \
                    every row through `filesystem_visible()`. Owner-scoped sessions are \
                    refused by `system_inventory_access_error`.",
        decision: "Not a leak: this is the shape #18 option 1 would give the other rows. Keep \
                   it as the reference implementation.",
    },
    MachineRead {
        method: "fs.locked_dependents",
        router: "fs.rs",
        verdict: Verdict::Allowed,
        scope: Scope::FilteredToOwnFilesystem,
        enforcing: "fs.rs `\"fs.locked_dependents\"` arm retains only entries whose \
                    `filesystem` equals `session.filesystem`; owner-scoped sessions are \
                    refused through `owner_scoped_fs_read`.",
        decision: "Not a leak: second reference implementation for #18 option 1.",
    },
];

/// The method names issue #18 is responsible for, exactly as the issue lists them.
///
/// This is deliberately separate from [`MACHINE_READS`]: a row can be deleted, and
/// this list is what notices. A method that is renamed in the registry makes the
/// watcher stale (and the guard says so); a new method whose name matches
/// [`WATCHED_PREFIXES`] fails the guard until it is classified.
const WATCHED_METHODS: &[&str] = &[
    "apps.get",
    "apps.list",
    "apps.stats",
    "apps.status",
    "device.external.list",
    "device.list",
    "firmware.devices",
    "fs.dependents",
    "service.protocol.list",
    "system.custom_config.get",
    "system.disks",
    "system.health",
    "system.info",
    "system.network.get",
    "system.passthrough.get",
    "system.rdma.status",
    "system.status",
    "system.stats",
];

/// Name families whose members are all whole-machine reads, so the prefix is
/// enough to demand a row. `apps.*` and `firmware.*` are listed method by method
/// in [`WATCHED_METHODS`] because those namespaces also contain mutations; a prefix
/// there would force the table to classify writes as reads.
///
/// Known blind spot, stated rather than papered over: a new whole-machine read
/// outside every family above (say `system.temperature`) is NOT caught by the
/// guard. The families are the scope this table took on; widening them is how the
/// next read gets covered.
const WATCHED_PREFIXES: &[&str] = &["system.hardware.", "system.metrics."];

fn engine_source(relative: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src")
        .join(relative);
    std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
}

/// One helper function's source, from its signature line to the first line that
/// is exactly `}`. Same technique as `authorization_guard_tests`.
fn helper_body(file: &str, helper: &str) -> String {
    let source = read_source(file);
    let start = position(&source, &format!("fn {helper}("));
    source[start..]
        .split('\n')
        .take_while(|line| line.trim() != "}")
        .collect::<Vec<_>>()
        .join("\n")
}

/// Quoted tokens containing a dot in a chunk of router source: method names, for
/// the helpers that list methods as strings.
fn quoted_method_tokens(text: &str) -> BTreeSet<String> {
    text.split('"')
        .skip(1)
        .step_by(2)
        .filter(|token| token.contains('.'))
        .map(str::to_string)
        .collect()
}

/// The pre-arm inventory gates: the methods each helper names. `system.operations.list`
/// appears here because the system helper names it, but that refusal is tied to
/// `session.owner.is_some()`; for a FILESYSTEM-scoped session it is allowed. The
/// tests that use this set are only for `Scope::WholeMachine` rows, which is why the
/// over-approximation is sound.
fn inventory_gated_methods() -> BTreeSet<String> {
    let mut gated = quoted_method_tokens(&helper_body("fs.rs", "scoped_inventory_access_error"));
    gated.extend(quoted_method_tokens(&helper_body(
        "system.rs",
        "system_inventory_access_error",
    )));
    gated
}

/// `method -> param name` for the methods whose scope is checked against a request
/// param before dispatch, parsed out of `fs.rs::filesystem_param`.
///
/// The table reads `"method" | "method" ... => Some("param"),`, so every `=>` ends
/// the method list and the following chunk starts with `Some("param")`.
fn filesystem_param_mapping() -> BTreeMap<String, String> {
    let body = helper_body("fs.rs", "filesystem_param");
    let chunks: Vec<&str> = body.split("=> ").collect();
    let mut mapping = BTreeMap::new();
    for window in chunks.windows(2) {
        let Some(param) = param_in_chunk(window[1]) else {
            continue;
        };
        for token in window[0].split('"').skip(1).step_by(2) {
            if token.contains('.') {
                mapping.insert(token.to_string(), param.clone());
            }
        }
    }
    mapping
}

/// The `Some("param")` an arm resolves to, if it has one.
fn param_in_chunk(chunk: &str) -> Option<String> {
    let after = chunk.trim_start().strip_prefix("Some(\"")?;
    let end = after.find('"')?;
    Some(after[..end].to_string())
}

/// The param an arm hands to `require_str`, which is the value it will actually
/// operate on.
fn required_str_param(arm: &str) -> String {
    let marker = "require_str(req, \"";
    let start = position(arm, marker) + marker.len();
    let rest = &arm[start..];
    let end = rest
        .find('"')
        .unwrap_or_else(|| panic!("the require_str param name is not terminated"));
    rest[..end].to_string()
}

/// Every method the registry declares, parsed from `registry/methods.rs` (the same
/// line-oriented scan as `authorization_guard_tests::registry_entries`, kept local
/// because that module is not ours to edit).
fn registry_method_names() -> BTreeSet<String> {
    let source = engine_source("registry/methods.rs");
    source
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            let rest = line.strip_prefix("name: \"")?;
            let end = rest.find('"')?;
            Some(rest[..end].to_string())
        })
        .collect()
}

/// Asserts the three facts that let a filesystem-scoped session reach an arm today,
/// then returns the arm's source so the test can pin what it returns:
///   1. the registry publishes no unscoped requirement for the method;
///   2. neither inventory gate names it;
///   3. the arm never consults `session.filesystem` / `session.owner`.
///
/// `AppState` has no test constructor, so the arm itself cannot be executed here;
/// these three facts are the strongest available proxy, and the per-method tests
/// below add the payload-specific pin so the claim is not generic.
fn assert_scoped_session_reaches_the_arm(router: &str, method: &str) -> String {
    assert_eq!(
        crate::registry::endpoint_access_for(method),
        "role_based",
        "{method} is now published as needing an unscoped session, but MACHINE_READS \
         classifies it as ALLOWED for a filesystem-scoped session. Change the row (and \
         say so in its decision) rather than this assertion."
    );
    assert!(
        !inventory_gated_methods().contains(method),
        "{method} is now named by an inventory gate helper, but MACHINE_READS says a \
         filesystem-scoped session reaches it. Move the row to REFUSED."
    );
    let source = read_source(router);
    let arm = arm_source(&source, method).to_string();
    for field in ["session.filesystem", "session.owner"] {
        assert!(
            !arm.contains(field),
            "{method}'s arm now filters by `{field}`, but MACHINE_READS says it returns \
             whole-machine data. Update the row and this test together."
        );
    }
    arm
}

/// The table must not silently lose a row, name a method the registry does not
/// have, or miss a member of a family it claims to cover.
///
/// The guard is bidirectional for the watched families: registry -> table catches a
/// new whole-machine read, table -> registry catches a stale one. It cannot think of
/// a family nobody listed; that is what the doc comment on `WATCHED_PREFIXES` is for.
/// Adding a whole-machine read requires touching this table, by design.
#[test]
fn a_new_whole_machine_read_cannot_be_added_without_a_row_in_this_table() {
    let registry = registry_method_names();
    assert!(
        registry.len() > 300,
        "the registry parser found only {} methods - it probably broke",
        registry.len()
    );

    let mut classified: BTreeMap<&str, &MachineRead> = BTreeMap::new();
    for read in MACHINE_READS {
        assert!(
            classified.insert(read.method, read).is_none(),
            "method `{}` is classified twice in MACHINE_READS",
            read.method
        );
        assert!(
            registry.contains(read.method),
            "MACHINE_READS classifies `{}`, which is not in registry/methods.rs. Either \
             the method was renamed (update the row and WATCHED_METHODS) or it was \
             removed (delete the row)",
            read.method
        );
        assert!(
            !read.enforcing.trim().is_empty() && !read.decision.trim().is_empty(),
            "the row for `{}` must name the enforcing code and the pending decision",
            read.method
        );
    }

    for method in WATCHED_METHODS {
        assert!(
            registry.contains(*method),
            "WATCHED_METHODS lists `{method}`, which the registry no longer declares"
        );
        assert!(
            classified.contains_key(method),
            "WATCHED_METHODS lists `{method}` but MACHINE_READS has no row for it - the \
             table fell behind the list it is checked against"
        );
    }

    let mut family_members = Vec::new();
    for name in &registry {
        if WATCHED_PREFIXES
            .iter()
            .any(|prefix| name.starts_with(prefix))
        {
            family_members.push(name.clone());
        }
    }
    assert!(
        !family_members.is_empty(),
        "the prefix scan found no methods - WATCHED_PREFIXES is wrong"
    );
    for name in &family_members {
        assert!(
            classified.contains_key(name.as_str()),
            "registry method `{name}` belongs to a watched whole-machine family but has \
             no row in MACHINE_READS. Classify it (allowed or refused, with the enforcing \
             code) and add a characterization test - issue #18 cannot decide what it \
             cannot see"
        );
    }
}

/// REFUSED rows must stay refused by the gate that names them, and stay published
/// as such. This is the reality check for the three methods in the issue's first
/// column; it reads the same two helpers the gate calls.
#[test]
fn refused_rows_are_published_as_root_equivalent_and_the_gate_runs_above_the_arm() {
    let fs_gate = quoted_method_tokens(&helper_body("fs.rs", "scoped_inventory_access_error"));
    let system_gate =
        quoted_method_tokens(&helper_body("system.rs", "system_inventory_access_error"));

    let mut refused = 0;
    for read in MACHINE_READS
        .iter()
        .filter(|read| read.verdict == Verdict::Refused)
    {
        refused += 1;
        let (gate_call, gate_set) = match read.router {
            "fs.rs" => (
                "if let Some(message) = scoped_inventory_access_error(&req.method, session)",
                &fs_gate,
            ),
            "system.rs" => (
                "if let Some(message) = system_inventory_access_error(&req.method, session)",
                &system_gate,
            ),
            other => panic!(
                "refused row `{}` lives in router/{other}, which has no inventory gate; \
                 update this test's gate table",
                read.method
            ),
        };
        assert!(
            gate_set.contains(read.method),
            "the {} helper no longer names `{}`, but MACHINE_READS says it refuses a \
             filesystem-scoped session",
            read.router,
            read.method
        );
        assert_eq!(
            crate::registry::endpoint_access_for(read.method),
            "root_equivalent",
            "`{}` refuses every scoped session, so x-atnas-access must say so",
            read.method
        );
        assert!(
            crate::registry::UNSCOPED_SESSION_REQUIRED_METHODS.contains(&read.method),
            "`{}` is enforced as needing an unscoped session but is missing from the \
             published list",
            read.method
        );

        let source = read_source(read.router);
        let gate = position(&source, gate_call);
        let denial = gate + position(&source[gate..], "return Some(err(req, message));");
        let dispatch = position(&source, "Some(match req.method.as_str() {");
        let arm = position(&source, &format!("\n        \"{}\" =>", read.method));
        assert!(
            gate < denial && denial < dispatch,
            "the inventory gate must return its denial before the arm table is entered in \
             router/{}",
            read.router
        );
        assert!(
            denial < arm,
            "router/{}: the denial for `{}` must precede the arm, or the arm runs first",
            read.router,
            read.method
        );
    }

    assert_eq!(
        refused, 3,
        "the issue's REFUSED column has three methods; a fourth needs its own row and a \
         source-order check"
    );
}

/// Each row's scope claim must still match the arm it names. This keeps a row from
/// being written as ALLOWED/filtered while the arm actually does the opposite.
#[test]
fn every_rows_scope_claim_still_matches_the_arm_it_names() {
    let mapping = filesystem_param_mapping();
    assert!(
        mapping.len() >= 30,
        "the filesystem_param parser found {} entries - it probably broke",
        mapping.len()
    );

    for read in MACHINE_READS {
        let source = read_source(read.router);
        let arm = arm_source(&source, read.method);
        match (read.verdict, read.scope) {
            (Verdict::Allowed, Scope::WholeMachine) => assert!(
                !inventory_gated_methods().contains(read.method),
                "`{}` is classified ALLOWED/whole-machine but an inventory gate names it",
                read.method
            ),
            (Verdict::Allowed, Scope::FilteredToOwnFilesystem) => assert!(
                arm.contains("session.filesystem"),
                "`{}` is classified as filtered to the session's filesystem, but its arm \
                 does not mention session.filesystem",
                read.method
            ),
            (Verdict::Allowed, Scope::OwnNameRefusedSibling) => assert_eq!(
                mapping.get(read.method).map(String::as_str),
                Some("name"),
                "`{}` is classified as own-name-only, but filesystem_param does not map \
                 it to a param",
                read.method
            ),
            (Verdict::Refused, _) => assert!(
                crate::registry::UNSCOPED_SESSION_REQUIRED_METHODS.contains(&read.method),
                "`{}` is classified REFUSED but is not published as unscoped-only",
                read.method
            ),
        }
    }
}

// ---------------------------------------------------------------------------
// One characterization test per ALLOWED row.
//
// Every doc comment below states the same three things, because a future reader
// must not mistake the pin for an endorsement: this is the CURRENT behaviour, it
// may be a leak, and issue #18 decides whether it should change. If one of these
// fails, the production behaviour moved - update the row and the doc comment, and
// check whether #18 has actually chosen a side.
// ---------------------------------------------------------------------------

/// CURRENT behaviour, not an endorsement: a session scoped to `/fs/first` can call
/// `system.disks` and receives one `DiskHealth` record per drive in the machine.
/// That record carries `model`, `serial`, `firmware` and the controller's PCI
/// address, so a token that cannot list its own pool can still fingerprint every
/// disk. This may be a leak; issue #18 decides whether it should change (option 1:
/// gate it like `device.list`; option 3: state the scope in the description).
#[test]
fn system_disks_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.disks");
    assert!(
        arm.contains("/api/disks") && arm.contains("DiskHealth"),
        "system.disks no longer proxies the metrics disk endpoint into DiskHealth: {arm}"
    );
    assert!(
        registry_description("system.disks").contains("S.M.A.R.T."),
        "the registry no longer describes system.disks as SMART data; re-check what the \
         payload exposes before trusting this row"
    );
}

/// CURRENT behaviour, not an endorsement: a scoped session receives `SystemStats`
/// for the whole machine, per-disk I/O included. This may be a leak; issue #18
/// decides whether it should change.
#[test]
fn system_stats_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.stats");
    assert!(
        arm.contains("/api/stats") && arm.contains("SystemStats"),
        "system.stats no longer proxies /api/stats into SystemStats: {arm}"
    );
    assert!(
        registry_description("system.stats").contains("disk I/O"),
        "the registry no longer advertises per-disk I/O in system.stats"
    );
}

/// CURRENT behaviour, not an endorsement: a scoped session learns the hostname, OS
/// version and uptime of the machine. This may be a leak; issue #18 decides whether
/// it should change.
#[test]
fn system_info_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.info");
    assert!(
        arm.contains("state.system.info()"),
        "system.info no longer reads state.system.info(): {arm}"
    );
    assert!(registry_description("system.info").contains("hostname"));
}

/// CURRENT behaviour, not an endorsement: a scoped session receives the health of
/// every systemd service on the machine. This may be a leak; issue #18 decides
/// whether it should change.
#[test]
fn system_health_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.health");
    assert!(
        arm.contains("state.system.health()"),
        "system.health no longer reads state.system.health(): {arm}"
    );
    assert!(registry_description("system.health").contains("systemd services"));
}

/// CURRENT behaviour, not an endorsement: a filesystem-scoped Admin token can read
/// the operator's `/etc/nixos/custom.nix`. The role gate (Admin) still applies, so
/// this is narrower than the others, but scope is not role - any Admin token bound
/// to a filesystem sees it. This may be a leak; issue #18 decides.
#[test]
fn system_custom_config_get_is_readable_by_a_filesystem_scoped_admin_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.custom_config.get");
    assert!(
        arm.contains("custom_config_get()"),
        "system.custom_config.get no longer calls custom_config_get(): {arm}"
    );
    assert!(registry_description("system.custom_config.get").contains("/etc/nixos/custom.nix"));
}

/// CURRENT behaviour, not an endorsement: a scoped session receives every IOMMU
/// group with its PCI device members. This may be a leak; issue #18 decides.
#[test]
fn system_hardware_iommu_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.hardware.iommu");
    assert!(
        arm.contains("iommu_groups"),
        "system.hardware.iommu no longer reads iommu_groups: {arm}"
    );
}

/// CURRENT behaviour, not an endorsement: a scoped session receives the DMI
/// summary, memory DIMMs, USB devices and TPM/Secure Boot state of the machine.
/// This may be a leak; issue #18 decides.
#[test]
fn system_hardware_summary_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.hardware.summary");
    assert!(
        arm.contains("system_summary"),
        "system.hardware.summary no longer reads system_summary: {arm}"
    );
    assert!(registry_description("system.hardware.summary").contains("DMI"));
}

/// CURRENT behaviour, not an endorsement: a scoped session receives every
/// hwmon chip's temperature, fan speed and rail voltage for the whole machine.
///
/// Classified like `system.hardware.summary` on purpose — see that row's
/// `decision`: both report physical hardware, not filesystem contents. The
/// description states the scope so a consumer of the catalog can tell.
#[test]
fn system_sensors_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.sensors");
    assert!(
        arm.contains("sensors::report()"),
        "system.sensors no longer reads the hwmon inventory through sensors::report(): {arm}"
    );
    assert!(
        registry_description("system.sensors").contains("filesystem-scoped sessions"),
        "the registry description must keep saying who can see this host-wide read"
    );
}

/// CURRENT behaviour, not an endorsement: a scoped session receives RDMA device
/// and listener state for the machine. This may be a leak; issue #18 decides.
#[test]
fn system_rdma_status_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.rdma.status");
    assert!(
        arm.contains("rdma::status"),
        "system.rdma.status no longer reads rdma::status: {arm}"
    );
}

/// CURRENT behaviour, not an endorsement: a scoped session receives the vfio-pci
/// passthrough claim list, i.e. which host PCI devices are reserved. This may be a
/// leak; issue #18 decides.
#[test]
fn system_passthrough_get_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.passthrough.get");
    assert!(
        arm.contains("passthrough::load"),
        "system.passthrough.get no longer reads passthrough::load: {arm}"
    );
    assert!(registry_description("system.passthrough.get").contains("vfio-pci"));
}

/// CURRENT behaviour, not an endorsement: a scoped session receives live network
/// configuration for every interface. Note the arm DOES consult the session - for
/// `client_ip`, to pick a management-interface hint - but never for the scope, so
/// the response is still machine-wide. This may be a leak; issue #18 decides.
#[test]
fn system_network_get_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.network.get");
    assert!(
        arm.contains("session.client_ip") && arm.contains("state.network.get(mgmt)"),
        "system.network.get changed shape; re-check that it still uses client_ip for the \
         mgmt hint and nothing for scope: {arm}"
    );
}

/// CURRENT behaviour, not an endorsement: a scoped session can proxy the raw
/// Prometheus scrape of the whole machine. This may be a leak; issue #18 decides.
#[test]
fn system_metrics_prometheus_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.metrics.prometheus");
    assert!(
        arm.contains("/metrics") && arm.contains("text()"),
        "system.metrics.prometheus no longer proxies the raw scrape: {arm}"
    );
}

/// CURRENT behaviour, not an endorsement: a scoped session can ask for historical
/// metrics by resource name, including resources belonging to other filesystems.
/// This may be a leak; issue #18 decides.
#[test]
fn system_metrics_history_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "system.metrics.history");
    assert!(
        arm.contains("/api/history"),
        "system.metrics.history no longer proxies /api/history: {arm}"
    );
}

/// CURRENT behaviour, not an endorsement: a scoped session receives every fwupd
/// device with vendor and installed firmware version. This may be a leak; issue
/// #18 decides.
#[test]
fn firmware_devices_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("system.rs", "firmware.devices");
    assert!(
        arm.contains("list_devices"),
        "firmware.devices no longer lists devices: {arm}"
    );
    assert!(registry_description("firmware.devices").contains("fwupdmgr"));
}

/// CURRENT behaviour, not an endorsement: a scoped session learns which sharing
/// protocols the machine runs. This may be a leak; issue #18 decides.
#[test]
fn service_protocol_list_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("service.rs", "service.protocol.list");
    assert!(
        arm.contains("state.protocols.list()"),
        "service.protocol.list no longer reads state.protocols.list(): {arm}"
    );
}

/// CURRENT behaviour, not an endorsement: a scoped session receives every app on
/// the machine, with host paths, ports and unsafe flags. This may be a leak; issue
/// #18 decides.
#[test]
fn apps_list_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("apps.rs", "apps.list");
    assert!(
        arm.contains("state.apps.list()"),
        "apps.list no longer reads state.apps.list(): {arm}"
    );
    assert!(registry_description("apps.list").contains("List every ATNAS-managed app"));
}

/// CURRENT behaviour, not an endorsement: a scoped session can read another
/// tenant's app record by name. The arm is a bare `state.apps.get(name)`, unlike
/// `apps.inspect`, which runs `existing_app_access_error` first. This may be a
/// leak; issue #18 decides.
#[test]
fn apps_get_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("apps.rs", "apps.get");
    assert!(
        arm.contains("state.apps.get(name)") && arm.contains("require_str(req, \"name\")"),
        "apps.get changed shape; re-check whether it gained a scope check: {arm}"
    );
}

/// CURRENT behaviour, not an endorsement: a scoped session receives the apps
/// subsystem's runtime status, including Docker version and storage path. This may
/// be a leak; issue #18 decides.
#[test]
fn apps_status_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("apps.rs", "apps.status");
    assert!(
        arm.contains("state.apps.status()"),
        "apps.status no longer reads state.apps.status(): {arm}"
    );
}

/// CURRENT behaviour, not an endorsement: a scoped session receives live CPU,
/// memory, network and block-I/O totals for every app on the machine. This may be
/// a leak; issue #18 decides.
#[test]
fn apps_stats_is_readable_by_a_filesystem_scoped_session_today() {
    let arm = assert_scoped_session_reaches_the_arm("apps.rs", "apps.stats");
    assert!(
        arm.contains("state.apps.stats()"),
        "apps.stats no longer reads state.apps.stats(): {arm}"
    );
}

/// CURRENT behaviour, not an endorsement: `fs.dependents` is readable for the
/// session's OWN filesystem, and only for it - the sibling case is proven refused
/// by `fs_dependents_refuses_a_sibling_filesystem_name_today` below. That half is
/// the correct behaviour; issue #18 decides only how the contract should describe
/// it. If #18 chooses to loosen the rule (option 2), this is the test to change.
#[test]
fn fs_dependents_is_readable_for_the_sessions_own_filesystem_today() {
    assert_eq!(
        crate::registry::endpoint_access_for("fs.dependents"),
        "role_based",
        "fs.dependents takes a scoped filesystem param; if it ever becomes a global \
         refusal, the row and this test move together"
    );
    assert_eq!(
        filesystem_param_mapping()
            .get("fs.dependents")
            .map(String::as_str),
        Some("name"),
        "fs.dependents must stay in filesystem_param's `name` group"
    );
    let source = read_source("fs.rs");
    let arm = arm_source(&source, "fs.dependents").to_string();
    assert!(
        arm.contains("find_dependents(state, name)"),
        "fs.dependents no longer enumerates by name: {arm}"
    );
    assert!(
        quoted_method_tokens(&helper_body("fs.rs", "owner_scoped_fs_read"))
            .contains("fs.dependents"),
        "fs.dependents left owner_scoped_fs_read; owner-scoped sessions would reach the \
         sibling enumeration"
    );
}

/// CURRENT behaviour, not an endorsement: `system.operations.list` is ONE OF THE
/// TWO rows that already narrows to the session - the arm passes
/// `session.filesystem` into `build_operations`, which filters every row through
/// `filesystem_visible`. Owner-scoped sessions are refused at the gate. This is the
/// shape #18 option 1 would give the other allowed rows; issue #18 decides whether
/// to extend it.
#[test]
fn system_operations_list_is_filtered_to_the_scoped_filesystem_today() {
    assert_eq!(
        crate::registry::endpoint_access_for("system.operations.list"),
        "role_based"
    );
    let source = read_source("system.rs");
    let arm = arm_source(&source, "system.operations.list").to_string();
    assert!(
        arm.contains("build_operations(state, session.filesystem.as_deref())"),
        "system.operations.list no longer passes the session scope into build_operations: \
         {arm}"
    );
    assert!(
        source.contains("fn filesystem_visible("),
        "filesystem_visible() disappeared; the filter this row relies on is gone"
    );
    let gate = helper_body("system.rs", "system_inventory_access_error");
    assert!(
        gate.contains("\"system.operations.list\" && session.owner.is_some()"),
        "the owner-scope branch for system.operations.list changed shape: {gate}"
    );
    assert!(
        !crate::registry::UNSCOPED_SESSION_REQUIRED_METHODS.contains(&"system.operations.list"),
        "system.operations.list refuses only OWNER-scoped sessions; publishing it as \
         needing an unscoped session would be false"
    );
}

/// CURRENT behaviour, not an endorsement: `fs.locked_dependents` narrows to the
/// session's filesystem inside the arm (`retain`), and owner-scoped sessions are
/// refused. Second reference implementation for #18 option 1.
#[test]
fn fs_locked_dependents_is_filtered_to_the_scoped_filesystem_today() {
    let source = read_source("fs.rs");
    let arm = arm_source(&source, "fs.locked_dependents").to_string();
    assert!(
        arm.contains("if let Some(filesystem) = session.filesystem.as_deref()")
            && arm.contains("retain(|entry| entry.filesystem == filesystem)"),
        "fs.locked_dependents no longer filters to the session's filesystem: {arm}"
    );
    assert!(
        quoted_method_tokens(&helper_body("fs.rs", "owner_scoped_fs_read"))
            .contains("fs.locked_dependents"),
        "fs.locked_dependents left owner_scoped_fs_read"
    );
}

/// The issue's most alarming claim, tested instead of re-read: can a session bound
/// to `/fs/first` name a SIBLING filesystem in `fs.dependents` and enumerate its
/// subvolumes, apps, VMs, shares and backups?
///
/// CURRENT answer: NO. Issue #18 says the arm "only refuses OWNER-scoped sessions",
/// and the arm alone does ignore the session - but the check is twelve lines above
/// it: `try_route` maps the method to its `name` param and refuses any name that
/// differs from the session's filesystem, before the arm table is entered.
/// Owner-scoped sessions are refused too. What is left is a documentation
/// question (#18 option 3), not an authorization hole.
///
/// This test asserts the whole chain, because it is the only test that keeps
/// `fs.dependents` in `filesystem_param`: dropping that one name re-opens the hole
/// and every other test stays green. `AppState` has no test constructor, so the
/// helper itself cannot be called from here; its body is asserted, and the rule is
/// applied to the values the real `str_param` / `require_str` extract.
#[test]
fn fs_dependents_refuses_a_sibling_filesystem_name_today() {
    // 1. The method is dispatched with a filesystem-name parameter.
    let mapping = filesystem_param_mapping();
    assert!(mapping.len() >= 30, "the filesystem_param parser broke");
    assert_eq!(
        mapping.get("fs.dependents").map(String::as_str),
        Some("name"),
        "`fs.dependents` must stay in filesystem_param's `name` group. Removing it lets a \
         scoped session name a SIBLING filesystem - the exact hole issue #18 describes - \
         and no other test would notice."
    );

    // 2. The gate and the arm read the SAME param, so there is no key mismatch to slip through.
    let source = read_source("fs.rs");
    let arm_text = arm_source(&source, "fs.dependents").to_string();
    let arm_param = required_str_param(&arm_text);
    assert_eq!(arm_param, "name");
    assert_eq!(
        mapping.get("fs.dependents").map(String::as_str),
        Some(arm_param.as_str()),
        "the pre-arm gate and the arm disagree about which param holds the filesystem name"
    );

    // 3. A request from a token bound to /fs/first, naming the sibling `second`.
    let request: atnas_common::Request = serde_json::from_value(serde_json::json!({
        "jsonrpc": "2.0",
        "id": 18,
        "method": "fs.dependents",
        "params": { "name": "second" }
    }))
    .expect("the issue's request parses");
    let requested = super::str_param(&request, &arm_param);
    assert_eq!(requested, Some("second"), "the gate reads the sibling name");
    assert_eq!(
        super::require_str(&request, &arm_param).ok(),
        Some("second"),
        "the arm would read the same sibling name"
    );

    // 4. The gate compares that name with the session and refuses a mismatch.
    let predicate = helper_body("fs.rs", "filesystem_scope_denied");
    assert!(
        predicate.contains("requested != scope"),
        "filesystem_scope_denied must keep refusing a name that differs from the \
         session's filesystem: {predicate}"
    );
    let gate = position(
        &source,
        "if let Some(param) = filesystem_param(&req.method)",
    );
    let denied = gate
        + position(
            &source[gate..],
            "filesystem_scope_denied(session.filesystem.as_deref(), str_param(req, param))",
        );
    let dispatch = position(&source, "Some(match req.method.as_str() {");
    let arm = position(&source, "\n        \"fs.dependents\" =>");
    assert!(
        gate < denied && denied < dispatch,
        "the filesystem-name gate must be evaluated before the arm table"
    );
    assert!(
        denied < arm,
        "the gate must refuse before fs.dependents' arm can run"
    );
    assert!(
        source[gate..dispatch].contains("return Some(err(req, \"access denied\"));"),
        "the filesystem-name gate must return an error, not fall through"
    );

    // 5. The arm itself has no second check. That is why the list membership in
    //    step 1 is load-bearing: it is the whole defence for this method.
    assert!(
        !arm_text.contains("session"),
        "the fs.dependents arm now checks the session itself, so the gate is no longer \
         the only line of defence: {arm_text}"
    );

    // 6. Owner-scoped sessions are refused as well (the issue's "only" is half-true:
    //    there IS an owner branch, but a filesystem branch also exists).
    assert!(
        quoted_method_tokens(&helper_body("fs.rs", "owner_scoped_fs_read"))
            .contains("fs.dependents"),
        "fs.dependents left owner_scoped_fs_read"
    );

    // 7. The token's filesystem really does reach the session; if it were dropped,
    //    the gate would compare against None and allow every name.
    let auth = engine_source("auth.rs");
    assert!(
        auth.contains("filesystem: t.filesystem.clone(),"),
        "the API-token session must carry the token's filesystem scope; without it the \
         gate has nothing to compare"
    );

    // 8. The lookup itself is by name only: if the gate ever moved, the arm would
    //    enumerate whatever filesystem it was handed.
    let dependents = engine_source("fs_dependents.rs");
    let signature = dependents
        .lines()
        .find(|line| line.contains("pub async fn find_dependents("))
        .expect("find_dependents is declared");
    assert!(
        !signature.contains("session"),
        "find_dependents now receives the session, so it may be doing its own scoping: \
         {signature}"
    );

    // 9. The verdict, applying the rule as written in fs.rs to the extracted values
    //    (`filesystem_scope_denied` is private to router::fs and cannot be called).
    let session_scope = Some("first");
    assert!(
        matches!((session_scope, requested), (Some(scope), Some(requested)) if requested != scope),
        "a sibling filesystem name must be refused"
    );
    assert!(
        !matches!((session_scope, Some("first")), (Some(scope), Some(requested)) if requested != scope),
        "the session's own filesystem must stay readable"
    );
}
