# 02 · 控件规格

> 每个控件给：结构 → 尺寸 → 状态 → 无障碍 → **现有代码怎么改**（不新增依赖）。
> 尺寸单位 px，取值全部来自 `01-tokens.md`。样机实现见 `proto/atnas.css`。

---

## 0. 总表

| 控件 | 高度 | 圆角 | 现有载体 | 动作 |
|---|---|---|---|---|
| 按钮 | 32（小 26 / 大 36） | 6 | `ui/button/button.svelte`（`tv()`） | 改变体，删 `border-2` 与辉光 |
| 输入 / 字段 | 32 | 6 | `ui/input/input.svelte` | 改 `h-9 → h-8`，加 label/help/error 槽 |
| 分段控件 | 32（项 24） | 6/4 | 无（`.seg` 手写 3 处） | 提取 `Segmented` |
| 标签页 | 36 | 0 + 2px 下划线 | 无（`role=tablist` 只有 2 处） | 提取 `Tabs` |
| 表格 | 行 36 | 0 | `ui/table/*`（**0 引用**） | 接上 `Table` 或改用 `.data` 类 |
| 列表行 | 36 / 手机 52 | 0 | `FilesGrid`、`FilesView` 内联 | 统一 `.row` |
| 标签 / 状态 | 20 | 4 | `ui/badge`（4 变体） | 加 `success/warning/info/outline-soft` |
| 工具栏 | 44–48 | 0 | 各页手写 | 提取 `Toolbar` |
| 侧栏 | 项 30 | 6 | `ClassicSidebarNav` / `IconSidebarNav` / `LauncherSidebarNav` | **三合一** |
| 窗口外框 | 标题栏 34 | 10 | `desktop/WindowFrame.svelte` | 改 chrome + 吸附 |
| Dock | 68（项 58） | 14 | `desktop/DesktopDock.svelte` | 重写项与指示器 |
| 菜单 | 项 30 | 10 | 顶栏 3 个 `onmouseleave` 浮层 | 换 `role=menu` + 键盘 |
| 对话框 | 宽 400/560/720 | 10 | `ui/dialog`（已用 8 处）+ 15 处手写遮罩 | 全部收敛到 `Dialog` |
| Toast | 336×auto | 8 | `Toasts.svelte`（暗色专用） | 改 token + 5s/常驻规则 |
| 空状态 | 480 宽 | — | 各页手写 | 提取 `EmptyState` |
| 加载 | 2px 线 / 骨架 | — | 全局 0.5px 顶条 + 0 骨架 | 新增 `Skeleton` + `IndetBar` |
| 选中条 | 48 / 手机 56 | 0 | 无 | 新增 `SelectionBar` |

---

## 1. 按钮

**结构**：`[可选图标 14] [gap 6] [标签 13/500]`，`padding: 0 12`，`height: 32`，`border-radius: 6`，`border: 1px`。

| 变体 | 底 | 描边 | 文字 | 用在哪 |
|---|---|---|---|---|
| `primary` | `--fg-1` | `--fg-1` | `--bg-surface`（反白） | **每屏最多 1 个**：页面主操作 |
| `default` | `--bg-surface` | `--line-strong` | `--fg-1` | 次级动作、工具条 |
| `quiet` | 透明 | 透明 | `--fg-2` | 工具条密集区、行内动作 |
| `danger` | `--danger-bg` | `--danger-line` | `--danger` | 危险动作**入口**（不是确认按钮） |
| `danger-solid` | `--danger` | `--danger` | `#fff` | **只**出现在不可逆确认框的确认按钮 |

| 状态 | 变化 |
|---|---|
| rest | 如上 |
| hover | `default`：底 `--bg-hover`，描边 `--n-400`；`primary`：底 `--n-800`；`quiet`：底 `--bg-hover` |
| active | 底 `--bg-active`（不位移） |
| focus-visible | `2px solid var(--brand)` + `offset 1px`（不裁切） |
| disabled | 底 `--bg-sunken`，字 `--fg-dis`，描边 `--line-hair`，`cursor: not-allowed`；**必须**同时给 `title` 说明原因 |
| loading | 图标换 14px 旋转器，标签保留，宽度不跳（`min-width` 固定），`aria-busy="true"` |

**改掉的三件事**：`border-2`（让控件凭空高 4px）→ 1px；`hover:shadow-[0_0_12px_blue]` → 无辉光；`size=xs(24)/sm(28)/default(32)` 三档并存 → 只留 26/32/36，并在手机端提到 44。

