import { describe, expect, it } from 'vitest';
import {
	ACTION_IDS,
	actionLabelKey,
	checkSchedule,
	draftBody,
	draftError,
	draftFromTask,
	draftParams,
	emptyDraft,
	enabledBadgeVariant,
	formatRunStamp,
	isKnownAction,
	isOverdue,
	outcomeBadgeVariant,
	outcomeLabelKey,
	outcomeOf,
	runDetail,
	runWhen,
	scheduleText,
	sortedTasks,
	taskTarget,
	type ScheduledTask
} from './scheduler';

// Pure view-model tests for `/scheduler`. The engine's own tests cover the real
// grammar; these pin the *mirror* the dialog uses, so a drift between the two
// shows up as a failing test rather than as a form that submits an error.

function task(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
	return {
		id: 'task-1',
		name: 'Nightly snapshot',
		schedule: 'daily 03:30',
		action: 'snapshot',
		params: { filesystem: 'tank', subvolume: 'data', prefix: 'nightly' },
		enabled: true,
		created_at: 1_767_225_600,
		last_run: null,
		next_run: 1_767_225_600,
		last_outcome: null,
		last_detail: null,
		...overrides
	};
}

describe('scheduler: closed action set', () => {
	it('is exactly the three engine actions', () => {
		expect([...ACTION_IDS]).toEqual(['scrub', 'backup_profile', 'snapshot']);
		for (const action of ACTION_IDS) {
			expect(isKnownAction(action)).toBe(true);
			expect(actionLabelKey(action)).toBe(`scheduler.action.${action}`);
		}
	});

	it('never turns an arbitrary string into a known action', () => {
		for (const arbitrary of ['rm -rf /', 'shell', 'exec', 'command', '', 'SCRUB', 'Scrub']) {
			expect(isKnownAction(arbitrary), arbitrary).toBe(false);
			expect(actionLabelKey(arbitrary), arbitrary).toBe('scheduler.action.unknown');
		}
	});
});

describe('scheduler: schedule grammar mirror', () => {
	it('accepts the documented forms', () => {
		expect(checkSchedule('every 15m')).toEqual({ ok: true, form: 'interval' });
		expect(checkSchedule('every 6h')).toEqual({ ok: true, form: 'interval' });
		expect(checkSchedule('every 2d')).toEqual({ ok: true, form: 'interval' });
		expect(checkSchedule('daily 03:30')).toEqual({ ok: true, form: 'daily' });
		expect(checkSchedule('weekly Mon 04:00')).toEqual({ ok: true, form: 'weekly' });
		// Case-insensitive like the engine, and surrounding whitespace is trimmed.
		expect(checkSchedule('  WEEKLY sun 23:59 \n')).toEqual({ ok: true, form: 'weekly' });
		expect(checkSchedule('Every 1D')).toEqual({ ok: true, form: 'interval' });
	});

	it('rejects the same invalid forms the engine rejects', () => {
		const invalid = [
			['', 'scheduler.error.scheduleInvalid'],
			['   ', 'scheduler.error.scheduleInvalid'],
			['every', 'scheduler.error.scheduleInvalid'],
			['every 15', 'scheduler.error.scheduleInvalid'],
			['every m', 'scheduler.error.scheduleInvalid'],
			['every -5m', 'scheduler.error.scheduleInvalid'],
			['every 1.5h', 'scheduler.error.scheduleInvalid'],
			['every 5x', 'scheduler.error.scheduleInvalid'],
			['every 15m 30m', 'scheduler.error.scheduleInvalid'],
			['every 0m', 'scheduler.error.scheduleIntervalZero'],
			['every 0h', 'scheduler.error.scheduleIntervalZero'],
			['every 0d', 'scheduler.error.scheduleIntervalZero'],
			['daily', 'scheduler.error.scheduleInvalid'],
			['daily 3:30', 'scheduler.error.scheduleTime'],
			['daily 0330', 'scheduler.error.scheduleTime'],
			['daily 24:00', 'scheduler.error.scheduleTime'],
			['daily 12:60', 'scheduler.error.scheduleTime'],
			['daily 03:30:00', 'scheduler.error.scheduleTime'],
			['weekly', 'scheduler.error.scheduleInvalid'],
			['weekly Mon', 'scheduler.error.scheduleInvalid'],
			['weekly nothing 10:00', 'scheduler.error.scheduleWeekday'],
			['weekly Mon 25:00', 'scheduler.error.scheduleTime'],
			['weekly Mon 10:00 extra', 'scheduler.error.scheduleInvalid'],
			['monthly 1 10:00', 'scheduler.error.scheduleInvalid'],
			['0 3 * * *', 'scheduler.error.scheduleInvalid'],
			['@daily', 'scheduler.error.scheduleInvalid']
		] as const;
		for (const [raw, errorKey] of invalid) {
			const result = checkSchedule(raw);
			expect(result.ok, `${raw} should be refused`).toBe(false);
			expect(result, raw).toEqual({ ok: false, errorKey });
		}
	});

	it('enforces the interval caps', () => {
		expect(checkSchedule('every 525600m').ok).toBe(true);
		expect(checkSchedule('every 525601m').ok).toBe(false);
		expect(checkSchedule('every 8760h').ok).toBe(true);
		expect(checkSchedule('every 8761h').ok).toBe(false);
		expect(checkSchedule('every 365d').ok).toBe(true);
		expect(checkSchedule('every 366d').ok).toBe(false);
	});
});

