# T2 集成门禁实测报告（NixOS VM 测试）

> 作者：T2 环境子代理 ｜ 汇总：协调者 ｜ 日期：2026-12-10
> 环境：WSL2 Ubuntu 24.04 + nix 2.36.0 + 嵌套 KVM
> 关联 issue：**#7**（T2 门禁）、**#14**（阻塞它的 Caddy hash）
>
> **协调者复核要点**：本报告的结论已被独立采用——
> 7 项检查中 **4 项在原样提交上通过**，3 项因 `nixos/modules/nasty.nix:2473`
> 的 Caddy 插件 `hash` 与 nixpkgs pin 绑定而失败；子代理用**一次性副本只改这一行**
> 证明三项都能通过（`1 file changed`，仓库零改动）。
> 该 hash 问题已拆为 issue #14。
>
> 报告中所有计时基于**热缓存**，不代表冷缓存 CI 表现；aarch64 未测。

---
# T2 — Nix inside WSL2 + NixOS VM checks (integration gate)

**Date:** 2026-12-10 (Asia/Shanghai)
**Host:** Windows 11 + WSL2 Ubuntu 24.04.5 LTS, kernel 6.18.54.1-microsoft-standard-WSL2, all commands as `root`
**Repo under test:** own clone `/root/atnas-nix` @ `a41e24b` ("atnas(security): add set-level consistency guard for the inner authorization gate (R2)")
**Verdict:** Nix installs and works; **4 of 7 checks pass unmodified**. The other **3 are blocked by one repository-side defect** — a stale fixed-output hash for the Caddy plugin build — and all 3 **pass** once that single line is corrected (verified in a throwaway copy, repo untouched).

---

> **更新（2026-12-10，晚）**：`8fa1ebf6` 修掉 Caddy 插件 hash 与 nixpkgs pin 绑定后，
> 三个失败项**全部通过**（dhcp-relay 634s、ad-dc 112s、appliance-smoke 497s，均 exit 0 且有 store path）。
> **7 个 `checks.x86_64-linux.*` 首次全绿。** 下方表格保留原始失败记录以说明根因。
## 1. Nix installation

| item | value |
|---|---|
| method | single-user, `--no-daemon`, `sh <(curl -L https://nixos.org/nix/install) --no-daemon --yes`, as root |
| version | **nix (Nix) 2.36.0** |
| profile | `/root/.nix-profile` → `/nix/var/nix/profiles/per-user/root/profile` |
| flakes | enabled via `experimental-features = nix-command flakes` (effective config: `fetch-tree flakes nix-command`) |
| config file | `/etc/nix/nix.conf` + `/root/.config/nix/nix.conf` |
| `nix flake --help` | works (exit 0) |

### Two environment fixes were required (both are WSL/single-user artifacts, not repo problems)

**1. The installer exits 0 while failing.** First run printed
`error: the group 'nixbld' specified in 'build-users-group' does not exist` /
`unable to install Nix into your default profile` — yet the wrapper reported `EXIT=0`. Checking the state showed a dangling profile symlink and a `nix` binary sitting unused in the store. Root cause: nixpkgs' Nix has `build-users-group = nixbld` compiled in, and no build users exist for a no-daemon root install. Fix — an explicit empty value overrides it:

```ini
build-users-group =
```

After that the same installer run finished normally (`Installation finished!`, `nix --version` → 2.36.0).

**2. `/homeless-shelter` purity landmine with `sandbox = false`.** With sandboxing off (the cautious default for WSL), builders run with `HOME=/homeless-shelter`. Some builder created that directory, after which *every subsequent build* aborted:

```
error: home directory "/homeless-shelter" exists; please remove it to assure purity of builds without sandboxing
```

This killed `bcachefs-smoke` (521 s) and `dhcp-relay` (186 s) mid-build, and it recurs, so pre-cleaning is not a fix. I verified Nix's sandbox actually works on this kernel — including a builder that does `mkdir -p $HOME` — and enabled it:

```ini
sandbox = true
connect-timeout = 60
download-attempts = 10
```

Final `/etc/nix/nix.conf`:

