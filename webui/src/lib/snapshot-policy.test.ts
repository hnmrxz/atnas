import { describe, expect, it } from 'vitest';
import { catalogs } from './i18n/catalogs';
import {
	MAX_DELETIONS_PER_RUN,
	MAX_KEEP_LAST,
	MAX_PERIODS,
	applyBody,
	applyConfirmMessage,
	applyNeedsAttention,
	applySummary,
	confirmationExpected,
	deferredCount,
	deletionsInOneRun,
	draftBody,
	draftError,
	draftFromPolicy,
	draftMatchesPolicy,
	emptyDraft,
	entryReasons,
	entryWhen,
	keyBody,
	lastApplyText,
	planCounts,
	policyKey,
	reasonLabelKey,
	ruleSummary,
	sortedPolicies,
	type ApplyReport,
	type PlanEntry,
	type PolicyDraft,
	type RetentionPlan,
	type SnapshotPolicy,
	type Translator
} from './snapshot-policy';

// The retention view model, without a component.
//
// What this can prove: draft validation and the request bodies mirror what the
// engine accepts, the plan formatting is exact, and — most importantly — the
// destructive confirmation names the number this run will really delete.
//
// What it cannot prove and a browser with a real appliance is still needed for:
// that the dialogs open, that the preview list scrolls, and that the engine's own
// plan for a real subvolume matches the numbers the page shows.

// ── translators built from the real catalogs ───────────────────────
//
// Substitution mirrors `i18n.t` exactly (`{name}` → value, unknown placeholders
// left alone), so asserting a rendered sentence here asserts the shipped copy.

function translator(locale: 'en' | 'zh-CN'): Translator {
	return (key, params) => {
		const dict = catalogs[locale];
		const raw = dict[key] ?? catalogs.en[key] ?? key;
		if (!params) return raw;
		return raw.replace(/\{(\w+)\}/g, (whole, name: string) =>
			name in params ? String(params[name]) : whole
		);
	};
}

const t = translator('en');
const zh = translator('zh-CN');

/** 2026-01-01T00:00:00Z, the epoch the fixtures use. */
const JAN_1 = 1_767_225_600;

// ── fixtures ───────────────────────────────────────────────────────

function policy(overrides: Partial<SnapshotPolicy> = {}): SnapshotPolicy {
	return {
		filesystem: 'tank',
		subvolume: 'data',
		keep_last: 7,
		keep_daily: 7,
		keep_weekly: 4,
		keep_monthly: 6,
		enabled: true,
		created_at: 1_000,
		updated_at: 2_000,
		last_apply: null,
		last_apply_detail: null,
		...overrides
	};
}

function entry(name: string, created_at: number, reasons: string[]): PlanEntry {
	return { name, created_at, timestamp_source: 'inventory', reasons };
}

/** A plan with `kept` kept snapshots and `missing` deletion candidates. */
function makePlan(kept: number, missing: number, unmanaged: string[] = []): RetentionPlan {
	return {
		filesystem: 'tank',
		subvolume: 'data',
		enabled: true,
		keep_last: 7,
		keep_daily: 7,
		keep_weekly: 4,
		keep_monthly: 6,
		total_snapshots: kept + missing + unmanaged.length,
		considered: kept + missing,
		kept: Array.from({ length: kept }, (_, index) =>
			entry(`kept-${index}`, JAN_1 + 86_400 - index * 86_400, ['newest'])
		),
		delete: Array.from({ length: missing }, (_, index) =>
			entry(`old-${index}`, JAN_1 + index * 86_400, ['outside_retention'])
		),
		unmanaged,
		protected_newest: kept > 0 ? 'kept-0' : null
	};
}

const fmt = (epochMs: number) => new Date(epochMs).toISOString();

// ── drafts ─────────────────────────────────────────────────────────

