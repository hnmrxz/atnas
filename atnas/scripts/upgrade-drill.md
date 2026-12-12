# ATNAS upgrade drill — issue #12 (rebrand identifiers)

> **本文的定位（2026-12-11 更正）**：本文是**逐项判据清单 + 日志模板**。
> 规程正文（升级做什么、回滚怎么做、为什么）**只在** [`../UPGRADE-ROLLBACK.md`](../UPGRADE-ROLLBACK.md)。
> 两者冲突时以 `UPGRADE-ROLLBACK.md` 为准。
>
> ⛔ **本文 §4a / §5 / §8 的旧版内容已被 `dde5e9a` 否定**（两次真机事故）。旧指令是
> "把状态目录恢复成符号链接""回滚时手工 `nft delete table inet atnas`""两表并存时删掉
> `inet nasty`"。这些做法**会让设备下线**，已改为：回滚 = **重启进旧世代**，永不手工删表。
> 隔离区与编号（DEP-1…DEP-5）见 `UPGRADE-ROLLBACK.md` §6。

> 中文摘要：本文是 `nasty` → `atnas` 标识符迁移（issue #12 / `HISTORY.md` §B）在**真实设备**上的
> 升级演练判据。每一项迁移都必须在"旧版本 → 升级 → 回滚"三个状态下各验一次，并把命令输出贴进
> 文末的日志表。配套的只读检查器是 `atnas/scripts/upgrade-drill-verify.sh`。
> **本文件描述的演练我本人（agent）没有在真实设备上执行过** —— 这正是它存在的原因。

Why this file exists: issue #12 requires one real upgrade drill log **per item**. Nothing in
this repository can prove runtime behaviour of systemd aliases, the state-directory migration,
or nftables table replacement — those need a real appliance. This document is the procedure and
the log format; the log itself is produced by whoever runs it.

Items covered: option namespace (1), configuration name (2), systemd units (3), `/var/lib`
state migration (4), session cookie (5), nftables table (6), WebUI branding (7).
Item 8 (crate names) used to be verify-only; the identifiers are now renamed (crates/binaries/env\nprefix are `atnas-*`), so that row checks the new names are what actually run.

---

## 0. Before you start

* Appliance running the **pre-rebrand** release, with real state: at least one user besides
  `admin`, an audit log with history, one share, and the WebUI reachable.
* **Console / IPMI access.** Item 6 can interrupt networking. A drill over SSH-only is not a
  valid drill; if you lose the network you must be able to recover from the console.
* ~30–45 minutes, of which the two rebuilds dominate.
* A scratch copy of `/etc/nixos` (step 1) — the appliance's wrapper flake is the only way to
  rebuild a *specific* version later.

## 1. Pre-flight snapshot (paste into the log)

```bash
date -Is
nixos-version
readlink -f /run/current-system
git -C /etc/nixos rev-parse HEAD 2>/dev/null || true
cat /etc/nixos/flake.lock | head -40

# units and firewall as they are now
systemctl list-units --no-legend 'nasty-*' | tee /root/drill-units-before.txt
systemctl status nasty-engine --no-pager | head -5
nft list tables | tee /root/drill-nft-before.txt
nft list ruleset > /root/drill-ruleset-before.nft

# state that must survive
ls -la /var/lib/nasty | head
wc -l /var/lib/nasty/audit.log
head -1 /var/lib/nasty/audit.log; tail -1 /var/lib/nasty/audit.log
sha256sum /var/lib/nasty/{auth.json,settings.json,version} 2>/dev/null

# back up the wrapper and the authoritative state
cp -a /etc/nixos /root/etc-nixos-pre-upgrade
cp -a /var/lib/nasty /root/var-lib-nasty-pre-upgrade   # may be large; at minimum the three files above
```

Create a WebUI session and keep the browser open. In devtools → Application → Cookies you should
see **`nasty_session`**. Copy the token value for step 3 (cookie compatibility).

## 2. Upgrade

Normal path (WebUI → Update → Check now → Install), which ends in a `nixos-rebuild switch` of the
wrapper flake. To prove item 2 explicitly, do one rebuild by hand with the **old** configuration
name afterwards:

