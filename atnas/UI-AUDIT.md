# ATNAS WebUI 诊断与改造方案

> 作者：UI 设计师（The Agency）｜ 汇总与复核：协调者
> 代码位置：`E:\atnas\atnas`，基线 `72d51b1b`
> 生成日期：2026-12-10
> 方法：源码静态统计 + 门禁实跑。**未打开浏览器，无任何渲染截图。**
> 对标基准：飞牛 fnOS / ZimaOS —— **无截图、无版本号可复核**（见 §6），因此"对标"结论均为结构类比，不是视觉验收。

---

## 协调者复核记录（阅读本文前先看这段）

本报告的数值经协调者逐项复算。结论：**主要统计准确，两处需修正**。

### 已独立复核确认 ✅

| 断言 | 复算值 | 状态 |
|---|---|---|
| 原生 `<button` 231 / `<Button>` 529 | 231 / 529 | 一致 |
| 原生 `<input` 226 / `<Input>` 163 | 226 / 163 | 一致 |
| 原生 `<select` 117 / `<Select>` **0** | 117 / 0 | 一致 |
| 原生 `<table` 39 / `<Table>` **0** | 39 / 0 | 一致 |
| `<Tooltip>` `<Separator>` `<Skeleton>` 均 0 | 0 / 0 / 0 | 一致 |
| 硬编码调色板类 ≈977 | **983** | 一致（口径微差） |
| `animate-pulse` 16 / `prefers-reduced-motion` 0 | 16 / 0 | 一致 |
| `role="progressbar"` 1、`aria-invalid` 8 | 1 / 8 | 一致 |
| 单击确认 `await confirm(` 79 | 79 | 一致 |
| `ConfirmDangerousDialog` **不是**死代码（推翻 R14） | 组件在 `+layout.svelte:11,994` 全局挂载；`confirmDangerous(` 5 处（不含测试） | 专家正确，我的旧结论错误 |
| 路由页 29 个、**无** `subvolume-detail` | 29 个 `+page.svelte` | 专家正确，我的旧文档错误 |

### 需修正 ❌

| 断言 | 专家值 | 复算值 | 说明 |
|---|---|---|---|
| 缺 `<h1>` 的页面数 | 7 | **25**（仅 `licenses` `menu` `portal` `share/[token]` 有） | 专家**低估**。这是本文最该优先修的项之一，已升级为棘轮门禁 |
| `confirmDangerous` 调用点 | 3 | **5**（排除测试文件） | 专家**低估**；含测试文件计 11 |

### 已随本轮落地

- 新增 `webui/src/lib/design-system.ratchet.test.ts`（19 个断言，**已验证有牙**：注入 300 个原生按钮 → 531 > 231 → 失败；移除后恢复）。
- WebUI 门禁从 397 → **416** 个用例，`svelte-check` 仍 0 errors / 0 warnings。
- 修正 `atnas/BASELINE.md`（路由数、原语零引用）与 `atnas/RISK-REGISTER.md` R14（推翻死代码结论）。

---

> 代码位置：`E:\atnas\atnas`（HEAD `72d51b1b`，工作树干净）
> 对标基准：飞牛 fnOS / ZimaOS（**无截图、无版本号可复核**，见 §6）
> 生成日期：2026-12-10 ｜ 撰写方式：源码静态统计 + 门禁实跑 ｜ **未打开浏览器，无任何渲染截图**

---

## 0. 证据边界与方法（先说清楚哪些是实测）

### 0.1 本轮实际执行过的命令（实测）

| 命令 | 结果 |
|---|---|
| `cd webui && npm run check` | `svelte-check found 0 errors and 0 warnings`（退出码 0）**实测通过** |
| `cd webui && npx vitest run` | `Test Files 49 passed (49) / Tests 397 passed (397)`，8.53s，**实测通过** |

门禁基线确认与 `PROJECT.md` §6 的描述一致。下文所有改造建议都以此为零点，均不新增 npm 依赖。

### 0.2 统计口径

- 全部计数用 `Select-String -CaseSensitive` 在 `.svelte`/`.ts` 上做，**排除** `webui/src/lib/components/ui/**`（原语自身）与 `node_modules`。
- 大文件行数以 `Get-Content | .Count` 为准。**与简报/风险册数字有出入**，因为统计口径不同（`wc -l` vs 行数组）：

| 文件 | 简报/R15 数字 | 本轮实测 |
|---|---|---|
| `routes/apps/+page.svelte` | 3158 | **3314** |
| `routes/filesystems/+page.svelte` | 2790 | **2924** |
| `routes/vms/+page.svelte` | 2223 | **2339** |
| `routes/+layout.svelte` | — | **1634** |
| `routes/settings/+page.svelte` | — | **2015** |

- **路由数量修正**：简报列的 27 页含 `subvolume-detail`，**该目录不存在**。实测是 `routes/` 下 28 个目录 + 根 `+page.svelte` = **29 个页面**。

### 0.3 标注约定

- **【实测】**＝本轮跑过命令或读源码可直接复核（附路径:行号）。
- **【推断】**＝从代码结构推出，但没有运行时/渲染证据。
- **【未验证】**＝需要浏览器、真实 engine 或对标产品截图才能确认。

---

## 1. 现状诊断

### 1.1 设计系统入口与成熟度

**入口（自己找的结果）**：

| 层 | 位置 | 说明 |
|---|---|---|
| Token 定义 | `webui/src/app.css:7-86` | shadcn-svelte 标准 33 个语义变量（`--background`/`--card`/`--muted`/`--destructive`/`--chart-1..5`/`--sidebar-*`），oklch 色彩空间 |
| Token → Tailwind 映射 | `webui/src/app.css:88-124` | `@theme inline` 暴露为 `bg-card`、`text-muted-foreground` 等 |
| 暗色 token | `webui/src/app.css:50-86` | `.dark` 覆盖同名变量 |
| 组件注册表 | `webui/components.json` | shadcn-svelte schema，`baseColor: zinc`，`ui → $lib/components/ui` |
| 变体引擎 | `tailwind-variants` 3.2.2 | 仅 `button`、`badge` 两处用 `tv()`（`ui/button/button.svelte:6-31`、`ui/badge/badge.svelte:4-20`） |
| 工具函数 | `webui/src/lib/utils.ts` | `cn()` = `twMerge(clsx())`；另有 `requiredFieldCls()` 表单必填提示 |

**结论：有 token 体系，但没有"状态/语气"层，也没有排版与间距层。** 【实测】

1. **语义变量缺 status 组**：全量 token 里只有 `--destructive` 一个"状态色"，没有 success / warning / info，也没有各自的 `-foreground` 与"soft 背景"变体。【实测 `app.css:7-48`】
   → 直接后果：所有"健康/告警/降级/缺失"状态只能硬编码调色板，见 §1.3。
2. **Badge 只有 4 个变体**（`default/secondary/destructive/outline`，`ui/badge/badge.svelte:10-19`），没有 `success`/`warning`/`info`，也没有 `size`。
   → 实际后果：`apps/+page.svelte`、`users/+page.svelte:678-682`、`disks`、`subvolumes` 各自手写彩色 `<span>` 代替 badge。
3. **Button 的视觉语言已被改动**，注入了霓虹辉光：`ui/button/button.svelte:14-15`
   `default` = `border-2 border-transparent hover:border-blue-400/80 hover:shadow-[0_0_12px_rgba(96,165,250,0.4)]`；
   `outline` = `border-2 border-blue-500/45 hover:border-blue-400/75`。
   → 【推断】这是"游戏外设"审美，与 fnOS/ZimaOS 的扁平/柔和风格方向相反；而且每级按钮都带 `border-2`，使 shadcn 原始的气泡盒尺寸整体变大 4px。这是全仓按钮"看起来偏重"的根因。
4. **无字体族声明**：`app.html` 无字体引入，`app.css` 无 `@font-face`/`font-family` 覆盖 → 走 Tailwind 默认 `ui-sans-serif` 栈；`font-mono` 用于版本号/设备路径。没有品牌字体，也没有中文优先字族（`PingFang SC`/`Noto Sans SC` 均未声明）。【实测】

### 1.2 原语覆盖率（真实比例）

**11 个原语族 = 50 个 `.svelte` 文件**（button 1、badge 1、card 7、chart 3、dialog 10、input 1、label 1、select 12、separator 1、table 8、tooltip 5）。【实测 `lib/components/ui/**`】

| 控件 | 原语用法 | 原生元素 | 原语占比 | 判定 |
|---|---|---|---|---|
| 按钮 | `<Button>` **529** | `<button>` **231** | **69.6%** | 已基本迁移，仍有 30% 裸按钮 |
| 输入框 | `<Input>` **163** | `<input>` **226** | **41.9%** | 以原生为主（与 BASELINE 一致） |
| 下拉 | `<Select>` **0** | `<select>` **116** | **0%** | **原语完全未被使用** |
| 表格 | `<Table>` **0** | `<table>` **39** | **0%** | **原语完全未被使用** |
| 提示 | `<Tooltip>` **0** | `title=` 属性约 40 处 | **0%** | **原语完全未被使用** |
| 分隔线 | `<Separator>` **0** | `<div class="border-t/border-b">` | **0%** | **原语完全未被使用** |
| 卡片 | `<Card>` 168 | — | — | 使用良好 |
| 徽章 | `<Badge>` 98 | 手写彩色 `<span>` 若干 | — | 使用良好但变体不够 |
| 对话框 | Dialog 族被 **8** 个文件引用 | 手写 `fixed inset-0` 遮罩 **15 处** | — | 两条并行实现，见 §3.4 |

