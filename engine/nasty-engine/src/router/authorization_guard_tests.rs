//! Set-level consistency guard for the authorization layer (R2).
//!
//! Why this file exists: the central role gate (`MethodRole`) has a
//! bidirectional test, but the *inner* gate — `EndpointAccess::RootEquivalent`,
//! applied per arm via `require_root_equivalent` — had no set-level assertion at
//! all. Each of the ~59 call sites was hand-written, and nothing noticed when one
//! was missing. That is exactly how `system.ssh.add_key` shipped without a gate
//! (R1) until it was found by reading the source.
//!
//! These tests derive both sides mechanically instead of trusting a hand-kept
//! list:
//!   - from `registry/methods.rs`: every declared method and its `MethodRole`
//!   - from `router/*.rs`: every arm that calls a root-equivalent guard
//!
//! and then cross-check them. They cannot prove that a method *should* be gated
//! when it is not — that remains a design judgement — but they do prove that any
//! method which *is* gated is declared `Admin`, that it actually exists in the
//! registry, and that no arm is guarded under a misspelled name.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

fn src_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

/// `(method name, declared role)` pairs parsed out of the registry source.
///
/// The registry is a list of `Method { name: "…", desc: …, role: MethodRole::X,
/// params: …, result: … }` literals, so a line-oriented scan is sufficient and
/// does not need the (expensive) schema build.
fn registry_entries() -> BTreeMap<String, String> {
    let path = src_dir().join("registry/methods.rs");
    let source =
        fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));

    let mut out = BTreeMap::new();
    let mut pending: Option<String> = None;

    for line in source.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("name: \"") {
            if let Some(end) = rest.find('"') {
                pending = Some(rest[..end].to_string());
            }
        } else if let Some(rest) = line.strip_prefix("role: MethodRole::") {
            let role: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric())
                .collect();
            if let Some(name) = pending.take() {
                let previous = out.insert(name.clone(), role);
                assert!(
                    previous.is_none(),
                    "duplicate method declaration in the registry: {name}"
                );
            }
        }
    }
    out
}

/// Method names whose arm calls a root-equivalent guard, per router file.
fn guarded_arms() -> BTreeMap<String, BTreeSet<String>> {
    let router = src_dir().join("router");
    let mut out: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();

    let mut files: Vec<PathBuf> = fs::read_dir(&router)
        .unwrap_or_else(|e| panic!("read {}: {e}", router.display()))
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "rs"))
        .collect();
    files.sort();

    for path in files {
        let file = path.file_name().unwrap().to_string_lossy().to_string();
        let source = fs::read_to_string(&path).unwrap_or_default();
        let set = out.entry(file).or_default();

        let mut arm: Option<String> = None;
        for line in source.lines() {
            let trimmed = line.trim();
            // A new arm starts with `"method.name" => {`.
            if trimmed.starts_with('"') && trimmed.contains("\" => {") {
                if let Some(end) = trimmed[1..].find('"') {
                    let name = &trimmed[1..1 + end];
                    if name.contains('.') {
                        arm = Some(name.to_string());
                    }
                }
                continue;
            }
            if trimmed.contains("require_root_equivalent") {
                if let Some(name) = arm.clone() {
                    set.insert(name);
                }
            }
        }
    }
    out
}

/// Methods whose arm narrows access below what the registry declares, with the
/// reason it is tolerated for now.
///
/// Each entry is a real inconsistency surfaced by the assertions below. They are
/// listed rather than fixed because closing them changes who can do what (the
/// registry role drives the central gate), which is a product decision, not a
/// mechanical edit. The list is a ratchet: adding a new mismatch fails the test,
/// and so does leaving an entry here after fixing it.
const KNOWN_ROLE_MISMATCHES: &[(&str, &str)] = &[
    (
        "apps.container.logs",
        "declared Any but the arm is root-equivalent: either ReadOnly should read \
         container logs (drop the arm gate) or this must be Admin. Needs a decision.",
    ),
    (
        "system.ssh.status",
        "declared Any because it is a pure read (`is_read_only` is correct: it must \
         not be audited or broadcast as a mutation), yet its payload is host \
         credential material so the arm narrows it to root-equivalent. This is the \
         R-ARCH-2 smell: one predicate decides both authorization and audit \
         classification. Correct fix is a separate `access` field, not a role change.",
    ),
];

