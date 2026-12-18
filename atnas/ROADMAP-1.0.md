# ATNAS 1.0 出口判据

> **1.0 是什么**：一个普通家庭用户能把数据托付给它的**最小完整产品**。判据不看功能数量，
> 看四件事能不能不找开发者就完成：**装上去 → 用起来 → 升得了 → 恢复得回来**。
>
> **与 [STATUS.md](STATUS.md) 的关系**：STATUS.md §0 那 7 条是 **A1 阶段的出口判据**，它们被
> 吸收为本文件的 §A（自动验收可信度），不重复定义。本文件回答的是另一件事：
> **什么时候可以叫 1.0**。
>
> **判定规则**（与项目铁律一致）：
> 1. 每条判据要么指向一个可点开的 run id / 命令输出 / 文件，要么记"未满足"。**"应该可以"不算。**
> 2. 数字的唯一来源是 [evidence.json](evidence.json)；本文件只引用，不抄写。
> 3. 需要真机的判据，**不能**用 hosted runner 的 hermetic 结果代替（见 §A6）。
> 4. 判据可以**被否决**，但必须先写进本文件并说明理由——不做的事写清楚，比含糊地留着好。

---

## 总览

| 组 | 判据数 | 现状 | 一句话 |
|---|---|---|---|
| A 自动验收可信 | 6 | 🟢 5 / 🟡 1 | 假绿灯时代结束（#96/#97），但真机门禁仍未执行 |
| B 数据安全 | 5 | 🟢 3 / 🟡 1 / ⬜ 1 | 快照与写保护齐了；**磁盘故障演练已实测到"降级+数据存活+容量恢复"**（B5，重建最后一步缺一条命令）；**备份目标侧不可变**仍缺 |
| C 安装与升级 | 6 | 🟢 3 / 🟡 1 / ⬜ 2 | **完整装到磁盘（C1a）、aarch64 启动（C2）、中断可恢复（C5）都已做到**；物理机安装、15 分钟冷装、升级演练仍缺 |
| D 存储与共享（真机） | 4 | 🟡 2 / ⬜ 2 | VM 上成立，物理机上零证据 |
| E 管理与安全 | 4 | 🟢 4 | RBAC/OIDC/审计在；#18 的口径已写进 SECURITY.md 并由测试钉住 |
| F 可用性 | 4 | 🟢 4 | 双语、手机布局、任务中心、通知渠道都在 |
| G 应用生态 | 3 | 🟡 2 / ⬜ 1 | 模板与生命周期在；社区来源与审核缺 |
| H 发布工程 | 3 | 🟡 1 / ⬜ 2 | 有 tag/资产/校验和；**自有二进制缓存未上线** |

**1.0 的硬门槛是 C 与 B3**：没有"完整装到磁盘"就没有产品，只有实验；没有备份目标侧
的不可变保护，勒索软件场景只防住了一半。

---

## A. 自动验收必须可信

| # | 判据 | 现状 | 证据要求 |
|---|---|---|---|
| A1 | 5 个 workflow 在 `main` push 上真实执行（CI / Security / Integration / Nix engine build / Browser E2E） | 🟢 **满足**（run `49083399022`、`49083399028`） | 每个 run 的 job 结论；Browser E2E 的 `hermetic` 必须是 `success` 而非 `skipped` |
| A2 | 台账每个数字带 provenance（run + job + 结论） | 🟢 **满足**（`collect-evidence check` 强制） | `node atnas/scripts/collect-evidence.mjs check` |
| A3 | 门禁把"跳过"与"通过"分开 | 🟢 **满足**（#96 `INCOMPLETE`、#97 `PARTIAL`） | 门禁输出的判定行；跳过必须不叫 PASS |
| A4 | a11y 0 critical / serious，视觉回归 0 像素差 | 🟢 **满足**（29 条路由，11 张基线） | hermetic job 日志原句 |
| A5 | 文档里的数字与 `evidence.json` 一致 | 🟢 **满足**（`check-docs`） | CI 的 `docs-consistency` job |
| A6 | **真机**浏览器门禁（`smoke-desktop` 36 流程）在设备上执行 | 🟡 **未满足**：`appliance` job 结构上不执行（`vars.ATNAS_E2E_BASE` / `secrets.ATNAS_E2E_PASSWORD` 皆空） | 一次 appliance 运行的 job 结论 + artifact；`smoke-desktop` 必须 `0 skipped` |

