# ATNAS 升级与回滚规程（唯一权威）

> 本文是 issue #12「品牌迁移」在**升级 / 回滚**这件事上的**唯一权威规程**。
> 任何其它文档（`REBRAND.md`、`scripts/upgrade-drill.md`、issue 正文）里的升级或回滚命令，
> 若与本文冲突，**以本文为准**；那些地方只保留历史记录或指回本文。
>
> 本文依据的是**代码现状**（`nixos/scripts/atnas-migrate-state.sh`、`nixos/modules/nasty.nix`、
> `engine/nasty-system/src/firewall.rs`），不是早期设计稿。**两份真机事故**（`dde5e9a`）推翻了
> 早期设计，被推翻的步骤在 §6 隔离，标为**不可执行**。

---

## 0. 三份文档的分工（不要再各写一套）

| 文档 | 唯一职责 | 不该做的事 |
|---|---|---|
| **本文** `UPGRADE-ROLLBACK.md` | 升级、回滚、负向演练、演练日志格式 | 不列品牌标识符清单 |
| [`REBRAND.md`](REBRAND.md) | 品牌/上游耦合**缺口清单**与发布阻断项；历史演练日志原文 | 不给出可执行的升级/回滚步骤（§6 的废弃步骤除外，且已标注） |
| [`BRAND-MIGRATION-PLAN.md`](BRAND-MIGRATION-PLAN.md) | 26 组标识符按爆炸半径 L0–L4 的**迁移方案与时序** | 不给出运行时回滚命令 |
| [`scripts/upgrade-drill.md`](scripts/upgrade-drill.md) | 真机演练的**逐项断言清单**与日志模板（判据） | 不复制本文的规程正文 |

**为什么合并**：issue #12 要求"每项附真实升级演练日志 + 回滚说明"。此前这三份文档各自描述状态目录、
nftables 表与 unit 别名，且其中两份停留在**已被事故推翻**的版本 —— 结果是同一条"回滚"命令在不同文档里
含义相反（一份要求手工 `nft delete`，另一份明令禁止）。合并后：**规程只有一处**，历史记录留在原地但被隔离。

---

## 1. 改名之后，设备上到底变了什么（读规程前必须知道）

| 层 | 现状（已在代码中） | 证据 |
|---|---|---|
| NixOS 选项 | `services.atnas.*` 是正式名；`services.nasty.*` 是 20 个逐叶子 `mkRenamedOptionModule` 别名 | `nixos/modules/nasty.nix` |
| 配置名 | `#atnas` 与 `#nasty` 都可用，同一 `nixosSystem` | `flake.nix`、`nixos/system-flake/flake.nix.template` |
| systemd unit | 8 个常驻 unit 改名为 `atnas-*`，每个带 `aliases = [ "nasty-*.service" ]` | `nixos/modules/nasty.nix` |
| **状态目录** | **`/var/lib/nasty` 仍是唯一真实路径**。`StateDirectory = "nasty"` 在 4 个 unit 上（engine / metrics / rest-server / tailscale）。**没有符号链接、没有改名** | `nasty.nix:1985,2177,2622,3034` |
| 迁移单元 | `atnas-migrate-state.service`（oneshot）**就地重建布局 + 自愈**，决策表 `noop / adopt / already / migrate / conflict` | `nixos/scripts/atnas-migrate-state.sh` |
| 会话 cookie | 登录只发 `atnas_session`；`nasty_session` 仍被接受；登出两清 | `engine/nasty-engine/src/main.rs` |
| nftables | `table inet atnas`。启动基线在同一 `nft -f` 事务里：`destroy inet atnas` → 建 `inet atnas` → `destroy inet nasty` | `nasty.nix:63,84`；`firewall.rs:1249` |
| crate / 二进制名 | **不改**（`nasty-engine` 等） | `REBRAND.md` B5 |
| 主机名 / `nasty.local` / xattr / AD 组 | **不改** | `BRAND-MIGRATION-PLAN.md` §6 |

**两条由此推出的硬约束**：

