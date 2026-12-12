# 手机照片备份（前台 PWA）— 冻结契约 v1

> **状态：FROZEN v1。** 这份文件是 §4–§8 的**契约**，不是设计草稿：端点、请求/响应形状、错误码、
> 状态机、去重语义、按用户隔离任何一条改动都必须**升版本号并同时改实现与测试**。§9 是诚实的
> 未实现清单，改它需要先改结论（另写一版），而不是补代码。
>
> 基线：`atnas/a1-photo-backup`，基于 `origin/main` `40440731`。
> 判定口径沿用 [`FEATURE-PARITY.md`](FEATURE-PARITY.md)：**有端点、有界面、有测试**才算 ✅；
> 只有界面或只有实现都算 🟡。

---

## 0. 一句话

手机浏览器**前台**打开 `/photos` → 「备份本机照片」→ 选相册/目录 → SHA-256 去重 → 分块上传（可暂停、
可断网后续传、刷新页面后续传）→ 服务端按用户记录设备、状态与上次成功时间。
**不做后台备份、不做原生 App、不做自动监听相册**（§9）。

## 1. 为什么是这条通路（先调查，再设计）

| 已有能力 | 证据 | 本次怎么用 |
|---|---|---|
| 整文件上传 `POST /api/files/upload?path=…[&overwrite=true]` | `engine/atnas-engine/src/main.rs::files_upload_handler`；临时文件 `.atnas-upload-<uuid>` + `publish_upload()`（硬链接/rename 原子落盘） | **不重写**。分块上传的落盘一律走同一个 `publish_upload()` 与同一个 `file_boundary::pin_directory()` |
| 路径安全与作用域 | `main.rs::safe_path_for_request` → `safe_path_for_session`（owner-scoped 会话直接 403，filesystem-scoped 限定在自己文件系统） | 新端点逐字节复用，不自建第二套路径校验 |
| 分区（块子卷）保护 | `main.rs::is_inside_block_subvolume` | 同样复用 |
| 照片索引与时间线 | `GET /api/files/photo-info` / `photo-info/batch`（`photo_meta.rs`，EXIF 优先、回退 mtime 并**标注来源**）；`photos.*` 8 个方法（`photo_albums.rs`） | 备份完成后照片**自动**出现在现有时间线里——不新增索引通路 |
| 按用户隔离的既有范式 | `photo_albums.rs`：`/var/lib/atnas/photo-albums.json` 信封按 `session.username` 分库，`STORE_LOCK` 串行化读改写，temp+rename+0600 | 新的备份状态库照抄这个范式（`photo_backup.rs`） |
| 授权门禁 | `auth::validate_bearer(…, EndpointAccess::Mutation, "files.upload")`；`router/mod.rs::is_read_only` / `is_universally_allowed`；`registry/methods.rs` 的 `Method { name, role, … }` | 新 RPC 全部走这两个既有门禁，并登记进 registry（§8.3） |
| 已有测试 | `main.rs::upload_tests`（`publish_upload` 4 例）、`photo_albums.rs` 内联 30+ 例、`router/authorization_guard_tests.rs`（registry 与 dispatch 一致性） | 新逻辑沿用同样的写法：纯函数 + 可注入路径 |

**结论**：上传字节的通路只有一条（`/api/files/upload` 家族），本次是它的**可续传扩展**，不是第二个上传
子系统。照片进时间线不需要新索引。

## 2. 设备身份（device identity）

* `device_id`：**浏览器自己生成的随机标识**，不是设备指纹。格式 `dev_` + 32 位小写十六进制
  （`crypto.getRandomValues`），首次打开备份面板时生成，存于 IndexedDB（`atnas-photo-backup` /
  store `device`）。
* 语义边界：**一个浏览器配置一份**。清站点数据 → 生成新 id（旧记录留在服务端，见 §4 上限）；
  同一台手机的另一个浏览器是另一台「设备」。这是刻意的：不做指纹识别，也不假装能识别。
* `device_name`：用户可改的标签，默认「我的手机」（`photoBackup.device.defaultName`），≤64 字符，
  服务端拒绝控制字符。
* 服务端每用户最多 **10** 台设备（`MAX_DEVICES`）；超出时拒绝注册新设备并提示先移除（不静默丢旧记录）。
* `device_id` 只在**该用户自己的**记录里出现；它不参与任何跨用户查询。

