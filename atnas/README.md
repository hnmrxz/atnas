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
| [RISK-REGISTER.md](RISK-REGISTER.md) | 风险登记册（含 4 条已复核的高/中危）、禁止重造清单 |
| [ACCEPTANCE-A0.5.md](ACCEPTANCE-A0.5.md) | 验收口径、门禁分层、**当前增量计划**、P0 硬件协议 |
| [ENVIRONMENT.md](ENVIRONMENT.md) | 构建环境实测记录（WSL2 已验证） |
| [REBRAND.md](REBRAND.md) | 品牌与上游耦合缺口清单（3 个发布阻断项） |
| [UI-AUDIT.md](UI-AUDIT.md) | WebUI 诊断与改造方案（对标 fnOS/ZimaOS，含优先级与验收判据）

---

## 当前状态（2026-12-10）

| 项 | 状态 |
|---|---|
| 代码来源 | ✅ NASty `897e3a78`（GPL-3.0）作为初始资料导入 |
| 历史 | ✅ 已归一为单一初始提交，不再与上游同步 |
| 代码库地图 | ✅ |
| 引擎门禁 T1（Rust） | ✅ **1518 passed / 0 failed**（WSL2 Ubuntu 24.04 实跑） |
| WebUI 门禁 T1 | ✅ **397 passed / 0 错误** |
| 集成门禁 T2（NixOS VM × 7） | ⬜ 未执行（需装 nix；`/dev/kvm` 已确认可用） |
| 硬件验证 T3 | ⬜ 未执行（需物理靶机） |

### 第一增量：A0.5 授权与审计可判定性

**为什么先做这个**：引擎以 root 运行且无权限降级，RBAC 是这台设备唯一的安全边界；而该边界的下半层（Admin 内的 root 等价层）**零测试断言**。

已复核的首要风险 **R1**：`system.ssh.add_key`（`engine/nasty-engine/src/router/system.rs:424`）写 `/root/.ssh/authorized_keys` 时**没有任何 root 等价门**，一个 filesystem-scoped Admin token 即可拿到宿主机持久 root。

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
