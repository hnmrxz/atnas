# ATNAS 部署记录

> 本文记录把本仓库的 ATNAS 部署到一台真实 NAS 设备上的**完整可复现流程**，以及过程中踩到的坑。
> 首次成功：2026-12-10，目标 `192.168.118.128`。

---

## 1. 环境

| 项 | 值 |
|---|---|
| 目标机 | `192.168.118.128`（VM，2 vCPU / 3.8 GB RAM / 无 swap / 42 GB 可用） |
| 原系统 | 上游 NASty v0.1.2（NixOS 26.05，内核 6.18.57） |
| 部署方式 | NixOS wrapper flake 换源 → `nixos-rebuild switch` |
| 构建机 | WSL2 Ubuntu 24.04（16 核 / 15 GB / nix 2.36.0），因为目标机编不动 Rust |
| 部署后配置 | `/nix/store/n8vfm3q98b7jigxbadn5p5gr9arkv2iv-nixos-system-nasty-v0.1.2` |

---

## 2. 为什么不能在目标机上编译

目标机只有 **2 vCPU / 3.8 GB / 无 swap**。`nixos-rebuild dry-build` 显示需要 **273 个 derivation、718 个路径、~1 GB 下载**——其中大量是 Rust crate（引擎）与 npm（WebUI）。在这台机器上从源码编译 92 个 Rust crate 有 OOM 风险且耗时以小时计。

**做法：在 WSL 构建整机闭包，再复制过去，目标机只做激活。**

---

## 3. 关键决策：把系统 nixpkgs 钉回上游版本

本仓库 `flake.lock` 的 nixpkgs pin 是 `f1e5c356`（2026-11-13），而上游 v0.1.2 的 wrapper 用的是 `718f670e`（2026-10-26）。

如果让 wrapper 跟着我们的 pin 走，**内核、systemd 等整个基础系统都会重建**，`nasty.cachix.org` 的缓存全部失效。

所以在**目标机的 wrapper** 里做了本地覆盖（不改本仓库）：

```nix
nasty.url = "github:hnmrxz/atnas/<commit>";
nixpkgs.url = "github:NixOS/nixpkgs/718f670e845328e9c2cecdd832835712b2cbd065";
nasty.inputs.nixpkgs.follows = "nixpkgs";   # 原来是 nixpkgs.follows = "nasty/nixpkgs"
```

这样只有引擎/WebUI 变化，基础系统仍然命中上游缓存。

> **代价**：`nixos/modules/nasty.nix` 里 Caddy 插件集的 `hash` 是**与 nixpkgs pin 绑定**的。本仓库的 pin 需要 `sha256-iq1F8srua3fMPxCz4WrdXEZphtnkmz2NOcciJ6bx7RY=`，而 `718f670e` 需要现有的 `sha256-QOFmybe4L5ktPOQ4bU8MP2+WMvTOQYLq1BBaKFIsYCQ=`。**同一个硬编码 hash 无法同时服务两个 pin** —— 这是模块设计上的脆弱点，见 issue #14。

---

## 4. 步骤（可复现）

### 4.1 取得目标机 shell

WebUI 密码登录不提供 SSH。用一个临时的 root 免密部署密钥：

```bash
# 本地生成
ssh-keygen -t ed25519 -f ~/.ssh/atnas_deploy -N ""

# 通过已登录的 WebUI 会话登记（admin + unscoped）
curl -sk -X POST "https://<host>/api/v1/system/ssh/add_key" \
  -H "Cookie: nasty_session=<token>" -H 'Content-Type: application/json' \
  -d "$(jq -Rn --arg k "$(cat ~/.ssh/atnas_deploy.pub)" '{key:$k}')"

ssh -i ~/.ssh/atnas_deploy root@<host>
```

> 部署完成后应 `system.ssh.remove_key` 移除该密钥。

### 4.2 换源并重锁

```bash
cp -a /etc/nixos/flake.nix  /root/flake.nix.bak
cp -a /etc/nixos/flake.lock /root/flake.lock.bak
# 改 nasty.url 为 hnmrxz/atnas 的 commit，并按 §3 覆盖 nixpkgs
cd /etc/nixos && nix flake lock --update-input nasty --update-input nixpkgs
```