1. **`StateDirectory=` 不能指向符号链接。** systemd 会以 `238/STATE_DIRECTORY` 拒绝启动 —— 这就是事故 1
   （见 §5）。任何"把旧路径做成软链"的建议都是废弃做法。
2. **跨防火墙表改名时，表必须由某一代自己的基线事务整体替换。** 手工删表 = 事故 2。

---

## 2. 升级规程

### 2.1 前置条件

- **控制台 / IPMI 可达**。防火墙表在这一步被替换，网络可能中断；只靠 SSH 的演练**不算演练**。
- `/etc/nixos` 有副本：`cp -a /etc/nixos /root/etc-nixos-pre-upgrade`。
- 状态文件有哈希基线：
  ```bash
  nixos-version; readlink -f /run/current-system
  wc -l /var/lib/nasty/audit.log
  sha256sum /var/lib/nasty/{auth.json,settings.json} 2>/dev/null
  nft list ruleset > /root/drill-ruleset-before.nft
  systemctl list-units --no-legend 'nasty-*' > /root/drill-units-before.txt
  ```
- 浏览器登录一次，确认当前 cookie 名（迁移前应为 `nasty_session`）。

### 2.2 升级

正常路径：WebUI → Update → Check now → Install（最终执行 wrapper flake 的 `nixos-rebuild switch`）。

为验证"配置名兼容"再手工做一次**旧名字**的重建：

```bash
cd /etc/nixos
sudo nixos-rebuild switch --flake .#nasty    # 旧名必须仍然工作
sudo nixos-rebuild switch --flake .#atnas    # 新名；wrapper 重渲染后同样可用
```

构建失败就停在这里：上一代仍在运行，迁移单元尚未执行，**没有任何东西被改动**。
把 `journalctl -u nixos-upgrade`（或 WebUI 更新日志）的原文贴进 issue。

### 2.3 升级后逐项验证

先跑只读检查器（打印 OK/FAIL，失败时非零退出）：

```bash
sudo ATNAS_SESSION_TOKEN=<token> bash atnas/scripts/upgrade-drill-verify.sh 2>&1 | tee /root/drill-after-upgrade.log
```

再跑需要判断的项 —— **判据清单见 [`scripts/upgrade-drill.md`](scripts/upgrade-drill.md) §3**（那部分是唯一保留的判据来源）。
其中三条最容易被误判，写在这里以免踩坑：

- `journalctl -u nasty-engine` **返回 "No entries" 是正常的**（journald 只按规范 unit 名匹配，systemd 259 实测）。
  排障请用 `journalctl -u atnas-engine`。这是已知回归，不是故障。
- `systemctl status nasty-engine` 能工作，是因为 `/etc/systemd/system/nasty-engine.service` 这个**符号链接**存在；
  检查点是链接存在，不是 `systemctl show -p Aliases`（NixOS 的链接式别名不出现在该属性里）。
- 状态目录检查点是 **`/var/lib/nasty` 是真实目录**，且 `/var/lib/atnas` **不存在**：
  ```bash
  ls -ld /var/lib/nasty /var/lib/atnas   # 期望：nasty 是目录；atnas: No such file or directory
  cat /var/lib/nasty/.migrated-from-nasty
  ```

### 2.4 幂等性

再升级一次。期望：`atnas-migrate-state` 日志 `already migrated; nothing to do`，引擎正常启动，
检查器仍然全绿，状态不重复。

---

## 3. 回滚规程：**回滚不是热切，是重启**

```bash
# 1. 选一条你确定能做的路径：重启后从引导菜单选旧世代
sudo reboot
#    或 hypervisor 层：vmrun stop <vmx> soft && vmrun start <vmx>
#    引导器 → 选上一个 generation → 旧世代自己加载自己的 nftables 基线
```

**为什么必须重启而不是 `nixos-rebuild switch --rollback`**：

- 热切只换 unit 与配置，**不会清掉内存里正在生效的 nft 表**。新旧世代各自 `policy drop` 的 `input` 链
  会同时存在，谁先生效没有定义 —— 这正是事故 2 的现场。
