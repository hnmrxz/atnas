# ATNAS WebUI 交互对标：fnOS / ZimaOS

> **范围**：交互层面对标 —— 桌面壳层、文件浏览器、Dashboard、任务与进度、反馈/确认/undo、表单与设置、首跑、键盘与无障碍、窄屏。
> **能力**对标（群晖 DSM / 飞牛 fnOS 的功能清单）在 [`FEATURE-PARITY.md`](FEATURE-PARITY.md)；本文不重复它。交互对标以 **fnOS 与 ZimaOS** 为主（这两家有可复核的公开交互描述），DSM 只保留一处被代码明确记录的借鉴（任务中心，见 §1.1）。
>
> 基线：`main` `25284de1`｜日期：2026-12-12｜方法：读源码 + 门禁数字 + 仓库内实机截图。
> **没有**打开浏览器、**没有**安装 fnOS / ZimaOS，所以"观感"判断一律不做，只做结构、交互语义与可测判据。
>
> 上一版对标的是侧栏控制台（`/` 是首页）。现在登录落地是桌面 `/desktop`（见 [`DESKTOP.md`](DESKTOP.md)），因此**只属于旧外壳的对比已删除**；已经做到的条目改为"已达标"并给出证据；仍然成立的差距集中在 §9。

---

## 0. 30 秒结论

| 维度 | fnOS | ZimaOS | ATNAS 今日 | 判定 |
|---|---|---|---|---|
| 壳层与导航 | 桌面隐喻，应用图标在「桌面窗口」里以 iframe 打开 [F9]；配置收进「系统设置」[F2] | 左侧 widget 列 + 右侧已装应用列表；六个常驻 app；Settings 本身是一个 app [Z13][Z2] | 桌面是登录落地：真窗口（不是 iframe）、Dock + 任务栏 + 完整应用清单、经典模式显式可达、手机/平板各有模型 | **已达标**（形态不同，各有取舍） |
| 文件浏览器 | 可拖文件进文件夹 [F6]；搜索默认只搜当前目录 [F8] | 可拖入上传、预览 doc/xls/ppt 与视频缩略图 [Z14][Z5]；**没有 Move** [Z9] | 拖拽上传/移动、列表/网格 + 服务端缩略图、右键菜单、Shift 区间、键盘导航、回收站/恢复、压缩、权限、有限期 undo | **已达标**，剩 1 条进度语义（§9） |
| Dashboard | 小组件系统来自第三方工具 [F10]，官方能力 `未验证` | widget 只能显隐、不能新增 [Z14]；可配项很少 [Z15] | 16 widget、4 宽度、拖拽 + 键盘等价、预设/自定义视图、密度；布局**按用户存服务端** | **领先**（结构） |
| 任务/进度 | 「传输任务」有进度，但只在当前端可见 [F4][F5] | 修过进度条精度与"完成后仍显示进行中" [Z6] | 全局任务中心 + `/operations`；单一 `ProgressBar` 承担 ARIA；toast 可直达运维页 | **领先**，剩 ETA（§9） |
| 反馈/undo | `未验证` | `未验证` | 分级确认（单击 / 手打名称）、undo 清单 + 有限期、不可逆动作明确不提供 undo | **不可比**，按 WCAG / 启发式评判 |
| 表单/设置 | 「系统设置」是一个配置域 [F2]；保存模型 `未验证` | Settings 是 app，含关机/注销 [Z2] | 每节只有一个保存模型（表 + 规则 + 测试），瞬时保存有内联"已保存" | **基本达标**；表单 ARIA 仍是差距 |
| 首跑 | 设备名 → 管理员 → 桌面 [F1] | 欢迎屏三按钮 [Z14] | `/welcome` 向导 + 总览页清单，步骤从真实状态派生，完成/跳过/续做存服务端 | **已达标** |
| 键盘/无障碍 | 无公开声明 `未验证` | 无公开声明 `未验证`；窄屏裁切 [Z14] | Ctrl/Cmd+K 面板、`?` 快捷键表、`role="menu"`、reduced-motion、单一进度条 ARIA | **不可比**，只以 WCAG 2.2 为准 |
| 窄屏/移动 | 移动端是独立 App，底部栏可自定义 [F3]；网页窄屏 `未验证` | 有 iOS/Android 客户端 [Z1]；网页窄屏**已知会裁切控件** [Z14] | 手机是独立应用模型（全屏单应用 + 栈 + 拇指栏 + 切换器），不是缩小的桌面 | **已达标**（网页窄屏不再落后） |

