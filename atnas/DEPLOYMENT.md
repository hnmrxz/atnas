# ATNAS 部署与运维（安装 / 升级 / 回滚 / 恢复）

> 本文是 ATNAS **运行面操作的唯一正文**：装、升级、回滚、恢复，以及两次真机事故之后
> 规程为什么长这样。原先分散在 `UPGRADE-ROLLBACK.md` 的升级/回滚内容已并入本文；
> `UPGRADE-ROLLBACK.md` 现在只剩一张"旧章节号 → 本文位置"的对照表，不再承载任何步骤。
>
> 版本 **0.1.4**（`engine/Cargo.toml`）。文中命令都在真机 `192.168.118.128` 上执行过：
> NixOS 26.05、内核 6.18.x、bcachefs、10 个 Rust crate、402 个 RPC 方法。
> **本文不记录任何口令与密钥**；需要凭据的步骤只写"怎么取得"，不写值。
>
> 演练日志模板与逐项判据在 [`scripts/upgrade-drill.md`](scripts/upgrade-drill.md)；
> 两者冲突时**以本文为准**，因为那两份脚本里仍留有已废布局的断言（见 §8.3）。

---

## 1. 事实基线（读规程前必须知道的最小集合）

| 项 | 值 | 证据 |
|---|---|---|
| 引擎版本 | **0.1.4** | `engine/Cargo.toml` workspace `version` |
| 系统 flake | `/etc/nixos`（wrapper），nixpkgs pin `nixos-26.05` | `flake.nix`、`/etc/nixos/flake.lock` |
| 配置名 | `#atnas` 与 `#nasty` 指向**同一个** `nixosSystem` | `flake.nix` `nixosConfigurations` |
| RPC 方法 | **402**（`any 159 / admin 148 / operator 95`） | `registry/methods.rs`；矩阵见 [AUTHZ-MATRIX.md](AUTHZ-MATRIX.md) |
| 状态目录 | **`/var/lib/nasty`，真实目录**（不是软链；`/var/lib/atnas` 必须不存在） | `nixos/scripts/atnas-migrate-state.sh` |
| 防火墙表 | **`inet atnas`**（含 `dhcp_relay` 链）；旧表 `inet nasty` 由同一 `nft -f` 事务销毁 | `nixos/modules/nasty.nix` `nastyFirewallBaselineText` |
| 系统 profile | `/nix/var/nix/profiles/system` | `engine/nasty-system/src/update.rs` |

unit 命名：8 个常驻 unit 用 `atnas-*`，每个带 `nasty-*` 的 systemd **别名符号链接**
（`/etc/systemd/system/nasty-engine.service` 等）。别名是链接，不是 `Aliases=` 属性，
所以 `systemctl show -p Aliases atnas-engine` 看不到它 —— 判断"别名在不在"要看链接。

---

## 2. 安装

### 2.1 ISO（新机器，推荐）

从 Releases 取 `atnas-installer-x86_64.iso`（同一 release 也有 aarch64），校验、写整盘、
UEFI 启动（首次安装必须关 Secure Boot），按提示选整盘，浏览器打开 `https://<设备IP>`，
首次登录强制改密。完整步骤与 aarch64/U-Boot 分支见 [`../INSTALL.md`](../INSTALL.md)。

安装器渲染的 wrapper 把 `nasty.url` 钉在 `github:hnmrxz/atnas/v<版本>`，所以装上去的是
**该 release 对应的代码，不是 `main`**。发布必须先打 tag，否则 dry-run 在"解析 release"
这一步就失败（422）。

### 2.2 从源码装到一台已在运行的 NixOS（本文的实测路径）

目标机 2 vCPU / 3.8 GB / 无 swap 时**不要在目标机上编译**：`nixos-rebuild dry-build`
需要 273 个 derivation、~1 GB 下载，其中是 Rust 与 npm 闭包，本机编译有 OOM 风险。
做法是**在构建机编出整机闭包，复制过去，目标机只做激活**。

