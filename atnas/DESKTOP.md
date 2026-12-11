# ATNAS Desktop —— 交互范式（A1.0）

> **这不是 UI 美化，而是产品形态改变**：从"Web 管理控制台"变成"家庭 NAS 桌面"。
> 用户打开浏览器，看到的是桌面、图标、窗口、Dock，而不是侧边栏菜单和表单页。
>
> 本文是**约束文档**，不是愿望清单。每一项都有"为什么"和"怎么验收"。
> 技术评审的不通过项已写成硬约束（§4），违反它们的实现不予合入。

---

## 1. 原则

1. **桌面是默认首页**，不是管理菜单。
2. **应用以图标启动、以窗口运行**；常见操作在当前窗口里用 Modal / Drawer / Popover 完成。
3. **不牺牲**已有功能、权限、安全边界、无障碍。
4. **不重写 Rust 引擎 / RPC / 权限 / 存储**。桌面化只换外层交互框架。
5. **不用 iframe 作为长期窗口化方案。**
6. **不复制竞品品牌、图标或专有资源。**

## 2. 分层

```
Desktop Shell        桌面 · Dock · 任务栏 · 通知中心 · 全局搜索
─────────────────────────────────────────────────────────
统一交互层            Window Manager · Modal Host · Drawer · Context Menu · Dismiss Stack
─────────────────────────────────────────────────────────
业务视图             文件 · 照片 · 应用 · 存储 · 备份 · 设置   ← 复用现有页面组件
─────────────────────────────────────────────────────────
现有 Rust Engine / JSON-RPC / REST / 权限 / 存储              ← 不动
```

## 3. 分阶段（每阶段独立可回滚）

| 阶段 | 内容 | 状态 |
|---|---|---|
| **R0 地基** | z-index token 体系、Dismiss Stack、`canOpenPage()`、i18n 棘轮覆盖 `lib/components`、CDP `mouseDrag` | 本轮 |
| **R1 桌面骨架** | `/desktop` 路由（**新增，不替换**现有 shell）、Dock、Taskbar、窗口管理器（最大化路由宿主 + 焦点/层级/关闭）、Modal/Drawer 原语 + 迁移 2 处 | 本轮 |
| **R2** | 文件管理器、应用中心窗口化 | |
| **R3** | 存储、备份、任务中心窗口化 | |
| **R4** | 照片、下载、虚拟机、系统设置 | |
| **R5** | 平板/手机自适应 + 真浏览器验收 | |

**R1 用 `/desktop` 新路由而不是替换 `+layout.svelte`**：现有两道浏览器门禁（86 + 75 条断言）编码的是侧边栏语义，替换会让它们红而失去意义。默认首页的切换放到 R2 末尾，且必须伴随门禁更新。

## 4. 技术评审的硬约束（不通过项）

> 来源：Technical Review Team（架构 / 安全 / 验收三维度），逐条给出位置、触发条件、影响、最小修复。

### 4.1 授权：窗口必须自带门（**BLOCKER**）

- **现状**：唯一的页面挂载门在 `+layout.svelte` 的 `pageDenial`，键是 `pageIdForPath(page.url.pathname)`。`{:else} {@render children()}` 之外的任何窗口**不会经过这道门**。
- **影响**：`/users` `/settings` `/logs` `/terminal` `/welcome` 在页面内**没有第二道防线**（`permissions.test.ts` 明确写着"已由 shell 覆盖"）。窗口化后 readonly 用户可以打开这些界面。
- **不是提权**：引擎侧 `system.logs` 是 Admin、终端是 RootEquivalent 且拒绝会审计。但 `system.logs.units` 是 universally-allowed 而 `/logs` 页是 admin-only —— **UI 门是那道枚举的唯一控制**。
- **硬约束**：窗口宿主必须在**挂载时**用 `canOpenPage(role, pageId, caps)` 判定；`pageId` 必须是白名单，不能由组件路径推导；**role 未知 = 拒绝**（现布局在 role 为空时 fail-open）。

### 4.2 会话：窗口必须随会话销毁（**BLOCKER**）

