# ATNAS 构建环境

> 本文件记录 **实测** 的构建环境，不是建议清单。每一条都有执行记录。
> 判定原则：写"已验证"的必须能复现；没跑过的写"未验证"。

---

## 1. 结论：用 WSL2，不用 VMware（至少现在）

| 层级 | 需要什么 | WSL2 | VMware | 物理机 |
|---|---|---|---|---|
| **T1 引擎门禁**（fmt/clippy/1510 单测） | Rust 1.99.1 + cc + libssl + jq | ✅ **已跑通** | ✅ | ✅ |
| **T2 NixOS VM 测试**（7 个 `checks`） | nix + `/dev/kvm` + 30–60 GB | ✅ **`/dev/kvm` 已确认存在** | ✅ | ✅ |
| **T3 硬件验证**（IOMMU/vfio/SR-IOV/真实 SATA 热插拔） | 真实 PCIe 拓扑 + 真实背板 | ❌ | ❌ **VMware Workstation 无 PCI 直通** | ✅ **唯一可选** |

**关键判断**：T2 能在 WSL2 里跑，因为 NixOS VM 测试启动的是 **QEMU 里的 NixOS 内核**，不依赖 WSL 内核是否支持 bcachefs。WSL2 的 `/dev/kvm` 已实测存在（见下），所以 `nix build .#checks.x86_64-linux.*` 这条路是通的。

**VMware 的定位**（不是替代，是补充）：跑一个真实 NixOS appliance 手动点 WebUI（Playwright E2E 就位之前的真人验证）；通过虚拟机增删磁盘模拟 udev add/remove。它**做不到** T3 —— VMware Workstation 不提供 PCI 直通，只有 ESXi/vSphere 有。

---

## 2. 宿主与 WSL 实况（已核）

| 项 | 值 |
|---|---|
| Windows | 10 Pro / build **26300** / DisplayVersion 26H2（`ProductName` 是 Win11 的已知遗留字段） |
| CPU | 16 逻辑核 |
| RAM | 31.8 GB |
| 虚拟化 | `HypervisorPresent = True`；`HvHost` 服务 Running |
| WSL | **已预装** 3.0.3.0，内核 6.18.54.1-microsoft-standard-WSL2，默认版本 2 |
| 发行版 | **Ubuntu-24.04**（`wsl --install -d Ubuntu-24.04 --no-launch`，无 OOBE 交互） |

WSL 内部：

| 项 | 值 |
|---|---|
| 内核 | `6.18.54.1-microsoft-standard-WSL2` |
| **bcachefs** | ❌ **不在 WSL 内核里**（`grep -c bcachefs /proc/filesystems` = **0**） |
| **`/dev/kvm`** | ✅ **存在**（`crw-rw---- root:kvm 10,232`） |
| CPU / RAM | 16 核 / 15 GB 可见 |
| 磁盘 | 1007 GB，可用 955 GB |

> 注意：WSL 内核没有 bcachefs **不影响** T2 —— 那些测试跑在自己的 QEMU 内核里。但**不要**指望在 WSL 里直接 `mount -t bcachefs`。

---

## 3. 已安装工具链（版本与上游 pin 精确对齐）

| 工具 | 版本 | 对齐依据 |
|---|---|---|
| rustc | **1.99.1** (58cf8f9c3 2026-10-13) | `rust-toolchain.toml` `channel = "1.99.1"`；`ci.yml:26` |
| cargo | **1.99.1** (5f94df478 2026-08-27) | 同上 |
| node | **v22.24.0** | `ci.yml:54` `node-version: '22'` |
| npm | 10.9.9 | — |
| cc | 13.3.0 (Ubuntu 24.04) | — |
| jq | **1.7** | 见第 4 节，**必需** |
| bash / gawk / coreutils | 5.2.21 / 5.2.1 / 9.4 | 与 ubuntu-latest 同级 |

---

## 4. 踩过的坑：`jq` 缺失会让 2 个测试假失败

**现象**：首次 `cargo test --workspace` → `nasty-system` lib **465 passed / 2 failed**：

```
update::tests::esp_preflight_refuses_only_when_missing_boot_files_do_not_fit
update::tests::rollback_removes_only_candidate_esp_copies
```

**排查**：这两个测试执行从 `update.rs` 抽取的 bash 脚本。`bootspec_boot_files()` 用 **`jq`** 解析 `boot.json`（`update.rs:372-374`）：

```bash
bootspec_boot_files() {
    jq -r '."org.nixos.bootspec.v1" | .kernel, .initrd' "$1/boot.json"
}
```

WSL 的 Ubuntu 基础镜像**不含 jq**。`jq` 不存在时该函数静默返回空 → `check_esp_space` 的 `need_kib` 停在 1024（永不拒绝）、`remove_candidate_esp_copies` 的循环体为空（永不删除）→ 恰好产生上述 2 个失败。

