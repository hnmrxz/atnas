import type { Catalog } from './types';

/**
 * Shell translations: navigation, common actions, login, access-denied.
 *
 * Page-level translations live in sibling fragments (storage.ts, sharing.ts, ...)
 * so parallel work on different pages never touches the same file. `catalogs.ts`
 * merges them and throws on a duplicate key.
 */
export const en: Catalog = {
	// ── navigation: groups ──
	'navGroup.storage': 'Storage',
	'navGroup.protection': 'Protection',
	'navGroup.compute': 'Compute',
	'navGroup.system': 'System',

	// ── navigation: pages ──
	'nav.openMenu': 'Open menu',
	'nav.dashboard': 'Dashboard',
	'nav.desktop': 'Desktop',
	'nav.filesystems': 'Filesystems',
	'nav.subvolumes': 'Subvolumes',
	'nav.disks': 'Disks',
	'nav.operations': 'Operations',
	'nav.files': 'Files',
	'nav.photos': 'Photos',
	'nav.downloads': 'Downloads',
	'nav.sharing': 'Sharing',
	'nav.backups': 'Backups',
	'nav.alerts': 'Alerts',
	'nav.firewall': 'Firewall',
	'nav.tls': 'TLS',
	'nav.ingress': 'Ingress',
	'nav.vpn': 'VPN',
	'nav.vms': 'VMs',
	'nav.apps': 'Apps',
	'nav.terminal': 'Terminal',
	'nav.services': 'Services',
	'nav.ups': 'UPS & Power',
	'nav.hardware': 'Hardware',
	'nav.logs': 'Logs',
	'nav.update': 'Update',
	'nav.users': 'Access Control',
	'nav.settings': 'Settings',
	'nav.help': 'Help',
	'nav.licenses': 'Licenses',
	'nav.menu': 'Launcher',
	'nav.portal': 'Files Portal',

	// ── top-bar menus (accessible names; the panels are labelled by their trigger) ──
	'menu.help': 'Help & Community',
	'menu.account': 'Account menu for {user}',
	'menu.power': 'Power menu',

	// ── common actions ──
	// ── persistent shell banners (shown on every page) ──
	'banner.sshPasswordAuth': 'SSH password authentication is enabled — disable it for better security.',
	'banner.configureSsh': 'Configure SSH',
	'banner.noRecoveryBackup':
		'No successful system recovery backup covers ATNAS state, system configuration, TLS identity, and the host credential key.',
	'banner.createRecoveryBackup': 'Create Recovery Backup',
	'banner.dismiss': 'dismiss',
	'banner.healthy': 'Healthy',
	'banner.activity': 'Activity',
	'banner.critical': 'Critical',

	// ── installable app (PWA) ──
	// The banner is dismissible and the dismissal persists; the Help entry uses
	// the same label so a dismissal never makes installing unreachable.
	'pwa.install': 'Install app',
	'pwa.installBanner': 'Install ATNAS as an app for a full-window view and offline access.',
	'pwa.notNow': 'Not now',
	'pwa.updateReady': 'A new version of ATNAS is ready.',

	// ── accessibility: busy / long-operation announcements ──
	// Read by one polite live region in the shell. Keep these short: they are
	// spoken, not read.
	'a11y.busyLabel': 'Working…',
	'a11y.operationStarted': 'Operation started: {kind} on {fs}',
	'a11y.operationFinished': 'Operation finished: {kind} on {fs}',
	'a11y.operationFailed': 'Operation failed: {kind} on {fs}',
	'a11y.announcementSeparator': '; ',
	'status.counts': '{critical} critical · {warning} warning',

	// ── global task centre (top-bar panel, issue: one place for in-flight work) ──
	// One row per in-flight or recently finished job, gathered from the pages
	// that own it. These are labels, not sentences: the row itself carries the
	// filesystem, target, progress and the link back to the owning page.
	'taskCenter.trigger': 'Task centre',
	'taskCenter.triggerLabel': 'Task centre — {running} running, {failed} failed',
	'taskCenter.title': 'Task centre',
	'taskCenter.running': 'Running',
	'taskCenter.recent': 'Recently finished',
	'taskCenter.runningEmpty': 'Nothing is running right now.',
	'taskCenter.recentEmpty': 'No work has finished recently.',
	'taskCenter.moreRunning': 'and {count} more running',
	'taskCenter.moreRecent': 'and {count} more finished',
	'taskCenter.partial': 'No answer this round from {sources}. Every other row below is live.',
	'taskCenter.allFailed':
		'The engine is not answering, so there is nothing to report yet. This panel is not broken: it retries with the next status refresh.',
	'taskCenter.listSeparator': ', ',
	'taskCenter.source.operations': 'Operations',
	'taskCenter.source.backups': 'Backups',
	'taskCenter.source.snapshots': 'Snapshots',
	'taskCenter.source.downloads': 'Downloads',
	'taskCenter.kind.download': 'Download',
	'taskCenter.kind.snapshotRestore': 'Snapshot restore',
	'taskCenter.kind.backupInit': 'Repository init',
	'taskCenter.kind.backupRun': 'Backup run',
	'taskCenter.kind.backupCheck': 'Repository check',
	'taskCenter.kind.backupRestore': 'Backup restore',
	'taskCenter.outcome.ok': 'Done',
	'taskCenter.outcome.failed': 'Failed',
	'taskCenter.outcome.cancelled': 'Cancelled',
	'taskCenter.percent': '{percent}%',
	'taskCenter.progressLabel': '{kind} progress on {target}',
	'taskCenter.rowLink': 'Open {page}',

	'common.save': 'Save',
	'common.cancel': 'Cancel',
	'common.create': 'Create',
	'common.delete': 'Delete',
	'common.remove': 'Remove',
	'common.close': 'Close',
	'common.dismiss': 'dismiss',
	'common.retry': 'Retry',
	'common.reload': 'Reload',
	'common.search': 'Search…',
	'common.details': 'Details',
	'common.options': 'Options',
	'common.apply': 'Apply',
	'common.confirm': 'Confirm',
	'common.back': 'Back',
	'common.next': 'Next',
	'common.common': 'Common',
	'common.full': 'Full',

	// ── login / startup ──
	'login.subtitle': 'Sign in to manage your storage',
	'login.username': 'Username',
	'login.password': 'Password',
	'login.signIn': 'Sign In',
	'login.signInSso': 'Sign in with SSO',
	'login.startingUp': 'ATNAS is starting up…',
	'login.ready': 'Web interface ready. Waiting for the engine before enabling sign-in.',
	'login.connecting': 'Connecting to engine…',
	'login.restoringState':
		'Restoring system state. Sign-in will unlock automatically when the engine is ready.',
	'login.startupProgress': 'Engine startup progress',
	'login.phasesComplete': '{done} of {total} startup phases complete',
	'login.signingIn': 'Signing in…',

	// ── settings › appearance ──
	'settings.appearance': 'Appearance',
	'settings.language': 'Language',
	'settings.languageHelp': 'Applies to this browser. Applies immediately, no reload.',
	'settings.showLogo': 'Show the ATNAS logo in the sidebar',

	// ── access denied (shell gate) ──
	'denied.title': 'Access denied',
	'denied.backToDashboard': 'Back to the workspace',
	'denied.needsAdmin': 'This page requires an administrator.',
	'denied.needsOperator': 'This page requires an operator or administrator.',
	'denied.detail': '{page} needs {role} access; your account is signed in as {current}.',

	// ── desktop shell (DESKTOP.md R1: wallpaper, icon grid, dock, taskbar, window chrome) ──
	// Window titles are deliberately NOT here: they reuse `nav.<pageId>`, so a
	// page's name in the sidebar and in a window title cannot disagree.
	'desktop.title': 'Desktop',
	'desktop.gridLabel': 'Applications on this desktop',
	'desktop.dockLabel': 'Dock',
	'desktop.taskbarLabel': 'Open windows',
	'desktop.launcherTitle': 'Applications',
	'desktop.launcherOpen': 'Show all applications',
	'desktop.launcherClose': 'Close the application list',
	'desktop.windowMinimize': 'Minimize {title}',
	'desktop.windowMaximize': 'Maximize {title}',
	'desktop.windowRestoreSize': 'Restore {title} to its previous size',
	'desktop.windowClose': 'Close {title}',
	'desktop.windowFocus': 'Bring {title} to the front',
	'desktop.closeAll': 'Close all windows',
	'desktop.minimized': 'minimized',
	'desktop.windowDenied': '{title} cannot be opened in a window by this account.',
	'desktop.noApps': 'No page is available to this account on the desktop yet.',
	'desktop.emptyDesk': 'Open an application from the dock to start.',
	'desktop.allPages': 'All pages',
	'desktop.classicMode': 'Classic console',
	'desktop.desktopMode': 'Desktop workspace',
	'desktop.topbarLabel': 'System status and modes',

	// ── command palette (Ctrl+K) ──
	'palette.title': 'Command palette',
	'palette.titleShortcuts': 'Keyboard shortcuts',
	'palette.searchLabel': 'Search pages',
	// Surfacing both languages is the point: the filter matches English and
	// Simplified Chinese labels at once, whatever the UI language is.
	'palette.searchPlaceholder': 'Type a page name — English or 中文',
	'palette.filterShortcuts': 'Filter shortcuts',
	'palette.filterPlaceholder': 'Filter shortcuts…',
	'palette.noResults': 'No pages match “{query}”',
	'palette.listLabel': 'Pages',
	// Heading above the page matches, shown only once universal-search sections
	// are on screen (otherwise the palette is today's page list, unchanged).
	'palette.pagesSection': 'Pages',
	// ── command palette › universal search (files, their content, apps, templates) ──
	// The engine groups results into these four kinds; pages stay local.
	'palette.universal.listLabel': 'Search results',
	'palette.universal.group.files': 'Files',
	'palette.universal.group.content': 'Content',
	'palette.universal.group.apps': 'Apps',
	'palette.universal.group.templates': 'Templates',
	'palette.universal.loading': 'Searching…',
	'palette.universal.groupEmpty': 'Nothing matched',
	'palette.universal.noResults': 'Nothing matches “{query}” in pages, files, content, apps or templates',
	// A content hit shows the matching line; `{line}` is its 1-based number.
	'palette.universal.contentLine': 'line {line}',
	// Appended to the line number when only the first 64 KiB of the file was read.
	'palette.universal.contentPrefixOnly': '· prefix only',
	'palette.universal.truncated': 'Showing the first matches for {groups}',
	'palette.universal.unavailable': 'File, app and template search is unavailable right now',
	'palette.universal.groupSeparator': ', ',
	'palette.trigger': 'Search or jump to a page (Ctrl+K)',
	'palette.openShortcuts': 'Keyboard shortcuts',
	'palette.backToPages': 'Back to pages',
	'palette.footerHint': '↑↓ to move · ↵ to open · Esc to close',
	'palette.shortcut.palette': 'Open the command palette',
	'palette.shortcut.quickOpen': 'Open the command palette (not while typing)',
	'palette.shortcut.help': 'Show this keyboard shortcut list',
	'palette.shortcut.move': 'Move between results',
	'palette.shortcut.jump': 'Jump to the first or last result',
	'palette.shortcut.activate': 'Open the highlighted page',
	'palette.shortcut.close': 'Close the command palette'
};