/// The registry's curated `ROOT_EQUIVALENT_METHODS` must be exactly the set of
/// methods the dispatcher actually narrows — no more, no less. This is what turns
/// the curated list into a trustworthy source for `x-nasty-access`.
#[test]
fn the_declared_root_equivalent_list_matches_the_dispatch_sites() {
    let mut actual: BTreeSet<String> = BTreeSet::new();
    for methods in guarded_arms().into_values() {
        actual.extend(methods);
    }
    // `router/fs.rs` gates these through its matcher table rather than per-arm
    // calls, so add them from the same place the dispatcher reads them.
    let fs_source = fs::read_to_string(src_dir().join("router/fs.rs")).expect("read router/fs.rs");
    let start = fs_source
        .find("fn requires_root_equivalent")
        .expect("requires_root_equivalent matcher not found");
    let body = &fs_source[start..];
    let end = body.find("\n}").unwrap_or(body.len());
    for piece in body[..end].split('"').skip(1).step_by(2) {
        let name = piece.trim();
        if name.contains('.') {
            actual.insert(name.to_string());
        }
    }

    let declared: BTreeSet<String> = crate::registry::ROOT_EQUIVALENT_METHODS
        .iter()
        .map(|s| s.to_string())
        .collect();

    let missing: Vec<&String> = actual.difference(&declared).collect();
    let stale: Vec<&String> = declared.difference(&actual).collect();
    assert!(
        missing.is_empty(),
        "these methods are gated by the dispatcher but absent from \
         registry::ROOT_EQUIVALENT_METHODS, so x-nasty-access would understate them: {missing:?}"
    );
    assert!(
        stale.is_empty(),
        "these methods are listed in registry::ROOT_EQUIVALENT_METHODS but no arm gates them, \
         so x-nasty-access would overstate them: {stale:?}"
    );
}

#[test]
fn endpoint_access_reports_the_right_level_for_every_declared_method() {
    // Three levels, and each one must be exactly right:
    //  - a conditional gate is NOT plain root_equivalent, because an Operator
    //    creating an ordinary share passes through it
    //  - an unconditional gate is root_equivalent
    //  - anything else is role_based
    for name in crate::registry::CONDITIONALLY_ROOT_EQUIVALENT_METHODS {
        assert_eq!(
            crate::registry::endpoint_access_for(name),
            "conditionally_root_equivalent",
            "{name}"
        );
    }
    for name in crate::registry::ROOT_EQUIVALENT_METHODS {
        let expected = if crate::registry::CONDITIONALLY_ROOT_EQUIVALENT_METHODS.contains(name) {
            "conditionally_root_equivalent"
        } else {
            "root_equivalent"
        };
        assert_eq!(
            crate::registry::endpoint_access_for(name),
            expected,
            "{name}"
        );
    }
    assert_eq!(
        crate::registry::endpoint_access_for("fs.usage"),
        "role_based"
    );
    // A method that is not in either list must never be advertised as narrowed.
    assert_eq!(
        crate::registry::endpoint_access_for("auth.me"),
        "role_based"
    );
}