```bash
# 0) 目标机：拿一个临时 root shell（WebUI 登录不提供 SSH）
ssh-keygen -t ed25519 -f ~/.ssh/atnas_deploy -N ""
curl -sk -X POST "https://<host>/api/v1/system/ssh/add_key" \
  -H "Cookie: atnas_session=<token>" -H 'Content-Type: application/json' \
  -d "$(jq -Rn --arg k "$(cat ~/.ssh/atnas_deploy.pub)" '{key:$k}')"
ssh -i ~/.ssh/atnas_deploy root@<host>
# 部署完成后必须移除：system.ssh.remove_key

# 1) 目标机：备份 wrapper，再改源
cp -a /etc/nixos/flake.nix  /root/flake.nix.bak
cp -a /etc/nixos/flake.lock /root/flake.lock.bak
cd /etc/nixos && nix flake update nasty

# 2) 构建机：取回 /etc/nixos 原件（tar 保留权限位，否则 NAR hash 会变）
ssh root@<host> "tar -C /etc -cf - nixos" | tar -C /root/appliance-nixos -xf -
cd /root/appliance-nixos
nix build --no-link --print-out-paths \
  --extra-substituters https://nasty.cachix.org \
  --extra-trusted-public-keys "nasty.cachix.org-1:s+X88yw6+asphCNphTId/RQZHfmDF4fQ0uyzEz5SxLc=" \
  ".#nixosConfigurations.nasty.config.system.build.toplevel"

# 3) 复制闭包。本地构建的路径没有上游签名，目标机会拒收
#    （"lacks a signature by a trusted key"）。/etc/nix/nix.conf 是 store 软链，
#    临时替换 + 重启 daemon，复制后立刻还原：
REAL=$(readlink -f /etc/nix/nix.conf); cp -a "$REAL" /root/nix.conf.orig
rm -f /etc/nix/nix.conf; cp /root/nix.conf.orig /etc/nix/nix.conf
echo 'require-sigs = false' >> /etc/nix/nix.conf
systemctl restart nix-daemon
#   在构建机侧：
nix copy --to ssh-ng://root@<host> /nix/store/<toplevel>
#   目标机侧还原：
rm -f /etc/nix/nix.conf; ln -s /etc/static/nix/nix.conf /etc/nix/nix.conf
systemctl restart nix-daemon

# 4) 目标机：先证明"不用编译"，再激活
cd /etc/nixos
nixos-rebuild dry-build --flake /etc/nixos#nasty   # 必须显示 "nothing to build"
nixos-rebuild switch    --flake /etc/nixos#nasty
```

`dry-build` 报 "nothing to build" 是关键验证：它证明构建机与目标机算出的 toplevel 完全一致，
目标机不会偷偷自己编译。

`#nasty` 与 `#atnas` 都可用且等价，改动期间两个都留着，避免旧 wrapper 的 `#nasty` 失效。

### 2.3 装完的检查

```bash
nixos-version; readlink -f /run/current-system
systemctl is-active atnas-engine atnas-metrics
curl -s http://127.0.0.1:2137/api/openapi.json | jq -r '.info.version', '.paths | length'
#   ^ 期望 0.1.4 与 402（引擎只监听 127.0.0.1，所以这条要在设备上跑；openapi 无需认证）
ls -ld /var/lib/nasty /var/lib/atnas                        # nasty 是目录；atnas 不存在
nft list tables | grep -E 'inet (atnas|nasty)'              # 只有 inet atnas
```

---

## 3. 构建机的 nixpkgs pin 与 Caddy hash

本仓库的 nixpkgs pin 与上游 appliance 的 pin 曾经不同，导致"跟着我们的 pin 走"会重建整个
基础系统、丢掉 `nasty.cachix.org` 的缓存。当时的绕法是在**目标机 wrapper** 里覆盖：

```nix
nasty.url = "github:hnmrxz/atnas/<commit>";
nixpkgs.url = "github:NixOS/nixpkgs/718f670e845328e9c2cecdd832835712b2cbd065";
nasty.inputs.nixpkgs.follows = "nixpkgs";
```

