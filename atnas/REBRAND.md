# 品牌与上游耦合缺口

> 本文是 ATNAS 从"上游 NASty 代码 + 新文档"变成"真正独立的 ATNAS 产品"的**缺口清单**。
> 判定标准：本文任何一行处于"未解决"状态时，对应能力**不得**对外宣称属于 ATNAS。

状态：`✅ 已完成` / `🟡 部分` / `❌ 未解决`

---

## 0. ⛔ 废弃规程隔离区（先读这一节，再读正文）

> **本文是"缺口清单 + 历史记录"，不是升级/回滚手册。**
> 升级与回滚的**唯一权威规程**是 [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md)。
>
> 本文正文与附录保留着**第 28 轮当时的规程原文**。其中若干步骤已被 `dde5e9a`（第 29 轮，
> "记录两次演练事故与更正后的回滚规程"）**否定**：照着执行会让设备下线 —— 两次真机事故就是这么发生的。
> 因此这些段落**不删除**（历史日志要对得上），但**逐条加锁**：下方登记编号，正文对应位置加
> `⛔ 已废弃（DEP-x）` 标记。
>
> **规则：任何标了 `DEP-` 的步骤都不可执行。** 需要动手时只看 `UPGRADE-ROLLBACK.md`。

| 编号 | 被否定的旧规程 | 本文位置 | 为什么危险（真机后果） | 现行替代 |
|---|---|---|---|---|
| **DEP-1** | 把 `/var/lib/nasty` 改成指向 `/var/lib/atnas` 的**符号链接**，并把 `StateDirectory` 改名 `atnas` | §B3、§B11 第 4 行、附录（第 28 轮）升级后 | systemd 对软链上的 `StateDirectory=` 返回 **238**，旧世代引擎起不来；SSH 端口是引擎运行时加的，于是**全端口被 drop**，设备离线（事故 1） | 状态路径**不改名**：`/var/lib/nasty` 是唯一真实目录，`StateDirectory = "nasty"` |
| **DEP-2** | 回滚时**必须手工**执行 `nft delete table inet atnas` | §B6 "回滚注意"、附录（第 28 轮）回滚 | 跨世代时 `inet nasty`/`inet atnas` 两表并存，删掉的那张**可能正是当时生效的** → SSH 立刻断（事故 2） | 回滚 = **重启进旧世代**，由旧世代自己的基线建表 |
| **DEP-3** | 用 `nixos-rebuild switch --rollback` 当作"已回滚" | 附录（第 28 轮）回滚 | 热切不清内核里的 nft 状态，两代 `policy drop` 链并存且顺序未定义 | 同上：**重启**，不是热切 |
| **DEP-4** | 演练收尾用 `ln -s /var/lib/atnas /var/lib/nasty` 恢复旧布局 | `scripts/upgrade-drill.md` §4a 旧版（已改） | 演练结束瞬间把设备放回 DEP-1 的故障布局 | 只删除演练自己造出的目录 |
| **DEP-5** | 回滚后"可选完整状态回滚"：`rm /var/lib/nasty; mv /var/lib/atnas /var/lib/nasty` | `scripts/upgrade-drill.md` §5 旧版（已改） | 数据从未移动；执行会把唯一真实目录搬走，引擎读到空目录，看起来像数据丢失 | 不需要任何状态回滚 |

**为什么"隔离而不是删除"**：这些段落同时是**事故证据**（第 28 轮日志、两次事故的时间线）。
删掉它们，第 29 轮的"更正前 / 更正后"就失去对照，下一轮会重新踩同一个坑；
留着而不标注，下一轮会照旧执行。所以：**原文保留 + 编号 + 显式标注 + 指回权威规程**。

---

## A. 发布阻断项（必须全部解决才能发布 ATNAS 介质）

### A1 · 自动更新源改指 ATNAS ✅ 已解决

| 项 | 内容 |
|---|---|
| 位置 | `engine/nasty-system/src/update.rs`、`nixos/system-flake/flake.nix.template`、`nixos/modules/nasty.nix` |
| **已改** | `DEFAULT_NASTY_OWNER/REPO` → `hnmrxz` / `atnas`；release 与 commits 两个 GitHub API URL 不再写死上游；wrapper 模板的 `nasty.url` 指向 ATNAS；`nasty-sync` 的 grep/sed 正则同步改为 ATNAS 形状（否则会判定"operator 在 fork 上"并拒绝改写） |
| **已改** | `INSTALL.md` 的安装器 ref 与 release 链接指向 ATNAS，ISO 产物名 `atnas-*.iso` |
| 逃生通道 | 每台机器的实际来源由 wrapper flake 的 `nasty` input（`owner`/`repo`/`ref`）决定，常量只是读不到时的回落值 —— 想切回上游改 `flake.lock` 即可，不需要改代码 |
| 证据 | 新单测 `default_update_source_is_atnas_not_upstream`：断言三个常量，并用 `include_str!` 扫描整个 `update.rs` 禁止上游路径回归 |
| 门禁 | `cargo fmt --check` rc=0；全仓 **1522 passed / 0 failed** |
| **残留** | 二进制缓存仍是 `nasty.cachix.org`（属 A3，需要构建基础设施） |

### A2 · 遥测默认关闭 + 移除上游端点 ✅ 已解决

