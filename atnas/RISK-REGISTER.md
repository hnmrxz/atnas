# ATNAS 风险登记册（第一轮）

基线：`897e3a78` · 评审日期：2026-12-10 · 由技术评审组三方独立分析后经协调者复核
最近一次复核：**2026-12-11**（R8 重写；门禁数字改为指向 `PROJECT.md` §6 的唯一来源）

**复核口径**：本册区分三类证据 ——
- **已复核**：协调者亲自读取源码确认（附行号）
- **专家报告**：成员提交，协调者未逐条复跑
- **未验证**：任何依赖 Rust 编译/测试或硬件的结果，本机无法执行

> ⚠️ **执行边界**：Rust 全量测试已在 WSL2 Ubuntu 24.04 实跑。**当前数字以 [`PROJECT.md`](PROJECT.md) §6 为准（2026-12-11：2141 passed / 0 failed，10 个 target）**，本册下文出现的 1518 / 1530 / 1532 / 1536 是**当时那一轮**的记录值，不是今天的基线。
> **硬件行为（bcachefs 真盘、SATA 热插拔、IOMMU、vfio、SR-IOV）仍零验证** —— WSL 内核无 bcachefs，且无真实 PCIe/SATA，只能上物理靶机（issue #8，无证据已恢复为未完成）。
> **本仓库的 push 触发是有条件的**：直推 `main` 不产生运行，但**合并 PR 产生的 push 会运行** —— `11b93a09`、`521f0c0d`、`b0e06e85` 在 `main` 上都有 `CI` / `Security` 运行记录（2026-12-11 04:00Z 之前累计 0 条）。因此"CI 绿"在本仓库**曾经**不是可用证据，但自 PR #23 起已可核对；仍然别把上游 `897e3a78` 的 18 个 check 当成本仓库的状态。台账见 [`CI-STATUS.md`](CI-STATUS.md)。
> 因此本册中标注"待执行"的验证项，**一条都不算通过**；"已复核"仅表示协调者读了源码，不表示有运行时证据。

---

## A. 阻断级风险

> **状态更新（2026-12-10，第 3 轮）**：R1 与 R1b 已修复并验证。R2 仍开放。

### R1 · scoped Admin 可写入 root SSH 授信 → 持久化 root 后门 —— ✅ **已修复**

**原状（已复核）**：`engine/nasty-engine/src/router/system.rs` 的四个 `system.ssh.*` arm **完全没有 root 等价门**：

```rust
"system.ssh.add_key" => {
    let key = match require_str(req, "key") { ... };
    // 直接写 /root/.ssh/authorized_keys，无 require_root_equivalent，无作用域检查
```

- **触发**：Admin 可自建 **filesystem-scoped** API token（`auth.rs:729-794`，指定 `filesystem: "tank"`）。该 token 通过中央角色门（role == Admin），但 `system.ssh.add_key` 既不在 `EndpointAccess::RootEquivalent` 集合内，也没有任何 scope 断言。
- **影响**：一个"只能管 tank 这个文件系统"的凭据，可向 `/root/.ssh/authorized_keys` 追加攻击者公钥 → **跨越作用域，取得宿主机持久 root 登录**。这是本机唯一安全边界（引擎以 root 运行、`ProtectSystem` 全部关闭，`nixos/modules/nasty.nix:1976-2021`）上的完全逃逸。
- **同族**：`remove_key`、`set_password_auth` 同样无门；`status` 会把 `/root/.ssh/authorized_keys` 全文回给任何通过 Admin 角色门的作用域凭据。

**修复**：四个 arm 全部前置门 —— 三个写方法用 `require_root_equivalent(req, session, "root_ssh_key_write")`，`status` 用 `require_root_equivalent_read(req, session, "root_ssh_key_read")`。