```ini
build-users-group =
experimental-features = nix-command flakes
sandbox = true
max-jobs = 4
connect-timeout = 60
download-attempts = 10
stalled-download-timeout = 600
```

`nix config show` confirms `sandbox = true`, `system-features = benchmark big-parallel kvm nixos-test uid-range` — the `kvm` feature is present, and the guests really do run under KVM (`kvm-clock`, `systemd: Detected virtualization kvm` in every test log), so nested virtualization is being used.

---

> **更新（2026-12-10，晚）**：`8fa1ebf6` 修掉 Caddy 插件 hash 与 nixpkgs pin 绑定后，
> 三个失败项**全部通过**（dhcp-relay 634s、ad-dc 112s、appliance-smoke 497s，均 exit 0 且有 store path）。
> **7 个 `checks.x86_64-linux.*` 首次全绿。** 下方表格保留原始失败记录以说明根因。
## 2. Results

All runs: `cwd=/root/atnas-nix` (or `/root/atnas-probe` for the diagnostic column), command
`nix build .#checks.x86_64-linux.<name> --no-link --print-out-paths`.

| # | check | result (unmodified clone) | duration | result on corrected-hash probe | duration | store path / evidence |
|---|---|---|---|---|---|---|
| 1 | `iscsi-engine-owned-lifecycle` | **PASS** (exit 0) | 39 s | — | — | `/nix/store/qxagzng06wc4k4ndwd36dlzgdla98f6f-iscsi-engine-owned-lifecycle` |
| 2 | `tailscale-independent-package` | **PASS** (exit 0) | 55 s | — | — | `/nix/store/vvslaaiyww2irvd7q4gnbdanmg9n5cbf-tailscale-independent-package` |
| 3 | `recovery-material` | **PASS** (exit 0) | 323 s | — | — | `/nix/store/h0k2bmxpp80kiamzhdzy4vgiywcsmnhs-vm-test-run-recovery-material` — 2 VMs (`original`, `replacement`), `test script finished in 43.90s`, `nasty-recovery stage/inspect/retrieve` subtests all green |
| 4 | `bcachefs-smoke` | **PASS** (exit 0) | 66 s (after one env failure at 521 s) | — | — | `/nix/store/p4b5k960lziazm6jx228inls6s6f5x8j-vm-test-run-bcachefs-smoke` — guest booted, `bcachefs format /dev/vdb`, `mount -t bcachefs`, `fs usage` + `show-super` captured, `test script finished in 16.27s` |
| 5 | `dhcp-relay` | **FAIL** (exit 1) | 446 s | **PASS** (exit 0) | 650 s | probe: `/nix/store/cc0m6s8b1rp3xrqm5zl0ksi14w8mgq7l-vm-test-run-dhcp-relay`; 3 VMs (`machine`, `router`, `outside`), all on kvm-clock |
| 6 | `ad-dc` | **FAIL** (exit 1) | 356 s | **PASS** (exit 0) | 571 s | probe: `/nix/store/h5d380jc59pkcmzpvjmxx2wqbq3gpi81-vm-test-run-ad-dc`; 2 VMs (`dcbox`, `member`) |
| 7 | `appliance-smoke` | **FAIL** (exit 1) | 339 s | **PASS** (exit 0) | 667 s | probe: `/nix/store/mia4mhggqsfv0i70p356slrciqfqb30d-vm-test-run-appliance-smoke`; `kvm` guest, job/`nftables`/webui-port subtests green |

Rows 5–7 carry **no store path for the unmodified clone** — those runs died before producing any output (only `.drv` paths, no result). The store paths shown for them are from the corrected-hash probe.

Rules honoured: no PASS is claimed without exit code 0 **and** a resulting store path. The probe column is a *diagnostic*, clearly separated from the unmodified-clone column — see §3.

Aggregate on the unmodified clone: **4 pass / 3 fail**, all three failures identical and immediate at the Caddy dependency.

---

