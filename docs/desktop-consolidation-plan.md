# 单一桌面范式改造方案：经典侧栏退场

> 目标：ATNAS WebUI 从「经典侧栏控制台 + 桌面壳两套并存」收敛为**只有现代桌面**一个范式
> （用户明确要求：不要经典侧栏页面，像 DSM / fnOS 一样用桌面完成一切）。
>
> 本文只写**现在的事实 + 可执行的分阶段方案**。契约的权威来源仍是
> [DESKTOP.md](../atnas/DESKTOP.md)（C1–C9、A1–A31）、[UI-AUDIT.md](../atnas/UI-AUDIT.md)（棘轮）、
> [UI-BENCHMARK.md](../atnas/UI-BENCHMARK.md)（对标判据）、[PROJECT.md](../atnas/PROJECT.md) §5（门禁）、
> [I18N.md](../atnas/I18N.md)（双语棘轮）。
>
> 基线：`main` `1dd4f4da`，工作树 `E:\atnas\wt-r4`。本文所有 `文件:行` 都在该树上读过。

---

## 0. 先纠正三条前提（不纠正会写错方案）

| # | 任务书里的说法 | 代码里的事实 | 影响 |
|---|---|---|---|
| 0.1 | 「桌面窗口以 iframe 挂载它们」 | **不是 iframe，是直接挂组件**：`appRegistry.ts:86`（"The existing route component, hosted directly. Never an iframe."）、`DESKTOP.md:76`。这正是 C4（`AppHostContext`）成立的前提 | 「删侧栏 ≠ 删路由」的结论不变，但理由不同：路由组件本来就是**同一份**，不存在两套渲染 |
| 0.2 | 「经典侧栏页面」是一个页面集 | 侧栏是**同一个壳的另一种外壳**，不是另一批页面。两种模式渲染**同一批路由组件**（`DESKTOP.md:76`），差异只有外壳（`:78-83`） | 所以「不做经典侧栏页面」= 删外壳 + 把 19 个只经 launcher 链接的页面改由桌面呈现，**不需要重写任何业务页** |
| 0.3 | 「登录落地两套并存」 | 已经是单一落地点：登录（凭证仪式）→ `/desktop`，标准 `user` → `/portal`（`desktop-entry.ts:147-181`）。经典壳只靠**显式切换**和**书签/刷新**存活（`:166`） | 改造不是换落地页，而是**删掉「离开桌面」的那条腿** |

补充事实：`+layout.svelte` 里有**三条**互斥外壳分支，不是两条 ——
① 登录/改密/启动（`:2044-2082` 之前）、② `shellRedirect` 过渡（`:2083`）、
③ **标准 user / portal 无壳全屏**（`:2087-2099`）、④ 管理分支（`:2117` 起，`data-shell-mode` 在这里）。
`/portal` 从来没有侧栏，**不受本次改造影响**。

---

## 1. Q1 —— 「经典模式」有哪些入口与实现

### 1.1 状态与实现清单

| 件 | 位置 | 作用 |
|---|---|---|
| 模式判定（唯一） | `+layout.svelte:223` `const desktopMode = $derived(isDesktopPath(page.url.pathname))` | `isDesktopPath()` 只认 `/desktop` 及其子路径（`desktop-entry.ts:66-68`） |
| 模式发布 | `+layout.svelte:2117` `div[data-shell-mode={desktopMode ? 'desktop' : 'classic'}]` | 门禁读「这个文档在哪个模式」 |
| 抽屉重置 | `+layout.svelte:228-230` | 进桌面模式时关掉经典抽屉 |
| 侧栏背板（手写遮罩） | `+layout.svelte:2123-2129`（`{#if !desktopMode && mobileSidebarOpen}`，`fixed inset-0 z-30`） | 计入棘轮的 17 处 `fixed inset-0` 之一 |
| 侧栏主体 | `+layout.svelte:2130-2310`（`#app-sidebar`） | logo/折叠/隐藏按钮、系统状态带（`:2167-2205`）、导航搜索（`:2208-2240`）、常用/全部切换（`:2223-2236`）、三变体导航（`:2241-2260`）、时钟与版本/内核页脚（`:2270-2308`，标 `data-visual-volatile`） |
| 侧栏三变体 | `uiPrefs.menuStyle` = `classic` / `icons` / `launcher` → `ClassicSidebarNav.svelte` / `IconSidebarNav.svelte` / `LauncherSidebarNav.svelte`（`:2241-2260`） | 三个组件 + `components.nav.*` 文案 |
| 抽屉触发按钮 | `+layout.svelte:2324-2336`（`md:hidden`，`aria-controls="app-sidebar"`） | 门禁用 `[aria-controls="app-sidebar"]` 数它 |
| 内容区差异 | `+layout.svelte:2758`（经典加 `p-4 sm:p-6`；桌面不加内边距） | 375px「main 满宽」断言依赖它 |
| 提醒行内行 | `+layout.svelte:2769`（`{#if !desktopMode}`） | 经典渲染行内提醒，桌面只渲染指示器 |
| 侧栏页脚的 `/licenses` | `+layout.svelte:2277` | **唯一入口**（见 §2.3） |

### 1.2 入口矩阵（全部 6 条，删掉后逐条处置）