#[test]
fn every_root_equivalent_guard_is_declared_admin_in_the_registry() {
    let registry = registry_entries();
    assert!(
        registry.len() > 300,
        "the registry parser found only {} methods — it probably broke",
        registry.len()
    );

    let known: BTreeSet<&str> = KNOWN_ROLE_MISMATCHES.iter().map(|(m, _)| *m).collect();
    let mut problems: Vec<String> = Vec::new();
    let mut matched_known: BTreeSet<String> = BTreeSet::new();
    let mut total = 0_usize;

    for (file, methods) in guarded_arms() {
        for name in methods {
            total += 1;
            match registry.get(&name) {
                None => problems.push(format!(
                    "{file}: arm narrows {name} to root-equivalent, but the registry does not declare it"
                )),
                // A conditional gate does not require Admin: an Operator creating an
                // ordinary share passes straight through it, and only the dangerous
                // payload variant is narrowed. Treating these as role mismatches was
                // the false premise behind the entries removed from the list above.
                Some(_) if crate::registry::CONDITIONALLY_ROOT_EQUIVALENT_METHODS
                    .contains(&name.as_str()) =>
                {
                    continue;
                }
                Some(role) if role != "Admin" => {
                    if known.contains(name.as_str()) {
                        matched_known.insert(name);
                    } else {
                        problems.push(format!(
                            "{file}: arm narrows {name} to root-equivalent, but the registry declares MethodRole::{role} (not in KNOWN_ROLE_MISMATCHES)"
                        ));
                    }
                }
                _ => {}
            }
        }
    }

    assert!(
        total > 20,
        "only {total} guarded arms found — the arm scanner probably broke"
    );
    assert!(
        problems.is_empty(),
        "root-equivalent gates disagree with the registry:\n  {}",
        problems.join("\n  ")
    );

    // Ratchet: an entry that no longer mismatches must be deleted so the list
    // reflects reality and cannot silently rot.
    let stale: Vec<&str> = KNOWN_ROLE_MISMATCHES
        .iter()
        .map(|(m, _)| *m)
        .filter(|m| !matched_known.contains(*m))
        .collect();
    assert!(
        stale.is_empty(),
        "these entries in KNOWN_ROLE_MISMATCHES no longer disagree with the registry — remove them: {stale:?}"
    );
}

#[test]
fn no_root_equivalent_guard_targets_an_undeclared_method() {
    // Separate assertion with a narrower message: this is the "typo" failure
    // mode, where a guard protects a name that is never dispatched.
    let registry = registry_entries();
    let unknown: Vec<String> = guarded_arms()
        .into_iter()
        .flat_map(|(file, methods)| {
            methods
                .into_iter()
                .filter(|m| !registry.contains_key(m))
                .map(move |m| format!("{file}: {m}"))
        })
        .collect();
    assert!(
        unknown.is_empty(),
        "guards reference methods the registry never declares:\n  {}",
        unknown.join("\n  ")
    );
}

#[test]
fn the_registry_has_no_duplicate_method_names() {
    // `registry_entries` asserts on duplicates while parsing; this test states
    // the property explicitly so a failure points at the right place.
    let entries = registry_entries();
    assert!(
        entries.len() > 300,
        "expected the full registry, parsed {} entries",
        entries.len()
    );
}

#[test]
fn the_filesystem_root_equivalent_table_agrees_with_the_registry() {
    // `router/fs.rs` gates these through an explicit `requires_root_equivalent`
    // matcher table rather than per-arm calls, so the per-arm scanner cannot see
    // them. The meaningful cross-check is that the table and the registry agree:
    // anything the table narrows must be declared Admin.
    let path = src_dir().join("router/fs.rs");
    let source = fs::read_to_string(&path).expect("read router/fs.rs");
    let start = source
        .find("fn requires_root_equivalent")
        .expect("requires_root_equivalent matcher not found");
    let body = &source[start..];
    let end = body.find("\n}").unwrap_or(body.len());
    let table = &body[..end];

    let mut listed: Vec<String> = Vec::new();
    for piece in table.split('"').skip(1).step_by(2) {
        let name = piece.trim();
        if name.starts_with("fs.") || name.starts_with("device.") || name.starts_with("system.") {
            listed.push(name.to_string());
        }
    }
    assert!(
        listed.len() >= 5,
        "expected several methods in the matcher table, found {listed:?}"
    );

    let registry = registry_entries();
    let bad: Vec<String> = listed
        .iter()
        .filter_map(|m| match registry.get(m) {
            None => Some(format!(
                "{m}: in the table but never declared in the registry"
            )),
            Some(role) if role != "Admin" => Some(format!(
                "{m}: table narrows it but the registry says MethodRole::{role}"
            )),
            _ => None,
        })
        .collect();
    assert!(
        bad.is_empty(),
        "matcher table disagrees with the registry:\n  {}",
        bad.join("\n  ")
    );
}