### 4.3 在 WSL 构建整机闭包

构建的是**目标机的 wrapper flake**（含其 `hardware-configuration.nix`），所以 WSL 与目标机算出**同一个 store path**：

```bash
# 把目标机 /etc/nixos 原样取回（tar 保留权限位，否则 NAR hash 会变）
ssh root@<host> "tar -C /etc -cf - nixos" | tar -C /root/appliance-nixos -xf -

cd /root/appliance-nixos
nix build --no-link --print-out-paths \
  --extra-substituters https://nasty.cachix.org \
  --extra-trusted-public-keys "nasty.cachix.org-1:s+X88yw6+asphCNphTId/RQZHfmDF4fQ0uyzEz5SxLc=" \
  ".#nixosConfigurations.nasty.config.system.build.toplevel"
# -> /nix/store/n8vfm3q98b7jigxbadn5p5gr9arkv2iv-nixos-system-nasty-v0.1.2
```

### 4.4 复制闭包（需临时放宽签名校验）

本地构建的路径没有上游缓存签名，目标机会拒收：

```
error: cannot add path '...' because it lacks a signature by a trusted key
```

`/etc/nix/nix.conf` 是 store 的软链，不可直接追加。临时替换并重启 daemon，**复制后立刻还原**：

```bash
REAL=$(readlink -f /etc/nix/nix.conf); cp -a "$REAL" /root/nix.conf.orig
rm -f /etc/nix/nix.conf; cp /root/nix.conf.orig /etc/nix/nix.conf
echo 'require-sigs = false' >> /etc/nix/nix.conf
systemctl restart nix-daemon

# 在 WSL 侧
nix copy --to ssh-ng://root@<host> /nix/store/<toplevel>

# 还原
rm -f /etc/nix/nix.conf; ln -s /etc/static/nix/nix.conf /etc/nix/nix.conf
systemctl restart nix-daemon
```

### 4.5 激活

```bash
cd /etc/nixos
nixos-rebuild dry-build --flake /etc/nixos#nasty   # 必须显示 "nothing to build"
nixos-rebuild switch    --flake /etc/nixos#nasty
```

`dry-build` 报 "nothing to build" 是关键验证：证明 WSL 与目标机算出的 toplevel 完全一致，目标机不会偷偷自己编译。

### 4.6 回滚

```bash
nixos-rebuild switch --rollback      # 回到上一个 generation
# 或还原 /etc/nixos/flake.nix + flake.lock 的 .bak 后 rebuild
```

---

## 5. 部署后验证

### 5.1 渲染门禁（必跑）

```bash
node atnas/scripts/smoke-e2e.mjs --base https://<host> --password <pw> --out reports/e2e
```

**86 条断言**，覆盖：

| 组 | 断言 |
|---|---|
| 可达性 | 页面有标题、`/api/login` 返回 200 |
| 路由渲染 | 29 条路由 × (渲染出内容 + **无页面异常**) |
| 国际化 | 选 zh-CN 后 `<html lang>` 变更、正文出现汉字、**每个页面的 `<main>` 里都有中文**、切回 en 恢复 |
| 响应式 | 375px 无横向滚动、`main` 占满视口、侧栏在画外、汉堡可见 |
| 抽屉 | 点击滑入、点遮罩关闭 |
| 顶栏菜单 | `aria-haspopup`/`aria-expanded`/`aria-controls`、`role="menu"`、menuitem、**Esc 关闭并归还焦点** |
| 文件页 | `/fs` 根无操作栏、进入目录后有底部操作栏、1440px 下隐藏 |
| 可访问性 | 每个 progressbar 都有可访问名称 |
| 桌面 | 侧栏在流内、汉堡隐藏 |

退出码 0 = 全通过。**它抓到过结构测试抓不到的 bug**（Esc 关不掉菜单，因为处理函数只绑在元素上而焦点在 `body`）。