describe('scheduler: dialog validation', () => {
	it('accepts a complete snapshot draft and builds only that action’s params', () => {
		const draft = emptyDraft();
		draft.name = 'Nightly data snapshot';
		draft.schedule = 'daily 03:30';
		draft.action = 'snapshot';
		draft.filesystem = 'tank';
		draft.subvolume = 'data';
		draft.prefix = 'nightly';
		expect(draftError(draft)).toBeNull();
		expect(draftParams(draft)).toEqual({
			filesystem: 'tank',
			subvolume: 'data',
			prefix: 'nightly'
		});
		expect(draftBody(draft)).toEqual({
			name: 'Nightly data snapshot',
			schedule: 'daily 03:30',
			action: 'snapshot',
			params: { filesystem: 'tank', subvolume: 'data', prefix: 'nightly' },
			enabled: true
		});
	});

	it('never sends params that belong to another action', () => {
		const draft = emptyDraft();
		draft.action = 'backup_profile';
		draft.profileId = '1f0c8b2e';
		draft.filesystem = 'leftover';
		draft.subvolume = 'leftover';
		expect(draftParams(draft)).toEqual({ profile_id: '1f0c8b2e' });
		draft.action = 'scrub';
		expect(draftParams(draft)).toEqual({ filesystem: 'leftover' });
	});

	it('reports the first problem as a catalog key', () => {
		const draft = emptyDraft();
		expect(draftError(draft)).toBe('scheduler.error.nameRequired');
		draft.name = 'x'.repeat(101);
		expect(draftError(draft)).toBe('scheduler.error.nameTooLong');
		draft.name = 'ok';
		expect(draftError(draft)).toBe('scheduler.error.filesystemRequired');
		draft.filesystem = 'tank';
		expect(draftError(draft)).toBe('scheduler.error.subvolumeRequired');
		draft.subvolume = 'data';
		expect(draftError(draft)).toBeNull();
		draft.prefix = '../etc';
		expect(draftError(draft)).toBe('scheduler.error.prefixInvalid');
		draft.prefix = 'a/b';
		expect(draftError(draft)).toBe('scheduler.error.prefixInvalid');
		draft.prefix = 'x'.repeat(161);
		expect(draftError(draft)).toBe('scheduler.error.prefixTooLong');
		draft.prefix = 'nightly';
		draft.action = 'backup_profile';
		expect(draftError(draft)).toBe('scheduler.error.profileRequired');
		draft.action = 'shell';
		expect(draftError(draft)).toBe('scheduler.error.actionUnknown');
		draft.action = 'snapshot';
		draft.schedule = '0 3 * * *';
		expect(draftError(draft)).toBe('scheduler.error.scheduleInvalid');
	});

	it('round-trips a task through the draft', () => {
		const original = task();
		const draft = draftFromTask(original);
		expect(draft.name).toBe(original.name);
		expect(draft.schedule).toBe(original.schedule);
		expect(draft.action).toBe('snapshot');
		expect(draft.filesystem).toBe('tank');
		expect(draft.subvolume).toBe('data');
		expect(draft.prefix).toBe('nightly');
		expect(draft.enabled).toBe(true);
		// The body built from the draft reproduces the stored params.
		expect(draftBody(draft).params).toEqual(original.params);
	});
});