**裸按钮最严重的页面**【实测，`<button>` / `<Button>`】：
`settings` 24/35、`+layout` 22/6、`subvolumes` 21/30、`apps` 17/52、`portal` **14/0**、`update` 13/12、`files` 11/32、`filesystem` 9/43。

**结论：**
- 4 个原语是"摆设"（select / table / tooltip / separator 全仓 0 引用）。这不是"未完成"，是**负资产**：它们让 `npm run check` 与文件树看起来治理良好，但没有任何约束力。
- **原生 `<input>` 与 `<Input>` 并存导致两种控件高度**：`<Input>` 是 `h-9`（`ui/input/input.svelte:37`），页面里的原生输入大量写 `h-8`（如 `routes/operations/+page.svelte:299,322`）。全仓 `h-8` **125** 处 vs `h-9` **76** 处 → 【推断】表单在视觉上"高矮不齐"，尤其同一表单内混用时。
- 原生文件输入之外，`<input type="checkbox">` **66** 处全部未加样式 → 浏览器原生外观，在暗色主题下靠 `color-scheme: dark`（`app.css:54`）兜底。

### 1.3 暗色模式

实现方式：`.dark` 类挂在 `<html>`（`lib/theme.svelte.ts:22-24`），`app.html` 里在首屏前内联脚本抢先应用，避免闪烁（`app.html:8-13`）。

**做对的部分**【实测】：`color-scheme: light/dark` 显式声明（`app.css:15,54`）——注释里说明这是修 Chromium-on-Linux 下 `<select>` 弹层白字的真问题（#377、#507），`option/optgroup` 还额外钉了背景色（`app.css:141-145`）。这是很到位的暗色细节。

**问题（全部实测）**：

1. **`dark:` 变体全仓只有 10 处**，而硬编码调色板颜色有 **977 处**（语义 token 类名 2845 处）。
   → 结论：暗色不是"两套 token 驱动"，而是**硬编码颜色恰好两套主题下都能看**。一旦要做第三套主题（或调色板微调），977 处得逐个改。
2. **Toast 是暗色专用**：`lib/components/Toasts.svelte:12-14`
   ```
   success → border-green-900 bg-green-950 text-green-200
   error   → border-red-900  bg-red-950  text-red-200
   ```
   → 【推断】浅色主题下会弹出一块**近黑的绿色方块**，与 `bg-card` 的白底界面强烈冲突。这是本轮最容易被肉眼一眼看出的暗色缺陷。
3. **硬编码近黑代码面板** `bg-[#0f1117]` 共 9 处：`apps/+page.svelte:3116,3176,3294,3308`、`files/+page.svelte:1292`、`logs/+page.svelte:209`、`terminal/+page.svelte:234`、`vms/+page.svelte:2281,2311`。
   → 在浅色主题下，日志/终端/VM 控制台是"永远的黑底"，与主题脱钩（可接受，但没有声明为"终端语义色"）。
4. **`prefers-reduced-motion` 全仓 0 命中**，而 `animate-pulse` 用了 **16** 处，包括常驻顶栏的告警横幅（`+layout.svelte:1331,1340`）和网络回滚倒计时（`:1398`）。
   → 【实测缺口】WCAG 2.3.3 不满足；对前庭敏感用户，屏幕中央有一个永久脉动的琥珀色按钮。
5. **系统主题变化不监听**：`theme.svelte.ts:10` 只在初值读一次 `matchMedia`，没有 `addEventListener('change')`。【实测】

### 1.4 响应式

**断点使用统计**【实测，非 ui 目录】：`sm:` **93**、`lg:` **33**、`xl:` **16**、`md:` **9**、`2xl:` **1**、`max-*:` **0**。

**壳层完全没有移动端方案**：
- 侧栏固定宽度：`+layout.svelte:1140` `w-[200px]`（折叠时 `w-[52px]`/`w-[72px]`，`:1140`）。
- 主内容固定内边距：`+layout.svelte:1580` `<main class="… {currentNav.href === '/terminal' ? 'p-2' : 'p-6'}">` —— **无 `p-4 sm:p-6`**。
- 顶栏 `h-14 px-6`（`+layout.svelte:1311`）。
- 唯一和视口宽度有关的逻辑：`+layout.svelte:258` 首帧读 `window.innerWidth < 768` 决定折叠态，**不响应 resize、不建抽屉、不遮挡**。

→ 【推断】在 375–640px 视口下：200px 侧栏 + 24px×2 内边距 = 内容区仅 ~127px。这不是"不完美"，是**不可用**。**这条需要用真实设备确认（未验证）**，但 CSS 上算得出来。

**页面内部反而有响应式**：
- Dashboard 网格是自适应的：`lib/dashboard.svelte.ts` 的 `dashboardWidgetWidthClass` 输出 `col-span-12 md:col-span-6 … xl:col-span-3`。
- `/operations` 有 `p-4 sm:p-6`（`operations/+page.svelte:193`）、卡片 `flex-col … sm:flex-row`（`:221`）。
- `/portal` 有自己的响应式外壳：`mx-auto … max-w-6xl px-4 sm:px-6`（`portal/+page.svelte:232,252`），`hidden sm:block` 收缩元素。

→ 结论：**产品里有两套设计语言**。普通用户门户（`/portal`，406 行、0 个原语、14 个裸按钮）比管理后台外壳更"现代"：吸顶栏 + 居中限宽 + 响应式。管理后台则是一个固定宽侧栏 + 固定 p-6 的桌面壳。**fnOS/ZimaOS 的移动端是一等公民**（fnOS 有独立 App 端），这一层要补。

**容器宽度不统一**【实测 `mx-auto max-w-*`】：
`max-w-xl`（services、vpn）、`max-w-3xl`（users）、`max-w-4xl`（firewall、licenses、operations）、`max-w-6xl`（portal）、`max-w-7xl`（menu）、**完全无限宽**（apps、filesystems、vms、disks、files、subvolumes、backups、logs、terminal、help、hardware、sharing、alerts）。
→ 直接后果：**切页时内容左右边缘跳动**；在 2560px 屏上，`/filesystems` 的设备表被拉到 2500px 宽。
另外 `/operations`、`/licenses` 在 `p-6` 的 `<main>` 里又加了 `p-4/p-6` → **双重内边距 40px**。

**字阶：没有 scale，全是任意值**【实测】：
- `text-xs` 1329、`text-sm` 840、`text-base` 仅 25、`text-lg` 43、`text-xl+` 37。
- 任意值：`text-[0.6*]` **183**、`text-[0.65*]` **85**、`text-[0.7*]` **70**、`text-[0.68*]` 15、`text-[10px]` **41**。
→ **≥394 处字号小于 12px**（0.6rem≈9.6px、0.65rem≈10.4px、0.68rem≈10.9px、0.7rem≈11.2px、10px）。侧栏 footer 的版本号就是 `text-[0.68rem]`（`+layout.svelte:1274-1299`）。
→ 【推断】这是"信息密度高"的主要来源：靠**缩小字号**而不是靠**收紧行高与间距**来塞信息。fnOS/ZimaOS 的做法相反：主体文字 13–14px，靠分组与留白控制密度。

### 1.5 空 / 载入 / 错误 / 进度状态覆盖

**载入态：基本靠一个全局条**【实测】
- 唯一全局提示：`+layout.svelte:1581-1585`，当 `isBusy()`（`lib/toast.svelte.ts:47-52` 计数器）为真时在视口顶部画一条 `h-0.5` 的不确定进度条。
- **`<Skeleton>` 全仓 0 处**（骨架屏完全没有）。
- `animate-spin` 18 处 / `animate-pulse` 16 处，都是就地手写。
- 页内自建 `loading` 布尔：`apps` 6、`filesystems` 20、`update` 14、`operations` 11、`files` 10 —— **每页各写一遍**。

**空态：覆盖不均**【实测文本匹配】
- 做得好的样板是 `operations/+page.svelte:202-215`：错误态（带 Retry）+ 空态，两段分开且都有解释性文案。
- 弱覆盖：`disks` 0、`services` 0、`sharing` 0、`ups` 0、`menu` 0、`licenses` 0、`vpn` 0。

**错误态：有 toast，但没有页内可定位的错误**【实测】
- `withToast()` 被 **24 个文件**引用（`lib/toast.svelte.ts:58`），把 RPC 异常统一转成 8 秒 toast —— 这是全仓最好的基础设施。
- 但 `catch` 块共 **242** 处，其中大量是 `catch { /* ok */ }` 静默吞掉；页内 `role="alert"` 只有 **20** 处、`aria-live` **10** 处（27+ 页里）。
- → 【推断】失败几乎只能从右下角 toast 得知；用户视线在页面中部时**不会看到**，且 toast 消失后无痕。

**长任务进度：只有一个真进度条**【实测】
- `role="progressbar"` 全仓 **1** 处（`+layout.svelte:1018`，引擎启动）。
- `aria-valuenow` 全仓 **1** 处（同上）。
- `/operations` 的 scrub / evacuate 进度条是裸 `<div style="width: …%">`（`operations/+page.svelte:255-260`），**无 role、无 aria-valuenow、无 aria-valuetext、无 ETA、无速率**。
- 轮询：≥20 处 `setInterval`，周期从 2s（`apps/+page.svelte:1221`）到 30s（`disks/+page.svelte:35`）；`/operations` 4s（`operations/+page.svelte:72`）。
- 服务器**已有**推送通道 `client.onEvent`（`lib/rpc.ts:380`），但只有 **6** 个文件用它：`alerts`、`filesystems`、`services`、`sharing`、`subvolumes`、根 `+page.svelte`。

