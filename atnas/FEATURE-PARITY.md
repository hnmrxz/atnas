# 功能对标：ATNAS vs 群晖 DSM vs 飞牛 fnOS / ZimaOS

> 目的：把"功能对齐"变成一张**可核对的表**，而不是靠印象。
> 判定口径沿用项目铁律：**只有真正可用（有端点、有界面、有测试）才算 ✅**；只有界面没有实现、或只有实现没有界面，都算 🟡。
>
> **证据列必须能点开看**：写成 `RPC 名` / HTTP 路由 / 文件路径 三者之一，同一行里至少要有一个**引擎端点**和一个**界面载体**才算 ✅。
> 对标对象是 DSM 7、fnOS、ZimaOS 的**公开功能清单**；"对手形态"一列只做粗略对照，不逐条引用厂商文档。

---

## 一、存储与文件系统

| 能力 | ATNAS 现状 | 证据（RPC / 路由 / 文件） | 判定 | 对手形态 |
|---|---|---|---|---|
| 存储池与文件系统 | bcachefs，多设备、多池、在线扩容 | `fs.*`（40 方法）、`fs.list` / `fs.create` / `fs.usage`；`webui/src/routes/filesystems/+page.svelte` | ✅ | DSM 用 Btrfs/EXT4，fnOS 用 Btrfs |
| 子卷 | 文件/块子卷，各自配额、压缩、分层 | `subvolume.*`（15 方法）；`webui/src/routes/subvolumes/+page.svelte` | ✅ | 三家都用"子卷/数据集"承载配额 |
| 快照 | 创建 / 删除 / 回滚 / 可写克隆 | `snapshot.create` / `.delete` / `.rollback` / `.clone` / `.list`；`webui/src/routes/snapshots/+page.svelte` | ✅ | 群晖 Snapshot Replication |
| 快照内文件恢复 | 快照内浏览 + 单文件/目录恢复，带进度、可防逃逸 | `snapshot_files.list` / `.restore` / `.restore.status`；`engine/atnas-engine/src/router/snapshot_files.rs` | ✅ | 群晖 File Station 的"从快照还原" |
| 快照保留策略 | `keep_last` + 每日/每周/每月分桶，预演与执行一致，删除前逐条审计 | `snapshot_policy.list/get/preview/set/apply/delete`；`webui/src/routes/snapshots/+page.svelte` | ✅ | 群晖 Snapshot Replication 的保留策略 |
| 设备生命周期 | 在线加盘、evacuate、offline/online（re-attach 保数据）、remove | `fs.device.add` / `.evacuate` / `.offline` / `.online` / `.remove`、`device.*`（8 方法）；`webui/src/routes/disks/+page.svelte` | ✅ | 群晖存储池的"热插拔/修复" |
| 加密生命周期 | WebUI 内锁定/解锁加密文件系统，可选 TPM2 密封 | `fs.lock` / `fs.unlock` / `fs.key.*` / `fs.tpm.*` / `fs.locked_dependents`；`webui/src/routes/filesystems/+page.svelte` | ✅ | 群晖加密共享文件夹 |
| 存储运维 | 定时 scrub、离线 fsck、reconcile、copy-GC，带实时进度 | `fs.scrub.*`、`fs.fsck.*`、`fs.reconcile.*`、`fs.copygc.*`；`webui/src/routes/operations/+page.svelte` | ✅ | 群晖的数据清理/巡检 |
| SES 机框定位 | 上游 #374：磁盘页显示 enclosure bay，`system.disk.locate` 点亮定位灯 | **未移植**：需要 SES 背板硬件验收，且会新增 RPC；见 [UPSTREAM.md](UPSTREAM.md) §1 |
| 存储分析 | 有界作业式扫描：深度 4/8、100 万条目、120 s、5000 节点、100 个大文件、2 并发；结果说明是精确值/下界/上界 | `storage_report.start` / `.status` / `.largest`；`engine/atnas-engine/src/router/storage_report.rs`；`webui/src/routes/storage/+page.svelte` | ✅ | 群晖 Storage Analyzer |

---

## 二、共享与文件访问