| # | 入口 | 位置 | 是否真链接 | 处置 |
|---|---|---|---|---|
| E1 | 账户菜单「经典管理模式」`a[data-shell-mode="classic"]` | `+layout.svelte:2649-2661` | 是（`href={CLASSIC_HOME}`） | **删** |
| E2 | 账户菜单「桌面工作区」`a[data-shell-mode="desktop"]` | `:2662-2673` | 是 | **删**（无「回桌面」的必要：已在桌面） |
| E3 | 桌面状态条「经典管理模式」按钮 | `desktop/+page.svelte:545-548` `data-desktop-classic-mode` | 是 | **删** |
| E4 | 手机应用切换抽屉页脚同一个标记 | `PhoneSwitcher.svelte:148-156` | 是 | **删** |
| E5 | 手机经典壳自己的抽屉（`md:hidden` 触发 + 遮罩） | `+layout.svelte:2324-2336`、`:2123-2129` | — | **删**（A30 后半段的断言对象） |
| E6 | 深链/书签/刷新直接落在非 `/desktop` 路由 | `/files?path=`、`/settings`、`/` … | — | **保留 URL，改由桌面壳呈现**（见 §3） |

`CLASSIC_HOME`/`DESKTOP_HOME`（`desktop-entry.ts:57-60`）、`homeForRole()`、`landingDestination()`
在 E1/E2 删掉后仍有调用点（落地、`redirectForRole` 兜底、`desktop-entry.test.ts`），
所以**先不删函数**，只删 UI 入口；函数在 P3 收口。

### 1.3 删除会牵动哪些「靠它验收」的门禁

| 门禁 | 现在靠经典模式证明什么 | 删掉后 | 处置 |
|---|---|---|---|
| `smoke-desktop.mjs` **A23**（`mode-switch-menu`，18 断言） | 两模式各渲染自己的外壳；切换是一次历史记录 | 前 5 条变成恒真/无从断言；后 6 条（经典侧栏在流内、`sidebarLinks>5`、`drawerTriggers===1`、桌面标记消失）全部失效 | **重写为 mode-absent 流程**：断言 `div[data-shell-mode]` 恒 `desktop`、`#app-sidebar` 恒 `null`、`[aria-controls="app-sidebar"]` 恒 0、`a[data-shell-mode]` 恒 0，且 `/`、`/settings` 也渲染 `[data-desktop-root]` |
| **A24**（`mode-switch-status-bar`，9 断言） | 状态条是第二入口；工作区往返不丢 | 切换三条失效；**「同一 windowId 往返仍在」这条最有价值** | 保留并升级：开 2 窗 → 点状态条去 `/operations` → Dock 回 `/desktop` → 同 `windowId` 仍在；`data-desktop-classic-mode` 断言改为 0 个 |
| **A25**（`mode-persistence`，8 断言） | 刷新保住所选模式 | 「经典刷新仍是经典」失效 | 保留：刷新 `/desktop` 与刷新 `/settings` 都仍在桌面壳、URL 不变、不重新登录；**加一条**：刷新后窗口集恢复 |
| **A26**（`mode-history`，8 断言） | 前进后退走历史栈 | 断言措辞依赖两模式 | 保留结构，换成 `/desktop ↔ /settings` 两跳，`mode` 恒 `desktop` |
| **A27**（`deep-links`，11 断言） | `?path=` 落经典、`?app=` 落桌面、`?file=` 只读一次 | 3 条 `mode==='classic'` 失效 | 保留全部行为断言，把「classic」改为「桌面壳 + 路由宿主」；`?app=` 部分**一字不改** |
| **A28**（`role-policy`，19 处 check，其中一处循环 3 个 pageId） | 角色策略跨模式一致 | 7 条读 `#app-sidebar a[href]` 的断言失效；「settings 打开在经典壳」失效 | 保留核心：readonly 在 launcher **与命令面板两处**都没有管理页；直接把 `/logs` 仍被拒；`/settings` 是路由宿主不是窗 |
| **A29**（`session-expiry`，12 断言） | 过期→登录→重登落 `/desktop` | **与侧栏无关** | 只改措辞（`mode==='desktop'` 仍成立） |
| **A30**（`phone-no-sidebar`，11 断言） | 375px 无侧栏/无触发/切换抽屉是出口 | 「经典入口」3 条失效 | 保留前 5 条（无侧栏、无触发、无横向溢出、拇指栏、切换抽屉可开）；删「入口是到 `/` 的真链接」与「点它离开桌面」 |
| `smoke-e2e.mjs`（86 断言 / 29 路由） | **侧栏语义守卫**：375 无横向滚动、main 满宽、侧栏 off-canvas、抽屉触发可见、抽屉滑入、背板关闭、1440 侧栏在流内、触发隐藏 | 6 条侧栏断言全部失效 | 重写为：`#app-sidebar` 不存在于任何管理路由、`[aria-controls="app-sidebar"]` 为 0、`main` 仍满宽、页面级无横向溢出；**断言总数不降**（86 → ≥86） |
| `smoke-a11y.mjs`（29 路由，critical/serious/moderate **0**） | 侧栏 landmark 是既有基线的一部分 | landmark 结构改变 → 必须重扫 | 重扫并**保持 0/0/0**；`a11y-baseline.json` 只允许在同一次提交里按实测下调 |
| `smoke-visual.mjs`（11 张 PNG，阻塞门禁） | 截图全是**经典壳内**的页面 | 11 张全部失效 | 在 hermetic 栈重拍并给理由（`CI-STATUS.md` §6.5 的规程）；建议同时把 `/desktop` 空桌与 2 窗态纳入（见 §5 V9） |
| `design-system.ratchet.test.ts` | 侧栏贡献了原生 `<button>`、`text-[0.68rem]`（<12px）、部分调色板类、1 处 `fixed inset-0` | 数字下降 | 棘轮是「只减不增」的**上限**，下降不会红；但按 `UI-AUDIT.md` §3 的规矩，**同一提交里下调常量** |
| `desktop-entry.test.ts`（5 个接线守卫） | `:415-419`（两方向都是链接）、`:421-430`（`{#if !desktopMode}` ≥3 处）、`:432-439`（手机入口带标记） | 5 个 `it` 全部失效 | 改写为「任何文件都不再含 `data-shell-mode`/`data-desktop-classic-mode`」的反向守卫（防止有人把侧栏加回来） |
| `components.i18n.test.ts` | `ClassicSidebarNav` / `LauncherSidebarNav` 的 SSR 渲染 | 组件删除 | 删两个 case；`components.nav.*` 键（`catalogs/components.ts:282-292`）同步删 en+zh |
| `uiPrefs.svelte.test.ts` | `menuStyle` 三值、`logoHidden` | 字段删除 | 删对应用例；`settings/+page.svelte:1265-1316` 的「外观 → 导航风格 / 显示 logo」整段删除 |
| `check-docs.mjs`（docs-consistency） | PROJECT/CI-STATUS 引用的门禁数字必须等于 `evidence.json` | 每个 PR 都要重跑 | 每个阶段同一 PR 内更新 `evidence.json` + PROJECT §5 + CI-STATUS 的 sha |