```bash
cd /etc/nixos
sudo nixos-rebuild switch --flake .#nasty     # must still work (item 2)
# and, once the wrapper has been re-rendered by this release:
sudo nixos-rebuild switch --flake .#atnas     # new name; also accepted
```

If the build fails, stop here: the previous generation is still active and nothing has migrated.
Check `journalctl -u nixos-upgrade` / the WebUI update log and report the error verbatim.

## 3. Verify — one row per item

Run the read-only verifier first (it prints OK/FAIL and exits non-zero on failure):

```bash
sudo ATNAS_SESSION_TOKEN=<token-from-step-1> bash atnas/scripts/upgrade-drill-verify.sh \
  2>&1 | tee /root/drill-after-upgrade.log
```

Then the manual checks that need judgement:

| # | Check | Command | Expected |
|---|---|---|---|
| 1 | old option path still evaluates to the same config | `nixos-option services.atnas.engine.port` and `nixos-option services.nasty.engine.port` | both `2137`; the old path prints a rename/deprecation notice |
| 1 | alias does not change the built system | `nix eval --raw '.#nixosConfigurations.nasty.config.system.build.toplevel.drvPath'` vs `...atnas...` (repo flake) | identical drvPath |
| 2 | old config name rebuild works | `nixos-rebuild build --flake /etc/nixos#nasty` | success (can then `nix-collect-garbage` the build) |
| 2 | both names exist in the wrapper | `grep -nE '(nasty|atnas) = sys' /etc/nixos/flake.nix` | `nasty = sys;` **and** `atnas = sys;` |
| 3 | old unit name still answers | `systemctl status nasty-engine` ; `ls -l /etc/systemd/system/nasty-engine.service` | resolves to `atnas-engine.service`; the alias symlink exists |
| 3 | journal: use the canonical name | `journalctl -u atnas-engine -n 20` | lines for the engine |
| 3 | `journalctl -u nasty-engine` prints "No entries" — **expected, not a failure** | `journalctl -u nasty-engine -n 20` | "No entries" by design: journald matches canonical unit names only (measured on systemd 259). Record it as a known regression, do not "fix" it by renaming anything |
| 3 | ordering/aliases did not break SSH | `systemctl is-active sshd` and the SSH session survives the upgrade | `active` |
| 4 | state path did **not** move and is **not** a symlink | `ls -ld /var/lib/nasty` ; `ls -ld /var/lib/atnas` | `/var/lib/nasty` is a **real directory**; `/var/lib/atnas` → `No such file or directory` (a symlink here means DEP-1 is back and rollback will deadlock — stop and see `UPGRADE-ROLLBACK.md` §1) |
| 4 | migration ran once | `cat /var/lib/nasty/.migrated-from-nasty` | marker with today's date |
| 4 | state survived | `wc -l /var/lib/nasty/audit.log` ; `sha256sum /var/lib/nasty/{auth.json,settings.json}` | same audit line count; same hashes as step 1 |
| 5 | sessions/cookie compatibility | log out and back in; then `curl -s -o /dev/null -w '%{http_code}' -H 'Cookie: nasty_session=<new token>' http://127.0.0.1:2137/api/auth/me` | `Set-Cookie` is `atnas_session=…`; both cookie names return `200` |
| 6 | firewall table replaced, not duplicated | `nft list tables` ; `nft list table inet nasty` | only `table inet atnas`; the old table fails with "No such file or directory" |
| 6 | rules are the dynamic ones, SSH allowed | `nft list table inet atnas \| grep -E 'dport 22 accept\|policy drop'` | both lines present |
| 7 | branding | open the WebUI, look at the tab icon and Help menu | ATNAS monogram; links to `github.com/hnmrxz/atnas`; no `r/NAStyProject` |
| 8 | crate names renamed | `ls /nix/store/*/bin/atnas-engine` ; `RUST_LOG=atnas_engine=debug systemctl show atnas-engine -p Environment` | `atnas-engine` binary exists; the log filter uses `atnas_engine=…`; no `nasty_engine` target remains |

