# ATNAS CI 状态（GitHub Actions）

## 最新（2026-12-17）：PR #133 candidate — UI v3.5 P0/P1/P2 进展与 v0.1.6 ISO

> 本节是 `atnas/ui-v2-shell` PR candidate 的最新状态；`main` 仍为 `50ed57da`（未包含 UI v3.x）。以下旧章节保留为历史快照。

- 分支 HEAD：`072ee824`（R214 文档）；发布树 **`e2848321` = v0.1.6**（tag `v0.1.6` 已推送）。
- **P0 完成**：
  - hermetic 依赖健康治理：Caddy admin fixture (`atnas/scripts/hermetic-caddy.mjs`) + 真实 `atnas-metrics` 启动 + engine JSON `/health` 契约 + 启动前 `hermetic-health.mjs`；`hermetic-services.test.ts` 6 条。
  - Files 零 Skip：独立 `/fs/atnas-e2e-fixture`（稳定目录名 + `touch -d 2026-01-01T00:00:00Z` 固定 mtime）；`smoke-files-business.mjs` **37 assertions / 0 failed**（mkdir/upload/browse/content edit/chmod+deny/rename/copy/move/archive/extract/batch rename/trash restore+purge/cleanup baseline）；`smoke-interactions` **79 assertions / 9 flows / 0 failed / 0 skipped**（files-menu/files-view-toggle/delete-undo）。R199 修复 ZIP 解压后台任务 `/proc/self/fd` 失败 → `openat/mkdirat/fstatat` pinned-parent 调用；CI `50001480739` fmt/clippy/test 通过。
  - 9 张环境健康后视觉基线已审查更新；手动 Browser E2E run `50015218947`（328c566f）**SUCCESS**；PR Browser E2E run `50018736787`（f384b51f）**SUCCESS**（harness + hermetic axe/visual 13/13；real appliance Skipped 不计）。此前 `50017070071`（e2848321）attempt 1 在 cleanliness 的 `setup_wizard` 恢复偶发 `os error 2`，已被后续 push 取消，不代表通过。
- **HEAD f384b51f 最新 workflow**：CI `50018735480` **Success**；Security `50018735241` **Success**；Browser E2E `50018736787` **Success**（harness + hermetic；real appliance Skipped）；ncdu `50018739515` **Success**；Media `50018735533` / Integration `50018735250` / Nix engine build `50018735314` / Lanzaboote `50018735219` 采集时 in_progress，未计通过。
- **P1 UI（部分）**：R201 Sharing 按共享路径第一层概览 `SharedPathsPanel`（默认 `#paths`、四协议真实 store 聚合、唯一创建共享入口、Guest links 指向 Guest Shares）；R202 Photos 路径不可用恢复三入口（Choose folder/Retry/Open Filesystems）+ 前台限制诚实文案；R208/R209 手机 tabs 与表格修复。
- **P2 真机矩阵**：16 页面/视图 × 7 宽度（1440/1280/1024/820/768/390/375）× 明暗 = **224 张**；修复 Sharing/Settings 手机 tabs 竖排、Disks/Alerts 手机表格竖排并复拍。
- **真机最新证据**：最新 UI 部署后 `smoke-a11y` **30/30 0 违规**；完整 `smoke-desktop`（临时真实 memos 应用 running，随后 stop/remove/清数据，`docker ps -aq`=0）**PASS — 358 assertions / 36 flows / 0 failed / 0 skipped**。
- **v0.1.6 ISO（已发布）**：`Build ATNAS installer ISO` run `50017082876`（ref `v0.1.6` → `e2848321`）**SUCCESS**；Release https://github.com/hnmrxz/atnas/releases/tag/v0.1.6
  - `atnas-installer-x86_64.iso` 1,401,028,608 B — SHA256 `3673bb24a09d096d11387844154f5db99cfba7e50f8bef04eea7339cc57d325a`
  - `atnas-installer-aarch64.iso` 1,347,172,352 B — SHA256 `55902066d6f09382266056bec1812480afc99354f297b8fe7690d50b693ebd79`
  - 另有 `.sha256` 与 `SHA256SUMS`（187 bytes）。
- **HEAD 072ee824 workflows**：CI `50020757918` Success；Security `50020757898` Success；Browser E2E `50020757929` Success；Media browser regression `50020757941` Success；Nix engine build `50020757919` Success；Lanzaboote `50020757886` Success；ncdu `50020757889` Success；Integration `50020758176` in_progress（未计）。
- **仍未完成**：P1 专门业务生命周期（Apps 3 模板/安装失败/更新/卸载保留数据；Storage 专用测试盘 SMART/温度/拓扑/容错/风险/scrub/fsck；Backup/Restore 完整生命周期与哈希报告；Sharing 真实创建/启用/访问/撤销/重载；Users 改密/WebAuthn/删用户/会话撤销/Settings 保存与回滚；Photos 真机多场景上传/暂存恢复；VM 真实生命周期与物理 passthrough）；完整四态矩阵；ISO 资产确认与 PR 最终绿跑。


## 最新（2026-12-16 21:15 北京时间采集）：PR #133 candidate — UI v3.3 R137–R159 + v3.4 R160–R162

> 本节是 **PR candidate**（`atnas/ui-v2-shell`，未合并）的最新状态；`main` 仍为 `50ed57da`，不含 UI v3.x。下面的旧章节保留为历史快照。

- PR #133 HEAD：`3f8783dc`（R161 视觉基线；R160 commit `fa7641c9`；R162 治理文档在其后提交）。代码 HEAD 仍为 `a0f4f8ca`（R158 日志筛选）；`main` `50ed57da`。
- 上一 HEAD `11704e12`（R159）的两次失败与处置：
  - **Browser E2E 49787711717 Failure**（axe 30/30 通过；visual 8/13 超阈值）→ R161 逐张审查 8 张候选（settings light/dark、users dark、375 手机 settings、desktop light/dark、apps/photos light 顶栏 chip 归位），均为 R137/R149/R150/R151/R155 的预期设计变更，无内容缺失/溢出/层级回归 → 经审核只重定这 8 张基线（阈值未动）。
  - **Media browser regression 49787711714 Failure**（Firefox `role-redirects` 等待受限的中间 `/menu` 超时）→ R160 修测试：点击真实 `<a href="/menu">` 后只等待/断言最终 `/portal`、same-document、门户仍可见；产品权限规则未改。
- **HEAD `3f8783dc` 的 runs（2026-12-16 21:15 采集）**：

