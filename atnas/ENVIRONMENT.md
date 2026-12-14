# ATNAS 环境（构建机 + appliance 运行面）

> 本文记录**实测**的环境，不是建议清单。两条线分开写：
> **构建机**（WSL2，产出 T1/T2 门禁）与 **appliance 运行面**（unit、状态目录、环境变量、
> 端口、外部命令）。
>
> 判定原则：写"已验证"的必须能复现；没跑过的写"未验证"。
> 路径与变量都对着 `nixos/modules/*.nix` 与 `engine/` 源码核过；核法写在每节末尾。

---

## 1. 构建机：用 WSL2，不用 VMware（至少现在）

| 层级 | 需要什么 | WSL2 | VMware | 物理机 |
|---|---|---|---|---|
| **T1 引擎门禁**（fmt/clippy/test） | Rust 1.99.1 + cc + libssl + **jq** | ✅ 已跑通 | ✅ | ✅ |
| **T2 NixOS VM 测试**（`checks`） | nix + `/dev/kvm` + 30–60 GB | ✅ `/dev/kvm` 已确认存在 | ✅ | ✅ |
| **T3 硬件验证**（IOMMU/vfio/SR-IOV/真实 SATA 热插拔） | 真实 PCIe 拓扑 + 真实背板 | ❌ | ❌ VMware Workstation 无 PCI 直通 | ✅ 唯一可选 |

**关键判断**：T2 能在 WSL2 里跑，因为 NixOS VM 测试启动的是 **QEMU 里的 NixOS 内核**，
不依赖 WSL 内核是否支持 bcachefs。WSL2 的 `/dev/kvm` 已实测存在，所以
`nix build .#checks.x86_64-linux.*` 这条路是通的。

**VMware 的定位**（不是替代，是补充）：跑一个真实 NixOS appliance 手动点 WebUI；
通过虚拟机增删磁盘模拟 udev add/remove。它做不到 T3 —— Workstation 不提供 PCI 直通。

## 2. 宿主与 WSL 实况（已核，2026-12-10）

| 项 | 值 |
|---|---|
| Windows | 10 Pro / build **26300** / DisplayVersion 26H2（`ProductName` 是 Win11 的已知遗留字段） |
| CPU / RAM | 16 逻辑核 / 31.8 GB |
| 虚拟化 | `HypervisorPresent = True`；`HvHost` 服务 Running |
| WSL | 已预装 3.0.3.0，内核 `6.18.54.1-microsoft-standard-WSL2`，默认版本 2 |
| 发行版 | Ubuntu-24.04（`wsl --install -d Ubuntu-24.04 --no-launch`，无 OOBE 交互） |
| 发行版内 | 16 核 / 15 GB 可见；磁盘 1007 GB，可用 955 GB |
| **bcachefs** | ❌ 不在 WSL 内核里（`grep -c bcachefs /proc/filesystems` = 0） |
| **`/dev/kvm`** | ✅ 存在（`crw-rw---- root:kvm 10,232`） |

> WSL 内核没有 bcachefs **不影响** T2（那些测试跑在 QEMU 内核里）。但不要在 WSL 里
> 直接 `mount -t bcachefs`。

## 3. 工具链（与上游 pin 对齐）

| 工具 | 版本 | 对齐依据 |
|---|---|---|
| rustc / cargo | **1.99.1** | `rust-toolchain.toml` `channel = "1.99.1"`；`ci.yml` `dtolnay/rust-toolchain@1.99.1` |
| node | **22**（实机 v22.24.0） | `ci.yml` `node-version: '22'` |
| npm | 10.9.9 | — |
| cc | 13.3.0（Ubuntu 24.04） | — |
| jq | **1.7** | 见 §4，**必需** |
| bash / gawk / coreutils | 5.2.21 / 5.2.1 / 9.4 | 与 ubuntu-latest 同级 |

## 4. 踩过的坑：缺 `jq` 会让 2 个测试假失败

**现象**：`cargo test --workspace` → `atnas-system` lib **465 passed / 2 failed**：

```
update::tests::esp_preflight_refuses_only_when_missing_boot_files_do_not_fit
update::tests::rollback_removes_only_candidate_esp_copies
```

**排查**：这两个测试执行从 `update.rs` 抽取的 bash 脚本。`bootspec_boot_files()` 用 **`jq`**
解析 `boot.json`：