**证据（6 个新测，全部通过）**：
- `scoped_admin_cannot_add_root_ssh_key` —— `Session{role: Admin, filesystem: Some("tank")}` 被拒，返回 JSON-RPC error
- `unscoped_admin_passes_the_gate`
- `operator_is_refused` / `readonly_is_refused`
- `reading_root_keys_is_root_equivalent_too` —— status 对 scoped admin 拒绝、对 unscoped admin 放行
- `every_ssh_endpoint_is_gated_in_the_source` —— `include_str!` 扫描 `system.rs`，**每个 `system.ssh.*` arm 体内必须出现 `require_root_equivalent`**，新增未加门的 arm 会直接失败

### R1b · 授予 root 访问的操作，审计无法取证 —— ✅ **已修复（R4 剩余部分仍开放）**

**原状（已复核）**：`router/mod.rs` 的 `audit_detail` 只从白名单 `[name, username, filesystem, target, id, path, host_path, device]` 取**第一个命中字段**。`system.ssh.add_key` 的 params 只有 `key` → 审计只留 `event=system.ssh.add_key, detail=""`。**无法回答"谁在何时加了哪把钥匙"**。

**修复**：`audit_detail` 增加 `key` 分支，返回 `key_sha256:<16 hex>` 指纹（前 8 字节 SHA-256），**不落全文**。

**证据（2 个新测）**：
- `ssh_key_add_audits_a_fingerprint_not_the_key` —— 断言 detail 以 `key_sha256:` 开头、长度固定 27、**不含**公钥片段与注释、同输入同指纹、异输入异指纹
- `audit_detail_still_prefers_identifier_fields` —— 保证新分支不改动既有事件的字段优先级

### R2 · 授权裁决无集合级断言 —— 🟡 **部分缓解（守卫已落地，声明字段未做）**

**已复核，但严重度需修正（见"分歧"节）。**

- `MethodRole`（注册表侧）只有 `Any | Operator | Admin` 三值；`EndpointAccess`（执行侧）有六值。
- 上层角色门**有**双向测试不变量（`declared_roles_match_effective_gate`、`operator_role_methods_are_operator_allowed`）；内层 root 等价门原先**没有**。

**这就是 R1 得以存在的结构性原因**：不是谁写错了某个 if，而是内层没有可被测试的集合定义。

#### 已落地：集合级一致性守卫（`router/authorization_guard_tests.rs`）

两侧都由**源码机械推导**，不依赖人工清单：

- 注册表侧：扫 `registry/methods.rs` 得到 `(name, MethodRole)` 对
- 执行侧：扫 `router/*.rs` 的每个 arm，记录 arm 体内调用了 `require_root_equivalent*` 的方法

四条断言：
1. 任何被 inner gate 收窄的方法，注册表必须声明 `Admin`
2. 守卫不得指向注册表未声明的方法（拼写错误类）
3. 注册表无重复方法名
4. `fs.rs` 的 `requires_root_equivalent` 匹配表与注册表一致

**首跑即抓出 7 处真实分歧。** 其中 6 处记入 `KNOWN_ROLE_MISMATCHES`（带原因），因为关闭它们会改变"谁能做什么"——那是产品决策而非机械修改；该清单是**只减不增**的棘轮：新增分歧会失败，修好后忘记删除条目也会失败。

**第 7 处经查不是角色错误**：`system.ssh.status` 确实是纯读，`is_read_only` 必须保持为真（否则会被当作变更去审计/广播），而 arm 因其载荷是宿主机凭据而收窄为 root 等价——这正是 R-ARCH-2 指出的"同一个谓词同时决定授权与审计分类"的气味，因此记录为气味而非用改角色来掩盖。

#### 已落地（第二轮）：`x-nasty-access` 机器可读

原判断"需要给 353 个方法逐条声明六值、盲推会产假安全"**方向正确但结论过重**。实测活体引擎的公开 spec 后发现：引擎自己的操作描述里已经写着 "Requires an unscoped session"（42 处提到 unscoped，15 处为固定句式）——**信息在，只是写成了英文散文**。