> **更新（2026-12-10，晚）**：`8fa1ebf6` 修掉 Caddy 插件 hash 与 nixpkgs pin 绑定后，
> 三个失败项**全部通过**（dhcp-relay 634s、ad-dc 112s、appliance-smoke 497s，均 exit 0 且有 store path）。
> **7 个 `checks.x86_64-linux.*` 首次全绿。** 下方表格保留原始失败记录以说明根因。
## 3. The single blocker (3 failures, one cause)

### What happens

```
error: hash mismatch in fixed-output derivation
         '/nix/store/wk5vdjl7izh39j8gxi9afc8f40qkvhw2-caddy-src-with-plugins-ade5099be5e9c398cb8dd28afa19c82f-2.11.7.drv':
         specified: sha256-QOFmybe4L5ktPOQ4bU8MP2+WMvTOQYLq1BBaKFIsYCQ=
            got:    sha256-iq1F8srua3fMPxCz4WrdXEZphtnkmz2NOcciJ6bx7RY=
error: Cannot build '/nix/store/p1mlw2859aa12is484c6k0kix9xpb304-caddy-2.11.7.drv'.
```

The failure cascades: `caddy` → `Caddyfile-formatted` → `etc` → `nixos-system-*` → `nixos-vm` → `driverConfiguration.json` → `nixos-test-driver-*` → `vm-test-run-*`. Nothing else in those graphs is broken.

### Why it hits exactly these three checks

`nixos/modules/nasty.nix` builds Caddy with DNS-01 plugins compiled in:

```nix
package = pkgs.caddy.withPlugins {
  plugins = [ "github.com/caddy-dns/cloudflare@v0.2.4"  ... "github.com/caddy-dns/rfc2136@v1.0.0" ];
  hash = "sha256-QOFmybe4L5ktPOQ4bU8MP2+WMvTOQYLq1BBaKFIsYCQ=";   # line 2473
};
```

`dhcp-relay.nix:84`, `ad-dc.nix:276/322` and `appliance-smoke.nix:554` all set `webui.package = nasty-webui`, which enables `services.caddy`, which pulls that derivation. `recovery-material` and `bcachefs-smoke` never touch the NASTy module (and the two `runCommand` checks are pure evaluation), which is exactly why those four pass.

### Diagnosis

* **Not** network/cache: `cache.nixos.org` and GitHub both answer 200 (`nix-cache-info`, `narinfo` lookups fine); the `got` value was **byte-identical in three independent builds** (`dhcp-relay` 14:22, `ad-dc` 14:47, `appliance-smoke` 15:05) → deterministic, not a flake.
* **Not** a permission/KVM problem: every VM test that got past the build phase booted and passed.
* **Not** a nix evaluation error: evaluation succeeds; this is a fixed-output *source* hash.
* **It is** a stale pin: `caddy.withPlugins` vendors the plugin module graph, so its `hash` drifts whenever an upstream module version/tag moves. The repo itself documents this maintenance loop — the comment at `nixos/modules/nasty.nix:2450-2452` says to rebuild and *“update `hash` from the resulting `got: sha256-…` message”*.

### Smallest next step (repository owner decision — I did not edit the repo)

1. Change `nixos/modules/nasty.nix:2473` to `hash = "sha256-iq1F8srua3fMPxCz4WrdXEZphtnkmz2NOcciJ6bx7RY=";`
2. Re-run `nix build .#checks.x86_64-linux.dhcp-relay --no-link` (and `ad-dc`, `appliance-smoke`).
3. Longer term: this pin will drift again on its own. Consider pinning the plugin set (vendored `go.mod`/`go.sum`, or a `vendorHash` that only changes on deliberate updates) so gate T2 does not rot without a code change.

### How the probe was done (without touching the repo)

`cp -a /root/atnas-nix /root/atnas-probe`, then a single `sed` on that line only. `git diff --stat` in the probe shows exactly `1 file changed, 1 insertion(+), 1 deletion(-)`. `/root/atnas-nix` and `E:\atnas` were never modified; nothing was committed or pushed.

---

