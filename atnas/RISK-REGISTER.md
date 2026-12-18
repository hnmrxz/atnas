# ATNAS 风险登记册

> 复核口径，三类证据分开标：
> **已复核**（读了源码，附路径/行号）、**专家报告**（成员提交，未逐条复跑）、**未验证**
>（依赖 Rust 编译/测试或硬件，本机无法执行）。
>
> 本文**不重复**别处的数字，只在需要时链接：
> 门禁状态 → [`PROJECT.md`](PROJECT.md) §6；CI → [`CI-STATUS.md`](CI-STATUS.md)；
> 授权矩阵与 `x-atnas-access` → [`AUTHZ-MATRIX.md`](AUTHZ-MATRIX.md)；
> 桌面契约 → [`DESKTOP.md`](DESKTOP.md)；验收口径 → [`HISTORY.md`](HISTORY.md)。
>
> 每条必须有 **位置** 与 **验证方式**。硬件行为（bcachefs 真盘、SATA 热插拔、IOMMU、vfio、
> SR-IOV）仍是**零验证** —— WSL 内核无 bcachefs、无真实 PCIe/SATA，只能上物理靶机。

---

## A. 已关闭

| # | 风险 | 关闭证据（位置 + 验证） |
|---|---|---|
| **R1** | scoped Admin 可写 `system.ssh.add_key` → 跨作用域取得宿主机持久 root | `engine/atnas-engine/src/router/system.rs` 四个 `system.ssh.*` arm 全部前置 `require_root_equivalent*`。验证：测试 `scoped_admin_cannot_add_root_ssh_key`、`unscoped_admin_passes_the_gate`、`operator_is_refused`、`reading_root_keys_is_root_equivalent_too`，以及源码守卫 `every_ssh_endpoint_is_gated_in_the_source`（`include_str!` 扫描，新增未加门的 arm 直接失败）。`cargo test -p atnas-engine ssh_root` |
| **R1b** | 授予 root 访问的操作审计里查不到"谁加了哪把钥匙" | `router/mod.rs::audit_detail` 对 `key` 记指纹 `key_sha256:<16 hex>`（不落全文）。验证：`ssh_key_add_audits_a_fingerprint_not_the_key`（detail 以此开头、长度固定、不含公钥、同输入同指纹）与 `audit_detail_still_prefers_identifier_fields` |
| **R3** | 会话 token 明文写进 `/var/lib/atnas/auth.json` | `auth.rs` 的 `AuthState.sessions` 加 `#[serde(skip)]`：交互会话**完全不落盘**，API token 仍按哈希持久化。验证：`auth_state_never_serializes_session_tokens`、`an_old_state_file_cannot_resurrect_sessions`。代价（已接受）：引擎重启后要重新登录（8h 会话，升级本来就要重启） |
| **R11** | 导航可见性只有 `'kvm'` 与 `'admin'` 两值，粗于后端四角色 | `webui/src/lib/navigation.ts::isVisible()` 改为从 `PAGE_POLICY` 派生（文件注释点名 R11）。验证：`webui` 的 `permissions.test.ts`；任一 operator 账号登录后看侧栏与页面门一致 |
| **R13** | 手抄的方法/角色计数漂移 | 矩阵改为**生成物**：`atnas/scripts/gen-authz-matrix.mjs` 从 `/api/openapi.json` 生成 [`AUTHZ-MATRIX.md`](AUTHZ-MATRIX.md)；WebUI `/help` 已无手写方法断言。`docs/upstream/api-role-review.md`（329 个方法）是**上游冻结件**，只能当历史，不得当现状引用 |
| **R14（死代码部分）** | `ConfirmDangerousDialog.svelte` 全仓引用数为 0 | 已全局挂载（`webui/src/routes/+layout.svelte` import + `<ConfirmDangerousDialog />`），非测试调用点 **14** 处。强度问题见 C 表 R14 |

---

## B. 开放（中）

### R2 · 授权裁决缺"集合级"断言 —— 🟡 部分缓解

