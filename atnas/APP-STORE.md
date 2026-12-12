# 应用商店（官方模板）

> 对标依据：fnOS 与 ZimaOS 的核心差异化能力是把 Docker 应用封装成"一键安装"。
> 家用、SOHO、小型工作室是 NAS 的主流用户群体，"开箱即用的常用服务"是强需求。
> 本文描述**现在**的模板库、唯一的部署路径、以及卸载与数据保留的真实行为。

## 一、当前交付面

| 能力 | 状态 | 位置 |
|---|---|---|
| 官方模板库 | **14 个**（下表） | `templates/<slug>/{template.json, compose.yaml}`；装在设备上时是 `/etc/atnas/templates` |
| 加载与校验 | 损坏模板**照常列出**，带 `valid: false` 与 `problems`，不隐藏 | `engine/atnas-engine/src/app_templates.rs`；RPC `apps.template.list` |
| 参数校验 | 残留 `{{占位符}}`、`/fs` 外的路径、端口越界、端口冲突、pattern 不符、缺失必填项各自拒绝并点名 | 同上 + 端点测试 |
| 一键创建 | `apps.template.install` 渲染后交给**同一条**部署路径（`apps.compose.install`） | 真机验收：syncthing 创建成功并出现在 `apps.list` |
| 从模板更新 | `apps.template.update` 用**安装时存下的参数**重渲染，端口/路径不会被重置回默认 | 真机验收：`the updated compose still uses the stored port` |
| 已安装识别 | `App.template_id`（+ `template_version`、`template_params`）持久化在应用的 sidecar 记录里，**刷新后仍然认识** | 真机验收：`the app records the template it came from` |
| 商店搜索 | 一次匹配**两种语言**（输 `photo` 或 `相册` 都能找到），分类计数跟随查询 | 真机验收 |
| 部署动态 | 引擎的作业注册表经 `jobs.list`（kind 前缀 `apps.`）暴露：运行中/失败/被拒的部署在应用中心顶部即可见，带错误文本与「打开应用」；**关掉标签页也还在**，因为它记在引擎侧而不是页面里 | `engine/atnas-engine/src/router/{jobs,apps}.rs`；`webui/src/lib/app-deploy-activity.ts`；`jobs.list` |
| 并发保护 | 同一个应用同时只能有一个部署：第二次返回 `deploy_busy: <kind> is already running for <app>`，而不是抢写 compose 文件、绑定挂载与 ingress 路由 | 同上（`begin_deploy` / `end_deploy`） |
| 无模板库时降级 | 显示"本机未安装模板库"，不弹错误 | 旧版本设备可用 |
| 每应用独立子卷 + 保留策略 | 安装时可建专属 bcachefs 子卷（带配额）、把数据路径重写进去、绑定保留策略、排快照任务 | 真机验收 18/18 通过 |

模板目录可用 `ATNAS_TEMPLATE_DIR` 覆盖（默认 `/etc/atnas/templates`，由模块从仓库的
`templates/` 物化）。

## 二、14 个官方模板

| 目录 | 名称 | 分类 | 模板版本 | 发布端口（容器/协议） |
|---|---|---|---|---|
| `adguard_home` | AdGuard Home | networking | 1 | 53/tcp, 53/udp, 3000/tcp |
| `aria2` | aria2 + AriaNg | downloads | 1 | 8080/tcp |
| `gitea` | Gitea | development | 1 | 3000/tcp, 22/tcp |
| `home_assistant` | Home Assistant | home | 1 | 8123/tcp |
| `jellyfin` | Jellyfin | media | 1 | 8096/tcp |
| `memos` | Memos | productivity | 1 | 5230/tcp |
| `nextcloud` | Nextcloud | files | 1 | 80/tcp |
| `plex` | Plex Media Server | media | 1 | 32400/tcp |
| `portainer` | Portainer | utilities | 1 | 9443/tcp |
| `qbittorrent` | qBittorrent | downloads | 1 | 8080/tcp, 6881/tcp, 6881/udp |
| `seafile` | Seafile | files | 1 | 80/tcp |
| `syncthing` | Syncthing | files | 1 | 8384/tcp, 22000/tcp, 22000/udp |
| `uptime_kuma` | Uptime Kuma | monitoring | 1 | 3001/tcp |
| `vaultwarden` | Vaultwarden | security | 1 | 80/tcp |

每个模板都写了**诚实的限制**：GPU 直通是可选布尔参数（勾选才挂 `/dev/dri`），所以没有渲染
节点的机器照样能装；Web UI 在 `/apps/<name>/` 路径前缀下不工作的镜像，模板里直接写"给子域"
（`apps.ingress.set`）；对 SQLite 锁敏感的镜像写"必须放本地存储"。模板注释不承诺镜像没有的能力。

## 三、只有一条部署路径