**一句话**：上一版列的差距（拖拽上传、缩略图、右键菜单、进度语义与跳转、设置保存模型、首跑、undo、Dashboard 服务端持久化、键盘）**已结项**；现在真正剩下的是**上传/复制进度条本身的 ARIA**、**任务 ETA/速率**、**设置页表单的 ARIA**，以及一条与对标无关的自评项（设置页没有搜索）。把 ZimaOS 当响应式标杆不成立：它的网页端会裁切。

---

## 1. 证据边界

### 1.1 三类断言分开标

| 标记 | 含义 |
|---|---|
| 【代码】 | 读源码可复核，附 `文件:行` |
| 【门禁】 | 棘轮/单测/浏览器门禁的数字，附测试文件或断言 |
| 【外部】 | 公开资料，附来源编号 [Fx]/[Zx] → §12 的 URL |
| `未验证` | 找不到来源，**不用于任何建议** |

**关于 DSM**：本文不把 DSM 的交互写成"对标结论"，因为仓库里没有它的可复核来源。唯一被代码明确记录的一处借鉴是**任务中心**的形态 —— `lib/task-center.ts:6-10` 写明"DSM 在顶栏保留一个任务/通知中心，每行带你回到拥有它的页面"，ATNAS 的任务中心照此建模。除此之外 DSM 只出现在能力对标（`FEATURE-PARITY.md`）。

### 1.2 本轮实际做过的复核

- 读 `DESKTOP.md` 所描述的模型对应的实现：`lib/desktop.svelte.ts`、`lib/desktop-geometry.ts`、`lib/desktop-layout.svelte.ts`、`lib/appRegistry.ts`、`components/desktop/**`、`routes/desktop/+page.svelte`、`lib/components/files/FilesView.svelte`。
- 重算设计系统棘轮当前值：原生 `<button>` 212 / 上限 231、`<input>` 224 / 226、调色板 893 / 983、小于 12px 的任意字号 274 / 301、裸 z 33 / 43、手写 `fixed inset-0` 17 / 18（算法与 `lib/design-system.ratchet.test.ts` 相同：walk `src/`，排除 `lib/components/ui/**` 与测试）。
- i18n walker 实际覆盖 **192 个 `.svelte`**（`catalogs.test.ts` 的下限断言是 185）与 **140 个 `.ts` 模块**；覆盖棘轮上限 **0**。
- `smoke-desktop.mjs` 的流程由 `await runFlow(` 计数 = **35**；断言映射表在 `:364-404`（A1–A30）。最近记录的整套运行是 347 断言 / 35 流程 / 0 跳过。
- 旧版本里"缩略图复用 content 端点、大图仍传全量字节"的说法**已过时**：现在是引擎侧 `/api/files/thumbnail`（`thumbnails.ts:1-27`，对应 `engine/atnas-engine/src/thumbnail.rs`）。

### 1.3 没有做的事

未打开浏览器做视觉回归，未安装 fnOS / ZimaOS，未做屏幕阅读器实测。凡"看起来如何"的判断本文不做；凡"AT 会怎么播报"的结论都只到"标记已渲染、属性已存在"为止。

---

## 2. 壳层与导航

### 2.1 fnOS【外部】

- 桌面隐喻：应用注册桌面图标，点击在「桌面窗口」中以 **iframe** 打开（开发者文档镜像）[F9]。
- 桌面快捷方式由**应用中心安装**产生 [F7]。
- 管理动作走「系统设置」配置域，例如建存储空间 = 桌面 → 系统设置 → 存储空间管理 [F2]。
- 移动端是独立 App，首页底部导航可自定义 [F3]；**网页端**窄屏行为 `未验证`。

### 2.2 ZimaOS【外部】

- 进 Dashboard 后：**左侧一列 widget** + 右侧已安装应用列表；六个常驻 app（App Store / Files / Backup / ZVM / PeerDrop / Settings）[Z13][Z14]。
- Settings 本身是**一个 app**，重启 / 关机 / 注销在里面 [Z2] —— 与"全局设置域"是两种 IA。
- 有 iOS/Android 客户端 [Z1]。
- 窄屏表现**已知会被裁切**："按钮和 widget 会被遮住或截断在屏幕边缘，缩放也修不好" [Z14]。

