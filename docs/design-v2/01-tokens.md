# 01 · Design Tokens

> 全部数值与 `proto/atnas.css` 里的实现**逐字一致**，可整块粘贴进 `webui/src/app.css`。
> 不新增 npm 依赖；只用 Tailwind v4 的 `@theme` / CSS 自定义属性 / `color-mix()`。

## ⚠ v2.1 覆盖（2026-12-14 评审后）

本文件 **§1 颜色、§2 字号、§5 描边、§7 阴影/层级** 已被 v2.1 覆写，以下四段为当前口径；其余章节（间距、圆角、高度、动效、栅格、密度、迁移映射）仍然有效。完整理由见 `05-critique-response.md`。

**① 表面四级（ΔL\* 等距，去边框化的前提）**

| 层 | 亮（纸） | L\* | 暗（石墨） | L\* | 用途 |
|---|---|---|---|---|---|
| L0 画布 | `#E6E1D6` + 纸纤维 | 89.6 | `#0F1113` + 噪点 | 5.0 | 桌面壁纸（唯一暖/深底） |
| L1 凹陷 | `#F4F1EB` | 95.2 | `#1A1D20` | 10.6 | 侧栏、表头、井、分段轨 |
| L2 表面 | `#FFFFFF` | 100 | `#22262B` | 15.0 | 窗口、面板、表格 |
| L3 悬起 | `#FFFFFF`（`--sh-raise`） | 100 | `#2B3036` | 19.6 | 菜单、对话框、Toast |

相邻 ΔL\*：亮 **5.6 / 4.8**，暗 **5.6 / 4.4 / 4.6**（均 ≥ 4）。

**② 描边只剩一种角色**：`--line-hair`（亮 `#E2DCD0` / 暗 `#2E3339`），**仅用于容器内分隔**（表格行、菜单分隔、面板头底边、事件流竖线）。容器边界不再有 border，由「表面差 + 窗口投影」承担。`--line-strong` 仅留给输入框与按钮描边。

**③ 阴影只有三档，且只给浮起物**：`--sh-window`（窗口 / Dock）、`--sh-window-active`、`--sh-raise`（菜单/对话框/Toast）。**面板 0 阴影**。

**④ 字号六档（+hero）**（取代 §2.2 的表）：

| token | size / lh / weight / ls | 用途 |
|---|---|---|
| `--fs-hero` | 48 / 52 / 600 / −0.035em / tnum | 全站唯一 mega 数字（桌面「今日写入」） |
| `--fs-display` | 32 / 38 / 600 / −0.02em | 页标题（每屏一个） |
| `--fs-h1` | 22 / 28 / 600 / −0.015em | 月份头、抽屉标题 |
| `--fs-section` | 15 / 22 / 600 / −0.01em | 区块 / 卡片标题 |
| `--fs-body` | 13 / 20 / 400 | 正文、表格主列、按钮 |
| `--fs-meta` | 12 / 17 | 计数、时间、辅助 |

中文栈：`"PingFang SC", "HarmonyOS Sans SC", "Noto Sans SC", "Source Han Sans SC", "Segoe UI Variable Text", …`；
数字：`body { font-feature-settings: "tnum" 1 }` + `.num { font-variant-numeric: tabular-nums }`。

> 11px 仍用于三处（Dock 悬停 tooltip、柱图刻度、菜单快捷键帽），是本文件「12px 下限」的一处例外，待裁定（见 05 §"我不接受"第 3 条）。

---

## 0. 命名与分层

```
中性阶      --n-0 … --n-900          12 步，暖灰（纸/石墨）
语义表面    --bg-app / --bg-sunken / --bg-surface / --bg-hover / --bg-active / --bg-inverse
描边        --line-hair / --line-strong / （强调线用 2px 实色，不设 token）
文字        --fg-1 / --fg-2 / --fg-3 / --fg-dis / --fg-inverse
品牌        --brand / --brand-ink / --brand-weak / --brand-line
状态        --ok --warn --danger  ×  (ink / -bg / -line)
几何        --h-row --h-ctl --pad --r-* --sp-*
深度        --sh-1…--sh-4 / --z-*
```