它只能证明"渲染正确、没有异常"：那 86 条里有 **79 条纯粹在读 DOM**，只有 7 条位于一次交互之后（3 次 `element.click()` + 1 次 Escape）。**没有任何一条是输入文字**。所以"按钮在，按下去有没有用"它答不了 —— 那是下一条门禁的事。

不覆盖：只有 Chromium 内核；不做像素比对。

### 5.2 交互门禁（部署后必跑，会改数据但保证复原）

```bash
node atnas/scripts/smoke-interactions.mjs --base https://<host> --password <pw> --out reports/interactions
```

**8 个流程 / 75 条断言**，全部走浏览器真实输入通道（CDP `Input.dispatchKeyEvent` /
`dispatchMouseEvent`），断言的是**结果**而不是控件存在：

| 流程 | 断言（摘要） |
|---|---|
| `palette` | 顶栏按钮点开、Ctrl+K 打开、`role="combobox"`、聚焦输入框、输入"文件"后结果数下降且只剩 Files/Filesystems、`aria-activedescendant` 指向首项、**Enter 跳到该页路由**、Ctrl+K 再按一次关闭、Esc 关闭并把焦点还给触发按钮 |
| `palette-keys` | 空查询首项激活；↓ 两次使 `aria-activedescendant` 落到第三项、该 id 在 DOM 里存在、只有它是 `aria-selected`；End 跳末项；末项再 ↓ 回到首项 |
| `files-menu` | 右键行 → `role="menu"` 出现、`aria-label` 含文件名、有 Delete 项、面板拿到焦点；Esc 关闭；点复选框再 **Shift+F10** 从键盘打开同一菜单 |
| `delete-undo` | 菜单 Delete → 确认框点名文件 → 确认后行消失、toast 出现且只有一个动作（`Restore`/`恢复`）→ 点它后**行回来**、出现 "Undone."、引擎 API 也列得出该文件 |
| `locale-theme` | 点 English → `html lang=en`、外观区块标题变 `Appearance`、侧栏变 `Settings`、**JS 标记存活（未刷新）**；点中文 → 两处文案变回、标记仍存活；账户菜单切换主题 → `html.dark` 翻转且写进 `localStorage`，再切回 |
| `welcome` | `/welcome` 六步指示器只有一个 `aria-current="step"`、标题与当前步一致；Next → 第 2 步且 `setup_wizard.step` 落库；Skip setup 存在且在加载完成后可用；点它回到 `/` 且 `skipped:true` 落库 |
| `not-found` | 不存在的路由渲染 `h1=404` 且正文含 "Not Found"、地址栏保留该路由、没有残留弹层 |
| `cleanliness` | 跑完所有逆操作后断言：目录列表回到基线、回收站条目与基线一致、本次新建的空 `.atnas-trash` 已删除、`setup_wizard` 回到基线、locale/theme/`html lang` 全部复原 |

清理设计（这正是前两轮栽过的地方）：

1. 开跑前先记基线：目标目录列表、回收站 id 集合、`setup_wizard` 值、locale、theme。
2. **每个改动登记自己的逆操作**（探针文件、wizard 设置键），流程失败也照样执行；每个流程单独 try/catch，一个流程挂掉不会拖住 `cleanliness`。
3. 探针文件走 API 创建，清理时先 `DELETE`（进回收站）再按**本次拿到的 bin id** `?permanent=true` 精确清除——不会清空整只回收站。
4. 上次跑崩留下的探针文件按保留前缀识别并清掉，随后才记基线，所以"回到 N 条"是可重复的。

退出码 0 = 全流程通过。输出**按流程**分别给 PASS/FAIL/SKIP，失败会点名流程和具体断言。
起不来的流程会打印 `SKIP` 原因（例如机器上没有挂载任何文件系统），不会静默跳过。

不覆盖：像素级视觉；屏幕阅读器（只断言 ARIA 契约本身）；非 Chromium 内核。

### 5.3 桌面门禁（R1，新增）