**不受影响**：A1–A22、A31（`smoke-desktop.mjs` 其余 25 条流程，约 269 断言）、
`desktop-geometry.test.ts`、`desktop.test.ts`、`desktop-layout.test.ts`、`appRegistry.test.ts`、
`dismiss-stack.test.ts`、`shell-notices.test.ts`、C1–C9 全部契约、`PAGE_POLICY`、注册表白名单（10 个 app）、任何 RPC。

---

## 2. Q2 —— 删掉侧栏后，每个页面靠什么到达

### 2.1 五个入口的覆盖范围（现在的真实数字）

36 个路由页 = 32 个有 `PAGE_POLICY`（`permissions.ts:94-169`）+ 4 个无 policy（`/desktop` `/menu` `/portal` `/share/[token]`）。

| 入口 | 实现 | 覆盖面 |
|---|---|---|
| **桌面图标区** | `desktop/+page.svelte:565-597`，数据 `deriveDockItems()` = `resolveNavigation()` ∩ 可开窗 | **10 个可开窗 app**（dashboard/filesystems/files/alerts/apps/backups/logs/photos/downloads/vms），列 5 行向右生长 |
| **Dock** | `DesktopDock.svelte`：收藏 + `更多应用(n)` 折叠 + 运行中实例 | 同上 10 个（同一份派生，不新增可见性） |
| **应用中心（launcher）** | `DesktopAppList.svelte`，数据 `desktopCatalogue()`（`desktop-entry.ts:305-320`） | **全部 29 个 nav 页**：10 行开窗（`data-desktop-app` = BUTTON），**19 行是到经典路由的 `<a data-desktop-classic-route>`** |
| **命令面板（Ctrl/Cmd+K）** | `CommandPalette.svelte` ← `entries={nav}`（`+layout.svelte:1889`）+ 通用搜索 | 同 29 个 nav 页（同一个 `resolveNavigation()`） |
| **系统设置** | 一个路由页 `/settings`（admin），本身不是入口聚合器 | 只到它自己 |
| 顶栏 `?` 帮助菜单 | `+layout.svelte:2491-2560` | `/help`、`/welcome`（admin）、安装 PWA、外链 |
| 侧栏页脚 | `+layout.svelte:2277` | `/licenses` |

`resolveNavigation()` 的 29 项 = 4 个顶层项（dashboard、desktop、sharing、terminal）+
Storage 8 + Protection 7 + Compute 2 + System 8（`navigation.ts:100-195`）。

**结论：29 个 nav 页一个都不会失去入口** —— launcher 已经是「完整目录 ∩ 角色可见」，
它把 19 个非窗口页做成链接这件事本身就是 R2-08 的设计（`desktop-entry.ts:296-304`）。
真正受影响的是**那 19 个链接的目的地**（不再是经典壳），以及 §2.3 里的少数页面。

### 2.2 会「失去入口」的页面清单（穷举 6 个 + 1 个存量缺陷）

| 页面 | 今天的唯一入口 | 删侧栏后 | 方案 |
|---|---|---|---|
| `/licenses` | **侧栏页脚 `<a href="/licenses">ATNAS</a>`**（`+layout.svelte:2277`，全仓唯一 href） | **彻底失去入口** | 移入顶栏 `?` 帮助菜单（与 `/help` 同处，`:2518` 旁边加一行）。**不要**给它造 nav 条目：`navigation.ts:257-258` 明确「无导航条目，够从顶栏进」是刻意决定 |
| `/help` | 顶栏 `?`（`:2518`）+ 侧栏页脚（`navIconForPageId` 注释说 "top bar"） | **不丢**（顶栏在两种模式都在） | 无需改动 |
| `/welcome` | 顶栏 `?` →「重新运行设置」（admin，`:2541`） | **不丢** | 无需改动 |
| `/menu` | launcher 底部「所有页面」按钮（`DesktopAppList.svelte:103`） | **不丢**，但它自己是一个经典壳页面 | 必须也渲染在桌面壳里（§3），否则又出现第二个范式 |
| `/shares` | **全仓 0 个入站 `<a>`**（唯一「入口」是服务端把 `/shares` 重定向到 `/sharing#guest`，`permissions.ts:138`） | 与本次改造无关 | **保持现状**。更正（2026-12-13 实读）：`/shares` 不是"孤儿页"，是**刻意为旧书签保留的重定向桩**——`routes/shares/+page.svelte` 在 `onMount` 里 `goto("/sharing#guest", replaceState)`，页面上只有一行"正在跳转"。所以"零入站链接"是这个桩的**设计**，不是缺陷；`UI-AUDIT.md` 不需要记「已知孤儿页」 |
| `/portal` | 标准 `user` 的落地（`desktop-entry.ts:159-161`），独立外壳分支 | **不丢**（`:2087` 分支不画侧栏） | 不动 |
| `/share/<token>` | 匿名公开页，独立分支 | 不动 | 不动 |
| **侧栏独有的非导航内容** | 系统状态带（`:2167-2205`）、导航搜索框（`:2208-2240`）、常用/全部切换（`:2223-2236`）、logo 隐藏/折叠、**时钟 + 版本/内核页脚**（`:2270-2308`） | 系统状态带 → 桌面状态条已有等价（`desktop/+page.svelte:517-550`，同一 `SHELL_STATUS_CONTEXT`）；导航搜索 → Ctrl/Cmd+K 面板 + 通用搜索；常用/全部 → `commonRank` 语义失效 | **时钟与版本/内核页脚没有桌面等价物**（桌面状态条只有状态与问题计数）→ 方案：状态条右端加一个「版本/内核」chip（点击进 `/update`），或在 `?` 菜单加「关于」。这是必须补的**真实丢失面**，且它是 `data-visual-volatile`（`smoke-visual` 冻结规则要一起改） |

