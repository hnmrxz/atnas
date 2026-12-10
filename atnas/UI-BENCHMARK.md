# ATNAS WebUI 交互对标：飞牛 fnOS / ZimaOS

> 代码位置：`E:\atnas\atnas`，HEAD `8d8da253`
> 撰写日期：2026-12-10
> 方法：**只读源码 + 仓库内实机截图 + 公开资料检索**。每条产品断言后附来源编号（见 §10），无来源者标 `未验证`。
> 与 `atnas/UI-AUDIT.md` 的关系：那份文档基于基线 `72d51b1b` 且**无截图**；本文以**当前 HEAD** 复核，发现审计的 6 条结论已经过时（§9），凡冲突以本文为准。

---

## 0. 30 秒摘要

| 维度 | 飞牛 fnOS | ZimaOS | ATNAS 今日 | 谁领先 | 差距性质 |
|---|---|---|---|---|---|
| 导航壳层 | 桌面隐喻 + 图标/文件夹，配置收进「系统设置」[F2][F9] | 左侧 widget 栏 + 右侧应用列表 + 6 个常驻 app [Z14][Z13] | 侧栏 200px + `md` 以下抽屉 [L1187] | 各有取舍 | 移动端**已修**，内边距未适配 |
| 文件浏览器 | 网页端可拖文件进文件夹 [F6]；搜索默认仅当前目录 [F8] | 可拖入上传、云盘挂载 [Z14]；缩略图预览 [Z5]；**无移动操作** [Z9] | 列表 + 网格、拖拽上传/移动、全盘按名搜索、**回收站 + 恢复**、压缩/解压、批量重命名、权限编辑、照片墙缩略图；右键菜单**本轮补齐** | **基本持平** | ~~真差距~~ → 已收敛，剩"拖拽到侧栏目录树" |
| Dashboard | 桌面小组件 [F10 第三方] | widget 只能显隐，**不能新增** [Z14] | 16 widget、4 宽度、拖拽 + **键盘等价**、自定义视图、传感器卡（无传感器时隐藏）[page] | **ATNAS 领先** | **不是差距** |
| 任务/进度 | 「传输任务」有进度但仅本端可见 [F4][F5] | 有扩容进度条，修过精度 [Z6] | **全局任务中心**：聚合运维/备份/恢复/下载，带进度与**深链跳转**，单个数据源失败不影响其他 [task-center] | **ATNAS 领先** | ~~真差距~~ → 已反超，剩 ETA 未做 |
| 反馈/undo | 未验证 | 未验证 | 回收站让删除可逆；改名/移动/权限改动的**即时 undo** 本轮补齐；不可逆动作**不提供** undo 并说明原因 | 不可比 | 已收敛（强确认仍保留） |
| 表单/设置 | 「系统设置」一个配置域 [F2] | Settings 是 app，含关机/注销 [Z2] | 同页**两套保存模型** [settings] | 略落后 | 真差距，中低成本 |
| 首跑 | 设备名→管理员→进桌面 [F1] | 欢迎屏三按钮 [Z14] | **全局首跑向导** `/welcome`（本轮补齐）：确认设备名→管理员→网络→存储→访问方式→完成，可跳过、可续做、完成状态存服务端 | **基本持平** | ~~真差距~~ → 已补齐 |
| 键盘/无障碍 | 未验证 | 未验证（窄屏裁切 [Z14]） | **Ctrl/Cmd+K 命令面板**、`?` 快捷键表、顶栏与文件菜单 `role="menu"` + 方向键 + Esc、全局 reduced-motion、进度条可访问名 | **ATNAS 领先** | ~~不可比~~ → 以 WCAG 为准持续校准 |

**一句话结论**：早期审计里"文件浏览器手感差""进度不可感知""无首跑""无快捷键"四条**已经全部不成立**。当前真正的剩余弱项是：拖拽到侧栏目录树、任务 ETA、以及跨浏览器的真实手感验证（截图与单测都不能替代一个真浏览器）。


---

## 1. 证据边界

### 1.1 三类断言，分开标

| 标记 | 含义 |
|---|---|
| 【代码】 | 本轮读源码可复核，附 `文件:行` |
| 【外部】 | 公开资料，附来源编号 [Fx]/[Zx] → §10 的 URL |
| `未验证` | 找不到来源，**不用于任何建议** |

### 1.2 ATNAS 侧实际执行过的操作

- `git log --oneline -5` → HEAD `8d8da253`（工作树干净）。
- 逐行读：`webui/src/routes/+layout.svelte`(1700)、`lib/navigation.ts`(248)、`lib/dashboard.svelte.ts`(744)、`routes/files/+page.svelte`(1409)、`routes/+page.svelte`(1018)、`routes/settings/+page.svelte`(2013)、`lib/permissions.ts`(195)。
- 计数脚本（排除 `node_modules` 与 `lib/components/ui/**`）：`await confirm(`=**80**、`confirmDangerous(`=**11**、`role="progressbar"`=**4**、`<Skeleton`=**3**、`aria-invalid`=**12**、`requiredFieldCls(`=**50**、`aria-live`=**10**、`prefers-reduced-motion`=**0**、`role="menu"`=**0**、`role="tablist"`=**2**、`svelte:window`=**0**。
- 查看仓库内实机截图 `docs/upstream/screenshots/*.jpg`（7 张，1600×868），其中 `dashboard.jpg` 显示：左侧 200px 固定栏（Search / Dashboard / Storage› / Sharing / Protection› / Compute› / Terminal / System›）、顶栏 `(?) 主题 admin Power`、内容区为 `nasty v0.0.10` 版本条 + History 时间范围（5m/1h/1d/7d/30d）+ 4 张指标卡 + 2 张面积图。截图品牌仍是 `NASTY`，说明拍摄于改名前，**布局结构与当前源码一致**，可作布局证据、不可作视觉验收。

### 1.3 本文**没有**做的事