DESKTOP.md §5 指出：**vitest 是 Node 环境、没有 DOM**。Dock 的可见性、窗口的焦点/层级/关闭、
Esc 的消费顺序、以及任何几何结论，只能由浏览器证明。这是第三道门禁：

```bash
node atnas/scripts/smoke-desktop.mjs --base https://<host> --password <pw> --out reports/desktop
# 可选：复用已存在的 readonly 账号（省略时自动创建，并在 cleanliness 里删除）
node atnas/scripts/smoke-desktop.mjs ... --readonly-user <name> --readonly-password <pw>
```

**7 个功能流程 + `cleanliness`**，每个流程独立 try/catch、独立截图，失败不会拖住清理：

| 流程 | 断言（摘要） |
|---|---|
| `dock` | admin 的 Dock 项 === 该角色的导航里 R1 能开窗的页面（dashboard/filesystems/alerts/logs）；项有可访问名称；标签来自导航（单一来源）；**readonly 登录后 admin-only 的 `logs` 在 Dock/图标网格/启动器里都不存在**（评审 BLOCKER E1） |
| `window-open` | 点 2 个 Dock 项 → 恰好 2 个 `role="region"` 窗口，各有可访问名称与带名称的最小化/关闭按钮；**窗口里渲染出该页自己的内容**（不是空壳）；只有一个窗口 `data-window-active="true"` 且是 DOM 最后一个（栈顶）；任务栏只标记它是 `aria-pressed` |
| `window-focus` | 抬高被遮住的窗口后，它成为栈顶/最后一个、活动标记与任务栏 `aria-pressed` 一起移动；**用 `mouseDrag` 在标题栏上拖 8 步**，证明真实 pointermove 事件到达，且 R1 不搬动窗口（0 像素，几何是 R2） |
| `window-close` | 关闭一个 → DOM 与任务栏同时移除；剩下的窗口仍渲染内容、可再次聚焦；关闭后窗口管理器还能开新窗 |
| `escape-ladder` | 窗口上方按 Ctrl+K 打开命令面板 → 一次 Esc 只关面板、不关窗口（R0 Dismiss Stack 生效）。**“第二次 Esc 关窗口”未实现**（R1 的窗口管理器没有把窗口压入 Dismiss Stack），按文档标记 SKIP，不伪装成通过 |
| `readonly-denial` | readonly 从 Dock、图标网格、启动器、命令面板、深链 `/desktop?app=logs`、直接访问 `/logs` 六条路径都拿不到 admin 页面：无窗口、无 admin 内容、直接路由渲染“拒绝访问” |
| `no-poll-multiplication` | 最小化 = **卸载**宿主页面（不是 CSS 隐藏）：窗口从 DOM 消失、任务栏保留 `data-window-state="minimized"`、另一个窗口仍活跃、点任务栏恢复。**两个同一轮询页窗口的对比**在 R1 不可能（每页单窗口）且宿主页尚未消费 `DESKTOP_WINDOW_CONTEXT`，按文档 SKIP |
| `cleanliness` | 关闭本次打开的每个窗口、清空持久化窗口集合、重载后不复活；删除自动创建的 readonly 探针账号；按登录响应里的 token 撤销本次新建的**所有**登录会话（`system.sessions.revoke`，不只是当前这条）；逐项断言用户列表、locale/theme/`html lang` 回到基线；最后注销自己的 admin 会话 |

契约（从实现读出，不是假设）：`[data-desktop-dock] [data-desktop-app="<pageId>"]`、`[data-window-id="dw:<pageId>"]` +
`[data-window-page]` + `[data-window-body]`、`[data-window-titlebar]` + `[data-window-action="minimize|close"]`、
`[data-desktop-taskbar]` + `[data-taskbar-window]` + `data-window-state` + `aria-pressed`。
焦点/层级**不是** per-window z-index（R0 把 z 阶收敛成 `--z-window`，所有窗口同一层）：窗口按 DOM 顺序自下而上，
**最后一个就是栈顶**，`data-window-z` 只是栈位的诊断值。