```bash
bootspec_boot_files() {
    jq -r '."org.nixos.bootspec.v1" | .kernel, .initrd' "$1/boot.json"
}
```

WSL 的 Ubuntu 基础镜像**不含 jq**。`jq` 不存在时该函数静默返回空 → `check_esp_space` 的
`need_kib` 停在 1024（永不拒绝）、`remove_candidate_esp_copies` 的循环体为空（永不删除）→
恰好产生上述 2 个失败。

**证明链条**：上游 CI 基线全绿 → `apt-get install jq` 后仅重跑这 2 个测试 → 均 ok →
全量重跑 0 failed。

**结论**：基线无缺陷；是环境缺 `jq`。**这 1 个包是 T1 门禁的硬依赖。**
同类风险见 [RISK-REGISTER.md](RISK-REGISTER.md) R8 的"测试依赖宿主机外部命令"。

> appliance 上不受影响：`jq` 在 `environment.systemPackages` 里，升级事务脚本通过
> `/run/current-system/sw/bin` 拿到它。

## 4.1 从外部重建 appliance 配置会失败（2026-12-13 实测）

`nixos-rebuild switch --flake github:hnmrxz/atnas#atnas` 在登录机器上**必然失败**：

```
error: Failed assertions:
- The 'fileSystems' option does not specify your root file system.
```

`nixosConfigurations.atnas` 是**安装器**用的配置，磁盘布局（`fileSystems`、`boot.loader`）
由安装器写进目标机 `/etc/nixos` 的硬件配置提供。要在活体机器上升级，正确做法是：

```bash
cd /etc/nixos        # 这里才有 hardware-configuration.nix
nixos-rebuild switch --flake .#atnas
```

同理，想"从外部"量一次安装耗时，不能拿这个配置直接构建；要么真做一次安装，要么在
`/etc/nixos` 的 wrapper 里改 ref 后再切换（那是升级路径，不是安装路径）。

## 5. 一键重建

```bash
# Windows（PowerShell，普通权限即可）
wsl --install -d Ubuntu-24.04 --no-launch

# WSL 内（root）—— 脚本随仓库版本化
bash atnas/scripts/setup-wsl.sh     # build-essential/pkg-config/libssl-dev/curl/git/rustup 1.99.1/node 22
apt-get install -y jq               # ← 关键，见 §4（脚本故意不含）
```

**仓库必须放在 Linux 文件系统内**（`~/atnas`），不要放 `/mnt/e`：

```bash
git -c core.autocrlf=false clone /mnt/e/atnas/atnas ~/atnas
```

`/mnt/*` 是 9p 挂载，`cargo target/` 与 `node_modules/` 在上面会慢一个数量级，且 mtime/权限
语义与 ext4 不同，可能引入测试假失败。

## 6. 截图能力（已验证）

| 项 | 值 |
|---|---|
| 浏览器 | Microsoft Edge（headless） |
| 脚本 | `atnas/scripts/capture-screenshot.ps1` |
| 命令 | `pwsh -File atnas/scripts/capture-screenshot.ps1 -Port 4183` |
| 产物 | `images/atnas-login.png`（1440×900） |

**能拍到什么**：登录/启动页 —— 静态构建即可渲染，不需要引擎。
**拍不到什么**：所有登录后的页面（要先 `auth.me` 成功）。要拍这些页面必须在装了引擎的
Linux 主机上跑，同一套 Edge 命令指向那台主机即可。

两个坑（已修进脚本）：Windows PowerShell 5.1 在 `ErrorActionPreference='Stop'` 下把原生命令写
stderr 当终止错误；预览服务器必须在**构建之后**启动（先启动会持有已不存在的 `_app` 句柄）。
截图产物字节数非确定：只在**渲染确实变化**时提交图片。

---

## 7. appliance 运行面

### 7.1 unit 与状态目录