**已复核。** `MethodRole` 只有 `Any | Operator | Admin` 三值；根等价层的集合定义在
`registry::{ROOT_EQUIVALENT_METHODS, CONDITIONALLY_ROOT_EQUIVALENT_METHODS,
UNSCOPED_SESSION_REQUIRED_METHODS}`，由 `router/authorization_guard_tests.rs` **双向**断言
（`the_declared_root_equivalent_list_matches_the_dispatch_sites`：多一条、少一条都失败），
并作为 `x-atnas-access` 发布到 OpenAPI。三值拆分与导出规则见
[`AUTHZ-MATRIX.md`](AUTHZ-MATRIX.md)，不在本文重复。

**仍开放**：守卫能证明"已被收窄的方法声明正确"，不能证明"**未被收窄的方法本应收窄**" ——
后者是设计判断。另有 2 处角色声明与执行门不符，登记在 `KNOWN_ROLE_MISMATCHES`
（`apps.container.logs`：声明 Any 而 arm 是 root 等价；`system.ssh.status`：纯读但载荷是宿主
凭据，同一个谓词同时决定授权与审计分类）。该清单是**只减不增**的棘轮。

- **位置**：`engine/atnas-engine/src/registry/mod.rs`、`router/authorization_guard_tests.rs`
- **验证**：`cargo test -p atnas-engine authorization_guard`；重新生成矩阵后对比三值计数

### R4 · 变更审计内容不足 —— 🟡 大部分关闭，残留一处

**已复核。** `router/mod.rs::audit_detail` 不再"只留一个字段"：先按标识符快速路径
（`name/username/filesystem/target/id/path/host_path/device`）取一个，取不到就退回
`audit_param_summary()` 做全参摘要；凭据类参数按
`password|secret|token|key|credential|passphrase` **打码**，整条 detail 上限 200 字节并带
`...[truncated]`；`dashboard.layout.set` 只记 `layout`（不把别人的面板内容写进共享审计）。

**残留**：命中标识符快速路径的方法只记标识符 —— `fs.device.set_state` 带
`filesystem` + `state` 时只留下 `filesystem`。补齐需要按方法投影字段。

- **位置**：`router/mod.rs::audit_detail` / `audit_param_summary`
- **验证**：现有测试 `mutation_audit_contains_change_summary`、
  `audit_detail_redacts_secret_parameters`、`audit_detail_truncates_oversized_params`；
  残留部分用一次真实 `fs.device.set_state` 调用看 `audit.log` 行

### R5 · "二次确认"是客户端 UX，不是安全控制

**已复核。** 后端只校验调用方**自填**的 `confirm_name`
（`engine/atnas-storage/src/filesystem.rs:3284`、`:7225`），`DeviceActionRequest` 只有 `force`。
任何非浏览器客户端（`/api/v1/*` 或 `/ws`）都能跳过全部确认。

- **实际覆盖**：`fs.destroy` / `fs.forget`（手打名字）、`dc.demote`、网络变更（30s
  confirm-or-rollback）—— 3 类。
- **未覆盖**：`fs.device.remove(force)`、`backup.restore(allow_overwrite)`、`subvolume.delete`。
- **影响**：宪章 P1"所有破坏性操作二次确认"**不成立**。
- **验证（修复判据）**：`POST /api/v1/fs/destroy {name}` 直调 → 4xx；带正确 txn_id → 2xx。

### R6 · NFS 导出默认注入 `insecure`，且允许 `no_root_squash` + 通配主机

**已复核。** `engine/atnas-sharing/src/nfs.rs`：`validate_nfs_options` 只做字符白名单
（无选项语义白名单），渲染时若既无 `insecure` 也无 `secure` 就**默认加上 `insecure`**；
`no_root_squash` 在单测里被显式断言合法，文档示例也带它。

- **触发**：Operator 可创建 NFS 共享（`share.nfs.create` 在 operator 白名单内）。
- **影响**：LAN 上任意主机以 root 写该子树，绕过属主与配额，成为进一步提权的立足点。
  Synology/TrueNAS 默认 `root_squash`。
