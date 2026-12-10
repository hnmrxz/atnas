# ATNAS 基线锁定与代码库地图

> 本文是 ATNAS 项目的**事实基准**。所有后续相位计划、缺口报告与验收结论均以本文的 commit 为准。
> 生成日期：2026-12-10。撰写方式：源码统计 + 实机执行记录，未执行的项已显式标注。

---

## 1. 代码来源与历史

| 项 | 值 |
|---|---|
| 唯一仓库 | https://github.com/hnmrxz/atnas |
| 代码来源 | NASty https://github.com/nasty-project/nasty |
| 导入的 commit | `897e3a78ebc31d5c419f4688d93b76760eca0102` |
| commit 日期 | 2026-12-07 15:18:22 +0100 |
| commit 标题 | Merge pull request #1102 from doctatortot/fix/serde-json-rustsec-2026-0649 |
| 导入时历史规模 | 3023 commits / 540 跟踪文件 / 6.30 MiB |
| 当前历史 | **单一初始提交**（已压缩，无上游祖先） |
| 历史保留 | 无。`main` 是唯一分支，压缩前的历史已丢弃 |
| 许可证 | GPL-3.0-only（`webui/package.json` 同） |

### 远端

```
origin    https://github.com/hnmrxz/atnas    # 唯一仓库
```

> 初始化阶段曾配置 `upstream` / `mirror` 两个只读远端用于评估与网页端比对，现已移除。**本项目不与上游同步**；导入时的上游代码只作为初期参考资料。
>
> 压缩前的历史**不再保留**（远端与本地均只有 `main`）。上游原始历史仍在 https://github.com/nasty-project/nasty 可查。

导入前该 commit 的上游 CI **18 个 check 全绿**（含 Engine fmt/clippy/test、bcachefs smoke），可作为导入代码质量的旁证。

---

## 2. 代码库地图

### 2.1 顶层

```
engine/    Rust workspace，10 个 crate（后端）
webui/     SvelteKit 前端（29 个路由页）
nixos/     NixOS 模块、打包、VM 测试
docs/      上游设计文档（ADR、plans、roadmap）
tests/     media-browser 专用 harness
scripts/   工具脚本
vendor/    swagger-ui
```

文件类型分布（tracked）：`.svelte` 132、`.ts` 126、`.rs` 121、`.md` 42、`.nix` 25。

### 2.2 后端 crate（engine/）

| crate | 职责 | 关键文件 |
|---|---|---|
| `nasty-engine` | **组合根**：JSON-RPC 分发、路由、会话、注册表、静态文件 | `main.rs`(5467 行)、`router/`(19 文件)、`registry/`、`auth*.rs` |
| `nasty-storage` | bcachefs 文件系统生命周期、设备动作、子卷、scrub | `filesystem.rs`、`subvolume.rs`、`scrub_scheduler.rs`、`external.rs` |
| `nasty-system` | 硬件、直通、网络、防火墙、更新、监控告警、UPS | `passthrough.rs`、`hardware.rs`、`network/nm.rs`、`update.rs` |
| `nasty-sharing` | SMB / NFS / iSCSI / NVMe-oF 导出 | `smb.rs`、`nfs.rs`、`iscsi.rs`、`nvmeof.rs` |
| `nasty-backup` | 备份作业、调度、恢复 | `jobs.rs`、`scheduler.rs`、`restore.rs` |
| `nasty-snapshot` | 快照 | `lib.rs` |
| `nasty-vm` | QEMU/KVM 控制（QMP） | `qmp.rs` |
| `nasty-apps` | Docker Compose 应用、Caddy TLS | `lib.rs`、`caddy.rs` |
| `nasty-metrics` | SMART / 内核 / 系统采集，Prometheus 导出 | `collect_*.rs`、`prometheus.rs` |
| `nasty-common` | 叶子 crate：cmd、jobs、jsonrpc、secrets、state | `lib.rs` 等 |

**依赖方向检查通过**：`nasty-common` 为叶子；领域 crate 仅依赖 `nasty-common`；`nasty-engine` 是唯一组合根；无环、无领域 crate 反向依赖 engine。唯一偏差 `nasty-system → nasty-apps`（TLS 策略寄居），低优先。

### 2.3 授权与审计链路（ATNAS 的核心改造面）

```
HTTP/WS/REST  →  validate_bearer (main.rs:2185-2222)
                    ↓ 构造 Session
              handle_rpc_request (router/mod.rs)
                    ↓
        中央角色门 declared_roles_match_effective_gate (router/mod.rs:2625)  ← 有双向测试不变量
                    ↓
        EndpointAccess 六值裁决 authorize_session (auth.rs:155-193)
                    ↓
        逐 arm 手工 require_root_equivalent (router/*.rs，45 处调用)      ← 无集合级断言（缺口）
                    ↓
        审计写入 audit.log (router/mod.rs:537-552) + audit_detail (:411-438)
```

