# ATNAS 工程史

> 这是**记录**，不是规程。所有可执行的升级、回滚、安装、部署步骤只存在于
> [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md)、[`DEPLOYMENT.md`](DEPLOYMENT.md)、[`../INSTALL.md`](../INSTALL.md)、
> [`../UPDATE.md`](../UPDATE.md)。本文只写"发生过什么、学到什么、什么没做"。
>
> 日期一律取自 git 提交日（`%ad`），没有提交支撑的时间点不写。
> "未验证 / 未执行"按当时状态如实记录 —— 它们是这套记录里最有价值的部分，不要改成完成态。
> 本文取代五份早期文档，对照见 §14。

---

## 1. 里程碑总览

| 日期 | 里程碑 | 结果 |
|---|---|---|
| 2026-12-13 | 上游审计 | 导入基线 `897e3a78` 之后上游新增 8 个提交：移植 installer 的 `nixos-enter` PATH 修复；`lettre 0.11.26` 安全修复本仓库已满足；SES 机框定位（#374）记为待定（需要 SES 硬件验收）。依赖 pin 落后（bcachefs-tools v1.39.7 → v1.40.1）登记为 R18。详见 [UPSTREAM.md](UPSTREAM.md) |
| 2026-12-07 | 代码导入 | Atnas `897e3a78`（GPL-3.0）作为初始资料；历史压缩为单一初始提交，不再与上游同步 |
| 2026-12-10 | A0 基线锁定 | 代码库地图、授权链路、能力 × 实况矩阵；同时记下"本机做不了硬件验证"这一硬约束 |
| 2026-12-10 | A0.5 授权与审计可判定性 | R1 / R1b / R3 / R4 修复并有测试；R2 落地集合级守卫，6 处分歧留档 |
| 2026-12-10 | T2 集成门禁 | 首跑 4/7，`8fa1ebf6` 修掉固定输出 hash 后 **7/7** |
| 2026-12-10 | 品牌迁移方案（分析） | 26 组标识符按爆炸半径 L0–L4 分组；nftables 表与 NM profile 前缀判为最危险 |
| 2026-12-11 | 品牌迁移执行 | 用户可见面全部 ATNAS；状态路径、crate 名等**刻意不改** |
| 2026-12-11 | 两次真机事故 | 软链 `StateDirectory` → 引擎 238 起不来 → 全端口 drop；远端手工删 nft 表 → SSH 立断 |
| 2026-12-11 | v0.1.2 | 仓库第一个 tag；安装器 ref 不再 422；tag-pinned ISO 工作流 |
| 2026-12-12 | v0.1.3 | 单文件 < 2 GiB 安装镜像，启动即 ATNAS |
| 2026-12-12 | v0.1.4 | 双架构 ISO 发布；x86_64 已实测启动到安装程序 |
| 2026-12-12 | A1 桌面化 R2.1 | 桌面工作区、手机断点、i18n 覆盖整面；R2.1 门禁 255 断言 / 27 流程 |

---

## 2. 2026-12-07 · 代码导入与历史归一

- 代码来源：Atnas `897e3a78`（commit 日期 2026-12-07，merge PR #1102，修 serde_json RustSec），GPL-3.0-only。
- 导入时规模：3023 commits / 540 个跟踪文件 / 6.30 MiB；现在只有**一个初始提交**，没有上游祖先。
- 压缩前的历史**不保留**（本地与远端都只有 `main`）；上游原始历史仍可在 atnas-project/atnas 查。
- 导入前该 commit 的上游 CI 18 个 check 全绿，作为初期代码质量的**旁证**，不是 ATNAS 的验收记录。
- `upstream` / `mirror` 两个只读远端在评估期用过，随后移除。
- 明确不做：不与上游同步；`docs/upstream/` 是**只读存档**，不按 ATNAS 口径改写（[`PROJECT.md`](PROJECT.md) §4）。

## 3. 2026-12-10 · A0 基线

