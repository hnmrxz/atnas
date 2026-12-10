# 品牌与上游耦合缺口

> 本文是 ATNAS 从"上游 NASty 代码 + 新文档"变成"真正独立的 ATNAS 产品"的**缺口清单**。
> 判定标准：本文任何一行处于"未解决"状态时，对应能力**不得**对外宣称属于 ATNAS。

状态：`✅ 已完成` / `🟡 部分` / `❌ 未解决`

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

### A3 · 安装介质与二进制缓存 🟡 部分解决

| 项 | 状态 |
|---|---|
| 安装器 ref | ✅ 已改为 `github:hnmrxz/atnas/<ref>#installer`；wrapper 模板渲染出的 `nasty.url` 也指向 ATNAS |
| release 链接与 ISO 名 | ✅ `INSTALL.md` 指向 ATNAS releases；ISO 名由 `nixos/iso.nix:99` 的 `image.baseName` 决定，原先仍是 `"nasty"`（产出 `nasty-*.iso`），已改为 `"atnas"` |
| **二进制缓存** | ❌ 仍是 `nasty.cachix.org`。需要先建 ATNAS 自己的 cache 并配好签名密钥——这属构建基础设施，当前环境无法完成 |
| 验收（未达成） | 全新安装后 `/var/lib/nasty/version` 与 ATNAS commit 一致；`nix build` 命中 ATNAS cache |

---

## B. 代码内品牌标识符（破坏性，需迁移方案）

> **完整清单与时序见 [BRAND-MIGRATION-PLAN.md](BRAND-MIGRATION-PLAN.md)**（26 组，按爆炸半径 L0–L4，含每组的迁移机制与顺序约束）。本节只保留摘要。


> ⚠️ **不要机械全局替换**。以下每一项都是代码契约，改名会破坏既有安装的配置、会话、防火墙规则或磁盘路径。

### B1 · NixOS 选项与配置名 ❌

| 标识符 | 位置 | 改名影响 |
|---|---|---|
| `services.nasty` | `nixos/modules/nasty.nix:217` | 所有用户的 `configuration.nix` 失效 |
| `nixosConfigurations.nasty` / `#nasty` | `flake.nix:474` | 所有 `nixos-rebuild --flake .#nasty` 命令失效；`UPDATE.md` 全部命令失效 |
| `nasty-version` / `nasty-engine` / `nasty-webui` / `nasty-tailscale` 等 flake 参数 | `nixos/modules/nasty.nix:1-9` | wrapper flake 接口失效 |
| `/etc/nixos/nasty-installer-boot.nix` | 安装器 | 已安装机器找不到引导模式记录 |

**迁移方案**：新增 `services.atnas` 作为正式选项，把 `services.nasty` 保留为已废弃别名（`mkRenamedOptionModule`），至少保留两个发布周期。

### B2 · systemd unit 名 ❌

`nasty-engine.service`、`nasty-update`、`nasty-apply-timezone`、`nasty-apply-hostname`、`nasty-upgrade` 等（`nixos/modules/nasty.nix`）。

**迁移方案**：unit 改名需要同时更新所有 `before =` / `after =` / `wants =` 引用与 WebUI 里的服务名判断。建议在 B1 之后单独一个 PR，并附升级演练。

### B3 · 运行时路径 ❌

`/var/lib/nasty/`（audit.log、auth.json、version、update-build-dir、release-channel、bcachefs-tools-ref 等）、`/etc/nasty-version`、`/run/nasty-wrapper-update-in-progress`。

**影响**：直接改名会让升级后的机器**丢失会话、审计日志、版本记录与更新事务标记**。

**迁移方案**：systemd `ExecStartPre` 做一次性目录迁移（`mv /var/lib/nasty /var/lib/atnas` 或软链），保留旧目录只读副本；迁移失败必须回滚而不是继续启动。

### B4 · 会话与前端存储键 ❌

| 标识符 | 位置 | 影响 |
|---|---|---|
| `nasty_session` cookie | `main.rs` | 改名使所有在线会话立即失效（可接受，但需在发布说明中写明） |
| `nasty:sidebar_collapsed` 等 localStorage 键 | `webui/src/routes/+layout.svelte:197,216,254,292` | 用户界面偏好丢失（低影响） |
| `nasty-debug`、`#nasty_token=` | 同上 | 调试流程中断（低影响） |