### 1.6 无障碍实测指标

| 指标 | 数值 | 判读 |
|---|---|---|
| `aria-label=` | 88 | 图标按钮覆盖尚可 |
| `<label>` / `for="` | 224 / 271 | 表单标签绑定量不小 |
| `aria-invalid` | **8** | 对比 `requiredFieldCls` 的 **62** 处调用 → **54 处"必填校验"只有琥珀色边框，屏幕阅读器完全无感** |
| `aria-describedby` | **7** | 同上，错误文案没有关联到控件 |
| `aria-live` | 10 | 异步结果变更对 AT 基本静默 |
| `role="alert"` | 20 | — |
| `role="progressbar"` | 1 | 见 §1.5 |
| `focus:outline-none` / `focus-visible:ring` | 35 / 16 | 有 35 处剥离了默认焦点环，只有 16 处补了替代环 → 【推断】部分控件键盘聚焦时无可见指示 |
| `svelte-ignore` 抑制 | **6**（`a11y_no_static_element_interactions` 3、`a11y_autofocus` 2、`a11y_media_has_caption` 1） | 抑制量很小，说明 `svelte-check 0 warnings` **不是**靠压制换来的 |
| 标题结构 | `<h1>` 9、`<h2>` 41、`<h3>` 51、`<h4>` 22 | — |
| **零标题的页面** | `filesystems`（2924 行！）、`logs`、`operations`、`sharing`、`terminal`、`share/[token]`、`shares` | 页面没有 `<h1>`：标题只存在于顶栏（`+layout.svelte:1314`）的纯文本里 → 屏幕阅读器按标题跳转时**没有落点** |

**触控目标**：按钮 `size="xs"` = `h-6`（24px）、`sm` = `h-7`（28px）、`default` = `h-8`（32px）（`ui/button/button.svelte:22-27`）。全部**低于 WCAG 2.5.8 的 24×24 最低值**（`h-6` 刚好 24px，但 `xs` 的 `px-2 text-xs` 在含图标时实际可点区更小）。`min-h-11`/`h-11`（44px 目标）仅 3 处。

---

## 2. 页面层级与导航

### 2.1 现状结构（实测）

`lib/navigation.ts` 是唯一真源：**4 个分组 + 7 个顶层项 = 22 个条目**，另有 `LAUNCHER_NAV_ITEM`、`PORTAL_NAV_ITEM` 两个特殊项。

```
Dashboard        /                                    (顶层, commonRank 0)
Storage          Filesystems Subvolumes Disks Operations Files
Sharing          /sharing                             (顶层单项，不是组)
Protection       Backups Alerts Firewall TLS Ingress VPN
Compute          VMs Apps
Terminal         /terminal                            (顶层单项)
System           Services Hardware Logs Update Access Control Settings
```

**29 个页面 vs 22 个导航条目的缺口**【实测：`href="/xxx"` 全仓扫描】：

| 页面 | 在导航树里？ | 入口 | 结论 |
|---|---|---|---|
| `/ups` | ❌ **不在** | **全仓 `href="/ups"` 命中 0** | **真正的孤儿页**（295 行，只有手输 URL 可达）。更糟：`services` 的搜索关键词里写了 `ups/nut/battery/power/shutdown/uninterruptible`（`navigation.ts:118`），**搜 "UPS" 会把你带到没有 UPS 内容的 Services 页** —— 搜索在说谎 |
| `/help` | ❌ | 只在顶栏 `?` 图标的浮层里（`+layout.svelte:1442`），且浮层靠 `onmouseleave` 关闭 | 发现性依赖一个 15px 图标 |
| `/licenses` | ❌ | 只在侧栏 footer 的极小文字上（`+layout.svelte:1274`） | 同上 |
| `/shares` | ❌ | 11 行重定向页 → `/sharing#guest` | 遗留路由，可保留但应标记 |
| `/share/[token]` | ❌ | 公开访客页，`isPublicShare` 分支（`+layout.svelte:997`） | 合理 |
| `/menu` | 特殊 | `LAUNCHER_NAV_ITEM`，仅在 `menuStyle==='launcher'` 时渲染（`+layout.svelte:1238`） | 合理 |
| `/portal` | 特殊 | `PORTAL_NAV_ITEM`，仅标准用户（`navigation.ts:142`） | 合理 |

**层级问题（对照 fnOS/ZimaOS）**：

| # | 问题 | 证据 | fnOS/ZimaOS 的做法 |
|---|---|---|---|
| 1 | **顶层项与分组混排，深度恒为 2** | `NAVIGATION` 里 `Sharing`、`Terminal` 是单项，其余是组（`navigation.ts:71-126`） | fnOS 首页是**图标能力网格**，配置项统一收进「控制面板」二级；ZimaOS 首页是 **System / Storage / Network 面板卡 + 顶部搜索 + 右侧已装应用列表** |
| 2 | **"Sharing" 只有一个页面却是顶层项**，而"Protection" 塞了 6 个不相关的东西 | `navigation.ts:86`（单页）vs `:87-100`（backups+alerts+firewall+tls+ingress+vpn） | 备份/快照属于"数据保护"，防火墙/TLS/Ingress/VPN 属于"网络与接入" —— 当前把它们混为一组 |
| 3 | **告警（Alerts）埋在 Protection 组里** | `navigation.ts:94` | fnOS/ZimaOS 把告警/健康做成**常驻指示器**（我们的侧栏其实已经有了 `systemStatus` 带，`+layout.svelte:1170-1202`，但告警页仍在深处） |
| 4 | **Access Control（用户）与 Settings 同级**，且都要滚到 System 组末尾 | `navigation.ts:122-123` | 用户/权限在 fnOS 里是「控制面板 > 用户与组」，属于配置域 |
| 5 | **"Operations" 放在 Storage 组里**，但它是跨域任务中心（备份、更新也会产生长任务） | `navigation.ts:82` | fnOS 有独立的「任务」入口 |
| 6 | **Orphan `/ups`** | 见上 | — |
| 7 | **`Common` 模式只有 9 项**（`commonRank 0-8`：dashboard/filesystems/subvolumes/disks/files/apps/vms/backups/logs） | `navigation.ts:72-120`；`commonNavigation()` `:153-157` | fnOS 桌面可自定义，ZimaOS 首页就是"最常用面板" —— 方向对，但 9 项里 `logs` 要 admin，实际普通管理员看到 9 项、只读用户 8 项，**没有一条通向"告警"或"共享"** |

**三个侧栏渲染器**（`ClassicSidebarNav` 4.9KB、`IconSidebarNav` 10.6KB、`LauncherSidebarNav` 2.2KB）+ 一个 `/menu` 全屏启动器 = **4 套导航 UI**，全部消费同一个 `NAVIGATION`。真源统一这点是对的（`navigation.ts:71` 单一数组），但 **4 套渲染 = 4 份键盘/aria 行为要各自维护**：`role="tablist"` 全仓只有 2 处，`role="menu"` **0 处**。

### 2.2 权限可见性（R11 的实测后果）

`navigation.ts:42`：`requires?: 'kvm' | 'admin'` —— 只有两个值。
`navigation.ts:135-139`：`isVisible()` 只认这两个。

**后端四角色**：`Role = Admin | Operator | ReadOnly | User`（`auth.rs:71`）。
**注册表方法角色分布**（实测 `registry/methods.rs`）：`Admin` **142** / `Any` **129** / `Operator` **82**（共 353）。

**后果 A：导航把 Operator 和 ReadOnly 当成"全管理员"处理。** 于是只读用户能看到全部 20 个管理页。

**后果 B（更严重）：页面自己也不看角色。** 逐页扫描 `auth.me` / `isAdmin` / `.role` / `access.ts` 助手：

| 有角色感知（13 页） | **完全无角色感知（16 页）** |
|---|---|
| alerts, backups, disks(仅 accessHelper), files, operations, portal, services, settings, sharing, update, users, +layout | **apps, filesystems, firewall, hardware, help, ingress, licenses, logs, menu, shares, share/[token], subvolumes, terminal, tls, ups, vms, vpn, +page** |

**实测佐证**：`routes/filesystems/+page.svelte` 里 `isAdmin` 出现 **0** 次、`.role` **0** 次。而 `fs.create`/`fs.destroy`/`fs.mount`/`fs.unmount`/`fs.scrub.start`/`fs.device.*` **全部声明为 `MethodRole::Admin`**（逐条从 `registry/methods.rs` 取出）。

→ 【实测 + 推断闭环】**ReadOnly 用户打开 `/filesystems`，会看到「Create Filesystem」「Destroy」「Evacuate」「Remove」「Scrub」全套按钮；点下去必然 403，只能从一个 8 秒后消失的 toast 得知"没权限"。** 这不是"可见性粗糙"，是**误导性界面**。

同理：`/firewall`（`system.firewall.custom.add` = Admin）、`/users`（`global_user_admin` 等 root-equivalent，`router/auth.rs:52,82,95,104,136,152,185,270`）、`/logs`（`system.logs` = Admin，导航里已 gate 为 admin ✔ 唯一做对的）。

**R11 的根因其实不是"两值太粗"，而是"页面根本没有权限模型"。** 只改 `navigation.ts` 的枚举，会得到"菜单藏起来了但直接输 URL 还能点坏"的假安全。

### 2.3 重构后的导航树建议