**实现**：`ui/button/button.svelte` 的 `tv()` 改 `variants.variant` 的 5 项 + `variants.size` 的 `sm/default/lg`；宿主页面无需改动（类名不变，视觉变）。`danger-solid` 新增。

---

## 2. 输入 / 字段

**结构**（字段 = label + control + help + error）：

```
label 12/500 --fg-2            （必填加 * 与 aria-required）
[ 图标 16 ] input 13 --fg-1    h=32 r=6 border --line-strong
help 12 --fg-3                 或 error 12 --danger + ⚠
```

| 状态 | 变化 |
|---|---|
| rest | 底 `--bg-surface`，描边 `--line-strong`，占位 `--fg-dis` |
| hover | 描边 `--n-400` |
| focus | 描边 `--brand` + 外环 `0 0 0 3px brand/16%` |
| error | 描边 `--danger` + 外环 `0 0 0 3px danger/14%`，**并且** `aria-invalid="true"` + `aria-describedby` 指向 error id |
| disabled | 底 `--bg-sunken`，字 `--fg-dis` |
| readonly | 无底，只留底部 1px 虚线 |

**搜索框**：宽 200–240（不拉满），右侧 `Ctrl K` 键盘帽（11px mono，`--bg-sunken` 底）。
**修掉的问题**：现行 `h-8`(125 处) 与 `h-9`(76 处) 并存 → 一律 32；62 处"必填只变色"没有 `aria-invalid` → 强制成对。

---

## 3. 分段控件 / 标签页

| | 分段（`.seg`） | 标签页（`.tabs`） |
|---|---|---|
| 用途 | **视图切换**（列表/网格、时间线/相册） | **同级内容分区**（管理/诊断） |
| 外形 | 井底 `--bg-sunken` + 1px 发丝，项 24 高、4px 圆角；选中项 = 白底 + `sh-1` | 无底，项 36 高，选中 = 600 字重 + 2px `--fg-1` 下划线 |
| 何时用 | 切换不改变数据主体 | 切换会改变整块内容 |
| 无障碍 | `role="tablist"` + `aria-selected` + 方向键 | 同左 + `aria-controls` |

现行问题：`/apps` 用黑药丸、`/photos` 用灰底、`/settings` 用描边盒——**三种分组控件表达了同一件事**。本方案把它们分成两个明确的控件，并规定"切换视图用分段，切换内容用 Tab"。

---

## 4. 表格

**结构**：`thead` 28px（12/600/+0.04em，底 `--bg-sunken`，**sticky**）→ `tbody` 行 36px（13px，发丝分隔）→ 末列 88px 行内动作（`opacity:0`，行 hover/选中时 `1`）。

| 规则 | 值 |
|---|---|
| 数字列 | `text-align:right` + `tabular-nums` |
| 行 hover | 底 `--bg-hover`，首列插入 `2px --line-strong`（"光标在这"） |
| 行选中 | 底 `--bg-active`，首列 `2px --brand` |
| 行禁用 | 字 `--fg-dis`，无 hover |
| 斑马纹 | **不用**（斑马纹 + 发丝线 = 两层分隔，视觉噪音） |
| 空表 | 不用空行，用 `.empty`（见 §16） |
| 列宽 | 只用百分比 + 末列固定 88px；**同一页内所有表共享** |
| 排序 | 表头可点，当前排序列显示 `↑/↓`，`aria-sort` |

**嵌入卡片时**：表格本身 `border-radius: 0`，由父级 `overflow:hidden` 裁切——修掉"圆角套圆角"。
**手机**：不横向滚动。`thead` 隐藏，行变两行（名称 + `大小 · 时间`），高度 52，右侧一个 chevron。

**实现**：`ui/table/*` 目前 0 引用；本方案推荐**不迁移**到 `Table` 原语（它带 `<td class="p-2">` 与 `border-b`，与 `.data` 类冲突），而是把 `.data` 写进 `@layer components`，让 39 处裸 `<table>` 加一个 class 即可。`ui/table` 保留给未来的富表格。

---

## 5. 列表行

| 形态 | 高度 | 内容 |
|---|---|---|
| 桌面紧凑 | 36 | 图标 16 · 名称 · 2 列 meta（右对齐）· 行内动作 |
| 桌面舒适 | 48 | 同上 + 第二行 meta |
| 手机 | 52–60 | 图标 20 · 名称 13/600 · 第二行 `大小 · 时间` 12 · 右侧 3px chevron |

