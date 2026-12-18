# 上游审计（upstream audit）

> 本仓库的代码基础导入自 [atnas-project/atnas](https://github.com/atnas-project/atnas)
> （GPL-3.0-only），**不与上游同步**：历史压缩为单一初始提交，`docs/upstream/` 是只读存档
> （[HISTORY.md](HISTORY.md) §导入说明）。
>
> "不同步"不等于"不看"。本文件记录每次审计：看了什么、决定了什么、还没决定什么。
> 它**不**声称已对齐上游。

## 审计记录

| 审计日期 | 导入基线 / pin | 结论 |
|---|---|---|
| 2026-12-13 | `atnas-project/atnas@897e3a78`（2026-12-07） | 见 §1：1 项已移植、1 项已满足、1 项待定 |
| 2026-12-13 | 依赖 pin 见 §2 | bcachefs-tools 落后上游 v1.40.1，建议独立 re-pin（§3） |

## 1. 代码上游：`atnas-project/atnas`

导入后上游新增 **8 个提交**（`897e3a78...main`，`ahead_by = 8`，查询于 2026-12-13）：

| 上游提交 | 内容 | 决定 |
|---|---|---|
| `a71be0f1` / `5f9988dc` / `ef59455f` + 合并 `f51a4ed4` | **SES 机框定位**（#374）：metrics 上报每块盘的 SES enclosure bay、`system.disk.locate` 点亮定位灯、WebUI 显示 bay 与 Identify 按钮 | **待定**。这是一个硬件功能，验收需要带 SES 背板的机器（本仓库没有）；移植还涉及新 RPC（登记表 + 矩阵 + 描述一致性）。已记录为候选，不在"顺手同步"里做 |
| `dfcf04ac` + 合并 `820b44bf` | `lettre 0.11.26`，清掉 RUSTSEC-2026-0665…-0669（会让 `cargo-deny` 失败） | **已满足**：本仓库 `Cargo.toml` 是 `0.11`，`Cargo.lock` 已锁 `0.11.26`（`cargo-deny` 在 main 上绿），无需改动 |
| `1d2bd536` + 合并 `ed8b4505` | **installer：让 `nixos-enter` 找到目标系统里的工具**。`nixos-install` 的 bootloader 步骤通过 `nixos-enter -c` 执行 `mount`/`passwd`，沿用安装器的 PATH；当安装器与发布版本不共享 nixpkgs 时，`mount: command not found` 发生在系统已构建之后，**磁盘没有引导器** | **已移植**（本仓库 `nixos/installer.sh`，附来源与理由）。注意：只做了语法与 CI 评估验证，**没有在真机做一次"新旧 nixpkgs 不匹配"的安装演练** |

查询命令（可复核）：

```bash
gh api repos/atnas-project/atnas/compare/897e3a78...main
```

## 2. 依赖 pin（`flake.lock`）

| 输入 | 我们的 pin | pin 日期 | 上游最新可见（2026-12-13 查询） | 评估 |
|---|---|---|---|---|
| `bcachefs-tools` | tag `v1.39.7`（`1098e5d778ef`） | 2026-10-04 | `ef1adad0` / **v1.40.1**（2026-12-12） | **落后约 2 个月**。上游含 fsck/mount 修复（例如 `9af6e4a3` "snapshot … no master" 的字段报告是 1.40.0 无法挂载），见 §3 |
| `lanzaboote` | `c1c5edd31802` | 2026-09-26 | `69c7f74b`（2026-11-14） | 25 个提交，多为依赖更新与一处 `boot.initrd` 调整；无安全公告驱动，留给常规 pin 更新 |
| `nixpkgs` | `f1e5c356f35d` | 2026-11-13 | 滚动 | 由 `.github/workflows/nixpkgs-bump.yml` 驱动；本文件不追滚动值 |
| `rust-overlay` / `crane` / `flake-parts` / `treefmt-nix` / `pre-commit` | 见 `flake.lock` | 2026-04 ～ 09 | — | 构建工具链，跟随发布节奏 |

## 3. bcachefs-tools 的处置（未完成）

`bcachefs-tools` 的用户态工具必须与内核侧的 bcachefs **版本相容**，因此这不是"把 tag 换掉"就完事的改动。仓库里已有两条相关机制：

- 引擎发布的 `bcachefs_recommended_ref` / "re-pin bcachefs-tools" 流程（`/update` 页面），
- `nixos/tests/bcachefs-smoke.nix` 与 `Integration` 的 `bcachefs smoke (NixOS test)`。

建议的独立 PR（**未在本次审计里做**）：把 pin 从 `v1.39.7` 换到 `v1.40.1`，同 PR 里跑 bcachefs smoke、在可擦除盘上做 mount/fsck/scrub 演练，并把演练日志写进 `atnas/HISTORY.md`。在此之前，本仓库仍以 `v1.39.7` 发布，这一事实已登记为风险 R15（[RISK-REGISTER.md](RISK-REGISTER.md)）。

## 4. 如何重跑这次审计

```bash
# 代码上游：导入基线之后还有多少提交
gh api repos/atnas-project/atnas/compare/897e3a78...main --jq '.ahead_by'

# 依赖 pin 与最新可见提交（示例：bcachefs-tools）
node -e "const l=require('./flake.lock'); console.log(Object.keys(l.nodes))"
gh api repos/koverstreet/bcachefs-tools/commits | head -c 400
```

决定要写回本文件：**移植了**（附本仓库落点）、**已满足**（附证据）、**待定**（附阻塞条件）。