于是只声明一个**二值、可执行**的区分：

- `registry::ROOT_EQUIVALENT_METHODS`：**40 条**（33 条来自逐 arm `require_root_equivalent` 调用 + 7 条来自 `router/fs.rs` 匹配表）
- `registry::endpoint_access_for()` → `root_equivalent` / `role_based`
- `registry/openapi.rs` 输出 `x-nasty-access`

**只发布二值而不是六值是刻意的**：发布六个 `EndpointAccess` 变体会暗示 UI 能兑现全部区分，而实际上目前跨所有 router arm 一致执行的只有"是否 root 等价"这一层。

**双向断言使这份手工清单不会腐化**：`the_declared_root_equivalent_list_matches_the_dispatch_sites` 断言清单 **等于**"扫描 router 得到的守卫集合 ∪ fs.rs 匹配表"——多一条（有声明无门）或少一条（有门无声明）都会失败。

**端到端实测**（用本仓库二进制 `--dump-docs` 生成）—— **2026-12-11 重新实测，下方数字已更新为当前值**：

- `x-nasty-role` 覆盖 **402/402**，`x-nasty-access` 覆盖 **402/402**
- `root_equivalent` **65** 条、`conditionally_root_equivalent` **6** 条、`role_based` **331** 条
- 65 = `UNSCOPED_SESSION_REQUIRED_METHODS`（25 条，由 `alert_requires_unscoped` / `backup_read_requires_unscoped` / `scoped_inventory_access_error` 三个辅助门覆盖）+ `ROOT_EQUIVALENT_METHODS`（46 条，其中 6 条为条件式）
- 对照：上游 0.1.2 的公开 spec 是 `x-nasty-access` **0/349**
- 生成物：[`AUTHZ-MATRIX.md`](AUTHZ-MATRIX.md)（**已用本次 dump 重新生成**，prose/contract 分歧 0）

> ⚠️ 上一版这里写的是 `353/353`、`root 40 / role_based 313`、以及"只发布二值"。那是第二轮的状态：
> 之后 `conditionally_root_equivalent` 与 `UNSCOPED_SESSION_REQUIRED_METHODS` 相继落地，契约变成**三值**，
> 方法数也从 353 涨到 402。**旧数字与代码不符，引用时以本节为准。**

#### 仍开放

守卫能证明"**已被收窄的方法声明正确**"，**不能**证明"**未被收窄的方法本应收窄**"——后者仍是设计判断。另有 6 处角色声明与实际门不符，见 `KNOWN_ROLE_MISMATCHES`，属产品决策。

**验证**：2026-12-11 全仓 **2141 passed / 0 failed**（10 个 target）；本条修复当时记录的是 1536（原 1532），保留作历史对照。

---

## B. 中危风险

### R3 · 会话令牌明文落盘 —— ✅ **已修复**

**原状（已复核）**：`Session { pub token: String, ... }` 是**裸 bearer 密钥**，而 `AuthState.sessions` 被全量序列化进 `/var/lib/nasty/auth.json`。

- **矛盾点**：API token 做了 SHA-256 哈希（`hash_token`），**在线会话反而明文**。同一文件内两套标准。
- **影响**：`auth.json` 若被读取（备份、镜像、任一 root 进程、误配权限），8h 内可劫持**任意在线会话**。

**修复方式（与最初设想不同，说明理由）**：没有改成"会话表只存 hash"——那要改 `validate`/`logout`/`revoke`/密码变更等 6 处"裸 token 与存储值比较"的边界，风险高。改为 **`AuthState.sessions` 加 `#[serde(skip)]`：交互会话完全不落盘**。

- API token 本来就以哈希持久化且**不受影响**——自动化/脚本凭据跨重启照常工作
- 代价：引擎重启会让所有人重新登录（会话 8h，且更新本来就要重启）
- 代码注释里写明了：若将来需要会话跨重启保持，应改成存 `hash_token(token)` 并按哈希比较，**不要**把该字段原样恢复