设计原则（对齐 fnOS/ZimaOS 的公开结构）：
1. **深度 = 3**：顶层域 → 组 → 页；配置类全部收进一个 `System` 域，不再散在末位。
2. **一个域只放同一"工作流"**：存储 / 数据保护 / 网络与接入 / 计算与应用 / 平台。
3. **每一项声明 `minRole`**，由页面消费（不是只给菜单用）。
4. **每个路由必须被声明**（含特殊路由），加一条测试断言"路由集合 == 导航声明集合 + 白名单"，杜绝 `/ups` 这类孤儿。

> 角色依据：本轮从 `engine/nasty-engine/src/registry/methods.rs` 抽样读取声明角色 + `router/*.rs` 的 `require_root_equivalent` 门。**抽样非全量**，落地前须与注册表逐条核对（这也是 §4 P0-3 的第一步）。

```
🏠 Overview
   Dashboard            /                     ≥ReadOnly
   Alerts               /alerts               ≥ReadOnly   （写：ack=Operator / rules=Admin）

💾 Storage
   Filesystems          /filesystems          ≥ReadOnly   写需 Admin ★（fs.* 全 Admin）
   Subvolumes           /subvolumes           ≥ReadOnly   写需 Operator ★
   Disks                /disks                ≥ReadOnly   写需 Admin（io scheduler/wipe）
   Files                /files               ≥ReadOnly   写需 Operator
   Operations (Jobs)    /operations           ≥ReadOnly   控需 Admin ★

🛡 Data Protection
   Backups              /backups              ≥ReadOnly   写需 Operator ★
   Sharing              /sharing              ≥ReadOnly   写需 Operator；高级选项(raw_samba_parameters 等)需 Admin ★
   Guest Shares         /shares → 并入 Sharing 的 tab，路由保留重定向

🌐 Network & Access
   Interfaces/Network   /settings#network     ≥ReadOnly   写需 Admin ★
   Firewall             /firewall             ≥ReadOnly   写需 Admin ★
   TLS                  /tls                  ≥ReadOnly   写需 Admin ★
   Ingress              /ingress              ≥ReadOnly   写需 Admin ★
   VPN / Remote Access  /vpn                  ≥ReadOnly   写需 Admin ★（tailscale.connect=Admin）

🧩 Compute & Apps
   VMs                  /vms                  ≥ReadOnly   写需 Operator ★（requires kvm，保留）
   Apps                 /apps                 ≥ReadOnly   写需 Operator；compose_lifecycle/unsafe=Admin ★

🖥 Platform
   Services             /services             ≥ReadOnly   写需 Operator(protocol)/Admin(rest_server) ★
   Hardware & Devices   /hardware             ≥ReadOnly   写需 Admin（firmware flash=root-equivalent）★
   UPS & Power          /ups                  ≥ReadOnly   ← 新增，修孤儿
   Updates              /update               ≥ReadOnly   写需 Admin ★（apply/rollback/channel.set=Admin）
   Logs                 /logs                 ≥Admin ★（system.logs=Admin）
   Terminal             /terminal             ≥Admin ★
   Users & Access       /users                ≥Admin ★（root-equivalent）
   Settings             /settings             ≥Admin ★
   Help / Glossary      /help                 ≥ReadOnly   ← 从浮层提到导航
   Licenses             /licenses             ≥ReadOnly   ← 从 footer 提出

Portal（标准用户）      /portal               role == 'user'
Public Share            /share/[token]        匿名
```

**净变化**：顶层从 `7 项 + 4 组` 变为 **6 个域**；孤儿页 `/ups` 归位；`/help`、`/licenses` 获得可发现入口；`Sharing` 从顶层单项降为组内页（因为它确实只有一个页面，和 fnOS 的「共享文件夹」属于存储域一致 —— **这一条需要你确认口味**，见 §6）。

---

## 3. 交互逻辑

### 3.1 危险操作二次确认：覆盖面广但强度极低

**先纠正简报与 `RISK-REGISTER` R14 的一处过时结论**【实测】：

> R14 称「`ConfirmDangerousDialog.svelte` 全仓引用数 **0**（死代码）」。

**实测不成立。** 它已被接线：
- `routes/+layout.svelte:11` 导入，`:994` 挂载 `<ConfirmDangerousDialog />`；
- `routes/filesystems/+page.svelte:17` 导入 `confirmDangerous`，在 `destroyFs`（`:886-891`）、`forgetFs`（`:913-918`）、`forceRemoveDevice`（`:1042-1049`）三处调用；
- 有单测：`lib/confirm-dangerous.svelte.test.ts`、`lib/sessionState.svelte.test.ts:8`。

→ **R14 应改为"已接线，但仅覆盖 1 个页面"，并同步更新 `RISK-REGISTER.md`。** 这是本轮最有价值的一条文档纠偏。

**真实问题是强度分布**【实测】：

| 确认方式 | 真实调用点 | 说明 |
|---|---|---|
| `await confirm(title, message)` 单击式 | **78** | `lib/confirm.svelte.ts`，一个"Confirm"按钮点掉 |
| `await confirmDangerous(...)` 需手打名称 | **3** | 全在 `filesystems/+page.svelte:887,913,1044` |
| `window.confirm` | 1 | 残留 |

→ **96%（78/81）的破坏性操作是一次点击即过。** 分布：`filesystems` 12、`update` 7、`users` 7、`apps` 5、`vms` 5、`nvmeof.svelte.ts` 5、`iscsi.svelte.ts` 5、`+layout` 4、`subvolumes` 4、`services` 3、`settings` 3。

再叠加 `RISK-REGISTER` R5 的实测：**服务端只对 3 类操作校验调用方自填的 `confirm_name`**（`filesystem.rs:3284,7225`），`backup.restore(allow_overwrite)`、`subvolume.delete`、`fs.device.remove(force)` 都没有。

→ 【实测 + 交叉验证】**"二次确认"在今天既是 UX 弱点，也不是安全控制。** UI 侧能改的是"让确认有意义"（分级 + 影响面预览），但**不能**替代 R5 的服务端两阶段。UI 改造不能宣称解决了 R5。

**可以照抄的样板**（做得好）：`filesystems/+page.svelte:899-918` 的 `forgetFs` —— 先取 `fs.dependents`，把依赖清单写进确认文案，再要求手打名称。这是全仓最好的危险操作模式，应该推广到 `subvolume.delete`、`backup.restore`、`users` 删除。

### 3.2 长任务进度与反馈

| 能力 | 现状 | 证据 |
|---|---|---|
| 任务中心 | 有 `nasty_system::Operation` + `/operations` 页 | `operations/+page.svelte`（345 行，结构是全仓最规范的） |
| 进度条语义 | **无** role / aria-valuenow / valuetext | `operations/+page.svelte:255-260` |
| ETA / 速率 | **无** | 同上（只有 `progress_percent`） |
| 任务日志 | 有（备份）| `backups/+page.svelte:875` `runLogPoll` |
| 跳到任务中心 | 部分 | `filesystems/+page.svelte:1017`：`toastInfo('… Follow it on the Operations page.')` —— **只给一句话，不给链接** |
| 推送 vs 轮询 | 6 个页面用 `onEvent`，其余轮询 | `lib/rpc.ts:380` vs ≥20 处 `setInterval` |

→ 【推断】**"看起来有其实不完整"**：任务中心存在（BASELINE 也标 partial），但**进度不可被屏幕阅读器感知、不可跳转、无预估**。fnOS/ZimaOS 的任务中心都是"侧边可展开的实时进度栈"。

### 3.3 表单校验与错误呈现

- **必填提示仅视觉**：`requiredFieldCls(missing, tried)`（`lib/utils.ts`）返回 `border-amber-500 ring-1 ring-amber-500/50`，**62 处调用**；但全仓 `aria-invalid` 只有 **8** 处。
- 做得对的样板：`operations/+page.svelte:315-327` —— `aria-invalid` + `aria-describedby` 指向 help **和** error 两个 id + `role="alert"`。整个仓库只有这一处在认真做。
- 也有 `autofocus`（`files/+page.svelte:1169`、`filesystems/+page.svelte:2682`），靠 `svelte-ignore a11y_autofocus` 压掉告警。
- **错误呈现不一致**：三种并存 —— 右下角 toast（主流）、页内 `role="alert"`（20 处）、`loadError` 局部卡片（仅 operations/alerts 等少数）。

### 3.4 模态与焦点管理：两套并行，手写那套不可用

**A. Dialog 原语（bits-ui 驱动）—— 正确**：`ui/dialog/dialog-content.svelte` 有 overlay + portal + 关闭按钮 + `sr-only` 文本。焦点陷阱与 Escape 由 bits-ui 提供。被 **8 个文件**引用。

**B. 手写全屏遮罩 —— 15 处，键盘基本不可用**：
`apps/+page.svelte:3115,3175,3214,3293,3307`、`files/+page.svelte:1156,1182,1204,1291,1356,1375`、`vms/+page.svelte:2071,2310`、`terminal/+page.svelte:234`、`lib/components/PathPicker.svelte:178`。

