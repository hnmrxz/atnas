# 剩余品牌标识符迁移方案

> 作者：品牌迁移分析（子代理）｜ 汇总：协调者
> 代码基线 `a3e32054` 之后生成；本文是分析产物，**尚未执行任何迁移**。
> 关联 issue：**#12**（代码内品牌标识符迁移）、`atnas/REBRAND.md` B 节。
>
> **协调者复核**：本报告的下列更正经我逐条核对后已并入 `atnas/REBRAND.md` ——
> B5 的"需重算 cargoHash"是错的（本仓库用 `cargoLock.lockFile` + `importCargoLock`，
> 全仓无 `cargoHash`）；B7 当时并未真正完成（`share/[token]` 页与 Nix 层仍在用旧资源）；
> A3 的 ISO 名当时仍是 `nasty-*.iso`（由 `iso.nix` 的 `image.baseName` 决定）。
> 这三处均已在提交 `b68237df` 中修复。
> 报告里其余"未验证"标记保持原样——无实机、无 nix，S3–S8 确实无法验证。

---
# ATNAS 剩余品牌标识符迁移方案

> 对应：issue #12 / `atnas/REBRAND.md` §B（代码内品牌标识符）
> 基线：`39deedf0`（`2026-12-10 13:57:04 +0800`，`atnas(docs): record the R2 set-level guard and its remaining gap`）
> 性质：**只读分析**。本文未修改 `E:\atnas\atnas` 下任何文件。所有结论附 `file:line` 或实际执行过的命令。
> 证据口径：`已复核` = 我亲自读到该行；`未验证` = 本机无法执行（无 `nix`、无 NixOS 实机、无 bcachefs 硬件）。

---

## 0. 摘要

### 0.1 我找到的标识符分组

按"改名会炸多远"分五层，共 **26 组（正文 A–Z）**。其中 REBRAND.md §B 覆盖了 7 组（且 4 组描述失实，见 §2），另外 **19 组完全未收录**：

| 层 | 含义 | 组 |
|---|---|---|
| **L0** | 纯文案/元数据，改了不炸 | ①WebUI 文案与品牌串 ②上游外链 ③flake/模板 description ④占位符与示例值 ⑤断言与 unit description |
| **L1** | 只影响本人 UI 偏好 | ⑥localStorage/自定义事件 ⑦文档里的命令 |
| **L2** | 单机可重建，迁移成本≈0 | ⑧`nasty_session` 与 `nasty_share_grant_v2` cookie ⑨Caddy 内部 server/route `@id` ⑩瞬时 systemd unit |
| **L3** | 持久化状态 / 本机契约，必须别名或双写 | ⑪`services.nasty` 与 `nasty.linuxquota` ⑫`#nasty` 与 `nixosConfigurations.nasty` ⑬flake input 名 `nasty` ⑭常驻 systemd unit ⑮`/var/lib/nasty` 等运行时路径 ⑯nftables `table inet nasty` |
| **L4** | **对外或加密契约，改了会丢数据/断网** | ⑰NM profile id 前缀 ⑱iSCSI IQN / NVMe-oF NQN ⑲`systemd-creds` secret name ⑳Prometheus 指标前缀 ㉑webhook JSON 键 ㉒hostname `nasty`/`nasty.local` ㉓xattr `nasty-csi:*`、AD 组 `nasty-admins` ㉔crate/bin 名 |

（本表按"层"归纳，正文 §3/§4 用 A–Z 逐组展开，编号与本表一一对应：A=文案、B=外链、C=元数据、D=占位符、E=断言/description、F=localStorage、G/H=两个 cookie、I=Caddy id、J=瞬时 unit、K/L=两个选项命名空间、M=`#nasty`、N=flake input 名、O=常驻 unit、P=路径、Q=nft、R=NM、S=IQN/NQN、T=secret name、U=指标、V=webhook、W=hostname、X=xattr/AD 组、Y=crate/bin、Z=资产文件。）

### 0.2 推荐的第一步（安全、可立即做）

**S0：改公开分享页与帮助页的品牌串 + 删上游外链。** 理由：`webui/src/routes/share/[token]/+page.svelte` 是**唯一一个未登录、且由"别人"（分享接收者）看到的上游品牌残留页**——上游牙齿 logo + `Shared files - NASty` + `alt="NASty"` + `Powered by NASty` 四处全在（`:21,:23,:252,:257,:458`）。改它零迁移成本、零持久化状态。

### 0.3 最大的风险

**不是 `services.nasty`，也不是 `/var/lib/nasty`，而是 nftables `table inet nasty` 与 NetworkManager profile id 前缀 `nasty-`。** 两者都是"**默认拒绝**安全姿态下的单点"，且都带一个自指判别式：

- nft：`networking.nftables.ruleset` 载入的是 `policy drop` 基线（`nixos/modules/nasty.nix:52-74,2814`），且 `flushRuleset = false`（`:2813`）→ 新旧表会**并存**、都在 `hook input priority 0`，求值顺序无保证。只要 Nix 侧、引擎侧（`engine/nasty-system/src/firewall.rs:111,1249`）与维护模式脚本（`nixos/modules/nasty-maintenance.nix:103,107`）三者中有一个没同步，就存在"升级后 SSH/WebUI 全断、只剩物理控制台"的失败形态（**推断，未验证**，见 §4-Q）。
- NM：引擎判定"自己管哪些连接"靠**前缀**（`engine/nasty-system/src/network/nm/dbus.rs:177` `id.starts_with("nasty-")`），而 profile id 由 `:444` `format!("nasty-{}", link.name)` 生成。改了生成器没改判别式 → 引擎看不见自己刚建的 profile，每次 apply 都重复 Add；改了判别式没做迁移 → 旧的 `nasty-*` 全部落入 `to_delete`（`:532-542`），而删除发生在激活之前 → 网卡掉线。

---

## 1. 取证方法与口径

### 1.1 实际跑过的命令

```powershell
# 逐文件统计（排除 .git / node_modules / target / vendor / webui/build / webui/.svelte-kit）
Get-ChildItem -Recurse -File | Select-String -Pattern 'nasty|NASty|NASTY' -AllMatches
# 单标识符统计（PowerShell Select-String 默认忽略大小写，故凡区分大小写的结论都用 -CaseSensitive 重跑）
```

关键数字（均为**已执行**统计结果）：

| 维度 | 文件数 | 命中数 | 备注 |
|---|---|---|---|
| 全仓 `nasty\|NASty\|NASTY`（不含产物目录） | 269 | **5378** | 最大三个文件：`nixos/modules/nasty.nix` 468、`engine/nasty-system/src/update.rs` 453、`webui/src/routes/help/+page.svelte` 69 |
| `/var/lib/nasty` 路径字面量 | 86 | **363** | `nasty.nix` 52、`nasty-apps/src/lib.rs` 29、`update.rs` 9 |
| `nasty-*.service` 形态的 unit 名 | 16 | **106** | |
| `nasty_engine\|nasty_storage\|…`（crate 派生 log target） | 51 | **611** | |
| `services.nasty` | 26 | 65 | |
| `nixosConfigurations.nasty\|#nasty` | 19 | 40 | |
| `table inet nasty` | 6 | 31 | |
| `nasty_session` | 17 | 24 | |
| localStorage `nasty:*`（仅 `webui/src`） | 6 | 24 | |
| **`NASty`（区分大小写）** | 139 | **748** | `webui/src` 150/27 文件、`engine` 226/50 文件、`nixos` 135/21 文件；其余在 `docs/upstream/`（上游档案，CONTRIBUTING.md:66 规定只读） |

### 1.2 口径说明（三条容易踩的坑）

1. **`webui/build/` 与 `webui/.svelte-kit/` 不是源码**。`git ls-files webui/build` = **0**，`.gitignore:8-9` 已忽略（已执行）。它们里面含有大量 `nasty` 字面量（例如 `webui/build/_app/immutable/nodes/11.mKPDHW1Q.js`），但**不影响迁移设计**；只提醒一句：改完源码后必须重建，否则 `vite preview` 仍会吐旧字符串。
2. **`docs/upstream/` 是只读档案**（`CONTRIBUTING.md:66`：`docs/upstream/` → "**只读**"）。它占 `NASty` 字面量的相当比例（如 `CHANGELOG-NASty.md` 28 处），**不应**纳入改名范围。
3. **PowerShell `Select-String` 默认忽略大小写**。凡本文说"用户可见的 `NASty`"都是 `-CaseSensitive` 重跑后的数；不用大小写敏感的统计会把 `nasty_engine=info` 这类技术串一起算进去，从而高估品牌串数量。

---

## 2. 先更正 REBRAND.md 的七处失实 / 遗漏

> 这几条直接影响 issue #12 的排期判断，建议先修文档再排工。全部**已复核**。

### 2.1 ❌ B7「上游 `nasty.svg`/`nasty-white.svg` 不再被引用」——不成立

```
webui/src/routes/share/[token]/+page.svelte:21  import logoLight from '$lib/assets/nasty.svg';
webui/src/routes/share/[token]/+page.svelte:23  import logoDark  from '$lib/assets/nasty-white.svg';
nixos/iso.nix:25                                 ${../webui/src/lib/assets/nasty-white.svg}   # GRUB 主题 logo
nixos/modules/nasty.nix:161                      rsvg-convert -w 300 -h 300 ${../../webui/src/lib/assets/nasty-white.svg}
```

`webui/src/lib/assets/` 里 6 个文件全部存在（已列目录）：`atnas.svg`、`atnas-white.svg`（各 648 B）、`nasty.svg`（63964 B）、`nasty-white.svg`（64033 B）、`favicon.svg`（63964 B）。注意 `favicon.svg` 与 `nasty.svg` **字节数相同**——favicon 很可能就是上游牙齿图，需单独确认（**未验证**：未做二进制 diff）。

### 2.2 ❌ B8「未改的只剩侧栏一个 reddit 外链」——不成立

侧栏实际有 **4 个上游外链**，且分享页还有独立的一整套品牌串：

```
webui/src/routes/+layout.svelte:1186  <a href="https://github.com/nasty-project" …>
webui/src/routes/+layout.svelte:1476  <a href="https://nasty-project.eu" …>
webui/src/routes/+layout.svelte:1482  <a href="https://github.com/nasty-project" …>
webui/src/routes/+layout.svelte:1500  <a href="https://www.reddit.com/r/NAStyProject/" …>
webui/src/routes/+layout.svelte:1503  r/NAStyProject
webui/src/routes/share/[token]/+page.svelte:252  <title>Shared files - NASty</title>
webui/src/routes/share/[token]/+page.svelte:257  <img … alt="NASty" …>
webui/src/routes/share/[token]/+page.svelte:458  <p …>Powered by NASty</p>
```