**一条硬规则**：组件里只允许出现语义名（`--bg-surface`），不允许出现 `--n-300`；中性阶只被语义名引用。这样换主题时不用改组件。

---

## 1. 颜色

### 1.1 中性阶

| token | 亮（纸） | 暗（石墨） | 用途 |
|---|---|---|---|
| `--n-0` | `#FFFFFF` | — | 亮色下的表面 |
| `--n-25` | `#FBFAF7` | — | 反色文字（亮色墨条上的字） |
| `--n-50` | `#EDEAE2` | — | 桌面 / 页面底 |
| `--n-100` | `#E9E4D9` | — | 凹陷：侧栏、表头、井 |
| `--n-150` | `#E0DACD` | — | 选中底 |
| `--n-200` | `#D7CFC0` | — | 发丝线 |
| `--n-300` | `#C4BAA8` | — | 控件描边 |
| `--n-400` | `#A69984` | — | 禁用文字 |
| `--n-500` | `#8B8171` | — | 保留（图表辅助） |
| `--n-600` | `#6C6253` | — | 三级文字（meta） |
| `--n-700` | `#4A4339` | — | 二级文字 |
| `--n-800` | `#2E2923` | — | 主按钮悬停 |
| `--n-900` | `#1B1815` | — | 一级文字 / 主按钮 / 墨条 |

暗色**不用中性阶**，直接给四层表面 + 四档文字（暖石墨，色相 240 附近、彩度极低）：

| token | 亮 | 暗 |
|---|---|---|
| `--bg-app` | `#EDEAE2` | `#131417` |
| `--bg-sunken` | `#E9E4D9` | `#17191C` |
| `--bg-surface` | `#FFFFFF` | `#1B1D21` |
| `--bg-hover` | `#E9E4D9` | `#23262A` |
| `--bg-active` | `#E0DACD` | `#2A2E33` |
| `--bg-inverse` | `#1B1815` | `#E8E5DF` |
| `--fg-inverse` | `#FBFAF7` | `#17191C` |
| `--line-hair` | `#D7CFC0` | `#2C3034` |
| `--line-strong` | `#C4BAA8` | `#3B4045` |
| `--fg-1` | `#1B1815` | `#EAE7E1` |
| `--fg-2` | `#4A4339` | `#B6B2AA` |
| `--fg-3` | `#6C6253` | `#928E86` |
| `--fg-dis` | `#A69984` | `#6A6761` |

**表面四级的判定标准**（这是"z 轴"能看见的前提）：

| 级 | 亮色 | 暗色 | 用在哪 |
|---|---|---|---|
| L0 桌面 | `#EDEAE2` + 24px 点阵 | `#131417` + 24px 点阵 | 墙纸 |
| L1 凹陷 | `#E9E4D9` | `#17191C` | 侧栏、表头、代码/终端底、井 |
| L2 表面 | `#FFFFFF` + `--sh-1/2` | `#1B1D21` + `--sh-2` | 窗口、面板、卡片 |
| L3 悬起 | `#FFFFFF` + `--sh-3/4` | `#1B1D21` + `--sh-3/4` | 菜单、右键菜单、对话框、Toast、浮动小窗 |

**桌面点阵的 alpha**：亮 `rgba(28,25,23,.075)`，暗 `rgba(255,255,255,.045)`，`background-size: 24px 24px`。它是**结构**（对齐参考），不是装饰，所以允许存在；除此之外背景不得有任何图形。

### 1.2 品牌色：青金 patina

| token | 亮 | 暗 | 用在哪 |
|---|---|---|---|
| `--brand` | `#1D5F63` | `#4FA3A5` | 选中态的左规则、进度条填充、运行中的点、焦点环 |
| `--brand-ink` | `#164E51` | `#86CFCD` | 品牌色**文字**（链接、`.linkbtn`） |
| `--brand-weak` | `#E2EEED` | `#16302F` | 品牌色浅底（选中行、`.tag.brand`） |
| `--brand-line` | `#B9D6D5` | `#275150` | 品牌色描边 |

**为什么是青金而不是蓝**：蓝在 NAS 品类里被 DSM/fnOS/UGOS/ZimaOS 全部占满；青金（青铜器氧化后的绿）在"档案/时间/保存"的语义上更贴合，且在暗色下不像蓝色那样发灰。

