import type { Catalog } from './types';

/**
 * First-run guidance and empty-state copy.
 *
 * Scope: the dashboard's first-run checklist (`lib/components/dashboard/
 * first-run-checklist.svelte`) and the three empty states it points at
 * (filesystems, sharing, backups). Keys live here rather than in the page
 * fragments so the whole onboarding sequence reads as one unit and can be
 * reviewed against the step model in `lib/first-run.ts`.
 *
 * Conventions: every step carries its own `title` / `why` / `action`, so a step
 * added to `FIRST_RUN_ORDER` needs exactly those three keys. `{done}` and
 * `{count}` in `onboarding.checklist.progress` must exist in both locales.
 */
export const en: Catalog = {
	// ── Dashboard › first-run checklist ──
	'onboarding.checklist.title': 'Get started with ATNAS',
	'onboarding.checklist.body':
		'A new install has nothing to show yet. These three steps turn it into a NAS you can actually use.',
	'onboarding.checklist.progress': '{done} of {count} steps done',
	'onboarding.checklist.dismiss': 'Dismiss checklist',

	// ── Checklist steps (one title / why / action per step id) ──
	'onboarding.step.filesystem.title': 'Create a filesystem',
	'onboarding.step.filesystem.why':
		'A filesystem pools your disks into one place and gives data somewhere to live; shares, backups and apps all store their data on one.',
	'onboarding.step.filesystem.action': 'Create a filesystem',
	'onboarding.step.share.title': 'Create a share',
	'onboarding.step.share.why':
		'A share exposes a subvolume to other machines — SMB for Windows and macOS, NFS for Linux, or a block target for iSCSI and NVMe-oF.',
	'onboarding.step.share.action': 'Open Sharing',
	'onboarding.step.backup.title': 'Schedule your first backup',
	'onboarding.step.backup.why':
		'A backup profile copies the paths you choose to another disk or a remote target on a schedule, so a failed disk is not lost data.',
	'onboarding.step.backup.action': 'Open Backups',
	'onboarding.step.done': 'Done',
	'onboarding.step.todo': 'Not done yet',

	// ── Empty state: Filesystems ──
	'onboarding.empty.filesystems.title': 'No filesystem yet',
	'onboarding.empty.filesystems.body':
		'A filesystem turns physical disks into one usable pool and provides the snapshots, checksums and redundancy everything else relies on. Until one exists, shares, backups, apps and virtual machines have nowhere to store data.',
	'onboarding.empty.filesystems.hint':
		'Pick the disks to use; more disks can be added to the pool later.',
	'onboarding.empty.filesystems.action': 'Create your first filesystem',

	// ── Empty state: Sharing ──
	'onboarding.empty.shares.title': 'Nothing shared yet',
	'onboarding.empty.shares.body':
		'Sharing makes a folder from your filesystem reachable from other machines: SMB for Windows and macOS, NFS for Linux, iSCSI or NVMe-oF for block storage.',
	'onboarding.empty.shares.sequence':
		'Sharing needs a filesystem and a subvolume first — the wizard below creates the subvolume if you do not have one.',
	'onboarding.empty.shares.action': 'Create your first share',

	// ── Empty state: Backups ──
	'onboarding.empty.backups.title': 'No backup profile yet',
	'onboarding.empty.backups.body':
		'A backup profile copies the paths you choose to another disk, an S3 or B2 bucket, an SFTP or rest-server host — on a schedule — and keeps the history you ask it to keep.',
	'onboarding.empty.backups.hint':
		'One profile and one cron line is enough to start; retention can be tightened later.',
	'onboarding.empty.backups.action': 'Create your first backup profile'
};

export const zhCN: Catalog = {
	// ── 仪表盘 › 首次使用清单 ──
	'onboarding.checklist.title': '开始使用 ATNAS',
	'onboarding.checklist.body': '全新安装后这里还没有任何内容。完成以下三步，这台机器才真正成为可用的 NAS。',
	'onboarding.checklist.progress': '已完成 {done}/{count} 步',
	'onboarding.checklist.dismiss': '关闭清单',

	// ── 清单步骤（每个步骤各有标题、原因与操作）──
	'onboarding.step.filesystem.title': '创建文件系统',
	'onboarding.step.filesystem.why':
		'文件系统把多块磁盘组成一个可用的存储池，为数据提供落脚点；共享、备份与应用的数据都存放在它之上。',
	'onboarding.step.filesystem.action': '创建文件系统',
	'onboarding.step.share.title': '创建共享',
	'onboarding.step.share.why':
		'共享把子卷开放给其他设备：Windows 与 macOS 常用 SMB，Linux 常用 NFS，iSCSI 与 NVMe-oF 提供块设备。',
	'onboarding.step.share.action': '前往共享页面',
	'onboarding.step.backup.title': '安排第一次备份',
	'onboarding.step.backup.why':
		'备份配置会按计划把选定的路径复制到另一块磁盘或远端目标，这样硬盘损坏时数据不会一起丢失。',
	'onboarding.step.backup.action': '前往备份页面',
	'onboarding.step.done': '已完成',
	'onboarding.step.todo': '尚未完成',

	// ── 空状态：文件系统 ──
	'onboarding.empty.filesystems.title': '还没有文件系统',
	'onboarding.empty.filesystems.body':
		'文件系统把物理磁盘组合成一个可用的存储池，并提供快照、校验和冗余。在它存在之前，共享、备份、应用与虚拟机都没有地方存放数据。',
	'onboarding.empty.filesystems.hint': '选择要使用的磁盘即可，以后还可以向存储池中添加更多磁盘。',
	'onboarding.empty.filesystems.action': '创建第一个文件系统',

	// ── 空状态：共享 ──
	'onboarding.empty.shares.title': '还没有任何共享',
	'onboarding.empty.shares.body':
		'共享让其他设备可以访问文件系统中的目录：Windows 与 macOS 使用 SMB，Linux 使用 NFS，iSCSI 与 NVMe-oF 提供块存储。',
	'onboarding.empty.shares.sequence': '共享需要先有文件系统和子卷；如果还没有子卷，下面的向导会帮你创建。',
	'onboarding.empty.shares.action': '创建第一个共享',

	// ── 空状态：备份 ──
	'onboarding.empty.backups.title': '还没有备份配置',
	'onboarding.empty.backups.body':
		'备份配置会按计划把选定的路径复制到另一块磁盘、S3 或 B2 存储桶、SFTP 或 rest-server 主机，并按设定的保留策略保存历史版本。',
	'onboarding.empty.backups.hint': '一个配置加一行 cron 计划就足够开始，保留策略以后可以再收紧。',
	'onboarding.empty.backups.action': '创建第一个备份配置'
};