典型缺陷（`PathPicker.svelte:178`）：
```svelte
<div … role="button" tabindex="-1" onclick={onClose}
     onkeydown={(e) => { if (e.key === 'Escape') onClose(); }}>
```
→ 【实测推理】`tabindex="-1"` 的元素**只有靠 JS 主动 `.focus()` 才能获得焦点**，而这里全文件没有对遮罩调用 `.focus()`（grep `.focus()` 命中仅 `customize-dialog`、`widget-options`、`IconSidebarNav`）。
→ **结论：这个 `onkeydown` 永远不会触发，Escape 从来没用过。** 这是教科书式的"看起来有其实没有"。同样结构见 `files/+page.svelte:1291`（媒体预览）。
→ 附带：`svelte-check` 不报错，因为有 `role` + `tabindex` + `onkeydown` 三件套 —— **静态检查通过 ≠ 键盘可用**。

**C. 顶栏下拉菜单 —— 鼠标专用**【实测 `+layout.svelte`】：
`Help`（`:1441`）、`Profile`（`:1501`）、`Power`（`:1548`）三个浮层都是 `<div onmouseleave={() => open=false}>`，并各自带 `<!-- svelte-ignore a11y_no_static_element_interactions -->`。
→ 无 `Escape`、无点击外部关闭、无 `role="menu"`、无焦点移入、无 roving tabindex（全仓 `role="menu"` **0** 处）。
→ 【推断】键盘用户打开「电源」菜单后，**把鼠标移开就关了；用键盘则关不掉，Tab 出去也不会关**。

**D. 页内 Tab 条不是 Tab**：`filesystems/+page.svelte:1486-1497`、`subvolumes/+page.svelte:976` 是纯 `<button>` 组，无 `role="tablist"`/`aria-selected`/方向键。全仓 `role="tab"` 4 处、`role="tablist"` 2 处（只有 `+page.svelte:868` dashboard 与 `terminal:260` 做对了）。

### 3.5 批量选择

- `<input type="checkbox">` **66** 处；`filesystems` 18 处（磁盘多选，逻辑在 `:68,560-567,695,751-795`），有"选中项变更后失效重选"的保护（`:758-769` 会 toast「A selected device changed or became busy」）—— **这块质量高**。
- 但**没有全选 / 反选 / Shift 区间选择**（grep `Select all`/`bulk` 命中 0）。
- 表格行级批量操作（`users`、`subvolumes`、`backups`）全部是逐行按钮，没有选中态概念。

### 3.6 加载与乐观更新

- **无乐观更新**：所有变更都是 `await withToast(client.call(...))` → `await refresh()`（如 `filesystems/+page.svelte:892-896,1015-1018`）。
  → 【推断】每次写操作都要等一次完整列表刷新才看到新状态；在 4s 轮询的 `/operations` 上叠加，用户会感觉"点了没反应"。
- **有局部乐观**：`filesystems/+page.svelte:972-978` 的 `pendingEvacuation` 标记 + 过期时间戳，是刻意做的乐观态（注释说明了原因，#479）。**这是全仓唯一一处，也是最好的范式**。
- 会话代际保护做得好：`registerSessionReset`（`lib/client.ts:29-32`）+ `withToast` 里的 `getSessionGeneration()` 比较（`lib/toast.svelte.ts:63,70,76`）→ 重新登录后不会弹出上一次会话的 toast。

### 3.7 「看起来有其实没有」清单（汇总）

| # | 声明/外观 | 实测真相 | 证据 |
|---|---|---|---|
| 1 | ConfirmDangerousDialog 是死组件 | **已接线，只是仅 1 页用** | `+layout.svelte:11,994`；`filesystems/+page.svelte:886,913,1042` |
| 2 | 手写遮罩支持 Escape 关闭 | **永远触发不了**（`tabindex="-1"` 且从不 focus） | `PathPicker:178`、`files+page:1291` |
| 3 | 顶栏菜单可用键盘 | 只有 `onmouseleave` | `+layout:1441,1501,1548` |
| 4 | 必填字段有校验反馈 | 54/62 处只是变色，无 `aria-invalid` | `utils.ts` vs `aria-invalid`=8 |
| 5 | 任务有进度 | 进度条无 ARIA，无 ETA，无跳转链接 | `operations:255-260`；`filesystems:1017` |
| 6 | 暗色模式已支持 | 977 处硬编码色 + toast 固定深绿/深红 | `Toasts.svelte:12-14` |
| 7 | 4 个原语已就绪 | select/table/tooltip/separator **0 引用** | §1.2 |
| 8 | 搜索能到达功能 | 只搜 NAVIGATION 的 label+keywords；`ups` 关键词落在没有 UPS 的 Services | `navigation.ts:118,196-198` |
| 9 | 导航按角色可见 | 只有 `admin`/`kvm` 两值；16/29 页完全不看角色 | `navigation.ts:42,135`；§2.2 |
| 10 | 响应式已适配 | 壳层 0 个 `md:`；内容区在 375px 下约 127px 宽 | `+layout:1140,1580` |
| 11 | 空/错/载入态已覆盖 | 骨架屏 0 处；7 页零标题；错误主要靠 8 秒 toast | §1.5 |
| 12 | 减少动效可访问 | `prefers-reduced-motion` 0 命中，而 `animate-pulse` 16 处 | §1.3 |

---

## 4. 优先级改造清单（按投入产出排序）

> 所有项目：**不新增 npm 依赖**；只允许使用已装的 `tailwindcss@4`、`bits-ui@2`、`tailwind-variants@3`、`svelte/server` 的 `render()`（已在 `AlertRuleEditor.test.ts` 使用，零成本）。
> 每项独立 PR，落 `atnas/a1-*` 分支（`PROJECT.md` §3）。回滚方式统一为 `git revert`；无 schema 变更；除 P1-1 外无用户可见结构变更。

### P0-1 · 权限可见性：给每个页面接上真实角色（最高 ROI）

**为什么第一**：这是唯一"用户会误判系统状态"的缺陷（看到能点的按钮点不动），也是 R11 的真实后果；且它是纯前端增量，不动后端。

- **落点**：
  - 新建 `webui/src/lib/permissions.ts`：`type PageId`、`PAGE_MIN_ROLE: Record<PageId, UserRole>`、`canSeePage(role, scoped, pageId)`，直接复用已有 `lib/access.ts` 的助手（`hasRootEquivalentAccess`、`hasUnscopedMutationAccess`）。
  - `webui/src/lib/navigation.ts`：把 `requires?: 'kvm'|'admin'` 换成 `minRole?: UserRole` + `requiresKvm?: boolean`（`:42,135-139`）。
  - 逐页接 `canMutate`：优先 `filesystems`（0 角色感知 + 全 Admin 方法）、`firewall`、`subvolumes`、`vms`、`apps`、`tls`、`vpn`、`hardware`、`ups`、`terminal`、`ingress`。
- **改什么**：`isAdmin` 式的页面内布尔 → 统一 `const can = canMutatePage(page.id)`；按钮 `disabled` + `title` 说明原因，而不是隐藏后再 403。
- **验收判据（可执行）**：
  1. `npm run check` 0/0；`npx vitest run` 全绿。
  2. 新增 `lib/permissions.test.ts`（表驱动）：对 `Role` × `PageId` 全组合断言 `canSeePage` 期望值；断言 `PAGE_MIN_ROLE` 覆盖全部 29 个 `PageId`（缺一即 fail）。
  3. 新增 `lib/navigation.test.ts` 断言：`role='readonly'` 时 `flattenNavigation(resolveNavigation(...)).map(href)` **不含** `/filesystems` 的写入口（先只断言导航层）。
  4. 人工验收：以 ReadOnly 账号登录 `/filesystems`，截图证明 Create/Destroy 为 disabled 且有 tooltip 说明。
- **风险**：ReadOnly/Operator 用户会**看不到**以前能看到的页面（其实是本来就用不了）。需在 CHANGELOG 写清"这是修正不是回退"。
- **回滚**：`git revert`；`PAGE_MIN_ROLE` 全部设 `'readonly'` 即退化回今天的宽松行为（一行改动）。

### P0-2 · 一条"设计系统棘轮"测试，把规则变成可执行断言

**为什么第二**：R8（无浏览器 E2E）说得对，但**不需要 Playwright 也能做结构断言** —— 仓库已有 `svelte/server` 的 `render()` 范式（`lib/components/AlertRuleEditor.test.ts:2`）。用一个**只读源码 + `render()` 的测试**替代 80% 的"UI 主张无法证伪"。

- **落点**：新建 `webui/src/lib/design-system.ratchet.test.ts`（用 `node:fs` + `import.meta.url` 读 `../routes/**`、`../lib/components/**`）。
- **改什么**：断言以下**基线数值**（本轮实测），只能变好不能变坏：
  | 断言 | 当前实测值 |
  |---|---|
  | 原生 `<button` 数 ≤ | **231** |
  | 原生 `<input` 数 ≤ | **226** |
  | 原生 `<select` 数 ≤ | **116** |
  | `<12px` 任意字号声明数 ≤ | **394** |
  | `text-muted-foreground/[0-9]+` 透明度降级 ≤ | 53 |
  | 硬编码调色板类名 ≤ | **977** |
  | 手写 `fixed inset-0` 遮罩 ≤ | **15** |
  | 每个 `routes/**/+page.svelte` 必须含 `<h1`（允许 `class="sr-only"`） | 当前 7 页违反 → 先白名单列 7 个，每修一个删一个 |
  | `confirmDangerous` 调用点数 ≥ | **3**（只增不减，目标 ≥10） |
- **验收判据**：`npx vitest run` 通过；故意把某个裸 `<button>` 加回去，测试必须红（提交前手工验证一次并写进 PR 描述）。
- **风险**：数字型断言容易在无关重构时误红 → 必须把每个基线值写成命名常量 + 注释"为什么是这个数"，并在失败信息里给出**两侧数字**。
- **回滚**：删除单个文件，无副作用。

