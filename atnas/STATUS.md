# 出口判据（§0）逐条复核

> 计划 §0 的 7 条出口判据，逐条给出**可复核的证据**与**当前结论**。数字的唯一来源是
> [evidence.json](evidence.json)，本页不抄写它们；每条判据下的 run id / 命令 / 文件路径是可以
> 直接点开的，"我认为"不算证据。
>
> 复核日期：**2026-12-13**；此时 `main` 是 `8ac3fc19`（本页所在提交另行注明）。

## 汇总

| # | 判据 | 结论 | 证据 |
|---|---|---|---|
| 1 | 5 个 workflow 在 `main` 上绿（含 Browser E2E） | 🟢 **满足** | CI / Security / Integration / Nix engine build：`b56aec27` 上全部 success；**Browser E2E：`8d07a472` 的 push 运行 `49067800852` success**（push 触发就是这一轮加的），另有 `8ac3fc19` 的 dispatch `49066529977` |
| 2 | 新用户从 README 到可用 ≤15 分钟 | 🟠 **不满足（如实记录）** | README"60 秒开始"覆盖的是下载→写盘→**到安装器界面**；真正装完在无自有缓存时 **15–40 分钟**（[INSTALL.md](../INSTALL.md)、#11）。要满足这条，需要自有二进制缓存或预装镜像 |
| 3 | 应用中心覆盖完整生命周期 | 🟢 **满足** | 安装（模板/Compose/单容器）、更新、卸载（`keep_data` 两个答案）、部署动态（`jobs.list`）、ingress、配额；证据：`APP-STORE.md` + `apps.*` 测试 + 桌面门禁 A10/A11/A31 |
| 4 | 任务中心覆盖 6 类任务，"关窗 ≠ 取消" | 🟢 **满足** | 6 个来源：运维 / 备份 / 快照恢复 / 下载 / 应用部署 / 手机备份（`task-center.ts`）；面板内**没有取消动作**，关闭面板不会触碰引擎作业（关闭 ≠ 取消）。证据：`task-center.test.ts`、#89 |
| 5 | axe 0 critical / serious | 🟢 **满足** | hermetic 运行 `49054543471`：`critical 0, serious 0, moderate 0, minor 0`；`a11y-baseline.json` 的 `rules` 为空 |
| 6 | 文档 0 死链、数字与 evidence.json 一致 | 🟢 **满足** | `node atnas/scripts/check-docs.mjs`：links / anchors / index / numbers / sha 全绿 |
| 7 | 贡献者 30 分钟内跑通测试与 E2E | 🟢 **满足** | 本机实测（暖缓存）：`cargo build -p atnas-engine` **34 s**、`cargo test -p atnas-engine` **45 s**、`npm run check` **14 s**、`npx vitest run` **27 s**、`check-docs` **<1 s**，合计 **约 2 分钟**；冷缓存（首次 `cargo` 依赖 + `npm ci`）按 CI 的 Engine job 规模约 **10–15 分钟**。命令与顺序见 [CONTRIBUTING.md](../CONTRIBUTING.md) |

## 1. 五个 workflow 在 main 上绿

`b56aec27`（2026-12-13）的 push 运行：

- CI：success
- Security：success
- Integration：success
- Nix engine build：success

**Browser E2E 此前只在 `pull_request` 与 `workflow_dispatch` 上运行**，所以"main 上绿"只能靠推断。
本轮给它加了 `push: branches: [main]`（与 PR 相同的路径过滤），先在加之前对 `8ac3fc19` dispatch
了一次（`49066529977`，success），合并后又由 push 自动跑了一次：
**`8d07a472` / run `49067800852` / success**。从此触及 `webui/**`、`engine/**`、`nixos/**`、
`atnas/scripts/**`、`flake.*` 的合并都会在 main 上留下自己的运行记录 —— 这条判据不再依赖推断。

## 2. 新用户 ≤15 分钟：为什么这条不满足

README 的"60 秒开始"是**到安装器界面**的四步（下载、校验、写盘、启动），不是装完。
在移除上游缓存之后（issue #11），ATNAS 的包在目标机本地构建，安装时间从 10–30 分钟变成
**15–40 分钟**。这是真实的取舍：不信任别人的公钥，就要自己付构建时间。

要满足 15 分钟，需要下列之一，且都属于**基础设施**而不是代码：

1. **ATNAS 自有二进制缓存上线**（`atnas.binaryCache.*` + CI 的 `vars.ATNAS_CACHIX_CACHE`
   / `secrets.CACHIX_AUTH_TOKEN` 齐备），并预热一次发布 —— 这是改动最小的一条，见 §2.1；
