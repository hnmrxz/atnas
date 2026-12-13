import type { Catalog } from './types';

/**
 * `/snapshots` — browse a past snapshot as a folder and restore one entry out of
 * it.
 *
 * `nav.snapshots` lives here rather than in `shell.ts` on purpose: shell.ts is
 * the shared shell fragment that parallel page work edits, and a domain fragment
 * owning its own navigation key keeps two agents from touching the same file
 * (the same rule the pages.ts fragment follows for its tooltips).
 *
 * Technical tokens stay Latin (`/fs`, byte units, the `subvolume@snapshot` form);
 * the words around them are translated, and no number is baked into the copy
 * because sizes, percentages and timestamps come from the shared formatters.
 */
export const en: Catalog = {
	// ── navigation ──
	'nav.snapshots': 'Snapshots',

	// ── page chrome ──
	'snapshots.subtitle':
		'Open a past snapshot as if it were a folder and copy one file or folder back into the live filesystem.',
	'snapshots.howItWorks':
		'Snapshots are read-only. A restore only reads from the snapshot and writes into the live tree; the snapshot itself is never modified.',
	'snapshots.loading': 'Loading snapshots',
	'snapshots.loadError': 'Could not load snapshots: {error}',

	// ── filesystem and snapshot pickers ──
	'snapshots.filesystemLabel': 'Filesystem',
	'snapshots.noFilesystems': 'No mounted filesystem is available.',
	'snapshots.snapshotLabel': 'Snapshot',
	'snapshots.loadingSnapshots': 'Loading snapshots',
	'snapshots.pickFilesystemHint': 'Choose a filesystem to see its snapshots.',
	'snapshots.noSnapshots': 'This filesystem has no snapshots yet.',
	'snapshots.createdAt': 'Created {date}',
	'snapshots.lockedUntil': 'Locked until {when}',

	// ── browser ──
	'snapshots.browseTitle': 'Contents of {snapshot}',
	'snapshots.up': 'Up one level',
	'snapshots.emptyFolder': 'This folder is empty.',
	'snapshots.truncated':
		'The folder holds more entries than one listing returns — open a subfolder to see the rest.',
	'snapshots.openFolder': 'Open {name}',
	'snapshots.selectEntry': 'Select {name}',

	// ── restore form ──
	'snapshots.restoreTitle': 'Restore to the live filesystem',
	'snapshots.sourceLabel': 'Source',
	'snapshots.destinationLabel': 'Destination folder',
	'snapshots.destinationPlaceholder': '/fs/tank/restored',
	'snapshots.destinationHint':
		'Must be an existing folder in the same filesystem, and it may not be inside a snapshot.',
	'snapshots.browseDestination': 'Browse',
	'snapshots.pickFolderTitle': 'Choose the restore folder',
	'snapshots.overwriteKeep': 'Keep existing',
	'snapshots.overwriteReplace': 'Replace existing',
	'snapshots.overwriteLegend': 'Existing files',
	'snapshots.overwriteHint':
		'Keep existing is the default: an entry that already exists is refused instead of being overwritten.',
	'snapshots.restore': 'Restore',
	'snapshots.restoring': 'Starting',
	'snapshots.needSelection': 'Select a file or folder in the snapshot first.',
	'snapshots.needDestination': 'Choose a destination folder first.',
	'snapshots.restoreDenied': 'Only an operator or administrator can restore files.',
	'snapshots.queuedToast': 'Restore started',

	// ── restore jobs ──
	'snapshots.jobsTitle': 'Restores',
	'snapshots.jobsEmpty': 'No restore has run in this session.',
	'snapshots.state.running': 'Running',
	'snapshots.state.succeeded': 'Completed',
	'snapshots.state.refused': 'Refused',
	'snapshots.state.failed': 'Failed',
	'snapshots.state.cancelled': 'Cancelled',
	'snapshots.progressLabel': 'Restore of {name}',
	'snapshots.progressKnown': '{done} of {total} ({percent}%)',
	'snapshots.progressUnknown': '{done} restored so far',

	// ── retention policies ──
	'snapshots.policy.title': 'Snapshot retention',
	'snapshots.policy.subtitle':
		'Keep the last N snapshots of a subvolume and thin out the older ones. A policy deletes nothing until you apply it (or a scheduled task does).',
	'snapshots.policy.empty': 'No retention policy yet. Add one to stop snapshots accumulating.',
	'snapshots.policy.loading': 'Loading retention policies',
	'snapshots.policy.loadError': 'Could not load retention policies: {error}',
	'snapshots.policy.refresh': 'Refresh',
	'snapshots.policy.newPolicy': 'Add policy',
	'snapshots.policy.createTitle': 'Add a retention policy',
	'snapshots.policy.editTitle': 'Retention policy for {name}',
	'snapshots.policy.filesystemLabel': 'Filesystem',
	'snapshots.policy.filesystemPlaceholder': 'tank',
	'snapshots.policy.subvolumeLabel': 'Subvolume',
	'snapshots.policy.subvolumePlaceholder': 'data',
	'snapshots.policy.keepLastLabel': 'Keep the last',
	'snapshots.policy.keepLastHint':
		'The newest N snapshots are always kept, whatever else the policy says. Use 1 to keep only the latest.',
	'snapshots.policy.keepDailyLabel': 'Keep daily',
	'snapshots.policy.keepWeeklyLabel': 'Keep weekly',
	'snapshots.policy.keepMonthlyLabel': 'Keep monthly',
	'snapshots.policy.bucketHint':
		'Each bucket keeps the newest snapshot of its period, for the last N periods that have snapshots. 0 turns a bucket off.',
	'snapshots.policy.enabledLabel': 'Policy state',
	'snapshots.policy.enabled': 'Enabled',
	'snapshots.policy.paused': 'Paused',
	'snapshots.policy.enabledHint':
		'A paused policy still shows what it would delete, but will not apply, and scheduled tasks skip it.',
	'snapshots.policy.ruleSummary': '{last} last · {daily} daily · {weekly} weekly · {monthly} monthly',
	'snapshots.policy.off': 'off',
	'snapshots.policy.neverApplied': 'Never applied',
	'snapshots.policy.lastApply': 'Last applied {when}',
	'snapshots.policy.edit': 'Edit',
	'snapshots.policy.save': 'Save policy',
	'snapshots.policy.saving': 'Saving',
	'snapshots.policy.create': 'Create policy',
	'snapshots.policy.cancel': 'Cancel',
	'snapshots.policy.savedToast': 'Retention policy saved',
	'snapshots.policy.delete': 'Delete policy',
	'snapshots.policy.deleteConfirmTitle': 'Delete this retention policy?',
	'snapshots.policy.deleteConfirmMessage':
		'The rule is removed; no snapshot is touched. Snapshots it was keeping become unmanaged again.',
	'snapshots.policy.deletedToast': 'Retention policy deleted',
	'snapshots.policy.preview': 'Preview',
	'snapshots.policy.previewTitle': 'What this policy would do',
	'snapshots.policy.previewFailed': 'Could not compute the plan: {error}',
	'snapshots.policy.previewSummary': '{keep} kept · {remove} to delete · {unmanaged} unmanaged',
	'snapshots.policy.keepHeading': 'Kept',
	'snapshots.policy.deleteHeading': 'Would be deleted',
	'snapshots.policy.deleteEmpty': 'Nothing to delete: the policy already matches the snapshots.',
	'snapshots.policy.previewOneRun':
		'One apply deletes {count} of these; {deferred} are left for a later run (at most {limit} per run).',
	'snapshots.policy.unmanagedHeading': 'Unmanaged — never deleted',
	'snapshots.policy.unmanagedHint':
		'These snapshots have no readable timestamp, so the policy never deletes them. Rename or delete them by hand if they are not needed.',
	'snapshots.policy.protectedNewest': 'The newest snapshot ({name}) is never deleted.',
	'snapshots.policy.dirtyHint':
		'Save the policy first: Preview and Apply always use the saved numbers, so the plan you see is the plan a run executes.',
	'snapshots.policy.apply': 'Apply now',
	'snapshots.policy.applying': 'Applying',
	'snapshots.policy.applyConfirmTitle': 'Delete snapshots outside the retention window?',
	'snapshots.policy.applyConfirm':
		'This permanently deletes {count} snapshots and keeps {kept}. It cannot be undone.',
	'snapshots.policy.applyConfirmDeferred':
		'This permanently deletes {count} snapshots and keeps {kept}. {deferred} more stay until the next run, because a single run deletes at most {limit}. It cannot be undone.',
	'snapshots.policy.applySummary': 'Deleted {deleted}, failed {failed}, deferred {deferred}.',
	'snapshots.policy.applyFailedToast': 'Retention run failed: {error}',
	'snapshots.policy.denied': 'Only an operator or administrator can change retention policies.',
	'snapshots.policy.close': 'Close',
	'snapshots.policy.reason.newest': 'newest',
	'snapshots.policy.reason.keep_last': 'last N',
	'snapshots.policy.reason.keep_daily': 'daily',
	'snapshots.policy.reason.keep_weekly': 'weekly',
	'snapshots.policy.reason.keep_monthly': 'monthly',
	'snapshots.policy.reason.outside_retention': 'outside the window',
	'snapshots.policy.reason.other': 'kept',
	'snapshots.policy.reason.locked': 'locked',
	'snapshots.policy.error.filesystem': 'Choose a filesystem.',
	'snapshots.policy.error.subvolume': 'Enter the subvolume the policy applies to.',
	'snapshots.policy.error.count': 'Keep counts must be whole numbers between 0 and 1000.',
	'snapshots.policy.error.nothingKept':
		'A policy must keep something: raise "Keep the last" to 1, or give a bucket a value above zero.'
};