### P1-1 · 导航树重构 + 修孤儿页（用户可见结构变化）

- **落点**：`webui/src/lib/navigation.ts:71-126`（`NAVIGATION` 数组）、`:128-129`（特殊项）、`:149-161`（`commonNavigation`）。
- **改什么**：按 §2.3 的 6 域重组；`/ups` 进 `Platform`；`/help`、`/licenses` 进 `Platform`；`Sharing` 降为 `Data Protection` 组内页；`/operations` 从 Storage 提到顶层 `Jobs`（或留在 Storage 但改 label 为 `Jobs`）；`shares` 关键词从 `services` 移除，改挂到 `/ups`。
- **验收判据**：
  1. `npx vitest run src/lib/navigation.test.ts` 通过（**必改**：`:15-32` 断言了精确顺序与 label、`:49` Common 顺序、`:78` 搜索不可绕过门禁、`:93` logs 仅 admin —— 四处都要同步更新，这是把 IA 意图固化成测试的好处，别绕过）。
  2. 新增断言：`flattenNavigation(resolveNavigation(...))` 的 href 集合 ∪ 白名单 `{'/menu','/portal','/shares','/share/[token]'}` **== 全部路由集合**（防止再出 `/ups`）。
  3. 人工：三种 `menuStyle`（classic/icons/launcher）各截一张图，确认 4 套渲染器都跟随新树。
- **风险**：老书签失效？—— href 不变，只改分组，所以**不失效**。`localStorage` 的 `nasty:sidebar_groups` 键名依赖组 id（`+layout.svelte:947-961`，且已经兼容了 `storage/Storage` 大小写历史包袱），改组 id 会让用户的展开态重置 → 需在 `loadExpandedGroups` 里加旧 id → 新 id 的迁移映射。
- **回滚**：`git revert` 单个 commit（数组数据 + 测试）。

### P1-2 · 状态色 token 化 + 消灭 977 处硬编码

- **落点**：
  - `webui/src/app.css`：`@theme inline` 块（`:88-124`）新增 `--success / --success-foreground / --warning / --info` 及 `*-soft`（浅底）与 `*-border`；`:root`（`:7-48`）与 `.dark`（`:50-86`）各给一套值（oklch，与现有 `--destructive` 同法）。
  - `webui/src/lib/components/ui/badge/badge.svelte:10-19`：加 `success | warning | info | danger-soft` 变体（`tv()` 已在用）。
  - 替换热点文件：`apps` 89、`subvolumes` 76、`filesystems` 69、`disks` 62、`+layout` 61、`update` 52、`storage-widget` 37、`hardware/users` 各 36。
  - `webui/src/lib/components/Toasts.svelte:12-14`：改为 `bg-success-soft text-success-foreground border-success/40`（修 §1.3 第 2 条）。
- **验收判据**：
  1. `npm run check` 0/0 + vitest 全绿（P0-2 的棘轮断言要求该数字**下降**，把这个 PR 的下降量写进断言的新基线）。
  2. 新增 `render()` 测试：`render(Toasts)` 在浅色与 `.dark` 两种 html 上下文下，断言 success toast 的 class 不含 `bg-green-950`（即"不再固定深色"）。
  3. 人工：浅色 + 暗色各一张 `/alerts`、`/disks`、弹一个 success toast 的截图，逐色对比（**这是必须人眼的，色值可算、观感不可算**）。
- **风险**：`tailwind-variants` 的 `cn()` 用 `twMerge`，新 token 类名必须能被 `twMerge` 正确归并（`bg-success` vs `bg-success-soft` 会被视为不同工具类，需确认不会被误合并）。做法：先在 `badge` 单个组件验证。
- **回滚**：`git revert`；token 是纯附加，删掉不影响既有类名。

### P1-3 · 一次确认强度分级 + 影响面预览

- **落点**：`webui/src/lib/confirm.svelte.ts` + `webui/src/lib/components/ConfirmDialog.svelte`（加 `tone` 与 `impact: string[]` 参数）；调用点收敛：`backup.restore`、`subvolume.delete`、`users` 删除/降权、`fs.device.remove(force)`、`dc.demote` 改为 `confirmDangerous`。
- **改什么**：`confirm()` 保留给**可逆/低影响**；**不可逆**一律走 `confirmDangerous` 且文案必须含 `impact` 列表（照抄 `filesystems/+page.svelte:899-918` 的 `fs.dependents` 前置查询模式）。
- **验收判据**：
  1. 棘轮测试把 `confirmDangerous` 调用点基线从 3 上调（目标 ≥10）。
  2. 新增 `lib/confirm.svelte.test.ts` 断言：带 `impact` 时 `render(ConfirmDialog)` 的 body 含每个 impact 条目；`tone:'destructive'` 时确认按钮 variant 为 destructive。
  3. 人工：逐个点开 5 个高危操作，确认必须手动输入名称才能提交。
- **风险**：确认变啰嗦 → 只对**不可逆**操作升级，可逆的（mount/unmount、启停服务）保持单击。
- **回滚**：`git revert`。**明确说明：本项不替代 `RISK-REGISTER` R5（服务端两阶段确认），只是 UX 侧改进。**

### P1-4 · 壳层响应式 + 统一页面容器

- **落点**：
  - `webui/src/routes/+layout.svelte`：`:1138`（`h-screen` 外框）、`:1140`（`w-[200px]`）、`:1311`（`h-14 px-6`）、`:1580`（`p-6`）。
  - 新建 `webui/src/lib/components/PageShell.svelte`：`<h1 class="sr-only">` + 统一 `max-w-7xl mx-auto` + toolbar slot + `p-4 sm:p-6`（**唯一一处内边距**）。
- **改什么**：
  1. `<main>` 改 `p-4 sm:p-6`；`aside` 在 `<md` 改为 `fixed` 抽屉 + 遮罩 + `aria-modal`，`md:` 起恢复现有内联布局。
  2. 所有 29 页套 `PageShell`，删掉页内自带的 `p-4/p-6` 与 `max-w-xl/3xl/4xl/6xl` 的随意混用（`licenses:16`、`operations:193` 的双重内边距先修）。
  3. 每页加 `<h1 class="sr-only">{title}</h1>`（修 §1.6 的 7 个零标题页面）。
- **验收判据**：
  1. `npm run check` 0/0；棘轮测试的"每页必须有 `<h1`"白名单清零。
  2. 新增冒烟 `render()` 测试：对全部 `+page.svelte` 逐个 `render()`，断言 body 含 `<h1`（**这条能纯静态全量跑，不需要浏览器**）。
  3. 人工（必须）：在 375 / 768 / 1440 / 2560 四个宽度各截 `/filesystems`、`/vms`、`/sharing`、`/` 共 16 张。判据：375px 下无横向滚动（`document.documentElement.scrollWidth <= innerWidth`），2560px 下内容不超 `max-w-7xl` 居中。
- **风险**：这是唯一会**改变所有页面留白**的改动，视觉回归面最大。必须先合 P0-2 棘轮测试，否则无法回归。
- **回滚**：`PageShell` 用 prop `layout="legacy"` 保留旧路径一周；或整体 `git revert`。

### P2-1 · 手写遮罩全部换 Dialog（消灭 15 处）

- **落点**：`apps/+page.svelte:3115,3175,3214,3293,3307`、`files/+page.svelte:1156,1182,1204,1291,1356,1375`、`vms/+page.svelte:2071,2310`、`terminal/+page.svelte:234`、`PathPicker.svelte:178`。
- **改什么**：换成 `ui/dialog` 的 `Dialog/DialogContent`（bits-ui 自带焦点陷阱 + Escape + `aria-modal`）。`terminal` 全屏不算模态的话，改成 `<Fullscreen>` 加 Escape 监听在 `svelte:window` 上。
- **验收判据**：棘轮断言 `fixed inset-0` 手写遮罩 → 0（terminal 白名单 1）；新增 `render(PathPicker)` 测试断言 body 含 `role="dialog"` 与 `aria-modal="true"`；人工：在遮罩上按 Escape、Tab 循环不出遮罩。
- **风险**：Dialog 用 portal，某些依赖父级 CSS 的布局（apps 的日志浮层 `h-[70vh]`）要重新调尺寸。
- **回滚**：单文件粒度 revert。

### P2-2 · 顶栏三个菜单换真正的 menu 语义

- **落点**：`+layout.svelte:1429-1575`（Help / Profile / Power）。
- **改什么**：用 `bits-ui` 的 `DropdownMenu` 写一个 `ui/dropdown-menu` 包装（**纯代码，无新依赖**）；或最小改动：加 `role="menu"`+`aria-haspopup`+`Escape`+`svelte:window` 点击外部关闭+打开时 `.focus()` 第一项。
- **验收判据**：`render()` 断言 body 含 `role="menu"`；人工：仅用键盘完成「打开 Profile → 切主题 → 关闭」，且 Tab 走后菜单自动关。
- **风险**：低。**回滚**：单区块 revert。

### P2-3 · 长任务进度语义 + 从操作页跳转

- **落点**：新建 `webui/src/lib/components/JobProgress.svelte`；用于 `operations/+page.svelte:255-260`、`filesystems` 的设备动作、`backups` 的任务条、`update` 的进度。
- **改什么**：`role="progressbar"` + `aria-valuenow` + `aria-valuetext="{state}, {pct}%, {rate}"` + `aria-label`；`filesystems/+page.svelte:1017` 的 toast 换成带链接的持久提示。
- **验收判据**：新增 `render(JobProgress, {props:{percent:42, state:'running'}})` 断言含 `role="progressbar"`、`aria-valuenow="42"`、`aria-valuetext` 非空；棘轮断言 `role="progressbar"` 数 ≥ 3。
- **风险**：低。**回滚**：组件可退回裸 div。

