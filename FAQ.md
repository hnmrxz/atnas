# ATNAS 常见问题

## ATNAS 和 NASty 是什么关系？

ATNAS 是**独立项目**，代码基础来自 NASty（commit `897e3a78`，GPL-3.0），一次性作为初始资料导入。

- **继承**：整个代码库（引擎、WebUI、NixOS 模块、测试）与 GPL-3.0 许可
- **不继承**：上游的产品身份、发布通道、遥测端点与自动更新源
- **不跟随**：不再与上游同步，本项目独立演进
- **目标不同**：上游是个人主导的实验性项目；ATNAS 以**产品化**为目标——单 Web UI 管理一切，
  并对标 Proxmox VE / Synology DSM / 飞牛 fnOS / ZimaOS

代码里的标识符已统一到 `atnas`：crate 名（`atnas-engine` 等）、二进制、`/var/lib/atnas`、
`NASTY_*`→`ATNAS_*` 环境变量前缀。旧名只保留在回滚面：`nasty-*.service` unit 别名、
`services.nasty` 选项别名、`nasty_session` cookie、`x-nasty-*` 请求头，以及仍被接受的
`NASTY_*` 环境变量。逐条清单见 [HISTORY.md](atnas/HISTORY.md)。

导入的上游工程文档保留在 [docs/upstream/](docs/README.md)，作为风险登记册的证据存档，不改写。

## 为什么基于 bcachefs 而不是 ZFS？

ZFS 经过长期考验，这没有争议。选择 bcachefs 的理由：

- **bcachefs 是 GPL**，与 Linux 原生契合；在 ATNAS 里你也不需要知道 DKMS 是什么
- **模型更简单**：一个 filesystem 就是一个文件系统，子卷就是目录，快照就是快照——
  没有 dataset、zvol、池中池、属性继承树
- **现代特性开箱可用**：分层（自动把冷数据迁到慢盘）、纠删码、在线修复
- **活跃开发**

代价要说清楚：bcachefs 更年轻、验证更少。ATNAS 的立场是把它包进一个有数据保护纵深的产品里。
**不承诺 bcachefs 原生 WORM**：不可变保护要通过外部 PBS / 对象存储的对象锁实现。

## 为什么用 NixOS？

因为一台存储设备应该是一个可以整体更新、回滚、复现的原子单元。

- **原子更新**：`nixos-rebuild switch` 要么完全成功，要么什么都不改，没有"升级到一半"
- **回滚**：每次更新产生新 generation，出问题就引导回上一个（注意：回滚是**重启**，
  不是热切，见 [UPDATE.md](UPDATE.md)）
- **可复现**：整个系统由代码定义，同配置的两台机器一致
- **无包管理冲突**：依赖隔离，不会出现半夜 `pacman -Syu` 把你的存储引擎搞挂

传统 NAS 发行版用 FreeBSD 或 Debian + 可变包管理。我们选 NixOS 的理由很直接：
**存储设备应该是更新时最后一个坏掉的东西。**

## 可以自己写 NixOS 配置吗？

可以。`cp /etc/nixos/custom.nix.example /etc/nixos/custom.nix`，然后加 WebUI 没暴露的设置：
额外的 NixOS option、包、systemd unit，随便写。系统在 `custom.nix` 存在时自动 import，
且**永不写入或覆盖**它，所以能跨重启与升级保留。

需要覆盖模块已设的值时用 `lib.mkForce`——仅靠 import 顺序不会覆盖同优先级的定义。
用 `nixos-rebuild switch --flake /etc/nixos#atnas`（旧名 `#nasty` 也可用）应用。
语法或构建错误只会让本次重建失败，当前 generation 继续工作，修好再重建即可。

## 我的硬件能跑吗？

分三种情况，都别指望"认证列表"——**ATNAS 没有硬件兼容性认证**（[INSTALL.md](INSTALL.md) 有完整限制）。

| 你的机器 | 现在的情况 |
|---|---|
| **x86_64 物理机** | UEFI 或 legacy BIOS（后者实验性），**必须关 Secure Boot**。需要有线网卡；网卡/存储控制器若需要精简固件集之外的 blob，安装器能启动但没有网络，装不了 |
| **aarch64 单板机** | 镜像已构建并发布，但**从未启动过**；U-Boot 细节见 [INSTALL.md](INSTALL.md) |
| **虚拟机** | 可以用。已发布的 x86_64 ISO 本身就是先在 qemu 里启动到安装程序才敢写进文档的 |

