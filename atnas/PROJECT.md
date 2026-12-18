# ATNAS 项目管理规范

> 本仓库：https://github.com/hnmrxz/atnas
> 本文是**仓库治理**与**"项目现在处于什么状态"的唯一口径**：交付数字、门禁结果、相位判定只在这里定义一次，其它文档引用本文，不另写一套。
> 历史沿革（基线从哪来、历史怎么压缩、每个相位经历了什么）**不在本文** —— 由 `atnas/HISTORY.md` 承载；本文只描述现在。

---

## 1. ATNAS 是什么

ATNAS 是构建在 **NixOS + bcachefs** 之上的 NAS 操作系统：把通用硬件变成存储设备，提供 NFS、SMB、iSCSI、NVMe-oF，并包含 KVM 虚拟化、Docker 应用、PCIe/USB 直通、快照与备份编排 —— 全部从**一个 Web UI** 管理，系统更新原子化、可回滚。代码基础来自 Atnas（GPL-3.0），本仓库是**独立项目**，不与上游同步。

---

## 2. 远端与分支

| remote | 地址 | 用途 |
|---|---|---|
| `origin` | `hnmrxz/atnas` | **唯一仓库**，一切开发在此 |

| 分支 | 用途 |
|---|---|
| `main` | 稳定线。受分支保护：**只能通过 PR 合并**，必需检查全绿才可合 |
| `atnas/aN-<slug>` | 相位内的工作分支，例如 `atnas/a0.5-gate` |
| `atnas/<slug>` | 主题分支（文档、发布、单点修复） |

**规则**

1. 一切改动走分支 + PR；`main` 已开启分支保护（`strict` 必需检查、`enforce_admins` 开启），**直推不可行**。
2. 每个 PR 必须附：**测试**、**文档**、**回滚说明**。
3. 破坏性存储操作的 PR 必须带 dry-run 与预检证据。
4. 硬件相关 PR 必须附**实测日志**（命令记录 + 内核日志），不接受"应该可以"。

---

## 3. 目录归属

上游历史已归零，因此**不存在 merge 冲突问题**。目录归属只用于表达"谁维护这份内容"：

| 目录 | 归属 | 规则 |
|---|---|---|
| `atnas/` | ATNAS 治理文档 | 可自由修改 |
| `docs/` | ATNAS 文档 | 可自由修改 |
| `docs/upstream/` | 导入的上游工程档案 | 只读存档：作为风险登记册的证据引用，**不要改写成自己的口径** |
| `engine/` `webui/` `nixos/` `templates/` | 代码与数据 | 按 §5 门禁维护 |

> 代码与 NixOS 选项内的标识符已迁移为 `atnas`（crate/二进制名、`ATNAS_*` 环境变量、`/var/lib/atnas`）；旧名只在回滚面保留并被接受：`atnas-*.service` unit 别名、`services.atnas` 选项别名、`#atnas` 配置名、`atnas_session` cookie、`ATNAS_*` 环境变量、`x-atnas-*` 请求头。迁移方案与爆炸半径见 [HISTORY.md](HISTORY.md)。

---

## 4. 相位映射（避免与上游编号撞车）

上游 `docs/upstream/engineering-improvement-roadmap.md` 已有**三个** P0（Authentication And Authorization / Core Data Safety / Firewall, Updates, And Release Safety）。宪章的 "P0–P7" 与之同名不同义 → **本仓库一律使用 A0–A7**。

