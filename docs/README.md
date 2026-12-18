# docs/ 目录说明

这个目录下面只有两种东西，规则完全不同：

| 路径 | 是什么 | 维护规则 |
|---|---|---|
| `docs/upstream/` | **导入的上游工程档案**（来自 NASty） | **只读**，逐字保留。不要改写、不要删除 |
| 本目录（`docs/` 其它位置） | ATNAS 文档与生成物 | 可自由新增与修改 |

ATNAS 自己的工程文档在仓库根的 [`atnas/`](../atnas/README.md)，不在这个目录里。

## UI 重设计档案（按时间）

| 目录/文件 | 用途 | 状态 |
|---|---|---|
| [`design-v2/`](design-v2/README.md) | 商业化重设计 v2 设计基线（方向、tokens、控件、IA、样机） | 历史设计基线 |
| [`design-v3/`](design-v3/00-direction.md) | UI v3.1–v3.3 方向、计划与验收记录（`00-direction.md`、`01-v3.1-plan.md`、`02-v3.2-plan.md`、`03-v3.2-acceptance.md`、`04-v3.3-plan.md`） | 历史实施记录 |
| [`design-v4/00-v3.4-plan.md`](design-v4/00-v3.4-plan.md) | UI v3.4 计划与完成范围 | 历史实施记录 |
| [`design-v4/01-v3.5-plan.md`](design-v4/01-v3.5-plan.md) | **UI v3.5 当前状态总览、P0/P1/P2 验收清单、阻塞条件、v0.1.6 ISO 证据** | **当前主文档** |
| [`design-v4/evidence/`](design-v4/evidence) | v3.5 真机证据（Sharing 真实 NFS 路径聚合截图） | 当前证据 |

> 当前真实状态以 [`design-v4/01-v3.5-plan.md`](design-v4/01-v3.5-plan.md) 和 [`atnas/CI-STATUS.md`](../atnas/CI-STATUS.md) 顶部最新章节为准；`design-v2/`、`design-v3/`、`design-v4/00-v3.4-plan.md` 保留为历史记录，不要求与最新状态逐字一致。
> 逐轮实施/验证细节（R197–R219，含 CI run id 与真机证据）在 [`design-v2/07-implementation-log.md`](design-v2/07-implementation-log.md)。

## `docs/upstream/` 是什么

它是导入代码时一并带过来的上游工程记录，**不是我们的文档，也不是待办清单**：

- 24 份顶层工程文档，另有 `adr/`、`plans/`、`superpowers/plans/` 下 6 份设计与实施记录
  （合计 30 份 Markdown），再加 7 张上游旧 UI 截图（`screenshots/`，NASty 品牌）
- 内容包括 `api-role-review.md`（上游对 RPC 方法的授权评审）、
  `engineering-improvement-roadmap.md`（48 项路线图台账）、`operations-control-center.md`
  （任务中心设计）、以及 `CHANGELOG-NASty.md`（上游历史变更日志）

保留它的三个理由：

1. **可审计** —— 风险登记册与验收文档直接引用这些文件作为证据。改写会让自己的引用失效
2. **不篡改历史** —— 这些是导入代码自带的记录，不是我们的。把上游的工程决策改写成自己的口径，
   会让审计链失真
3. **可追溯** —— 后人排查某个设计为什么长这样时，能直接读到当时的决策依据

> 结论：**要表达 ATNAS 的立场，写新的文档到 [`atnas/`](../atnas/README.md) 或本目录，
> 不要改 `docs/upstream/`。** 这条规则也写在 [CONTRIBUTING.md](../CONTRIBUTING.md)。

## 去哪里找什么

| 你想知道 | 去哪里 |
|---|---|
| ATNAS 是什么、现在能不能用 | [README.md](../README.md) |
| 怎么装 | [INSTALL.md](../INSTALL.md) |
| 怎么升级、怎么回滚 | [UPDATE.md](../UPDATE.md) |
| bcachefs / 硬件兼容 / 支持范围 | [FAQ.md](../FAQ.md) |
| 每个版本改了什么 | [CHANGELOG.md](../CHANGELOG.md) |
| 怎么贡献、门禁与棘轮 | [CONTRIBUTING.md](../CONTRIBUTING.md) |
| 相位、基线、风险册、门禁明细、事故复盘 | [atnas/](../atnas/README.md) |
| 桌面化之后要删掉经典侧栏的完整方案 | [desktop-consolidation-plan.md](desktop-consolidation-plan.md) |
| 界面设计系统（四层表面、导航职责、窗口规范、分批计划） | [ui-design-system.md](ui-design-system.md) |
| 上游当年怎么想的 | `docs/upstream/`（只读） |

`atnas/` 里的重点几份：

- [PROJECT.md](../atnas/PROJECT.md) —— 仓库治理、分支模型、A0–A7 相位、门禁数字的唯一来源
- [HISTORY.md](../atnas/HISTORY.md) —— 基线锁定、代码库地图、能力 × 实况矩阵
- [RISK-REGISTER.md](../atnas/RISK-REGISTER.md) —— 风险登记册（已复核 / 未验证分开标注）
- [UPGRADE-ROLLBACK.md](../atnas/UPGRADE-ROLLBACK.md) —— 升级与回滚的唯一权威规程
- [DESKTOP.md](../atnas/DESKTOP.md) · [I18N.md](../atnas/I18N.md) —— 桌面化与中英双语的完成记录
- [CI-STATUS.md](../atnas/CI-STATUS.md) —— CI 与发布的真实台账（含安装器启动验证）

## 生成物

引擎能把自己的方法注册表渲染成文档，产物**不在 git 中跟踪**：

```bash
cd engine
cargo run -p atnas-engine -- --dump-docs <输出目录>
```

会写出两个文件：

- `api.md` —— 按分组的方法参考（含 `x-atnas-role` / `x-atnas-access`）
- `openapi.json` —— 同一份注册表的 OpenAPI 表示，`atnas/AUTHZ-MATRIX.md` 就是用它的产物

> `--dump-docs` 需要一个输出目录参数，不是无参命令。
> `docs/upstream/engineering-improvement-roadmap.md` 里提到的 `docs/api.md` 指的就是这个生成物。