- **位置**：`engine/atnas-sharing/src/nfs.rs`（`validate_nfs_options`、导出文件渲染）
- **验证（现状）**：单测 `render_export_file_single_client_auto_injects_fsid_and_insecure`、
  `render_export_file_preserves_explicit_secure_skips_insecure_default`、`validate_nfs_options`
  的 `no_root_squash` 用例。
- **验证（修复判据）**：新增 `operator_cannot_export_no_root_squash_or_wildcard` 与
  `default_export_options_exclude_insecure`；真机上 `exportfs -v` 的选项里没有 `insecure`

### R7 · SMB 签名非强制

**专家报告，未复核运行时行为。** `nixos/modules/atnas.nix` 的 Samba 全局配置里
`"server signing" = "auto"`；同处已硬化 `map to guest = Never`、`server min protocol = SMB2`，
signing 是唯一漏项。

- **影响**：LAN 内 NTLM relay / 降级面。
- **位置**：`nixos/modules/atnas.nix`（`services.samba.settings.global` 与生成的 `smb.conf`）
- **验证**：真机 `testparm -s | grep "server signing"`；判据是 `mandatory`

### R8 · 三道浏览器门禁只进了 CI 的"无存储"那一半

**已复核（2026-12-12，`atnas/a1-browser-e2e`）。** 门禁本身在仓库内且能跑（`.mjs` + 共享的
`scripts/lib/cdp.mjs`，CDP 驱动，**不是 Playwright**）；浏览器不再写死 Windows Edge 路径，
改由 `scripts/lib/browser.mjs` 按平台发现（`--browser` / `$ATNAS_BROWSER` / 兼容旧 `--edge`，
Linux 候选 `chromium` → `chromium-browser` → `google-chrome-stable` → `google-chrome` →
`microsoft-edge`，Windows 为 `msedge`，找不到时报出逐条尝试过的路径）。风险从"完全不在 CI"
收窄，但**没有关闭**：

1. `.github/workflows/browser-e2e.yml` 已存在：PR 命中 `webui/**`、`atnas/scripts/**`、
   `engine/**`、`nixos/**`、`flake.nix`、`flake.lock`、本文件时跑 `harness`（发现 + 三个门禁
   `node --check`）与 `hermetic`（runner 上 `cargo build -p atnas-engine` → `npm ci &&
   npm run build` → `scripts/e2e-stack.mjs` 起静态服务并反代 `/api`+`/ws`、seed 管理员 → 三个
   门禁走真 CDP），artifacts 收 gate stdout、每 flow 失败明细、截图、`browser-console.log`、
   engine/stack 日志，`if: always()` 收尾；`smoke-*` 的断言一条没删、一条没降级成 SKIP。
2. **还没有一次 GitHub 运行**：本分支不 push、不开 PR，所以判据里那条 `gh run view <id>
   --json jobs` 仍然没有对象。本地同链路实测（数字见 [CI-STATUS.md](CI-STATUS.md) §6.1）：
   真机 `smoke-e2e` 86/86 PASS、`smoke-interactions` 75 条 1 flow 红、`smoke-desktop` 236 条
   2 条红；hermetic `smoke-e2e` 86 条 1 条红（固定 sleep 的时序）。
3. 真机门禁仍是 `workflow_dispatch -f appliance=true`，需要 GitHub runner 可达的设备 +
   `secrets.ATNAS_E2E_PASSWORD` + `vars.ATNAS_E2E_BASE`；缺任一项时 job **红并打印缺哪一项**，
   不 skip。唯一真机 `192.168.118.128` 在私网，hosted runner 连不到 —— 真机门禁要进 CI，
   得先有 self-hosted runner（或一台公网可达的设备）。
4. hermetic 栈没有 `/fs`/bcachefs：存储类断言在 hermetic 上由门禁自己 SKIP 或按真实结果红。
   所以它证明"渲染 + 桌面 shell + 交互契约"，不证明存储/协议/硬件。