### 2.3 ATNAS【代码】

| 事实 | 位置 |
|---|---|
| 登录落地 `/desktop`，经典 console `/` 是显式模式，两者靠账户菜单与桌面状态条往返 | `lib/desktop-entry.ts:147-181,190-197`；`routes/+layout.svelte:2590-2615`；`routes/desktop/+page.svelte:545-548` |
| 窗口宿主是**真组件**，从不用 iframe | `lib/appRegistry.ts:86-87` |
| 桌面：图标区（可拖拽重排）+ 快捷方式/文件夹 + 桌面菜单 | `routes/desktop/+page.svelte:565-597`；`components/desktop/DesktopShell.svelte` |
| Dock = 收藏 + 折叠的"更多应用（n）" + 运行中实例；网格与 Dock 不是同一份清单的两份拷贝 | `components/desktop/DesktopDock.svelte:12-34,220-315` |
| 应用清单是**完整目录**（导航 ∩ 可开窗），不是精选子集 | `lib/desktop-entry.ts:212-351`；`components/desktop/DesktopAppList.svelte` |
| 三种宽度模型：floating / tiled / fullscreen | `lib/desktop-layout.svelte.ts:86-207` |
| 门禁钉住"Dock 项 === 角色导航 ∩ 可开窗页" | `smoke-desktop.mjs` flow `dock`（`:1935`） |

### 2.4 判定

**已达标。** "桌面隐喻 + 应用图标 + 窗口"这一层 ATNAS 现在与 fnOS 同形，且窗口不用 iframe（fnOS 用 [F9]）。ZimaOS 的公开描述聚焦"面板 + 应用列表" [Z13][Z14]，**没有**可复核的窗口层描述，所以这一层不做优劣比较。IA 上 ATNAS 保留「系统设置」配置域（同 fnOS [F2]）；ZimaOS 把 Settings 做成一个 app [Z2]，那是另一种取舍，不追。

不追的东西：fnOS 的 iframe 窗口模型（组件直挂才能共享权限/会话/深链）、ZimaOS 的"widget 只能显隐"首页（ATNAS 的 Dashboard 是可编辑的）。

---

## 3. 文件浏览器

### 3.1 对标侧【外部】

| 能力 | fnOS | ZimaOS |
|---|---|---|
| 拖拽上传 | 网页端可直接拖文件进文件夹 [F6] | 可从本机文件管理器拖进浏览器 [Z14] |
| 搜索范围 | 默认只搜当前目录，全局要切管理员视角 [F8] | `未验证` |
| 预览 | `未验证` | doc/xls/ppt 与视频缩略图 [Z5] |
| 移动 | `未验证` | **没有 Move**，基本是 copy + delete [Z9] |

### 3.2 ATNAS 今日【代码】

| 能力 | 实现 | 位置 |
|---|---|---|
| 打开方式 | 单击导航 / 单击预览；双击语义不存在（也不该有） | `FilesView.svelte:815,961,3729`（`activateEntry` / `onRowClick`） |
| 拖拽上传 / 拖拽移动 | 规则是纯函数 + 单测；列表与每一行都是投放目标（面包屑不是） | `lib/files-dnd.ts`；`FilesView.svelte:498,3664-3737` |
| 视图 | 列表 / 网格切换，视图模式被记住 | `components/FilesGrid.svelte`；`lib/files-view.ts`；偏好 `lib/uiPrefs.svelte.ts`（`FilesView.svelte:300-302`） |
| 缩略图 | 引擎侧 `/api/files/thumbnail`，三档尺寸，失败退原图再退类型图标 | `lib/thumbnails.ts:1-44` |
| 右键 / 键盘菜单 | 一个目标感知的 context menu；Shift+F10 等价 | `components/FileContextMenu.svelte`；`lib/files-context-menu.ts` |
| Shift 区间选择 | 选中区间是纯函数，点击/复选框/键盘共用 | `lib/files-keyboard.ts`；`FilesView.svelte:902,967` |
| 批量动作 | 选中条 + 移动端底部动作栏（同一套守卫） | `lib/files-mobile-actions.ts`；`FilesView.svelte:3955` |
| 回收站 / 恢复 / 压缩 / 权限 | 都在页面内，删除可逆 | `lib/files-trash.ts`、`lib/files-archive.ts`、`lib/file-permissions.ts` |
| undo | 可逆动作有**有限期** undo；未分类的动作不允许接 undo | `FilesView.svelte:2078-2128`；`lib/undo.ts` |