## 3. 备份状态与「上次成功」记录

服务端在一个按用户名分库的 JSON 信封里保存（`photo_backup.rs`）：

```
{"version":1,"users":{
  "<username>":{"devices":{ "<device_id>":{
      "device_id":"dev_…","name":"我的手机",
      "created_at":<epoch>,"last_seen_at":<epoch>,
      "last_success_at":<epoch|null>,
      "last_run":<Run|null>}},
   "hashes":{"<sha256>":{"path":"photos/2024/IMG_0001.HEIC","size":4822112,"recorded_at":<epoch>}}}}}
```

`Run` 形状（也是 `photos.backup.record` 的入参）：

```json
{"status":"completed|partial|failed|cancelled",
 "started_at":1765000000,"finished_at":1765000300,
 "uploaded":128,"skipped":3,"duplicates":40,"failed":0,"bytes_uploaded":734003200}
```

**`last_success_at` 的唯一定义**：最近一次 `status = "completed"` 的 run 的 `finished_at`。
`completed` 必须同时满足：`failed = 0` 且 `uploaded + skipped + duplicates ≥ 1`。`partial`（有失败项）、
`cancelled`（用户停）、`failed`（致命错误）**都不更新** `last_success_at`——这是「上次完整备份」，
不是「上次点过备份按钮」。`last_seen_at` 每次 `device.register` / `record` 都更新，与成功无关。

**边界**：`hashes` 是**本功能内上传过的声明**，不是磁盘探针。文件在功能外被删掉，索引不会自己消失；
界面因此把索引里的路径显示出来（用户能点开核对），并在 §9 明说这一限制。

## 4. RPC 端点（在既有 `photos.*` 域里，按 §8 授权）

四个方法都**只从 `Session.username` 取所有者**，任何参数都不能指定别的账号（同 `photo_albums`）。

### 4.1 `photos.backup.status`（GET `/api/v1/photos/backup/status`，`MethodRole::Any`）

```json
// params
{"device_id":"dev_0123456789abcdef0123456789abcdef"}   // 可选；省略则只回列表
// result
{"device_id":"dev_…|null",
 "devices":[{"device_id":"dev_…","name":"我的手机","created_at":1765000000,
             "last_seen_at":1765000300,"last_success_at":1765000300,
             "last_run":{"status":"completed","started_at":…,"finished_at":…,
                         "uploaded":128,"skipped":3,"duplicates":40,"failed":0,
                         "bytes_uploaded":734003200}}],
 "limits":{"max_devices":10,"max_hashes":20000,"max_hashes_per_call":200,
           "max_files_per_record":200}}
```

未注册过的用户返回 `{"device_id":null,"devices":[],"limits":{…}}`（**读不创建文件**，同 `photo_albums::read_library`）。

### 4.2 `photos.backup.duplicates`（POST `/api/v1/photos/backup/duplicates`，`MethodRole::Any`）

```json
// params — 每次 ≤200 个，64 位小写十六进制
{"sha256":["<64 hex>", "…"]}
// result
{"known":[{"sha256":"<64 hex>","path":"photos/2024/IMG_0001.HEIC","size":4822112}],
 "unknown":["<64 hex>"]}
```

读操作，但请求体带哈希列表，所以动词是 POST 且**不产生任何写入**。形状错误（非 64 位十六进制 / 超过
200 个）→ `InvalidParams`。**`known` 只覆盖调用者自己的索引**（§7）。

### 4.3 `photos.backup.device.register`（POST `/api/v1/photos/backup/device/register`，`MethodRole::Operator`）

```json
// params
{"device_id":"dev_…","name":"我的手机（可选，≤64 字符）"}
// result = photos.backup.status 的形状（含该 device_id）
```

幂等：同 id 再调只更新 `name`/`last_seen_at`。超过 10 台设备 → `InvalidParams` 并说明「先移除旧设备」。
声明为 Operator 而不是 Any：能产生备份记录的前提是能上传文件，而文件上传是 `EndpointAccess::Mutation`
（Operator+）。ReadOnly 账号一个字节也传不上去，给它一条备份记录只会是假记录。

### 4.4 `photos.backup.record`（POST `/api/v1/photos/backup/record`，`MethodRole::Operator`）