**模板渲染完就交给现有的 `apps.compose.install`，没有第二套安装器。** 所以不存在
"商店装的应用和手动装的应用行为不一致"：同一个 compose 部署、同一套端口/挂载预检、同一套
Caddy ingress 与防火墙发布。

授权也沿用这条路径：不请求存储供给（provisioning）的安装，要求与 `apps.compose.install`
**完全相同**的 root-equivalent 门（部署会写宿主文件、chown 挂载源、以 root 起容器）。要求存储
供给时，门取"compose 生命周期"与 `subvolume.create` / `snapshot_policy.set` 两者的**较强者** ——
provisioning 只能抬高要求，永远不会降低（`app_templates::required_access`，有单测对着注册表钉住）。

## 四、可选：专属子卷、配额与保留策略

模板安装可以额外做四件事（都在**动主机之前**完成校验）：

- **创建专属子卷**：默认名 `app-<slug>`（也可以显式指定、或 `reuse_existing` 复用）；
  配额走 `quota_bytes` → bcachefs 项目配额（`volsize_bytes`），已实测 1 GiB；
- **把每个 `filesystem_path` 参数重写进该子卷**：语义是"参数路径映射到子卷根之下"，
  所以参数应填默认位置（如 `/appdata/memos`），而不是已经写死子卷名；
- **绑定快照保留策略**（keep_last + 日/周/月分桶，等价于 `snapshot_policy.set`）；
- **排一个快照任务**（复用调度器的 `snapshot` 动作）。

安全设计：所有拒绝都发生在动主机之前；**本次安装自己创建的子卷**在部署失败时会被删掉
（复用的子卷永不删）；子卷/策略必须成对出现（只给 `snapshot_policy` 而不建子卷会被拒绝）；
权限门只会叠加，绝不会因为开了供给而降低安装门。

## 五、卸载：`keep_data` 两个答案

两个卸载方法都接受 `keep_data`（**默认 `false`**，与加这个参数之前的行为一致，老客户端不受影响）：

| 方法 | 角色 | `keep_data: true` | `keep_data: false`（默认） |
|---|---|---|---|
| `apps.remove` | Operator | 删容器，**保留其匿名 Docker 卷** | 删容器，匿名卷随容器一起删 |
| `apps.compose.remove` | Admin | `docker compose down --remove-orphans`（**不带 `-v`**），命名卷保留 | `docker compose down -v --remove-orphans`，命名卷一并删除 |

**两条路径都会删掉 compose 项目目录与 sidecar**（`<name>.json`）：那里只有渲染出来的 compose
文档、`.env` 与 ingress/启动配置，全部由重装重新生成；留着它才是过去"同名重建继承旧 ingress 与
启动设置"的根因。

**两条路径都不会碰绑定挂载的用户数据**（`/fs/...`、`/appdata/...`）—— 它们属于存储层，不属于应用。

UI 不替操作者做这个决定：第一次确认是**推荐路径**（卸载、保留卷），选"删除数据"后才会弹出第
二次、明确标为不可恢复的确认；只有第二次也确认才真正删卷。理由：选"保留"可逆，选"删除"不可逆。

模板安装创建的子卷仍不会被卸载自动回收 —— 它属于存储层，卸载只处理应用与项目目录。

## 六、预装策略（原则）

只预装**与系统深度耦合、开箱必用**的系统级服务；通用应用一律进模板库按需安装，避免系统臃肿。

| 类别 | 服务 | 状态 |
|---|---|---|
| 系统 | WireGuard / Tailscale 远程访问 | ✅ 已内置 |
| 系统 | NUT UPS 断电优雅关机 | ✅ 已内置 |
| 系统 | Web 终端（tmux 持久会话） | ✅ 已内置 |
| 系统 | nftables 防火墙 | ✅ 已内置 |
| 系统 | ACME 证书（Let's Encrypt） | ✅ 已内置 |
| 系统 | 硬件传感器（温度/风扇/电压） | ✅ 已内置（`system.sensors` 直读 `/sys/class/hwmon`） |
| 系统 | SMART 硬盘健康 | ✅ 已内置（`system.disks`） |

刻意**不预装**任何独立业务应用（媒体服务器、下载器、网盘…）——它们全部走模板库。

## 七、维护规则

- 每落地一个模板，在 §二 的表里加一行，并在 `templates/` 里补目录（`template.json` +
  `compose.yaml`）。`template.json` 的 `id` **必须等于目录名**，`id` 重复会点名；不符的两者
  都仍会被列出（`valid: false` + `problems`），不会静默消失。
- 模板必须通过 `cargo test` 里那个"遍历 `templates/` 全量校验"的测试——**坏模板在 CI 就失败**，
  而不是等用户点到最后一步。
- 模板的两种语言（`name`/`description`/`hint`/`notes`）都要写，`zh` 缺失时界面会退回英文。
- 不做的事写清楚理由（例如不预装业务应用、不做第二套安装器），否则下一轮会被重新讨论。