`DesktopLauncher.svelte`（90 行）是**死代码**：全仓零引用（只有 `desktop-entry.test.ts:459`
断言「页面不再渲染它」和注释提到它）。删侧栏时一并删除，`desktop-shell.test.ts:52-61,387`
的组件清单同步。

### 2.3 「19 行链接」的处置（这是 Q2 的真正工作量）

今天 launcher 的 19 行是 `<a href="/settings" data-desktop-classic-route>`。
它们必须变成**桌面里的路由宿主**，而不是「离开桌面」。三种选择：

| 方案 | 做法 | 代价 | 判定 |
|---|---|---|---|
| A. 全部注册成窗口（appRegistry 加 19 项） | 每个页面进白名单 | `/settings` 4000+ 行、自有 overlay、深链读点；`appRegistry.ts:26-28` 明确写着「settings 是后续阶段，不是半接线」。还要为每个页面写 C4 适配 | **否** |
| **B. 路由宿主（推荐）** | URL 不变；页面在**桌面壳内**渲染为一个占满工作区的「路由窗」：壁纸/顶栏/底栏都在，页面本体**不带**窗口控制钮 | 需要把壳从 `routes/desktop/+page.svelte` 抽出来（P0），并新增 `RouteHost`（不是注册表窗口，`windowId=null`，直接复用 C4 的**路由模式**语义：`DESKTOP.md:167`「视图拿不到 context 就进入路由模式」） | **是** |
| C. 保留一层「无侧栏的经典壳」 | 只删 aside，其余不动 | 这就是今天 `desktopMode` 的一半状态；用户要的是**一个范式**，C 会留下第二种外壳（顶栏 + 无底栏 + 有内边距），且 `data-shell-mode` 的两种含义继续存在 | **否** |

方案 B 的关键点：`/files?path=` 这类深链**不需要重定向**，因为路由组件在路由模式下自己读
`page.url.searchParams`（`DESKTOP.md:167`），这也是 A27 今天已经在证明的行为。

---

## 3. Q3 —— 哪些路由必须保留：精确边界

**结论：36 个路由页全部保留，一个都不删。**「删侧栏」只删外壳代码，`webui/src/routes/**`
里除 `+layout.svelte` 外一行不改（`/menu` 的保留见下）。

### 3.1 保留原因不是「iframe 挂载」，而是这四条

1. **窗口宿主与路由宿主是同一个组件**：`appRegistry.ts:41-50` 静态 import 的就是
   `routes/*/+page.svelte`，窗口里挂的和 URL 上渲染的是同一份代码（`DESKTOP.md:76`）。
2. **URL 是会话与可分享性的载体**：刷新、书签、前进后退、深链四个性质今天全部由
   「URL 不动」保证（A25/A26/A27），它们比外壳更值钱。
3. **门禁按路由遍历**：`smoke-e2e.mjs:49-78` 的 29 条 `ROUTES` 同时是
   `smoke-a11y.mjs` 的路由来源（`smoke-a11y.mjs:79-89` 从 e2e 源码里读）。
   删路由 = 同时缩小无障碍覆盖面。
4. **4 个路由没有 `PAGE_POLICY`**（`/desktop` `/menu` `/portal` `/share/[token]`），
   它们的门在别处（窗口逐个过 `canOpenDesktopPage`、`access.ts`、公开分享 token），
   删或改会动到授权面。

### 3.2 每个路由在改造后的呈现形态

| 路由 | 形态 | 说明 |
|---|---|---|
| `/desktop` | 工作区（多窗口） | 唯一的多窗口面 |
| `/`（dashboard）、`/filesystems`、`/files`、`/alerts`、`/apps`、`/backups`、`/logs`、`/photos`、`/downloads`、`/vms` | **两种**：窗口（从图标/Dock/launcher 开）或路由宿主（直接访问 URL） | 10 个注册表 app，一行不改 |
| 19 个非窗口 nav 页（`/subvolumes` `/disks` `/operations` `/storage` `/sharing` `/snapshots` `/firewall` `/tls` `/ingress` `/vpn` `/terminal` `/services` `/scheduler` `/ups` `/hardware` `/update` `/users` `/settings` + `/desktop` 自身那一行） | **路由宿主**（占满工作区，无窗口控制钮） | launcher 的行从 `<a data-desktop-classic-route>` 变成同 href 的路由跳转，目的地渲染在桌面壳内 |
| `/menu` | 路由宿主（launcher 的全页形态） | 保留：它是「所有页面」的稳定地址，且 `smoke-e2e` 与 a11y 都在扫它 |
| `/help` `/licenses` `/shares` `/welcome` | 路由宿主 | 前两个从顶栏 `?` 进；`/shares` 保持孤儿；`/welcome` 是全屏向导（可豁免外壳，见下） |
| `/portal` `/share/<token>` | 现状不变（独立分支） | 不在本次范围 |