| unit | 别名（`nasty-*` 链接） | StateDirectory / RuntimeDirectory | 说明 |
|---|---|---|---|
| `atnas-engine` | `nasty-engine.service` | `atnas`，`RuntimeDirectory=atnas-docker-config` | 引擎。`Type=notify`，`Restart=always`，`Nice=-5` |
| `atnas-metrics` | `nasty-metrics.service` | `atnas` | 指标 sidecar，`Type=notify` |
| `atnas-rest-server` | `nasty-rest-server.service` | `atnas/rest-server` | restic REST，`--listen :8000`，按需启动（`wantedBy` 被清空） |
| `atnas-tailscale` | `nasty-tailscale.service` | `atnas/tailscale` | `tailscaled --state=/var/lib/atnas/tailscale/tailscaled.state` |
| `atnas-watchdog` | `nasty-watchdog.service` | — | 看门狗，配置 `/var/lib/atnas/watchdog.conf` |
| `atnas-dhcp-relay` | `nasty-dhcp-relay.service` | `atnas-dhcp-relay` | dnsmasq，配置 `/var/lib/atnas/dhcp-relay.conf` |
| `atnas-apply-hostname` | `nasty-apply-hostname.service` | — | 启动时套用 `settings.json` 里的主机名 |
| `atnas-apply-timezone` | `nasty-apply-timezone.service` | — | 启动时套用保存的时区 |
| `atnas-migrate-state` | — | — | oneshot，`Requires=` 的前置：重排状态目录布局 + 自愈 |
| `recover-generation-flake` | `nasty-restore-system-flake.service` | — | 从当前代恢复 `/etc/nixos` 的 flake 快照 |
| `atnas-maintenance-{state,access,web,http,caddy}` | — | `atnas-maintenance-{web,http,caddy}` | 仅维护模式存在（`ConditionPathExists=/run/atnas-maintenance`） |

`StateDirectory = "atnas"` 出现 4 次（engine / metrics / rest-server / tailscale）。**它要求真实
目录**：指向软链会让 systemd 以 `238/STATE_DIRECTORY` 拒绝启动。`atnas-migrate-state` 每次启动
都会把软链布局自愈回真实目录。

### 7.2 `/var/lib/atnas` 布局

根目录 `0751 root`，每启动重排一次（`atnas-migrate-state` 的 `ensure_layout`）：

| 路径 | 模式 / 属主 | 内容 |
|---|---|---|
| `/var/lib/atnas/` | 0751 root | 唯一状态根 |
| `reports/` `subvolumes/` `vms/` `nut/` | 0750 root | 报告、子卷元数据、VM 定义、NUT 配置 |
| `shares/{nfs,smb,iscsi,nvmeof}/` | 0750 root | 各协议导出/共享配置 |
| `caddy/acme.env` | 0640 caddy | ACME DNS 凭据（引擎写入，Caddy 读） |
| `sshd_override.conf` | 0644 | `Include` 进 `sshd_config`，`system.ssh.set_password_auth` 改写它 |
| `maintenance` | 0600 | 维护模式标记；下一次启动读它 |
| `auth.json` | 0600 | 用户、token（SHA-256）、设置；**交互会话不落盘** |
| `auth-rate-limit.json` | 0600 | 登录防爆破计数（per-IP / per-user，持久化） |
| `settings.json` | 0600 | 主机名、时区、TLS 域名、遥测等 |
| `audit.log` | 0640 root | 审计日志；logrotate `rotate 10 / size 10M / copytruncate`（引擎持句柄，不 rename） |
| `apps/` `apps-data/` `apps-enabled` `apps-networks.json` `apps-registry-credentials.json` | — | 应用 sidecar、数据目录、启用标记、网络与镜像库凭据 |
| `shares/` `backups/` `backups.json` `backup-verify/` | — | 备份配置与校验状态 |
| `vms/` | — | VM 定义与磁盘元数据 |
| `metrics.db` | — | 指标 SQLite |
| `generation-labels.json` `version` `release-channel` `update-build-dir` `update-webui-changed` `webui-listeners.json` | — | 代次标签、版本戳、更新通道、构建溢出目录、WebUI 监听确认态 |
| `dhcp-relay.conf` `dhcp-relay-rules.nft` | — | 中继配置与它自己的 nft 规则（引擎并入主表） |
| `firewall-custom.json` `firewall-restrictions.json` | — | 自定义规则与来源限制 |
| `fs-state.json` `mount-state.json` `scrub-state.json` `scrub-schedules.json` `snapshot-policies.json` `tuning.json` `networking*.json` | — | 各服务的持久状态 |
| `rest-server` `rest-server.htpasswd` `rest-server-credentials.json` `rest-server-path` | — | restic REST 的仓库与凭据 |
| `tailscale/` `tailscale.json` | — | tailscaled 状态与开关 |
| `cacerts/` `keys/` `thumbnails/` | — | 自签 CA、密钥、缩略图缓存 |

**核法**（这也是"有没有漏"的检查方式）：