**证据（2 个新测）**：
- `auth_state_never_serializes_session_tokens` —— 序列化后不含裸 token，且不含 `sessions` 键；其余字段（`initialized`、用户）仍正常往返
- `an_old_state_file_cannot_resurrect_sessions` —— 旧 `auth.json` 里的明文 `sessions` 数组被忽略而非载入

**门禁**：全仓 **1532 passed / 0 failed**（原 1530）

### R4 · 变更审计只留一个字段 —— **中**（已复核）

同 R1b 的根因，但影响面是全量变更：`system.network.update`、`system.firewall.custom.add`、`system.settings.update`、`fs.device.set_state` 等"事件存在、内容缺失"。

- **最小修复**：按方法白名单投影关键字段（剔除匹配 `password/secret/token/key` 的键）。
- **验证**：表驱动测 `mutation_audit_contains_change_summary`。

### R5 · "二次确认"只是客户端 UX，不是安全控制 —— **中**（已复核）

**已复核。** 后端仅在 `filesystem.rs:3284,7225` 校验调用方**自填**的 `confirm_name`；`DeviceActionRequest` 只有 `force: bool`(:594)。

- 实际覆盖：`fs.destroy`/`fs.forget`（typed name）、`dc.demote`、网络变更（30s confirm-or-rollback）——**3 类**。
- 未覆盖：`fs.device.remove(force)`、`backup.restore(allow_overwrite)`、`subvolume.delete`。
- **影响**：宪章 P1"所有破坏性操作二次确认"**不成立**。任何非浏览器客户端（`/api/v1/*` REST、`/ws`）可绕过全部确认。
- **最小修复**：服务端两阶段 —— `request` 返回 `txn_id` + 一次性 token（5min TTL），`confirm` 消费。只对声明集合生效。
- **验证**：`POST /api/v1/fs/destroy {name}` 直调 → 4xx；带正确 txn_id → 2xx。

### R6 · NFS 导出默认注入 `insecure`，且允许 `no_root_squash` + 通配主机 —— **中**（已复核）

**已复核。** `engine/nasty-sharing/src/nfs.rs:284-285`：

```rust
if !opts.contains("insecure") && !opts.contains("secure") {
    opts = format!("{opts},insecure");
}
```

且 `:53-62` options 仅字符白名单（无选项语义白名单），`:407` 测试显式断言 `no_root_squash` 合法，`:108` 文档示例即含 `no_root_squash`。

- **触发**：Operator 可创建 NFS 共享（`share.nfs.create` 在 operator 白名单内）。
- **影响**：LAN 上任意主机以 root 写该子树，绕过文件属主与配额，成为进一步提权立足点。Synology/TrueNAS 默认 `root_squash`。`insecure` 使源端口不受限（NFS 传统信任模型）。
- **最小修复**：options 结构化枚举；`no_root_squash` 与 `host:"*"` 需 RootEquivalent + 显式确认；`insecure` 改为 opt-in。
- **验证**：`operator_cannot_export_no_root_squash_or_wildcard` + `default_export_options_exclude_insecure`。

### R7 · SMB 签名非强制 —— **中低**（专家报告，未复核）

`nixos/modules/nasty.nix:2084` `"server signing" = "auto"`。同文件已硬化 `map to guest = Never`(:2080)、`server min protocol = SMB2`(:2082)，signing 是唯一漏项。

- **影响**：LAN 内 NTLM relay / 降级面。
- **修复**：改 `mandatory`，或暴露为设置项并默认 mandatory。
- **验证**：`testparm -s | grep "server signing"`（需 Linux 实机）。

### R8 · UI 验收的判定手段：**已有三道浏览器门禁，但仍不在 CI 自动门禁内** —— **中低（已降级，未关闭）**