这个覆盖**不再是必需的**，原因写在模块里：Caddy 插件集是固定输出 derivation，`go mod vendor`
会把 Go 工具链的补丁版本写进 `go.mod`，所以 hash 只对某一个 nixpkgs pin 成立。模块现在
自己 pin 了构建 Caddy 用的 nixpkgs（`caddyPinnedNixpkgs`），hash 因此对**任何**系统 pin 有效；
`caddy` 不再跟随系统 nixpkgs，升级 Caddy/Go 插件是一次显式改动，而不是 `nix flake update`
的顺带结果。旧的"同一个硬编码 hash 无法同时服务两个 pin"（issue #14）已由这个 pin 修掉。

---

## 4. 升级

### 4.1 WebUI 路径（正常路径）

Update 页有两条动作，都落到**同一个 wrapper 事务**：

| 动作 | RPC | 做什么 |
|---|---|---|
| 版本页的 **Switch** | `system.version.switch { inputs: [{name,url,update}] }` | 只更新勾选的 flake input；`flake.lock` 没变就**不重建** |
| 旧 wrapper 的横幅 **Upgrade** | `system.version.upgrade_tagged_release` | 用最新 tag 的模板重新引导 wrapper，再走一次 switch |
| （API 保留）按通道取最新 | `system.update.apply` | 按 release channel 取最新并应用；当前 Update 页不调它 |

按钮不是裸 `nixos-rebuild`，而是 `nasty-update` 单元里的一个事务：

1. 取 `nasty-update.lock`（`/run/lock/nasty-update.lock`）—— 与 `nasty-cleanup` 互斥；
2. 检查 `/nix/store` 余量：**低于 4 GiB 直接拒绝**（build-dir 只搬临时工作区，不搬 store）；
3. 把 `/etc/nixos` 复制到 `stage/`，在 stage 里跑更新步骤（`nix flake update nasty` 或按通道
   `--override-input nasty`）、重渲染 wrapper、`nix build` 出 `result`；
4. 校验 stage 的 flake 与 result 里 `/etc/nasty-system-flake/` 的副本逐字节一致；
5. 检查 ESP 余量（新内核 + initrd 不够就拒绝，提示先 `nasty-cleanup all`）；
6. 落 `/run/nasty-wrapper-update-in-progress` 标记 → 覆盖 `/etc/nixos` 的 flake 对 →
   `nix-env --set <result>` 产生新 generation → `switch-to-configuration switch`；
7. 轮询引擎 `/health` 与 Caddy `/health`（最多 120 s），要求报告出预期 commit；
8. 失败则**事务回滚**：恢复 `/etc/nixos` 的 flake 对、`nix-env --switch-generation <旧代>`、
   删掉刚建的 generation、`switch-to-configuration switch` 回旧闭包，然后清标记。

升级会重启引擎，而会话 token 不落盘（R3），所以**升级后必须重新登录**；API token 不受影响。
进度与日志用 `system.update.status` 读（Update 页就是在轮询它）。

### 4.2 命令行路径

```bash
cd /etc/nixos && nixos-rebuild switch --flake /etc/nixos#atnas
```

这条路没有事务、没有健康检查、没有 ESP 预检。它只适合"我已经在控制台前、并且知道自己在
改什么"的场合；远端操作请用 4.1。

### 4.3 升级后逐项验证

```bash
sudo bash atnas/scripts/upgrade-drill-verify.sh 2>&1 | tee /root/drill-$(date +%F-%H%M).log
```

只读脚本，打印 OK/FAIL，有 FAIL 则非零退出。**它的状态目录小节与防火墙小节仍按"改名 + 软链"
写，与现行布局相反，会在正确布局上报假失败**；看到那两节的 FAIL 先读 §8.3，不要照它的
建议执行（它甚至建议手工 `nft delete`）。判据以本文与 `nixos/scripts/atnas-migrate-state.sh` 为准。

再手工确认三条最容易误判的：

```bash
journalctl -u atnas-engine -n 50          # 用新名；nasty-engine 返回 "No entries" 是正常的
ls -ld /var/lib/nasty /var/lib/atnas      # nasty 是目录；atnas 不存在
cat /var/lib/nasty/.migrated-from-nasty 2>/dev/null   # 迁移标记（可选）
```

### 4.4 幂等性

再升级一次。期望：`atnas-migrate-state` 日志 `already migrated; nothing to do`，引擎正常启动，
状态不重复。

### 4.5 generation 的保留