- **现状**：`{@render children()}` 之外的窗口不会因为 `connected=false` / `authInfo=null` 被卸载。12 个模块已注册 `registerSessionReset`。
- **影响**：登出 / 401 后，管理员界面与缓存数据仍留在屏幕上。
- **硬约束**：窗口 store 注册 `registerSessionReset(closeAllWindows)`，且窗口状态按 `getSessionGeneration()` 归属。

### 4.3 Dock 不能成为第二套可见性来源（**BLOCKER**）

- **现状**：`navigation.ts` 的可见性是**从 `PAGE_POLICY` 派生**的（R11 就是为此），`/menu` 通过 `NAVIGATION_CONTEXT` 拿响应式 role。
- **硬约束**：Dock 项必须由 `resolveNavigation(ctx)` 派生，图标映射是纯函数；**不允许**新写一份图标清单。

### 4.4 层级与 Esc：必须先有仲裁者

- **现状**：无 z-index token（`app.css` 只有颜色）；`z-50/60/1000` 散落；Esc 是**多个 document 监听 + 成对硬编码例外**（`if (paletteOpen) return;`）。`stopPropagation` 拦不住同一节点上的兄弟监听器。
- **硬约束**：先落地
  1. **z 阶 token**（`--z-dock < --z-window < --z-overlay < --z-palette < --z-toast`），禁止 token 之外的裸 `z-[…]`（棘轮断言）；
  2. **Dismiss Stack**：纯模块，`push/pop/ownerOf`，**唯一**的 document 级监听把 Esc 只派给栈顶；
  3. `aria-modal="true"` 只给真正的模态；多窗口下不得让 AT 认为其它可见窗口不可交互。

### 4.5 现有门禁的 DOM 契约（会被无意打破）

| 断言 | 契约 | 约束 |
|---|---|---|
| `smoke-e2e` 375px | `main` 宽**恰好** 375 | 窗口内容渲染在 `<main>` 内；Dock **覆盖**而**不内缩**（`<md`） |
| `smoke-e2e` 1440px | `aside` 贴左、抽屉开关隐藏 | 保留 `<aside>`/`<main>` 语义 |
| `smoke-interactions` 命令面板 | Enter 后 `location.pathname` 变成目标路由 | R1 保持"先导航再开窗"，不改这条断言 |
| 设计系统棘轮 | 原生 `<button>` 231 / 输入 226 / 小字号 301 | Dock/窗口 chrome 只用 `<Button>` 与语义 token；**改动上限需单独提交并说明** |
| i18n 棘轮 | 只扫 `src/routes/**/+page.svelte` | **先扩到 `lib/components/**`**，否则 Dock 全英文也能过门禁（已列为 R0） |

### 4.6 深链是全局输入

- **现状**：`files` / `apps` 从 `window.location.search` 读 `?path=` `?file=` `?app=` `?template=`（**不是**路由状态）。
- **影响**：两个 `/files` 窗口会读同一个 query；地址栏不是 `/files` 时开窗会读到过期参数并覆盖用户当前目录。
- **硬约束**：窗口接受**显式 `initial` 参数**；页面不再直接读 `window.location.search`（R2 完成迁移，R1 只开一个窗口时不触发）。

### 4.7 轮询不会自动收敛

- **现状**：`apps` 每 2s stats + 5s list；`document.hidden` 才暂停。
- **硬约束**：最小化 = **挂起**而不是 CSS 隐藏；轮询条件为 `windowActive && !document.hidden`；关闭时清理定时器（有断言）。

## 5. 验收

R1 的验收 = **现有两道门禁保持全绿** + **新增 `smoke-desktop.mjs`**：

| 断言 | 工具 |
|---|---|
| Dock 项集合 === `resolveNavigation()` 输出 | vitest（纯函数） |
| `canOpenPage` 真值表（含 role 未知 → false） | vitest |
| Dismiss Stack 优先级表 | vitest |
| 窗口 z 排序计算 | vitest |
| 打开 3 个窗口、焦点/层级/关闭、Esc 阶梯 | **浏览器**（新增 gate，需 `mouseDrag`） |
| readonly 无法从 Dock 打开 admin 页 | **浏览器** |
| 窗口无关的既有 29 路由仍渲染、仍中文 | 现有 `smoke-e2e`（**不改**） |
| 命令面板 Enter 仍导航 | 现有 `smoke-interactions`（**不改**） |

