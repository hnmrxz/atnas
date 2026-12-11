# 参与 ATNAS 贡献

ATNAS 是基于 [NASty](https://github.com/nasty-project/nasty) 的 hard fork（GPL-3.0-only）。欢迎一切形式的贡献，但请先读这一页——这里的纪律比一般开源项目严格。

---

## 一、先读懂四条铁律

1. **能力以验收测试通过为准，不以功能菜单存在为准。**
   任何"已实现 / 可用 / 完成"的主张，必须指向上表中的可复核记录（测试文件 + 用例名 + CI 运行 URL，或命令日志）。没有证据的一律计为未通过。
2. **未执行的测试不得声称通过。**
   本仓库的评审文档会把"已复核（读码）"、"已执行（跑过）"、"未验证（跑不了）"严格分开。请保持这个习惯。
3. **每个 PR 必含：测试 + 文档 + 回滚说明。**
   破坏性存储操作另需预检（preflight）与 dry-run 证据；硬件相关改动另需实测日志。
4. **禁止公网直接暴露管理端口。** 默认推荐 VPN（内置 Tailscale）。

---

## 二、开始之前

### 环境

不要装 appliance，先用构建环境：

见 [atnas/ENVIRONMENT.md](atnas/ENVIRONMENT.md)。当前实测（2026-12-11）：`cargo test --workspace --all-targets` → **2141 passed / 0 failed**（10 个 target）、`cargo fmt --all -- --check` rc=0、`npm run check` → 0 error / 0 warning、`npx vitest run` → **2341 passed**（142 个文件）。数字口径以 [atnas/PROJECT.md](atnas/PROJECT.md) §6 为准。

**关键**：仓库必须放在 Linux 文件系统内（WSL 里放 `~/atnas`，不要放 `/mnt/e`）；`jq` 必须安装（缺它会造成 2 个 ESP 测试假失败）。

### 一次完整的门禁

```bash
# 引擎（在 engine/ 下）
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --no-deps -- -D warnings
cargo test --workspace --all-targets --no-fail-fast

# WebUI（在 webui/ 下）
npm ci --legacy-peer-deps
npm run check
npm test

# 集成（需 nix + /dev/kvm）
nix build .#checks.x86_64-linux.appliance-smoke \
          .#checks.x86_64-linux.bcachefs-smoke
```

---

## 三、分支与提交

```
main                稳定线，只接受通过全部门禁的合并
atnas/aN-<slug>     相位内工作分支，例如 atnas/a0.5-gate
```

- 一切改动走分支 + PR，**不允许**直推 `main`
- 提交信息用英文，祈使句，说明"做了什么 + 为什么"
- 本项目**不与上游同步**，改动无需为合并成本做妥协；但仍要求一次提交只做一件事，便于 review 与 revert

### 目录分界

| 目录 | 归属 | 规则 |
|---|---|---|
| `atnas/` | ATNAS 治理文档 | 随便改 |
| `docs/` | ATNAS 文档 | 可改 |
| `docs/upstream/` | 上游工程档案 | **只读**。这是可审计的历史记录，也被风险登记册引用为证据，不要重写 |
| `engine/` `webui/` `nixos/` | 上游代码 | 小提交，遵循上游风格 |

---

## 四、PR 模板（请照抄结构）

```markdown
## 做了什么 / 为什么

## 证据
- 测试：<文件路径>::<用例名>
- 运行：<命令> → <输出摘要>
- 若未执行，写明原因

## 回滚方式
<具体到命令或 revert 影响面>

## 覆盖缺口
<明确写没测到什么。不要留空>
```

---

## 五、优先级：现在最需要什么

按 [atnas/RISK-REGISTER.md](atnas/RISK-REGISTER.md) 与 issue 看板，当前价值最高的三件事：

| 方向 | 内容 | 需要什么 |
|---|---|---|
| **授权与审计** | R1（`system.ssh.add_key` 缺 root 等价门）、R1b（审计无法取证）、R3（会话令牌明文落盘） | 会 Rust，能读 async 路由分派 |
| **硬件验证** | 跑 [atnas/ACCEPTANCE-A0.5.md](atnas/ACCEPTANCE-A0.5.md) 第 4 节协议 | x86 + AHCI + 热插拔背板 + ≥3 块可擦测试盘 |
| **集成门禁** | 装 nix，跑通 7 个 `checks.x86_64-linux.*` | Linux + `/dev/kvm`（WSL2 已确认可用） |

其他欢迎方向：前端设计系统补齐、Playwright E2E 骨架、中文文档、Docker Compose 模板。

---

## 六、不要做的事

- **不要重写上游工程档案**（`docs/upstream/`）。要表达 ATNAS 的立场，写新的 `atnas/` 文档
- **不要机械全局替换 `nasty`**。它是代码标识符的一部分（crate 名、`/var/lib/nasty`、`services.nasty`、`#nasty` 配置名、`nasty_session` cookie、localStorage 键、nftables 表名）。改这些是破坏性变更，需要迁移方案，走 issue 讨论
- **不要在未验证的情况下声称对标能力已达成**
- **不要提交含真实密钥、指纹、主机名或业务数据的日志**

---

## 七、许可与署名

贡献即以 GPL-3.0-only 授权。许可证全文见 [LICENSE](LICENSE)。
