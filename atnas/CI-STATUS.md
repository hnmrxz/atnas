# ATNAS CI 状态（GitHub Actions）

> 本文只记录**本仓库**（`hnmrxz/atnas`）的真实运行：跑什么、什么卡住合并、每个 workflow 最近一次的结果、以及 ISO 发布与启动验证。
> 每个结论后面都跟一个 `gh run view <id>` 能打开的 run。数字与结论以本文为准，[PROJECT.md](PROJECT.md) §5 引用本文而不另写一套。

---

## 1. 结论

- `main` **受保护**：只能通过 PR 合并（ruleset `protect-main-via-pr`），6 个必需检查全绿才可合，`enforce_admins` 开启、`strict` 开启（分支必须基于最新 `main`）。
- **合并后 `main` 上的 push 会真实触发运行**：CI / Security / Integration / Nix engine build 四道都在。最近一次合并（`40440731`，PR #45）四道全部 success —— CI `48924709162`、Security `48924709189`、Nix engine build `48924709209`、Integration `48924709270`（含 `bcachefs smoke (NixOS test)`）。
- 发布链只在 **`workflow_dispatch`** 上：`v0.1.4` 的三份 release 由 `Build ATNAS installer ISO` 产出，产物已做过启动验证（见 §5）。
- 浏览器 E2E 门禁（`smoke-e2e` **86** / `smoke-interactions` **75** / `smoke-desktop` **347 断言 35 流程**，
  A23–A30 加入后）已经进了 `browser-e2e.yml`：`harness` + `hermetic` 在 PR 上跑，`appliance` 为
  dispatch-only 真机模式。**本台账不宣称"已在 CI 里跑绿"** —— 该 workflow 的第一批 PR 运行见 §6.1；
  真机门禁仍需要一台 GitHub runner 连得到的设备。仍缺的东西见 §6。

---

## 2. 跑什么

| workflow | 触发 | 作用 | 必需检查 | 最近一次 |
|---|---|---|---|---|
| **CI**（`ci.yml`） | PR、push `main`、dispatch | 引擎 fmt/clippy/test、WebUI check、`npmDepsHash` 新鲜度、安装器模板与 wrapper 形状、Live-system 安装器包 | Engine / WebUI / npmDepsHash / Live-system installer package 四项 | `48905609599` ✅ |
| **Security**（`security.yml`） | PR、push `main`、每周 cron、dispatch | `cargo-deny`（漏洞/许可/来源）、`npm audit`、`cargo-geiger`（unsafe 记账） | cargo-deny / npm audit | `48905609639` ✅ |
| **Integration**（`integration.yml`） | push `main`（总是）、PR（仅 `nixos/**`、`engine/**`、`webui/**`、`flake.nix`、`flake.lock` 变动时）、dispatch | bcachefs NixOS VM 测试 + aarch64 包推送 Cachix | 否（有 path 过滤） | `48905609610` ✅ |
| **Nix engine build**（`nix-engine-build.yml`） | PR、push `main`；dispatch | 沙箱可见性门禁：引擎在 Nix 构建环境里真的能编过 | 否 | `48905609702` ✅ |
| **Build ATNAS installer ISO**（`build-iso.yml`） | 仅 dispatch | 三段式：解析 tag → 逐架构构建/校验/上传 → 发布 `SHA256SUMS` 与 release 说明 | 否 | `48895907821` ✅（`v0.1.4`） |
| **Lanzaboote qualification**（`lanzaboote.yml`） | PR（仅 `flake.nix`/`flake.lock`/`nasty-secure-boot.nix` 等路径）、dispatch | Secure Boot 构建 + 启动链资格检查（x86_64 与 aarch64 两个矩阵） | 否 | `48811155675` ✅ |
| **ncdu package smoke**（`ncdu.yml`） | PR（仅 `nixos/modules/nasty.nix`、`flake.*`）、dispatch | Nix 打包冒烟（x86_64 + aarch64） | 否 | `48811155634` ✅ |
| **Media browser regression**（`media-browser.yml`） | PR（`media-*`、`share/**`、`tests/media-browser/**`）、dispatch | 真 Firefox（含 Android 模拟器）媒体预览回归 | 否 | **从未运行** |
| **Browser E2E**（`browser-e2e.yml`） | PR（仅 `webui/**`、`atnas/scripts/**`、`engine/**`、`nixos/**`、`flake.nix`、`flake.lock`、本文件）、dispatch | `harness`：跨平台浏览器发现（`scripts/lib/browser.mjs`）+ 三个门禁 `node --check`；`hermetic`：runner 上 `cargo build -p nasty-engine` → WebUI 构建 → `scripts/e2e-stack.mjs` 服务静态文件并反代 `/api`+`/ws`、seed 管理员 → 三个门禁走真 CDP，artifacts 收 gate stdout / 每 flow 失败明细 / 截图 / `browser-console.log` / engine+stack 日志；`appliance`（`dispatch -f appliance=true`）：对真机跑三个门禁，未配置就红 | 否 | **从未运行** |
| **Weekly nixpkgs bump**（`nixpkgs-bump.yml`） | 每周一 05:00 UTC cron、dispatch | 自动提 nixpkgs 升级 PR | 否 | **从未运行** |
| **Track Stars**（`star-tracker.yml`） | 每日 00:00 UTC cron、dispatch | 记录 star 历史 | 否 | **从未运行** |