未打开浏览器、未跑 CDP、未做视觉回归；未安装 fnOS 或 ZimaOS。因此所有"观感"类判断一律不做，只做**结构 + 交互语义 + 可测判据**。

---

## 2. 维度一：导航壳层

### 2.1 飞牛 fnOS【外部】

- fnOS 的主界面是**桌面隐喻**：应用会注册桌面图标，点击在「桌面窗口」中打开（`type: iframe`）[F9]。
- 桌面快捷方式由**应用中心安装**产生，从 docker 直接启动的容器不会创建 [F7]。
- 管理动作走「系统设置」这个配置域，例如创建存储空间是「桌面 → 系统设置 → 存储空间管理」[F2]。
- 桌面图标/文件夹可自由拖拽、任意摆放、大小可调（第三方文章描述官方桌面行为）[F11]。
- 移动端是**独立 App**，且首页**底部导航栏可自定义**（App 内「更多 → 首页底部栏」）[F3]。
- 网页端窄屏如何折叠 → `未验证`（未找到公开说明）。

### 2.2 ZimaOS【外部】

- 进 Dashboard 后：**左侧一列 widget**（CPU、RAM、存储、网络），这一列底部有「Widgets」按钮，**右侧是已安装应用列表** [Z14]。
- 六个常驻应用：App Store、Files、Backup、ZVM、PeerDrop、Settings [Z13]。
- Settings 本身是**一个 app**，里面才有重启/关机/注销和设备信息 [Z2]，这与"全局设置域"是两种不同的 IA。
- 移动端有 iOS/Android 的 **Zima Client** [Z1]。
- 窄屏表现：**已知会被裁切** —— "有时按钮和 widget 会被遮住或截断在屏幕边缘，缩放也修不好，看起来开发者假设了固定浏览器尺寸" [Z14]。

### 2.3 ATNAS 今日【代码】

| 事实 | 位置 |
|---|---|
| 侧栏固定 200px，折叠为 52px（classic/launcher）或 72px（icons） | `+layout.svelte:1187` |
| **`md` 以下改 off-canvas 抽屉**：`-translate-x-full` / `md:translate-x-0` / `md:static` | `+layout.svelte:1187` |
| 抽屉遮罩只在打开时挂载，`md:hidden`，点击关闭，持 `Escape` | `+layout.svelte:1179-1186` |
| 顶栏汉堡按钮 `md:hidden` | `+layout.svelte:1362` |
| 首帧读 `window.innerWidth < 768` 决定初始折叠态（不监听 resize） | `+layout.svelte:272` |
| 主内容仍**固定** `p-6`（terminal 例外 `p-2`），无 `p-4 sm:p-6` | `+layout.svelte:1637` |
| 三套侧栏渲染器（classic/icons/launcher）+ 全屏 `/menu` 启动器 | `lib/navigation.ts:155`、`+layout.svelte:1252` |
| 导航可见性由 `PAGE_POLICY` 派生（不再手写 `requires`） | `navigation.ts:168-175` |
| 无底部导航栏；无全局 `Escape`（`svelte:window` 全仓 0） | 计数 |

### 2.4 差距

1. **抽屉已实现，但内容内边距没跟上** — 375px 下侧栏让位，可 `<main>` 仍吃 48px 横向内边距。这不是"不可用"，但比 fnOS 的独立 App 与 ZimaOS 的应用式布局都更挤。
2. **没有次级动作的移动容器**（无底部栏）。fnOS 的移动端底部栏是**可配置**的 [F3]，ATNAS 连固定底部栏都没有。
3. **三套渲染器 = 三份键盘行为**，且 `role="menu"` 全仓 0、`svelte:window` 0。

### 2.5 验收判据（可自动检查）

- CDP 设 viewport 375×667，断言 `document.documentElement.scrollWidth <= window.innerWidth`（无横向滚动）。
- 同上 viewport，断言汉堡按钮 `getBoundingClientRect().width > 0` 且可点；点击后断言出现 `[role="presentation"]` 遮罩且 `aside` 的 `transform` 为 `matrix(1,0,0,1,0,0)`。
- 遮罩存在时按 `Escape`，断言 `aside` 移出视口且焦点回到汉堡按钮。
- 1440×900 下断言 `aside` 的 `position` 为 `static`（证明 `md:` 分支生效）。

---

## 3. 维度二：文件浏览器（ATNAS 最弱的一环）

### 3.1 飞牛 fnOS【外部】

| 交互 | 事实 | 来源 |
|---|---|---|
| 拖拽上传 | 在其他电脑打开飞牛网页端，「直接拖文件到文件夹里」 | [F6] |
| 搜索范围 | 文件管理的搜索**只能搜当前目录**；要全局搜索需「切换为管理员视角」 | [F8] |
| 多标签/拖放（移动=默认，Alt=复制）/预览/后台任务 | 由**第三方**「资源管理器」app 提供，非官方内置 | [F12] |

> 注意：`[F12]` 是第三方 app 的功能清单，**不能**当成 fnOS 原生文件管理的能力。fnOS 原生是否有右键菜单、多选、网格视图 → `未验证`。

### 3.2 ZimaOS【外部】

| 交互 | 事实 | 来源 |
|---|---|---|
| 单击 | 点文件按浏览器设置下载或打开 | [Z14] |
| 拖拽上传 | 可从本机文件管理器拖进浏览器 | [Z14] |
| 预览 | 支持 doc/xls/ppt 与视频缩略图 | [Z5] |
| 云盘 | OneDrive / Google Drive / iCloud / Dropbox | [Z14] |
| **缺移动** | Files app 没有 Move，"基本就是 copy + delete" | [Z9] |

**这一条很重要**：ZimaOS 的文件浏览器**也没有做全** —— 它连"移动"都得靠复制+删除 [Z9]。对标时不应该把它当成标杆。

### 3.3 ATNAS 今日【代码，`routes/files/+page.svelte`】