**使用边界（硬规则）**：
- 品牌色**只**表示「当前 / 选中 / 焦点 / 正在运行」；
- 品牌色**不**用于主按钮填充（主按钮是墨色）、**不**用于装饰线条、**不**用于图标默认色；
- 一屏内品牌色面积 ≤ 2%。

### 1.3 状态色

四组，每组三个角色：`ink`（文字/图标）、`-bg`（浅底）、`-line`（描边）。

| 组 | 亮 ink / bg / line | 暗 ink / bg / line |
|---|---|---|
| `ok` | `#28724C` / `#E5F0E9` / `#C0DCCB` | `#6FBD90` / `#14251C` / `#27402F` |
| `warn` | `#8A5A0E` / `#FAF0DA` / `#EBD9B2` | `#D9A441` / `#2A2113` / `#453517` |
| `danger` | `#93302A` / `#F8E6E4` / `#EECDC8` | `#E08B82` / `#2B1715` / `#4A2521` |

**状态的默认形态是「6px 点 + 12px 文字」，没有底色**（`.status`）。只有当它需要出现在一行数据里、必须能被扫读时，才升级成 `.tag`（20px 高、4px 圆角、浅底 + 描边）。
**永远不用状态色铺整行/整块**——那是当前"两行琥珀横幅"的做法。

### 1.4 对比度实测（WCAG 2.1，相对亮度公式实算）

| 组合 | 比值 | 判定 |
|---|---|---|
| 亮 · `fg-1` / `bg-surface` | **17.68** | AAA |
| 亮 · `fg-1` / `bg-app` | **14.70** | AAA |
| 亮 · `fg-2` / `bg-surface` | **9.75** | AAA |
| 亮 · `fg-3` / `bg-surface` | **5.98** | AA |
| 亮 · `fg-3` / `bg-sunken`（表头） | **4.72** | AA（12px 正文的最低线） |
| 亮 · `brand-ink` / `bg-surface` | **9.36** | AAA |
| 亮 · `brand-ink` / `brand-weak` | **7.89** | AAA |
| 亮 · `danger` / `danger-bg` | **6.46** | AA |
| 亮 · `warn` / `warn-bg` | **5.22** | AA |
| 亮 · `ok` / `ok-bg` | **4.99** | AA |
| 亮 · 墨条反白 `#FBFAF7` / `#1B1815` | **16.93** | AAA |
| 暗 · `fg-1` / `bg-surface` | **13.68** | AAA |
| 暗 · `fg-1` / `bg-app` | **14.92** | AAA |
| 暗 · `fg-2` / `bg-surface` | **7.99** | AAA |
| 暗 · `fg-3` / `bg-surface` | **5.17** | AA |
| 暗 · `fg-3` / `bg-app` | **5.64** | AA |
| 暗 · `brand-ink` / `bg-surface` | **9.50** | AAA |
| 暗 · `brand-ink` / `brand-weak` | **7.89** | AAA |
| 暗 · `danger` / `danger-bg` | **6.62** | AA |
| 暗 · `warn` / `warn-bg` | **7.04** | AA |
| 暗 · `ok` / `ok-bg` | **7.14** | AA |
| 暗 · 墨条反白 `#17191C` / `#E8E5DF` | **14.01** | AAA |
| 亮 · `fg-dis` / `bg-surface` | 2.80 | **仅限禁用态**（WCAG 1.4.3 豁免） |
| 暗 · `fg-dis` / `bg-surface` | 2.99 | **仅限禁用态** |

> 现行 `--muted-foreground: oklch(0.552 …)` 在 `--muted` 上是 4.39:1（不达标），本方案的 `fg-3` 在表头底上 4.72:1 是**卡着线过的**——所以规定 `fg-3` 只能用于 ≥12px、且不承载操作含义的文字。

---

## 2. 字体

### 2.1 字族

```css
--font-sans: "Segoe UI Variable Text", "Segoe UI", "Noto Sans SC",
             "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", system-ui, sans-serif;
--font-mono: ui-monospace, "Cascadia Mono", "Consolas", "Noto Sans Mono", monospace;
```

