# ATNAS 更新

> ## ⚠️ 更新源尚未从上游切换
>
> `engine/nasty-system/src/update.rs:37-39` 中 `DEFAULT_NASTY_OWNER = "nasty-project"`、`DEFAULT_NASTY_REPO = "nasty"`、`DEFAULT_NASTY_REF = "main"`。
> **这意味着当前构建的自动更新会拉取上游 NASty 并覆盖 ATNAS 的改动。**
>
> 这是发布阻断项，跟踪于 [atnas/REBRAND.md](atnas/REBRAND.md)。在 A0.6 完成前：
> - 不要在 ATNAS 设备上点击「更新」
> - 若已更新，按本文的手工恢复步骤回到 ATNAS 的 commit

---

正常更新在 WebUI 的 **Settings → Update** 完成。本文覆盖自动更新失败时的手工恢复。

## 更新后会被登出（有意的）

从提交 `05429c05` 起，**交互会话不再持久化**：会话令牌是裸 bearer 密钥，此前会明文写入 `/var/lib/nasty/auth.json`，读到该文件即可劫持所有在线会话（风险登记册 R3）。

因此**引擎重启后需要重新登录**。更新流程本身会重启引擎，所以每次更新后都会要求重新登录一次。

- **API token 不受影响**：它们本来就以 SHA-256 哈希持久化，自动化与脚本凭据跨重启继续有效
- 会话有效期本来就是 8 小时
- `/var/lib/nasty/auth.json` 里由旧版本留下的 `sessions` 数组会被忽略，不会被载入

如果将来需要"更新后保持登录"，正确做法是把会话存为 `hash_token(token)` 并按哈希比较（见 `engine/nasty-engine/src/auth.rs` 中 `AuthState::sessions` 的注释）——**不要**把该字段恢复成原样。

## ATNAS 更新通道

代码当前实现三个通道（名称沿用上游）：

| 通道 | 拿到什么 | 说明 |
|---|---|---|
| **Mild** | 打标签的稳定版（`v*`） | 稳定 |
| **Spicy** | 预发布构建（`s*`） | 较新特性 |
| **Nasty** | main 最新 commit | 前沿，无保证 |

> 宪章规划的发布通道为 **stable / beta / nightly**。命名切换属于代码改动，未实施；以代码为准，勿在文档中使用规划命名。

## 手工恢复到 ATNAS commit

若设备被误更新为上游版本：

```bash
cd /etc/nixos
# 指向 ATNAS 仓库而非上游
git remote set-url origin https://github.com/hnmrxz/atnas
git fetch origin
git reset --hard origin/main
nixos-rebuild switch --flake /etc/nixos#nasty
```

> `#nasty` 是 NixOS 配置名，尚未改名为 `#atnas`（改动会破坏现有 wrapper；见 REBRAND.md）。

## Flake 布局变更（2026 年中）

上游曾把 NixOS flake 从 `nixos/flake.nix` 移到仓库根 `flake.nix`。在此变更之前安装的实例可能自动更新失败，因为运行的引擎引用旧路径。

### 症状

```
error: path '/etc/nixos/flake.nix' does not exist
```

或：

```
error: getting status of '/etc/nixos/flake.lock': No such file or directory
```

### 修复

```bash
cd /etc/nixos
git fetch origin
git reset --hard origin/main
nixos-rebuild switch --flake /etc/nixos#nasty
```

修复后引擎持有正确路径，后续 WebUI 更新恢复正常。

### 重新应用自定义 bcachefs 版本

若你固定过自定义 bcachefs-tools 版本，手工更新后需重新应用：

```bash
# 查看原先的 pin
cat /var/lib/nasty/bcachefs-tools-ref

# 重新应用（把 REF 替换为上一步的值）
cd /etc/nixos
nix flake lock --override-input bcachefs-tools "github:koverstreet/bcachefs-tools/REF"
nixos-rebuild switch --flake /etc/nixos#nasty
```

> 路径 `/var/lib/nasty/`、配置名 `#nasty`、unit `nasty-update` 均为代码标识符，ATNAS 阶段保留原样以避免破坏既有安装。改名计划见 [atnas/REBRAND.md](atnas/REBRAND.md)。