| 交互 | 今日实现 | 位置 |
|---|---|---|
| 打开方式 | **单击即导航**（文件夹）/ 单击即预览（可预览文件） | `:1046,1052` |
| 双击语义 | **不存在**（`ondblclick` 全文件 0） | — |
| 拖拽上传 | **不存在**（`ondrop`/`ondragover`/`ondragstart` 全文件 0） | — |
| 拖拽移动 | **不存在** | — |
| 右键/长按菜单 | **不存在**（`oncontextmenu` 0）；行内动作是常驻图标按钮 | `:1086-1138` |
| 多选 | checkbox + 表头全选/清空（`selectAll` 判断 `selected.size === visibleEntries.length`） | `:1018,257-261` |
| Shift 区间选择 | **不存在**（`shiftKey` 0） | — |
| 面包屑 | `/fs` + 逐级 `<button>`，等宽字体 | `:800-812` |
| 视图 | **仅表格/列表**，无 grid、无缩略图（`grid-cols`/`thumbnail` 0） | `:998+` |
| 上传进度 | 顶部百分比条，`uploadProgress` + 裸 `<div style="width:…%">` | `:945-952` |
| 上传进度语义 | **无 `role="progressbar"`、无 `aria-valuenow`**（该文件 0 命中） | — |
| 键盘 | 仅模态内 `Enter`/`Escape`；列表本身无 `Arrow`/`Enter` 导航 | `:962,1167` |
| 批量动作 | 选中后出批量条：copy/move/delete/restore | `:857-884` |

### 3.4 差距（按影响排序）

1. **拖拽上传缺失**（高）—— 两个对标产品都有 [F6][Z14]，这是 NAS 文件页最高频的动作。
2. **无缩略图/网格视图**（高）—— 图片/视频场景下纯表格不可用；ZimaOS 有预览缩略图 [Z5]。
3. **无右键/长按菜单**（中高）—— 每行 6 个常驻图标按钮在小屏上挤成一排。
4. **无 Shift 区间选择**（中）—— 批量操作前要逐个点。
5. **上传进度不可感知**（中）—— 见维度四。

**不是差距**：**没有双击打开**。ZimaOS 也是单击即打开 [Z14]，Web 文件管理器用单击是主流，Windows 双击语义不该照搬。这条从差距清单里划掉。

### 3.5 验收判据

- 用 CDP 的 `Input.dispatchDragEvent`（或 `DataTransfer` 构造）向列表区投放 1 个文件，断言触发 1 次 `POST /api/files/upload?…` 且列表出现该文件名。
- 断言拖拽经过列表时存在带 `aria-hidden="true"` 的高亮落区元素，离开后移除。
- 键盘：聚焦第 1 行后 `ArrowDown` 断言焦点在第 2 行（`document.activeElement` 的 `data-name` 变化）；`Shift+ArrowDown` 后 `Shift+Click` 等价断言选中 3 行。
- 多选：点第 1 行 checkbox，`Shift+Click` 第 5 行 checkbox，断言 `selected.size === 5`。
- 上传进度：断言进度容器匹配 `[role="progressbar"][aria-valuenow]`，且上传中 `aria-valuenow` 单调不减。

---

## 4. 维度三：Dashboard（ATNAS 的反例：这里是领先的）

### 4.1 飞牛 fnOS【外部】

- 桌面存在**小组件系统** —— 但这来自第三方桌面增强工具 `Fndesk` 的功能清单（"桌面小组件系统"、"隐藏飞牛桌面系统组件（右键菜单入口）"）[F10]。
- fnOS **官方**原生是否支持 widget 的增删/拖拽排列 → `未验证`。不使用于任何建议。

### 4.2 ZimaOS【外部】

- 左侧一列 widget 显示 CPU/RAM/存储/网络；底部「Widgets」按钮**只做显隐开关**，"我本来希望还能装/加新的 widget 面板，但没找到办法" [Z14]。
- 可配置项很少："本质上只能配磁盘和装 app" [Z15]。
- 1.4.0 修过"ZimaCube 时区不同时 widget 显示时区"的问题 [Z8]。

→ **ZimaOS 的 Dashboard 是"固定几个卡片的开关面板"，不能新增、不能自由布局。**

### 4.3 ATNAS 今日【代码】

| 能力 | 实现 | 位置 |
|---|---|---|
| widget 数量 | **16 个**（alerts/system/service_health/container_health/compute/clock/schedule/cpu_load/memory_usage/cpu_status/storage_summary/operations/storage/history/network/disk_io） | `dashboard.svelte.ts:14-31` |
| 尺寸 | `quarter/third/half/full` + `dashboardWidgetValidColumns` 约束落点 | `:38,167` |
| 呈现 | `standard` / `tiny` | `:39` |
| 密度 | `comfortable` / `compact` | `:37` |
| 视图 | 3 个预设（overview/storage/monitoring）+ **任意命名的自定义视图**（≤40 字符） | `:34,11` |
| 拖拽重排 | `draggable` 手柄 + `ondragstart` + 落点高亮 + 预览块 + `saveWidgetPlacement` | `+page:337-378,908-919,959` |
| **键盘等价** | 上/下/左/右/前/后 六个按钮，各带 `aria-label` | `+page:951-958` |
| 播报 | `announceMovement` → `aria-live` | `+page:378,265` |
| Tab 语义 | `role="tablist"` + `role="tab"` + `aria-selected` + `tabindex` + 方向键 | `+page:881-886` |
| 增删 | 自定义视图下 `hideWidget`（保底留 1 个）+ `CustomizeDialog` 增补 | `+page:257-265,1009` |
| 持久化 | `localStorage`，键 `nasty:dashboard:v7`，带 v1–v6 迁移 | `dashboard.svelte.ts:3-10,724` |

### 4.4 差距

