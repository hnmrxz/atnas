<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="atnas/logo/atnas-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="atnas/logo/atnas-wordmark.svg" />
    <img src="atnas/logo/atnas-wordmark.svg" width="300" alt="ATNAS" />
  </picture>
</p>

<p align="center">
  <strong>一个 Web UI 管理一切的 NAS 系统。</strong><br>
  存储 · 虚拟化 · 共享 · 数据保护 · 硬件直通，统一入口
</p>

---

ATNAS 是构建在 **NixOS + bcachefs** 之上的 NAS 操作系统：把通用硬件变成存储设备，提供 NFS、SMB、iSCSI、NVMe-oF，并包含 KVM 虚拟化、Docker 应用、PCIe/USB 直通、快照与备份编排——全部从**一个 Web UI** 管理，系统更新原子化、可回滚。

<p align="center">
  <img src="images/atnas-login.png" width="620" alt="ATNAS 登录界面" />
</p>
<p align="center"><em>登录界面 · 部署在真实设备上实拍</em></p>

<p align="center">
  <img src="images/atnas-filesystems.png" width="820" alt="文件系统页面" />
</p>
<p align="center"><em>文件系统 · 已挂载的 bcachefs 池、scrub 与销毁入口</em></p>

<p align="center">
  <img src="images/atnas-dashboard.png" width="820" alt="仪表盘" />
</p>
<p align="center"><em>仪表盘</em></p>

| | |
|---|---|
| ![磁盘](images/atnas-disks.png) | ![共享](images/atnas-sharing.png) |
| ![设置](images/atnas-settings.png) | ![帮助](images/atnas-help.png) |

> 以上截图来自一台实际部署了本仓库代码的设备（见 [atnas/DEPLOYMENT.md](atnas/DEPLOYMENT.md)），非设计稿、非上游截图。

### 中文界面（设置 → 外观 → 语言）

<p align="center">
  <img src="images/atnas-filesystems-zh.png" width="820" alt="中文界面的文件系统页" />
</p>
<p align="center"><em>中文界面 · 文件系统页（含顶部告警横幅）</em></p>

<p align="center">
  <img src="images/atnas-dashboard-zh.png" width="820" alt="中文界面的总览页" />
</p>
<p align="center"><em>中文界面 · 总览：概览面板、服务状态、CPU/内存/存储小组件</em></p>

| | |
|---|---|
| ![中文共享](images/atnas-sharing-zh.png) | ![中文文件](images/atnas-files-zh.png) |
| ![中文启动器](images/atnas-menu-zh.png) | ![中文运维](images/atnas-operations-zh.png) |
| ![中文登录](images/atnas-login-zh.png) | ![中文设置](images/atnas-settings-zh.png) |
| ![中文磁盘](images/atnas-disks-zh.png) | ![中文访问控制](images/atnas-users-zh.png) |

> 语言在**设置 → 外观 → 语言**切换，立即生效、无需刷新，选择会保存在本浏览器。

能力对标：**Proxmox VE**（虚拟化与直通）、**Synology DSM**（数据保护纵深）、**飞牛 fnOS**（易用性）、**ZimaOS**（界面与容器体验）。

> **项目铁律：所有对标能力以验收测试通过为准，不以功能菜单存在为准。**
> 每项能力主张都必须指向可复核的执行记录（测试、CI 运行、命令日志）。没有证据的一律计为未通过。

## 项目状态

**相位口径（与 [`atnas/PROJECT.md`](atnas/PROJECT.md) §5 一致）**：

- **A0（基线评估与硬件验证）未闭合** —— 基线锁定 ✅，但**硬件验证零证据**（issue #8 已恢复为未完成）。
- **A0.5（授权与审计可判定性）主体完成** —— R1 / R1b / R3 / R4 已修复并有测试；R2 部分缓解。
- **当前工作面是 A1（统一 UI / RBAC / 审计）** —— 页面级权限已接线、桌面化 R0/R1 已落地、R2 契约已冻结。

> 门禁数字的**唯一来源**是 [`atnas/PROJECT.md`](atnas/PROJECT.md) §6（下表为 2026-12-11 快照）。
> CI 运行台账见 [`atnas/CI-STATUS.md`](atnas/CI-STATUS.md)。