### B5 · crate 与二进制名 ❌

`nasty-engine`、`nasty-metrics`、`nasty-apps`、`nasty-backup`、`nasty-common`、`nasty-sharing`、`nasty-snapshot`、`nasty-storage`、`nasty-system`、`nasty-vm`（`engine/*/Cargo.toml`）。

**影响**：改名会与上游同名 crate 产生 fork 冲突，且 `nixpkgs` 的 `cargoHash`/`npmDepsHash` 需重算（本机无 nix，暂不可完成）。

**建议**：**暂不改名**，但**理由需要更正**。

原先写的理由是"改名要重算 `cargoHash`"——**这是错的**。`flake.nix:113` 用的是 `cargoLock.lockFile = ./engine/Cargo.lock` 配合 `importCargoLock`，注释明确写着 "no pre-computed vendor hash needed"，全仓没有 `cargoHash`。

正确理由：
- crate 名是内部实现细节，用户不可见，收益为 0
- 改 crate 名会连带改二进制名，而 `RUST_LOG` 的 target 是 crate 名（`settings` 页的日志级别预设正是 `nasty_engine=info,...`）——改错会让日志静默丢失
- 改二进制名还会牵连 systemd unit、`/nix/store` 路径与 update 事务脚本

**证据方式**：`grep -rn cargoHash flake.nix` 无输出；`flake.nix:182` 注释即上述原文。

### B6 · nftables 表名 ❌

`table inet nasty`（`nixos/modules/nasty.nix:53-54`）。

**影响**：改名会留下孤儿规则表，可能与新表冲突导致防火墙同时存在两套规则。

**迁移方案**：先 `nft delete table inet nasty` 再建新表，且必须在同一事务内完成；需在升级演练中验证不会短暂放开默认拒绝策略。

### B7 · Logo 与静态资源 ✅ 已解决

WebUI 现在引用自建的 `webui/src/lib/assets/atnas.svg` / `atnas-white.svg`（`+layout.svelte:21-22`）。上游的 `nasty.svg` / `nasty-white.svg` 不再被引用。

**证据**：`atnas/scripts/capture-screenshot.ps1` 实拍登录页 → `images/atnas-login.png`（此前的登录页是 NASty 的牙齿 logo + "Storage with attitude."）。

**补充更正（第二轮核查）**：上一版把 B7 标为"已解决"是**不准确的**。当时仍有两处遗漏：
- `routes/share/[token]/+page.svelte` 依旧 import `nasty.svg` / `nasty-white.svg`（这是唯一未登录用户能看到的页面），另有 `alt="NASty"` 与页脚 "Powered by NASty"
- `nixos/iso.nix:25` 与 `nixos/modules/nasty.nix:161` 用 `nasty-white.svg` 渲染 ISO 启动横幅和菜单缩略图——**Nix 层也在用这个资源**

均已改为 ATNAS 资源。旧的 `nasty.svg` / `nasty-white.svg` 文件本身仍留在 `webui/src/lib/assets/`，但已无任何引用（可删除）。

**教训**：`webui/src/routes/share/[token]` 这个目录名带方括号，PowerShell 的 `-Include`/`-Path` 会把它当通配符而**静默跳过**，用 `-Path` 扫描会漏。必须用 `-LiteralPath` 或 FileInfo 的 `.FullName`。

### B8 · 品牌字符串与外部链接 🟡（部分解决）

**已改**：启动/登录页标题（`ATNAS is starting up…`）、三处 `alt="NASty"`、侧栏 footer 品牌字（`ATNAS`）、页面 `<title>`。

**未改**：仅剩侧栏的一个外链指向 `https://www.reddit.com/r/NAStyProject/`（标签写作 `r/NAStyProject`）。这是上游社区资源而非我们的品牌字符串——保留可用于求助，删除更干净。其余曾指向 `nasty-project.eu` / `github.com/nasty-project` 的 UI 链接已随更新源改造移出。

**验证**：`grep -c 'NASty' webui/src/routes/+layout.svelte` 应随改造递减；截图脚本可复验。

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