```json
// params — files ≤200 条/次；每条 path 是 /fs 相对路径（同 photo_albums::validate_item_path）
{"device_id":"dev_…",
 "files":[{"sha256":"<64 hex>","path":"photos/2024/IMG_0001.HEIC","size":4822112}],
 "run":{"status":"completed","started_at":…,"finished_at":…,
        "uploaded":128,"skipped":3,"duplicates":40,"failed":0,"bytes_uploaded":734003200}}
// result
{"status":<同上 status 形状>,
 "stored":128,            // 本次新写入索引的哈希数
 "full":false}            // 索引满（≥20000）时为 true，之后的新哈希只记账不落索引
```

`files` 只写**本次真的上传成功**的项（去重跳过的项不写，索引里已有）。`run` 每次调用都覆盖
`last_run`，并按 §3 的规则更新 `last_success_at`。设备不存在 → `InvalidParams`
（先 `device.register`，服务端不静默造设备）。

## 5. 客户端队列 / 会话状态机（`webui/src/lib/photo-backup.ts`）

**单文件状态**（`PhotoBackupItem.state`）：

```
queued ──hash──▶ hashing ──▶ duplicate                       (终态：跳过了字节)
                    └──────▶ uploading ⇄ paused ──resume──▶ uploading
                                   └──────▶ committing ──▶ done            (终态)
                                   └──────▶ failed ──retry──▶ uploading    (failed 终态，直到用户重试)
```

* `queued`：等在队列里，**没有**服务端会话。
* `hashing`：正在算 SHA-256（增量，不整文件进内存）。
* `duplicate`：`photos.backup.duplicates` 说这个哈希已在索引里 → **一个字节都不发**，终态。
* `uploading`：有 `session_id` 与 `offset`，字节在流。
* `paused`：用户暂停**或**策略暂停（§9 的网络/电源）；`session_id`/`offset` 保留，恢复从 `offset` 续。
* `committing`：字节已发完，等服务端 `commit` 落盘。
* `done` / `failed`：终态；`failed` 带 `reason`（`http` / `network` / `policy` / `engine` + 文本）。

**运行（run）状态**：`idle → running ⇄ paused → finishing → completed | partial | cancelled | failed`。
暂停是**等当前 4 MiB 块写完**再停（不在块中间切断，否则服务端 offset 与客户端认知会错位；客户端仍以
服务端返回的 `offset` 为准）。

**跨刷新持久化**：IndexedDB `atnas-photo-backup`（三个库，一个文档一个库）：
* store `device`：`{deviceId, deviceName}`；
* store `queue`：`{items, dir}`，每项 `{key, name, size, dir, state, sha256, sessionId, offset, attempts, reason, duplicatePath}`；
* store `settings`：`{wifiOnly, chargingOnly, autoResume}`。

**持久化的是任务状态，不是文件字节**（浏览器没有持久文件句柄：用户不重新选择，页面就读不了那个文件）。
所以刷新后：读回队列 → `uploading` 按「未确认」落成 `paused` → 用户**重新选择同一批文件**
（按 `key = name+size+lastModified` 归并，不会重置已有进度）→ 对每个 `paused` 项调
`GET /api/files/upload/session/{id}` 拿真实 `offset` → 从那里续。
`session_unknown`（引擎重启/超 24h）→ 该文件从 0 重来并记一条 `reason`。
队列本身丢了（浏览器禁了存储）也能用：降级成「只在本页有效」，界面直说。

## 6. 分块 + 续传协议（引擎 HTTP，`/api/files/upload/session*`）

全部 **cookie 会话**认证，`validate_bearer(…, EndpointAccess::Mutation, "<method>")`（Operator/Admin），
路径校验与「已在别处有相同文件」的判定与 `POST /api/files/upload` **完全一致**。请求体上限 8 MiB
（`DefaultBodyLimit`），超了是 413；文件总大小上限 10 GiB（与整文件上传同一上限）。

| # | 方法 + 路径 | 作用 |
|---|---|---|
| 1 | `POST /api/files/upload/session` | 开一个会话（声明目标目录、文件名、字节数） |
| 2 | `GET /api/files/upload/session/{id}` | 查会话的已收字节数（续传的**唯一**依据） |
| 3 | `PUT /api/files/upload/session/{id}?offset=N` | 从 `N` 追加一段字节 |
| 4 | `POST /api/files/upload/session/{id}/commit` | 原子发布（同 `POST /api/files/upload` 的落盘路径） |
| 5 | `DELETE /api/files/upload/session/{id}` | 取消并删临时文件（幂等，不泄露存在性） |