| ATNAS 相位 | 内容 | 对应上游既有 ID | 当前状态 |
|---|---|---|---|
| **A0** | 基线评估与硬件验证 | — | 基线锁定 ✅ / **硬件验证 ❌ 无证据**（issue #8；唯一"真机"是一台 VM，不是物理靶机） |
| **A0.5** | 授权与审计可判定性 | AUTH-3、AUTH-4 | **主体完成**：R1 / R1b / R3 已修复并有测试；R2 部分缓解。逐条状态见 [RISK-REGISTER.md](RISK-REGISTER.md) 与 [HISTORY.md](HISTORY.md) |
| **A1** | 统一 UI、RBAC、审计 | AUTH-3、ARCH-2（任务中心） | **进行中**：每个管理路由页都有 `PAGE_POLICY` 条目（`portal` / `share` / `menu` / `desktop` 四个非管理页按设计豁免，`desktop` 的窗口在挂载时逐个过 `canOpenDesktopPage`）、`x-atnas-access` 三值已发布、桌面化 R0/R1/R2 + **A1.1 收尾**已落地：`/desktop` 是登录落地、经典控制台是显式模式（桌面不渲染侧栏**及其手机抽屉**，`div[data-shell-mode]` 发布当前模式，三个宽度的切换入口都在），切换/刷新/前进后退/深链/角色/会话过期/375px 由 A23–A30 以真输入证明（[DESKTOP.md](DESKTOP.md) §4.5） |
| A2 | 存储生命周期与动态调整 | — | 能力与 UI 均具备；**物理硬件侧未验收** |
| A3 | 虚拟化与硬件直通 | — | 代码在，**零物理硬件验证** |
| A4 | 共享与非 IT 用户层 | — | 已具备（四协议 + 访客共享 + 文件门户）；PWA 可安装，**无原生 App** |
| A5 | 数据保护纵深 | — | 已具备加密去重备份 + 恢复 + 校验（restic 兼容仓库，`rustic_core`）+ **快照写保护（WORM，`snapshot.lock.*` + `/subvolumes` 的锁定/延长/释放与删除禁用）**；**PBS/borg/备份目标侧对象锁仍缺失** |
| A6 | 易用性与美观度 | — | 大部分落地：i18n、回收站、统一搜索、相册、下载、通知历史、需要注意面板、桌面/移动模型；**应用商店只有模板库** |
| A7 | 生态与发布 | — | 发布介质已落地（v0.1.4 三份 release + tag 校验 + 启动验证）；**自有二进制缓存未完成**（issue #11）；OpenAPI/Compose 已具备 |

> **"当前在哪一相位"的唯一口径**：A0 **未闭合**（缺硬件证据），A0.5 主体完成，**当前工作面是 A1**。任何文档不得再写"ATNAS 处于 A0 阶段"而不提硬件验证缺口。
>
> ⚠️ **命名撞车**：`HISTORY.md` 的 `A1/A2/A3` 是**发布阻断项编号**，不是本表的相位。两者同名不同义，引用时必须带文件名。

---

## 5. 门禁（Definition of Done）

> **本仓库"当前门禁数字"的唯一来源是 [`evidence.json`](evidence.json)**：一个提交、一个时间、每个门禁一个整数。本节与 [CI-STATUS.md](CI-STATUS.md) 只是它的引用；没测过的指标在它是 `null`，不许被写成 0。
>
> **"陈旧"的判据是代码变过，不是提交号变了**（2026-12-13 起）。数字属于**树**而不属于提交号：
> `check-docs` 看的是「`evidence.sha` 之后有没有 `engine/`、`webui/`、`nixos/`、`templates/`、
> `flake.*`、`atnas/scripts/` 的改动」，而不是 ancestry。三个后果：① 一次纯文档合并不会让
> 数字变陈旧；② squash 产生的新提交号不会；③ **数字可以在 PR 上记录**（用 PR 的 run id），
> 因为 PR 的树与 squash 后的树代码相同 —— 不必再为一个数字单开一个 PR。
> 下表是当前提交上的快照，不是随仓库自动生长的常量：**下一个改动 `engine/`、`webui/`、`nixos/` 或 `atnas/scripts/` 的人必须重跑对应行，更新 `evidence.json`，并在同一 PR 内更新本节数字。** 这三件事由 `atnas/scripts/check-docs.mjs` 在 CI 的 `docs-consistency` job 里强制：引用的数字与 `evidence.json` 不一致就红。