**证明链条**：
1. 上游 CI 在 `897e3a78` 的 `Engine (fmt, clippy, test)` = **success**（18 个 check 全绿）→ 基线本身是绿的
2. `apt-get install jq` 后**仅重跑这 2 个测试 → 均 ok**
3. 全量重跑 → 0 failed

**结论**：基线无缺陷；是环境缺 `jq`。**这 1 个包是 T1 门禁的硬依赖**，无它则得到假阳性失败。

> 这个坑值得留在文档里：它是"测试依赖宿主机外部命令"的典型陷阱。同类风险见 `RISK-REGISTER.md` R8。

---

## 5. 一键重建

```bash
# Windows（PowerShell，普通权限即可：WSL 层已启用，只需装发行版）
wsl --install -d Ubuntu-24.04 --no-launch

# WSL 内（root）—— 脚本已随仓库版本化
bash atnas/scripts/setup-wsl.sh     # build-essential/pkg-config/libssl-dev/curl/git/rustup 1.99.1/node 22
apt-get install -y jq               # ← 关键，见第 4 节（脚本未含，请单独执行）
```

**仓库必须放在 Linux 文件系统内**（`~/atnas`），不要放 `/mnt/e`：

```bash
git -c core.autocrlf=false clone /mnt/e/atnas/atnas ~/atnas
```

`/mnt/*` 是 9p 挂载，`cargo target/` 与 `node_modules/` 在上面会慢一个数量级，且 mtime/权限语义与 ext4 不同，可能引入测试假失败。

> 建议把 `apt-get install -y jq` 也并入 `setup-wsl.sh` —— 当前故意分开，是为了让"缺 jq 会假失败"这个事实在文档里保持可见。若后续并脚本，请保留第 4 节的记录。

---

## 6. 门禁执行记录（本环境）

```bash
cd ~/atnas/engine
cargo fmt --all -- --check                     # rc=0
cargo test --workspace --all-targets --no-fail-fast
```

结果见 `atnas/ACCEPTANCE-A0.5.md` 第 5 节的执行记录表。

---

## 7. 资源建议

- WSL 默认已拿到 16 核 / 15 GB —— 足够 T1+T2。
- 跑 `nix build .#checks.*` 时 Nix store 会吃 30–60 GB（7 个 VM 测试的闭包）。当前 955 GB 可用，充足。
- **同时**开 VMware（16 GB）会与 WSL 争内存。建议 `.wslconfig` 限制：

```ini
[wsl2]
memory=12GB
processors=8
```

- T2 首次执行需 `nix`（WSL 内装，multi-user 或 single-user 均可）。**尚未安装，未验证。**

---

## 8. 截图能力（已验证）

WebUI 截图无需 Playwright，也无需改 `package.json`：

| 项 | 值 |
|---|---|
| 浏览器 | Microsoft Edge（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`），headless 模式 |
| 脚本 | `atnas/scripts/capture-screenshot.ps1` |
| 命令 | `pwsh -File atnas/scripts/capture-screenshot.ps1 -Port 4183` |
| 产物 | `images/atnas-login.png`（1440×900） |
| 已实测 | ✅ 退出码 0，产物 27 KB（2026-12-10） |

**能拍到什么**：登录/启动页。它由静态构建直接渲染，不需要引擎。

**拍不到什么**：所有登录后的页面（filesystems、apps、vms…）。它们要先 `auth.me` 成功，没有引擎时 shell 停在启动页并拒绝登录。要拍这些页面，必须在装了引擎的 Linux 主机上跑，届时同一套 Edge 命令指向那台主机的 WebUI 即可。

**两个踩过的坑**（已修进脚本）：
1. Windows PowerShell 5.1 在 `ErrorActionPreference='Stop'` 下，原生命令写 stderr 会变成终止性错误 —— `vite` 与 `edge` 都会写 stderr。脚本改为按退出码/产物判断，并在调用处临时放宽。
2. 预览服务器必须在**构建之后**启动。先启动再重建会让服务器持有已不存在的 `_app` 资源句柄，进程随即崩溃。

**关于截图产物**：连续两次捕获即使视觉完全一致，字节数也可能差几个字节（PNG 编码非确定性）。因此只在**渲染确实变化**时提交图片；仅因重跑脚本产生的字节差异不必提交。

## 9. 活体引擎（已接入，可用于真实 API 验证）

| 项 | 值 |
|---|---|
| 地址 | `192.168.118.128` |
| 部署 | **上游 NASty 官方最新版 0.1.2**（不是 ATNAS） |
| 端口 | 443 (WebUI/REST) / 80 / 22 开放；2137 未对外开放（REST 经 Caddy 反代） |
| 状态 | ✅ 已实测 `https://192.168.118.128/` 返回 200 |

### 能做什么

- **`GET /api/openapi.json` 无需认证即可读取**（932 KB，349 个方法，每个带 `x-nasty-role`）。
  这是授权矩阵的数据源：`node atnas/scripts/gen-authz-matrix.mjs <openapi.json> atnas/AUTHZ-MATRIX.md`
