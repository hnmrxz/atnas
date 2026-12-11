# ATNAS 安装

ATNAS 自带安装介质：[Releases](https://github.com/hnmrxz/atnas/releases/latest) 里的
`atnas-installer-x86_64.iso`（同一条 release 里还有 aarch64）。安装器渲染出的系统 flake
把 `nasty.url` 钉在 `github:hnmrxz/atnas/v<engine/Cargo.toml 的版本>`，所以装上去的是该
release 对应的代码，**不是 `main`**。

> **状态（v0.1.2）**：镜像可构建、已发布、内容可核验 —— ISO 9660、`nix-store.squashfs`
> 内的 `nixos-system` 闭包、以及与已上传资产一致的 `SHA256SUMS`。
> **尚未在真机上验证启动**，因此不宣称硬件认证。二进制缓存仍是上游 `nasty.cachix.org`
> （见 [atnas/REBRAND.md](atnas/REBRAND.md) A3）。

---

## 方式一：ISO 安装（推荐）

1. 从 [Releases](https://github.com/hnmrxz/atnas/releases/latest) 下载 `atnas-installer-x86_64.iso`
   与 `SHA256SUMS`
2. 校验：`sha256sum -c SHA256SUMS --ignore-missing`
   （Windows：`certutil -hashfile atnas-installer-x86_64.iso SHA256` 后与 `SHA256SUMS` 比对）
3. 写入 U 盘（**整盘设备**，不是分区）：
   `sudo dd if=atnas-installer-x86_64.iso of=/dev/sdX bs=4M status=progress oflag=sync`
4. 从 U 盘启动：UEFI，且**关闭 Secure Boot**（镜像未签名）
5. 按安装器提示选择要擦除的整盘（**该盘数据全部销毁**）
6. 浏览器打开 `https://<设备IP>`
7. 首次登录 **admin** / **admin**，随后强制改密

支持 UEFI 启动；在 x86_64 上实验性支持 legacy BIOS（无 Secure Boot）。请以你希望保留的模式启动安装器。
若 ISO 无法在你的固件上启动，见方式二。

> **镜像若以分片发布**：单条 release 资产不能超过 2 GiB，而安装镜像（squashfs 里含固件、
> qemu、docker 与整个系统闭包）正好在这个边界上。所以 x86_64 镜像是
> `atnas-installer-x86_64.iso.part-01`、`.part-02` 两片。按名称顺序合并后再写入：
>
> ```sh
> cat atnas-installer-x86_64.iso.part-* > atnas-installer-x86_64.iso
> sha256sum -c SHA256SUMS --ignore-missing      # 分片和合并后的镜像都会校验
> ```
>
> `SHA256SUMS` 同时列出分片与合并后的镜像，所以同一条命令校验你手上的那一种。

## 方式二：从任意 Linux live 环境安装

若 ISO 无法启动，用 SystemRescue / Ubuntu / Debian 等 live 环境安装。打包的安装器与 ISO 使用同一套机内 wrapper 与 release 输入，支持 SATA、NVMe、virtio 与 eMMC 整盘安装，无需手工构造分区名。

以你希望的模式启动 live 环境：UEFI（两种架构均支持），或 x86_64 上的 legacy BIOS。**首次 UEFI 安装必须关闭 Secure Boot**；BIOS 安装不支持 UEFI Secure Boot。

### 前置条件

- 可用的互联网连接
- 64 位 x86_64 或 aarch64 Linux live 环境
- root 权限、`curl`、用户管理工具、可写的 `/nix`
- 目标磁盘（**全部数据将被擦除**）

### 步骤

启动 live 环境并打开 root shell。确认固件模式与目标整盘：

```bash
if test -d /sys/firmware/efi; then echo UEFI; else echo BIOS; fi
lsblk -dp -o NAME,SIZE,MODEL,SERIAL,TRAN,TYPE,MOUNTPOINTS
```

若 live 系统未自带 Nix，先安装。官方单用户安装器以 root 运行时需要标准 `nixbld` 构建用户：

```bash
groupadd -r nixbld 2>/dev/null || true
for i in $(seq 1 10); do
  useradd -r -g nixbld -G nixbld -d /var/empty \
    -s "$(command -v nologin || echo /bin/false)" "nixbld$i" 2>/dev/null || true
done
curl -L https://nixos.org/nix/install | sh -s -- --no-daemon --yes
. /root/.nix-profile/etc/profile.d/nix.sh
```

安装器以 UEFI 模式安装，或在 x86_64 上以 legacy BIOS 模式（无 Secure Boot）安装。启动模式由你启动 live 系统的方式决定；`--boot-mode auto` 为默认，显式指定 `uefi` 或 `bios` 时必须与实际匹配。唯一例外是那些 U-Boot 以非 UEFI 方式启动 live、但向已安装系统提供 UEFI 的 aarch64 板卡，见下文。

先做 dry run。它会检查启动模式、Secure Boot、目标盘安全性、release 解析、wrapper 锁与 NixOS 求值，且**不修改磁盘**：

```bash
# 安装器 ref 指向 ATNAS 仓库的发布 tag。v0.1.2 已发布，且 tag 与 release 的 commit 一致：
INSTALLER_REF=v0.1.2        # 换版本时改成对应的 vX.Y.Z tag
DISK=/dev/nvme0n1

nix --extra-experimental-features 'nix-command flakes' run \
  "github:hnmrxz/atnas/${INSTALLER_REF}#installer" -- \
  --disk "$DISK" --mode whole --dry-run
```

> 安装器渲染出的 wrapper 会把 `nasty.url` 钉到 `github:hnmrxz/atnas/v<engine/Cargo.toml 的版本>`，
> 所以**发布必须打 tag**：tag 不存在时 dry run 会在"解析 release"这一步以
> `No commit found for SHA: vX.Y.Z`（GitHub API 422）失败 —— 这是 2026-12-11 CI 实际抓到的失败。
> `.github/workflows/build-iso.yml` 现在会在构建前校验该 tag 存在且指向被构建的 commit，
> 因此不会再产出"能构建、装不上"的 ISO。历史记录见 [atnas/CI-STATUS.md](atnas/CI-STATUS.md)。

dry run 通过后去掉 `--dry-run` 再执行一次。

`--mode split` 会创建 50 GiB 的 OS 分区，剩余空间留作未格式化的第三个分区。安装器为已安装系统使用 DHCP；首次启动后从 WebUI 配置静态网络。

重启后打开 `https://<设备IP>`，用 **admin** / **admin** 登录，首次登录强制改密。

### 说明

- 优先用 `--mode whole` 并配独立数据盘。
- 擦除前必须确认目标路径。已挂载、只读、活动 swap、以及叠加的 LVM/RAID/crypt 设备会被拒绝。
- 视网络与硬件，安装通常需 10–30 分钟。
- split 模式下分区 3 故意不格式化，首次启动后从 WebUI 创建 bcachefs。
- BIOS 安装使用小 GPT BIOS-boot 分区 + GRUB；UEFI 使用 FAT32 EFI 分区 + systemd-boot。安装器把所选模式写入 `/etc/nixos/nasty-installer-boot.nix`，使更新保留引导器。要换模式请重装，不要改 WebUI 设置。
- 首次安装需要访问 GitHub、Nix 缓存与 `nasty.cachix.org`（**仍是上游缓存**；ATNAS 自有缓存未上线，见 [atnas/REBRAND.md](atnas/REBRAND.md) A3 与 issue #11）。

### aarch64 板卡与 U-Boot

Odroid N2+ 等单板机可通过主线 U-Boot 运行，U-Boot 向已安装系统提供 UEFI。

- **引导器**：使用主线 U-Boot。经 `kexec` 把控制权交给主线内核的厂商引导器（如 Petitboot）可能在启动时挂起。
- **引导器位置**：Amlogic 等 SoC 期望引导器位于启动设备前部，而那里正是安装器写 GPT 的位置。请把 U-Boot 放在安装器不写的地方：SPI flash、SD 卡，或 eMMC 的 `boot0` 硬件分区。
- **启动模式**：若 U-Boot 经 extlinux 启动 live 系统，`/sys/firmware/efi` 不存在。此时传 `--boot-mode uefi`，安装器会在回退路径 `EFI/BOOT/BOOTAA64.EFI` 布置 systemd-boot 而不写 EFI 启动变量（U-Boot 无法存储）。
- **设备树**：若 U-Boot 传了错误的设备树，在 U-Boot 环境设置 `fdtfile`，或安装后在 `/etc/nixos/nasty-installer-boot.nix` 设置 `hardware.deviceTree.name`（例如 `"amlogic/meson-g12b-odroid-n2-plus.dtb"`）。
- **内存**：4 GiB 及以下的板卡若本地构建包可能耗尽内存。安装前加 swap，或用 `NIX_CONFIG=$'max-jobs = 1\ncores = 2'` 限制并行构建。

---

## 开发环境安装（推荐用于当前阶段）

现在要参与 ATNAS 开发或跑测试，**不要**装 appliance，直接用 WSL2/Linux 构建环境：

见 [atnas/ENVIRONMENT.md](atnas/ENVIRONMENT.md)。当前实测（2026-12-11）：`cargo test --workspace --all-targets` → **2141 passed / 0 failed**（10 个 target）、`cargo fmt --all -- --check` rc=0、`npm run check` → 0 error / 0 warning、`npx vitest run` → **2341 passed**（142 个文件）。数字口径以 [atnas/PROJECT.md](atnas/PROJECT.md) §6 为准。
