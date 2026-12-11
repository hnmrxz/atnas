# ATNAS 常见问题

## ATNAS 和 NASty 是什么关系？

ATNAS 是**独立项目**，代码基础来自 NASty（commit `897e3a78`，GPL-3.0），导入时作为初始资料。

- **继承**：整个代码库（引擎、WebUI、NixOS 模块、测试）与 GPL-3.0 许可
- **不继承**：上游的产品身份、发布通道、遥测端点与自动更新源
- **不跟随**：不再与上游同步。历史已归一为单一初始提交，本项目独立演进
- **目标不同**：NASty 是个人主导的实验性项目；ATNAS 以**产品化**为目标——单 Web UI 管理一切，并对标 Proxmox VE / Synology DSM / 飞牛 fnOS / ZimaOS

导入的上游工程文档保留在 [docs/upstream/](docs/README.md)，作为风险登记册的证据存档，不改写。详见 [atnas/PROJECT.md](atnas/PROJECT.md)。

## 为什么基于 bcachefs 而不是 ZFS？

ZFS 经过长期考验，这没有争议。选择 bcachefs 的理由：

- **bcachefs 是 GPL**，与 Linux 原生契合；在 ATNAS 里你也不需要知道 DKMS 是什么
- **模型更简单**：一个 "filesystem" 就是一个文件系统，子卷就是目录，快照就是快照——没有 dataset、zvol、池中池、属性继承树
- **现代特性开箱可用**：分层（自动把冷数据迁到慢盘）、纠删码、在线修复——这些 ZFS 要么没有，要么需要第三方工具
- **活跃开发**

代价要说清楚：bcachefs 更年轻、验证更少。ATNAS 的立场是把它包进一个带完整数据保护纵深的产品里——**不承诺 bcachefs 原生 WORM**，不可变保护通过外部 PBS / 对象存储对象锁实现（见 [atnas/BASELINE.md](atnas/BASELINE.md) 能力矩阵中该项目前标记为 absent）。

## 为什么用 NixOS？

因为一台存储设备应该是一个可以整体更新、回滚、复现的原子单元。

- **原子更新**：`nixos-rebuild switch` 要么完全成功，要么什么都不改，没有"升级到一半"
- **回滚**：每次更新产生新 generation，出问题就引导回上一个
- **可复现**：整个系统由代码定义，同配置的两台机器一致
- **无包管理冲突**：依赖隔离，不会出现半夜 `pacman -Syu` 把你的存储引擎搞挂

传统 NAS 发行版（TrueNAS、OpenMediaVault）用 FreeBSD 或 Debian + 可变包管理。我们选 NixOS，理由很直接：**存储设备应该是更新时最后一个坏掉的东西**。

## 可以自己写 NixOS 配置吗？

可以。`cp /etc/nixos/custom.nix.example /etc/nixos/custom.nix`，然后加 WebUI 没暴露的设置——额外的 NixOS option、包、systemd unit，随便写。系统在 `custom.nix` 存在时自动 import，且**永不写入或覆盖**它，所以能跨重启与升级保留。需要覆盖模块已设的值时用 `lib.mkForce`（仅靠 import 顺序不会覆盖同优先级的定义）。用 `nixos-rebuild switch --flake /etc/nixos#nasty` 应用。语法或构建错误只会让本次重建失败——当前 generation 继续工作——修好再重建即可。

## ATNAS 现在能用于生产吗？

**不能。**

当前处于 A0 阶段，且有三个**发布阻断项**未解决：

1. 自动更新源仍指向上游 NASty（会把 ATNAS 改动覆盖掉）
2. 遥测仍上报到上游基础设施
3. 安装介质与二进制缓存仍指向上游

清单与状态见 [atnas/REBRAND.md](atnas/REBRAND.md)。

用于 homelab、开发与学习没问题；**不要**用来存放唯一一份不可替代的数据。

## 测试覆盖到什么程度？

以**可复核的执行记录**为准，不看菜单：