剩余问题（§9 第 1 条）：**上传与复制任务的进度条仍是裸 `<div>`**，没有 `role="progressbar"`/`aria-valuenow`（`FilesView.svelte:3540-3546` 复制任务、`:3583-3585` 上传）。仓库里已有正确的单一 `ProgressBar`（`components/ProgressBar.svelte:38-45`，SSR 断言在 `progress-aria.test.ts:23-52`），只是这两个位置没接线。门禁的 `role="progressbar"` 计数是 1，因为全部收敛到了一个组件 —— 这也意味着这处遗漏不会被棘轮发现。

### 3.3 判定

**已收敛，且不再把 ZimaOS 当满分答案**（它连 Move 都没有 [Z9]）。剩下的只有 §9 第 1 条，属于"最便宜的正确"，不是能力缺口。"拖到侧栏目录树"从差距清单删除：当前文件页没有目录树侧栏，投放目标是行、面包屑与"移动到"选择器，拿一个不存在的 UI 当差距没有意义。

---

## 4. Dashboard

### 4.1 对标侧【外部】

- fnOS 的"桌面小组件系统"来自第三方增强工具 Fndesk [F10]；**官方**是否支持 widget 增删/拖拽 `未验证`，因此不用于任何建议。
- ZimaOS：左侧 widget 列，底部「Widgets」按钮**只做显隐**，作者明确说"没找到办法新增" [Z14]；可配项很少 [Z15]。

### 4.2 ATNAS 今日【代码/门禁】

| 能力 | 证据 |
|---|---|
| 16 个 widget | `lib/dashboard.svelte.ts:43-60` |
| 4 种宽度 `quarter/third/half/full` + `standard/tiny` + `comfortable/compact` | `dashboard.svelte.ts:62-70` |
| 3 个预设 + 任意命名自定义视图 | `dashboard.svelte.ts:63` |
| 拖拽重排带落点与预览 | `routes/+page.svelte:472-509,1234` |
| **键盘等价**：前/后、左/右、上/下六个方向按钮，各带 `aria-label`，移动后 `aria-live` 播报 | `routes/+page.svelte:448-461,1255-1262` |
| 布局按用户存服务端（跨设备） | `dashboard.layout.get` / `.set`（`dashboard.svelte.ts:22-23`），单测 `dashboard.svelte.test.ts:702-703` |
| 自定义视图下保底留 1 个 widget | `routes/+page.svelte` 的 `hideWidget` 守卫 |

### 4.3 判定

**领先（结构）**。上一版列的唯一差距"Dashboard 布局只在浏览器本地、不随账号跨设备"**已补齐**（服务端方法 + 每用户持久化），所以这一条不再是差距。键盘等价的拖拽替代至今没有两个对标产品的公开等价物。

---

## 5. 任务与进度

### 5.1 对标侧【外部】

- fnOS 有「传输任务」且**有进度** [F5]，但任务只在该端显示：手机端复制的服务端任务在别的端看不到 [F4]，且相册上传没有内联进度、不能暂停 [F5]。
- ZimaOS 1.4.2 专门修了"进度条显示不精确"与"扩容完成后界面仍显示进行中" [Z6]。

### 5.2 ATNAS 今日【代码/门禁】

| 能力 | 证据 |
|---|---|
| 全局任务中心（运维 / 备份 / 快照恢复 / 下载聚合；形态明确参照 DSM 的顶栏任务中心） | `components/TaskCenter.svelte`；`lib/task-center.ts:1-40`（四类来源与取舍理由） |
| 单一进度条承担 ARIA（有名字才渲染；不确定态不编 `aria-valuenow`） | `components/ProgressBar.svelte:1-45`；`progress-aria.test.ts:23-52` |
| 进度播报只在**状态跃迁**时发生，42→43 不播 | `lib/operation-announcements.ts` |
| "去运维页看"是真链接（toast 里的 `<a href="/operations">`） | `StorageView.svelte:1304`；`progress-aria.test.ts:66-79` |
| 完成/失败/部分失败是不同状态，不共用一句话 | `lib/operations.ts`、`lib/task-center.ts` |

### 5.3 仍缺：ETA / 速率