> "从未运行"是事实而非故障：这三个 workflow 的触发条件（特定路径的 PR、周任务、日任务）在仓库建立后都还没命中过。

---

## 3. 什么卡住合并（实测）

`gh api repos/hnmrxz/atnas/branches/main/protection`：

| 项 | 值 |
|---|---|
| `required_status_checks.strict` | `true`（分支必须先 rebase/merge 最新 `main`） |
| 必需检查（6 个） | `Engine (fmt, clippy, test)`、`WebUI (svelte-check, build)`、`npmDepsHash freshness`、`Live-system installer package`、`cargo-deny (advisories, licenses, sources)`、`npm audit (webui)` |
| `enforce_admins` | `true`（管理员同样受约束） |
| 强制 PR | ruleset `protect-main-via-pr`：`pull_request`（0 个必需批准）、禁止删除分支、禁止非快进推送 |

**为什么 Integration 不在必需检查里**：它有 path 过滤（只在碰 `nixos/`、`engine/`、`webui/`、`flake.*` 的 PR 上跑），所以不能被做成"每个 PR 都必过"。它是**合并后必跑**的集成证据，不是合并前的闸门。纯文档 PR（例如 `#44`）只跑 CI + Security，这是预期行为。

---

## 4. 最近一次结果（`main` @ `40440731`，2026-12-12T03:22Z）

> 上一版本这里记的是 `25284de1`（run `48905609599` 那一批）。`40440731` 是 PR #45 的合并提交，
> 也是本条目的核对基准：**下面的 run id 全部指向这个 SHA**，可用 `gh run view <id>` 复核。

| workflow | run id | 结论 | 耗时 |
|---|---|---|---|
| CI | `48924709162` | ✅ success | — |
| Security | `48924709189` | ✅ success | — |
| Integration | `48924709270` | ✅ success | — |
| Nix engine build | `48924709209` | ✅ success | — |
| Browser E2E | — | ⬜ 未在 `40440731` 上跑过：该 workflow 由本批次 PR 引入，运行记录见 §6.1 | — |

CI `48924709162` 的 job 结论：`Engine (fmt, clippy, test)` ✅、`WebUI (svelte-check, build)` ✅、
`npmDepsHash freshness` ✅、`Installer template canonical shape…` ✅、`Installer wrapper-lock shape stable…` ✅、
`Live-system installer package` ✅、`Installer dry run (full wrapper evaluation)` **skipped**（按默认输入跳过，见 §6）。
Integration `48924709270` 的两个 job：`bcachefs smoke (NixOS test)` ✅、`Build & push aarch64 packages to Cachix` ✅。

### 4.1 同一 SHA 上的本地 T1 复跑（2026-12-12，WSL2 Ubuntu 24.04 / Node 22 语义）

`40440731` 上实际执行、用于核对 [PROJECT.md](PROJECT.md) §5 的数字：

