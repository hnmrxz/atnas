# ATNAS 变更日志

本文件只记录 **ATNAS 自身**的变更。上游 NASty 的历史日志已归档为
[docs/upstream/CHANGELOG-NASty.md](docs/upstream/CHANGELOG-NASty.md)（约 110 KB，保留原样以维持可审计性）。

版本号策略：沿用 `engine/Cargo.toml` 的 workspace 版本。ATNAS 尚未发布任何版本。

---

## [Unreleased] — A0 基线评估与硬件验证

### 新增

- **仓库转为独立项目**：历史压缩为单一初始提交，移除上游与镜像远端，不再与上游同步
  - `origin` → `hnmrxz/atnas`（唯一仓库）
  - 旧历史未保留：`main` 为唯一分支，仓库只有 1 个提交
- **代码来源** NASty `897e3a78`（GPL-3.0）作为初始资料导入；导入前该 commit 的上游 18 个 CI check 全绿
- **贡献者与致谢文件移除**（按所有者要求）
- **ATNAS 文档体系**（`atnas/`）
  - `README.md` 项目入口与状态
  - `BASELINE.md` 代码库地图与「宪章能力 × 基线实况」矩阵
  - `RISK-REGISTER.md` 风险登记册（区分已复核 / 专家报告 / 未验证）
  - `ACCEPTANCE-A0.5.md` 验收口径、门禁分层、硬件验证协议
  - `ENVIRONMENT.md` 构建环境实测记录
  - `PROJECT.md` 仓库治理、A0–A7 相位映射、文档更新触发规则
  - `REBRAND.md` 品牌与上游耦合缺口清单
- **文档分区**：上游工程档案迁入 `docs/upstream/`，`docs/` 归 ATNAS 自有
- **脚本**（`atnas/scripts/`）：`setup-wsl.sh`、`run-engine-gate.sh`、`summarize-gate.sh`
- **设计系统棘轮门禁**（`webui/src/lib/design-system.ratchet.test.ts`，19 条断言）
  - 把 UI 债务变成只降不升的数字：原生控件数、零引用原语、硬编码调色板、<12px 字号、`aria-invalid`、`role="progressbar"`、`animate-pulse`、缺 `<h1>` 的页面数、单击式确认数
  - **已验证有牙**：注入 300 个原生 `<button>` → 531 > 231 → 门禁失败；移除后恢复
  - WebUI 用例 397 → **416**
- **WebUI 诊断报告** `atnas/UI-AUDIT.md`（对标 fnOS / ZimaOS 的样式、交互、页面层级分析）
- **页面级权限模型**（`webui/src/lib/permissions.ts`，P0-1 基础层）
  - `PageId` 27 个管理页 + `PAGE_POLICY`（`minRole` / `mutateRole` / `requiresKvm` / `unscopedMutation`）
  - `canSeePage` / `canMutatePage` / `canSeePageWithCapabilities` / `mutationDeniedReason`
  - 导航可见性改为从 `PAGE_POLICY` 派生，删除 `NavItem.requires`（原本只能表达 4 个角色中的 2 个）
  - **修 `/ups` 孤儿页**：此前全仓 0 个入站链接，只能手输 URL 到达；同时把误挂在 Services 的 UPS 搜索关键词归位
  - `permissions.test.ts` 19 条断言（角色 × 页面矩阵、路由↔策略双向覆盖、导航与页面门一致、scoped admin 失去 root 等价写权限）
  - 棘轮：「无角色门的页面数 ≤ 13」，只能降不能升
  - **仍待接线 13 页**，`filesystems` 最急（其 `fs.*` 全为服务端 Admin 方法）
- **WebUI 品牌化：登录/启动页** ✅
  - 自建 `webui/src/lib/assets/atnas{,-white}.svg`，替换上游 `nasty*.svg`（`+layout.svelte` 与 `portal/+page.svelte`）
  - 登录页标题、标语、`alt` 文案、`<title>`、侧栏 footer、重启/关机确认文案全部 ATNAS 化
  - **实拍验证**：`images/atnas-login.png`（改造前是 NASty 的牙齿 logo + "Storage with attitude."）
  - 新增 `atnas/scripts/capture-screenshot.ps1`：构建 → 预览 → headless Edge 截图，可重复执行
  - 上游 7 张 NASty 品牌截图归档至 `docs/upstream/screenshots/`
