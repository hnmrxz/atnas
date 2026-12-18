# ATNAS WebUI · 商业化重设计 v2.0（第一阶段：设计）

这一目录是 **设计基线**，不是实现。阶段一只产出方向、token、控件、信息架构与三张高保真样机；`webui/src` 未改动一行。

> 状态说明（2026-12-18）：本目录中的设计文档与样机是历史设计基线；当前实现/验收状态请以 [`docs/design-v4/01-v3.5-plan.md`](../design-v4/01-v3.5-plan.md) 与 [`atnas/CI-STATUS.md`](../../atnas/CI-STATUS.md) 顶部最新章节为准。逐轮实施细节见 [`07-implementation-log.md`](07-implementation-log.md)。

## 文件

| 文件 | 内容 |
|---|---|
| `00-direction.md` | 品牌方向「档案台 / Archive Desk」、三条可判定原则、与 DSM/fnOS/UGOS/ZimaOS 的差异、禁止项 |
| `01-tokens.md` | 颜色 / 字阶 / 间距 / 圆角 / 描边 / 高度 / 动效 / 栅格 / 密度，含可直接粘贴进 `app.css` 的 CSS 变量 |
| `02-controls.md` | 18 个控件规格（按钮、输入、表格、列表行、标签、工具栏、侧栏、窗口外框含吸附、Dock、菜单、对话框、Toast、空态、加载、选中条） |
| `03-ia.md` | 桌面工作区 / Photos / Files / Storage / Backups / Apps 的层级与主操作；旧 22 项导航 → 6 域映射；手机重排通则 |
| `04-review.md` | 样机自检、方法偏差、仍不到位的条目 |
| `05-critique-response.md` | 对主评审意见的逐条回应（接受 / 部分接受 / 不接受 + 理由） |
| `06-lead-review.md` | **主评审结论**：证据边界、已修 5 条、待拍板 3 条、仍未到位 5 条、阶段划分、未验证项 |
| `proto/` | 三张高保真样机（纯静态 HTML + CSS）与共享样式 `atnas.css` |

## 打开样机

双击 `proto/desktop.html`、`proto/photos.html`、`proto/files.html`（右上角按钮或 `?theme=light` 切暗亮）。

> `proto/img/` 是本地的占位配图（Unsplash License），**未纳入版本库**：第三方图片不应被 GPL-3.0 覆盖。
> 需要重现样机截图时，把 17 张图放回 `proto/img/`（`p01.jpg`…`p16.jpg`、`hero.jpg`），或直接看仓库外的 `E:\atnas\ui-v2\design\shots\`。

## 证据

- **现网真机截图**：`E:\atnas\ui-v2\shots-current\`（44 张，`origin/main` @ `50ed57da`，现场 build + 部署后 headless Edge 抓取）
- **样机渲染图**：`E:\atnas\ui-v2\design\shots\`（14 张，3 页 × 暗亮 × 1440/390）
- **前后对比板**：`E:\atnas\ui-v2\board-desktop.png`、`board-apps.png`

重跑：`powershell -File capture.ps1`（样机），或 `node capture-current.mjs <baseUrl> <password> <outDir> [dark|light]`（现网）。
