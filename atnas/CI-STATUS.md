# ATNAS CI 台账（GitHub Actions）

> 本文只记录**本仓库**（`hnmrxz/atnas`）的 GitHub Actions 真实运行。
> 目的：让"CI 绿了"这句话可以被别人复核 —— 每个结论后面必须有一个 `gh run view <id>` 能打开的 run。
>
> 维护责任：每次推送后追加一行；`PROJECT.md` §6 引用本表的结论，不另写一套说法。

---

## 1. 必须先知道的一个缺陷：**push 事件从未投递**

## 1. 先知道的两件事：**直推不产生运行**，以及**dispatch 会取消同 ref 的 push 运行**

### 1.1 `git push` 到 `main` 没有产生过运行（合并提交却产生）

| 观察 | 命令 | 结果 |
|---|---|---|
| 仓库自建立（2026-12-10）以来，`actions/runs` 累计条数 | `gh api repos/hnmrxz/atnas/actions/runs --jq .total_count` | **0**（在 2026-12-11 第一次手动 dispatch 之前） |
| 2026-12-10 至 2026-12-11T04:01Z 期间 `main` 上的多次 `git push` 是否产生运行 | `gh api "repos/hnmrxz/atnas/actions/runs?event=push"` | **0 条** |
| push 本身是否送达 | `gh api "repos/hnmrxz/atnas/events"` | `PushEvent` **正常存在** |
| 2026-12-11T04:34Z 直推 `e6f49815` 到 `main` 后 | `gh run list`（+20s / +2min / 之后多次） | **没有任何** `CI`/`Integration`/`Security` 运行 |
| `pull_request` 事件是否正常 | 见 §2 | **正常**，job 真实执行 |
| `workflow_dispatch` 是否正常 | run `48714267082`（`ncdu package smoke`） | **正常，success** |
| **合并 PR #23 产生的 push 提交 `11b93a09`** | `gh api "repos/hnmrxz/atnas/actions/runs"` | ✅ **push 运行出现了**：`CI` `48720784495`、`Security` `48720784385`、`Integration` `48720784384`、`Nix engine build` `48720784618` |
| Actions 是否被禁用 | `gh api repos/hnmrxz/atnas/actions/permissions` | `{"enabled":true,"allowed_actions":"all"}` —— 未禁用 |
| 10 个 workflow 的 state | `gh workflow list --all` | 全部 `active` |

**结论（修订过一次，别引用旧版本）**：早先这里写的是"`push` 触发从未投递"，并据此推断
`push: branches: [main]` 是死代码。**这个结论被自己的后续观察推翻了**：由 GitHub 自己生成的
合并提交（`11b93a09`）**确实产生了 push 运行**。所以：

- 能确认的是：**本机 `git push`（`ATNAS <atnas@local>` 作为 committer）多次推送没有产生运行**；
- 同样确认：**合并 PR 产生的 push 提交会产生运行**；
- **未能查明机制**。候选解释（均为推测，未验证）：提交身份无法归属到 GitHub 账号、
  或者该仓库早期 push 与事件投递之间的某种 GitHub 侧状态。**不要把推测写成结论。**
- 因此 §4"缺口"里这条改为"**直推不产生运行**"，而不是"push 触发完全不可用"。

### 1.2 dispatch 会取消同一 ref 上正在跑的 push 运行

`ci.yml` 的 `concurrency` 是 `group: ci-${{ github.ref }}` + `cancel-in-progress: true`。
`push` 与 `workflow_dispatch` 的 `github.ref` 都是 `refs/heads/main`，所以：

> **实测**：合并 #23 后立刻 `gh workflow run ci.yml --ref main`，结果 dispatch 运行
> `48720812185` 把合并产生的 push 运行 `48720784495` **取消**了（该 run 的结论就是 `cancelled`）。

要拿到"某次合并的 push 运行"，**不要同时 dispatch**；要拿到"某个 SHA 的必定完整的一次运行"，
就用 dispatch 并接受它取消 push 运行。两者取其一，不要指望两次都留档。

**给任意 `main` SHA 拿到一次真实运行的办法**（不是空跑：执行的是完整 job 集）：

```bash
# ci.yml 的 workflow_dispatch（本仓库可直接指定 SHA 的入口）
gh workflow run ci.yml --ref main
sleep 10 && gh run list --workflow ci.yml --limit 1 \
  --json databaseId,headSha,event,status,conclusion

# 如果一定要钉在某个具体 SHA 上：给它打 tag，再用 tag 作为 --ref
git tag -a ci-<sha7> <sha> -m "manual CI on <sha>"
git push origin ci-<sha7>
gh workflow run ci.yml --ref ci-<sha7>

# 要跑完整 installer 求值（会耗尽 hosted runner 磁盘，见 §4）：
gh workflow run ci.yml --ref main -f installer_dry_run=true
```

---

## 2. 运行台账

> 追加规则：一次推送 / 一次 dispatch 一行。`headSha` 必须是**那一次被检查的提交**，不能是"差不多同时"的提交。

