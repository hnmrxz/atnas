# ATNAS 升级与回滚

正常升级在 WebUI 的 **Update**（`/update`）页完成：检查更新 → 安装 →
`nixos-rebuild switch` 在一个新 generation 上完成。升级失败时上一代仍在跑，什么都没改。

> ## 两件事必须先记住
>
> **1. 回滚是重启，不是热切。**
> `nixos-rebuild switch --rollback` **不是**回滚完成——它只换 unit 与配置，不会清掉内存里
> 正在生效的 nftables 表。新旧两个 generation 的 `policy drop` 输入链会同时存在，
> 谁生效没有定义。回滚 = **重启并选上一个 generation**。
>
> **2. 永远不要在 SSH 会话里 `nft delete table`。**
> 跨世代时两张防火墙表同时存在，你删掉的那张很可能正是当时生效的那张——
> 连接会立刻断，而且引擎是唯一会重新开放 SSH 端口的东西。
>
> 这两类动作各造成过一次真机事故：一次是回滚后引擎起不来、22/443 全部超时
> （状态目录被换成软链，systemd 以 238 拒绝启动），一次是在 SSH 里删"孤儿"表、连接当场断掉。

完整规程（前置检查、负向演练、两次事故的记录、以及被否定的废弃步骤隔离区）在
[atnas/UPGRADE-ROLLBACK.md](atnas/UPGRADE-ROLLBACK.md)；部署侧的机制与坑在
[atnas/DEPLOYMENT.md](atnas/DEPLOYMENT.md)。**那两份与本页冲突时以本页的两条铁律为准。**

---

## 升级

1. 打开 WebUI 的 **Update** → 检查更新 → 安装
2. 引擎会重启，浏览器因此要求重新登录一次（见下节）
3. 升级后用只读检查器逐项确认：

```sh
sudo ATNAS_SESSION_TOKEN=<token> bash atnas/scripts/upgrade-drill-verify.sh 2>&1 \
  | tee /root/drill-after-upgrade.log
```

升级前建议留一份基线，出问题时方便对账：

```sh
cp -a /etc/nixos /root/etc-nixos-pre-upgrade
nixos-version; readlink -f /run/current-system
sha256sum /var/lib/atnas/{auth.json,settings.json} 2>/dev/null
nft list ruleset > /root/drill-ruleset-before.nft
```

### 更新通道

代码里实现三个通道（名称沿用上游，**以代码为准**）：

| 通道 | 拿到什么 | 稳定性 |
|---|---|---|
| **Mild** | `releases/latest` 里打标签的发布 | 稳定，推荐 |
| **Spicy** | 预发布 tag（`s*`） | 较新特性 |
| **Nasty** | `main` 最新 commit | 前沿，无保证 |

> 发布通道的规划命名是 stable / beta / nightly，但命名切换属于代码改动、未实施。
> 不要在文档或工单里混用两套名字。

## 更新后会被登出（有意的）

交互会话**不落盘**：会话令牌是裸 bearer 密钥，写入磁盘等于任何能读该文件的人都能劫持
所有在线会话。因此引擎一重启就需要重新登录，而每次更新都会重启引擎。

- **API token 不受影响**：它以 SHA-256 哈希持久化，自动化与脚本凭据跨重启继续有效
- 会话有效期本来就是 8 小时
- 旧版本留在 `/var/lib/atnas/auth.json` 里的 `sessions` 数组会被忽略，不会被载入

## 回滚

```sh
sudo reboot
# 引导菜单 → 选上一个 generation
```

旧 generation 自己加载自己的 nftables 基线：内存里的表全被丢弃，起来的只有它自己那张表，
没有孤儿表。状态目录**不需要人工回滚**——两代都不会改写它的位置，所以也不要手工移动或
软链它（`StateDirectory=` 对软链返回 238，引擎起不来）。

回滚后验证：

```sh
sudo ATNAS_EXPECT=rolled-back bash atnas/scripts/upgrade-drill-verify.sh
```

虚拟机里也可以从 hypervisor 层重启（例如 `vmrun stop <vmx> soft && vmrun start <vmx>`）。

### ⛔ 回滚时绝对不要做的事

| 不要做 | 为什么 |
|---|---|
| 在远端会话里 `nft delete table inet atnas` 或 `inet nasty` | 删掉的可能正是当前生效的那张，连接立刻断 |
| 把 `nixos-rebuild switch --rollback` 当作"回滚完成" | 热切不清 nft 状态，两代 `policy drop` 链并存 |
| 把 `/var/lib/atnas` 做成指向别处的软链（例如指回 `/var/lib/nasty`） | systemd 对软链上的 `StateDirectory=` 返回 238，引擎起不来，全端口被 drop |
| 把 `/var/lib/atnas` 移到别处 | 数据从未移动；搬走它等于让引擎读到空目录 |

最后一条的判断方法很简单：

```sh
ls -ld /var/lib/atnas
# 期望：真实目录（不是软链）；StateDirectory= 对软链返回 238
```

## 升级失败怎么办

构建失败就停在那里：上一代仍在运行，迁移单元尚未执行，**没有任何东西被改动**。
把日志原文贴进 issue 再继续：

```sh
journalctl -u nixos-upgrade -n 100
journalctl -u atnas-engine -n 100
```

> `journalctl -u nasty-engine` 返回 "No entries" 是正常的（journald 只按规范 unit 名匹配），
> 排障请用 `atnas-engine`。`systemctl status nasty-engine` 能工作，是因为它是指向
> `atnas-engine` 的符号链接。

## 代码标识符

配置名 `#atnas` 与 `#nasty` 都可用（同一个 `nixosSystem`）；`/var/lib/atnas` 是唯一真实状态
路径。crate、二进制、unit、env 前缀都是 `atnas-*`；旧名只在回滚面保留并被接受：
`nasty-*.service` unit 别名、`services.nasty` 选项别名、`nasty_session` cookie、`NASTY_*` 环境变量。
完整清单与理由见 [HISTORY.md](atnas/HISTORY.md)。