describe('policy drafts', () => {
	it('starts from the documented default shape', () => {
		const draft = emptyDraft('tank', 'data');
		expect(draft).toEqual({
			filesystem: 'tank',
			subvolume: 'data',
			keepLast: 7,
			keepDaily: 7,
			keepWeekly: 4,
			keepMonthly: 6,
			enabled: true
		});
	});

	it('round-trips a stored policy, treating absent buckets as zero', () => {
		const draft = draftFromPolicy(
			policy({ keep_last: 3, keep_daily: null, keep_weekly: undefined, keep_monthly: 2 })
		);
		expect(draft.keepLast).toBe(3);
		expect(draft.keepDaily).toBe(0);
		expect(draft.keepWeekly).toBe(0);
		expect(draft.keepMonthly).toBe(2);
		// The untouched policy is "not dirty"; anything else is.
		expect(
			draftMatchesPolicy(
				draft,
				policy({ keep_last: 3, keep_daily: null, keep_weekly: null, keep_monthly: 2 })
			)
		).toBe(true);
		expect(draftMatchesPolicy(draft, policy({ keep_last: 3 }))).toBe(false);
	});

	it('accepts only a rule the engine would accept', () => {
		const draft = emptyDraft('tank', 'data');
		expect(draftError(draft)).toBeNull();

		expect(draftError({ ...draft, filesystem: '  ' })).toBe(
			'snapshots.policy.error.filesystem'
		);
		expect(draftError({ ...draft, subvolume: '' })).toBe('snapshots.policy.error.subvolume');
		// The engine refuses a rule that keeps nothing but the protected newest
		// snapshot; so does the dialog.
		expect(
			draftError({ ...draft, keepLast: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 })
		).toBe('snapshots.policy.error.nothingKept');
		expect(
			draftError({ ...draft, keepLast: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 1 })
		).toBeNull();
		expect(
			draftError({ ...draft, keepLast: 1, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 })
		).toBeNull();

		// Non-integers, negatives and the engine's upper bounds.
		for (const bad of [-1, 1.5, Number.NaN, MAX_KEEP_LAST + 1]) {
			expect(draftError({ ...draft, keepLast: bad }), String(bad)).toBe(
				'snapshots.policy.error.count'
			);
		}
		expect(draftError({ ...draft, keepLast: MAX_KEEP_LAST })).toBeNull();
		for (const bad of [-1, 0.5, MAX_PERIODS + 1]) {
			expect(draftError({ ...draft, keepDaily: bad }), String(bad)).toBe(
				'snapshots.policy.error.count'
			);
		}
	});

	it('sends a zero bucket as null, the way the engine stores "disabled"', () => {
		const draft: PolicyDraft = {
			...emptyDraft('  tank  ', ' data '),
			keepLast: 3,
			keepDaily: 0,
			keepWeekly: 4,
			keepMonthly: 0
		};
		expect(draftBody(draft)).toEqual({
			filesystem: 'tank',
			subvolume: 'data',
			keep_last: 3,
			keep_daily: null,
			keep_weekly: 4,
			keep_monthly: null,
			enabled: true
		});
	});

	it('detects an unsaved edit field by field', () => {
		const stored = policy();
		const draft = draftFromPolicy(stored);
		expect(draftMatchesPolicy(draft, stored)).toBe(true);
		const patches: Partial<PolicyDraft>[] = [
			{ keepLast: 8 },
			{ keepDaily: 8 },
			{ keepWeekly: 8 },
			{ keepMonthly: 8 },
			{ enabled: false },
			{ filesystem: 'other' },
			{ subvolume: 'other' }
		];
		for (const patch of patches) {
			expect(draftMatchesPolicy({ ...draft, ...patch }, stored), JSON.stringify(patch)).toBe(
				false
			);
		}
	});
});

// ── plan formatting ────────────────────────────────────────────────

describe('plan formatting', () => {
	it('counts kept, deleted and unmanaged snapshots', () => {
		expect(planCounts(makePlan(12, 88, ['manual-before-upgrade']))).toEqual({
			total: 101,
			kept: 12,
			delete: 88,
			unmanaged: 1
		});
	});

	it('caps what one run deletes and reports the remainder as deferred', () => {
		// 88 candidates, 64 per run: the dialog must not promise 88.
		expect(deletionsInOneRun(makePlan(12, 88))).toBe(MAX_DELETIONS_PER_RUN);
		expect(deferredCount(makePlan(12, 88))).toBe(88 - MAX_DELETIONS_PER_RUN);
		// Under the cap nothing is deferred, and the numbers are the plan's own.
		expect(deletionsInOneRun(makePlan(7, 5))).toBe(5);
		expect(deferredCount(makePlan(7, 5))).toBe(0);
		expect(deletionsInOneRun(makePlan(3, 0))).toBe(0);
	});

	it('maps each retention reason to a translated label', () => {
		expect(reasonLabelKey('newest')).toBe('snapshots.policy.reason.newest');
		expect(reasonLabelKey('keep_daily')).toBe('snapshots.policy.reason.keep_daily');
		expect(reasonLabelKey('outside_retention')).toBe(
			'snapshots.policy.reason.outside_retention'
		);
		// A reason a newer engine invents must not render as a raw token.
		expect(reasonLabelKey('keep_hourly')).toBe('snapshots.policy.reason.other');
		expect(t(reasonLabelKey('keep_monthly'))).toBe('monthly');
		expect(zh(reasonLabelKey('keep_monthly'))).toBe('按月');
	});

	it('gives the write-once lock its own reason label', () => {
		// `locked` comes from `snapshot_lock::REASON_LOCKED` in the engine: a plan
		// keeps the snapshot because deletion is refused, not because a bucket
		// kept it. Rendering it as the generic "kept" would hide exactly the
		// explanation the preview exists to give.
		expect(reasonLabelKey('locked')).toBe('snapshots.policy.reason.locked');
		expect(t(reasonLabelKey('locked'))).toBe('locked');
		expect(zh(reasonLabelKey('locked'))).toBe('已锁定');
	});

	it('joins the reasons a snapshot survived', () => {
		expect(entryReasons({ reasons: ['newest', 'keep_last'] }, t)).toBe('newest · last N');
		expect(entryReasons({ reasons: ['outside_retention'] }, t)).toBe('outside the window');
		expect(entryReasons({ reasons: ['mystery'] }, t)).toBe('kept');
	});

	it('renders a date only when the engine had one', () => {
		const created = entry('a', JAN_1, ['newest']);
		expect(entryWhen(created, fmt)).toBe('2026-01-01T00:00:00.000Z');
		// `0` is "no timestamp", not 1970.
		expect(entryWhen({ created_at: 0 }, fmt)).toBe('');
	});

	it('summarises the rule, with an explicit "off" for disabled buckets', () => {
		expect(ruleSummary(policy(), t)).toBe('7 last · 7 daily · 4 weekly · 6 monthly');
		expect(
			ruleSummary(
				policy({ keep_last: 1, keep_daily: null, keep_weekly: 0, keep_monthly: null }),
				t
			)
		).toBe('1 last · off daily · off weekly · off monthly');
		expect(ruleSummary(policy({ keep_daily: null }), zh)).toContain('关闭');
	});

	it('sorts policies by filesystem then subvolume', () => {
		const list = [
			policy({ filesystem: 'tank', subvolume: 'photos' }),
			policy({ filesystem: 'archive', subvolume: 'data' }),
			policy({ filesystem: 'tank', subvolume: 'data' })
		];
		expect(sortedPolicies(list).map(policyKey)).toEqual([
			'archive/data',
			'tank/data',
			'tank/photos'
		]);
		// Input order never leaks into the rendered order.
		expect(sortedPolicies([...list].reverse()).map(policyKey)).toEqual([
			'archive/data',
			'tank/data',
			'tank/photos'
		]);
	});
});

