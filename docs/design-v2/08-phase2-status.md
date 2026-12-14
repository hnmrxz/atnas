# 08 · 阶段二实施状态快照（R1–R20）

> 分支 `atnas/ui-v2-shell`，基线 `origin/main` @ `50ed57da`。每轮独立 commit，证据在 `E:\atnas\ui-v2\`（shots-*）与 `07-implementation-log.md`。
> **这不是完成声明**。表格中「已做」只表示有真实截图与门禁佐证；「缺口」列出尚未达到 v2 方向的地方。

## 1. 方向文档（00–06）逐条对照

| v2 要求 | 现状 | 证据 | 缺口 |
|---|---|---|---|
| 纸 / 石墨两套中性色，无彩色主色 | ✅ token 落地，暗亮均真机截图 | `shots-v2/cur-*-{light,dark}-1440.png`；app.css `:root/.dark` | 登录页标志仍是旧蓝 |
| 四级表面、靠亮度差分 | ✅ `--layer-*` + `--background/card/popover` 重定 | 桌面/窗口截图 | 部分组件仍用 `border-border` 作主要边界 |
| 无装饰渐变 / 无毛玻璃 | ⚠ 主壳与浮层已去 | R2、R14 | 四款旧壁纸仍是渐变（用户可选）；`VmsView` 2 处、`FilesView` sticky 表头多处 `backdrop-blur` 未清 |
| 圆角 4/6/8/10 | ✅ `--radius` 10→8、control 6、surface 8、window 10、dock 14 | R2、R7 | Dock 14、部分 `rounded-full` 徽章不在刻度内 |
| 字号下限 12px、正文 13px | ⚠ 正文 13/20、h1 22、空态收腰 | R5、R15 | **仍有 ~250 处 `text-[0.6rem]` 类**（仪表盘 144、StorageView 57 等） |
| 桌面 = 仪表 + 档案，不放导航图标 | ⚠ | R3/R9/R13：存储 hero、写入速率、进行中、本机、最近照片 | 桌面仍保留"桌面上的应用"图标列（`smoke-desktop` A1 断言 icon grid）；缺活动流 |
| Dock = 启动器，系统五项带名字 | ✅ | R7 | 应用区仍只有图标 + "更多"箭头 |
| 窗口：单标题栏、36px、面包屑 | ✅ 窗口内页面标题已退让 | R6、`shots-windows/` | 最大化态 48px；标题栏未做面包屑（文件窗口靠页面内面包屑） |
| 窗口落位：居中 + 级联 | ✅ | R7，`desktop-geometry.test.ts` 未改断言 | 最大化时 Dock 自动隐藏未做 |
| 提示收进壳层读数，无全宽琥珀横幅 | ✅ 折成一行「N 条提醒」 | R4，`shots-v2/cur-photos-light-1440.png` | 提醒展开后仍是整行 `.notice` |
| 空态 = 一句原因 + 一个动作 | ⚠ | R5（照片）、R15、R19（备份 672px） | 其他页未逐个收窄；备份 672px 非 480px |
| 手机重新组织（读数带 / 三 Tab / 更多） | ❌ | R18 只在手机首页挂了工作面 | 手机顶部仍是桌面壳菜单栏；无三 Tab / 更多页 |
| 平板 768–1279 不空墙 | ✅ | R17 `shots-sizes/` 1280/1024/820 | 768 以下走手机分支 |
| 自有图标集（1.5 基线 / 1.9 当前） | ❌ | 仅把 Lucide 描边调到 1.6 | 无自定义图标 |
| 活动流 / 最近文件面板 | ❌ | 无数据源，未画 | — |

## 2. 验证覆盖（截至 R20）

| 门禁 | 结果 | 说明 |
|---|---|---|
| `npm run check` | 0 errors / 0 warnings | 每轮 |
| `npx vitest run` | 173 files / 2767 passed | 未删断言；改过的断言都随产品值（壁纸清单/默认壁纸/manifest 颜色） |
| `smoke-visual` | OK 13/13（基线随每次有意改动更新，已剔除数据波动） | **基线依赖测试机数据**（16 张照片、运行时长等） |
| `smoke-a11y` | 29/29 路由，0 违规 | 每轮 |
| `smoke-desktop --only shell` | 24 / 0 | 每轮 |
| `smoke-desktop` 全量 | 311 断言 / 36 flows / **9 失败** | 1 个环境（无已装应用）；8 个是 main 既有：经典控制台入口被 D 系列移除而门禁仍断言它（已在 origin/main 构建上复现） |
| `smoke-desktop --only viewport-phone,viewport-phone-model` | 54 / 0（R18） | 手机宽度回归 |
| `smoke-interactions` | **PASS — 75 assertions / 8 flows / 0 failed**（R22） | 命令面板键盘合同、文件右键菜单、删除→撤销、语言/主题切换、欢迎向导、404、以及它自己的清理断言 |
| `smoke-e2e` | **PASS — 85 assertions / 0 failed**（R22） | 每页渲染、中英切换、375px 无横向滚动、菜单键盘可达、文件移动端操作条等 |

## 3. 尚未验证 / 已知风险

- 768 宽的手机模型临界值未截图（R17 的 820 是平板）。
- 备份徽章提到 12px 后未在有配置数据的环境里看过（测试机无 backup profile）。
- `DesktopOverview` 的"正在进行"列表在有运行任务时的排版未验证（测试机恒为 0）。
- 最近照片的 `/api/files/browse` 失败分支只是不显示卡片，未专门制造失败。
- 灯箱 `bg-black/95` 为纯黑（媒体灯箱），与"不用纯黑"字面冲突，未裁。