`+layout.svelte:1186` 与 `:1476` 是**两处**指向上游站点的链接——`nasty-project.eu` 与 `github.com/nasty-project` 都还活着。

### 2.3 ❌ B5「crate 改名需要重算 `cargoHash`/`npmDepsHash`」——**这条技术前提是错的**

已复核：本仓库的引擎构建**根本没有 `cargoHash`**。

```
flake.nix:113            cargoLock.lockFile = ./engine/Cargo.lock;        # importCargoLock 路径，无需 output hash
flake.nix:164            npmDepsHash = "sha256-GrTo6h+aP8y6Fqc8oaaaxIYVvDkKmvuu0GzXw2YtB7c=";   # 只与 webui/package-lock.json 有关
```

全仓 grep `cargoHash|vendorHash` 的结果只有**注释**（`nixos/modules/nasty.nix:895-898` 解释为什么要用 `cargoLock.lockFile` 替代 `cargoHash`），没有任何一处实际需要维护的 `cargoHash`。因此：

- **改 crate 名不会要求重算任何 Nix hash**；`npmDepsHash` 与 crate 名无关。
- `cargoLock.lockFile` 模式下 workspace 成员是 path 依赖，`Cargo.lock` 里没有它们的校验和，改名字只是触发重新编译。
- 结论：B5 的**建议（不改 crate 名）依然正确，但理由必须换**——真正理由是下面第 6 节列的三条，与 hash 无关。

### 2.4 ❌ A3「ISO 产物名 `atnas-*.iso` ✅」— 与代码不符

```
.github/workflows/build-iso.yml:69   DEST="nasty-${VERSION}-${{ matrix.arch }}.iso"
.github/workflows/build-iso.yml:90   --title "NASty $TAG"
nixos/iso.nix:99                     image.baseName = lib.mkForce "nasty";
nixos/iso.nix:100                    isoImage.volumeID = "NASTY_INSTALLER";
INSTALL.md:16                        sudo dd if=nasty-*.iso of=/dev/sdX …
```

代码与 `INSTALL.md` 一致（都是 `nasty-*.iso`），只有 `REBRAND.md` A3 声称已改为 `atnas-*`。**这是文档超前于代码，而不是代码残留**——但既然 A3 打了 ✅，就会让后续读者以为 ISO 名已改。

### 2.5 ⚠️ B4「cookie 改名会让在线会话立即失效（可接受）」——代价其实是 **0**，不是"可接受"

```
engine/nasty-engine/src/auth.rs:245   #[serde(skip)]
engine/nasty-engine/src/auth.rs:246   sessions: Vec<Session>,
```

`RISK-REGISTER.md` R3 的修复让**交互会话完全不落盘**。任何一次升级都会重启 `nasty-engine`（`nixos/modules/nasty.nix:1866` 的 unit 被 `nixos-rebuild switch` 重启），而重启即清空 `sessions` → 所有人必然重新登录。因此 cookie 改名**不额外制造任何一次登出**。这把 B4 从"低影响但需公告"降级为"纯粹顺手做"。

### 2.6 ⚠️ B3 的路径清单不完整

B3 只列了 `/var/lib/nasty/*`、`/etc/nasty-version`、`/run/nasty-wrapper-update-in-progress`。实际还有（全部已复核）：

| 遗漏的路径 | 证据 |
|---|---|
| `/etc/nasty/` 整个目录（tls.crt/key、ovmf、tmux.conf、terminal-rc、4 张 cheatsheet、update-health） | `nasty.nix:445,446,474,553,562,585-588`；`engine/nasty-engine/src/{terminal.rs:136,450,453}`, `engine/nasty-apps/src/caddy.rs:1045` |
| `/etc/nasty-system-flake`（generation 自带 wrapper 快照，开机用来"恢复" `/etc/nixos`） | `nasty.nix:467,505,509,514`；`nixos/iso.nix:93` |
| `/run/lock/nasty-update.lock`（`nasty-cleanup`、`nasty-rebuild`、`nasty-sync` 抢的同一把锁） | `nasty.nix:916,1049`；`nixos/scripts/update-roots.py:75` |
| `/run/nasty/`（VM QMP socket、external 挂载点） | `engine/nasty-vm/src/lib.rs:15`、`engine/nasty-storage/src/external.rs:16`、`engine/nasty-engine/src/router/mod.rs:1321` |
| `/run/nasty-shells`（WebUI 终端 tmux socket 目录） | `engine/nasty-engine/src/terminal.rs:375` |
| `StateDirectory/RuntimeDirectory`（systemd 创建，改名后**不会自动搬迁**） | `nasty.nix:1806`(`nasty`)、`1967-1968`(`nasty`/`nasty-docker-config`)、`2408`(`nasty/rest-server`)、`2800`(`nasty/tailscale`)、`2828`(`nasty-dhcp-relay`) |

### 2.7 additional：B1 遗漏了「flake input 名 `nasty`」与「顶层选项 `nasty.linuxquota`」

B1 列了 `services.nasty` 与 `#nasty`，但没列：

- **`nasty` 这个 flake input 名字**（`nixos/system-flake/flake.nix.template:30` `nasty.url = …`），它是**跨版本协议**：`engine/nasty-system/src/update.rs:1191-1192` 用 `String::from("nasty")` 作为 rewrite 的键，`:56` `VERSION_INPUT_NAMES` 含 `"nasty"`，`:1216/:1528/:1547` 跑 `nix flake update nasty`。详见 §4-G。
- **`nasty.linuxquota` 顶层选项命名空间**（`nixos/modules/linuxquota.nix:55`），它不在 `services.nasty` 树里，单独的 alias 也要做。
- **`#nasty` 不是只在 `flake.nix`**：`engine/nasty-system/src/guest_tools.rs:211`、`nixos/iso.nix:474`、`nixos/installer.sh:361`、`nasty.nix:764,765,1054`、`webui/src/routes/settings/+page.svelte:1003` 都有。

---

## 3. 标识符全量清单（按爆炸半径）

### 3.1 总览表

| 组 | 标识符 | 主要位置 | 命中数 | 层 | 建议 |
|---|---|---|---|---|---|
| **A** | 用户可见英文 `NASty` 字符串 | `webui/src` 150 处 / `engine` 226 处 / `nixos` 135 处（= **511** 处源内）；全仓 748 处的差额在 `docs/upstream/`（只读档案，不计） | 511 | L0 | **立即改**（分两批：分享页/帮助页先，日志与报错后） |
| **B** | 上游外链 | `+layout.svelte:1186,1476,1482,1500,1503` | 5 | L0 | **立即改**（删或指向 ATNAS） |
| **C** | flake / 包 / 模板 description 与元数据 | `flake.nix:2,155`、`flake.nix.template:2`、`iso.nix:99,100,108,109`、`appliance-base.nix:119,120` | 6 | L0 | 改；`distroId` 建议保留（见 §6） |
| **D** | 占位符/示例值/帮助命令串 | `settings/+page.svelte:891,1840,1874`、`tls/+page.svelte:328`、`nasty.nix:764,765`、`iso.nix:491` | 8 | L0 | 改；但含 `#nasty` 的两处要等 **M 组** |
| **E** | 断言 message 与 unit `description` | `nasty.nix:373,377,423,532,1773,1858`、`appliance-base.nix:47,73`、`nasty-maintenance.nix:75,92,117` | 10 | L0 | 改；**注意 `systemctl status` 会立刻变化**，无功能影响 |
| **F** | localStorage / sessionStorage / 自定义事件 | `app.html:9`、`theme.svelte.ts:1`、`uiPrefs.svelte.ts:4-6`、`dashboard.svelte.ts:1-7`、`+layout.svelte:126,202,221,259,297,937,974`、`files/+page.svelte:353`、`update/+page.svelte:70`、`recoveryBackup.ts:16`、`release-update.ts:5`、`rpc.ts:377-378` | 24 | L1 | 双读一周期后清 |
| **G** | `nasty_session` cookie | `main.rs:2138`（唯一常量）+ `:4624-4631` 写入 + `:2164-2171` 解析；OpenAPI/文档 6 处 | 24 | L2 | **双读、立刻做**（代价 0，见 §2.5） |
| **H** | `nasty_share_grant_v2` cookie | `main.rs:4220,4237,4242,4250` | 5 | L2 | 同上（**REBRAND 完全未收录**） |
| **I** | Caddy admin 配置里的 server / route `@id` | `engine/nasty-system/src/webui.rs:157,165,472,488` | 4 | L2 | 单引擎自洽即可，低风险 |
| **J** | 瞬时 systemd unit 名 | `nasty-update`(update.rs:25)、`nasty-job-*`(nasty.nix:989)、`nasty-manual-rebuild`(:1025)、`nasty-sync-rebuild`(:1137)、`nasty-secureboot-rebuild`(secure_boot_enrollment.rs:58)、`nasty-guest-tools-rebuild`(guest_tools.rs:29)、`nasty-webui-redirect`(webui.rs:165)、`nasty-bulk-worker`(priority.rs:84)、`nasty-shell-*`/`nasty-terminal`(terminal.rs:120,588) | ~20 | L2 | 与 O 组同批；瞬时 unit 无迁移成本 |
| **K** | `services.nasty`（≈15 个叶子选项） | `modules/nasty.nix:217-329`；引用方 26 文件（含 `appliance-base.nix:82`、`cloud.nix:44`、3 个 nixos test） | 65 | L3 | `mkRenamedOptionModule` **逐叶子**别名 |
| **L** | `nasty.linuxquota`（顶层命名空间） | `modules/linuxquota.nix:55`；被 `nasty.nix:1882` 当包引用 | 2 | L3 | 单独一条 alias |
| **M** | `#nasty` / `nixosConfigurations.nasty` | `flake.nix:335,347,374,392,413,427,474-482`；wrapper `flake.nix.template:206,208,209`；`guest_tools.rs:211`；`iso.nix:474,491`；`installer.sh:361`；`nasty.nix:764,765,1054` | 40 | L3 | wrapper 内**双名并存**一周期 |
| **N** | flake input 名 `nasty` | `flake.nix.template:30,31,78,85,132-136`；`update.rs:56,641,1191-1192,1528,1551,1732`；`nasty.nix:1055,1198,1203,1259,1269,1270`；`update/+page.svelte:155,238,803,825` | ~25 | L3 | **最后做**，需两个版本接力 |
| **O** | 常驻 systemd unit 名 | `nasty-engine`, `nasty-metrics`, `nasty-tailscale`, `nasty-watchdog`, `nasty-rest-server`, `nasty-dhcp-relay`, `nasty-apply-timezone`, `nasty-apply-hostname`, `nasty-tty-banner`, `nasty-maintenance{-state,-access,-web,-http,-caddy}`, `recover-generation-flake`(alias `nasty-restore-system-flake`) | 106 | L3 | `aliases = [...]` + 全引用同步 |
| **P** | 运行时路径 | `/var/lib/nasty` 363 处；`/etc/nasty-version`；`/etc/nasty/`；`/etc/nasty-system-flake`；`/run/lock/nasty-update.lock`；`/run/nasty*` | ~390 | L3 | `ExecStartPre` 一次性迁移 + 软链 |
| **Q** | nftables `table inet nasty` | `nasty.nix:52-74,2814`；`nasty-maintenance.nix:103,107`；`firewall.rs:111,1249,1266,1278,1725`；`appliance-smoke.nix:654,724,729,744,754,886` | 31 | L3（后果 L4） | **单独一次事务**，含回滚快照 |
| **R** | NM profile id 前缀 `nasty-` | `nm.rs:444`（生成）；`nm/dbus.rs:177`（前缀判别）、`:659`（`trim_start_matches` 反解）；`nm.rs` 内 15 处按 `p.id == "nasty-*"` 查找的测试断言 | 20+ | **L4** | 建议**不改**（见 §6.4） |
| **S** | iSCSI IQN / NVMe-oF NQN | `iscsi.rs:12,13,244`；`nvmeof.rs:12,13`；`/var/lib/nasty/iscsi-base-iqn`、`nvmeof-base-nqn` | 8 | **L4** | **不改**（见 §6.5） |
| **T** | `systemd-creds` secret name（AEAD AAD） | `secrets.rs:34-39,128-130`；`iscsi.rs:245` `nasty.iscsi.*`；backup 的 `nasty.backup.*` | 数十 | **L4** | **绝对不改**（见 §6.6） |
| **U** | Prometheus 指标前缀 `nasty_` | `prometheus.rs`（52 处字面量 / 30 个不同指标名 + `:386` 一处 `format!` 动态名）；`settings/+page.svelte:259-273` 前端按前缀分组 | 57 | **L4** | 双发一周期或**不改** |
| **V** | webhook JSON 键 `nasty_version`/`nasty_hostname` | `notifications.rs:765,766`（+测试 1151,1152） | 4 | **L4** | 加新键、旧键保留 |
| **W** | hostname `nasty` / `nasty.local` | `appliance-base.nix:40`；`settings.rs:1912,1944`；`flake.nix.template:206` | 4 | **L4** | **不改默认值**（见 §6.7） |
| **X** | xattr `nasty-csi:*`、AD 组 `nasty-admins`、storageClass `nasty-csi`、CA 文件名 | `vm.rs:37`；`vm-disk-safety.ts:9,10`；`users/+page.svelte:191,741`；`services/+page.svelte:311` | 8 | **L4** | **不改** |
| **Y** | crate 名 / 二进制名 | `engine/Cargo.toml:4-13`；10 个 `*/Cargo.toml:2`；`flake.nix:107,161` | 22 | 内部 | **不改**（理由已更正，见 §6.1） |
| **Z** | 资产文件名 | `nasty.svg`、`nasty-white.svg`、`nasty.png`(plymouth)、`nasty-grub-theme`、`NASTY_INSTALLER`(volumeID) | 8 | L0/L2 | 改（分享页先，引导层后） |

