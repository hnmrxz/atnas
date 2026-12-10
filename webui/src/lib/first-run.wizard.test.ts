import { describe, expect, test } from 'vitest';
import {
	SETUP_STEP_IDS,
	emptySetupFacts,
	isSetupStepId,
	readSetupPersistence,
	setupAppears,
	setupDoneCount,
	setupNextIndex,
	setupPreviousIndex,
	setupResumeIndex,
	setupSkipStep,
	setupSkippedSteps,
	setupSteps,
	type SetupFacts,
	type SetupPersistence,
	type SetupSignals
} from './first-run';

// The setup wizard's pure model. These tests pin the ordered steps, what
// "already done" means per step, the resume rule, the skip rule, and the
// auto-open rule — including the requirement that a fully configured box is
// never interrupted and a user who already has storage is not asked to make
// one again.

/** A realistic fresh box: admin, hostname, one address, SSH on, no storage. */
function facts(overrides: Partial<SetupFacts> = {}): SetupFacts {
	return {
		...emptySetupFacts(),
		hostname: 'atnas',
		role: 'admin',
		networkAddresses: ['eth0: 192.168.1.10/24'],
		ssh: { enabled: true, running: true },
		tls: { acmeEnabled: false, domain: null },
		remote: { enabled: false, connected: false, address: null },
		hasFilesystem: false,
		hasShare: false,
		hasBackupSchedule: false,
		...overrides
	};
}

function persistence(overrides: Partial<SetupPersistence> = {}): SetupPersistence {
	return {
		supported: true,
		completed: false,
		skipped: false,
		step: null,
		skippedSteps: [],
		...overrides
	};
}

function signals(overrides: Partial<SetupSignals> = {}): SetupSignals {
	return {
		role: 'admin',
		hasFilesystem: false,
		hasShare: false,
		hasBackupSchedule: false,
		...overrides
	};
}

describe('setupSteps: ordered steps and completion predicates', () => {
	test('the wizard is six steps in a fixed order, finish last', () => {
		const steps = setupSteps(facts());

		expect(steps.map((step) => step.id)).toEqual([
			'welcome',
			'admin',
			'network',
			'storage',
			'access',
			'finish'
		]);
		expect(steps.map((step) => step.id)).toEqual([...SETUP_STEP_IDS]);
	});

	test('fresh box: confirmations are done from observed state, storage is the real gap', () => {
		const steps = setupSteps(facts());
		const byId = Object.fromEntries(steps.map((step) => [step.id, step]));

		// Hostname, admin session, addresses and SSH were all read from the box.
		expect(byId.welcome.done).toBe(true);
		expect(byId.admin.done).toBe(true);
		expect(byId.network.done).toBe(true);
		expect(byId.access.done).toBe(true);
		// Nothing can be stored yet, and the step says it is known-not-done.
		expect(byId.storage.done).toBe(false);
		expect(byId.storage.known).toBe(true);
		// Finish is an action, never a satisfied predicate.
		expect(byId.finish.done).toBe(false);
		expect(byId.finish.skippable).toBe(false);
	});

	test('every step except finish is skippable; finish never is', () => {
		const steps = setupSteps(facts());
		for (const step of steps) {
			expect(step.skippable, step.id).toBe(step.id !== 'finish');
		}
	});

	test('half configured: an existing filesystem marks storage done and leaves it actionable-free', () => {
		const steps = setupSteps(facts({ hasFilesystem: true }));
		const storage = steps.find((step) => step.id === 'storage');

		expect(storage?.done).toBe(true);
		expect(storage?.known).toBe(true);
		// The user already has storage: the step cannot require creating one.
		expect(storage?.skippable).toBe(true);
	});

	test('fully configured: every step but finish reports done, without visiting any', () => {
		const steps = setupSteps(
			facts({
				hasFilesystem: true,
				hasShare: true,
				hasBackupSchedule: true,
				ssh: { enabled: true, running: true }
			})
		);

		expect(steps.filter((step) => step.id !== 'finish').every((step) => step.done)).toBe(true);
		expect(setupDoneCount(steps)).toBe(steps.length - 1);
	});

	test('facts observed as unknown are not claimed as done', () => {
		const steps = setupSteps(
			facts({ hasFilesystem: null, hostname: null, networkAddresses: null, ssh: null, tls: null, remote: null, role: null })
		);
		const byId = Object.fromEntries(steps.map((step) => [step.id, step]));

		expect(byId.storage.known).toBe(false);
		expect(byId.storage.done).toBe(false);
		expect(byId.welcome.known).toBe(false);
		expect(byId.admin.known).toBe(false);
		expect(byId.network.known).toBe(false);
		expect(byId.access.known).toBe(false);
	});

	test('a scoped or default-password admin session is not "usable"', () => {
		expect(setupSteps(facts({ scoped: true })).find((step) => step.id === 'admin')?.done).toBe(false);
		expect(
			setupSteps(facts({ mustChangePassword: true })).find((step) => step.id === 'admin')?.done
		).toBe(false);
		expect(setupSteps(facts({ role: 'operator' })).find((step) => step.id === 'admin')?.done).toBe(
			false
		);
	});

	test('each step links to the page that owns its action', () => {
		const hrefs = Object.fromEntries(setupSteps(facts()).map((step) => [step.id, step.href]));

		expect(hrefs.admin).toBe('/users');
		expect(hrefs.network).toBe('/settings');
		expect(hrefs.storage).toBe('/filesystems');
		expect(hrefs.access).toBe('/services');
		expect(hrefs.finish).toBeNull();
	});
});

