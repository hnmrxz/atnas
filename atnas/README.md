# ATNAS

**单 Web UI 管理一切的 NAS 系统** —— 基于 [Atnas](https://github.com/atnas-project/atnas) 基线 `897e3a78` 分叉（GPL-3.0）。

对标 Proxmox VE（虚拟化/直通）、Synology DSM（数据保护）、fnOS（易用性）、ZimaOS（界面与容器体验）。

> **宪章铁律**：所有对标能力以**验收测试通过**为准，不以功能菜单存在为准。
>
> 本目录的文档索引只有这一份。门禁数字只看 [`PROJECT.md`](PROJECT.md) §5，CI 只看
> [`CI-STATUS.md`](CI-STATUS.md)，历史只看 [`HISTORY.md`](HISTORY.md) —— 三处之外的数字都是快照。

---

## 从哪里开始

| 你要做什么 | 先读 |
|---|---|
| 装一台 / 升级一台 | 仓库根 [`INSTALL.md`](../INSTALL.md)、[`UPDATE.md`](../UPDATE.md) |
| 在真机上做升级、回滚或负向演练 | [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) —— **唯一权威规程** |
| 把代码部署到一台新设备 | [`DEPLOYMENT.md`](DEPLOYMENT.md) |
| 判断"这个能力到底做完没有" | [`PROJECT.md`](PROJECT.md) §5 门禁 + [`FEATURE-PARITY.md`](FEATURE-PARITY.md) |
| 查一个已知风险或它的修复状态 | [`RISK-REGISTER.md`](RISK-REGISTER.md) |
| 改引擎的授权 / 审计代码 | [`AUTHZ-MATRIX.md`](AUTHZ-MATRIX.md)（生成物，禁止手改）+ [`PROJECT.md`](PROJECT.md) §5 |
| 改 WebUI 或写新页面 | [`UI-AUDIT.md`](UI-AUDIT.md)、[`I18N.md`](I18N.md)、[`DESKTOP.md`](DESKTOP.md) |
| 想知道"以前为什么这么做" | [`HISTORY.md`](HISTORY.md) |

---

## 文档索引

### 治理与记录

| 文档 | 一行用途 |
|---|---|
| [`PROJECT.md`](PROJECT.md) | 仓库治理：分支模型、A0–A7 相位映射、**门禁数字的唯一来源**、文档更新责任表 |
| [`HISTORY.md`](HISTORY.md) | 单一工程史：里程碑、品牌迁移的改名/不改名决策、两次真机事故的证据、T2 结果、明确未做的事 |
| [`CI-STATUS.md`](CI-STATUS.md) | GitHub Actions 台账：真实 run id / SHA / 结论，以及"直推不投递、合并 PR 的 push 会运行"这一已知缺陷 |
| [`ENVIRONMENT.md`](ENVIRONMENT.md) | 构建环境实测记录（WSL2 已验证，含缺 `jq` 之类的假失败陷阱） |

### 验收与风险

| 文档 | 一行用途 |
|---|---|
| [`RISK-REGISTER.md`](RISK-REGISTER.md) | 风险登记册（已复核 / 未验证分开标注）与禁止重造清单 |
| [`../SECURITY.md`](../SECURITY.md) | 安全策略：漏洞私下报告流程、支持版本，以及 **A0.5 会话可见性口径**（整机清单可读 / 跨文件系统枚举被拒），每条都有测试指向 |
| [`STATUS.md`](STATUS.md) | **§0 出口判据的逐条复核**：每条给 run id / 命令 / 文件，包含仍不满足的那一条与原因 |
| [`ROADMAP-1.0.md`](ROADMAP-1.0.md) | **1.0 的出口判据**：A–H 八组、每条都要求 run id 或命令输出；含"什么时候算 Beta / RC / 1.0"与刻意不做的清单 |
| [`UPSTREAM.md`](UPSTREAM.md) | **上游审计**：导入基线之后上游新增了什么、逐条决定（移植/已满足/待定）、依赖 pin 的落后程度与处置计划 |
| [`AUTHZ-MATRIX.md`](AUTHZ-MATRIX.md) | **生成物**：method × role × scope 授权矩阵，由本仓库二进制导出，禁止手改 |
| [`FEATURE-PARITY.md`](FEATURE-PARITY.md) | 功能对标表：ATNAS vs 群晖 DSM vs 飞牛，含明确缺失与刻意的取舍 |
| [`PHOTO-BACKUP.md`](PHOTO-BACKUP.md) | 手机照片备份的**冻结契约**：设备身份、备份状态与最后成功时间、5 个分块会话端点、错误码、去重语义，以及明确不做的事（后台备份 / 原生 App） |

### 操作（真机上照着做）

| 文档 | 一行用途 |
|---|---|
| [`UPGRADE-ROLLBACK.md`](UPGRADE-ROLLBACK.md) | 升级、回滚、负向演练的**唯一权威规程**；含废弃步骤隔离区（DEP-1…DEP-5）与两次事故的处置依据 |
| [`DEPLOYMENT.md`](DEPLOYMENT.md) | 部署到真实设备的完整可复现流程、验证清单与踩到的坑 |
| [`scripts/`](scripts/) | 门禁与演练脚本：`smoke-e2e.mjs`（86 断言）、`smoke-interactions.mjs`（75）、`smoke-desktop.mjs`（347 断言 / 35 流程）、`e2e-stack.mjs`（hermetic 栈）、`collect-evidence.mjs` + `check-docs.mjs`（证据与文档一致性）、`acceptance-*.mjs`、`upgrade-drill.md` |

### 产品与设计

| 文档 | 一行用途 |
|---|---|
| [`DESKTOP.md`](DESKTOP.md) | 桌面化交互范式：原则、分层、R2 窗口契约的硬约束（授权/会话/层级/Esc/门禁 DOM） |
| [`UI-AUDIT.md`](UI-AUDIT.md) | WebUI 诊断与改造方案（对标 fnOS/ZimaOS，含优先级与验收判据） |
| [`UI-BENCHMARK.md`](UI-BENCHMARK.md) | 对标项的逐条来源 URL 与可执行验收判据 |
| [`I18N.md`](I18N.md) | 中英双语：机制、覆盖率棘轮、边界与踩过的坑 |
| [`APP-STORE.md`](APP-STORE.md) | 应用商店路线图：模板库现状、预装原则、P0/P1/P2 清单 |

其它：`logo/` 是自建的 ATNAS wordmark（非上游资源）。

---

## 当前在哪

- **A0 未闭合**：基线锁定 ✅，**硬件验证仍无任何物理测试证据**（issue #8）。
- **A0.5 主体完成**：R1 / R1b / R3 / R4 已修复并有测试；R2 有集合级守卫，仍有 6 处 `KNOWN_ROLE_MISMATCHES` 待产品决策。
- **当前工作面是 A1（统一 UI / RBAC / 审计）**：页面级权限已接线、`x-atnas-access` 已发布、桌面化 R0→R2.1 已落地。
- **发布线**：`v0.1.4` 已发布双架构安装 ISO；x86_64 已实测启动到安装程序，**未跑完一次完整安装** —— 见 [`HISTORY.md`](HISTORY.md) §10。

为什么 A0.5 先做：引擎以 root 运行且无权限降级，RBAC 是这台设备唯一的安全边界；而该边界的下半层（Admin 内的 root 等价层）原本**零测试断言** —— R1 的 `system.ssh.add_key` 就是从这个缺口漏出去的。

---

## 本仓库的定位

```
origin    hnmrxz/atnas    ← 唯一仓库（独立项目）
                ↑ 导入
来源      atnas-project/atnas @ 897e3a78   ← GPL-3.0 代码基础，仅作初期资料
```

ATNAS 是独立项目，**不与上游同步**；历史已归一为单一初始提交。

代码库中的标识符已统一到 `atnas`（crate/二进制名、`/var/lib/atnas`、`ATNAS_*` 环境变量）。以下**有意保留** `atnas`，不是遗漏，因为改名会分别造成设备离线、掉盘、密码永久不可解密、丢归属、丢客户端持久状态：`atnas-*.service` unit 别名（回滚安全）、`services.atnas` 选项别名、`#atnas` 配置名、`atnas_session` cookie、`ATNAS_*` 环境变量（仍是输入）、`x-atnas-*` 请求头（引擎同时读）、NM profile 前缀、iSCSI IQN / NVMe-oF NQN 前缀、磁盘标签 `ATNAS_ROOT`/`ATNAS_EFI`、`systemd-creds` 密钥名、xattr 与 AD 组、`atnas-csi:*` 子卷属性、localStorage 键、`X-Atnas-Signature`、上游项目引用。完整清单与每条的理由见 [`HISTORY.md`](HISTORY.md) §7。

安装与构建见仓库根的 [`INSTALL.md`](../INSTALL.md)，变更日志见 [`CHANGELOG.md`](../CHANGELOG.md)。

---

## 许可证

GPL-3.0-only，继承自上游 Atnas。第三方许可见 [`THIRD-PARTY-LICENSES.md`](../THIRD-PARTY-LICENSES.md)。