### P2-4 · 排版比例尺：消掉 394 处 <12px 任意值

- **落点**：`app.css` 增加 `@theme` 的字号阶梯（`--text-2xs: 0.6875rem` 起步，即 11px 为**下限**）；批量替换 `text-[0.6*]`（183）、`text-[0.65*]`（85）、`text-[0.68*]`（15）、`text-[0.7*]`（70）、`text-[10px]`（41）。
- **改什么**：`text-[0.6rem]`→`text-2xs` 但**同时提高对比度**（见下条），或直接升到 `text-xs`。侧栏 footer（`+layout.svelte:1274-1299`）需要重新排版（现在是 5 行 10.9px 文本）。
- **验收判据**：棘轮断言 <12px 声明数 → 0；人工：2560px 与 1440px 各一张侧栏 footer 截图，确认版本号仍能一行放下（`truncate` 已在用）。
- **风险**：**密度会下降**，`filesystems` 的设备表可能行数变多。建议先只改侧栏/表头/辅助文字，表格主体保持 `text-xs`(12px)。
- **回滚**：`git revert`；或把 `--text-2xs` 定回 0.6rem（一行）。

### P3-1 · `prefers-reduced-motion` + 焦点环补齐

- **落点**：`app.css` 末尾（`:148-151` 后）加：
  ```css
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; }
  }
  ```
  + 逐个核对 35 处 `focus:outline-none` 是否都有替代环（已知缺口：`+layout.svelte:1213` 侧栏搜索框用的是 `focus:ring-1`，OK；需全部过一遍）。
- **验收判据**：棘轮断言 `prefers-reduced-motion` ≥1；`focus:outline-none` − `focus-visible:` 配对差 ≤ 0。
- **风险**：`!important` 会压掉 xterm/CodeMirror 内部动画（可接受）。**回滚**：删 5 行。

### P3-2 · 空态/错误态统一（`AsyncState`）

- **落点**：新建 `webui/src/lib/components/AsyncState.svelte`（`loading | error+retry | empty(hint) | slot`），以 `operations/+page.svelte:202-215` 为规范。
- **改什么**：`disks`、`services`、`sharing`（5 个面板）、`ups`、`vpn`、`menu`、`licenses` 补齐；`catch {}` 静默块加可见提示（`catch` 242 处里至少把写操作相关的补上）。
- **验收判据**：`render(AsyncState, {props:{state:'error', message:'x'}})` 断言含 `role="status"` 和 Retry 按钮；人工：断开 engine 后逐页确认有重试入口（这需要一个能断连的环境 —— **我无法验证**）。
- **风险**：低。**回滚**：单页 revert。

### P3-3 · `onEvent` 推送覆盖剩余页面

- **落点**：`lib/rpc.ts:380` 已有通道；把 `alerts/filesystems/services/sharing/subvolumes/+page` 之外的轮询页逐步改为"推送失效 + 降频兜底"。
- **验收判据**：新增 `lib/collection-invalidation.test.ts`（纯函数层：给定事件 method → 返回应失效的集合），断言表驱动；人工：两个浏览器窗口同改一个共享，另一窗口秒级刷新。
- **风险**：改错了会**丢刷新**（比多轮询更糟）；必须保留降频兜底（如 30s）。建议最后做。
- **回滚**：保留 `setInterval` 作为开关。

---

## 5. 未覆盖范围（诚实清单）

### 5.1 我**没有**做的验证

1. **没有打开浏览器，没有任何渲染截图。** 所有视觉判断都来自：读 `.svelte` 结构、读 `app.css` 变量与 Tailwind 类名、读 `ui/*` 的 `tv()` 变体定义、以及类名计数。**"看起来像什么"我一律没有看过。**
2. **未验证真实对比度比值。** 我没有把 oklch 值换算成 WCAG 对比度（`--muted-foreground: oklch(0.552 …)` 在 `--background: oklch(1 0 0)` 上的比值需工具计算，尤其叠加 `/50`、`/40`、`/60` 透明度后）。§1.6 的 53 处透明度降级是**风险标记，不是违规结论**。
3. **未验证移动端实际可用性**：§1.4 的"内容区 127px"是从固定类名算出的，未在真机/DevTools 上确认。
4. **未跑任何 E2E**：仓库无 `webui/e2e`、无 Playwright（与 R8 一致），本轮也没有引入。
5. **权限矩阵是抽样**：§2.3 的 `minRole` 来自 `registry/methods.rs` 的**部分**方法（fs.* / subvolume.* / share.smb.create / backup.run / vm.start / apps.install / system.* 抽样约 40 条），不是 353 条全量核对；`require_root_equivalent` 的 45 处调用点也只做了分类阅读，未逐条枚举到方法级。
6. **未验证前后端角色名的映射细节**：前端 `UserRole` 是小写 `'admin'|'operator'|'readonly'|'user'`（`lib/access.ts:8,12`），后端 `Role` 是 `Admin|Operator|ReadOnly|User`（`auth.rs:71`），中间序列化层（`auth.me` 返回）我未验证是否处处一致 —— 这类不一致会让 §2.3 的矩阵整体错位。
7. **未评估性能**：`+page.svelte` 1004 行 + 12 列网格拖拽、`apps` 3314 行的运行时开销，均未测量（需要真机 + Profiler）。
8. **未验证图表层**：`layerchart@2` 的 `ui/chart` 只有 `io-chart.svelte` 一个消费者，颜色走 `--chart-1..5`；图表在暗色下的可读性未验证。

### 5.2 需要你补充的材料（按阻塞程度排序）

| # | 材料 | 为什么阻塞 |
|---|---|---|
| 1 | **fnOS / ZimaOS 的可复核版本号 + 截图**（首页、设置二级页、存储管理、任务中心、移动端） | `RISK-REGISTER` F4 已经登记过这个缺口，本轮仍未解决。§2.3 的分组是我按公开资料的结构推的，**没有截图就无法把"对标"转成验收项**。请给版本号（如 fnOS v0.9.x、ZimaOS 1.x.x）+ 每页一张图 |
| 2 | **产品定位口径**：ATNAS 是"企业运维控制台"还是"家用 NAS"？ | 决定 §1.2 的密度取舍（当前 9.6px 字号 = 企业高密度取向；fnOS/ZimaOS = 家用）。两者不能同时满足。这个必须你定 |
| 3 | **`/ups` 的意图**：是待接线的新页，还是废弃页？ | §2.3 把它放进 Platform（修孤儿）；若已废弃应删除，否则我们是在给死代码加导航 |
| 4 | **四角色 × 页面**的权威矩阵（或授权我跑 `cargo test` 侧的注册表导出） | §2.3 的 `minRole` 目前是抽样。最稳的做法是让 P0-1 顺手生成一份 `page → methods → MethodRole` 的机器可读清单 |
| 5 | **对外可访问的 engine 环境**（含 4 个角色各一个账号） | 所有"点了会怎样"的判断都需要它；也是 P3-2 断连验收的前提 |
| 6 | **是否接受"Sharing 从顶层降为组内页"** | 这是本轮唯一有口味争议的 IA 决定。若你倾向保留顶层，我改成"顶层 6 项：Dashboard / Storage / Sharing / Protection / Compute / System" |
| 7 | `RISK-REGISTER.md` 的 R14 是否授权我改 | 我已用实测证明 R14 的"引用数 0"过时。按 `PROJECT.md` §7，改它属于"修复风险结论变化"，需同 PR 更新；我本轮未改文件 |

### 5.3 与既有文档的一致性核对

- `BASELINE.md:121`「Button 已基本迁移，Input 仍以原生为主」—— **实测支持**（69.6% vs 41.9%），但它没提到 **select/table/tooltip/separator 四个原语 0 引用**，也没提 4 个原语族是死资产。
- `RISK-REGISTER` R11「导航可见性只有两值」—— **实测确认**，但真正的洞在**页面不看角色**（16/29），比菜单层更严重，建议 R11 的描述升级。
- `RISK-REGISTER` R14「ConfirmDangerousDialog 引用数 0」—— **实测否定**，见 §3.1。
- `PROJECT.md` §5 的 A6「易用性与美观度：部分」—— 实测支持，且可以把 §4 的清单挂成 A6 的子项。
- `RISK-REGISTER` R9/R12/R15 里提到的三份手维护镜像（`types.ts` 1883 行、`access.ts`、`navigation.ts`）：本轮**没有**改动这三者的一致性结论；但注意 §2.3 的 `PAGE_MIN_ROLE` 会是**第四份**手维护映射，落地时必须同时设计"与注册表一致的 CI 检查"，否则是把 R12 的问题再复制一份。

---

## 附录：本轮已落地的 P0-1 增量（协调者补记）

按所有者决策（混合密度 / 推定标注 / 先做 P0-1）落地了权限模型的**基础层**。

### 已交付

