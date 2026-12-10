import { describe, expect, test } from 'vitest';
import {
	FIRST_RUN_DISMISSED_KEY,
	checklistVisible,
	firstRunActiveStep,
	firstRunComplete,
	firstRunDoneCount,
	firstRunSteps,
	hasAnyShare,
	readFirstRunDismissed,
	writeFirstRunDismissed,
	type FirstRunFacts
} from './first-run';

const facts = (overrides: Partial<FirstRunFacts> = {}): FirstRunFacts => ({
	hasFilesystem: null,
	hasShare: null,
	hasBackupSchedule: null,
	...overrides
});

describe('firstRunSteps', () => {
	test('a brand-new install is three unfinished steps in dependency order', () => {
		const steps = firstRunSteps(facts({ hasFilesystem: false }));

		expect(steps.map((step) => step.id)).toEqual(['filesystem', 'share', 'backup']);
		// With no filesystem the checklist probe is skipped on purpose: the other
		// two steps cannot be verified and must not pretend otherwise. They still
		// render as "not done" guidance.
		expect(steps.map((step) => step.known)).toEqual([true, false, false]);
		expect(steps.every((step) => !step.done)).toBe(true);
	});

	test('each step links to the page that performs it', () => {
		const hrefs = Object.fromEntries(firstRunSteps(facts()).map((step) => [step.id, step.href]));

		expect(hrefs.filesystem).toBe('/filesystems?create');
		expect(hrefs.share).toBe('/sharing#smb');
		expect(hrefs.backup).toBe('/backups');
	});

	test('a true fact marks the step done, a false fact leaves it undone', () => {
		const steps = firstRunSteps(facts({ hasFilesystem: true, hasShare: true, hasBackupSchedule: false }));

		expect(steps.find((step) => step.id === 'filesystem')?.done).toBe(true);
		expect(steps.find((step) => step.id === 'share')?.done).toBe(true);
		expect(steps.find((step) => step.id === 'backup')?.done).toBe(false);
	});

	test('an unobserved fact is not done but is flagged unknown', () => {
		// "Not done" and "we do not know yet" must not be conflated: the card
		// shows a row for the first and hides when only the second is left.
		const steps = firstRunSteps(facts({ hasFilesystem: true, hasShare: null }));

		const share = steps.find((step) => step.id === 'share');
		expect(share?.done).toBe(false);
		expect(share?.known).toBe(false);
	});

	test('the four facts are read from their own field, not from each other', () => {
		const steps = firstRunSteps(facts({ hasFilesystem: false, hasShare: true, hasBackupSchedule: false }));

		expect(steps.find((step) => step.id === 'filesystem')?.done).toBe(false);
		expect(steps.find((step) => step.id === 'share')?.done).toBe(true);
	});
});

describe('firstRunDoneCount / firstRunComplete', () => {
	test('counts only positively done steps', () => {
		const steps = firstRunSteps(facts({ hasFilesystem: true, hasShare: true, hasBackupSchedule: null }));

		expect(firstRunDoneCount(steps)).toBe(2);
	});

	test('complete requires every step to be observed and done', () => {
		const allDone = firstRunSteps(facts({ hasFilesystem: true, hasShare: true, hasBackupSchedule: true }));
		expect(firstRunComplete(allDone)).toBe(true);

		// A step nobody could verify is not "complete".
		const unknownBackup = firstRunSteps(facts({ hasFilesystem: true, hasShare: true, hasBackupSchedule: null }));
		expect(firstRunComplete(unknownBackup)).toBe(false);

		const oneMissing = firstRunSteps(facts({ hasFilesystem: true, hasShare: true, hasBackupSchedule: false }));
		expect(firstRunComplete(oneMissing)).toBe(false);
	});

	test('an empty step list is not complete', () => {
		expect(firstRunComplete([])).toBe(false);
	});
});

describe('firstRunActiveStep', () => {
	test('points at the first unfinished step so the card can highlight it', () => {
		expect(firstRunActiveStep(firstRunSteps(facts({ hasFilesystem: false })))?.id).toBe('filesystem');
		expect(firstRunActiveStep(firstRunSteps(facts({ hasFilesystem: true, hasShare: false })))?.id).toBe('share');
		expect(firstRunActiveStep(firstRunSteps(facts({ hasFilesystem: true, hasShare: true })))?.id).toBe('backup');
	});

	test('is null once nothing is left to do', () => {
		expect(
			firstRunActiveStep(firstRunSteps(facts({ hasFilesystem: true, hasShare: true, hasBackupSchedule: true })))
		).toBeNull();
	});
});

