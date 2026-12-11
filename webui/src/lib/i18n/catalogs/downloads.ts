import type { Catalog } from './types';

/**
 * `/downloads` — the download manager page.
 *
 * Technical tokens stay Latin (URL, HTTP, HTTPS, `.part`, GiB, Content-Length);
 * the words around them are translated, and no number is baked into the copy
 * because sizes and percentages come from the shared formatters.
 */
export const en: Catalog = {
	// ── page chrome ──
	'downloads.subtitle':
		'Queue an HTTP or HTTPS download into a folder on this NAS and watch it fill up.',
	'downloads.loading': 'Loading downloads',
	'downloads.empty': 'Nothing has been downloaded yet.',
	'downloads.loadError': 'Could not load the download queue: {error}',

	// ── start form ──
	'downloads.urlLabel': 'URL',
	'downloads.urlPlaceholder': 'https://example.com/image.iso',
	'downloads.urlHint':
		'Only http:// and https:// links. Private, loopback and link-local addresses are refused.',
	'downloads.directoryLabel': 'Destination folder',
	'downloads.directoryPlaceholder': '/fs/tank/downloads',
	'downloads.browse': 'Browse',
	'downloads.directoryHint':
		'Must already exist inside a mounted filesystem; the recycle bin folders are refused.',
	'downloads.filenameLabel': 'File name',
	'downloads.filenamePlaceholder': 'Optional — taken from the URL when empty',
	'downloads.limits':
		'Two downloads run at once. Per file: at most 10 GiB, 5 redirects and 2 hours. Unfinished work is kept in a hidden .part file and never appears under the real name.',
	'downloads.start': 'Start download',
	'downloads.starting': 'Starting',
	'downloads.pickDirectoryTitle': 'Choose the download folder',

	// ── job list ──
	'downloads.state.queued': 'Queued',
	'downloads.state.downloading': 'Downloading',
	'downloads.state.done': 'Done',
	'downloads.state.failed': 'Failed',
	'downloads.state.cancelled': 'Cancelled',
	'downloads.cancelling': 'Stopping',
	'downloads.cancel': 'Cancel',
	'downloads.remove': 'Remove from list',
	'downloads.progressLabel': 'Download progress for {name}',
	'downloads.progressKnown': '{done} of {total} ({percent}%)',
	'downloads.progressUnknown': '{done} downloaded',

	// ── toasts ──
	'downloads.queuedToast': 'Download queued',
	'downloads.cancelledToast': '{name} stopped',
	'downloads.removedToast': '{name} removed from the list',

	// ── per-task detail drawer (R2-06) ──
	'downloads.detail.title': 'Download details',
	'downloads.detail.action': 'Details',
	'downloads.detail.show': 'Details for {name}',
	'downloads.detail.filename': 'File name',
	'downloads.detail.url': 'Source URL',
	'downloads.detail.directory': 'Destination folder',
	'downloads.detail.started': 'Started',
	'downloads.detail.finished': 'Finished',
	'downloads.retry': 'Retry',
	'downloads.retriedToast': 'Retrying {name}',
	// Deleting a row is a typed-name confirmation, because a completed transfer's
	// row is also the record of a file this engine wrote.
	'downloads.deleteConfirmTitle': 'Remove this download?',
	'downloads.deleteConfirmMessage':
		'Remove “{name}” from the queue. A transfer that is still running must be cancelled first, and its partial file is deleted. Type the file name to confirm.'
};

export const zhCN: Catalog = {
	// ── 页面框架 ──
	'downloads.subtitle': '把 HTTP 或 HTTPS 下载任务排入本机某个文件夹，并查看进度。',
	'downloads.loading': '正在加载下载任务',
	'downloads.empty': '还没有任何下载任务。',
	'downloads.loadError': '无法加载下载队列：{error}',

	// ── 新建下载 ──
	'downloads.urlLabel': '链接',
	'downloads.urlPlaceholder': 'https://example.com/image.iso',
	'downloads.urlHint': '仅支持 http:// 与 https:// 链接；私有地址、回环地址与链路本地地址会被拒绝。',
	'downloads.directoryLabel': '目标文件夹',
	'downloads.directoryPlaceholder': '/fs/tank/downloads',
	'downloads.browse': '浏览',
	'downloads.directoryHint': '必须是已挂载文件系统中已存在的目录；回收站目录会被拒绝。',
	'downloads.filenameLabel': '文件名',
	'downloads.filenamePlaceholder': '可留空，留空时从链接中提取',
	'downloads.limits':
		'同时最多两个下载。单个文件上限 10 GiB、最多 5 次重定向、最长 2 小时。未完成的内容保存在隐藏的 .part 文件中，绝不会以真实文件名出现。',
	'downloads.start': '开始下载',
	'downloads.starting': '正在开始',
	'downloads.pickDirectoryTitle': '选择下载文件夹',

	// ── 任务列表 ──
	'downloads.state.queued': '排队中',
	'downloads.state.downloading': '下载中',
	'downloads.state.done': '已完成',
	'downloads.state.failed': '失败',
	'downloads.state.cancelled': '已取消',
	'downloads.cancelling': '正在停止',
	'downloads.cancel': '取消',
	'downloads.remove': '从列表移除',
	'downloads.progressLabel': '{name} 的下载进度',
	'downloads.progressKnown': '已下载 {done} / {total}（{percent}%）',
	'downloads.progressUnknown': '已下载 {done}',

	// ── 提示消息 ──
	'downloads.queuedToast': '已加入下载队列',
	'downloads.cancelledToast': '{name} 已停止',
	'downloads.removedToast': '{name} 已从列表移除',

	// ── 单个任务的详情抽屉（R2-06） ──
	'downloads.detail.title': '下载详情',
	'downloads.detail.action': '详情',
	'downloads.detail.show': '{name} 的详情',
	'downloads.detail.filename': '文件名',
	'downloads.detail.url': '来源链接',
	'downloads.detail.directory': '目标文件夹',
	'downloads.detail.started': '开始时间',
	'downloads.detail.finished': '结束时间',
	'downloads.retry': '重试',
	'downloads.retriedToast': '正在重试 {name}',
	'downloads.deleteConfirmTitle': '移除这个下载任务？',
	'downloads.deleteConfirmMessage':
		'从队列中移除“{name}”。仍在进行中的任务必须先取消，其未完成文件会被删除。输入文件名以确认。'
};