2. **ISO 内置签名本地缓存**：CI 为每次构建生成临时签名密钥，把 appliance 闭包 `nix copy` 进 ISO，
   安装器只信任这一把公钥。能离线装、也不依赖外部账号，但 ISO 体积与构建复杂度上升；
3. **发布"已装好"的磁盘镜像**：安装变成 dd，代价是发布资产显著变大，且牵涉再分发/合规问题。

在任一落地之前，这一条**记作不满足**，而不是把安装时间从文档里删掉。

### 2.1 测量安装时间的尝试（如实记录，含失败）

想用现成 VM（`192.168.118.128`）量一次"装一遍要多久"，命令是：

```bash
nixos-rebuild switch --flake github:hnmrxz/atnas#atnas
```

**76 秒后失败**，错误是 `The 'fileSystems' option does not specify your root file system`：
`nixosConfigurations.atnas` 是**给安装器用**的配置，磁盘布局由 `/etc/nixos` 的硬件配置提供；
从外面直接构建它，等于拿一份没有根文件系统的配置求值。真正的安装路径是安装器写好
`/etc/nixos` 后再切换，所以**这个测法不成立**，不是"安装只要 76 秒"。

要拿到真实数字，需要在**可擦除的磁盘/虚拟盘**上跑一次完整安装并计时（连同 `/etc/nixos` 生成），
或者等自有缓存上线后量"热安装"。在那之前，15–40 分钟是**基于构件的估计**（引擎 Rust 构建 +
WebUI `npm ci`/`vite build` + bcachefs-tools C 构建 + 系统闭包），不是实测值 —— 这一点也必须
写清楚，否则又会变成"看起来测过"。

## 3. 应用中心

能力面见 [APP-STORE.md](APP-STORE.md) §一；验收证据分三层：

- 引擎：`apps.template.install/update`、`apps.compose.install/update/remove`、`apps.remove(keep_data)`、
  `jobs.list` 的单元测试；
- 浏览器：桌面门禁 A10（模板向导评审显示端口与数据位置）、A11（详情抽屉 + 数据位置）、
  A31（卸载两个答案，取消后应用仍在 `apps.list`）；
- 文档：`APP-STORE.md` §五 写明两条卸载路径的语义与"两次确认"的理由。

## 4. 任务中心

`webui/src/lib/task-center.ts` 的 `TaskSource` 正好 6 个：`operations`、`backups`、`snapshots`、
`downloads`、`app-deploy`、`photo-backup`。手机备份是最后一个加入的（#89），并且**如实**只显示
"最近一次运行"，不声称进度 —— 因为引擎侧没有手机备份的 job 对象。

"关窗 ≠ 取消"在面板里是**结构性**成立的：面板没有取消按钮，关闭它只是隐藏 UI；引擎作业的
生命周期由各自的 RPC 管理。这一点由 `task-center.test.ts` 的模型测试与 `TaskCenter.test.ts`
的渲染测试共同覆盖（面板不渲染任何 cancel 动作）。

## 5. axe

`atnas/a11y-baseline.json` 的 `rules` 为空对象、`totals` 全 0；产生它的运行是 `49054543471`。
门禁仍然对新规则或节点增长失败（`smoke-a11y.mjs` 的 tolerance 表只对"数渲染文本"的规则给余量，
这些规则目前也不存在）。

## 6. 文档与证据

`check-docs` 同时校验：相对链接与锚点、`atnas/README.md` 的文档索引完整性（当前 **17/17**）、
文档里被引用的计数与 `evidence.json` 一致、文档引用的 sha 与 `evidence.json` 的 sha 一致。
它在每个 PR 的 `docs-consistency` job 里跑，也在本地一条命令跑完。

## 7. 贡献者 30 分钟

实测数字见上表；关键点是**不需要 Nix、不需要设备**：引擎与 WebUI 的单元测试、
`check-docs`、以及 hermetic 浏览器门禁（`e2e-stack.mjs` + 三条 smoke）都能在普通 Linux/WSL
上跑。需要真机的只有 `smoke-desktop`（开窗、建目录、装应用向导），这一点写在
[CONTRIBUTING.md](../CONTRIBUTING.md) 与 `CI-STATUS.md` §6.1。

## 仍然不满足 / 无法在本仓库内复核的

| 项 | 状态 |
|---|---|
| 新用户 ≤15 分钟（判据 2） | 不满足，原因与两条出路见上 |
| 判据之外但与发布相关：完整安装到磁盘、aarch64 启动、物理硬件协议 | 未验证（[HISTORY.md](HISTORY.md) 的"明确未做"清单） |
| #12 的升级/回滚演练日志、#8 的硬件靶机报告 | 需要真机，未做 |
| bcachefs-tools pin（R18） | 落后上游 v1.40.1，需独立 re-pin PR |
| SES 机框定位（上游 #374） | 未移植，需要 SES 硬件验收 |