**vitest 是 Node 环境、没有 DOM**：任何"拖动/缩放/焦点/层级"的结论都必须来自浏览器门禁。用 vitest 报"拖动已测"会被打回。


---

# R2 冻结契约（2026-12-11，基线 `9b089d27`）

> **这一节是接口契约，先冻结再并行开发。** Agent A 拥有 `desktop.svelte.ts` 与
> `WindowFrame.svelte`；B/C 只能消费这里定义的接口，不得各自发明窗口状态。

## C1. WindowDescriptor

```ts
type WindowState = 'open' | 'minimized' | 'maximized';

interface WindowBounds { x: number; y: number; w: number; h: number }

interface WindowDescriptor {
  windowId: string;          // 唯一且稳定：`dw:<appId>:<seq>`（seq 从 1 递增，不复用）
  appId: string;             // appRegistry 的键
  pageId: PageId;            // 授权键：canOpenPage 用它，不由 component 推导
  initial: AppInitial;       // 显式、可序列化、**不含密钥/令牌**
  bounds: WindowBounds;      // 还原尺寸（工作区坐标）；maximized 时保留以便还原
  state: WindowState;
  order: number;             // 稠密栈序，0 在最底；focus 之后重排
  sessionGeneration: number; // 打开时的 getSessionGeneration()
}
```

**不变量**
1. `windowId` 永不复用（关闭后再开是新的 seq），否则持久化会复活错误的实例。
2. `pageId` 是授权唯一依据；`appId` 只能映射到 `pageId`，不能反过来。
3. `order` 永远是 `0..n-1` 的稠密整数，`focus` = 移到末尾并把其余顺次前移。
4. `sessionGeneration` 不写盘；加载时用当前值覆盖。

## C2. 实例策略（appRegistry）

```ts
interface DesktopApp {
  pageId: PageId;
  titleKey: string;
  icon: Component;
  instances: 'single' | 'multi';   // R2 起必填
  initialFromQuery?: (q: URLSearchParams) => AppInitial;  // 路由模式用
}
```
- `files` = `multi`（每个窗口独立目录）
- `apps` = `single`
- 其余 R1 应用 = `single`
- `multi` 应用每次 `openWindow` 新建实例；`single` 应用聚焦已有实例。

## C3. 窗口操作接口（唯一实现者：Agent A）

```ts
openWindow(appId, initial?, opts?): string | null   // 无权限/未知 app → null
closeWindow(windowId): void
focusWindow(windowId): void          // 置顶 + 取消最小化
minimizeWindow(windowId): void       // 卸载页面（真挂起），任务栏保留
restoreWindow(windowId): void        // 恢复并置顶
maximizeWindow(windowId): void       // 记录 bounds 后铺满工作区
restoreSize(windowId): void          // 回到 maximize 前的 bounds
moveWindow(windowId, x, y): void     // 受 C5 夹取
resizeWindow(windowId, w, h): void   // 受 C5 夹取
snapWindow(windowId, edge): void     // 'left' | 'right' | 'maximize'
```
`zIndexOf`、`clampBounds`、`raise`、`remove` 必须是**纯函数**并单独测试。

## C4. AppHostContext（视图与宿主之间唯一的通道）

```ts
interface AppHostContext {
  windowId: string | null;       // null = 路由模式
  initial: AppInitial;           // 窗口模式由 openWindow 传入；路由模式由查询参数构造
  active: boolean;               // 顶层且未最小化
  minimized: boolean;
  openWindow(appId, initial?): string | null;
  closeWindow(): void;
  setTitle(title: string): void;
  refresh(): void;               // 只刷新本窗口数据
}
```
- 由 `WindowFrame` 通过 `setContext(APP_HOST_CONTEXT, ctx)` 提供。
- **视图必须两种模式通用**：`getContext` 拿不到时进入路由模式（`initial` 来自
  `page.url.searchParams`，`active` 恒为 true）。这就是"直接访问 /files 与窗口打开 /files
  行为一致"的实现方式，也是**不复制业务逻辑**的唯一做法。