| 命令 | 结果 |
|---|---|
| `npx vitest run`（`webui/`） | **157 files / 2594 tests passed**，89.4 s |
| `npm run check` | `svelte-check found 0 errors and 0 warnings` |
| `cargo test --workspace --all-targets`（`engine/`，cargo 1.99.1） | **2141 passed / 0 failed，10 个 target**：engine 811、system 494、storage 203、sharing 199、apps 181、backup 129、common 51、metrics 43、vm 28、snapshot 2 |

结论：PROJECT.md §5 的 T1 数字**在 `40440731` 上逐条复现**，此前只是没有标注 SHA；本表补上。


---

## 5. ISO 发布与启动验证

**链路**（`build-iso.yml`，三段，任一环不成立就拒绝出 ISO）：

1. `release-meta`：从 `engine/Cargo.toml` 读版本 → 推导 tag `vX.Y.Z` → 证明该 tag **存在**且**解析到被构建的 commit** → 不存在则创建 release。理由：安装器在目标机上渲染 `nasty.url = github:hnmrxz/atnas/v<version>`，tag 不存在会让全新安装死在 GitHub API 422。tag 不指向本次 commit 也一样拒发（ISO 会宣传一个与镜像内容不同的 tag）。
2. `build-iso`（matrix x86_64 / aarch64）：构建 → 校验 → 命名 → checksum → 上传。校验项：
   - 体积 ≥300 MB（闭包没缺）；**< 2,000,000,000 B**（GitHub release 资产上限 2 GiB，镜像按单资产设计）；≥1.6 GB 只警告。
   - ISO 9660 PVD 的 volume size（扇区）必须等于文件大小 / 2048。
   - 逐架构检查启动菜单文件：x86_64 携带 grub **和** isolinux，aarch64 **只有 grub**（旧校验把"缺 isolinux"一律当失败，误杀过合法的 aarch64 镜像；现在按架构判断）。
   - 上传后重新读取 release 资产的字节数，与本地文件比对。
3. `publish`：从**实际上了 release 的资产**生成 `SHA256SUMS` 与 release 说明正文。

**`v0.1.4` 的产物**（tag `v0.1.4` → `39ec5563`；构建 run `48895907821` ✅ 45m46s）：

| 资产 | 大小 | SHA256（截断） |
|---|---|---|
| `atnas-installer-x86_64.iso` | 1,401,028,608 B | `5824d25a…ff441` |
| `atnas-installer-aarch64.iso` | 1,346,760,704 B | `66b85c89…d4ed16` |
| `SHA256SUMS` + 每资产 `.sha256` | — | — |

每个架构**一个资产**，不拆分：镜像按 2 GiB 上限设计，上限本身在工作流里断言。

**启动验证（人工，2026-12-12）**：

```
下载已发布资产 → sha256 与发布值逐字节一致（5824d25a…ff441）
qemu-system-x86_64 -cdrom atnas-installer-x86_64.iso -boot d -display none
→ isolinux 菜单：            ATNAS / ATNAS v0.1.4 Installer
→ 回车后内核与 initrd 从 ISO 内加载：
   Loading /boot//nix/store/…-linux-6.18.63/bzImage... ok
   Loading /boot//nix/store/…-initrd-linux-6.18.63/initrd...ok
→ 屏幕（VGA 截图，非串口推断）：
   ### Welcome to ATNAS v0.1.4 (x86_64, legacy BIOS) ###
   Run the installer with the "atnas-install" command!
   The installer supports two modes: 1) Entire disk … 2) Single-disk …
   [  OK  ] Started NixOS Installer
   atnas-installer:~#
```

**结论**：发布的 ISO 可启动、能进安装环境、安装命令是 `atnas-install`，界面上没有遗留的上游名称。

**仍然不宣称**：没有实际跑完一次完整安装（没有在虚拟磁盘上执行 `atnas-install`），没有物理硬件认证，aarch64 只验证了镜像结构与卷标、**没有启动过**。

---

## 6. 仍然缺的东西（别写成已完成）