- `nasty-cleanup`（WebUI 终端里可用）删除旧代：`nix-env --delete-generations +3 -p /nix/var/nix/profiles/system`
  —— **保留最近 3 个**，随后 `nix-collect-garbage` 并重装引导项；
- `nasty-cleanup all` 删除除当前代以外的全部（含被失败更新留下的"比当前新"的代）；
- 自动 GC：`nix.gc` 每周执行 `--delete-older-than 30d`；
- 引导菜单上限 20 条（`boot.loader.systemd-boot.configurationLimit`），由上面两者决定实际条数。

列出/切换/打标签/删除也都有 RPC：`system.generations.{list,switch,label,delete}`，
WebUI 的 Update 页就是它的前端。

---

## 5. 回滚：**回滚不是热切换，是重启**

回滚的含义是"让旧 generation 自己的引导基线完整生效一次"。nftables 表活在内存里，
`systemctl restart nftables` 不会清掉另一张表，只有重启会丢弃全部 nft 状态。

### 5.1 WebUI 路径

Update 页 → 在 generation 列表里选中目标代 → **Switch**（`system.generations.switch`，
内部是 `nix-env --switch-generation N` + `switch-to-configuration switch`）→ **重启**
（`system.reboot`）。页面上的红框写的就是这条规则：先切代，再重启，不要手工删表。

### 5.2 命令行路径

```bash
# 1) 选代
nixos-rebuild list-generations                    # 或 nix-env -p /nix/var/nix/profiles/system --list-generations
# 2) 切到目标代并激活（不需要编译）
nix-env -p /nix/var/nix/profiles/system --switch-generation <N>
/nix/var/nix/profiles/system/bin/switch-to-configuration switch
# 3) 重启，让该代自己的 nftables 基线整体替换内存里的表
systemctl reboot
#    或 hypervisor 层：vmrun stop <vmx> soft && vmrun start <vmx>
#    或引导菜单里选上一个 generation
```

回滚后验证：

```bash
sudo ATNAS_EXPECT=rolled-back bash atnas/scripts/upgrade-drill-verify.sh
# 该脚本的状态目录小节会假失败（见 §8.3）；它期望的表名/unit 名在 rolled-back 模式下是对的。
```

### 5.3 绝对不要做的事

- ❌ 在远端会话里 `nft delete table inet atnas` / `nft delete table inet nasty`；
- ❌ 把 `nixos-rebuild switch --rollback` 当成"回滚完成"——
  `system.update.rollback` 这个 RPC 做的事**正是它**（`update.rs` 里以
  `systemd-run … nixos-rebuild switch --rollback` 启动），所以它同样不是"安全的回滚"；
  现行前端已经不用它，改用 `system.generations.switch` + 重启；
- ❌ 把状态目录做成软链，或 `mv /var/lib/atnas /var/lib/nasty` 之类"状态回滚"——
  数据从未移动过，搬动只会让引擎读到空目录。

---

## 6. 负向演练（失败路径必须 fail closed）

### 6.1 两个状态目录同时有内容 → 必须拒绝，不得猜

```bash
sudo systemctl stop atnas-engine atnas-metrics caddy
sudo mkdir -p /var/lib/atnas && echo conflict > /var/lib/atnas/fixture   # 造出"两边都有"
# 该 unit 是 RemainAfterExit 的 oneshot，boot 时已跑过；用 restart 才会重新执行
sudo systemctl restart atnas-migrate-state      # 期望：失败
sudo journalctl -u atnas-migrate-state -n 30    # 期望：CONFLICT … refusing，不写迁移标记
sudo systemctl start atnas-engine               # 期望：起不来（Requires= 失败单元）
systemctl is-active atnas-engine                # 期望：inactive/failed
nft list table inet atnas >/dev/null && echo "firewall still up"   # 期望：防火墙仍在
# 收尾：只删你刚造出来的那个目录，绝不碰 /var/lib/nasty
sudo rm -rf /var/lib/atnas
sudo systemctl reset-failed atnas-migrate-state
sudo systemctl restart atnas-migrate-state && sudo systemctl start atnas-engine
ls -ld /var/lib/nasty /var/lib/atnas            # 期望：nasty 是目录；atnas 不存在
```