| 项 | 内容 |
|---|---|
| 位置 | `engine/nasty-engine/src/telemetry.rs`、`engine/nasty-system/src/settings.rs` |
| **已改** | `default_telemetry_enabled()` 由 `true` 改为 **`false`**；`TELEMETRY_URL` 不再硬编码上游，改为编译期 `ATNAS_TELEMETRY_URL`，未设置时为空 |
| **已改** | `send_report` 与 `spawn_daily` 在端点未配置时直接返回 —— **即使把设置打开也发不出去** |
| 证据 | 新增 3 个单测：`telemetry_defaults_to_off`、`no_upstream_collector_is_baked_into_this_module`（`include_str!` 扫描整个模块，用 `concat!` 拼针以免自匹配）、`endpoint_is_only_configured_when_a_build_supplies_one` |
| 门禁 | `cargo fmt --check` rc=0；全仓 **1521 passed / 0 failed**（原 1518） |
| **残留** | 设置页的遥测开关在"未配置端点"的构建上是个无效开关；理想应在 UI 上说明。需要新增一个只读 RPC 暴露 `endpoint_configured()`，属后续项 |

### A3 · 安装介质与二进制缓存 🟡 部分解决（issue #11 仍开放）

| 项 | 状态 |
|---|---|
| 安装器 ref | ✅ 已改为 `github:hnmrxz/atnas/<ref>#installer`；wrapper 模板渲染出的 `nasty.url` 也指向 ATNAS。**但见下"ref 不存在"一行** |
| release 链接与 ISO 名 | ✅ `INSTALL.md` 指向 ATNAS releases；ISO 名由 `nixos/iso.nix:99` 的 `image.baseName` 决定，已改为 `"atnas"`（代码侧；**未实际出过 ISO 验证**） |
| **repo 里没有任何 tag** | ❌ **新发现（2026-12-11）**：安装器把 `nasty.url` 渲染成 `github:hnmrxz/atnas/v<engine/Cargo.toml 的 workspace 版本>`（现为 `v0.1.2`），但本仓库**一个 tag 都没有**。实测：CI 的安装器 dry-run 因此以 `unable to download 'https://api.github.com/repos/hnmrxz/atnas/commits/v0.1.2': HTTP error 422 / No commit found for SHA: v0.1.2` 失败。也就是说 `INSTALL.md` 里那条 `INSTALLER_REF=v0.1.2` 的安装命令**今天必然失败**。修法二选一：发布 `v0.1.2` tag，或把 dry-run 指到本地 checkout（本轮已做后者——CI 用 `NASTY_INSTALL_NASTY_FLAKE_URL=path:$GITHUB_WORKSPACE`，见 `nixos/installer.sh`）。**发布介质仍然欠一个真 tag** |
| **二进制缓存** | ❌ 仍是 `nasty.cachix.org`（`nixos/binary-cache.nix:6-7` 的 `substituters` + `trusted-public-keys`）。**证据缺口**：`https://atnas.cachix.org/nix-cache-info` 在本环境探测得到 **401**，而 Cachix 对**不存在的** cache 同样返回 401，因此**无法据此判断 ATNAS cache 是否存在**；且创建 Cachix cache 需要所有者账号 + `CACHIX_AUTH_TOKEN`，本环境没有该凭据 → **不能声称已上线，也不能声称未创建**。现状只能是"代码仍指向上游缓存" |
| 验收（未达成） | 全新安装后 `/var/lib/nasty/version` 与 ATNAS commit 一致；`nix build` 命中 ATNAS cache |

**issue #11 要变绿，必须由所有者在 GitHub / Cachix 侧完成（本环境做不到）**：

```bash
# 1. 建 cache（需要 Cachix 账号登录态；cachix CLI 本环境未安装）
cachix authtoken <token>
cachix create atnas                       # 或 cachix create <your-org>/atnas
cachix push atnas $(nix path-info -r .#engine | head -n 200)

# 2. 把签名公钥交给 CI 与设备
gh secret set CACHIX_AUTH_TOKEN --repo hnmrxz/atnas
# 拿到 public key 后改 nixos/binary-cache.nix：
#   substituters = [ "https://atnas.cachix.org" "https://nasty.cachix.org" ];   # 先两个并存
#   trusted-public-keys = [ "atnas.cachix.org-1:<key>" "nasty.cachix.org-1:s+X88...=" ];

# 3. 验收（命中即替代，不是编译）
nix build --no-link .#engine && nix-store --query --references $(nix path-info .#engine) >/dev/null
nix path-info --store https://atnas.cachix.org .#engine    # 期望：能查到路径
```

**先并存再切换**的理由：ATNAS cache 冷启动时没有任何闭包，立刻删掉 `nasty.cachix.org` 会让每台
设备与每次 CI 都从源码编译。

---

## B. 代码内品牌标识符（破坏性，需迁移方案）

> **完整清单与时序见 [BRAND-MIGRATION-PLAN.md](BRAND-MIGRATION-PLAN.md)**（26 组，按爆炸半径 L0–L4，含每组的迁移机制与顺序约束）。本节只保留摘要。


> ⚠️ **不要机械全局替换**。以下每一项都是代码契约，改名会破坏既有安装的配置、会话、防火墙规则或磁盘路径。

### B1 · NixOS 选项与配置名 🟡（issue #12 已做，别名保留中）

| 标识符 | 位置 | 状态 |
|---|---|---|
| `services.nasty` → `services.atnas` | `nixos/modules/nasty.nix` | ✅ 正式选项改为 `services.atnas`；旧路径用**逐叶子** `mkRenamedOptionModule` 别名（20 个叶子），见 `atnasRenamedOptionLeaves` |
| `nixosConfigurations.nasty` → `atnas` | `flake.nix` | ✅ `atnas` = 同一个 `nixosSystem`；10 个 `nasty*` 旧名全部保留 |
| wrapper `nixosConfigurations` | `nixos/system-flake/flake.nix.template` | ✅ 同时暴露 `nasty = sys;` 与 `atnas = sys;`（`#nasty` 与 `#atnas` 都能 rebuild） |
| `nasty-version` / `nasty-engine` 等 flake 参数 | `nixos/modules/nasty.nix:1` | ❌ **未改**：wrapper flake 的跨版本接口，改名会与已装机器的旧 wrapper 不兼容，须与 B8（flake input 名）一起做 |
| `/etc/nixos/nasty-installer-boot.nix` | 安装器 | ❌ **未改**：属安装介质层，需要重出 ISO 验证 |
| `nasty.linuxquota` 顶层命名空间 | `nixos/modules/linuxquota.nix` | ❌ **未改**：不在 issue #12 的 8 项清单里，单独一个 alias 即可（见 §B11 遗留） |