> 行数已按 §2.1–2.7 的更正重新分组；REBRAND.md 的 B1–B9 与本表的映射：B1→K+M+N、B2→O+J、B3→P、B4→F+G、B5→Y、B6→Q、B7→Z、B8→A+B、B9→C。

---

## 4. 每组：既有安装会坏什么 / 迁移机制 / 顺序约束

### A. 用户可见 `NASty` 字符串（L0）

**坏了什么**：什么都不坏。纯展示层。

**但是**有两类必须区分，否则会改出功能故障：

1. **纯 prose**：`help/+page.svelte` 61 处、`settings/+page.svelte:1001,1108,1304,1512`、`apps/+page.svelte:641`、`backups/+page.svelte:624`、`portal/+page.svelte:233`、`tls/+page.svelte`、`release-update.ts:100,103,110,111,118,124`。直接换 `ATNAS`。
2. **串里嵌着技术标识符**：不能整串替换。
   - `nasty.nix:755-784` 的 cheatsheet 里 `nasty-top` / `nasty-cleanup` / `nasty-rebuild` / `nasty-run` / `nasty-report` / `systemctl status nasty-engine` / `journalctl -u nasty-engine` —— 这些是**真实存在的二进制/unit 名**（`nasty.nix:892,906,967,1012`、`1772,1857`）。只改标题（"NASty System Commands"→"ATNAS ..."）不改命令，或等 O 组一起改。
   - `settings/+page.svelte:181-183,1059` 的 `nasty_engine=info,…` 是 **crate 派生的 RUST_LOG target**，必须等 Y 组（不改）→ 这些串**不动**。
   - `update/+page.svelte:155,238,803,825` 的 `'nasty'` 是 flake **input 名**，属 N 组。
   - `engine/**` 里 226 处 `NASty` 大多是 `tracing` 日志与错误消息（例：`update.rs:1763 "NASty system rollback"`、`auth.rs:45`、`appliance-smoke.nix` 断言的字符串）。改日志文案安全；改**测试断言依赖的字符串**要同步改测试，否则 CI 红。

**迁移机制**：无。**顺序约束**：无，可以第一个做。

### B. 上游外链（L0）

**机制**：删除或指向 ATNAS。**唯一考量**：`+layout.svelte:1500/1503` 的 `r/NAStyProject` 是**上游社区**，删掉会让用户失去求助入口；建议换成项目自己的 issues 链接而不是直接删。零风险。

### C. description / 元数据（L0）

- `flake.nix:2` `description = "NASty - NAS System built on NixOS and bcachefs"`、`:155` `meta.description = "NASty NAS engine"`、`flake.nix.template:2`。纯元数据。
- `nixos/modules/nasty.nix:218` `mkEnableOption "NASty NAS management system"` —— 会出现在 `nixos-option`/手册。
- `appliance-base.nix:119` `system.nixos.distroName = "NASty"` → `nixos-version` 输出与引导菜单标签；`:120` `distroId = "nasty"` → `/etc/os-release` 的 `ID=`。
  - `distroName` 改：安全。
  - **`distroId` 建议保留**（`ID=nasty` 是机器可读标识，改动会让按 ID 分流的第三方脚本失配，而用户看不到它）。若一定要改，按"新 ID + 保留 `ID_LIKE`"处理。
- `iso.nix:99` `image.baseName`、`:100` `volumeID = "NASTY_INSTALLER"` —— 只影响新产出的 ISO，不影响已安装机器。**但**与 `REBRAND.md` A3 的 ✅ 冲突，改之前先统一文档（`INSTALL.md:16` 也要一起改）。

### D. 占位符与示例值（L0）

`settings/+page.svelte:891` (`placeholder="nasty"`)、`:1840` (`nasty@example.com`)、`:1874` (`my-nasty-alerts`)、`tls/+page.svelte:328` (`nasty.example.com`)。纯提示文本。零风险。

### E. 断言与 unit description（L0）

`nasty.nix:373,377` 的断言 message、`:423 "Apply NASty saved timezone"`、`:532`、`:1773 "NASty Metrics Collector"`、`:1858 "NASty Engine"`、`appliance-base.nix:47 "NASty TTY login banner"`、`:73` 的 TTY banner（`NASty -- Storage with attitude`，**控制台登录就能看到**）、`nasty-maintenance.nix:75,92,117`。

**注意**：`systemctl status` 输出的 `Description=` 会变。若有运维脚本 grep `Description`（可能但不推荐），才会受影响——本仓内未发现这种依赖（已 grep）。零风险。

### F. localStorage / sessionStorage / 自定义事件（L1）

**坏了什么**：用户偏好回默认（侧栏折叠、菜单样式、主题、dismiss 状态、dashboard 布局）。**唯一有技术难点的是主题**：

```
webui/src/app.html:9      var stored = localStorage.getItem('nasty-theme');   ← 首屏前内联脚本，必须无闪烁
webui/src/lib/theme.svelte.ts:1   const STORAGE_KEY = 'nasty-theme';
```

**迁移机制**：内联脚本必须**双读**（新键 → 旧键回退），且 `theme.svelte.ts` 一个周期内**双写**。只改 `theme.svelte.ts` 不改 `app.html` 会导致老用户每次首屏闪一下白/黑。

完整键清单（已复核，`dashboard.svelte.ts:1-7` 的 v1–v7 说明作者本来就有版本化习惯，可以顺着加新前缀）：

```
nasty-theme                                              app.html:9, theme.svelte.ts:1
nasty-debug                                              rpc.ts:377,378; +layout.svelte:86,93
nasty:boot_errors_dismissed                              +layout.svelte:126
nasty:ssh_password_auth_dismissed                        +layout.svelte:202
nasty:system_recovery_backup_dismissed:v1                +layout.svelte:221
nasty:sidebar_collapsed                                  +layout.svelte:259
nasty:bcachefs-chip-switch                               +layout.svelte:297
nasty:nav_mode                                           +layout.svelte:937
nasty:sidebar_groups                                     +layout.svelte:974
nasty:sidebar_logo_hidden                                uiPrefs.svelte.ts:4
nasty:menu_style                                         uiPrefs.svelte.ts:5
nasty:icon_nav_group                                     uiPrefs.svelte.ts:6
nasty:dashboard:v1 … v7                                  dashboard.svelte.ts:1-7
nasty.files.dismissedCopyJobs                            files/+page.svelte:353
nasty.version-page.action   (sessionStorage)             update/+page.svelte:70
nasty:recovery-backup-changed  (CustomEvent 名)          recoveryBackup.ts:16
nasty:release-update-changed   (CustomEvent 名)          release-update.ts:5
```

**测试会挡路**：`uiPrefs.svelte.test.ts:26,30,34,47,51`、`theme.svelte.test.ts:8,35,37,43` 断言旧键名，必须同步改，否则 `npx vitest run` 红。

### G / H. 两个 cookie（L2）

```
engine/nasty-engine/src/main.rs:2138   const SESSION_COOKIE: &str = "nasty_session";
engine/nasty-engine/src/main.rs:4220   const SHARE_GRANT_COOKIE: &str = "nasty_share_grant_v2";
```

`SESSION_COOKIE` 只有 1 个定义点 + 8 个使用点（`:2149,2164,2171,4099,4170,4626,4631,4780`），`parse_session_cookie` 是**精确名比较**（`:2171`），双读只需一行。