> A6 是 1.0 前必须消掉的唯一"机制性缺口"：它是唯一能证明桌面模型在**有文件系统**的
> 环境里成立的证据来源。hosted runner 的 hermetic 栈永远代替不了它（那里没有 `/fs`）。

---

## B. 数据安全（产品的核心卖点）

| # | 判据 | 现状 | 证据要求 |
|---|---|---|---|
| B1 | 快照：创建 / 回滚 / 保留策略 / **写保护（WORM）** | 🟢 **引擎与界面均已具备**（#99 引擎 19 条单测；#100/#102 界面；保留计划遵守锁） | 引擎测试；`snapshot.lock.*` 的拒绝语义；保留预览把被锁快照标 `locked` |
| B2 | 备份：加密、去重、增量、恢复、校验（restic 兼容仓库） | 🟢 **满足** | `backup.*` 的测试与 `acceptance-smoke` 的恢复流程 |
| B3a | **备份仓库的写保护（应用层）**：有效期内不 prune、不删 profile，只能延长 | 🟢 **引擎与界面均已具备**（`BackupProfile.immutable_until`；prune 与 `delete_profile` 都遵守；`/backups` 的编辑器有「写保护（天）」与到期显示；4 条引擎单测 + 6 条界面结构门禁） | 单测 + 一次"锁定期内 prune 被跳过、profile 删不掉"的记录 |
| B3 | **备份目标侧的不可变保护**（对象锁 / 追加写目标） | ⬜ **未满足**：B3a 只约束 ATNAS 自己的保留策略；持有目标凭据的人仍可删仓库。[FEATURE-PARITY.md](FEATURE-PARITY.md) 记 ❌ | 一个"删除会被目标拒绝"的实测记录（S3 Object Lock / PBS / append-only 目标） |
| B4 | 恢复演练：从备份恢复一个子卷并校验内容 | 🟡 **有工具，缺一次带日期的真机记录** | `acceptance-smoke.mjs` 的运行输出 + 恢复后校验 |
| B5 | 磁盘故障路径：单盘丢失后池的行为与重建步骤 | 🟡 **行为已实测、重建只完成一半**（2026-12-14，演练 ISO + 串口，见 §B5-注）：双盘 `--replicas=2` 池写入 8 MiB（sha256 `bf5fa331…`）→ 拿掉一块盘 → **默认挂载被拒**（`insufficient_devices_data_intact`）→ `-o degraded` 挂载成功、**数据哈希完全一致**、usage 显示单盘 7.76 GB 且 device 1 `offline` → `bcachefs device add` 把容量恢复到 2 块盘、usage 回到「at 2 replicas」，**但** bcachefs 1.39 没有 `data rereplicate` 子命令，旧数据的显式再复制还没验证 | 一次受控故障演练：拔盘/模拟掉线 → 池降级 → 重建 |

---

## C. 安装与升级（1.0 的硬门槛）