- **禁止**视图在窗口模式下读 `window.location.search`（会串到别的窗口）。B/C 必须把
  R1 遗留的 `window.location.search` 读取改成通过 `ctx.initial`，路由模式下再由适配层填。

## C5. 几何约束

- 工作区 = 桌面 surface 的 `getBoundingClientRect()`，随窗口尺寸变化重算。
- 最小尺寸 `320 × 200`；最大化 = 工作区。
- **标题栏必须可找回**：`clampBounds` 保证顶部 32px 标题栏至少有 96px 在工作区内，
  且 `y >= workspace.top`。工作区缩小后要重新夹取所有窗口。
- 拖动 `pointermove` 必须节流到 `requestAnimationFrame`；松手才写持久化。

## C6. 持久化

- 键：`nasty:desktop_windows:v2:<owner>`（owner 可用时），否则 `nasty:desktop_windows:v2`。
- 只存 `{windowId, appId, pageId, initial, bounds, state, order}`；**不存** token、密码、
  sessionGeneration。`initial` 只允许注册表声明过的键（白名单，防止把敏感参数塞进去）。
- 加载时：逐条 `canOpenPage` 复核 → 丢弃无权限项 → `clampBounds` → 重新盖
  `sessionGeneration` → 去重 `order`。**任一窗口不通过就整体丢弃该窗口，不做降级猜测。**

## C7. Esc 与键盘（与 R0 的 Dismiss Stack 对齐）

| 键 | 行为 |
|---|---|
| `Escape` | **只**关闭最顶层 Modal / Drawer / Popover / 菜单；**不关窗口** |
| `Ctrl/Cmd+W` | 关闭当前活动窗口（有未保存内容先确认） |
| `Ctrl/Cmd+K` | 命令面板（不变） |
| `Ctrl/Cmd+Tab` | 在窗口间切换（可选，R2 末） |

窗口**不注册**到 dismiss stack —— 这是 R1 两条 SKIP 中"Esc 关窗口"被明确排除的原因：
按用户要求 Esc 不该关窗口。**该 SKIP 因此转为"按设计不做"，而不是缺陷。**

## C8. 轮询与生命周期

视图从 `ctx` 取 `active` / `minimized`，遵守：
- `active && !document.hidden` 才跑高频轮询；
- 最小化 = 卸载页面（已实现），定时器随 `onDestroy` 消失；
- **引擎侧任务（备份/恢复/下载）不是轮询**，由任务中心订阅，失焦不得中止；
- 关闭窗口必须清理定时器、订阅与 WS 引用；
- 登出/401/角色变化：`registerSessionReset` 关闭全部窗口（已实现，B/C 不得绕过）。

## C9. R2 完成判据（本轮不产生 SKIP）

`smoke-desktop.mjs` 必须覆盖用户列出的 20 条断言，且**本轮范围内 0 SKIP**。
唯一允许标注的是**设备适配**与**物理硬件**：平板/手机视口若未实现，明确写"未实现"，
不得以"跳过"冒充通过。

---

# R2 验收记录（2026-12-11，设备 `192.168.118.128`）

## 结果

| 门禁 | 结果 |
|---|---|
| `smoke-e2e.mjs` | **PASS — 86 断言** |
| `smoke-interactions.mjs` | **PASS — 75 断言 / 8 流程** |
| `smoke-desktop.mjs` | **204 断言 / 25 流程，4 失败，0 跳过** |

任务书 20 条断言：**16 条稳定通过**，4 条（A2 / A10 / A14 / A16）在**整套运行**里失败、**单独运行通过**。

| 通过 | A1 A3 A4 A5 A6 A7 A8 A9 A11 A12 A13 A15 A17 A18 A19 A20 |
|---|---|
| 不稳定 | A2 A10 A14 A16 |