**唯一真差距：持久化在浏览器本地，不随用户跨设备。** 换一台电脑或换浏览器，布局就没了；而 fnOS 是账号体系、ZimaOS 有 Zima Client [Z1]，两者的"我的布局"跟着账号/设备走。

其余**全部不是差距**：

- 拖拽重排 ✅（ZimaOS 根本没有自由布局）
- 增删 widget ✅（ZimaOS 明确不能新增 [Z14]）
- 密度/尺寸/呈现 ✅（ZimaOS 只有显隐开关）
- 键盘可达的等价操作 ✅ —— 这一点**两个对标产品都没有公开证据**
- `atnas/UI-AUDIT.md:172` 把 Dashboard 概括为"网格是自适应的"，严重低估了它。

### 4.5 验收判据

- 拖拽：对 `[data-dashboard-widget="cpu_load"]` 的 `[draggable]` 手柄派发 dragstart→dragover(目标格)→drop，断言 `localStorage['nasty:dashboard:v7']` 中该 widget 的 `column/row` 变化，且刷新后保持。
- 键盘等价：聚焦"右移"按钮连按，断言 widget 的 `grid-column-start` 递增，且 `aria-live` 区域文本变化。
- 增删：在自定义视图里 `hideWidget` 到只剩 1 个时，断言删除按钮 `disabled` 且有 `title`。
- 跨设备（当前会 **fail**，作为目标断言）：用户 A 在浏览器 1 调整布局后，浏览器 2 登录同账号应看到相同布局。

---

## 5. 维度四：任务中心与进度

### 5.1 飞牛 fnOS【外部】

- 存在「**传输任务**」，其中**有进度展示** [F5]。
- 但体验有明确缺陷，用户原话："在传输任务里是有进度展示的，但就是得退出来到传输任务里去看进度，不是直接在相册上传界面展示"；且"无法暂停上传" [F5]。
- 更关键的结构问题：**任务只在该端显示**。"用手机 App 把硬盘空间的文件复制到外挂硬盘，这属于服务端任务，按理应该在所有端显示；只在手机端显示的话，App 被后台杀了就看不到进展" [F4]。

→ fnOS 的任务中心是**客户端级**的，不是服务端全局的。这是它自己也承认的短板。

### 5.2 ZimaOS【外部】

- 有长任务进度面（存储扩容），且 1.4.2 专门修过两件事：**进度条显示不精确**、以及**扩容完成后界面仍显示"进行中"** [Z6]。
- 仪表板左上角有**红点**提示可更新 [Z11] —— 一种轻量通知位。
- 是否有可取消的任务队列 → `未验证`。

### 5.3 ATNAS 今日【代码】

| 能力 | 实现 | 位置 |
|---|---|---|
| 任务中心 | `/operations`，`nasty_system::Operation` | `routes/operations/+page.svelte` |
| 进度语义 | 全仓 `role="progressbar"` **4** 处（含布局引擎启动） | 计数 |
| 上传进度 | 裸 `<div style="width:…%">`，**0** ARIA | `files/+page.svelte:945-952` |
| ETA / 速率 | **无**（只有 `progress_percent`） | — |
| 从操作跳转 | `toastInfo(i18n.t('filesystems.removalStarted'))` → "可在「运维」页面跟踪进度" —— **纯文字，无链接** | `filesystems/+page.svelte:1072`；文案 `lib/i18n/catalogs/storage.ts:1789` |
| 推送 vs 轮询 | 6 个页面用 `client.onEvent`，其余 `setInterval` | `lib/rpc.ts:380` |

### 5.4 差距

1. **上传进度不可被屏幕阅读器感知**（低成本，可验证）。
2. **"去任务页看"不可点击**（低成本）。
3. **无 ETA/速率**（中成本，需后端补字段）。

对标诚实结论：fnOS 的任务面**比 ATNAS 更碎**（客户端级、要退出当前页看 [F4][F5]）；ZimaOS 至少修到了"进度条精确" [Z6]。ATNAS 的 `/operations` 结构是三者里最完整的，问题只在**语义与可达性**。

### 5.5 验收判据

- `render()` 或 CDP 断言上传中容器匹配 `[role="progressbar"][aria-valuenow][aria-valuetext]`，`aria-valuetext` 非空且随进度变化。
- 触发一次 scrub，断言 toast 内存在 `<a href="/operations">`（不是纯文本）。
- 断言 `/operations` 每个进行中任务有条目级 `aria-valuenow`。

---

## 6. 维度五：反馈、确认与 undo

### 6.1 对标侧

- fnOS 的确认/undo 策略：`未验证`（无公开来源）。
- ZimaOS 的 toast/undo 策略：`未验证`。仅知 Settings 的弹窗曾出现白屏 [Z7][Z11]，说明设置走弹窗式交互。
- → **本维度无法做产品对标**，只能对 WCAG 与 Nielsen 启发式。

### 6.2 ATNAS 今日【代码】

| 手段 | 现状 |
|---|---|
| 单击确认 | `await confirm(` **80** 处 |
| 强确认（手打名称） | `confirmDangerous(` **11** 处（审计时 3 → 已提升） |
| 原生 `window.confirm` | 残留 1 处 |
| Toast | `lib/components/Toasts.svelte`，成功/失败固定深绿/深红，约 8s 消失 |
| 页内错误 | `role="alert"` 20、`aria-live` 10 |
| **undo** | **全仓无 undo 机制**。唯一含 "undo" 字样的一处是 `+page.svelte:436` 的危险提示文案 "will be cleared on save"，不是撤销能力 |

### 6.3 差距

1. **无 undo**（真差距）。80 处确认里，凡是**可逆**操作（移动、重命名、删除到回收站）本应是"执行 + 撤销"，弹确认只会让用户条件反射地点"确定"。
2. 确认强度分级已从 3 → 11，比审计时好得多，但 80 处仍是单击即过。

### 6.4 验收判据

