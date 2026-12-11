# ATNAS 项目管理规范

> 本仓库：https://github.com/hnmrxz/atnas
> 定位：ATNAS 是**独立项目**，代码基础来自 NASty（GPL-3.0）。历史已归一为单一初始提交，**不再与上游同步**。上游代码只作为初期参考资料。

---

## 1. 远端

| remote | 地址 | 用途 | 可否推送 |
|---|---|---|---|
| `origin` | `hnmrxz/atnas` | **唯一仓库**，一切开发在此 | ✅ |

> 历史的由来：仓库最初以 NASty 基线 `897e3a78` 分叉，后来归零为独立历史（见 §2）。上游与早期镜像远端已移除，压缩前的历史不再保留。

---

## 2. 起点

| 项 | 值 |
|---|---|
| 代码来源 | NASty `897e3a78`（GPL-3.0），作为**初始资料**导入 |
| 历史 | 已压缩为单一初始提交，无上游祖先 |
| 上游 CI 交叉验证 | 导入前该 commit 的上游 CI 18 个 check 全绿（作为代码质量旁证） |
| 许可证 | GPL-3.0-only，`LICENSE` 文件保留不变 |

> 不再有 `atnas-baseline` 标签与上游合并流程，也没有备份分支。上游原始历史仍可在 nasty-project/nasty 查到。

---

## 3. 分支模型

| 分支 | 用途 |
|---|---|
| `main` | 稳定线。**只接受通过门禁的合并**，且必须已通过 T1+T2 |
| `atnas/aN-<slug>` | 相位内的工作分支，例如 `atnas/a0.5-gate` |


**规则**
1. 一切改动走分支 + PR，**不允许**直推 `main`。
2. 每个 PR 必须附：**测试**、**文档**、**回滚说明**。
3. 破坏性存储操作的 PR 必须带 dry-run 与预检证据。
4. 硬件相关 PR 必须附**实测日志**（命令记录 + 内核日志），不接受"应该可以"。

---

## 4. 目录归属

上游历史已归零，因此**不存在 merge 冲突问题**。目录归属只用于表达"谁维护这份内容"：

| 目录 | 归属 | 规则 |
|---|---|---|
| `atnas/` | ATNAS 治理文档 | 可自由修改 |
| `docs/` | ATNAS 文档 | 可自由修改 |
| `docs/upstream/` | 导入的上游工程档案 | 只读存档：作为风险登记册的证据引用，**不要改写成自己的口径** |
| `engine/` `webui/` `nixos/` | 代码 | 按 §6 门禁维护 |

> 代码内仍大量沿用上游的 `nasty` 标识符（crate 名、`services.nasty`、`/var/lib/nasty` 等），这是**有意的**：改名是破坏性变更，见 [REBRAND.md](REBRAND.md) B 节的迁移方案。

---

## 5. 相位映射（避免与上游编号撞车）

上游 `docs/upstream/engineering-improvement-roadmap.md` 已有**三个** P0（Authentication And Authorization / Core Data Safety / Firewall, Updates, And Release Safety）。宪章的"P0–P7"与之同名不同义 → **本仓库一律使用 A0–A7**。

| ATNAS 相位 | 内容 | 对应上游既有 ID | 当前状态 |
|---|---|---|---|
| **A0** | 基线评估与硬件验证 | — | 基线锁定 ✅ / 硬件验证 ❌ 待靶机 |
| **A0.5** | 授权与审计可判定性 | AUTH-3、AUTH-4 | **进行中**（见 `ACCEPTANCE-A0.5.md`） |
| A1 | 统一 UI、RBAC、审计 | AUTH-3、ARCH-2（任务中心） | 大部分已具备，需对齐 |
| A2 | 存储生命周期与动态调整 | — | 已具备，需 UI 补齐与验收 |
| A3 | 虚拟化与硬件直通 | — | 代码在，**零硬件验证** |
| A4 | 共享与非 IT 用户层 | — | 已具备；PWA 缺失 |
| A5 | 数据保护纵深 | — | 已具备 restic；**PBS/borg/不可变保护缺失** |
| A6 | 易用性与美观度 | — | 部分 |
| A7 | 生态与发布 | — | OpenAPI/Compose 已具备 |

> **对照 `BASELINE.md` 第 3 节的能力矩阵**：A1–A5 的大部分已在基线里，不要再造并行实现。

---

## 6. 门禁（Definition of Done）

| 层级 | 命令 | 环境 | 现状 |
|---|---|---|---|
| T1 | `cargo fmt --all -- --check` + `cargo test --workspace --all-targets` | WSL2/Linux | ✅ **1518 passed / 0 failed**（已验证） |
| T1 | `npm run check` + `npx vitest run` | 任意（含 Windows） | ✅ **397 passed / 0 错**（已验证） |
| T2 | `nix build .#checks.x86_64-linux.*`（7 个） | Linux + `/dev/kvm` | ⬜ **未执行**（需装 nix） |
| T3 | 硬件协议（`ACCEPTANCE-A0.5.md` §4） | 物理靶机 | ⬜ **未执行** |

**任何"能力已就位"的主张，必须指向上表某一行已通过的记录。菜单存在不算。**

---

## 7. 文档清单与更新责任

> 宪章要求"及时更新所有文档"。以下是唯一的文档索引；**任何改动若涉及下表"更新触发"列，必须在同一 PR 内更新对应文档，否则 CI/评审可拒**。