- **不新增字体文件**（阶段一不引入 webfont，避免 FOIT 与许可证问题）。拉丁走系统 grotesque，中文走系统黑体；`Noto Sans SC` 放在 `PingFang` 之前是为了让 Linux 设备（Chromium-on-Linux）也能拿到同一款字形。
- `--font-mono` **只**用于：文件路径、设备名、容器镜像、快捷键、版本号。用于其他地方即为不合格（现在终端/日志/版本号混用，且字号 10.9px）。
- 后期若自托管子集字体（如 `Noto Sans SC` 的 400/500/600 三档，子集 3500 字），只需替换 `--font-sans` 首项，其余 token 不动。

### 2.2 字号阶梯（6 档）

| token | size / line-height | weight | letter-spacing | 用途 | 一屏上限 |
|---|---|---|---|---|---|
| `--fs-mega` | 28 / 34 | 600 | −0.025em | 桌面/手机上的**唯一**大数字（容量、总览读数） | 1 |
| `--fs-h1` | 20 / 26 | 600 | −0.015em | 页面标题（`<h1>`，与窗口标题栏同源） | 1 |
| `--fs-h2` | 15 / 22 | 600 | −0.01em | 区块标题 / 月份头 / 对话框标题 | 3 |
| `--fs-h3` | 13 / 20 | 600（标题）/ 500（按钮） | −0.005em | 卡片标题、按钮、表格主列、列表项 | 不限 |
| `--fs-body` | 13 / 20 | 400 | 0 | 正文段落 | 不限 |
| `--fs-meta` | 12 / 17 | 400 / 500 | 0 或 +0.06em（纯拉丁小标题） | meta、表头、辅助说明、计数 | 不限 |

**规则**：
1. 正文 13px、行高 20px（1.54）——中文 13px 是**信息密度与可读性的交点**；再小笔画糊，再大装不下。
2. **下限 12px**。`text-[10px]`、`text-[0.6rem]`、`text-[0.65rem]` 一律禁止。
3. 一屏最多 4 档字号（mega/h1 与 h2/h3 通常只出现其一）。
4. 标题用 600，按钮/强调用 500，正文 400。**不使用 700**（中文 700 在 13px 下会糊成一团）。
5. 所有指数字/尺寸/百分比 → `font-variant-numeric: tabular-nums`；所有 `td.right`、所有读数条、所有进度百分比。

### 2.3 中文排版细则

- 中英混排**不额外加空格**，靠字体自身间距；
- 行高 ≥ 1.5，段落 `max-width: 72ch`（`.surface-sub` 已是 72ch，沿用）；
- 标点用全角；数字与单位之间不加空格（`89.4 GiB` 例外，SI 规范保留一个细空格）；
- 不用 `text-transform: uppercase` 处理中文；`.t-cap` 的 `+0.06em` 字距只对拉丁小标题生效。

---

## 3. 间距

基准 **4px**，12 步。所有 margin/padding/gap 只能取自下表（允许 0）。

| token | 值 | 典型用途 |
|---|---|---|
| `--sp-1` | 2 | 图标与文字之间的紧贴 |
| `--sp-2` | 4 | 行内元素、图标与标签 |
| `--sp-3` | 6 | 按钮内图标与文字、点与文字 |
| `--sp-4` | 8 | 控件之间、列表行内 |
| `--sp-5` | 12 | 卡片内边距（紧凑）、表格单元格纵向 |
| `--sp-6` | 16 | 卡片内边距（标准）、栅格 gutter |
| `--sp-7` | 20 | 表格单元格横向 |
| `--sp-8` | 24 | 区块之间、页面主留白 |
| `--sp-9` | 32 | 桌面面板外边距、大区块 |
| `--sp-10` | 40 | 空态上方留白 |
| `--sp-11` | 56 | 极少用（落地页级） |

**壳层常量**（不随密度变）：

| 常量 | 值 |
|---|---|
| `--h-bar`（菜单栏） | 40 |
| `--h-winbar`（窗口标题栏） | 34 |
| `--w-rail`（侧栏） | 232（折叠 56） |
| `--h-dock`（Dock） | 68（项 58×58） |
| 抽屉宽 | 336 |
| 工具条高 | 48（紧凑 40） |
| 手机 appbar | 52 |
| 手机 tabbar | 60 + safe-area |

