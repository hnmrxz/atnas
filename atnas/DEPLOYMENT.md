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

### 5.3 桌面验收门禁（R2 二十条验收）

DESKTOP.md §5 指出：**vitest 是 Node 环境、没有 DOM**——Dock 的可见性、窗口的焦点/层级/关闭、Esc 的消费顺序、以及任何几何结论，只能由浏览器证明。这是第三道门禁，R2 把它升级成任务书 20 条断言的验收门禁。

R1 版本有两条诚实的 SKIP（"Esc 关窗口"、"最小化停止轮询"）。R2 任务书把这条路封死了：

- **"本轮实现范围内不能有 SKIP"**；
- **"UI 自动化必须使用浏览器真实输入事件，不能仅通过直接调用 onclick 或模拟 DOM 状态得出通过结论"**。

因此这条门禁的规则是：

1. **真实输入**：每条断言都通过 CDP 的 `Input.dispatchMouseEvent` / `dispatchKeyEvent` / `Input.insertText` 驱动（共享 `scripts/lib/cdp.mjs`），从不 `element.click()`、不 `dispatchEvent(new MouseEvent(...))`。双重点击用真实 `dblclick`（第二次 `mousePressed` 带 `clickCount: 2`，否则 Chromium 不合成 dblclick）。
2. **断言结果，不断言控件存在**：读回 `getBoundingClientRect()` 与拖拽位移比较、窗口是否真的从 DOM 卸载、任务栏 `data-window-state`、`Network.webSocketFrameSent` 的 RPC 帧计数、`document.activeElement` 的**同一 DOM 引用**。
3. **功能不存在 = FAIL 并点名缺失契约**（`missing contract: <选择器/行为>`），不再是 SKIP。
4. **只有任务书自己排除的两类**（设备/视口适配、物理硬件）进 `NOT IMPLEMENTED (out of scope)` 段：单独打印，不计入通过数，也不影响退出码。判定入口是 `flow.checkOut()`，正常断言用 `flow.check()`。
5. **退出码非 0 = 至少一条断言失败**。

```bash
node atnas/scripts/smoke-desktop.mjs --base https://<host> --password <pw> --out reports/desktop
# 可选：复用已存在的 readonly 账号（省略时自动创建，cleanliness 里删除）
node atnas/scripts/smoke-desktop.mjs ... --readonly-user <name> --readonly-password <pw>
```

#### 5.3.1 二十条断言 → 流程 → 驱动的真实输入 → 断言的结果

