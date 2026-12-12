# Authorization matrix (generated)

> **Generated — do not edit by hand.** Regenerate with
> `node atnas/scripts/gen-authz-matrix.mjs <openapi.json> atnas/AUTHZ-MATRIX.md`
>
> Source document: `atnas-openapi.json`
> Engine: NASty JSON-RPC API (REST gateway) version 0.1.4

This file exists because `docs/upstream/api-role-review.md` carried hand-transcribed
counts that had already drifted from reality (RISK-REGISTER R2). The engine emits
`x-atnas-role` per method, so the matrix is a build artefact, not a document.

The published names are `x-atnas-role` / `x-atnas-access`. The engine also accepts
the pre-rebrand `x-nasty-role` / `x-nasty-access` on input, and this generator falls
back to them, so an OpenAPI document captured before the rename still produces this
matrix.

## Totals

| role | methods |
|---|---:|
| `any` | 159 |
| `admin` | 148 |
| `operator` | 95 |
| **total** | **402** |

- Methods carrying `x-atnas-role`: **402 / 402**
- Methods carrying `x-atnas-access`: **402 / 402**

## The session-scoping axis, published

The three-valued role cannot distinguish a plain admin mutation from a
`RootEquivalent` one, so a consumer cannot derive from the role alone which
operations need an unscoped session. That is why `webui/src/lib/permissions.ts`
still hand-maintains `PAGE_POLICY`.

The engine publishes that axis itself as `x-atnas-access`
(`registry::endpoint_access_for()`):

| access | methods | meaning |
|---|---:|---|
| `root_equivalent` | **65** | every call needs the declared role **plus** an unscoped session |
| `conditionally_root_equivalent` | **6** | the role is enough for an ordinary payload; the unscoped session is only demanded for the dangerous variant |
| `role_based` | **331** | no unscoped requirement at all |
| **total** | **402** | |

Derivation, all counted in `engine/atnas-engine/src/registry/mod.rs`:

- `UNSCOPED_SESSION_REQUIRED_METHODS` = **25** (the five `alert.*`, the ten backup
  reads, `device.list`, `device.external.list`, `system.status`, `system.alerts`,
  and the six `scheduler.*`) → `root_equivalent`;
- `ROOT_EQUIVALENT_METHODS` = **46**, of which **6** are conditional
  (`share.smb.create`, `share.smb.update`, `share.iscsi.create`,
  `share.iscsi.add_lun`, `share.nvmeof.create`, `share.nvmeof.add_namespace`)
  → 40 unconditional, also `root_equivalent`;
- 65 = 25 + 40; the 6 conditional methods are published as
  `conditionally_root_equivalent`; 331 = 402 − 65 − 6. The conditional list is a
  subset of the root-equivalent list and shares no method with the unscoped list.

`router/authorization_guard_tests.rs` asserts the declared list equals the
dispatch sites in both directions, so these numbers cannot drift silently.

### How this file was verified (provenance)

- Counted in `registry/methods.rs`: **402** `name:` entries, with
  `MethodRole::Any` 159 / `Admin` 148 / `Operator` 95 — identical to **Totals**.
- Recomputed the 29 per-domain rows from the same file — identical to **Per
  domain**.
- Recomputed the access split from the three lists above — **65 / 6 / 331**, i.e.
  the three-way contract is still what the registry says, and all 402 methods get
  both `x-atnas-role` and `x-atnas-access`.
- Checked this file's own provenance note: it said **version 0.1.2**, which is not
  this tree (`engine/Cargo.toml` says **0.1.4**). Corrected above.
- ⚠ The generator template (`atnas/scripts/gen-authz-matrix.mjs`) still emits the
  pre-`x-atnas-access` narrative ("the engine publishes only a three-valued role",
  "the cheap fix is to emit …"). Regenerating from a live `/api/openapi.json`
  reproduces these numbers but re-emits that stale prose, so the version line, the
  `docs/upstream/...` path above, and this section are hand corrections. The
  **Totals**, **Per domain** and **Full matrix** tables are the generated artefact.

## Per domain

| domain | methods | roles |
|---|---:|---|
| `alert` | 5 | admin 3, any 1, operator 1 |
| `apps` | 50 | admin 16, any 20, operator 14 |
| `audit` | 2 | admin 1, any 1 |
| `auth` | 18 | admin 8, any 10 |
| `backup` | 19 | any 11, operator 8 |
| `bcachefs` | 3 | any 3 |
| `dashboard` | 2 | any 2 |
| `dc` | 16 | admin 15, any 1 |
| `device` | 8 | admin 6, any 2 |
| `domain` | 5 | admin 4, any 1 |
| `downloads` | 4 | any 1, operator 3 |
| `firmware` | 5 | admin 2, any 3 |
| `fs` | 40 | admin 28, any 12 |
| `guestshare` | 5 | operator 5 |
| `notifications` | 4 | admin 4 |
| `photos` | 8 | any 8 |
| `scheduler` | 6 | any 2, operator 4 |
| `search` | 1 | any 1 |
| `service` | 9 | admin 4, any 3, operator 2 |
| `share` | 35 | admin 3, any 8, operator 24 |
| `smb` | 9 | any 2, operator 7 |
| `snapshot` | 5 | admin 1, any 1, operator 3 |
| `snapshot_files` | 3 | any 2, operator 1 |
| `snapshot_policy` | 6 | any 3, operator 3 |
| `storage_report` | 3 | any 3 |
| `subvolume` | 15 | any 6, operator 9 |
| `system` | 99 | admin 52, any 47 |
| `telemetry` | 1 | admin 1 |
| `vm` | 16 | any 5, operator 11 |

## Possible misclassifications

Methods whose name suggests host-level or credential-level reach but which are
**not** declared `admin`. This is a heuristic — each row needs a human decision,
not an automatic fix.

_None found by the heuristic._

## Full matrix