- **`Role`**：`Admin | Operator | ReadOnly | User`（`auth.rs:71`）
- **`EndpointAccess`**：`Read | Mutation | UnscopedMutation | RootEquivalent | SelfService | PortalFiles`（`auth.rs:111`）
- **`MethodRole`**（注册表侧）：`Any | Operator | Admin` 仅 3 值（`registry/mod.rs:36`）
- 注册方法总数 **353**；`require_root_equivalent` 调用点 **45**

> 会话是服务端**不透明随机 token**（`auth.rs:1715`）+ 服务端会话表，**不是 JWT**。OIDC/WebAuthn 是登录方式，与 token 形态无关。所有涉及"JWT"的描述应以此更正。

### 2.4 前端（webui/src/routes，29 个 `+page.svelte`）

`alerts` `apps` `backups` `disks` `files` `filesystems` `firewall` `hardware` `help` `ingress` `licenses` `logs` `menu` `operations` `portal` `services` `settings` `share/[token]` `shares` `sharing` `subvolumes` `terminal` `tls` `update` `ups` `users` `vms` `vpn`

- 导航单一真源：`webui/src/lib/navigation.ts` 的 `NAVIGATION` 数组；三个侧栏渲染器共用，非三套定义。
- UI 原语：`webui/src/lib/components/ui/` 共 11 个（badge/button/card/chart/dialog/input/label/select/separator/table/tooltip）。**其中 Select/Table/Tooltip/Separator 引用数为 0**（实测），见 [UI-AUDIT.md](UI-AUDIT.md)。

### 2.5 NixOS 层

- 模块：`bcachefs.nix`、`linuxquota.nix`、`nasty.nix`(主)、`nasty-maintenance.nix`、`nasty-recovery.nix`、`nasty-secure-boot.nix`
- NixOS VM 测试（6 个）：`ad-dc.nix`、`appliance-smoke.nix`、`bcachefs-smoke.nix`、`dhcp-relay.nix`、`lanzaboote-qualification.nix`、`recovery-material.nix`

---

## 3. 宪章能力 × 基线实况矩阵

判定口径：**present** = 代码已在且属正常路径；**partial** = 有实现但存在明确缺口；**absent** = 未实现。
**「present」只是代码在，不等于验收通过** —— 见 `atnas/ACCEPTANCE-P0.md` 的证据要求。