| 门禁 | 结果 | 环境 |
|---|---|---|
| 引擎单元/集成测试 | ✅ **2141 passed / 0 failed**（10 个 target） | WSL2 Ubuntu 24.04 / cargo 1.99.1 |
| WebUI 类型检查 + 单测 | ✅ **0 错误 / 2172 passed**（135 个文件） | Windows + Node 24（任意环境可跑） |
| 依赖漏洞门禁 | ✅ `cargo deny check` 四项全 ok | 同上（`lettre` 升到 0.11.26） |
| NixOS VM 集成测试（7 项） | 🟡 **7/7 通过**，记录停在 `8fa1ebf6`（2026-12-10），未在 HEAD 复跑 | WSL2 嵌套 KVM |
| 真机部署 | ✅ **`192.168.118.128` 运行本仓库代码** | 见 [atnas/DEPLOYMENT.md](atnas/DEPLOYMENT.md) |
| E2E / 交互 / 桌面门禁 | 🟡 **86 / 75 / 84 条断言**，脚本在库内，**不在 CI 内**（需真机 + 口令） | `atnas/scripts/smoke-*.mjs` |
| GitHub Actions | 🟡 **push 触发从未投递**；PR 与手动 dispatch 正常 | 见 [atnas/CI-STATUS.md](atnas/CI-STATUS.md) |
| 硬件验证（IOMMU/vfio/SR-IOV/热插拔） | ⬜ 未执行 | 无实机，仅 WSL2 + VMware |

### 产品化状态

四个发布阻断项（`atnas/REBRAND.md` A 节）中**两个已解决**，一个被仓库缺 tag 卡住、一个依赖构建基础设施。

| 项 | 现状 | 位置 |
|---|---|---|
| **自动更新源** | ✅ 已指向 `hnmrxz/atnas`；上游 API URL、wrapper 模板、`nasty-sync` 正则一并改完 | `engine/nasty-system/src/update.rs` |
| **遥测** | ✅ 默认关闭且**未内置任何收集器**；端点需编译期 `ATNAS_TELEMETRY_URL` 显式提供 | `engine/nasty-engine/src/telemetry.rs` |
| **安装介质** | 🟡 安装器 ref 与 release 链接指向 ATNAS，ISO 名 `atnas-*.iso`；**但仓库没有任何 tag**，安装器默认解析 `v0.1.2` → 今天做全新安装会 422 失败；ISO 也未实际产出过 | `INSTALL.md`、`flake.nix` |
| **二进制缓存** | ❌ 仍是 `nasty.cachix.org` —— 需所有者建 ATNAS 自己的 cache 并配签名密钥（本环境无 Cachix 凭据，**不能声称已上线**） | `nixos/binary-cache.nix` |

详见 [atnas/REBRAND.md](atnas/REBRAND.md)（A 节）与 issue #11–#12。

### 当前进度一览（2026-12-11）