选中 = 左 2px 品牌线 + `--bg-active`（与表格一致）；hover = 左 2px 描边线 + `--bg-hover`；**不用复选框表达选中**（用整行选中 + 批量条计数），需要多选时行首出现 20px 复选框并把行首缩进 28px。

---

## 6. 标签与状态

| | `.tag`（数据标签） | `.status`（状态） |
|---|---|---|
| 外形 | 20 高 / 4 圆角 / 1px 描边 / `--bg-sunken` 底 / 12px | 6px 点 + 12px 文字，**无底无边** |
| 内容 | `bcachefs`、`rw`、`未分配`、`compose`、`1 块` | `正常`、`待处理`、`上传中`、`失败` |
| 变体 | 默认 / `brand` / `ok` / `warn` / `danger` / `plain` | `ok` / `warn` / `bad` / `run` / `bare` |
| 何时升级 | 状态需要出现在**一行数据里被扫读**时，`.status` 可换成同色 `.tag` | — |

**禁止**：用 pill（999 圆角）做数据标签；用状态色铺整行。

---

## 7. 工具栏

一行 44–48px，**三段式**：`[左：返回/视图切换] [中：面包屑或筛选] [右：主操作]`。

- 左侧动作 ≤ 3；右侧主操作 1 个（墨色实心）+ 至多 2 个次级。
- 搜索框在**右侧倒数第二**（宽 200），不放中间。
- 工具栏下方**只允许**一条 2px 不确定进度线（加载时），不叠加第二个横幅。
- 手机端：主操作保留，次级动作收进 `⋯` 菜单；搜索变成一个图标按钮。

---

## 8. 侧栏（Rail）

- 宽 232（折叠 56）；底 `--bg-sunken`；右侧 1px 发丝线。
- 分组标题 `.t-cap`（12/600/+0.06em/`--fg-3`），组间距 12。
- 条目 30px，圆角 6，图标 16 `--fg-3`，标签 13 `--fg-2`，右侧计数 12 `--fg-3` `tabular`。
- **当前项**：底 `--bg-active`，字 `--fg-1`/600，图标 `--brand`，左侧 2px `--brand` 竖线。
- 悬停项：底 `--bg-hover`。
- 禁用项（如"未挂载"的池）：字 `--fg-dis`，图标 `--fg-dis`，`aria-disabled`，hover 无变化。
- Footer：只允许 **1 行 12px** meta（如 `/fs 可写 · 快照 42 个`）+ 1 条 4px 容量条；内核版本/构建号收进"关于"浮层。

**三合一**：`ClassicSidebarNav`/`IconSidebarNav`/`LauncherSidebarNav` 保留一个渲染器（rail），另外两个在阶段二删除；`/menu` 全屏启动器保留给"应用"页，不再承担导航。

---

## 9. 窗口外框

### 9.1 标题栏（34px）

```
[返回(手机)=] [app 图标 16] [标题 13/600] [副标题 12 --fg-3] ............ [—][□][×]
                     ↑ 唯一标题，不出现第二层标题栏
```

- 背景 = `--bg-surface`（与内容同色），**底部 1px 发丝线**分隔；**不做**深色标题条（深条会把窗口切成两块，现行就是这样）。
- 活动窗口：外框 `1px --line-strong` + `--sh-4`；非活动：`1px --line-hair` + `--sh-2` 且标题字 `--fg-3`。
- 控制按钮：24×24，圆角 4，间距 2；`hover` 底 `--bg-hover`；**关闭** hover 底 `--danger-bg` 字 `--danger`。图标 14px。
- 双击标题栏 = 最大化/还原；单击 = 置顶（不吸焦到内容）。

### 9.2 拖拽区

- `[data-window-titlebar]` 整条可拖（`cursor: default`，按下才变 `grabbing`）。
- 标题栏内所有按钮标 `[data-window-action]`，拖拽/双击逻辑先做 `closest('[data-window-action]')` 排除（现行 `WindowFrame.svelte:343,423,430` 已这样做，保留）。
- 触屏：`touch-action: none` 只在可拖区；`data-window-presentation="app"`（手机/平板的"应用式"窗口）必须改成 `touch-action: auto`（现行 `app.css:858-861` 已处理，保留）。

### 9.3 吸附分屏