> **2026-12-11 复核更新，原结论已作废。** 原文写于 `897e3a78` 基线，当时的状态是"无 `webui/e2e` 目录、`package.json` 无 `playwright`、`appliance-smoke.nix` 只断言返回了 HTML" —— 那段描述**今天不再成立**，保留在此仅作历史对照。当前实测如下。

**已有（可复核，均在仓库内）**：

| 门禁 | 断言 | 证明什么 | 证明不了什么 |
|---|---|---|---|
| `atnas/scripts/smoke-e2e.mjs` | **86 条 / 29 条路由** | 每页渲染无 error、登录可用、语言真正到达 `document`、375px 下内容满宽、移动抽屉可开合 | 控件按下去了会发生什么 |
| `atnas/scripts/smoke-interactions.mjs` | **75 条 / 8 条流程** | 控件真的驱动引擎（删除 toast、右键菜单、命令面板过滤、语言切换、404） | 引擎侧的权限结论 |
| `atnas/scripts/smoke-desktop.mjs` | **84 处断言调用**（DESKTOP.md §5 要求覆盖其中 20 条场景，R1 范围 0 SKIP） | 桌面壳、窗口管理、最小化=挂起、Esc/层级契约 | 视觉质量 |

另有 `webui` 侧 2341 条 vitest（含 `design-system.ratchet.test.ts` 与 `permissions.test.ts` 两组棘轮）、`atnas/scripts/acceptance-*.mjs` 的功能验收脚本。驱动方式为 CDP（`atnas/scripts/lib/cdp.mjs` 驱动 headless Edge），**不是 Playwright** —— 原文的"最小修复 = 引入 Playwright"因此从未被采纳，也不需要。

**仍然成立的部分（这才是风险本体）**：

1. **三道门禁都不在 CI 里**。`.github/workflows/` 中唯一涉及浏览器的是 `media-browser.yml`（Path 过滤到 `media-*` 与 `share/**`），没有任何 job 运行 `smoke-e2e.mjs` / `smoke-interactions.mjs` / `smoke-desktop.mjs`。
2. **它们需要一台真实设备 + 管理员口令**（`--base https://<host> --password <pw>`），因此在 GitHub runner 上跑不了；证据只能由某人在某台机器上手动触发。
3. **因此"通过了"这句话没有第三方可复核性**：`reports/e2e*/` 只有 PNG，没有带 exit code 的运行记录；数字（86/75/84）来自文档记录而非 CI 产物。

- **影响**：UI 层**有**判定手段，所以"不可证伪"的旧结论不再准确；但**判定结果不进入门禁**，回归仍可在合并前不被发现。宪章铁律在 UI 层的现状是"可证伪但未自动执行"。
- **最小修复（仍未做）**：把三道门禁的**运行记录**变成 CI 产物 —— 二选一：(a) 让 `nixos/tests/appliance-smoke.nix` 在 VM 内跑 `smoke-e2e.mjs` 并把 exit code 变成 job 结论；(b) 引入一个受控的自托管 runner 跑真机门禁。**纯 Python/JS 的替代品无法覆盖**，因为要求是"引擎在跑 + 浏览器在跑"。
- **验证判据**：`gh run view <id> --json jobs` 里出现一个执行 `node atnas/scripts/smoke-e2e.mjs` 的 job，且其结论随脚本 exit code 变化。

---

## C. 低危 / 待观察