export const zhCN: Catalog = {
	// ── navigation: groups ──
	'navGroup.storage': '存储',
	'navGroup.protection': '数据保护',
	'navGroup.compute': '计算',
	'navGroup.system': '系统',

	// ── navigation: pages ──
	'nav.openMenu': '打开菜单',
	'nav.dashboard': '总览',
	'nav.desktop': '桌面',
	'nav.filesystems': '文件系统',
	'nav.subvolumes': '子卷',
	'nav.disks': '磁盘',
	'nav.operations': '运维',
	'nav.files': '文件',
	'nav.photos': '照片',
	'nav.downloads': '下载',
	'nav.sharing': '共享',
	'nav.backups': '备份',
	'nav.alerts': '告警',
	'nav.firewall': '防火墙',
	'nav.tls': 'TLS 证书',
	'nav.ingress': '反向代理',
	'nav.vpn': 'VPN',
	'nav.vms': '虚拟机',
	'nav.apps': '应用',
	'nav.terminal': '终端',
	'nav.services': '服务',
	'nav.ups': 'UPS 与电源',
	'nav.hardware': '硬件',
	'nav.logs': '日志',
	'nav.update': '更新',
	'nav.users': '访问控制',
	'nav.settings': '设置',
	'nav.help': '帮助',
	'nav.licenses': '许可',
	'nav.menu': '启动器',
	'nav.portal': '文件门户',

	// ── top-bar menus (accessible names; the panels are labelled by their trigger) ──
	'menu.help': '帮助与社区',
	'menu.account': '{user} 的账号菜单',
	'menu.power': '电源菜单',

	// ── common actions ──
	// ── persistent shell banners (shown on every page) ──
	'banner.sshPasswordAuth': 'SSH 密码认证已启用 —— 建议关闭以提升安全性。',
	'banner.configureSsh': '配置 SSH',
	'banner.noRecoveryBackup':
		'尚无成功的系统恢复备份覆盖 ATNAS 状态、系统配置、TLS 身份与主机凭据密钥。',
	'banner.createRecoveryBackup': '创建恢复备份',
	'banner.dismiss': '忽略',
	'banner.healthy': '健康',
	'banner.activity': '活动',
	'banner.critical': '严重',

	// ── 可安装应用（PWA）──
	'pwa.install': '安装应用',
	'pwa.installBanner': '将 ATNAS 安装为应用，获得独立窗口与离线访问。',
	'pwa.notNow': '暂不安装',
	'pwa.updateReady': 'ATNAS 新版本已就绪。',

	// ── accessibility: busy / long-operation announcements ──
	'a11y.busyLabel': '正在处理…',
	'a11y.operationStarted': '运维操作已开始：{fs} 上的{kind}',
	'a11y.operationFinished': '运维操作已完成：{fs} 上的{kind}',
	'a11y.operationFailed': '运维操作失败：{fs} 上的{kind}',
	'a11y.announcementSeparator': '；',
	'status.counts': '{critical} 项严重 · {warning} 项警告',

	// ── 全局任务中心（顶栏面板）──
	'taskCenter.trigger': '任务中心',
	'taskCenter.triggerLabel': '任务中心 —— {running} 项进行中，{failed} 项失败',
	'taskCenter.title': '任务中心',
	'taskCenter.running': '进行中',
	'taskCenter.recent': '最近完成',
	'taskCenter.runningEmpty': '当前没有正在进行的任务。',
	'taskCenter.recentEmpty': '最近没有已完成的任务。',
	'taskCenter.moreRunning': '另有 {count} 项进行中',
	'taskCenter.moreRecent': '另有 {count} 项已完成',
	'taskCenter.partial': '本轮未收到 {sources} 的响应，下方其余内容均为实时数据。',
	'taskCenter.allFailed':
		'引擎暂无响应，因此暂时没有可报告的任务。面板本身没有故障：下一次状态刷新时会自动重试。',
	'taskCenter.listSeparator': '、',
	'taskCenter.source.operations': '运维',
	'taskCenter.source.backups': '备份',
	'taskCenter.source.snapshots': '快照',
	'taskCenter.source.downloads': '下载',
	'taskCenter.kind.download': '下载',
	'taskCenter.kind.snapshotRestore': '快照恢复',
	'taskCenter.kind.backupInit': '仓库初始化',
	'taskCenter.kind.backupRun': '备份任务',
	'taskCenter.kind.backupCheck': '仓库检查',
	'taskCenter.kind.backupRestore': '备份恢复',
	'taskCenter.outcome.ok': '完成',
	'taskCenter.outcome.failed': '失败',
	'taskCenter.outcome.cancelled': '已取消',
	'taskCenter.percent': '{percent}%',
	'taskCenter.progressLabel': '{target} 上的{kind}进度',
	'taskCenter.rowLink': '打开{page}',

	'common.save': '保存',
	'common.cancel': '取消',
	'common.create': '创建',
	'common.delete': '删除',
	'common.remove': '移除',
	'common.close': '关闭',
	'common.dismiss': '忽略',
	'common.retry': '重试',
	'common.reload': '刷新',
	'common.search': '搜索…',
	'common.details': '详情',
	'common.options': '选项',
	'common.apply': '应用',
	'common.confirm': '确认',
	'common.back': '返回',
	'common.next': '下一步',
	'common.common': '常用',
	'common.full': '全部',

	// ── login / startup ──
	'login.subtitle': '登录以管理你的存储',
	'login.username': '用户名',
	'login.password': '密码',
	'login.signIn': '登录',
	'login.signInSso': '使用 SSO 登录',
	'login.startingUp': 'ATNAS 正在启动…',
	'login.ready': 'Web 界面已就绪，正在等待引擎就绪后启用登录。',
	'login.connecting': '正在连接引擎…',
	'login.restoringState': '正在恢复系统状态，引擎就绪后将自动解锁登录。',
	'login.startupProgress': '引擎启动进度',
	'login.phasesComplete': '启动阶段已完成 {done}/{total}',
	'login.signingIn': '正在登录…',

	// ── settings › appearance ──
	'settings.appearance': '外观',
	'settings.language': '语言',
	'settings.languageHelp': '仅作用于当前浏览器，立即生效，无需刷新。',
	'settings.showLogo': '在侧栏显示 ATNAS 标志',

	// ── access denied (shell gate) ──
	'denied.title': '拒绝访问',
	'denied.backToDashboard': '返回工作区',
	'denied.needsAdmin': '此页面需要管理员权限。',
	'denied.needsOperator': '此页面需要操作员或管理员权限。',
	'denied.detail': '{page} 需要 {role} 权限；当前账号为 {current}。',

	// ── 桌面外壳（DESKTOP.md R1：壁纸、图标网格、程序坞、任务栏、窗口外框）──
	'desktop.title': '桌面',
	'desktop.gridLabel': '桌面上的应用',
	'desktop.dockLabel': '程序坞',
	'desktop.taskbarLabel': '已打开的窗口',
	'desktop.launcherTitle': '应用',
	'desktop.launcherOpen': '显示全部应用',
	'desktop.launcherClose': '关闭应用列表',
	'desktop.windowMinimize': '最小化{title}',
	'desktop.windowMaximize': '最大化{title}',
	'desktop.windowRestoreSize': '将{title}还原为之前的大小',
	'desktop.windowClose': '关闭{title}',
	'desktop.windowFocus': '将{title}移到最前',
	'desktop.closeAll': '关闭所有窗口',
	'desktop.minimized': '已最小化',
	'desktop.windowDenied': '当前账号无法在窗口中打开{title}。',
	'desktop.noApps': '当前账号在桌面上暂无可用页面。',
	'desktop.emptyDesk': '从程序坞打开一个应用开始。',
	'desktop.allPages': '全部页面',
	'desktop.classicMode': '经典管理模式',
	'desktop.desktopMode': '桌面工作区',
	'desktop.topbarLabel': '系统状态与模式',

	// ── command palette (Ctrl+K) ──
	'palette.title': '命令面板',
	'palette.titleShortcuts': '键盘快捷键',
	'palette.searchLabel': '搜索页面',
	'palette.searchPlaceholder': '输入页面名称 —— 中英文均可',
	'palette.filterShortcuts': '筛选快捷键',
	'palette.filterPlaceholder': '筛选快捷键…',
	'palette.noResults': '没有与“{query}”匹配的页面',
	'palette.listLabel': '页面列表',
	'palette.pagesSection': '页面',
	// ── 命令面板 › 全站搜索（文件、文件内容、应用、模板）──
	'palette.universal.listLabel': '搜索结果',
	'palette.universal.group.files': '文件',
	'palette.universal.group.content': '内容',
	'palette.universal.group.apps': '应用',
	'palette.universal.group.templates': '模板',
	'palette.universal.loading': '正在搜索…',
	'palette.universal.groupEmpty': '没有匹配项',
	'palette.universal.noResults': '没有与“{query}”匹配的页面、文件、内容、应用或模板',
	'palette.universal.contentLine': '第 {line} 行',
	'palette.universal.contentPrefixOnly': '· 仅前 64 KiB',
	'palette.universal.truncated': '仅显示{groups}的前若干条匹配',
	'palette.universal.unavailable': '文件、应用与模板搜索暂时不可用',
	'palette.universal.groupSeparator': '、',
	'palette.trigger': '搜索或跳转到页面（Ctrl+K）',
	'palette.openShortcuts': '键盘快捷键',
	'palette.backToPages': '返回页面列表',
	'palette.footerHint': '↑↓ 选择 · ↵ 打开 · Esc 关闭',
	'palette.shortcut.palette': '打开命令面板',
	'palette.shortcut.quickOpen': '打开命令面板（输入框中不可用）',
	'palette.shortcut.help': '显示这个键盘快捷键列表',
	'palette.shortcut.move': '在结果之间移动',
	'palette.shortcut.jump': '跳到第一个或最后一个结果',
	'palette.shortcut.activate': '打开选中的页面',
	'palette.shortcut.close': '关闭命令面板'
};