```bash
grep -rho '"/var/lib/atnas[^"]*"' engine/atnas-*/src | sort -u
```

**不在**这个根下的相关路径：`/var/lib/caddy/`（Caddy 内部 CA 与签发的证书）、
`/var/lib/docker`（可能是指向 `/fs/<pool>/…` 的软链，`atnas-docker-storage-ready`
负责校验目标真的挂上）、`/var/lib/sbctl`（Secure Boot 密钥）、
`/var/lib/atnas-maintenance-caddy`（维护页 Caddy 的 `HOME`）。

### 7.3 环境变量

| 变量 | 值/默认 | 谁设置 | 谁读 |
|---|---|---|---|
| `RUST_LOG` | `atnas_engine=info,atnas_storage=info,atnas_sharing=info,atnas_snapshot=info,atnas_system=info,atnas_apps=info,atnas_backup=info,atnas::cmd=info,tower_http=info`（选项 `services.atnas.engine.logLevel`） | 模块 | 引擎 |
| `ATNAS_WEBUI_ENABLED` | `true` / `false`（`webui.package != null`） | 模块 | 引擎（决定是否对外提供 WebUI 面） |
| `ATNAS_WEBUI_HTTPS_PORT` | `443`（`webui.port`） | 模块 | 引擎、Caddy、维护页 |
| `ATNAS_WEBUI_HTTP_PORT` | `80`（`webui.httpPort`，`null` 时为 `disabled`） | 模块 | 同上 |
| `TPM2TOOLS_TCTI` | `device:/dev/tpmrm0` | 模块 | 引擎（`tpm2-tools`） |
| `DOCKER_CONFIG` | `/run/atnas-docker-config` | 模块 | 引擎、docker CLI |
| `ATNAS_TEMPLATE_DIR` | 未设置时 `/etc/atnas/templates` | **默认不设**，可覆盖 | 引擎（读取官方模板库） |
| `RUST_LOG`（metrics） | `atnas_metrics=info` | 模块 | `atnas-metrics` |
| `NUT_CONFPATH` | `/var/lib/atnas/nut` | 模块 | `nut-{driver,server,monitor}` |
| `KRB5_CONFIG` | `/etc/samba/atnas-krb5.conf` | 模块 | Samba（ADS/DC） |
| `ATNAS_MAINTENANCE_CERT` / `_KEY` / `_SSH_PORTS` / `_ASSETS` | TLS 证书/私钥、SSH 端口 JSON、维护页静态资源 | 模块 | `atnas-maintenance-{web,http}` |
| `ATNAS_WEBUI_TERMINAL` | `1` | **引擎**（`terminal.rs`）写进 Web 终端的 PTY 环境 | 终端里的 shell 脚本（用来改变输出形态） |
| `ATNAS_SHELL` | 持久 shell 的 id | 引擎 | `tmux` 会话脚本 |
| `ATNAS_TELEMETRY_URL` | 编译期 `env!()`，未编入则为空 | 构建 | 引擎；为空时 `send_report()` 直接返回 |
| `ATNAS_GIT_SHA` / `ATNAS_BUILD_DATE` | 编译期 | 构建 | 引擎（`version_info`） |
| `ATNAS_DOWNLOAD_E2E_URL` | 未设置 | 仅测试 | 引擎下载流程的 E2E 钩子 |
| `ATNAS_STATE_OLD` / `ATNAS_STATE_NEW` | 默认 `/var/lib/nasty` / `/var/lib/atnas` | 演练与测试 | `atnas-migrate-state.sh` |
| `ATNAS_SESSION_TOKEN` / `ATNAS_EXPECT` | 未设置 | 操作者 | `atnas/scripts/upgrade-drill-verify.sh`（cookie 兼容检查 / `upgraded`\|`rolled-back`） |
| `NIXOS_INSTALL_BOOTLOADER` | `0` | 更新事务脚本 | `switch-to-configuration`（更新时不重装引导器） |
| `NIX_REMOTE` / `--option build-dir` | `local` / `/fs/<pool>/.atnas-nix-build` | 设了 `system.update.build_dir.set` 时 | 更新事务里的 `nix build` |