| # | 任务书断言 | 流程 | 驱动的真实输入 | 断言的可观察结果 |
|---|---|---|---|---|
| A1 | PC 桌面布局：`/desktop` 在 shell 内渲染，图标网格 + Dock + 任务栏可见，1440 无页面级横向滚动 | `shell` | `Emulation.setDeviceMetricsOverride` 到 1440×900，再真实点 Dock 开窗 | `innerWidth === 1440`；`[data-desktop-root]` 在 `<main>` 内；grid/dock/taskbar 的 rect 高 > 0 且 Dock 在下半部；`documentElement.scrollWidth <= innerWidth` 且 `main.scrollWidth <= main.clientWidth` |
| A2 | 同时开多个应用窗口（files + apps + 至少一个），各自渲染自己的内容 | `window-open` | 真实点击 Dock 项（R1 两窗 + files/apps/第三个应用） | 窗口数 ≥ 3；每个窗口 body 文本前 60 字符两两不同；files 窗口有 `[data-file-index]` 行；apps 窗口有 app centre 内容；只有一个活动窗口且任务栏只标它 |
| A3 | 自由移动：标题栏拖已知位移，`getBoundingClientRect()` 按该位移移动（几 px 内） | `window-move` | `mouseDrag` 在标题栏可达点上 12 步，位移 (+140,+60) | 拖后 rect.x/y 与"起点+位移"误差 ≤3px；宽高不变；工作区 rect 不变；注入的 `pointermove` 计数 ≥4；`data-window-bounds` 与实测 rect 一致 |
| A4 | 缩放：拖角柄，两个维度都变化 | `window-resize` | `mouseDrag` 在 `[data-window-resize="se"]` 上，位移按工作区余量算 | 宽高各按位移变化（≤4px 误差）；东南缩放的 x/y 不变；缩放后仍在工作区内 |
| A5 | 最大化/还原：双击标题栏 → rect 等于工作区；再双击 → 回到原 rect（相等断言） | `window-maximize` | `mouseDoubleClick` 两次（真实 dblclick） | `data-window-state="maximized"`，rect 与工作区 rect 误差 ≤2px；第二次双击回 `open` 且 rect 与开始前**逐字段相等**（最大化没发生时"还原"半段判为 note，不伪装成通过） |
| A6 | 最小化/还原：最小化 → 从 DOM 消失且任务栏显示 `minimized`；点任务栏 → 回来且几何不变 | `window-minimize` | 真实点最小化按钮、点任务栏项 | 窗口 id 不在 `[data-window-id]` 列表；`[data-taskbar-window]` 的 `data-window-state="minimized"`；还原后 rect 与最小化前逐字段相等、且是活动窗口 |
| A7 | 两个 files 窗口同时开在不同目录，各自列自己的路径，互不影响 | `files-two-dirs` | 点 Dock 开 files → 点目录行进入 `first` → 再开一个 files 窗口 → 进入 `first/appdata` | 两窗口的 `fileRows` 不同；各自等于 `GET /api/files/browse?path=` 的条目集合；第二个窗口导航后第一个窗口的行**逐项不变** |
| A8 | files Modal：打开"新建文件夹"（或等价物），断言对话框，输入名称，确认，列表出现该项 | `files-modal` | 真实点 New Folder 控件，点输入框 + `Input.insertText` 输入 `atnas-r2-gate-<时间戳>`，点确认/回车 | 出现模态面（`[data-slot="dialog-content"]` / `[role="dialog"][aria-modal="true"]`）；输入框值 === 名字；`/api/files/browse` 与窗口列表都出现该目录；确认后对话框关闭 |
| A9 | files Drawer：打开文件属性，断言抽屉面板且面板点名该条目 | `files-drawer` | 右键行 → 真实点 Properties/权限菜单项 | 出现面板；面板标题/文本含条目名；面板是**边缘抽屉**（`[data-slot="drawer-content"]`/`[data-drawer-side]` 或边缘锚定模态）；Esc 可关 |
| A10 | apps 安装 Modal/Wizard：打开模板创建对话框，走一步，断言 review 摘要显示端口与数据位置 | `apps-wizard` | 在模板搜索框输入模板英文名、点该模板 Create、若有 Next 再点一步 | 出现对话框；摘要含 `→ <port>/<PROTO>` 行且含模板端口号；含 `→ /<path>` 行且含模板挂载路径；取消而不是安装（门禁不改器具） |
| A11 | apps 详情 Drawer | `apps-drawer` | 真实点已安装应用的行 | 出现边缘抽屉，含应用名与数据位置（`/appdata` 等）；Esc 可关 |
| A12 | Esc 优先级：窗口开着时打开 Modal，一次 Esc 只关 Modal（窗口保留） | `escape-ladder` | 窗口上方 Ctrl+K + Esc（R0 沿用）+ 打开窗口内 Modal + Esc + 再 Esc | 一次 Esc 只关面板/Modal；窗口仍在；再按一次 Esc 窗口仍不在（C7：Esc 永不关窗口）；全程只有一个面被关 |
| A13 | 焦点归还：关掉 Modal 后 `document.activeElement` 是打开它的控件 | `focus-restore` | 点 New Folder 打开 Modal、Esc 关闭 | 打开时焦点在 Modal 内；关闭后 `activeElement === 打开它的元素`（保存的是 DOM 引用，不是"长得像"） |
| A14 | 未保存确认：有编辑时按 Esc，出现确认而不是静默丢弃 | `unsaved-confirm` | 打开对话框、输入名字（未保存）、按 Esc | 未静默关闭（仍开或出现确认面）；要求出现 `[role="alertdialog"]`/含 discard 文案的确认面；随后可关掉且未创建目录 |
| A15 | 最小化窗口停止轮询（前后统计轮询端点请求数） | `minimized-polling` | 打开轮询页（apps stats 每 2s），真实点最小化 | 先测"无窗口"的 shell 基线，再测开窗后的 `Network.webSocketFrameSent` RPC 方法；最小化后这些方法的增量（扣掉 shell 基线）= 0 |
| A16 | 后台（可见但未聚焦）窗口轮询被减少或停止——按实现断言并点名 | `background-polling` | 先聚焦轮询窗口测 6s，再开一个窗口压在上面测 6s | 判定 `STOPPED` / `REDUCED` / `UNCHANGED`，在 note 里点名；`UNCHANGED` = 失败（C8 只允许 `active && !document.hidden` 跑高频轮询） |
| A17 | 登出清窗：登出（或撤销会话）后无窗口残留且持久化键消失 | `logout-clears` | 真实点账户菜单 → Sign Out（找不到时按任务书允许改为撤销会话并注明） | 到登录页；无 `[data-window-id]`；`localStorage` 中 `nasty:desktop_windows*` 无有效值 |
| A18 | ReadOnly 不能通过任何入口打开 admin 页（Dock/网格/启动器/面板/深链 `/desktop?app=logs`） | `readonly-denial` | 逐个真实点击 readonly Dock 项、启动器、Ctrl+K、`?app=logs`、直接访问 `/logs` | 四个入口都不列 admin-only 页；真实点击后无 admin 窗口；深链不开窗；`/logs` 渲染"拒绝访问"且无 admin 内容 |
| A19 | 375px 手机视口：桌面可用、无横向溢出、Dock 可达 | `viewport-phone` | 375×812（`mobile:true`）+ 真实点 Dock | `innerWidth === 375`；无横向滚动；Dock 完全在视口内；点 Dock 仍开窗且窗口宽 ≤375 |
| A20 | 平板 ~820px 与 PC 1440px 视口 | `viewport-tablet-pc` | 820×1180、1440×900 | 两个宽度都无横向滚动、Dock/任务栏可达；1440 下窗口仍在工作区内 |