export const zhCN: Catalog = {
	// ── 导航 ──
	'nav.snapshots': '快照',

	// ── 页面框架 ──
	'snapshots.subtitle': '把过去的快照当作文件夹打开，并把其中某个文件或文件夹复制回活动的文件系统。',
	'snapshots.howItWorks':
		'快照是只读的。还原只从快照读取内容并写入活动目录，快照本身永远不会被修改。',
	'snapshots.loading': '正在加载快照',
	'snapshots.loadError': '无法加载快照：{error}',

	// ── 文件系统与快照选择 ──
	'snapshots.filesystemLabel': '文件系统',
	'snapshots.noFilesystems': '没有已挂载的文件系统。',
	'snapshots.snapshotLabel': '快照',
	'snapshots.loadingSnapshots': '正在加载快照',
	'snapshots.pickFilesystemHint': '请先选择文件系统以查看其快照。',
	'snapshots.noSnapshots': '该文件系统还没有快照。',
	'snapshots.createdAt': '创建于 {date}',
	'snapshots.lockedUntil': '已锁定至 {when}',

	// ── 浏览 ──
	'snapshots.browseTitle': '{snapshot} 的内容',
	'snapshots.up': '返回上一层',
	'snapshots.emptyFolder': '此文件夹为空。',
	'snapshots.truncated': '该文件夹的条目数超过单次列表上限，请打开子文件夹查看其余内容。',
	'snapshots.openFolder': '打开 {name}',
	'snapshots.selectEntry': '选择 {name}',

	// ── 还原表单 ──
	'snapshots.restoreTitle': '还原到活动文件系统',
	'snapshots.sourceLabel': '来源',
	'snapshots.destinationLabel': '目标文件夹',
	'snapshots.destinationPlaceholder': '/fs/tank/restored',
	'snapshots.destinationHint': '必须是同一文件系统中已存在的文件夹，且不能位于快照内部。',
	'snapshots.browseDestination': '浏览',
	'snapshots.pickFolderTitle': '选择还原文件夹',
	'snapshots.overwriteKeep': '保留现有文件',
	'snapshots.overwriteReplace': '覆盖现有文件',
	'snapshots.overwriteLegend': '已存在的文件',
	'snapshots.overwriteHint': '默认为保留现有文件：已存在的条目会被拒绝，而不是被覆盖。',
	'snapshots.restore': '还原',
	'snapshots.restoring': '正在开始',
	'snapshots.needSelection': '请先在快照中选择一个文件或文件夹。',
	'snapshots.needDestination': '请先选择目标文件夹。',
	'snapshots.restoreDenied': '只有运维或管理员可以还原文件。',
	'snapshots.queuedToast': '已开始还原',

	// ── 还原任务 ──
	'snapshots.jobsTitle': '还原任务',
	'snapshots.jobsEmpty': '本次会话还没有还原任务。',
	'snapshots.state.running': '进行中',
	'snapshots.state.succeeded': '已完成',
	'snapshots.state.refused': '被拒绝',
	'snapshots.state.failed': '失败',
	'snapshots.state.cancelled': '已取消',
	'snapshots.progressLabel': '{name} 的还原进度',
	'snapshots.progressKnown': '已还原 {done} / {total}（{percent}%）',
	'snapshots.progressUnknown': '已还原 {done}',

	// ── 保留策略 ──
	'snapshots.policy.title': '快照保留策略',
	'snapshots.policy.subtitle':
		'保留子卷最近的 N 个快照，并把更早的逐渐精简。在你应用策略（或定时任务执行）之前，策略不会删除任何快照。',
	'snapshots.policy.empty': '还没有保留策略。添加一个，快照就不会无限堆积。',
	'snapshots.policy.loading': '正在加载保留策略',
	'snapshots.policy.loadError': '无法加载保留策略：{error}',
	'snapshots.policy.refresh': '刷新',
	'snapshots.policy.newPolicy': '添加策略',
	'snapshots.policy.createTitle': '添加保留策略',
	'snapshots.policy.editTitle': '{name} 的保留策略',
	'snapshots.policy.filesystemLabel': '文件系统',
	'snapshots.policy.filesystemPlaceholder': 'tank',
	'snapshots.policy.subvolumeLabel': '子卷',
	'snapshots.policy.subvolumePlaceholder': 'data',
	'snapshots.policy.keepLastLabel': '保留最近',
	'snapshots.policy.keepLastHint': '无论规则如何，最新的 N 个快照始终保留。设为 1 表示只保留最新一个。',
	'snapshots.policy.keepDailyLabel': '按天保留',
	'snapshots.policy.keepWeeklyLabel': '按周保留',
	'snapshots.policy.keepMonthlyLabel': '按月保留',
	'snapshots.policy.bucketHint':
		'每个周期保留该周期内最新的一个快照，周期数为“有快照的最近 N 个周期”。设为 0 表示关闭该类保留。',
	'snapshots.policy.enabledLabel': '策略状态',
	'snapshots.policy.enabled': '已启用',
	'snapshots.policy.paused': '已暂停',
	'snapshots.policy.enabledHint': '暂停的策略仍会显示将要删除的内容，但不会被应用，定时任务也会跳过它。',
	'snapshots.policy.ruleSummary': '最近 {last} 个 · 每天 {daily} · 每周 {weekly} · 每月 {monthly}',
	'snapshots.policy.off': '关闭',
	'snapshots.policy.neverApplied': '尚未应用',
	'snapshots.policy.lastApply': '上次应用：{when}',
	'snapshots.policy.edit': '编辑',
	'snapshots.policy.save': '保存策略',
	'snapshots.policy.saving': '正在保存',
	'snapshots.policy.create': '创建策略',
	'snapshots.policy.cancel': '取消',
	'snapshots.policy.savedToast': '保留策略已保存',
	'snapshots.policy.delete': '删除策略',
	'snapshots.policy.deleteConfirmTitle': '删除这个保留策略？',
	'snapshots.policy.deleteConfirmMessage': '只会删除规则，不会改动任何快照。它原来保留的快照将重新变为无人管理。',
	'snapshots.policy.deletedToast': '保留策略已删除',
	'snapshots.policy.preview': '预览',
	'snapshots.policy.previewTitle': '该策略会做什么',
	'snapshots.policy.previewFailed': '无法计算计划：{error}',
	'snapshots.policy.previewSummary': '保留 {keep} 个 · 待删除 {remove} 个 · 无法识别 {unmanaged} 个',
	'snapshots.policy.keepHeading': '保留',
	'snapshots.policy.deleteHeading': '将被删除',
	'snapshots.policy.deleteEmpty': '没有需要删除的快照：策略与现有快照已经一致。',
	'snapshots.policy.previewOneRun': '单次应用会删除其中 {count} 个，另有 {deferred} 个留到之后的运行（每次最多 {limit} 个）。',
	'snapshots.policy.unmanagedHeading': '无人管理 —— 永不删除',
	'snapshots.policy.unmanagedHint':
		'这些快照没有可识别的时间，策略永远不会删除它们。如果不再需要，请手动重命名或删除。',
	'snapshots.policy.protectedNewest': '最新的快照（{name}）永远不会被删除。',
	'snapshots.policy.dirtyHint':
		'请先保存策略：预览与应用始终使用已保存的数字，因此你看到的计划就是实际执行的计划。',
	'snapshots.policy.apply': '立即应用',
	'snapshots.policy.applying': '正在应用',
	'snapshots.policy.applyConfirmTitle': '删除保留窗口之外的快照？',
	'snapshots.policy.applyConfirm': '这将永久删除 {count} 个快照，保留 {kept} 个。此操作无法撤销。',
	'snapshots.policy.applyConfirmDeferred':
		'这将永久删除 {count} 个快照，保留 {kept} 个。另有 {deferred} 个会留到下次运行，因为单次运行最多删除 {limit} 个。此操作无法撤销。',
	'snapshots.policy.applySummary': '已删除 {deleted} 个，失败 {failed} 个，延后 {deferred} 个。',
	'snapshots.policy.applyFailedToast': '保留策略执行失败：{error}',
	'snapshots.policy.denied': '只有运维或管理员可以修改保留策略。',
	'snapshots.policy.close': '关闭',
	'snapshots.policy.reason.newest': '最新',
	'snapshots.policy.reason.keep_last': '最近 N 个',
	'snapshots.policy.reason.keep_daily': '按天',
	'snapshots.policy.reason.keep_weekly': '按周',
	'snapshots.policy.reason.keep_monthly': '按月',
	'snapshots.policy.reason.outside_retention': '超出保留窗口',
	'snapshots.policy.reason.other': '保留',
	'snapshots.policy.reason.locked': '已锁定',
	'snapshots.policy.error.filesystem': '请选择文件系统。',
	'snapshots.policy.error.subvolume': '请输入策略作用的子卷。',
	'snapshots.policy.error.count': '保留数量必须为 0 到 1000 之间的整数。',
	'snapshots.policy.error.nothingKept': '策略必须保留一些内容：把“保留最近”设为 1，或给某一类保留设置大于 0 的值。'
};