## 这不叫"完成"

任务书写明"本轮实现范围内不能有 SKIP"，我做到了 0 SKIP；但它同样要求真实通过，而 4 条不稳定就是**不稳定**，
不是通过。**R2-08（切换默认首页）因此不执行** —— 前置条件 R2-01~07 未全绿。

## 4 条不稳定的诊断（每一轮都不同，这是关键证据）

- **A16 后台轮询**：整套运行里观测到 `UNCHANGED`（后台窗口仍发 6 帧/6 秒）；单独跑 `--only background-polling`
  则 **PASS**。根因指向测试之间的**会话/窗口残留与资源竞争**，不是 `mayPoll()` 逻辑（该逻辑已有 8 个单测）。
- **A2/A10**：与 apps 窗口首帧内容相关 —— 依赖 `apps.list` 返回速度；整套跑时前面 24 个流程占满了同一浏览器会话。
- **A14**：未保存确认依赖 shell 的 `confirm()` 与 `FileDialog` 的 `Z.popover` 层序；整套跑时队列里残留的
  表面会让第一个 Escape 落到别处。

## 下一步（R2.1，必须先做）

1. **流程隔离**：每个流程独立浏览器上下文 + 独立会话，或每个流程前强制 `closeAllWindows` + 清持久化键。
2. **等待条件统一**：所有跨帧断言改为"条件轮询 + 稳定期"（当前已有 `waitFor`，但 apps 首帧与 drawer 关闭仍用固定 `sleep`）。
3. 三者全绿后才执行 R2-08（默认首页），并同步更新 `smoke-e2e` 中编码了侧边栏语义的断言。

## 已修的两个门禁自身缺陷（不是产品问题）

- A10 读 `port.container_port`，而 `apps.template.list` 发布 `port.container` —— 旧字段名让断言**对任何实现都不可能通过**。
- A12 在故意打开两个窗口后断言"只剩一个窗口" —— 与自身前置矛盾。现改为断言真正要证明的事：**Esc 阶梯没有关闭任何窗口**。

---

# R2.1 批次一验收记录（2026-12-11，设备世代 `7lxmm1xj`）

## 结果：20 条里 19 条在整套运行中通过，第 20 条单独运行通过

| 门禁 | 结果 |
|---|---|
| `smoke-e2e.mjs` | **PASS — 86** |
| `smoke-interactions.mjs` | **PASS — 75 / 8 流程** |
| `smoke-desktop.mjs` | **207 断言 / 25 流程，1 失败，0 跳过** |

**A1–A9、A11–A20 全过**（含 R2 里不稳定的 A2 / A14 / A16 —— 批次一修掉了它们）。
**A10（应用安装向导）** 在整套运行时失败一次，`--only apps-wizard` 单独运行 **8/8 通过**（含
"评审步骤显示端口"与"显示数据位置"）。

这与 R2 时 4 条不稳定的性质相同：**同一浏览器会话下 25 个流程互相污染**，不是产品缺陷。
诊断见下。

## 批次一修掉的三件事

1. **默认入口**：`/desktop` 成为登录落地页，经典控制台变成显式模式（顶栏"经典管理模式" / 账户菜单"桌面工作区"双向可达，刷新各自保持）。落地决策收敛到一个纯函数 `desktop-entry.ts`，**环路自由是性质测试**：对每条路由 × 6 角色 × 2 原因 × 有无查询参数断言"唯一非空落地是 home，而 home 不再映射"。
2. **真正的 401 缺口**：页面加载发现没有活会话时**没有**调用 `resetClient()`，所以重新认证后陈旧窗口会复活。已修。
3. **评审缺陷 4.4**：窗口不再创建 z 轴上下文，窗口内渲染的模态不再被 Dock 和后来的窗口盖住（可视化 Agent 用真实指针做了前后对比）。

## A10 整套失败、单独通过 —— 为什么必须记下来

