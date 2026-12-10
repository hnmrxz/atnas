# ATNAS 验收门禁与第一增量（A0.5）

> 本文定义 ATNAS 的**验收口径**。宪章铁律：*"所有对标能力以验收测试通过为准，不以功能菜单存在为准。"*
> 落实方式：任何能力主张必须绑定 `能力ID → 测试用例路径 → 证据物`。缺证据物一律计为**未通过**。

---

## 1. 证据物规范

| 证据类型 | 形式 | 谁产出 |
|---|---|---|
| Rust 单元/集成 | 测试文件路径 + 测试名 + CI 运行 URL + JUnit XML | Linux CI |
| WebUI 单元 | `vitest` 输出摘要 + 用例数 | 本机或 CI |
| 类型检查 | `svelte-check` 的 `N errors, N warnings` | 本机或 CI |
| 浏览器 E2E | Playwright trace + 截图 | **仅 Linux**（需真实 engine） |
| NixOS VM | `nix build .#checks.x86_64-linux.<name>` + 输出 | **仅 Linux** |
| 硬件行为 | 命令记录 + 内核日志片段 + 序列号级设备标识 | **仅硬件靶机** |
| 授权矩阵 | 由注册表生成的 `method × role × scope` 表 | Linux CI 生成 |

**禁止**：以截图代替测试、以"菜单存在"代替能力、"某成员说通过了"代替运行记录。

---

## 2. 门禁分层：本机能跑 vs 需 Linux

### 2.1 本机（Windows）可执行 —— 已建立

```powershell
cd E:\atnas\atnas\webui
npm ci                  # 依赖
npm run check           # svelte-check 类型门禁
npx vitest run          # 单元测试
npm run build           # vite 生产构建
```

这是本轮**唯一**能产出的真实验收结果。它证明**类型与纯逻辑**，**不证明**渲染、用户旅程、RBAC 在 UI 生效、或任何硬件行为。

### 2.2 需 Linux + Rust 工具链 —— **已打通（WSL2），T2 待装 nix**

```bash
cargo test --workspace --all-targets   # ✅ 已跑通：1518 passed / 0 failed
cargo clippy -- -D warnings            # ⬜ 未单独跑（clippy 已安装）
nix build .#packages.x86_64-linux.default          # ⬜ 未执行（WSL 内尚无 nix）
nix build .#checks.x86_64-linux.*      # ⬜ 未执行；/dev/kvm 已确认可用
```

> 环境已就绪：WSL2 Ubuntu 24.04 + rustc/cargo **1.99.1**（精确匹配 `rust-toolchain.toml`）+ node **22.24.0**（匹配 `ci.yml`）。详见 [ENVIRONMENT.md](ENVIRONMENT.md)。
> **踩坑记录**：缺 `jq` 会让 `nasty-system` 的 2 个 ESP 测试假失败 —— 见 ENVIRONMENT.md 第 4 节。基线本身无缺陷（上游 CI 在该 commit 全绿）。

### 2.3 需硬件靶机 —— 本机不可能

见第 4 节硬件验证协议。

---

## 3. 第一增量 A0.5：授权与审计可判定性

**为什么先做这个**：引擎以 root 运行且无权限降级（`nixos/modules/nasty.nix:1976-2021` 明确关闭 `ProtectSystem`/`ProtectHome`/`PrivateTmp`），**RBAC 是这台设备上唯一的安全边界**。而该边界上半层（角色门）有双向测试保护、下半层（Admin 内的 root 等价层）**零测试断言** —— `system.ssh.add_key` 正是从这个缺口漏出去的（RISK-REGISTER R1）。

在此之上每加一个能力，都在扩大无人验证的 root 面。所以顺序是：先让"授权是否被正确执行"变成可判定，再谈 P1/P2 的 UI。

### 任务清单