| 缺口 | 现状 | 影响 |
|---|---|---|
| 浏览器 E2E：CI 只覆盖"无存储"那一半 | 新增 `browser-e2e.yml`（见 §2）。PR 命中路径跑 `harness` + `hermetic`：`hermetic` 在 runner 上自己编引擎、建 WebUI、用 `scripts/e2e-stack.mjs` 起静态服务并反代 `/api`+`/ws`、seed 管理员，然后三个门禁走真 CDP，产物（gate stdout、每 flow 失败明细、截图、`browser-console.log`、engine/stack 日志）在 `if: always()` 里上传。`appliance` job 只 `workflow_dispatch -f appliance=true`，缺 `vars.ATNAS_E2E_BASE` 或 `secrets.ATNAS_E2E_PASSWORD` 时**红**并打印缺哪一项（不 skip）。**仍缺**：① runner 上没有 `/fs`/bcachefs，存储类断言只能靠真机；② 唯一真机 `192.168.118.128` 在私网，hosted runner 连不到，真机门禁要 self-hosted runner 才有意义；③ 本 commit 还没有一次 GitHub 运行（本分支不 push、不开 PR）。本地实测见 §6.1 | UI 层"通过"现在有可复现命令、产物与逐条失败明细，但**真机判定仍未在 CI 里跑过一次** —— [RISK-REGISTER.md](RISK-REGISTER.md) R8 |
| installer 完整 dry-run 只在 dispatch | 在 hosted runner 上两次实测耗尽磁盘；已拆成 `installer-dry-run` job（默认 `skipping`） | PR 上只验证 shellcheck / 构建 / `--help` / 两种分区布局；完整求值按需 `gh workflow run ci.yml -f installer_dry_run=true` |
| 没有自有二进制缓存 | `nixos/binary-cache.nix` 仍指 `nasty.cachix.org` | 新装机的包来源仍是上游缓存（issue #11） |
| aarch64 未启动 | 只验证了结构、卷标、启动菜单文件 | 不能宣称 aarch64 可启动 |
| 无物理硬件认证 | 唯一"真机"是一台 VM | A0 硬件门禁（issue #8）仍未闭合 |

### 6.1 浏览器 E2E：这次落地了什么、在哪跑过（实测，2026-12-12）

`browser-e2e.yml` 之前，三个门禁只能用人工命令跑。现在 workflow 里的命令是这些（同一份代码，
本机与 runner 只差"引擎自己编"这一层）：

```bash
# hermetic：本仓库 commit 自建引擎（全新 /var/lib/nasty）+ webui/build + 反代 + seed
node atnas/scripts/e2e-stack.mjs --dist webui/build --port 8080 \
  --seed-password <每轮随机口令> --complete-setup true
node atnas/scripts/smoke-e2e.mjs --base http://127.0.0.1:8080 --password <pw> --out reports/e2e

# 真机（唯一 VM，私网）
node atnas/scripts/smoke-e2e.mjs    --base https://192.168.118.128 --password <pw> --out reports/e2e
node atnas/scripts/smoke-desktop.mjs --base https://192.168.118.128 --password <pw> --out reports/desktop
```

| 目标 | 门禁 | 实测结果 |
|---|---|---|
| 真机 `192.168.118.128` | `smoke-e2e` | `PASS — 86 assertions, 0 failed` |
| 真机 `192.168.118.128` | `smoke-interactions` | `FAIL — 75 assertions in 8 flows, 1 failed, 0 skipped`：`files-menu` 里右键打开的菜单自报"“lost+found”的操作"而不是被点的探针行，`Shift+F10` 打开的那份同样如此（2 条断言） |
| 真机 `192.168.118.128` | `smoke-desktop` | `FAIL —236 assertions in 27 flows, 2 failed, 0 skipped, 0 not implemented (out of scope)`：`readonly-denial` 在 `login as readonly failed: HTTP 401` 处中止（这一条让该 flow 的 19 条断言没跑到；255 = 236 + 19），另 1 条是 `cleanliness` 删不掉那个从未建成的 readonly 探针账号 |
| hermetic（本仓库 commit + `webui/build`） | `smoke-e2e` | `FAIL — 86 assertions, 1 failed`：`/subvolumes` 的 `main` 在固定 2.2 s 等待后还没画出汉字；同一次运行的 `route-subvolumes.png` 里是中文，说明是门禁自己的固定 sleep，不是漏翻 |