**Session note (item 5):** the engine keeps interactive sessions in memory only, and any upgrade
restarts it, so the browser *will* be logged out by the upgrade itself. The cookie work means two
things you can check: (a) the login response sets `atnas_session`; (b) a request carrying the
**old** name still authenticates, which is what keeps a mid-flight client or a runbook's curl
command working after the rename. That is exactly the verifier's cookie section.

## 4. Negative drills (the failure paths must fail closed)

### 4a. Both state directories present → must refuse, not guess

> **Corrected 2026-12-11 (DEP-4).** The previous version of this drill ended with
> `sudo ln -s /var/lib/atnas /var/lib/nasty` — that recreates the exact layout that makes
> systemd refuse `StateDirectory=` with status 238 (incident 1). The drill now finishes by
> removing only the directory it created itself.

```bash
sudo systemctl stop atnas-engine atnas-metrics caddy
# Plant the "both present" condition on the NEW path; /var/lib/nasty is the real state and
# must never be removed, moved, or replaced by a link.
sudo mkdir -p /var/lib/atnas && echo conflict > /var/lib/atnas/fixture
sudo systemctl start atnas-migrate-state     # EXPECTED: fails
sudo journalctl -u atnas-migrate-state -n 30 # EXPECTED: "CONFLICT ... refusing to migrate"
sudo systemctl start atnas-engine            # EXPECTED: not started (Requires= on the failed unit)
systemctl is-active atnas-engine             # EXPECTED: inactive/failed
sudo nft list table inet atnas >/dev/null && echo "firewall still up"  # EXPECTED: still up
# restore: delete only what the drill created. No symlink. Ever.
sudo rm -rf /var/lib/atnas
sudo systemctl reset-failed atnas-migrate-state
sudo systemctl start atnas-migrate-state && sudo systemctl start atnas-engine
ls -ld /var/lib/nasty /var/lib/atnas         # EXPECTED: nasty is a real dir; atnas is absent
```

Log: the exact CONFLICT text, the engine unit state, proof the firewall was untouched, and the
final `ls -ld` showing `/var/lib/nasty` still a real directory.

### 4b. Orphaned old firewall table → must be removed by the next load

```bash
sudo nft add table inet nasty
sudo nft add chain inet nasty input '{ type filter hook input priority 0; policy drop; }'
sudo nft add rule inet nasty input tcp dport 9999 accept
sudo systemctl restart nftables              # new baseline destroys the old table in one transaction
nft list tables | grep -c 'inet nasty'       # EXPECTED: 0
sudo nft list ruleset | grep -c 'dport 9999' # EXPECTED: 0
systemctl is-active atnas-engine             # EXPECTED: active (partOf restarts it), SSH still up
```

This drill is also the proof that **letting a generation's own baseline replace the table is the
safe move, and hand-deleting a table is not** — the difference between it and incident 2.

## 5. Rollback — **reboot into the previous generation, never a hot switch**

> **Rewritten 2026-12-11.** The previous version made `sudo nft delete table inet atnas` a
> *mandatory* rollback step and used `nixos-rebuild switch --rollback` as "the rollback". Both
> are deprecated (DEP-2, DEP-3): on a real appliance the manual delete cut the SSH session
> immediately, because across generations **two** policy-drop tables exist and the one deleted
> may be the one in force.
>
> Authority for this procedure: [`../UPGRADE-ROLLBACK.md`](../UPGRADE-ROLLBACK.md) §3.
> Reason it works: a reboot discards *all* nft state; the old generation's baseline then builds
> only `inet nasty`, so there is no orphan table. A hot switch keeps the in-memory tables and
> leaves two undefined-order `policy drop` chains.

```bash
# 0. still from the console/IPMI, while the network is up:
sudo nft list ruleset > /root/drill-ruleset-post-upgrade.nft

# 1. roll back by REBOOTING and picking the previous generation at the bootloader
#    (or hypervisor-level: vmrun stop <vmx> soft && vmrun start <vmx>)
sudo reboot

# 2. EXPECTED after boot: the old unit names are the live ones again
systemctl list-units --no-legend 'nasty-*'
systemctl is-active nasty-engine

# 3. EXPECTED: exactly one table, the old one, with SSH allowed
nft list tables                                  # EXPECTED: only inet nasty
nft list table inet nasty | grep 'tcp dport 22 accept'   # EXPECTED: present

# 4. EXPECTED: state never moved — same real directory, same audit log
ls -ld /var/lib/nasty                # EXPECTED: real directory (NOT a symlink)
wc -l /var/lib/nasty/audit.log       # EXPECTED: same as step 3 of the upgrade
```