### 6.1 `POST /api/files/upload/session`

```json
// request
{"path":"photos/2024","name":"IMG_0001.HEIC","size":4822112,"overwrite":false}
// 200
{"session_id":"8f1c…-uuid-v4","path":"photos/2024","name":"IMG_0001.HEIC",
 "size":4822112,"offset":0,"chunk_size":4194304,"expires_at":1765086400}
```

错误：`400 invalid_path` / `400 invalid_name` / `400 invalid_size`（`size=0` 或 > 10 GiB）/
`403 Permission denied`（作用域或角色）/ `409 destination_exists`（`{"code":"destination_exists",
"error":"Destination already exists","overwrite_allowed":true}`——与整文件上传同一句文案与同一字段）。

### 6.2 `GET /api/files/upload/session/{id}`

```json
// 200
{"session_id":"…","path":"photos/2024","name":"IMG_0001.HEIC","size":4822112,
 "offset":4194304,"chunk_size":4194304,"expires_at":1765086400,"state":"open"}
// 404 —— 也用于「别人的会话 id」
{"code":"session_unknown","error":"Unknown upload session"}
```

### 6.3 `PUT /api/files/upload/session/{id}?offset=N`

请求体 = 原始字节（`Content-Type: application/octet-stream`），长度 ≤ 8 MiB。

```json
// 200
{"offset":8388608,"size":4822112}
// 409 —— offset 与服务端不一致，客户端必须用返回的 offset 续传
{"code":"offset_mismatch","error":"Offset mismatch","offset":4194304,"size":4822112}
// 409 —— 同一会话已有一个 PUT 在飞
{"code":"session_busy","error":"Upload session is busy"}
// 400 —— N + len > size
{"code":"size_overflow","error":"Chunk exceeds the declared size","offset":4194304,"size":4822112}
// 404 / 413
{"code":"session_unknown","error":"Unknown upload session"}
```

服务端**接收即写、按实际写入更新 offset**：网络在块中途断掉时，已写入的字节仍然有效，客户端下次
`GET` 就从那里续。写入走 `file_boundary::pin_directory()` 的固定目录，临时文件 `.atnas-upload-<session_id>`。

### 6.4 `POST /api/files/upload/session/{id}/commit`

```json
// 200 —— 与 POST /api/files/upload 的响应同形
{"name":"IMG_0001.HEIC","path":"/fs/photos/2024/IMG_0001.HEIC","size":4822112}
// 409
{"code":"size_mismatch","error":"Upload is incomplete","offset":4000000,"size":4822112}
{"code":"destination_exists","error":"Destination already exists","overwrite_allowed":true}
{"code":"session_unknown","error":"Unknown upload session"}
```

### 6.5 `DELETE /api/files/upload/session/{id}`

```json
// 200（未知会话也是 200，不泄露存在性）
{"cancelled":true}
{"cancelled":false}
```

### 6.6 会话生命周期与边界

* TTL **24 h**（`expires_at`）。到期与超限的会话在下一次 `POST /session` 时被清理并删临时文件。
* **引擎重启 = 所有会话丢失**（内存表）→ 客户端拿到 `session_unknown`，该文件从 0 重来。
  这是刻意的：把会话表持久化会把「续传」变成「跨重启的分布式状态」，本版不做（§9）。
* 崩溃残留的 `.atnas-upload-*` 与整文件上传的行为一致（那条通路也只靠 `UploadTempGuard` 在
  请求结束时清理），本版不新增回收器。
* `chunk_size` 是**建议值**：客户端可以用更小的块，服务端只校验 `offset` 与总长。

## 7. SHA-256 去重语义

* 哈希由**客户端**算，增量式（`webui/src/lib/sha256.ts`，纯 TS，无依赖，不把整个视频读进内存）。
* 索引**按用户**：`sha256 → {path,size,recorded_at}`，只从 `Session.username` 取所有者。
  **永不跨用户比对**——两个账号存了同一张图，各自都必须能传上去（隐私高于省字节）。
* 判定 `duplicate` 的**唯一**条件是：`photos.backup.duplicates` 在**调用者自己的**索引里命中该哈希。
  命中 → 跳过，不发字节，队列里记 `duplicates += 1`。
