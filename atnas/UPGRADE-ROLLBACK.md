# 升级与回滚（入口；正文已并入 DEPLOYMENT.md）

> **本文不再承载任何步骤。** 升级/回滚/恢复/事故的**唯一正文**是
> [`DEPLOYMENT.md`](DEPLOYMENT.md)。这里只保留一张对照表，理由有两条：
>
> 1. 同一个规程以前抄在两个文件里，而且两份对"回滚"的定义相反 —— 一份要求手工
>    `nft delete`，另一份明令禁止。这类矛盾只能靠"只有一处正文"消除。
> 2. `REBRAND.md`、[`scripts/upgrade-drill.md`](scripts/upgrade-drill.md)、`README.md`、
>    `PROJECT.md` 仍按本文的**章节号**引用（§1、§3、§6）。删文件会让这些引用全部悬空，
>    而它们不在本次改动范围内；保留一张按章节号索引的对照表，引用仍然可读。

## 旧章节 → 现行位置

| 旧章节 | 讲的是什么 | 现在读哪里 |
|---|---|---|
| §0 文档分工 | 谁写规程、谁写判据 | 本节；判据见 [`scripts/upgrade-drill.md`](scripts/upgrade-drill.md) |
| §1 改名后设备上变了什么 | 状态目录、nftables 表、unit 别名 | [DEPLOYMENT.md](DEPLOYMENT.md) §1 |
| §2 升级规程 | 前置条件、升级、验证、幂等 | [DEPLOYMENT.md](DEPLOYMENT.md) §4 |
| §3 回滚 = 重启 | 为什么不能热切、怎么做 | [DEPLOYMENT.md](DEPLOYMENT.md) §5 |
| §4 负向演练 | 双状态目录拒绝、旧表清理由基线完成 | [DEPLOYMENT.md](DEPLOYMENT.md) §6 |
| §5 两次事故 | 事故根因与现行处置 | [DEPLOYMENT.md](DEPLOYMENT.md) §8.1–8.2 |
| §6 废弃步骤隔离区 | **DEP-1 … DEP-5**（不可执行） | [DEPLOYMENT.md](DEPLOYMENT.md) §8.4 |

## 三条硬规则（摘录，完整版在 DEPLOYMENT.md §8.3）

1. **回滚是重启**（或 `nix-env --switch-generation N` + `switch-to-configuration`，然后重启），
   不是 `nixos-rebuild --rollback`。
2. **永不在远端会话里删 `inet atnas` / `inet nasty`**：跨表改名只走某一代自己的基线事务。
3. **`/var/lib/nasty` 是真实目录**，不是软链；`StateDirectory=` 对软链返回 238，
   引擎起不来就等于所有 TCP 端口被 drop（ping 仍然通）。

> 见到"删除 nftables 表""把状态目录做成软链""用 switch --rollback 当回滚"这三类动作，
> 一律视为**已废弃文本**，先回 [DEPLOYMENT.md](DEPLOYMENT.md) §8.4 核对编号。
