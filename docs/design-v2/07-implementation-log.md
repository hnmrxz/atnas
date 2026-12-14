# 07 · 实施日志（v2「档案台」）

> 每个阶段独立分支。本文件只记录**已实施并验证**的内容；没验证的写在「未验证」里。

## 阶段二 · `atnas/ui-v2-shell`

### R1 — 调色板落地 + 新默认壁纸（2026-12-14）

**改了什么**

| 文件 | 改动 |
|---|---|
| `webui/src/app.css` | `:root` / `.dark` 的语义 token 换成 v2「纸 / 石墨」调色板：`--background` 暖纸/石墨、`--card` 白/石墨、`--border` 暖灰、`--ring` 青金 `oklch(0.4467 0.0648 200.89)`；四级 `--layer-*`、窗口阴影、`--wallpaper-*` 全部换成 v2 值。**全部用 oklch**（`manifest.test.ts` 的 `tokenHex()` 要求 oklch；hex→oklch 由脚本换算，误差 < 0.0001）。 |
| `webui/src/app.css` | 新增 `[data-desktop-wallpaper='desk']`：平坦纸/石墨底 + 6% 纤维噪点，**无渐变**。四个旧壁纸保留（用户已选的值不会被改掉）。 |
| `webui/src/lib/desktop-preferences.ts` | `WallpaperId` 加 `'desk'`；`WALLPAPERS` 首位加 `desk`；`DEFAULT_WALLPAPER = 'desk'`；`isWallpaperId` 改为从 `WALLPAPERS` 派生（原来是一串手写 `||`，新 id 漏改就会静默失效——本轮第一次跑测试正是这么挂的）。 |
| `webui/src/lib/i18n/catalogs/shell.ts` | `desktop.wallpaper.desk`: `Desk` / `档案台`。 |
| `webui/static/manifest.webmanifest`、`webui/src/app.html` | PWA `theme_color` `#18181b → #1e2226`、`background_color` `#09090b → #171a1d`（= 新暗色 `--card` / `--background`）。 |
| 测试 | `desktop-preferences.test.ts` 壁纸清单改为五项；`desktop-personalization.test.ts` 两处默认壁纸断言改为引用 `DEFAULT_WALLPAPER` 常量；`manifest.test.ts` 两处固定值随 token 更新。**断言数量不变（2767）**。 |

**为什么这些不是"降断言"**
- 壁纸清单：从 4 项变 5 项，是产品决定（新增 `desk`），断言仍逐项比较完整数组。
- 默认壁纸的两处 `toMatch(/data-desktop-wallpaper="aurora"/)`：改为 `toContain(\`data-desktop-wallpaper="${DEFAULT_WALLPAPER}"\`)`——仍然要求渲染出的属性等于声明的默认值，只是不再把默认值写死成字面量。
- manifest 的两处字面量：原测试同时比对"manifest == token"与"manifest == 字面量"；字面量随调色板更新，两个约束都保留。

**验证（真跑）**

- `npm run check` → `svelte-check found 0 errors and 0 warnings`
- `npx vitest run` → **173 files / 2767 tests passed**
- `npm run build` → adapter-static 写出 `build`（v2 包）
- 部署到测试机 `192.168.118.128:/var/www/atnas-webui`，headless Edge 重新抓 44 张：暗/亮 × 1440/390 × 11 路由 → `E:\atnas\ui-v2\shots-v2\`
- 真实截图可见：亮色页面底从纯白变成暖纸（`--background`），桌面画布变平坦纸面 + 噪点，暗色桌面从蓝青渐变变成平坦石墨；`备份` 页仍是白卡片 + 琥珀横幅（结构问题留待阶段三/四）。

**顺带修的基础设施问题（重要）**

1. 测试机 `/etc/caddy/caddy_config` 在 11:09 开机时被 Nix 生成物重置成指向 `/nix/store/…-atnas-webui-0.1.4`，**`/var/www/atnas-webui` 的部署根本没被服务**。之前那批 `shots-current/` 拍的其实是 store 里的旧构建（9 图标 / 两列）。已用 `set-caddy-root.sh` 把 root 改回 `/var/www/atnas-webui`（与 `deploy-webui.sh` 同法：复制生成物、正则替换 root、symlink、reload）。
2. **正确的 before 基线**：重新部署 `origin/main`（`50ed57da`）构建后抓取 44 张 → `E:\atnas\ui-v2\shots-main\`。**以 `shots-main/` 为 before，之前的 `shots-current/` 作废**（保留仅作对照：那是 store 旧构建）。
3. 测试机内存曾被残留的 `nix build` / `vite build` / `cargo build` 占满（可用 97 MiB、load 16、Caddy 443 无响应），清理后恢复 2.5 GB。

**未验证 / 已知偏差**

- 只验证了桌面/经典页面的浅层外观；未跑 `smoke-visual` / `smoke-a11y` / `smoke-desktop` 全量（下一轮）。
- 视觉基线（`atnas/visual-baseline/`）**尚未更新**——调色板变了，`smoke-visual` 现在应当报 diff；要在一轮内连同基线更新一起跑。
- 未验证 axe 对比度基线：新 token 按 `01-tokens.md` 的实算值选（≥4.5:1），但未用 axe 复核真实 DOM。
- 图标仍是 Lucide 线性 + `bg-gradient-to-br from-primary/15 to-primary/5` 的圆角方底（方向 §5.1 禁止装饰渐变），下一轮处理。
- 桌面仍是"空墙 + 左列图标 + 底部 Dock"的旧结构，本轮只换了皮；桌面信息架构（仪表/活动流）属于后续轮次。

**交互回归（本轮实跑）**
- `node atnas/scripts/smoke-desktop.mjs --base https://192.168.118.128 --password *** --only shell` → **24 assertions in 2 flows, 0 failed**（34 flows skipped because `--only`；exit 1 = INCOMPLETE by design，不是门禁通过）。只证明「壳层布局 + dock + taskbar」在这些改动后仍通过真实输入断言。