| 层级 | 命令 | 环境 | 现状 |
|---|---|---|---|
| T1 | `cargo fmt --all -- --check` + `cargo clippy --workspace --all-targets --no-deps -- -D warnings` | WSL2 Ubuntu 24.04 / cargo 1.99.1 | ✅ rc=0，clippy 无 finding |
| T1 | `cargo test --workspace --all-targets` | 同上 | ✅ **2195 passed / 0 failed，10 个 target**（CI run `49228397757` 的 `Engine (fmt, clippy, test)` job，见 [CI-STATUS.md](CI-STATUS.md) §4.1） |
| T1 | `npm run check` + `npx vitest run` | Node 22（`ci.yml` 与 [ENVIRONMENT.md](ENVIRONMENT.md) 声明的工具链） | ✅ **173 files / 2767 tests passed**；`svelte-check found 0 errors and 0 warnings`（CI run `49228397757` 的 `WebUI` job） |
| T1 | `cargo deny check`（依赖漏洞/许可/来源） | WSL2，cargo-deny 0.22.3 | ✅ advisories / bans / licenses / sources 四项全 ok |
| T2 | `nix build .#checks.x86_64-linux.*`（7 个） | WSL2 + 嵌套 KVM | 🟡 **7/7**，但记录停在 `8fa1ebf6`（2026-12-10），**未在 HEAD 复跑**，aarch64 未测 —— 见 [HISTORY.md](HISTORY.md) |
| T3 | 硬件协议（[HISTORY.md](HISTORY.md) §4） | 物理靶机 | ⬜ **未执行**（issue #8；无任何物理测试证据） |
| E2E | `node atnas/scripts/smoke-e2e.mjs` / `smoke-interactions.mjs` / `smoke-desktop.mjs` | 真机 + 浏览器（CDP）；CI 侧见 `browser-e2e.yml` | 🟡 **hermetic 栈实测（run `49228397724`）：`smoke-e2e` 85 断言；`smoke-interactions` 55 断言 / 6 条流程，`files-menu` 与 `delete-undo` 因没有挂载文件系统跳过，门禁因此打印 `PARTIAL` 而不是 `PASS`**。**`smoke-desktop` 未在本提交测量** —— 它只跑真机 job，而真机 job 缺 `ATNAS_E2E_BASE` / `ATNAS_E2E_PASSWORD`，从未执行过。`browser-e2e.yml` 在命中 `webui/**`、`engine/**`、`nixos/**`、`atnas/scripts/**`、`flake.*` 的 PR **与 main push** 上跑 hermetic（runner 自建引擎 + WebUI，真 CDP），边界见 [CI-STATUS.md](CI-STATUS.md) §6.1 |
| CI | GitHub Actions | ubuntu-latest | ✅ `main` 受保护，合并 PR 必须通过 6 个必需检查；`main` 上每次合并都会真实运行 CI / Security / Integration / Nix engine build；`browser-e2e.yml` 在命中路径的 PR 上运行，`docs-consistency` 与包体积预算随 `CI` 一起跑（均尚未设为必需检查） —— 见 [CI-STATUS.md](CI-STATUS.md) |
| Perf | `node atnas/scripts/check-bundle-budget.mjs --dir webui/build` | ubuntu-latest（CI 的 `WebUI` job，Node 22） | ✅ gzip 预算：entry 4.2 ≤ 6 KB、全部 JS 1739.2 ≤ 1820 KB、全部 CSS 27.8 ≤ 34 KB、最大 chunk 292.9 ≤ 310 KB（run `49228397757` 的 `WebUI` job；[bundle-budget.json](bundle-budget.json)，[evidence.json](evidence.json)） |
| A11y | `node atnas/scripts/smoke-a11y.mjs --base <url> --password <pw>` | CI 的 `Browser E2E` hermetic job（1440×900，29 条路由全扫，axe WCAG 2.2 A/AA） | 🟢 **critical 0 / serious 0 / moderate 0 / minor 0（节点数）**（run `49228397724` 的 hermetic job 日志原句）；基线棘轮只降不升，见 [a11y-baseline.json](a11y-baseline.json) |
| Visual | `node atnas/scripts/smoke-visual.mjs --base <url> --password <pw>` | CI 的 `Browser E2E` hermetic job（1440×900 明/暗 + 375×812 手机，11 张静态页） | ✅ 11 张基线匹配（0 像素差，run `49228397724`；桌面 2 张基线在 #131 新增）；基线在 [visual-baseline/](visual-baseline/)，边界见 [CI-STATUS.md](CI-STATUS.md) §6.5 |

**任何"能力已就位"的主张，必须指向上表某一行已通过的记录。菜单存在不算。**

---

## 6. 当前交付状态

