import type { Catalog } from './types';

/**
 * `/storage` — the Storage Analyzer page.
 *
 * One fragment for the page's own copy plus its navigation label, so this page
 * never edits a shared dictionary. Technical tokens stay Latin (`st_size`,
 * `/files`, GiB, HTTP); every sentence the operator reads is translated, and no
 * size, percentage or duration is baked into the copy because those come from
 * the shared formatters.
 *
 * The two sentences that carry the feature's honesty live here too:
 * `storage.stoppedEarly` (a bound ended the walk, so the sizes are a lower
 * bound) and `storage.hardlinks` (shared bytes are counted once). A translated
 * UI that dropped either would present a partial answer as a complete one.
 */
export const en: Catalog = {
	// ── navigation ──
	'nav.storage': 'Storage Analyzer',

	// ── page chrome ──
	'storage.subtitle':
		'Where the space went: a bounded scan of one filesystem, folder by folder.',
	'storage.loading': 'Loading filesystems',
	'storage.loadError': 'Could not load the filesystems: {error}',
	'storage.noFilesystems': 'No mounted filesystem to analyse.',
	'storage.noFilesystemsHint': 'Mount a filesystem on the Filesystems page first.',
	'storage.empty': 'No scan has run for this filesystem yet.',
	'storage.emptyHint': 'Start a scan to see which folders hold the space.',

	// ── start form ──
	'storage.filesystemLabel': 'Filesystem',
	'storage.filesystemHint': 'Only mounted filesystems can be scanned.',
	'storage.folderLabel': 'Folder to scan',
	'storage.wholeFilesystem': 'The whole filesystem',
	'storage.clearFolder': 'Scan the whole filesystem',
	'storage.chooseFolder': 'Choose a folder',
	'storage.depthLabel': 'Folder depth',
	'storage.depthOption': '{depth} levels',
	'storage.depthHint':
		'Deeper folders are marked as not scanned instead of being silently left out.',
	'storage.start': 'Start scan',
	'storage.starting': 'Starting',
	'storage.rescan': 'Scan again',
	'storage.scanOf': 'Scan of {path}',
	'storage.startedToast': 'Scan started for {path}',

	// ── progress ──
	'storage.scanProgressHeading': 'Scanning',
	'storage.progressLabel': 'Scan progress for {path}',
	'storage.progressText': '{entries} entries · {bytes} counted · {elapsed}',
	'storage.scanFailed': 'The scan failed: {error}',
	'storage.jobErrors': 'Some folders could not be read:',

	// ── report ──
	'storage.breakdownTitle': 'Folders by size',
	'storage.breadcrumbLabel': 'Folder path',
	'storage.breakdownOther': 'Other {count} folders',
	'storage.breakdownEmpty': 'This folder has no subfolders.',
	'storage.openFolder': 'Open {name}',
	'storage.upOneLevel': 'Up one level',
	'storage.truncated': 'not scanned',
	'storage.partial': 'partial',
	'storage.percentOf': '{percent}% of the folder',
	'storage.summary': '{bytes} in {files} files · {dirs} folders · scanned in {elapsed}',
	'storage.bounds':
		'Limits applied: depth {depth}, {entries} entries, {seconds} s, {nodes} folders in the report.',
	'storage.stoppedEarly':
		'Scan stopped early ({reason}) — the sizes below are a lower bound.',
	'storage.stopped.depth': 'folder depth limit',
	'storage.stopped.entries': 'directory entry limit',
	'storage.stopped.time': 'time limit',
	'storage.stopped.report': 'report size limit',
	'storage.stopped.unknown': 'a limit of the scan',
	'storage.unreadable':
		'{count} folders could not be read, so their contents are missing from the totals.',
	'storage.incomplete': 'This answer is incomplete — the sizes below are a lower bound.',
	'storage.hardlinks':
		'Hardlinked files are counted once; {bytes} across {count} extra names is not counted twice.',
	'storage.hardlinksUnavailable':
		'Hardlink tracking reached its limit, so the totals are an upper bound.',

	// ── largest files ──
	'storage.largestTitle': 'Largest files',
	'storage.largestEmpty': 'This scan found no files.',
	'storage.largestCount': 'Top {count} shown',
	'storage.largestHint':
		'A hardlinked file is listed under the first name the scan reached; its bytes are not counted twice.',
	'storage.showInFiles': 'Show in Files'
};