注意：不要用 `ln -s /var/lib/atnas /var/lib/nasty` 收尾 —— 那会把设备放回事故 1 的布局。

### 6.2 旧防火墙表残留 → 由新基线在一次事务里清掉

```bash
sudo nft add table inet nasty
sudo nft add chain inet nasty input '{ type filter hook input priority 0; policy drop; }'
sudo nft add rule inet nasty input tcp dport 9999 accept
sudo systemctl restart nftables              # 同一条 nft -f 事务里 destroy inet nasty
nft list tables | grep -c 'inet nasty'       # 期望：0
sudo nft list ruleset | grep -c 'dport 9999' # 期望：0
systemctl is-active atnas-engine             # 期望：active；SSH 仍通
```

这条证明的是"让新基线清表"是对的、"手工删表"是错的 —— 两者的差别就是事故 2。

---

## 7. 恢复（不可达 / 半边状态）

### 7.1 症状 → 先判断是哪一类

| 症状 | 判断 | 处置 |
|---|---|---|
| ping 通，**所有 TCP 端口**连不上（含 22/443） | 引擎没起来。引导基线 `policy drop` 只放行 ICMP/DHCP，SSH 那条 accept 是**引擎运行时**加的 | 控制台/IPMI 上去看 `systemctl status atnas-engine atnas-migrate-state`，按 7.2 处理 |
| 443 通、页面停在维护页 | 设备处于 storage maintenance | 按 7.3 退出维护 |
| 页面能开但更新卡在 running/failed | 更新事务失败并已回滚，或回滚也没成 | `journalctl -u nasty-update -n 100`，按 7.4 处理 |
| 只能控制台，SSH 不通 | 防火墙表不对/别名坏 | §8 的四条硬规则，别删表 |

### 7.2 引擎起不来

先确认状态目录（这是事故 1 的现场特征）：

```bash
ls -ld /var/lib/nasty /var/lib/atnas        # 软链 = 事故 1 布局；atnas 存在 = 半边迁移
systemctl status atnas-migrate-state        # 冲突会 exit 1 并打印 CONFLICT
journalctl -u atnas-migrate-state -n 40
```

- `/var/lib/nasty` 是**软链**指向 `/var/lib/atnas`：现行 `atnas-migrate-state` 会自愈
  （`rm` 掉链接，把真实目录搬回 `/var/lib/nasty`）——它每次启动都跑这一条，重启一次即可；
- **两个目录都有内容**：迁移拒绝启动，按 §6.1 收尾后重跑；
- `StateDirectory=` 不接受软链（systemd 以 `238/STATE_DIRECTORY` 拒绝），所以任何"把旧路径
  做成软链"的修法都会让症状从"引擎读不到数据"变成"引擎根本起不来"。

无法通过 SSH 时用控制台执行；`nasty-maintenance` 也只能 root 执行。

### 7.3 维护模式（数据池离线）

进入：WebUI 顶栏电源菜单里的 **Storage maintenance**（仅 admin 可见；`system.maintenance.enter`
→ `nasty-maintenance enter` → 写 `/var/lib/nasty/maintenance` 并 3 s 后重启）。守卫把这些单元
全部挡住：engine、metrics、caddy、nfs/samba/dc、docker、target/nvmet、rest-server、libvirtd、
smartd、watchdog，以及 `/fs*` 的 mount/automount。

维护模式下：

- SSH 由 `nasty-maintenance-access.service` 独立打开（不依赖引擎），Tailscale 开启时也一并恢复；
- 另有一个只读维护页（`nasty-maintenance-{web,http,caddy}`），只报就绪状态，不代理任何应用；
- 退出：

```bash
sudo nasty-maintenance status     # 看当前状态
sudo nasty-maintenance exit       # 清标记，仍需重启才回到正常启动
sudo nasty-maintenance exit --no-reboot   # 只清标记，不自动重启
```

维护状态必须落在 OS 文件系统上：脚本会拒绝 `/fs*` 或数据池上的状态路径
（"Maintenance state must be on the OS filesystem, not a data pool"）。

### 7.4 更新失败后

失败时事务已尝试自动回滚（见 §4.1 第 8 步）。若回滚也失败：

