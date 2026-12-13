# Security policy

ATNAS is software for a machine you own. The threat model is in
[atnas/RISK-REGISTER.md](atnas/RISK-REGISTER.md); the enforcement surface is
generated in [atnas/AUTHZ-MATRIX.md](atnas/AUTHZ-MATRIX.md) from the engine's own
OpenAPI document.

## Reporting a vulnerability

**Do not open a public issue for a security problem.**

- Use GitHub's private reporting: *Security* tab → **Report a vulnerability** on
  this repository.
- If that is unavailable, contact the maintainer account listed in the repository
  profile and ask for a private channel.

Please include: the ATNAS version (`atnas --version` or the `/update` page), the
exact RPC method or page, what a crafted request can do that it should not, and
whether the affected session is unscoped (admin/operator) or scoped to a
filesystem / owner.

What to expect:

| Step | Target |
|---|---|
| Acknowledgement | within 7 days |
| Initial assessment (severity, affected versions) | within 14 days |
| Fix or mitigation plan | depends on severity; a bypass of a *root-equivalent* gate is treated as urgent |
| Public disclosure | coordinated with you; the fix ships with a note in `atnas/HISTORY.md` |

There is no bug bounty. Credit is given in the release note unless you ask
otherwise.

## Supported versions

The project is pre-1.0. Only the latest `main` and the most recent tag are
supported; anything older gets fixes only if the fix applies cleanly.

## Session visibility policy (the A0.5 decision)

A session can be unscoped, scoped to a filesystem, or scoped to an owner. Issue
#18 found that "what a scoped session may see" was enforced inconsistently, and the
project had to choose. The choice is **documented status quo, with the enumeration
hole closed**:

- **Whole-machine inventory is readable by scoped sessions.** Allowed: `system.disks`
  (model, serial, firmware), `system.stats`, `system.info`, `system.health`,
  `system.custom_config.get`, `system.hardware.iommu`, `system.hardware.summary`,
  `system.sensors`, `system.rdma.status`, `system.passthrough.get`,
  `system.network.get`, `system.metrics.prometheus`, `system.metrics.history`,
  `firmware.devices`, `service.protocol.list`, `apps.list`/`apps.get`/`apps.status`/
  `apps.stats`, `system.operations.list`, and `fs.dependents` (own filesystem only,
  see below). Refused with `access denied`: `device.list` and
  `device.external.list` (pool and partition layout) and `system.status`.
  Rationale: monitoring a box with a credential is a legitimate use, and the
  allowed set is visible to anyone who can read the appliance's own pages. This is
  a **product decision, not a bug**, and it is recorded in the method descriptions
  so the generated matrix reports zero prose/contract disagreements.
- **Cross-filesystem enumeration is denied.** A session scoped to `/fs/first`
  cannot name `/fs/second` in `fs.dependents`, `fs.get`, `fs.usage`, the scrub and
  device families, and the rest of the `name` group: the router refuses before the
  handler runs (`filesystem_param` in `router/fs.rs`).
- **Owner-scoped reads are filtered, not refused** where a list can be narrowed
  (`fs.list`, `fs.unavailable.list`, `fs.locked_dependents`), which keeps a scoped
  session's pages useful without showing siblings.

Every claim above is a test, not prose: `engine/atnas-engine/src/router/scoped_inventory_tests.rs`
characterizes each method's allow/deny answer for a scoped session, and fails when
a method moves between the groups. Changing the policy means changing those tests
and the method descriptions together — the generated matrix then shows the new
truth.

## What is not covered

- Physical access (the box is yours), supply chain of container images pulled by
  the app centre, and the security of applications you install through it.
- The `root_equivalent` gate is enforced by the engine; a session with a file
  system mount under `/fs` can still read the files that mount exposes — that is
  the point of sharing it.
