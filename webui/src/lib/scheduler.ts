/**
 * Task-scheduler view model — everything on `/scheduler` that is ordinary logic
 * rather than DOM.
 *
 * Kept out of the page for the same reason `downloads.ts` and `files-view.ts`
 * are: this environment cannot mount a Svelte component, but it can prove the
 * schedule grammar mirror, the outcome formatting, the ordering and the
 * create/edit validation, which is where the bugs would be.
 *
 * Two sources of truth meet here, deliberately:
 *
 *  * the **engine** owns the real grammar, the closed action set and the run
 *    history (`engine/atnas-engine/src/router/scheduler.rs`);
 *  * this module mirrors the grammar for instant feedback in the dialog, so an
 *    operator is told "two digits for the hour" without a round trip.
 *
 * The mirror is validated by the same table of cases as the engine's tests, and
 * the engine re-validates everything — a mismatch can only make the UI stricter
 * or later, never unsafe.
 */

import { formatDateTime } from './format';
import type { Locale } from './i18n/catalogs/types';

/** The engine's closed action set. Anything else is refused server-side. */
export const ACTION_IDS = ['scrub', 'backup_profile', 'snapshot'] as const;
export type ActionId = (typeof ACTION_IDS)[number];

export const SCHEDULE_FORMS = ['interval', 'daily', 'weekly'] as const;
export type ScheduleForm = (typeof SCHEDULE_FORMS)[number];

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** Interval caps, identical to the engine's `parse_interval`. */
const INTERVAL_MAX: Record<string, number> = { m: 525_600, h: 8_760, d: 365 };

/** One entry of `scheduler.list`, exactly as the engine serializes it. */
export interface ScheduledTask {
	id: string;
	name: string;
	/** Validated schedule string, e.g. `every 6h` / `daily 03:30` (UTC). */
	schedule: string;
	/** A closed [`ActionId`] id. */
	action: string;
	params: Record<string, unknown>;
	enabled: boolean;
	/** Unix seconds. */
	created_at: number;
	/** Unix seconds of the last run, or null/absent if it never ran. */
	last_run?: number | null;
	/** Unix seconds of the next due occurrence. */
	next_run: number;
	/** `success` / `failure`, or null/absent if it never ran. */
	last_outcome?: string | null;
	last_detail?: string | null;
}

/** One entry of `scheduler.runs`. */
export interface RunRecord {
	id: string;
	task_id: string;
	task_name: string;
	action: string;
	trigger: 'manual' | 'schedule' | string;
	/** Unix seconds. */
	started_at: number;
	finished_at: number;
	success: boolean;
	/** Short output tail or error message (≤ 400 characters). */
	detail: string;
}

export type Outcome = 'success' | 'failure' | 'never';

export type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline';

/** How often the page refreshes while it is open (the engine polls every 30 s). */
export const REFRESH_MS = 15_000;

/** True only for an action id the engine accepts. */
export function isKnownAction(action: string): action is ActionId {
	return (ACTION_IDS as readonly string[]).includes(action);
}

/** Catalog key for an action's display name. Unknown ids fall back to the id. */
export function actionLabelKey(action: string): string {
	return isKnownAction(action) ? `scheduler.action.${action}` : 'scheduler.action.unknown';
}

/** The outcome a task row should show, collapsing "never ran" into its own state. */
export function outcomeOf(task: Pick<ScheduledTask, 'last_outcome'>): Outcome {
	if (task.last_outcome === 'success') return 'success';
	if (task.last_outcome === 'failure') return 'failure';
	return 'never';
}

export function outcomeLabelKey(outcome: Outcome): string {
	return `scheduler.outcome.${outcome}`;
}

/** A failure is loud; "never ran" must not look like a warning. */
export function outcomeBadgeVariant(outcome: Outcome): BadgeVariant {
	switch (outcome) {
		case 'success':
			return 'secondary';
		case 'failure':
			return 'destructive';
		case 'never':
			return 'outline';
	}
}

export function enabledBadgeVariant(enabled: boolean): BadgeVariant {
	return enabled ? 'default' : 'outline';
}

/** The raw schedule string, trimmed. The engine stores exactly what it parsed. */
export function scheduleText(task: Pick<ScheduledTask, 'schedule'>): string {
	return task.schedule.trim();
}