// ── the destructive confirmation ──────────────────────────────────

describe('the apply confirmation', () => {
	it('names the count this run will delete, and what survives', () => {
		expect(applyConfirmMessage(makePlan(7, 5), t)).toBe(
			'This permanently deletes 5 snapshots and keeps 7. It cannot be undone.'
		);
		expect(applyConfirmMessage(makePlan(7, 5), zh)).toContain('永久删除');
	});

	it('never claims more deletions than one run performs', () => {
		const big = makePlan(12, 88);
		const message = applyConfirmMessage(big, t);
		// The plan wants 88, the engine deletes 64 per run.
		expect(message).toContain('deletes 64 snapshots');
		expect(message).not.toContain('deletes 88');
		expect(message).toContain('24 more stay until the next run');
		expect(message).toContain('at most 64');
		// The Chinese sentence carries the same numbers.
		const chinese = applyConfirmMessage(big, zh);
		expect(chinese).toContain('64');
		expect(chinese).toContain('24');
	});

	it('asks the operator to type the subvolume name', () => {
		expect(confirmationExpected(policy())).toBe('data');
	});

	it('writes dry_run: false explicitly, and only in the apply body', () => {
		// The engine treats an absent dry_run as a dry run; the UI must ask.
		expect(applyBody(policy())).toEqual({
			filesystem: 'tank',
			subvolume: 'data',
			dry_run: false
		});
		// Preview and delete name the policy and nothing else.
		expect(keyBody(policy())).toEqual({ filesystem: 'tank', subvolume: 'data' });
		expect('dry_run' in keyBody(policy())).toBe(false);
	});
});

// ── apply results and stamps ──────────────────────────────────────

describe('apply results', () => {
	const report = (overrides: Partial<ApplyReport> = {}): ApplyReport => ({
		dry_run: false,
		plan: makePlan(7, 5),
		deleted: [entry('old-0', JAN_1, ['outside_retention'])],
		failed: [],
		deferred: 0,
		...overrides
	});

	it('summarises what happened, including failures', () => {
		expect(applySummary(report({ deferred: 3 }), t)).toBe('Deleted 1, failed 0, deferred 3.');
		expect(
			applySummary(report({ failed: [{ name: 'old-1', error: 'busy' }], deleted: [] }), t)
		).toBe('Deleted 0, failed 1, deferred 0.');
		expect(applySummary(report(), zh)).toContain('已删除 1 个');
	});

	it('flags a run that needs the operator to look at it', () => {
		expect(applyNeedsAttention(report())).toBe(false);
		expect(applyNeedsAttention(report({ failed: [{ name: 'x', error: 'y' }] }))).toBe(true);
	});

	it('renders the last-apply stamp, or says it never ran', () => {
		expect(lastApplyText({ last_apply: null }, t, fmt)).toBe('Never applied');
		expect(lastApplyText({ last_apply: JAN_1 }, t, fmt)).toBe(
			'Last applied 2026-01-01T00:00:00.000Z'
		);
		expect(lastApplyText({ last_apply: null }, zh, fmt)).toBe('尚未应用');
	});
});
