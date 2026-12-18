# 08 · 阶段二实施状态快照（R1–R56）

> **2026-12-15：设计基准切换为 v3** —— `docs/design-v3/00-direction.md`：macOS 视觉/交互 × Synology DSM 功能架构。下文 v2 的纸墨/青铜/「颜色只表状态」等视觉条目转为历史记录；代码现状、验证与缺口仍以本文为准。R56 起在新文档记录 v3 进展。

> 分支 `atnas/ui-v2-shell`（R57 之后的最新 HEAD 见 PR #133），基线 `origin/main` @ `50ed57da`，PR **#133**（OPEN）。
> 证据：`07-implementation-log.md` 逐轮记录；截图在仓库外 `E:\atnas\ui-v2\shots-*`。
> **这不是完成声明，也不是验收报告。** 本文件在 R52 按复核意见重写：旧版本停在 R1–R20 的「逐条对照」，与 R51 的代码已不一致。

> **R57 erratum（技术复核后）**：§4b 的 R55「拖动可越界」「通知中心 Esc」与 R56 的「已验证」曾过早：①拖动 clamp 之前没接到 WindowFrame/applyBounds（R57 已修并加单测）；②`--ring` 只影响 ring 消费者，primary 仍墨色；③R56 当日无浏览器门禁记录（R57 已补 check/vitest/a11y/smoke-desktop 65/0 与截图）；④布局断点是 phone <640、tiled 640–1024、桌面 >1024（不是「768–1279 平板」）；⑤ 9 个以上窗口级联会回绕到相同矩形（≤8 个不同）。

## 0. 复核结论（R52 状态）

| 维度 | 判断 |
|---|---|
| 设计方向 / 设计 token | 基本确立（方向文档 00–06 + v2.1 六分类色 token） |
| 桌面工作台 | R53 起：**桌面/平板为纯 NAS 工作台，图标列已删，Dock 是唯一应用入口**（A1 等三处门禁断言随之改写） |
| Photos / Files | 部分完成；有真实数据截图，但距成熟照片/文件应用仍有大缺口 |
| 存储 / 其他核心应用 | 视觉 token 迁移 + 局部重排，未做信息架构级重做 |
| 手机独立体验 | 未完成（只补了底栏标签与首页工作面） |
| 视觉/无障碍验收 | **PR CI 的 Accessibility axe 失败（1 节点 /ingress）已定位并提交修复 `f073518d`，等待重跑** |
| 商业化品质 | 尚未达标 |

## 1. 复核指出的 CI 失败（已定位）

运行 49309752748 · Browser E2E (hermetic stack) · job 151724041009：`Browser harness` ✓、`hermetic stack` 运行 ✓、**Accessibility axe ✗**、Visual regression skipped、Real appliance skipped。

artifact `a11y/a11y-report.json` 的唯一违规：rule `color-contrast`、impact serious、1 node、route `/ingress`、target `.mt-1.font-mono.text-xs` —— `/ingress` 在 hermetic stack 里 Caddy admin API 不可达，渲染「加载失败」卡，错误详情用 `text-muted-foreground` 写在 `bg-destructive/10` 上对比度不够。其余 28 路由 0 违规。
修复：错误详情改 `text-destructive-foreground`（`f073518d`）。重跑结果见 PR #133 的 checks。

## 2. v2 方向逐条对照（R52 现状）

