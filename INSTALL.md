# ATNAS 安装

ATNAS 自带可启动安装介质：[Releases](https://github.com/hnmrxz/atnas/releases/tag/v0.1.4)
里的 `atnas-installer-x86_64.iso` 或 `atnas-installer-aarch64.iso`。

安装器写出的系统 flake 把输入钉在 `github:hnmrxz/atnas/v<engine/Cargo.toml 的版本>`
（当前即 `v0.1.4`），所以装上去的是**那个 tag 的代码，不是 `main`**。

| 资产 | 大小 | 说明 |
|---|---|---|
| `atnas-installer-x86_64.iso` | 1,401,028,608 B | 单文件，BIOS + UEFI |
| `atnas-installer-aarch64.iso` | 1,346,760,704 B | 单文件，UEFI |
| `*.iso.sha256`、`SHA256SUMS` | — | 校验值 |

> **每个架构只有一个资产。** 镜像控制在 GitHub 单资产上限（2 GiB）以内，不需要合并分片。
> v0.1.2 及更早的发布才是 `.part-01/.part-02` 形式；装旧版本时才需要按名称顺序 `cat` 合并。

---

## 一、写盘与启动

### 1. 下载并校验

```sh
sha256sum -c SHA256SUMS --ignore-missing
```

Windows 没有 `sha256sum` 时：

```powershell
certutil -hashfile atnas-installer-x86_64.iso SHA256
# 与 SHA256SUMS 里对应的值逐字节比对
```

### 2. 写入 U 盘

写的是**整块设备**，不是分区——写错了目标会丢掉那台机器上的一块盘：

```sh
sudo dd if=atnas-installer-x86_64.iso of=/dev/sdX bs=4M status=progress oflag=sync
```

Windows 用 Rufus 或 balenaEtcher，并选 **DD 镜像模式**（不是 ISO 模式）。

### 3. 启动

- **UEFI**：可以，但必须**关闭 Secure Boot**——这个介质没有签名，安装器会直接拒绝继续
  （`disable Secure Boot for the initial installation`）。
- **legacy BIOS**：x86_64 支持，实验性，同样没有 Secure Boot。

启动后在 `ATNAS` 菜单里回车。内核与 initrd 从 ISO 内部加载，控制台进入 live 环境并
**自动在 tty1 启动安装器**。如果你落在 shell 里，手动跑：

```sh
atnas-install
```

> 安装器是**纯文本控制台**，不是图形安装程序。装完后的管理界面才是浏览器里的 Web UI。

## 二、安装器怎么用

安装器先列出可写的整盘，再问两件事：装到哪块盘、用哪种分区模式。

### 两种模式

| 模式 | 布局 | 最低容量 | 什么时候用 |
|---|---|---|---|
| **whole**（1） | 整盘给系统 | 16 GiB | 推荐。系统与数据分盘，数据盘之后在 WebUI 里加 |
| **split**（2） | 50 GiB 系统分区 + 剩余空间留作未格式化的第三个分区 | 52 GiB | 只有一块盘，想先装系统、之后再从 WebUI 建 bcachefs |

**选中的整盘会被完全擦除。** 安装器会拒绝：非整盘设备、只读盘、已挂载或带活动 swap 的盘、
以及上面叠着 LVM/RAID/crypt 的盘。

### 启动模式

默认 `--boot-mode auto`，由你启动 live 环境的方式决定。装好后：

- **UEFI** 用 FAT32 EFI 分区 + systemd-boot
- **BIOS** 用小 GPT BIOS-boot 分区 + GRUB

所选模式写进 `/etc/nixos/nasty-installer-boot.nix`，系统更新会保留引导器。
**要换模式请重装**，不要改 WebUI 设置。

### 装完之后

控制台会打印 `Installation complete. Default WebUI login: admin / admin`，
并问你要不要现在设 root 密码（可选）。然后重启，拔掉 U 盘。

首次安装需要联网：目标机会从 GitHub 取这个 release，并让 Nix 从默认缓存取 nixpkgs
依赖；**ATNAS 自己的包在目标机上构建** —— 上游项目 `nasty.cachix.org` 的缓存不再被信任
（原因见 `nixos/binary-cache.nix` 与 issue #11），而 ATNAS 自有缓存尚未上线。
视网络与硬件，通常 15–40 分钟。

## 三、首次启动

浏览器打开 `https://<设备IP>`（首次是自签证书，接受即可），用 **admin** / **admin**
登录，随后强制改密。默认不开启 root 的密码 SSH。

安装器用 DHCP 配置网络；静态地址、桥接、VLAN 都在 WebUI 里改。

## 四、已知限制（请先读完再决定）

| 限制 | 具体是什么 |
|---|---|
| **没有硬件认证** | 镜像能构建、能发布、内容可核验，但**没有任何一台物理机通过认证** |
| **没有端到端安装记录** | 已发布的 x86_64 ISO 在 qemu 中启动到了安装程序（画面已抓取、资产 sha256 与发布值一致），但**没有人在磁盘上跑完一次真实安装** |
| **aarch64 未启动过** | 该架构的镜像已构建并发布（结构与卷标已核验），**没有启动过** |
| **不支持 Secure Boot** | 介质未签名；UEFI 安装前必须关掉 Secure Boot |
| **精简固件集** | 为了让镜像塞进单个资产，安装器只带**有线网卡与存储控制器**的固件。网卡/控制器需要其它 blob 的机器能启动但没有网络，也就装不了；装好的系统同样不带 `linux-firmware`，因此这不减少装后能力 |
| **没有自有二进制缓存** | 上游 `nasty.cachix.org` 已从信任列表移除；ATNAS 自有缓存未上线，因此 ATNAS 的包在目标机上构建（更慢，但没有第三方缓存能替换我们的产物） |
| **无硬件协议证据** | IOMMU/vfio/SR-IOV/热插拔在物理机上没有测试记录 |

> 因此**不要把 ATNAS 装到存放唯一数据的机器上**，也不要在生产环境部署。
> 关注这一点的话，[atnas/PROJECT.md](atnas/PROJECT.md) §6 与
> [atnas/CI-STATUS.md](atnas/CI-STATUS.md) 是数字与证据的出处。

---

## 五、介质在你的固件上启动不了？

用任意 64 位 Linux live 环境（SystemRescue / Ubuntu / Debian）装。安装器与 ISO 用的是
同一套 wrapper 和 release 输入，支持 SATA、NVMe、virtio 与 eMMC 整盘安装。

前置条件：root 权限、`curl`、可用互联网、可写的 `/nix`、一块会被擦除的目标盘。
live 环境若没有 Nix，先装官方单用户版（root 运行需要 `nixbld` 组与 `nixbld1..10` 用户）：

```sh
groupadd -r nixbld 2>/dev/null || true
for i in $(seq 1 10); do
  useradd -r -g nixbld -G nixbld -d /var/empty \
    -s "$(command -v nologin || echo /bin/false)" "nixbld$i" 2>/dev/null || true
done
curl -L https://nixos.org/nix/install | sh -s -- --no-daemon --yes
. /root/.nix-profile/etc/profile.d/nix.sh
```

确认固件模式与目标整盘，然后**先做 dry run**（校验固件模式、Secure Boot、目标盘安全性、
release 解析与 Nix 求值，**不写磁盘**）：

```sh
if test -d /sys/firmware/efi; then echo UEFI; else echo BIOS; fi
lsblk -dp -o NAME,SIZE,MODEL,SERIAL,TRAN,TYPE,MOUNTPOINTS

INSTALLER_REF=v0.1.4        # 换成你要装的 tag
DISK=/dev/nvme0n1

nix --extra-experimental-features 'nix-command flakes' run \
  "github:hnmrxz/atnas/${INSTALLER_REF}#installer" -- \
  --disk "$DISK" --mode whole --dry-run
```

dry run 通过后去掉 `--dry-run` 再执行一次。其余选项与 ISO 内安装器完全一致
（`--mode split`、`--boot-mode uefi|bios`、`--no-reboot`）。

> **发布必须打 tag。** 安装器把 `nasty.url` 钉到 `github:hnmrxz/atnas/v<版本>`；
> tag 不存在时 dry run 会在"解析 release"这一步以 `No commit found for SHA` 失败。
> `.github/workflows/build-iso.yml` 现在会在构建前校验 tag 存在且指向被构建的 commit，
> 因此不会再产出"能构建、装不上"的 ISO。

### aarch64 与 U-Boot

Odroid N2+ 之类的单板机可以通过主线 U-Boot 运行（U-Boot 向已安装系统提供 UEFI）。三个要点：

- **引导器放安装器不写的地方**：Amlogic 等 SoC 期望引导器位于启动设备前部，而那正是安装器
  写 GPT 的位置——把 U-Boot 放在 SPI flash、SD 卡或 eMMC 的 `boot0`。
- **启动模式**：U-Boot 经 extlinux 启动 live 系统时 `/sys/firmware/efi` 不存在，
  此时显式传 `--boot-mode uefi`，安装器会在回退路径 `EFI/BOOT/BOOTAA64.EFI` 布置
  systemd-boot，而不写 EFI 启动变量。
- **设备树与内存**：设备树认错就在 U-Boot 里设 `fdtfile`，或装完后在
  `/etc/nixos/nasty-installer-boot.nix` 设 `hardware.deviceTree.name`；
  4 GiB 及以下的板子本地编译容易 OOM，先加 swap 或用
  `NIX_CONFIG=$'max-jobs = 1\ncores = 2'` 限制并行。

---

## 六、只想参与开发

不要装 appliance。用 WSL2 / Linux 直接跑构建环境，见
[atnas/ENVIRONMENT.md](atnas/ENVIRONMENT.md)；门禁命令与当前数字见
[CONTRIBUTING.md](CONTRIBUTING.md)。