| 项 | 值 |
|---|---|
| 版本 | **0.1.4**（`engine/Cargo.toml` 的 `workspace.package.version`） |
| Rust crate | **10 个**（`atnas-engine` / `atnas-common` / `atnas-metrics` / `atnas-storage` / `atnas-sharing` / `atnas-snapshot` / `atnas-system` / `atnas-vm` / `atnas-apps` / `atnas-backup`） |
| WebUI 路由页 | **36 个**（`webui/src/routes/**/+page.svelte`，含 `/desktop`） |
| JSON-RPC 方法 | **410 个**（`registry/methods.rs` 里 410 个 `Method` 条目，可静态核对：`grep -c 'Method {'`）。`x-atnas-role` **410/410**；`x-atnas-access` 的三值分布**尚未重新生成**——[AUTHZ-MATRIX.md](AUTHZ-MATRIX.md) 仍是 407 个方法的旧快照（issue #59），需要一台有引擎的机器重跑 `atnas/scripts/gen-authz-matrix.mjs` |
| 官方应用模板 | **14 个**（`templates/<slug>/`，P0 6 + P1 8） |
| 发布 | **v0.1.4**：`atnas-installer-x86_64.iso` **1,401,028,608 B**、`atnas-installer-aarch64.iso` **1,346,760,704 B**，每架构**单一资产**（不拆分），附 `SHA256SUMS` 与逐资产 `.sha256` |
| 发布验证 | x86_64 ISO 已在 qemu 中启动到安装程序提示符（`ATNAS v0.1.4` / `atnas-install`），VGA 截图核实。**2026-12-13 新增**：① 一次端到端完整安装（loop 磁盘镜像，BIOS）跑通并从该盘首次启动到 `atnas login:`；② **aarch64 ISO 也在 UEFI + QEMU 下启动到了安装器**（截图 [evidence/c2-aarch64-installer.png](evidence/c2-aarch64-installer.png)）。截图与修法见 [ROADMAP-1.0.md](ROADMAP-1.0.md) §C1a / §C2-注。**未验证**：物理硬件、从 ISO 介质安装、aarch64 上完成安装 —— 见 [CI-STATUS.md](CI-STATUS.md) |
| 真机部署 | 一台 VM（`192.168.118.128`）运行本仓库代码，流程见 [DEPLOYMENT.md](DEPLOYMENT.md) |

---

## 7. 仍未闭合的项

**未关闭的 issue**