**坏了什么**：一次登出——而这次登出**本来就会发生**（§2.5）。`nasty_share_grant_v2` 的 TTL 只有 3600 s（`:4242`），改名代价是"分享链接的解锁需重新输入密码"，更小。

**机制**：`parse_session_cookie` 接受两个名字；`build_session_cookie` 只写新名（无需双写，因为旧 cookie 的服务端会话已经不存在）。`openapi.rs:45,55`、`markdown.rs:25,33`、`swagger_ui.rs:28`、`rest_gateway.rs:7` 里的 `nasty_session` 是**文档字符串**，一起改。

**顺序约束**：无。**这是性价比第二高的一组**（第一是 A/B）。

### I. Caddy admin 配置里的 id（L2）

```
engine/nasty-system/src/webui.rs:157   if servers.contains_key("nasty_webui_redirect")
engine/nasty-system/src/webui.rs:165   servers.insert("nasty_webui_redirect", …"@id":"nasty-webui-redirect"…)
```

引擎启动时**推**给 Caddy admin API 的自有配置片段。Caddy 不持久化 admin 配置（重启即丢），引擎每次启动重推。**机制**：单次改名即可；注意 `:472,488` 的测试断言与 `:157` 的存在性判断必须同一 PR 改完，否则会出现"旧 key 存在时不重推"的残留。

### J. 瞬时 unit 名（L2）

`nasty-update`(`update.rs:25`，被 `:1208,1492,1647,1753,1937` `systemctl reset-failed`)、`nasty-job-*`(`nasty.nix:989`)、`nasty-manual-rebuild`(`:1025`)、`nasty-sync-rebuild`(`:1137`)、`nasty-secureboot-rebuild`、`nasty-guest-tools-rebuild`、`nasty-webui-redirect`、`nasty-bulk-worker`、`nasty-shell-*`/`nasty-terminal`。

**坏了什么**：升级过程中正在跑的瞬时任务（一次更新的进度、一次手工 rebuild）会失联。**约束**：`nasty-update` 是**跨版本**的——旧引擎 `systemctl stop nasty-update` 停的是旧名字，新引擎用新名字；两者不冲突（瞬时 unit 已 `--collect`）。所以**只需保证同一引擎内部自洽**。

### K / L. NixOS 选项（L3）

**坏了什么**：

- `services.nasty` 出现在用户 `configuration.nix` / `custom.nix` / wrapper 里（`appliance-base.nix:82`、`cloud.nix:44`、3 个 nixos 测试 `appliance-smoke.nix:551`、`ad-dc.nix:273,319`、`dhcp-relay.nix:81`）。改名会让这些**求值失败**（NixOS 对未知选项是硬错）。
- 注意 `services.nasty` **不是一个选项，是 ≈15 个叶子**（`nasty.nix:217-329`：`enable`、`engine.package/port/logLevel`、`webui.package/port/httpPort`、`tls.selfSigned/certFile/keyFile`、`storage.mountBase`、`nfs.enable`、`smb.enable`、`iscsi.enable`、`nvmeof.enable`、`nut.enable`、`watchdog.enable`、`tailscale.enable/package`、`secureBoot.enable`）。**只对父路径写一条 `mkRenamedOptionModule` 不够**——必须逐叶子映射，否则 `services.nasty.enable = true` 仍然报"unknown option"。

**机制**（唯一可行形状）：

```nix
# nixos/modules/nasty.nix —— 选项树只写一次，挂在 services.atnas 下
options.services.atnas = { …原样搬过来… };

# imports 里追加（注意：不要对父节点 ["services" "nasty"] 本身做 rename ——
# services.nasty 下面没有自己的值，它只是叶子的容器）
imports = existingImports ++ (map (leaf:
  lib.mkRenamedOptionModule
    ([ "services" "nasty" ] ++ leaf)
    ([ "services" "atnas" ] ++ leaf)
) [
  [ "enable" ]
  [ "engine" "package" ] [ "engine" "port" ] [ "engine" "logLevel" ]
  [ "webui" "package" ] [ "webui" "port" ] [ "webui" "httpPort" ]
  [ "tls" "selfSigned" ] [ "tls" "certFile" ] [ "tls" "keyFile" ]
  [ "storage" "mountBase" ]
  [ "nfs" "enable" ] [ "smb" "enable" ] [ "iscsi" "enable" ]
  [ "nvmeof" "enable" ] [ "nut" "enable" ] [ "watchdog" "enable" ]
  [ "tailscale" "enable" ] [ "tailscale" "package" ] [ "secureBoot" "enable" ]
]);
```

`cfg = config.services.nasty` → `cfg = config.services.atnas`（`nasty.nix:4`），`options.nasty.linuxquota` 同理 alias 到 `services.atnas.linuxquota`（**保留旧路径可读**，因为 `nasty.nix:1882` 用 `config.nasty.linuxquota` 当包引用——这一处要在同一 PR 内改成新路径）。

⚠ **未验证**：`lib.mkRenamedOptionModule` 在本仓 pin 的 nixpkgs（`nixos-26.05`，`flake.nix:5`）里存在且行为符合预期 —— **本机无 `nix`，无法 `nix-instantiate` 验证**。仓内目前**没有**任何 `mkRenamedOptionModule`/`mkAliasOptionModule` 用法（已 grep，唯一命中的是 `nasty.nix:487` 的 `aliases =`，那是 systemd 的，不是选项的）。因此这条迁移的第一步必须是"在一个可以跑 `nix` 的环境里验证 rename 模块会发出 warning 而不是 error"。

**顺序约束**：必须**先加 `services.atnas` + 别名，再改内部引用**，且 wrapper 模板与 `appliance-base.nix`、`cloud.nix` 一起走一个 PR。

### M. `#nasty` / `nixosConfigurations.nasty`（L3）

分两处独立的"nasty"：

**(1) 仓库自己的 flake**（`flake.nix:335,347,374,392,413,427,474-482`）：`nixosConfigurations.nasty`、`-rootfs`、`-iso`、`-iso-sd`、`-vm`、`-cloud`、`nasty-aarch64` 等，还有 `packages.nasty-rootfs`、`nasty-cloud-image`、`nixosModules.nasty`。这些只被 CI（`build-iso.yml:19,22` `nix_config: nasty-iso`）和文档引用。**损坏面**：CI workflow、`UPDATE.md`、`nixos/TESTING.md:93`。**改法**：同时保留新旧两个 attr（`nasty = …; atnas = …;`）成本极低。

**(2) 已装机器的 wrapper flake**（`flake.nix.template:206` `else "nasty"`；`:208` `{ nasty = sys; }`；`:209` hostname 别名）：这才是 `nixos-rebuild switch --flake /etc/nixos#nasty` 解析的目标。

**机制（关键：wrapper 由"远端模板"渲染，不是由运行中的引擎渲染）**：

```
engine/nasty-system/src/update.rs:1186  let next_flake = if should_rebootstrap_wrapper_flake(&current_flake, &template)? {
engine/nasty-system/src/update.rs:1187      render_system_flake_template(&template, &release_status.latest_tag, &local_system)?
engine/nasty-system/src/update.rs:2761-2787 check_wrapper_template_drift(...)   ← 从 GitHub 取模板，比对 wrapperFlakeVersion
```

即：模板改动会通过 `system.update.check` 的 drift 检测，在**下一次升级**时把新模板渲染进已装机的 `/etc/nixos/flake.nix`。所以**可以只改模板、不等引擎**：

```nix
# flake.nix.template:208 改成
{ nasty = sys; atnas = sys; }   # 双名并存一个周期
```

同时 `:206` 的 `else "nasty"` 与 `:209` 的 `hostName != "nasty"` 要按同一条思路处理（hostname 别名是"每个机器一个额外名字"，`nasty` 只是兜底）。

**(3) 引擎里硬编码的 `#nasty`**：只有一处 `guest_tools.rs:211`。改法：改成用 `system.activationScripts` 里已有的、按 hostname 解析的方式，或双 `||` 兜底：

```bash
nixos-rebuild switch --flake /etc/nixos#atnas || nixos-rebuild switch --flake /etc/nixos#nasty
```

**顺序约束**：**模板双名必须先于**文档/UI 里 `#nasty` → `#atnas` 的切换，否则用户照新文档敲会失败。

### N. flake input 名 `nasty`（L3，最难）

这是**跨版本协议**，不是本地名字：

```
flake.nix.template:30    nasty.url = "github:hnmrxz/atnas/@NASTY_VERSION@";
flake.nix.template:31    nixpkgs.follows = "nasty/nixpkgs";
flake.nix.template:78    nasty.inputs.bcachefs-tools.follows = "bcachefs-tools";
flake.nix.template:85    nasty.inputs.tailscale-nixpkgs.follows = "tailscale-nixpkgs";
flake.nix.template:132-136  "${nasty}/nixos/modules/nasty.nix" 等 4 条导入
flake.nix.template:108-109  (builtins.readFile "${nasty}/engine/Cargo.toml")
```

引擎侧：

```
update.rs:56      VERSION_INPUT_NAMES = ["bcachefs-tools", "tailscale-nixpkgs", "nasty"]
update.rs:641     jq -r '.nodes["nasty"].locked.rev // empty' "$STAGE/flake.lock"
update.rs:1191-2  replacements = HashMap::from([(String::from("nasty"), release_status.latest_url.clone()), …])
update.rs:1216    "nix flake update nasty"
update.rs:1528    nix flake lock --override-input nasty "{}"
update.rs:1551/1732  NASTY_REV=$(jq -r '.nodes["nasty"].locked.rev …')
update.rs:3273    read_flake_input_urls 要求 nasty.url 必须存在
nasty.nix:1055,1198,1203,1259,1269,1270   jq .nodes.nasty / grep '^\s*nasty\.url' / sed 改写
webui/src/routes/update/+page.svelte:155,238,803,825   按 input 名 'nasty' 渲染行
```

**坏了什么**：`rewrite_flake_input_urls` 找不到 `nasty` 这个键 → `system.update.apply` 失败（`:1191` 的 map 是硬编码的，不是按模板动态发现）。更糟的是**已装机器的引擎是旧版本**——旧引擎只认 `"nasty"`。如果把模板改成 `atnas.url`，那台机器上的旧引擎就无法更新自己（自锁）。

**机制（必须两步接力）**：