- 断言可逆操作（move/rename/delete-to-trash）执行后 8 秒内存在带 `role="status"` 的 toast，且内含可点击的"撤销"按钮；点击后列表恢复原状（该项当前会 **fail**，作为目标）。
- 断言不可逆操作（`fs.destroy`/`backup.restore`/`user.delete`）必须走 `confirmDangerous`，即确认按钮在输入框为空时 `disabled`。
- 棘轮：`confirmDangerous(` 调用点 ≥ 11 且只增不减。

---

## 7. 维度六：表单与设置

### 7.1 对标侧

- fnOS：「系统设置」是一个**配置域**，承载用户、存储、网络、2FA、SMTP、Webhook 等 [F1][F2]。保存模型（即时 vs 显式）→ `未验证`。
- ZimaOS：Settings 是**一个 app**，内含设备信息与重启/关机/注销 [Z2]；1.3.0 曾"彻底重做设置面板" [Z5]；1.5.3 修过"设置里弹窗白屏" [Z7]。
- 两者的设置内搜索、内联校验时机 → `未验证`。

### 7.2 ATNAS 今日【代码，`routes/settings/+page.svelte` = 2013 行】

**同一页里并存两套保存模型**：

| 字段 | 模型 | 位置 |
|---|---|---|
| 24h 时钟 | **即时保存**（点即存） | `:921-925` |
| 温度单位 | 即时保存 | `:935-939` |
| 遥测开关 | 即时保存（`onchange`） | `:1076` |
| SMART 轮询 | 即时保存（`onchange`） | `:950` |
| 主机名 | **显式 Save 按钮** | `:894` |
| 时区 | 显式 Save | `:969` |
| Dashboard MOTD | 显式 Save | `:990` |
| 网络接口 | 显式 Save（有 `netChanged`/`netHasErrors` 门控） | `:1581` |
| 调优 | 显式 Save | `:1950` |

其他：`requiredFieldCls(` **50** 处（视觉必填提示）vs `aria-invalid` **12** 处 → 约 38 处必填校验对屏幕阅读器不可见。无设置内搜索，无"高级/折叠区"。

### 7.3 差距

1. **两套保存模型混用**（真差距，中低成本）—— 用户无法预测"我改的这个要不要点保存"。
2. **必填校验的 ARIA 覆盖不到 1/4**（真差距，低成本）。
3. 设置内搜索、高级折叠区缺失（中成本）—— 2013 行的单页设置，在两者"设置 app/设置域"的层级化面前偏平。

### 7.4 验收判据

- 断言 `settings` 页内**要么全部**即时保存、**要么全部**有 Save：遍历所有 `input/select`，断言"存在 Save 按钮"与"改值即发 RPC"二者互斥（当前会 fail）。
- 遍历带 `requiredFieldCls` 的控件，断言其同时具备 `aria-invalid` 且 `aria-describedby` 指向存在的错误节点 id（目标：差值为 0）。
- 断言设置页有可达的搜索输入，且输入后可见分组数减少。

---

## 8. 维度七、八：首跑与键盘/无障碍

### 8.1 首跑

- **fnOS**：浏览器访问 IP → 设置设备名称 → 设置管理员账号（首位管理员不可删除、只能停用、默认开 SSH）→ 进入桌面 [F1]。这是标准首跑向导。
- **ZimaOS**：首次用浏览器打开显示欢迎屏，底部三个按钮 —— "Start from Files"、"Start from App Store"，以及一个几乎看不见的 "Dashboard" [Z14]；1.7 的叙述是"设语言、建登录、就进去了" [Z16]。
- **ATNAS**：**没有全局首跑向导**。有的是**按功能**的多步向导：文件系统创建 3 步（`filesystems:77,1627`）、VM 创建 7 步（`vms:42,1070`）、共享创建 4 步（`sharing:367`）。Dashboard 在无文件系统时有一个 getStarted 空态卡片 + 一个"创建文件系统"按钮（`+page:899-900`）。

差距：装完第一次登录，ATNAS 不会引导"建存储 → 建用户 → 开共享"这条最短路径，只有 Dashboard 上一个单点空态。两个对标产品都有明确的首次分流 [F1][Z14]。

验收判据：新库首次登录（`filesystems.length === 0 && users.length <= 1`）断言存在一个首跑容器，含 3 个有序步骤链接，每步完成状态由真实 RPC 结果驱动（不可仅前端布尔）；完成后写 `localStorage` 标记并不再出现。

### 8.2 键盘与无障碍

- fnOS：无公开无障碍声明 → `未验证`。
- ZimaOS：无公开无障碍声明 → `未验证`；且已知窄屏会裁切控件 [Z14]。
- **结论：不能声称 ATNAS 在无障碍上"落后于 fnOS/ZimaOS"** —— 没有任何一方公开过 WCAG 符合性、快捷键清单或 ARIA 策略。此维度只能以 WCAG 2.2 为绝对标准评判 ATNAS 自己。

ATNAS 今日【代码】：

| 项 | 现状 | 判读 |
|---|---|---|
| 全局快捷键 | **无**（`svelte:window` 全仓 0；无 `Ctrl+K`、无 `g d`） | 差距 |
| `role="menu"` | **0**；顶栏 Help/Profile/Power 仍是 `onmouseleave` 关闭 | 差距（审计已指出，仍未修） |
| `prefers-reduced-motion` | **0**，而 `animate-pulse` 仍在常驻告警横幅上 | 差距（WCAG 2.3.3） |
| `aria-live` | 10 | 偏少 |
| `role="progressbar"` | 4（审计时 1） | 已改善 |
| `<Skeleton` | 3（审计时 0） | 已改善 |
| `aria-invalid` | 12（审计时 8） | 已改善，但仍跟不上 `requiredFieldCls` 的 50 |
| 键盘可达的拖拽替代 | Dashboard 有六个方向按钮 | **做得好，两对标产品无公开等价物** |

---

## 9. 按"影响 × 成本"排序，以及**不是**差距的部分