| # | 判据 | 现状 | 证据要求 |
|---|---|---|---|
| C1a | **完整安装到磁盘**（QEMU/loop 磁盘镜像，即安装器的真实代码路径） | 🟢 **通过**（2026-12-13）：`atnas-install --disk /dev/loop0 --mode whole --boot-mode bios --yes` 跑完 → `Installation complete`；随后用 QEMU 从该盘启动，到达 `atnas login:`（截图 [evidence/c1a-boot-login.png](evidence/c1a-boot-login.png)）。**第一版安装不可启动**（[evidence/c1a-boot-failed-before-fix.png](evidence/c1a-boot-failed-before-fix.png)：`Failed to mount /sysroot`），原因是 loop 目标让 `nixos-generate-config` 把**镜像文件路径**写成根设备；修法与边界见下方 §C-注 | 安装日志 + 首次启动截图（已在仓库内） |
| C1b | **物理机完整安装到磁盘并首次启动** | ⬜ **未满足**：只到 QEMU 里的安装器提示符（v0.1.4） | 物理机上的完整日志（分区、格式化、引导、首次登录）+ 截图 |
| C2 | aarch64 ISO 启动到安装器 | 🟢 **通过**（2026-12-13）：`atnas-installer-aarch64.iso`（1,346,760,704 B）在 QEMU `-M virt -cpu cortex-a72` 下从 EDK2 固件启动，到达 `atnas login: root (automatic login)`，屏幕上有 `ATNAS — Storage with attitude`、`Run the guided installer: atnas-install`、两种安装模式菜单（截图 [evidence/c2-aarch64-installer.png](evidence/c2-aarch64-installer.png)）。**边界见 §C2-注** | 启动命令 + 画面记录（已在仓库内） |
| C3 | 升级 A→B 的 WebUI 路径 + 回滚，且有演练记录 | 🟡 **规程齐备**（[UPGRADE-ROLLBACK.md](UPGRADE-ROLLBACK.md)），缺最近一次带日期的演练 | 升级与回滚各一次执行记录，含 generation 列表与最终健康检查 |
| C4 | 全新安装 ≤ 15 分钟 | ⬜ **未满足**：无自有缓存时 15–40 分钟（#11） | 自有二进制缓存上线后的一次冷装计时 |
| C5 | 安装中断/断电后不产生"半边状态" | 🟢 **通过**（2026-12-13 实测）：拷贝阶段 `SIGKILL` 整个安装进程树后，目标盘只剩 **4 个** store 路径，**没有** boot loader、**没有** system profile → 不可启动、也不自称已安装；在同一块盘上重跑安装器 → `Installation complete`，从该盘启动到达 `atnas login:`（截图 [evidence/c5-recovery-boot.png](evidence/c5-recovery-boot.png)）。细节与边界见 §C5-注 | 中断后磁盘残留清单 + 重跑成功 + 启动画面 |

---

## C1a-注：loop 目标的硬件档案（2026-12-13 实测）

`ATNAS_INSTALL_ALLOW_LOOP=1` 让安装器可以对一个 loop 设备安装（用于没有第二块盘的机器）。
安装本身跑通了，但**装出来的系统不能启动**：

- `nixos-generate-config --root /mnt` 读挂载源，看到 loop 设备，就把**镜像文件路径**写成根设备：
  `fileSystems."/" = { device = "/root/atnas-disk0.img"; options = [ "loop" ]; }`；
- 把同一份镜像作为普通磁盘交给 VM 启动时，initrd 里没有那个文件 → `Failed to mount /sysroot`
  → 直接进 emergency mode（[evidence/c1a-boot-failed-before-fix.png](evidence/c1a-boot-failed-before-fix.png)）。

修法：`ALLOW_LOOP=1` 时不用宿主探测出来那份档案，改写成分区标签（安装器本来就写
`ATNAS_ROOT`）：`device = "/dev/disk/by-label/ATNAS_ROOT"`，并把 `swapDevices` 清空（宿主 swap
的 UUID 在目标机上毫无意义）。改完重装 → 从同一块盘启动 → 到达 `atnas login:`。

**这条修法验证时打的是 v0.1.4 的 `installer.sh`**（安装器 pin 住那个 tag，新树装旧 tag 会先被
预检拦住，见下一节），随下一个 tag 发布。

---

## B5-注：故障注入演练（2026-12-14 实跑；2026-12-13 的三次失败留在下面）

### 2026-12-14：演练跑到了"降级 + 数据存活 + 容量恢复"，重建的最后一步还差一条命令

环境：`nix build .#nixosConfigurations.atnas-iso-drill…isoImage` 建出的演练 ISO（串口 + root 自动
登录），QEMU 加两块 8 GiB 磁盘，命令通过串口逐条驱动。