全仓没有**任务/传输**的 ETA 或速率字段：文件复制只显示 `bytes_done / bytes_total` 与当前文件名（`FilesView.svelte:3531-3549`），运维任务只有 `progress_percent` + 引擎 detail。网络接口的 `in_rate` / `out_rate` 是接口吞吐，不是某个任务的速率。这是**需要引擎补字段**的中成本项（依赖 `atnas_system::Operation` 的 wire shape），不是前端能单独补的。

### 5.4 判定

**结构领先，剩 ETA。** fnOS 的任务面比 ATNAS 更碎（客户端级、要退出当前页看 [F4][F5]），ZimaOS 修的是精度 [Z6]；ATNAS 的 `/operations` 已是三者里最完整的结构，缺的只是"还要多久"。

---

## 6. 反馈、确认与 undo

### 6.1 对标侧

fnOS / ZimaOS 的 toast、undo、破坏性确认策略均 `未验证`（无公开来源）。**本维度不能做产品对标**，只能对 WCAG 与 Nielsen 启发式，因此不产生"落后于谁"的结论。

### 6.2 ATNAS 今日【代码/门禁】

| 手段 | 现状 |
|---|---|
| 单击式 `await confirm(` | 棘轮上限 **79**，当前 **75**（只减） |
| 手打名称的 `confirmDangerous(` | 棘轮下限 **5**，当前出现次数 **18**（只增；计数含定义与文档示例，门禁只看趋势） |
| 残留 `window.confirm` | 1 |
| undo | `lib/undo.ts` 是**可逆动作清单**：没被分类的动作 `buildInverse` 拒绝，避免给永久删除接 undo；窗口有限期，过期拒绝而不是重放；失败会报错而不是吞掉 |
| 接线 | 文件页（重命名/移动/权限等，`FilesView.svelte:2078-2128`）与共享页；toast 的按钮文案用动作名（"恢复"）而不是一律"撤销" |
| 不可逆动作 | 明确不提供 undo 并在文案里说明理由 |

### 6.3 判定

**不可比**（对标侧无证据）。以启发式看，ATNAS 的"可逆操作给 undo、不可逆操作给强确认"已经成立。**仍要记住**：UI 的二次确认不等于服务端两阶段确认，`RISK-REGISTER` R5 的缺口不能靠前端宣称解决。

---

## 7. 表单与设置

### 7.1 对标侧【外部】

- fnOS：「系统设置」是一个配置域，承载用户、存储、网络、2FA、SMTP、Webhook 等 [F1][F2]；保存模型 `未验证`。
- ZimaOS：Settings 是一个 app，含设备信息与重启/关机/注销 [Z2]；1.3.0 重做过设置面板 [Z5]。

### 7.2 ATNAS 今日【代码/门禁】

**每一节只有一个保存模型**，规则写在可评审的表里（`lib/components/settingsSaveModel.ts:12-31`）：

1. 一节一个模型，`instant` 与 `deferred` 不混；
2. `instant` 只用于"每个取值都是合法设置"的控件（开关、分段选择、固定列表 select）；自由文本与多字段表单用 `deferred`；
3. `deferred` 一节只有一个显式提交按钮，控件改动不落盘；
4. 创建/删除/加入/测试/捕获是**操作**，各有自己的动词与按钮，不受 1–3 约束。

测试把它钉在真实标记与真实 RPC 集合上（`settingsSaveModel.test.ts`），所以重构保存模型不能顺手改 RPC；瞬时保存有内联"已保存/保存中"指示（`components/SaveIndicator.svelte`）。上一版点名的「日期与时间」混用（时区等 Apply，旁边三个控件即改即存）已统一为 `instant`（`settingsSaveModel.ts:104-116`）。

**仍缺（§9 第 3 条）**：表单校验的 ARIA。`requiredFieldCls(` 59 次出现 vs `aria-invalid` 8、`aria-describedby` 12 —— 大部分"必填"只是边框变色，屏幕阅读器无感（棘轮把 `aria-invalid` 上限钉在 8，只减）。

另外一项是自评而非对标：设置页没有页内搜索（`routes/settings/+page.svelte` 无搜索输入），两千多行的单页要靠滚动。两个对标产品的设置内搜索是 `未验证`，所以不构成"落后"。

### 7.3 判定