| 项 | 内容 | 证据 |
|---|---|---|
| `webui/src/lib/permissions.ts` | `PageId`（27 个管理页）+ `PAGE_POLICY`（`minRole` / `mutateRole` / `requiresKvm` / `unscopedMutation`）+ `canSeePage` / `canMutatePage` / `canSeePageWithCapabilities` / `mutationDeniedReason` | 单文件，无依赖 |
| 导航改为派生 | `navigation.ts` 删除 `NavItem.requires`（只有 `'kvm' \| 'admin'` 两值），可见性改由 `PAGE_POLICY` 派生 —— 菜单与页面门不再能各自说谎 | `navigation.ts` `isVisible` |
| **修 /ups 孤儿页** | 加入 System 组（`UPS & Power`，`PlugZap` 图标）；把误挂在 Services 上的 `ups/nut/battery/power/shutdown` 关键词移走 | `navigation.ts:123` |
| **修"搜索骗人"** | 搜索 `UPS` 不再落到没有 UPS 内容的 Services 页 | 同上 |
| `permissions.test.ts` | 19 条断言：Role × PageId 全矩阵、路由↔策略双向覆盖、导航可见性与页面门一致、scoped admin 失去 root 等价写权限、路径映射 | 435 用例全绿 |
| 棘轮门槛 | "无角色门的页面数 ≤ 13"，只能降不能升 | 同上 |

### 门禁

`svelte-check` **0 errors / 0 warnings**；`vitest` **51 files / 435 tests**（原 397 → 435）。

### 页面接线状态（2026-12-10 更新）

**已接线（页面级 `canMutatePage` + 处理器前置守卫）**：`filesystems`、`firewall`、`hardware`、`vpn`、`ups`，以及此前已有角色感知的 `alerts`、`backups`、`disks`、`files`、`operations`、`services`、`settings`、`sharing`、`tls`、`update`、`users`。

**由 shell 门覆盖（`minRole: admin`，非 admin 根本打不开）**：`logs`、`terminal`、`users`。

**不需要写门（页面本身没有写操作）**：`ingress`（只调 `apps.caddy.routes` 读取；策略已相应改为 `mutateRole: 'readonly'`）、`licenses`、`menu`、`shares`、`help`、`dashboard`。

**测试锁定**：`permissions.test.ts` 断言"非 admin 可打开且写操作需 admin 的页面，未接门数量 = **0**"。这是一条硬约束——新加这类页面必须自带门。

### 落地时发现的两处修正

- `readonly` 并非"完全不能改"：`dashboard`/`help`/`licenses`/`shares` 的 `mutateRole` 就是 `readonly`（这些页面没有写操作）。测试据此改为按策略断言，而不是按直觉断言。
- `PAGE_POLICY` 会成为继 `types.ts`/`access.ts`/`navigation.ts` 之后的**第四份手维护映射**（R12）。必须尽快改为从 `/api/openapi.json` 的 `x-nasty-access` 生成，否则是复制一份 R12。
---

## 附录二：真机实测复核（2026-12-10）

部署到真实设备后（见 [DEPLOYMENT.md](DEPLOYMENT.md)），用 CDP 驱动 headless Edge 对**运行中的系统**做了视口与主题实测。以下把本文原先的**推断**升级为**实测**。

### 响应式：结论成立，数字更准

原推断：「壳层完全没有移动端方案……375px 视口下内容区约 127px」。

实测（`document.querySelector('main').getBoundingClientRect().width`）：

| 视口宽 | `main` 宽度 | 侧栏宽度 | `scrollWidth` |
|---:|---:|---:|---:|
| 1440 | 1414 | 0（内联态） | 1414 |
| 400 | **200** | **200** | 400 |
| 375 | **175** | 200 | 375 |

**侧栏固定 200px，在 400px 视口下直接吃掉一半**，内容区只剩 200px；截图里「Configure SSH」「Create Recovery Backup」按钮均被裁切。原推断的方向完全正确（我算的 127px 与实测 175px 有 48px 差异，因为 `main` 的 `p-6` 内边距算在宽度内）。

**P0/P1 结论不变**：壳层缺抽屉/遮罩，移动端不可用。

### 暗色模式：能渲染，但结论仍是"靠硬编码恰好能看"

- 暗色主题可正常切换并持久化（`localStorage['nasty-theme']`）
- 落地页的告警横幅在暗色下是琥珀色底 + 亮字，可读
- 本文 §1.3 的担忧仍成立：`dark:` 变体只有 10 处、硬编码调色板 983 处，所以"两套主题都能看"是靠颜色巧合而非 token 驱动。**Toasts 固定深绿/深红底**这一条未在本次截图中命中（没有触发 toast），仍属未验证。

### 真机渲染暴露的新事实（读源码看不出来的）

1. **侧栏有 `Common / Full` 两档切换**，且默认落在 `Common`——呈现为**大图标磁贴网格**（Filesystems / Subvolumes / Disks / Operations / Files），而不是本文 §2.1 描述的紧凑列表。这让"层级过平"的判断需要修正：Common 模式下导航本身就是一层平铺。
2. **侧栏 footer 常驻显示** `ATNAS 0.1.2 update` + `kernel 6.18.57` + `bcachefs 1.39.7`——信息密度在这里是合适的，不需要按 §1.2 收紧。
3. 文件系统页在真实数据下（`first · Mounted · 8.4 MiB / 91.2 GiB`）布局正常，没有出现凭空想象的拥挤。

### 未验证

- 未在真机触发 toast，故 Toast 配色的浅色可读性未验证
- 未测触屏手势、未在真实移动浏览器上测（只有视口模拟）
- 未测 2560px 超宽屏
---

## 附录三：交互对标复核（2026-12-10）— 本文六条结论已被推翻或降级

对 `atnas/UI-BENCHMARK.md` 的调研（28 个来源，逐条附 URL）复核了本文。以 HEAD `8d8da253` 为准，**审计基线 `72d51b1b` 之后有 6 条结论已过时或过严**。逐条更正，保留原文以便对照。

| # | 本文原结论 | 更正 | 依据 |
|---|---|---|---|
| 1 | 「Dashboard 弱，网格只是自适应」 | **最大误判**。实际有 16 个 widget、4 种宽度、拖拽重排带落点预览、**键盘等价**（六个方向按钮 + `aria-live` 播报）、命名自定义视图、密度切换。对照之下 **ZimaOS 的 widget 只能显隐、明确无法新增**。这一项 ATNAS **领先**，不应出现在改造清单里 | `dashboard.svelte.ts:14-41`、`routes/+page.svelte:908-969`；[Z14] |
| 2 | 「移动端完全没有方案，375px 下内容区约 127px」 | **已过时（本轮已修）**。既有 off-canvas 抽屉 + 遮罩 + `md:static`，又把主内容内边距改成 `p-4 sm:p-6`。375px 下内容区约 **327px**，不是 127px。剩余问题降级为"细节打磨" | `+layout.svelte` 抽屉与汉堡；真机 375/400px 实测 |
| 3 | 「96% 破坏性操作单击即过」 | 已改善：`confirmDangerous` 从 3 处增到 **11 处** | 设计棘轮实测 |
| 4 | 「骨架屏 0 处、进度条 1 处、`aria-invalid` 8 处」 | 部分改善：骨架屏 **3**、`role="progressbar"` **4**、`aria-invalid` **12**。不应再按"完全没有"表述 | 同上 |
| 5 | 「缺少双击打开文件」 | **不该算差距**。ZimaOS 也是**单击**打开，Web 文件管理器用单击是主流 | [Z14] |
| 6 | 「fnOS/ZimaOS 移动端是一等公民，ATNAS 要补」 | **无来源支撑**。fnOS 网页端窄屏行为查无实据；ZimaOS 网页端**已知会把按钮和 widget 裁到屏幕外**、"看起来假设了固定浏览器尺寸"。拿它们当响应式标杆站不住 | [Z14]、§10.3 未验证清单 |

### 实测数字（真机 CDP 量取，非目测）

| 视口 | `main` 宽度 | `aside` 左边距 | 横向滚动 | 汉堡可见 | 内边距 |
|---:|---:|---:|---|---|---|
| 1440 | **1240**（1440−200） | 0（在流内） | 无 | **否**（`md:hidden` 生效） | 24px |
| 400 关闭 | **400** | −200（画外） | 无 | 是 | 16px |
| 400 打开 | 400 | **0**（滑入） | 无 | 是 | 16px |
| 400 点遮罩后 | 400 | −200（已关闭） | 无 | 是 | 16px |
| 375 | **375** | −200 | 无 | 是 | 16px |

对照修改前：400px 视口下 `main` **200px**、375px 下 **175px**。即内容区宽度**翻倍**，且桌面布局零改动。

截图：`images/atnas-drawer-zh.png`（400px 抽屉打开）、`images/atnas-narrow-375-zh.png`。

### 一条方向性提醒

**ZimaOS 的文件管理器连"移动"都没有**（社区描述"基本就是 copy + delete"）[Z9]。对标时不要把它当满分答案——ATNAS 该补的是**拖拽上传、缩略图、右键菜单**，而不是去追一个本身不完整的产品。

### 由此修正的优先级

真正该先做的 5 件（详见 `UI-BENCHMARK.md` §6）：

1. 文件页**拖拽上传**（2–3 d）——两家都有，ATNAS 全仓 0 命中
2. 移动端内边距 + 底部动作栏（**0.5–1 d**，最便宜；内边距本轮已做）
3. 上传/任务进度加 ARIA 且**可点跳转**（1–2 d）——现在"去运维页看"是一句没有链接的文字
4. 设置页**保存模型统一**（2–3 d）——同页并存即时保存与显式 Save
5. 顶栏 `role="menu"` + Esc + 快捷键 + `prefers-reduced-motion`（1–2 d）

排在后面的：首跑向导、缩略图/网格视图、undo、Dashboard 服务端持久化。