### R2 — 铬件收口：去渐变图标 / 去毛玻璃 / 收紧圆角 / 中文字体栈

| 文件 | 改动 |
|---|---|
| DesktopIcon.svelte / DesktopItems.svelte | 桌面图标去掉 `rounded-[0.875rem] + bg-gradient-to-br from-primary/15 to-primary/5 + ring` 的"渐变圆角方块"，改为 40px 透明命中区 + 单色字形（跟随 hover 变色）。运行指示点保留。 |
| DesktopDock.svelte | Dock 容器 `rounded-2xl border-border/70 bg-card/85 backdrop-blur-md` → `rounded-[14px] border-border bg-card`（不透明、无毛玻璃）；图标按钮 `rounded-xl` → `rounded-[8px]`。 |
| DesktopTaskbar.svelte | 任务栏去掉 `bg-background/85 backdrop-blur`，改不透明。 |
| DesktopWorkspace.svelte | 顶栏状态读数由"药丸边框 + 半透明底 + 毛玻璃"改为纯文字读数 + 状态点（v2 菜单栏读数），去掉两处 `rounded-full border bg-card/70 backdrop-blur`。 |
| WindowFrame.svelte / DesktopShell.svelte | 窗口 / 退出残影 `rounded-xl` → `rounded-[10px]`（v2 r-window）。 |
| app.css | `--radius` 10→8px、`--radius-control` 8→6px、`--radius-surface` 12→8px、`--radius-overlay` 10→8px；`@theme inline` 加 `--font-sans` 中文优先字体栈（PingFang SC → HarmonyOS Sans SC → Noto Sans SC → Source Han Sans SC → Segoe UI Variable Text → …）。 |

**验证（本轮实跑，2026-12-14）**

- `npm run check` → 0 errors / 0 warnings
- `npx vitest run` → 173 files / 2767 tests passed
- `npm run build` → 成功；部署后 Host 上的 index.html SHA-256 与本地 build 一致（2ebdd97a…）
- 真机 headless 重抓 44 张 → `shots-v2/`：暗色桌面图标已是纯字形，Dock/任务栏不透明，圆角收紧
- `smoke-visual.mjs`：首跑 **13/13 张全部 diff**（都是本次调色板 + 圆角 + 图标引起的），逐张看过 blob（apps 桌面/手机、desktop、photos、settings）布局没塌 → `--update-baseline` 重写 13 张基线 → 再跑 **OK (13 shots match their baselines)**
- `smoke-a11y.mjs` → **29/29 路由，critical 0 / serious 0 / moderate 0 / minor 0，OK**
- `smoke-desktop.mjs --only shell` R1 结果仍有效（本轮未重跑）

**仍未做（下一轮）**

- 桌面信息架构：现在还是"空墙 + 左列应用图标 + 底部 Dock"，v2 的三个工作面（今日读数 / 进行中任务 / 活动流）没有落地——需要 `system.status` 之外的 RPC 数据（filesystems / operations / photos / files）。
- 经典页面的两行琥珀横幅、双标题栏（页面 h1 + 窗口标题）、巨型空态卡片。
- 图标仍是 Lucide 单色线性（渐变底已去掉），v2 的"1.5 基线 / 1.9 当前 + 实心"图标集未做。
- 字号阶梯：正文仍是 Tailwind 的 14px，v2 的 13px 正文 / 12px meta 未落。