- **中英双语第二轮：共享面板、库模块、总览/文件，真机全中文** ✅
  - `/sharing` 现在整页中文（五个面板 + 8 个向导步骤，169 键）
  - 三个"往已翻译页面里输出英文"的库模块已修：`operationDetail()`、`scrubScheduleSummary()`、81 条 SMART 属性（**签名未变**，调用方零改动）
  - 总览（15 个小组件）、文件、启动器、常用/全部切换（459 键）；两处模块级常量改成 getter，否则语言切换不会重渲染
  - **修掉一个只在中文机器上出现的测试 bug**：Node 从系统读 `navigator.language`，本机是 `zh-CN`，导致 `i18n.init()` 在测试里选中文、15 个断言英文标签的用例失败。已在 `vitest.setup.ts` 把 `navigator.language` 钉成 `en-US`
  - 覆盖率棘轮 106 → **97**；WebUI 54 文件 / 461 用例
- **中英双语：10 个页面 + 壳层横幅已汉化，真机实拍验证** ✅
  - 3 个子代理并行翻译互不冲突的页面（目录按域拆分，`merge()` 遇重复键直接抛错）
  - 约 **1,480** 个键/语言；`catalogs.test.ts` 断言两套键集一致、无空值、占位符一致
  - 覆盖率棘轮 162 → **106**（只降不升）
  - 真机验证：`html lang = zh-CN`，截图见 `images/atnas-*-zh.png`
  - **修掉一个只有真机才能发现的 bug**：`i18n.init()` 被插进了两个函数内，导致登录页永远英文；改为模块加载时初始化，并补了 5 个能抓住它的测试
  - 未汉化且已记录：`/sharing` 的 5 个面板组件、`$lib` 里的 3 个文案模块、**引擎返回的英文**（如侧栏 `Healthy` 来自 `systemStatus.headline`）
- **T2 集成门禁全绿：7/7** ✅
  - 根因不是"hash 过时"而是"**hash 与 Go 补丁版本绑定**"：`withPlugins` 是固定输出派生，`go mod vendor` 把当前 Go 版本写进 `go.mod`；两个 pin 的 78 MB 产物只差这一行（`go 1.26.10` vs `go 1.26.8`）
  - 修法：模块用 `builtins.fetchTarball` 自己钉 nixpkgs，Go/caddy/xcaddy/插件解析与 hash 一起冻结 → **一个 hash 在所有 pin 上有效**
  - 三项实测：dhcp-relay 634s、ad-dc 112s、appliance-smoke 497s，全部 exit 0 + store path；caddy 从 cachix 替换，未编译
  - 回退条件写进模块注释（验收测试：两个 Go 版本不同的 pin 必须产出相同 hash）
- **中英双语框架（zh-CN / en）+ 设置内可选** ✅
  - 无新增 npm 依赖（避免 `npmDepsHash` 重算）；Svelte 5 runes 的 `$state` 类实例，模板读 `i18n.t()` 自动重渲染
  - 导航标签在 `resolveNavigation` 内部本地化，三个侧栏渲染器零改动
  - 登录/启动页、访问拒绝面板、设置「外观」区块已双语；语言选择器用 `Button` 原语实现，不触设计棘轮
  - 5 个新测：键集一致、无空值、占位符一致、zh-CN 确为中文；外加"未翻译英文句子数只降不升"的棘轮（基线 900）
  - 后续：29 个页面正文逐步翻译（由棘轮盯住）
- **R4 完成：任意变更的审计可取证（中）** ✅
  - `audit_detail` 无标识字段时回落到参数摘要：键排序确定、敏感键（password/secret/token/key/credential/passphrase）递归脱敏、200 字节硬上限并按 UTF-8 边界截断
  - 7 个新测；Rust 全仓 1540 → **1547 passed / 0 failed**
- **宿主事故与修复**：C: 盘 0 字节导致 WSL ext4 `emergency_ro`、元数据损坏 → 清理缓存 4.3 GB、把 WSL 迁到 D:（C: 恢复到 54 GB 空闲）、用 Ubuntu-26.04 作宿主 `e2fsck -f -D -y` 修复（仅元数据计数与孤儿文件，无不可恢复错误）
- **首次部署到真实设备并实拍截图** ✅
  - `192.168.118.128`（2 vCPU / 3.8 GB VM）从上游 NASty v0.1.2 切换到本仓库代码
  - 实测：`x-nasty-access` **353/353**（部署前 **0/349**）、`root_equivalent` 40、登录页 ATNAS 品牌、管理员登录保持、旧 generation 可回滚
  - 因为目标机编不动（dry-build 需 273 个 derivation），改为 **WSL 构建整机闭包 + `nix copy` + `nixos-rebuild switch`**
  - 关键：把目标机 wrapper 的 nixpkgs 钉回上游 `718f670e`，否则内核/systemd 全部重编且缓存全失效
  - 新增 `atnas/DEPLOYMENT.md`（完整可复现流程 + 回滚 + 5 条坑）
  - `images/` 换成 7 张**实机截图**，README 明确标注来源