---

## 4. 圆角

只有 6 个值。**圆角变大的方向 = 层级变高的方向**，但最大值只有 10px。

| token | 值 | 用在哪 |
|---|---|---|
| `--r-tag` | 4 | 标签、缩略图、快捷键帽、菜单项图标底 |
| `--r-ctl` | 6 | 按钮、输入、分段控件、菜单项、侧栏项 |
| `--r-surface` | 8 | 卡片、Toast、空态图标底、内嵌面板 |
| `--r-window` | 10 | 窗口、面板、菜单、对话框、Dock |
| `--r-pill` | 999 | **仅**状态点、头像、手机 chip |
| `0` | 0 | 表格、终端、代码块、嵌在卡片里的内层容器 |

**禁止**：同一容器内嵌套两个非零圆角（`rounded-xl` 套 `rounded-xl`）；按钮/输入/标签用 ≥12px 圆角。

---

## 5. 描边

三阶，全部 1px（强调线 2px）：

| 角色 | 值 | 用途 |
|---|---|---|
| 发丝 | `1px solid var(--line-hair)` | 表格行分隔、面板内分区、菜单分隔 |
| 控件边 | `1px solid var(--line-strong)` | 按钮、输入、窗口外框 |
| 强调线 | `2px solid var(--brand)` | **只**用于：选中行/项的左侧规则、Tab 下划线（用 `--fg-1`）、焦点环 |

**描边的变化靠"阶"不靠"粗细"**：悬停 = 发丝 → 控件边；选中 = 加一条 2px 品牌线，**不**加粗整个边框。

---

## 6. 高度

| token | 紧凑 | 标准 | 舒适 | 用在哪 |
|---|---|---|---|---|
| `--h-ctl` | 28 | **32** | 36 | 按钮、输入、分段项容器 |
| `--h-row` | 28 | **36** | 48 | 表格行、列表行 |
| `--pad` | 8 | **12** | 16 | 卡片/单元格内边距 |
| 小按钮 | 26 | 26 | 30 | 工具条内的次级按钮 |
| 图标按钮 | 24 | 24 | 28 | 行尾操作（点击区由 `::before` 扩到 32） |

密度档只换这三个变量（+ 少量由它们派生的 gap），**字号永不随之变化**。
手机端在标准档基础上：可点控件 ≥ 44px（WCAG 2.2 / Android / iOS 一致值），列表行 44–52。

---

## 7. 阴影（4 级）

```css
/* 亮 */
--sh-1: 0 1px 1px rgba(28,25,23,.04), 0 1px 3px rgba(28,25,23,.05);
--sh-2: 0 1px 2px rgba(28,25,23,.05), 0 10px 22px -14px rgba(28,25,23,.24);
--sh-3: 0 2px 4px rgba(28,25,23,.05), 0 22px 48px -24px rgba(28,25,23,.30);
--sh-4: 0 6px 10px -4px rgba(28,25,23,.08), 0 36px 72px -28px rgba(28,25,23,.38);

/* 暗（同一语义，换成分离感靠上边 1px 亮线 + 更深的投影） */
--sh-1: 0 1px 0 rgba(255,255,255,.03), 0 1px 2px rgba(0,0,0,.40);
--sh-2: 0 1px 0 rgba(255,255,255,.04) inset, 0 12px 28px -16px rgba(0,0,0,.70);
--sh-3: 0 2px 4px rgba(0,0,0,.35), 0 28px 56px -26px rgba(0,0,0,.80);
--sh-4: 0 8px 12px -4px rgba(0,0,0,.45), 0 40px 80px -30px rgba(0,0,0,.90);
```

- `sh-1` 卡片静止；`sh-2` 桌面面板 / 非活动窗口；`sh-3` 活动窗口 / 菜单 / Toast；`sh-4` 拖拽中的窗口 / 对话框。
- **不允许第 5 级**，也不允许在 `hover` 时"抬高阴影"作为主要反馈（反馈用背景色，位移 ≤ 1px）。

### z 轴（唯一的层叠真源）