**核心事实**：变量前缀是 `ATNAS_`；旧名 `NASTY_*` 仍被接受（这一面是输入，改名只为可读性），
新写入一律用 `ATNAS_*`。引擎自己只读 `ATNAS_WEBUI_{ENABLED,HTTPS_PORT,HTTP_PORT}` 与
`ATNAS_TEMPLATE_DIR` 这几个运行时变量；其余 `ATNAS_*` 是模块写给脚本/工具的，
`ATNAS_TELEMETRY_URL`、`ATNAS_GIT_SHA`、`ATNAS_BUILD_DATE` 是编译期常量，改环境变量无效。

### 7.4 监听端口

| 端口 | 谁 | 绑定 | 说明 |
|---|---|---|---|
| `443` | Caddy | 全部地址 | WebUI + RPC/API 反代 |
| `80` | Caddy | 全部地址 | 到 443 的跳转；`webui.httpPort = null` 时无监听 |
| `2019` | Caddy admin | 本机 | 引擎用它推 route/TLS 自动化；断言禁止 WebUI 占用它 |
| `2137` | 引擎 | **仅 `127.0.0.1`** | HTTP/WS API、`/api/openapi.json`、`/health` |
| `2138` | metrics | 仅 `127.0.0.1` | 引擎读它 |
| `8000` | `atnas-rest-server` | 全部地址 | restic REST，按需启动 |
| `41641/udp` | tailscaled | — | 维护模式也会为它单独放行 |
| `22`（可配） | sshd | — | `services.openssh.ports`；**accept 规则由引擎在运行时加** |
| `67/68`、`546` | DHCP | 基线放行 | 引擎没起来时 DHCP 仍要工作 |

**不是本机端口的**：SMB/NFS/iSCSI/NVMe-oF 的端口由引擎在协议启用时按需打开
（`protocol.rs` 的端口表），不是模块里的静态声明。

### 7.5 nftables

一条 `nft -f` 事务装载的基线（`atnasFirewallBaselineText`）：

```
destroy table inet atnas
table inet atnas {
  chain input      { type filter hook input priority 0; policy drop; …; jump dhcp_relay }
  chain dhcp_relay { }
  chain forward    { type filter hook forward priority -10; policy accept; … }
}
destroy table inet nasty      # 旧表在同一事务里销毁
```

- `flushRuleset = false`（模块 `mkForce`），所以旧表只能被这行 `destroy` 或引擎事务清掉；
- 引擎每次重写规则集用 `destroy table inet atnas` + `destroy table inet nasty` + 完整规则集，
  **一次提交**；
- DHCP 中继的链就在这张表里，查它要带表名：`nft list chain inet atnas dhcp_relay`。

### 7.6 引擎能 shell out 到什么

引擎 unit 的 `path` 是它的**基础 PATH**，也是 Web 终端 PTY 的初始 PATH。终端的 shell 由
`/etc/atnas/terminal-rc` 启动并 `source /etc/bashrc`，因此 `environment.systemPackages` 里的命令
（`atnas-cleanup`、`jq`、`nvim`…）在终端里可用；**但引擎自己 `Command::new()` 的工具必须在
unit 的 `path` 里** —— 漏一个就是运行时报 "No such file or directory"。

主要几类（`nixos/modules/atnas.nix` 的 `systemd.services.atnas-engine.path`）：
bash/tmux、`systemctl`/`journalctl`/`systemd-run`、`nixos-rebuild`/`nix`/`git`、
bcachefs 工具与 `linuxquota`（`setproject`/`setquota`/`repquota`）、
`util-linux`（`lsblk`/`blkid`/`wipefs`/`mount`）、`e2fsprogs`/`xfsprogs`/`gptfdisk`/`parted`、
`iproute2`、`kmod`、`docker`/`docker-compose`、`qemu`（VM）、`xz`/`gzip`/`bzip2`（镜像导入）、
`fwupd`、`curl`、`rsync`、`nftables`、`getent`、`pciutils`/`usbutils`/`dmidecode`、
`tpm2-tools`、`sbctl`、`keyutils`、`htop`/`lm_sensors`/`smartmontools`/`procps`；
按需追加 `nfs-utils`、`samba`+`shadow`、`targetcli`、`nvme-cli`、`nut`、`iputils`、tailscale。

`jq` **不在**这份 `path` 里：升级事务脚本靠 `/run/current-system/sw/bin`（systemPackages 里有 jq）
拿到它。

### 7.7 同机但不是引擎管的