```bash
journalctl -u nasty-update -n 200
systemctl status nasty-update
ls -d /var/lib/nasty/update.* 2>/dev/null       # 事务残留目录（含 backup/）
```

`nasty-cleanup` 只清理"没有被保护的 update result 链接"，不会动备份与事务目录；
不要手工删这些目录，除非你已经确认没有更新或回滚在跑。

---

## 8. 两次事故与更正后的规程

两次都发生在真机上（`dde5e9a`，"记录两次演练事故与更正后的回滚规程"）。原文与完整日志在
[`HISTORY.md`](HISTORY.md) 附录 B；这里是规程需要的那部分。

### 8.1 事故 1：回滚后引擎起不来，22/443 全部 timeout

迁移脚本一度把 `/var/lib/nasty` 换成指向 `/var/lib/atnas` 的软链。旧 generation 的
`StateDirectory = "nasty"` 指向软链，systemd 以 **238/STATE_DIRECTORY** 拒绝启动；而 SSH 的
accept 规则是引擎运行时加的，引擎没起来 → `policy drop` 把全部 TCP 挡掉，**只有 ping 通**。

更正后：状态路径**不改名**。`/var/lib/nasty` 永远是真实目录，`/var/lib/atnas` 不存在；
迁移脚本就地重建布局，并在每次启动时**自愈**软链布局（`rm` 链接 + `mv` 数据回真实目录）。
决策表：`noop / adopt / already / migrate / conflict`，`conflict` 时拒绝并 exit 1。

### 8.2 事故 2：在 SSH 里删"孤儿" nft 表，连接立刻断

跨世代时两张表可以同时存在（旧代建 `inet nasty`，新一代建 `inet atnas`）。删掉的那张正是
当时生效的那张，于是连接立刻断。手工删表永远没有"我现在删的是废表"的保证。

更正后：**跨防火墙表改名只走某一代自己的基线事务**。基线与引擎用的是同一条
`destroy … ; table …` 事务文本：全新一代在 `nft -f` 里 `destroy inet atnas` → 建
`inet atnas` → `destroy inet nasty`；引擎 `firewall.init` 用
`destroy table inet atnas` + `destroy table inet nasty` + 完整规则集，一次 `nft -f` 提交。
所以升级/回滚之后**重启**，由当期基线把表整体替换；任何远端手工 `nft delete` 都不属于规程。

### 8.3 四条硬规则

1. **回滚 = 重启**（或 `nix-env --switch-generation N` + `switch-to-configuration`，然后重启）；
   不是 `nixos-rebuild --rollback`。
2. **永不在远端会话里删 `inet atnas` / `inet nasty`**。要清表就让基线事务清。
3. **状态目录不加别名**：`/var/lib/nasty` 是真实目录，`StateDirectory=` 不接受软链。
4. **判据以本文为准**。`atnas/scripts/upgrade-drill-verify.sh` 有两处仍在教旧路：
   状态目录小节断言"`/var/lib/nasty` 是软链、`/var/lib/atnas` 存在"（正是事故 1 的布局），
   防火墙小节建议"从控制台 `nft delete table inet <另一张>`"（正是事故 2）。
   `scripts/upgrade-drill.md` 与 `README.md`/`PROJECT.md` 的表格里也仍把该脚本当判据。
   **在这些小节上它会假失败甚至给出危险建议；不要照着执行。**

### 8.4 已废弃步骤（不可执行）

| 编号 | 废弃步骤 | 为什么危险 | 现行替代 |
|---|---|---|---|
| **DEP-1** | 把 `/var/lib/nasty` 做成指向 `/var/lib/atnas` 的软链，并把 `StateDirectory` 改成 `atnas` | systemd 对软链返回 238 → 引擎起不来 → 全端口 drop（事故 1） | 状态路径不改名；迁移就地重建 + 自愈 |
| **DEP-2** | 回滚时 `nft delete table inet atnas`（旧文档标为"必须手工执行"） | 跨世代两表并存，删的那张可能正是生效中的那张（事故 2） | 重启进旧世代，由该代基线建表 |
| **DEP-3** | 用 `nixos-rebuild switch --rollback` 热切完成回滚 | 热切不清 nft 状态，两代 `policy drop` 链并存且顺序未定义 | §5：切代 + **重启** |
| **DEP-4** | 演练收尾用 `ln -s /var/lib/atnas /var/lib/nasty` 恢复软链 | 演练结束即把设备放回 DEP-1 的故障布局 | §6.1：只删演练自己造出的目录 |
| **DEP-5** | "回滚后状态目录仍需回滚 / `mv /var/lib/atnas /var/lib/nasty`" | 数据从未移动，执行会把唯一真实目录搬走，看起来像数据丢了 | 不需要任何状态回滚 |