/** A task whose slot has already arrived (the engine's own "due" rule). */
export function isOverdue(
	task: Pick<ScheduledTask, 'enabled' | 'next_run'>,
	nowSeconds: number
): boolean {
	return task.enabled && task.next_run <= nowSeconds;
}

/** Enabled tasks first, then by name — the order an operator scans for work. */
export function sortedTasks(tasks: readonly ScheduledTask[]): ScheduledTask[] {
	return [...tasks].sort((left, right) => {
		if (left.enabled !== right.enabled) return left.enabled ? -1 : 1;
		return left.name.localeCompare(right.name);
	});
}

/** The filesystem / profile a task targets, for the row's mono line. */
export function taskTarget(task: Pick<ScheduledTask, 'action' | 'params'>): string {
	if (task.action === 'backup_profile') return stringParam(task.params, 'profile_id');
	if (task.action === 'snapshot') {
		const filesystem = stringParam(task.params, 'filesystem');
		const subvolume = stringParam(task.params, 'subvolume');
		return filesystem && subvolume ? `${filesystem}/${subvolume}` : filesystem;
	}
	return stringParam(task.params, 'filesystem');
}

function stringParam(params: Record<string, unknown>, key: string): string {
	const value = params?.[key];
	return typeof value === 'string' ? value : '';
}

/**
 * Format a Unix-seconds timestamp from the engine.
 *
 * Always UTC with the zone name, matching the backup pages: the engine schedules
 * in UTC, so showing a local time without saying so would make an "03:30" task
 * look wrong to anyone who reads the schedule text.
 */
export function formatRunStamp(seconds: number | null | undefined, locale?: Locale): string {
	if (seconds === null || seconds === undefined) return '';
	return formatDateTime(seconds * 1000, {
		dateStyle: 'medium',
		timeStyle: 'short',
		timeZone: 'UTC',
		timeZoneName: 'short'
	}, locale);
}

/** Human "when did this run finish" line for the history panel. */
export function runWhen(
	run: Pick<RunRecord, 'started_at' | 'finished_at'>,
	locale?: Locale
): string {
	if (!run.finished_at || run.finished_at === run.started_at) {
		return formatRunStamp(run.started_at, locale);
	}
	return `${formatRunStamp(run.started_at, locale)} → ${formatRunStamp(run.finished_at, locale)}`;
}

/** The run's output tail, or a dash when the engine recorded nothing. */
export function runDetail(run: Pick<RunRecord, 'detail'>): string {
	return run.detail.trim();
}

export type ScheduleCheck =
	| { ok: true; form: ScheduleForm }
	| { ok: false; errorKey: string };

/**
 * Mirror of the engine's schedule grammar.
 *
 * `every <N>m|h|d`, `daily HH:MM`, `weekly <mon..sun> HH:MM`, all UTC and
 * case-insensitive. Kept deliberately strict so a typo is caught here instead of
 * silently shifting a maintenance window.
 */
export function checkSchedule(raw: string): ScheduleCheck {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: false, errorKey: 'scheduler.error.scheduleInvalid' };
	const parts = trimmed.split(/\s+/);
	const head = parts[0].toLowerCase();

	if (head === 'every') {
		if (parts.length !== 2) return { ok: false, errorKey: 'scheduler.error.scheduleInvalid' };
		const match = /^(\d+)([mhd])$/i.exec(parts[1]);
		if (!match) return { ok: false, errorKey: 'scheduler.error.scheduleInvalid' };
		const count = Number(match[1]);
		const unit = match[2].toLowerCase();
		if (!Number.isSafeInteger(count)) {
			return { ok: false, errorKey: 'scheduler.error.scheduleInvalid' };
		}
		if (count === 0) return { ok: false, errorKey: 'scheduler.error.scheduleIntervalZero' };
		if (count > INTERVAL_MAX[unit]) {
			return { ok: false, errorKey: 'scheduler.error.scheduleIntervalRange' };
		}
		return { ok: true, form: 'interval' };
	}
	if (head === 'daily') {
		if (parts.length !== 2) return { ok: false, errorKey: 'scheduler.error.scheduleInvalid' };
		const error = checkTime(parts[1]);
		return error ? { ok: false, errorKey: error } : { ok: true, form: 'daily' };
	}
	if (head === 'weekly') {
		if (parts.length !== 3) return { ok: false, errorKey: 'scheduler.error.scheduleInvalid' };
		if (!(WEEKDAYS as readonly string[]).includes(parts[1].toLowerCase())) {
			return { ok: false, errorKey: 'scheduler.error.scheduleWeekday' };
		}
		const error = checkTime(parts[2]);
		return error ? { ok: false, errorKey: error } : { ok: true, form: 'weekly' };
	}
	return { ok: false, errorKey: 'scheduler.error.scheduleInvalid' };
}