| 领域 | 状态 |
|---|---|
| 授权契约 | `x-nasty-access` **三值**，覆盖 **402/402** 个方法：`root_equivalent` **65** / `conditionally_root_equivalent` **6** / `role_based` **331**（2026-12-11 由本仓库二进制 `--dump-docs` 实测，见 [atnas/AUTHZ-MATRIX.md](atnas/AUTHZ-MATRIX.md)）；三张来源列表在 `registry/mod.rs`，守卫测试直接解析 Rust 源码做集合断言 |
| 审计 | 任意变更都可取证（键排序、递归脱敏、200 字节上限） |
| 中英双语 | **29 个页面全部汉化**（覆盖率棘轮 97 → 2）+ 库层文案 + **142 条引擎错误** + **63 条 HTTP 错误**精确映射，均有"漂移测试"保证字面量不被悄悄改掉 |
| UI 交互 | 移动端抽屉与底部动作栏、拖拽上传/移动、网格视图、首跑清单、可访问的进度播报、键盘菜单、**Ctrl+K 命令面板**、**桌面壳（R0/R1）** |
| 对标飞牛/群晖的功能 | **回收站**、**文件搜索**、**照片墙**、**下载管理器**（SSRF 防护、并发/大小/时长上限）、**通知历史**、**需要关注**面板 |
| 状态保持 | 仪表盘布局按用户存在服务端 |
| 已知风险 | [#18](https://github.com/hnmrxz/atnas/issues/18) 限定会话能看到多少整机信息（`system.disks` 序列号、`fs.dependents` 可指名兄弟文件系统），口径未定 —— **OPEN** |
## 能力

> 下列能力**已在基线代码中存在**。是否已达到"验收通过"，以 [atnas/BASELINE.md](atnas/BASELINE.md) 的能力矩阵与 [atnas/ACCEPTANCE-A0.5.md](atnas/ACCEPTANCE-A0.5.md) 的门禁为准。

### 存储
- **bcachefs** — 压缩、校验和、纠删码、分层、加密、O(1) 快照
- **文件共享** — NFS 与 SMB，含每共享 ACL 与 macOS Time Machine 目标
- **块存储** — iSCSI 与 NVMe-oF，每卷独立 target，可选 RDMA 传输（iSER、NVMe-oF/RDMA、NFS-RDMA）
- **子卷** — 文件系统/块子卷，各自配额、压缩、分层
- **快照与恢复** — 即时时间点副本、可写克隆、整子卷回滚、单文件/目录恢复
- **加密生命周期** — WebUI 内锁定/解锁加密文件系统，确认前列出受影响的 app/VM/共享/备份；可选 TPM2 密封密钥
- **文件门户** — 浏览、上传、编辑、重命名、复制、移动、批量管理；创建带密码/过期/下载次数限制的访客链接
- **备份** — 加密、去重、增量备份到本地、S3、SFTP、REST 或 Backblaze B2，按配置调度与保留；支持整快照恢复到全新机器
- **存储运维** — 定时 scrub、离线 fsck、设备 evacuate、reconcile、copy-GC，带实时进度与诊断

### 设备生命周期
- 在线加盘、移除、evacuate、bring online / take offline（re-attach 保留数据）
- 防误格式化：检测到该盘是本池的 offline member 时**拒绝 add**，提示改用 Bring online
- 协议感知的 ATA/SATA、NVMe、SAS/SCSI 健康监控与拓扑

### 虚拟化与直通
- **虚拟机** — QEMU/KVM，VNC 控制台，磁盘快照，USB 直通，桥接选择，inline 磁盘导入（qcow2/raw/img/vdi/vmdk，支持压缩）
- **硬件直通** — IOMMU 分组视图、USB 设备清单、跨重启保持的 vfio-pci 开关、SR-IOV 虚拟功能管理（每 VF 的 VLAN/MAC/trust/spoof-check）
- **网络桥接** — 为 VM 与 app 提供 L2 接入

### 应用与系统
- **Apps** — Docker 容器与 Compose 栈，私有仓库、HTTPS ingress、托管网络与启动顺序、可迁移持久数据、实时资源用量
- **Web 终端** — 内置 shell，带命令速查与诊断工具
- **网络** — 基于 NetworkManager，采用 confirm-or-rollback：改动暂存、应用，未及时确认则自动回滚，避免误配锁死
- **TLS** — ACME 自动证书（TLS-ALPN 与 DNS 挑战）
- **VPN** — 内置 Tailscale，一键接入
- **访问控制** — 角色权限（Admin/Operator/ReadOnly/User）、作用域 API token、OIDC 单点登录、WebAuthn/通行密钥、只读文件门户、追加式审计日志
- **防火墙** — 引擎托管 nftables，默认拒绝，支持按服务限定来源/网卡
- **UPS** — NUT 集成，断电优雅关机
- **原子更新** — 基于 NixOS，一键回滚到任一历史 generation
- **Secure Boot**（实验性）— 逐机选择性启用的 lanzaboote 启动链，带引导式注册向导

## 架构

| 组件 | 技术 | 理由 |
|---|---|---|
| Engine | Rust | 异步运行时，承载全部存储与系统操作 |
| Web UI | SvelteKit + TypeScript | 响应式界面 + WebSocket 实时更新 |
| OS | NixOS | 原子更新、回滚、可复现系统配置 |
| 文件系统 | bcachefs | 校验和、压缩、分层、快照、纠删码 |
| API | JSON-RPC 2.0 over WebSocket + 认证 REST/OpenAPI | 实时 UI 与外部集成 |

## 目录结构

```
engine/         Rust workspace —— 存储、共享、系统管理（10 个 crate）
webui/          SvelteKit 前端（27 个路由页）
nixos/          NixOS 模块、打包与 VM 测试
atnas/          ★ ATNAS 自有文档（基线、风险册、验收门禁、环境、治理）
docs/           ATNAS 文档；上游工程档案在 docs/upstream/
```

## 开始

安装流程见 [INSTALL.md](INSTALL.md)。**先读上文的「产品化状态」** —— 当前不应把 ATNAS 部署到生产环境。

## 文档

| 文档 | 内容 |
|---|---|
| [atnas/README.md](atnas/README.md) | 项目入口与当前状态 |
| [atnas/PROJECT.md](atnas/PROJECT.md) | 仓库治理、分支模型、A0–A7 相位、文档更新规则 |
| [atnas/BASELINE.md](atnas/BASELINE.md) | 基线锁定、代码库地图、能力 × 实况矩阵 |
| [atnas/RISK-REGISTER.md](atnas/RISK-REGISTER.md) | 风险登记册（已复核项与未验证项分开标注） |
| [atnas/ACCEPTANCE-A0.5.md](atnas/ACCEPTANCE-A0.5.md) | 验收口径、门禁分层、硬件验证协议 |
| [atnas/ENVIRONMENT.md](atnas/ENVIRONMENT.md) | 构建环境实测记录 |
| [atnas/REBRAND.md](atnas/REBRAND.md) | 品牌与上游耦合缺口清单 |
| [FAQ.md](FAQ.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [UPDATE.md](UPDATE.md) | 常见问题、贡献指南、手工更新恢复 |
| [docs/README.md](docs/README.md) | 文档分区说明（ATNAS 文档 vs 上游档案） |

## 来源与许可

ATNAS 基于 [NASty](https://github.com/nasty-project/nasty) 基线 `897e3a78` 分叉（hard fork），采用 GPL-3.0-only。

GPL-3.0-only。第三方许可见 [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md)。