**基本达标**：保存模型的可预测性已经由规则 + 表 + 测试保证；ARIA 是明确、可度量的剩余债务。

---

## 8. 首跑、键盘与无障碍

### 8.1 首跑【外部 vs 代码】

- fnOS：浏览器访问 → 设备名 → 管理员账号（首位管理员不可删、只能停用、默认开 SSH）→ 桌面 [F1]。
- ZimaOS：欢迎屏三个按钮 —— "Start from Files"、"Start from App Store"、以及几乎看不见的 "Dashboard" [Z14]。
- ATNAS：`/welcome` 向导 + 总览页"开始使用"清单；每个步骤从**真实状态**派生（有文件系统就自动打勾），"未知"是独立状态（探测失败既不说未完成也不永远骚扰），完成/跳过/续做存服务端（`lib/first-run.ts:2-22,42-55`）。

**已达标。**

### 8.2 键盘与菜单【代码/门禁】

| 项 | 现状 | 证据 |
|---|---|---|
| 命令面板 | Ctrl/Cmd+K 打开，`?` 打开快捷键表，`/` 也是入口；过滤遵守角色可见性 | `lib/command-palette.ts:143-215`；`components/CommandPalette.svelte` |
| 顶栏菜单 | `role="menu"` + `menuitem`、方向键/Home/End、Esc | `routes/+layout.svelte:287-370`；全仓 `role="menu"` 11 处 |
| Esc | 单一仲裁者，只关最顶层表面 | `lib/dismiss-stack.ts`；`DESKTOP.md` §2.4 |
| 窗口键 | Ctrl/Cmd+W 关当前窗口 | `routes/desktop/+page.svelte:304-324` |
| reduced motion | 已落地（7 处引用；动画在 `prefers-reduced-motion` 下塌缩） | `app.css:618`、`:807` |
| 进度条可访问名 | 单一组件强制 `label` | `ProgressBar.svelte:1-45` |

### 8.3 无障碍的诚实边界

两个对标产品都**没有公开** WCAG 符合性、快捷键清单或 ARIA 策略 → 不能声称 ATNAS "领先/落后"，只能以 WCAG 2.2 为绝对标准。ATNAS 自己仍未闭合的项（表单 ARIA、~~24/36~~ 0/36 个路由页缺 `<h1>`、toast 固定深色配色、5 个原语零引用等）逐条记在 [`UI-AUDIT.md`](UI-AUDIT.md)，不在这里重复。

### 8.4 窄屏/移动【外部 vs 代码】

- fnOS 移动端是独立 App，首页底部栏可自定义 [F3]；其**网页端**窄屏 `未验证`。
- ZimaOS 有客户端 [Z1]；其网页端窄屏**已知裁切**控件 [Z14]。
- ATNAS 网页端 `< 640` 是独立应用模型：全屏单应用 + 栈 + 返回、拇指栏（3 个主要目的地）、应用切换抽屉、长按菜单、44px 命中（`lib/desktop-layout.svelte.ts:161-176`；`routes/desktop/+page.svelte:382-501`）；门禁 A21（375 / 430 两个宽度、真实触摸事件）证明"没有鼠标也能开、切、关"。

**已达标**：拿 ZimaOS 的网页窄屏当标杆站不住，ATNAS 这一层不再落后。

---

## 9. 仍开放的交互差距

| # | 差距 | 影响 | 成本 | 证据 / 判据 |
|---|---|---|---|---|
| 1 | 文件页的上传/复制进度条没有 ARIA（裸 div） | 中高：屏幕阅读器完全无感，且棘轮看不见 | 0.5 d | `FilesView.svelte:3540-3546,3583-3585`；修法 = 换成 `ProgressBar`，断言 `[role="progressbar"][aria-valuenow]` |
| 2 | 任务/传输没有 ETA 与速率 | 中：能看"到哪了"，看不到"还要多久" | 2–3 d（需引擎字段） | `FilesView.svelte:3531-3549` 只有 bytes；`atnas_system::Operation` 只有 `progress_percent`；接口的 `in_rate/out_rate` 不是任务速率（`types.ts:1245-1246`） |
| 3 | 表单必填校验的 ARIA 覆盖不足 | 中：59 次 `requiredFieldCls(` vs 8 处 `aria-invalid` | 1 d | `design-system.ratchet.test.ts:109-114`；目标 = 差值归零并下调上限 |
| 4 | 设置页没有页内搜索 | 低（自评，非对标） | 1 d | `routes/settings/+page.svelte` 无 search 输入 |