| # | 风险 | 位置 | 处置 |
|---|---|---|---|
| R9 | HTTP/REST 侧无 Origin 校验，CSRF 仅靠 `SameSite=Strict` 单层；`ws_origin_check` 只挂 ws_routes | `main.rs:1063`、`:4624-4632` | 对 `/api/v1/*` 与非 GET 文件端点复用同逻辑 |
| R10 | 会话 TTL 8h 且绑定 client_ip；长任务（evacuate/backup/scrub）中途 401；时钟回拨时 `now - created_at` 无 `saturating_sub` | `auth.rs:85,651,660` | `saturating_sub`；长任务发 job 级 token |
| R11 | 导航可见性只有 `'kvm' \| 'admin'` 两值，粗于后端四角色 | `navigation.ts:42,135` | 改为 `MethodRole` 并对齐 `EndpointAccess` |
| R12 | 客户端三份手维护的服务端镜像：`types.ts`(1883 行手写)、`access.ts`(手抄 authorize 语义)、`navigation.ts`；`webui` 对 openapi 引用数 = **0** | `webui/src/lib/` | 从 `/api/openapi.json` 生成，CI 加"生成物一致"检查 |
| R13 | `docs/upstream/api-role-review.md` 声明 329 方法 / 125 Any / 80 Operator / 124 Admin，实测为 **353**；`/help` 页手写审计完整性断言 | `docs/`、`help/+page.svelte:319` | 改为 CI 生成 |
| R14 | ~~`ConfirmDangerousDialog.svelte` 全仓引用数 0（死代码）~~ → **已推翻**：组件已在 `+layout.svelte:11,994` 全局挂载，`confirmDangerous(` 调用点 5 处（不含测试），并有单测。真实问题是**强度不足**：79 处用单击式 `await confirm(`，只有 5 处要求手打名称 | `webui/src/lib/components/`、`routes/filesystems/+page.svelte` | 把不可逆操作升级为 `confirmDangerous`（见 [UI-AUDIT.md](UI-AUDIT.md) P1-3） |
| R15 | God file：`main.rs` 5467 / `router/mod.rs` 2659 / `registry/methods.rs` 3420 / `filesystems/+page.svelte` 2790 | 多处 | 动工前按职责拆分 |
| R16 | `npmDepsHash` freshness 门禁要求重算 Nix hash，**本机无 nix 不可完成** | `ci.yml:76` | P6 用既有 11 原语，不新增 npm 依赖 |
| R17 | 首批上线需注意：`nixos/appliance-base.nix:133-138` `PermitRootLogin = "yes"` | — | 改 `prohibit-password`；首启随机一次性凭据 |

---

## D. 明确"已落地、禁止重造"清单

以下均已复核在基线内，宪章对应项**不需要新建**：