| 手势 / 快捷键 | 结果 |
|---|---|
| 拖到左/右边缘（≤ 8px 内） | 预览半屏（2px 品牌描边 + 12% 品牌浅底），松手占 1/2 |
| 拖到顶部 | 预览全屏（= 最大化） |
| 拖到四角 | 预览 1/4（仅 ≥1280 宽启用） |
| `Ctrl+←/→` | 直接半屏；`Ctrl+↑` 最大化；`Ctrl+↓` 还原 |
| 拖离吸附位 > 40px | 还原到吸附前的尺寸与位置 |

**几何约束**：窗口边界始终受 `clampBounds` 限制在"工作面"内（现值已实现）；**吸附预览层**用 `position:absolute` + `2px solid var(--brand)` + `background: color-mix(in oklab, var(--brand) 12%, transparent)`，`--dur-4` + 吸附曲线，`prefers-reduced-motion` 下无动画。

**屏幕边缘热区**：最大化窗口下，鼠标移到屏幕底边 120ms → Dock 浮现（`top: calc(100% - var(--h-dock) - 8px)`）；离开 400ms 收起。这是"最大化时 Dock 隐藏"的前提（样机 `photos.html`/`files.html` 就没有 Dock）。

---

## 10. Dock

- 容器：`--h-dock` 68，圆角 14，底 `--bg-surface`，`1px --line-strong`，`--sh-3`；居中，距底 8。
- 项：58×58，圆角 8，图标 24，标签 12（**带文字**——中文两字标签比图标更省认知；应用数 ≤ 10 时标签常显）。
- **指示器**：底部 3px 点 —— 打开=未选中：`--fg-3`；当前应用：`--brand`；未打开：无点。
- 悬停：底 `--bg-hover`，图标 `--fg-1`，位移 −2px（不缩放）。
- 分组：应用区 | 分隔线 1×30 | 系统区（搜索、设置）。
- **不放**：与桌面重复的导航、正在运行的任务缩略图（任务在桌面面板与菜单栏读数里）。

---

## 11. 菜单 / 右键菜单

- 宽 232（右键菜单可 248），内边距 4，项高 30，圆角 6，`--sh-3`，`1px --line-strong`。
- 项结构：`[图标 16 --fg-3] [标签 13] ...... [快捷键 11 mono --fg-3]`。
- 分隔：1px 发丝，左右缩进 12。
- 危险项：文字与图标 `--danger`（**不**用红底）。
- 焦点：`role="menu"` + `role="menuitem"` + roving tabindex；`↑↓` 移动、`Enter` 执行、`Esc` 关闭并把焦点还给触发元素；打开时 `focus()` 第一项。
- 点击外部关闭用 `svelte:window` 的 `pointerdown`（**不是** `onmouseleave`）。
- 手机：底部 action sheet（距底 8，圆角 14，项 48）。

**修掉的问题**：顶栏 Help/Profile/Power 三个浮层只有 `onmouseleave`，键盘用户打不开也关不掉（`+layout.svelte:1441,1501,1548`）——换成上面的语义后自然解决。

---

## 12. 对话框

| 宽度 | 用途 |
|---|---|
| 400 | 确认（单行说明） |
| 560 | 表单（2–6 字段） |
| 720 | 复杂表单 / 影响面预览 |

- 外框：`--r-window` 10，`--sh-4`，遮罩 `color-mix(in oklab, var(--n-900) 40%, transparent)`（亮）/ `rgba(0,0,0,.6)`（暗）。
- 结构：标题 15/600 → 说明 12/`--fg-3`（≤ 2 行）→ 内容 → **粘底 footer**（主操作右、次操作左）。
- 关闭：右上 24px `×`（hover 危险底）+ `Esc` + 点遮罩（**仅**非破坏性对话框允许点遮罩关闭）。
- **危险确认（三件套）**：
  1. 影响面列表（从 `fs.dependents` / `share` 依赖查询来，做成 `impact: string[]`）；
  2. 输入框要求手打资源名（`first`、`root@daily-2026-12-11`）；
  3. 确认按钮 `danger-solid`，且在手打正确前 `disabled`。
  这是把现有 `filesystems/+page.svelte:899-918` 里最好的那一段推广到全部不可逆操作（`backup.restore`、`subvolume.delete`、`fs.device.remove`、`users` 删除/降权、`dc.demote`）。

---

## 13. Toast