1. **第一步（引擎）**：让引擎**同时接受两个名字**——`VERSION_INPUT_NAMES` 增加 `"atnas"`；`rewrite` 的 map 里按"模板里实际存在的键"构造（先 `parse_flake_input_urls`，再按 `nasty`→`atnas` 的顺序取第一个存在的）；所有 jq/sed 处改成"取 `(.nodes.nasty // .nodes.atnas)`"。
2. **第二步（模板）**：引擎版本铺开**两个发布周期**后，模板改成 `atnas.url` + `atnas.inputs.*`，并**保留** `nasty` 一个周期做 follows 兼容（`nixpkgs.follows = "atnas/nixpkgs"` 与旧 `nasty/nixpkgs` 不能同时存在）。
3. 第三步：第三个周期删旧名。

**顺序约束**：`N 必须先于 M 的收尾`，也**必须晚于** K/O；`update/+page.svelte:155,238,803` 与 `settings/+page.svelte:1003`、`UPDATE.md:50,77,93` 必须与模板同步。

⚠ **本轮无法验证**：这条需要在真实两版本间做升级接力演练。本环境无 nix、无实机（§8）。

### O. 常驻 systemd unit 名（L3）

**完整名单（已复核）**：

| unit | 定义处 | 谁引用它 |
|---|---|---|
| `nasty-engine` | `nasty.nix:1857` | `:425,485,534,1866,1868,2868`；`nasty-maintenance.nix:27,51`；`update.rs:449,453`（失败诊断）；`webui/src/routes/logs/+page.svelte:10,153`；`backups/+page.svelte:847`；cheatsheet `nasty.nix:781-784`；`auth.ts:45` |
| `nasty-metrics` | `:1772` | `:1866,1869`；`nasty-system/src/lib.rs:387`；`settings/+page.svelte:1967,1988` |
| `nasty-tailscale` | `:2784` | `tailscale.rs:9`（`SYSTEMD_UNIT`）；`nasty-maintenance.nix:108`；`update.rs:449,456` |
| `nasty-watchdog` | `:2295` | `watchdog.rs:12`；`protocol.rs:112,626,800` |
| `nasty-rest-server` | `:2344` | `protocol.rs:113,627`；`rest_server.rs:48` |
| `nasty-dhcp-relay` | `:2817` | `dhcp_relay.rs:11` |
| `nasty-apply-timezone` / `-hostname` | `:422,531` | 仅模块内 |
| `nasty-tty-banner` | `appliance-base.nix:46` | 无外部引用 |
| `nasty-maintenance-state/-access/-web/-http/-caddy` | `nasty-maintenance.nix:74,91,116,148,179` | `:66,67,94,95,119,120,182,183` |
| `recover-generation-flake`（alias `nasty-restore-system-flake`） | `nasty.nix:482,487` | `:524,526`；`update.rs:714,4931` |

**坏了什么**：

- `before/after/wants/requires/partOf` 里引用了旧名 → 排序失效、**防火墙打开与引擎启动的先后关系被打乱**（这是安全相关的：`:1866-1869` 的 `partOf = [ "nftables.service" ]` 与 `wants`）。
- 引擎用 `systemctl restart <name>`（`tailscale.rs:9`、`rest_server.rs:48`、`watchdog.rs:12`、`protocol.rs:112-113`、`dhcp_relay.rs:11`）→ 旧名 unit 无法重启，报 "Unit not found"，功能静默失效。
- WebUI 按 unit 名过滤日志（`logs/+page.svelte:10,153`）→ 日志页空白。
- **升级事务的失败诊断**按名 `systemctl status nasty-engine.service …`（`update.rs:449,453,456`）→ 关键排障信息丢失（不致命但很糟）。

**机制**：NixOS 支持 `systemd.services.<x>.aliases`，**本仓已有先例**：`nasty.nix:487` `aliases = [ "nasty-restore-system-flake.service" ]`。因此：

```nix
systemd.services.atnas-engine = {
  aliases = [ "nasty-engine.service" ];    # 旧名继续可 systemctl / 可被 before= 引用
  …
};
```

`Alias=` 在 systemd 里是同一 unit 的符号链接，`systemctl restart nasty-engine` 与 `journalctl -u nasty-engine` 都仍工作；`before=`/`after=` 引用旧名也能解析。**但**引擎内部硬编码的字符串（`tailscale.rs:9` 等）必须与 unit 名**同一 PR** 改，否则 alias 让旧名仍然存在 → 引擎重启错对象（可能重启自己）。

**顺序约束**：**必须晚于 K（选项）与 P（路径）**，因为 unit 的 `ExecStart` 里含 `/var/lib/...` 与 `${cfg.engine.package}`。三者同时改会把故障域混在一起，无法二分定位。

**顺带发现的独立小项（与 unit 无关，别混为一谈）**：`update.rs:2893,3062,3085` 的 `"nasty-engine"` 是**出站 HTTP `User-Agent`**（打给 GitHub API），不是 unit 名；`terminal.rs:120` 的 `"nasty-terminal"` 是 `bash -c` 的 `$0`（`ps` 里能看到）。这两处都属"改了不影响任何人"，应归入 §7 的廉价清单而不是 S5。

⚠ **本机不可验证**：`systemctl` 的 alias 行为、`nixos-rebuild switch` 后的 unit 迁移、重启风暴，都需要 NixOS VM。仓里有 `nixos/tests/appliance-smoke.nix` 可扩展断言，但**本机无 nix**。

### P. 运行时路径（L3）

**分三类，代价差一个数量级**：

| 类 | 路径 | 改名后果 | 机制 |
|---|---|---|---|
| **P1 权威状态**（丢了就是丢数据） | `/var/lib/nasty/{auth.json,audit.log,settings.json,networking*.json,apps/,backups.json,vms/,keys/,metrics.db,…}`（363 处，86 个文件） | 升级后"看起来是全新机器"：登录凭据没了（`auth.rs:10-12`）、审计日志没了、所有 app/VM/NFS/iSCSI 配置都没了 | `ExecStartPre` 一次性 `mv` + 失败即回滚（见下） |
| **P2 版本与事务标记** | `/etc/nasty-version`（`nasty.nix:442`，`update.rs:24` 是 fallback）、`/run/nasty-wrapper-update-in-progress`（`update.rs:35`、`nasty.nix:499`）、`/run/lock/nasty-update.lock`（`nasty.nix:916,1049`）、`/var/lib/nasty/{version,release-channel,update-build-dir,generation-labels.json}` | 版本号显示 unknown；升级事务标记丢失 → **可能把进行中的更新当成"没在更新"**，导致 wrapper 被误覆盖；锁路径不一致 → `nasty-cleanup` 与 `nasty-sync` **不再互斥**，并发 GC 掉正在用的 store path | 必须**同一 PR 原子改**（锁！） |
| **P3 可再生** | `/run/nasty/`（VM QMP、external 挂载点）、`/run/nasty-shells`、`/etc/nasty/tmux.conf`、`/etc/nasty/*cheatsheet` | 重启即重建；唯一例外是 `/run/nasty-shells` 里活着的 tmux 会话会孤儿化 | 随引擎版本改，无需迁移 |

**`/var/lib/nasty` 迁移的具体机制（这是整个方案里唯一必须写"迁移脚本"的地方）**：

```nix
systemd.services.atnas-engine.serviceConfig.ExecStartPre = pkgs.writeShellScript "atnas-migrate-state" ''
  set -euo pipefail
  OLD=/var/lib/nasty
  NEW=/var/lib/atnas
  if [ -d "$OLD" ] && [ ! -e "$NEW" ]; then
    mkdir -p "$(dirname "$NEW")"
    # 同文件系统内 mv 是原子的；跨设备会退化为拷贝，故用 -T 精确控制
    mv -T "$OLD" "$NEW"
    # 留一条可回溯的标记，便于回滚与支持判断
    printf '%s\n' "$(date -Is)" > "$NEW/.migrated-from-var-lib-nasty" || true
  elif [ -d "$OLD" ] && [ -d "$NEW" ]; then
    # 两者都在 = 迁移被中途打断或回滚过：拒绝启动，让人来看，而不是猜
    echo "ATNAS: both $OLD and $NEW exist; refusing to start. See migration notes." >&2
    exit 1
  fi
'';
```

**关键点（容易写错的地方）**：

1. **`StateDirectory = "nasty"`（`nasty.nix:1806,1967,2408,2800`）会在 unit 启动前就创建 `/var/lib/nasty`** → 迁移脚本必须**在此之前**跑，或者把 `StateDirectory` 同步改成 `atnas` 并把迁移放进 `systemd.tmpfiles` / 一个 `Before=nasty-engine.service` 的 oneshot。**推荐后者**：单独一个 `atnas-migrate-state.service`，`DefaultDependencies=false`、`Before=` 所有 `atnas-*` 与 `nftables.service`。
2. `nasty-apply-timezone`/`-hostname`（`:430,539`）在引擎之前读 `/var/lib/nasty/settings.json` → 迁移 unit 必须排在它们**之前**，否则第一次启动会静默回落到 UTC / 不设 hostname。
3. `nasty-metrics` 也读 `/var/lib/nasty/{settings.json,protocols.json,metrics.db}`（`collect_system.rs:655,665`、`db.rs:12`）→ 同样要排在迁移之后。
4. `nftables` 基线（`nasty.nix:2814`）在 `sysinit` 就加载 → 迁移失败**不能**阻止防火墙起来（否则是"为了迁移把安全姿态弄丢"）。所以迁移 unit 失败时应当 **拒绝启动引擎但保留防火墙**，而不是让整个 boot 挂掉。

### Q. nftables `table inet nasty`（L3，后果 L4）

**三个真正的写入方 + 一处测试断言，全部要对齐**：

```
nixos/modules/nasty.nix:52-74      nastyFirewallBaselineText（destroy table inet nasty; table inet nasty {…policy drop}）
nixos/modules/nasty.nix:2814       networking.nftables.ruleset = nastyFirewallBaselineText
nixos/modules/nasty.nix:2813       networking.nftables.flushRuleset = lib.mkForce false    ← 关键：flush 被禁用
nixos/modules/nasty-maintenance.nix:103,107   nft add rule inet nasty input …
engine/nasty-system/src/firewall.rs:111,1249,1266,1278,1725   引擎动态重建整张表
nixos/tests/appliance-smoke.nix:654,724,729,744,754,886      测试断言
```

**坏了什么（最坏情况）**：