- **位置**：`atnas/scripts/smoke-*.mjs`、`atnas/scripts/lib/{browser,cdp}.mjs`、
  `atnas/scripts/e2e-stack.mjs`、`.github/workflows/browser-e2e.yml`
- **验证（判据）**：`gh run view <id> --json jobs` 里出现一个执行 `node atnas/scripts/smoke-e2e.mjs`
  的 job，且其结论随脚本 exit code 变化

### R15 · God file

**已复核规模**（`wc -l`）：`engine/atnas-engine/src/main.rs` ≈8.9k、
`engine/atnas-engine/src/router/mod.rs` ≈3.4k、`engine/atnas-engine/src/registry/methods.rs` ≈4.0k、
`webui/src/lib/components/storage/StorageView.svelte` ≈3.4k（`routes/filesystems/+page.svelte`
已收成 28 行适配器，逻辑在 view 里）。

- **位置**：上列四文件
- **验证**：`wc -l` 上列文件；改 `main.rs` 时按职责拆分，不新增单文件分支

### R16 · `npmDepsHash` freshness 门禁要求本机重算 Nix hash

**已复核。** CI 有 `npm-deps-hash` job：它用 `prefetch-npm-deps` 重算并与 `flake.nix` 比对，
不一致就红。本机没有 `nix` 时无法自证，只能等 CI。

- **位置**：`.github/workflows/ci.yml`（`npm-deps-hash` job）
- **验证**：`nix run nixpkgs#prefetch-npm-deps -- webui/package-lock.json` 与 `flake.nix` 里的值逐字相同

### R17 · 首批上线：root 允许交互登录

**已复核。** `nixos/appliance-base.nix` 的 `PermitRootLogin = "yes"`。

- **位置**：`nixos/appliance-base.nix`
- **验证**：真机 `sshd -T | grep permitrootlogin`；判据是 `prohibit-password`（或一次性首启凭据）

---

### R18 · 依赖 pin 落后上游：`bcachefs-tools` v1.39.7 对 v1.40.1

**未处置（2026-12-13 上游审计记录）。** `flake.lock` 把 `bcachefs-tools` 钉在 tag `v1.39.7`
（`1098e5d778ef`，2026-10-04）；上游 main 在 2026-12-12 已是 **v1.40.1**，其间有 fsck/mount
修复（例如 `9af6e4a3` 修的是"1.40.0 无法挂载"的字段报告）。

- **为什么要小心**：用户态 `bcachefs-tools` 必须与内核侧 bcachefs 版本相容，升级需要同一次
  发布里验证 mount / fsck / scrub，不能只换 tag；
- **位置**：`flake.nix:16`、`flake.lock`；
- **处置**（未执行）：独立 PR 把 pin 换到 v1.40.1，同 PR 跑 `nixos/tests/bcachefs-smoke.nix`
  与可擦除盘上的 mount/fsck 演练，日志进 `HISTORY.md`；在此之前发布仍基于 v1.39.7；
- **记录**：[UPSTREAM.md](UPSTREAM.md) §2/§3。

---
## C. 低危 / 待观察