直通类能力（IOMMU、vfio-pci、SR-IOV、热插拔）需要相应硬件支持，但**没有任何物理机测试记录**，
不要按"能用"来规划。

## ATNAS 现在能用于生产吗？

**不能。**

三条硬缺口：

1. **没有端到端安装记录** —— 安装器能在 qemu 里启动到安装程序、资产能被校验，
   但没有人跑完过一次真实安装
2. **没有硬件认证** —— 没有任何一台物理机通过测试，硬件协议（IOMMU/vfio/SR-IOV/热插拔）零证据
3. **没有自有二进制缓存** —— 上游 `nasty.cachix.org` 已从信任列表移除；ATNAS 的包因此要在本地构建（更慢），自建缓存见 `nixos/binary-cache.nix` 的选项

用于 homelab、开发与学习没问题；**不要**用来存放唯一一份不可替代的数据。
状态与数字见 [README.md](README.md)「项目状态」，证据台账见
[atnas/CI-STATUS.md](atnas/CI-STATUS.md)。

## 支持哪些协议？

- **NFS** — Linux/Unix 文件共享
- **SMB** — Windows/macOS 文件共享，含每共享 ACL 与 Time Machine 目标
- **iSCSI** — 基于 TCP 的块存储
- **NVMe-oF** — NVMe over Fabrics，基于 TCP 的高性能块存储

四者都由同一 WebUI 与同一套 JSON-RPC API 管理，可选 RDMA 传输。

## 快照和克隆与 ZFS 有何不同？

更简单。

在 bcachefs 里，**快照本身就是一个子卷**，是一等公民，不是父级的从属子节点。
删掉父级，快照仍在——没有 "promote"、没有 "detach"、没有依赖链。

克隆就是可写快照：`bcachefs subvolume snapshot`（不带 `-r`）。即时、COW、完全独立。
没有 clone mode，也不需要 send/receive 才能独立。

## 虚拟机与应用成熟吗？

能用，但都在早期阶段，这是 ATNAS 相对 Proxmox VE / ZimaOS 的主要差距所在。

- **VM** 用 QEMU/KVM，浏览器内 VNC 控制台。能建虚拟机、挂 ISO、跑起来，
  但达不到 Proxmox 的水平
- **Apps** 跑在 Docker 上，可从 WebUI 部署单容器或完整 Compose 栈，官方模板 **14 个**

两者都在活跃开发中。

## 为什么一进 WebUI 就是桌面？

因为 ATNAS 的目标是"一块屏幕管一切"，而一台 NAS 上要同时开的东西不止一个：
文件浏览、几个应用、一块存储的运维、一台虚拟机的控制台。桌面壳让它们各占一个窗口，
可以并排看，而不是在侧边栏里来回跳。

不想用桌面也没关系：桌面上的"经典"入口会回到侧栏布局，键盘和手机都能用
（手机是全屏应用模型 + 拇指栏，平板是平铺分屏，不是把 PC 桌面缩小）。

## 能跑 Jellyfin 吗？

能。Jellyfin 是 14 个官方应用模板之一，从 WebUI 的 Apps 页面一键部署，
不需要 NixOS 经验。安全配置可参考上游档案
[docs/upstream/jellyfin.md](docs/upstream/jellyfin.md)（该文档为上游档案，路径与命名仍为上游）。

## 遥测怎么处理？

**默认关闭，且这个构建里没有任何收集器。**

遥测端点是编译期变量 `ATNAS_TELEMETRY_URL`，未设置时为空，发送函数直接返回——
所以即使你在设置里把开关打开，也发不出去。这是刻意的：不做"默认开启、事后解释"这种事。

## 怎么获得支持？

没有商业支持，也没有 SLA。这是一个 0.1.x 阶段的独立项目。

- **问题与缺陷**：开 GitHub issue。带上版本（`engine/Cargo.toml`）、命令、日志原文
- **升级/回滚出问题**：先读 [UPDATE.md](UPDATE.md) 的两条铁律，再贴日志
- **安全问题**：不要先把细节公开，先联系仓库所有者

## 如何参与？

见 [CONTRIBUTING.md](CONTRIBUTING.md)。当前价值最高的三件事：

- **端到端安装** —— 在真机或虚拟磁盘上跑完 `atnas-install`，记录结果
- **硬件验证** —— 跑 [HISTORY.md](atnas/HISTORY.md) 第 4 节协议
- **浏览器门禁** —— 三道门禁需要真机 + 浏览器，把它们搬进 CI 是长期欠账

## 名字怎么来的？

**AT**（作者/团队标识）+ **NAS**。比上游那个名字更直白一点。
