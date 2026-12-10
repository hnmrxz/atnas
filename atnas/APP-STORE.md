# 应用商店路线图

> 对标依据：飞牛 fnOS 与 ZimaOS 的核心差异化能力，就是把 Docker 应用封装成"一键安装"。
> 家用、SOHO、小型工作室是 NAS 的主流用户群体，"开箱即用的常用服务"是强需求。
> 所以应用商店不是可选项，是**必选项**；但落地顺序必须是先有底层能力，再有商店 UI。

## 一、当前状态（A0–A1 阶段已交付）

| 能力 | 状态 | 证据 |
|---|---|---|
| 官方 Compose 模板库 | ✅ **14 个模板**（P0 6 个 + P1 8 个：Vaultwarden、Home Assistant、AdGuard Home、Uptime Kuma、Gitea、Portainer、Memos、Seafile） | `templates/<slug>/{template.json,compose.yaml}` |
| 模板加载与校验 | ✅ 损坏模板**照常列出**并附 `problems`，不隐藏 | `engine/nasty-engine/src/app_templates.rs` |
| 参数校验 | ✅ 残留 `{{占位符}}`、`/fs` 外的路径、端口越界、端口冲突、pattern 不符、缺失必填项各自拒绝并点名 | 同上 + 端点测试 |
| 一键创建 | ✅ `apps.template.install` 渲染后走**同一条**部署路径（`apps.compose.install`） | 真机验收：syncthing 创建成功并出现在 `apps.list` |
| WebUI 入口 | ✅ 应用页「从官方模板创建」→ 分类筛选画廊 → 参数表单 → 创建前展示端口/数据落盘位置 | 截图 `images/atnas-app-templates-zh.png` |
| 无模板库时降级 | ✅ 显示"本机未安装模板库"，不弹错误 | 旧版本设备可用 |
| **从模板更新** | ✅ 保存安装时的参数（`template_params` + `template_version`），`apps.template.update` 用**存储的参数**重渲染，端口/路径不会被重置回默认 | 真机验收：`the updated compose still uses the stored port` |
| 商店搜索 | ✅ 一次匹配**两种语言**（输 `photo` 或 `相册` 都能找到），分类计数跟随查询 | 真机截图 |
| 已安装识别 | ✅ `App.template_id` 持久化到每个应用的 sidecar 记录，**刷新后仍然认识** | 真机验收：`the app records the template it came from` |
| **每应用独立子卷 + 快照策略** | ✅ 安装时可创建专属 bcachefs 子卷（带配额）、把数据路径重写进去、绑定保留策略、排快照任务 | 真机验收 18/18 通过 |

## 一之补充：相对竞品的真差异点（已落地）

竞品的"一键装 Docker"给的只是一个普通宿主目录。ATNAS 在安装模板时可以选择：

- **创建专属子卷**（1 GiB 配额验证通过，`quota_bytes` → `volsize_bytes` → 项目配额）
- **把每个 `filesystem_path` 参数重写进该子卷** —— 注意重写语义是把参数路径**映射到子卷根之下**，所以参数应填默认位置（如 `/appdata/memos`），而不是已经写死子卷名
- **绑定快照保留策略**（keep_last + 日/周/月分桶）
- **排一个快照任务**（复用调度器的 `snapshot` 动作）

安全设计：所有拒绝都发生在**动主机之前**；本次安装自己创建的子卷在部署失败时会被删掉（复用的子卷永不删）；权限门只会**叠加**，绝不会因为开了供给而降低安装门。

一条重要设计取舍：**没有做第二套安装器**。模板渲染完就交给现有的 `apps.compose.install`，
所以创建路径只有一条，不会出现"商店装的应用和手动装的应用行为不一致"。

## 二、预装策略（原则）

只预装**与系统深度耦合、开箱必用**的系统级服务；通用应用一律进模板库按需安装，避免系统臃肿。

| 类别 | 服务 | 状态 |
|---|---|---|
| 系统 | WireGuard / Tailscale 远程访问 | ✅ 已内置 |
| 系统 | NUT UPS 断电优雅关机 | ✅ 已内置 |
| 系统 | Web 终端 | ✅ 已内置（本轮补齐 `htop`/`lm_sensors`/`smartmontools` 到终端 PATH） |
| 系统 | nftables 防火墙 | ✅ 已内置 |
| 系统 | ACME 证书（Let's Encrypt） | ✅ 已内置 |
| 系统 | 硬件传感器（温度/风扇/电压） | ✅ 本轮新增 `system.sensors`，直读 `/sys/class/hwmon` |
| 系统 | SMART 硬盘健康 | ✅ 已内置（`system.disks`） |

刻意**不预装**任何独立业务应用（媒体服务器、下载器、网盘…）——它们全部走模板库。

## 三、模板清单与优先级

### P0（已完成，本轮）

aria2 + AriaNg、qBittorrent、Jellyfin、Plex、Nextcloud、Syncthing。

每个模板都写了**诚实的限制**：GPU 直通是可选布尔参数（勾选才挂 `/dev/dri`），
所以没有渲染节点的机器照样能装；模板注释里不承诺镜像没有的能力。

### P1（下一批）

Vaultwarden、OnlyOffice Docs、Seafile、Memos、Home Assistant、AdGuard Home、
Uptime Kuma、Forgejo/Gitea、Portainer。

### P2（细分场景）

Immich（AI 相册）、Lychee、Sonarr/Radarr/Jackett/Bazarr、Alist、Calibre-Web、
Speedtest Tracker、WordPress、Drone CI。

## 四、后续阶段

### A2：可视化商店页面与生命周期

- 分类、搜索、一键安装/更新/卸载
- 已安装应用与模板版本的对应关系（模板升级 → 提示应用可升级）
- 安装时自动创建独立 bcachefs 子卷、默认绑定快照策略（这是 ATNAS 相对竞品"纯 Docker"的真差异点）

### A3：生态闭环

- 模板审核与认证机制、第三方提交渠道、「官方认证」标签
- 应用数据一键备份/迁移

## 五、这张表怎么维护

- 每落地一个模板，在第一节状态表里加一行，并在 `templates/` 里补目录。
- 模板必须通过 `cargo test` 里那个"遍历 templates/ 全量校验"的测试——**坏模板在 CI 就失败**，
  而不是等用户点到最后一步。
- 不做的事写清楚理由（例如不预装业务应用），否则下一轮会被重新讨论。
