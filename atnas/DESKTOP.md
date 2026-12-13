# ATNAS Desktop —— 交互模型与契约

> **桌面是登录落地页**：管理角色登录后进入 `/desktop`（`DESKTOP_HOME`）；标准 `user` 角色进 `/portal`。
> **经典控制台是显式模式**：`/` 仍是原来的 dashboard，不重定向、不改写，靠账户菜单在两种模式间往返。
>
> 本文只描述**现在**：模型、必须成立的契约、三种宽度的行为、验收记录。不写轮次过程，不写路线图。
> 代码注释仍按旧编号引用本文（`§4.1`、`C5`、`R2.1-07` 等），映射见[文末附录](#附录旧编号映射)。
> §2 的任何一条被违反，实现不予合入 —— 这些约束全部来自已经发生过的真实缺陷。

---

## 1. 模型

### 1.1 谁决定落地

落地决策收敛在一个纯函数里（`webui/src/lib/desktop-entry.ts`）：`landingDestination()` 决定去哪，`landingDecision()` 决定这次登录的标记能否被消费，`shellDestination()` 再把 `access.ts` 的角色约束组合进来，保证"哪一页赢"是单点答案。

| 情形 | 结果 | 依据 |
|---|---|---|
| 登录（凭证仪式成功），角色可进桌面 | `/desktop` | `landingDestination()`（`desktop-entry.ts:147-181`） |
| 登录，标准 `user` 角色 | `/portal` | 同上；`canEnterDesktop()` 对 `user` 为 false（`:120-125`） |
| 已有会话打开任意 URL（刷新 / 书签 / 前进后退） | 落地不改写它；角色限制仍可能把标准 `user` 送去 `/portal` | `landingDestination()` 返回 null（`:166`），随后由 `redirectForRole()` 兜底（`:205-210`） |
| URL 带深链参数（`?path=` `?file=` `?app=` `?template=`） | 原地不动 | `hasQuery`（`:176`） |
| 首跑向导 `/welcome` | 原地不动，落地在向导退出后补 | `:171`、`landingDecision()`（`:190-197`） |

"无环"不是口号，是性质测试：`desktop-entry.test.ts` 对全部路由 × 每种角色（含 `null` 与未知字符串）× 2 种原因 × 有无查询参数断言"唯一非空目的地是 home，而 home 不再映射"（`ROLES` 见 `:82`，未知角色表见 `:94`）。

模式切换是**真链接**，不是瞬时状态，所以刷新、书签、前进后退都落在被选择的模式里。入口按宽度各有一个，三个都带冻结标记：

- 账户菜单：两个 `<a>`，`data-shell-mode="classic"` / `"desktop"`（`+layout.svelte:2626-2649`）；
- 桌面状态条：`经典管理模式` 按钮（`routes/desktop/+page.svelte:545-548`，`data-desktop-classic-mode`），≥640px 才画；
- 手机：状态条不画，入口在应用切换抽屉的页脚（`PhoneSwitcher.svelte:152`），带**同一个** `data-desktop-classic-mode` —— 否则 640px 以下"离开桌面的入口"只剩一个门禁读不到的属性（`data-phone-switcher-classic`）。

**当前模式**由壳的根节点发布：`div[data-shell-mode="desktop"|"classic"]`（`+layout.svelte:2100`）。一个属性名两种含义，所以门禁选择器一律带元素类型：`div[data-shell-mode]` 回答"这个文档在哪个模式"，`a[data-shell-mode="<m>"]` 回答"切到 `<m>` 的链接在哪"。在此之前 `data-shell-mode` 只存在于那两个菜单链接上：门禁无法区分"桌面没有侧栏"与"侧栏只是被藏了"，而实现当时恰好是后者的一半 —— 抽屉的触发按钮和遮罩在桌面上照旧渲染（§1.4）。

`canEnterDesktop()` 就是 `canOpenPage(role, 'dashboard')` —— 没有第二张角色表；`user` 角色看不到切换入口，因为桌面不为它开任何窗。桌面不渲染的只有经典侧栏本身，账户菜单/顶栏/电源与任务中心在两个模式下都在：那是登出与关机的唯一路径（R2-08 依赖这条）。

### 1.2 桌面由哪些面组成

| 面 | 实现 | 内容与来源 |
|---|---|---|
| 桌面根 / 壁纸 | `components/desktop/DesktopShell.svelte` | `[data-desktop-root]`，壁纸是 `data-desktop-wallpaper` 选中的四套 CSS 定义，全部由语义 token 生成（`app.css`：`--wallpaper-*`），不引入二进制素材 |
| 图标区 | `DesktopItems` + `components/desktop/DesktopWorkspace.svelte` | 每个**可开窗**应用一个图标；列 5 个、向右生长（`grid-rows-5 grid-flow-col`）；顺序是操作者的 `dockOrder`，拖 A 到 B 即重排 |
| 快捷方式 / 文件夹 | `DesktopFolderPanel`、`DesktopShell`、`preferences.svelte.ts` | 钉在桌面上的条目与文件夹，同一个落点既接受"钉到桌面"也接受"重排"（payload 相同，落点决定语义） |
| 桌面菜单 | `DesktopShell.svelte:138-252` | **一个** target-aware context menu：应用 / 快捷方式 / 文件夹 / 空白桌面四种目标共用一套条目 |
| 应用清单（launcher） | `components/desktop/DesktopAppList.svelte`，数据来自 `desktop-entry.ts:212-351` | **完整目录** = `resolveNavigation()` ∩ 可开窗判定，按导航自身的分组呈现；可开窗的行开窗口，其余是到经典路由的 `<a>`。桌面不是产品的精选子集 |
| Dock | `components/desktop/DesktopDock.svelte` | 收藏栏 + **折叠的其余应用**（`更多应用（n）`，`data-desktop-dock-more`）+ 运行中实例。规则见 `:12-34`：网格是工作区，Dock 是常驻轨道，两者都不是第二份可见性 |
| 状态条 | `components/desktop/DesktopWorkspace.svelte` | 系统状态 → `/operations`、问题计数 → `/alerts`、提醒指示器、`经典管理模式`；数据走 `SHELL_STATUS_CONTEXT`，不另起一个轮询 |
| 底栏（任务栏） | `components/desktop/DesktopTaskbar.svelte`，组合 Dock | **一条**底栏：应用清单开关 + Dock + 关闭全部。不要再拆成两条：那会把窗口列表画两遍，并留下一条读起来是空的栏 |
| 窗口层 | `WindowFrame.svelte` + `desktop.svelte.ts` | `[data-desktop-windows]`，每个 open 实例一帧；最小化的窗口**不在 DOM 里** |
| 覆盖层 | `ui/dialog` / `ui/drawer` / `ui/popover` / `ui/context-menu`、命令面板、toast | 全部按 `--z-*` 排序（§2.3）；窗口内的模态参与根 stacking context，不会被 Dock 或后来的窗口盖住 |
| 提醒 | `components/desktop/DesktopNoticeCenter.svelte` | 状态条上**一个** `⚠ n 条提醒` 指示器；点开是带 action 与单独忽略的面板。手机上没有状态条，指示器在 Home 上 |
| 手机 | `PhoneDockBar.svelte`、`PhoneSwitcher.svelte` | 拇指栏 + 应用切换抽屉（`ui/drawer`） |

提醒的**唯一清单**是 `$lib/shell-notices.ts`：`install / update / ssh-password-auth / recovery-backup / boot-errors` 五种（`:22-27`），顺序、语气、可忽略性都在数据里（`:74-127`）；`update` 不可忽略，因为不刷新就真的还在服务旧构建。经典壳把同一份清单渲染成行内行，两者用 `data-shell-notice="<id>"` 对齐，漂移由单测挡。

### 1.3 应用与实例

可开窗的应用是一个**白名单**（`appRegistry.ts:116-199`）：

| pageId | 实例策略 | 说明 |
|---|---|---|
| `dashboard` `filesystems` `alerts` `apps` `backups` `logs` `photos` `downloads` `vms` | `single` | 再次打开 = 聚焦已有窗口 |
| `files` | `multi` | 每个窗口有自己的 `initial.path`，两个目录并排是功能本身 |

`vms` 受 KVM 能力门约束（`PAGE_POLICY`），没有 `/dev/kvm` 就打不开 —— 窗口宿主重查的是同一个 `canOpenPage`。

启动只有一个入口：`isDesktopPageId()` + `canOpenDesktopPage()` + `desktop.openWindow()`（`DesktopShell.svelte:131-136`、`routes/desktop/+page.svelte:231-237`）。没有"由组件路径推导页面"或"由 URL 构造窗口"的路径。Dock 与图标区从 `deriveDockItems()`（`appRegistry.ts:300-308`）派生，应用清单从 `desktopCatalogue()`（`desktop-entry.ts:212-351`）派生 —— 两者都是 `resolveNavigation()` ∩ `canOpenPage()`，不允许出现第二份图标/可见性清单。

窗口标题默认取导航的 `nav.*`；`files` 多实例以目录消歧（`windowTitle()`，`appRegistry.ts:245-254`），否则任务栏里三个"文件"无法区分。

窗口操作是 `open / close / focus / minimize / restore / maximize / restoreSize / move / resize / snap`（`desktop.svelte.ts:506-638`）。其中 `zIndexOf / clampBounds / raise / remove` 是**纯函数**并单独测试 —— 指针只能在浏览器里证明，栈序与几何不需要。`focus` = 置顶 + 取消最小化；`minimize` 只改状态（页面卸载由宿主完成）；`maximize` 只改状态、保留还原矩形；`snap` 把窗口放到左半/右半/整屏，半屏仍是 `state: 'open'` 的矩形。

### 1.4 桌面模式与经典模式差在哪

> **2026-12-13 起（P1 已合并）**：**经典壳已被删除**。侧栏、它的手机抽屉、账户菜单里的两个
> 模式链接、桌面状态条上的 `经典管理模式`、手机切换抽屉里的同名入口都移除了
> （`docs/desktop-consolidation-plan.md` §Q4-P1）。本节下面的对照表记录的是**删除前**的差异，
> 留作历史；当前状态见 §1.4.1。

两者渲染**同一批页面组件**，桌面把路由组件直接装进窗口，从不用 iframe（`appRegistry.ts:86-87`）。差异只有外壳，方向是"经典的东西留在经典里"：

- 桌面模式不渲染侧栏，**也不渲染它的手机抽屉**：抽屉的触发按钮与遮罩都在 `{#if !desktopMode}` 里（`+layout.svelte:2106,2301`），进入桌面模式时已打开的抽屉会被关掉（`:221-228`）。在此之前这两处没有门控，于是 `/desktop` 在 <768px 渲染了一个"能按但打不开任何侧栏"的按钮，按下去只在桌面上盖一层遮罩；
- 桌面不渲染经典侧栏独有的功能，也不复制它们：导航搜索、常用/全部切换、logo 折叠、状态带折叠详情、时钟与版本页脚都只在经典模式（§1.2 的侧栏表）。桌面**只**保留状态入口 —— 系统状态 → `/operations`、问题计数 → `/alerts`、提醒指示器、`经典管理模式`；导航本身由应用清单（launcher）承担，内容来自同一次 `resolveNavigation()`；
- 经典壳把提醒渲染成行内行（`:2746`）；桌面渲染成一个指示器，且**不**把提醒卡片浮在工作区上，因为安全/数据安全提醒既不能盖住壁纸也不能被藏掉（`DesktopNoticeCenter.svelte:21-51`）；
- 手机上的桌面临时没有状态条，于是它的独有动作移进切换抽屉（§3.4）；手机上的经典壳仍有自己的抽屉（触发按钮在，`md:hidden`）；
- 内容区：桌面不加内边距、不裁剪（`:2735`）；
- `/desktop` 自己带 `sr-only` 的 `<h1>`（桌面没有可见标题的位置，但每个路由页必须有标题：`routes/desktop/+page.svelte:374-379`）。

#### 1.4.1 当前状态：只有一个壳

- **没有导航栏**，任何宽度都没有。`+layout.svelte` 里不存在 `<aside>`，抽屉的状态与折叠偏好
  （`mobileSidebarOpen` / `sidebarCollapsed` / `SIDEBAR_KEY`）也一起删了。
- **回桌面只有一个入口**：顶栏最左侧的图标钮 `[data-desktop-home-link]`（40px，`aria-label`
  走 i18n）。它替代了删掉的抽屉触发钮——桌面是枢纽，所以每个页面都要有一个控件能回去。
- **经典路由仍然可用**：`/filesystems` 这类深链还有效（URL 是刷新/书签/后退/载体的原因，
  `smoke-e2e` 的 29 条路由也靠它），但没有导航栏：只有顶栏 + 内容 + 回桌面钮。
- `data-shell-mode` 保留但恒为 `desktop`（P3 移除）；`a[data-shell-mode]` 已不存在。
- **尚未做**（P1b）：把这些路由渲染成桌面里的 `RouteHost` 全屏页。它们现在是"内容页"，
  不是"桌面里的一页"。

两个模式的显式标记见 §1.1 与 §3.5：`div[data-shell-mode]` 是当前模式，`a[data-shell-mode="<m>"]` 是切换链接。

---

## 2. 契约

### 2.1 每扇窗自带授权门

**为什么必须自带**：壳里唯一的页面挂载门是 `+layout.svelte` 的 `pageDenial`，它只覆盖 `{@render children()}`；窗口宿主在那个分支之外，永远不会经过它。窗口化后，只读角色能打开只有管理员能看的界面。

**契约**（`appRegistry.ts:1-38`、`:265-275`）：

1. 开窗时用 `canOpenPage(role, pageId, { kvm })` 判定，**role 未知/空 = 拒绝**（`canOpenDesktopPage()` 的返回值对 `null`、`undefined`、`''`、`user` 都是 false）；
2. `pageId` 只能来自注册表白名单，**不能**由组件路径或 URL 推导；
3. `appId → pageId` 是单向映射，反过来不成立；
4. 恢复持久化窗口时**逐条重查**同一道门（`desktop.svelte.ts:686-694`、`parsePersistedWindows()` `:316-372`），角色变化后下一次加载会把被撤权的窗口丢掉。

浏览器门禁 A18 从每一个入口（Dock、图标、launcher、深链）尝试用 readonly 打开 admin 页，全部被拒。

### 2.2 窗口随会话销毁

**为什么必须**：窗口不在 `{@render children()}` 里，不会因为 `connected=false` / `authInfo=null` 被卸载。登出或 401 后，管理员界面与缓存数据会留在屏幕上。

**契约**：

1. `desktop.svelte.ts:700` 注册 `registerSessionReset(() => clearWindows(true))` —— 清空列表、删除持久化键，并**关闭持久化**直到下一次 hydrate，防止登出后一次写入把管理员窗口集复活（`:432-436`）；
2. 每个窗口带打开时的 `getSessionGeneration()`，从不写盘，加载时用当前值覆盖（C1 不变量 4）；`windowIsActive()` 对上一代会话的窗口返回 false（`:249-256`）；
3. 401 后重新认证不能复活陈旧窗口：页面加载发现没有活会话时必须 `resetClient()`（R2.1 修掉的真实缺口）。

门禁 A17：登出后没有窗口、持久化键不存在。

### 2.3 层级：一套 token，一个模块

```
base 0 · window 10 · dock 30 · popover 45 · overlay 50 · palette 60 · toast 1000
```

值在 `app.css:131-137`，类名只允许从 `$lib/z.ts` 取（`Z.window` / `Z.dock` / …）。两条**故意**的取值：

- **dock(30) 高于 window(10)**。早期文字曾把链路写成 `dock < window`，与实现相反 —— `app.css:118-121` 至今引用着那个旧说法。方向以"dock 必须在窗口之上"为准：被窗口盖住的 dock 点不到。
- **popover 45** 是唯一的新取值：它必须高于页面自己的 popover 层（40）、低于模态层（50），这样迁移 token 不会改变任何既有层序。

窗口 frame **故意不带 z-index**（`WindowFrame.svelte:62-73`）：在定位元素上写 z-index 会创建 stacking context，窗口内渲染的模态会被垫到 `--z-window`，于是后面的窗口和 dock 都能盖住它 —— 这是 R2 评审的真实缺陷 4.4。窗口之间靠 DOM 顺序（即 store 的 `order`）决定前后，不靠数字。

门禁（`design-system.ratchet.test.ts`）：裸 `z-<数字>` **33 处 / 上限 43**，只减不增；`routes/+layout.svelte`、`CommandPalette`、`TaskCenter` 额外被钉住"必须用 `Z.`"。`fixed inset-0` 手写遮罩 **17 / 上限 18**，同样只减不增（白名单只有 terminal 的全屏模式）。

### 2.4 Escape 只有一个仲裁者

**为什么**：旧壳有多个并列的 document keydown 监听，靠 `if (paletteOpen) return;` 成对写例外。`stopPropagation` 拦不住同一节点上的兄弟监听，例外表会平方增长，过期的布尔量就是"焦点陷阱失效/ Esc 失灵"。

**契约**（`$lib/dismiss-stack.ts:1-51`）：打开的表面 `pushSurface(id)`，**唯一**的 document 监听把 Esc 派给栈顶；`popSurface(id)` 从任意位置删除且不改变其余相对顺序；重复注册不提升位置；`dispatchEscape()` 本身不改栈。按下 Esc 只关闭**最顶层**的 palette/drawer/popover/menu。

**窗口不在 dismiss stack 上**：Esc 不关窗口，这是设计决定，不是缺陷。窗口因此是 `role="region"` 而不是 `role="dialog"`，也不宣称 `aria-modal` —— 多窗口下不能让辅助技术把其它可见窗口当成不可交互（`WindowFrame.svelte:41-46`）。键盘关闭窗口是 `Ctrl/Cmd+W`（`routes/desktop/+page.svelte:304-324`）。

门禁 A12 断言"一次 Escape 只关模态、窗口仍在"，A13 断言关掉模态后焦点回到打开它的控件。

### 2.5 几何：整窗包含在工作区里

**为什么**：工作区是 `[data-desktop-windows]` 这一 flex 子项，dock 是它下面的兄弟行（dock 在 `--z-dock`，命中测试优先）。窗口底边一旦落进 dock 条，`se` 缩放把手就点不到 —— 这是 R2.1 修掉的真实缺陷。只保住 32px 标题栏**不够**，那允许窗体贴到 dock 底下。

**契约**（`desktop-geometry.ts:17-40`、`:224-270`）：

- 工作区 = 实测的窗口层矩形，**不含 dock**；尺寸变化重算并重新夹取所有窗口（`desktop.svelte.ts:482-494`）；
- 最小尺寸 `320 × 200`，尺寸不超过工作区；
- 垂直方向：整窗在工作区内 —— `y ≥ workspace.top` 且 `y + h ≤ workspace.top + height`；
- 水平方向：标题栏至少 96px 留在工作区内，拖到左右边缘外仍能抓回来；
- 新窗口在底边留 `WINDOW_BOTTOM_ROOM`（两条标题栏高），所以不会一出生就贴着底；
- 新窗口按 26px 级联（8 步回绕），永远经 `clampBounds`，小工作区得到小窗口而不是窗外窗口；
- 拖动/缩放用**累计** delta 重算，`pointermove` 最多每帧一次 `requestAnimationFrame`，`pointerup` 才写持久化（`WindowFrame.svelte:19-39`）。

手机/平板的矩形是**投影**（`phoneBounds` / `tiledBounds`），不写回 `bounds`：拉宽浏览器就回到桌面原来的浮动矩形。

### 2.6 持久化：只存白名单字段，失败就丢

键 `nasty:desktop_windows:v2`（有 owner 时 `:v2:<owner>`，`desktop.svelte.ts:140-152`）。只写 `{windowId, appId, pageId, initial, bounds, state, order}`（`:277-293`）；`sessionGeneration` 与视图给的 `title` 从不写盘；`initial` 在写入与读出时都过 `sanitizeInitial()` 白名单。

加载时逐条校验（`:316-372`）：appId 在注册表 → `pageId` 与注册表一致 → 当前角色的 `canOpenPage` 允许 → `windowId` 是 `dw:<appId>:<seq>` 且未被其它条目占用 → 边界是四个有限数且不小于最小值 → `state` 是三种之一。**任一条不通过就整条丢弃，不做降级猜测**；`order` 去重后重排成 `0..n-1`。装载顺序是"先测量工作区，再 hydrate（逐条校验并夹取）"（`routes/desktop/+page.svelte:342-356`），所以恢复的窗口在首帧就已经在真实工作区内。

`hydrate()` 只生效一次：同一标签页里回到 `/desktop` 保留当前窗口，不重新读盘。

### 2.7 视图只通过 host 上下文说话

`WindowFrame` 是唯一提供 `AppHostContext` 的地方（`WindowFrame.svelte:14,48-51`）：`windowId`（null = 路由模式）、`initial`、`active`、`minimized`、`openWindow/closeWindow/setTitle/refresh`。视图拿不到 context 就进入路由模式，`initial` 来自 `page.url.searchParams`、`active` 恒为 true —— 这是"直接访问 `/files` 与窗口打开 `/files` 行为一致"的唯一做法，也避免复制业务逻辑。

**窗口模式下禁止视图读 `window.location.search`**：两个 `/files` 窗口会读到同一个 query，地址栏不是 `/files` 时还会读到过期参数并覆盖用户当前目录。深链只按"启动种子"读一次（`routes/desktop/+page.svelte:326-334`），`?app=<id>` 只认注册表 id，`multi` 应用每次开新实例，被角色拒绝的 id 静默忽略（Dock 与 launcher 才是可发现入口）。

### 2.8 轮询与生命周期

- 视图从 `ctx` 读 `active` / `minimized`，只有 `active && !document.hidden` 才跑高频轮询；
- **最小化 = 卸载**，不是 CSS 隐藏：宿主的 `onDestroy` 清掉定时器/订阅/socket（`routes/desktop/+page.svelte:630-634`；`desktop.svelte.ts:38-43`）；
- 引擎侧任务（备份/恢复/下载）不是轮询，由任务中心订阅，失焦不得中止；
- 关闭窗口清理定时器、订阅与 WS 引用；登出 / 401 / 角色变化走 §2.2；
- 手机上只有一个应用在屏幕上，其余全部卸载，所以只有一个轮询器、一条 socket —— 和"最小化=挂起"是同一条规则。

---

## 3. 每宽度行为

### 3.1 断点契约

`desktop-layout.svelte.ts` 是**唯一**把宽度解析成模式的地方：

| 宽度 | 模式 | 依据 |
|---|---|---|
| `< 640` | `phone` | `LAYOUT_BREAKPOINTS.phoneMax = 640`（`desktop-layout.svelte.ts:86-93`）；非有限输入按 phone 处理（fail small，`:108-113`） |
| `640 ≤ w ≤ 1024` | `tablet` | `tabletMax = 1024`，边界值归 tablet |
| `> 1024` | `desktop` | 1440 是参考宽度 |

规则表 `layoutRules(mode)`（`:161-207`）声明每个模式允许什么：`windows / singleApp / dragWindows / resizeWindows / bottomNav / appSwitcher / dock / taskbar / longPress / hover / minTarget / navLimit`。组件**只许问**，不许各自读 `window.innerWidth`；`layout` 是唯一的响应式读取，`startLayoutTracking()` 由壳调用并引用计数（`:336-398`）。

测量前假定 1440（`ASSUMED_DESKTOP_WIDTH`）：先假定手机再重渲染是"错误产品的闪帧"，先假定桌面只是过宽一帧的 chrome，没有可操作后果。

### 3.2 桌面 `> 1024`

| 能力 | 行为 |
|---|---|
| 窗口呈现 | `floating`：自由矩形，拖动标题栏移动，八个把手缩放，双击标题栏最大化/还原 |
| 捕捉 | `snapWindow`：左右各半屏或铺满工作区；半屏仍是 `state: 'open'` 的矩形，不是最大化 |
| 命中尺寸 | `minTarget: 32`（桌面模式的最小命中边；平板与手机是 44） |
| 悬停 | `hover: true`，悬停显示的 affordance 在这个模式是合法的 |
| 外壳 | Dock + 任务栏 + 状态条 |
| 右键 | 桌面/菜单用真右键；长按不影响桌面 |

### 3.3 平板 `640–1024`

保留整个桌面，只把自由几何换成**槽位**：

| 打开窗口数 | 布局 | 依据 |
|---|---|---|
| 1 | 铺满工作区 | `tiledSlots()`（`desktop-layout.svelte.ts:252-300`） |
| 2 | 分屏：两列全高 | 同上 |
| 3 | 上两列 + 下一个通栏行 | 同上 |
| 4 | 2×2 | 同上 |
| `> 4` | 两列 + 等分若干行 | 同上 |

- 不画拖拽、不画缩放手柄、不响应双击最大化 —— 指尖无法瞄准自由几何（`WindowFrame.svelte:90-98,140-148`，`data-window-presentation="tiled"`）；
- 命中尺寸 44px，长按开上下文菜单，无 hover 依赖；
- Dock 与任务栏照旧；计数只数**画出来**的窗口（最小化的不占槽，`routes/desktop/+page.svelte:182-188`）；
- 槽位经 `clampBounds` 兜底（`:200-202`），所以再小的工作区也不会给出界外矩形。

### 3.4 手机 `< 640`

不是缩小的桌面，是**全屏应用模型**：

- 窗口层只画一个应用 —— 窗口栈顶、未挂起的那一个（`topVisible()`，`desktop-layout.svelte.ts:325-330`；`routes/desktop/+page.svelte:177-180`）。打开另一个应用 = 压栈；返回 = 关闭当前（`:287-291`），露出上一个或 Home；
- 其余窗口**卸载**，所以手机上只有一个轮询器/一条 socket；
- Dock 变拇指栏（`PhoneDockBar`），只放 `navLimit: 3` 个主要目的地，其余在应用清单里；运行中实例进应用切换抽屉（`PhoneSwitcher`，`ui/drawer` 底部 sheet）；
- 长按开上下文菜单（`rules.longPress`），44px 命中；
- 不渲染桌面状态条：在 375×812 的屏幕上省下一行；它独有的动作不消失 —— `经典管理模式` 与"关闭全部"移进切换抽屉，提醒指示器留在 Home（`:391-397`）；
- 应用 chrome 只有返回与关闭（`appMode`，`WindowFrame.svelte:99-100`）；
- 窗口矩形恒等于工作区上方（`phoneBounds()`），没有任何可记忆的自由几何。

### 3.5 门禁读取的标记

行为不是靠文案验证的，靠属性：`data-layout-mode`、`data-window-id` / `data-window-app` / `data-window-state` / `data-window-active` / `data-window-z` / `data-window-bounds` / `data-window-presentation`、`data-desktop-dock{,-favourites,-more,-more-open,-running}`、`data-phone-stage` / `data-phone-home`、`data-desktop-classic-mode`、`data-shell-mode`。

模式相关的三条，读法固定：

| 标记 | 位置 | 含义 |
|---|---|---|
| `div[data-shell-mode]` | 管理壳根节点（`+layout.svelte:2100`） | **当前模式**：`desktop` / `classic` |
| `a[data-shell-mode="<mode>"]` | 账户菜单（`+layout.svelte:2630,2642`） | 切到 `<mode>` 的**真链接** |
| `data-desktop-classic-mode` | 桌面状态条按钮、手机切换抽屉页脚 | 离开桌面的入口；≥640px 一个，<640px 一个 |

同名前缀的其它冻结属性：`data-desktop-classic-route`（应用清单里"到经典路由的 `<a>`"行，`DesktopAppList.svelte:88`）、`data-desktop-topbar` / `data-desktop-status` / `data-desktop-problems`（状态条）、`data-phone-switcher-*`（切换抽屉）。门禁选择器必须带元素类型：`div[data-shell-mode]` 与 `a[data-shell-mode]` 是两个问题。

---

## 4. 验收记录

### 4.1 三道门禁

| 门禁 | 规模 | 覆盖 |
|---|---|---|
| `atnas/scripts/smoke-e2e.mjs` | 86 断言 / 29 路由 | 经典壳语义（侧栏、375px、1440px）、命令面板导航。桌面化没有改 e2e 与 interactions 这两个脚本，它们仍是侧栏语义的守卫 |
| `atnas/scripts/smoke-interactions.mjs` | 75 断言 / 8 流程 | 控件真的驱动引擎 |
| `atnas/scripts/smoke-desktop.mjs` | **358 断言 / 36 流程** | 桌面模型、窗口管理、会话、权限、视口、**两模式之间的切换与往返**、卸载的两个答案；A1–A31 全覆盖 |

`smoke-desktop.mjs` 的断言映射表（A1–A31），流程由 `await runFlow(` 发起 —— 脚本里恰好 36 处，**流程数**可静态复核。最近一次整套运行（2026-12-13，设备世代 `7lxmm1xj`，新前端 + 真引擎）：**358 断言、36 流程、0 失败、0 跳过、0 未实现**；A21 手机模型 34 条、A22 平板分屏 9 条、A23–A30 模式与入口 89 条、**A31 卸载的两个答案 11 条**。断言数会随流程内容增长，所以它记录的是**那次运行**，不是常量。

跑法（那次运行的实际形态）：`webui` 按本分支构建成静态站（`npm run build`），由一个本地静态 + 反向代理（静态站 + `/api` `/ws` 转发到设备 `https://192.168.118.128`，自签证书接受）在 `127.0.0.1:4321` 上服务，然后

```bash
node atnas/scripts/smoke-desktop.mjs --base http://127.0.0.1:4321 --password <pw>
```

这样设备上的引擎状态是真的（会话、权限、RPC、文件系统），被验证的前端是**当前分支的构建**，不必先把新 WebUI 部署到设备。R2.1 那一轮用的是同一形态（端口 4319）。设备上现装的 bundle 是旧的，所以"新前端 + 真引擎"必须这样说清楚：**前端来自构建，行为由引擎裁决**。

A1–A31 证明的性质：

| 断言 | 证明 |
|---|---|
| A1 | 1440px：桌面在壳内、图标 + dock + 任务栏，页面级无横向滚动 |
| A2 | 三个应用同时打开，各自渲染自己的内容 |
| A3–A6 | 真实指针：标题栏拖动位移 = delta；角把手缩放两维都变；双击最大化 = 工作区且可还原；最小化从 DOM 消失、任务栏说 `minimized` 并能恢复几何 |
| A7–A11 | 两个 files 窗口各自目录；新建文件夹模态；属性抽屉；应用安装向导评审显示端口与数据位置；应用详情抽屉 |
| A12–A14 | 一次 Escape 只关模态（窗口仍在）；关模态后焦点回到触发控件；有改动的对话框 Escape 先确认 |
| A15–A16 | 最小化后轮询停止（网络观测）；可见但未聚焦的窗口轮询降频或不跑 |
| A17–A18 | 登出清空窗口与持久化键；readonly 从任一入口都打不开 admin 页 |
| A19–A22 | 375 / 820 / 1440 布局；手机单应用栈 + 返回 + 拇指栏 + 切换器 + 触摸菜单；平板分屏、无自由缩放、44px 命中 |
| A23 | 账户菜单两个方向都切；两个模式各自只渲染自己的外壳（经典有侧栏，桌面既无侧栏也**无**抽屉触发），切换是一次历史记录 |
| A24 | 状态条按钮是第二条入口；切换往返**不丢工作区**（同一个窗口 id 回来）；820px 也有这个入口 |
| A25 | 刷新保住已选模式：`/` 刷新仍是经典、`/desktop` 刷新仍是桌面，都不弹回另一个，也不重新要登录 |
| A26 | 浏览器后退/前进按历史栈走两个模式，且不需要重新登录 |
| A27 | `?path=` 停在 `/files`（经典）、`?app=` 在 `/desktop` 开窗并带上同一目录、`?file=` 作为种子读一次且指向不存在的条目时不清空列表 |
| A28 | 应用清单里 settings / users / storage 都是真链接；点到 registry 不能承载的页 → 经典壳（不是半个窗口）；readonly 两个模式下都没有管理页入口，`/logs` 仍被拒 |
| A29 | 服务端撤销会话 → 登录页、无窗口、无持久化键；再用表单登录一次**落在 `/desktop`**，旧窗口不复活 |
| A30 | 375px：桌面无侧栏、无抽屉触发、无横向溢出；离开桌面的入口在切换抽屉里（同一标记），经典手机壳的抽屉仍能打开 |
| A31 | 卸载先问"保留还是删除数据"（两个答案都在同一个确认框里，带标签），选删除**再问一次**且文案明确不可恢复；Escape 取消后应用仍在 `apps.list` 里 —— 对话框不会顺手删数据 |

### 4.2 单元门禁（Node，无 DOM）

| 文件 | 钉住什么 |
|---|---|
| `desktop-geometry.test.ts` | `clampBounds` 真值表（底边包含、96px 标题栏、最小尺寸、工作区收缩重夹）、`resizeWithin` 八个把手、`snap`、级联与 `WINDOW_BOTTOM_ROOM` |
| `desktop.test.ts` | 描述符不变量、永不复用的 `dw:<appId>:<seq>`、密集 `order`、实例策略、持久化白名单与丢弃语义、会话代际 |
| `desktop-layout.test.ts` | **33 个 `it` 用例**（纯函数）：断点边界、三个模式的规则表、平铺槽位、手机单应用、引用计数监听 |
| `appRegistry.test.ts` | 白名单与 `pageId` 一致、未知角色真值表、`deriveDockItems` = 导航 ∩ 可开窗、`windowTitle` 消歧 |
| `dismiss-stack.test.ts` | 优先级表、乱序 pop、重复注册不提升、空 id 抛错 |
| `desktop-entry.test.ts` | 落地函数与环路自由性质（全路由 × 角色 × 原因 × 查询参数）；壳的接线守卫：**模式标记**、桌面模式下抽屉与遮罩被门控、经典入口在每个宽度都存在 |
| `shell-notices.test.ts` | 提醒清单与顺序、`update` 不可忽略、语气聚合 |

**vitest 是 Node 环境、没有 DOM**：任何"拖动/缩放/焦点/层级/命中"的结论必须来自浏览器门禁。用 vitest 报"拖动已测"会被打回。

### 4.3 棘轮（只减不增，当前 / 上限）

| 指标 | 当前 / 上限 | 说明 |
|---|---|---|
| 原生 `<button>` | **212 / 231** | 新代码用 `<Button>` |
| 原生 `<input>` | **224 / 226** | 新代码用 `<Input>` |
| 硬编码调色板类 | **893 / 983** | 缺的是状态色以外的迁移 |
| `<12px` 任意字号 | **274 / 301** | 设计系统下限是 12px（`app.css:25`） |
| 裸 `z-<数字>` | **33 / 43** | 新层必须进 `app.css` + `Z.` |
| 手写 `fixed inset-0` | **17 / 18** | 新表面用 `ui/drawer` / `ui/popover` / `ui/context-menu` |
| 零引用的原语 | 5 个（Select/Table/Tooltip/Separator/Skeleton） | 棘轮钉在 0，只允许"真的采用"时改 |
| i18n 硬编码句子 | **0 / 0** | walker 覆盖 192 个 `.svelte`（下限断言 185）与 140 个模块；含 `ui/` 原语与 `toast/confirm` 参数 |

设计系统的取值只有一套：圆角 8/12/10/999、间距 2/4/8/12/16/24/32、字号 20/15/14/12（不低于 12）、控件 32px / 表行 40px / 卡片内边距 16px，状态色每套主题一组三件（`-surface` / `-border` / `-foreground`）（`app.css:16-47,171-182`）。页面组合 `.surface` / `.data-table` / `.empty` / `.notice`，不自己写第二种卡片。

### 4.4 不宣称

真机/虚拟机启动、安装器实际执行、物理硬件认证、aarch64 真机启动，均不在本记录内 —— 它们由部署与硬件验收文档负责，桌面文档不为它们背书。

### 4.5 A1.1 收尾：缺口清单与关闭方式

"桌面化收尾"这一行的实际内容不是"再加一个按钮"，而是**桌面与经典两种模式的边界**。逐条对照任务书得到下表：缺口列是动手前实测的状态（浏览器 + 源码双读），关闭列是现在的事实，证明列是门禁里的断言。

| # | 缺口（A1.1 之前实测） | 关闭方式 | 证明 |
|---|---|---|---|
| G1 | `/desktop` 没有侧栏，但**仍渲染唯一能打开侧栏的触发按钮**（`aria-controls="app-sidebar"`）；<768px 按下去只在桌面上盖一层 `fixed inset-0` 遮罩，什么都打不开。375px 实测：按钮 32×32 在 `(16,12)` | 触发按钮与遮罩都进 `{#if !desktopMode}`；进入桌面模式时把已开的抽屉关掉 | A23 "renders no classic sidebar TRIGGER"、A30 三条（无侧栏、无触发、375 无横向溢出） |
| G2 | `data-shell-mode` 只存在于两个菜单链接上，**壳本身没有模式标记**，门禁无法区分"桌面没画侧栏"和"侧栏被隐藏" | 根节点发布 `div[data-shell-mode="desktop"|"classic"]` | A23/A25/A26/A27/A28/A29/A30 每条都以它为前提 |
| G3 | 手机上状态条不画，`data-desktop-classic-mode` 在 <640px **不存在**：离开桌面的入口只有一个没有冻结标记的 `data-phone-switcher-classic` | 抽屉页脚的入口带同一个 `data-desktop-classic-mode` | A30 "the app switcher carries the classic-console entry" + "the entry is a real link" |
| G4 | 桌面的应用清单里 settings/storage/users 是**到经典路由的链接**，但没有任何门禁证明它们还在；也就是"桌面不是产品精选子集"只是文档里的一句话 | 不动实现，补真输入证明（点开 settings 的行 → 经典壳 + 侧栏 + 无窗口） | A28 前四条 + "opens in the classic console, not in a broken window" |
| G5 | 模式选择能否活过刷新 / 前进后退 / 深链，没有浏览器证据（只有 `desktop-entry.test.ts` 的纯函数性质测试） | 不动实现，补真输入证明（`Page.reload`、`Page` 域的历史栈、三类深链参数） | A25（刷新）、A26（前进后退）、A27（`?path=` `?app=` `?file=`） |
| G6 | 会话过期（服务端撤销）之后的行为没有证据：窗口是否清掉、重新登录落在哪个模式 | 不动实现，补真输入证明（撤销自己的会话 → 401 → 表单登录 → 落 `/desktop`） | A29 十一条 |
| G7 | 角色策略跨模式是否保持（readonly 在经典壳里会不会多出管理页）没有证据 | 不动实现，补双方对照（admin 侧栏有 `/logs`，readonly 侧没有；`/logs` 仍拒绝） | A28 后六条 |

结论：G1/G2/G3 是**代码缺陷**（桌面渲染了经典壳的残件、模式没有单点标记），已修；G4–G7 是**验收缺口**（实现正确但无证据），由 A25–A29 的新流程证明（A23/A24 另证"每个模式只渲染自己的外壳"与切换入口本身）。**没有**改动任何路由路径、RPC、权限表或窗口模型。

---

## 附录：旧编号映射

代码注释仍按旧编号引用本文（`§4.1`、`C5`、`R2.1-07` 等）。照下表读，不要按旧编号找小节：

| 旧编号 | 现在的位置 |
|---|---|
| §4.1 窗口必须自带门 | §2.1 |
| §4.2 窗口随会话销毁 | §2.2 |
| §4.3 Dock 不是第二套可见性 | §1.3（派生规则）、§1.2（Dock 职责） |
| §4.4 层级与 Esc | §2.3（层级）、§2.4（Esc） |
| §4.5 门禁的 DOM 契约 | §4.3（数字）、§3.5（标记） |
| §4.6 深链是全局输入 | §2.7 |
| §4.7 轮询不自动收敛 | §2.8 |
| §5 验收 | §4.1 |
| C1 WindowDescriptor | §2.6（字段与不变量）、§1.3（实例） |
| C2 实例策略 | §1.3 |
| C3 窗口操作 | §1.3（操作表） |
| C4 AppHostContext | §2.7 |
| C5 几何约束 | §2.5 |
| C6 持久化 | §2.6 |
| C7 Esc 与键盘 | §2.4 |
| C8 轮询与生命周期 | §2.8 |
| C9 R2 完成判据 | §4.1 |
| R2.1-07 断点/手机/平板 | §3 |
| R2.1-08 i18n 覆盖面 | §4.3 末行 |