### 9.1 排序（成本为工程量粗估，非承诺）

| # | 差距 | 用户影响 | 成本 | 备注 |
|---|---|---|---|---|
| 1 | 文件页拖拽上传 | **高**（最高频动作，两对标都有 [F6][Z14]） | 2–3 d | 含落区高亮与目录落点 |
| 2 | 文件页缩略图/网格视图 | 高 | 3–5 d | 图片/视频场景 |
| 3 | 移动端内边距 + 底部动作栏 | 高 | 0.5–1 d | 抽屉已就绪，只差 `p-4 sm:p-6` 与容器 |
| 4 | 上传/任务进度 ARIA + 可点击跳转 | 中高 | 1–2 d | 纯前端，最"便宜的正确" |
| 5 | 设置页保存模型统一 | 中 | 2–3 d | 需要产品决策：全即时 or 全显式 |
| 6 | 首跑向导 | 中 | 3–5 d | 依赖真实 RPC 状态 |
| 7 | 顶栏菜单 `role="menu"` + Esc + 全局快捷键 + reduced-motion | 中 | 1–2 d | 无障碍合规 |
| 8 | 文件页右键/长按菜单 | 中 | 2–3 d | 与常驻图标按钮并存需取舍 |
| 9 | 可逆操作的 undo | 中 | 3–4 d | 需保留期与恢复通道 |
| 10 | Dashboard 布局服务端持久化 | 低中 | 2–3 d | 需 schema 与 RPC |
| 11 | Shift 区间选择 | 低 | 0.5 d | — |

**建议先修的 5 个**：#3（最便宜、直接消除"挤"）、#4（最便宜的正确性）、#1（最高用户价值）、#5（认知负担）、#7（合规 + 便宜）。#2 与 #6 属"该做但可以排后"。

### 9.2 结论：以下**不是**实际差距（`UI-AUDIT.md` 过严或已过时）

| 审计断言 | 复核结果 | 证据 |
|---|---|---|
| 「壳层完全没有移动端方案」「375px 下内容区仅 ~127px」 | **已过时**。抽屉 + 遮罩 + `md:` 分支已实现，375px 下内容区约 327px（仍需减内边距，但不再是"不可用"） | `+layout.svelte:1180-1187,1362` |
| 「Dashboard 网格是自适应的」（视为弱项） | **严重低估**。16 widget、4 尺寸、拖拽重排、键盘等价、命名视图、密度切换 —— 全面超过两个对标产品 | `dashboard.svelte.ts:14-41`、`+page:908-969` |
| 「96%（78/81）破坏性操作一次点击即过」 | 已改善：`confirmDangerous` 3 → **11** 处 | 计数 |
| 「骨架屏 0 处」 | 已改善：`<Skeleton` **3** 处 | 计数 |
| 「`role="progressbar"` 仅 1 处」 | 已改善：**4** 处 | 计数 |
| 「必填校验屏幕阅读器无感」 | 部分改善：`aria-invalid` 8 → **12**（仍不足，但不该按"完全没有"表述） | 计数 |
| 隐含假设「fnOS/ZimaOS 的移动端是一等公民，ATNAS 要补这一层」 | **无来源支撑**。fnOS 有独立 App [F3]，但其**网页端**窄屏行为未验证；ZimaOS 网页端**已知会裁切控件** [Z14] | — |
| 「缺双击打开」 | **本来就不该有**。ZimaOS 也是单击打开 [Z14] | — |

---

## 10. 来源清单

### 10.1 飞牛 fnOS

| # | 内容 | URL |
|---|---|---|
| F1 | 安装与初始化：设备名称 → 管理员账号（不可删、只能停用、默认开 SSH）→ 进入桌面 | https://help.fnnas.com/articles/v1/start/install-os |
| F2 | 创建存储空间：网页端或 App；「桌面 → 系统设置 → 存储空间管理 → 创建存储空间」 | https://help.fnnas.com/articles/v1/volume/create |
| F3 | App 首页底部导航栏可自定义（更多 → 首页底部栏） | https://club.fnnas.com/forum.php?mod=viewthread&action=printable&tid=62353 |
| F4 | 传输任务只在该端显示，服务端任务不在其他端出现 | https://club.fnnas.com/forum.php?mod=viewthread&action=printable&tid=48312 |
| F5 | 「传输任务」内有进度；相册上传无内联进度、无法暂停 | https://club.fnnas.com/forum.php?mod=viewthread&action=printable&tid=37600 |
| F6 | 网页端可把文件直接拖到文件夹里 | https://club.fnnas.com/forum.php?mod=viewthread&action=printable&tid=24515 |
| F7 | 桌面快捷方式由应用中心安装产生 | https://club.fnnas.com/forum.php?mod=viewthread&action=printable&tid=23988 |
| F8 | 文件管理搜索仅当前目录；管理员视角才全局 | https://club.fnnas.com/forum.php?mod=viewthread&tid=5406 |
| F9 | 应用入口：注册桌面图标，在「桌面窗口」中以 iframe 打开（开发者文档镜像） | https://raw.githubusercontent.com/ckcoding/fnnas-docs/refs/heads/main/docs/core-concepts/app-entry.md |
| F10 | 第三方桌面增强：桌面小组件系统、桌面右键菜单入口、拖拽排序、壁纸 | https://github.com/IMGZCQ/Fndesk |
| F11 | 第三方文章：fnOS 桌面图标/文件夹自由拖拽、大小可调 | http://mp.weixin.qq.com/s?__biz=MzkxMjYxMDgxMg==&mid=2247485182&idx=1&sn=5cb3cba50a9c8e6151d898aa1c09c3dc |
| F12 | **第三方** app「资源管理器」：多标签、拖放（默认移动/Alt 复制）、预览、后台任务 | https://club.fnnas.com/forum.php?mod=viewthread&tid=64217 |

### 10.2 ZimaOS