| 文档 | 内容 | 更新触发 |
|---|---|---|
| `atnas/BASELINE.md` | 基线 commit、代码库地图、能力矩阵 | 上游同步、新增/删除 crate、能力判定变化 |
| `atnas/RISK-REGISTER.md` | 风险登记册（含已复核/未验证标注） | 修复任何风险、发现新风险、复核结论变化 |
| `atnas/ACCEPTANCE-A0.5.md` | 验收口径、门禁、硬件协议、执行记录 | 每次门禁执行、相位切换 |
| `atnas/ENVIRONMENT.md` | 构建环境实测记录 | 工具链/环境变更、新增依赖（如本次 `jq`） |
| `atnas/REBRAND.md` | 品牌与上游耦合缺口清单（更新源、遥测、介质、代码标识符） | 解决/新增任何品牌或上游耦合缺口 |
| `atnas/UI-AUDIT.md` | WebUI 诊断与改造方案（样式/交互/页面层级，含优先级清单与验收判据） | 完成任一 P 级项、棘轮基线变化 |
| `atnas/AUTHZ-MATRIX.md` | **生成物**：method × role 授权矩阵（来自本仓库二进制的 OpenAPI） | 每次引擎方法集或角色声明变化后重新生成，禁止手改 |
| `atnas/BRAND-MIGRATION-PLAN.md` | 剩余品牌标识符全量清单与迁移时序（26 组，按爆炸半径 L0–L4） | 每完成一组迁移后更新对应条目 |
| `atnas/DEPLOYMENT.md` | 部署到真实设备的完整流程、坑与验证结果 | 部署方式变化、目标机环境变化 |
| `atnas/T2-INTEGRATION-REPORT.md` | T2 集成门禁（7 项 NixOS VM 测试）实测报告 | 每次复跑 `checks.x86_64-linux.*` 后 |
| `atnas/I18N.md` | 中英双语机制、进度、边界与踩过的坑 | 每批页面翻译完成后 |
| `atnas/UI-BENCHMARK.md` | 对标 fnOS / ZimaOS 的交互差距（每条带来源 URL 与可执行验收判据） | 每完成一个对标项后更新附录 |
| `atnas/FEATURE-PARITY.md` | **功能**对标表：ATNAS vs 群晖 DSM vs 飞牛，含刻意不做的取舍 | 每个功能落地或缺席变化时 |
| `atnas/DESKTOP.md` | **交互范式**：桌面化的原则、分层、分阶段、以及技术评审的硬约束（授权/会话/层级/Esc/门禁 DOM 契约） | 每次桌面化改动前必读 |
| `atnas/APP-STORE.md` | 应用商店路线图：模板库现状、预装原则、P0/P1/P2 清单、A2/A3 阶段 | 每落地一个模板或一个阶段时 |
| `atnas/scripts/smoke-e2e.mjs` | **E2E 门禁**：82 条断言 / 27 条路由，真机实跑 | 每次部署后必跑 |
| `atnas/scripts/acceptance-smoke.mjs` | **功能性验收**：真机建共享/校验/删除/恢复，自清理 | 每次部署后必跑（会短暂改动数据） |
| `atnas/PROJECT.md` | 本文件：仓库治理与相位映射 | 分支模型/门禁/相位变化 |
| `atnas/README.md` | 入口索引 | 新增文档时 |
| `README.md`（根） | 产品门面：能力、产品化状态、门禁现状 | 能力判定变化、发布阻断项增减 |
| `INSTALL.md` / `UPDATE.md` | 安装与更新（含上游耦合警告） | 安装器/更新源变更 |
| `CHANGELOG.md` | ATNAS 变更日志 | 每次合并到 `main` |
| `docs/README.md` | 文档分区说明 | 文档分区规则变化 |
| `docs/upstream/**` | 导入的上游工程档案 | **禁止修改**：只读存档，风险登记册引用其为证据 |

> 上游自带文档（`docs/upstream/`、`INSTALL.md` 中的技术步骤来源）**不在翻译重写范围**；ATNAS 的补充一律写在 `atnas/` 或 `docs/` 顶层。
> 根目录产品文档（`README.md`、`INSTALL.md`、`FAQ.md`、`UPDATE.md`、`CONTRIBUTING.md`、`CHANGELOG.md`）已全部按 ATNAS 重写 —— 这些**是**我们的文档，需要与代码同步维护。

---

## 8. 标签

| 标签 | 含义 |
|---|---|
| `risk:high` / `risk:medium` / `risk:low` | 对应风险登记册严重度 |
| `verified` | 有可复核的执行证据（测试/日志） |
| `unverified` | 仅有代码或推断，无执行证据 |
| `needs-linux` | 需 Linux + Rust 工具链才能验证 |
| `needs-hardware` | 需物理靶机 |
| `imported` | 涉及导入的上游代码/档案 |
| `phase:a0` … `phase:a7` | 相位归属 |

---

## 9. Issue 工作流

每条风险 / 任务建 issue，**标题格式**：`[A<相位>] <动作> — <对象>`，正文必须包含：

```
## 结论 / 目标
## 证据与位置   （文件:行号）
## 验收判据     （可执行命令 + 期望输出）
## 回滚方式
## 覆盖缺口     （未验证的部分，必须写）
```

无"验收判据"的 issue 不进入排期。