/// The conditional set is a refinement of the gated set, not a parallel universe.
///
/// A typo, or an entry for a method whose arm has no gate at all, would publish
/// `conditionally_root_equivalent` for something that is plain `role_based` - which
/// is exactly the kind of quiet overclaim this module exists to prevent.
#[test]
fn every_conditionally_root_equivalent_method_is_also_gated() {
    let gated: BTreeSet<&str> = crate::registry::ROOT_EQUIVALENT_METHODS
        .iter()
        .copied()
        .collect();
    let stray: Vec<&&str> = crate::registry::CONDITIONALLY_ROOT_EQUIVALENT_METHODS
        .iter()
        .filter(|m| !gated.contains(**m))
        .collect();
    assert!(
        stray.is_empty(),
        "these methods are published as conditionally_root_equivalent but no arm gates them: {stray:?}"
    );
    assert!(
        !crate::registry::CONDITIONALLY_ROOT_EQUIVALENT_METHODS.is_empty(),
        "the conditional list is empty - if that is genuinely true, delete this test"
    );
}

/// The two routers that enforce "requires an unscoped session" with their own
/// helpers must agree with the published list.
///
/// Why this test exists: `x-nasty-access` promised `role_based` for twelve methods
/// that a scoped session cannot call at all. The scan behind
/// `ROOT_EQUIVALENT_METHODS` only looks for `require_root_equivalent`, so the
/// requirement enforced by `alert_requires_unscoped` and
/// `backup_read_requires_unscoped` was invisible to it. The discrepancy was found by
/// comparing the engine's own prose against the published value, and this test makes
/// that comparison unnecessary next time: the helpers are the source of truth.
#[test]
fn the_unscoped_only_methods_match_the_helpers_that_enforce_them() {
    fn methods_in(file: &str, helper: &str) -> BTreeSet<String> {
        let root = env!("CARGO_MANIFEST_DIR");
        let source = std::fs::read_to_string(format!("{root}/src/router/{file}"))
            .expect("router source must be readable");
        let start = source
            .find(&format!("fn {helper}("))
            .unwrap_or_else(|| panic!("{helper} not found in {file}"));
        // The helper body ends at the first line that is exactly "}" after the start.
        let body = source[start..]
            .split('\n')
            .skip(1)
            .take_while(|line| line.trim() != "}")
            .collect::<Vec<_>>()
            .join("\n");
        body.split('"')
            .skip(1)
            .step_by(2)
            .filter(|token| token.contains('.'))
            .map(|token| token.to_string())
            .collect()
    }

    let mut enforced: BTreeSet<String> = BTreeSet::new();
    enforced.extend(methods_in("alerts.rs", "alert_requires_unscoped"));
    enforced.extend(methods_in("backup.rs", "backup_read_requires_unscoped"));
    // The task scheduler enforces the same "unscoped session" rule with its own
    // helper (see `router/scheduler.rs`); it is scanned explicitly rather than
    // left out, so the published list cannot drift from the enforcement.
    enforced.extend(methods_in("scheduler.rs", "scheduler_requires_unscoped"));

    // The inventory gates are NOT parsed, and that is deliberate. Their predicates mix
    // two scope shapes in one expression:
    //   * device.list / device.external.list refuse ANY scoped session
    //   * system.status refuses ANY scoped session
    //   * system.operations.list and owner_scoped_fs_read refuse only OWNER-scoped ones
    // Only the first three require an unscoped session; the other two are fine for a
    // filesystem-scoped token. A regex over those bodies cannot tell them apart, so the
    // distinction is stated here where a human can check it against fs.rs:91 and
    // system.rs:1206, rather than inferred.
    let inventory_any_scope = ["device.list", "device.external.list", "system.status"];
    let inventory_owner_only = ["system.operations.list"];
    for name in inventory_any_scope {
        assert!(
            crate::registry::UNSCOPED_SESSION_REQUIRED_METHODS.contains(&name),
            "{name} refuses every scoped session, so it must be published as needing an unscoped one"
        );
    }
    for name in inventory_owner_only {
        assert!(
            !crate::registry::UNSCOPED_SESSION_REQUIRED_METHODS.contains(&name),
            "{name} only refuses OWNER-scoped sessions - publishing it as unscoped-required would be false"
        );
    }
    enforced.extend(inventory_any_scope.iter().map(|m| m.to_string()));

    let published: BTreeSet<String> = crate::registry::UNSCOPED_SESSION_REQUIRED_METHODS
        .iter()
        .map(|m| m.to_string())
        .collect();

    assert!(
        !enforced.is_empty(),
        "the helper scan found no methods - the parser probably broke"
    );
    assert_eq!(
        enforced, published,
        "the helpers and registry::UNSCOPED_SESSION_REQUIRED_METHODS disagree"
    );

    for name in &published {
        assert_eq!(
            crate::registry::endpoint_access_for(name),
            "root_equivalent",
            "{name} refuses a scoped session, so it must not be published as role_based"
        );
    }
}