```
# 阶段 1：双盘镜像池
$ bcachefs format --replicas=2 --label b5 /dev/vda /dev/vdb
$ mount -t bcachefs /dev/vda /mnt/pool
  mounting with 2/2 devices, current redundancy 1
$ dd if=/dev/urandom of=/mnt/pool/keepme.bin bs=1M count=8
$ sha256sum /mnt/pool/keepme.bin
bf5fa33194c93a4cf28c190ec9dad5f3099d52c3549813b089c9f535a882123c  /mnt/pool/keepme.bin
$ bcachefs fs usage /mnt/pool
Size: 15662873600 … at 2 replicas: 15390158336 … undegraded … 2x: 15204352

# 阶段 2：重启时只挂一块盘（另一块模拟丢失）
$ mount -t bcachefs /dev/vda /mnt/pool
error starting filesystem: insufficient_devices_data_intact     ← 默认拒绝
$ mount -t bcachefs -o degraded /dev/vda /mnt/pool
/dev/vda on /mnt/pool type bcachefs (rw,relatime,degraded=yes)  ← 显式降级挂载成功
$ sha256sum /mnt/pool/keepme.bin
bf5fa33194c93a4cf28c190ec9dad5f3099d52c3549813b089c9f535a882123c  ← 与阶段 1 完全一致
$ bcachefs fs usage /mnt/pool
Size: 7760133632 … at 2 replicas: 0 … Device label b5 (device 1): dev-1 offline

# 阶段 3：加一块空盘做替换
$ bcachefs device add /mnt/pool /dev/vdb
$ bcachefs fs usage /mnt/pool
Size: 15591570432 … at 2 replicas: 15389900288 …
$ bcachefs show-super /dev/vda | grep Devices   →  Devices: 3（两块 b5 + 一块未标）
```

**这条证据证明了什么**：单盘丢失后，池**默认拒绝挂载**（不会悄悄带着缺盘跑）、显式 `degraded`
才上线、**已写入的数据一个字节没丢**、`device add` 能把容量重新加到两块盘。

**这条证据没证明**：
- **旧数据的再复制**没有验证成功：bcachefs 1.39 里没有 `bcachefs data rereplicate` 子命令
  （执行它只是打印帮助），所以"盘拔掉再插回来/换新盘之后，旧的单副本数据被重新做成双副本"
  这一步只到"容量恢复"，没到"冗余恢复"。这是 B5 剩下的最后一步；
- 没有测 `device remove` / `device offline` 的产品内路径（演练用的是"物理上少一块盘"）；
- 没有在**装好的 ATNAS** 上演练（用的是演练 ISO 的 live 环境），所以 ATNAS 自己的池管理界面
  与告警没有参与。

### 2026-12-13：三次尝试为什么没打通（保留，避免重复）

B5 要的是"单盘丢失 → 池降级 → 重建"的受控记录。演练需要一个**带 bcachefs 的 shell** 和一个
**可以被拿掉的磁盘**。这个环境里两条都没打通，三次尝试的结论如下：

| 尝试 | 做法 | 卡在哪 |
|---|---|---|
| 1 | 直接在宿主 WSL 里对 loop 设备建 bcachefs 池 | `modprobe bcachefs` → `Module not found`；`/proc/filesystems` 里没有 bcachefs。WSL2 内核（`6.18.54.1-microsoft-standard-WSL2`）不带它 |
| 2 | 用 C1/C5 装好的镜像 + QEMU 三块盘（系统盘 + 两块 8 GiB 演练盘），串口拿 shell | 镜像只在 **tty1** 自动登录 root；串口 getty 要密码而 root 无密码（`--no-root-passwd`）→ `Login incorrect`。想加 systemd drop-in 让串口自动登录，但 `/etc/systemd/system` 是 `/etc/static/systemd/system` 的符号链接（指向 store），写不进去；改用 `init=/bin/sh` 后 guest 卡在 stage-1（"Starting initrd.target"），串口再无输出 |
| 3 | 换成 live ISO（其闭包里有 bcachefs-tools） | ISO 的 kernel cmdline 没有 `console=ttyS0`，串口一个字都不出。要让它有，必须重打 ISO 或用 `-kernel/-initrd` 自己给 cmdline——后者试过一次（装好的系统的 kernel+initrd + `root=/dev/disk/by-label/ATNAS_ROOT`），initrd 挂根失败进了 emergency mode |

**下一次的正确做法**（写下来，避免重复上面三条路）：

1. 最省事：给镜像加一个可写的串口自动登录单元——把 drop-in 放到 `/etc/systemd/system/` 的
   **真实目录**（先 `rm` 掉那个 store 符号链接，或在镜像构建期用 `systemd.services` 注入），
   而不是试图穿过符号链接；
2. 或者：构建一个带 `boot.kernelParams = [ "console=ttyS0,115200" ]` 与串口自动登录的
   **演练镜像**，这样串口进去就是 root shell，演练脚本可完全自动化；