**豁免规则（必须写在 DESKTOP.md 里）**：`/welcome`（首跑向导）与 `/share/<token>`（匿名公开页）
**不**渲染桌面壳 —— 前者是「设置仪式」，后者是给外部人看的。这不是第二个范式，而是两个
非工作区表面，和登录页同类。

### 3.3 精确的「不动」清单（回归风险的边界）

- `permissions.ts` 的 `PAGE_POLICY` / `pageIdForPath()` / `canOpenPage()` —— 不动；
- `appRegistry.ts` 的 `APPS` 白名单（10 项）、`canOpenDesktopPage()`、`deriveDockItems()` —— 不动；
- `desktop.svelte.ts`（C1/C6）、`desktop-geometry.ts`（C5）、`desktop-layout.svelte.ts`（断点）、
  `dismiss-stack.ts`（C7）、`z.ts`（C3）、`shell-notices.ts` —— 不动；
- 任何 RPC / 引擎代码 —— 不动；
- 29 个 `+page.svelte` 的业务逻辑 —— 不动（只允许把 `main` 的 padding 从壳里挪到宿主）。

---

## 4. Q4 —— 分阶段方案（每阶段可单独合并）

四个阶段，每个阶段独立可合并、自带验收与回滚。P0/P1 是主体，P2 是入口补齐与视觉，
P3 是文档与棘轮收口。**任何一阶段都不降低现有门禁**。

### P0 —— 把桌面壳抽成可复用件（行为零变化）

**改动**
1. 从 `routes/desktop/+page.svelte`（713 行）抽出 `lib/components/desktop/DesktopWorkspace.svelte`：
   壁纸（`DesktopShell`）、状态条、`[data-desktop-windows]` 工作区、底栏（`DesktopTaskbar` + `DesktopDock`）。
   `routes/desktop/+page.svelte` 变成它的一个消费者（DOM/属性一个字都不变，门禁选择器全部继续有效）。
2. 新增 `RouteHost.svelte`：占满工作区、渲染 `children`、**不带**窗口控制钮、发布
   `data-route-host` + `data-route-page={pageId}`；不进入 `desktop.svelte.ts` 的窗口列表。
3. `+layout.svelte` 增加一行 `const routeHosted = $derived(false)`（默认关闭）——**本阶段不接线**。

**验收判据（全部现成命令）**
```bash
cd webui && npm run check            # svelte-check 0 errors / 0 warnings
cd webui && npx vitest run           # 166 files / 2742 tests 全绿（数字不得下降）
cd webui && npm run build && node ../atnas/scripts/check-bundle-budget.mjs --dir build
                                     # ≤ 1820 KB JS / 34 KB CSS / 310 KB 最大 chunk
node atnas/scripts/smoke-desktop.mjs --base … --password …   # 真机：358 断言 / 36 流程 / 0 失败
node atnas/scripts/smoke-e2e.mjs --base … --password …       # 86 断言
node atnas/scripts/smoke-a11y.mjs --base … --password …      # critical/serious/moderate 0
node atnas/scripts/check-docs.mjs
```
外加两条本阶段专属的**结构**判据（可静态断言，写进 `desktop-shell.test.ts`）：
- `routes/desktop/+page.svelte` 不再包含 `data-desktop-windows` / `data-desktop-dock` / `data-desktop-taskbar`（都在 `DesktopWorkspace` 里）；
- `DesktopWorkspace` 只被 `routes/desktop/+page.svelte` 与 `RouteHost` 的父级引用，不出现第二份工作区实现。

**回滚**：纯重构，`git revert` 单提交。

**会红的门禁**：无（本阶段刻意不改任何 DOM）。**需同步文档**：`DESKTOP.md` §1.2（表格里
「实现」列的文件名改指 `DesktopWorkspace`）。

### P1 —— 删侧栏，全部管理路由进桌面壳

**改动（删除面）**
1. `+layout.svelte`：删 `:2118-2310`（aside 全部）、`:2324-2336`（抽屉触发）、`:2649-2675`（模式链接）、
   `:2123-2129`（背板）、`:223`（`desktopMode`）、`:228-230`（抽屉重置）。
2. 删 `ClassicSidebarNav.svelte` / `IconSidebarNav.svelte` / `LauncherSidebarNav.svelte` /
   `DesktopLauncher.svelte`（死代码）+ `components.nav.*` / `components.launcher.*` 文案（en+zh 同删）。
3. `settings/+page.svelte:1265-1316`：删「显示 logo」与「导航风格」两段；
   `uiPrefs.svelte.ts` 删 `menuStyle` / `logoHidden` / `parseMenuStyle` 与测试。
4. `desktop-entry.ts`：`CLASSIC_HOME` 保留常量（还被 `homeForRole` 用作兜底返回值），
   但 UI 不再引用；`landingDestination()` 不动。

**改动（新增面）**
5. `+layout.svelte` 管理分支改为：顶栏（搜索/任务中心/帮助/账户/电源，原样保留）+
   `DesktopWorkspace` + 路由宿主。`data-shell-mode` **暂时保留并恒为 `desktop`**
   （过渡期让门禁有唯一标记可读；P3 再删）。
6. `/licenses` 移到顶栏 `?` 菜单（与 `/help` 同处）。状态条右端补「版本/内核」chip。
7. `DesktopAppList`：19 行 `<a data-desktop-classic-route>` 保留 href，但去掉「经典」语义的标记，
   改为 `data-desktop-route-page={pageId}`（门禁读新标记）。删掉 `/desktop` 自指那一行。