#### 5.3.2 门禁读取的 DOM 契约（从实现读出，不是假设）

```
桌面根/窗口层   [data-desktop-root] / [data-desktop-windows]（页面自己用它测量工作区）
Dock/网格/启动器 [data-desktop-app="<pageId>"]，启动器面板 [data-desktop-launcher]
窗口           [data-window-id="dw:<appId>:<seq>"] + data-window-app / data-window-page /
               data-window-state="open|minimized|maximized" / data-window-active / data-window-z /
               data-window-bounds="x,y,w,h"（工作区坐标）
窗口 chrome    [data-window-titlebar] / [data-window-title] /
               [data-window-action="maximize|restore|minimize|close"] / [data-window-resize="n|s|e|w|ne|nw|se|sw"]
任务栏         [data-taskbar-window="<windowId>"] + data-window-state + aria-pressed
面             [data-slot="dialog-content"]（Modal）、[data-slot="drawer-content"]/[data-drawer-side]（Drawer）
files 行       [data-file-index]
持久化         nasty:desktop_windows:v2[:<owner>]（v1 也接受：旧构建写的是 v1）
```

R1 门禁的选择器全部保留（`[data-desktop-dock] [data-desktop-app]`、`[data-window-id]`、`[data-window-titlebar]`、`[data-window-action="minimize|close"]`、`[data-taskbar-window]` 等），只**追加**属性，没有改名。窗口 id 由 `dw:<pageId>` 变成 C1 的 `dw:<appId>:<seq>`，所以断言按 `data-window-page`/`data-window-app` 匹配，不再按 id 字面量匹配。

#### 5.3.3 缺失契约（本轮实跑点名，不是猜测）

本轮跑的器具是 **R1 桌面壳**（`/desktop` 存在，Dock 只有 dashboard/filesystems/alerts/logs，窗口是最大化路由宿主）。门禁因此点名了下面这些契约缺口——这正是"早跑一轮"的价值：它就是实现方要补的清单。

