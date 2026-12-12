# 参与 ATNAS 贡献

ATNAS 是独立项目，代码基础导入自 [NASty](https://github.com/nasty-project/nasty)
（GPL-3.0-only），**不与上游同步**。欢迎一切形式的贡献，但请先读这一页——
这里的纪律比一般开源项目严格，因为这台设备会持有别人的数据。

---

## 一、四条铁律

1. **能力以验收测试通过为准，不以功能菜单存在为准。**
   任何"已实现 / 可用 / 完成"的主张，必须指向可复核记录（测试文件 + 用例名 + 运行命令，
   或 CI 运行 URL）。没有证据的一律计为未通过。
2. **未执行的测试不得声称通过。**
   本仓库的文档把"已复核（读码）"、"已执行（跑过）"、"未验证（跑不了）"严格分开，请保持这个习惯。
3. **每个 PR 必含：测试 + 文档 + 回滚说明。**
   破坏性存储操作另需预检与 dry-run 证据；硬件相关改动另需实测日志。
4. **禁止把管理端口直接暴露到公网。** 默认推荐 VPN（内置 Tailscale）。

---

## 二、开始之前

### 环境

不要装 appliance，用构建环境：见 [atnas/ENVIRONMENT.md](atnas/ENVIRONMENT.md)。

**关键**：仓库必须放在 Linux 文件系统内（WSL 里放 `~/atnas`，**不要**放 `/mnt/e`，
否则 crates 的编译与文件锁行为都会异常）；`jq` 必须安装（缺它会造成 2 个 ESP 测试假失败）。

### 本地跑一遍门禁

```bash
# 引擎（在 engine/ 下）
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --no-deps -- -D warnings
cargo test --workspace --all-targets --no-fail-fast
cargo deny check                      # advisories / bans / licenses / sources

# WebUI（在 webui/ 下）
npm ci --legacy-peer-deps
npm run check
npm test
npm run build

# 集成（需 nix + /dev/kvm；整套 VM 测试用 .#checks.x86_64-linux.*）
nix build .#checks.x86_64-linux.appliance-smoke .#checks.x86_64-linux.bcachefs-smoke
```

### 当前数字（2026-12-12）

| 门禁 | 期望 |
|---|---|
| `cargo test --workspace --all-targets` | **2141 passed / 0 failed**（10 个 target） |
| `npx vitest run` | **157 files / 2594 tests** passed |
| `npm run check` | 0 error / 0 warning |
| `cargo deny check` | 四项全 ok |

### 三道浏览器门禁（需要一台真机 + 口令）

它们不在 CI 里，因为需要一台能登录的设备和本机 Edge：

```bash
node atnas/scripts/smoke-e2e.mjs          --base https://<ip> --password <pw>   # 86 条断言
node atnas/scripts/smoke-interactions.mjs --base https://<ip> --password <pw>   # 75 条 / 8 流程
node atnas/scripts/smoke-desktop.mjs      --base https://<ip> --password <pw>   # 255 条 / 27 流程
```

- `smoke-e2e` 只证明"每页渲染无异常、登录可用、语言到达 `document`"——它**答不了**
  "按钮按下去有没有用"
- `smoke-interactions` 和 `smoke-desktop` 走真实输入通道（CDP `Input.dispatch*`），
  不用 `element.click()`、不用合成 DOM 事件
- `smoke-desktop` 是桌面验收门禁：A1–A22 全过，**0 跳过、0 未实现**。
  在范围内的功能没有"第三种状态"——要么用真实输入证明，要么失败并点名缺了哪条契约

---

## 三、会绊倒你的棘轮

棘轮是"只能降不能升"的计数器，用测试把技术债钉成数字。**降下来是预期行为，抬上去要改测试文件
本身，那是一次可评审的动作。**

### 设计系统棘轮（`webui/src/lib/design-system.ratchet.test.ts`）

| 指标 | 上限 |
|---|---|
| 原生 `<button>` | 231 |
| 原生 `<input>` | 226 |
| 原生 `<select>` | 117 |
| 原生 `<table>` | 39 |
| 硬编码调色板 class（`bg-red-500` 之类） | 983 |
| `<12px` 字号 | 301 |
| 裸 `z-index` 工具类 | 43 |
| 临时 `fixed inset-0` 遮罩 | 18 |
| `dark:` 变体 | 10 |
| `await confirm(` | 79 |

改 UI 时最常踩的两条：**新写一个原生 `<button>`**（请用 `ui/button` 原语）和
**新加一个 `bg-amber-500`**（请用状态色 token）。

### i18n 覆盖率棘轮

`webui/src/lib/i18n` 的行走器扫源码，统计"用户能读到的硬编码英文句子候选"：

- **当前上限 = 0**（历史：900 → 162 → 106 → 97 → 26 → 8 → 2 → 0）
- 含任意 CJK 字符也算漏翻——中文写死同样是漏翻
- 新增 UI 文案必须同时进 `en` 与 `zh-CN` 两套目录，否则 `catalogs.test.ts` 直接失败
- 还有一层 `audit.test.ts` 计数器，盯住句子启发式看不见的类别
  （`aria-label`、`placeholder`、`title`、`alt`、模板字面量、两语言值完全相同）

---

## 四、分支与提交

```
main                受保护；只接受通过必需检查的合并
atnas/aN-<slug>     相位内工作分支，例如 atnas/a0.5-gate
<area>/<slug>       其它临时分支，例如 desktop/split-view
```

- 一切改动走**分支 + PR**，`main` 开了分支保护：不允许直推
- 合并前必须过的 6 项必需检查：
  `Engine (fmt, clippy, test)`、`WebUI (svelte-check, build)`、`npmDepsHash freshness`、
  `Live-system installer package`、`cargo-deny (advisories, licenses, sources)`、
  `npm audit (webui)`
- 提交信息用英文，祈使句，说明"做了什么 + 为什么"
- 本项目不与上游同步，改动不必为合并成本妥协；但仍要求**一次提交只做一件事**，便于 review 与 revert

### 目录分界

| 目录 | 归属 | 规则 |
|---|---|---|
| `atnas/` | ATNAS 工程文档 | 可改。这是我们的立场与证据 |
| `docs/upstream/` | 导入的上游工程档案 | **只读**。风险登记册引用它为证据，改写会让引用失效 |
| `docs/`（其余） | ATNAS 文档 | 可改 |
| `engine/` `webui/` `nixos/` | 代码 | 小提交，遵循既有风格与门禁 |

### PR 模板（请照抄结构）

```markdown
## 做了什么 / 为什么

## 证据
- 测试：<文件路径>::<用例名>
- 运行：<命令> → <输出摘要>
- 若未执行，写明原因

## 回滚方式
<具体到命令或 revert 的影响面>

## 覆盖缺口
<明确写没测到什么。不要留空>
```

---

## 五、现在最需要什么

| 方向 | 内容 | 需要什么 |
|---|---|---|
| **端到端安装** | 在真机或虚拟磁盘上跑完 `atnas-install` 并记录结果 | 一台可擦的机器 + 30 分钟 |
| **硬件验证** | 跑 [HISTORY.md](atnas/HISTORY.md) 第 4 节协议 | x86 + AHCI + 热插拔背板 + ≥3 块可擦测试盘 |
| **门禁进 CI** | 把三道浏览器门禁搬到自托管 runner 或 `nixos/tests` 内 | Linux + `/dev/kvm` |
| **集成门禁** | 跑通 `checks.x86_64-linux.*` 全套并在 HEAD 复跑（其中的 5 项是 NixOS VM 测试） | nix + `/dev/kvm` |

其他欢迎方向：Docker Compose 模板、PWA、设计系统补齐、中文文档。

---

## 六、不要做的事

- **不要重写 `docs/upstream/`**。要表达 ATNAS 的立场，写新的 `atnas/` 文档
- **不要机械全局替换仍然保留的旧名**。标识符主语已是 `atnas`，以下**有意保留**：
  `nasty-*.service` unit 别名、`services.nasty` 选项别名、`#nasty` 配置名、`nasty_session`
  cookie、`NASTY_*` 环境变量、`x-nasty-*` 请求头、localStorage 键（`nasty:*`、`nasty-theme`、
  `nasty-debug`）、iSCSI IQN / NVMe-oF NQN 前缀、磁盘标签 `NASTY_*`、`nasty-csi:*` 子卷属性、
  `X-NASty-Signature`、上游项目引用。改这些是破坏性变更，需要迁移方案，先开 issue
- **不要在未验证的情况下声称对标能力已达成**
- **不要提交含真实密钥、指纹、主机名或业务数据的日志**

---

## 七、许可与署名

贡献即以 GPL-3.0-only 授权。许可证全文见 [LICENSE](LICENSE)，
第三方依赖许可见 [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md)。