**验收判据**
```bash
cd webui && npm run check && npx vitest run
cd webui && npm run build && node ../atnas/scripts/check-bundle-budget.mjs --dir build
node atnas/scripts/smoke-e2e.mjs --base … --password …        # ≥86 断言（重写后不降数）
node atnas/scripts/smoke-desktop.mjs --base … --password …    # A1–A31：A1–A22/A31 原样绿；
                                                              # A23/A24/A28/A30 按 §1.3 重写后绿
node atnas/scripts/smoke-a11y.mjs --base … --password …       # 29 路由，critical 0 / serious 0 / moderate 0
node atnas/scripts/check-docs.mjs
```
新增的两条**产品级**判据（这两条是「一个范式」的可复核定义）：
- **无侧栏**：对 `smoke-e2e` 的 29 条路由逐条断言 `document.querySelector('#app-sidebar') === null`
  且 `document.querySelectorAll('[aria-controls="app-sidebar"]').length === 0`；
- **不分叉**：对 `/`、`/settings`、`/files?path=…`、`/menu` 逐条断言
  `!!document.querySelector('[data-desktop-root]')`（即任何管理 URL 都在桌面里）且
  `document.querySelector('div[data-shell-mode]')?.getAttribute('data-shell-mode') === 'desktop'`。

**视觉基线**：11 张全部重拍（`smoke-visual.mjs --update-baseline`，只在 hermetic 栈上），
并在 PR 里说明「外壳收敛为单一范式」是这次基线的唯一理由。

**回滚**：单 PR revert。数据面无迁移；唯一残留是用户浏览器里的
`localStorage['nasty:menu_style']` / `logo_hidden`（无害，`parseMenuStyle` 默认 `icons`，
但字段已删，读取代码也删了 → 无影响）。

**会红的门禁**：`smoke-e2e`（6 条侧栏断言）、`smoke-desktop` A23/A24/A28/A30（约 59 条断言：18+9+19+11，另 A25/A26/A27 只改措辞与选择器）、
`smoke-visual`（11 张）、`smoke-a11y`（landmark 结构变化）、`desktop-entry.test.ts`（5 个 it）、
`components.i18n.test.ts`（2 个 case）、`uiPrefs.svelte.test.ts`（4 个 case）、
`desktop-shell.test.ts`（组件清单）、`design-system.ratchet.test.ts`（数字下降 → 下调常量）。

**需同步文档**：`DESKTOP.md` §1.1 / §1.2 / §1.4 / §3.5 / §4.5（G1–G3 的结论反转）、
`UI-AUDIT.md` §1 第 8 条（关掉）、`UI-BENCHMARK.md` §0 表壳层行 + §2.3/§2.4、
`PROJECT.md` §4 A1 行 + §5 门禁数字、`I18N.md` §3 的扫描文件数（192 → 189 左右，
地板 185 仍成立）、`CI-STATUS.md` §6.5 基线说明、`evidence.json` 全量重测。

### P2 —— 入口补齐与视觉/便捷性（§5 的 12 条）

**改动**：§5 清单里 V1–V12。按「每条一个提交、每条自带判据」推进；
窗口 snap 接线（V7）与键盘（V6）可以各自独立合并。

**验收判据**：每条在 §5 单独给出；整阶段额外要求
`npm run check` 0/0、`vitest` 全绿、bundle ≤1820 KB、a11y 0/0/0、i18n 棘轮仍 0。

**回滚**：每条一个 commit，逐条 revert。

**会红的门禁**：视条目而定（V1/V3/V9 改视觉 → visual 基线再重拍；V6 新增快捷键 → `?` 表与
i18n 目录；V7 接 snap → 无门禁冲突）。

**需同步文档**：`UI-BENCHMARK.md` §9 差距表（把新增的条目写进去，带判据）。

### P3 —— 收口：删过渡标记、改冻结契约、下调棘轮

**改动**：删 `data-shell-mode`（门禁改读 `[data-desktop-root]`）、删 `CLASSIC_HOME`/`DESKTOP_HOME`
里不再被引用的那一个、`desktop-entry.ts` 的注释重写为「唯一落地」语义、
`desktop-entry.test.ts` 的环路自由性质测试按新拓扑重写（拓扑不变：home 永不映射）。

**验收判据**：全套门禁 + 真机 `smoke-desktop` 一次完整记录（写进 `DESKTOP.md` §4.1，
连同设备世代与断言数），`check-docs.mjs` 绿。

**回滚**：单 PR revert。

**需同步文档**：`DESKTOP.md` 全篇「模式」章节重写为「范式」（建议改标题为「桌面范式与契约」）、
附录旧编号映射、`PROJECT.md` §5/§6 数字、`a11y-baseline.json`、`bundle-budget.json`（若下调）。

### 阶段依赖与合并顺序

```
P0（重构，零行为）→ P1（删侧栏 + 路由宿主，一次大 PR）→ P2（12 条视觉/便捷性，逐条）→ P3（删过渡标记）
```
P1 不能拆成「先删 aside 再改路由宿主」：那会留下一个没有导航的经典壳（比现在更糟）。

---

## 5. Q5 —— 视觉与便捷性改动清单（12 条，每条带可验收判据）

> 原则：**「更现代」不是判据**。每条都给「现状（文件:行）→ 改动 → 断言」。
> 判据一律是 `data-*` 属性、几何数字、computed style 对比度，或 `smoke-*` 断言，可复核。

### V1 图标区网格按可用高度派生，绝不溢出

- 现状：`grid-rows-5 grid-flow-col auto-cols-[5.5rem]` 固定 5 行（`desktop/+page.svelte:581`）；
  1440×900 下 10 个图标是 2 列×5 行，**视口变矮或标签换成两行就会溢出，且今天没有门禁覆盖**（A30 只测 375px 的页面级横向滚动，不测图标区）。
