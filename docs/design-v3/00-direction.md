# ATNAS UI v3 — macOS 设计语言 × Synology DSM 信息架构

> 状态：**新设计基准（2026-12-15 起，R56 开始落地）**。取代 v2「档案台 / Archive Desk」作为主视觉方向。
> v2 文档（`docs/design-v2/`）保留为历史与工程记录；其中「纸墨 + 单青铜」「颜色只表状态」等约束**不再作为硬性规定**。
> 约束：只改 WebUI 呈现层；Rust Engine / RPC / 权限 / 存储 / 备份 / Compose 不动；不虚构未实现的功能。

## 0. 两套参考的分工

| 维度 | 主参考 | ATNAS 的做法 |
|---|---|---|
| 视觉与交互 | macOS | 系统色、明暗双主题、彩色应用图标、菜单栏、Dock、窗口控制（红黄绿）、材质与动效、Popover / 菜单 / 通知 |
| 功能组织与分类 | Synology DSM | 主菜单按功能域、控制面板分类、应用中心（全部/已安装/可更新/分类/搜索）、全局任务与通知 |
| 品牌与实现 | ATNAS 自己 | 自有图形标志；不复制 Apple / Synology 的商标、图标、品牌资产 |

## 1. 品牌（v3 第一版，R56）

- **标记**：圆角方形「app tile」（96 网格中 76×76、圆角 19 ≈ 20–23%），三层渐变 `#64D2FF → #0A84FF → #3634D8`（左上亮 → 右下深），内高光（上 38% → 0%）+ 1.5px 内描边 + 投影。
- **符号**：三条白色圆头横条「档案层」（上 36 / 中 44 / 下 52 宽，向下一条更宽），每条右侧一枚半透明状态灯——读作「叠放的存储层 + 在线指示灯」。原始 SVG，不含第三方资产。
- **字标**：`ATNAS`（700，46px，+1.5 tracking），系统字体栈 `'SF Pro Display','Segoe UI Variable Display','Segoe UI',system-ui,-apple-system,'Helvetica Neue','PingFang SC','Noto Sans SC'`；副标 `YOUR FILES, AT HOME`（600，11.5px，+2.4）。
- **文件**（R56 已替换）：`webui/src/lib/assets/atnas.svg`（亮底深字 `#1d1d1f`）、`atnas-white.svg`（暗底亮字 `#f5f5f7`）、`favicon.svg`（纯 app tile）。登录页 / 欢迎页 / 浏览器图标随之更新。
- **未做**：PWA PNG 四件套、`static/` 其他图标、Dock / 启动器里的应用图标目前仍是 Lucide 单色线稿（v3 要求彩色应用图标——Phase 3 计划）。

## 2. 颜色（R56 起点）

| token | 亮 | 暗 | 用途 |
|---|---|---|---|
| `--ring` | `oklch(0.505 0.17 257)` ≈ 系统蓝 `#0071E3` 档 | `oklch(0.7 0.14 252)` ≈ `#0A84FF` 档 | 焦点环、选中态、数据高亮（容量条、进度、sparkline 活动柱）、链接类文本 |

- 默认强调色换为 macOS 系统蓝；`bg-ring` / `ring-ring` 等语义用法不变，全站焦点、选中、数据图自动跟随。
- v2.1 六组分类色 `--tone-*` 仍可用（亮暗各一套）；v3 起会逐步换成 **macOS 系统色板**（蓝/绿/橙/红/紫/粉/黄/青/靛）。
- **仍待做（R57）**：表面色板从 v2 暖纸/石墨换到 macOS 系表面（亮 `#F2F2F2` / `#FFFFFF` / `#E5E5EA`；暗 `#1C1C1E` / `#2C2C2E` / `#3A3A3C`），标签色、分隔线、侧栏材质；高对比度变体；`prefers-contrast`。目前除 accent 外仍沿用 v2 中性色。

## 3. 材质与动效

- 计划：菜单栏、Dock、Popover、上下文菜单、通知中心使用**有限度的半透明 + 背景模糊**（`backdrop-blur`，仅在 chrome 层）；窗口与内容面板保持清晰实底。内容区不做毛玻璃。
- 动效：沿用现有过渡（窗口出现 / Dock chip 进入 / taskbar 让位）；需补 `prefers-reduced-motion` 审计。
- R56 尚未引入玻璃材质（下一步）。

## 4. 窗口（R56 已落第一项）

- **左上角红黄绿控制按钮**（12px 圆点 + 悬停显示符号，激活窗口着色 / 非激活灰）：close `#ff5f57`、minimize `#febc2e`、zoom `#28c840`。`data-window-action="close|minimize|maximize|restore"`、`aria-label` 不变；命中区 24px（`h-6 w-6` + `desk-touch`）。平板 layout-owned 窗口没有绿色 zoom（沿用 v2 的 presentation 规则）；手机 `appMode` 仍走返回 + 关闭。
- 保留 R53–R55：桌面工作台、Dock 唯一入口、最大化底栏让位、拖动可见区约束、级联可辨、通知中心收起。
- 未做：统一标题栏居中标题 / 工具栏规范、全屏模式、窗口出现/最小化动画打磨、右键窗口菜单（已有的保留）。

