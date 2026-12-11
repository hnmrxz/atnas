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