Caddy（WebUI/反代/ACME）、sshd、nftables、NetworkManager、avahi、samba（含 `samba-dc`）、
`nfs-server`、`target`（LIO）、`nut-driver/server/monitor`、libvirtd、docker、
`atnas-migrate-state` 之外的 oneshot（`recover-generation-flake`、`atnas-apply-hostname`、
`atnas-apply-timezone`）。维护模式会把这些的入口一起挡住（见
[DEPLOYMENT.md](DEPLOYMENT.md) §7.3）。

---

## 8. 活体设备

| 项 | 值 |
|---|---|
| 地址 | `192.168.118.128`（本文不记录口令与密钥） |
| 规格 | VM，2 vCPU / 3.8 GB / 无 swap / 42 GB 可用 |
| 系统 | NixOS 26.05，内核 **6.18.x**（部署时实测 6.18.57）；VM 内无嵌套 KVM，所以 `/vms` 页会被隐藏 |
| 部署 | **本仓库 0.1.4**（登录页与全部页面为 ATNAS 品牌） |
| 用途 | 唯一能做端到端实测的环境：真实登录、真实 RPC、真实渲染、真实截图、升级/回滚演练 |
| 公开面 | `GET /api/openapi.json` 无需认证即可读（402 个方法，每个带 `x-atnas-role` 与 `x-atnas-access`）；矩阵由它生成 |

**注意**：

- 2 核 3.8 GB 无 swap，**不要在上面直接编译**（Rust/npm 都会 OOM）；构建在 WSL 做，再复制闭包。
- 方法集与上游不同（上游 0.1.2 是 349 个方法、`x-atnas-access` 0 覆盖）：比较时按方法名对齐，
  不要按数量对齐。
- 它的 UI 截图不能当上游文档用，反过来也一样。

## 9. 宿主磁盘耗尽事故与恢复（2026-12-10，已修复）

构建 NixOS VM 测试时把 Windows **C: 盘写满到 0 字节**，引发连锁故障。记录它因为**会再发生**。

| 阶段 | 现象 |
|---|---|
| 1 | C: 0 字节 → WSL 的 ext4 收到 I/O 错误，挂载被打上 `emergency_ro` |
| 2 | `/` 变只读，`cargo`/`nix` 无法写 target 与 store → 构建全部失败 |
| 3 | `wsl --shutdown` 后发行版起不来：`Wsl/Service/CreateInstance/E_FAIL` |
| 4 | fsck 发现 ENOSPC 造成的元数据损坏：空闲 inode 计数、目录计数、`orphan_present` |
| 5 | **Nix store 的 SQLite 数据库同样损坏**：`database disk image is malformed` |

恢复步骤（实测有效）：

1. 腾空间：删 npm/pip/Temp 缓存约 4.3 GB（不要动 Downloads）；
2. 搬家：`ext4.vhdx` 复制到 D:，`wsl --unregister` 后
   `wsl --import-in-place Ubuntu-24.04 D:\wsl\ubuntu2404\ext4.vhdx` → C: 恢复到 54 GB 空闲
   （坑：文件被占用会报 `ERROR_SHARING_VIOLATION`，先停复制进程并结束 `wslservice`/`vmwp`）；
3. 离线 fsck：另装一个发行版作宿主，`wsl --mount --vhd … --bare` 得 `/dev/sdd`，
   `e2fsck -f -D -y /dev/sdd`（坑：仍报 `is in use` 时先 `grep sdd /proc/mounts` 并 `umount -l`）；
4. Nix store DB：`sqlite3 <copy> .recover | sqlite3 new.sqlite`，校验后替换；
5. 验证：`/` 挂为 `rw` 且无 `emergency_ro`，`touch` 成功，`/root/*` 克隆完好。

**预防**：C: 保持 ≥20 GB 空闲（单次 VM 测试可吃 5–8 GB）；vhdx 现在在 D:；构建前后看一眼
`Get-PSDrive C`；"磁盘满"的最快信号是 `df` 正常但写入报 `Read-only file system`、
`mount` 输出带 `emergency_ro` —— 此时不要重试构建，先修盘。

## 10. 资源建议

- WSL 默认已拿到 16 核 / 15 GB —— 足够 T1+T2。
- `nix build .#checks.*` 会吃 30–60 GB（VM 测试闭包）。
- **同时**开 VMware 会与 WSL 争内存，`.wslconfig` 限制更稳：

```ini
[wsl2]
memory=12GB
processors=8
```

- T2 需要 WSL 内装 `nix`（multi-user 或 single-user 均可）。