* `photos.backup.record` **只**记录本次上传成功的哈希（不因跳过而写）。重复上传到另一个路径时，
  被跳过的项不会改写索引里的 path——索引保留**第一次**记录的位置（稳定、可预期）。
* **索引是声明，不是证明**：引擎不重新哈希客户端上报的摘要。**这是范围决定，不是能力缺口**——
  `atnas-engine` 的依赖里已经有 `sha2`（见 `engine/atnas-engine/Cargo.toml`），要加校验只是改代码；
  代价是每个文件在 commit 时要把最多 10 GiB 重新读一遍，v1 把这个成本换成「索引可能过期」这条
  明确写出来的限制。所以「索引里有」＝「本账号曾通过本功能上传过这个摘要」。
  文件在功能外被删/被改，索引不会自我修正；界面把记录的路径展示出来供核对（§9 明说）。
* 满 **20000** 条后 `record` 返回 `full: true`，新哈希只记账不落索引：**去重降级，上传绝不阻塞**。
  界面上明确显示「去重索引已满」。
* 空文件（`size = 0`）不入索引、也不参与去重（`invalid_size`）。

## 8. 按用户隔离与授权

### 8.1 数据面

四个 `photos.backup.*` 方法的所有读写都以 `session.username` 为 key（`photo_backup.rs` 的
`mutate_store(path, username, …)`），无任何「username 参数」。标准 `Role::User`（门户会话）调用 →
`MethodNotFound`/权限拒绝，与 `photos.albums.*` 完全一致。

### 8.2 上传端点

`POST/GET/PUT/DELETE /api/files/upload/session*` 复用 `safe_path_for_request`：owner-scoped 会话直接
403；filesystem-scoped 会话被限制在自己文件系统；块子卷拒绝；符号链接穿越由 `pin_directory` 拦。

### 8.3 门禁登记（必须同步的三处）

| 位置 | 改动 |
|---|---|
| `registry/methods.rs`（`"Photos"` 组） | 4 个 `Method { name, desc, role, params, result }` |
| `router/mod.rs::is_read_only` | 显式加入 `photos.backup.duplicates`（名字不含 `.list/.get/.status` 的纯读，理由写在注释里）；`photos.backup.status` 由 `.status` 后缀自动判定 |
| `router/mod.rs::dispatch`（`"photos"` 分支） | `photo_albums::try_route` 先试，未命中再 `photo_backup::try_route` |
| `registry::ROOT_EQUIVALENT_METHODS` | **不动**：新方法不 `require_root_equivalent`，`endpoint_access_for()` 因此报 `role_based` |
| `atnas/AUTHZ-MATRIX.md` | **不手改**（生成物）。重新生成的命令与预期增量见 §10.3 |

## 9. 明确未实现（不写成已完成）

| 项 | 状态 | 说明 |
|---|---|---|
| 后台上传 / 后台同步 | ❌ | 只在前台标签页里跑。页面切到后台，浏览器会节流/冻结定时器与网络；**没有** Service Worker `sync`/`periodicSync`，也**不**用 keep-alive。切走 = 停在当前块，回来再续 |
| 原生 App | ❌ | 没有 iOS/Android 客户端。手机入口是同一套 `/photos` PWA |
| 自动监听相册 | ❌ | 用系统文件选择器（`<input type="file" multiple accept="image/*,video/*">`）。浏览器侧没有「相册变更通知」，所有 picker 之外的自动发现都会是猜测 |
| 文件字节的持久化 | ❌ | 只持久化任务状态（§5）。刷新后要重新选择同一批文件才能继续——浏览器不给页面持久文件句柄，`File System Access` 的 `handle` 只有 Chromium 且需要用户手势。续传仍然从引擎的 `offset` 接着走，不重发已收字节 |
| 服务端重新哈希/校验 | ❌ | 客户端报什么就记什么，commit 时不重算（§7）。`sha2` 已在依赖里，缺的是「每次 commit 重读 10 GiB」这笔成本的决定，不是库 |
| 跨用户去重 | ❌ | 刻意不做（§7） |
| 会话跨引擎重启 | ❌ | 内存表；重启后该文件从 0 重来（§6.6） |
| 半块打断 | ❌ | 暂停只在块边界生效 |
| 删除/移动手机本地文件 | ❌ | 只读上传，绝不删源 |
| 后台「Wi-Fi 才传」的硬保证 | ❌ | 策略只决定**是否开下一块**；已经在飞的 4 MiB 不会中途掐断。且浏览器不暴露网络统计，流量可能仍计在蜂窝上 |
| 充电策略（Battery API） | 🟡 best-effort | 见 §9.1 |
| 网络类型（`navigator.connection`） | 🟡 best-effort | 见 §9.1 |