---

## 9. 部署后验证（三道浏览器门禁 + 功能验收）

三道门禁串行跑同一台设备，互不干扰（不同 CDP 端口、不同浏览器 profile）。它们都需
`--base https://<host> --password <pw>`，**不在 CI 里**（见 [RISK-REGISTER.md](RISK-REGISTER.md) R8），
所以"通过了"只能由运行记录证明：**退出码 0 = 全通过**。

| 门禁 | 命令 | 证明什么 | 证明不了什么 |
|---|---|---|---|
| 渲染 | `node atnas/scripts/smoke-e2e.mjs` | 29 条路由渲染无异常、登录可用、语言真正到达 `document`、375px 无横向溢出、移动抽屉可开合（86 断言） | 控件按下去会发生什么 |
| 交互 | `node atnas/scripts/smoke-interactions.mjs` | 8 个流程走 CDP 真实输入：命令面板、右键菜单、删除+撤销、语言/主题、首跑引导、404、清理（75 断言） | 引擎侧权限结论 |
| 桌面 | `node atnas/scripts/smoke-desktop.mjs` | `/desktop` 壳与窗口管理：拖拽/缩放/最大化/最小化、Esc 阶梯、焦点归还、轮询随状态停、readonly 拒绝、手机/平板视口，以及**桌面 ↔ 经典两种模式**的切换、刷新/前进后退、深链、角色与会话过期（35 流程 / 347 断言） | 视觉质量、屏幕阅读器 |

最近一次记录（2026-12-12，A1.1 收尾）：`86` / `75 断言 · 8 流程` / `347 断言 · 35 流程，0 失败 0 跳过`。
逐条断言与诊断在 [DESKTOP.md](DESKTOP.md) 的验收记录里，本文不复制。桌面门禁对 `/desktop` 的
模式契约（`div[data-shell-mode]`、`data-desktop-classic-mode`）逐条断言，跑法见 DESKTOP.md §4.1。

功能验收（会改数据但保证复原）：

```bash
node atnas/scripts/acceptance-smoke.mjs --base https://<host> --password <pw> --path /fs/<pool>
```

它从 `/api/openapi.json` 读动词、按唯一前缀（`atnas-acceptance-<时间戳>`）建对象、
在 `finally` 里清理、把协议状态恢复成原样。它抓到过 issue **#19**（协议停用后无法删除该协议的共享）。
两个调用方坑：REST 动词按方法种类推断（`list`→GET、`create`→POST…），所以**从 openapi 读**而不是猜；
**DELETE 带 JSON body 时必须发 `Content-Type: application/json`**，否则 axum 的 `Json` 提取器看不到 body，
报 "Invalid params: missing params"，看起来像服务端错误。

---

## 10. 速查

```bash
# 版本与代次
nixos-version; readlink -f /run/current-system
nixos-rebuild list-generations
nix-env -p /nix/var/nix/profiles/system --list-generations

# 防火墙（只看，不改）
nft list tables
nft list chain inet atnas dhcp_relay
nft list ruleset | head -40

# 状态目录
ls -ld /var/lib/nasty /var/lib/atnas
systemctl status atnas-migrate-state

# 服务
systemctl status atnas-engine atnas-metrics
journalctl -u atnas-engine -n 100
systemctl status nasty-engine          # 别名符号链接仍然有效

# 维护模式
sudo nasty-maintenance status
sudo nasty-maintenance enter           # 写标记 + 3 s 后重启
sudo nasty-maintenance exit            # 清标记（仍需重启回到正常启动）

# 清理旧代（保留最近 3 个）
nasty-cleanup
nasty-cleanup all
```