- 重启会丢弃全部 nft 状态，旧世代的基线只建 `inet nasty`，**没有孤儿表**，引擎起来后 SSH 才重新开放。
- 状态目录无需回滚：两代都认 `/var/lib/nasty`（§1），数据没被移动过。

**⛔ 绝对不要做的事**（事故 2 的直接原因，详见 §6 DEP-2 / DEP-3）：

- 不要在远端会话里 `nft delete table inet atnas` 或 `nft delete table inet nasty`；
- 不要用 `nixos-rebuild switch --rollback` 当作"回滚完成"；
- 不要把"删掉孤儿表"写进任何 runbook。

回滚后验证：

```bash
sudo ATNAS_EXPECT=rolled-back bash atnas/scripts/upgrade-drill-verify.sh
```

> `upgrade-drill-verify.sh` 在 `ATNAS_EXPECT=rolled-back` 下的期望值以脚本内断言为准；
> 若它与本文冲突，先修脚本再执行 —— 检查器是判据，不是规程。

---

## 4. 负向演练（失败路径必须 fail closed）

### 4a. 新旧状态目录同时存在 → 必须拒绝，不得猜测

> ⚠️ **这一节与事故前版本不同：不再创建或恢复任何符号链接。** 旧版本用
> `ln -s /var/lib/atnas /var/lib/nasty` 收尾，那会让 systemd 以 238 拒绝启动（事故 1）。

```bash
sudo systemctl stop atnas-engine atnas-metrics caddy
sudo mkdir -p /var/lib/atnas && echo conflict > /var/lib/atnas/fixture   # 造出"两边都有"
sudo systemctl start atnas-migrate-state        # 期望：失败
sudo journalctl -u atnas-migrate-state -n 30    # 期望：CONFLICT ... refusing，不写迁移标记
sudo systemctl start atnas-engine               # 期望：起不来（Requires= 于失败单元）
systemctl is-active atnas-engine                # 期望：inactive/failed
sudo nft list table inet atnas >/dev/null && echo "firewall still up"   # 期望：防火墙仍在
# 收尾：只删除你刚造出来的那个目录，绝不碰 /var/lib/nasty
sudo rm -rf /var/lib/atnas
sudo systemctl reset-failed atnas-migrate-state
sudo systemctl start atnas-migrate-state && sudo systemctl start atnas-engine
ls -ld /var/lib/nasty /var/lib/atnas            # 期望：nasty 是目录；atnas 不存在
```

### 4b. 旧防火墙表残留 → 下一次基线加载必须清掉

```bash
sudo nft add table inet nasty
sudo nft add chain inet nasty input '{ type filter hook input priority 0; policy drop; }'
sudo nft add rule inet nasty input tcp dport 9999 accept
sudo systemctl restart nftables              # 新基线在同一事务里 destroy inet nasty
nft list tables | grep -c 'inet nasty'       # 期望：0
sudo nft list ruleset | grep -c 'dport 9999' # 期望：0
systemctl is-active atnas-engine             # 期望：active；SSH 仍通
```

**这一条证明的是"让新基线清表"是对的，"手工删表"是错的** —— 两者差别就是事故 2。

---

## 5. 两次真机事故（为什么规程长这样）

原文与完整日志见 [`REBRAND.md`](REBRAND.md) 附录 B（`dde5e9a`）。要点：

| # | 事故 | 根因 | 现在的处置 |
|---|---|---|---|
| 1 | 回滚后引擎起不来，22/443 全部 timeout | 迁移把 `/var/lib/nasty` 换成软链，旧世代 `StateDirectory=nasty` 指向软链 → systemd 退出码 238；SSH 端口是**引擎运行时**加的，引擎没起来则 `policy drop` 全挡 | 状态路径**不再改名**：`/var/lib/nasty` 保持真实目录；迁移改为就地重建 + 自愈（§1） |
| 2 | 在 SSH 里删"孤儿" nft 表，连接立刻断 | 跨世代时两张表同时存在，删掉的那张正是当时生效的那张 | 回滚 = **重启**（§3）；**永远不要**手工删这两张表 |