- 代码库地图：`engine/` 10 个 Rust crate、`webui/` 29 个路由页、`nixos/` 模块 + VM 测试；`atnas-engine` 是唯一组合根，领域 crate 只依赖 `atnas-common`，无环。
- 授权链路实测：注册方法 **353** 个；`require_root_equivalent` 调用点 **45** 处；`Role` 四值，`EndpointAccess` 六值。
- **会话是服务端不透明随机 token + 服务端会话表，不是 JWT。** 这条更正过多次，仍是最容易被写错的基线事实。
- 能力矩阵结论：P1–P5 的大部分能力**基线已在**（设备生命周期、共享四协议、快照/scrub、直通代码）；真正的空白是 PWA、PBS、borg、不可变保护。
- 存储后端只有 bcachefs（`zfs` 全仓 1 处引用）——所以"灾备走 ZFS 接管"这条路径**不适用**，灾备文档按 bcachefs 写。
- 本机硬约束：Windows 上没有 cargo / nix / bcachefs / IOMMU / SRIOV，因此**任何硬件类结论都不允许在本机产出**，只能记录为待执行协议。
- 明确不做：T3 硬件验证（issue #8 至今没有物理执行证据）。能力现状以 [`FEATURE-PARITY.md`](FEATURE-PARITY.md) 为准，风险以 [`RISK-REGISTER.md`](RISK-REGISTER.md) 为准。

## 4. 2026-12-10 · A0.5 授权与审计可判定性

先做它的理由：引擎以 root 运行且不做权限降级，**RBAC 是这台设备唯一的安全边界**；而该边界下半层（Admin 内部的 root 等价层）原本**零断言**——`system.ssh.add_key` 就是从这个缺口漏出去的。

- **R1（高）**：`system.ssh.{add_key,remove_key,set_password_auth}` 前置 `require_root_equivalent`、`status` 用只读版本，四个 arm 全部覆盖，并加 `include_str!` 源码守卫防止新增未加门的 arm。此前一个 filesystem-scoped Admin token 即可写 `/root/.ssh/authorized_keys`，取得宿主机持久 root。
- **R1b（高）**：`audit_detail` 对 `key` 只落 `key_sha256:<16 hex>` 指纹，不落全文；新增 2 条断言。
- **R2（高）**：注册表增加 `EndpointAccess` 声明，`x-atnas-access` 只发布二值（`root_equivalent` / `role_based`），并加**集合级**双向守卫（注册表扫描 ↔ 执行侧 arm 扫描）。首跑抓出 **7 处真实分歧**，6 处进只减不增的 `KNOWN_ROLE_MISMATCHES`，1 处查明是 `is_read_only` 同时决定授权与审计的气味。
- **R3（中）**：`AuthState.sessions` 加 `#[serde(skip)]`，裸 token 不再写进 `auth.json`；代价是引擎重启后需重新登录，理由写在代码注释里。
- **R4（中）**：无标识字段时 `audit_detail` 回落到参数摘要——键排序确定、敏感键递归脱敏、200 字节 UTF-8 边界截断，7 条新测。
- 当时定下的证据口径（仍然有效）：Rust 单测 → 测试路径 + 测试名 + CI run URL；WebUI → `vitest` 摘要 + 用例数；类型检查 → `svelte-check` 的 `N errors, N warnings`；浏览器 E2E → Playwright trace（**仅 Linux**）；NixOS VM → store path；硬件 → 命令记录 + 内核日志 + 序列号级标识。**禁止**以截图代替测试、以"菜单存在"代替能力、以"某人说通过了"代替运行记录。
- 明确不做：逐条声明 353 个方法的 `Method.access`（盲推会产出**假安全**）；新建权限框架或任务中心；Playwright 实测（本机无 engine，只能 `--list` 解析）。
- 数字口径：上文是 2026-12-10 的快照。当前门禁数字唯一来源是 [`PROJECT.md`](PROJECT.md) §6。

## 5. 2026-12-10 · T2 集成门禁（NixOS VM）