/** `HH:MM`, two digits on both sides. Returns an error key or `null`. */
function checkTime(token: string): string | null {
	const match = /^(\d{2}):(\d{2})$/.exec(token);
	if (!match) return 'scheduler.error.scheduleTime';
	const hour = Number(match[1]);
	const minute = Number(match[2]);
	if (hour > 23 || minute > 59) return 'scheduler.error.scheduleTime';
	return null;
}

/** The editable fields of the create/edit dialog. */
export interface TaskDraft {
	name: string;
	schedule: string;
	action: string;
	filesystem: string;
	subvolume: string;
	prefix: string;
	profileId: string;
	enabled: boolean;
}

export function emptyDraft(): TaskDraft {
	return {
		name: '',
		schedule: 'daily 03:30',
		action: 'snapshot',
		filesystem: '',
		subvolume: '',
		prefix: 'scheduled',
		profileId: '',
		enabled: true
	};
}

/** Populate the dialog from an existing task (edit mode). */
export function draftFromTask(task: ScheduledTask): TaskDraft {
	return {
		name: task.name,
		schedule: task.schedule,
		action: isKnownAction(task.action) ? task.action : 'snapshot',
		filesystem: stringParam(task.params, 'filesystem'),
		subvolume: stringParam(task.params, 'subvolume'),
		prefix: stringParam(task.params, 'prefix') || 'scheduled',
		profileId: stringParam(task.params, 'profile_id'),
		enabled: task.enabled
	};
}

/**
 * The `params` object for the chosen action: only the keys that action
 * documents, so the engine's strict "unexpected parameter" check never fires
 * because of a field the dialog kept around from a previous action.
 */
export function draftParams(draft: TaskDraft): Record<string, string> {
	switch (draft.action) {
		case 'scrub':
			return { filesystem: draft.filesystem.trim() };
		case 'backup_profile':
			return { profile_id: draft.profileId.trim() };
		case 'snapshot': {
			const params: Record<string, string> = {
				filesystem: draft.filesystem.trim(),
				subvolume: draft.subvolume.trim()
			};
			const prefix = draft.prefix.trim();
			if (prefix) params.prefix = prefix;
			return params;
		}
		default:
			return {};
	}
}

/**
 * First validation problem in a draft, as a catalog key, or `null` when it can be
 * submitted. Mirrors the engine's create/update validation.
 */
export function draftError(draft: TaskDraft): string | null {
	const name = draft.name.trim();
	if (!name) return 'scheduler.error.nameRequired';
	if (name.length > 100) return 'scheduler.error.nameTooLong';

	const schedule = checkSchedule(draft.schedule);
	if (!schedule.ok) return schedule.errorKey;

	if (!isKnownAction(draft.action)) return 'scheduler.error.actionUnknown';

	if (draft.action === 'scrub' || draft.action === 'snapshot') {
		if (!draft.filesystem.trim()) return 'scheduler.error.filesystemRequired';
	}
	if (draft.action === 'snapshot' && !draft.subvolume.trim()) {
		return 'scheduler.error.subvolumeRequired';
	}
	if (draft.action === 'snapshot') {
		const prefix = draft.prefix.trim();
		if (prefix) {
			if (prefix.length > 160) return 'scheduler.error.prefixTooLong';
			if (prefix.includes('/') || prefix.startsWith('.') || prefix.includes('@')) {
				return 'scheduler.error.prefixInvalid';
			}
		}
	}
	if (draft.action === 'backup_profile' && !draft.profileId.trim()) {
		return 'scheduler.error.profileRequired';
	}
	return null;
}

/** Request body for `scheduler.create` / the update fields of `scheduler.update`. */
export function draftBody(draft: TaskDraft): Record<string, unknown> {
	return {
		name: draft.name.trim(),
		schedule: draft.schedule.trim(),
		action: draft.action,
		params: draftParams(draft),
		enabled: draft.enabled
	};
}
