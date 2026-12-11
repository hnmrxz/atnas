# ATNAS

**单 Web UI 管理一切的 NAS 系统** —— 基于 [NASty](https://github.com/nasty-project/nasty) 基线 `897e3a78` 分叉（GPL-3.0）。

对标 Proxmox VE（虚拟化/直通）、Synology DSM（数据保护）、fnOS（易用性）、ZimaOS（界面与容器体验）。

> **宪章铁律**：所有对标能力以**验收测试通过**为准，不以功能菜单存在为准。

---

## 快速导航

| 文档 | 什么时候看 |
|---|---|
| [PROJECT.md](PROJECT.md) | 仓库治理、分支模型、相位映射（A0–A7）、文档更新规则 |
| [BASELINE.md](BASELINE.md) | 基线 commit、代码库地图、**宪章能力 × 基线实况矩阵** |
| [RISK-REGISTER.md](RISK-REGISTER.md) | 风险登记册（已复核 / 未验证分开标注）、禁止重造清单 |
| [ACCEPTANCE-A0.5.md](ACCEPTANCE-A0.5.md) | 验收口径、门禁分层、**当前增量计划**、P0 硬件协议 |
| [ENVIRONMENT.md](ENVIRONMENT.md) | 构建环境实测记录（WSL2 已验证） |
| [CI-STATUS.md](CI-STATUS.md) | **GitHub Actions 台账**：真实 run id / SHA / 结论，以及"直推不投递、合并 PR 的 push 会运行"这一已知缺陷 |
| [UPGRADE-ROLLBACK.md](UPGRADE-ROLLBACK.md) | **升级与回滚的唯一权威规程**（含被 `dde5e9a` 否定的废弃步骤隔离区） |
| [REBRAND.md](REBRAND.md) | 品牌与上游耦合缺口清单（发布阻断项 A1–A3；**§0 是废弃规程隔离区**） |
| [UI-AUDIT.md](UI-AUDIT.md) | WebUI 诊断与改造方案（对标 fnOS/ZimaOS，含优先级与验收判据）

---

## 当前状态（2026-12-11）

> 数字口径：**门禁现状只看 [`PROJECT.md`](PROJECT.md) §6**；CI 只看 [`CI-STATUS.md`](CI-STATUS.md)。
> 本表是它的快照，两边不一致时以那两处为准。

| 项 | 状态 |
|---|---|
| 代码来源 | ✅ NASty `897e3a78`（GPL-3.0）作为初始资料导入 |
| 历史 | ✅ 已归一为单一初始提交，不再与上游同步 |
| 代码库地图 | ✅ |
| 引擎门禁 T1（Rust） | ✅ **2141 passed / 0 failed，10 个 target**（WSL2 Ubuntu 24.04 / cargo 1.99.1，2026-12-11 实跑） |
| WebUI 门禁 T1 | ✅ **142 files / 2341 tests passed**；`svelte-check` 0 error / 0 warning |
| 依赖漏洞门禁 | ✅ `cargo deny check` 四项全 ok（`lettre` 升到 0.11.26 后） |
| 集成门禁 T2（NixOS VM × 7） | ✅ **7/7**，但记录停在 `8fa1ebf6`（2026-12-10），未在 HEAD 复跑；aarch64 未测 —— 见 [`T2-INTEGRATION-REPORT.md`](T2-INTEGRATION-REPORT.md) |
| 硬件验证 T3 | ⬜ **未执行**（issue #8 无证据，已恢复为未完成） |
| 真机 E2E | 🟡 脚本在库内（86 / 75 / 84 条断言），**不在 CI 内**，证据是人工真机运行 |
| GitHub Actions | 🟡 直推 `main` 不产生运行，**合并 PR 的 push 会运行**；PR 与 `workflow_dispatch` 正常 —— 见 [`CI-STATUS.md`](CI-STATUS.md) |

### 相位：A0 未闭合，A0.5 主体完成，当前工作面 A1

- **A0（基线评估与硬件验证）**：基线锁定 ✅，**硬件验证 ❌ 无任何物理测试证据**（issue #8）。
- **A0.5（授权与审计可判定性）**：R1 / R1b / R3 / R4 已修复并有测试；**R2 部分缓解**（集合级守卫已落地，仍有 6 处 `KNOWN_ROLE_MISMATCHES` 待产品决策）。
- **A1（统一 UI / RBAC / 审计）**：**进行中** —— 页面级权限已接线、`x-nasty-access` 三值已发布、桌面化 R0/R1 已落地、R2 契约已冻结（[`DESKTOP.md`](DESKTOP.md)）。

**为什么 A0.5 先做**：引擎以 root 运行且无权限降级，RBAC 是这台设备唯一的安全边界；而该边界的下半层（Admin 内的 root 等价层）原本**零测试断言**。

已修复的首要风险 **R1**：`system.ssh.add_key`（`engine/nasty-engine/src/router/system.rs`）写 `/root/.ssh/authorized_keys` 时**没有任何 root 等价门**，一个 filesystem-scoped Admin token 即可拿到宿主机持久 root。现四个 arm 全部前置 `require_root_equivalent*`，并有一个 `include_str!` 源码守卫防止新增未加门的 arm。

详见 [RISK-REGISTER.md](RISK-REGISTER.md) 与 [ACCEPTANCE-A0.5.md](ACCEPTANCE-A0.5.md)。

---

## 本仓库的定位

```
origin    hnmrxz/atnas    ← 唯一仓库（独立项目）
                ↑ 导入
来源      nasty-project/nasty @ 897e3a78   ← GPL-3.0 代码基础，仅作初期资料
```

ATNAS 是独立项目，**不与上游同步**；历史已归一为单一初始提交。代码库中的 `nasty` 标识符（crate 名、`services.nasty`、`/var/lib/nasty` 等）沿用上游，改名是破坏性变更，方案见 [REBRAND.md](REBRAND.md) B 节。

安装与构建见仓库根的 [INSTALL.md](../INSTALL.md)、[CHANGELOG](../CHANGELOG.md)。

---

## 许可证

GPL-3.0-only，继承自上游 NASty。第三方许可见 [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md)。