- **T2 集成门禁首次实测**：7 项中 4 项通过；3 项被 `nasty.nix:2473` 的 Caddy hash 卡住 → issue #14
- **R2 完成：`x-nasty-access` 让访问级别机器可读（高）** ✅
  - `registry::ROOT_EQUIVALENT_METHODS`（40 条）+ `endpoint_access_for()`，由 `openapi.rs` 输出为 `x-nasty-access`
  - 只发布二值 `root_equivalent` / `role_based`，不发布六值——避免暗示 UI 能兑现未一致执行的区分
  - 双向断言：清单必须**等于**"router 扫描到的守卫集合 ∪ fs.rs 匹配表"，多一条少一条都失败
  - 端到端实测（本仓库二进制 `--dump-docs`）：`x-nasty-role` 与 `x-nasty-access` 均覆盖 **353/353**，`root_equivalent` 40 / `role_based` 313
  - 新增 `atnas/scripts/gen-authz-matrix.mjs` + `atnas/AUTHZ-MATRIX.md`（生成物，禁止手改）
  - Rust 全仓 1536 → **1540 passed / 0 failed**
- **R2 部分缓解：内层授权门有了集合级一致性守卫（高）** 🟡
  - 新增 `router/authorization_guard_tests.rs`：注册表侧扫 `(name, MethodRole)`、执行侧扫每个 arm 的 `require_root_equivalent*`，双向交叉校验
  - 4 条断言：inner gate 收窄的方法必须声明 Admin；守卫不得指向未声明方法；注册表无重名；`fs.rs` 匹配表与注册表一致
  - **首跑抓出 7 处真实分歧**；6 处记入只减不增的 `KNOWN_ROLE_MISMATCHES`，1 处查明是 `is_read_only` 同时决定授权与审计的气味
  - 未做：`Method.access: EndpointAccess` 声明字段（需逐条声明 353 个方法，盲推会产假安全）
  - Rust 全仓 1532 → **1536 passed / 0 failed**
- **R3 修复：交互会话不再落盘（中）** ✅
  - `AuthState.sessions` 加 `#[serde(skip)]` —— 裸 bearer token 不再写进 `auth.json`
  - API token 本就以哈希持久化，跨重启照常工作；代价是引擎重启需重新登录（已在代码注释中写明理由与后续正确做法）
  - 2 个新测：序列化不含裸 token 与 `sessions` 键；旧 `auth.json` 不能复活会话
- **R1 修复：`system.ssh.*` 纳入 root 等价门（高危）** ✅
  - 四个 arm 全部前置门：`add_key`/`remove_key`/`set_password_auth` 用 `require_root_equivalent`，`status` 用 `require_root_equivalent_read`
  - 闭合漏洞：filesystem-scoped Admin token 此前可写 `/root/.ssh/authorized_keys`，取得宿主机持久 root
  - 6 个新测，含 `include_str!` 源码守卫（新增未加门的 ssh arm 会直接失败）
- **R1b 修复：root 操作审计可取证（高危）** ✅
  - `audit_detail` 增加 `key` → `key_sha256:<16 hex>` 指纹，不落全文
  - 2 个新测：断言指纹格式/不泄漏/可区分，且不改变既有字段优先级
  - Rust 全仓 1522 → **1530 passed / 0 failed**
- **更新源改指 ATNAS（发布阻断项 A1）** ✅
  - `DEFAULT_NASTY_OWNER/REPO` → `hnmrxz` / `atnas`；release 与 commits 的 GitHub API URL 不再写死上游
  - wrapper 模板 `nasty.url`、`nasty-sync` 的 grep/sed 正则、`INSTALL.md` 的安装器 ref 与 release 链接同步
  - 新单测 `default_update_source_is_atnas_not_upstream`（含 `include_str!` 全文守卫）
  - Rust 全仓 1521 → **1522 passed / 0 failed**
  - 残留：二进制缓存仍是 `nasty.cachix.org`（需构建基础设施）
