import type { Catalog } from './types';

/**
 * First-run setup wizard (`/welcome`).
 *
 * Scope: the wizard route, its six step components and the "Run setup again"
 * entry in the shell's Help menu. The dashboard checklist it shares its
 * definition of "set up" with keeps its copy in `onboarding.ts`; this fragment
 * only adds the ordered, full-page pass.
 *
 * Keys follow the step ids in `lib/first-run.ts`:
 *   welcome.step.<id>.title   — the step indicator and the focused <h2>
 *   welcome.step.<id>.*       — the step's own body
 * `{index}`, `{count}`, `{username}`, `{name}`, `{size}` and `{message}` must
 * exist in both locales (catalogs.test.ts checks that).
 */
export const en: Catalog = {
	// ── Page chrome ──
	'welcome.title': 'Set up ATNAS',
	'welcome.subtitle':
		'An ordered pass over this box. Every step reads the current state; nothing is changed unless you change it.',
	'welcome.loading': 'Reading this box’s state…',
	'welcome.loadError': 'Could not read this box’s state: {message}',
	'welcome.retry': 'Try again',
	'welcome.skipSetup': 'Skip setup',
	'welcome.skipSetupHint': 'You can run setup again from the Help menu.',
	'welcome.stepPosition': 'Step {index} of {count}',
	'welcome.stepsAria': 'Setup steps',
	'welcome.currentStep': 'Current step',
	'welcome.done': 'Done',
	'welcome.notDone': 'Not done yet',
	'welcome.skipped': 'Skipped',
	'welcome.back': 'Back',
	'welcome.next': 'Next',
	'welcome.finishAction': 'Finish setup',
	'welcome.skipStep': 'Skip this step',
	'welcome.saveFailed': 'Could not save setup progress: {message}',
	'welcome.deniedTitle': 'Administrator access is required',
	'welcome.deniedBody': 'Only an administrator can run the first-run setup wizard.',
	'welcome.deniedBack': 'Back to the dashboard',
	'welcome.runAgain': 'Run setup again',
	'welcome.unsupported':
		'This engine cannot store setup progress, so the wizard is not shown automatically.',

	// ── Step titles (also the indicator labels) ──
	'welcome.step.welcome.title': 'This box',
	'welcome.step.admin.title': 'Administrator',
	'welcome.step.network.title': 'Network',
	'welcome.step.storage.title': 'Storage',
	'welcome.step.access.title': 'Access',
	'welcome.step.finish.title': 'Finish',

	// ── Welcome ──
	'welcome.step.welcome.body':
		'Confirm the device name, then check the version and kernel. The name is this machine’s hostname on your network.',
	'welcome.step.welcome.deviceName': 'Device name',
	'welcome.step.welcome.deviceNameHint':
		'Use a short ASCII name. Saving it rebroadcasts the new name to network discovery.',
	'welcome.step.welcome.saveName': 'Save name',
	'welcome.step.welcome.savingName': 'Saving…',
	'welcome.step.welcome.savedName': 'Device name saved.',
	'welcome.step.welcome.version': 'Version',
	'welcome.step.welcome.kernel': 'Kernel',
	'welcome.step.welcome.nameRequired': 'Enter a device name.',

	// ── Administrator ──
	'welcome.step.admin.body':
		'The wizard continues with the administrator account you are already signed in as. Settings writes need an unscoped administrator session.',
	'welcome.step.admin.signedInAs': 'Signed in as {username}.',
	'welcome.step.admin.roleAdmin': 'This account is an administrator.',
	'welcome.step.admin.notAdmin': 'This account is not an administrator.',
	'welcome.step.admin.unscoped': 'This session has full system access.',
	'welcome.step.admin.scoped': 'This session is scoped, so setup cannot save changes.',
	'welcome.step.admin.adminCount': '{count} administrator account(s) exist.',
	'welcome.step.admin.defaultPasswordTitle': 'This account still uses its default password',
	'welcome.step.admin.defaultPasswordBody':
		'Set a new password for your own account. The engine normally forces this before the rest of the interface loads; use this only if it did not.',
	'welcome.step.admin.newPassword': 'New password',
	'welcome.step.admin.confirmPassword': 'Confirm password',
	'welcome.step.admin.setPassword': 'Set password',
	'welcome.step.admin.passwordTooShort': 'Use at least 8 characters.',
	'welcome.step.admin.passwordMismatch': 'The passwords do not match.',
	'welcome.step.admin.passwordFailed': 'Could not change the password: {message}',
	'welcome.step.admin.passwordSet': 'Password changed.',
	'welcome.step.admin.manageUsers': 'Open Access Control',

	// ── Network ──
	'welcome.step.network.body':
		'These are the addresses this machine currently has. If they look right, there is nothing to change here.',
	'welcome.step.network.loading': 'Reading network interfaces…',
	'welcome.step.network.none':
		'No interface has an address yet. If this machine is reachable at all, that can be normal while a link-local address or DHCP is still settling.',
	'welcome.step.network.addressesHeading': 'Current addresses',
	'welcome.step.network.manage': 'Change network settings',

	// ── Storage ──
	'welcome.step.storage.body':
		'A filesystem pools your disks into one place and gives data somewhere to live; shares, backups and apps all store their data on one.',
	'welcome.step.storage.loading': 'Reading filesystems…',
	'welcome.step.storage.emptyTitle': 'No filesystem yet',
	'welcome.step.storage.emptyBody':
		'Until a filesystem exists, this machine has nowhere to keep data. Shares, backups, apps and virtual machines all need one first.',
	'welcome.step.storage.emptyAction': 'Create a filesystem',
	'welcome.step.storage.presentTitle': 'Storage is ready',
	'welcome.step.storage.presentBody': '{count} filesystem(s) available.',
	'welcome.step.storage.free': '{size} free',
	'welcome.step.storage.totalFree': '{size} free across all filesystems',
	'welcome.step.storage.manage': 'Open Filesystems',

	// ── Access ──
	'welcome.step.access.body':
		'Choose how this box is reached. Every option links to the page that owns it; the controls are not duplicated here.',
	'welcome.step.access.ssh': 'SSH',
	'welcome.step.access.sshOn': 'Enabled and running',
	'welcome.step.access.sshEnabledNotRunning': 'Enabled, service not running',
	'welcome.step.access.sshOff': 'Disabled',
	'welcome.step.access.sshUnknown': 'Unknown',
	'welcome.step.access.configureSsh': 'Configure SSH',
	'welcome.step.access.tls': 'HTTPS certificate',
	'welcome.step.access.tlsDomain': 'Issued for {domain}',
	'welcome.step.access.tlsInternal': 'Internal certificate (no public domain)',
	'welcome.step.access.tlsUnknown': 'Unknown',
	'welcome.step.access.configureTls': 'Configure TLS',
	'welcome.step.access.remote': 'Remote access',
	'welcome.step.access.remoteOn': 'Connected at {address}',
	'welcome.step.access.remoteOff': 'Not connected',
	'welcome.step.access.remoteUnknown': 'Unknown',
	'welcome.step.access.configureRemote': 'Configure remote access',

	// ── Finish ──
	'welcome.step.finish.body':
		'Here is what this pass found, from real state. Finishing or skipping is stored on the server, so another browser is not asked again.',
	'welcome.step.finish.setHeading': 'What is set',
	'welcome.step.finish.setNone': 'Nothing was confirmed yet.',
	'welcome.step.finish.skippedHeading': 'What was skipped',
	'welcome.step.finish.skippedNone': 'Nothing was skipped.',
	'welcome.step.finish.gapsHeading': 'Still to do',
	'welcome.step.finish.gapsNone': 'The dashboard checklist is complete.',
	'welcome.step.finish.appsTitle': 'Add an app',
	'welcome.step.finish.appsBody':
		'The app template gallery installs a ready-made app with its ports, volumes and environment already filled in.',
	'welcome.step.finish.openApps': 'Open the app gallery',
	'welcome.step.finish.finishHint':
		'Finishing saves this choice on the server, so another browser will not be asked again.'
};