**教训（写进规程的原因）**：演练通过如果没经历过失败就没有意义；而**照着过时的 runbook 执行**
会让设备下线。所以过时步骤不能静默删除，必须隔离并标注（§6）。

---

## 6. ⛔ 废弃步骤隔离区（**不可执行**）

以下步骤**曾经有效**，已被 `dde5e9a`（第 29 轮，"记录两次演练事故与更正后的回滚规程"）**否定**。
保留原文是为了让历史日志可对账，**任何情况下都不要再执行**。
它们同时出现在 `REBRAND.md` 的 §0 隔离区里，编号一致。

| 编号 | 废弃步骤（原文摘要） | 出处 | 为什么危险 | 现行替代 |
|---|---|---|---|---|
| **DEP-1** | 把 `/var/lib/nasty` 做成指向 `/var/lib/atnas` 的符号链接，并把 `StateDirectory` 改成 `atnas` | `REBRAND.md` B3 / B11-4 / 附录（第 28 轮） | systemd 对软链上的 `StateDirectory` 返回 238 → 引擎起不来 → **全端口被 drop**（事故 1） | §1：状态路径不改名，`StateDirectory = "nasty"` |
| **DEP-2** | 回滚时执行 `nft delete table inet atnas`（旧文档标为"**必须手工执行**"） | `REBRAND.md` B6 回滚注意；`scripts/upgrade-drill.md` §5 旧版 | 跨世代时两表并存，删掉的那张可能正是**当时生效**的那张 → 连接立刻断（事故 2） | §3：重启进旧世代，由旧世代自己的基线建表 |
| **DEP-3** | 用 `nixos-rebuild switch --rollback` 热切完成回滚 | 附录（第 28 轮）"回滚（未执行，路径已验证）" | 热切不清 nft 状态，两代 `policy drop` 链并存且顺序未定义 | §3：**重启**，不是热切 |
| **DEP-4** | 负向演练收尾用 `ln -s /var/lib/atnas /var/lib/nasty` 恢复软链 | `scripts/upgrade-drill.md` §4a 旧版 | 演练结束即把设备放回 DEP-1 的故障布局 | §4a：只删掉演练自己造出的目录 |
| **DEP-5** | "回滚后状态目录仍需回滚 / `mv /var/lib/atnas /var/lib/nasty`" | `scripts/upgrade-drill.md` §5 旧版"可选完整状态回滚" | 数据从未移动，执行会把唯一真实目录搬走 → 引擎读到空目录，看起来像数据丢了 | 无需任何状态回滚（§1、§3） |

> **给下一个执行者（含 AI）的规则**：在这份仓库里见到"删除 nftables 表""把状态目录做成软链"
> "用 switch --rollback 当回滚"这三类动作，**一律视为已废弃文本**，先回到本文 §3 与 §6 核对。

---

## 7. 演练日志格式与已记录的演练

日志模板见 [`scripts/upgrade-drill.md`](scripts/upgrade-drill.md) §7（照抄进 issue #12）。

**已经记录在案的**（可直接引用，但注意覆盖范围）：

| 轮次 | 内容 | 覆盖 / 未覆盖 |
|---|---|---|
| 第 28 轮（`c849ecc` 时代，设备 192.168.118.128） | 升级前基线 → 升级 → 门禁（渲染 86 / 交互 75 / 验收 17）→ 负向 4b 孤儿表 | **覆盖**：正向升级、4b。**未覆盖**：4a 状态目录冲突、回滚 |
| 第 29 轮（`dde5e9a`） | 两次事故 + 更正后重新演练：重启 → 迁移到世代 31 → `inet atnas`、`audit` 1582 行、`auth.json` 哈希不变、https 200、门禁 86/75/17 全过 | **覆盖**：事故复现与更正后的正向路径、门禁。**未覆盖**：更正后的**回滚重启**本身（只验证了"向前迁移"与"重启"） |

**因此 `issue #12` 仍欠缺的交付物**（不得写成"已完成"）：更正后规程下的
**一次完整"旧版 → 新版 → 回滚 → 再升级"闭环日志**，含控制台截图。这是证据缺口，不是文档缺口。