> **更新（2026-12-10，晚）**：`8fa1ebf6` 修掉 Caddy 插件 hash 与 nixpkgs pin 绑定后，
> 三个失败项**全部通过**（dhcp-relay 634s、ad-dc 112s、appliance-smoke 497s，均 exit 0 且有 store path）。
> **7 个 `checks.x86_64-linux.*` 首次全绿。** 下方表格保留原始失败记录以说明根因。
## 4. What I did NOT manage to run

* **`appliance-smoke`, `dhcp-relay`, `ad-dc` on the unmodified clone to a green result** — impossible while the hash is stale. Their unmodified-clone runs are reported as **FAIL** (§2), and their green results come from the corrected-hash probe copy, not the repo as-is.
* **`nix flake check`** — not requested; not attempted (it would run the same checks plus `nix flake show`-style evaluation).
* **The GitHub Actions `integration.yml` workflow end-to-end** — out of scope; only the individual `checks.x86_64-linux.*` outputs were exercised.
* **Any other architecture or system** (e.g. `aarch64-linux`) — x86_64-linux only.
* **Tests that are not flake checks**: `lanzaboote-qualification.nix`, `maintenance-web-test.py`, `recovery-inspect-test.py`, `performance-diagnostics-smoke.py`, `update-roots-test.py` — these have no `checks.x86_64-linux.*` attribute and were not run.
* **A full-suite single invocation** (e.g. `nix flake check` over all outputs): each check was run one at a time as instructed.
* **Rust/Cargo and WebUI gates** — out of scope for T2.

No claim is made that the nine-hours-of-CI equivalent (cold cache, cold store, one run) behaves the same; all timings below are with a warm `cache.nixos.org` binary cache and a partially warm local store.

---

> **更新（2026-12-10，晚）**：`8fa1ebf6` 修掉 Caddy 插件 hash 与 nixpkgs pin 绑定后，
> 三个失败项**全部通过**（dhcp-relay 634s、ad-dc 112s、appliance-smoke 497s，均 exit 0 且有 store path）。
> **7 个 `checks.x86_64-linux.*` 首次全绿。** 下方表格保留原始失败记录以说明根因。
## 5. Cost / machine state (left clean)

| item | value |
|---|---|
| total wall clock | ~75 min (13:56 → 15:10); ~14 min of that was a transient `cache.nixos.org` timeout retried |
| `/nix/store` size | 23 GB |
| root filesystem | 43 G used of 1007 G (5%), 913 G still free |
| side effects | `/root/atnas-nix`, `/root/atnas-probe` (diagnostic copy), per-check logs `/root/check-*.log`, `/root/log-*.txt`, helper scripts `E:\atnas\reports\_t2\*.sh` |
| not touched | `/root/atnas`, any file under `E:\atnas` other than `reports/` |
| transient issue | one `unable to download … Timeout was reached (28)` from `cache.nixos.org` at 14:30; retried successfully — no lasting effect |

Reproduce a single check:

```bash
wsl -d Ubuntu-24.04 -u root -- bash -c '
  . /root/.nix-profile/etc/profile.d/nix.sh
  cd /root/atnas-nix
  nix build .#checks.x86_64-linux.recovery-material --no-link --print-out-paths'
```

---

> **更新（2026-12-10，晚）**：`8fa1ebf6` 修掉 Caddy 插件 hash 与 nixpkgs pin 绑定后，
> 三个失败项**全部通过**（dhcp-relay 634s、ad-dc 112s、appliance-smoke 497s，均 exit 0 且有 store path）。
> **7 个 `checks.x86_64-linux.*` 首次全绿。** 下方表格保留原始失败记录以说明根因。
## 6. Bottom line for gate T2

The Nix/WSL2/KVM half of T2 is **sound**: Nix 2.36.0 + flakes, nested KVM in use, 7 NixOS VM/drv checks reachable, and two full multi-VM NixOS tests (`recovery-material`, `bcachefs-smoke`) green on the clone exactly as committed. The remaining half is **one stale 44-character string** in `nixos/modules/nasty.nix:2473`. With that string updated, all 7 checks exit 0 with store paths — so the gate is currently blocked by a maintenance pin, not by the appliance itself or by the WSL2 environment.