| # | 动作 | 落点 | 完成判据（可判定） |
|---|---|---|---|
| A0.5-1 | 注册表 `Method` 增加 `access: EndpointAccess` 声明字段（先只声明，不改变执行） | `engine/nasty-engine/src/registry/mod.rs`、`methods.rs` | 全 353 方法均声明；`cargo test -p nasty-engine registry::` 绿 |
| A0.5-2 | 新增守卫测试 `declared_endpoint_access_matches_gate`，遍历全注册表**双向**断言 | `engine/nasty-engine/src/router/mod.rs` 测试模块（与既有 `declared_roles_match_effective_gate`:2625 同构） | 新测试绿；且故意改错一个方法时**必须**变红（需验证测试有牙） |
| A0.5-3 | **修 R1**：`system.ssh.{add_key,remove_key,set_password_auth,status}` 纳入 RootEquivalent，删掉逐 arm 手工调用改由声明驱动 | `router/system.rs:395-500` | `scoped_admin_cannot_add_root_ssh_key` 绿 |
| A0.5-4 | **修 R1b/R4**：`audit_detail` 改为按方法投影关键字段，`key` 落指纹不落全文 | `router/mod.rs:411-438` | `ssh_key_add_audits_fingerprint_not_key` + `mutation_audit_contains_change_summary` 绿 |
| A0.5-5 | **修 R3**：会话表只存 `token_hash` | `auth.rs:89`、`validate`:640 | `auth_state_never_serializes_plaintext_session_token` 绿 |
| A0.5-6 | 生成 `method × role × scope` 授权矩阵，取代 `docs/upstream/api-role-review.md` 手写数字（现声明 329，实测 353） | CI 产物 | 矩阵由注册表生成，diff 为空则通过 |
| A0.5-7 | Playwright 最小烟测骨架（登录 → 读页 → 非授权写返回 403） | `webui/e2e/` | 本机 `npx playwright test --list` 可解析；**实际通过须 Linux rig** |

**回滚说明**：A0.5-1/2 是纯声明与测试，无行为变更 —— 可独立回滚。A0.5-3 会**收紧**权限，若误伤合法调用（如某管理流程依赖普通 Admin 带 scope 改 SSH），回滚方式为把该方法的声明改回非 RootEquivalent，**不影响其他方法**。A0.5-5 改变落盘格式，回滚需同时兼容旧 `auth.json`（建议加一次性迁移 + 保留旧文件）。每个 PR 必附：测试、文档、回滚说明。

### 不做什么（明确边界）

- 不新建权限框架 —— 复用注册表，避免第三条竞争代码路径
- 不新建任务中心服务 —— 扩展 `nasty_system::Operation`
- 不改 UI 导航结构 —— 先让后端可判定，再让前端可见性对齐（R11）
- 不新增 npm 依赖 —— `npmDepsHash` 门禁需 nix 重算，本机不可完成（R16）

---

## 4. P0 硬件验证协议（**未执行**，需 Linux 靶机）

> 本机是 Windows，以下**一条都没跑过**。此节是待执行协议，不是结论。
> 靶机要求：x86 + AHCI + 支持热插拔背板；≥3 块可擦测试盘（**严禁含业务数据盘**）。

### 4.1 前置记录（硬件矩阵，必须留档）

```bash
lspci -nnk > /root/p0-lspci.txt
cat /proc/cmdline
find /sys/kernel/iommu_groups/*/devices -maxdepth 0 | sort -V > /root/p0-iommu.txt
lsblk -o NAME,SERIAL,MODEL,TRAN,HOTPLUG,SIZE > /root/p0-disks.txt
dmesg | grep -Ei 'ahci|sata|iommu|vfio' > /root/p0-dmesg.txt
```

验收：`/sys/kernel/iommu_groups/` 非空（否则 IOMMU 未启用，P3 全部阻断）；每块盘有**稳定序列号**（`SERIAL` 非空，否则热插拔后无法识别同一盘）。

### 4.2 bcachefs 池生命周期

```bash
# 建池（1 副本，测试用）
bcachefs format --replicas=1 --label=t1 /dev/sdb /dev/sdc
mount -t bcachefs /dev/sdb:/dev/sdc /mnt/p0

# 写基准数据
dd if=/dev/urandom of=/mnt/p0/probe.bin bs=1M count=256
sha256sum /mnt/p0/probe.bin

# 在线加盘 → 容量必须可见
bcachefs device add --label=t3 /mnt/p0 /dev/sdd
df -h /mnt/p0 ; bcachefs fs usage /mnt/p0

# evacuate 单盘 → 数据必须完好
bcachefs device evacuate /dev/sdb
sha256sum /mnt/p0/probe.bin   # 必须与基准一致

# 模拟拔盘
echo offline > /sys/block/sdb/device/state   # 或物理拔线
dmesg | tail ; lsblk

# 重新挂载 / re-attach（不是 add，必须保住原有数据）
bcachefs device online /dev/sdb /mnt/p0     # 语义以目标版本 --help 为准
sha256sum /mnt/p0/probe.bin   # 必须与基准一致

# 故障盘替换
bcachefs device remove /dev/sdb /mnt/p0
bcachefs device add --label=t4 /mnt/p0 /dev/sde
```

**关键验收点**：拔盘后重新接入时，系统必须走 **re-attach**（保留数据）而非 **add**（当新盘擦除）。基线 `filesystem.rs:4551-4559` 已实现该判定（检测到是本池 offline member 时拒绝 add 并提示 Bring online，上游 #472）—— **须在 UI 侧实测确认这条提示真的出现**。

