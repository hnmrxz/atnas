# ATNAS 部署记录

> 本文记录把本仓库的 ATNAS 部署到一台真实 NAS 设备上的**完整可复现流程**，以及过程中踩到的坑。
> 首次成功：2026-12-10，目标 `192.168.118.128`。

---

## 1. 环境

| 项 | 值 |
|---|---|
| 目标机 | `192.168.118.128`（VM，2 vCPU / 3.8 GB RAM / 无 swap / 42 GB 可用） |
| 原系统 | 上游 NASty v0.1.2（NixOS 26.05，内核 6.18.57） |
| 部署方式 | NixOS wrapper flake 换源 → `nixos-rebuild switch` |
| 构建机 | WSL2 Ubuntu 24.04（16 核 / 15 GB / nix 2.36.0），因为目标机编不动 Rust |
| 部署后配置 | `/nix/store/n8vfm3q98b7jigxbadn5p5gr9arkv2iv-nixos-system-nasty-v0.1.2` |

---

## 2. 为什么不能在目标机上编译

目标机只有 **2 vCPU / 3.8 GB / 无 swap**。`nixos-rebuild dry-build` 显示需要 **273 个 derivation、718 个路径、~1 GB 下载**——其中大量是 Rust crate（引擎）与 npm（WebUI）。在这台机器上从源码编译 92 个 Rust crate 有 OOM 风险且耗时以小时计。

**做法：在 WSL 构建整机闭包，再复制过去，目标机只做激活。**

---

## 3. 关键决策：把系统 nixpkgs 钉回上游版本

本仓库 `flake.lock` 的 nixpkgs pin 是 `f1e5c356`（2026-11-13），而上游 v0.1.2 的 wrapper 用的是 `718f670e`（2026-10-26）。

如果让 wrapper 跟着我们的 pin 走，**内核、systemd 等整个基础系统都会重建**，`nasty.cachix.org` 的缓存全部失效。

所以在**目标机的 wrapper** 里做了本地覆盖（不改本仓库）：

```nix
nasty.url = "github:hnmrxz/atnas/<commit>";
nixpkgs.url = "github:NixOS/nixpkgs/718f670e845328e9c2cecdd832835712b2cbd065";
nasty.inputs.nixpkgs.follows = "nixpkgs";   # 原来是 nixpkgs.follows = "nasty/nixpkgs"
```

这样只有引擎/WebUI 变化，基础系统仍然命中上游缓存。

> **代价**：`nixos/modules/nasty.nix` 里 Caddy 插件集的 `hash` 是**与 nixpkgs pin 绑定**的。本仓库的 pin 需要 `sha256-iq1F8srua3fMPxCz4WrdXEZphtnkmz2NOcciJ6bx7RY=`，而 `718f670e` 需要现有的 `sha256-QOFmybe4L5ktPOQ4bU8MP2+WMvTOQYLq1BBaKFIsYCQ=`。**同一个硬编码 hash 无法同时服务两个 pin** —— 这是模块设计上的脆弱点，见 issue #14。

---

## 4. 步骤（可复现）

### 4.1 取得目标机 shell

WebUI 密码登录不提供 SSH。用一个临时的 root 免密部署密钥：

```bash
# 本地生成
ssh-keygen -t ed25519 -f ~/.ssh/atnas_deploy -N ""

# 通过已登录的 WebUI 会话登记（admin + unscoped）
curl -sk -X POST "https://<host>/api/v1/system/ssh/add_key" \
  -H "Cookie: nasty_session=<token>" -H 'Content-Type: application/json' \
  -d "$(jq -Rn --arg k "$(cat ~/.ssh/atnas_deploy.pub)" '{key:$k}')"

ssh -i ~/.ssh/atnas_deploy root@<host>
```

> 部署完成后应 `system.ssh.remove_key` 移除该密钥。

### 4.2 换源并重锁

```bash
cp -a /etc/nixos/flake.nix  /root/flake.nix.bak
cp -a /etc/nixos/flake.lock /root/flake.lock.bak
# 改 nasty.url 为 hnmrxz/atnas 的 commit，并按 §3 覆盖 nixpkgs
cd /etc/nixos && nix flake lock --update-input nasty --update-input nixpkgs
```

### 4.3 在 WSL 构建整机闭包

构建的是**目标机的 wrapper flake**（含其 `hardware-configuration.nix`），所以 WSL 与目标机算出**同一个 store path**：

```bash
# 把目标机 /etc/nixos 原样取回（tar 保留权限位，否则 NAR hash 会变）
ssh root@<host> "tar -C /etc -cf - nixos" | tar -C /root/appliance-nixos -xf -

cd /root/appliance-nixos
nix build --no-link --print-out-paths \
  --extra-substituters https://nasty.cachix.org \
  --extra-trusted-public-keys "nasty.cachix.org-1:s+X88yw6+asphCNphTId/RQZHfmDF4fQ0uyzEz5SxLc=" \
  ".#nixosConfigurations.nasty.config.system.build.toplevel"
# -> /nix/store/n8vfm3q98b7jigxbadn5p5gr9arkv2iv-nixos-system-nasty-v0.1.2
```

### 4.4 复制闭包（需临时放宽签名校验）

本地构建的路径没有上游缓存签名，目标机会拒收：

```
error: cannot add path '...' because it lacks a signature by a trusted key
```

`/etc/nix/nix.conf` 是 store 的软链，不可直接追加。临时替换并重启 daemon，**复制后立刻还原**：

