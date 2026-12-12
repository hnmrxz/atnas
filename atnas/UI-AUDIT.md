# ATNAS WebUI 开放审计（open audits）

> 这份文件原来是**改版前控制台**的完整诊断与改造方案（基线 `72d51b1b`，2026-12-10，64 KB，含 P0–P3 优先级与逐项落点）。
> 两轮 UI 之后，其中绝大多数结论已不成立。已删除全部已修条目、改造方案与排期；**只保留仍然成立、且在本轮重新验证过的发现**。
> 旧结论去哪了：桌面/窗口/壳层的模型与契约 → [`DESKTOP.md`](DESKTOP.md)；交互对标与已结项 → [`UI-BENCHMARK.md`](UI-BENCHMARK.md)；翻译机制 → [`I18N.md`](I18N.md)。
>
> 复审：2026-12-12，`main` `25284de1`。计数口径与 `webui/src/lib/design-system.ratchet.test.ts` 完全一致：walk `webui/src/`，只算 `.svelte`/`.ts`，排除 `lib/components/ui/**` 与 `*.test.ts`。

---

## 1. 仍然开放的发现

全部是**结构/可访问性债务**，与"对标谁"无关。交互层的对标结论与剩余差距在 `UI-BENCHMARK.md` §9；与本文件重叠的两条（文件页进度 ARIA、表单 ARIA）以本文件为准，其余（ETA、设置页搜索）不在这里重复。

| # | 发现 | 现在的证据 | 判据 / 危害 |
|---|---|---|---|
| 1 | **5 个原语零引用**：`Select` / `Table` / `Tooltip` / `Separator` / `Skeleton`。页面仍手写原生控件 —— 原生 `<select>` 117、`<table>` 38。其中 `Skeleton` 的 0 是刻意决定（见 §2），另外四个是"库存在但从不使用" | 棘轮把五个原语钉在 0（`design-system.ratchet.test.ts:84-94`），原生控件上限见 `:77-78` | 控件库不是默认路径；同一个"下拉/表格"在不同页面有不同行为。采用任何一个都必须先改棘轮数字 |
| 2 | **必填校验对屏幕阅读器基本无感**：`requiredFieldCls(` 59 次出现，`aria-invalid` 只有 **8**、`aria-describedby` 12 | 棘轮 `aria-invalid` 上限 8（`:109-114`） | 用户只看到边框变色；屏幕阅读器不知道哪一项错、为什么错。目标是把差值归零同时下调上限 |
| 3 | ~~24 / 36 个路由页没有 `<h1>`~~ → **0 / 36**（2026-12-13 修完） | 棘轮"每页必须有 `<h1>`"已从"上限 25"收紧为**精确 0**（`design-system.ratchet.test.ts`）；每页一个 `sr-only` 标题，文本取自同一套 `nav.*` 键 | 屏幕阅读器按标题跳转时有落点；顶栏文本仍不是标题，两者共用同一份文案所以不会漂 |
| 4 | **进度语义只在组件里成立，页面级仍是裸 div**：`role="progressbar"` 全仓 1 处（收敛到 `ProgressBar`），但文件页的上传与复制任务是手写条 | `FilesView.svelte:3540-3546`（复制）、`:3583-3585`（上传）；棘轮上限 1（`:111`）；正确写法见 `ProgressBar.svelte:38-45` 与 `progress-aria.test.ts:23-52` | 棘轮只数声明，数不到"该用而未用"；这两处进度屏幕阅读器完全感知不到 |
| 5 | **17 处自己拥有 backdrop 的表面**（上限 18） | 棘轮 §overlay（`:255-329`）；本轮实测分布：`FilesView` 11、`routes/+layout` 2（忙碌/重连遮罩、移动抽屉背板）、`VmsView` 2、`FileDialog` 1、`CommandPalette` 1（棘轮注释里的分布是迁移前的一版，已变） | 每个手写遮罩都有自己的关闭路径、Esc 处理与层序；`ui/drawer`/`popover`/`context-menu` 才是统一表面 |
| 6 | **token 体系已存在，但旧页面没迁完**：硬编码调色板 893（上限 983）、小于 12px 的任意字号 274（上限 301） | 棘轮 `:100-104`；设计系统的取值本身在 `app.css:16-47`（圆角 8/12/10/999、间距 2/4/8/12/16/24/32、字号 20/15/14/12、每套主题一组状态色三件） | 新页面能靠 `.surface`/`.data-table`/`.empty`/`.notice` 保持一致，老页面仍是"恰好两套主题下都能看" |
| 7 | **Toast 配色仍是写死的深绿/深红** | `Toasts.svelte:14-15`（`border-green-900 bg-green-950 text-green-200` / 红同构） | 浅色主题下弹出近黑色块，与 `bg-card` 界面冲突；状态色三件（`--success-*` / `--destructive` 等）早就有，只是没接 |
| 8 | **`/help` 与 `/licenses` 没有导航条目** | `navigation.ts:257-258` 明确列出"无导航条目"的页面；`deriveDockItems()` 走 `resolveNavigation()`（`appRegistry.ts:300-308`），所以桌面 Dock、launcher、命令面板都看不到它们 | 只能从顶栏 `?` 浮层与侧栏页脚进入；发现性依赖一个小图标 |

---

## 2. 已关闭 / 已被取代（只留一行，不保留细节）