| token | 值 | 层 |
|---|---|---|
| `--z-wall` | 0 | 桌面面板/仪表 |
| `--z-window` | 10 | 窗口（同一层内按 DOM 顺序 + `data-window-z`） |
| `--z-dock` | 30 | Dock（永远可点） |
| `--z-bar` | 40 | 菜单栏 |
| `--z-pop` | 45 | 菜单 / 右键菜单 / 弹出层 |
| `--z-ovl` | 50 | 模态遮罩 |
| `--z-toast` | 70 | Toast（最高） |

> 与现行 `app.css:139-145` 的差异：`--z-palette`(60) 合并进 `--z-ovl`（命令面板就是一个模态）；`--z-toast` 从 1000 降到 70（1000 只是"谁也不敢超过我"的数字，不是层级）。迁移时按"顺序不变"原则做即可。

---

## 8. 动效

| token | 值 | 用在哪 |
|---|---|---|
| `--dur-1` | 80ms | 颜色/背景切换（hover、选中） |
| `--dur-2` | 120ms | 控件状态（描边、图标色）、菜单出现 |
| `--dur-3` | 160ms | 面板/抽屉进出、Toast |
| `--dur-4` | 220ms | 窗口最大化/还原、吸附预览 |
| `--ease-out` | `cubic-bezier(.2,.75,.25,1)` | 进入（默认） |
| `--ease-inout` | `cubic-bezier(.4,0,.2,1)` | 位移/尺寸变化 |
| 吸附曲线 | `cubic-bezier(.34,1.3,.64,1)` | **唯一**允许带轻微过冲的曲线，只用于窗口吸附预览 |

**规则**：
1. 任何交互动效 ≤ 220ms；超过即为"让人等动画"。
2. 不允许无限循环动画，只有两个例外：加载条（1.4s 不确定进度）、骨架闪烁（1.6s），二者在 `prefers-reduced-motion` 下停止。
3. 反馈优先级：**背景色 > 描边色 > 位移 > 阴影 > 缩放**。Dock 悬停位移 ≤ 2px，缩放 ≤ 1.06。
4. 全局 `@media (prefers-reduced-motion: reduce)` 把时长压到 0.01ms（沿用现行 `app.css:628-638` 的做法，已达标）。

---

## 9. 栅格与断点

- **12 列**，gutter 16（手机 8），列间距只用 `--sp-*`。
- 内容最大宽 **1440**（含 24 内边距）；≥1600 时左右留白增加，内容不再变宽——这修掉"2560px 下设备表被拉到 2500px"的问题。
- 断点**只用 Tailwind 现有四档**，不新增 `--breakpoint-*`，避免与全仓 93 处 `sm:` 冲突：

| 名称 | 宽度 | 语义 | 关键变化 |
|---|---|---|---|
| base | < 640 | 手机 | 桌面隐喻退场：appbar + 读数带 + 九宫格 + 三 Tab + 底部选中条 |
| `sm` | ≥ 640 | 大手机/竖屏平板 | 网格 3→4 列 |
| `md` | ≥ 768 | 平板 | 侧栏以抽屉形式出现 |
| `lg` | ≥ 1024 | 笔记本 | 侧栏常驻（232），窗口化 |
| `xl` | ≥ 1280 | 桌面 | 三栏（侧栏 + 主区 + 抽屉 336） |

- 照片网格：3 / 4 / 5 / 6 列（base/sm/lg/xl），`gap: 3px`。
- 表格在 `md` 以下不横向滚动，而是**换成两行列表行**（名称 + meta 第二行），保留 44px 触控高度。

---

## 10. 密度档位

`data-density="compact | standard | comfortable"` 挂在 `<html>` 上。

| | compact | standard（默认） | comfortable |
|---|---|---|---|
| 表格行 | 28 | 36 | 48 |
| 控件高 | 28 | 32 | 36 |
| 内边距 | 8 | 12 | 16 |
| 字号 | **13 不变** | 13 | 13 |
| 行内 gap | 6 | 8 | 12 |
| 典型使用者 | 管理员看 200 块盘 | 所有人 | 触屏 / 投屏演示 |

**为什么密度不缩字号**：现行界面用 10–11px 换密度，结果"信息多但看不清"。把行高压到 28px 已经能多放 30% 的行，而字号保持 13px 可读。