- 可对照真实方法集校验我们的 `PAGE_POLICY`、`requires_root_equivalent` 调用点是否遗漏

### 注意

- 它跑的是**上游**代码，方法集与本仓库（基线 `897e3a78` + 我们的改动）不完全一致：
  上游 349 个方法、`admin 140 / any 127 / operator 82`；本仓库注册表 353 个。
  比较时按方法名对齐，不要按数量对齐。
- 不要把它的 UI 截图当作 ATNAS 截图使用——它显示的是 NASty 品牌。
- Server Deck 插件在此会话中报 `invalid output: value is not lossless JSON`，**不可用**；
  本次全部改用 `curl.exe` 直连。

## 10. 部署目标机（已投入实机验证）

| 项 | 值 |
|---|---|
| 地址 | `192.168.118.128` |
| 规格 | VM，**2 vCPU / 3.8 GB / 无 swap** |
| 系统 | NixOS 26.05，内核 6.18.57（VM 内无嵌套 KVM） |
| 现状 | ✅ **已部署本仓库代码**，登录页与全部页面为 ATNAS 品牌 |
| 部署方式 | WSL 构建整机闭包 + `nix copy` + `nixos-rebuild switch`（详见 [DEPLOYMENT.md](DEPLOYMENT.md)） |

**这台机器的用途**：唯一能做端到端实测的环境。它让以下事项从"无法验证"变成"可验证"：
真实登录、真实 RPC、真实页面渲染、真实截图，以及后续的升级/回滚演练。

**注意**：它 2 核 3.8 GB 无 swap，**不要在上面直接编译**（Rust/npm 都会 OOM 风险）。构建一律在 WSL 做，再复制闭包。

## 11. 宿主磁盘耗尽事故与恢复（2026-12-10，已修复）

构建 NixOS VM 测试时把 Windows **C: 盘写满到 0 字节**，引发连锁故障。记录下来因为**它会再发生**。

### 故障链

| 阶段 | 现象 |
|---|---|
| 1 | C: 盘 0 字节 → WSL 的 ext4 收到 I/O 错误，挂载被打上 `emergency_ro` 标记 |
| 2 | `/` 变只读，`cargo`/`nix` 无法写 target 与 store → 构建全部失败 |
| 3 | `wsl --shutdown` 后发行版起不来：`Wsl/Service/CreateInstance/E_FAIL` |
| 4 | fsck 发现 ENOSPC 造成的元数据损坏：空闲 inode 计数错误、目录计数错误、`orphan_present` 置位 |
| 5 | **Nix store 的 SQLite 数据库同样损坏**：`database disk image is malformed`，评估阶段即失败（`nix build` 0 秒退出） |

### 恢复步骤（实测有效）

1. **腾空间**：删 npm/pip/Temp 缓存约 4.3 GB（**不要动 Downloads**）
2. **搬家**：把 49.6 GB 的 `ext4.vhdx` 复制到 D:，`wsl --unregister` 后
   `wsl --import-in-place Ubuntu-24.04 D:\wsl\ubuntu2404\ext4.vhdx`
   → C: 从 4.3 GB 恢复到 **54 GB 空闲**
   - 坑：`--import-in-place` 会因文件被占用报 `ERROR_SHARING_VIOLATION`；必须先停掉复制进程并结束 `wslservice`/`vmwp`
3. **离线 fsck**：另装一个 Ubuntu-26.04 作宿主，
   `wsl --mount --vhd D:\wsl\ubuntu2404\ext4.vhdx --bare` → 得到 `/dev/sdd`
   → `e2fsck -f -D -y /dev/sdd`
   - 坑：`wsl --mount --bare` 之后 e2fsck 仍可能报 `is in use`，先 `grep sdd /proc/mounts` 并 `umount -l`
   - 结果：`FILE SYSTEM WAS MODIFIED`，无不可恢复错误
4. **Nix store DB**：`sqlite3 <copy> .recover | sqlite3 new.sqlite`，校验后替换
5. 验证：`/` 挂载为 `rw` 且**无 `emergency_ro`**，`touch` 成功，所有 `/root/*` 克隆完好

### 预防

- **C: 盘保持 ≥20 GB 空闲**。NixOS VM 测试单次可吃 5–8 GB。
- WSL 的 vhdx 现在在 **D:**（147 GB 空闲），后续构建不会再把系统盘写满。
- 构建前后各看一眼 `Get-PSDrive C`。若 `FreeGB` < 10，先腾空间再跑 nix。
- 判断"磁盘满"的最快信号：WSL 里 `df` 正常但写入报 `Read-only file system`，且 `mount` 输出带 `emergency_ro`。此时**不要**反复重试构建，先修盘。
- 单用户 nix 没有 `nix-daemon`，所以修 store DB 前只需确认没有 nix 进程在跑。
