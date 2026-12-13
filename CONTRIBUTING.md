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

### 当前数字

**唯一来源是 [atnas/evidence.json](atnas/evidence.json)**，本页不抄写它们 —— 抄写就会漂：

```bash
node atnas/scripts/collect-evidence.mjs print   # 当前所有门禁数字 + 测量时的 sha
node atnas/scripts/collect-evidence.mjs check    # 结构、类型与"null 不等于 0"的校验
```

改了一个会让数字变化的提交，就要在同一个 PR 里更新 `evidence.json`（并跑
`node atnas/scripts/check-docs.mjs`）；文档里的计数与它不一致时，Docs consistency
这一关会直接失败。

### 浏览器门禁：两条本地可跑，一条要真机

`smoke-e2e`、`smoke-interactions`、`smoke-a11y`（及 `smoke-visual`）现在都在 CI 的
**hermetic 栈**里跑：真实引擎 + 构建出来的 WebUI，由一个 Node 反向代理同源服务。
本地复现它不需要设备：

```bash
# 1) 一次性引擎状态（引擎硬编码 /var/lib/atnas）
sudo rm -rf /var/lib/atnas && sudo mkdir -p /var/lib/atnas
(cd engine && cargo build -p atnas-engine)
sudo env ATNAS_TEMPLATE_DIR="$PWD/templates" engine/target/debug/atnas-engine &

# 2) 同源服务：静态站 + /api + /ws 代理
(cd webui && npm run build)
node atnas/scripts/e2e-stack.mjs --dist webui/build --port 8080 --seed-password 'change-me-now'

# 3) 三道门禁
node atnas/scripts/smoke-e2e.mjs          --base http://127.0.0.1:8080 --password 'change-me-now'
node atnas/scripts/smoke-interactions.mjs --base http://127.0.0.1:8080 --password 'change-me-now'
node atnas/scripts/smoke-a11y.mjs         --base http://127.0.0.1:8080 --password 'change-me-now'
```

**只有 `smoke-desktop` 需要真机**（它开窗、建目录、跑安装向导、用 readonly 探针账号，
都要挂载的文件系统与真实引擎状态）：

```bash
node atnas/scripts/smoke-desktop.mjs --base https://<ip> --password <pw>   # 358 条 / 36 流程（A1–A31）
```

`smoke-visual` 只在产生基线的那条栈上有意义，见
[atnas/visual-baseline/README.md](atnas/visual-baseline/README.md)。

- `smoke-e2e` 只证明"每页渲染无异常、登录可用、语言到达 `document`"——它**答不了**
  "按钮按下去有没有用"
- `smoke-interactions` 和 `smoke-desktop` 走真实输入通道（CDP `Input.dispatch*`），
  不用 `element.click()`、不用合成 DOM 事件
- `smoke-desktop` 是桌面验收门禁：A1–A31 全过，**0 跳过、0 未实现**。
  在范围内的功能没有"第三种状态"——要么用真实输入证明，要么失败并点名缺了哪条契约

---

## 三、会绊倒你的棘轮

棘轮是"只能降不能升"的计数器，用测试把技术债钉成数字。**降下来是预期行为，抬上去要改测试文件
本身，那是一次可评审的动作。**

### 设计系统棘轮（`webui/src/lib/design-system.ratchet.test.ts`）

上限是**测试文件里的常量**，本页不再抄一张会过期的表 —— 要读当前值看那里，或者直接跑它：

```bash
cd webui && npx vitest run src/lib/design-system.ratchet.test.ts
```

它盯的是原生控件（`<button>`/`<input>`/`<select>`/`<table>`）、硬编码调色板 class、
`<12px` 字号、裸 `z-index`、临时遮罩、`dark:` 变体与单键 `await confirm(`。
**降下来是预期行为；抬上去要改测试文件本身，那是一次可评审的动作。**

改 UI 时最常踩的两条：**新写一个原生 `<button>`**（请用 `ui/button` 原语）和
**新加一个 `bg-amber-500`**（请用状态色 token —— 浅色主题下它会掉到 2:1 对比度，
`smoke-a11y` 的基线现在是 0，任何新增违规都会让它失败）。

### i18n 覆盖率棘轮

`webui/src/lib/i18n` 的行走器扫源码，统计"用户能读到的硬编码英文句子候选"：

- **当前上限 = 0**（历史：900 → 162 → 106 → 97 → 26 → 8 → 2 → 0）
- 含任意 CJK 字符也算漏翻——中文写死同样是漏翻
- 新增 UI 文案必须同时进 `en` 与 `zh-CN` 两套目录，否则 `catalogs.test.ts` 直接失败
- 还有一层 `audit.test.ts` 计数器，盯住句子启发式看不见的类别
  （`aria-label`、`placeholder`、`title`、`alt`、模板字面量、两语言值完全相同）

---

## 加一个 RPC 方法

1. `engine/atnas-engine/src/registry/methods.rs`：加 `Method` 条目（`role`、`params`、`result`、`desc`）。`desc` 要写清"谁被拒"，OpenAPI 的 `x-atnas-role` / `x-atnas-access` 就是从这里出来的；
2. `engine/atnas-engine/src/router/<area>.rs`：实现 arm，门必须与注册表声明一致；新模块要在 `router/mod.rs` 挂上；
3. 若按文件系统限定：把方法名加进 `router/fs.rs` 里 `filesystem_param` 的 `name`（或 `filesystem`）组，并在 `router/scoped_inventory_tests.rs` 的 characterization 表里钉住"允许 / 拒绝"；
4. 重新生成授权矩阵，**必须用本提交构建的引擎**（不要拿设备上旧版本的 openapi）：

```bash
curl -sS http://127.0.0.1:2137/api/openapi.json -o /tmp/openapi.json
node atnas/scripts/gen-authz-matrix.mjs /tmp/openapi.json atnas/AUTHZ-MATRIX.md
```

5. `node atnas/scripts/check-docs.mjs`：矩阵与描述不一致、或文档数字与 `evidence.json` 不一致，都会失败 —— 两者必须一起动。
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
- **不要把"不与上游同步"理解成"不看上游"**：每次看的结果写进
  [atnas/UPSTREAM.md](atnas/UPSTREAM.md)，逐条给出"移植 / 已满足 / 待定"及其理由；
  移植上游代码时在注释里写明上游 SHA（已移植的 installer PATH 修复是例子）

---

## 七、许可与署名

贡献即以 GPL-3.0-only 授权。许可证全文见 [LICENSE](LICENSE)，
第三方依赖许可见 [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md)。
