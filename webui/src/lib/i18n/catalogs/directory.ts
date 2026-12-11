import type { Catalog } from './types';

/**
 * Active Directory / domain-controller surfaces.
 *
 * Scope: `lib/directory/DcPanel.svelte` (the Settings → Directory users, groups
 * and computers tabs plus the backup and demote panels) and the two state
 * modules that drive them — `lib/domain.svelte.ts` (join/leave) and
 * `lib/dc.svelte.ts` (provision/demote). The Settings card that hosts the panel
 * keeps its own copy under `settings.directory.*` in `system.ts`; this fragment
 * only adds what the panel and the modules own directly.
 *
 * Keys are grouped `directory.panel.*` (the panel's UI), `directory.panel.toast.*`
 * / `directory.panel.confirm.*` (strings the panel hands to toast and confirm),
 * `directory.domain.*` and `directory.dc.*` (the state modules).
 *
 * Example values are deliberately NOT here: the `jdoe` / `engineering` input
 * placeholders and the `/fs/tank/dc-backups/...` path are sample data, not copy,
 * in the same class as `corp.example.com` in the network settings.
 */
export const en: Catalog = {
	// ── lib/directory/DcPanel.svelte › header + tabs ──
	'directory.panel.running': 'Running',
	'directory.panel.notRunning': 'Not running — check journalctl -u samba-dc',
	'directory.panel.tab.users': 'Users',
	'directory.panel.tab.groups': 'Groups',
	'directory.panel.tab.computers': 'Computers',

	// ── lib/directory/DcPanel.svelte › users tab ──
	'directory.panel.noUsers': 'No users.',
	'directory.panel.enable': 'Enable',
	'directory.panel.disable': 'Disable',
	'directory.panel.resetPassword': 'Reset password',
	'directory.panel.newPassword': 'New password',
	'directory.panel.required': 'required',
	'directory.panel.addUser': 'Add user',
	'directory.panel.name': 'Name',
	'directory.panel.password': 'Password',
	'directory.panel.givenName': 'Given name',
	'directory.panel.surname': 'Surname',

	// ── lib/directory/DcPanel.svelte › groups tab ──
	'directory.panel.noGroups': 'No groups.',
	'directory.panel.newGroup': 'New group',
	'directory.panel.addGroup': 'Add group',
	'directory.panel.membership': 'Membership',
	'directory.panel.group': 'Group',
	'directory.panel.selectGroup': 'Select group…',
	'directory.panel.member': 'Member (user or computer)',

	// ── lib/directory/DcPanel.svelte › computers tab ──
	'directory.panel.noComputers': 'No computers joined.',

	// ── lib/directory/DcPanel.svelte › backup ──
	'directory.panel.backupTitle': 'Back up domain',
	'directory.panel.backupDestination': 'Destination',
	'directory.panel.backupRun': 'Back up now',
	'directory.panel.backupRunning': 'Backing up…',

	// ── lib/directory/DcPanel.svelte › demote ──
	'directory.panel.dangerTitle': 'Danger zone',
	'directory.panel.dangerHelp':
		"Demoting destroys this domain — every user, group, and joined machine's trust.",
	'directory.panel.dangerDemote': 'Demote domain',
	'directory.panel.dangerConfirmHelp':
		"Destroys the domain: every user, group, and joined machine's trust. A final backup is written to /fs first when a filesystem exists.",
	'directory.panel.dangerTypeRealm': 'Type the realm ({realm}) to confirm',
	'directory.panel.dangerDemoteAction': 'Demote',
	'directory.panel.dangerDemoting': 'Demoting…',

	// ── lib/directory/DcPanel.svelte › toast + confirm arguments ──
	'directory.panel.toast.userCreated': 'User "{name}" created',
	'directory.panel.toast.userDeleted': 'User "{name}" deleted',
	'directory.panel.toast.userEnabled': 'User "{name}" enabled',
	'directory.panel.toast.userDisabled': 'User "{name}" disabled',
	'directory.panel.toast.passwordReset': 'Password reset for "{name}"',
	'directory.panel.toast.groupCreated': 'Group "{name}" created',
	'directory.panel.toast.groupDeleted': 'Group "{name}" deleted',
	'directory.panel.toast.memberAdded': 'Added "{member}" to "{group}"',
	'directory.panel.toast.memberRemoved': 'Removed "{member}" from "{group}"',
	'directory.panel.toast.backupWritten': 'Backup written to {path}',
	'directory.panel.confirm.deleteUser': 'Delete user "{name}"?',
	'directory.panel.confirm.deleteUserBody': 'This permanently removes the AD account.',
	'directory.panel.confirm.deleteGroup': 'Delete group "{name}"?',
	'directory.panel.confirm.deleteGroupBody': 'Members lose whatever access this group granted.',

	// ── lib/domain.svelte.ts (join / leave) ──
	'directory.domain.joined': 'Joined domain',
	'directory.domain.left': 'Left domain',
	'directory.domain.leaveTitle': 'Leave the domain?',
	'directory.domain.leaveLocal':
		'Local-only leave: the computer account stays behind in AD. Shares referencing domain users keep their entries but domain logons stop working.',
	'directory.domain.leaveAd':
		'The computer account will be removed from AD. Shares referencing domain users keep their entries but domain logons stop working.',

	// ── lib/dc.svelte.ts (provision / demote) ──
	'directory.dc.provisioned': 'Domain provisioned',
	'directory.dc.demoted': 'Domain demoted'
};