- 336×auto，右下，堆叠 gap 6，距底 = Dock 高 + 16（无 Dock 时 16），`z-toast`。
- 结构：左侧 3px 色条（按语气）→ 标题 13/600 → 正文 12/`--fg-3` → 动作（≤ 2 个 `sm` 按钮）→ 右上 `×`。
- 语气：`brand`（一般）/`ok`/`warn`/`danger`，**底色恒为 `--bg-surface`**，只有色条和图标变色——修掉"暗色专用深绿 toast 出现在亮色界面"的缺陷。
- 时长：成功 5s，信息 6s，**错误常驻**直到手动关闭或重试成功。
- 无障碍：容器 `role="status"` `aria-live="polite"`；错误用 `role="alert"`。最多同时 3 条，超出折叠成"+2"。

---

## 14. 空状态

```
[图标 32 盒]  标题 13/600
             一句原因（≤ 2 行，12/--fg-3）
             [主操作 sm] [文字动作]
```

- 宽 480（不铺满容器），左对齐，内边距 32/24。
- **必须**回答"为什么是空的"，且原因要指向用户能改的东西：
  - ✅「10 月的照片都来自 iPhone 15 Pro，手机备份到 11 月 2 日才开启，之前的没有上传。」
  - ❌「共读取 10 个文件夹（上限 40 个），最多向下 3 层；找到 0 个照片和视频（上限 200 个）。」
- 实现上限（层数/条目数/编码支持）→ 收进标题右侧的 `i` 浮层。
- **禁止**：把空态放进 900×370 的大卡片里，或用最大/最亮按钮。

---

## 15. 加载

| 场景 | 形态 |
|---|---|
| 区块内首屏 | **骨架**：与最终几何一致的灰块（行 36/缩略图 4:3），1.6s 闪烁；≥3 个 |
| 刷新已有数据 | 容器顶边 **2px 不确定进度线**（`--brand`，1.4s），内容保持可读 |
| 可计算进度的任务 | 4px 进度条 + 百分比 + 速率 + 剩余时间；`role="progressbar"` `aria-valuenow` `aria-valuetext="{state}, {pct}%, 剩余 {eta}"` |
| 按钮内 | 14px 旋转器，宽度固定 |
| 全局 | **不存在**（现行那条 `h-0.5` 全屏顶条删除，改为容器级） |

---

## 16. 选中条（Selection Bar，新控件）

- 48px 高，**唯一的反色通栏**：亮色 = `#1B1815` 底 + `#FBFAF7` 字；暗色 = `#E8E5DF` 底 + `#17191C` 字。
- 结构：`已选 N 项 | [分享][移动][下载][删除] ... 提示文字 ... [取消选择]`。
- 不可用动作：`aria-disabled` + 40% 透明 + `title` 说明（如"目标「备份卷」未挂载"）。
- 固定在内容区底部；手机端 `position: sticky; bottom: 0`（贴在 tabbar 之上），按钮 44px。
- 出现/消失用 `--dur-3` 高度动画（不位移内容：用 `position: sticky` 而非插入文档流）。

---

## 17. 进度与仪表

- 容量条：4px（面板内 8px），轨 `--bg-sunken` + 1px 发丝，填充 `--brand`，**最小可见宽度 2px**（空池也要能看到"有一个填充"的存在），25/50/75 处可加 1px 刻度（`--line-strong` @55%）。
- 刻度只做"参考"，不做百分比文案；百分比由文字给出（`已用 451.6 MiB · 0.5%` + 右对齐 `共 91.2 GiB`）。
- 大数字：`.metric` = 28px 数字 + 13px 单位（`GiB`），基线对齐。

---

## 18. 无障碍清单（控件级，可验收）

| 项 | 要求 |
|---|---|
| 焦点可见 | 所有可交互元素有 `:focus-visible` 环（2px `--brand`，offset 1px），例外 0 |
| 触控目标 | ≥ 24×24（WCAG 2.2 底线）；手机端 ≥ 44×44 |
| 表单错误 | `aria-invalid` + `aria-describedby` **成对**出现；错误文案 `role="alert"` |
| 图标按钮 | 必须有 `aria-label`（中文动词短语） |
| 表格 | `<th scope>`；排序用 `aria-sort`；行选中 `aria-selected` |
| 菜单 | `role="menu"` + `menuitem` + roving tabindex + `Esc` |
| 对话框 | `role="dialog"` + `aria-modal` + 焦点陷阱（bits-ui 提供）+ 关闭后焦点归还 |
| 进度 | `role="progressbar"` + `aria-valuenow` + `aria-valuetext` |
| 动效 | `prefers-reduced-motion` 全覆盖（已实现，保留） |
| 对比度 | 正文 ≥ 4.5:1（见 `01-tokens.md` §1.4 实测表） |