- `flushRuleset = false` 意味着**旧表不会被清掉**。新基线建 `table inet atnas`（`policy drop`），旧表 `table inet nasty`（同样 `policy drop`）继续存在，两者都在 `hook input priority 0` → **同 hook 同优先级的多个 base chain 之间的求值顺序在 nftables 里没有保证**。于是存在一种失败形态：SSH 的 `accept` 只写在旧表里，而新表的 `policy drop` 先生效 → **机器当场失联，WebUI/SSH 全断，只剩物理控制台**。（该失败形态为**推断，未验证**——需要 nftables 实机才能确认这两个同优先级 chain 的实际求值次序。）
- 维护模式下 `nasty-maintenance-access` 用 `nft add rule inet nasty …`（`:103,107`）打开 SSH。这是**引擎不在时的救援通道**。表名改了而这两行没改 → 维护模式下 SSH 规则加不进去 → 救援通道失效（比正常路径失联更严重，因为这是最后的救援路径）。

**机制（推荐"不做"，若做则必须同一事务）**：

```nix
# 1) 在同一份 ruleset 文本里先建新表、后清旧表（顺序在同一文件内保证）
nastyFirewallBaselineText = ''
  table inet atnas { … 与原来完全相同的规则 … }
  # 旧表必须显式销毁；flushRuleset=false 意味着不会自动消失
  destroy table inet nasty
'';
# 2) 引擎侧 firewall.rs 的全部表名常量同 PR 改
# 3) maintenance.nix:103,107 的 nft 命令同 PR 改
# 4) appliance-smoke.nix 的断言同 PR 改
# 5) 引擎重启前先 snapshot: nft list ruleset > /var/lib/<new>/nft-pre-migration.nft
```

**顺序约束（硬）**：Q 必须**最后做，且单独一个 PR**，绝不能与 O（unit 名）或 P（路径）同批。因为它失败的症状是"网络断了"，而 O/P 失败的症状是"服务起不来"——混在一起会把排查方向带偏。

⚠ **本机不可验证**：需要 NixOS VM（`nix build .#checks.x86_64-linux.appliance-smoke`）才能验证"改名后 SSH 仍通"。本机无 nix（§8）。

### R. NM profile id 前缀（L4）

```
engine/nasty-system/src/network/nm.rs:444        id: format!("nasty-{}", link.name),
engine/nasty-system/src/network/nm.rs:445        uuid: deterministic_uuid_for(&link.name),   ← UUID 与 id 无关
engine/nasty-system/src/network/nm/dbus.rs:177   if id.starts_with("nasty-") { … }           ← 判别式
engine/nasty-system/src/network/nm/dbus.rs:659   interface_name: id.trim_start_matches("nasty-").into(),  ← 反解
engine/nasty-system/src/network/nm/dbus.rs:479   let existing = client.list_nasty_connections().await?;
engine/nasty-system/src/network/nm/dbus.rs:532-542  // Deletes: any existing nasty-* not in desired.
```

**坏了什么**（三种改法三种炸法）：

| 只改什么 | 结果 |
|---|---|
| 只改 `:444` 生成器 | 引擎看不见自己刚建的 `atnas-*`（`:177` 过滤掉）→ 每次 apply 都 Add 一遍 → 重复 profile / NM 报 uuid 冲突 |
| 只改 `:177` 判别式 | 首次 apply 时 `existing` 为空 → 把所有 `nasty-*` 当"要新增"，同时因为 `desired` 里是 `nasty-*`（生成器没改）→ 看起来正常；**下次再改生成器**就进入上一行 |
| 两者都改 | `desired=atnas-*`、`existing` 只剩（新过滤后的）`atnas-*`（此时还没有）→ Add 全部；然后 `:532-542` 遍历 `existing`… 注意 `existing` 是**过滤后**的，`nasty-*` 已不可见 → **旧 profile 永久残留**，NM 里同名接口有两份 profile，激活哪个看 autoconnect 抢 |
| 都改 + 加迁移 | 仍有一个**必现的掉线窗口**：`:492-530` 先 Add/Update，`:533-542` 再 Delete，`:546-569` 最后激活。删除活跃 profile 会立刻拆掉该接口的配置 |

**结论：建议不改**（§6.4）。若将来一定要改，机制是"**改 UUID 而不是改 id 的生命周期**"：先用旧 id 把 settings 全部更新成新值（此时仍叫 `nasty-*`），再单独一次 `Update` 只改 `connection.id`（NM 支持原地改 id，文件随之改名，UUID 不变，链路不断）。**这个路径我无法在此环境验证**（需要 NM + D-Bus + 真网卡）。

### S. iSCSI IQN / NVMe-oF NQN（L4）

```
engine/nasty-sharing/src/iscsi.rs:12   const DEFAULT_IQN_PREFIX: &str = "iqn.2137-04.storage.nasty";
engine/nasty-sharing/src/iscsi.rs:13   const BASE_IQN_PATH: &str = "/var/lib/nasty/iscsi-base-iqn";
engine/nasty-sharing/src/nvmeof.rs:12  const DEFAULT_NQN_PREFIX: &str = "nqn.2137-04.storage.nasty";
engine/nasty-sharing/src/nvmeof.rs:13  const BASE_NQN_PATH: &str = "/var/lib/nasty/nvmeof-base-nqn";
```

**坏了什么**：IQN/NQN 是**呈现给发起端**的 target 身份。改名后：ESXi / Proxmox / Windows iSCSI Initiator / K8s CSI 里已配置的 target 全部"找不到设备"；多路径按 by-name 绑定的会直接丢盘；NVMe-oF 的 host NQN ACL（`nvmeof.rs:254` `host_nqn`）也会失配。**这是"用户的数据还在，但客户端掉盘"的典型故障。**

**结论：不改**（§6.5）。

### T. `systemd-creds` secret name（L4，数据不可恢复）

```
engine/nasty-common/src/secrets.rs:34-39
//! Every encrypted blob is bound to a stable `name` string at encrypt
//! time and verified against the same `name` at decrypt time. A blob
//! sealed with name `"nasty.backup.A.password"` will not decrypt with
//! name `"nasty.backup.B.password"` …
engine/nasty-common/src/secrets.rs:128-130   ("Renaming a secret …")
engine/nasty-sharing/src/iscsi.rs:245        format!("nasty.iscsi.{target_id}.{initiator_iqn}.password")
```

**坏了什么**：改名 = **已保存的密码永久不可解密**（备份仓库密码、iSCSI CHAP 密钥）。而且失败是**静默的**（返回 decrypt error，UI 显示"密码错误"），用户会以为是密码错了。

**结论：绝对不改**（§6.6）。这是本方案里唯一"改了不可挽回"的组。

### U / V. Prometheus 指标与 webhook payload（L4，外部契约）

```
engine/nasty-metrics/src/prometheus.rs   52 处 "nasty_*" 字面量 / 30 个不同指标名（已执行统计）
engine/nasty-metrics/src/prometheus.rs:386  let metric_name = format!("nasty_bcachefs_time_stat_{suffix}");   ← 动态名
webui/src/routes/settings/+page.svelte:259-273   前端按 "nasty_bcachefs_"/"nasty_disk_"/"nasty_net_" 前缀分组
engine/nasty-system/src/notifications.rs:765-766  {"nasty_version": …, "nasty_hostname": …}
```

**坏了什么**：任何外部 Prometheus / Grafana 面板 / 告警规则、任何订阅 webhook 的第三方（`settings/+page.svelte:1809` 是用户自填 URL）都会静默变成"没有数据"。**这是唯一一组"我们看不到的消费者"**。

**机制**（若要做）：**双发一周期**——`nasty_x` 与 `atnas_x` 同时输出（Prometheus 允许），一个 release 后在 CHANGELOG 声明移除；webhook payload **只加不改**（新增 `atnas_version`，保留 `nasty_version` 至少两个周期）。

### W. hostname `nasty` / `nasty.local`（L4）

```
nixos/appliance-base.nix:40     networking.hostName = "nasty";
engine/nasty-system/src/settings.rs:1912   if host == "nasty.local" { … }
engine/nasty-system/src/settings.rs:1944   automate.retain(|host| host == "nasty.local" || …)
nixos/system-flake/flake.nix.template:206  else "nasty";
```

**坏了什么**：`nasty.local` 是**用户书签里的地址**，也是 Caddy 内部 CA 的自动化策略名（`settings.rs:1912`）。改默认 hostname → 老用户的书签失效；改 `nasty.local` 字符串 → 已签发的内部 CA 证书策略对不上，`tls/+page.svelte` 会显示证书重新签发。

**机制**：`networking.hostName` 只影响**新装**（装机后由引擎写 `hostname.nix` 覆盖）。所以：新装默认改成 `atnas` 是**安全**的；已装机器保持原 hostname。但 `settings.rs:1912,1944` 的 `nasty.local` 是**迁移策略名**，必须保留旧名的处理分支（dual），否则升级后内部 CA 需要全部重签。

### X. xattr / AD 组 / storageClass（L4）

```
engine/nasty-engine/src/router/vm.rs:37            key.starts_with("nasty-csi:")
webui/src/lib/vm-disk-safety.ts:9,10               properties['nasty-csi:pvc_name' / 'pvc_namespace']
webui/src/routes/users/+page.svelte:191            "nasty-admins"      ← AD 组名
webui/src/routes/users/+page.svelte:741            "nasty-csi"
webui/src/routes/services/+page.svelte:311         'nasty-local-ca.crt'
```

**坏了什么**：xattr 写在 **bcachefs 子卷上**（会随数据一起备份、一起恢复），改名后引擎认不出已有的 PVC 归属（`vm.rs:37` 判 `any(|k| k.starts_with("nasty-csi:"))`）→ VM 磁盘"不可用"（`UnavailableVmDisks.svelte` 那条路径）；AD 组 `nasty-admins` 是**域内对象**，改名等于新建一个组，membership 丢失。

**结论：不改**（§6.8）。

### Y. crate / bin 名（内部）

见 §6.1。**唯一对外的是二进制名**：`nasty-engine`、`nasty-metrics` 出现在 `ExecStart`（`nasty.nix:1803` 与 engine unit）、`ps`、`/nix/store/.../bin/`。注意 **crate 名与 bin 名可以解耦**：`Cargo.toml` 里加 `[[bin]] name = "atnas-engine" path = "src/main.rs"` 就能只改对外名、不动 crate 名（也就不会动 `RUST_LOG` target）。

### Z. 资产文件名（L0/L2）

```
webui/src/lib/assets/nasty.svg          63964 B   ← 与 favicon.svg 同字节数，需确认是否同一张图
webui/src/lib/assets/nasty-white.svg    64033 B
nixos/modules/nasty.nix:158-171          plymouth 主题名 "nasty" + 主题内 nasty.png
nixos/iso.nix:4                          nasty-grub-theme
nixos/iso.nix:100                        isoImage.volumeID = "NASTY_INSTALLER"
```