export const zhCN: Catalog = {
	// ── lib/directory/DcPanel.svelte › header + tabs ──
	'directory.panel.running': '运行中',
	'directory.panel.notRunning': '未运行 — 请检查 journalctl -u samba-dc',
	'directory.panel.tab.users': '用户',
	'directory.panel.tab.groups': '组',
	'directory.panel.tab.computers': '计算机',

	// ── lib/directory/DcPanel.svelte › users tab ──
	'directory.panel.noUsers': '暂无用户。',
	'directory.panel.enable': '启用',
	'directory.panel.disable': '停用',
	'directory.panel.resetPassword': '重置密码',
	'directory.panel.newPassword': '新密码',
	'directory.panel.required': '必填',
	'directory.panel.addUser': '添加用户',
	'directory.panel.name': '名称',
	'directory.panel.password': '密码',
	'directory.panel.givenName': '名',
	'directory.panel.surname': '姓',

	// ── lib/directory/DcPanel.svelte › groups tab ──
	'directory.panel.noGroups': '暂无组。',
	'directory.panel.newGroup': '新建组',
	'directory.panel.addGroup': '添加组',
	'directory.panel.membership': '成员关系',
	'directory.panel.group': '组',
	'directory.panel.selectGroup': '选择组…',
	'directory.panel.member': '成员（用户或计算机）',

	// ── lib/directory/DcPanel.svelte › computers tab ──
	'directory.panel.noComputers': '暂无已加入的计算机。',

	// ── lib/directory/DcPanel.svelte › backup ──
	'directory.panel.backupTitle': '备份域',
	'directory.panel.backupDestination': '目标路径',
	'directory.panel.backupRun': '立即备份',
	'directory.panel.backupRunning': '正在备份…',

	// ── lib/directory/DcPanel.svelte › demote ──
	'directory.panel.dangerTitle': '危险操作',
	'directory.panel.dangerHelp': '降级会销毁此域 — 所有用户、组以及已加入机器的信任关系都会被清除。',
	'directory.panel.dangerDemote': '降级域',
	'directory.panel.dangerConfirmHelp':
		'销毁此域：所有用户、组以及已加入机器的信任关系都会被清除。若存在文件系统，会先把最终备份写入 /fs。',
	'directory.panel.dangerTypeRealm': '输入域（{realm}）以确认',
	'directory.panel.dangerDemoteAction': '降级',
	'directory.panel.dangerDemoting': '正在降级…',

	// ── lib/directory/DcPanel.svelte › toast + confirm arguments ──
	'directory.panel.toast.userCreated': '已创建用户“{name}”',
	'directory.panel.toast.userDeleted': '已删除用户“{name}”',
	'directory.panel.toast.userEnabled': '已启用用户“{name}”',
	'directory.panel.toast.userDisabled': '已停用用户“{name}”',
	'directory.panel.toast.passwordReset': '已重置“{name}”的密码',
	'directory.panel.toast.groupCreated': '已创建组“{name}”',
	'directory.panel.toast.groupDeleted': '已删除组“{name}”',
	'directory.panel.toast.memberAdded': '已将“{member}”加入“{group}”',
	'directory.panel.toast.memberRemoved': '已将“{member}”移出“{group}”',
	'directory.panel.toast.backupWritten': '备份已写入 {path}',
	'directory.panel.confirm.deleteUser': '删除用户“{name}”？',
	'directory.panel.confirm.deleteUserBody': '这会永久删除该 AD 账号。',
	'directory.panel.confirm.deleteGroup': '删除组“{name}”？',
	'directory.panel.confirm.deleteGroupBody': '成员将失去该组授予的所有访问权限。',

	// ── lib/domain.svelte.ts (join / leave) ──
	'directory.domain.joined': '已加入域',
	'directory.domain.left': '已退出域',
	'directory.domain.leaveTitle': '退出该域？',
	'directory.domain.leaveLocal':
		'仅本地退出：计算机账号仍留在 AD 中。引用域用户的共享会保留条目，但域登录将无法使用。',
	'directory.domain.leaveAd': '计算机账号将从 AD 中移除。引用域用户的共享会保留条目，但域登录将无法使用。',

	// ── lib/dc.svelte.ts (provision / demote) ──
	'directory.dc.provisioned': '域已部署',
	'directory.dc.demoted': '域已降级'
};