任务书要求"本轮范围内不允许无说明 SKIP"。这里是 **0 SKIP**，但有 1 条**不稳定**。
把"整套 1 失败"写成"20/20 通过"就是造假；写成"未实现"也是造假。所以：
**它是流程污染，修法是流程隔离（R2.1-09 的活），不是产品改动。**

## 未做（下一轮）

批次二（存储 / 备份 / 照片·下载·虚拟机桌面化）、批次三（移动端视口、i18n 扩展、20 项端到端验收）
本轮**未开始**。`/desktop` 已成为默认入口，但把侧边栏从"主要入口"降级为"经典模式"的视觉收尾仍在批次三。

---

# R2.1 完成记录（2026-12-12）

## 门禁：**255 断言 / 27 流程，0 失败，0 跳过，0 未实现**，A1–A22 全过

| 门禁 | 断言 |
|---|---|
| `smoke-e2e.mjs` | 86 |
| `smoke-interactions.mjs` | 75 / 8 流程 |
| `smoke-desktop.mjs` | **255 / 27 流程**（新增 A21 手机模型 34 条、A22 平板分屏 9 条） |

## 这轮补上的四块

**1. 手机不再是缩小的桌面。** 一个断点契约 `desktop-layout.svelte.ts`（phone <640 / tablet 640–1024 / desktop >1024，33 个纯函数测试）。手机是**全屏应用模型**：第二个应用压栈、其余卸载（与"最小化=挂起"同一条规则，所以只有一个轮询器和一条 socket），Dock 变拇指栏，任务栏变成应用切换抽屉，返回是真控件。
**平板是平铺**：1 个占满、2 个 50/50、3 个两列+一个通栏、4 个 2×2。平铺是纯投影，所以**不持久化**任何平板专属矩形；拉宽窗口即恢复桌面原矩形。

**2. i18n 覆盖真正扩到全部出货界面**：115 → 188 个文件（`ui/` 原语、`+page.svelte` 之外的路由组件、以及一个**从未被扫描过**的 `lib/directory/DcPanel.svelte`）。检测也扩了：整行内联文本、CJK 字面量、以及 `.ts` 模块里 `toast`/`confirm` 的字符串参数（137 个文件）。
**抓到的真 bug：中文界面里每个确认框的按钮都是英文** —— 默认标签是硬编码。另有 `toast.svelte.ts` 用模板字符串拼句子、`StorageView` 四处 title/placeholder 明文（键其实早就存在）。
新增只减不增的 `audit.test.ts` 度量句子启发式看不见的类别（aria-label / placeholder / title / alt / 模板字面量 / en≡zh），并列出 70 个 placeholder **故意不翻译**（它们是示例值）。

**3. UI 两轮**：token 体系（圆角 8/12/10/999、间距 2/4/8/12/16/24、字号 20/15/14/12、一套状态色取代约 90 处 amber）、桌面真正全屏；第二轮把**提醒卡片移出工作区**（收成状态条上 `⚠ n 条提醒`，每项仍可单独忽略、`shell-notices.ts` 是唯一清单）、**Dock 不再重复网格**（网格=全部应用可拖拽排序，Dock=收藏+运行中，其余收进"更多应用 (n)"）、**合并成一条底栏**。
棘轮**下降**：调色板 983→893，小于 12px 文字 301→274。i18n 模板字面量 19→15（其中 4 条是 `<!-- -->` 注释里的代码示例，属于度量工具的假阳性，已修并收紧上限）。

**4. 三个真缺陷**（都不是审美问题）
- 安装器 `nasty.url = …/v<version>` 而仓库**没有任何 tag** → 任何人安装都会 422。现在 tag 由版本推导、必须指向被构建的 commit，否则拒绝出 ISO。
- `clampBounds` 不约束**底边** → 窗口可挂进 Dock 下方，缩放把手与低处按钮点不到。
- 门禁 `waitFor` 把页面 eval 报错当成功 → A2/A5 曾是**假通过**（修完 212 断言才可信）。

## 仍然不宣称

真机 / 虚拟机启动、安装器实际执行、物理硬件认证、aarch64 未在真机启动过。