降级规则：`/desktop` 还没进部署构建时，每个流程打印
`SKIP not implemented yet: [data-desktop-dock] (/desktop renders the 404 page; ...)`，
计为 SKIPPED（不是 PASS 也不是 FAIL），退出码 0；一旦桌面存在而流程跑失败，退出码非 0。
全部功能流程都 SKIP 时总结行是 `SKIP` 而不是 `PASS`——避免“什么也没测”看起来像绿灯。
它已用真实引擎 + 新构建实跑通过（**72 条断言 / 6 个流程，2 个 SKIP**），并用本地契约副本验证过
“选择器缺失 → SKIP、结果错误 → FAIL”。

退出码 0 = 没有失败（允许 SKIP）；非 0 = 至少一个流程失败。

不覆盖：像素级视觉；`/desktop` 未部署时的真实桌面（会 SKIP）；窗口几何（R1 没有 move/resize，门禁断言的是“拖了也不动”）。

### 5.4 功能性验收（会改动数据，务必会自清理）

E2E 门禁只证明"界面渲染正确、没有异常"。它**不证明功能真的работает**。这个脚本补上那一步：

```bash
node atnas/scripts/acceptance-smoke.mjs --base https://<host> --password <pw> --path /fs/first
```

它会：登录 → 读引擎的 OpenAPI 文档（据此决定每个方法该用 GET/POST/PUT/DELETE，而不是靠猜）→ 确认目标文件系统存在 → **按需启用协议** → 建一个真实共享 → 校验字段确实保存 → 验证"同名重复创建是 upsert 而非重复" → 删除 → 确认列表干净 → **把协议恢复成原来的状态**。

两个安全设计：

1. **清理放在 `finally` 里，协议恢复再套一层 `finally`**。早期版本把恢复写在清理里，一条断言失败就足以让 SMB 停留在启用状态（这是我实际踩到的）。
2. **只操作带唯一前缀（`atnas-acceptance-<时间戳>`）的对象**，所以一次失败不会留下模糊的残留。

它已经抓到一个真 bug（issue **#19**：协议停用后无法删除该协议的共享），以及两个"看着像服务端错误、其实是调用方写错"的坑：

- REST 网关按方法种类选 HTTP 动词（`list` → GET、`create` → POST、`update` → PUT、`delete` → DELETE）。硬编码猜会漂移，所以脚本从 `/api/openapi.json` 读。
- **DELETE 带 JSON body 时必须发 `Content-Type: application/json`**。不发的话 axum 的 `Json` 提取器看不到 body，arm 返回 "Invalid params: missing params" —— 读起来像服务端 bug，实际是调用方的错。

### 5.5 人工核对（实测记录）

| 项 | 结果 |
|---|---|
| `x-nasty-role` | **353/353**（部署前 349） |
| `x-nasty-access` | **353/353**（部署前 **0/349**） |
| `root_equivalent` 标记 | **40** |
| 登录页品牌 | **ATNAS**（见 `images/atnas-login.png`） |
| 管理员登录 | 成功，原密码不变 |
| generation | 新增，旧 generation 保留可回滚 |

---

## 6. 踩到的坑与遗留问题

1. **`telemetry_enabled` 仍是 `true`**。我们的 A2 改的是**默认值**，而这台机器 `/var/lib/nasty` 里存着旧值 `true`，持久化值优先。好消息：端点为空（未编入 `ATNAS_TELEMETRY_URL`），`send_report()` 直接返回，**实际不会发送任何数据**。但这印证了 REBRAND A2 记的"无效开关"遗留项——UI 显示"已启用"却什么也不做。
2. **`engine_commit` 为 `null`**：`NASTY_GIT_SHA` 未注入。`nasty-version` 走的是 `Cargo.toml`，所以版本显示正常（0.1.2）。
3. **Caddy 插件 hash 与 nixpkgs pin 绑定**，见 §3 与 issue #14。
4. **Server Deck 插件在本会话不可用**（`invalid output: value is not lossless JSON`），全程用 `ssh` + `curl` 直连。
5. 目标机 `kvm_available: false`（VM 内无嵌套 KVM），所以 `/vms` 页会被隐藏——这是正确行为。