describe('wizard appearance: reuse the dashboard checklist definition', () => {
	test('a fresh box opens the wizard for an admin', () => {
		expect(setupAppears(persistence(), signals())).toBe(true);
	});

	test('a fully configured box never opens the wizard, flag or no flag', () => {
		const configured = signals({
			hasFilesystem: true,
			hasShare: true,
			hasBackupSchedule: true
		});

		expect(setupAppears(persistence(), configured)).toBe(false);
		// Even with a persisted "not completed" state, completed facts win.
		expect(setupAppears(persistence({ step: 'storage' }), configured)).toBe(false);
	});

	test('a half configured box opens it while any checklist step is observed undone', () => {
		expect(
			setupAppears(
				persistence(),
				signals({ hasFilesystem: true, hasShare: false, hasBackupSchedule: false })
			)
		).toBe(true);
		expect(
			setupAppears(
				persistence(),
				signals({ hasFilesystem: true, hasShare: true, hasBackupSchedule: false })
			)
		).toBe(true);
	});

	test('completion and an explicit skip both stop the wizard', () => {
		expect(setupAppears(persistence({ completed: true }), signals())).toBe(false);
		expect(setupAppears(persistence({ skipped: true }), signals())).toBe(false);
	});

	test('an engine without the settings key never auto-opens it', () => {
		expect(setupAppears(null, signals())).toBe(false);
		expect(setupAppears(persistence({ supported: false }), signals())).toBe(false);
	});

	test('non-admins are never redirected', () => {
		expect(setupAppears(persistence(), signals({ role: 'operator' }))).toBe(false);
		expect(setupAppears(persistence(), signals({ role: 'readonly' }))).toBe(false);
		expect(setupAppears(persistence(), signals({ role: null }))).toBe(false);
	});

	test('unknown facts alone never interrupt a page load', () => {
		// A failed probe must not pull the operator out of whatever they opened;
		// only a fact observed as NOT done earns the redirect.
		expect(
			setupAppears(
				persistence(),
				signals({ hasFilesystem: null, hasShare: null, hasBackupSchedule: null })
			)
		).toBe(false);
		expect(
			setupAppears(
				persistence(),
				signals({ hasFilesystem: true, hasShare: null, hasBackupSchedule: null })
			)
		).toBe(false);
	});

	test('one observed gap next to unknown facts still opens it', () => {
		expect(
			setupAppears(
				persistence(),
				signals({ hasFilesystem: true, hasShare: null, hasBackupSchedule: false })
			)
		).toBe(true);
	});
});