| v2 要求 | 现状 | 缺口 |
|---|---|---|
| 纸 / 石墨中性色 + 青铜；**v2.1 起加 6 分类色**（patina/ochre/clay/sage/indigo/plum，`--tone-*-soft/-ink`，亮暗两套） | ✅ token 在 `app.css`；启动器 8 卡 6 色轮转、桌面/Dock/手机底栏字形按 app 语义上色、子卷/反向代理/角色/文件类型用分类色、进度条与新手清单用青铜；亮暗均截图（暗色：菜单/设置/应用/文件系统） | 类别色与状态色的辨识度未经对比度测试；clay 偏橙红 |
| 无装饰渐变 / 无毛玻璃 | ✅ `backdrop-blur` 全仓 0；模态遮罩统一 `--scrim`；默认壁纸 `desk` 无渐变 | 四款旧渐变壁纸仍是用户可选项；媒体灯箱 `bg-black/95` |
| 字号下限 12px、正文 13px、h1 22px | ✅ 统计口径下 `text-[<12px]` = **0** | — |
| 圆角刻度 4/6/8/10 | ✅ `--radius` 8、control 6、surface 8、window 10、dock 14 | dock 14 为有意例外 |
| 桌面 = NAS 工作台，不放导航图标 | ✅ R53：图标列已删；工作面存储 hero + 写入速率 sparkline、正在进行 + 最近运行、本机、最近照片（6）、最近文件（3）；768–1279 也显示；手机首页保留网格 | 无真正活动时间线（按时间的事件流） |
| Dock = 启动器，系统五项带名字 | ✅ | 应用区仍只有图标 + 「更多」折叠 |
| 窗口：单标题栏、标题退让、居中 + 级联 | ✅ | 最大化时底栏自动隐藏 → 悬停底部 10px / 键盘聚焦唤回（R54）；最大化态 48px 未改 |
| 提示收进壳层读数 | ✅ 折成「N 条提醒」`<details>` | — |
| 空态 = 一句原因 + 一个动作 | ⚠ 照片、备份已收窄 | 其他页未逐个审；备份 672px 非 480px |
| 手机独立产品设计 | ❌ 只有：首页工作面（R18）、底栏 5 项都有图标+标签（R31）、顶栏去掉重复图标（R28） | **四 Tab（首页/照片/文件/更多）未做；无「更多」页；顶部仍是桌面壳菜单栏；仍沿用桌面窗口/Dock 隐喻** |
| 平板 768–1279 | ✅ 单列/两列工作面在 820/1024/1280 截图 | 768 未截 |
| 自有图标集 | ❌ 仍是 Lucide 描边 1.6 | 无自定义图标语言 |
| 颜色只表状态 | v2 原规则；v2.1 调整为「状态色 + 分类 tone 并存」 | 需人工审美复核 |

## 3. 门禁（作者记录，真机 192.168.118.128，部署构建随轮次变化）

| 门禁 | 结果 |
|---|---|
| `npm run check` | 0 errors / 0 warnings |
| `npx vitest run` | 173 files / 2767 passed（改过的断言随产品值：壁纸 4→5、默认壁纸 `DEFAULT_WALLPAPER`、manifest 颜色、maskable 底板色；未删/未弱化断言） |
| 本地 `smoke-a11y` | 29/29 路由，0 违规（真机 /ingress 正常，走不到 CI 的错误分支） |
| 本地 `smoke-visual` | 13/13（基线依赖测试机数据；随有意改动逐次更新） |
| `smoke-e2e` / `smoke-interactions` | 85/0 PASS、75/0 PASS（R22 真机） |
| `smoke-desktop --only shell` | 24/0 |
| `smoke-desktop --only viewport-phone,viewport-phone-model` | 54/0（R18） |
| `smoke-desktop` 全量 | 311 断言 / 36 flows / **9 FAIL**：2 个环境（apps.list 为空 → A11、A31）+ 7 个 main 既有（A23–A28、A30 仍断言已被 D 系列移除的经典控制台入口；已在 origin/main 构建复现） |
| PR CI | **Browser E2E (hermetic) PASS**（run 49458377229，R53 去重后）；11 pass / 1 pending（bcachefs NixOS smoke，约 49 分钟）/ 4 skipping。此前 R52 修了 axe 的 /ingress 对比度并把基线改回 hermetic。 |
| **真机在 R52 不可达** | 本轮恢复会话后 `192.168.118.128:22` 连接超时，未能部署/重拍；修复验证依赖 CI 重跑 |

## 4. 未验证 / 已知风险（诚实清单）

- Photos（R53 复核）：已有 EXIF 月份时间轴墙、收藏筛选、相册、选择模式、详情抽屉（EXIF 来源说明）、灯箱、备份；**仍缺按年/日钻取、地理位置、批量移动删除**。
- 备份徽章 12px、运行中任务排版、最近运行多条、非 admin 角色/非系统使用方徽章：测试机无对应数据，未渲染过。
- `/portal`（标准用户门户）R50 配色改动未渲染验证：admin 访问被重定向到 `/`。
- 暗色：仅菜单、设置、应用、文件系统与门禁图覆盖；其余页暗色只做了逐轮 `capture-current dark` 的一次性抽查（R37）。
- 真机数据是手工放入 `first/photos/2026-12` 的 16 张图片（仓库外），视觉基线依赖它。
- Tones 的对比度：唯一 axe 实测是 `/ingress` 错误分支（R52 已修）；分类 chip 的对比度未逐一跑 axe（本地 a11y 未覆盖带数据 chip 的组合）。