其余旧差距全部结项（证据见 §10 的结项表）。**成本是工程量粗估，不是承诺。**

---

## 10. 旧差距的结项表

| 旧差距 | 现状 | 证据 |
|---|---|---|
| 文件页拖拽上传 / 拖拽移动 | 已达标 | `lib/files-dnd.ts`；`FilesView.svelte:498,3664-3737` |
| 文件页缩略图 / 网格视图 | 已达标（且是引擎侧缩略图，不是浏览器缩放） | `lib/thumbnails.ts:1-44`；`components/FilesGrid.svelte` |
| 文件页右键 / 长按菜单 | 已达标 | `components/FileContextMenu.svelte`；`lib/files-context-menu.ts` |
| Shift 区间选择 | 已达标 | `lib/files-keyboard.ts`；`FilesView.svelte:902,967` |
| 移动端内边距 + 底部动作栏 | 已达标 | `components/FilesMobileActionBar.svelte`；`lib/files-mobile-actions.ts` |
| 375px 工具栏裁切 | 已达标（工具栏动作移到底部动作栏，不再渲染在窄屏工具栏） | `lib/files-mobile-actions.ts:11-83` |
| 上传/任务进度不可跳转 | 已达标（toast 内真链接） | `StorageView.svelte:1304`；`progress-aria.test.ts:66-79` |
| 设置页保存模型混用 | 已达标（一节一模型 + 规则 + 测试） | `settingsSaveModel.ts:12-31`；`settingsSaveModel.test.ts` |
| 首跑无引导 | 已达标 | `lib/first-run.ts`；`/welcome` |
| Dashboard 布局不跨设备 | 已达标 | `dashboard.layout.get/.set`（`dashboard.svelte.ts:22-23`） |
| undo 缺失 | 已达标（清单 + 有限期 + 不可逆不给） | `lib/undo.ts`；`FilesView.svelte:2078-2128` |
| 顶栏菜单无 `role="menu"` / 无 Esc / 无快捷键 / 无 reduced-motion | 已达标 | `routes/+layout.svelte:287-370`；`app.css:618,807` |
| 壳层无移动端方案 | 已达标（手机是独立模型，不是缩小的桌面） | `desktop-layout.svelte.ts:161-176`；门禁 A21 |
| "拖到侧栏目录树" | 删除：当前文件页没有目录树侧栏 | — |

---

## 11. 明确不追 / 不是差距

| 项 | 理由 |
|---|---|
| 双击打开文件 | ZimaOS 也是单击打开 [Z14]；Web 文件管理器用单击是主流 |
| fnOS 的 iframe 窗口 | 组件直挂才能共享权限/会话/深链；iframe 是 fnOS 的形态，不是标准答案 [F9] |
| ZimaOS 的"widget 只能显隐" | 这是它自己承认的限制 [Z14]；ATNAS 的可编辑 Dashboard 不是要退回的方向 |
| "ZimaOS 网页端窄屏是一等公民，ATNAS 要补" | 无来源支撑；已知它会裁切控件 [Z14]，fnOS 网页窄屏 `未验证` |
| 用 widget 数量/"面板丰富度"做优劣 | 不可验证的观感判断，本文不做 |

---

## 12. 来源清单（只保留仍被引用的）

### 12.1 飞牛 fnOS

| # | 内容 | URL |
|---|---|---|
| F1 | 安装与初始化：设备名称 → 管理员账号（不可删、只能停用、默认开 SSH）→ 进入桌面 | https://help.fnnas.com/articles/v1/start/install-os |
| F2 | 创建存储空间：「桌面 → 系统设置 → 存储空间管理 → 创建存储空间」 | https://help.fnnas.com/articles/v1/volume/create |
| F3 | App 首页底部导航栏可自定义（更多 → 首页底部栏） | https://club.fnnas.com/forum.php?mod=viewthread&action=printable&tid=62353 |
| F4 | 传输任务只在该端显示，服务端任务不在其他端出现 | https://club.fnnas.com/forum.php?mod=viewthread&action=printable&tid=48312 |
| F5 | 「传输任务」内有进度；相册上传无内联进度、无法暂停 | https://club.fnnas.com/forum.php?mod=viewthread&action=printable&tid=37600 |
| F6 | 网页端可把文件直接拖到文件夹里 | https://club.fnnas.com/forum.php?mod=viewthread&action=printable&tid=24515 |
| F7 | 桌面快捷方式由应用中心安装产生 | https://club.fnnas.com/forum.php?mod=viewthread&action=printable&tid=23988 |
| F8 | 文件管理搜索仅当前目录；管理员视角才全局 | https://club.fnnas.com/forum.php?mod=viewthread&tid=5406 |
| F9 | 应用入口：注册桌面图标，在「桌面窗口」中以 iframe 打开 | https://raw.githubusercontent.com/ckcoding/fnnas-docs/refs/heads/main/docs/core-concepts/app-entry.md |
| F10 | **第三方**桌面增强：桌面小组件系统 | https://github.com/IMGZCQ/Fndesk |