| # | 项 | 现状 |
|---|---|---|
| [#8](https://github.com/hnmrxz/atnas/issues/8) | A0 硬件靶机执行 P0 协议 | 无物理靶机执行记录（唯一"真机"是 VM） |
| [#11](https://github.com/hnmrxz/atnas/issues/11) | 安装器引用与二进制缓存改指 ATNAS | 安装器引用已改指 ATNAS（tag 校验 + 三份 release）；**上游缓存已从信任列表移除**，改用默认缓存 + 本地构建，`atnas.binaryCache.*` 留给自有缓存 |
| [#12](https://github.com/hnmrxz/atnas/issues/12) | 代码内品牌标识符迁移 | crate 名/二进制/`ATNAS_*`/`/var/lib/atnas`/unit 已是 `atnas-*`；回滚面仍接受 `atnas-*.service`、`services.atnas`、`atnas_session`、`ATNAS_*`、`x-atnas-*` |
| [#18](https://github.com/hnmrxz/atnas/issues/18) | 限定会话能看到多少整机信息 | 口径未定（`system.disks` 序列号、`fs.dependents` 可指名兄弟文件系统） |

**未关闭的风险与能力缺口**

| 项 | 现状 | 位置 |
|---|---|---|
| R2 剩余 | 2 处角色声明与实际门不符（`apps.container.logs`、`system.ssh.status`），属产品决策 | `router/authorization_guard_tests.rs` 的 `KNOWN_ROLE_MISMATCHES`；[RISK-REGISTER.md](RISK-REGISTER.md) R2 |
| R4–R8 | 变更审计字段、二次确认的服务端语义、NFS `insecure`/`no_root_squash`、SMB 签名、浏览器门禁不进 CI | [RISK-REGISTER.md](RISK-REGISTER.md) |
| 数据保护纵深 | restic 兼容仓库（`rustic_core`）的备份/恢复/校验已具备；**快照写保护（WORM）引擎侧已落地**（`snapshot.lock.*`，删除与保留策略都遵守锁）；**备份目标侧的不可变保护（PBS/borg/S3 对象锁）仍缺失** | [HISTORY.md](HISTORY.md) §3、[FEATURE-PARITY.md](FEATURE-PARITY.md) |
| 安装验证 | 安装程序提示符已有（x86_64 与 aarch64 各一次，均截图核实）；**完整安装到磁盘（loop 镜像，BIOS）已跑通并首次启动**（2026-12-13，见 [ROADMAP-1.0.md](ROADMAP-1.0.md) §C1a / §C2-注）；**从 ISO 介质安装、aarch64 上完成安装、物理硬件仍未验证** | [CI-STATUS.md](CI-STATUS.md) |
| 应用商店 | 只有 14 个官方模板；无分类浏览 / 更新 / 卸载 / 官方认证 | [APP-STORE.md](APP-STORE.md) |
| 移动端 | 响应式 + 手机模型 + 平板分屏 + PWA；**无原生 App** | [DESKTOP.md](DESKTOP.md) |

---

## 8. 文档索引与更新责任

> 以下是唯一的文档索引；**任何改动若涉及下表"更新触发"列，必须在同一 PR 内更新对应文档，否则评审可拒**。

**仓库治理与状态（`atnas/*.md`，20 份）**

| 文档 | 内容 | 更新触发 |
|---|---|---|
| [PROJECT.md](PROJECT.md) | 本文件：治理、相位映射、门禁与交付状态 | 分支模型 / 门禁数字 / 相位 / 交付状态变化 |
| [README.md](README.md) | `atnas/` 入口索引与状态摘要 | 新增文档、状态摘要变化 |
| [HISTORY.md](HISTORY.md) | 基线 commit、代码库地图、能力 × 实况矩阵 | 新增/删除 crate、能力判定变化 |
| [RISK-REGISTER.md](RISK-REGISTER.md) | 风险登记册（含已复核/未验证标注、禁止重造清单） | 修复任何风险、发现新风险、复核结论变化 |
| [HISTORY.md](HISTORY.md) | 验收口径、门禁分层、硬件协议、执行记录 | 每次门禁执行、相位切换 |
| [ENVIRONMENT.md](ENVIRONMENT.md) | 构建环境实测记录 | 工具链/环境变更、新增依赖 |
| [HISTORY.md](HISTORY.md) | 品牌与上游耦合缺口清单（更新源、遥测、介质、代码标识符） | 解决/新增任何品牌或上游耦合缺口 |
| [HISTORY.md](HISTORY.md) | 剩余品牌标识符全量清单与迁移时序（按爆炸半径 L0–L4） | 每完成一组迁移后更新对应条目 |
| [AUTHZ-MATRIX.md](AUTHZ-MATRIX.md) | **生成物**：method × role 授权矩阵（来自本仓库二进制的 OpenAPI） | 引擎方法集或角色声明变化后重新生成，**禁止手改** |
| [UI-AUDIT.md](UI-AUDIT.md) | WebUI 诊断与改造方案（含优先级清单与验收判据） | 完成任一 P 级项、棘轮基线变化 |
| [UI-BENCHMARK.md](UI-BENCHMARK.md) | 对标 fnOS / ZimaOS 的**交互**差距（每条带来源 URL 与验收判据） | 每完成一个对标项后更新附录 |
| [FEATURE-PARITY.md](FEATURE-PARITY.md) | 对标 DSM / fnOS / ZimaOS 的**功能**表，含刻意不做的取舍 | 每个功能落地或缺席变化时 |
| [DESKTOP.md](DESKTOP.md) | 交互范式：桌面化原则、分层、冻结契约、门禁场景与完成记录 | 每次桌面化改动前必读、改完更新记录 |
| [I18N.md](I18N.md) | 中英双语机制、进度、边界与已知盲区 | 每批页面翻译完成、棘轮变化 |
| [APP-STORE.md](APP-STORE.md) | 应用商店现状：模板库、预装原则、后续清单 | 每落地一个模板或一个阶段 |
| [DEPLOYMENT.md](DEPLOYMENT.md) | 部署到设备的完整流程、坑与验证结果 | 部署方式变化、目标机环境变化 |
| [HISTORY.md](HISTORY.md) | T2 集成门禁（7 项 NixOS VM 测试）实测报告 | 每次复跑 `checks.x86_64-linux.*` 后 |
| [UPGRADE-ROLLBACK.md](UPGRADE-ROLLBACK.md) | 升级与回滚的**唯一规程**（含被否定的废弃步骤隔离区） | 规程变化、演练完成后 |
| [CI-STATUS.md](CI-STATUS.md) | GitHub Actions 台账：跑什么、卡什么、最近一次结果、ISO 发布与启动验证 | 每次 workflow 变化或发布 |
| [ROADMAP-1.0.md](ROADMAP-1.0.md) | **1.0 的出口判据**（A–H 八组，每条都要 run id 或命令输出）与 Beta / RC / 1.0 的阶段划分；含刻意不做的清单 | 完成或否决任一判据时 |

**门禁脚本（`atnas/scripts/`）**

| 脚本 | 内容 | 更新触发 |
|---|---|---|
| [smoke-e2e.mjs](scripts/smoke-e2e.mjs) | E2E 门禁：**86 条断言 / 29 条路由**；PR 命中路径时在 `browser-e2e.yml` 的 hermetic job 跑，真机 job 也跑 | 每次部署后必跑；改动门禁或页面后看 CI |
| [smoke-interactions.mjs](scripts/smoke-interactions.mjs) | 交互门禁：**75 条断言 / 8 条流程**，证明控件真的驱动引擎 | 同上 |
| [smoke-desktop.mjs](scripts/smoke-desktop.mjs) | 桌面门禁：**36 条流程**（断言数随运行而定；最近一次整套运行记录为 358 条），覆盖 [DESKTOP.md](DESKTOP.md) 的 A1–A31；要挂载文件系统与真实引擎状态，只在真机 job 跑，**当前 CI 未测量** | 每次桌面化改动后必跑 |
| [acceptance-smoke.mjs](scripts/acceptance-smoke.mjs) | 功能性验收：真机建共享/校验/删除/恢复，自清理 | 每次部署后必跑（会短暂改动数据） |
| [gen-authz-matrix.mjs](scripts/gen-authz-matrix.mjs) | 从 `openapi.json` 重新生成 [AUTHZ-MATRIX.md](AUTHZ-MATRIX.md) | 引擎方法集变化后 |
| [collect-evidence.mjs](scripts/collect-evidence.mjs) | 维护 [evidence.json](evidence.json)：`check` 校验形状与 sha，`merge <dir>` 合并 CI 的 fragment，`print` 出人读表 | 每次复跑 T1/E2E 后（与文档同一提交） |
| [check-docs.mjs](scripts/check-docs.mjs) | 文档一致性门禁：相对链接、锚点、`atnas/README.md` 索引完整性、PROJECT/CI-STATUS 引用的门禁数字必须等于 `evidence.json`、CI-STATUS 的「最近一次 main」必须等于 evidence 的 sha | PR 改动任何 `*.md` 或 `evidence.json`；CI 的 `docs-consistency` job |
| [check-bundle-budget.mjs](scripts/check-bundle-budget.mjs) | 包体积预算：gzip 后的 entry / 全部 JS / 全部 CSS / 最大 chunk 与 [bundle-budget.json](bundle-budget.json) 比较；`--fragment` 写 evidence fragment | 每次 `webui/build` 产物变化；CI 的 `WebUI` job 里必跑 |
| [smoke-a11y.mjs](scripts/smoke-a11y.mjs) | 无障碍门禁：axe 注入现有 CDP 栈，扫 29 条路由（列表从 `smoke-e2e.mjs` 读），与 [a11y-baseline.json](a11y-baseline.json) 做棘轮；无 baseline 时写 candidate 而不猜 | 修完一类规则后 `--write-baseline` 下调；CI 的 `Browser E2E` hermetic job |
| [smoke-visual.mjs](scripts/smoke-visual.mjs) | 视觉回归：11 张截图（明/暗 × 桌面/手机）与 [visual-baseline/](visual-baseline/)（**2026-12-13 起暂停为阻塞门禁**，见 [CI-STATUS.md](CI-STATUS.md) §6.5） 里的 PNG 做像素比对；无基线时写 candidate 而不猜 | UI 改动后；要更新基线就在同一条 hermetic 栈上重拍并在 PR 里说明 |

**仓库根与 `docs/`**

| 文档 | 内容 |
|---|---|
| [../README.md](../README.md) | 产品门面：能力、产品化状态、门禁现状 |
| [../INSTALL.md](../INSTALL.md) / [../UPDATE.md](../UPDATE.md) | 安装与更新（含上游耦合警告） |
| [../FAQ.md](../FAQ.md) / [../CONTRIBUTING.md](../CONTRIBUTING.md) | 常见问题、贡献指南 |
| [../CHANGELOG.md](../CHANGELOG.md) | ATNAS 变更日志 |
| [../THIRD-PARTY-LICENSES.md](../THIRD-PARTY-LICENSES.md) | 第三方许可 |
| [../docs/README.md](../docs/README.md) | 文档分区说明 |
| `docs/upstream/**` | 导入的上游工程档案：**禁止修改**，只读存档 |

> 上游自带文档（`docs/upstream/`）**不在翻译重写范围**；ATNAS 的补充一律写在 `atnas/` 或 `docs/` 顶层。

---

## 9. 标签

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

## 10. Issue 工作流

每条风险 / 任务建 issue，**标题格式**：`[A<相位>] <动作> — <对象>`，正文必须包含：

```
## 结论 / 目标
## 证据与位置   （文件:行号）
## 验收判据     （可执行命令 + 期望输出）
## 回滚方式
## 覆盖缺口     （未验证的部分，必须写）
```

无"验收判据"的 issue 不进入排期。
