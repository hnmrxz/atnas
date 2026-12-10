/**
 * Translation catalogs for ATNAS.
 *
 * Both locales must carry the SAME key set — `catalogs.test.ts` asserts it, so a
 * half-translated addition fails the gate instead of silently falling back.
 *
 * Keep keys flat and dotted (`nav.filesystems`, `common.save`) so lookups stay
 * O(1) and diffs stay readable.
 */

export type Locale = 'en' | 'zh-CN';
export type Catalog = Record<string, string>;

const en: Catalog = {
	// ── navigation: groups ──
	'navGroup.storage': 'Storage',
	'navGroup.protection': 'Protection',
	'navGroup.compute': 'Compute',
	'navGroup.system': 'System',

	// ── navigation: pages ──
	'nav.dashboard': 'Dashboard',
	'nav.filesystems': 'Filesystems',
	'nav.subvolumes': 'Subvolumes',
	'nav.disks': 'Disks',
	'nav.operations': 'Operations',
	'nav.files': 'Files',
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

	// ── common actions ──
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

	// ── settings › appearance ──
	'settings.appearance': 'Appearance',
	'settings.language': 'Language',
	'settings.languageHelp': 'Applies to this browser. Applies immediately, no reload.',
	'settings.showLogo': 'Show the ATNAS logo in the sidebar',

	// ── access denied (shell gate) ──
	'denied.title': 'Access denied',
	'denied.backToDashboard': 'Back to dashboard',
	'denied.needsAdmin': 'This page requires an administrator.',
	'denied.needsOperator': 'This page requires an operator or administrator.',
	'denied.detail': '{page} needs {role} access; your account is signed in as {current}.'
};

const zhCN: Catalog = {
	// ── navigation: groups ──
	'navGroup.storage': '存储',
	'navGroup.protection': '数据保护',
	'navGroup.compute': '计算',
	'navGroup.system': '系统',

	// ── navigation: pages ──
	'nav.dashboard': '总览',
	'nav.filesystems': '文件系统',
	'nav.subvolumes': '子卷',
	'nav.disks': '磁盘',
	'nav.operations': '运维',
	'nav.files': '文件',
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

	// ── common actions ──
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

	// ── settings › appearance ──
	'settings.appearance': '外观',
	'settings.language': '语言',
	'settings.languageHelp': '仅作用于当前浏览器，立即生效，无需刷新。',
	'settings.showLogo': '在侧栏显示 ATNAS 标志',

	// ── access denied (shell gate) ──
	'denied.title': '拒绝访问',
	'denied.backToDashboard': '返回总览',
	'denied.needsAdmin': '此页面需要管理员权限。',
	'denied.needsOperator': '此页面需要操作员或管理员权限。',
	'denied.detail': '{page} 需要 {role} 权限；当前账号为 {current}。'
};

export const catalogs: Record<Locale, Catalog> = {
	en,
	'zh-CN': zhCN
};