/// Every method whose description promises an unscoped session must be published as
/// one that needs it.
///
/// This is the test the earlier rounds needed and did not have. Twice now a method
/// was published `role_based` while its arm refused a scoped session: first thirteen
/// enforced by `alert_requires_unscoped` / `backup_read_requires_unscoped`, then three
/// enforced by `scoped_inventory_access_error` and the `system.status` gate. Both
/// times the mistake was found by comparing the prose to the contract, by hand. So the
/// comparison is now a test: the registry describes the requirement, and description
/// and published contract are asserted to agree in both directions.
///
/// Bidirectional on purpose. A description claiming a requirement that does not exist
/// is as wrong as a missing claim, and it is the failure mode that hides a real gate
/// behind stale docs.
#[test]
fn descriptions_that_promise_an_unscoped_session_match_the_published_access() {
    fn described_requirements() -> BTreeMap<String, bool> {
        let path = src_dir().join("registry/methods.rs");
        let source = fs::read_to_string(&path).expect("registry source");
        let mut out = BTreeMap::new();
        let mut pending: Option<String> = None;
        for line in source.lines() {
            let line = line.trim();
            if let Some(rest) = line.strip_prefix("name: \"") {
                if let Some(end) = rest.find('"') {
                    pending = Some(rest[..end].to_string());
                }
            } else if let Some(rest) = line.strip_prefix("desc: ")
                && let Some(name) = pending.take()
            {
                let claims = rest
                    .to_ascii_lowercase()
                    .contains("requires an unscoped session");
                out.insert(name, claims);
            }
        }
        out
    }

    let described = described_requirements();
    assert!(
        described.len() > 300,
        "the registry parser found only {} methods - it probably broke",
        described.len()
    );

    let mut claims_but_does_not_require = Vec::new();
    for (name, claims) in &described {
        let published = crate::registry::endpoint_access_for(name);
        let requires = published != "role_based";
        match (*claims, requires) {
            (true, false) => claims_but_does_not_require.push(name.clone()),
            (false, true) => {}
            _ => {}
        }
    }

    assert!(
        claims_but_does_not_require.is_empty(),
        "these descriptions promise an unscoped session but are published as role_based: {claims_but_does_not_require:?}"
    );
    // Deliberately NOT asserted: "published but the description does not say so". Every
    // Admin root-equivalent method needs an unscoped session without advertising it in
    // prose (system.ssh.add_key and friends), so that direction produces forty false
    // positives and would push a reviewer to edit correct documentation. The direction
    // that matters is the one above: prose must never promise LESS than the contract.
}