- 环境：WSL2 Ubuntu 24.04 + nix **2.36.0**（single-user，`--no-daemon`）+ 嵌套 KVM（guest 日志里 `kvm-clock`、`Detected virtualization kvm`）。
- 首跑 **4/7**：`iscsi-engine-owned-lifecycle`、`tailscale-independent-package`、`recovery-material`、`bcachefs-smoke` 通过；`dhcp-relay`、`ad-dc`、`appliance-smoke` 失败。
- 三个失败**同一个根因**：`nixos/modules/atnas.nix` 里 `caddy.withPlugins` 的固定输出 hash 过时。失败的 run 连 store path 都没产出，只有 `.drv`。用一次性副本只改那一行 → 三项全过（`1 file changed`，仓库零改动），证明缺陷在 pin，不在环境或设备。
- 更深的诊断（`8fa1ebf6`）：不是"hash 随手过时"，而是 **hash 与 Go 补丁版本绑定**——`withPlugins` 是固定输出派生，`go mod vendor` 把当时的 Go 版本写进 `go.mod`，两个 nixpkgs pin 的产物只差这一行。修法是模块自己用 `builtins.fetchTarball` 钉住 nixpkgs，把 Go/caddy/xcaddy/插件解析与 hash 一起冻结；验收判据是"两个 Go 版本不同的 pin 必须产出同一 hash"。
- 修复后 **7/7** 首次全绿：`dhcp-relay` 634 s、`ad-dc` 112 s、`appliance-smoke` 497 s，均 exit 0 **且有 store path**（无 store path 不认 PASS）。
- 环境侧两个坑（WSL/single-user 产物，不是仓库缺陷）：安装器退出码 0 但实际失败（要显式 `build-users-group =` 空值）；`sandbox = false` 下 `/homeless-shelter` 被建出来后所有构建中止（改为 `sandbox = true`）。
- 明确没跑：`nix flake check`；`integration.yml` 端到端；aarch64；无 `checks.x86_64-linux.*` 属性的一批测试（`lanzaboote-qualification.nix`、`maintenance-web-test.py`、`recovery-inspect-test.py`、`performance-diagnostics-smoke.py`、`update-roots-test.py`）；HEAD 复跑 —— **记录停在 `8fa1ebf6`**，aarch64 与 HEAD 至今未复跑。
- 计时都是**热缓存**，不代表冷缓存 CI 的表现。门禁现状见 [`PROJECT.md`](PROJECT.md) §6。

## 6. 2026-12-10 · 品牌迁移方案（分析产物）