**证据（实际执行）**：
- `nix build .#checks.x86_64-linux.option-alias` —— 用同一套 appliance 模块分别以
  `services.nasty.*` 与 `services.atnas.*` 求值两个 NixOS 配置，序列化 `namespace` 取值、
  `networking.nftables.ruleset`、所有 `atnas-*` unit（ordering/aliases/ExecStart/environment/
  `path`）、以及所有有 `text` 的 `environment.etc`：
  - 两份 JSON 各 **57 975 字节**，sha256 **完全相同**；
  - 旧命名空间额外产生 **14 条** deprecated 提示（`The option \`services.nasty.xxx' has been
    renamed to \`services.atnas.xxx'.`），新命名空间一条都没有 —— check 里对这两点都有断言。
- `nix eval` 两个配置名的同一 unit 文本：`atnas-engine.service` 8263 字节、sha256 相同。
- `nix eval ...systemd.services.atnas-engine.aliases` → `["nasty-engine.service"]`。
- 注意：`config.system.build.toplevel` 在两个名字下都因仓库 flake 的测试配置没有 `fileSystems`
  而无法求值（与改名无关），所以用 unit 文本 + 配置值做等价证据，而不是整个 toplevel。

### B2 · systemd unit 名 🟡（8 个常驻 unit 已改名 + 别名）

已改（`nixos/modules/nasty.nix`，每个都带 `aliases = [ "nasty-*.service" ]`）：
`atnas-engine`、`atnas-metrics`、`atnas-watchdog`、`atnas-rest-server`、`atnas-tailscale`、
`atnas-dhcp-relay`、`atnas-apply-timezone`、`atnas-apply-hostname`。
`nasty-maintenance.nix` 里的 `before/after`、`systemd.services.nasty-engine.path`、
`nixos/tests/*` 的断言、WebUI 日志页/备份页的 unit 名、`flake.nix` 的 check 全部同步。

**为什么选 Alias 而不是"兼容 unit"或纯改名**：
- 纯改名丢掉 `systemctl status nasty-engine`，属明确回归（issue 原文要求）。
- 复制一个 unit 会让同一服务有两个可启动入口（daemon-reload 顺序 + 双启动风险），
  Alias 是"一个 unit、两个名字"。
- **已实测**（Ubuntu-26.04 / systemd 259）：`[Install] Alias=` 只有在 unit 被 *enabled* 时
  systemd 才建立别名符号链接；NixOS 的 `systemd.services.<n>.aliases` 不是靠 `Alias=` 行，而是
  直接把别名符号链接写进 `/etc/systemd/system/<alias>`（nixpkgs `nixos/lib/systemd-lib.nix:508-516`
  的 `ln -sfn '${name}' $out/'${name2}'`）。
  实测：`systemctl is-active nasty-alias-test` → active；`systemctl show -p Id` → 规范名；
  `systemctl status nasty-alias-test` → OK；`After=nasty-alias-test.service` 的 unit 正常启动。
- 因此检查点是 **`/etc/systemd/system/nasty-engine.service` 这个符号链接是否存在**，不是
  `systemctl show -p Aliases`（后者只反映 `Alias=` 指令，NixOS 这种链接式别名不会出现在该属性里）。
- **实测到的 Alias 边界**：`systemctl status/restart/is-active <旧名>` 与 `After=<旧名>` 都可以；
  但 **`journalctl -u <旧名>` 返回 "No entries"**（journald 只按规范 unit 名匹配，systemd 259 实测）。
  影响：`engine/nasty-system/src/update.rs:449-456` 的失败诊断仍用 `journalctl -u nasty-engine.service`
  → 升级失败时的 journal 片段会变空（`systemctl status` 那部分仍工作）。这是"非致命但排障变差"的
  回归，**未在本轮修**：该文件不在本轮可改范围（可能与其他 agent 冲突）。修法很小：把 `449/453/456`
  三处 unit 名换成 `atnas-*` 并同步 `update.rs:4914,4917` 两个断言。
  cheatsheet、WebUI 日志页、`nasty.nix` 里的 `journalctl` 调用**已**改成新名。

**未改（遗留，见 §B11）**：`nasty-update`/`nasty-job-*`/`nasty-sync-rebuild` 等**瞬时** unit
（每次由运行中的引擎新建，不存在"旧名字指向不存在的 unit"）；`nasty-maintenance-*` 5 个
救援 unit；`nasty-tty-banner`；以及 `engine/nasty-system/src/*.rs` 里硬编码的旧 unit 名
（tailscale/watchdog/rest-server/protocol/update 诊断）—— 别名让它们继续正确，改名留给下一轮
（那些文件不在本轮可改范围）。

### B3 · 运行时路径 🟡（一次性迁移 + 软链已做，引擎常量未改）