describe('scheduler: display helpers', () => {
	it('collapses the outcome into the three states a row can show', () => {
		expect(outcomeOf(task({ last_outcome: 'success' }))).toBe('success');
		expect(outcomeOf(task({ last_outcome: 'failure' }))).toBe('failure');
		expect(outcomeOf(task({ last_outcome: null }))).toBe('never');
		expect(outcomeOf(task({ last_outcome: 'weird' }))).toBe('never');
		expect(outcomeLabelKey('success')).toBe('scheduler.outcome.success');
		expect(outcomeLabelKey('failure')).toBe('scheduler.outcome.failure');
		expect(outcomeLabelKey('never')).toBe('scheduler.outcome.never');
		expect(outcomeBadgeVariant('success')).toBe('secondary');
		expect(outcomeBadgeVariant('failure')).toBe('destructive');
		expect(outcomeBadgeVariant('never')).toBe('outline');
		expect(enabledBadgeVariant(true)).toBe('default');
		expect(enabledBadgeVariant(false)).toBe('outline');
	});

	it('shows the stored schedule verbatim, trimmed', () => {
		expect(scheduleText(task({ schedule: '  daily 03:30  ' }))).toBe('daily 03:30');
		expect(scheduleText(task({ schedule: 'every 6h' }))).toBe('every 6h');
	});

	it('names the target each action works on', () => {
		expect(taskTarget(task())).toBe('tank/data');
		expect(taskTarget(task({ action: 'scrub', params: { filesystem: 'tank' } }))).toBe('tank');
		expect(taskTarget(task({ action: 'backup_profile', params: { profile_id: 'p1' } }))).toBe('p1');
		expect(taskTarget(task({ action: 'snapshot', params: {} }))).toBe('');
	});

	it('flags only an enabled task whose slot has arrived', () => {
		const now = 1_767_225_600;
		expect(isOverdue(task({ next_run: now }), now)).toBe(true);
		expect(isOverdue(task({ next_run: now - 1 }), now)).toBe(true);
		expect(isOverdue(task({ next_run: now + 1 }), now)).toBe(false);
		expect(isOverdue(task({ next_run: now - 1, enabled: false }), now)).toBe(false);
	});

	it('sorts enabled tasks first, then by name', () => {
		const sorted = sortedTasks([
			task({ id: '1', name: 'Zulu', enabled: false }),
			task({ id: '2', name: 'alpha', enabled: true }),
			task({ id: '3', name: 'Bravo', enabled: true })
		]);
		expect(sorted.map((entry) => entry.name)).toEqual(['alpha', 'Bravo', 'Zulu']);
		// The input is not mutated.
		const input = [task({ id: 'a', name: 'only' })];
		sortedTasks(input);
		expect(input).toHaveLength(1);
	});

	it('formats engine timestamps in UTC with the zone named', () => {
		expect(formatRunStamp(null)).toBe('');
		expect(formatRunStamp(undefined)).toBe('');
		const stamp = formatRunStamp(1_767_225_600, 'en');
		expect(stamp).not.toBe('');
		// The schedule grammar is UTC; a local time without a zone label would make
		// every stored schedule look wrong.
		expect(stamp).toContain('UTC');
	});

	it('formats a run window and its detail tail', () => {
		const run = {
			id: 'r1',
			task_id: 'task-1',
			task_name: 'Nightly snapshot',
			action: 'snapshot',
			trigger: 'schedule',
			started_at: 1_767_225_600,
			finished_at: 1_767_225_600,
			success: true,
			detail: '  snapshot nightly-20260101-000000 created  '
		};
		expect(runWhen(run, 'en')).toBe(formatRunStamp(run.started_at, 'en'));
		expect(runWhen({ ...run, finished_at: run.started_at + 60 }, 'en')).toContain('→');
		expect(runDetail(run)).toBe('snapshot nightly-20260101-000000 created');
	});
});