describe('setupResumeIndex: leave and resume at the same step', () => {
	const steps = setupSteps(facts());

	test('resumes at the persisted step while the wizard is unfinished', () => {
		expect(setupResumeIndex(persistence({ step: 'storage' }), steps)).toBe(3);
		expect(setupResumeIndex(persistence({ step: 'finish' }), steps)).toBe(5);
	});

	test('an absent or invalid step starts at the beginning', () => {
		expect(setupResumeIndex(persistence(), steps)).toBe(0);
		expect(setupResumeIndex(persistence({ step: null }), steps)).toBe(0);
		expect(setupResumeIndex(null, steps)).toBe(0);
		// readSetupPersistence normalizes garbage to null, but be defensive.
		expect(setupResumeIndex(persistence({ step: 'nope' as never }), steps)).toBe(0);
	});

	test('completed and skipped wizards start over ("Run setup again")', () => {
		expect(setupResumeIndex(persistence({ completed: true, step: 'storage' }), steps)).toBe(0);
		expect(setupResumeIndex(persistence({ skipped: true, step: 'storage' }), steps)).toBe(0);
	});
});

describe('skip rule', () => {
	test('skipping records the step once, in order', () => {
		let skipped = setupSkipStep([], 'access');
		skipped = setupSkipStep(skipped, 'network');
		skipped = setupSkipStep(skipped, 'access');

		expect(skipped).toEqual(['access', 'network']);
	});

	test('the summary lists only real, existing steps', () => {
		const steps = setupSteps(facts());
		const skipped = setupSkippedSteps(steps, ['storage', 'access', 'not-a-step' as never]);

		expect(skipped.map((step) => step.id)).toEqual(['storage', 'access']);
	});

	test('skipping is a summary record, not a completion flag', () => {
		// A skipped step is still not "done" — the Finish summary must be able
		// to say both "you skipped this" and "this is not configured".
		const steps = setupSteps(facts());
		const storage = setupSkippedSteps(steps, ['storage'])[0];

		expect(storage.done).toBe(false);
	});
});

describe('readSetupPersistence', () => {
	test('an engine that does not expose the key reports unsupported', () => {
		expect(readSetupPersistence({ timezone: 'UTC' })).toBeNull();
		expect(readSetupPersistence(null)).toBeNull();
	});

	test('a null value is a supported, never-completed wizard', () => {
		expect(readSetupPersistence({ setup_wizard: null })).toEqual({
			supported: true,
			completed: false,
			skipped: false,
			step: null,
			skippedSteps: []
		});
	});

	test('a persisted state round-trips, including skipped steps', () => {
		expect(
			readSetupPersistence({
				setup_wizard: {
					completed: false,
					skipped: false,
					step: 'storage',
					skipped_steps: ['access', 'network']
				}
			})
		).toEqual({
			supported: true,
			completed: false,
			skipped: false,
			step: 'storage',
			skippedSteps: ['access', 'network']
		});
	});

	test('unknown skipped step ids are dropped, not trusted', () => {
		const parsed = readSetupPersistence({
			setup_wizard: { completed: false, skipped: false, step: null, skipped_steps: ['access', 'bogus', 7] }
		});

		expect(parsed?.skippedSteps).toEqual(['access']);
	});

	test('only known step ids are resumed at', () => {
		expect(
			readSetupPersistence({ setup_wizard: { completed: false, skipped: false, step: 'bogus' } })
				?.step
		).toBeNull();
	});

	test('non-boolean fields never become "completed"', () => {
		const parsed = readSetupPersistence({
			setup_wizard: { completed: 'yes', skipped: 1, step: 'admin' }
		});

		expect(parsed?.completed).toBe(false);
		expect(parsed?.skipped).toBe(false);
		expect(parsed?.step).toBe('admin');
	});

	test('isSetupStepId accepts exactly the ordered ids', () => {
		for (const id of SETUP_STEP_IDS) expect(isSetupStepId(id)).toBe(true);
		expect(isSetupStepId('dashboard')).toBe(false);
		expect(isSetupStepId(null)).toBe(false);
	});
});

describe('Back/Next index rules', () => {
	test('next advances and clamps at the last step', () => {
		expect(setupNextIndex(0, 6)).toBe(1);
		expect(setupNextIndex(4, 6)).toBe(5);
		expect(setupNextIndex(5, 6)).toBe(5);
	});

	test('back never goes below the first step', () => {
		expect(setupPreviousIndex(0)).toBe(0);
		expect(setupPreviousIndex(3)).toBe(2);
	});
});