### 9.1 两个 best-effort 的策略，和它们没有 API 时的样子

**网络**（`navigator.connection`，Chromium 系有，Safari/Firefox 通常没有）：
* 有：读 `type`（`wifi`/`cellular`/`ethernet`/…）与 `effectiveType`；「仅 Wi-Fi」在不等于 `wifi` 时挂起队列，
  并显示**实际**识别到的类型（`photoBackup.network.detected`）。
* 没有：**不假装知道**。显示「此浏览器不报告网络类型；策略无法据此判断」，队列继续跑，
  由用户自己看流量。UI 里这句话在能力缺失时是常驻的，不是 tooltip。

**电源**（Battery API：`navigator.getBattery()`）：Chromium 系有，Safari/Firefox 没有。
* 有：`{level, charging}`；「仅充电时备份」在 `charging === false` 时挂起；电量 < 20%（`LOW_BATTERY`）且未充电
  时给一条提醒（不强制停，除非同时开了「仅充电」）。
* 没有：显示「此浏览器不提供电源状态；『仅充电』策略不可用」，**并且**该开关呈禁用态——
  而不是看起来开着却什么也不做。

## 10. 验收

### 10.1 前端

```
cd webui && npm ci --prefer-offline && npx vitest run
```

### 10.2 引擎（WSL）

```
wsl -e bash -lc "cd /mnt/e/atnas/wt-a1-photo && cargo test -p atnas-engine"
```

### 10.3 AUTHZ-MATRIX 重新生成（生成物，不手改）

```
curl -sk https://<nas>/api/openapi.json -o /tmp/atnas-openapi.json
node atnas/scripts/gen-authz-matrix.mjs /tmp/atnas-openapi.json atnas/AUTHZ-MATRIX.md
```

预期增量（相对 `40440731` 的 `402` 个方法）：**+4 → 406**，全部落在 domain `photos`（8 → **12**）：

| method | 预期 role | 预期 access | 预期 verb |
|---|---|---|---|
| `photos.backup.status` | `any` | `role_based` | GET |
| `photos.backup.duplicates` | `any` | `role_based` | POST |
| `photos.backup.device.register` | `operator` | `role_based` | POST |
| `photos.backup.record` | `operator` | `role_based` | POST |

`x-atnas-access` 不出现 `root_equivalent`，因为这几个 arm 不调 `require_root_equivalent`——
`router/authorization_guard_tests.rs::the_declared_root_equivalent_list_matches_the_dispatch_sites`
会把这句断言成事实。**若重新生成后不是这 4 行，先修实现，不要改这张表。**

**离线实测（本次已在源码树内验证，不需要 NAS）**：引擎有 `--dump-docs <dir>`，它把
`registry::render_openapi()` 写成 `openapi.json`；用上面这条生成命令跑那份文档，得到
`406 methods, roles: operator=97 admin=148 any=161`、`root_equivalent=65 / role_based=335 /
conditionally_root_equivalent=6`，`photos` 域名 **12** 行（`any 10, operator 2`），
四条新方法与上表逐字一致。

**本次没有改写 `atnas/AUTHZ-MATRIX.md`**，原因不是遗漏：仓库里这份生成物比
`atnas/scripts/gen-authz-matrix.mjs` 新（它含「The session-scoping axis, published」表格与
`docs/upstream/` 路径，而脚本当前输出是「The session-scoping gap, measured」与 `docs/`）。
用现在的脚本整份重排会**丢掉**那份表格，所以增量记在这里、命令留给上线后的重新生成。
顺手修脚本或修文档是另一件事，不塞进这轮。

## 11. 变更流程

改 §4–§8 的任何一条 = 改契约：升 `v1 → v2`，同一提交里改实现、改测试、改 §10.3 的预期增量。
§9 增删同样要改这一版，因为「没做什么」和「做了什么」是同一句话的两半。