**不可越过的红线**：整个过程前后各跑一次 `lsblk -o NAME,SERIAL`，确认**没有任何非测试盘被格式化**。

### 4.3 SATA 热插拔

```bash
udevadm monitor --udev --subsystem-match=block   # 实时观察
# 物理插拔，记录事件序列与耗时
udevadm info -q property -n /dev/sdb | grep -E 'ID_SERIAL|ID_PATH|DEVTYPE'
```

验收：插入/拔出均产生 udev 事件；`ID_SERIAL` 稳定不变；WebUI `/disks` 在无刷新情况下反映变化（或给出明确刷新路径）。**失败场景必须记录**（这是 P0 报告的核心价值）。

### 4.4 直通能力（P3 前置探针）

```bash
# IOMMU 分组是否可分离
for g in /sys/kernel/iommu_groups/*; do echo "$g: $(ls $g/devices)"; done
# vfio 绑定是否可持久化
lspci -nnk | grep -A3 -i 'vga\|raid\|ethernet'
# SR-IOV 能力
lspci -vv | grep -i 'Single Root I/O Virtualization' 
```

验收：记录 IOMMU 分组粒度（是否有设备共享组无法分离 → 需 ACS）；记录哪些设备**不支持** SR-IOV。**不支持项与支持项同等重要**，必须写进报告。

### 4.5 P0 报告必须包含

1. 硬件矩阵（主板/控制器/网卡/PCIe 设备/IOMMU 分组）
2. 每项测试的**实测日志**（非结论转述）
3. **失败场景清单**
4. 阻断项（哪些 P3 能力在本硬件上不可实现）
5. 无数据盘被误格式化的证明（前后 `lsblk` 对比）

---

## 5. 本轮实际执行记录

| 项 | 状态 |
|---|---|
| 仓库建立 | ✅ 唯一仓库 https://github.com/hnmrxz/atnas（独立项目） |
| 代码来源 | ✅ NASty `897e3a78` 作为初始资料导入；历史已压缩为单一初始提交 |
| 远端 | ✅ 仅保留 `origin`；不再与上游同步 |
| 代码库地图 | ✅ `atnas/BASELINE.md` |
| 风险登记册 | ✅ `atnas/RISK-REGISTER.md`（含 4 条已复核高危/中危） |
| WebUI 类型检查 | ✅ **实跑**：`svelte-check found 0 errors and 0 warnings` |
| WebUI 单测 | ✅ **实跑**：`Test Files 51 passed` / `Tests 435 passed`（含 19 条设计系统棘轮 + 19 条权限矩阵断言） |
| **Rust 全量测试** | ✅ **WSL2 实跑通过：1518 passed / 0 failed（10 个 target）**；`cargo fmt --check` rc=0 |
| 上游 CI 交叉验证 | ✅ `897e3a78` 上游 18 个 check 全绿（Engine fmt/clippy/test 等） |
| 环境陷阱 | ✅ 已定位并记录：缺 `jq` 导致 2 个 ESP 测试假失败（见 ENVIRONMENT.md §4） |
| Nix 构建 / NixOS VM 测试（T2） | ⬜ 未执行 —— WSL 内尚未安装 nix；`/dev/kvm` 已确认可用 |
| 硬件验证（bcachefs/热插拔/IOMMU/SR-IOV，T3） | ⬜ 未执行 —— WSL 内核无 bcachefs，且无真实 PCIe/SATA；**必须物理靶机** |
| Playwright E2E | ⬜ 基线不存在，未编写 |

> 判定：**T1 门禁两条已实质通过**（引擎 1518 + WebUI 397）。T2 与 T3 仍为待执行协议，不计为通过。

---

## 6. 下一步（按依赖顺序，不按宪章相位号）

1. ~~搭 Linux 构建环境~~ ✅ **已完成**（WSL2 Ubuntu 24.04，rustc/cargo 1.99.1，node 22.24.0）
2. **A0.5-1/2**（注册表声明 + 守卫测试，纯增量、无行为变更、可独立回滚）← **当前可立即开工**
3. A0.5-3/4/5（修 R1/R1b/R3，三条高危审计项）
4. WSL 内装 nix → 跑 T2 `checks.x86_64-linux.*` 7 个 VM 测试
5. 有了"授权可判定"之后，再开 A1 导航对齐（R11）与 A2 设备生命周期 UI 补齐
6. 物理靶机到位后跑第 4 节协议，产出《A0 硬件验证报告》