| 相位 | 宪章能力 | 判定 | 证据 / 缺口 |
|---|---|---|---|
| P0 | bcachefs 建池/加盘/移除/evacuate/换盘 | **present** | `nasty-storage/src/filesystem.rs`：`device_add`(4527)、`device_remove`(4624)、`device_remove_preflight`(4601)、`device_evacuate`(4690)、`device_online`(4813)、`device_offline`(4838) |
| P0 | 防误格式化仍属池的盘 | **present** | 同上 4551-4559：检测到该盘是本池 offline member 时**拒绝 add**，提示改用 "Bring online"（上游 #472） |
| P1 | 统一导航 | **present** | `webui/src/lib/navigation.ts:71` |
| P1 | Admin/Operator/ReadOnly/User 四角色 | **present** | `auth.rs:71` |
| P1 | root-equivalent 仅 Admin | **partial** | 中心模型正确（`auth.rs:166`），但 **45 处手工调用不成集合**，且已发现漏登记（见 RISK-REGISTER R1） |
| P1 | 审计日志 | **partial** | `audit.log` JSONL、0600、无哈希链；`audit_detail` 每事件只留**一个**字段 |
| P1 | 破坏性操作二次确认 | **partial** | 服务端仅校验**调用方自填**的 `confirm_name`（`filesystem.rs:3284,7225`）；`DeviceActionRequest` 只有 `force: bool` |
| P1 | 任务中心（长任务进度/重试/日志） | **partial** | `nasty_system::Operation` + `system.operations.list` + `/operations` 页；**仅存储域**，无通用 `jobs.*` |
| P1 | 设计系统 | **partial** | 11 原语，但 4 个零引用；实测原生 `<button>` 231 vs `<Button>` 529、原生 `<input>` 226 vs `<Input>` 163、原生 `<select>` 117 vs `<Select>` **0**。详见 [UI-AUDIT.md](UI-AUDIT.md) |
| P2 | 设备生命周期全流程 UI | **present** | `filesystems/+page.svelte`：add:993 / remove:1016 / evacuate:1073 / online:1097 / offline:1107 |
| P2 | 子卷 grow-only | **present** | `nasty-storage/src/subvolume.rs` + `nasty-engine/src/subvol_rollback.rs` |
| P2 | 定时快照 / 保留策略 / scrub | **present** | `nasty-snapshot`、`scrub_scheduler.rs` |
| P2 | SMART / 池状态 / 告警 | **present** | `nasty-metrics`（12 个 fixture 覆盖 ATA/SAS/NVMe/RAID）、`alerts.rs`、`prometheus.rs` |
| P3 | IOMMU 分组 / vfio-pci | **present**（代码）| `nasty-system/src/passthrough.rs`；io iommu 43 / vfio 57 处引用。**无硬件验证证据** |
| P3 | SR-IOV | **partial** | 157 处引用，但 `nixos/tests` 命中 0；仅序列化/校验单测 |
| P3 | USB / PCIe 直通 | **present**（代码）| `passthrough.rs`、`hardware.rs` |
| P3 | 网卡管理 / VLAN / 桥接 | **present** | `network/nm.rs`、`network/layered.rs` |
| P4 | SMB / NFS / iSCSI / NVMe-oF | **present** | `nasty-sharing` 四个模块齐备 |
| P4 | 标准用户可写文件门户 | **present** | `user_files.rs` + `PortalFiles` + `/portal`；描述符式路径边界 `file_boundary.rs:193` |
| P4 | 分享链接（过期/密码） | **present** | `/share/[token]`、`guestshare.rs` |
| P4 | 远程访问（Tailscale/WireGuard） | **present** | 277 处引用；`tailscale.rs`、`/vpn` 页 |
| P4 | PWA / 移动端 | **absent** | `webui/static/` 只有 LICENSE/robots/THIRD-PARTY，**无 manifest.json、无 service worker** |
| P5 | 快照 + 恢复 | **present** | `nasty-snapshot`、`router/snapshot.rs`、`backup/restore.rs` |
| P5 | restic 外部备份 | **present** | 14 处 restic 引用 |
| P5 | **borg 备份** | **absent** | 全仓 0 命中 |
| P5 | **PBS（Proxmox Backup Server）集成** | **absent** | 全仓 0 命中 |
| P5 | 不可变/对象锁 | **absent** | 无实现；宪章要求"通过 PBS/对象存储侧实现"，当前无目标可挂 |
| P5 | 复制编排（本地→异地） | **partial** | 备份作业/调度在，无跨机复制层 |
| P6 | 首次启动向导 | **partial** | 存在 setup/onboarding 相关代码，需实机确认闭环 |
| P7 | Docker Compose 模板 / 应用 | **present** | `nasty-apps`、`compose_yaml_tests.rs` |
| P7 | OpenAPI | **present** | `registry/openapi.rs`、`/api/openapi.json`、`vendor/swagger-ui` |
| — | 存储后端 | **bcachefs 唯一** | `zfs` 全仓 1 处引用；宪章 P5"标准 ZFS/PBS 接管"路径**不适用**，灾备文档须改写 |

### 结论

宪章 P1–P5 的**大部分能力基线已具备**。按宪章原文"从零建设"执行，会产出与既有模块并行竞争的第三套实现。真正需要投入的是：**授权稳定性（P0-1）、验收证据机制（P0-2）、以及 P4/P5 的明确空白（PWA、PBS、borg、不可变保护）**。

---

## 4. 本机环境的硬约束（决定性）

| 工具 | 状态 | 影响 |
|---|---|---|
| `git` 2.x | ✅ | — |
| `node` / `npm` / `npx` | ✅ | WebUI 可构建、可跑单元测试 |
| `gh`（已认证 `hnmrxz`，scope `repo`） | ✅ | 可 fork/push |
| `cargo` / `rustc` | ❌ **缺失** | **1510 个 Rust 单测一个都跑不了** |
| `nix` | ❌ 缺失 | Nix 构建、6 个 NixOS VM 测试不可执行 |
| `pnpm` | ❌ 缺失 | 项目用 npm，非阻塞 |
| QEMU / KVM / bcachefs / IOMMU / vfio / SR-IOV | ❌ 不适用 | 硬件验证在 Windows 上**根本不可能** |

**因此**：宪章"所有对标能力以验收测试通过为准"在本机只能覆盖 WebUI 单元测试与类型检查。**任何硬件类验收结论都不允许在本机产出**，只能是待执行的协议。

---

## 5. 已被证伪的常见假设

| 假设 | 实测 |
|---|---|
| "基线是只读文件门户"（引自宪章对标表） | 否。写门户已具备（`PortalFiles` + `user_files.rs`） |
| "用 JWT" | 否。服务端不透明 token + 会话表（对吊销更有利） |
| "需要实现设备生命周期" | 否。后端 9 个 `device_*` 方法 + UI 五个动作齐全 |
| "需要实现 SMB/NFS/iSCSI/NVMe-oF" | 否。四个模块齐备 |
| "需要新建任务中心服务" | 慎。`nasty_system::Operation` + `/operations` 已在，且有设计文档 `docs/upstream/operations-control-center.md` |
| "P5 灾备走 ZFS 接管" | 不适用。基线是 bcachefs |