---

## 11. 可直接粘贴的实现

```css
:root {
  color-scheme: light;

  /* 中性阶（暖灰/纸） */
  --n-0:#ffffff; --n-25:#fbfaf7; --n-50:#edeae2; --n-100:#e9e4d9; --n-150:#e0dacd;
  --n-200:#d7cfc0; --n-300:#c4baa8; --n-400:#a69984; --n-500:#8b8171; --n-600:#6c6253;
  --n-700:#4a4339; --n-800:#2e2923; --n-900:#1b1815;

  /* 语义表面 */
  --bg-app:var(--n-50); --bg-sunken:var(--n-100); --bg-surface:var(--n-0);
  --bg-hover:var(--n-100); --bg-active:var(--n-150);
  --bg-inverse:var(--n-900); --fg-inverse:var(--n-25);
  --line-hair:var(--n-200); --line-strong:var(--n-300);
  --fg-1:var(--n-900); --fg-2:var(--n-700); --fg-3:var(--n-600); --fg-dis:var(--n-400);

  /* 品牌 */
  --brand:#1d5f63; --brand-ink:#164e51; --brand-weak:#e2eeed; --brand-line:#b9d6d5;

  /* 状态 */
  --ok:#28724c; --ok-bg:#e5f0e9; --ok-line:#c0dccb;
  --warn:#8a5a0e; --warn-bg:#faf0da; --warn-line:#ebd9b2;
  --danger:#93302a; --danger-bg:#f8e6e4; --danger-line:#eecdc8;

  /* 字阶 */
  --fs-mega:28px; --lh-mega:34px; --fs-h1:20px; --lh-h1:26px;
  --fs-h2:15px; --lh-h2:22px; --fs-h3:13px; --lh-h3:20px;
  --fs-body:13px; --lh-body:20px; --fs-meta:12px; --lh-meta:17px;

  /* 间距 / 圆角 */
  --sp-1:2px; --sp-2:4px; --sp-3:6px; --sp-4:8px; --sp-5:12px; --sp-6:16px;
  --sp-7:20px; --sp-8:24px; --sp-9:32px; --sp-10:40px; --sp-11:56px;
  --r-tag:4px; --r-ctl:6px; --r-surface:8px; --r-window:10px; --r-pill:999px;

  /* 尺寸 */
  --h-row:36px; --h-ctl:32px; --pad:12px; --h-bar:40px; --h-winbar:34px;
  --h-dock:68px; --w-rail:232px;

  /* 阴影 / 动效 / 层级（见 §7 §8） */
  --sh-1:0 1px 1px rgba(28,25,23,.04), 0 1px 3px rgba(28,25,23,.05);
  --sh-2:0 1px 2px rgba(28,25,23,.05), 0 10px 22px -14px rgba(28,25,23,.24);
  --sh-3:0 2px 4px rgba(28,25,23,.05), 0 22px 48px -24px rgba(28,25,23,.30);
  --sh-4:0 6px 10px -4px rgba(28,25,23,.08), 0 36px 72px -28px rgba(28,25,23,.38);
  --dur-1:80ms; --dur-2:120ms; --dur-3:160ms; --dur-4:220ms;
  --ease-out:cubic-bezier(.2,.75,.25,1); --ease-inout:cubic-bezier(.4,0,.2,1);
  --z-wall:0; --z-window:10; --z-dock:30; --z-bar:40; --z-pop:45; --z-ovl:50; --z-toast:70;
}

[data-theme="dark"], .dark {
  color-scheme: dark;
  --bg-app:#131417; --bg-sunken:#17191c; --bg-surface:#1b1d21;
  --bg-hover:#23262a; --bg-active:#2a2e33;
  --bg-inverse:#e8e5df; --fg-inverse:#17191c;
  --line-hair:#2c3034; --line-strong:#3b4045;
  --fg-1:#eae7e1; --fg-2:#b6b2aa; --fg-3:#928e86; --fg-dis:#6a6761;
  --brand:#4fa3a5; --brand-ink:#86cfcd; --brand-weak:#16302f; --brand-line:#275150;
  --ok:#6fbd90; --ok-bg:#14251c; --ok-line:#27402f;
  --warn:#d9a441; --warn-bg:#2a2113; --warn-line:#453517;
  --danger:#e08b82; --danger-bg:#2b1715; --danger-line:#4a2521;
  --sh-1:0 1px 0 rgba(255,255,255,.03), 0 1px 2px rgba(0,0,0,.40);
  --sh-2:0 1px 0 rgba(255,255,255,.04) inset, 0 12px 28px -16px rgba(0,0,0,.70);
  --sh-3:0 2px 4px rgba(0,0,0,.35), 0 28px 56px -26px rgba(0,0,0,.80);
  --sh-4:0 8px 12px -4px rgba(0,0,0,.45), 0 40px 80px -30px rgba(0,0,0,.90);
}

[data-density="compact"]    { --h-row:28px; --h-ctl:28px; --pad:8px; }
[data-density="comfortable"]{ --h-row:48px; --h-ctl:36px; --pad:16px; }
```