- 全仓取证：`atnas|Atnas|ATNAS` 命中 269 文件 / 5378 处；`/var/lib/atnas` 字面量 363 处；用户可见的 `Atnas`（区分大小写）748 处。
- 按"改名会炸多远"分 **26 组（A–Z）、五层 L0–L4**：L0 纯文案、L1 本机偏好、L2 单机可重建、L3 持久化状态/本机契约（必须别名或双写）、L4 对外或加密契约（改了丢数据/断网）。
- 当时最大的风险不是 `services.atnas`，而是 **nftables `table inet atnas`** 与 **NetworkManager profile 前缀 `atnas-`**：两者都在默认拒绝姿态下、都带自指判别式（表名同时写在基线、引擎事务与救援通道里；NM 前缀既是生成器又是"这些连接归我管"的判别式），单侧改动分别导致"升级后全端口断"与"网卡掉线"。
- 方案同时更正了当时 REBRAND 文档的七处失实/遗漏（`cargoHash` 技术前提错误、B7 并未真正完成、ISO 名与代码不符、cookie 迁移代价其实是 0 等）。教训是通用的一条：**文档不能跑在代码前面**；声称 ✅ 之前必须有能复跑的证据。
- 该方案随后被完整执行，因而不再作为"方案"保留。执行结果与"刻意不改"清单见 §7；规程见 [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §1。

## 7. 2026-12-11 · 品牌迁移执行：改了什么 vs 刻意不改

**已改名（用户可见面与安全相关契约）**

| 层 | 现状 |
|---|---|
| 产品名 | 界面、登录/启动页、`<title>`、侧栏 footer、分享页（唯一未登录可见页）、帮助页、上游外链全部 ATNAS；favicon 从上游牙齿图换成 ATNAS 单字母标 |
| NixOS 选项 | `services.atnas.*` 是正式名；`services.atnas.*` 保留 **20 个逐叶子** `mkRenamedOptionModule` 别名（父路径别名救不了叶子） |
| 配置名 | `#atnas` 与 10 个 `atnas*` 旧配置名指向同一个 `nixosSystem`；wrapper 模板同时暴露 `atnas` / `atnas` |
| systemd | 8 个常驻 unit 改为 `atnas-*`，各带 `aliases = [ "atnas-*.service" ]`（一个 unit、两个名字；不复制 unit，避免双启动） |
| nftables | `table inet atnas`。启动基线在**同一个 `nft -f` 事务**里 `destroy inet atnas` → 建 `inet atnas` → `destroy inet atnas`；引擎事务、DHCP relay、维护模式救援通道四处同批改完 |
| 会话 cookie | 登录只发 `atnas_session`；`atnas_session` 仍被接受（两者都在时新名优先）；显式清空的新名 cookie 不回落旧名；登出双清 |
| 安装介质 | 卷标 `ATNAS_INSTALLER`，命令 `atnas-install`，ISO 名 `atnas-*`，启动菜单与控制台横幅均为 ATNAS |
| 更新与遥测 | 默认更新源改为 `hnmrxz/atnas`；遥测默认关闭，端点只来自编译期 `ATNAS_TELEMETRY_URL`，未配置时即使打开设置也发不出去 |

**刻意不改（每条都有失败后果，不是遗漏）**

| 标识符 | 为什么 | 规范出处 |
|---|---|---|
| `/var/lib/atnas` + `StateDirectory=atnas` | systemd 拒绝在符号链接上设 StateDirectory（238）→ 事故 1 | [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §1 |
| crate / bin 名（`atnas-engine` 等） | `RUST_LOG` target 是 crate 名，改名会**静默丢日志**；改 crate 连带改 bin、ExecStart、store 路径 | [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §1 |
| NM profile 前缀 `atnas-` | 判别式与生成器互为前提，单侧改就掉线；用户看到的是接口名，不是 profile id | [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §1 |
| iSCSI IQN / NVMe-oF NQN | 发起端已配置的身份，改名 = 客户端掉盘；`2137-04` 是命名规范字段 | [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §1 |
| `systemd-creds` secret name | 改了已存密码**永久不可解密**（备份仓库密码、iSCSI CHAP），且静默失败 | [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §1 |
| hostname `atnas` / `atnas.local` 特判 | 内部 CA 的自动化策略名，改名要重签全部内部证书 | [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §1 |
| xattr `atnas-csi:*`、AD 组 `atnas-admins` | 写在 bcachefs 子卷/域内对象上，改名丢归属 | [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §1 |
| Prometheus 指标前缀、webhook JSON 键 | 消费者在外部（Grafana/告警/用户自填 URL），本期没有通知机制；webhook 只加不改 | 本表（决策记录） |
| flake input 名 `atnas` | 跨 release 的两步接力，顺序反了会自锁；本期不动 | 本表（决策记录） |
| 瞬时 unit、救援 unit、引擎源码里的旧 unit 名、`/etc/atnas-version`、localStorage 键 | 别名已让它们继续正确；localStorage 需双读一周期 | —— |

- 实测到的**别名边界**：`systemctl status/restart/is-active <旧名>` 与 `After=<旧名>` 都工作，但 **`journalctl -u <旧名>` 返回 "No entries"**（journald 只按规范名匹配，systemd 259）。因此排障与诊断文案必须用 `atnas-*`。
- 迁移单元 `atnas-migrate-state` 是 oneshot，**故意不** `before=nftables.service`（迁移失败不得让机器丢防火墙），决策表 `noop / adopt / already / migrate / conflict` 纯函数可测；`dir/dir` 冲突**拒绝**，绝不合并或挑选。
- 明确未做：`issue #12` 要求"每项附一次真实升级演练日志"，更正后规程下的**回滚重启本身**仍未演练（见 [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §7）；二进制缓存仍指 `atnas.cachix.org`（A3 / issue #11）；引擎源码里硬编码旧 unit 名与 cookie 文档串留待下一轮。

## 8. 2026-12-11 · 两次真机事故：证据与结论

设备 `192.168.118.128`，第 28 轮演练按当时的 runbook 执行；第 29 轮在执行"回滚"和"清孤儿表"时把设备弄下线两次。规程已重写，这里只留证据，**步骤一律看 [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md)**。

**升级前基线（第 28 轮）**：generations 30；`/var/lib/atnas` 是真实目录；`audit.log` 1535 行；`auth.json` / `settings.json` 有 sha256 基线；`nft list tables` 含 `inet atnas`；atnas-engine / sshd / caddy 全 active。

**事故 1 — 回滚后引擎起不来，全端口被 drop**

```
nixos-rebuild switch --rollback
  atnas-metrics.service: status=238/STATE_DIRECTORY
  switch-to-configuration exit 4
  → ping 通；22/443 全部 timeout；WebUI 502
```

- 根因链条：迁移把 `/var/lib/atnas` 换成指向 `/var/lib/atnas` 的软链 → 旧世代 `StateDirectory=atnas` 指向软链 → systemd 以 `238` 拒绝 → 旧引擎起不来 → **SSH 端口是引擎运行时加的**，基线 `policy drop` 把 TCP 全挡在外面。
- 更正：状态路径**不再改名**（`/var/lib/atnas` 是两代都认的真实目录）；迁移改为就地重建布局并**自愈**（发现旧路径是指向真实新路径的软链就把数据搬回来）；`adopt` 分支同样搬回，否则引擎读到空目录、数据看起来像丢了。
- 自愈逻辑的验收是 NixOS check `state-migration`：**22 条断言**，覆盖四种状态 + 自愈 + 冲突拒绝（"两边都是真实目录"必须非零退出、给 CONFLICT 诊断、两侧 `audit.log` 都不被覆盖、不写迁移标记）。

**事故 2 — 在远端删"孤儿" nftables 表，把正在生效的规则删了**

- 执行 runbook 的"手工 `nft delete table inet atnas`"后**连接立刻断**：跨世代时 `inet atnas` 与 `inet atnas` 两张表同时存在，删掉的那张正是当时生效的那张。
- 更正：**回滚不是热切，是重启**——引导器载入旧世代，只加载旧世代自己的 nftables 基线，因此没有孤儿表。跨表改名只能由某一代自己的基线事务在同一个 `nft -f` 里整体替换，**永远不要**在远端会话里手工删这两张表。

**更正后重新演练的结果**

```
重启（世代 29，迁移前）：  REAL-DIR、engine active、inet atnas、https 200
向前迁移到世代 31：        REAL-DIR、/var/lib/atnas 不存在（无软链）、
                          atnas-engine active（别名 atnas-engine 也 active）、
                          inet atnas、audit 1582 行、auth.json 哈希不变、https 200
代际清理：                31 → 5（引导菜单从 30 项降到 5 项）
迁移后门禁：              渲染 86、交互 75、验收 17 全过
```

**负向演练 4b（已执行）**：植入 `table inet atnas` + accept 链 + 一条 `tcp dport 59999` 规则 → `systemctl restart nftables` → 植入表与规则归零，`inet atnas` 的 input 链仍 `policy drop`。结论：让新基线清表是对的，手工删表是错的。

**负向演练 4a（未在设备上执行）**：需要停引擎并造出不存在的状态目录，失败会让设备停在半迁移状态；至今只由 NixOS check 覆盖。真机执行方式见 [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §4。

- 留下的两条硬约束（见 [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §1）：`StateDirectory=` 不能指向符号链接；跨防火墙表改名必须由某一代的基线事务整体替换。
- 教训：演练通过之前没经历过失败，就没有意义；而**照着过时的 runbook 执行**会让设备下线。所以过时的步骤不静默删除，而是隔离并标为不可执行（[`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §6，编号 DEP-1…DEP-5）。

## 9. 2026-12-11 · v0.1.2：第一个 tag

- 之前仓库**没有任何 tag**，但安装器会把 `atnas.url` 渲染成 `github:hnmrxz/atnas/v<workspace 版本>` → 每台新装设备都死在 `No commit found for SHA: v0.1.2`（HTTP 422）。也就是说 `INSTALL.md` 里那条安装命令当时必然失败。
- 解法不是改文档，而是**发布真实 tag**：`v0.1.2` 打在 `8c089953`，`build-iso.yml` 在构建前校验"tag 存在且指向被构建的 commit"，因此不会再产出"能构建、装不上"的镜像。
- 发布形态：`atnas-installer-<arch>.iso` + `SHA256SUMS`。GitHub 单资产上限 2 GiB，所以 v0.1.2 及更早是**分片资产**，下载后须按名称顺序合并。
- 那一轮 upload 还踩了一个自己的 bug：env 变量写成 `upload_files` 却读 `$UPLOAD_FILES`，构建与校验都过了、在上传步骤才失败；改为逐个资产上传 + 三次重试（一次 1.5 GiB 的 PUT 是最容易死于网络抖动的东西）。
- 同期 CI 第一次真实跑起来并全绿（合并 PR 的 push 会产生运行；直推 `main` 不产生——这个缺陷当时未查明机制，至今不作结论，见 [`CI-STATUS.md`](CI-STATUS.md)）。
- 明确未做：**没有在真机或虚拟机启动过**这个 ISO；当时所有记录都写"未验证启动"。

## 10. 2026-12-12 · v0.1.3 与 v0.1.4

- **v0.1.3**（tag 在 `e3be8a02`）：把安装镜像压进 **2 GiB 以内、单文件**，不再需要分片合并；镜像启动即 ATNAS（卷标、菜单、控制台横幅、`atnas-install`）。
- 为什么发新版本而不是移动 tag：发布工作流要求 tag 指向被构建的 commit；而移动一个已发布的 tag 会**悄悄改变已下载 ISO 将来装出来的东西**——这是不可接受的。
- **v0.1.4**（tag 在 `39ec5563`）：手机断点模型 + 平板分栏、i18n 棘轮覆盖整个已发布面（因此暴露了中文界面里的英文确认按钮）、第二轮 UI pass 且棘轮全部下降；R2.1 桌面门禁 **255 断言 / 27 流程，A1–A22 全过、0 skip**（记录在 [`DESKTOP.md`](DESKTOP.md)）。
- v0.1.4 发布时踩的坑：isolinux 的 grep 经 PowerShell 双引号 here-string 写入 workflow，`$` 被吞掉，verify 在**两个架构**上同时失败——两个好镜像一个都没发出去。修法是按字面重写，并且**发货前真的执行一遍**这个块，而不是只在脑子里推演。
- **已发布的双架构 ISO 中，x86_64 那个被真启动过**（2026-12-12）：下载已发布资产、sha256 与发布值逐字节一致 → `qemu-system-x86_64 -cdrom … -boot d -display none` → isolinux 菜单 `ATNAS / ATNAS v0.1.4 Installer` → 内核与 initrd 从 ISO 内加载 → VGA 截图（不是串口推断）显示：

```
### Welcome to ATNAS v0.1.4 (x86_64, legacy BIOS) ###
Run the installer with the "atnas-install" command!
[  OK  ] Started NixOS Installer
atnas-installer:~#
```

界面上没有任何 legacy 名称。完整日志见 [`CI-STATUS.md`](CI-STATUS.md) §"v0.1.4 安装器"。

- 明确未做（因此不得宣称）：没有在虚拟磁盘上跑完一次完整安装；没有物理硬件认证；aarch64 **未启动过**（只验证了镜像结构与卷标）。

## 11. 2026-12-11/12 · A1 桌面化（R0 → R2.1）

- 2026-12-11：桌面 shell + 窗口管理器 + 原语（R0/R1），随后 R2 把"桌面即工作区"落地——文件与应用成为窗口，登录直接落到桌面。R2 窗口契约（授权、会话、层级、Esc、门禁 DOM）在并行开发前冻结，见 [`DESKTOP.md`](DESKTOP.md)。
- 2026-12-12：R2.1 分两批出货——存储/备份/照片/下载/VM 作为窗口应用；手机断点与平板分栏；第二轮 UI pass 把通知移出工作区、把 dock 排除出窗口可占区域。
- 学到的两个教训：标题栏不是滚动面（窗口不能挂在 dock 下面）；门禁把"页面报错"当成成功过一次，所以桌面门禁现在断言的是**驱动引擎的动作**，不是"渲染出来了"。
- 明确不做：不把手机端做成缩小版桌面；浏览器 E2E 仍不在 CI 内（见 [`PROJECT.md`](PROJECT.md) §6、[`RISK-REGISTER.md`](RISK-REGISTER.md) R8）。

## 12. 仍然有效的一行约束

| 约束 | 规范出处 |
|---|---|
| `StateDirectory=` 不能指向符号链接；`/var/lib/atnas` 是唯一真实路径 | [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §1 |
| 回滚 = 重启进旧世代，不是 `switch --rollback` 热切；永远不要手工 `nft delete table`，表由世代自己的基线事务替换 | [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §3、§6 |
| 兼容别名是单向的：`journalctl -u <旧 unit 名>` 为空，排障用 `atnas-*` | 本文 §7 |
| 升级 / 回滚 / 部署只照规程执行，其它文档里的命令一律不作数 | [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) §0 |
| 安装器 ref 必须是"存在且指向被构建 commit"的 tag；已发布的 tag 不移动 | [`../INSTALL.md`](../INSTALL.md) |
| 门禁数字只看 [`PROJECT.md`](PROJECT.md) §6；历史数字必须带日期 | [`PROJECT.md`](PROJECT.md) §6 |
| T2 计时是热缓存；aarch64 与 HEAD 未复跑 | 本文 §5 |
| 没有硬件证据就不宣称硬件可用；验收以测试通过为准，不以菜单存在为准 | [`PROJECT.md`](PROJECT.md) §6、[`../CONTRIBUTING.md`](../CONTRIBUTING.md) |

## 13. 未做的事（按当时的边界，不是待办清单）

- **A0 / T3 硬件验证**：bcachefs 真盘生命周期、SATA 热插拔、IOMMU 分组、vfio-pci、SR-IOV —— 一条都没在物理靶机上执行过，issue #8 无证据。
- **T2**：HEAD 未复跑，aarch64 未测，`nix flake check` 从未执行。
- **品牌迁移**：ATNAS 自有二进制缓存未上线，且上游 `atnas.cachix.org` 已从 substituter 列表移除（issue #11，2026-12-13）；flake input 名未改；更正后的回滚重启未演练；`issue #12` 的演练交付物只覆盖正向迁移与重启。
- **发布**：完整安装流程没有在虚拟磁盘或物理机上跑完；aarch64 镜像未启动。
- **验收框架**：Playwright E2E 基线不存在；浏览器门禁是人工真机运行，不在 CI 内。

## 14. 本记录吸收了哪些文件

| 已删除的文档 | 仍然有价值的内容去了哪里 |
|---|---|
| `REBRAND.md` | 缺口状态与"改名/不改名"决策 → §7；两次事故的证据 → §8；发布阻断项现状 → §13；可执行规程本就由 [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) 承担 |
| `BRAND-MIGRATION-PLAN.md` | 方案已执行，方案本身不再保留；分组方法与最大风险 → §6；兼容决策 → §7 |
| `ACCEPTANCE-A0.5.md` | 验收口径与 A0.5 执行记录 → §4；门禁现状以 [`PROJECT.md`](PROJECT.md) §6 为准 |
| `BASELINE.md` | 代码来源、代码库地图、基线事实 → §2 / §3；能力现状以 [`FEATURE-PARITY.md`](FEATURE-PARITY.md)、风险以 [`RISK-REGISTER.md`](RISK-REGISTER.md) 为准 |
| `T2-INTEGRATION-REPORT.md` | T2 的 7 项检查、根因与"未跑清单" → §5；门禁现状以 [`PROJECT.md`](PROJECT.md) §6 为准 |