3. 或者：用 `-kernel/-initrd` 直启并显式给 `root=fstab`（GRUB 用的就是它），而不是
   `root=/dev/disk/by-label/...`——后者在 stage-1 里没被接受。

**本轮已经把方案 2 做成了代码**：`flake.nix` 里新增 `atnas-iso-drill`——同样的 ISO 模块，
加上串口控制台与 `serial-getty@ttyS0` 的 root 自动登录。配置可求值（这就是证据）：

```console
$ nix eval --json /root/atnas-drill#nixosConfigurations.atnas-iso-drill.config.boot.kernelParams
["console=ttyS0,115200","nohibernate","root=fstab","loglevel=4","lsm=landlock,yama,bpf"]
$ nix eval --json /root/atnas-drill#nixosConfigurations.atnas-iso-drill.config.systemd.services."serial-getty@ttyS0".serviceConfig.ExecStart
["/nix/store/…-util-linux-2.42.4-bin/bin/agetty --autologin root --noclear --keep-baud 115200,57600,38400 %I $TERM"]
```

（求值是在 `/root/atnas-drill` 这份 Linux 侧拷贝上做的：worktree 的 `.git` 指向 Windows 路径，
WSL 里的 nix 读不了它。）

**还没做**：构建这个 ISO 并用它跑完演练。ISO 构建要十几分钟，本轮时间不够；下一步就是
`nix build .#nixosConfigurations.atnas-iso-drill.config.system.build.isoImage` → 用三块盘启动 →
建池 → 拿掉一块 → 记录降级与重建。

**已准备好的部分**（本轮写成脚本，等上面任一条件具备即可跑）：三盘 QEMU 启动（系统盘 + 两块
演练盘，`-serial unix:`）、一个"连上串口 → 等提示符 → 逐条执行并回收输出"的 Python 驱动。
它们现在放在工作区外的 `_scratch/`，**不进仓库**——没跑通的脚本进仓库就是负债。

**2026-12-13 23:40 追加：演练环境的硬阻断。** 在构建演练 ISO 时，宿主 WSL 实例的根文件系统出现
I/O 错误并被内核重挂为只读（`mount` 自己就报 `Input/output error`），随后 WSL2 以
`Wsl/Service/E_UNEXPECTED` 拒绝启动该发行版。机器上另一台发行版仍可用，但里面**没有** nix、
没有 C1/C5 装好的镜像、也没有演练工具链。结论：**B5、C3、B4 这类需要 Linux 客机或引擎的演练，
在该环境重建之前一条都推不动**。重建成本 = 新发行版 + 装 nix + 一次完整下载，属于下一轮的起点，
不是这份文档能绕开的。

---

## C5-注：中断演练（2026-12-13 实测，可复跑）

```bash
# 1. 24 GiB loop 盘，跑真安装器；等到日志出现 `copying path`（正在往目标写系统）
ATNAS_INSTALL_ALLOW_LOOP=1 ATNAS_INSTALL_ALLOW_LOOP=1 \
  atnas-install --disk /dev/loop0 --mode whole --boot-mode bios --yes --no-reboot &
# 2. 模拟断电：整棵树 SIGKILL
pkill -9 -f nixos-install; pkill -9 -f atnas-install
# 3. 检查残留
mount /dev/loop0p2 /mnt && ls /mnt            # boot etc lost+found nix tmp.* var
find /mnt/nix/store -maxdepth 1 -mindepth 1 | wc -l    # 4
test -f /mnt/boot/grub/grub.cfg && echo has-grub || echo no-grub   # no-grub
test -L /mnt/nix/var/nix/profiles/system && echo has-profile || echo no-profile  # no-profile
# 4. 恢复：同一块盘直接重跑安装器
atnas-install --disk /dev/loop0 --mode whole --boot-mode bios --yes --no-reboot
#    → Installation complete；从该盘启动 → atnas login:
```

**结论**：中断留下的磁盘**分区表存在、根文件系统存在、但不可启动**，也不会被误当成已安装
（没有 boot loader、没有 system profile、store 只有 4 个路径）。恢复路径是**直接重跑**，
安装器不要求先擦盘。