| 能力 | ATNAS 现状 | 证据（RPC / 路由 / 文件） | 判定 | 对手形态 |
|---|---|---|---|---|
| 共享协议 | NFS / SMB / iSCSI / NVMe-oF 四协议齐全 | `share.nfs.*`（5）、`share.smb.*`（5）、`share.iscsi.*`（12）、`share.nvmeof.*`（11）；`webui/src/routes/sharing/+page.svelte` | ✅ | DSM 以 SMB/NFS/iSCSI 为主 |
| 共享访问矩阵 | 每共享的访问矩阵与 ACL | `share.access.matrix` / `share.access.set`；`engine/atnas-engine/src/router/share_access.rs` | ✅ | 群晖的共享权限面板 |
| 文件门户 | 浏览、上传、编辑、重命名、复制、移动、批量管理 | `GET /api/files/browse`、`POST /api/files/{mkdir,copy,rename,chmod,chown}`；`webui/src/lib/components/files/FilesView.svelte` | ✅ | 群晖 File Station |
| 回收站 | 删除进 `.atnas-trash`，可列出、单条恢复、按 id 永久删除、清空 | `GET /api/files/trash`、`POST /api/files/trash/{restore,purge,empty}`；`engine/atnas-engine/src/file_trash.rs`；`FilesView.svelte` | ✅ | 群晖的回收站 |
| 压缩 / 解压 | ZIP 创建与解压；解压前整体校验（zip-slip / 符号链接 / 绝对路径 / 重复名 / 炸弹上限） | `POST /api/files/archive`、`POST /api/files/archive/extract`；`engine/atnas-engine/src/file_archive.rs` | ✅ | 群晖支持 7z/rar；ATNAS 只做 ZIP |
| 批量重命名 | 预演 + 全或无提交，能识别交换与链式改名 | `POST /api/files/rename/batch`；`webui/src/lib/files-archive.ts`；`FilesView.svelte` | ✅ | 群晖的批量重命名 |
| 文件权限 | stat/chmod/chown + 递归预览；结构化模式输入、不跟随符号链接、chown 需 Admin 且非限定 | `GET /api/files/stat`、`POST /api/files/{chmod,chown}`；`engine/atnas-engine/src/file_permissions.rs` | ✅ | 群晖 File Station 的权限面板 |
| 访客共享 / 公开链接 | 带密码、过期时间、下载次数限制的访客链接 | `guestshare.create/get/list/remove/revoke`；`/share/[token]`；`GET /api/public/share/{token}` | ✅ | 群晖的"共享链接" |
| 用户文件门户 | 非管理员用户的只读/读写文件入口 | `GET /api/user/files/{browse,roots}`；`webui/src/routes/portal/+page.svelte` | ✅ | fnOS 的普通用户视图 |

---

## 三、数据保护与运维