| run id | workflow | 事件 | headSha | 结论 | 说明 |
|---|---|---|---|---|---|
| `48714267082` | ncdu package smoke | workflow_dispatch | `9b089d2` | ✅ success | 首次证明 Actions 可用（x86_64 + aarch64 两个 matrix job 都真实构建了 ncdu） |
| `48714515970` | CI | pull_request | `501cb1a` | ❌ failure | 首个 PR 运行。`npmDepsHash`/`Installer template`/`Installer wrapper-lock` ✅、`Engine` ✅、`WebUI` ❌、`Live-system installer package` ❌ |
| `48714515941` | Security | pull_request | `501cb1a` | ❌ failure | `npm audit` ✅、`cargo-geiger` skipped（PR 上不跑）、`cargo-deny` ❌ |
| `48715404184` | CI | pull_request | `224d6a0` | ❌ failure | `cargo-deny` 转绿、`npmDepsHash`/`template`/`wrapper-lock` ✅；`WebUI` 仍 ❌（Node 22 无 `Intl.DurationFormat`）；installer 仍在 422 |
| `48716319438` | CI | pull_request | `f4d43aa` | ❌ failure | **5/6 job 绿**：`Engine` ✅（5m28s）、`WebUI` ✅、`npmDepsHash` ✅、`Installer template` ✅、`Installer wrapper-lock` ✅；只剩 `Live-system installer package` ❌ —— 已不是 422，而是 `error: write of 65536 bytes: No space left on device`（dry-run 期间，约 8 分钟后） |
| `48716319506` | Security | pull_request | `f4d43aa` | ✅ success | `cargo-deny` ✅（`lettre` 0.11.26 后零漏洞）、`npm audit` ✅ |
| `48717688877` | CI | pull_request | `34cf595` | ❌ failure | 先回收约 26 GB 无用的预装 SDK（日志内 `free_before_kb=86G` → `free_after_kb=112G`）后，dry-run 仍在约 3.5 分钟后 `No space left on device`。据此把 dry-run 拆成 dispatch-only 的独立 job（见 §3） |
| `48719570512` | CI | pull_request | `9b32e61` | ✅ **success** | **PR 门禁全绿**：`Engine` 4m52s、`WebUI` 1m35s、`npmDepsHash` 28s、`Live-system installer package` 45s（拆出 dry-run 后）、`Installer template` 5s、`Installer wrapper-lock` 38s；`installer-dry-run` 按设计 `skipping` |
| `48719570498` | Security | pull_request | `9b32e61` | ✅ success | `cargo-deny` 43s、`npm audit` 15s |
| `48720784495` | CI | **push** | `11b93a09` | ⚠️ cancelled | **合并 #23 产生的 push 运行**（第一节 1.1 的关键反例：push 运行确实会出现）。被随后立刻 dispatch 的 `48720812185` 取消（§1.2） |
| `48720784385` | Security | **push** | `11b93a09` | ✅ success | 合并产生的 push 运行 |
| `48720812185` | CI | workflow_dispatch | `11b93a09` | ✅ **success** | **`main` 最新 SHA 的完整真实运行**：6 个 job 全绿，`installer-dry-run` 按默认输入 `skipping` |

### 这一轮从红色里查出来的两个**真实**缺陷

它们不是"CI 配置问题"，是仓库里真实存在的 bug —— 记在这里，避免下一轮又把它们当噪声重跑一遍。

**（1）`Live-system installer package` —— 安装器指向一个不存在的 tag**

```
error: … while fetching the input 'github:hnmrxz/atnas/v0.1.2'
error: unable to download 'https://api.github.com/repos/hnmrxz/atnas/commits/v0.1.2': HTTP error 422
       {"message":"No commit found for SHA: v0.1.2"}
```

`flake.nix` 用 `nasty-version`（= `engine/Cargo.toml` 的 `0.1.2`）渲染 wrapper 的
`nasty.url = "github:hnmrxz/atnas/v<version>"`，但**仓库里一个 tag 都没有**。
影响面不止 CI：`INSTALL.md` 那条 `INSTALLER_REF=v0.1.2` 的安装命令**在真实设备上同样会失败**。
→ **已修**：`v0.1.2` 已发布，`build-iso.yml` 构建前校验 tag 存在且指向被构建的 commit；
安装器 ISO 见 Releases（资产名 `atnas-installer-<arch>.iso`）。

**（2）`cargo-deny` —— 5 个真实的 RustSec 漏洞**

```
error[vulnerability]: Path traversal in `FileTransport::read` allows reading emails outside of its directory
error[vulnerability]: Quadratic conversion of line endings allows denial of service
error[vulnerability]: Predictable MIME boundaries on `wasm32-unknown-unknown` allow MIME part injection
error[vulnerability]: CR and LF in custom header names allow header injection
error[vulnerability]: Line breaks in SMTP command arguments allow SMTP command injection
```

全部来自 `lettre 0.11.24`（`nasty-system` 的发信依赖）。**不是误报，也不能靠 ignore 关掉** ——
`lettre 0.11.26` 已发布修复，做一次 patch 升级即可。

---

## 3. 本轮对 CI 的改动（都是让门禁**真的能判定**，不是让它变绿）