describe('checklistVisible', () => {
	const fresh = () => firstRunSteps(facts({ hasFilesystem: false }));

	test('shows while a known step is unfinished', () => {
		expect(checklistVisible(fresh(), false)).toBe(true);
	});

	test('a dismissal wins over unfinished work', () => {
		expect(checklistVisible(fresh(), true)).toBe(false);
	});

	test('hides once every step is done', () => {
		const done = firstRunSteps(facts({ hasFilesystem: true, hasShare: true, hasBackupSchedule: true }));
		expect(checklistVisible(done, false)).toBe(false);
	});

	test('unknown facts alone never keep the card on screen', () => {
		// A failed probe must not nag a configured box forever: only observed
		// "not done" earns the card.
		expect(checklistVisible(firstRunSteps(facts()), false)).toBe(false);
		expect(
			checklistVisible(firstRunSteps(facts({ hasFilesystem: true, hasShare: null, hasBackupSchedule: true })), false)
		).toBe(false);
	});

	test('one known gap is enough to show, even next to unknowns', () => {
		expect(
			checklistVisible(firstRunSteps(facts({ hasFilesystem: true, hasShare: null, hasBackupSchedule: false })), false)
		).toBe(true);
	});
});

describe('hasAnyShare', () => {
	test('any non-empty protocol list means a share exists', () => {
		expect(hasAnyShare([0, 2, 0, 0])).toBe(true);
		expect(hasAnyShare([0, 0, 0, 1])).toBe(true);
	});

	test('all four lists answering empty is the only "none" answer', () => {
		expect(hasAnyShare([0, 0, 0, 0])).toBe(false);
	});

	test('a failed list (null) makes the answer unknown, not "none"', () => {
		// Claiming "no shares yet" because one list call failed would put a bogus
		// setup step in front of an operator who already has shares.
		expect(hasAnyShare([0, null, 0, 0])).toBeNull();
		expect(hasAnyShare([null, null, null, null])).toBeNull();
	});

	test('a partial failure still counts a share that was found', () => {
		expect(hasAnyShare([null, 3, null, null])).toBe(true);
	});

	test('an empty probe is unknown rather than a confident "none"', () => {
		expect(hasAnyShare([])).toBeNull();
	});
});

describe('dismissal persistence', () => {
	function memoryStorage(initial: Record<string, string> = {}) {
		const data = { ...initial };
		return {
			getItem: (key: string) => data[key] ?? null,
			setItem: (key: string, value: string) => {
				data[key] = value;
			},
			value: (key: string) => data[key] ?? null
		};
	}

	test('uses the same nasty: namespace and encoding as the other banners', () => {
		expect(FIRST_RUN_DISMISSED_KEY).toBe('nasty:first_run_checklist_dismissed:v1');
	});

	test('an absent flag reads as not dismissed', () => {
		expect(readFirstRunDismissed(memoryStorage())).toBe(false);
		expect(readFirstRunDismissed(null)).toBe(false);
	});

	test('writing the flag makes the next read dismissed', () => {
		const storage = memoryStorage();

		writeFirstRunDismissed(storage);

		expect(storage.value(FIRST_RUN_DISMISSED_KEY)).toBe('1');
		expect(readFirstRunDismissed(storage)).toBe(true);
	});

	test('only "1" counts as dismissed', () => {
		expect(readFirstRunDismissed(memoryStorage({ [FIRST_RUN_DISMISSED_KEY]: 'true' }))).toBe(false);
	});

	test('a throwing storage degrades to not dismissed instead of breaking the page', () => {
		const throwing = {
			getItem: () => {
				throw new Error('private mode');
			},
			setItem: () => {
				throw new Error('private mode');
			}
		};

		expect(readFirstRunDismissed(throwing)).toBe(false);
		expect(() => writeFirstRunDismissed(throwing)).not.toThrow();
	});
});
