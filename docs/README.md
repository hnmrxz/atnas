# docs/ 目录说明

本目录是 **ATNAS 的文档区**。它与导入的上游工程档案明确分区：一眼看得出哪些是我们的文档，哪些是代码来源的历史记录。

## 分区

| 路径 | 归属 | 维护规则 |
|---|---|---|
| `docs/`（本层） | **ATNAS 自有** | 可自由新增与修改 |
| `docs/upstream/` | **上游 NASty 工程档案** | **只读**，逐字保留 |
| `docs/upstream/screenshots/` | 上游旧 UI 截图（NASty 品牌） | **只读**存档。ATNAS 自有截图在 `images/` |
| `atnas/` | **ATNAS 项目治理文档** | 可自由修改，见 [../atnas/PROJECT.md](../atnas/PROJECT.md) |

## 为什么保留 `docs/upstream/`

`docs/upstream/` 下有 29 份上游工程文档（合计约 300 KB），包括：

- `api-role-review.md` —— 上游对 329 个 RPC 方法的授权评审（**ATNAS 的风险登记册引用它为证据**）
- `engineering-improvement-roadmap.md` —— 48 项路线图台账（ATNAS 的相位映射与它对照）
- `operations-control-center.md` —— 任务中心设计（避免重复建设的依据）
- `adr/`、`plans/`、`superpowers/plans/` —— 上游设计与实施记录
- `CHANGELOG-NASty.md` —— 上游历史变更日志（约 110 KB）

保留它们是**有意为之**，理由有三：

1. **可审计性** —— ATNAS 的风险登记册与验收文档直接引用这些文件作为证据。删掉或改写会让自己的引用失效。
2. **不篡改历史** —— 这些是导入代码自带的记录，不是我们的。把上游的工程决策文档改写成自己的口径，会让审计链失真。
3. **可追溯** —— 后人排查某个设计为什么长这样时，能直接读到当时的决策依据。

> 因此：**要表达 ATNAS 的立场，请写新的文档到 `atnas/` 或 `docs/`，不要改写 `docs/upstream/`。** 这条已写入 [CONTRIBUTING.md](../CONTRIBUTING.md)。

## 当前 ATNAS 文档索引

| 文档 | 内容 |
|---|---|
| [../atnas/README.md](../atnas/README.md) | 项目入口与状态 |
| [../atnas/PROJECT.md](../atnas/PROJECT.md) | 仓库治理、分支模型、A0–A7 相位、文档更新触发规则 |
| [../atnas/BASELINE.md](../atnas/BASELINE.md) | 基线锁定、代码库地图、能力 × 实况矩阵 |
| [../atnas/RISK-REGISTER.md](../atnas/RISK-REGISTER.md) | 风险登记册 |
| [../atnas/ACCEPTANCE-A0.5.md](../atnas/ACCEPTANCE-A0.5.md) | 验收口径与门禁、硬件验证协议 |
| [../atnas/ENVIRONMENT.md](../atnas/ENVIRONMENT.md) | 构建环境实测记录 |
| [../atnas/REBRAND.md](../atnas/REBRAND.md) | 品牌与上游耦合缺口 |

## 生成的文档

`docs/api.md` 由引擎在运行时生成（`nasty-engine registry` 的 markdown 渲染器），不在 git 中跟踪。生成：

```bash
cd engine && cargo run -p nasty-engine -- --dump-docs
```

> 注意：`docs/upstream/engineering-improvement-roadmap.md` 中提到的 `docs/api.md` 指向的正是这个生成产物。