## 5. DSM 功能架构映射（以现有路由为准；未实现不列）

### 5.1 主菜单（Main Menu，待改造 `/menu` 启动器）

| 功能域 | 现有可打开的路由（已实现） | 状态 |
|---|---|---|
| 文件与媒体 | `/files` `/photos` `/sharing`（共享/协议入口在 `/shares`） | ✅ 路由存在；分类名称待对齐 |
| 存储管理 | `/disks` `/filesystems` `/subvolumes` `/operations` | ✅ |
| 数据保护 | `/backups` `/operations`（校验、疏散） | ✅（快照在 `/subvolumes` 快照页） |
| 应用与容器 | `/apps`（含 Docker runtime 字样）/ `/services`（Docker 等服务开关） | ✅ 部分：无独立容器管理页 |
| 网络与连接 | `/settings?tab=network`（网络相关在设置页）/ `/ingress` `/tls` `/vpn` `/firewall` `/sharing` | ⚠ 待按域归并入口 |
| 计算与虚拟化 | `/vms`（无 KVM 时拒绝）/ `/hardware` | ✅/条件可用 |
| 监控与日志 | `/`（总览）/ `/alerts` `/logs` `/operations` | ✅ |
| 系统工具 | `/users` `/menu` `/settings` `/update` `/terminal` `/help` `/downloads` | ✅ |

### 5.2 控制面板（Control Panel，待新建）

| 分类 | 现有实现位置 | 状态 |
|---|---|---|
| 文件服务 | `/shares` `/sharing` `/settings`（SMB/NFS/iSCSI/NVMe-oF 面板已存在） | ✅ 功能在，入口分散 |
| 用户与权限 | `/users`（用户、组、令牌、会话、目录服务） | ✅ |
| 网络与连接 | `/settings`（网络/DDNS 等）、`/ingress` `/vpn` | ⚠ 需聚合页 |
| 安全 | `/firewall` `/settings`（SSH）`/tls` `/users`（认证） | ⚠ |
| 应用与服务 | `/services` `/apps` | ✅ |
| 系统 | `/hardware` `/alerts` `/logs` `/settings` `/update` `/ups` | ⚠ |
| 硬件与电源 | `/hardware` `/ups` `/disks` | ✅ |
| 更新与恢复 | `/update`（系统更新/系统代次/固件） | ⚠ 恢复/配置备份入口待定 |

**控制面板页面本身尚不存在**——这是 R57+ 的 Phase 2 交付，不能只把现有页面链接改个名字。

### 5.3 应用中心（`/apps`）

现有：安装应用 / 应用画廊 / 运行时 三个 tab、模板分类筛选（全部/开发/下载/Files/家庭/媒体/监控/网络/生产力/安全/实用工具）、已安装区（空态）、官方模板卡片（创建按钮）。
待做：**全部/已安装/可更新/推荐** 四态的组织、搜索（现为 filter 输入框）、应用卡片补齐图标/开发者/版本/更新状态。

### 5.4 全局任务与通知

已有：桌面「正在进行」+「最近运行」、通知中心（R55 收起规则）、任务中心（顶栏 checklist 图标 → `/operations`）。
待做：统一的上传/下载/备份/部署/更新任务队列视图。

## 6. 分阶段计划

| 阶段 | 内容 | 状态 |
|---|---|---|
| P1 视觉样板 | Logo ✅、accent 蓝 ✅、traffic lights ✅；系统色板 / 材质 / 彩色应用图标 / 菜单栏 / Dock 外观 —— 待做 | 进行中 |
| P2 DSM 信息架构 | 主菜单 8 域、控制面板（新页面）、应用中心四态、映射表（本文件 §5） | 文档起步，页面未做 |
| P3 桌面壳与核心交互 | 菜单栏下拉、全局搜索、通知中心材质、活动切换器 | 部分（R54/R55 已有） |
| P4 核心 NAS 应用 | Files 双栏、Photos 时间轴钻取、Storage/Backup/Apps 专业化 | 未开始 |
| P5 多端 | 手机独立首页/照片/文件/更多；平板多栏；PC 窗口工作区 | 未开始 |
| P6 验收 | 全尺寸亮暗截图、axe、视觉/交互门禁、录屏、人工审查 | 每轮局部执行；整体未完成 |

## 7. 本轮（R56）诚实状态

已完成并验证：新 Logo 三件 SVG、系统蓝 accent、左上角红黄绿窗口控制。**这不是 v3 完成**——表面色板、材质、彩色应用图标、菜单栏、主菜单重构、控制面板、应用中心四态、核心应用重做、手机端都还没做。