| 旧结论（改版前） | 现在的答案 | 证据 |
|---|---|---|
| 壳层没有移动端方案；375px 下内容区约 127px | 手机是**独立应用模型**（全屏单应用 + 栈 + 拇指栏 + 切换抽屉），不是缩小的桌面 | `lib/desktop-layout.svelte.ts:161-207`；门禁 A21 |
| 导航只有 `admin`/`kvm` 两值，16 个页面完全不看角色 | 可见性与页面门都从 `PAGE_POLICY` 派生；窗口用同一个 `canOpenPage()`，未知角色拒绝 | `lib/permissions.ts`；`lib/navigation.ts:204-217`；`appRegistry.ts:265-275`；门禁 A18 |
| 没有全局首跑 | `/welcome` 向导 + 总览清单，步骤从真实状态派生，完成/跳过存服务端 | `lib/first-run.ts:2-22` |
| 文件页无拖拽上传、无网格/缩略图、无右键菜单、无 Shift 选择 | 全部实现；缩略图是引擎侧 `/api/files/thumbnail` | `lib/files-dnd.ts`、`components/FilesGrid.svelte`、`components/FileContextMenu.svelte`、`lib/files-keyboard.ts`、`lib/thumbnails.ts:27` |
| 同一页混用两套保存模型（即时 vs 显式 Save） | 一节一个模型（`instant`/`deferred`/`read-only`/`actions`），规则表 + 测试；「日期与时间」已统一 | `lib/components/settingsSaveModel.ts:12-31`；`settingsSaveModel.test.ts` |
| 全仓无 undo | 可逆动作清单 + 有限期 undo；未分类动作拒绝接 undo；已接文件页与共享页 | `lib/undo.ts`；`FilesView.svelte:2078-2128` |
| "去运维页看进度"是纯文字、不可点 | toast 内是真 `<a href="/operations">` | `StorageView.svelte:1304`；`progress-aria.test.ts:66-79` |
| 顶栏菜单鼠标专用，`role="menu"` 全仓 0 | `role="menu"`/`menuitem` + 方向键/Home/End + Esc，共 11 处 | `routes/+layout.svelte:287-370` |
| `prefers-reduced-motion` 全仓 0，`animate-pulse` 16 处 | reduced-motion 规则已落地（7 处引用，动画在其中塌缩） | `app.css:618,807` |
| 任务进度没有 ARIA、没有跳转 | 单一 `ProgressBar`（名字必填；不确定态不编 `aria-valuenow`）+ 状态跃迁才播报 + toast 直链 | `components/ProgressBar.svelte`；`progress-aria.test.ts`；`lib/operation-announcements.ts` |
| `ConfirmDangerousDialog` 是死代码 | 推翻：已全局挂载且有调用点与单测；真实问题只剩"强度分布" | `+layout.svelte:21,1843`；棘轮 `confirmDangerous(` 下限 5（`:136-144`） |
| `/ups` 是孤儿页，搜 UPS 落到 Services | 已进 `System` 组，关键词从 Services 移走 | `navigation.ts:184-187` |
| Dashboard 的布局只在浏览器本地 | 按用户存服务端（`dashboard.layout.get/.set`），跨设备成立 | `lib/dashboard.svelte.ts:22-23`；`dashboard.svelte.test.ts:702-703` |
| 骨架屏 0 处 | **仍是 0**，且棘轮把 `<Skeleton>` 钉在 0：这是"决定不采用"，不是"漏修" | `design-system.ratchet.test.ts:92-93` |
| 暗色只是"硬编码恰好能看" | 状态色有了语义三件（`--success/--warning/--info` + surface/border/foreground），但调色板迁移未完成 | `app.css:33-47,171-182`；本条即 §1 第 6 条 |

---

## 3. 计数口径与复核方法

- 计数与棘轮同一套规则，所以**上限只会下调**：一个数字降下来，就在同一个提交里下调常量；上调等于新增债务，必须单独评审。
- 需要复核时跑 `cd webui && npx vitest run src/lib/design-system.ratchet.test.ts`；它会扫描全部 `src/`（含 `routes/`、`lib/`，排除 `ui/` 与测试），失败信息给出两侧数字。§1 里的当前值是在 2026-12-12 用同一规则实测的。
- 这些是**债务数字，不是目标数字**。§1 的第 1、2、3 条尤其不要当成"要补功能"：它们要的是"控件库成为默认、校验对 AT 可见、每页有标题落点"。

---

## 4. 文档指向

| 想知道 | 看 |
|---|---|
| 桌面/窗口/壳层的模型与不可违反的契约 | [`DESKTOP.md`](DESKTOP.md) |
| 与 fnOS / ZimaOS 的交互对比、哪些差距已结项 | [`UI-BENCHMARK.md`](UI-BENCHMARK.md) |
| 中英双语机制与翻译边界 | [`I18N.md`](I18N.md) |
| method × role 的授权矩阵（生成物） | [`AUTHZ-MATRIX.md`](AUTHZ-MATRIX.md) |

旧文件的 P0/P1/P2/P3 编号已废弃，不再指向任何小节。唯一残留的旧指针是 `RISK-REGISTER.md` R14 的"见 UI-AUDIT.md P1-3"（确认强度）—— 那个小节已不存在；R14 的修法现在由棘轮的下限承担（`confirmDangerous(` 只增，`design-system.ratchet.test.ts:136-144`），应改指那里或直接删除。