| 项 | 状态 |
|---|---|
| 引擎 Rust 测试 | ✅ **2141 passed / 0 failed**（10 个 target，WSL2 Ubuntu 24.04 / cargo 1.99.1，2026-12-11） |
| WebUI 类型检查 + 单测 | ✅ **0 error / 0 warning；2341 passed**（142 个文件，2026-12-11） |
| 依赖漏洞门禁 | ✅ `cargo deny check` 四项全 ok（`lettre` 0.11.26） |
| 上游 CI（基线 commit） | ✅ 18 个 check 全绿 —— **这是上游 `897e3a78` 的记录，不是本仓库的** |
| 本仓库 GitHub Actions | 🟡 push 触发从未投递；PR 与手动 dispatch 正常（见 `atnas/CI-STATUS.md`） |
| NixOS VM 集成测试（7 项） | 🟡 7/7 通过，但记录停在 `8fa1ebf6`（2026-12-10），未在 HEAD 复跑；aarch64 未测 |
| 硬件验证（IOMMU/vfio/SR-IOV/热插拔） | ⬜ 未执行（issue #8，无物理测试证据） |
| Kubernetes E2E / CSI 测试 | ⬜ 属上游生态仓库，ATNAS 侧未纳入门禁 |

> 数字口径：以 [`atnas/PROJECT.md`](atnas/PROJECT.md) §6 为准；本表是快照。

> 上游 FAQ 曾引用 170 个 Kubernetes E2E、362 个 CSI 单测等数字。那些测试位于**上游生态仓库**（`nasty-csi` 等），不在本仓库的 CI 里，ATNAS **不把它们算作自己的验收证据**。

## 支持哪些协议？

- **NFS** — Linux/Unix 文件共享
- **SMB** — Windows/macOS 文件共享
- **iSCSI** — 基于 TCP 的块存储
- **NVMe-oF** — NVMe over Fabrics，基于 TCP 的高性能块存储

四者均由同一 WebUI 与 API 管理。

## 快照和克隆与 ZFS 有何不同？

更简单。

在 bcachefs 里，**快照本身就是一个子卷**，是一等公民，不是父级的从属子节点。删掉父级，快照仍在——没有 "promote"、没有 "detach"、没有依赖链。

克隆就是可写快照：`bcachefs subvolume snapshot`（不带 `-r`）。即时、COW、完全独立。没有 clone mode，也不需要 send/receive 才能独立。

## 虚拟机与应用成熟吗？

能用，但都在早期阶段，这是 ATNAS 相对 Proxmox VE / ZimaOS 的主要差距所在。

- **VM** 用 QEMU/KVM，浏览器内 noVNC 控制台。能建虚拟机、挂 ISO、跑起来，但达不到 Proxmox 的水平
- **Apps** 跑在 Docker 上，可从 WebUI 部署单容器或完整 Compose 栈

两者都在活跃开发中。

## 能跑 Jellyfin 吗？

能。Jellyfin 作为 Docker Compose 应用运行，不需要 NixOS 经验。安全配置见 [docs/upstream/jellyfin.md](docs/upstream/jellyfin.md)（该文档为上游档案，路径与命名仍为上游）。

## 遥测怎么处理？

**当前是缺口。** 代码里的遥测默认端点仍指向上游 `nasty-telemetry.nasty-project.workers.dev`（`engine/nasty-engine/src/telemetry.rs:11`）。

ATNAS 的立场：在任何自有遥测端点建成之前，**应默认关闭并明确告知**。这件事记在 [atnas/REBRAND.md](atnas/REBRAND.md)，修复前不要在文档里宣称"ATNAS 遥测"。

## 如何参与？

见 [CONTRIBUTING.md](CONTRIBUTING.md)。价值最高的工作方向：

- **硬件验证** —— 需要一台 x86 + AHCI + 热插拔背板的机器，跑 [atnas/ACCEPTANCE-A0.5.md](atnas/ACCEPTANCE-A0.5.md) 第 4 节协议
- **授权与审计** —— [atnas/RISK-REGISTER.md](atnas/RISK-REGISTER.md) 里的 R1/R1b/R3 是当前最高优先级
- **NixOS VM 测试** —— 装 nix 后跑通 7 个 `checks`

## 名字怎么来的？

**AT**（作者/团队标识）+ **NAS**。比上游那个名字更直白一点。