| 能力 | 证据 |
|---|---|
| REST gateway 不复制授权逻辑（无双授权路径） | `rest_gateway.rs:169` 直接调 `handle_rpc_request` |
| 中央角色门有双向测试不变量 | `router/mod.rs:2590`、`:2625` |
| 命令注入面低：全仓 145 处 `Command::new` 全为 argv 形式，无 `sh -c` + 拼接 | `nasty-common/cmd.rs`、`filesystem.rs` |
| 文件路径边界为描述符式（非 canonicalize-then-open 的 TOCTOU） | `file_boundary.rs:193`；`user_files.rs:386-409` 拒 `/`、`..`、`\`、控制字符 |
| 上传走 `O_EXCL` + temp + rename | `main.rs:2463-2660`、`:3907-3957` |
| 登录防爆破：per-IP 20/h（IPv6 按 /64 聚合）+ per-user 5/15min，持久化；未知用户走 dummy hash 消除时序差；Argon2 并发限 2 | `auth.rs:336-485`、`:1604-1634` |
| 会话比较为常量时间 | `auth.rs:1647-1655` (`ct_eq_str`) |
| OIDC：PKCE + nonce + state + 验签 + 禁跟随重定向 + 禁 loopback/link-local/metadata | `auth_oidc.rs:294,194,406-457` |
| WebAuthn：RP ID 由 tls_domain 派生，sign_count 重放防护 | `auth_webauthn.rs:1204,482` |
| 设备生命周期后端 9 方法 + 防误格式化（offline member 拒绝 add） | `filesystem.rs:4527/4601/4624/4690/4813/4838`、`:4551-4559` |
| SMB/NFS/iSCSI/NVMe-oF 四模块 | `nasty-sharing/src/{smb,nfs,iscsi,nvmeof}.rs` |
| Tailscale/WireGuard 集成 | 277 处引用；`tailscale.rs`、`/vpn` |

> **上游 roadmap 已过期两条，勿重做**：`AUTH-3`（非 RPC 端点无授权）与 `AUTH-5`（长连接不重验）在当前基线已基本落地 —— `validate_bearer` 返回完整 session 并全链路作用域校验（`main.rs:2185-2222`）；WS 每 30s 重验并比对安全上下文（`main.rs:5042-5086`）。

---

## E. 分歧与修正（协调者裁决）

| 议题 | 架构师 | 安全检查员 | 协调者裁决 |
|---|---|---|---|
| `fs.destroy` / `fs.key.export` / `fs.device.remove` 未挂 RootEquivalent | 列为 R2 高 | 列为 R2 高（"scoped Admin 逃逸"） | **降级为分类争议，非已证漏洞**。`fs.rs:930` 存在显式断言 `assert!(!requires_root_equivalent("fs.destroy"))` —— 这是**有意设计**，且这些方法有 `filesystem_scope_denied` 作用域校验（`:906-910` `filesystem_param("fs.destroy")==Some("name")`）。一个 tank 作用域的 Admin 能销毁 tank，语义上可辩护。**真正的问题是 `system.ssh.*` 这类宿主机级操作也用同一套宽松分类**（R1，无任何 scope 校验）。故 R1 为高，R2 改为"缺乏集合级断言"的结构性问题。 |
| 二次确认现状 | 称"部分具备" | 称"不成立，仅 3 类" | **采信安全检查员**。已复核：服务端只校验调用方自填 `confirm_name`，`fs.device.remove(force)` 确实无确认。 |
| 任务中心 | 主张扩展已有 `nasty_system::Operation`，反对新建服务 | 未评价 | **采信架构师**。`docs/upstream/operations-control-center.md` 本身就以"stop duplicating"为目标；且上游 roadmap ARCH-2 已登记 Partial。 |
| 首个增量做什么 | 注册表加 `access` 声明 + 守卫测试 | 同一改动（P0-1），并加上 ssh 修复 | **一致，无分歧**。合并为同一增量，不各做一版策略表。 |

### 关于宪章编号冲突

上游 `docs/upstream/engineering-improvement-roadmap.md` 已有**三个** P0（Authentication And Authorization / Core Data Safety / Firewall, Updates, And Release Safety），且有 48 项台账（15 Completed / 19 Partial / 14 Open）。宪章的"P0–P7"与之同名不同义，直接沿用会造成两名一实的计划分裂。**建议**：宪章相位改称 `A0–A7`（ATNAS 相位），并在每条能力上标注对应上游 ID（任务中心→ARCH-2；统一策略→AUTH-3/AUTH-4）。

---

## F. 缺失材料（阻塞性）

1. **宪章原文不在磁盘**。三位成员均报告 `E:\atnas` 下只有代码仓库，无章程文档。本轮评审依据的是任务简报对宪章的转述；P3/P4/P7 的条款级定义缺失，无法逐条对照验收。
2. **ATNAS 威胁模型文档**不存在（仓库有 `api-role-review.md` 与 roadmap，但无 STRIDE/DFD/信任边界）。
3. ~~**CI 执行记录**不可读~~ → **已补**：上游 `897e3a78` 的 18 个 check-run 全部 `success`（含 `Engine (fmt, clippy, test)`、`bcachefs smoke (NixOS test)`、`cargo-deny`、`npm audit`）。结论：基线在 ubuntu-latest 上是绿的；本地 WSL 首次出现的 2 个失败已定位为缺 `jq`（详见 `ENVIRONMENT.md` §4），**非基线缺陷**。
4. **对标基准版本**：Proxmox VE / DSM / fnOS / ZimaOS 的可复核版本号与截图来源，否则"对标"无法转为验收项。
