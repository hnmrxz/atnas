# ATNAS 变更日志

本文件只记录 **ATNAS 自身**的变更，按版本倒序，最新在最上面。

- 版本号沿用 `engine/Cargo.toml` 的 workspace 版本；发布 tag 形如 `v0.1.4`，且**必须指向
  被构建的那个 commit**（安装器会把输入钉在 tag 上）
- 上游 NASty 的历史日志归档在
  [docs/upstream/CHANGELOG-NASty.md](docs/upstream/CHANGELOG-NASty.md)（保留原样，不改写）
- 里程碑式的工程记录（基线锁定、风险册、相位判定、事故复盘）在
  [atnas/](atnas/README.md)，不在本文件

---

## 0.1.4 — 2026-12-12

tag `v0.1.4` → `39ec5563`。资产：`atnas-installer-x86_64.iso` 1,401,028,608 B、
`atnas-installer-aarch64.iso` 1,346,760,704 B，每架构**单个资产**，外加 `.sha256` 与 `SHA256SUMS`。

### 新增

- **手机与平板：一个断点契约，三种布局**
  - `webui/src/lib/desktop-layout.svelte.ts` 是**唯一**把宽度翻译成模式的模块：
    `phone (<640)` / `tablet (640–1024)` / `desktop (>1024)`，配套能力表与纯几何函数，
    33 个纯函数测试（边界 639/640、1024/1025、槽位不重叠、双栏切分）
  - 手机是**全屏应用模型**：只画栈顶那个应用，其余卸载（与"最小化=挂起"同一条规则，
    所以只有一个轮询器、一条 socket）；Dock 变拇指栏，任务栏变应用切换抽屉，返回是真控件
  - 平板是**平铺**：1 个占满、2 个左右对分、3 个两列 + 一个通栏、4 个 2×2；
    平铺是纯投影，窗口记忆的浮动矩形不被破坏，拉宽浏览器即恢复桌面
  - 触摸：长按（500 ms）打开既有的 `contextmenu` 菜单，`touch-action: manipulation`，
    44 px 命中框由 `data-layout-mode` 驱动而不是媒体查询
- **桌面第二遍 UI**：提醒卡片移出工作区（收成状态条上的 `⚠ n 条提醒`）、
  Dock 不再重复应用网格（网格=全部应用可排序，Dock=收藏+运行中）、底栏合并为一条
- **i18n 棘轮扩到整个出货面**：扫描范围 115 → **192** 个 `.svelte` + 140 个模块（R2.1-08 落地时是 188 + 137，其后又增；含 `ui/` 原语与
  `lib/directory/DcPanel.svelte`）；新增 `audit.test.ts` 计量 aria-label / placeholder /
  title / alt / 模板字面量 / en≡zh 六类启发式看不见的字符串

### 修复

三个真缺陷，外加一个把镜像挡住不让发布的构建缺陷：

1. **安装器指向一个不存在的 tag** —— `nasty.url` 渲染成 `…/v<版本>`，而仓库当时没有任何 tag，
   任何人安装都会在解析 release 时 422。现在 tag 由版本推导、构建前校验它存在且指向被构建的
   commit，否则**拒绝出 ISO**
2. **窗口可以挂到 Dock 下方** —— `clampBounds` 不约束底边，缩放把手与低处按钮点不到
3. **门禁把页面报错当成功** —— `waitFor` 把 eval 异常吞成通过，A2/A5 一度是假通过；
   修好后那 212 条断言才可信
4. （构建）**校验脚本的 `$` 被 shell 吃掉** —— 上一版的 isolinux 检查在 PowerShell 双引号里
   被展开，导致 v0.1.4 两个镜像都构建成功却都没发布。重写后改为**实际执行**校验而不是推理

### 验证

- 已发布的 x86_64 ISO **在 qemu 中启动到了安装程序**：菜单 `ATNAS / ATNAS v0.1.4 Installer`，
  回车后内核与 initrd 从 ISO 内加载，VGA 画面显示
  `### Welcome to ATNAS v0.1.4 (x86_64, legacy BIOS) ###`、
  `Run the installer with the "atnas-install" command!`、`[ OK ] Started NixOS Installer`、
  `atnas-installer:~#`；下载资产的 sha256 与发布值逐字节一致