| 改动 | 文件 | 为什么 |
|---|---|---|
| 给 `ci.yml` 加 `workflow_dispatch`（含 `installer_dry_run` 开关） | `.github/workflows/ci.yml` | 本仓库拿不到 push 运行，没有手动入口就等于没有 CI |
| installer dry-run 指到当前 checkout | `.github/workflows/ci.yml`、`nixos/installer.sh` | 原来解析 `v0.1.2` tag：要么验证"上一个发布"而不是本次提交，要么直接 422 失败。新增 `NASTY_INSTALL_NASTY_FLAKE_URL`（仅在测试时设置，真实安装绝不可设） |
| **把 dry-run 拆成 dispatch-only 的 `installer-dry-run` job** | `.github/workflows/ci.yml` | 它在 hosted runner 上**耗尽磁盘**（两次实测，见 §2：`48716319438` 与 `487175…`/`48717688877`，其中后者已先回收 26 GB 仍失败）。留在 PR 门禁里只会让每一轮都红，且红的原因与代码无关。拆出后：`Live-system installer package`（shellcheck / 构建 / `--help` / 两种分区布局）继续**必过**；完整求值改为按需执行 `gh workflow run ci.yml -f installer_dry_run=true` |
| `lettre` 0.11.24 → 0.11.26（连带 `email-encoding` 0.4.3 → 0.4.4） | `engine/Cargo.lock` | 消掉 5 个 RustSec 漏洞 |
| `pin-project-lite` 0.2.17 → 0.2.19 | `engine/Cargo.lock` | 消掉 yanked 警告 |
| WebUI 时长期望按运行时能力分支 | `webui/src/lib/format.i18n.test.ts`、`webui/src/lib/operations.test.ts` | 23 条断言要求中文时长词，但它们依赖 `Intl.DurationFormat`（V8 12.9 / Node 23+），而**仓库声明的工具链是 Node 22**（`atnas/ENVIRONMENT.md`）。两条分支都钉住：有 API 必须本地化，没有必须走文档化的 ASCII 回落 |

**本地等价的验证**（在 WSL2 Ubuntu 24.04 上跑，命令与 CI 相同）：

```
cargo fmt --all -- --check                 → rc=0
cargo test --workspace --all-targets       → 2141 passed / 0 failed（10 个 target）
cargo deny check                           → advisories ok, bans ok, licenses ok, sources ok
npm run check                              → svelte-check found 0 errors and 0 warnings
npx vitest run                             → 142 files / 2341 tests passed（在 521f0c0d 上重测）
```

---

## 4. 仍然缺的东西（别写成已完成）

| 缺口 | 现状 | 需要谁 |
|---|---|---|
| **直推 `main` 不产生运行** | 合并提交会产生运行（§1.1）；本机 `git push` 不会。机制未查明，不作结论 | GitHub 支持；在此之前一律走 PR |
| 浏览器 E2E 不在 CI | `smoke-e2e` / `smoke-interactions` / `smoke-desktop` 需要真机 + 口令 | 自托管 runner 或在 `nixos/tests` 内跑（见 `RISK-REGISTER.md` R8） |
| **installer 完整 dry-run 在 hosted runner 上跑不完** | 磁盘不够（两次实测）；已拆成 dispatch-only job | 更大的 scratch 盘 / 自托管 runner；在此之前不得声称"dry run 通过" |
| 没有二进制缓存 | `nixos/binary-cache.nix` 仍指 `nasty.cachix.org` | 所有者建 ATNAS Cachix（`REBRAND.md` A3） |
| 没有发布 tag / ISO | **已解决**：`v0.1.2` 已打 tag 并发布安装器 ISO（`atnas-installer-<arch>.iso` + `SHA256SUMS`）。镜像**未在真机验证启动** | 真机冒烟（UEFI/BIOS 各一次）后才能宣称硬件可用 |


---

## v0.1.4 安装器：**已实测启动到安装程序**（2026-12-12）

之前的所有记录都写"未在真机/虚拟机启动过"。这次补上了：

```
下载已发布资产 → sha256 与发布值逐字节一致（5824d25a…ff441）
qemu-system-x86_64 -cdrom atnas-installer-x86_64.iso -boot d -display none
→ isolinux 菜单：            ATNAS / ATNAS v0.1.4 Installer
→ 按回车后内核与 initrd 从 ISO 内加载：
   Loading /boot//nix/store/…-linux-6.18.63/bzImage... ok
   Loading /boot//nix/store/…-initrd-linux-6.18.63/initrd...ok
→ 屏幕（VGA 截图，非串口推断）：
   ### Welcome to ATNAS v0.1.4 (x86_64, legacy BIOS) ###
   Run the installer with the "atnas-install" command!
   The installer supports two modes: 1) Entire disk … 2) Single-disk …
   [  OK  ] Started NixOS Installer
   atnas-installer:~#
```

**结论**：发布的 ISO 可启动、能进安装环境、命令就是 `atnas-install`，界面上**没有** legacy 名称。

**仍然不宣称**：没有实际执行一次完整安装（没有在虚拟磁盘上跑完 `atnas-install`），没有物理硬件认证，aarch64 未启动过（只验证了镜像结构与卷标）。