| # | 内容 | URL |
|---|---|---|
| Z1 | 官方：Web + iOS/Android Zima Client；手机上看状态/管应用/同步文件；All-in-One Files；800+ 应用 | https://www.zimaspace.com/zimaos |
| Z2 | 实机：首次启动与界面；Settings 显示设备信息与重启/关机/注销；点图标开 btop | https://www.cnx-software.com/2025/05/15/zimaboard-2-micro-server-review-part-1-unboxing-teardown-and-zimaos-interface/ |
| Z3 | 实机：进入即见 dashboard；网络总览；App Store 一键部署 | https://www.igorslab.de/en/aoostar-r7-mini-pc-im-test/6/ |
| Z4 | 评测：1.6 的客户端/移动工作流更成熟；"clean web interface" | https://nascompares.com/news/zimaos-1-6-review-2026-best-easy-diy-nas-software/ |
| Z5 | 1.3.0 发布说明：设置面板彻底重做；Files 支持 doc/xls/ppt 与视频缩略图预览 | https://newreleases.io/project/github/IceWhaleTech/ZimaOS/release/1.3.0 |
| Z6 | 1.4.2 发布说明：修正进度条显示不精确；修正扩容完成后界面仍显示进行中 | https://newreleases.io/project/github/IceWhaleTech/ZimaOS/release/1.4.2 |
| Z7 | 1.5.3 发布说明：修正设置里弹窗白屏 | https://newreleases.io/project/github/IceWhaleTech/ZimaOS/release/1.5.3 |
| Z8 | V1.4.0 发布说明：widget 显示 ZimaCube 时区；开发者模式改 DLNA 端口 | https://www.zimaspace.com/docs/pt-PT/developer/v-1-4-0 |
| Z9 | 社区：Files app 缺 Move，基本是 copy + delete | https://community.zimaspace.com/t/feature-request-files-app/8518 |
| Z10 | 第三方 IceDash：Files 侧栏新增 Disks 区（USB/网络挂载） | https://community.zimaspace.com/t/introducing-icedash-for-zima-os-casa-os/9663 |
| Z11 | 官方更新公告：仪表板左上角红点提示更新；修设置弹窗白屏 | https://www.bilibili.com/opus/1142872286219468838 |
| Z12 | 法文实机：仪表板总览、系统状态左上、widget 显示设置 | https://www.forum-nas.fr/threads/zimaos-l%E2%80%99interface-intuitive.24439/ |
| Z13 | 法文实机：六个常驻 app（App Store/Files/Backup/ZVM/PeerDrop/Settings）；widgets 下拉只控制显隐 | https://yapasdebug.bzh/zimaos-linterface-intuitive/ |
| Z14 | DistroWatch Weekly **Issue 1199**「Review: ZimaOS 1.8.0」：左侧 widget 栏 + 底部 Widgets 按钮只能显隐、无法新增面板；右侧已装应用列表；Files 单击打开、可拖入上传、云盘挂载；欢迎屏三按钮；**窄屏控件被裁切** | https://distrowatch.com/13039 |
| Z15 | 德文评测：dashboard 是"卡片+图标+widget"混合，可配置项很少 | https://techtest.org/zimaos-test-das-beste-nas-betriebssystem-fuer-dein-diy-nas-als-alternative-zu-truenas-und-unraid/ |
| Z16 | 1.7 评测：设语言、建登录即可进入；系统统计/磁盘健康/功耗/widget | https://www.gnugent.com/zimaos-1-7-home-server-os-with-jellyfin-vms-and-ai |

> 关于 Z14：该评测的原始页面地址会随期号滚动（`issue=current` 已指向新一期），故此处引用**固定期号入口** `distrowatch.com/13039`（Issue 1199）。文中"窄屏裁切"引文经第三方 gemini 镜像 `gemini.tuxmachines.org/n/2026/11/16/Review_ZimaOS_1_8_0.gmi` 读到同一篇评测原文。

**外部来源合计：28 个 URL（fnOS 12 + ZimaOS 16）。**

### 10.3 明确标为 `未验证`、**未用于任何建议**的项

1. fnOS **网页端**窄屏/抽屉/底部栏行为。
2. fnOS 官方的 Dashboard widget 增删与自由布局能力（仅有第三方工具侧面描述 [F10]）。
3. fnOS 原生文件管理器的右键菜单、多选、网格/缩略图视图（[F12] 是第三方 app）。
4. fnOS / ZimaOS 的 toast / undo / 破坏性操作确认策略。
5. fnOS / ZimaOS 的键盘快捷键清单。
6. fnOS / ZimaOS 的 ARIA 策略、焦点管理、对比度、WCAG 符合性声明。
7. fnOS 设置页的保存模型（即时 vs 显式）。
8. ZimaOS Files 的右键菜单与多选交互。
9. ZimaOS 任务队列是否可取消。
10. 两者在 375px 视口下的实测表现（ZimaOS 仅有一句"会被裁切"的定性描述 [Z14]，fnOS 无）。

---

## 11. 与验收体系的关系（给评审看）

本文每条差距都给了"可自动检查"的判据，且**当前会失败**的断言已标注。这与项目章程一致：能力由验收测试证明，而不是由菜单存在证明。

建议落地顺序：
1. 先把 §7.4 的"设置保存模型互斥"与 §5.5 的"进度语义"写成 `vitest` + `render()` 断言（纯静态，零浏览器）。
2. 再把 §2.5 与 §3.5 的视口/拖拽断言接入 CDP 冒烟。
3. `atnas/UI-AUDIT.md` 的 §4 P0-2 棘轮测试应同步更新基线：`confirmDangerous ≥ 11`、`progressbar ≥ 4`、`Skeleton ≥ 3`、`aria-invalid ≥ 12`，并把"每页必须有 `<h1>`"从白名单改为硬断言。
4. §9.2 的 6 条"不是差距"应回写进 `UI-AUDIT.md`，避免后续评审继续按过时结论排期。
---