```bash
REAL=$(readlink -f /etc/nix/nix.conf); cp -a "$REAL" /root/nix.conf.orig
rm -f /etc/nix/nix.conf; cp /root/nix.conf.orig /etc/nix/nix.conf
echo 'require-sigs = false' >> /etc/nix/nix.conf
systemctl restart nix-daemon

# 在 WSL 侧
nix copy --to ssh-ng://root@<host> /nix/store/<toplevel>

# 还原
rm -f /etc/nix/nix.conf; ln -s /etc/static/nix/nix.conf /etc/nix/nix.conf
systemctl restart nix-daemon
```

### 4.5 激活

```bash
cd /etc/nixos
nixos-rebuild dry-build --flake /etc/nixos#nasty   # 必须显示 "nothing to build"
nixos-rebuild switch    --flake /etc/nixos#nasty
```

`dry-build` 报 "nothing to build" 是关键验证：证明 WSL 与目标机算出的 toplevel 完全一致，目标机不会偷偷自己编译。

### 4.6 回滚

```bash
nixos-rebuild switch --rollback      # 回到上一个 generation
# 或还原 /etc/nixos/flake.nix + flake.lock 的 .bak 后 rebuild
```

---

## 5. 部署后验证

### 5.1 自动门禁（必跑）

```bash
node atnas/scripts/smoke-e2e.mjs --base https://<host> --password <pw> --out reports/e2e
```

45 条断言，覆盖：

| 组 | 断言 |
|---|---|
| 可达性 | 页面有标题、`/api/login` 返回 200 |
| 路由渲染 | 12 条路由 × (渲染出内容 + **无页面异常**) |
| 国际化 | 选 zh-CN 后 `<html lang>` 变更、正文出现汉字、切回 en 恢复 |
| 响应式 | 375px 无横向滚动、`main` 占满视口、侧栏在画外、汉堡可见 |
| 抽屉 | 点击滑入、点遮罩关闭 |
| 顶栏菜单 | `aria-haspopup`/`aria-expanded`/`aria-controls`、`role="menu"`、menuitem、**Esc 关闭并归还焦点** |
| 桌面 | 侧栏在流内、汉堡隐藏 |

退出码 0 = 全通过。**它抓到过结构测试抓不到的 bug**（Esc 关不掉菜单，因为处理函数只绑在元素上而焦点在 `body`）。

不覆盖：只有 Chromium 内核；不做像素比对；不跑会改数据的路径（上传/下载），避免污染设备状态。

### 5.2 功能性验收（会改动数据，务必会自清理）

E2E 门禁只证明"界面渲染正确、没有异常"。它**不证明功能真的работает**。这个脚本补上那一步：

```bash
node atnas/scripts/acceptance-smoke.mjs --base https://<host> --password <pw> --path /fs/first
```

它会：登录 → 读引擎的 OpenAPI 文档（据此决定每个方法该用 GET/POST/PUT/DELETE，而不是靠猜）→ 确认目标文件系统存在 → **按需启用协议** → 建一个真实共享 → 校验字段确实保存 → 验证"同名重复创建是 upsert 而非重复" → 删除 → 确认列表干净 → **把协议恢复成原来的状态**。

两个安全设计：

1. **清理放在 `finally` 里，协议恢复再套一层 `finally`**。早期版本把恢复写在清理里，一条断言失败就足以让 SMB 停留在启用状态（这是我实际踩到的）。
2. **只操作带唯一前缀（`atnas-acceptance-<时间戳>`）的对象**，所以一次失败不会留下模糊的残留。

它已经抓到一个真 bug（issue **#19**：协议停用后无法删除该协议的共享），以及两个"看着像服务端错误、其实是调用方写错"的坑：

- REST 网关按方法种类选 HTTP 动词（`list` → GET、`create` → POST、`update` → PUT、`delete` → DELETE）。硬编码猜会漂移，所以脚本从 `/api/openapi.json` 读。
- **DELETE 带 JSON body 时必须发 `Content-Type: application/json`**。不发的话 axum 的 `Json` 提取器看不到 body，arm 返回 "Invalid params: missing params" —— 读起来像服务端 bug，实际是调用方的错。

### 5.3 人工核对（实测记录）

| 项 | 结果 |
|---|---|
| `x-nasty-role` | **353/353**（部署前 349） |
| `x-nasty-access` | **353/353**（部署前 **0/349**） |
| `root_equivalent` 标记 | **40** |
| 登录页品牌 | **ATNAS**（见 `images/atnas-login.png`） |
| 管理员登录 | 成功，原密码不变 |
| generation | 新增，旧 generation 保留可回滚 |

---

## 6. 踩到的坑与遗留问题

1. **`telemetry_enabled` 仍是 `true`**。我们的 A2 改的是**默认值**，而这台机器 `/var/lib/nasty` 里存着旧值 `true`，持久化值优先。好消息：端点为空（未编入 `ATNAS_TELEMETRY_URL`），`send_report()` 直接返回，**实际不会发送任何数据**。但这印证了 REBRAND A2 记的"无效开关"遗留项——UI 显示"已启用"却什么也不做。
2. **`engine_commit` 为 `null`**：`NASTY_GIT_SHA` 未注入。`nasty-version` 走的是 `Cargo.toml`，所以版本显示正常（0.1.2）。
3. **Caddy 插件 hash 与 nixpkgs pin 绑定**，见 §3 与 issue #14。
4. **Server Deck 插件在本会话不可用**（`invalid output: value is not lossless JSON`），全程用 `ssh` + `curl` 直连。
5. 目标机 `kvm_available: false`（VM 内无嵌套 KVM），所以 `/vms` 页会被隐藏——这是正确行为。