export const zhCN: Catalog = {
	// ── 页面框架 ──
	'welcome.title': '设置 ATNAS',
	'welcome.subtitle': '按顺序检查这台机器的关键设置。每一步都会读取当前状态，除非你主动修改，否则不会改动任何内容。',
	'welcome.loading': '正在读取这台机器的状态…',
	'welcome.loadError': '无法读取这台机器的状态：{message}',
	'welcome.retry': '重试',
	'welcome.skipSetup': '跳过设置',
	'welcome.skipSetupHint': '之后可以在「帮助」菜单里重新运行设置。',
	'welcome.stepPosition': '第 {index} 步，共 {count} 步',
	'welcome.stepsAria': '设置步骤',
	'welcome.currentStep': '当前步骤',
	'welcome.done': '已完成',
	'welcome.notDone': '尚未完成',
	'welcome.skipped': '已跳过',
	'welcome.back': '上一步',
	'welcome.next': '下一步',
	'welcome.finishAction': '完成设置',
	'welcome.skipStep': '跳过此步',
	'welcome.saveFailed': '无法保存设置进度：{message}',
	'welcome.deniedTitle': '需要管理员权限',
	'welcome.deniedBody': '只有管理员可以运行首次设置向导。',
	'welcome.deniedBack': '返回仪表盘',
	'welcome.runAgain': '重新运行设置',
	'welcome.unsupported': '当前引擎无法保存设置进度，因此不会自动打开向导。',

	// ── 步骤标题（同时用于步骤指示器）──
	'welcome.step.welcome.title': '这台机器',
	'welcome.step.admin.title': '管理员',
	'welcome.step.network.title': '网络',
	'welcome.step.storage.title': '存储',
	'welcome.step.access.title': '访问方式',
	'welcome.step.finish.title': '完成',

	// ── 欢迎 ──
	'welcome.step.welcome.body': '请确认设备名称，并核对版本与内核信息。名称会作为这台机器在网络中的主机名。',
	'welcome.step.welcome.deviceName': '设备名称',
	'welcome.step.welcome.deviceNameHint': '请使用简短的 ASCII 名称。保存后，网络发现服务会重新广播新名称。',
	'welcome.step.welcome.saveName': '保存名称',
	'welcome.step.welcome.savingName': '正在保存…',
	'welcome.step.welcome.savedName': '设备名称已保存。',
	'welcome.step.welcome.version': '版本',
	'welcome.step.welcome.kernel': '内核',
	'welcome.step.welcome.nameRequired': '请输入设备名称。',

	// ── 管理员 ──
	'welcome.step.admin.body': '向导会以当前登录的管理员账户继续。写入设置需要未限定范围的管理员会话。',
	'welcome.step.admin.signedInAs': '当前登录账户：{username}。',
	'welcome.step.admin.roleAdmin': '该账户是管理员。',
	'welcome.step.admin.notAdmin': '该账户不是管理员。',
	'welcome.step.admin.unscoped': '该会话拥有完整的系统权限。',
	'welcome.step.admin.scoped': '该会话被限定在某个范围，设置无法保存。',
	'welcome.step.admin.adminCount': '共有 {count} 个管理员账户。',
	'welcome.step.admin.defaultPasswordTitle': '该账户仍在使用默认密码',
	'welcome.step.admin.defaultPasswordBody':
		'为当前账户设置新密码。引擎通常会在加载其余界面之前强制修改；只有在这一步没有出现时才需要在这里设置。',
	'welcome.step.admin.newPassword': '新密码',
	'welcome.step.admin.confirmPassword': '确认密码',
	'welcome.step.admin.setPassword': '设置密码',
	'welcome.step.admin.passwordTooShort': '密码至少需要 8 个字符。',
	'welcome.step.admin.passwordMismatch': '两次输入的密码不一致。',
	'welcome.step.admin.passwordFailed': '无法修改密码：{message}',
	'welcome.step.admin.passwordSet': '密码已修改。',
	'welcome.step.admin.manageUsers': '打开访问控制',

	// ── 网络 ──
	'welcome.step.network.body': '这些是这台机器当前的网络地址。如果看起来没有问题，就不需要做任何修改。',
	'welcome.step.network.loading': '正在读取网络接口…',
	'welcome.step.network.none':
		'目前还没有接口获得地址。如果这台机器仍能访问，这在链路本地地址或 DHCP 尚未完成时是正常的。',
	'welcome.step.network.addressesHeading': '当前地址',
	'welcome.step.network.manage': '修改网络设置',

	// ── 存储 ──
	'welcome.step.storage.body': '文件系统把多块磁盘组成一个存储池，为数据提供落脚点；共享、备份与应用的数据都存放在它之上。',
	'welcome.step.storage.loading': '正在读取文件系统…',
	'welcome.step.storage.emptyTitle': '还没有文件系统',
	'welcome.step.storage.emptyBody': '在创建文件系统之前，这台机器没有任何地方可以保存数据。共享、备份、应用与虚拟机都需要先有它。',
	'welcome.step.storage.emptyAction': '创建文件系统',
	'welcome.step.storage.presentTitle': '存储已就绪',
	'welcome.step.storage.presentBody': '共有 {count} 个文件系统。',
	'welcome.step.storage.free': '可用 {size}',
	'welcome.step.storage.totalFree': '全部文件系统共可用 {size}',
	'welcome.step.storage.manage': '打开文件系统',

	// ── 访问方式 ──
	'welcome.step.access.body': '选择访问这台机器的方式。每个选项都会链接到对应的设置页面，这里不会重复那些控件。',
	'welcome.step.access.ssh': 'SSH',
	'welcome.step.access.sshOn': '已启用并正在运行',
	'welcome.step.access.sshEnabledNotRunning': '已启用，但服务未运行',
	'welcome.step.access.sshOff': '已禁用',
	'welcome.step.access.sshUnknown': '未知',
	'welcome.step.access.configureSsh': '配置 SSH',
	'welcome.step.access.tls': 'HTTPS 证书',
	'welcome.step.access.tlsDomain': '已为 {domain} 签发',
	'welcome.step.access.tlsInternal': '内部证书（未配置公网域名）',
	'welcome.step.access.tlsUnknown': '未知',
	'welcome.step.access.configureTls': '配置 TLS',
	'welcome.step.access.remote': '远程访问',
	'welcome.step.access.remoteOn': '已连接，地址 {address}',
	'welcome.step.access.remoteOff': '未连接',
	'welcome.step.access.remoteUnknown': '未知',
	'welcome.step.access.configureRemote': '配置远程访问',

	// ── 完成 ──
	'welcome.step.finish.body': '下面是本次检查按真实状态得到的汇总。完成或跳过都会保存在服务器上，换一个浏览器也不会再次被询问。',
	'welcome.step.finish.setHeading': '已设置',
	'welcome.step.finish.setNone': '还没有确认任何步骤。',
	'welcome.step.finish.skippedHeading': '已跳过',
	'welcome.step.finish.skippedNone': '没有跳过任何步骤。',
	'welcome.step.finish.gapsHeading': '仍待完成',
	'welcome.step.finish.gapsNone': '仪表盘上的清单已全部完成。',
	'welcome.step.finish.appsTitle': '添加应用',
	'welcome.step.finish.appsBody': '应用模板库可以直接安装现成的应用，端口、卷和环境变量都会预先填好。',
	'welcome.step.finish.openApps': '打开应用模板库',
	'welcome.step.finish.finishHint': '完成后会把选择保存到服务器，其他浏览器不会再显示这个向导。'
};
