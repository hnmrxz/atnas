import type { Catalog } from './types';

/**
 * `/scheduler` — the general task scheduler.
 *
 * Schedule strings (`every 6h`, `daily 03:30`, `weekly sun 04:00`) and action ids
 * stay Latin: they are what the operator types and what the engine stores. The
 * grammar explanation around them is translated, and "UTC" is spelled out because
 * the engine schedules in UTC while the operator's browser is not.
 */
export const en: Catalog = {
	// ── navigation / page chrome ──
	'nav.scheduler': 'Scheduler',
	'scheduler.subtitle':
		'Scheduled maintenance: scrub a filesystem, run a backup profile or snapshot a subvolume on a recurring schedule.',
	'scheduler.loading': 'Loading scheduled tasks',
	'scheduler.empty': 'No scheduled tasks yet. Create one to run maintenance on a schedule.',
	'scheduler.loadError': 'Could not load the task scheduler: {error}',
	'scheduler.refresh': 'Refresh',
	'scheduler.grammarShort':
		'UTC schedules only: every 15m, daily 03:30 or weekly sun 04:00.',

	// ── task rows ──
	'scheduler.newTask': 'New task',
	'scheduler.editTask': 'Edit',
	'scheduler.runNow': 'Run now',
	'scheduler.running': 'Running',
	'scheduler.history': 'History',
	'scheduler.delete': 'Delete',
	'scheduler.pause': 'Pause',
	'scheduler.resume': 'Resume',
	'scheduler.enabled': 'Enabled',
	'scheduler.paused': 'Paused',
	'scheduler.never': 'Never',
	'scheduler.overdue': 'Overdue',
	'scheduler.lastRun': 'Last run',
	'scheduler.nextRun': 'Next run',
	'scheduler.scheduleLabel': 'Schedule',
	'scheduler.actionLabel': 'Action',
	'scheduler.outcomeLabel': 'Last outcome',
	'scheduler.targetLabel': 'Target',
	'scheduler.detailLabel': 'Detail',

	// ── outcomes ──
	'scheduler.outcome.success': 'Succeeded',
	'scheduler.outcome.failure': 'Failed',
	'scheduler.outcome.never': 'Not run yet',

	// ── actions (closed set) ──
	'scheduler.action.scrub': 'Scrub filesystem',
	'scheduler.action.backup_profile': 'Run backup profile',
	'scheduler.action.snapshot': 'Create subvolume snapshot',
	'scheduler.action.unknown': 'Unknown action',
	'scheduler.actionHint.scrub': 'Starts a data scrub on a mounted filesystem.',
	'scheduler.actionHint.backup_profile': 'Starts the configured backup profile.',
	'scheduler.actionHint.snapshot':
		'Creates a read-only snapshot named <prefix>-YYYYMMDD-HHMMSS.',

	// ── create / edit dialog ──
	'scheduler.createTitle': 'New scheduled task',
	'scheduler.editTitle': 'Edit scheduled task',
	'scheduler.nameLabel': 'Name',
	'scheduler.namePlaceholder': 'Nightly data snapshot',
	'scheduler.scheduleHint':
		'One of: every <N>m (minutes), every <N>h (hours), every <N>d (days), daily HH:MM, or weekly <mon..sun> HH:MM. Times are UTC and the hour/minute need two digits.',
	'scheduler.schedulePlaceholder': 'daily 03:30',
	'scheduler.filesystemLabel': 'Filesystem',
	'scheduler.filesystemPlaceholder': 'tank',
	'scheduler.subvolumeLabel': 'Subvolume',
	'scheduler.subvolumePlaceholder': 'data',
	'scheduler.prefixLabel': 'Snapshot prefix',
	'scheduler.prefixPlaceholder': 'nightly',
	'scheduler.profileLabel': 'Backup profile',
	'scheduler.profilePlaceholder': 'Profile id, e.g. 1f0c8b2e',
	'scheduler.enabledLabel': 'Enabled',
	'scheduler.enabledHint': 'A paused task keeps its history but never runs.',
	'scheduler.save': 'Save task',
	'scheduler.saving': 'Saving',
	'scheduler.create': 'Create task',
	'scheduler.cancel': 'Cancel',

	// ── history panel ──
	'scheduler.historyTitle': 'Run history for {name}',
	'scheduler.historyEmpty': 'This task has not run yet.',
	'scheduler.historyLoading': 'Loading run history',
	'scheduler.triggerLabel': 'Trigger',
	'scheduler.trigger.manual': 'Run now',
	'scheduler.trigger.schedule': 'Schedule',
	'scheduler.close': 'Close',

	// ── toasts / confirmations ──
	'scheduler.createdToast': 'Task created',
	'scheduler.updatedToast': 'Task saved',
	'scheduler.deletedToast': '{name} deleted',
	'scheduler.ranToast': '{name} ran successfully',
	'scheduler.runFailedToast': '{name} failed: {detail}',
	'scheduler.deleteConfirmTitle': 'Delete scheduled task',
	'scheduler.deleteConfirmMessage':
		'Type the task name to delete it. Its past runs stay in the history and the audit log.',

	// ── validation messages (mirror the engine grammar) ──
	'scheduler.error.nameRequired': 'Enter a task name.',
	'scheduler.error.nameTooLong': 'The name may be at most 100 characters.',
	'scheduler.error.scheduleInvalid':
		'Use "every <N>m", "every <N>h", "every <N>d", "daily HH:MM" or "weekly <day> HH:MM".',
	'scheduler.error.scheduleIntervalZero': 'The interval must be at least 1.',
	'scheduler.error.scheduleIntervalRange': 'That interval is too long.',
	'scheduler.error.scheduleTime': 'Use two digits for the time (00:00 to 23:59).',
	'scheduler.error.scheduleWeekday': 'Use mon, tue, wed, thu, fri, sat or sun.',
	'scheduler.error.actionUnknown': 'Choose one of the listed actions.',
	'scheduler.error.filesystemRequired': 'Enter the filesystem name.',
	'scheduler.error.subvolumeRequired': 'Enter the subvolume name.',
	'scheduler.error.profileRequired': 'Enter the backup profile id.',
	'scheduler.error.prefixInvalid': 'The prefix may not contain "/", "@" or start with ".".',
	'scheduler.error.prefixTooLong': 'The prefix may be at most 160 characters.'
};

