/**
 * Phone photo backup (foreground PWA) — its own fragment.
 *
 * One feature, one file: the panel, the queue states and every policy
 * explanation live here so the copy can be reviewed together, and so this
 * change never touches the shared `pages.ts` / `components.ts` fragments that
 * other work streams are editing. Keys are prefixed `photoBackup.` and carry
 * both locales, which `catalogs.test.ts` enforces.
 *
 * The blockers are written as *sentences the user reads* rather than as error
 * codes: §9.1 of `atnas/PHOTO-BACKUP.md` is a promise that the UI never claims a
 * policy it cannot evaluate, and that promise is only kept if the copy says so.
 */

import type { Catalog } from './types';

export const en: Catalog = {
	'photoBackup.title': 'Back up this phone',
	'photoBackup.subtitle':
		'Copy photos and videos from this browser into a folder on the NAS, and skip the ones that are already there.',
	'photoBackup.foregroundOnly':
		'Only runs while this tab is open and in front. Switching apps or locking the phone stops the transfer at the current chunk; it continues when you come back.',
	'photoBackup.roleHint': 'Uploading needs the Operator role or higher.',

	'photoBackup.device.title': 'This device',
	'photoBackup.device.nameLabel': 'Device name',
	'photoBackup.device.namePlaceholder': 'My phone',
	'photoBackup.device.save': 'Save name',
	'photoBackup.device.saved': 'Device name saved.',
	'photoBackup.device.lastSuccess': 'Last complete backup: {when}',
	'photoBackup.device.never': 'No complete backup yet',
	'photoBackup.device.lastRun': 'Last attempt: {status} · {uploaded} uploaded, {failed} failed',

	'photoBackup.destination.title': 'Destination folder',
	'photoBackup.destination.label': 'Folder (relative to /fs)',
	'photoBackup.destination.placeholder': 'photos/2024',
	'photoBackup.destination.useCurrent': 'Use the folder shown on the wall',
	'photoBackup.destination.hint':
		'Files land in this folder and appear on the timeline above once they are uploaded.',

	'photoBackup.policy.title': 'When to upload',
	'photoBackup.policy.on': 'On',
	'photoBackup.policy.off': 'Off',
	'photoBackup.policy.wifiOnly': 'Wi-Fi only',
	'photoBackup.policy.chargingOnly': 'Only while charging',
	'photoBackup.policy.autoResume': 'Continue by itself when the connection returns',
	'photoBackup.policy.networkKnown': 'Network: {type}',
	'photoBackup.policy.networkUnknown':
		'This browser does not report the network type, so "Wi-Fi only" cannot be evaluated. Uploads are not blocked by it.',
	'photoBackup.policy.batteryUnsupported':
		'This browser does not expose battery state, so "Only while charging" is unavailable here.',
	'photoBackup.policy.batteryKnown': 'Battery: {level}% · {state}',
	'photoBackup.policy.charging': 'charging',
	'photoBackup.policy.discharging': 'on battery',
	'photoBackup.policy.batteryLow': 'Battery is at {level}%. Consider charging before a large backup.',

	'photoBackup.pick': 'Choose photos and videos',
	'photoBackup.pickHint':
		'The phone\'s own picker is used: there is no watching the camera roll in the background.',
	'photoBackup.start': 'Start backup',
	'photoBackup.pause': 'Pause',
	'photoBackup.resume': 'Resume',
	'photoBackup.cancel': 'Stop',
	'photoBackup.close': 'Close',
	'photoBackup.retry': 'Retry',
	'photoBackup.remove': 'Remove',
	'photoBackup.clearFinished': 'Clear finished',
	'photoBackup.empty': 'Nothing queued yet.',

	'photoBackup.summary.progress': '{done} of {total} done · {percent}%',
	'photoBackup.summary.counts': '{uploaded} uploaded · {duplicates} already on the NAS · {failed} failed',
	'photoBackup.summary.bytes': '{done} of {total}',

	'photoBackup.state.queued': 'Queued',
	'photoBackup.state.hashing': 'Hashing',
	'photoBackup.state.duplicate': 'Already on the NAS',
	'photoBackup.state.uploading': 'Uploading',
	'photoBackup.state.paused': 'Paused',
	'photoBackup.state.committing': 'Finishing',
	'photoBackup.state.done': 'Uploaded',
	'photoBackup.state.failed': 'Failed',

	'photoBackup.reason.network': 'Network lost',
	'photoBackup.reason.policy-network': 'Waiting for Wi-Fi',
	'photoBackup.reason.policy-battery': 'Waiting for the charger',
	'photoBackup.reason.http': 'The engine refused the request',
	'photoBackup.reason.engine': 'The engine reported an error',
	'photoBackup.reason.session-lost': 'The upload session expired; this file starts over',
	'photoBackup.reason.unchanged': 'Select this file again to continue',

	'photoBackup.error.status': 'Could not read the backup record: {message}',
	'photoBackup.error.record': 'Uploaded, but the backup record could not be saved: {message}',
	'photoBackup.error.device': 'Could not register this device: {message}',
	'photoBackup.error.hash': 'Could not hash {name}: {message}',
	'photoBackup.error.pickFirst': 'Choose at least one photo or video first.',
	'photoBackup.error.repickRequired':
		'This queue was restored after a reload. Select the same files again so their bytes can be read; the upload continues where the NAS left off.',
	'photoBackup.error.destinationExists': '{name} already exists in that folder.',

	'photoBackup.storage.memory':
		'This browser will not let the page store the queue, so a reload loses it.',
	'photoBackup.storage.persistent':
		'The queue survives a reload, but the file bytes do not: a browser cannot re-read a picked file without a new selection.',

	'photoBackup.unimplemented':
		'Not implemented: background upload, automatic camera-roll sync, native app.',
	'photoBackup.duplicates.full':
		'The dedupe index is full ({max} hashes). New files still upload, but they are no longer deduplicated.',

	'photoBackup.run.completed': 'Backup complete.',
	'photoBackup.run.partial': 'Backup finished with {failed} failed file(s).',
	'photoBackup.run.cancelled': 'Backup stopped.',

	'photoBackup.runStatus.completed': 'complete',
	'photoBackup.runStatus.partial': 'partial',
	'photoBackup.runStatus.failed': 'failed',
	'photoBackup.runStatus.cancelled': 'stopped'
};