**这条证据没证明**：
- 没有演练"写到一半断电导致文件系统损坏"（用的是 SIGKILL，不是真掉电）；
- 没有演练"中断发生在引导安装阶段"（`grub-install` 正在写 MBR 的那一刻）；
- 恢复是**重跑**，不是"断点续传"：已拷贝的 store 路径会被 Nix 复用，但安装步骤从头再来。

**演练环境须知**：第一次尝试因宿主 WSL 的 `/etc/resolv.conf` 是符号链接、被安装器挂载到
`/mnt` 后失效而在拷贝前失败（`getting attributes of path /mnt/wsl/resolv.conf`）——那是环境
问题，不是产品行为；加上把目标里的 resolv.conf 换成真文件的辅助循环后才走到拷贝阶段。

---

## C2-注：aarch64 是怎么启动的（2026-12-13 实测，可复跑）

```bash
# 1. 取发布资产（1,346,760,704 B）与其校验和
gh release download v0.1.4 --pattern 'atnas-installer-aarch64.iso*'

# 2. aarch64 的 QEMU 与 EDK2 固件都来自 nixpkgs 的 qemu（不需要交叉编译）
nix shell nixpkgs#qemu --command bash -lc '
  QEMU=$(command -v qemu-system-aarch64)
  FW=$(dirname "$QEMU")/../share/qemu/edk2-aarch64-code.fd
  "$QEMU" -M virt -cpu cortex-a72 -smp 2 -m 4096 \
    -bios "$FW" \
    -drive file=atnas-installer-aarch64.iso,media=cdrom,readonly=on \
    -display none -monitor unix:/tmp/a.sock,server,nowait -daemonize
  sleep 240                       # TCG 模拟：固件 + 内核 + 安装器要几分钟
  echo "screendump /tmp/a.ppm" | socat - UNIX-CONNECT:/tmp/a.sock
'
```

**这条证据证明了什么**：发布出来的 aarch64 镜像**能**在 UEFI 下引导，内核、initrd、安装器
脚本、自动登录都在 aarch64 上工作。

**这条证据没证明什么**：
- 没有在 aarch64 **物理机**上跑过（C1b 是 x86 物理机，也还没做）；
- 没有在 aarch64 上**完成安装**（C1a 的安装只在 x86_64 的 loop 镜像上做过）；
- TCG 模拟的时序与真机不同，启动耗时没有参考价值。

---

## C-注：安装器与 tag 的耦合（2026-12-13 实测）

安装器安装的是 **pin 住的 release tag**，而渲染系统 flake 的模板来自**当前这棵树**。
模板按路径引用 `${atnas}/nixos/modules/…`，所以只要树与 tag 之间发生过重命名，安装器就
装不了它自己 pin 的那个版本：

- 品牌迁移把 `nixos/modules/atnas.nix` 改名成 `atnas.nix`（issue #12）；
- `installerAtnasRef = "v${atnas-version}"` 仍然是 `v0.1.4`，而 v0.1.4 的树里只有 `atnas.nix`；
- 实测：从 `main` 构建的安装器在**磁盘变更之前**的评估步骤就失败 ——
  `error: path '«github:hnmrxz/atnas/39ec5563…»/nixos/modules/atnas.nix' does not exist`；
- 同一份磁盘、同一个环境，**从 tag 构建的安装器**能通过这一步 —— 所以 tag 自身自洽，
  坏的是"用新树装旧 tag"这条路径。

这条路径正是 `nix run .#installer` 与 C1/C2 的验收路径，因此本轮加了**预检**：解析 pin 的
输入，逐个检查模板引用的文件是否存在，缺失时在磁盘被动之前给出指名到文件与 tag 的报错。

**1.0 之前要做的根因修复**（预检只能把缺口讲清楚，不能解决它）：安装器应当安装**它自己
随镜像携带的那棵树**，而不是再去 GitHub 取一个可能对不上的 tag。

---