| 能力 | ATNAS 现状 | 证据（RPC / 路由 / 文件） | 判定 | 对手形态 |
|---|---|---|---|---|
| 备份 | 加密、去重、增量的 restic 兼容仓库（`rustic_core`）；本地 / S3 / SFTP / REST / B2；按配置调度与保留；运行历史 | `backup.*`（19 方法）；`webui/src/routes/backups/+page.svelte` | ✅ | 群晖 Hyper Backup |
| 备份校验 | 仓库校验（`check`）与结果状态 | `backup.verify.status`、`engine/atnas-engine/src/router/backup_verify.rs` | ✅ | 群晖的备份完整性检查 |
| 备份恢复 | 整快照恢复到新机器 + 选择性恢复 | `backup.restore.*`；`engine/atnas-engine/src/router/backup_restore.rs`；`BackupsView` | ✅ | 群晖的整机/选择性还原 |
| 告警规则 | 规则 + 活跃告警 + 确认 | `alert.rules.*`、`alert.acknowledge`、`system.alerts`；`webui/src/routes/alerts/+page.svelte` | ✅ | 群晖的通知中心 |
| 通知渠道 | SMTP / Telegram / Webhook / ntfy / Signal；频道测试并内联显示真实错误 | `notifications.config.get/update`、`notifications.test` / `.test_saved`；`webui/src/routes/settings/+page.svelte` | ✅ | 三家都支持邮件/webhook |
| 通知投递历史 | 环形缓冲 **500** 条，**含失败与 skipped**；收件人打码、错误文本按值脱敏、重试次数（webhook 3 次） | `system.notifications.history`；`engine/atnas-engine/src/router/notify_history.rs`；settings 的 `notifications.history` 区块 | ✅ | 群晖没有等价的逐条投递台账 |
| "需要注意"面板 | 仪表盘固定面板聚合 **7 个来源**：备份校验、巡检、磁盘、容量、证书、更新、告警；读不到的来源**明说没读** | `webui/src/lib/attention.ts`、`webui/src/lib/components/dashboard/attention-panel.svelte`；来源 RPC 见 `attention.ts` 的 `ATTENTION_SOURCE_ORDER` | ✅ | fnOS/ZimaOS 的"健康度"卡片 |
| 全局任务中心 | 顶栏聚合运行中/最近完成：运维、备份、恢复、下载、**应用部署**（`jobs.list`，kind 前缀 `apps.`，脏数据源单独隔离）；单个数据源失败不影响其他 | `webui/src/lib/task-center.ts`（5 个来源）、`webui/src/lib/components/TaskCenter.svelte` | ✅ | DSM 的"后台任务" |
| 定时任务 | 语法子集（every Nm/Nh/Nd、daily、weekly）+ **封闭动作集 4 种**（scrub / backup_profile / snapshot / snapshot_policy）；错过的排期不重放 | `scheduler.*`（6 方法）；`engine/atnas-engine/src/router/scheduler.rs` 的 `Action` 枚举 | ✅ | 群晖可跑任意脚本，见 §七 |
| 系统更新 | NixOS 原子更新、检查、应用、回滚到任一 generation | `system.update.*`、`system.generations.*`；`webui/src/routes/update/+page.svelte` | ✅ | DSM 的更新与回滚 |
| 固件更新 | 设备固件清单、约束、更新 | `firmware.available/check/constraints/devices/update`；`webui/src/routes/update/+page.svelte` | ✅ | 群晖的硬盘固件更新 |
| 日志与审计 | 系统日志 + 变更级审计（谁改了什么，键排序、递归脱敏、200 字节上限） | `system.logs`、`audit.list` / `audit.mine`；`webui/src/routes/logs/+page.svelte` | ✅ | 群晖的日志中心 |
| Web 终端 | 内置 shell（WebSocket），带命令速查 | `GET /ws/terminal`、`GET /api/terminal/shells`；`webui/src/routes/terminal/+page.svelte` | ✅ | DSM 的 SSH/终端 |

---

## 四、虚拟化、容器与硬件