export const zhCN: Catalog = {
	'photoBackup.title': '备份这台手机',
	'photoBackup.subtitle': '把本浏览器的照片和视频复制到 NAS 上指定的文件夹，已经在里面的文件自动跳过。',
	'photoBackup.foregroundOnly':
		'只在当前标签页打开且在前台时运行。切到别的应用或锁屏会让传输停在当前分块，回来后继续。',
	'photoBackup.roleHint': '上传需要 Operator 或更高角色。',

	'photoBackup.device.title': '这台设备',
	'photoBackup.device.nameLabel': '设备名称',
	'photoBackup.device.namePlaceholder': '我的手机',
	'photoBackup.device.save': '保存名称',
	'photoBackup.device.saved': '设备名称已保存。',
	'photoBackup.device.lastSuccess': '上次完整备份：{when}',
	'photoBackup.device.never': '还没有完整备份',
	'photoBackup.device.lastRun': '上次尝试：{status} · 成功 {uploaded}，失败 {failed}',

	'photoBackup.destination.title': '目标文件夹',
	'photoBackup.destination.label': '文件夹（相对 /fs）',
	'photoBackup.destination.placeholder': 'photos/2024',
	'photoBackup.destination.useCurrent': '用墙面上当前这个文件夹',
	'photoBackup.destination.hint': '文件会落在这个文件夹里，上传完成后直接出现在上面的时间线中。',

	'photoBackup.policy.title': '什么时候上传',
	'photoBackup.policy.on': '已开启',
	'photoBackup.policy.off': '已关闭',
	'photoBackup.policy.wifiOnly': '仅 Wi-Fi',
	'photoBackup.policy.chargingOnly': '仅充电时',
	'photoBackup.policy.autoResume': '网络恢复后自动继续',
	'photoBackup.policy.networkKnown': '当前网络：{type}',
	'photoBackup.policy.networkUnknown':
		'这个浏览器不上报网络类型，所以「仅 Wi-Fi」无法判断。它不会因此拦住上传。',
	'photoBackup.policy.batteryUnsupported': '这个浏览器不提供电源状态，因此「仅充电时」在这里不可用。',
	'photoBackup.policy.batteryKnown': '电量：{level}% · {state}',
	'photoBackup.policy.charging': '充电中',
	'photoBackup.policy.discharging': '电池供电',
	'photoBackup.policy.batteryLow': '电量只有 {level}%，大量备份前建议先充电。',

	'photoBackup.pick': '选择照片和视频',
	'photoBackup.pickHint': '用手机自带的选取器：不会在后台盯着相册。',
	'photoBackup.start': '开始备份',
	'photoBackup.pause': '暂停',
	'photoBackup.resume': '继续',
	'photoBackup.cancel': '停止',
	'photoBackup.close': '关闭',
	'photoBackup.retry': '重试',
	'photoBackup.remove': '移除',
	'photoBackup.clearFinished': '清空已完成',
	'photoBackup.empty': '队列还是空的。',

	'photoBackup.summary.progress': '已完成 {done} / {total} · {percent}%',
	'photoBackup.summary.counts': '成功 {uploaded} · 已在 NAS 上 {duplicates} · 失败 {failed}',
	'photoBackup.summary.bytes': '{done} / {total}',

	'photoBackup.state.queued': '排队中',
	'photoBackup.state.hashing': '计算校验值',
	'photoBackup.state.duplicate': '已在 NAS 上',
	'photoBackup.state.uploading': '上传中',
	'photoBackup.state.paused': '已暂停',
	'photoBackup.state.committing': '收尾中',
	'photoBackup.state.done': '已上传',
	'photoBackup.state.failed': '失败',

	'photoBackup.reason.network': '网络中断',
	'photoBackup.reason.policy-network': '等待 Wi-Fi',
	'photoBackup.reason.policy-battery': '等待接上充电器',
	'photoBackup.reason.http': '引擎拒绝了这个请求',
	'photoBackup.reason.engine': '引擎报错',
	'photoBackup.reason.session-lost': '上传会话已过期，这个文件需要从头开始',
	'photoBackup.reason.unchanged': '重新选择这个文件即可继续',

	'photoBackup.error.status': '读不到备份记录：{message}',
	'photoBackup.error.record': '文件已上传，但备份记录没写成功：{message}',
	'photoBackup.error.device': '注册这台设备失败：{message}',
	'photoBackup.error.hash': '计算 {name} 的校验值失败：{message}',
	'photoBackup.error.pickFirst': '请先选择至少一张照片或一个视频。',
	'photoBackup.error.repickRequired':
		'这个队列是从上次刷新恢复的。请重新选择同一批文件，浏览器才能读到它们的字节；上传会从 NAS 已收到的位置继续。',
	'photoBackup.error.destinationExists': '那个文件夹里已经有 {name} 了。',

	'photoBackup.storage.memory': '这个浏览器不允许页面保存队列，刷新后就会丢。',
	'photoBackup.storage.persistent': '队列能熬过一次刷新，但文件字节不行：浏览器不会在用户重新选择之前再读一次文件。',

	'photoBackup.unimplemented': '未实现：后台上传、自动同步相册、原生 App。',
	'photoBackup.duplicates.full': '去重索引已满（{max} 条）。新文件仍会照常上传，只是不再去重。',

	'photoBackup.run.completed': '备份完成。',
	'photoBackup.run.partial': '备份结束，有 {failed} 个文件失败。',
	'photoBackup.run.cancelled': '备份已停止。',

	'photoBackup.runStatus.completed': '完整',
	'photoBackup.runStatus.partial': '部分完成',
	'photoBackup.runStatus.failed': '失败',
	'photoBackup.runStatus.cancelled': '已停止'
};
