import type { Catalog } from './types';

/**
 * Strings owned by shared components rather than by a page: pickers, dialogs and
 * other widgets that are reused across domains and therefore belong to none of
 * them.
 *
 * `components.listenAddress.interfaceOption` is also emitted by
 * `lib/network.ts`'s `listenAddressOptions()` — the dropdown labels belong to
 * the picker even though the list is derived in the library. Only the label
 * text is translated there; `key`, `addr` and `family` stay verbatim because
 * the picker sends `addr` to the engine.
 */
export const en: Catalog = {
	// ── components/ListenAddressPicker.svelte + lib/network.ts › listenAddressOptions() ──
	'components.listenAddress.label': 'Listen Address',
	'components.listenAddress.custom': 'Custom address…',
	'components.listenAddress.family': 'Family',
	'components.listenAddress.address': 'Address',
	// The sentence wraps a <code> element, so the translatable text is split
	// around it rather than interpolated into an HTML string. The family suffix
	// carries its own leading space/parenthesis: Chinese wants a full-width
	// parenthesis with no preceding space, English wants a space before "(".
	'components.listenAddress.listeningOn': 'Listening on',
	'components.listenAddress.listeningOnFamily': ' ({family})',
	'components.listenAddress.noInterfaces':
		'No live interface addresses detected — fall back to a custom address below.',
	'components.listenAddress.wildcardV4': 'All IPv4 interfaces (0.0.0.0)',
	'components.listenAddress.wildcardV6': 'All IPv6 interfaces (::)',
	'components.listenAddress.interfaceOption': '{name} — {addr}',

	// ── components/PathPicker.svelte ──
	'components.pathPicker.title': 'Pick host path',
	'components.pathPicker.up': 'Up',
	'components.pathPicker.newFolder': 'New folder',
	'components.pathPicker.newSubvolume': 'New subvolume',
	'components.pathPicker.newFolderName': 'New folder name',
	'components.pathPicker.newSubvolumeName': 'New subvolume name',
	'components.pathPicker.loading': 'Loading…',
	'components.pathPicker.noSubfolders': 'No subfolders here.',
	'components.pathPicker.pickFolderHint': 'Pick a folder under /fs',
	'components.pathPicker.useThisPath': 'Use this path',
	'components.pathPicker.folderNameNoSlashes': 'Folder name cannot contain slashes.',
	'components.pathPicker.subvolumeNameNoSlashes': 'Subvolume name cannot contain slashes.',
	'components.pathPicker.mkdirFailed': 'Failed to create folder',
	'components.pathPicker.subvolumeCreated': 'Subvolume {name} created',

	// ── components/io-chart.svelte ──
	// The chart's screen-reader summary is assembled from these pieces: the
	// labels come from the caller (already localized), the connectives and the
	// units of speech are here. {from}/{to} are formatted stamps, {latest} and
	// {peak} are already-formatted values.
	'components.ioChart.collecting': 'Collecting data...',
	'components.ioChart.subjectSingle': '{inLabel} history',
	'components.ioChart.subjectPaired': '{inLabel} and {outLabel} history',
	'components.ioChart.summary': '{subject}. {count} samples from {from} to {to}. {values}{outgoing}',
	'components.ioChart.valueLine': '{inLabel} latest {latest}, peak {peak}',
	'components.ioChart.valueLineOut': '; {outLabel} latest {latest}, peak {peak}'
};

export const zhCN: Catalog = {
	// ── components/ListenAddressPicker.svelte + lib/network.ts › listenAddressOptions() ──
	'components.listenAddress.label': '监听地址',
	'components.listenAddress.custom': '自定义地址…',
	'components.listenAddress.family': '地址族',
	'components.listenAddress.address': '地址',
	'components.listenAddress.listeningOn': '正在监听',
	'components.listenAddress.listeningOnFamily': '（{family}）',
	'components.listenAddress.noInterfaces': '未检测到在用的接口地址，请在下方改用自定义地址。',
	'components.listenAddress.wildcardV4': '所有 IPv4 接口（0.0.0.0）',
	'components.listenAddress.wildcardV6': '所有 IPv6 接口（::）',
	'components.listenAddress.interfaceOption': '{name} — {addr}',

	// ── components/PathPicker.svelte ──
	'components.pathPicker.title': '选择主机路径',
	'components.pathPicker.up': '上一级',
	'components.pathPicker.newFolder': '新建文件夹',
	'components.pathPicker.newSubvolume': '新建子卷',
	'components.pathPicker.newFolderName': '新文件夹名称',
	'components.pathPicker.newSubvolumeName': '新子卷名称',
	'components.pathPicker.loading': '加载中…',
	'components.pathPicker.noSubfolders': '此目录下没有子文件夹。',
	'components.pathPicker.pickFolderHint': '在 /fs 下选择一个文件夹',
	'components.pathPicker.useThisPath': '使用此路径',
	'components.pathPicker.folderNameNoSlashes': '文件夹名称不能包含斜杠。',
	'components.pathPicker.subvolumeNameNoSlashes': '子卷名称不能包含斜杠。',
	'components.pathPicker.mkdirFailed': '创建文件夹失败',
	'components.pathPicker.subvolumeCreated': '子卷 {name} 已创建',

	// ── components/io-chart.svelte ──
	'components.ioChart.collecting': '正在采集数据…',
	'components.ioChart.subjectSingle': '{inLabel}历史',
	'components.ioChart.subjectPaired': '{inLabel}与{outLabel}历史',
	'components.ioChart.summary': '{subject}。共 {count} 个采样，范围 {from} 至 {to}。{values}{outgoing}',
	'components.ioChart.valueLine': '{inLabel} 最新 {latest}，峰值 {peak}',
	'components.ioChart.valueLineOut': '；{outLabel} 最新 {latest}，峰值 {peak}'
};