| 能力 | ATNAS 现状 | 证据（RPC / 路由 / 文件） | 判定 | 对手形态 |
|---|---|---|---|---|
| 虚拟机 | QEMU/KVM：VNC 控制台、串口、磁盘快照、USB 直通、桥接、inline 磁盘导入（qcow2/raw/img/vdi/vmdk） | `vm.*`（16 方法）、`GET /ws/vm/{id}/vnc`、`GET /ws/vm/{id}/serial`；`webui/src/routes/vms/+page.svelte` | ✅ | DSM VMM；Proxmox VE 是主要对标 |
| 容器 / Compose | Docker 容器与 Compose 栈；私有仓库、HTTPS ingress、托管网络、启动顺序、可迁移数据、实时用量 | `apps.*`（50 方法）；`webui/src/routes/apps/+page.svelte` | ✅ | ZimaOS 的容器体验 |
| 应用模板库 | **14 个**官方模板（P0 6 + P1 8），一键创建；参数/端口/路径校验，坏模板照常列出并附 `problems` | `apps.template.list/get/install/update`；`templates/<slug>/`；`engine/atnas-engine/src/app_templates.rs`；[APP-STORE.md](APP-STORE.md) | ✅ | fnOS 的应用中心、ZimaOS 的应用商店 |
| 硬件直通 | IOMMU 分组视图、USB 清单、跨重启保持的 vfio-pci 开关、SR-IOV 虚拟功能（每 VF 的 VLAN/MAC/trust/spoof-check） | `system.hardware.iommu`、`system.passthrough.get/update`；`webui/src/routes/hardware/+page.svelte` | 🟡 端点与界面就位，**物理硬件未验证** | Proxmox VE 的 PCI 直通 |
| 硬件监控 | `system.sensors` 直读 `/sys/class/hwmon`（温度/风扇/电压）；无传感器时不显示空卡片 | `system.sensors`；`webui/src/lib/components/SensorsCard.svelte`；`/hardware` | ✅ | 群晖的硬件信息 |
| 网络 | 网卡、静态地址、链路聚合、VLAN、DNS、DHCP 中继；confirm-or-rollback（未确认自动回滚） | `system.network.get/update/nm_preview/nm_apply/confirm/pending`；`webui/src/routes/settings/+page.svelte` | ✅ | 群晖的网络面板 |
| 远程访问 | 内置 Tailscale（连接/断开/接受路由）+ 反向代理（Caddy ingress）+ TLS（ACME）；**没有 WireGuard 的界面**，引擎也不管理 `wg*` 接口 | `system.tailscale.*`、`apps.ingress.*`、`system.tls.*` / `system.acme.*`；`/vpn`、`/ingress`、`/tls` | ✅ | 无 QuickConnect 式中继，见 §七 |
| 防火墙 | 引擎托管 nftables，默认拒绝；自定义规则 + 服务级来源/网卡限定 | `system.firewall.status/custom.*/restrict`；`webui/src/routes/firewall/+page.svelte` | ✅ | 群晖的防火墙 |
| UPS | NUT 集成：状态、配置、断电优雅关机 | `system.nut.status/config.get/config.update/apply_status`；`webui/src/routes/ups/+page.svelte` | ✅ | 群晖的 UPS 支持 |
| 访问控制 | Admin/Operator/ReadOnly/User 角色、作用域 API token、OIDC、WebAuthn | `auth.*`（18 方法）；`webui/src/routes/users/+page.svelte`、`webui/src/lib/permissions.ts` | ✅ | 群晖的账户与权限 |
| 目录服务 | AD 加入 / 退出 + 自建域控（DC） | `domain.join/leave/status/user.list/group.list`、`dc.*`（16 方法）；`webui/src/lib/directory/DcPanel.svelte` | ✅ | 群晖的域/LDAP |

---

## 五、界面与体验

