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
	'snapshots.progressUnknown': '{done} restored so far'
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
	'snapshots.progressUnknown': '已还原 {done}'
};