| # | 风险 | 位置 | 验证方式 |
|---|---|---|---|
| R9 | HTTP/REST 侧无 Origin 校验，CSRF 只靠 `SameSite=Strict` 一层；`ws_origin_check` 只挂在 WS 路由上 | `engine/atnas-engine/src/main.rs`（WS 路由的 layer、`ws_origin_check`、会话 cookie 的 `SameSite=Strict`） | 用跨站表单 POST 打 `/api/v1/fs/destroy`：会话 cookie 因 `SameSite=Strict` 不发送；WS 侧用错误 Origin 的握手必须被拒 |
| R10 | 会话 TTL 8h 且绑定 client_ip；长任务（evacuate/backup/scrub）中途 401；时钟回拨时 `now - created_at` 无 `saturating_sub` | `engine/atnas-engine/src/auth.rs`（`SESSION_TTL_SECS`、`client_ip` 校验、`validate` 的过期判断） | 单测里把 `created_at` 设到未来（时钟回拨）跑 `validate`；长任务用一个 8h 之后的会话发起 |
| R12 | 客户端三份手维护的服务端镜像：`types.ts`（≈2.2k 行手写）、`access.ts`（39 行手抄 authorize 语义）、`navigation.ts`；`webui` 对 `/api/openapi.json` 只有 1 处注释引用，0 处代码引用 | `webui/src/lib/{types.ts,access.ts,navigation.ts,permissions.ts}` | 改任何一个 RPC 签名后 `svelte-check` 是否报错；`grep -r openapi webui/src` 只剩注释 |
| R14 | 危险操作确认**强度不足**：单击式 `await confirm(` 是主流（棘轮上限 79），只有 14 处用 `confirmDangerous(` 要求手打名称 | `webui/src/lib/design-system.ratchet.test.ts`（`atMost('await confirm(', 79)`）、各页 `confirmDangerous(` 调用点 | 数 `grep -rc 'await confirm('` 与 `confirmDangerous(`；判据是不可逆操作必须走后者 |

---

## D. 已落地、禁止重造

以下均已复核在基线内，对应能力**不需要新建**：

| 能力 | 证据 |
|---|---|
| REST gateway 不复制授权逻辑（无双授权路径） | `rest_gateway.rs` 直接调用 `router::handle_rpc_request` |
| 中央角色门有双向测试不变量 | `router/mod.rs`：`declared_roles_match_effective_gate`、`operator_role_methods_are_operator_allowed` |
| 命令执行基本是 argv 形式 | `engine/` 全仓 157 处 `Command::new`；`sh -c` 只剩少数（终端 PTY、`ps` 常量、以及 `atnas-system/src/lib.rs` 里把 `xz -dc '<store 路径>'` 的输出管道给 `file -`，路径来自 `modinfo` 的 store 路径而非调用方输入） |
| 文件路径边界是描述符式（非 canonicalize-then-open 的 TOCTOU） | `engine/atnas-engine/src/file_boundary.rs`；`user_files.rs` 拒 `/`、`..`、`\`、控制字符 |
| 上传走 `O_EXCL` + temp + rename | `engine/atnas-engine/src/main.rs` 的上传路径 |
| 登录防爆破：per-IP + per-user，持久化；未知用户走 dummy hash 消除时序差；Argon2 并发受限 | `engine/atnas-engine/src/auth.rs`（`auth-rate-limit.json`） |
| 会话比较为常量时间 | `auth.rs::ct_eq_str` |
| OIDC：PKCE + nonce + state + 验签 + 禁跟随重定向 + 禁 loopback/link-local/metadata | `auth_oidc.rs` |
| WebAuthn：RP ID 由 `tls_domain` 派生，sign_count 重放防护 | `auth_webauthn.rs` |
| 设备生命周期后端方法 + 防误格式化（offline member 拒绝 add） | `engine/atnas-storage/src/filesystem.rs` |
| SMB/NFS/iSCSI/NVMe-oF 四模块 | `engine/atnas-sharing/src/{smb,nfs,iscsi,nvmeof}.rs` |
| Tailscale / WireGuard 集成 | `engine/atnas-system/src/tailscale.rs`、`/vpn` 页、`services.atnas.tailscale` |

> **上游 roadmap 已过期两条，勿重做**：`AUTH-3`（非 RPC 端点无授权）与 `AUTH-5`（长连接不重验）
> 在当前基线已基本落地 —— `validate_bearer` 返回完整 session 并做作用域校验；WS 每 30s 重验并
> 比对安全上下文。

---

## E. 缺失材料

1. **ATNAS 威胁模型文档不存在**（无 STRIDE/DFD/信任边界表）。本册的 R1/R2/R6 都是在没有威胁
   模型的情况下逐个发现的 —— 这是方法缺口，不是文档缺口。
2. **物理靶机未验证**（issue #8）：bcachefs 真盘、SATA 热插拔、IOMMU/vfio/SR-IOV 零证据，
   所以任何"硬件行为正确"的说法都不成立。