| 能力 | ATNAS 现状 | 证据（RPC / 路由 / 文件） | 判定 | 对手形态 |
|---|---|---|---|---|
| 桌面壳与窗口化 | `/desktop` 是默认入口；**10 个应用可开窗**（storage/filesystems、files、apps、backups、photos、downloads、vms，以及 dashboard、alerts、logs）；`/files` 支持多实例（每个窗口自带 `initial.path`） | `webui/src/lib/appRegistry.ts`；`webui/src/lib/components/desktop/`；[DESKTOP.md](DESKTOP.md) | ✅ | ZimaOS 的桌面化 |
| 手机模型 | 一套断点契约（phone <640 / tablet 640–1024 / desktop >1024）；手机是**全屏应用模型**：压栈、返回、底部拇指栏、应用切换抽屉 | `webui/src/lib/desktop-layout.svelte.ts`；`smoke-desktop.mjs` A21 | ✅ | — |
| 平板分屏 | 平铺投影（1 满屏 / 2 个 50/50 / 3 个两列+通栏 / 4 个 2×2），不持久化平板矩形 | `webui/src/lib/desktop-layout.svelte.ts` 的 `tiledSlots`；`smoke-desktop.mjs` A22 | ✅ | — |
| PWA | manifest + PNG 图标（含 maskable）+ Service Worker + 离线页 + 安装/更新提示；`/api/**` 永不进缓存，HTML 文档永不预缓存 | `webui/static/manifest.webmanifest`、`webui/static/offline.html`、`webui/src/service-worker.ts`、`webui/src/lib/pwa/` | ✅ | 三家都靠原生 App |
| 中英双语 | 主棘轮覆盖的出货界面（`src/routes/**` + `src/lib/**`，含 `ui/` 原语与 `.ts` 里的 toast/confirm 实参）已全部走 `i18n.t()`，上限 **0**；壳层 `+layout.svelte` 仍有存量（`title` 8、toast/confirm 9、模板字面量 15 为审计棘轮上限） | `webui/src/lib/i18n/catalogs.test.ts`、`webui/src/lib/i18n/audit.test.ts`；[I18N.md](I18N.md) | 🟡 主面已翻译，壳层有存量 | 群晖/飞牛的多语言支持 |
| 统一搜索 | `search.universal`：文件 + 应用 + 模板分组返回，带边界与截断说明；命令面板内联 | `search.universal`；`webui/src/lib/universal-search.ts`、`CommandPalette.svelte` | ✅ | 群晖 Universal Search |
| 内容搜索 | 文件内文本匹配，带行号与摘录；有界（单文件 ≤512 KiB、总读取 256 MiB、每命中摘录 200 字符）；**不做 OCR、无持久索引** | `engine/atnas-engine/src/file_search.rs` 的 `SearchLimits::content`；`FilesView` 的搜索入口 | ✅ | 群晖 Universal Search 的全文索引 |
| 照片 | 时间线（EXIF 优先、回退文件时间并**标注来源**）、灯箱、服务端缩略图（JPEG/PNG/GIF/WebP，128/256/512，磁盘 LRU 1 GiB，像素炸弹在分配前拒绝）、**视频可播放且封面帧由 ffmpeg 真实抽帧** | `photos.*`（8 方法）、`GET /api/files/thumbnail`、`GET /api/files/photo-info`；`PhotosView.svelte`、`PhotoWall.svelte`、`PhotoLightbox.svelte` | ✅ | 群晖 Photo Station、fnOS 相册 |
| 相册与收藏 | 相册（创建/改名/删除/加项/移除）+ 收藏过滤；按路径索引，重命名会让照片掉出相册，UI 会显示"本次扫描未找到 N 张" | `photos.albums.*`（6）、`photos.favorites.list/set`；`webui/src/lib/photo-albums.ts`；`PhotosView.svelte` | ✅ | 群晖相册 / fnOS 收藏 |
| 下载管理器 | HTTP/HTTPS 下载：并发 2、队列 100、单文件 10 GiB、单次 2 h、5 次重定向；进度/取消；失败可重试（客户端重发同一请求） | `downloads.start/list/cancel/remove`；`engine/atnas-engine/src/router/downloads.rs`；`webui/src/lib/components/downloads/DownloadsView.svelte` | ✅ | 群晖 Download Station 以 BT 为核心 |

---

## 六、明确缺失（不写成已完成）

| 能力 | 对手形态 | ATNAS 现状 | 判定 |
|---|---|---|---|
| 视频转码 | Photo Station / 相册的实时转码 | 只有原图直出 + 视频封面帧抽帧，**无转码** | ❌ |
| 手机照片自动备份 | DS Photo / fnOS App 后台备份 | **前台** PWA 备份可用：`POST/GET/PUT/DELETE /api/files/upload/session*`（分块 + 断网/刷新续传，复用 `/api/files/upload` 的落盘与作用域）+ `photos.backup.*`（设备、上次成功时间、SHA-256 去重索引，每用户隔离）；界面载体是 `/photos` 的「备份这台手机」面板（`webui/src/lib/components/photos/PhotoBackupPanel.svelte`）。**没有**后台上传、**没有**原生 App、**不会**自动监听相册——所以要用户在前台选一次。契约见 [PHOTO-BACKUP.md](PHOTO-BACKUP.md) | 🟡 只有前台；缺口是后台传输与自动触发 |
| BT/PT 下载 | Download Station / 飞牛下载 | 只有 HTTP/HTTPS，**无 BT 引擎、无 RSS** | ❌ |
| 同步客户端（Drive 类） | Synology Drive / fnOS 同步 | 无客户端、无冲突解决 | ❌ |
| 监控 / NVR | Surveillance Station | 无 | ❌ |
| 企业备份（AB4B） | Active Backup for Business | 无 | ❌ |
| 不可变备份目标 / 对象锁 | PBS、borg、S3 Object Lock | 只有 restic 兼容仓库；**目标侧**的不可变保护（对象锁、追加写目标）没有。ATNAS 只能保证自己的保留策略不删（见下一行）——持有目标凭据的人仍然能删仓库 | ❌ |
| 备份仓库写保护（应用层） | 群晖的备份锁 / 保留锁定 | 每个 profile 可设 `immutable_until`：有效期内**引擎不执行 prune**（这是本仓库唯一会删快照的路径）、**不允许删除 profile**；只能延长、不能缩短，更新时省略该字段不会悄悄解除保护。备份本身照常进行（新增是加法）。`/backups` 的 profile 编辑器有「写保护（天）」输入与当前到期时间，提示语明说这是应用层保护。**不是目标侧对象锁** | 🟢 引擎与界面均已具备 |
| 快照写保护（WORM） | Synology WriteOnce / 不可变快照 | 引擎与界面都已具备：`snapshot.lock.list/set/release` + `/var/lib/atnas/snapshot-locks.json`；`/subvolumes` 的快照表显示锁定徽标与到期时间，删除按钮在锁有效期内禁用，并可「锁定 / 延长 / 释放」；`/snapshots`（保留策略页）逐行显示「已锁定至 …」，保留预览对被锁快照给出 `locked` 原因而不是笼统的「保留」。锁定后引擎侧 `snapshot.delete` 拒绝删除（指名到期时间与原因），`snapshot_policy.preview/apply` 把锁定快照从删除候选中移出，锁定只能延长不能缩短，未到期不能释放 | ✅ |
| 邮件 / 日历 / 笔记 / 联系人 | MailPlus / Calendar / Note Station | 无，且与 NAS 核心目标偏离 | ❌（不做） |
| OCR | Universal Search 的图片内文字 | 内容搜索只读文本字节，不认图 | ❌ |
| 原生移动 App | 群晖/飞牛的手机 App | 只有 PWA；无后台任务、无系统级集成 | ❌ |
| 应用商店完整形态 | fnOS / ZimaOS 的应用中心 | 14 个官方模板；**分类分组、双语检索、「模板版本 → 可升级」提示、部署动态（`jobs.list`，含失败原因与并发保护）、卸载 `keep_data` 两个答案** 都已具备。仍缺：远程商店/模板审核与官方认证、模板版本历史 | 🟡 |