- 改动：行数 = `clamp(3, floor(可用高度 / 96px), 6)`，由 `desktop-layout` 的同一份宽度契约派生（不新增断点）。
- 判据：1024×640、1280×720、1440×900、375×812 四视口下，每个
  `[data-desktop-grid-item]` 的 `getBoundingClientRect()` 完整落在 `[data-desktop-icon-area]` 内
  （逐项断言，允许 0 项越界），且 icon area 的 `scrollWidth <= clientWidth`。

### V2 图标标签两行 + 完整名可发现

- 现状：`truncate text-xs` 单行（`DesktopIcon.svelte:75`），无 `title`；「Storage Analyzer」
  「Access Control」在 5.5rem 里被截成「Storage A…」。
- 改动：`line-clamp-2` + `title={完整 nav 标签}`（i18n 值，不新增文案）。
- 判据：三个最长标签（`nav.storage` / `nav.users` / `nav.filesystems`）渲染行数 ≤2 且
  `textContent` 完整包含标签；`title` 属性 === `nav.*` 的当前语言值（中英各测一次，
  `i18n.set('zh-CN')` 后重读）。

### V3 桌面右键/长按的可发现性

- 现状：surface 菜单只有两项（换壁纸、新建文件夹，`DesktopShell.svelte:247-252`），
  但空桌上没有任何提示说右键/长按存在。
  **（2026-12-13 实读更正）** 图标区上方那行 `desktop.arrangeHint` 的中英文都写了右键
  （`'Drag an icon to reorder it · right-click for more'` / `'拖动图标可调整顺序 · 右键查看更多'`），
  所以"完全没有提示"不成立：缺的只是**空桌状态**下这行提示的可见性。V3 因此降级为
  "把已有提示挪进空桌状态"，不再需要一条新文案。
- 改动：空桌（`windows.length === 0`）时在图标区下方渲染一行 inert 提示（`role="note"`，走 i18n）。
- 判据：空桌时 `[data-desktop-surface-hint]` 存在且 `role="note"`；开 1 个窗口后该元素**不存在**；
  axe 扫描 0 新增违规。

### V4 首次使用引导：桌面空态变成「3 步清单」

- 现状：桌面空态只有一行居中文字 `data-desktop-workspace-hint`（`desktop/+page.svelte:605-612`）；
  真正的引导在 `/welcome` 与总览清单（`lib/first-run.ts`）。
- 改动：空桌渲染清单（建存储 → 建共享 → 装应用），每步状态**派生自 `first-run.ts` 同一份数据**
  （不新增存储、不新增 RPC），每步链到真实路由。
- 判据：`[data-desktop-guide-step]` 数量 === `first-run` 步骤数；每步有
  `data-state=done|todo|unknown` 与一个 `href`；真机建一个文件系统后重载，第一步
  `data-state` 从 `todo` 变 `done`（**唯一允许的「功能」是既有数据的呈现**）。

### V5 Dock 折叠状态与高度稳定性（含记住折叠）

- 现状：`moreOpen` 是组件内 `$state`（`DesktopDock.svelte:91`），刷新即丢；
  Dock 高度稳定性已有硬契约（`:53-68`）。
- 改动：`moreOpen` 进 per-user desktop prefs（`nasty:desktop_prefs:v1`，同一文档，不新增键空间）。
- 判据：展开 `更多应用` 后刷新 `/desktop`，`data-desktop-dock-more-open === "true"` 仍成立；
  0 窗 / 1 窗 / 2 窗 × 折叠 / 展开（4 种组合）下 `[data-desktop-dock]` 的
  `getBoundingClientRect().height` **完全相等**，且 `[data-desktop-windows]` 高度变化 ≤1px。

### V6 键盘：窗口循环 + Dock 快捷键 + 快捷键表补齐

- 现状：只有 `Ctrl/Cmd+K`（面板）、`Ctrl/Cmd+W`（关窗，`desktop/+page.svelte:304-324`）、`Esc`（仲裁）；
  快捷键表 `PALETTE_SHORTCUTS`（`command-palette.ts`）只有 7 条，**不含 Ctrl/Cmd+W**。
- 改动：`Alt+Tab` / `Shift+Alt+Tab` 在窗口间循环（用 store 的 `order`，不新增状态）；
  `Ctrl/Cmd+1..9` 打开 Dock 第 n 项；`Ctrl/Cmd+M` 最小化当前窗口；三条进快捷键表。
- 判据：按 `Alt+Tab` 一次后 `[data-window-active="true"]` 的 `data-window-id` 变为下一项
  （与 `data-window-z` 顺序一致）；`?` 表里出现三条新行且文案走 `i18n.t()`（i18n 棘轮仍 0）；
  `Ctrl/Cmd+1` 后 `data-window-page` 等于 Dock 第 1 项。

### V7 窗口吸附：把已实现未接线的 `snapWindow` 接到拖拽边缘

- 现状：`desktop.svelte.ts:627-636` 与 `desktop-geometry.ts:356` 有完整实现 + 单测
  （`desktop.test.ts:393-406`），但**没有任何组件调用 `snapWindow()`**（全仓 grep 只有定义与测试）。
- 改动：拖到工作区左/右 8px 内显示半屏预览，松手 `snapWindow(id, 'left'|'right')`；
  拖到顶部 `snapWindow(id, 'maximize')`。
- 判据：拖动到左边缘时 `[data-window-snap-preview="left"]` 出现（实时）；
  松手后 `data-window-bounds` 的 `x === workspace.x` 且 `w === round(workspace.w / 2)`；
  `data-window-state` 仍是 `open`（不是 `maximized`，C3 语义）。

### V8 平板/手机的手势与抽屉

- 现状：手机 = 全屏单应用 + 拇指栏 + 切换抽屉（`PhoneSwitcher`，`ui/drawer`，44px 命中）；
  平板 = 槽位平铺，不画拖拽/缩放（`WindowFrame.svelte:90-98,140-148`）。