三条诚实注记：

1. hermetic 栈**不是**"模拟引擎"：它就是这份 commit 编出来的 `nasty-engine`，静态文件是这份
   commit 的 `vite build`，`/api` 与 `/ws` 原样反代。它不是"更大范围的测试替身"。引擎按真机的
   方式以 root 跑；宿主缺 `nft` 时它会在防火墙初始化处直接退出
   （`firewall initialization failed: spawn nft validation: No such file or directory`），
   所以 workflow 里先装 `nftables` 再启动。
2. `--complete-setup true` 不是为了让断言变绿：全新引擎的 `settings.setup_wizard.completed`
   是 false，WebUI 会留在 `/welcome`，于是每条 route 都变成同一张向导页（第一版实测 6 条失败，
   其中 3 条就是 `aside` 不存在）。真机是装完向导的状态，所以这里把同一份 settings 置为
   `completed: true` —— 向导本身仍由 `smoke-interactions` 从 Help 重新打开来验证（上面那行
   `welcome` flow 的 10 条断言就是它）。
3. hermetic 链路上只跑了 `smoke-e2e`：另外两个门禁要读写 `/fs` 存储，而 runner/WSL 上没有
   bcachefs 池。它们在 workflow 的 `hermetic` job 里照样会跑，存储相关的 flow 由门禁自己
   SKIP 或按真实结果红。

---

## 7. 已关闭的问题与修法（一行一条）

| 曾经的问题 | 修法 |
|---|---|
| 安装器解析 `v0.1.2`，而仓库一个 tag 都没有 → 422、全新安装失败 | tag 由 `engine/Cargo.toml` 推导，必须存在且指向被构建的 commit，否则拒绝出 ISO（`build-iso.yml` 的 `release-meta`） |
| `cargo-deny` 红：5 个真实 RustSec 漏洞（全在 `lettre` 0.11.24） | 升级 `lettre` 0.11.26（连带 `email-encoding` 0.4.4） |
| yanked 警告 | `pin-project-lite` 0.2.17 → 0.2.19 |
| hosted runner 磁盘耗尽，`Live-system installer package` 必红 | 把完整 dry-run 拆成 dispatch-only 的 `installer-dry-run`；PR 上保留轻量校验 |
| aarch64 镜像因缺 isolinux 被误判失败 | 按架构检查启动菜单：isolinux 只属于 x86_64 |
| isolinux 修复脚本里的 `$` 被吃掉 → 两个架构的 verify 同时失败 | 修转义后重跑通过（`39ec5563`） |
| WebUI 在 Node 22 上因缺 `Intl.DurationFormat` 失败 | 按运行时能力分支：有 API 必须本地化，没有则走文档化的 ASCII 回落 |
| "直推 `main` 不产生运行" | 已不是缺陷：`main` 强制走 PR，每个合并提交都是 merge commit，push 运行正常产生（最近一次四道全绿） |
| 同一 ref 上 dispatch 会取消正在跑的 push 运行 | `concurrency.cancel-in-progress: true` 仍然如此：想要「某次合并的 push 运行」就不要同时 dispatch；想要「某个 SHA 必定完整的一次运行」就 dispatch 并接受它取消 push 运行 |

---

## 8. 复现一次运行

```bash
# main 上任意提交：dispatch 一次完整 CI（执行完整 job 集，不是空跑）
gh workflow run ci.yml --ref main
sleep 10 && gh run list --workflow ci.yml --limit 1 \
  --json databaseId,headSha,event,status,conclusion

# 钉在某个具体 SHA 上：给它打 tag，再用 tag 作为 --ref
git tag -a ci-<sha7> <sha> -m "manual CI on <sha>"
git push origin ci-<sha7>
gh workflow run ci.yml --ref ci-<sha7>

# 完整 installer 求值（会耗尽 hosted runner 磁盘，见 §6）
gh workflow run ci.yml --ref main -f installer_dry_run=true

# 发布 ISO（tag 必须已存在且指向要构建的 commit）
git tag -a v0.1.5 <sha> && git push origin v0.1.5
gh workflow run build-iso.yml --ref v0.1.5
```