export const zhCN: Catalog = {
	// ── 导航 / 页面框架 ──
	'nav.scheduler': '计划任务',
	'scheduler.subtitle': '定期维护：按计划执行文件系统 scrub、运行备份配置或为子卷创建快照。',
	'scheduler.loading': '正在加载计划任务',
	'scheduler.empty': '还没有计划任务。创建一个即可按计划执行维护。',
	'scheduler.loadError': '无法加载计划任务：{error}',
	'scheduler.refresh': '刷新',
	'scheduler.grammarShort': '仅支持 UTC 时间：every 15m、daily 03:30 或 weekly sun 04:00。',

	// ── 任务列表 ──
	'scheduler.newTask': '新建任务',
	'scheduler.editTask': '编辑',
	'scheduler.runNow': '立即运行',
	'scheduler.running': '运行中',
	'scheduler.history': '运行记录',
	'scheduler.delete': '删除',
	'scheduler.pause': '暂停',
	'scheduler.resume': '恢复',
	'scheduler.enabled': '已启用',
	'scheduler.paused': '已暂停',
	'scheduler.never': '从未',
	'scheduler.overdue': '已过期',
	'scheduler.lastRun': '上次运行',
	'scheduler.nextRun': '下次运行',
	'scheduler.scheduleLabel': '计划',
	'scheduler.actionLabel': '动作',
	'scheduler.outcomeLabel': '上次结果',
	'scheduler.targetLabel': '目标',
	'scheduler.detailLabel': '详情',

	// ── 运行结果 ──
	'scheduler.outcome.success': '成功',
	'scheduler.outcome.failure': '失败',
	'scheduler.outcome.never': '尚未运行',

	// ── 动作（封闭集合） ──
	'scheduler.action.scrub': '文件系统 scrub',
	'scheduler.action.backup_profile': '运行备份配置',
	'scheduler.action.snapshot': '创建子卷快照',
	'scheduler.action.unknown': '未知动作',
	'scheduler.actionHint.scrub': '在已挂载的文件系统上启动数据 scrub。',
	'scheduler.actionHint.backup_profile': '启动已配置的备份。',
	'scheduler.actionHint.snapshot': '创建只读快照，名称为 <prefix>-YYYYMMDD-HHMMSS。',

	// ── 新建 / 编辑对话框 ──
	'scheduler.createTitle': '新建计划任务',
	'scheduler.editTitle': '编辑计划任务',
	'scheduler.nameLabel': '名称',
	'scheduler.namePlaceholder': '每晚数据快照',
	'scheduler.scheduleHint':
		'可选形式：every <N>m（分钟）、every <N>h（小时）、every <N>d（天）、daily HH:MM，或 weekly <mon..sun> HH:MM。时间为 UTC，小时和分钟必须两位数。',
	'scheduler.schedulePlaceholder': 'daily 03:30',
	'scheduler.filesystemLabel': '文件系统',
	'scheduler.filesystemPlaceholder': 'tank',
	'scheduler.subvolumeLabel': '子卷',
	'scheduler.subvolumePlaceholder': 'data',
	'scheduler.prefixLabel': '快照前缀',
	'scheduler.prefixPlaceholder': 'nightly',
	'scheduler.profileLabel': '备份配置',
	'scheduler.profilePlaceholder': '配置 ID，例如 1f0c8b2e',
	'scheduler.enabledLabel': '启用',
	'scheduler.enabledHint': '暂停的任务会保留历史，但不会再运行。',
	'scheduler.save': '保存任务',
	'scheduler.saving': '正在保存',
	'scheduler.create': '创建任务',
	'scheduler.cancel': '取消',

	// ── 运行记录面板 ──
	'scheduler.historyTitle': '{name} 的运行记录',
	'scheduler.historyEmpty': '该任务还没有运行过。',
	'scheduler.historyLoading': '正在加载运行记录',
	'scheduler.triggerLabel': '触发方式',
	'scheduler.trigger.manual': '立即运行',
	'scheduler.trigger.schedule': '按计划',
	'scheduler.close': '关闭',

	// ── 提示 / 确认 ──
	'scheduler.createdToast': '任务已创建',
	'scheduler.updatedToast': '任务已保存',
	'scheduler.deletedToast': '{name} 已删除',
	'scheduler.ranToast': '{name} 运行成功',
	'scheduler.runFailedToast': '{name} 运行失败：{detail}',
	'scheduler.deleteConfirmTitle': '删除计划任务',
	'scheduler.deleteConfirmMessage': '输入任务名称以确认删除。历史运行记录和审计日志会保留。',

	// ── 校验消息（与引擎语法一致）──
	'scheduler.error.nameRequired': '请输入任务名称。',
	'scheduler.error.nameTooLong': '名称最多 100 个字符。',
	'scheduler.error.scheduleInvalid':
		'请使用 "every <N>m"、"every <N>h"、"every <N>d"、"daily HH:MM" 或 "weekly <day> HH:MM"。',
	'scheduler.error.scheduleIntervalZero': '间隔至少为 1。',
	'scheduler.error.scheduleIntervalRange': '间隔过大。',
	'scheduler.error.scheduleTime': '时间必须两位数字（00:00 至 23:59）。',
	'scheduler.error.scheduleWeekday': '请使用 mon、tue、wed、thu、fri、sat 或 sun。',
	'scheduler.error.actionUnknown': '请选择列表中的动作。',
	'scheduler.error.filesystemRequired': '请输入文件系统名称。',
	'scheduler.error.subvolumeRequired': '请输入子卷名称。',
	'scheduler.error.profileRequired': '请输入备份配置 ID。',
	'scheduler.error.prefixInvalid': '前缀不能包含 "/"、"@"，也不能以 "." 开头。',
	'scheduler.error.prefixTooLong': '前缀最多 160 个字符。'
};