- **遥测默认关闭 + 移除上游端点（发布阻断项 A2）** ✅
  - `default_telemetry_enabled()` 改为 `false`
  - `TELEMETRY_URL` 不再硬编码上游收集器，改为编译期 `ATNAS_TELEMETRY_URL`；未设置时为空，`send_report`/`spawn_daily` 直接返回
  - **即使把设置打开也发不出去** —— 开启遥测不再等价于对外发送
  - 新增 3 个单测，其中一个用 `include_str!` 扫描整个 `telemetry.rs`，禁止上游域名回归
  - Rust 全仓 1518 → **1521 passed / 0 failed**
- **Shell 级页面门**：`+layout.svelte` 对无权访问的路由渲染拒绝页，而非继续渲染（隐藏菜单≠访问控制）
- **页面级权限接线完成（`firewall` / `hardware` / `vpn` / `ups`）**
  - 每页：`auth.me` 取角色 → `canMutatePage` → 处理器前置 `deniedByRole()` 拒绝
  - `ingress` 实际没有写操作（只读 `apps.caddy.routes`），策略由 `mutateRole: admin` 修正为 `readonly`
  - **棘轮收紧为 0**：测试断言"非 admin 可打开且写需 admin 的页面，未接门数量 = 0"
  - `logs` / `terminal` / `users` 为 `minRole: admin`，由 shell 门覆盖
- **`filesystems` 页面级权限接线**：`createFs`/`destroyFs`/`forgetFs`/`removeDevice`/`removeMissingDevice`/`evacuateDevice`/`onlineDevice`/`offlineDevice` 全部前置 `deniedByRole()`，Create/Destroy/Forget 按钮 `disabled` + 原因 tooltip
- **产品文档重写**：`README.md`、`INSTALL.md`、`FAQ.md`、`UPDATE.md`、`CONTRIBUTING.md` 全部按 ATNAS 重写

### 已验证

- `cargo fmt --all -- --check` → rc=0
- `cargo test --workspace --all-targets --no-fail-fast` → **1540 passed / 0 failed**（10 个 target），WSL2 Ubuntu 24.04
- `npm run check` → `svelte-check found 0 errors and 0 warnings`
- `npx vitest run` → **51 files / 436 tests passed**

### 已知问题

三个发布阻断项中两个已解决（更新源、遥测），剩余：

- **二进制缓存**仍是 `nasty.cachix.org` —— 需先建 ATNAS 自己的 cache 并配签名密钥
- 代码内品牌标识符（crate 名、`services.nasty`、`#nasty`、`/var/lib/nasty`、`nasty_session` cookie、localStorage 键、nftables 表名，以及 WebUI 内残留文案与外部链接）未全部改名 —— 破坏性变更，方案见 REBRAND.md B 节

详见 [atnas/REBRAND.md](atnas/REBRAND.md)。

### 安全风险状态

| 编号 | 严重度 | 摘要 | 状态 |
|---|---|---|---|
| R1 | 高 | `system.ssh.*` 缺 root 等价门 —— scoped Admin token 可写入 `/root/.ssh/authorized_keys` | ✅ 已修复（6 个新测） |
| R1b | 高 | 授予 root 访问的操作，审计只留一个字段，无法取证 | ✅ 已修复（2 个新测） |
| R2 | 高 | 授权裁决无集合级断言 | ✅ 已修复（集合级守卫 + `x-nasty-access` 机器可读访问级别） |
| R3 | 中 | 会话令牌明文落盘（API token 反而做了哈希） | ✅ 已修复（2 个新测） |
| R4 | 中 | 变更审计只留一个字段（R1b 之外的通用情况：网络/防火墙/设置变更） | 开放 |

详见 [atnas/RISK-REGISTER.md](atnas/RISK-REGISTER.md)。

### 未执行

- 7 个 `checks.x86_64-linux.*` NixOS VM 测试（WSL 内尚未安装 nix；`/dev/kvm` 已确认可用）
- 全部硬件验证：bcachefs 真盘操作、SATA 热插拔、IOMMU 分组、vfio-pci 直通、SR-IOV
- 浏览器 E2E（基线本身不存在 Playwright）

---

## 基线

`897e3a78` — Merge pull request #1102 from doctatortot/fix/serde-json-rustsec-2026-0649（2026-12-07）。
此前的历史见 [docs/upstream/CHANGELOG-NASty.md](docs/upstream/CHANGELOG-NASty.md)。