## 4b. R55 窗口空间管理（P0 第一批，已完成并有验证）

| 项 | 结果 |
|---|---|
| 新窗口整窗在可视工作区内 | ✅ 几何矩阵 5 个视口 × 1/2/3/5 窗口全部 inside（`shots-r55/r55-geometry-light.json`） |
| 拖动允许部分移出但保留标题栏+内容 | ✅ `clampMoveBounds`：横向 ≥200px 窗口宽可见；纵向标题栏不下顶边，底边最多挂到「标题栏 + 120px 内容」可见；6 条新单测 |
| 工作区变化重新约束全部窗口 | ✅ 已有 `setWorkspace` + ResizeObserver 对全部窗口 `clampBounds`；R55 未改动其契约 |
| 级联可辨识、不挤出屏幕 | ✅ `defaultBounds` 每步另收缩 12px；768×560 下 5 步矩形两两不同（单测） |
| 通知中心不长期遮挡 | ✅ 外点/Esc/焦点外移即收起；Esc 归还焦点；面板限高可滚（真机 CDP 验证 opened→Esc false→outside false） |
| Dock 固定项 vs 运行切换器 | ✅ 运行组有「窗口」标签 + 描边胶囊 chip + 激活青铜 ring；收藏项仍是图标上/名字下大格 |
| 前台窗口内部滚动 | ⚠ 仅抽检；未系统逐应用核对 |

**R55 偶然暴露并修复的真实状态 a11y**：/update 日志 pre 不可键盘聚焦（加 tabindex/role/aria-label + 忽略注释）、/update 阶段标签 /alerts 来源文字对比度（去 /70 与 opacity-70）。修后真机 a11y 29/29 0 违规。

**R55 验证**：check 0/0 · vitest 173/2773 · smoke-desktop 65 assertions/7 flows/0 failed · a11y 29/29 · 矩阵 JSON 全 true · 构建 a01ae29e…。

## 5. v2.1 收尾任务对照（复核任务书）

| 任务 | 状态 |
|---|---|
| 桌面去掉重复应用图标入口、统一桌面与 Dock 职责 | ✅ R53（`DesktopWorkspace` 图标列删除；`smoke-desktop` 三处桌面断言改写；手机网格保留） |
| 桌面视觉层级（存储/任务/最近文件/最近照片） | 部分（R3/R9/R13/R26/R32/R34/R47） |
| 窗口最大化 Dock 隐藏 / 窗口切换 | ✅ R54：最大化时底栏以 transform 下移只留 10px 抓取条，hover/focus-within 唤回；切换器已有 |
| 桌面亮暗人工审查 | 完成多轮截图（`shots-windows/`、`shots-dark-audit/`） |
| Photos 时间轴/相册/详情/批量 | 未做 |
| Files 列表/网格/预览/右键/拖放 | 列表、网格、预览、右键菜单、删除撤销已在（e2e/interactions 验证）；拖放未单独验收 |
| Storage 容量/健康可视化 | 部分（工作面 hero + 色条；filesystems 页只做 token/字号） |
| Backups 任务状态/历史/恢复 | 仅空态收窄 + 徽章字号 |
| Apps 发现/详情/安装/运行/更新 | 未重做（仅在 R51 把配色改 token） |
| 手机四 Tab / 移除窗口隐喻 / 更多页 | 未做 |
| 三端统一视觉语言 | 视觉 token 已统一；布局未分端设计 |
| 亮/暗 × 1440/1280/1024/820/768/390/375 逐尺寸 | 1440/1280/1024/820/390 有截图；**768/375 未截** |
| 真实/空/错误三态 | 空态多页有；错误态仅 /vms 拒绝卡经实拍，/ingress 错误卡经 CI axe 暴露但未截图 |
| axe 无新增违规 | 本地 29/29；CI 修复待重跑 |
| 视觉回归/交互实际执行 | 本地执行；CI Visual regression 因 axe 失败被 skipped，待重跑 |