| 断言 | 缺失的契约 | 现象 |
|---|---|---|
| A2/A7/A8/A9/A12/A13/A14 | `[data-desktop-dock] [data-desktop-app="files"]` | Dock 没有 files 项 → 无窗口化 files 视图，后续 5 条流程无从驱动 |
| A2/A10/A11/A15/A16 | `[data-desktop-dock] [data-desktop-app="apps"]` | Dock 没有 apps 项 → app centre 未窗口化（`appRegistry` 已注册 files，但 apps 未注册/未进 Dock） |
| A3 | 标题栏拖动实现 + `data-window-bounds` | 真实拖 12 步后 rect 完全不动，`data-window-bounds` 为 `null` |
| A4 | `[data-window-resize]` | 0 个缩放手柄 |
| A5 | 双击标题栏 → `data-window-state="maximized"` | 真实 dblclick 到达后 state 仍是 `open`；R1 只有 `minimize|close` 两个 `[data-window-action]` |
| A8/A12/A13/A14 | files 的"新建文件夹"必须是 Modal | 当前 `FilesView.svelte` 是**内联输入框**（`#files-new-folder-name-<instanceId>` + Create），A8 要求 `[data-slot="dialog-content"]`/`[role="dialog"]` |
| A9 | files 的 properties **Drawer** | 当前只有居中的"权限"对话框（`role="dialog" aria-modal`），没有边缘抽屉、没有 properties 入口 |
| A10/A11 | apps 视图窗口化 + detail drawer 接线 | `AppDetailDrawer.svelte` 组件已存在，但 `/apps` 不渲染它、apps 也还不能开窗 |
| A14 | 未保存确认面 | 无 `[role="alertdialog"]`/discard 确认；Esc 直接关闭内联表单 |
| A15/A16 | 轮询面窗口化（apps） | 轮询页（apps stats 2s）无法开窗，网络帧无法归属到窗口 |

补充（**源码阅读，非门禁证据**）：`FilesView.svelte` 目前的"新建文件夹"是内联行、属性是居中权限对话框；`AppDetailDrawer.svelte` 存在但未被 `/apps` 引用；`appRegistry.ts` 已加 `files`（multi）但还没有 `apps`。这些是 A2/A8/A9/A10/A11 在实现侧要落的点。

#### 5.3.4 清理设计（可重复跑，器具回到基线）

模式与 5.2 的交互门禁一致，因为那里已经踩过"测试留下脏状态"的坑：

1. **先记基线**：用户列表、会话列表、`/fs` 根与目标文件系统列表、该文件系统的回收站 id 集合、浏览器 locale/theme/`html lang`。
2. **保留前缀先清残留**：本门禁创建的一切都叫 `atnas-r2-gate-*`。开跑前先按这个前缀清理上一次崩溃留下的目录、回收站条目和探针账号，然后才记基线——所以"列表回到 N 条"是可信的。
3. **改动即登记逆操作**：探针目录（A8 真实输入的产物）、readonly 探针账号、本次铸造的每条登录会话，在创建的那一刻就登记 inverse，流程失败也照样执行。
4. **`cleanliness` 倒序执行逆操作，再断言回到基线**：目录列表、回收站、用户列表与基线一致；没有多余会话；没有残留窗口；持久化窗口键为空；视口 override 已清除；locale/theme/`html lang` 未变；最后注销自己的 admin 会话。
5. 窗口清理做了两处针对真实实现的加固：R2 在 `onMount` 里 hydrate 持久化窗口，**Dock 先出现、窗口后到**，所以"没窗口就返回"会漏；改成"连续两次读到空才算空"。R1 的窗口是最大化宿主，被压住的窗口关闭按钮点不到，所以优先用 `data-desktop-close-all`，否则关**DOM 里最后一个**（栈顶）窗口。

本轮实跑 `cleanliness` **18 条全过**：列表回到 3 条、回收站 0、用户列表回到基线、探针账号删除、两条本次会话撤销、窗口与持久化键清零。

#### 5.3.5 本轮实跑结果（2026-12-11，器具 = R1 构建）

三道门禁串行跑同一台机器（`https://192.168.118.128`），互不干扰（不同 CDP 端口、不同浏览器 profile）：

| 门禁 | 结果 |
|---|---|
| `smoke-e2e.mjs` | **86 条断言，0 失败**（与 R1 门禁基线一致，未回退） |
| `smoke-interactions.mjs` | **75 条断言，0 失败，0 SKIP**（与 R1 门禁基线一致，未回退） |
| `smoke-desktop.mjs`（本门禁） | **154 条断言 / 25 个流程，15 条失败，0 SKIP，0 条 out-of-scope**，退出码 1 |

桌面门禁逐流程输出（原文）：