分享页（A 组）先改成 `atnas.svg`/`atnas-white.svg` 即可，**不需要删旧文件**（plymouth/GRUB 还在用）。引导层（plymouth 主题名、GRUB 主题）改起来要重新出 ISO 验证，**本机不可验证**。

---

## 5. 推荐时序

风险评级：🟢 低（改了最坏是显示错） / 🟡 中（可能坏一个功能，可现场修） / 🔴 高（可能失联或丢数据，需要演练）

| 步 | 内容 | 风险 | 依赖 | 验收标准（可测试） | 回滚 |
|---|---|---|---|---|---|
| **S0** | A(分享页+帮助页) + B(外链) + D(占位符) + E(描述) + Z(分享页 logo) | 🟢 | 无 | ① `grep -rc 'NASty' webui/src/routes/share` 全为 0（区分大小写；`nasty` 小写的注释不在此列）② `grep -c 'assets/nasty' 'webui/src/routes/share/[token]/+page.svelte'` = 0 ③ `cd webui && npm run check && npx vitest run` 全绿 ④ `grep -c 'nasty-project' webui/src/routes/+layout.svelte` = 0 ⑤ `grep -rc 'NASty' webui/src/routes/help` = 0 | `git revert` 单 PR；无状态、无迁移，重装即恢复 |
| **S1** | F(localStorage/事件) —— **双读**，一周期后清 | 🟢 | 无 | ① 新增单测：先 `localStorage.setItem('nasty:sidebar_collapsed','1')` 再挂载组件，断言读到 `true` ② `app.html` 内联脚本在无新键时必须读到旧主题（`theme.svelte.test.ts` 加一条）③ `npx vitest run` 全绿 | 单 PR revert；用户偏好回默认，无数据损失 |
| **S2** | G + H（两个 cookie 双读） | 🟢 | 无 | ① 单测：`Cookie: nasty_session=x` 与 `Cookie: atnas_session=x` 都能通过 `parse_session_cookie` ② `Set-Cookie` 只发新名（断言响应头）③ 手工：升级后必须重新登录（**这是预期**，与 §2.5 一致） | 单 PR revert；已经登出的会话不会因 revert 回来（可接受） |
| **S3** | K + L（`services.atnas` 正式选项 + 逐叶子 `mkRenamedOptionModule`） | 🟡 | 无（但建议在 S0/S1 之后，便于 diff 干净） | ① 一个仍写 `services.nasty.enable = true` 的测试配置 `nixos-rebuild build` **成功且给出 deprecation warning** ② `nixos-option services.atnas.engine.port` = 2137 ③ `nixos/tests/appliance-smoke.nix` 改用新路径后仍绿 ④ **⚠ 需 nix，本机不可执行** | 单 PR revert；旧选项立即失效，无磁盘状态 |
| **S4** | M（wrapper 内 `nasty` 与 `atnas` **双配置名并存**）+ D 里的 `#nasty` 文档改为"两个都可用" | 🟡 | S3 之后 | ① 在一台 S3 版本机器上，改模板后跑一次 `system.update.check` → drift 应被检测到（`nasty.nix` 无，靠 `update.rs:2764` 的 owner/repo 判定）② 升级后 `/etc/nixos/flake.nix` 里同时有 `nasty = sys;` 与 `atnas = sys;` ③ `nixos-rebuild switch --flake /etc/nixos#nasty` 与 `#atnas` **都成功** ④ **⚠ 需 NixOS 实机，本机不可执行** | 单 PR revert；已渲染的 wrapper 会在下次 drift 检测时回退 |
| **S5** | O（unit `aliases`）+ J（瞬时 unit） | 🔴 | S3 + S4 | ① 升级后 `systemctl status nasty-engine` 与 `atnas-engine` **都**返回同一 unit（`Id=` 一致）② `journalctl -u nasty-engine` 仍出日志 ③ 失败诊断：故意让 `caddy` 起不来，确认 `update.rs:449` 的 `systemctl status` 仍有输出 ④ **⚠ 需 NixOS 实机** | `git revert` + `nixos-rebuild switch` 回到上一代；因为有 alias，回滚方向也是兼容的 |
| **S6** | P（`/var/lib/nasty` → `/var/lib/atnas`，含 P2 的锁与事务标记**同 PR**） | 🔴 | S5（unit 名定下来再动路径） | ① 在一个**有历史数据的** VM 上：升级 → 登录仍用旧密码（证明 `auth.json` 搬到了新位置）② `ls /var/lib/nasty` 不存在 / `ls /var/lib/atnas/audit.log` 存在 ③ 升级中途 `kill -9` 迁移脚本 → 下次启动**拒绝启动并留日志**，不是静默半迁移 ④ 并发保护：同时跑 `nasty-cleanup` 与 `nasty-sync`，第二个必须被锁挡住 ⑤ **⚠ 需 NixOS 实机 + 有历史数据的镜像，本机不可执行** | 迁移脚本只做 `mv`，回滚 = 反向 `mv` + `nixos-rebuild switch --rollback`；文档需写清"回滚前先停 engine" |
| **S7** | Q（nftables 表名）**单独 PR** | 🔴 | S5 + S6（因为表名同时出现在 unit 脚本与防火墙基线里） | ① `nft list tables` 只有 `inet atnas`，**没有** `inet nasty` ② SSH 在升级后**保持连通**（这是核心断言）③ 维护模式：`touch /var/lib/atnas/maintenance && reboot`，SSH 仍通 ④ `nix build .#checks.x86_64-linux.appliance-smoke` 绿 ⑤ **⚠ 需 NixOS VM + /dev/kvm；本机无 nix，不可执行** | 预先 `nft list ruleset > /run/nft-backup.nft`；回滚 = revert + `nixos-rebuild switch --rollback` + 必要时从控制台 `nft -f /run/nft-backup.nft`。**这条回滚必须写进发布说明**，因为网络断了就没法远程回滚 |
| **S8** | N（flake input 名）**两步接力** | 🔴 | 晚于 S3–S7，且**跨两个 release** | ① release N：引擎同时认 `nasty`/`atnas`（单测：`rewrite_flake_input_urls` 对两种模板都能改写）② release N+1：模板改成 `atnas.url` ③ 在 release N-1 的机器上装 release N+1 的模板 → **必须仍能更新**（这是"自锁"测试，最关键）④ **⚠ 需两版本升级接力演练，本机不可执行** | 保留旧模板一个 release 作为"逃生模板"；或 `nasty-sync -r`（`nasty.nix:1121-1127`）恢复 wrapper 到 canonical 形状——但它本身依赖 input 名，S8 期间要确认它还能用 |
| **S9** | R/S/T/X/U/V/W 其余项 | — | — | **建议不做**，见 §6 | — |

**必须"同一 PR 出货"的绑定关系**（违反会造出半迁移状态）：

| 绑定 | 为什么 |
|---|---|
| `services.atnas` 定义 + 逐叶子 alias + 所有内部 `cfg` 引用 | 只有父路径 alias 会让 `services.nasty.enable` 仍然 unknown |
| `/var/lib/nasty` + `/run/lock/nasty-update.lock` + `/run/nasty-wrapper-update-in-progress` | 锁与事务标记不一致 → 并发 GC / 误判"没在更新" |
| unit 名 + 引擎里 6 处硬编码 unit 字符串（`tailscale.rs:9`、`rest_server.rs:48`、`watchdog.rs:12`、`protocol.rs:112-113`、`dhcp_relay.rs:11`）+ WebUI 日志过滤 + nixos 测试断言 | alias 只能救"外部调用方"，救不了"自己调错名" |
| nft 表名 + `maintenance.nix:103,107` + `firewall.rs` + 测试 | 维护模式是最后的救援通道，它坏了等于没救援 |
| cookie 常量 + `parse_session_cookie` + `openapi.rs`/`markdown.rs` 文档 + `appliance-smoke.nix:49,782` 测试 | 测试断言 cookie 名 |
| flake input 名：引擎双认 → 模板切换 → 删旧名 | 旧引擎只认旧名，顺序反了会自锁 |

---

## 6. 明确"不改名"清单

### 6.1 crate 名与二进制名 —— **不改**

**先更正理由**（§2.3）：不是"cargoHash 要重算"（本仓没有 `cargoHash`），而是这三条：

1. **收益为零**：crate 名只在 `engine/` 内部（`use nasty_system::…`）与 `Cargo.lock` 里出现，用户/运维看不到。
2. **成本不小**：10 个 crate × 全仓 `use` 路径 → 数百处改动，纯机械，review 价值极低，且与"一次提交只做一件事"（`CONTRIBUTING.md:58`）冲突。
3. **有真实耦合会连带炸**：
   - `RUST_LOG` 的 target 是 crate 名（`nasty.nix:239` 默认 filter、`:1788`、`main.rs:223`、`settings/+page.svelte:181-183` 三个预设）。crate 改名 → 默认 allowlist **静默丢掉全部日志**。
   - bin 名是 crate 名的默认值（无 `[[bin]]` 覆盖）→ 改 crate 名会连带改 `ExecStart`（`nasty.nix:1803`）、`ps` 输出、`/nix/store/.../bin/`。
   - `flake.nix:107` `pname = "nasty-engine"`、`:161` `pname = "nasty-webui"`。

**如果将来只想要"对外名字好看"**：只加 `[[bin]] name = "atnas-engine"`，crate 名不动。⚠ 本机无法 `cargo build`（无 WSL 里的 rust 环境调用记录），所以这条**未验证**。

### 6.2 `system.nixos.distroId = "nasty"` —— **不改**

`appliance-base.nix:120`。`ID=` 是 `/etc/os-release` 的机器可读字段，用户看不见，改它只可能让第三方脚本失配。

### 6.3 `nasty-top` 命令名 —— **不改**

`nasty.nix:879-904` 的 `nasty-top` 是**上游独立项目**的二进制（`pkgs.fetchFromGitHub { owner = "nasty-project"; repo = "nasty-top"; rev = "v0.0.11"; }`，`:882-886`）。改名它意味着 fork 一个上游工具，不在本方案范围。cheatsheet 里的文案（"NASty System Commands"）可以改，命令名不动。

### 6.4 NetworkManager profile id 前缀 `nasty-` —— **不改**（本方案最强的一条）

- **判别式与生成器互为前提**（`nm.rs:444` ↔ `nm/dbus.rs:177`），任何单侧改动都造成"看不见自己建的 profile"或"看不见旧的 profile"。
- **失败模式是掉线**，而且 `:532-542` 的删除发生在 `:546-569` 的激活**之前**。
- **改名收益 = 0**：用户在 WebUI 里看到的是接口名（`eth0`/`br0`），不是 profile id。
- 若坚持要改，唯一相对安全的形状是"原地 `Update` 只改 `connection.id`（UUID 不变）"而不是"Add 新的 + Delete 旧的"——⚠ **未验证**（需 NM + D-Bus + 真网卡）。