| method | role | verb | summary |
|---|---|---|---|
| `alert.acknowledge` | `operator` | POST | Acknowledge one active alert occurrence until its condition resolves. Requires an unscoped |
| `alert.rules.create` | `admin` | POST | Create a new alert rule. Requires an unscoped session. |
| `alert.rules.delete` | `admin` | DELETE | Delete an alert rule by ID. Requires an unscoped session. |
| `alert.rules.list` | `any` | GET | List all alert rules. Requires an unscoped session. |
| `alert.rules.update` | `admin` | PUT | Update an existing alert rule. Only provided fields are changed. Requires an unscoped sess |
| `apps.appdata.relocate` | `admin` | POST | Move the appdata subvolume to another filesystem and flip the stable /appdata symlink: sto |
| `apps.appdata.status` | `any` | GET | Progress/outcome of the current or most recent appdata relocation, or null if none has run |
| `apps.caddy.routes` | `any` | GET | Return every route Caddy is currently serving (engine-owned and static), enriched with on- |
| `apps.check_compose` | `any` | GET | Validate a docker-compose YAML the way deploy will: in-process YAML syntax check, then `do |
| `apps.check_devices` | `any` | GET | Stat a list of host device paths and report which are missing, including whether the paren |
| `apps.check_ports` | `any` | GET | Check a list of host ports for conflicts against other managed apps and system listeners,  |
| `apps.check_volumes` | `any` | GET | Parse a docker-compose YAML and report bind-mount source paths whose host owner does not m |
| `apps.compose.get` | `admin` | GET | Return the raw docker-compose.yml and operator-provided .env file contents for a named com |
| `apps.compose.install` | `admin` | POST | Deploy a new compose-based app by writing its docker-compose.yml to disk, pre-creating bin |
| `apps.compose.logs` | `any` | GET | Return aggregated `docker compose logs` output for a named compose app, defaulting to the  |
| `apps.compose.remove` | `admin` | DELETE | Tear down a compose app via `docker compose down -v --remove-orphans`, delete its project  |
| `apps.compose.set_startup` | `admin` | PUT | Set NASty-managed startup ordering for a compose stack (#437): when managed, the engine fo |
| `apps.compose.startup.list` | `any` | GET | List every compose stack's startup config (managed flag, order, delay), sorted by order th |
| `apps.compose.update` | `admin` | PUT | Overwrite a compose app's docker-compose.yml, resolve and pull effective images through th |
| `apps.config` | `operator` | GET | Return the deployed configuration of a named simple app (image, ports, env, volumes, resou |
| `apps.container.logs` | `any` | GET | Return Docker logs for an arbitrary container by ID or name (no `nasty-` prefix assumed),  |
| `apps.disable` | `admin` | POST | Disable the apps runtime on this box (stop Docker and clear the persisted enabled flag in  |
| `apps.enable` | `admin` | POST | Enable the apps runtime on this box (optionally pinning the storage filesystem) and start  |
| `apps.exec_command` | `admin` | POST | Return the `docker exec -it <container> <shell>` command string for opening an interactive |
| `apps.fix_volume_perms` | `admin` | POST | Chown an existing, non-symlink host bind-mount source path to the given uid/gid (optionall |
| `apps.get` | `any` | GET | Return the high-level App record (name, image, status, kind, containers, ports, unsafe_mod |
| `apps.ingress.check_conflict` | `any` | GET | Best-effort read-only lookup that returns a human-readable "in use by X" reason if the pro |
| `apps.ingress.list` | `any` | GET | List all per-app reverse-proxy ingresses currently registered in Caddy (name, host_port, p |
| `apps.ingress.remove` | `operator` | DELETE | Remove an app's Caddy ingress route, clear the persisted subdomain choice, and asynchronou |
| `apps.ingress.set` | `operator` | PUT | Set (or replace) an app's Caddy reverse-proxy ingress, gated on a subdomain-conflict check |
| `apps.inspect` | `operator` | POST | Return the raw Docker `inspect` JSON for a named simple app's container as an untyped obje |
| `apps.inspect_image` | `any` | POST | Inspect a container image (registry/local) and return its declared ports, VOLUME bind path |
| `apps.install` | `operator` | POST | Deploy a new simple (single-container) app: validate bind mounts, pull the image, create v |
| `apps.list` | `any` | GET | List every NASty-managed app (both simple and compose), returning each one's high-level Ap |
| `apps.logs` | `any` | GET | Return Docker logs for a named simple app's container (the `nasty-<name>` container), defa |
| `apps.networks.create` | `operator` | POST | Create a NASty-managed Docker network (bridge/macvlan/ipvlan) on a validated host parent i |
| `apps.networks.list` | `any` | GET | List Docker networks NASty can manage — merges live Docker state with persisted managed-ne |
| `apps.networks.remove` | `operator` | DELETE | Remove a NASty-managed Docker network. Refuses while any container is still attached. |
| `apps.prune` | `operator` | POST | Prune unused Docker images and volumes, returning the number of images removed and the byt |
| `apps.pull` | `operator` | POST | Pull the latest image(s) for a named app through the Docker API with its registry credenti |
| `apps.registry_credentials.create` | `admin` | POST | Create a named Docker registry credential encrypted at rest with systemd-creds. The regist |
| `apps.registry_credentials.delete` | `admin` | DELETE | Delete an unreferenced registry credential. Refuses while any app pins it. Requires an uns |
| `apps.registry_credentials.list` | `admin` | GET | List redacted named Docker registry credentials. Secrets and ciphertext are never returned |
| `apps.registry_credentials.update` | `admin` | PUT | Update a registry credential label, username, and optionally its password/token. Omit secr |
| `apps.remove` | `operator` | DELETE | Remove a named simple app (stop + delete the container, clean up volume dirs, remove the C |
| `apps.restart` | `operator` | POST | Restart a named app (simple container or compose project). |
| `apps.start` | `operator` | POST | Start a previously stopped named app (simple container or compose project). |
| `apps.stats` | `any` | GET | Return live CPU / memory / network / block-IO stats for every NASty-managed app, summed ac |
| `apps.status` | `any` | GET | Return runtime status of the apps subsystem (enabled flag, Docker running, app count, memo |
| `apps.stop` | `operator` | POST | Stop a named app (simple container or compose project) without removing it. |
| `apps.template.get` | `any` | GET | Return one app template by id: its metadata, the raw compose body with `{{placeholder}}` s |
| `apps.template.install` | `admin` | POST | Create an app from an official template: validate the caller's parameters, render the temp |
| `apps.template.list` | `any` | GET | List the official app templates shipped with the engine: each one's metadata (localized na |
| `apps.template.update` | `admin` | PUT | Re-deploy an app from the official template it was installed from, using the parameter val |
| `apps.update` | `operator` | PUT | Update a previously installed simple app in place by re-running the install pipeline again |
| `audit.list` | `admin` | GET | Return the most recent global audit-log entries (default 200, capped by `limit`), parsed l |
| `audit.mine` | `any` | POST | Return only the current authenticated user's recent structured audit entries, filtered ser |
| `auth.change_password` | `any` | POST | Change a user's password. Admins can change any user; users can change their own. |
| `auth.create_user` | `admin` | POST | Create a new local user account. |
| `auth.delete_user` | `admin` | DELETE | Delete a user. Cannot delete your own account. |
| `auth.list_users` | `any` | GET | List all users (no password hashes). |
| `auth.logout` | `any` | POST | Invalidate the current session token. |
| `auth.me` | `any` | GET | Return the current session's username, role, and whether its credential is resource-scoped |
| `auth.oidc.config_status` | `any` | POST | Return the current OIDC settings with `client_secret` redacted to `<set>`/`<unset>` so the |
| `auth.oidc.test` | `admin` | POST | Dry run that maps a sample claims object through the current OIDC role-mapping policy with |
| `auth.oidc.update_config` | `admin` | PUT | Update the OIDC settings (preserves the stored client_secret if the caller sends the `<unc |
| `auth.token.create` | `admin` | POST | Create a long-lived API token. Returns the token value — shown only once. |
| `auth.token.delete` | `admin` | DELETE | Delete an API token by ID. |
| `auth.token.list` | `admin` | GET | List all API tokens (without token values). |
| `auth.webauthn.config` | `any` | GET | Return the engine-pinned WebAuthn RP ID so the WebUI can pre-check the operator's current  |
| `auth.webauthn.delete` | `any` | DELETE | Delete one of the calling user's own registered WebAuthn credentials, identified by its ba |
| `auth.webauthn.list` | `any` | GET | List the calling user's registered WebAuthn credentials (label, created_at, base64url cred |
| `auth.webauthn.register.finish` | `any` | POST | Complete WebAuthn registration: validate the browser's `navigator.credentials.create` resp |
| `auth.webauthn.register.start` | `any` | POST | Begin WebAuthn registration: issue a server-side challenge and return creation_options for |
| `auth.webauthn.reset_for_user` | `admin` | POST | Admin recovery: clear every WebAuthn credential registered to the target user (used when t |
| `backup.browse` | `any` | POST | List one directory level of a backup snapshot's tree, with the same entry shape the snapsh |
| `backup.jobs.get` | `any` | GET | Return one backup job by id. 404-equivalent error when the id is unknown (job never existe |
| `backup.jobs.list` | `any` | GET | List active and recently-finished backup jobs (init / run / check), newest first. Optional |
| `backup.profile.create` | `operator` | POST | Create a new backup profile (name, sources, target, password, retention) and persist it to |
| `backup.profile.delete` | `operator` | DELETE | Remove the backup profile with the given id from persisted state. |
| `backup.profile.get` | `any` | GET | Return a single backup profile by id. Requires an unscoped session. |
| `backup.profile.list` | `any` | GET | Return all configured backup profiles. Requires an unscoped session. |
| `backup.profile.update` | `operator` | PUT | Replace the backup profile identified by `id` with the supplied profile body. The handler  |
| `backup.repo.check` | `operator` | GET | Run a rustic repository integrity check (`repo.check`) on the profile's target repo. Retur |
| `backup.repo.init` | `operator` | POST | Initialize a fresh rustic repository at the profile's target using its password, then mark |
| `backup.restore` | `operator` | POST | Restore files out of a snapshot into a destination folder under /fs. With `paths` (files o |
| `backup.restore.status` | `any` | GET | Return a selective-restore job with its per-item report: what was restored and where it la |
| `backup.run` | `operator` | POST | Spawn a background task that runs the profile's backup (auto-initializing the repo if need |
| `backup.schedule.list` | `any` | GET | Return enabled backup schedules with their next nominal UTC cron occurrence. Requires an u |
| `backup.secrets_status` | `any` | POST | Report whether systemd-creds is available on this host and which backend (`tpm-and-host` / |
| `backup.snapshots` | `any` | GET | List all snapshots stored in the profile's repository (id, time, hostname, paths, tags). R |
| `backup.status` | `any` | GET | Report whether any backup is currently running and which profile id it belongs to. Require |
| `backup.verify` | `operator` | POST | Start a restore drill: restore a bounded, deterministic sample of files from the profile's |
| `backup.verify.status` | `any` | GET | Return a backup verification job with its report: the verdict (verified / sampled-verified |
| `bcachefs.timestats` | `any` | GET | Run `bcachefs fs timestats --json --once` against the named filesystem's mount point and r |
| `bcachefs.top` | `any` | GET | Capture ~2 seconds of `bcachefs fs top` output for the named filesystem via a PTY, strip A |
| `bcachefs.usage` | `any` | GET | Return raw `bcachefs fs usage` output for a filesystem. Filesystem-scoped sessions may rea |
| `dashboard.layout.get` | `any` | GET | Return the signed-in user's saved dashboard layout, or null when they have never saved one |
| `dashboard.layout.set` | `any` | PUT | Persist the signed-in user's dashboard layout (widget visibility, order, density, and name |
| `dc.backup` | `admin` | POST | Run `samba-tool domain backup offline` into a /fs-jailed directory and return the tarball  |
| `dc.computer.list` | `admin` | GET | List joined computers (Admin — enumerates the hosted directory). |
| `dc.demote` | `admin` | POST | Demote the DC — DESTROYS the hosted domain (typed-realm confirmation required). Takes a fi |
| `dc.group.add_member` | `admin` | POST | Add a member to a domain group via `samba-tool group addmembers`. |
| `dc.group.create` | `admin` | POST | Create a domain security group via `samba-tool group add`. |
| `dc.group.delete` | `admin` | DELETE | Delete a domain group via `samba-tool group delete`. |
| `dc.group.list` | `admin` | GET | List domain groups (Admin — enumerates the hosted directory). |
| `dc.group.remove_member` | `admin` | DELETE | Remove a member from a domain group via `samba-tool group removemembers`. |
| `dc.provision` | `admin` | POST | Provision a brand-new Active Directory domain on this box (Samba AD DC, internal DNS). Exa |
| `dc.status` | `any` | GET | Report this box's Domain Controller role: hosting state, realm, workgroup, DNS forwarder,  |
| `dc.user.create` | `admin` | POST | Create a domain user via `samba-tool user create`. The password is fed over stdin (prompt  |
| `dc.user.delete` | `admin` | DELETE | Delete a domain user via `samba-tool user delete`. |
| `dc.user.disable` | `admin` | POST | Disable a domain user account via `samba-tool user disable` — the account remains but cann |
| `dc.user.enable` | `admin` | POST | Enable a previously disabled domain user account via `samba-tool user enable`. |
| `dc.user.list` | `admin` | GET | List domain users (Admin — enumerates the hosted directory). |
| `dc.user.set_password` | `admin` | PUT | Reset a domain user's password via `samba-tool user setpassword`. Sent over stdin — never  |
| `device.external.list` | `any` | GET | List drives outside any pool that can be mounted read-only for copying (#1080): exFAT, FAT |
| `device.external.mount` | `admin` | POST | Mount an external drive read-only under /run/atnas/external; the Files page shows it as @e |
| `device.external.unmount` | `admin` | POST | Eject an external drive: unmount it so it can be unplugged. Takes the device or the drive' |
| `device.list` | `any` | GET | List all block devices and partitions visible to the system. Requires an unscoped session; |
| `device.prepare.inspect` | `admin` | POST | Inspect whole disks for explicit confirmation before destructive preparation. Rejects in-u |
| `device.set_io_scheduler` | `admin` | PUT | Set and persist the I/O scheduler on the physical whole disk owning a queue, or stop manag |
| `device.set_type` | `admin` | PUT | Manually override a disk's type (ssd/hdd/nvme), or 'auto' to clear. For VMs where lsblk's  |
| `device.wipe` | `admin` | POST | Prepare a whole disk (requires an inspected snapshot) or clear a partition's signatures. R |
| `domain.group.list` | `admin` | GET | Search domain groups by name prefix (min 2 chars, capped at 50). |
| `domain.join` | `admin` | POST | Join an Active Directory domain. Runs preflight (DNS SRV, DC reachability, clock skew) bef |
| `domain.leave` | `admin` | POST | Leave the AD domain. With credentials the computer account is removed from AD; with force= |
| `domain.status` | `any` | GET | Report AD membership: joined state, realm, trust health (wbinfo -t), DC reachability, and  |
| `domain.user.list` | `admin` | GET | Search domain users by account-name prefix (min 2 chars, capped at 50). Live winbind query |
| `downloads.cancel` | `operator` | POST | Cancel a queued or downloading job. A queued job is finished immediately; a running transf |
| `downloads.list` | `any` | GET | List every download known to this engine process, oldest first, with its state (queued / d |
| `downloads.remove` | `operator` | DELETE | Forget a finished (done / failed / cancelled) download. The downloaded file is left on dis |
| `downloads.start` | `operator` | POST | Queue an HTTP/HTTPS download into an existing directory inside a mounted filesystem and re |
| `firmware.available` | `any` | GET | Report whether firmware management is usable on this host (false inside VMs as detected by |
| `firmware.check` | `admin` | GET | Refresh host-wide LVFS metadata via `fwupdmgr refresh` then return pending firmware update |
| `firmware.constraints` | `any` | GET | Return a snapshot of system-level blockers on applying firmware updates (today: whether Se |
| `firmware.devices` | `any` | GET | List every device known to `fwupdmgr` with its name, vendor, device ID, and currently inst |
| `firmware.update` | `admin` | PUT | Apply the available firmware update for the named device via fwupd. Requires an unscoped A |
| `fs.copygc.disable` | `admin` | POST | Pause bcachefs copy garbage collection on a mounted filesystem by writing `0` to its sysfs |
| `fs.copygc.enable` | `admin` | POST | Resume bcachefs copy garbage collection on a mounted filesystem by writing `1` to its sysf |
| `fs.create` | `admin` | POST | Format and mount a new bcachefs filesystem. Optional prepare_disks requires matching inspe |
| `fs.dependents` | `any` | GET | Return all downstream entities (subvolumes, apps, VMs, backup jobs, NFS/SMB/iSCSI/NVMe-oF  |
| `fs.destroy` | `admin` | DELETE | Unmount a filesystem, wipe filesystem signatures/superblocks from its member devices, and  |
| `fs.device.add` | `admin` | POST | Add a device to an existing mounted filesystem. |
| `fs.device.evacuate` | `admin` | POST | Evacuate all data from a device to the remaining filesystem members. Long-running — return |
| `fs.device.evacuate.cancel` | `admin` | POST | Cancel a running device evacuation: terminate the bcachefs process and return the device t |
| `fs.device.offline` | `admin` | POST | Take a device offline. |
| `fs.device.online` | `admin` | POST | Bring a device back online. |
| `fs.device.remove` | `admin` | DELETE | Start removing a device from a filesystem. bcachefs migrates its data off first, which can |
| `fs.device.remove.status` | `any` | GET | List running and recently finished device removals on a filesystem (the last 20 finished,  |
| `fs.device.set_label` | `admin` | PUT | Set or update the hierarchical label on a device in a mounted filesystem. Written live via |
| `fs.device.set_state` | `admin` | PUT | Set persistent device state (`rw`, `ro`, `failed`, `spare`). |
| `fs.forget` | `admin` | DELETE | Forget an unavailable filesystem's host-side registration and operation history without mo |
| `fs.fsck.start` | `admin` | POST | Start an offline bcachefs fsck on an unmounted filesystem (dry run by default; set repair= |
| `fs.fsck.status` | `any` | GET | Return current fsck status. Filesystem-scoped sessions may read only their assigned filesy |
| `fs.get` | `any` | GET | Get a single filesystem by name. Filesystem-scoped sessions may read only their assigned f |
| `fs.key.delete` | `admin` | DELETE | Delete the on-disk stored encryption key for an encrypted filesystem, switching it to pass |
| `fs.key.export` | `admin` | POST | Read and return the stored encryption key file contents for the named encrypted filesystem |
| `fs.list` | `any` | GET | List all filesystems. Filesystem-scoped sessions see only their assigned filesystem; owner |
| `fs.lock` | `admin` | POST | Lock an encrypted filesystem by unmounting it (with cascading dependent teardown) and unli |
| `fs.locked_dependents` | `any` | GET | Return the reverse-index of currently locked encrypted filesystems mapped to their app/VM  |
| `fs.mount` | `admin` | POST | Mount a known filesystem. |
| `fs.options.update` | `admin` | PUT | Update runtime-mutable bcachefs filesystem options (written to sysfs). |
| `fs.reconcile.disable` | `admin` | POST | Turn off bcachefs background reconcile work on a mounted filesystem by writing `0` to its  |
| `fs.reconcile.enable` | `admin` | POST | Turn on bcachefs background reconcile work on a mounted filesystem by writing `1` to its s |
| `fs.reconcile.status` | `any` | GET | Return bcachefs background work (reconcile) status. Filesystem-scoped sessions may read on |
| `fs.scrub.cancel` | `admin` | POST | Cancel a running scrub by terminating its bcachefs process (#553). |
| `fs.scrub.schedule.get` | `any` | GET | Return the optional five-field POSIX scrub schedule and next nominal UTC cron occurrence.  |
| `fs.scrub.schedule.update` | `admin` | PUT | Set a filesystem's required, nullable five-field POSIX scrub schedule in UTC, or disable p |
| `fs.scrub.start` | `admin` | POST | Start a scrub on a mounted filesystem. |
| `fs.scrub.status` | `any` | GET | Return current scrub status. Filesystem-scoped sessions may read only their assigned files |
| `fs.tpm.bind` | `admin` | POST | Seal the filesystem's stored encryption key with the host TPM2 (PCR-7 bound). Writes the s |
| `fs.tpm.status` | `any` | GET | Report TPM2 host capability and per-filesystem bind state. `tpm_available` reflects whethe |
| `fs.tpm.unbind` | `admin` | POST | Remove the TPM2-sealed copy of the encryption key. The plaintext `.key` is unaffected. No- |
| `fs.unavailable.list` | `any` | GET | List UUID-bound host registrations whose filesystem is not currently visible. Filesystem-s |
| `fs.unlock` | `admin` | POST | Unlock an encrypted filesystem by passing the supplied passphrase to `bcachefs unlock` aga |
| `fs.unmount` | `admin` | POST | Unmount a filesystem. |
| `fs.usage` | `any` | GET | Return detailed bcachefs `fs usage` breakdown. Filesystem-scoped sessions may read only th |
| `guestshare.create` | `operator` | POST | Create a guest share for one or more paths under /fs. Returns the plaintext URL token exac |
| `guestshare.get` | `operator` | GET | Fetch a single guest share by id. |
| `guestshare.list` | `operator` | GET | List all guest file shares (including revoked ones). Never returns plaintext tokens. |
| `guestshare.remove` | `operator` | DELETE | Remove a *revoked* guest share from the management list. The record is kept on disk (hidde |
| `guestshare.revoke` | `operator` | POST | Revoke a guest share. The record is kept (marked revoked) so history survives. |
| `notifications.config.get` | `admin` | GET | Return the persisted notification-channels configuration (SMTP / Telegram / Webhook / ntfy |
| `notifications.config.update` | `admin` | PUT | Replace the on-disk notifications config with the supplied one. Requires an unscoped Admin |
| `notifications.test` | `admin` | POST | Send a one-shot test message ("NASty Test") through the supplied channel configuration wit |
| `notifications.test_saved` | `admin` | POST | Send a test message through an already-saved channel, identified by id. Requires an unscop |
| `photos.albums.add_items` | `any` | POST | Append display paths to one of the signed-in user's photo albums. Duplicates are ignored,  |
| `photos.albums.create` | `any` | POST | Create an empty photo album for the signed-in user. The name is trimmed, capped at 64 char |
| `photos.albums.delete` | `any` | DELETE | Delete one of the signed-in user's photo albums. Only the curated list is removed; the pho |
| `photos.albums.list` | `any` | GET | Return the signed-in user's photo albums (id, name, ordered item paths) plus the engine's  |
| `photos.albums.remove_items` | `any` | DELETE | Remove display paths from one of the signed-in user's photo albums. Removing a path that i |
| `photos.albums.rename` | `any` | POST | Rename one of the signed-in user's photo albums. The album id is unchanged; the new name f |
| `photos.favorites.list` | `any` | GET | Return the signed-in user's favourite photo paths and the engine's limit (1000). The list  |
| `photos.favorites.set` | `any` | PUT | Star or unstar one photo path for the signed-in user. Both directions are idempotent; star |
| `scheduler.create` | `operator` | POST | Create a scheduled task from {name, schedule, action, enabled?, params?}. `schedule` is on |
| `scheduler.delete` | `operator` | DELETE | Delete a scheduled task by id. Its past runs stay in the run history (and in the audit log |
| `scheduler.list` | `any` | GET | List every scheduled maintenance task with its validated schedule, closed action id, enabl |
| `scheduler.run` | `operator` | POST | Run a scheduled task immediately, out of band. The task's `next_run` is left alone (this i |
| `scheduler.runs` | `any` | POST | Recent run history, newest first, with exit status (`success`) and a short output tail (`d |
| `scheduler.update` | `operator` | PUT | Update one scheduled task by `id`. Only the supplied fields change (`name`, `schedule`, `a |
| `search.universal` | `any` | POST | Search files by name, by their content, installed apps and official app templates with one |
| `service.base_names.get` | `any` | GET | Return the configured iSCSI IQN prefix and NVMe-oF NQN prefix used as the base for newly c |
| `service.base_names.update` | `admin` | PUT | Persist user-supplied iSCSI IQN and/or NVMe-oF NQN base name prefixes so future target/sub |
| `service.protocol.disable` | `operator` | POST | Disable a protocol or system service. Share protocols require an unscoped Operator; system |
| `service.protocol.enable` | `operator` | POST | Enable a protocol or system service. Share protocols (`nfs`, `smb`, `iscsi`, `nvmeof`) req |
| `service.protocol.list` | `any` | GET | List all protocols and their current status. Available to filesystem-scoped sessions; whic |
| `service.rest_server.config` | `any` | GET | Return the configured filesystem path used by the embedded `atnas-rest-server` (restic RES |
| `service.rest_server.configure` | `admin` | POST | Set the rest-server storage path, auto-creating a subvolume under `/fs/<name>/...` if need |
| `service.rest_server.credentials` | `admin` | POST | Return the basic-auth username + password the rest-server requires. Source-side backup pro |
| `service.rest_server.rotate_credentials` | `admin` | POST | Generate a fresh random password (and optionally a new username), rewrite the htpasswd fil |
| `share.access.matrix` | `admin` | GET | Compute the effective access of every SMB principal (system users, groups, and any other e |
| `share.access.set` | `operator` | PUT | Grant or revoke one principal's access on one SMB share, expressed the only way Samba can  |
| `share.iscsi.add_acl` | `operator` | POST | Allow an iSCSI initiator IQN to connect. |
| `share.iscsi.add_lun` | `operator` | POST | Add a LUN to an iSCSI target. |
| `share.iscsi.add_portal` | `operator` | POST | Add a listening portal (IP:port) to an iSCSI target. Use 0.0.0.0 for all IPv4 interfaces,  |
| `share.iscsi.create` | `operator` | POST | Create an iSCSI target. Optionally attach a LUN and ACLs in one call. |
| `share.iscsi.delete` | `operator` | DELETE | Delete an iSCSI target. |
| `share.iscsi.get` | `any` | GET | Get an iSCSI target by ID when all of its backing storage is visible to the current creden |
| `share.iscsi.list` | `any` | GET | List iSCSI targets whose complete backing storage is visible to the current credential sco |
| `share.iscsi.remove_acl` | `operator` | DELETE | Remove an iSCSI initiator ACL. |
| `share.iscsi.remove_lun` | `operator` | DELETE | Remove a LUN from an iSCSI target. |
| `share.iscsi.remove_portal` | `operator` | DELETE | Remove a listening portal from an iSCSI target. The last portal cannot be removed; add a r |
| `share.iscsi.repair_lun` | `admin` | POST | Reconnect an unresolved legacy LUN to a managed block subvolume without changing target, p |
| `share.iscsi.set_portals` | `operator` | PUT | Replace an iSCSI target's portal set in one call. The engine orders the transition (adds b |
| `share.nfs.create` | `operator` | POST | Create an NFS share. |
| `share.nfs.delete` | `operator` | DELETE | Delete an NFS share. |
| `share.nfs.get` | `any` | GET | Get an NFS share by ID when it is visible to the current credential scope. |
| `share.nfs.list` | `any` | GET | List NFS shares visible to the current credential scope. |
| `share.nfs.update` | `operator` | PUT | Update an NFS share. |
| `share.nvmeof.add_host` | `operator` | POST | Allow a host NQN to connect to a subsystem. |
| `share.nvmeof.add_namespace` | `operator` | POST | Add a namespace (block device) to a subsystem. |
| `share.nvmeof.add_port` | `operator` | POST | Add a transport port to a subsystem. |
| `share.nvmeof.create` | `operator` | POST | Create an NVMe-oF subsystem. Optionally attach a namespace, port, and host ACLs in one cal |
| `share.nvmeof.delete` | `operator` | DELETE | Delete an NVMe-oF subsystem. |
| `share.nvmeof.get` | `any` | GET | Get an NVMe-oF subsystem by ID when all of its backing storage is visible to the current c |
| `share.nvmeof.list` | `any` | GET | List NVMe-oF subsystems whose complete backing storage is visible to the current credentia |
| `share.nvmeof.remove_host` | `operator` | DELETE | Disallow a host NQN from a subsystem. |
| `share.nvmeof.remove_namespace` | `operator` | DELETE | Remove a namespace from a subsystem. |
| `share.nvmeof.remove_port` | `operator` | DELETE | Remove a transport port from a subsystem. |
| `share.nvmeof.repair_namespace` | `admin` | POST | Reconnect an unresolved legacy namespace to a managed block subvolume without changing sub |
| `share.smb.create` | `operator` | POST | Create an SMB share. |
| `share.smb.delete` | `operator` | DELETE | Delete an SMB share. |
| `share.smb.get` | `any` | GET | Get an SMB share by ID when it is visible to the current credential scope. |
| `share.smb.list` | `any` | GET | List SMB shares visible to the current credential scope. |
| `share.smb.update` | `operator` | PUT | Update an SMB share. |
| `smb.group.add_member` | `operator` | POST | Add an existing user to an existing SMB group via `usermod -aG`. Requires an unscoped Oper |
| `smb.group.create` | `operator` | POST | Create a Linux system group (GID auto-assigned from the SMB range, 3000+) used for SMB acc |
| `smb.group.delete` | `operator` | DELETE | Delete the SMB-managed Linux group via `groupdel`. Requires an unscoped Operator or Admin  |
| `smb.group.list` | `any` | GET | List SMB-managed groups (GIDs in the 3000-3999 range) read from `/etc/group`, including me |
| `smb.group.remove_member` | `operator` | DELETE | Remove a user from an SMB group via `gpasswd -d`. Requires an unscoped Operator or Admin s |
| `smb.user.create` | `operator` | POST | Create a Linux system user (no shell, no home, UID auto-assigned from 3000+) and set their |
| `smb.user.delete` | `operator` | DELETE | Remove the user's Samba password entry and delete the Linux system account. Requires the S |
| `smb.user.list` | `any` | GET | List SMB users by parsing `pdbedit -L` output and filtering to UIDs ≥ 3000. |
| `smb.user.set_password` | `operator` | PUT | Change an existing SMB user's Samba password. Requires the SMB protocol and an unscoped Op |
| `snapshot_files.list` | `any` | GET | List a directory inside a snapshot as if it were live. Entries use the same shape as the f |
| `snapshot_files.restore` | `operator` | POST | Copy one file or directory out of a snapshot into the live filesystem as a background job. |
| `snapshot_files.restore.status` | `any` | GET | Running and recently finished snapshot restores for this filesystem. Only the session that |
| `snapshot_policy.apply` | `operator` | POST | Run the saved retention policy now. Destructive: it deletes the snapshots the plan lists.  |
| `snapshot_policy.delete` | `operator` | DELETE | Forget the retention policy for one `(filesystem, subvolume)` pair. Snapshots are untouche |
| `snapshot_policy.get` | `any` | GET | The retention policies matching an optional `filesystem` and/or `subvolume` filter. Return |
| `snapshot_policy.list` | `any` | GET | List the snapshot retention policies visible to this session (all of them, unless the cred |
| `snapshot_policy.preview` | `any` | POST | Compute what the saved policy would keep and what it would delete, against the real snapsh |
| `snapshot_policy.set` | `operator` | PUT | Set or replace the retention policy for one `(filesystem, subvolume)` pair: `keep_last` sn |
| `snapshot.clone` | `operator` | POST | Clone a snapshot into a new independent subvolume. |
| `snapshot.create` | `operator` | POST | Create a snapshot of a subvolume. |
| `snapshot.delete` | `operator` | DELETE | Delete a snapshot. |
| `snapshot.list` | `any` | GET | List snapshots for all subvolumes in a filesystem. |
| `snapshot.rollback` | `admin` | POST | Roll a subvolume back to a snapshot: quiesce its apps/VMs/shares, take a safety snapshot o |
| `storage_report.largest` | `any` | POST | The largest files of a filesystem's most recent scan, biggest first, capped at `limit` (de |
| `storage_report.start` | `any` | POST | Start a bounded scan of one mounted filesystem (or one folder inside it) and return a job  |
| `storage_report.status` | `any` | GET | Progress and, once it has finished, the report of a scan started by `storage_report.start` |
| `subvolume.attach` | `operator` | POST | Attach the loop device for a block subvolume (mounts `vol.img` via losetup). |
| `subvolume.children` | `any` | GET | List nested child subvolume names found beneath the named parent subvolume on the given fi |
| `subvolume.clone` | `operator` | POST | Create a writable COW clone of a subvolume by taking a non-read-only bcachefs snapshot und |
| `subvolume.create` | `operator` | POST | Create a new bcachefs subvolume (filesystem or block-backed). |
| `subvolume.delete` | `operator` | DELETE | Delete a subvolume and all its snapshots. |
| `subvolume.detach` | `operator` | POST | Detach the loop device for a block subvolume. |
| `subvolume.find_by_property` | `any` | GET | Find subvolumes matching a specific metadata key-value pair. |
| `subvolume.get` | `any` | GET | Get a single subvolume. |
| `subvolume.list` | `any` | GET | List subvolumes in a filesystem. |
| `subvolume.list_all` | `any` | GET | List all subvolumes across all pools. |
| `subvolume.list_dependents` | `any` | GET | Batched read returning the set of downstream entities (apps, VMs, backup jobs, shares of e |
| `subvolume.remove_properties` | `operator` | DELETE | Remove specific metadata keys from a subvolume. |
| `subvolume.resize` | `operator` | POST | Resize a block subvolume's backing image. |
| `subvolume.set_properties` | `operator` | PUT | Set arbitrary key-value metadata on a subvolume (stored as POSIX xattrs in the `user.*` na |
| `subvolume.update` | `operator` | PUT | Update mutable subvolume attributes (compression, comments, foreground/background/promote/ |
| `system.acme.reset` | `admin` | POST | Reset the in-memory ACME certificate issuance status back to "idle". |
| `system.acme.retry` | `admin` | POST | Re-apply Caddy's TLS automation policy from disk to retry stalled ACME issuance. |
| `system.acme.status` | `any` | GET | Return the current ACME certificate issuance status (state, message, domain, issuer, expir |
| `system.alerts` | `any` | GET | Evaluate alert rules against current system state and return any active alerts. Requires a |
| `system.custom_config.get` | `admin` | GET | Read /etc/nixos/custom.nix — the operator's own NixOS overlay (advanced, edited from the t |
| `system.diagnostics.capture` | `admin` | POST | Enable detailed subprocess timing for 15 minutes, or stop it. Nothing is uploaded. Unscope |
| `system.diagnostics.capture_reboot` | `admin` | POST | Opt in to OS-disk timing checkpoints for 30 minutes across reboot. Retain up to 3 engine s |
| `system.diagnostics.clear` | `admin` | POST | Clear local performance history. Unscoped admin only. |
| `system.diagnostics.report` | `admin` | POST | Preview bounded local performance timings without raw logs or identifiers. Unscoped admin  |
| `system.disks` | `any` | GET | Return S.M.A.R.T. health data for all drives. Requires SMART protocol to be enabled. Avail |
| `system.firewall.custom.add` | `admin` | POST | Open a user-managed TCP/UDP port or contiguous range on the host firewall (issue #620). Re |
| `system.firewall.custom.remove` | `admin` | DELETE | Remove a user-managed custom firewall port rule by id and rebuild the nftables ruleset. |
| `system.firewall.custom.update` | `admin` | PUT | Update a custom firewall port rule by id (full replace of its fields, including the enable |
| `system.firewall.restrict` | `admin` | POST | Set per-service source-IP/interface restrictions and rebuild the nftables rules. |
| `system.firewall.status` | `any` | GET | Return the current firewall rules, per-service source/interface restrictions, and Docker-m |
| `system.generations.delete` | `admin` | DELETE | Delete a specific NixOS generation from the boot menu. |
| `system.generations.label` | `admin` | POST | Set or clear a user-assigned label (e.g. "known good") on a NixOS generation. |
| `system.generations.list` | `any` | GET | List all NixOS generations with metadata (date, kernel, NASty version, current/booted flag |
| `system.generations.switch` | `admin` | POST | Switch the active system to a specific NixOS generation (rebuild-switch into it). Returns  |
| `system.guest_tools.set` | `admin` | PUT | Enable/disable the per-box VM guest integrations (VMware open-vm-tools / Hyper-V), regener |
| `system.guest_tools.status` | `any` | GET | Return VM guest-tools state: opt-in flag, detected hypervisor, and the live rebuild state. |
| `system.hardware.iommu` | `any` | GET | Return IOMMU groups with their PCI device members (for passthrough planning). Available to |
| `system.hardware.summary` | `any` | GET | Return a host hardware summary (DMI system/BIOS, CPU, memory DIMMs, USB devices, TPM, Secu |
| `system.health` | `any` | GET | Return health status of all systemd services. Available to filesystem-scoped sessions; thi |
| `system.info` | `any` | GET | Return hostname, OS version, uptime, bcachefs-tools version info. Available to filesystem- |
| `system.log.level` | `any` | GET | Return the engine's currently-active tracing/log filter string. |
| `system.log.set_level` | `admin` | PUT | Hot-reload the engine's tracing log filter without restart. |
| `system.logs` | `admin` | GET | Return the tail of a systemd unit's journal. Requires an unscoped Admin session because jo |
| `system.logs.units` | `any` | POST | Return the list of well-known systemd units that exist on this host (for the log-viewer un |
| `system.maintenance.enter` | `admin` | POST | Persist storage maintenance mode and reboot. Data pools and consumers, including the engin |
| `system.metrics.history` | `any` | GET | Proxy historical metrics samples (CPU/net/disk/etc.) from the atnas-metrics sidecar. Avail |
| `system.metrics.prometheus` | `any` | GET | Proxy the raw Prometheus-formatted scrape from the atnas-metrics sidecar. Available to fil |
| `system.network.confirm` | `admin` | POST | Confirm a pending network-change rollback transaction so the new config sticks. |
| `system.network.get` | `any` | GET | Return current network configuration including live interface state. Available to filesyst |
| `system.network.nm_apply` | `admin` | POST | Apply the desired NetworkManager profile set (add/update/delete + activate) to the live sy |
| `system.network.nm_preview` | `any` | POST | Compute the diff between desired NetworkManager profiles and NM's current state without ap |
| `system.network.pending` | `any` | GET | Return the list of network-update transactions still awaiting confirm-or-rollback. |
| `system.network.update` | `admin` | PUT | Update network configuration (DHCP or static). Applied immediately without rebooting. |
| `system.notifications.history` | `admin` | GET | Return recent notification delivery attempts, newest first — for every enabled channel and |
| `system.notifications.test` | `admin` | POST | Send a fixed test message through an already-saved channel identified by `channel_id`, and |
| `system.nut.apply_status` | `any` | POST | Return the outcome of the most recent NUT configuration apply. |
| `system.nut.config.get` | `any` | GET | Return the persisted NUT (UPS) configuration. |
| `system.nut.config.update` | `admin` | PUT | Apply a partial update to the NUT configuration and persist it. |
| `system.nut.status` | `any` | GET | Return the live UPS status (charge, runtime, voltage, load, model) as reported by `upsc`. |
| `system.operations.list` | `any` | GET | List controllable data operations across mounted filesystems for the Operations panel (#55 |
| `system.passthrough.get` | `any` | GET | Return the persisted PCI vfio-pci passthrough configuration (per-device BDF claims applied |
| `system.passthrough.update` | `admin` | PUT | Validate, persist, and regenerate the passthrough Nix snippet from a new per-device addres |
| `system.rdma.set` | `admin` | PUT | Enable or disable RDMA share transports on this box (per-box opt-in; enabling requires an  |
| `system.rdma.status` | `any` | GET | Return RDMA capability and opt-in state: detected RDMA devices (InfiniBand/RoCE), transpor |
| `system.reboot` | `admin` | POST | Reboot the system. |
| `system.reboot_required` | `any` | GET | Return true if the booted kernel/modules differ from the current system (a reboot is neede |
| `system.secure_boot.enrollment.abort` | `admin` | POST | Abort an in-progress Secure Boot enrollment by removing the lanzaboote overlay and lock en |
| `system.secure_boot.enrollment.begin` | `admin` | POST | Start the Secure Boot enrollment ceremony by writing the lanzaboote Nix overlay and lockin |
| `system.secure_boot.enrollment.complete` | `admin` | POST | Mark the Secure Boot enrollment ceremony done (only valid from PostEnrollment phase). |
| `system.secure_boot.enrollment.rebuild` | `admin` | POST | Trigger `atnas-rebuild` via systemd-run to apply the enrollment overlay the wizard wrote. |
| `system.secure_boot.enrollment.status` | `any` | GET | Return the combined persistent enrollment state plus the live `atnas-rebuild` unit snapsho |
| `system.secure_boot.readiness` | `any` | GET | Compute the Secure Boot readiness checklist (UEFI/TPM/ESP space/lanzaboote-in-flake/sbctl  |
| `system.sensors` | `any` | GET | Return the machine's live hardware sensors read from the kernel's `/sys/class/hwmon` tree: |
| `system.sessions.list` | `admin` | GET | List every active login session: username, role, creation time, expiry, and the client IP  |
| `system.sessions.revoke` | `any` | POST | Revoke one login session by the id returned by system.sessions.list. Revoking your own ses |
| `system.sessions.revoke_all` | `any` | POST | Revoke login sessions in bulk: this is the 'sign out everywhere else' panic button. except |
| `system.settings.get` | `any` | GET | Return current system settings. |
| `system.settings.timezones` | `any` | GET | Return list of valid IANA timezone strings. |
| `system.settings.update` | `admin` | PUT | Update system settings. Only provided fields are changed. |
| `system.shutdown` | `admin` | POST | Shut down the system. |
| `system.ssh.add_key` | `admin` | POST | Append an SSH public key to `/root/.ssh/authorized_keys`. |
| `system.ssh.remove_key` | `admin` | DELETE | Remove a matching SSH public key line from `/root/.ssh/authorized_keys`. |
| `system.ssh.set_password_auth` | `admin` | PUT | Toggle sshd `PasswordAuthentication` via the engine-managed override file and reload sshd. |
| `system.ssh.status` | `any` | GET | Return whether sshd password auth is enabled and the list of authorized SSH keys. |
| `system.stats` | `any` | GET | Return current CPU, memory, network interface, and disk I/O statistics. Available to files |
| `system.status` | `any` | GET | Aggregated system status for the sidebar band (#528): one level (healthy / activity / crit |
| `system.tailscale.connect` | `admin` | POST | Start the Tailscale daemon and authenticate with the supplied auth key (falling back to th |
| `system.tailscale.disconnect` | `admin` | POST | Stop the Tailscale daemon, persist `enabled=false`, and clean up NVMe-oF ports on the 100. |
| `system.tailscale.get` | `any` | GET | Return the persisted Tailscale config plus the live daemon/connection state (IP, hostname, |
| `system.tailscale.set_accept_routes` | `admin` | PUT | Set whether the NAS accepts advertised tailnet routes. Defaults to false to preserve local |
| `system.tls.host_statuses` | `any` | POST | Return per-host TLS automation status for every hostname Caddy is managing (active/issuing |
| `system.tls.local_ca_root` | `any` | POST | Return Caddy's internal-CA root certificate (PEM) so operators can import it into their tr |
| `system.tuning.get` | `any` | GET | Return the persisted system-wide NAS performance tuning configuration (NFS/SMB/iSCSI/VM-wr |
| `system.tuning.update` | `admin` | PUT | Apply a partial update to the tuning configuration, persist it, and reapply the affected s |
| `system.update.apply` | `admin` | POST | Fetch and apply the latest NixOS generation. Runs `nixos-rebuild switch` in the background |
| `system.update.build_dir.get` | `any` | GET | Return the configured Nix build-dir spillover path (if any) plus the live list of mounted  |
| `system.update.build_dir.set` | `admin` | PUT | Set or clear the Nix build-dir spillover path. Pass `{"path": "/fs/<pool>"}` to enable (mu |
| `system.update.channel.get` | `any` | GET | Return the currently-selected release channel (Mild/Spicy/Nasty). |
| `system.update.channel.set` | `admin` | PUT | Persist the selected release channel. |
| `system.update.check` | `any` | GET | Check for available updates against the upstream repository. |
| `system.update.check_cached` | `any` | GET | Check for available updates, reusing an appliance-wide result for up to five minutes. |
| `system.update.rollback` | `admin` | POST | Roll back to the previous NixOS generation. |
| `system.update.status` | `any` | GET | Return the current update operation status and log. |
| `system.update.version` | `any` | GET | Return current version and latest available version. |
| `system.version.get` | `any` | GET | Return exact input URLs from `/etc/nixos/flake.nix` and locked revs from `/etc/nixos/flake |
| `system.version.switch` | `admin` | POST | Update selected flake inputs on the installed system and rebuild only if `flake.lock` chan |
| `system.version.tagged_release_notice` | `any` | GET | Return the latest official tagged release and whether the current `nasty.url` already matc |
| `system.version.upgrade_tagged_release` | `admin` | POST | Bootstrap a new wrapper `flake.nix` from the latest official tagged release template and s |
| `system.watchdog.config.get` | `any` | GET | Return the persisted load, memory, and IPv4 ping watchdog configuration. |
| `system.watchdog.config.update` | `admin` | PUT | Validate and apply a partial watchdog configuration update. Active checks can reboot the a |
| `system.webui.confirm` | `admin` | POST | Confirm a pending WebUI listener transaction after verifying the new HTTPS URL is reachabl |
| `system.webui.get` | `admin` | GET | Return confirmed WebUI ports and a pending 30-second confirm-or-rollback transaction. Unsc |
| `system.webui.rollback` | `admin` | POST | Restore confirmed WebUI listeners and firewall ports immediately. |
| `system.webui.update` | `admin` | PUT | Apply HTTPS and optional HTTP redirect ports with firewall reconciliation. Confirm within  |
| `telemetry.send` | `admin` | POST | Trigger an immediate usage telemetry report (random installation ID; mounted drive, capaci |
| `vm.capabilities` | `any` | GET | Report host VM capabilities (KVM availability, UEFI firmware availability, CPU arch, and P |
| `vm.clone` | `operator` | POST | Clone a stopped VM by COW-cloning each of its disk subvolumes and creating a new VM config |
| `vm.create` | `operator` | POST | Create a new VM config from the supplied spec (name, CPUs, memory, disks, networks, passth |
| `vm.delete` | `operator` | DELETE | Delete the VM config identified by `id` (does not remove backing disk subvolumes). |
| `vm.disk.candidates` | `operator` | POST | List visible block volumes and their configured VM, CSI, export, and local mount consumers |
| `vm.disk.create` | `operator` | POST | Create a managed block disk under `vms/<name>` on the selected filesystem. |
| `vm.get` | `any` | GET | Return full status (config plus running/pid/vnc_port) for a single VM by id. |
| `vm.images.ensure` | `operator` | POST | Ensure the `vms/images` directory exists on the named filesystem (creating it, and migrati |
| `vm.images.import_info` | `any` | GET | Pre-flight inspection for the disk-import WebSocket — return format, virtual size, actual  |
| `vm.images.list` | `any` | GET | List VM image files found under `vms/images` across all mounted filesystems, with per-imag |
| `vm.kill` | `operator` | POST | Force-terminate the QEMU process for a running VM by `id` (ungraceful — used when `vm.stop |
| `vm.list` | `any` | GET | List all VMs with their current status (config plus running/pid/vnc_port). |
| `vm.snapshot` | `operator` | POST | Snapshot every block subvolume backing a VM under a shared name, freezing the guest filesy |
| `vm.start` | `operator` | POST | Launch QEMU for the VM identified by `id` and return its updated status. |
| `vm.stop` | `operator` | POST | Gracefully stop the running VM identified by `id` (ACPI shutdown via QMP). |
| `vm.update` | `operator` | PUT | Apply partial edits to an existing VM's config (name, CPUs, memory, disks, networks, passt |