```
=== flow results ===
  PASS  shell                10 assertions
  FAIL  dock                 10/13 assertions
          - the admin dock lists exactly the navigation pages the registry can window -> dock [dashboard,filesystems,alerts,logs] vs navigation ∩ windowable [dashboard,filesystems,files,alerts,logs,apps]
          - the dock has one item per windowable app, no duplicates -> 4 items
          - the readonly dock lists exactly the readonly navigation pages the registry can window -> dock [dashboard,filesystems,alerts] vs navigation ∩ windowable [dashboard,filesystems,files,alerts,apps]
  FAIL  window-open          11/15 assertions
          - the dock offers the R2 app "files" (A2/A7/A10/A11 need it) -> missing contract: [data-desktop-dock] [data-desktop-app="files"] — the app is not windowable on this build
          - the dock offers the R2 app "apps" (A2/A7/A10/A11 need it) -> missing contract: [data-desktop-dock] [data-desktop-app="apps"] — the app is not windowable on this build
          - a files window exists and renders a listing -> missing contract: a windowed files view ([data-window-page="files"] with [data-file-index] rows)
          - an apps window exists and renders the app centre -> missing contract: a windowed apps view ([data-window-page="apps"])
  PASS  window-focus         8 assertions
  PASS  window-close         8 assertions
  FAIL  window-move          5/7 assertions
          - the window moved by the drag delta (within a few px) -> before {"x":229,"y":209,"w":1182,"h":424} after {"x":229,"y":209,"w":1182,"h":424} delta wanted {"x":140,"y":60}
          - the published bounds attribute agrees with the measured rect -> bounds null vs rect {"x":229,"y":209,"w":1182,"h":424}
  FAIL  window-resize        0/2 assertions
          - the window publishes at least one resize handle -> missing contract: [data-window-resize] (0 handles)
          - a resize handle is reachable by pointer -> no [data-window-resize] point found
  FAIL  window-maximize      2/4 assertions
          - a double click on the title bar maximizes the window -> state=open (a real dblclick was delivered; missing contract: state=maximized)
          - a maximized window fills the workspace exactly -> window {"x":229,"y":209,"w":1182,"h":424} vs workspace {"x":225,"y":205,"w":1190,"h":432}
  PASS  window-minimize      7 assertions
  PASS  no-poll-multiplication 8 assertions
  FAIL  files-two-dirs       0/1 assertions
          - a files window can be opened -> missing contract: [data-desktop-dock] [data-desktop-app="files"] — no windowed files view on this build
  FAIL  files-modal          0/1 assertions
          - a files window can be opened -> missing contract: [data-desktop-dock] [data-desktop-app="files"] — no windowed files view on this build
  FAIL  files-drawer         0/1 assertions
          - a files window can be opened -> missing contract: [data-desktop-dock] [data-desktop-app="files"] — no windowed files view on this build
  FAIL  apps-wizard          0/1 assertions
          - an apps window can be opened -> missing contract: [data-desktop-dock] [data-desktop-app="apps"] — the app centre is not windowable on this build
  FAIL  apps-drawer          1/2 assertions
          - an apps window can be opened -> missing contract: [data-desktop-dock] [data-desktop-app="apps"] — the app centre is not windowable on this build
  FAIL  escape-ladder        4/5 assertions
          - a window-owned modal can be opened (A12 needs one) -> missing contract: [data-desktop-app="files"] — no windowed view to open a modal from
  FAIL  focus-restore        0/1 assertions
          - a files window can be opened -> missing contract: [data-desktop-dock] [data-desktop-app="files"] — no windowed view to open a modal from
  FAIL  unsaved-confirm      0/1 assertions
          - a files window can be opened -> missing contract: [data-desktop-dock] [data-desktop-app="files"] — no windowed files view
  FAIL  minimized-polling    0/1 assertions
          - a hosted polling page can be windowed -> missing contract: [data-desktop-dock] [data-desktop-app="apps"] — the R2 polling page (apps stats, 2 s) is not windowable
  FAIL  background-polling   0/1 assertions
          - a hosted polling page can be windowed -> missing contract: [data-desktop-dock] [data-desktop-app="apps"] — the R2 polling page is not windowable
  PASS  logout-clears        7 assertions
  PASS  readonly-denial      18 assertions
  PASS  viewport-phone       6 assertions
  PASS  viewport-tablet-pc   8 assertions
  PASS  cleanliness          18 assertions

=== R2 task-book assertion coverage ===
  A1   PASS                                   shell                PC desktop layout: shell + icon grid + dock + taskbar, no page-level horizontal scroll @1440
  A2   FAIL (4 failed assertion(s))           window-open          files + apps + a third app open together; each window renders its own content
  A3   FAIL (2 failed assertion(s))           window-move          a real title-bar drag moves the window by the drag delta
  A4   FAIL (2 failed assertion(s))           window-resize        a real corner-handle drag changes both dimensions
  A5   FAIL (2 failed assertion(s))           window-maximize      double-click maximizes to the workspace; double-click restores the previous rect
  A6   PASS                                   window-minimize      minimize unmounts + taskbar says minimized; taskbar restores the geometry
  A7   FAIL (1 failed assertion(s))           files-two-dirs       two files windows, different directories, each listing its own path
  A8   FAIL (1 failed assertion(s))           files-modal          New Folder is a modal; typing + confirming adds the entry
  A9   FAIL (1 failed assertion(s))           files-drawer         file properties open a drawer panel naming the entry
  A10  FAIL (1 failed assertion(s))           apps-wizard          template create dialog: one step, review shows ports + data location
  A11  FAIL (1 failed assertion(s))           apps-drawer          an app detail drawer opens and names the app
  A12  FAIL (1 failed assertion(s))           escape-ladder        one Escape closes only the modal, never the window
  A13  FAIL (1 failed assertion(s))           focus-restore        closing the modal returns focus to the control that opened it
  A14  FAIL (1 failed assertion(s))           unsaved-confirm      Escape over an edited dialog asks before discarding
  A15  FAIL (1 failed assertion(s))           minimized-polling    a minimized window stops polling (network-observed)
  A16  FAIL (1 failed assertion(s))           background-polling   an unfocused visible window polls less or not at all (named)
  A17  PASS                                   logout-clears        sign out leaves no window and no persisted key
  A18  PASS                                   readonly-denial      readonly cannot open an admin page through any entry point
  A19  PASS                                   viewport-phone       375px: usable desktop, no horizontal overflow, dock reachable
  A20  PASS                                   viewport-tablet-pc   820px + 1440px desktop layouts

=== NOT IMPLEMENTED (out of scope) ===
  (none)
  physical hardware: none of the 20 assertions requires physical hardware.

FAIL —154 assertions in 25 flows, 15 failed, 0 skipped, 0 not implemented (out of scope)
```