export const zhCN: Catalog = {
	// ── 导航 ──
	'nav.storage': '存储分析',

	// ── 页面框架 ──
	'storage.subtitle': '空间去了哪里：对一个文件系统做有界扫描，逐层查看各文件夹。',
	'storage.loading': '正在加载文件系统',
	'storage.loadError': '无法加载文件系统：{error}',
	'storage.noFilesystems': '没有可分析的已挂载文件系统。',
	'storage.noFilesystemsHint': '请先在“文件系统”页面挂载一个文件系统。',
	'storage.empty': '这个文件系统还没有扫描记录。',
	'storage.emptyHint': '开始一次扫描，看看空间在哪些文件夹里。',

	// ── 扫描表单 ──
	'storage.filesystemLabel': '文件系统',
	'storage.filesystemHint': '只能扫描已挂载的文件系统。',
	'storage.folderLabel': '要扫描的文件夹',
	'storage.wholeFilesystem': '整个文件系统',
	'storage.clearFolder': '扫描整个文件系统',
	'storage.chooseFolder': '选择文件夹',
	'storage.depthLabel': '文件夹层级',
	'storage.depthOption': '{depth} 层',
	'storage.depthHint': '更深的文件夹会被标记为未扫描，而不是悄悄略过。',
	'storage.start': '开始扫描',
	'storage.starting': '正在启动',
	'storage.rescan': '重新扫描',
	'storage.scanOf': '{path} 的扫描',
	'storage.startedToast': '已开始扫描 {path}',

	// ── 进度 ──
	'storage.scanProgressHeading': '正在扫描',
	'storage.progressLabel': '{path} 的扫描进度',
	'storage.progressText': '{entries} 个条目 · 已统计 {bytes} · {elapsed}',
	'storage.scanFailed': '扫描失败：{error}',
	'storage.jobErrors': '有些文件夹无法读取：',

	// ── 报告 ──
	'storage.breakdownTitle': '按大小排列的文件夹',
	'storage.breadcrumbLabel': '文件夹路径',
	'storage.breakdownOther': '其他 {count} 个文件夹',
	'storage.breakdownEmpty': '这个文件夹没有子文件夹。',
	'storage.openFolder': '打开 {name}',
	'storage.upOneLevel': '上一层',
	'storage.truncated': '未扫描',
	'storage.partial': '不完整',
	'storage.percentOf': '占该文件夹 {percent}%',
	'storage.summary': '{files} 个文件共 {bytes} · {dirs} 个文件夹 · 扫描耗时 {elapsed}',
	'storage.bounds': '已应用的上限：层级 {depth}、{entries} 个条目、{seconds} 秒、报告内 {nodes} 个文件夹。',
	'storage.stoppedEarly': '扫描提前停止（{reason}）——下面的容量是下限。',
	'storage.stopped.depth': '文件夹层级上限',
	'storage.stopped.entries': '目录条目上限',
	'storage.stopped.time': '时间上限',
	'storage.stopped.report': '报告大小上限',
	'storage.stopped.unknown': '扫描的某个上限',
	'storage.unreadable': '{count} 个文件夹无法读取，其内容未计入总量。',
	'storage.incomplete': '这个结果不完整——下面的容量是下限。',
	'storage.hardlinks': '硬链接文件只统计一次；{count} 个别名合计 {bytes} 没有被重复计算。',
	'storage.hardlinksUnavailable': '硬链接跟踪达到上限，因此总量是上限值。',

	// ── 最大的文件 ──
	'storage.largestTitle': '最大的文件',
	'storage.largestEmpty': '这次扫描没有发现文件。',
	'storage.largestCount': '显示前 {count} 个',
	'storage.largestHint': '硬链接文件只按扫描先遇到的名字列出，其容量不会被重复计算。',
	'storage.showInFiles': '在文件中显示'
};