---

## 七、刻意的取舍（决定不做，不是没做完）

这四条是**产品决定**，不是待办；改动它们需要先改结论，而不是补代码。

1. **定时任务不执行任意脚本。** 只提供封闭动作集（`scrub` / `backup_profile` / `snapshot` / `snapshot_policy`）。
   理由：能跑任意命令的定时任务等于给 Web UI 一个 root RCE 端点；需要跑脚本的用户有终端页。
   证据：`engine/atnas-engine/src/router/scheduler.rs` 的 `Action` 枚举只解析这四个 id，且**没有** `command` / `shell` / `exec` 变体。
2. **下载器不访问环回/私网/链路本地地址**（无开关）。
   理由：引擎以 root 运行，`file://` 与内网地址是现成的提权/横向通道。
   证据：`engine/atnas-engine/src/router/downloads.rs` 的 SSRF 策略（解析后地址必须全局可路由、限制重定向链），`atnas/scripts/acceptance-features.mjs` 断言 `file://` 与环回 URL 被拒。
3. **不提供 QuickConnect 式中继服务。**
   理由：那需要一个由我们运营的中继与信任模型；ATNAS 用 WireGuard/Tailscale + 反向代理 + TLS 解决远程访问。
   证据：`system.tailscale.*`、`apps.ingress.*`、`system.tls.*`；仓库内无中继服务端。
4. **无遥测。** 默认关闭，且**没有编入任何收集端点**：`telemetry.rs` 只在编译期提供 `ATNAS_TELEMETRY_URL` 时才会发；没有它，`send_report` 拒绝运行。
   证据：`engine/atnas-engine/src/telemetry.rs`；[RISK-REGISTER.md](RISK-REGISTER.md) A2 与 [HISTORY.md](HISTORY.md) A 节。

---

## 八、这张表怎么维护

- 判定必须是**可复核的证据**：端点名 + 页面路径 / 文件。写完一行就该能点开看；证据列里没有可点开的东西，就不许写 ✅。
- `🟡` 的行必须写出缺口在哪（哪个入口、哪类载荷、哪一层没验证），不许只写"部分支持"。
- 新增功能时同步更新本表；否则它会在两个发布周期内变成谎言。
- 本表只描述**现在**：历史沿革见 `atnas/HISTORY.md`。