已通过的部分值得单独记一笔，因为它们证明"通过"不是因为断言弱：

- `A1`：1440 精确视口；`main` 无横向滚动；Dock 在桌面下半部；桌面确实嵌在 `<main>` 里（R1 §4.5 的约束没被破坏）。
- `A6`：最小化确实**卸载**（窗口不在 DOM 里，不是 CSS 隐藏），任务栏保留 `minimized`，恢复后 rect 逐字段相等。
- `A17`：真实点账户菜单 → Sign Out；到登录页后无窗口、持久化键被清空（`registerSessionReset` 生效）。
- `A18`：readonly 对 Dock 四个项逐个真实点击、启动器、Ctrl+K、`?app=logs`、直接 `/logs` 六条路都拿不到 admin 页。
- `A19/A20`：375 / 820 / 1440 三个视口都能开窗、无横向溢出、Dock 可达——所以本轮 `NOT IMPLEMENTED (out of scope)` **为空**，没有拿"设备适配"当借口。

R1 的四条既有流程**一条没删，全部保留并仍然通过**：`dock`（Dock === 导航 ∩ 可窗口化，标签只有一个来源；readonly 无 admin 页）、`window-focus`（抬高被遮住的窗口，活动标记跟着移动）、`window-close`（关一个，其余照常工作）、`no-poll-multiplication`（最小化是卸载而不是 CSS 隐藏）。其中 `dock` 现在只差 R2 的两项（files/apps 不在 Dock），与 A2 是同一个根因；其余三条绿。

`NOT IMPLEMENTED (out of scope)` 段本轮输出：

```
=== NOT IMPLEMENTED (out of scope) ===
  (none)
  physical hardware: none of the 20 assertions requires physical hardware.
```

#### 5.3.6 不覆盖

像素级视觉；屏幕阅读器（只断言 ARIA 契约本身）；非 Chromium 内核；真实触摸手势（用 `dispatchMouseEvent` 模拟指针）；物理硬件（本轮 20 条都不涉及）。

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