- 改动：手机补「从屏幕左缘右滑返回」（等价于 `phoneBack()`）、「从底栏上滑打开切换抽屉」。
- 判据：375×812 上 `Input.dispatchTouchEvent` 从左缘滑到 x=200 后
  `location.pathname`/窗口栈与点「返回」一致（同一 `data-window-id` 集合）；
  上滑后 `[data-phone-switcher]` 出现；两条都 `prefers-reduced-motion` 下不依赖动画（到位即生效）。

### V9 深浅色 × 4 套壁纸的窗口可辨性（并纳入像素门禁）

- 现状：4 套壁纸（`app.css:691-760+`）+ 明暗两套 token；桌面**不在** 11 张视觉基线里。
- 改动：把 `/desktop` 空桌 + 2 窗态纳入 `smoke-visual.mjs`（暗/亮 × 2 视口，4–6 张），
  并保证 4 壁纸 × 2 主题下窗口标题栏与壁纸的可辨边界。
- 判据：(a) 8 个组合下窗口标题栏底色与壁纸基色的**非文本对比度 ≥ 3:1**（读 computed style +
  对比度公式断言，WCAG 1.4.11）；(b) `smoke-visual` 的桌面截图数 ≥ 4 且像素差 0；
  (c) axe 在 `/desktop` 上 color-contrast 规则 0 违规。

### V10 动效预算与 reduced-motion 的一致性

- 现状：全局 `@media (prefers-reduced-motion: reduce)` 把时长压到 0.01ms（`app.css:628-640`）；
  窗口 open/close 有 exit ghost（`DesktopShell.svelte:67-73`）、`desktop-chip-enter`。
- 改动：把窗口过渡时长收敛到 token（`--motion-window: 160ms`），不再各处写 `duration-*`。
- 判据：(a) `prefers-reduced-motion: reduce` 下开/关窗口过程中
  `data-window-animating` **从不为** `"true"`；(b) 默认下窗口从 open 到 `data-window-animating="false"`
  的实测时长 ≤ 200ms（`performance.now()` 两次读取，硬上限 200ms 作为预算）。

### V11 首屏 JS：让打开的窗口决定下载量（需先实测再动）

- 现状（**待实测确认**）：`appRegistry.ts:41-50` **静态 import** 全部 10 个视图，
  而 `/desktop` 是登录落地 → 落地即拉全部 10 个视图及其依赖（`FilesView` 是本仓最大页面之一）。
- 改动（若实测成立）：注册表 `component` 改为 `() => import(...)`，`WindowFrame` 用
  `{#await}` + 现有 `Skeleton`？**不行**——`<Skeleton>` 被棘轮钉在 0（`design-system.ratchet.test.ts:97`）。
  用窗口自带的 loading 文本（`i18n.t('common.loading')`），不引入新原语。
- 判据：`npm run build` 后，`/desktop` 的首屏按需 chunk 只包含**已打开窗口**的视图；
  断言 `check-bundle-budget.mjs` 的总量 ≤1820 KB 且 `/desktop` 路由 chunk 的 gzip **下降 ≥15%**
  （基线数字必须先实测记录在 PR 里，不能凭感觉）。

### V12 版本/内核与时钟的落点（补掉侧栏删除后的真实丢失面）

- 现状：时钟与版本/内核在侧栏页脚（`+layout.svelte:2270-2308`），桌面没有等价物。
- 改动：桌面状态条右端加「v0.1.4 · kernel …」chip（点击进 `/update`），时钟进点击展开的
  小 popover（`ui/popover`，不新增遮罩）；继续标 `data-visual-volatile` 供像素门禁冻结。
- 判据：`[data-desktop-version-chip]` 的文本包含 `sysInfo.bcachefs_version` 与版本号；
  点击后 `location.pathname === '/update'`；该元素带 `data-visual-volatile`，
  且 `smoke-visual` 在冻结模式下不因它变化而报差。

---

## 附录 A：读代码时发现、但不在本次范围内的存量问题（建议单独 PR）

| # | 问题 | 证据 | 为什么记在这里 |
|---|---|---|---|
| A1 | `/shares` **全仓零入站链接** | 全库 grep `href="/shares"` = 0；`routes/shares/+page.svelte` 在 `onMount` 里 `goto("/sharing#guest", replaceState)` | **不是缺陷**：它是有意保留的重定向桩，零入站链接正是设计（旧书签仍能落到 `/sharing#guest`）。不删、不合并 |
| A2 | `DesktopLauncher.svelte` 是死代码 | 全仓零引用；`desktop-entry.test.ts:459` 反而断言「不再渲染它」 | P1 顺手删 |
| A3 | launcher 里有 `/desktop` 自指行 | `desktopCatalogue()` 对 `pageIdForPath('/desktop') === null` 的行给出 `windowed:false` → 变成到 `/desktop` 的链接 | 点它会关掉 launcher 再回到原处，是可见的小 bug；P1 顺手删那一行 |
| A4 | `smoke-interactions` 的断言数三处口径不一致 | `PROJECT.md` §5 写「55 断言 / 6 流程」、§8 写「75 断言 / 8 流程」、`DESKTOP.md:260` 写「75 断言 / 8 流程」、`evidence.json` 是 `55` | 门禁数字的唯一口径是 `evidence.json`，另外两处会在 P1 顺手改对 |
| A5 | 桌面窗口宿主是**静态** import 全部视图 | `appRegistry.ts:41-50` | 见 V11，需要先实测 |
| A6 | `snapWindow()` 有实现、有单测、**零调用** | `desktop.svelte.ts:627`、`desktop.test.ts:393`，组件侧 0 命中 | 见 V7 |