⛔ **Do not** run `nft delete table inet atnas`, `nft delete table inet nasty`,
`nixos-rebuild switch --rollback`, or `mv /var/lib/atnas /var/lib/nasty` as part of a rollback.
See `UPGRADE-ROLLBACK.md` §6 (DEP-2, DEP-3, DEP-5).

Verify with the rollback expectations:

```bash
sudo ATNAS_EXPECT=rolled-back bash atnas/scripts/upgrade-drill-verify.sh
```

Note: rollback needs the *old* module set. Booting the previous generation is enough; do not
also re-render `/etc/nixos/flake.nix` with the new template unless you are rolling forward again.

## 6. Re-upgrade (idempotency)

Run the upgrade a second time. Expected: `atnas-migrate-state` logs `already migrated; nothing to
do`, the engine starts, the verifier passes, and no state is duplicated.

## 7. Drill log template (copy into the issue)

```
Device:                     <model / serial>
Pre-upgrade version:        <nixos-version>
Post-upgrade version:       <nixos-version>
Console access during drill: yes/no
ATNAS_SESSION_TOKEN check:  yes/no

| # | check | expected | observed | PASS/FAIL | notes |
|---|-------|----------|----------|-----------|-------|
| 1 | services.nasty.* alias == services.atnas.* | identical config |  |  |  |
| 2 | `--flake /etc/nixos#nasty` rebuild | success |  |  |  |
| 3 | `systemctl status nasty-engine` after upgrade | resolves to atnas-engine |  |  |  |
| 4 | `/var/lib/nasty` is still a real directory; `/var/lib/atnas` absent; audit log intact | yes |  |  |  |
| 5 | login sets atnas_session; nasty_session still accepted | yes |  |  |  |
| 6 | only `table inet atnas` exists; SSH up | yes |  |  |  |
| 7 | ATNAS branding in WebUI | yes |  |  |  |
| 8 | crate/bin names unchanged | yes |  |  |  |
| 4a | both state dirs -> refuses to start; `/var/lib/nasty` still a real dir afterwards | fail closed |  |  |  |
| 4b | orphan table removed by reload | yes |  |  |  |
| 5 | rollback = reboot into previous generation: old units active, only `inet nasty` exists, SSH up, no manual `nft delete` performed | yes |  |  |  |
| 6 | re-upgrade is idempotent | yes |  |  |  |

Attachments: /root/drill-units-before.txt, /root/drill-nft-before.txt,
/root/drill-ruleset-before.nft, /root/drill-after-upgrade.log,
/root/drill-ruleset-post-upgrade.nft, console screenshots for 4a/4b, rollback.
```

## 8. If something goes wrong

| Symptom | Cause | Recovery |
|---|---|---|
| `atnas-migrate-state` failed with CONFLICT, engine down, WebUI up but engine "starting" | both `/var/lib/nasty` and `/var/lib/atnas` have data | console → read the unit journal → move the **empty** side away (see §4a) → `systemctl reset-failed atnas-migrate-state && systemctl start atnas-migrate-state` |
| WebUI/SSH unreachable right after upgrade | firewall table mismatch | console → `nft list tables` to see which tables exist. **Do not delete either table by hand** (DEP-2: that is exactly what took the box offline). Rebooting into the previous generation is the safe recovery — see §5 and `UPGRADE-ROLLBACK.md` §3. If *neither* table exists, `systemctl restart nftables` rebuilds the current generation's baseline in one transaction |
| `systemctl status nasty-engine` → "Unit not found" | alias symlink missing | `ls -l /etc/systemd/system/nasty-engine.service`; `systemctl daemon-reload`; if still missing, that is a NixOS alias-generation bug — file it with the unit text (`systemctl cat atnas-engine`) |
| old option path no longer accepted | the alias list lost an entry | compare `nixos-option services.nasty.<leaf>` with the list in `nixos/modules/nasty.nix` (comment block `atnasRenamedOptionLeaves`) |