| workflow | Run ID | 结论 |
|---|---|---|
| CI | [49803886717](https://github.com/hnmrxz/atnas/actions/runs/49803886717) | **Success** |
| Security | [49803880960](https://github.com/hnmrxz/atnas/actions/runs/49803880960) | **Success** |
| Browser E2E | [49803880790](https://github.com/hnmrxz/atnas/actions/runs/49803880790) | **Success**：Browser harness success；hermetic stack（axe + visual）success；real appliance job = **Skipped** |
| Media browser regression | [49803880839](https://github.com/hnmrxz/atnas/actions/runs/49803880839) | **Success**：UI compatibility (firefox) / (chromium) success；Media playback (firefox) / (chromium) success；Firefox on Android 16 = **Skipped** |
| Integration | [49803886209](https://github.com/hnmrxz/atnas/actions/runs/49803886209) | 采集时 **in_progress**（未出结论，不计通过） |
| Nix engine build | [49803880882](https://github.com/hnmrxz/atnas/actions/runs/49803880882) | 采集时 **in_progress**（未出结论，不计通过） |

- 注：R160 单独提交 `fa7641c9` 的 runs（含 Media browser 49803630398）被随后 R161 的 push 以 concurrency 取消，不再引用；以 `3f8783dc` 的 runs 为准。
- **Skipped 如实保留**：Browser E2E real appliance、Firefox on Android 16、Installer dry run、cargo-geiger、aarch64 Cachix 发布（Integration/Nix 尚在运行，完成情况未核）。
- 真机（192.168.118.129）证据：完整 smoke-desktop 在 R157（构建 `a0cda1ba…` R156，真实 memos 临时应用 running，跑完 stop/remove/清数据）→ **PASS 358 assertions / 36 flows / 0 failed / 0 skipped**；R158 构建 `526efe1d…` 部署后真机 smoke-a11y **30/30 0 违规**（R160 仅测试脚本、R161 仅基线 PNG、R162 仅文档，未重新部署/重跑全量 smoke）。
- `npm run check` 0/0、完整 Vitest 175 files / 2783 passed：最后一次运行在 R158；R160 修改的是 `tests/media-browser/`（由 Media browser workflow 验证），R161/R162 无 WebUI 源码改动。
- **R163–R165 进展（HEAD `9b4e855b`，2026-12-16 22:00 北京时间采集）**：R163 `65c6200d` 抽出 `InstalledAppsPanel.svelte`（AppsView）；R164-naming `3b21410d` 日志筛选文案改为「关键词筛选（文本匹配）」；R165 `9b4e855b`（执行任务书 R164 的 FilesView 拆分）抽出 `FilesToolbar.svelte`。commit `9b4e855b` 的 runs：CI [49812331779](https://github.com/hnmrxz/atnas/actions/runs/49812331779) **Success**、Security [49812331798](https://github.com/hnmrxz/atnas/actions/runs/49812331798) **Success**、Browser E2E [49812331833](https://github.com/hnmrxz/atnas/actions/runs/49812331833) **Success**（hermetic axe+visual；real appliance Skipped）、Media browser regression [49812331930](https://github.com/hnmrxz/atnas/actions/runs/49812331930) **Success**（firefox/chromium；Android Skipped）；Integration 49812331762 / Nix engine build 49812331979 采集时 in_progress。真机：R163 构建 `d769da86…` 与 R165 构建 `19d08afb…` 均完整 smoke-desktop **358 assertions / 36 flows / 0 failed / 0 skipped**（真实 memos 运行后清理），a11y 30/30；check 0/0、Vitest 175/2783。拆分仅展示层抽取，状态/RPC/权限/polling owner 未动。
- **R166 进展（HEAD `8c861632` = R166 代码 `cd069670` + 日志 `8c861632`；2026-12-16 22:20 北京时间采集）**：AppsView 向导步骤轨抽出为 `TemplateWizardSteps.svelte`（纯展示；向导状态机/Engine 调用仍在 AppsView）。HEAD `8c861632` 的 runs：CI [49816215216](https://github.com/hnmrxz/atnas/actions/runs/49816215216) **Success**、Security [49816215381](https://github.com/hnmrxz/atnas/actions/runs/49816215381) **Success**、Browser E2E [49816215210](https://github.com/hnmrxz/atnas/actions/runs/49816215210) **Success**（hermetic axe+visual；real appliance Skipped）、Media browser regression [49816215178](https://github.com/hnmrxz/atnas/actions/runs/49816215178) **Success**（firefox/chromium；Android Skipped）；Integration 49816215397 / Nix engine build 49816215186 采集时 in_progress。真机构建 `eeb2b586…` 完整 smoke-desktop **358/36/0/0**，a11y 30/30；check 0/0、Vitest 175/2783。注：R166 代码单独提交 cd069670 的 runs 被随后日志 push 的 concurrency 取消，以 8c861632 的 runs 为准；3c48fec5 的 Integration/Nix 为 cancelled（被后续 push 取消，不计结果）。
- **R167 进展 + a6013952 六项全绿（2026-12-16 23:55 北京时间采集）**：R167（commit 见 git log，部署构建 `bb9c10ca…`）AppsView 抽出 `AppsCatalogToolbar.svelte`（Install App + Catalogue/Runtime 切换 + catalogue 搜索框；view.tab/view.search/向导/RPC 仍归 AppsView）；check 0/0、Vitest 175/2783、真机 a11y 30/30、完整 smoke-desktop **358/36/0/0**（真实 memos 运行后清理）。
- **HEAD `a6013952`（docs）六条 workflow 最终全部 Success**：CI、Security、Browser E2E、Media browser regression、Integration、Nix engine build 均 completed/success（此前记录的 Integration/Nix in_progress 已跑完；`a6013952` 的树包含 R166 全部代码）。R167 的 runs 以推送后新 HEAD 为准。
- **R167 的 runs（HEAD `e9e24868`，2026-12-17 00:05 北京时间采集）**：CI [49839129125](https://github.com/hnmrxz/atnas/actions/runs/49839129125) **Success**、Security [49839129419](https://github.com/hnmrxz/atnas/actions/runs/49839129419) **Success**、Browser E2E [49839129348](https://github.com/hnmrxz/atnas/actions/runs/49839129348) **Success**（hermetic axe+visual；real appliance Skipped）、Media browser regression [49839129460](https://github.com/hnmrxz/atnas/actions/runs/49839129460) **Success**（firefox/chromium；Android Skipped）；Integration 49839129805 / Nix engine build 49839129055 采集时 in_progress（未计通过）。
- **R168 进展（2026-12-17 00:20 北京时间）**：FilesView 抽出 `FilesSelectionBar.svelte`（批量选择操作条：复制/移动/恢复/压缩/解压/批量重命名/删除/清除，纯展示；selection、对话框、busy、undo、RPC 仍归 FilesView）；files.page i18n 守卫改为读 view+bar。部署构建 `6d9f6628…`：check 0/0、Vitest 175/2783、真机 a11y 30/30、完整 smoke-desktop **358/36/0/0**（真实 memos 运行后清理）。CI 以推送后的 HEAD 为准。
- **R168 的 runs（HEAD `884b9e4b`，2026-12-17 00:30 北京时间采集）**：CI [49843598567](https://github.com/hnmrxz/atnas/actions/runs/49843598567) **Success**、Security [49843598737](https://github.com/hnmrxz/atnas/actions/runs/49843598737) **Success**、Browser E2E [49843598603](https://github.com/hnmrxz/atnas/actions/runs/49843598603) **Success**（hermetic axe+visual；real appliance Skipped）、Media browser regression [49843599066](https://github.com/hnmrxz/atnas/actions/runs/49843599066) **Success**（firefox/chromium；Android Skipped）、Nix engine build [49843598774](https://github.com/hnmrxz/atnas/actions/runs/49843598774) **Success**；Integration [49843598789](https://github.com/hnmrxz/atnas/actions/runs/49843598789) 采集时 in_progress（未计通过）。
- **R169 进展（2026-12-17 00:45 北京时间）**：BackupsView 抽出 `RestoreJobPanel.svelte`（恢复任务浮层：最小化胶囊/展开卡片、进度、错误+重试、报告+打开文件链接；纯展示；恢复任务状态、轮询、retry/dismiss/RPC 仍归 BackupsView，关闭面板不取消 Engine 任务）。部署构建 `165ffb7c…`：check 0/0、Vitest 175/2783、真机 a11y 30/30、完整 smoke-desktop **358/36/0/0**（真实 memos 运行后清理）。CI 以推送后的 HEAD 为准。
- **R169 的 runs（HEAD `83e5f352`，2026-12-17 00:49 北京时间采集）**：CI [49848849161](https://github.com/hnmrxz/atnas/actions/runs/49848849161) **Success**、Security [49848849345](https://github.com/hnmrxz/atnas/actions/runs/49848849345) **Success**、Browser E2E [49848850032](https://github.com/hnmrxz/atnas/actions/runs/49848850032) **Success**（hermetic axe+visual；real appliance Skipped）、Media browser regression [49848848788](https://github.com/hnmrxz/atnas/actions/runs/49848848788) **Success**（firefox/chromium；Android Skipped）；Nix engine build 49848848667 / Integration 49848848994 采集时 in_progress（未计通过）。
- **R170-work 进展（2026-12-17 01:00 北京时间）**：BackupsView 抽出 `RestoreDialog.svelte`（恢复目标对话框：目标文件系统/可选子目录/路径预览/覆盖确认；字段以 $bindable 回写，startRestore/closeRestore/RPC 仍归 BackupsView）。部署构建 `0acb9ab2…`：check 0/0、Vitest 175/2783、真机 a11y 30/30、完整 smoke-desktop **358/36/0/0**（真实 memos 运行后清理）。CI 以推送后的 HEAD 为准。
- **R170-work 的 runs（HEAD `8b9fed04`，2026-12-17 01:08 北京时间采集）**：CI [49853069521](https://github.com/hnmrxz/atnas/actions/runs/49853069521) **Success**、Security [49853069417](https://github.com/hnmrxz/atnas/actions/runs/49853069417) **Success**、Browser E2E [49853069435](https://github.com/hnmrxz/atnas/actions/runs/49853069435) **Success**（hermetic axe+visual；real appliance Skipped）、Media browser regression [49853069284](https://github.com/hnmrxz/atnas/actions/runs/49853069284) **Success**（firefox/chromium；Android Skipped）；Nix engine build 49853069217 / Integration 49853069195 采集时 in_progress（未计通过）。**更正**：`83e5f352` 的 Nix engine build 与 Integration 已被后续 push 以 concurrency 取消（completed/cancelled），不是通过；此前记载的 in_progress 作废。
- **R170-work 收尾更正（2026-12-17 01:20 北京时间采集）**：`8b9fed04` 的 Nix engine build 与 Integration 最终为 completed/**cancelled**（被后续 docs push 以 concurrency 取消），**不计通过**；该 HEAD 实际通过的是 CI 49853069521、Security 49853069417、Browser E2E 49853069435、Media browser regression 49853069284。`9df3b16f`（docs）的 runs 采集时 Browser E2E/CI/Media/Security in_progress、Integration/Nix queued，尚无结论。
- **b293c477 隔夜最终结果（2026-12-17 08:35 北京时间采集）**：六条 workflow **全部 completed/success**——CI [49855272213](https://github.com/hnmrxz/atnas/actions/runs/49855272213)、Security [49855272203](https://github.com/hnmrxz/atnas/actions/runs/49855272203)、Browser E2E [49855272132](https://github.com/hnmrxz/atnas/actions/runs/49855272132)（hermetic axe+visual；real appliance Skipped）、Media browser regression [49855272431](https://github.com/hnmrxz/atnas/actions/runs/49855272431)（firefox/chromium；Android Skipped）、Nix engine build [49855272200](https://github.com/hnmrxz/atnas/actions/runs/49855272200)、Integration [49855272247](https://github.com/hnmrxz/atnas/actions/runs/49855272247)。该 HEAD 的树包含 R170-work 全部代码。
- **R171-work（2026-12-17 08:50 北京时间）**：BackupsView 抽出 `RunLogDialog.svelte`（运行日志历史模态：标题/描述/Refresh/loading/日志 pre；viewRunLogProfile/activeJobs/runLogLoading/runLogOutput/closeRunLogs/loadRunLogs 与 RPC 仍归 BackupsView）。部署构建 `9a645eeb…`：check 0/0、Vitest 175/2783、真机 a11y 30/30、完整 smoke-desktop **358/36/0/0**（真实 memos 运行后清理）。CI 以推送后的新 HEAD 为准。
- **R172 依赖安全修复（2026-12-17 09:05 北京时间）**：`7ea700e1` 的 Security 49943866874 因 `npm audit (webui)` critical 公告 GHSA-p4f5-76q4-ffq7（vite 8.3.0–8.3.6，lock 8.3.4）失败；已升级 vite 8.3.7（package.json ^8.3.7、lock 同步传递依赖），用设备 VM `nix run nixpkgs#prefetch-npm-deps` 重算并用新值 `sha256-BClJz80cv9XBNDe+syBRkdm836ai2JcmWDQCJ7JGT5A=` 替换 flake.nix npmDepsHash。验证：check 0/0、Vitest 175/2783、build 成功、部署 `7c425d28…`、真机 a11y 30/30、完整 smoke-desktop 358/36/0/0（真实 memos 后清理）。推送后的 runs（含 npmDepsHash freshness 与 npm audit）为准。
- **R172 的 runs 最终核对（HEAD `38ca927e`，2026-12-17 09:50 北京时间采集）**：CI [49947290588](https://github.com/hnmrxz/atnas/actions/runs/49947290588) **Success**（含 npmDepsHash freshness）、Security [49947290556](https://github.com/hnmrxz/atnas/actions/runs/49947290556) **Success**（npm audit 修复后通过）、Browser E2E [49947290566](https://github.com/hnmrxz/atnas/actions/runs/49947290566) **Success**（hermetic axe+visual；real appliance Skipped）、Media browser regression [49947290564](https://github.com/hnmrxz/atnas/actions/runs/49947290564) **Success**（firefox/chromium；Android Skipped）、Nix engine build [49947290536](https://github.com/hnmrxz/atnas/actions/runs/49947290536) **Success**、ncdu package smoke [49947290647](https://github.com/hnmrxz/atnas/actions/runs/49947290647) **Success**；Integration 49947290515 与 Lanzaboote qualification 49947290522 采集时仍 in_progress（未计通过）。
- **R173-work**：BackupsView 抽出 `SnapshotsDialog.svelte`（快照列表对话框：loading/空态/表格 + Restore/Browse；owner 与 RPC 仍归 BackupsView）；部署构建 `0f7f37d4…`：check 0/0、Vitest 175/2783、真机 a11y 30/30、完整 smoke-desktop **358/36/0/0**（真实 memos 运行后清理）。该提交暂为本地 commit，待 38ca927e 的 Integration/Lanzaboote 结束后再 push。
- **v3.3 状态**：Batch 1/2 基本完成、Batch 3 部分（注册表窗口化 + settings/users 左侧工作区）、Batch 4 仅日志关键词筛选胶囊。**v3.4（R160–R170）进行中**：R160/R161 完成，R162 本轮；R163 AppsView、R164 FilesView、R165 BackupsView 拆分、R166 存储管理器、R167 设置与用户、R168 Services/Sharing、R169 移动端/表格、R170 其它专业交互均未开始。v3.3 目标「complete」仅指设计系统/桌面基座这一批收口，不等于商业化 UI 完成。

## 0. 2026-12-16 更新：PR #133（UI v3.2）candidate 状态

> 本节为 **PR candidate** 的验收记录，不是 `main` 的状态；下面的历史章节（12-13 的记录）保留作当时快照。

- `main` 当前：`50ed57da`（**尚未包含** UI v3.2，PR #133 尚未合并）。
- PR #133 `atnas/ui-v2-shell`：HEAD `ee8e52de`（R129；领先 main 142 提交、落后 0；mergeable、无冲突）。
- 对应五次 workflow（`ee8e52de`，2026-12-16 采集）：

| workflow | Run ID | 结论 |
|---|---|---|
| CI | [49737759135](https://github.com/hnmrxz/atnas/actions/runs/49737759135) | Success |
| Security | [49737759254](https://github.com/hnmrxz/atnas/actions/runs/49737759254) | Success |
| Browser E2E | [49737759193](https://github.com/hnmrxz/atnas/actions/runs/49737759193) | Success（**hermetic**；real appliance job = Skipped） |
| Nix engine build | [49737759142](https://github.com/hnmrxz/atnas/actions/runs/49737759142) | Success |
| Integration | [49737759079](https://github.com/hnmrxz/atnas/actions/runs/49737759079) | **cancelled**（2026-12-16 补充：Integration 最终结论；bcachefs NixOS smoke 已结束） |

- CI 明细：Engine fmt/clippy/test 成功、WebUI svelte-check/build 成功、npmDepsHash 成功、installer package 成功、cargo-deny/npm audit 成功、Browser harness 成功、hermetic E2E 成功。
- **Skipped**：Browser real appliance E2E、Installer dry run、cargo-geiger、aarch64 Cachix 发布（Integration 的 Cachix 步骤）。
- **真机 smoke-desktop（独立于 CI 的证据）**：真实 memos 临时应用运行中执行完整 `smoke-desktop` → **354 assertions / 36 flows / 0 failed / 0 skipped**（R128 记录在 `docs/design-v2/07-implementation-log.md` R128；原始终端输出与截图保存在开发机 `E:/atnas/ui-v2/`，**未上传 GitHub Artifact**）。
- 真机 UI 构建 `7343133b…`（R121）；真机 smoke-a11y 30/30（R121）；`npm run check` 0/0、vitest 175 files / 2783 passed（R114 全量；R123 起仅 smoke 脚本与文档变更）。
- **未完成**：R134 R88 应用中心筛选 chips 的界面级 DOM 读取与截图；STATUS.md A1 判据复核（R131）；R132 文档统一清理；R133 PR 正文重写。


> 本文只记录**本仓库**（`hnmrxz/atnas`）的真实运行：跑什么、什么卡住合并、每个 workflow 最近一次的结果、以及 ISO 发布与启动验证。
> 每个结论后面都跟一个 `gh run view <id>` 能打开的 run。数字与结论以本文为准，[PROJECT.md](PROJECT.md) §5 引用本文而不另写一套。

---

## 0.1 R134–R135 之后（HEAD `14a29a51` 及后续 docs）的检查

- R134：真机 CDP 界面级验证 R88 应用中心筛选 chips（真实 memos 应用 running → 全部(1)/运行中(1)/未运行(0)；stop→exited → 全部(1)/运行中(0)/未运行(1)；筛选卡片/空态/截图见 07-implementation-log.md R134）；随后卸载并清理（apps.list []、容器 0、数据目录与空记录已删）。
- R135（最新 head 回归）：`npm run check` 0/0；全量 Vitest **175 files / 2783 passed**；真机 smoke-a11y **OK 30 路由 0 违规**；`smoke-desktop` 354/36/0/0 仍为 R128 证据（原始输出仅在开发机）。
- PR #133 checks（`14a29a51` 触发的 runs：CI 49742415317 / Security 49742415410 / Browser E2E 49742415323 / Integration 49742415613 / Nix engine build 49742415353）：Browser E2E hermetic **pass 9m28s**、Browser harness pass、Docs consistency pass、Engine pass、WebUI pass、npmDepsHash pass、installer 三项 pass、cargo-deny pass、npm audit pass；**Nix engine build / bcachefs smoke 在采集时 pending**；Skipped：Browser real appliance、Cachix、Installer dry run、cargo-geiger。**Integration 49742415613 结论待出。**
- 注意：以上仍是 **PR candidate** 状态，`main`（50ed57da）未包含 UI v3.2。

### 3ef433e2（R134/R135 docs）最终检查结果 — 2026-12-16 16:17 采集

> 这是当前 head 的最终状态。`3ef433e2` 的 runs：CI `49744262282`、Security `49744262283`、Browser E2E `49744262078`、Integration `49744262091`、Nix engine build `49744262179`。

- **全部通过**：Browser E2E hermetic **pass 8m46s**、Browser harness pass 34s、Docs consistency pass 7s、Engine pass 3m54s、WebUI pass 2m31s、npmDepsHash pass 28s、Installer template pass 6s / wrapper pass 41s / Live-system installer package pass 54s、cargo-deny pass 45s、npm audit pass 12s、**Nix engine build pass 11m55s**、**bcachefs smoke（NixOS test）pass 47m0s** → **Integration `49744262091` = success**。
- **Skipped**（未执行）：Browser E2E real appliance、Installer dry run、cargo-geiger、aarch64 Cachix 发布。
- 上一 head `14a29a51` / `ee8e52de` 的 Integration pending/cancelled 记录只属当时状态（被后续 push 取消）；当前以本小节为准。
- 说明：`bcachefs smoke` 耗时约 47 分钟；等待期间未再 push 以免取消该 run。**仍然只是 PR candidate 的通过，`main`（`50ed57da`）未包含 UI v3.2。**

## 1. 结论

- `main` **受保护**：只能通过 PR 合并（ruleset `protect-main-via-pr`），6 个必需检查全绿才可合，`enforce_admins` 开启、`strict` 开启（分支必须基于最新 `main`）。
- **合并后 `main` 上的 push 会真实触发运行**：CI / Security / Integration / Nix engine build 四道都在。最近一次合并（`72e2cdd1`，PR #102）：CI / Security 已 success，Integration / Nix engine build 在本表写入时仍在运行（见 §4）；**Browser E2E `49083399028` success，且 `hermetic` job 真的执行了**（#96 之前它在 push 上被 `if` 跳过。
- 发布链只在 **`workflow_dispatch`** 上：`v0.1.4` 的三份 release 由 `Build ATNAS installer ISO` 产出，产物已做过启动验证（见 §5）。
- 浏览器 E2E 门禁（`smoke-e2e` 86 断言 / `smoke-interactions` **hermetic 栈上 55 断言 6 流程** / `smoke-desktop` **未在 CI 里测量**）已经进了
  `browser-e2e.yml`：PR 命中路径与 **main push** 都跑 `harness` + `hermetic`（后者跑 `smoke-e2e` 与 `smoke-interactions`，
  **不跑** `smoke-desktop` —— 它要挂载文件系统与真实引擎状态），`appliance` 是 dispatch-only 的真机模式，
  也是 `smoke-desktop` 唯一能绿的地方。现状、实测数字与边界见 §6、§6.1。

---

## 2. 跑什么

| workflow | 触发 | 作用 | 必需检查 | 最近一次 |
|---|---|---|---|---|
| **CI**（`ci.yml`） | PR、push `main`、dispatch | 引擎 fmt/clippy/test、WebUI check、`npmDepsHash` 新鲜度、安装器模板与 wrapper 形状、Live-system 安装器包 | Engine / WebUI / npmDepsHash / Live-system installer package 四项 | `48905609599` ✅ |
| **Security**（`security.yml`） | PR、push `main`、每周 cron、dispatch | `cargo-deny`（漏洞/许可/来源）、`npm audit`、`cargo-geiger`（unsafe 记账） | cargo-deny / npm audit | `48905609639` ✅ |
| **Integration**（`integration.yml`） | push `main`（总是）、PR（仅 `nixos/**`、`engine/**`、`webui/**`、`flake.nix`、`flake.lock` 变动时）、dispatch | bcachefs NixOS VM 测试 + aarch64 包推送 Cachix | 否（有 path 过滤） | `48905609610` ✅ |
| **Nix engine build**（`nix-engine-build.yml`） | PR、push `main`；dispatch | 沙箱可见性门禁：引擎在 Nix 构建环境里真的能编过 | 否 | `48905609702` ✅ |
| **Build ATNAS installer ISO**（`build-iso.yml`） | 仅 dispatch | 三段式：解析 tag → 逐架构构建/校验/上传 → 发布 `SHA256SUMS` 与 release 说明 | 否 | `48895907821` ✅（`v0.1.4`） |
| **Lanzaboote qualification**（`lanzaboote.yml`） | PR（仅 `flake.nix`/`flake.lock`/`atnas-secure-boot.nix` 等路径）、dispatch | Secure Boot 构建 + 启动链资格检查（x86_64 与 aarch64 两个矩阵） | 否 | `48811155675` ✅ |
| **ncdu package smoke**（`ncdu.yml`） | PR（仅 `nixos/modules/atnas.nix`、`flake.*`）、dispatch | Nix 打包冒烟（x86_64 + aarch64） | 否 | `48811155634` ✅ |
| **Media browser regression**（`media-browser.yml`） | PR（`media-*`、`share/**`、`tests/media-browser/**`）、dispatch | 真 Firefox（含 Android 模拟器）媒体预览回归 | 否 | **从未运行** |
| **Browser E2E**（`browser-e2e.yml`） | PR（仅 `webui/**`、`atnas/scripts/**`、`engine/**`、`nixos/**`、`flake.nix`、`flake.lock`、本文件）、dispatch | `harness`：跨平台浏览器发现（`scripts/lib/browser.mjs`）+ 三个门禁 `node --check` + 防止门禁写死 Windows 路径的守卫；`hermetic`：runner 上 `cargo build -p atnas-engine` → WebUI 构建 → `scripts/e2e-stack.mjs` 服务静态文件并反代 `/api`+`/ws`、seed 管理员 → **`smoke-e2e` + `smoke-interactions`** 走真 CDP，artifacts 收 gate stdout / 每 flow 失败明细 / 截图 / `browser-console.log` / engine+stack 日志；`appliance`（`dispatch -f appliance=true`）：对真机跑**三个**门禁，未配置就红 | 否 | 本分支上 `harness` ✅；`hermetic` 见 §6.1 |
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

## 4. 最近一次结果（`main` @ `0cba85a6`，2026-12-13T13:00Z 记录）

> 记录的是 **PR 的 head 提交**（`0cba85a6`，PR #111 的树）：`check-docs` 的陈旧判据是"代码变过
> 没有"（`#108`），而 squash 的树与 PR 的树代码相同，所以数字在 PR 上记录、合并后依然成立。
> 上一版基准是 `5530f59f`。
>
> WebUI 测试从 166/2742 涨到 167/2749（边缘吸附的 4 条几何测试 + 3 条接线门禁），全部 JS 到
> 1742.5 KB。每一行都可用 `gh run view <id>` 复核。

| workflow | run id | 结论 | 说明 |
|---|---|---|---|
| CI | `49228397757` | ✅ success | 含 `docs-consistency` 与 `WebUI` 里的包体积预算 |
| Security | `49228397731` | ✅ success | `cargo-deny` + `npm audit` |
| Integration | `49228397785` | ⏳ 本表写入时仍在运行 | 含 `bcachefs smoke (NixOS test)` |
| Nix engine build | — | **未触发** | 本 PR 没碰 `nixos/`，这一格是"没跑"而不是"通过" |
| Browser E2E | `49228397724` | ✅ success | `harness` + **`hermetic` success（artifact `browser-e2e-hermetic-1`）**；`appliance` 因 `ATNAS_E2E_BASE` / `ATNAS_E2E_PASSWORD` 未配置而 skipped —— 那是缺口，不是通过 |

### 4.1 同一棵树上测出的 T1（读自 CI 的 Engine 与 WebUI job）

`0cba85a6` 上实际执行，用于核对 [PROJECT.md](PROJECT.md) §5 的数字。**以下每个数字都是从 run
`49228397757` 的日志里读出来的**，不是从散文里抄的：

| 命令 | 结果 | 出处 job |
|---|---|---|
| `cargo test --workspace --all-targets`（`engine/`，cargo 1.99.1） | **2195 passed / 0 failed，10 个 target** | `Engine (fmt, clippy, test)` |
| `npx vitest run`（`webui/`） | **173 files / 2767 tests passed** | `WebUI (svelte-check, build)` |
| `npm run check` | `svelte-check found 0 errors and 0 warnings` | 同上 |
| `node atnas/scripts/check-bundle-budget.mjs --dir webui/build` | entry 4.2 / 全部 JS **1739.2** / 全部 CSS **27.8** / 最大 chunk 292.9 KB，全部在预算内 | 同上 |

结论：PROJECT.md §5 的 T1 与 Perf 数字、[evidence.json](evidence.json) 现在指向同一批 run。
更早的 1739.3 / 1735.8 / 28.4 属于别的提交，不再当现状引用；2174 / 164 / 2726 属于 `14a6753b`，
2732 / 1741.4 / 4.1 属于 `1d12c88d`，2191 / 2736 / 4.2 属于 `72e2cdd1`，2195 / 2736 / 4.2 属于 `45d97899`。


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

**仍然不宣称**：没有在**物理机**上完成过一次完整安装，从 **ISO 介质**安装这条路径没有跑过；aarch64 的启动已实测（2026-12-13，见 [ROADMAP-1.0.md](ROADMAP-1.0.md) §C2-注），但没在 aarch64 上完成安装。

---

## 6. 仍然缺的东西（别写成已完成）

| 缺口 | 现状 | 影响 |
|---|---|---|
| 浏览器 E2E：CI 只覆盖"无存储"那一半 | 新增 `browser-e2e.yml`（见 §2）。PR 命中路径跑 `harness` + `hermetic`：`hermetic` 在 runner 上自己编引擎、建 WebUI、用 `scripts/e2e-stack.mjs` 起静态服务并反代 `/api`+`/ws`、seed 管理员，然后三个门禁走真 CDP，产物（gate stdout、每 flow 失败明细、截图、`browser-console.log`、engine/stack 日志）在 `if: always()` 里上传。`appliance` job 只 `workflow_dispatch -f appliance=true`，缺 `vars.ATNAS_E2E_BASE` 或 `secrets.ATNAS_E2E_PASSWORD` 时**红**并打印缺哪一项（不 skip）。**仍缺**：① runner 上没有 `/fs`/bcachefs，存储类断言只能靠真机；② 唯一真机 `192.168.118.128` 在私网，hosted runner 连不到，真机门禁要 self-hosted runner 才有意义；③ 本 commit 还没有一次 GitHub 运行（本分支不 push、不开 PR）。本地实测见 §6.1 | UI 层"通过"现在有可复现命令、产物与逐条失败明细，但**真机判定仍未在 CI 里跑过一次** —— [RISK-REGISTER.md](RISK-REGISTER.md) R8 |
| installer 完整 dry-run 只在 dispatch | 在 hosted runner 上两次实测耗尽磁盘；已拆成 `installer-dry-run` job（默认 `skipping`） | PR 上只验证 shellcheck / 构建 / `--help` / 两种分区布局；完整求值按需 `gh workflow run ci.yml -f installer_dry_run=true` |
| 没有自有二进制缓存 | 上游 `nasty.cachix.org` 已移除（#11）；`atnas.binaryCache.*` 选项留空，CI 只在设置了 `vars.ATNAS_CACHIX_CACHE` 时才推送 | 新装机的 ATNAS 包与 CI 一样在本地构建（更慢）；启用自有缓存要同时给 substituter 与公钥 |
| aarch64 未**安装** | 启动已实测：ISO 在 QEMU `-M virt -cpu cortex-a72` + EDK2 下到达 `atnas login: root`（`atnas/evidence/c2-aarch64-installer.png`） | 可以宣称"aarch64 镜像可启动到安装器"，**不能**宣称"aarch64 上装完并能用" |
| 无物理硬件认证 | 唯一"真机"是一台 VM | A0 硬件门禁（issue #8）仍未闭合 |

### 6.1 浏览器 E2E：现在跑什么、在哪跑过、门禁自己抓到过什么（实测，2026-12-12）

三个 job，职责不同：

| job | 触发 | 跑什么 | 不跑什么，为什么 |
|---|---|---|---|
| `harness` | PR 命中路径 + dispatch | 跨平台浏览器发现（`--browser` / `ATNAS_BROWSER` / 旧 `--edge` / 平台候选）、三个门禁 `node --check`、以及"门禁里不许再写死 Windows 路径"的守卫（它按注释剥离后再匹配，见 §7） | 不跑页面：这一格只证明门禁本身没坏 |
| `hermetic` | PR 命中路径 + **main push** + dispatch | 本 commit 自建引擎（全新 `/var/lib/atnas`）+ `webui/build` + `e2e-stack.mjs` 反代 `/api`、`/ws` + seed 管理员，然后 **`smoke-e2e`（86）与 `smoke-interactions`（55 / 6 流程，2 条跳过）** | **不跑 `smoke-desktop`**：它要在 `/files`、`/apps` 上开窗、建目录、跑安装向导、mint readonly 探针账号，全都要挂载文件系统与真实引擎状态。runner 没有 `/fs`，在这里跑只会得到描述"环境没有存储"的失败（实测 run `48969945469`、`48972647073`）。step summary 里写明"NOT RUN on this stack"，不伪装成通过 |
| `appliance` | 仅 dispatch 且 `appliance=true` | 三个门禁全部，对真机（`vars.ATNAS_E2E_BASE` + `secrets.ATNAS_E2E_PASSWORD`） | 缺配置时**红**并指名缺哪一项；`smoke-desktop` 只有在真机上才可能绿 |

实测记录：

| 目标 | 门禁 | 结果 | 出处 |
|---|---|---|---|
| hermetic（`72e2cdd1`） | `smoke-e2e` | `PASS — 86 assertions, 0 failed` | run `49083399028` |
| hermetic（`72e2cdd1`） | `smoke-interactions` | `PARTIAL — 55 assertions in 6 flows, 0 failed, 2 skipped (files-menu, delete-undo)` | 同上 |
| hermetic | `smoke-desktop` | **NOT RUN**（边界见上表） | — |
| 真机 `192.168.118.128`（历史记录，**非本提交**） | `smoke-e2e` | `PASS — 86 assertions, 0 failed` | 早期部署 |
| 真机（历史记录，**非本提交**） | `smoke-interactions` | `PASS — 75 assertions in 8 flows, 0 failed, 0 skipped`（404 断言窗口修好之后） | 早期部署 |
| 真机（历史记录，**非本提交**） | `smoke-desktop` | 曾记录 `PASS — 347 assertions in 35 flows`（A1–A30） | 早期部署，**未在本提交复测**；流程数以脚本 `grep -c 'runFlow('` 为准是 36 |

> 真机三行是**历史记录**：它们证明过那些门禁在真机上跑得起来，但**不能**用来支持任何关于
> `72e2cdd1` 的主张。要在本提交上有真机证据，需要先把 `vars.ATNAS_E2E_BASE` 与
> `secrets.ATNAS_E2E_PASSWORD` 配置起来（当前二者皆空 → `appliance` job 结构上永不执行）。

**这个 workflow 自己抓到的三件事**（都修在本分支）：

1. `harness` 的守卫在自己写的注释上失败：`grep 'Program Files (x86)'` 命中 `browser.mjs:5` 引用旧值的那条注释（run `48944541851`）。改成剥离注释后再扫描，可执行代码里的字面量仍然会被抓。
2. `smoke-interactions` 的 404 断言只读 `document.body.innerText` 的前 400 字，而无存储的栈会在内容上方先画三条 boot-phase 横幅，于是"页面确实写了 404 / Not Found"被判成空白（run `48944829167`，`not-found.png` 可见）。改成读全文、截断只用于失败详情。
3. **产品缺陷 #50**：同一份 commit 在真机 86/86 通过，在 runner 上 `/`、`/hardware`、`/portal` 各自 500，控制台是 `each_key_duplicate`。用 dev 模式重编**没有**复现（run `48970687676`：86/86），所以不是列表字面量的笔误，而是数据：某一路径的引擎载荷里两个标识符相同，Svelte 渲染时抛错、SvelteKit 把整页换成 500。修法不是"把断言放宽"，而是两层：`uniqueKeys()` 保证每个列表的 key 唯一（页面照常渲染），并对每个 label 只警告一次（warning 进 `browser-console.log`，于是重复数据成为一个有名字的事实，而不是一个没有解释的 500）。

三条诚实注记：

1. hermetic 栈**不是**"模拟引擎"：它就是这份 commit 编出来的 `atnas-engine`，静态文件是这份
   commit 的 `vite build`，`/api` 与 `/ws` 原样反代。引擎按真机的方式以 root 跑；宿主缺 `nft` 时
   它会在防火墙初始化处直接退出，所以 workflow 里先装 `nftables` 再启动。
2. `--complete-setup true` 不是为了让断言变绿：全新引擎的 `settings.setup_wizard.completed`
   是 false，WebUI 会留在 `/welcome`，于是每条 route 都变成同一张向导页。真机是装完向导的状态，
   所以这里把同一份 settings 置为 `completed: true` —— 向导本身仍由 `smoke-interactions` 从 Help
   重新打开来验证（`welcome` flow 的 10 条断言就是它）。
3. **"浏览器验收"在 CI 里目前只到"渲染 + 交互契约"这一层。** 存储/协议/窗口管理那一半仍要真机，
   而真机 job 需要一个 runner 连得到的设备。`STATUS.md` 与 `PROJECT.md` §5 必须按这个边界写，
   不能把 hermetic 绿写成"桌面验收通过"。

### 6.2 文档一致性门禁（`docs-consistency`，2026-12-12 起）

这三个月的返工有一半是同一类事故：文档写的数字与提交上的数字不是一回事（§1 曾经写 `25284de1`，
README 写 `2141 / 157 / 2594`，PROJECT 说"浏览器门禁不在 CI 里"，而同一周它已经进了 CI）。
人工"记得更新"不是办法，所以 `ci.yml` 增加一个 job，跑两个零依赖脚本：

```bash
node atnas/scripts/collect-evidence.mjs check    # evidence.json 的形状 + 它引用的 commit 存在
node atnas/scripts/check-docs.mjs                # 链接 / 锚点 / 索引 / 数字 / sha
```

- **[`evidence.json`](evidence.json)** 是唯一数字来源：一个提交、一个时间、每个门禁一个整数。
  没测过的指标是 `null`，**不是 0** —— "没测"和"测出 0"是两句话，checker 不许文档把前者写成后者。
- **数字检查**：PROJECT §5 与 CI-STATUS §4.1 里引用的每一个 `N passed / M failed，K 个 target`
  与 `N files / M tests` 都必须等于 `evidence.json`；不等就是这个 job 红，指名文件与行。
- **索引检查**：`atnas/README.md` 必须链接 `atnas/` 下的每一份文档（它已经抓到过
  `PHOTO-BACKUP.md` 没进索引）。
- **sha 检查**：CI-STATUS 的「最近一次 main」与 evidence 的 sha 必须一致；两者都是 HEAD 的祖先但
  落后于 HEAD 时只 WARN（正常合并节奏），`--strict-sha` 才判红。引用的 commit 若根本不在历史里，
  一律红。
- 这个 job **还不是必需检查**（先观察一段时间），但它的失败是真实失败，没有 `continue-on-error`。

### 6.3 包体积预算（`WebUI` job 内，2026-12-12 起）

WebUI 的 `Build` 后面多了一步 `node atnas/scripts/check-bundle-budget.mjs`，它量的是 **gzip 之后**的
产物（`build/_app/immutable`），与 [bundle-budget.json](bundle-budget.json) 里的上限比较：

| 指标 | 实测（`72e2cdd1`，run `49083399022`） | 上限 |
|---|---|---|
| entry JS gzip | 4.2 KB | 6 KB |
| 全部 JS gzip | 1741.8 KB | 1820 KB |
| 全部 CSS gzip | 27.8 KB | 34 KB |
| 最大单个 chunk gzip | 292.9 KB | 310 KB |

- 上限 = 实测 + 约 5%，**不是目标**：抬高它要在一个说清楚"哪个功能要了这些字节"的 PR 里做。
- 它在这一步是**必需检查的一部分**（`WebUI (svelte-check, build)` 是 6 个必需检查之一），
  所以体积回归会在评审时红，而不是半年后变成"控制台有点卡"。
- **不测 LCP/CLS**：那需要浏览器与网络，在 CI 上会 flake。运行期指标只记录，不做门禁。

### 6.4 无障碍门禁（`Browser E2E` 的 hermetic job 内，2026-12-12 起）

`UI-AUDIT.md` 的无障碍债务一直是**源码文本**的棘轮（原语引用数、`aria-invalid` 出现次数、每页有没有 `<h1>`），
没有一条量的是**渲染出来的页面**。现在补上：axe-core 作为 `webui/` 的 devDependency，其 bundle 通过
`Page.addScriptToEvaluateOnNewDocument` 注入现有 CDP 栈（**不引入 Playwright**），扫 smoke-e2e 同一条
29 条路由（列表从那个文件里读，两个列表不可能悄悄分叉），1440×900，WCAG 2.2 A/AA 标签。

比较方式是**棘轮，不是零容忍**：每条规则的节点数写进 [a11y-baseline.json](a11y-baseline.json)，
规则变新或节点数变大就红；`--write-baseline` 是它下降的方式（在和修复同一个 PR 里）。

**容差**：少数规则数的是**渲染出来的文本**，而控制台会渲染活数据（时钟、uptime、计数）—— 第一次严格运行就证明了这一点：同一份构建，`label-content-name-mismatch` 在两轮之间从 85 变 87（run `48987072190`）。所以基线里给这几条规则一个**有名字的容差**（`tolerance`），默认 0：`color-contrast` 20、`label-content-name-mismatch` 6、`target-size` 3、`link-in-text-block` 1；**critical 规则（`select-name`、`aria-required-children`）没有容差**。抬高容差是一次 baseline 改动，要写理由。
没有 baseline 的第一次运行不猜：写 `a11y-baseline.candidate.json` 到 artifact、在 job summary 里说明、exit 0。

**当前基线**（CI run `49054543471`，hermetic 栈，29 路由）：**没有任何规则**。

| 规则 | impact | 节点数 | 出现路由 |
|---|---|---|---|
| — | — | **0**（483 → 207 → 119 → 61 → 65 → 60 → 53 → 29 → **0**） | — |

**全部归零（2026-12-13，#84）**：该运行报 `nodes: critical 0, serious 0, moderate 0, minor 0`。
空规则表是**目标状态**，不是"没测"——门禁仍然对新规则或节点增长失败，`--detail <rule>` 保留给下一次回归。
最后 29 个节点全部来自同一处：boot 错误横幅的"忽略"按钮（`text-xs opacity-60`），它在设备上不出现、在 hermetic 里出现。

**label 规则的未解部分（2026-12-13）**：85 → 29 之后，剩下的目标里最顽固的是命令面板触发器。
在设备上用探针实测：`aria-label="搜索或跳转到页面（Ctrl+K）"`，`innerText="Ctrl+K"` —— **可见文本就在名字里**，
但 axe 仍然点名它。也就是说我对这条规则"什么算可见文本"的模型是错的；下一步是读 axe 的 check 实现，
而不是继续猜着改。`--detail` 现在会同时打印节点的 `outerHTML`（截断 300 字符），下一次运行就能看到实际结构。
**label 也已归零（2026-12-13，#71–#73，85 → 0）**：规则是"可访问名必须包含可见文本"。
#71 修三处 aria-label 覆盖、#72 修 `Ctrl K`/`Ctrl+K` 与 /disks 行，最后一条是读 axe 实现才解开的：
`curateTokens()` 里的 `removeParentheticals()` 会**删掉 ASCII 括号组**，所以 `… (Ctrl+K)` 的名字在比较前就丢了快捷键。
标签改成括号外写法后，规则整条从报告里消失，基线也不再保留它。
**critical 已归零（2026-12-13，#68）**：`select-name`（`/logs` 2 个 + `/settings` 1 个）与
`aria-required-children`（`/terminal`）都是命名/结构问题，原位修掉后基线里不再保留这两条规则 ——
它们不是"容忍的债务"，而是"修好的 bug"；重新出现会被当作新规则挡住。

真机交叉验证（同一套规则，设备 `192.168.118.128` 的旧构建）：contrast 444、label 84、target-size 58、
critical 4 —— 数量级一致，说明 **当时那个量级不是 CI 环境造成的假象**，是真实的色板/aria 问题（那 4 个 critical
现在已归零）。

修复方向属于**设计系统层**，不是逐页糊补丁（M4 的内容）：

- `color-contrast` → `--muted-foreground` / `--border` 在 `--card` 上的对比度，一处 token 改动影响全部页面；
- `label-content-name-mismatch` → `aria-label` 与可见文本不一致（图标按钮、行内操作），需要统一"可见文本即名字"；
- `target-size` → 44×44 触控目标，属于尺寸 token 与密集表格行的取舍；
- `select-name` → `/logs`、`/settings` 的原生 `<select>` 缺可访问名字（与 `UI-AUDIT.md` §1 第 1、2 条同源）。

**边界**：axe 看不到焦点顺序、图片背后的对比度、读屏是否念得"有用"；键盘与焦点行为由 `smoke-desktop`
的 A12/A13/A23–A30 覆盖。两者合计才是"可访问"，单看任何一个都会高估。

### 6.5 视觉回归（`Browser E2E` 的 hermetic job 内，2026-12-12 起；2026-12-13 冻结后恢复为阻塞）

> **暂停与恢复（2026-12-13）**：这一步曾在 #69 里被暂停为阻塞门禁，原因不是"偶尔抖一下"，而是
> **整页截图包含了随 CI 主机变化的内容**：内核版本字符串、`sshd` 密码登录横幅、侧栏时钟；横幅有无
> 还会整体位移页面。同一条代码的两次运行（`49011607443` 与 `49013614084`）测到 **0.15%–21%** 的差异。
>
> 恢复的做法是**冻结**而不是抬容差：截图前在 `<html>` 上打 `data-visual-freeze`，`app.css` 只从截图里
> 隐藏 `[data-visual-volatile]`（时钟、版本/内核页脚）与 `.notice[data-shell-notice]`（横幅）；应用照常
> 显示这些内容，E2E 断言仍覆盖横幅。基线由冻结后的 bootstrap run `49015818950` 重拍，随后本步恢复为
> **阻塞**（去掉 `continue-on-error`）。
>
> 记在这里的规则：**"渲染正常"和"每次都渲染成一样"是两件事**；任何依赖宿主状态的页面进像素门禁之前，
> 先把它冻结。

axe 管屏幕阅读器看到什么、体积预算管字节，两者都看不出"卡片丢了内边距"或"颜色偏了"。这一关补上**像素**：

- **11 张截图**，全部是**配置页与空状态页**：
  `apps` / `settings` / `photos` / `users` 的暗色 1440×900、`apps` / `settings` / `photos` 的亮色 1440×900，
  外加 4 张手机 375×812（`apps` / `files` / `photos` / `settings`）；
- **为什么不是 16 张**：第一版把 `/filesystems`、`/disks`、`/hardware`、`/operations` 也拍了进去，随后一次
  run（`48995658241`）在**没有任何代码改动这些页面**的情况下让其中四张差了 0.15%–2.4% —— 它们渲染的是
  温度、使用率、"checked 12 minutes ago"、运行时长这类**活数据**，像素会因为"时间过去了"而变。把这几页
  从像素比对里去掉，它们的正确性由浏览器 E2E 的断言与单测覆盖；留下的是布局回归真正会伤到的表面积。
- 截图前注入 CSS 把 animation/transition 归零，逐张强制主题与视口；
- 基线是**提交进仓库的 PNG**（`atnas/visual-baseline/`，11 张、约 1.4 MB），比对**只在产生基线的那条 hermetic 栈上**跑：
  笔记本上拍出来的基线是另一个字体栈，那不是回归；
- `pixelmatch`，threshold 0.1，每帧允许 **0.1%** 差异（边缘 hinting）；超出的差异图写进 artifact 的 `visual/diff/`；
- 与 §6.4 同一套 bootstrap 契约：没有基线时写 candidate 到 artifact、summary 说明、exit 0；提交基线之后才严格。

**确定性**：本机对真机连跑两遍，16/16 张像素完全相同（0 差异）；hermetic 上第一次基线由 run
`48990555936` 产生。第一次实际运行还抓到一个真问题：脚本从 `atnas/scripts` 用裸包名 import
`pngjs`，在 runner 上必然 `ERR_MODULE_NOT_FOUND` —— 改成按文件 URL 从 `webui/node_modules` 载入，
和 axe 走同一条"只有一棵依赖树"的规则。而"活数据"这条教训是第二次运行才教会的（见上）。

**边界**：只覆盖静态页、两个主题、两个视口；**不覆盖** hover/focus 状态、动画过程、滚动后的内容、
以及不同字体栈之间的比较。跨机器升级基线必须先在同一条栈上重拍，再在带理由的 PR 里替换。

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