`@theme inline` 里只需把语义名暴露成工具类（**不暴露中性阶**）：

```css
@theme inline {
  --color-app: var(--bg-app);
  --color-surface: var(--bg-surface);
  --color-sunken: var(--bg-sunken);
  --color-hover: var(--bg-hover);
  --color-active: var(--bg-active);
  --color-hair: var(--line-hair);
  --color-strong: var(--line-strong);
  --color-ink: var(--fg-1);
  --color-ink-2: var(--fg-2);
  --color-ink-3: var(--fg-3);
  --color-brand: var(--brand);
  --color-brand-ink: var(--brand-ink);
  --color-brand-weak: var(--brand-weak);
  --color-ok: var(--ok);      --color-ok-bg: var(--ok-bg);
  --color-warn: var(--warn);  --color-warn-bg: var(--warn-bg);
  --color-danger: var(--danger); --color-danger-bg: var(--danger-bg);
  --radius-ctl: var(--r-ctl); --radius-surface: var(--r-surface);
  --radius-window: var(--r-window);
  --text-meta: var(--fs-meta); --text-body: var(--fs-body);
  --text-h3: var(--fs-h3); --text-h2: var(--fs-h2);
  --text-h1: var(--fs-h1); --text-mega: var(--fs-mega);
}
```

> 注意：Tailwind v4 的 `--text-*` 只给 `font-size`，行高要显式给（`leading-[--lh-body]` 或组件类）。样机里用的是 `.t-h1/.t-h2/.t-h3/.t-meta` 这类 `@layer components` 类，落地时二选一即可。

---

## 12. 迁移映射（旧 → 新）

| 旧（`app.css`） | 新 | 备注 |
|---|---|---|
| `--background` | `--bg-app` | 亮色由白改纸 `#EDEAE2`（这是最容易被感知的一处） |
| `--card` | `--bg-surface` | 亮色仍是白，**与页面底拉开 8% 亮度** |
| `--muted` | `--bg-sunken` | 表头/侧栏用它，不再用 `color-mix(muted 45%)` |
| `--muted-foreground` | `--fg-3` | 对比度 4.39 → 5.98（亮）/ 5.17（暗） |
| `--border` | `--line-hair` | 暗色从 `rgba(255,255,255,.14)` 改为实色 `#2C3034`（避免叠加后发灰） |
| `--input` | `--line-strong` | 输入框描边不再比卡片边框淡 |
| `--primary`（近黑） | `--fg-1` | 主按钮仍用墨色，语义不变 |
| `--accent` | `--bg-hover` | 悬停只改背景，不改文字色 |
| `--destructive` | `--danger` | 变体：危险**实心**红只用于确认框 |
| `--success/--warning/--info` | `--ok/--warn/（info 并入 brand）` | `info` 与品牌色合并，消掉第 5 个色相 |
| `--radius*` 四档 | 仅 4/6/8/10 | 删掉 `calc()` 派生，避免各处出现 12/14 |
| `--chart-1..5` | 保留，但降饱和 | 图表不是本阶段重点，先只做"不刺眼" |

**迁移顺序建议**：先上 token（不改组件）→ 再改 `ui/*` 原语的 `tv()` 变体 → 再改壳层（`+layout`/`window`/`dock`）→ 最后逐页替换硬编码色。每一步都能独立回滚。