## D. 存储与共享（必须在物理硬件上成立）
| # | 判据 | 现状 | 证据要求 |
|---|---|---|---|
| D1 | bcachefs 池：创建 / 扩容 / 降级 / scrub / 压缩 / 校验和 | 🟡 **VM 上成立，物理机零证据** | 物理主机上的池生命周期记录 |
| D2 | NFS / SMB / iSCSI / NVMe-oF 的读写与每共享 ACL | 🟡 **VM 上成立** | 真机四协议各一次读写 + 权限拒绝记录 |
| D3 | PCIe/USB 直通 + IOMMU 分组 | ⬜ **零物理验证**（A3 相位） | `iommu` 分组表 + 一次成功直通 |
| D4 | 硬件协议（[HISTORY.md](HISTORY.md) §4 的 P0 项） | ⬜ **未执行**（issue #8，无物理靶机） | 靶机执行日志；这是 A0 未闭合的唯一原因 |

---

## E. 管理与安全

| # | 判据 | 现状 | 证据要求 |
|---|---|---|---|
| E1 | 角色（Admin/Operator/ReadOnly/User）+ OIDC + WebAuthn | 🟢 **满足** | `authorization_guard_tests`；OIDC/WebAuthn 的端到端记录 |
| E2 | 破坏性动作进审计日志 | 🟢 **满足**（含快照锁的 set/release） | `auth::audit` 的落盘记录 |
| E3 | 限定会话能看到多少整机信息有明确口径（#18） | 🟢 **满足**（2026-12-13 核对）：口径写在 [SECURITY.md](../SECURITY.md) §"Session visibility policy (the A0.5 decision)"——整机清单（含 `system.disks` 的型号/序列号/固件）对限定会话**可读**、`device.list` 与 `system.status` **被拒**、`fs.dependents` 只能指名自己的文件系统、owner 限定的列表读是**过滤**而非拒绝，并写明这是产品决策。测试钉住它们：`router/scoped_inventory_tests.rs` 的 `MACHINE_READS` 表逐方法记录 verdict，`fs_dependents_refuses_a_sibling_filesystem_name_today` 钉住"兄弟名被拒"。**实测**：run `49119833018` 的 `Engine (fmt, clippy, test)` job（5m28s，✅）日志里 `test router::scoped_inventory_tests::fs_dependents_refuses_a_sibling_filesystem_name_today ... ok`，该模块 30 条测试全绿 | 上述文件位置 + Engine job 日志 |
| E4 | 代码内品牌标识符迁移完成（#12） | 🟡 **回滚面保留**（`atnas-*.service`、`services.atnas`、`atnas_session`、`ATNAS_*`、`x-atnas-*`） | 迁移 + **一次回滚演练**证明兼容层可去 |

### E3-注：这条为什么从 🟡 改成 🟢（2026-12-13 核对）

issue #18 是 **CLOSED**，结论按"方案 3（把现状写成实话）"落地。核对代码后确认三件东西都在：

| 交付物 | 位置 | 内容 |
|---|---|---|
| 写下来的口径 | `SECURITY.md` §"Session visibility policy (the A0.5 decision)" | 允许：`system.disks`（型号/序列号/固件）、`system.stats`、`apps.*`、`firmware.devices` 等；拒绝：`device.list`、`device.external.list`、`system.status`；`fs.dependents` 只能指名自己；owner 限定的列表读是过滤 |
| 逐方法的分类表 | `router/scoped_inventory_tests.rs` 的 `MACHINE_READS` | 每条 `MachineRead` 带 `verdict` / `scope` / `enforcing`（指向具体代码位置）/ `decision`；改口径必须改表 |
| 兄弟名的拒绝 | 同上 `fs_dependents_refuses_a_sibling_filesystem_name_today` | 钉住 `fs.dependents` 留在 `filesystem_param` 的 `name` 组——删掉这一行就重新开洞，测试会红 |

ROADMAP 之前写"口径未定"是因为**没有去读这份已存在的交付物**，属于台账陈旧，不是产品缺口。

**仍然存在的残余**（不影响这条判据，但记下来）：
- 机器可读契约里这些方法的 `x-atnas-access` 仍是 `role_based`，而实际行为对限定会话还会拒绝
  兄弟名。客户端的自动推导会偏保守（少给权限），不会越权；要让契约"说出"这层语义，得改
  `registry/methods.rs` 的描述并重新生成 `AUTHZ-MATRIX.md`，那是另一件事；
- `system.disks` 对限定会话可读是**产品决策**，序列号可用于指纹识别——这条写在 `MACHINE_READS`
  的 `decision` 字段里，将来要收紧就改那一行。