> ## ⛔ 本节的部分内容已废弃（DEP-1）—— 不可执行
>
> 本节下方描述的是**第 28 轮的设计**：把 `/var/lib/nasty` 变成指向 `/var/lib/atnas` 的符号链接，
> 并把 `StateDirectory` 改名成 `atnas`。**该设计已被 `dde5e9a` 推翻**，因为它让回滚后的引擎
> 因 systemd 退出码 `238/STATE_DIRECTORY` 起不来，进而因 `policy drop` 让整机离线（事故 1）。
>
> **现行实现（以代码为准）**：
> - `StateDirectory = "nasty"` 仍在 4 个 unit 上（`nasty.nix:1985` engine、`:2177` metrics、
>   `:2622` rest-server、`:3034` tailscale）—— **没有改名**；
> - `/var/lib/nasty` 是**唯一真实目录**，**不存在** `→ /var/lib/atnas` 的软链；
> - `nixos/scripts/atnas-migrate-state.sh` 改为**就地重建布局 + 自愈**：发现旧路径是被指到真实
>   新路径的软链时，把数据搬回并记日志；`adopt` 分支同样搬回；冲突仍然拒绝；
> - 判据：`ls -ld /var/lib/nasty` 是目录，且 `/var/lib/atnas` 不存在。
>
> 下面的文字保留作为**历史记录**，其中"软链让引擎里 363 处 `/var/lib/nasty/...` 继续工作"
> "systemd 259 接受 StateDirectory= 指向一个已存在的软链"**均为错误结论**，勿引用。
> 规程见 [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §1、§6。

- 新增 `nixos/scripts/atnas-migrate-state.sh` + `systemd.services.atnas-migrate-state`
  （oneshot，`DefaultDependencies=false`，`before=` 引擎/metrics/apply-*/caddy/sshd，
  引擎与 metrics/apply-* 用 `requires=`，**故意不** `before=nftables.service`：迁移失败不得
  让机器丢防火墙）。
- 决策表（**纯函数**，可测）：`absent/absent→noop`（新装：建 `/var/lib/atnas` + 旧名软链）、
  `dir/absent→migrate`（`mv -T` + 软链 + marker）、`absent/dir→adopt`（补软链）、
  `symlink→new/dir→already`（幂等）、**`dir/dir→conflict`（拒绝，绝不合并/选择）**。
- 旧目录保留为**软链**而不是只读副本：副本会让 `audit.log` 出现两份真相，且占用翻倍；
  软链让引擎里 363 处 `/var/lib/nasty/...` 继续工作。该选择被 issue 原文允许（"只读副本或软链"）。
- 状态目录的 `d`/`f`/`C` tmpfiles 规则**移入迁移单元**（每 boot 幂等执行），原因是 tmpfiles
  会在迁移前创建 `/var/lib/atnas`，让升级误判成 "两者都存在" 而拒绝启动。
- `StateDirectory` 改为 `atnas`（engine/metrics/rest-server/tailscale）。**回滚安全性已实测**：
  systemd 259 接受 `StateDirectory=` 指向一个已存在的软链并保留该软链，所以回滚到
  `StateDirectory=nasty` 的旧 generation 仍能启动。
- 未改：`/etc/nasty-version`、`/etc/nasty/`、`/run/lock/nasty-update.lock`、
  `/run/nasty*`、以及引擎源码里的路径常量（都在软链覆盖范围内）。

### B4 · 会话与前端存储键 🟡（cookie 已改名，localStorage 未动）

- `nasty_session` → **`atnas_session`**：登录只发新名；`parse_session_cookie` **同时接受**旧名
  （两者都在时新名优先，与 header 顺序无关）；显式清空的新名 cookie（`atnas_session=`）
  **不会**回落到旧名，否则登出会被旧 cookie 复活；登出同时清两个名字。
  旧名停止接受的时间点：**自本次发布起两个发布周期后**删除 `LEGACY_SESSION_COOKIE`（`main.rs` 注释已写）。
- 测试：`main.rs::session_cookie_tests` 5 条（新名写入、旧名接受、双名优先、空/缺席不复活、登出清两个）。
- 未改：`nasty:*` localStorage 键、`nasty-theme`（首屏内联脚本必须双读才能避免闪烁）、
  `nasty-debug`、`nasty:recovery-backup-changed` 等自定义事件 —— 属 L1，需双读一周期，
  不在 issue #12 的 8 项内。
- 后端文档串（`openapi.rs`/`markdown.rs`/`swagger_ui.rs`/`rest_gateway.rs`）仍写 `nasty_session`：
  这些文件不在本轮可改范围，属遗留。

### B5 · crate 与二进制名 ✅ 确认不改（issue #12 item 8）

`nasty-engine`、`nasty-metrics`、`nasty-apps`、`nasty-backup`、`nasty-common`、`nasty-sharing`、`nasty-snapshot`、`nasty-storage`、`nasty-system`、`nasty-vm`（`engine/*/Cargo.toml`）。

**结论**：**本轮不动**，issue #12 也是这个要求。理由（已于前一轮更正）：
- crate 名是内部实现细节，用户不可见，收益为 0；
- `RUST_LOG` 的 target 是 crate 名（`nasty_engine=info,…`），crate 改名会让日志**静默丢失**；
- 改 crate 名会连带改 bin 名，进而牵连 systemd unit、`/nix/store` 路径与更新事务脚本。

**"便宜地只改对外名字"的路径（本轮未做，仅记录）**：`engine/nasty-engine/Cargo.toml` 加
`[[bin]] name = "atnas-engine" path = "src/main.rs"` 即可只改 bin 名、不动 crate 名
（`RUST_LOG` 的 target 保持 `nasty_engine`）。代价：`flake.nix` 的 `postFixup` 包装路径、
`nasty.nix` 的 `ExecStart`、`nasty-metrics` 同理、以及 `installer.sh`/恢复脚本里对
`${nasty-engine}/bin/nasty-engine` 的引用要一起改；收益只是 `ps`/`/nix/store` 里好看。
**不建议为品牌做这件事**——它把风险从"内部名字"搬到"启动路径"。

**证据**：`grep -rn 'cargoHash\|vendorHash' flake.nix` 无输出（`flake.nix` 用
`cargoLock.lockFile` + `importCargoLock`）；`grep -c 'name = "nasty-' engine/*/Cargo.toml` 仍是原样。

### B6 · nftables 表名 ✅ 已改（代码完成，运行时需演练）

`table inet nasty` → **`table inet atnas`**，四处写入方全部同一批改完：
- `nixos/modules/nasty.nix` 的启动基线：同一份 nft 文件里 `destroy table inet atnas` →
  `table inet atnas { … }` → **`destroy table inet nasty`**（`flushRuleset=false`，不显式销毁就会
  永久留下孤儿表；`nft -f` 是整个文件一个事务，所以新旧表不会并存）。
- 引擎 `engine/nasty-system/src/firewall.rs`：重建事务改为
  `destroy table inet atnas\ndestroy table inet nasty\n…`（每次 apply 都顺手清孤儿表）。
- 引擎 `engine/nasty-system/src/network/dhcp_relay.rs`：`add rule inet atnas dhcp_relay …`、
  `flush chain inet atnas dhcp_relay`。
- 维护模式救援通道 `nixos/modules/nasty-maintenance.nix` 的两条 `nft add rule` 同步改名
  （这条最重要：它坏了等于没有救援路径）。

**测试与证据**：
- Rust 单测 `transaction_destroys_and_replaces_table_in_one_batch`：断言事务以新表 destroy 开头、
  同时恰好一次 `destroy table inet nasty`、**不含** `table inet nasty {`。
- flake check `firewall-table-rename`：对生成基线 + 三个源文件做静态断言——任何位置都不得出现
  `table inet nasty {` / `add rule inet nasty` / `list table inet nasty` / `flush chain inet nasty`，
  且基线与引擎事务都必须含一次 `destroy table inet nasty`。
- 运行时（**未验证**，需演练）：`nftables.service` 重启后 `nft list tables` 只有 `inet atnas`；
  演练步骤见 `atnas/scripts/upgrade-drill.md` §4b/§5。

**回滚注意（必须写进发布说明）**：旧 generation 的基线只认 `inet nasty`，回滚后升级留下的
`inet atnas` 会变成孤儿表。

> ## ⛔ 以上"必须手工 `nft delete table inet atnas`"是**废弃规程（DEP-2 / DEP-3）**—— 不可执行
>
> 这一段就是事故 2 的出处：在 SSH 里执行"手工删孤儿表"时，被删掉的正是当时生效的那张，
> 连接立刻断。**跨世代时两张 `policy drop` 表可以同时存在，谁在生效没有定义。**
>
> **现行规程**：回滚 = **重启进旧世代**（`UPGRADE-ROLLBACK.md` §3）。重启会丢弃全部 nft 状态，
> 旧世代基线只建 `inet nasty`，因此**不存在孤儿表**，也就不需要删任何表。
> 表被替换的唯一正确方式，是某一代自己的基线事务在同一个 `nft -f` 里完成新旧表的销毁与建立
> （见本节上半部分），**不是由人手工删**。

### B7 · Logo 与静态资源 ✅ 已解决（本轮补齐 favicon）

WebUI 引用自建的 `webui/src/lib/assets/atnas.svg` / `atnas-white.svg`。**本轮新发现并修复**：
`webui/src/lib/assets/favicon.svg` 与上游 `nasty.svg` **字节完全相同**（sha256 一致），也就是浏览器
标签页里的牙齿 logo 一直是上游的。现已替换为 ATNAS 单字母标（与 PWA `static/icons/*.png` 同款），
并**删除**了已无引用的 `nasty.svg` / `nasty-white.svg`（各 ~64 KB）。

**证据**：`Get-FileHash favicon.svg` ≠ `nasty.svg`；`grep -rn 'assets/nasty' webui/src` 无引用；
`npm run check` 0 error/0 warning，`npx vitest run` 全绿。

**补充更正（第二轮核查）**：上一版把 B7 标为"已解决"是**不准确的**。当时仍有两处遗漏：
- `routes/share/[token]/+page.svelte` 依旧 import `nasty.svg` / `nasty-white.svg`（这是唯一未登录用户能看到的页面），另有 `alt="NASty"` 与页脚 "Powered by NASty"
- `nixos/iso.nix:25` 与 `nixos/modules/nasty.nix:161` 用 `nasty-white.svg` 渲染 ISO 启动横幅和菜单缩略图——**Nix 层也在用这个资源**

均已改为 ATNAS 资源。旧的 `nasty.svg` / `nasty-white.svg` 文件本身仍留在 `webui/src/lib/assets/`，但已无任何引用（可删除）。

**教训**：`webui/src/routes/share/[token]` 这个目录名带方括号，PowerShell 的 `-Include`/`-Path` 会把它当通配符而**静默跳过**，用 `-Path` 扫描会漏。必须用 `-LiteralPath` 或 FileInfo 的 `.FullName`。

### B8 · 品牌字符串与外部链接 🟡（部分解决）

**已改**：启动/登录页标题、`alt` 文案、侧栏 footer、页面 `<title>`；本轮又把侧栏/帮助菜单里
所有上游外链改指 ATNAS：`github.com/nasty-project` → `github.com/hnmrxz/atnas`（logo 链接与
GitHub 菜单项）、`nasty-project.eu` → ATNAS README、`r/NAStyProject` → **`Report an issue`**
（`github.com/hnmrxz/atnas/issues`，保留"有地方求助"的入口，而不是直接删）。
另外修掉一处**功能性**品牌残留：`webui/src/routes/update/+page.svelte` 的
`isOfficialTaggedReleaseUrl()` 仍在匹配 `github:nasty-project/nasty/vX.Y.Z`，而引擎早已指向
`github:hnmrxz/atnas` —— 结果**每台正式设备都被显示成 dev build**。现同时接受两个 owner/repo
（旧 wrapper 的 flake 输入仍可能指向上游）。

**仍为 `nasty` 且本轮刻意不动**（逐条说明，避免下一轮又当遗漏）：

| 残留 | 位置 | 为什么不动 |
|---|---|---|
| `nasty.local` / hostname `nasty` | i18n prose、`appliance-base.nix:40` | 它是机器真实主机名与内部 CA 的自动化策略名；改名要重签内部证书（B 节 W 组） |
| `nasty-top`、`nasty-cleanup`、`nasty-rebuild`、`nasty-maintenance` | i18n prose、帮助页 | 真实存在的命令名（`nasty-top` 还是上游独立项目） |
| `/var/lib/nasty/...` | 帮助页、备份页占位符 | 旧路径是**有效**的（迁移留了软链），且引擎仍用它 |
| `X-NASty-Signature` | `settings/+page.svelte` | webhook 签名头，接收方的验证代码依赖它（协议契约） |
| `nasty-admins`、`nasty-csi`、`nasty-csi:*` | users/services 页、`vm-disk-safety.ts` | AD 组名与 bcachefs xattr 键，改名会丢归属（B 节 X 组） |
| `nasty-debug`、`nasty-theme`、`nasty:*` | localStorage | L1：必须双读，不在 issue #12 的 8 项内 |
| `nasty_engine=…` 日志预设 | settings 页 | crate 名派生，B5 决定不改 |
| `nasty_session`（仅作为"仍接受"的说明） | `public.ts` 帮助文案 | 已补一句"仍接受旧名" |

### B11 · issue #12 执行记录（本轮）

| 项 | 结果 | 文件 | 验证 |
|---|---|---|---|
| 1 `services.nasty` → `services.atnas` | ✅ 新选项 + 20 个逐叶子 `mkRenamedOptionModule` | `nixos/modules/nasty.nix`、`nasty-maintenance.nix`、`nasty-recovery.nix`、`nasty-secure-boot.nix`、`appliance-base.nix`、`cloud.nix`、3 个 nixos test、`TESTING.md`、`installer-boot.sh`、`lanzaboote.yml` | `nix build .#checks.x86_64-linux.option-alias`（两份配置的 JSON 逐字节相同） |
| 2 `nixosConfigurations.nasty` → `atnas` | ✅ `atnas*` 为正式名，10 个 `nasty*` 旧名保留；wrapper 模板同时给 `nasty`/`atnas` | `flake.nix`、`nixos/system-flake/flake.nix.template` | `nix eval` 两个名字的 `toplevel.drvPath` 相同 |
| 3 systemd unit 名 | 🟡 8 个常驻 unit 改名 + `aliases`；瞬时/救援 unit 与引擎源码里的旧名留待下一轮 | `nasty.nix`、`nasty-maintenance.nix`、`flake.nix`、nixos tests、WebUI 日志/备份页 | 单测 + `nix eval` 的 unit 文本含 `Alias=nasty-engine.service`；systemd 259 实测 alias 语义 |
| 4 `/var/lib/nasty` → `/var/lib/atnas` | ⛔ **已被推翻（DEP-1）**：现行实现是**不改名**——`/var/lib/nasty` 保持唯一真实目录，迁移单元只重建布局 + 自愈。本节其余图例失效 | `nixos/scripts/atnas-migrate-state.sh`、`nixos.nix`、`nixos/tests/state-migration.sh` | `nix build .#checks.x86_64-linux.state-migration`（22 项断言，含 both-present 拒绝与"规范路径不是软链"） |
| 5 `nasty_session` → `atnas_session` | ✅ 双读 + 登出双清 + 新名优先 | `engine/nasty-engine/src/main.rs` | 5 条单测；Rust 门禁全绿 |
| 6 `table inet nasty` → `inet atnas` | ✅ 四处写入方同批改 + 双 destroy | `nasty.nix`、`firewall.rs`、`dhcp_relay.rs`、`nasty-maintenance.nix`、`appliance-smoke.nix` | flake check `firewall-table-rename` + Rust 单测；运行时需演练 |
| 7 WebUI 品牌 | ✅ favicon 换 ATNAS（原来就是上游牙齿图）、删旧资源、外链改指 ATNAS、修 dev-build 误判 | `favicon.svg`（删除 `nasty*.svg`）、`+layout.svelte`、`update/+page.svelte`、`public.ts`、`services`/`tls` 下载名 | `npm run check` + `npx vitest run` 全绿 |
| 8 crate 名 | ✅ 确认不改 | — | 见 B5 |

**升级演练**：`atnas/scripts/upgrade-drill.md`（步骤 + 日志模板）+ 只读检查器
`atnas/scripts/upgrade-drill-verify.sh`（支持 `ATNAS_EXPECT=rolled-back`）。
**本环境没有真实设备，演练日志需要设备上执行后补进 issue**——这是本清单里唯一还欠的交付物。

**验证环境（诚实记录）**：
- 本轮在本机可用的 `nix`（2.36）与 `rustc 1.99.1` 上跑通了 Rust 门禁与 3 个 flake check。
- **`nix build .#engine` 没能跑完**：构建在拉取 crate 阶段时，宿主 C: 盘被 Ubuntu-26.04 的
  动态 VHDX 撑满（0 字节可用），nix 进程以 SIGBUS(135) 终止。清理 guest 后宿主空间无法回收
  （`diskpart compact vdisk` 需要提权，`wsl --manage --set-sparse` 拒绝该 VHD）。
  因此"nix 沙箱里能构建引擎"这条**本轮未验证**；同一份代码的 `cargo clippy/fmt/test` 全绿。

### B10 · 登录/启动页品牌 ✅ 已解决

登录页此前完整显示 NASty 品牌（logo、"NASTy" wordmark、"Storage with attitude." 标语、"NASty is starting up…"）。现已全部替换为 ATNAS 并实拍验证。

### B9 · flake / 包描述 🟡

`flake.nix:2` `description = "NASty - NAS System built on NixOS and bcachefs"`；`:155` `description = "NASty NAS engine"`。纯元数据，零风险。

---

## C. 已完成的品牌化 ✅

| 项 | 内容 |
|---|---|
| ✅ 仓库身份 | 独立产品仓库（non-fork）`hnmrxz/atnas`，非 GitHub fork |
| ✅ 仓库描述与 topics | 已更新为 ATNAS |
| ✅ 产品文档 | `README.md`、`INSTALL.md`、`FAQ.md`、`UPDATE.md`、`CONTRIBUTING.md`、`CHANGELOG.md` 全部重写 |
| ✅ 上游档案隔离 | 上游工程文档迁入 `docs/upstream/`，与 ATNAS 文档分区 |
| ✅ 文档 logo | `atnas/logo/atnas-wordmark{,-dark}.svg`（自建，非上游资源） |
| ✅ WebUI logo | `webui/src/lib/assets/atnas{,-white}.svg`，登录页已实拍验证 |
| ✅ 登录/启动页品牌 | 标题、标语、alt 文案、侧栏 footer 全部 ATNAS 化 |

---

## D. 建议执行顺序

1. **A2（遥测默认关闭）** —— 一行默认值 + 一个单测，风险最低，收益最高（伦理）
2. **A1（更新源）** —— 阻断性最强；必须在任何分发之前
3. **B8、B9（文案与描述）** —— 零风险
4. **A3（介质与缓存）** —— 依赖构建基础设施
5. **B1 → B2 → B3 → B6（NixOS 层）** —— 需迁移脚本与升级演练，一个 PR 一项
6. **B4（会话与存储键）** —— 可与 B1 同批
7. **B5（crate 名）** —— 建议**不做**

每一项都必须附：测试、文档、回滚说明，以及一次真实升级演练（旧版 → 新版 → 回滚）的日志。


---

## 附录：真实升级演练日志（第 28 轮，设备 192.168.118.128）

> ## ⛔ 这是**历史记录**，不是可执行规程（DEP-1 / DEP-2 / DEP-3）
>
> 下面记录的是第 28 轮**当时**的实测输出，包含两处已被 `dde5e9a` 否定的结论：
> `/var/lib/nasty` 变成指向 `/var/lib/atnas` 的**软链**（DEP-1），以及"回滚时手工
> `nft delete table inet atnas`"（DEP-2 + DEP-3）。第 29 轮就是在执行这两条时把设备弄下线的，
> 正文见本附录之后的「附录 B」。**照抄下面任何一条命令都可能让设备离线。**
>
> 保留原因：它是事故 1 发生**之前**的现场，附录 B 的"更正前 / 更正后"必须能对上这份日志。
> 现行规程：[`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md)。

issue #12 要求"每项附一次真实升级演练日志"。下面是实际执行记录，不是计划。

### 升级前（基线）

```
nixos-version: 26.05.20261026.718f670
current-system: /nix/store/5ryfk0axdx95pfbdvqa7xz3fv60d4776-nixos-system-nasty-v0.1.2
generations: 30（可回滚）
units: nasty-apply-hostname / nasty-apply-timezone / nasty-engine /
       nasty-maintenance-state / nasty-metrics / nasty-shell-* / nasty-tty-banner
/var/lib/nasty        真实目录（不是符号链接）
audit.log             1535 行
auth.json             sha256 7c5a454350f4c9aa…
settings.json         sha256 1cdc7f34c2e09f8a…
nft list tables       含 table inet nasty
服务                  nasty-engine=active  sshd=active  caddy=active
```

### 升级后（`nixos-rebuild switch --flake /etc/nixos#nasty`，迁移单元自动执行）

```
current-system: /nix/store/k3jlxr0fl9rbx7cg7p3n12f5nzq8ichn-nixos-system-nasty-v0.1.2
atnas-engine=active   nasty-engine=active（别名）  atnas-metrics=active  nasty-metrics=active
systemctl show -p Id nasty-engine.service   →   Id=atnas-engine.service      ← 别名解析到规范名
/var/lib/atnas        真实目录（数据在）                       ⛔ DEP-1：第 29 轮已回退为"不改名"
/var/lib/nasty   →    /var/lib/atnas        ← ⛔ DEP-1：这个软链正是事故 1 的根因
audit.log             1537 行（原 1535 + 迁移期间 2 条）  ← 审计历史未丢
auth.json             sha256 7c5a454350f4c9aa…              ← 与升级前完全一致
settings.json         sha256 1cdc7f34c2e09f8a…              ← 与升级前完全一致
nft list tables       只剩 table inet atnas（旧的 inet nasty 已被同事务 drop）
atnas-migrate-state   Result=success  ExecMainStatus=0
登录                  Set-Cookie: atnas_session=…（新名）
Cookie 兼容           atnas_session → 200    nasty_session → 200   ← 老会话仍然有效
sshd=active  caddy=active
```

### 门禁（迁移后在同一设备上）

```
smoke-e2e.mjs            86 条断言全过
smoke-interactions.mjs   75 条 / 8 流程全过
acceptance-round26.mjs   17 条全过（内容搜索 / 存储分析 / 视频封面）
AUTHZ-MATRIX 重新生成     387 个方法，prose/contract 分歧 0
```

### 负向演练 4b：孤儿防火墙表（已执行）

```
planted:   table inet nasty + chain input(policy accept) + rule tcp dport 59999
systemctl restart nftables
after:     0 个 inet nasty 表，0 条 planted 规则        → PASS
inet atnas 的 input 链仍然 policy drop                  → 防火墙未被削弱
```

### 负向演练 4a：状态目录冲突（**未在设备上执行**）

> ⛔ **本段的操作方式已废弃（DEP-1 / DEP-4）**：原文要求"把符号链接换成真实目录"再演练，
> 以及演练结束恢复软链 —— 那正是事故 1 的故障布局。现行 4a 只在一个**不存在**的
> `/var/lib/atnas` 上造冲突，收尾只删自己造的目录，见 `upgrade-drill.md` §4a。

在真机上执行需要先停引擎并在一侧造出数据，失败会让设备处于半迁移状态 —— 这是它至今**只在
NixOS 测试里验证**、没上真机的原因。该路径已由 `nix build .#checks.x86_64-linux.state-migration`
覆盖：**22 条断言**（决策表 + 文件系统 + 自愈 + 冲突拒绝），其中"两边都是真实目录"断言
**非零退出、CONFLICT 诊断、两侧 audit.log 都未被覆盖、不写迁移标记**。
需要真机演练时按 `upgrade-drill.md` §4a（已更正版）执行。

### 回滚（未执行，路径已验证）—— ⛔ **本节整段废弃（DEP-2 / DEP-3 / DEP-5），不可执行**

> 下面三行是第 28 轮的"路径已验证"结论，**三条全被事故推翻**：
> - `nixos-rebuild switch --rollback` 不是回滚，是热切 → 两代 `policy drop` 链并存（DEP-3）；
> - `nft delete table inet atnas` 在真实设备上会立刻切断 SSH（DEP-2，事故 2）；
> - "状态目录是符号链接，旧世代照常使用"是**错的**：systemd 对软链上的 `StateDirectory=`
>   返回 238，旧世代引擎根本起不来（DEP-1，事故 1）。
>
> 现行规程：**重启进旧世代**，不删任何表，不需要状态回滚 → [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §3。

```
nixos-rebuild switch --rollback        # ⛔ DEP-3：热切不是回滚
nft delete table inet atnas            # ⛔ DEP-2：真实设备上这会立刻断 SSH
```
状态目录无需回滚：~~`/var/lib/nasty` 是符号链接，旧世代的 `StateDirectory=nasty` 会照常使用它~~
⛔ 这句话的前提（软链布局）本身就是事故根因 —— 现行布局是 `/var/lib/nasty` 真实目录，两代都认它。

---

## 附录 B：两次真机事故与更正后的回滚规程（第 29 轮）

issue #12 要求"失败必须回滚而非继续启动"。第一次演练**失败了，并且把设备弄下线了**。
这一节记录事故、根因和改过的规程，因为"演练通过"若没经过失败就没意义。

### 事故 1：回滚后引擎起不来，全端口被 drop

```
nixos-rebuild switch --rollback
  nasty-metrics.service: status=238/STATE_DIRECTORY
  switch-to-configuration exit 4
  之后：ping 通，22/443 全部 timeout，WebUI 502
```

**根因**：迁移把 `/var/lib/nasty` 换成了指向 `/var/lib/atnas` 的**符号链接**，
而旧世代的单元写的是 `StateDirectory=nasty`。**systemd 拒绝在符号链接上设 StateDirectory**
（退出码 238，`EXIT_STATE_DIRECTORY`），旧引擎因此无法启动；
而 SSH 端口是**引擎运行时**加到防火墙里的，所以基线 `policy drop` 把所有 TCP 挡在外面。

**更正**：状态路径**不再改名**。`StateDirectory` 保持 `nasty`（两个世代都认的真实目录），
迁移脚本改为**就地重建布局**，并新增**自愈**：若发现旧路径是被指到真实新路径的符号链接，
就把数据搬回来并记录日志；`adopt` 分支也把数据搬回（否则引擎会读到一个空目录，数据看起来像丢了）。
NixOS 测试重写为 22 条断言覆盖全部四种状态 + 自愈 + 冲突拒绝。

### 事故 2：在远端删"孤儿" nftables 表，把正在生效的规则删了

第一次事故后我在 SSH 里执行了 runbook 的"手工 `nft delete table inet atnas`"，
**连接立刻断**——因为跨世代时两张表同时存在，而我删掉的那张**正是当时在生效的**。

**更正规程**：**回滚不是热切，是重启**。

```
# 正确
vmrun stop <vmx> soft && vmrun start <vmx>     # 或直接重启设备
# 引导器载入旧世代 → 只加载旧世代自己的 nftables 配置 → 没有孤儿表 → 引擎启动 → SSH 打开
```

跨过防火墙表改名的**唯一安全方式**是让新世代自己的基线事务完成
（它在一个 `nft -f` 事务里 `destroy table inet nasty` + 建 `inet atnas`）。
**永远不要**在远端会话里手动删这两张表中的任何一张。

### 最终结果（更正后重新演练）

```
重启后（世代 29，迁移前）：REAL-DIR、engine active、inet nasty、https 200
向前迁移到世代 31：      REAL-DIR、/var/lib/atnas 不存在（无符号链接）、
                          atnas-engine active（别名 nasty-engine 也 active）、
                          inet atnas、audit 1582 行、auth.json 哈希不变、https 200
代际清理：                31 → 5（引导菜单从 30 项降到 5 项）
迁移后门禁：              渲染 86、交互 75、验收 17 全过
```