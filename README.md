<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="atnas/logo/atnas-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="atnas/logo/atnas-wordmark.svg" />
    <img src="atnas/logo/atnas-wordmark.svg" width="300" alt="ATNAS" />
  </picture>
</p>

<p align="center">
  <strong>把一台通用机器变成 NAS 的操作系统，一个 Web UI 管到底。</strong><br>
  存储 · 虚拟化 · 共享 · 数据保护 · 硬件直通
</p>

---

ATNAS 是构建在 **NixOS + bcachefs** 之上的 NAS 操作系统：把通用硬件变成存储设备，
提供 NFS、SMB、iSCSI、NVMe-oF，并包含 KVM 虚拟化、Docker 应用、PCIe/USB 直通、
快照与备份编排——全部从**一个 Web UI** 管理，系统更新原子化、可回滚。

登录进去是一张**桌面**：文件、应用、存储、虚拟机各是一个窗口，手机和平板各有自己的布局；
不想用桌面就切回经典侧栏。界面中英双语，语言在设置里切换，立即生效。

当前版本 **0.1.4**，安装介质是 [Releases](https://github.com/hnmrxz/atnas/releases/latest)
里 x86_64 与 aarch64 各一个 **小于 2 GB** 的 ISO。

## 适合谁

- 想让一台自攒机器同时当文件服务器、虚拟机宿主和容器平台的人
- 需要 NFS/SMB/iSCSI/NVMe-oF 与快照、备份，但不想维护一堆手工配置的人
- 愿意读文档、能接受「还在 0.1.x」的早期用户

**不适合**：把唯一一份不可替代的数据放在上面的人（原因见下方「项目状态」）。
生产环境请等硬件验证与端到端安装记录补齐之后。

## 能力

| 领域 | 能力 |
|---|---|
| **存储** | bcachefs（压缩、校验和、纠删码、分层、加密、O(1) 快照）；在线加盘/移除/evacuate；协议感知的 ATA/SATA、NVMe、SAS 健康与拓扑 |
| **共享** | NFS、SMB（含每共享 ACL、macOS Time Machine 目标）、iSCSI、NVMe-oF，可选 RDMA 传输 |
| **数据保护** | 快照、可写克隆、整子卷回滚、单文件恢复；WebUI 内锁定/解锁加密文件系统（可选 TPM2 密封）；加密去重增量备份到本地/S3/SFTP/REST/B2 |
| **虚拟化** | QEMU/KVM + 浏览器内 VNC 控制台、磁盘快照、USB 直通；IOMMU 分组、vfio-pci 开关、SR-IOV 虚拟功能管理 |
| **应用** | Docker 单容器与 Compose 栈、**14 个官方模板**、私有仓库与 HTTPS ingress、持久数据可迁移、实时资源用量 |
| **界面** | 桌面壳 + 窗口管理（拖动、缩放、最大化、任务栏、Dock）、手机/平板布局、**36 个路由页**、Ctrl+K 命令面板、中英双语、深色模式 |
| **系统** | NetworkManager 的 confirm-or-rollback 网络改动、ACME 证书、内置 Tailscale、nftables 防火墙、NUT 掉电保护、原子更新与回滚、Web 终端 |
| **访问控制** | 角色（Admin/Operator/ReadOnly/User）、作用域 API token、OIDC 单点登录、WebAuthn/通行密钥、页面级权限、追加式审计日志 |

能力对标 Proxmox VE（虚拟化与直通）、Synology DSM（数据保护纵深）、飞牛 fnOS（易用性）、
ZimaOS（界面与容器体验）。

> **项目铁律：所有对标能力以验收测试通过为准，不以功能菜单存在为准。**
> 每项主张都必须指向可复核的执行记录（测试、CI 运行、命令日志）。没有证据的一律计为未通过。

## 界面

> 除登录页（自 v0.1.2 起未变）外，下面这些图截取自 **v0.1.4** 的真机部署（构建 `25284de1`，1576×861 视口，中文界面）。
> 登录后落在全屏桌面；侧栏布局是显式的「经典管理模式」；手机（<640px）与平板（640–1024px）
> 各有一套布局（全屏应用栈 / 平铺分屏），截图只覆盖桌面宽度。

<p align="center">
  <img src="images/atnas-login-zh.png" width="640" alt="ATNAS 登录界面" />
</p>
<p align="center"><em>登录页</em></p>

<p align="center">
  <img src="images/atnas-dashboard-zh.png" width="860" alt="总览页：概览面板、服务状态与资源小组件" />
</p>
<p align="center"><em>总览：概览面板 + 服务状态 + CPU/内存/存储小组件（中文界面）</em></p>

<p align="center">
  <img src="images/atnas-desktop-zh.png" width="860" alt="桌面：全屏工作区、图标网格与底部程序坞" />
</p>
<p align="center"><em>桌面：登录后的落地页。全屏工作区 + 图标网格 + 底部程序坞，「经典管理模式」仍可一键切回侧栏布局</em></p>

| | |
|---|---|
| ![文件系统](images/atnas-filesystems-zh.png) | ![共享](images/atnas-sharing-zh.png) |
| ![磁盘](images/atnas-disks-zh.png) | ![设置](images/atnas-settings-zh.png) |

## 60 秒开始

1. 从 [Releases](https://github.com/hnmrxz/atnas/releases/latest) 下载
   `atnas-installer-x86_64.iso` 与 `SHA256SUMS`
2. `sha256sum -c SHA256SUMS --ignore-missing`
3. 把 ISO 写到**整块** U 盘，从 U 盘启动（**关掉 Secure Boot**），安装器会自动出现在控制台
4. 装完打开 `https://<设备IP>`，首次登录 **admin** / **admin**，随后强制改密

> 这里的"60 秒"是**到安装器界面**的四步。真正装完视网络与硬件 **15–40 分钟**：ATNAS 的包
> 在目标机上构建（没有自有二进制缓存，见 [INSTALL.md](INSTALL.md) 与 issue #11）。
> 各条出口判据的现状见 [atnas/STATUS.md](atnas/STATUS.md)。

完整流程（两种安装模式、盘选择、aarch64、回滚）见 [INSTALL.md](INSTALL.md)。

## 项目状态

版本号取自 `engine/Cargo.toml`，下表是最近一次实测的快照（2026-12-12）。
口径与更新责任见 [atnas/PROJECT.md](atnas/PROJECT.md) §6。

| 项 | 现状 |
|---|---|
| 版本 | **0.1.4** |
| 代码规模 | **10** 个 Rust crate · **36** 个路由页 · **14** 个官方应用模板 · **407** 个 JSON-RPC 方法（全部带 `x-atnas-role` 与 `x-atnas-access`） |
| 引擎测试 | ✅ **2174 passed / 0 failed**（`cargo test --workspace --all-targets`，10 个 target） |
| WebUI 测试 | ✅ **164 files / 2726 tests**；`svelte-check` 0 error / 0 warning |
| 浏览器门禁 | 🟢 `smoke-e2e` **86** 条断言 · `smoke-interactions` **hermetic 栈上 55 条 / 6 流程**（`files-menu`、`delete-undo` 需要挂载文件系统，门禁打印 `PARTIAL` 而不是 `PASS`）已进 CI（`browser-e2e.yml` 的 hermetic job，**PR 命中路径与 main push 都会跑**）；🟡 `smoke-desktop` **36 流程**（最近一次整套运行记录为 358 条断言，A1–A31）需要真机——它开窗、建目录、跑安装向导、mint readonly 探针账号，都要挂载文件系统，**本提交未测量** |
| 发布介质 | ✅ [v0.1.4](https://github.com/hnmrxz/atnas/releases/tag/v0.1.4)：`atnas-installer-x86_64.iso` 1,401,028,608 B、`atnas-installer-aarch64.iso` 1,346,760,704 B，每架构**单个资产**（< 2 GB），另附 `.sha256` 与 `SHA256SUMS` |
| 安装器实机证据 | ✅ 已发布的 x86_64 ISO 在 **qemu** 中启动到安装程序（从 VGA 画面读取，非串口推断）：`### Welcome to ATNAS v0.1.4 (x86_64, legacy BIOS) ###`、`Run the installer with the "atnas-install" command!`、`[ OK ] Started NixOS Installer`、`atnas-installer:~#`。下载资产的 sha256 与发布值逐字节一致 |
| 尚未验证 | ⬜ 完整安装到磁盘 · 物理硬件 · aarch64 启动 · 硬件协议（IOMMU/vfio/SR-IOV/热插拔，无物理证据） |
| 二进制缓存 | 🟡 上游 `nasty.cachix.org` 已从信任列表移除（#11）；ATNAS 自有缓存未上线，ATNAS 的包在目标机/CI 本地构建 |

**结论：还不能用于生产。** 安装器能被启动、能被校验，但没有人跑完过一次真实安装，
也没有任何一台物理机通过认证。用于 homelab、开发与学习没问题，
**不要**用来存放唯一一份不可替代的数据。

## 架构

| 组件 | 技术 | 理由 |
|---|---|---|
| Engine | Rust | 异步运行时，承载全部存储与系统操作 |
| API | JSON-RPC 2.0 over WebSocket + 认证 REST/OpenAPI | 实时 UI 与外部集成 |
| Web UI | SvelteKit + TypeScript | 响应式界面，桌面/平板/手机同一份代码 |
| OS | NixOS | 原子更新、回滚、可复现的系统配置 |
| 文件系统 | bcachefs | 校验和、压缩、分层、快照、纠删码 |

## 仓库结构

```
engine/         Rust workspace —— 存储、共享、系统管理（10 个 crate）
webui/          SvelteKit 前端（36 个路由页）
nixos/          NixOS 模块、打包与 VM 测试
atnas/          ATNAS 自有工程文档（治理、门禁、风险册、桌面/国际化记录）
docs/           docs/upstream/ = 只读的上游工程档案，见 docs/README.md
```

## 文档

| 文档 | 内容 |
|---|---|
| [INSTALL.md](INSTALL.md) | 下载、校验、写盘、启动、两种安装模式、已知限制 |
| [UPDATE.md](UPDATE.md) | 升级、回滚（回滚是重启，不是热切）、绝对不能做的事 |
| [FAQ.md](FAQ.md) | bcachefs、硬件兼容、支持范围、为什么是桌面 |
| [CHANGELOG.md](CHANGELOG.md) | 每个版本实际改了什么 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 分支与 PR、必须通过的门禁、会绊倒你的棘轮 |
| [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md) | 第三方依赖与许可 |
| [docs/README.md](docs/README.md) | `docs/upstream/` 与 `atnas/` 的分工 |
| [atnas/README.md](atnas/README.md) | 工程文档入口：相位、基线、风险册、门禁明细 |

## 来源与许可

ATNAS 是独立项目，代码基础来自 [NASty](https://github.com/nasty-project/nasty)
基线 `897e3a78`（GPL-3.0），作为初始资料一次性导入，**不与上游同步**。
代码标识符已统一到 `atnas`（crate/二进制名、`/var/lib/atnas`、`ATNAS_*` 环境变量）；
旧名只保留在回滚面：`nasty-*.service` unit 别名、`services.nasty` 选项别名、`nasty_session`
cookie、`x-nasty-*` 头，以及仍被接受的 `NASTY_*` 环境变量。逐条理由见 [HISTORY.md](atnas/HISTORY.md)。

GPL-3.0-only。第三方许可见 [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md)。