### 12.2 ZimaOS

| # | 内容 | URL |
|---|---|---|
| Z1 | 官方：Web + iOS/Android Zima Client | https://www.zimaspace.com/zimaos |
| Z2 | 实机：Settings 是一个 app，含设备信息与重启/关机/注销 | https://www.cnx-software.com/2025/05/15/zimaboard-2-micro-server-review-part-1-unboxing-teardown-and-zimaos-interface/ |
| Z5 | 1.3.0 发布说明：设置面板重做；Files 支持 doc/xls/ppt 与视频缩略图预览 | https://newreleases.io/project/github/IceWhaleTech/ZimaOS/release/1.3.0 |
| Z6 | 1.4.2 发布说明：修正进度条显示不精确；修正扩容完成后界面仍显示进行中 | https://newreleases.io/project/github/IceWhaleTech/ZimaOS/release/1.4.2 |
| Z9 | 社区：Files app 缺 Move，基本是 copy + delete | https://community.zimaspace.com/t/feature-request-files-app/8518 |
| Z13 | 实机：六个常驻 app；widgets 下拉只控制显隐 | https://yapasdebug.bzh/zimaos-linterface-intuitive/ |
| Z14 | DistroWatch Weekly Issue 1199「Review: ZimaOS 1.8.0」：左侧 widget 列 + 只做显隐的 Widgets 按钮、右侧已装应用列表；Files 单击打开、可拖入上传；欢迎屏三按钮；**窄屏控件被裁切** | https://distrowatch.com/13039 |
| Z15 | 德文评测：dashboard 可配置项很少 | https://techtest.org/zimaos-test-das-beste-nas-betriebssystem-fuer-dein-diy-nas-als-alternative-zu-truenas-und-unraid/ |

**外部来源合计：18 个 URL（fnOS 10 + ZimaOS 8）。** 旧版里未被本文任何断言使用的 10 个来源已删除，避免"引了但没用"的装饰性证据。

### 12.3 明确标 `未验证`、未用于任何建议的项

1. fnOS 网页端窄屏/抽屉/底部栏行为。
2. fnOS 官方的 Dashboard widget 增删与自由布局能力（只有第三方工具侧面描述 [F10]）。
3. fnOS 原生文件管理器的右键菜单、多选、网格/缩略图视图。
4. fnOS / ZimaOS 的 toast / undo / 破坏性确认策略。
5. fnOS / ZimaOS 的键盘快捷键清单。
6. fnOS / ZimaOS 的 ARIA 策略、焦点管理、对比度、WCAG 符合性。
7. fnOS 与 ZimaOS 设置页的保存模型（即时 vs 显式）与设置内搜索。
8. ZimaOS Files 的右键菜单与多选交互；任务队列是否可取消。
9. 两者在 375px 视口下的实测（ZimaOS 只有一句"会被裁切" [Z14]，fnOS 无）。

---

## 13. 与验收体系的关系

本文剩余差距都有可执行判据（§9 的"证据 / 判据"列），且判据指向的门禁文件是现成的：设计棘轮 `webui/src/lib/design-system.ratchet.test.ts`、进度 ARIA 的 SSR 断言 `webui/src/lib/components/progress-aria.test.ts`、桌面浏览器门禁 `atnas/scripts/smoke-desktop.mjs`。**"能力由验收测试证明，而不是由菜单或组件文件存在证明"** 这条规则没有变：新增一个 `ProgressBar` 组件不算修好第 1 条，把两处裸 div 换成它并让断言在浏览器里通过才算。