### 6.5 iSCSI IQN / NVMe-oF NQN —— **不改**

`iscsi.rs:12`、`nvmeof.rs:12`。这是**发起端已配置的身份**，改名 = 客户端掉盘。且前缀 `iqn.2137-04.` / `nqn.2137-04.` 里的 `2137-04` 是 iSCSI/NVMe 命名规范要求的 `<日期>-<月>` 段（不是品牌串），改名还要一并处理这段规范字段，收益为 0。

### 6.6 `systemd-creds` secret name —— **绝对不改**

`secrets.rs:34-39,128-130`。改 = **已存密码永久不可解密**（备份仓库密码、iSCSI CHAP），且失败是静默的。这是全表唯一"不可挽回"的项。

### 6.7 默认 hostname `nasty` / `nasty.local` 的**迁移分支** —— 部分保留

`appliance-base.nix:40` 改默认值只影响新装（安全）；但 `settings.rs:1912,1944` 里对 `nasty.local` 的**特判必须保留**（内部 CA 的自动化策略名），否则已装机器的内部证书要全部重签。

### 6.8 xattr `nasty-csi:*` / AD 组 `nasty-admins` / storageClass `nasty-csi` —— **不改**

`vm.rs:37`、`vm-disk-safety.ts:9,10`、`users/+page.svelte:191,741`。xattr 写在 **bcachefs 子卷上**，会随备份/恢复迁移；AD 组是域内对象。改名 = 丢归属关系，收益为 0（用户看到的是 PVC 名，不是这个前缀）。

### 6.9 `prometheus` 指标前缀 —— **不改（或只做双发，且不在本期）**

`prometheus.rs` 52 处字面量 / 30 个不同指标名 + 1 处动态名 + 前端按前缀分组（`settings/+page.svelte:259-273`）。外部 Prometheus/Grafana/告警规则是我们**看不到的消费者**，本期没有发布说明机制来通知他们。若要做，最小代价是"双发一个 release，CHANGELOG 公告"。

### 6.10 webhook payload 键 —— **只加不改**

`notifications.rs:765-766` 的 `nasty_version` / `nasty_hostname` 是用户自填 URL 的接收方在解析的 JSON。加 `atnas_*` 可以，删 `nasty_*` 不行。

---

## 7. 可立即安全修改的清单（与高风险项严格分开）

**特征：无持久化状态、无跨进程契约、无版本间协议。可以今天就提 PR，不需要任何升级演练。**

| # | 改什么 | 位置 | 验收 |
|---|---|---|---|
| 1 | 公开分享页品牌（logo、title、alt、footer） | `webui/src/routes/share/[token]/+page.svelte:21,23,252,257,458` | `grep -c 'NASty\|nasty\.svg'` = 0；`npm run check` |
| 2 | 分享页改用 `atnas.svg`/`atnas-white.svg`（**不删旧文件**，plymouth/GRUB 还在用） | 同上 `:21,23` | 静态构建后截图分享页（**需 engine + 分享 token，本机拍不到**，只能用单测 + 构建产物 grep） |
| 3 | 侧栏 3 个上游外链（`nasty-project.eu`、`github.com/nasty-project` ×2） | `+layout.svelte:1186,1476,1482` | `grep 'nasty-project' +layout.svelte` = 0 |
| 4 | `r/NAStyProject` 换成自己的 issue 链接（**不要直接删**，用户会失去求助入口） | `+layout.svelte:1500,1503` | 链接可达（手工点一次） |
| 5 | help 页 61 处 prose | `webui/src/routes/help/+page.svelte` | 逐条读一遍；**不要**碰含 `nasty-*` 命令名的行（`:159,209,229,274,289,299,309,359` 是纯 prose，安全；`nasty.nix:755-784` 的 cheatsheet **不在**本批） |
| 6 | `release-update.ts:100,103,110,111,118,124` 通知文案 + 对应单测 | 同文件 + `release-update.test.ts:29,37,46` | `npx vitest run release-update` |
| 7 | 占位符 `nasty@example.com` / `nasty.example.com` / `my-nasty-alerts` / `placeholder="nasty"` | `settings/+page.svelte:891,1840,1874`、`tls/+page.svelte:328` | `grep -c` 归零 |
| 8 | `flake.nix:2,155` 与 `flake.nix.template:2` 的 description | 三处 | `nix flake metadata`（**需 nix，本机不可**）→ 退化为 `grep 'description = "NASty'` 归零 |
| 9 | 删 `flake.nix:76-77` 的死变量 `installerNastyOwner`/`installerNastyRepo`（**已确认全仓无引用**） | 2 行 | `grep -n installerNastyOwner flake.nix` 只应剩 0 处 |
| 10 | 断言 message / unit description（`nasty.nix:373,377,423,532,1773,1858`、`appliance-base.nix:47,73`、`nasty-maintenance.nix:75,92,117`） | 见左 | `nix build .#nixosConfigurations.nasty.config.system.build.toplevel`（**需 nix**）；退化为 diff review |
| 11 | TTY 登录横幅 `NASty -- Storage with attitude` | `appliance-base.nix:73` | 同上；**注**：这句正好也是 `REBRAND.md` B10 说"已解决"的登录页标语——它在**控制台**还活着 |
| 12 | cookie（G+H）—— 见 §5 S2，代价 0 | `main.rs:2138,4220` | 单测（新增）+ 手工登录一次 |
| 13 | 出站 HTTP `User-Agent` 与 `bash -c` 的 `$0`（**改了不影响任何人**） | `update.rs:2893,3062,3085`（`"nasty-engine"`）、`flake.nix:68`（已是 `atnas-engine-build (github.com/hnmrxz/atnas)`）、`terminal.rs:120`（`"nasty-terminal"`） | `grep -n '"nasty-engine"' engine/nasty-system/src/update.rs` 归零；无运行时断言依赖 |

**明确不要放进这批的**（即使看起来像文案）：
- `nasty.nix:755-784` 的 cheatsheet（含 `#nasty`、`nasty-engine`、`nasty-top` 等真命令）→ 等 M/O 组。
- `settings/+page.svelte:181-183,1059`（`nasty_engine=info` 是 crate log target）→ 等 Y 组结论（不改）。
- `update/+page.svelte:155,238,803,825`（flake input 名）→ 等 N 组。
- `nasty.nix:442`（`/etc/nasty-version`）、`:445-446`（`/etc/nasty/ovmf`）→ 路径组。
- `users/+page.svelte:191,741`、`services/+page.svelte:311` → §6.8。

---

## 8. 本环境无法验证的事项（诚实清单）

**硬约束**：没有物理设备、没有可用 appliance、没有 `nix`、WSL 里没有 bcachefs（`atnas/ENVIRONMENT.md:38` `grep -c bcachefs /proc/filesystems` = 0）。因此**任何需要"升级演练"或"求值 Nix"的步骤，一条都不算验证过**。

| 事项 | 为什么不能验 | 影响的步骤 |
|---|---|---|
| `lib.mkRenamedOptionModule` 在本仓 pin 的 nixpkgs 里的确切行为（warning vs error、attrset 叶子的处理） | 无 `nix`，无法 `nix-instantiate`/`nixos-rebuild build` | S3 |
| wrapper 双配置名并存后 `#nasty`/`#atnas` 都能 `nixos-rebuild switch` | 同上 + 需一台已装机实例 | S4 |
| systemd `Alias=` 让 `systemctl restart nasty-engine` 仍工作、`before=` 仍解析 | 需真实 systemd（NixOS VM） | S5 |
| `/var/lib/nasty` 迁移在**有历史数据**的机器上的行为（auth.json 可读、apps 目录完整） | 需装机镜像 | S6 |
| nft 表改名后 SSH 保持连通（**这是本方案最需要演练的一条**） | 需 `nix build .#checks.x86_64-linux.appliance-smoke`（`/dev/kvm` 已确认存在，见 `ENVIRONMENT.md:39`，但 **nix 未安装**，`ENVIRONMENT.md:138` 明确写 "尚未安装，未验证"） | S7 |
| flake input 名两步接力的"自锁"测试 | 需两个版本的介质 + 一台机器 | S8 |
| NM profile 原地改 id 是否不断链路 | 需 NM + D-Bus + 真网卡 | §6.4（故建议不改） |
| `favicon.svg` 是否就是上游牙齿图（与 `nasty.svg` 字节数相同） | 未做二进制/图像比对 | S0 的附加项 |
| `cargo build` 加 `[[bin]]` 后是否一切正常 | 本会话未跑 rust 工具链（`atnas/ENVIRONMENT.md:114-122` 记录了 WSL 里跑过 fmt/test，但那是既有记录，不是我这次的执行） | §6.1 |

**关于"没有硬件"的额外说明**：本文所有 🔴 步骤的验收标准都写了"需 NixOS VM / 实机"。在没有这些条件的情况下，正确的做法是**只做 S0–S2（🟢），S3 及以后先写方案与迁移脚本、跑不了的验证一律标记"未验证"**，而不是把"代码写完了"当成"迁移可行"。这正是 `CONTRIBUTING.md` 铁律 2（"未执行的测试不得声称通过"）的要求。

---

## 9. 附录：本文用到的取证命令

```powershell
cd E:\atnas\atnas
git rev-parse --short HEAD                       # 39deedf0

# 逐文件计数
Get-ChildItem -Recurse -File | Where-Object { $_.FullName -notmatch '\\(target|node_modules|\.git|vendor)\\' } |
  Select-String -Pattern 'nasty|NASty|NASTY' -AllMatches

# 单标识符计数（PowerShell 默认忽略大小写；需要区分时必须 -CaseSensitive）
Select-String -Path <file> -Pattern 'NASty' -CaseSensitive -AllMatches

# 带 `[token]` 这类字符的路径必须用 -LiteralPath（-Path 会把 [] 当通配符）
Select-String -LiteralPath 'E:\atnas\atnas\webui\src\routes\share\[token]\+page.svelte' -Pattern 'NASty|nasty'

# 确认 webui/build 不是源码
git ls-files webui/build | Measure-Object          # 0
Get-Content .gitignore                             # :8-9 已忽略

# 确认无 cargoHash
Get-ChildItem -Recurse -Include *.nix,*.yml,*.sh | Select-String -Pattern 'cargoHash|vendorHash|npmDepsHash|cargoLock'

# 确认 installerNastyOwner/Repo 无引用
Select-String -Path flake.nix -Pattern 'installerNasty'
```