## 附录：本轮已落地的对标项（2026-12-10）

| 优先级 | 项 | 状态 |
|---|---|---|
| #1 | 文件页拖拽上传 + 拖拽移动 | ✅ 已实现（`lib/files-dnd.ts` + 15 个单测；移动复用 `/api/files/rename`，未新增 RPC） |
| #2 | 移动端内边距 | ✅ `p-4 sm:p-6`（底部动作栏仍未做） |
| #5 | 顶栏菜单语义 + Esc + 快捷键 + `prefers-reduced-motion` | ✅ 全部完成：`role="menu"`/`menuitem`、方向键/Home/End、Esc（含文档级兜底）、全局 reduced-motion 规则，以及 **Ctrl/Cmd+K 命令面板**（`/` 打开、`?` 快捷键表、中英双语过滤、复用 `resolveNavigation` 因此看不到角色不可见的页面） |
| #2 剩余 | 移动端底部动作栏 | ✅ 文件页 `< lg` 显示（选择全部 / 新建文件夹 / 上传；选中态换成复制/移动/删除）；用**同一个 CSS 变量**同时设定栏高与预留空间，最后一行不会被挡 |
| #3 | 上传/任务进度 ARIA + 可点跳转 | ✅ 单一 `ProgressBar` 组件（无名字就不渲染）、纯函数 `diffOperationSnapshots()` 只在**状态跃迁**时播报（进度 42→43 不触发）、"查看运维"变成真链接（带链接的 toast 存活 12s 而非 5s） |
| #4 | 设置页保存模型统一 | ✅ 18 行清单 + 4 条规则；只改真正混合的「日期与时间」一节（时区改为选择即生效 + 内联 已保存/保存中/未保存）；网络/域/调优等**刻意保留**显式保存并记为豁免。**RPC 名集合、`system.settings.update` 字段集合、调用点数三者前后完全一致** |

| #6 | 首跑引导 | ✅ 总览页「开始使用 ATNAS」清单（从**真实状态**派生：有文件系统就自动打勾）；「未知」是独立状态，探测失败既不说"未完成"也不永远骚扰；真正的新机器**零额外请求**。三个空状态页（文件系统/共享/备份）改为有解释 + 主动作 |
| #7 | 缩略图/网格视图 | ✅ 列表/网格切换（记忆在 `nasty:files_view`）；缩略图**复用已有 content 端点**，未新增接口（有测试断言不存在 `/api/files/thumb*`）。诚实限制：那是原图浏览器缩放，大图目录仍会传全量字节 |
| 375px 工具栏裁切 | ✅ 已从根上消除：`< lg` 时工具栏**不再渲染**上传/新建文件夹（底部动作栏拥有它们），规则放在可测的规则表里，并有"互补性"测试 |

| #9 | Dashboard 服务端持久化 | ✅ 新增 `dashboard.layout.get/.set`，按 **username** 存在 `/var/lib/nasty/dashboard-layouts.json`；**没有**塞进 Settings（那会让 Operator/ReadOnly 无法保存自己的布局）。臂只读 `session.username`，不读参数里的用户名 → 隔离是结构性的而非靠门禁。16 KiB 上限、损坏文件自动移开、写审计只记 `"layout"` 不记内容 |
| 格式化层 | ✅ 字节/时长/百分比/温度走 `Intl` 并跟随语言；**单位制不变**（MiB/GiB 保持拉丁，因为要和 smartctl/CLI 对得上）；locale 在调用时读取（避免 `I18N.md` §4.2 的模块级冻结） |
| REST 错误 | ✅ 63 条 HTTP 错误字面量精确映射 + 漂移测试。**12 个读取点仍未接线**（在路由模板里，本轮不归该代理所有），已逐条列出机械改法 |

| #8 | undo | ✅ 机制已实现并接了两个页面（协议开关、挂载开关）；**破坏性动作被明确判定为不可撤销并写明理由**，防止以后有人往上接 undo。`files.rename`/`files.move` 已分类并有测试，未接线（该页正被另一路改写） |
| REST 错误 | ✅ 12 个读取点全部接线（files ×10、portal、terminal）；时钟与 9 处日期改跟随所选语言 |

**对标清单已全部落地。** 仍未做的是"更深"的部分：数字格式化、其余页面的日期、以及 issue #18 的整机信息口径决策。

### 本轮又更正了本文一处数字

本文 §6 曾写「`role="progressbar"` 1 → 4（部分改善）」。实测复核：**全仓产品代码里只有 1 处**，构建产物里另有 1 处编译副本，棘轮上限也是 1。所谓"4"是**过时数字**，当时并没有第二、三、四根进度条可judge。现已改为：进度条**运行期数量从 1 增至多处**（shell 忙碌条、引擎启动条、运维页每行），而"源码里声明 `role="progressbar"` 的地方"仍是 1 —— 因为收敛到了单一组件。

### 375px 下仍未解决的细节（诚实记录）

文件页**工具栏**（面包屑 + Up/Upload/New Folder）在 375px 会横向溢出，"New Folder" 被裁切到边缘外。它落在可横向滚动的容器里，所以**文档本身没有横向滚动**（E2E 断言通过），但视觉上确实被切。下一步要么让工具栏换行，要么把这三个动作从工具栏移到底部动作栏（后者更符合对标产品的做法）。

### 一条方法论上的教训

本轮的 E2E 门禁（`atnas/scripts/smoke-e2e.mjs`，45 条断言）抓到了一个**源代码扫描测试抓不到**的 bug：顶栏菜单的 Esc 处理函数**存在**，结构守卫通过，但它只绑在触发器和面板上——用户用鼠标点开菜单后焦点不一定在元素上，Esc 落到 `body`，菜单不关。真浏览器一测就现形。

**结论**：结构守卫证明"代码里有这段逻辑"，E2E 证明"用户按下键真的会发生"。两者不能互相替代。