- `smoke-desktop` **255 条断言 / 27 流程**，A1–A22 全过，0 失败 / 0 跳过 / 0 未实现
  （新增 A21 手机模型 34 条、A22 平板分屏 9 条）；`smoke-e2e` 86 条、
  `smoke-interactions` 75 条 / 8 流程未回退
- Rust **2141 passed / 0 failed**（10 个 target）；WebUI **157 files / 2594 tests**，
  `svelte-check` 0 error / 0 warning
- 仍不宣称：完整安装到磁盘、物理硬件认证、aarch64 启动

## 0.1.3 — 2026-12-12

tag `v0.1.3`。资产：`atnas-installer-x86_64.iso` 1,401,028,608 B（仅 x86_64）。

- **首个能塞进单个资产的安装器**：镜像原本是 2,147,483,648 B，正好等于 GitHub 单资产上限
  而被拒绝上传。改为**精简固件集**（只保留有线网卡与存储控制器固件，实测 -684 MB），
  并把"小于 2 GB"写进构建断言——超限就让构建失败，而不是退回分片
- **发布流程可信化**：tag 必须存在且指向被构建 commit；资产名稳定为
  `atnas-installer-<arch>.iso`；`SHA256SUMS` 由实际上传的资产生成；
  上传后重新读取字节数与构建产物比对；镜像在 CI 内挂载并确认含 `nixos-system` 闭包
- **设计系统与全屏桌面**：圆角/间距/字号 token、一套状态色取代散落的 amber、桌面真正全屏；
  设计系统棘轮把 UI 债务变成只降不升的数字，并在第一轮就**下降**：
  调色板 983→893、小于 12 px 文字 301→274
- **窗口不再被 Dock 压住**：Dock 条从工作区里挪出，窗口永远不会排在它下面
- **桌面验收门禁确定化**：固定输入通道、失败即点名缺少哪条契约，不再有"跑一次好一次坏"
- **R2.1 批次二**：storage、backup、photos、downloads、VMs 变成窗口应用

## 0.1.2 — 2026-12-11

ATNAS 的第一个发布。

- **可下载的安装介质**：`v0.1.2` tag + 安装器 ISO。镜像超过 2 GiB，因此以
  `.part-01/.part-02` 分片发布（0.1.3 起不再需要）
- **自动更新源改指 ATNAS**：`hnmrxz/atnas`；release 与 commits 的 API URL、wrapper 模板、
  `nasty-sync` 正则一并改完，并加了一个 `include_str!` 源码守卫防回归
- **遥测默认关闭并移除上游端点**：端点是编译期 `ATNAS_TELEMETRY_URL`，未设置时为空，
  发送函数直接返回——即使把设置打开也发不出去
- **访问控制与审计的四个高危问题修复**：`system.ssh.*` 纳入 root 等价门（scoped Admin token
  曾可写 `/root/.ssh/authorized_keys`）、root 操作审计留下可取证指纹、交互会话不再明文落盘、
  变更审计的通用可取证性
- **`x-nasty-access` 发布**：每个 RPC 方法都带机器可读的访问级别（当前 **402/402** 方法带
  `x-nasty-role` 与 `x-nasty-access`），并有集合级守卫测试防止清单漂移
- **真机部署**：`192.168.118.128` 从上游 NASty 切到本仓库代码，`images/` 换成实机截图

## 0.1.0、0.1.1 与基线

- **基线**：NASty `897e3a78`（2026-12-07，GPL-3.0）作为初始资料导入；历史归一为单一初始提交，
  移除上游与镜像远端，不再与上游同步
- **0.1.0 / 0.1.1**：仓库内部的版本号，**没有对外发布**（没有 tag、没有介质、没有发布说明）。
  对外可见的版本从 **0.1.2** 开始

更早的历史见 [docs/upstream/CHANGELOG-NASty.md](docs/upstream/CHANGELOG-NASty.md)。