---

## F. 可用性

| # | 判据 | 现状 | 证据要求 |
|---|---|---|---|
| F1 | 手机浏览器（375px）完整可用 | 🟢 **满足**（手机模型 + 无横向溢出断言） | `smoke-e2e` 的 375px 断言 |
| F2 | 中英双语覆盖主界面，且有棘轮 | 🟢 **满足** | i18n 棘轮测试 |
| F3 | 任务中心覆盖 6 类任务，"关窗 ≠ 取消" | 🟢 **满足** | `task-center.test.ts` + #89 |
| F4 | 通知渠道（SMTP / Telegram / Webhook / ntfy / Signal）与投递历史 | 🟢 **满足**（比外界报告以为的强） | `system.notifications.*` + 历史记录端点 |

---

## G. 应用生态

| # | 判据 | 现状 | 证据要求 |
|---|---|---|---|
| G1 | 官方模板 + 分类 / 更新 / 卸载（`keep_data` 两个答案） | 🟡 **模板 14 个**，生命周期齐备 | `apps.*` 测试 + 桌面门禁 A10/A11/A31 |
| G2 | 社区来源与审核（第三方模板进入商店） | ⬜ **未满足**：只有仓库内模板 | 一条第三方模板的审核/签名流程 |
| G3 | 部署失败的恢复体验（失败原因、重试、回滚） | 🟡 **部分**（`jobs.list` 带失败原因） | 一次失败部署的界面记录 |

---

## H. 发布工程

| # | 判据 | 现状 | 证据要求 |
|---|---|---|---|
| H1 | 版本号 / tag / CHANGELOG / 双架构资产 / 校验和 | 🟢 **满足**（v0.1.4） | release 资产与 `SHA256SUMS` |
| H2 | **自有二进制缓存上线并预热**（#11） | ⬜ **未满足**：只有 `atnas.binaryCache.*` 配置能力 | 缓存命中率与冷装耗时对比 |
| H3 | 发布说明与已知问题随版本走 | 🟡 **部分**（CHANGELOG 有，已知问题散在文档） | 每个 release 附已知问题清单 |

---

## 阶段划分

| 阶段 | 必须满足 | 可以残缺 |
|---|---|---|
| **Beta（内部可用）** | A1–A5、B1、B2、C1a、C2、C3、D1（VM）、D2（VM）、E1–E2、F1–F4、H1 | A6、B3–B5、C1b、D3–D4、G2 |
| **RC（可对外发镜像）** | Beta + A6、C1b、B4、G3 | B3、B5、D3–D4、E3–E4、H2、C5（已通过，保留在此仅作提醒） |
| **1.0** | **全部 A–H**，且每组都有真机证据 | 无 |

> 今天（`1884c561`）的位置：**Beta 的大部分已成立**，但 Beta 自己要求的 A6 之外还有
> C3 的"最近一次演练"、B4 的"带日期的恢复记录"两项欠账。**离 RC 还差三个物理/镜像事实**：
> 完整安装、aarch64 启动、物理硬件协议。

---

## 明确不在 1.0 范围内（刻意的取舍）

写在这里是为了让"没做"变成决定，而不是遗漏：

- **原生手机 App**：1.0 交付 PWA；后台自动备份的缺口写在 [PHOTO-BACKUP.md](PHOTO-BACKUP.md)。
- **集群与 HA、Ceph**：单机产品。多节点是 2.x 的事（与 Proxmox 对标的是另一条产品线）。
- **BT/PT 下载、同步客户端、监控/NVR、企业备份（AB4B）**：见 [FEATURE-PARITY.md](FEATURE-PARITY.md) 的 ❌ 行。
- **邮件/日历/笔记**：与 NAS 核心目标偏离。

---

## 更新规则

- 完成一条判据时：在本文件改状态、在 [STATUS.md](STATUS.md) 或对应文档留 run id / 命令输出，
  **同一 PR** 内更新 [evidence.json](evidence.json)（若数字变化）。
- 新增判据时：说明它拦住的是哪一类失败，以及为什么 1.0 之前必须解决。
- 否决判据时：从表里移到"不在 1.0 范围"并写理由，不要静默删除。
