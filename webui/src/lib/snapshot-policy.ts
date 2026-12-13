/**
 * Snapshot retention policy view model — the parts of the `/snapshots` retention
 * section that are ordinary logic rather than DOM.
 *
 * Kept out of the page for the same reason `snapshot-files.ts` and `scheduler.ts`
 * are: this environment cannot mount a Svelte component, but it can prove the
 * draft validation, the plan formatting and the wording of the destructive
 * confirmation, which is where the bugs would be. The page is then markup and RPC
 * plumbing only.
 *
 * The engine owns the real model (`engine/atnas-engine/src/router/snapshot_policy.rs`):
 * `keep_last` snapshots are kept unconditionally, and `keep_daily` /
 * `keep_weekly` / `keep_monthly` additionally keep the newest snapshot of each of
 * that many most recent periods *that contain snapshots*. The kept set is the
 * union; the newest snapshot is always kept; a snapshot whose name does not parse
 * as a timestamp is never deleted. This module mirrors only the validation the
 * dialog needs for instant feedback — the engine re-validates everything, so a
 * mismatch can only make the UI stricter or later, never unsafe.
 *
 * No user-facing English lives here: every label is a catalog key, and the
 * formatters take the translator in, so a test asserts keys instead of copy.
 */

/** `snapshot_policy.list` / `.get`, exactly as the engine serializes it. */
export interface SnapshotPolicy {
	filesystem: string;
	subvolume: string;
	/** Newest N kept unconditionally. */
	keep_last: number;
	/** Newest snapshot per day, for the last N days that have snapshots. */
	keep_daily?: number | null;
	keep_weekly?: number | null;
	keep_monthly?: number | null;
	/** A paused policy previews but refuses to apply. */
	enabled: boolean;
	created_at: number;
	updated_at: number;
	/** Unix seconds of the last non-dry-run apply. */
	last_apply?: number | null;
	/** One-line outcome of that apply (engine text). */
	last_apply_detail?: string | null;
}

/** Where a plan entry's timestamp came from. */
export type TimestampSource = 'inventory' | 'name';

/** One snapshot in a plan: kept (with reasons) or a deletion candidate. */
export interface PlanEntry {
	name: string;
	/** Unix seconds of the instant the policy judged it by. */
	created_at: number;
	timestamp_source: TimestampSource;
	/** `newest` / `keep_last` / `keep_daily` / `keep_weekly` / `keep_monthly` /
	 *  `outside_retention`. */
	reasons: string[];
}

/** What `snapshot_policy.preview` returns: the plan, and nothing deleted. */
export interface RetentionPlan {
	filesystem: string;
	subvolume: string;
	/** The policy is paused: the plan is what an apply *would* do. */
	enabled: boolean;
	keep_last: number;
	keep_daily: number | null;
	keep_weekly: number | null;
	keep_monthly: number | null;
	total_snapshots: number;
	considered: number;
	/** Newest first. */
	kept: PlanEntry[];
	/** Oldest first — the order `apply` deletes in. */
	delete: PlanEntry[];
	/** Snapshots with no readable timestamp. Never deleted. */
	unmanaged: string[];
	/** The newest snapshot: always kept, whatever the rule says. */
	protected_newest: string | null;
}

export interface DeletionFailure {
	name: string;
	error: string;
}

/** What `snapshot_policy.apply` returns. */
export interface ApplyReport {
	/** `true` when nothing was deleted because the caller did not ask for it. */
	dry_run: boolean;
	plan: RetentionPlan;
	deleted: PlanEntry[];
	failed: DeletionFailure[];
	/** Candidates left for the next run because the per-run cap was reached. */
	deferred: number;
}

/** The editable fields of the policy editor. Numbers, because they come from
 *  number inputs; `draftError` is what guarantees they are usable. */
export interface PolicyDraft {
	filesystem: string;
	subvolume: string;
	keepLast: number;
	keepDaily: number;
	keepWeekly: number;
	keepMonthly: number;
	enabled: boolean;
}

export type Translator = (key: string, params?: Record<string, string | number>) => string;

// ── Mirrored engine bounds (docs, not authority) ────────────────────

/** `MAX_KEEP_LAST` in the engine. */
export const MAX_KEEP_LAST = 1000;
/** `MAX_PERIODS` in the engine. */
export const MAX_PERIODS = 1000;
/** `MAX_DELETIONS_PER_RUN` in the engine. */
export const MAX_DELETIONS_PER_RUN = 64;

/** The documented default: a week of dailies, a month of weeklies, half a year
 *  of monthlies — the shape the feature exists for. */
export function emptyDraft(filesystem = '', subvolume = ''): PolicyDraft {
	return {
		filesystem,
		subvolume,
		keepLast: 7,
		keepDaily: 7,
		keepWeekly: 4,
		keepMonthly: 6,
		enabled: true
	};
}

export function draftFromPolicy(policy: SnapshotPolicy): PolicyDraft {
	return {
		filesystem: policy.filesystem,
		subvolume: policy.subvolume,
		keepLast: policy.keep_last,
		keepDaily: policy.keep_daily ?? 0,
		keepWeekly: policy.keep_weekly ?? 0,
		keepMonthly: policy.keep_monthly ?? 0,
		enabled: policy.enabled
	};
}

/** `filesystem/subvolume` — stable identity for `{#each}` keys and lookups. */
export function policyKey(policy: Pick<SnapshotPolicy, 'filesystem' | 'subvolume'>): string {
	return `${policy.filesystem}/${policy.subvolume}`;
}

/** Filesystem, then subvolume: the order an operator scans for a policy. */
export function sortedPolicies(policies: readonly SnapshotPolicy[]): SnapshotPolicy[] {
	return [...policies].sort((left, right) => {
		const byFilesystem = left.filesystem.localeCompare(right.filesystem);
		return byFilesystem !== 0 ? byFilesystem : left.subvolume.localeCompare(right.subvolume);
	});
}

// ── Draft validation (mirrors the engine) ──────────────────────────

function isCount(value: number, max: number): boolean {
	return Number.isInteger(value) && value >= 0 && value <= max;
}

/** First validation problem in a draft, as a catalog key, or `null` when it can
 *  be submitted. Mirrors `prepare_policy` in the engine, including the refusal
 *  of a rule that would keep nothing but the protected newest snapshot. */
export function draftError(draft: PolicyDraft): string | null {
	if (!draft.filesystem.trim()) return 'snapshots.policy.error.filesystem';
	if (!draft.subvolume.trim()) return 'snapshots.policy.error.subvolume';
	if (
		!isCount(draft.keepLast, MAX_KEEP_LAST) ||
		!isCount(draft.keepDaily, MAX_PERIODS) ||
		!isCount(draft.keepWeekly, MAX_PERIODS) ||
		!isCount(draft.keepMonthly, MAX_PERIODS)
	) {
		return 'snapshots.policy.error.count';
	}
	if (draft.keepLast === 0 && draft.keepDaily === 0 && draft.keepWeekly === 0 && draft.keepMonthly === 0) {
		return 'snapshots.policy.error.nothingKept';
	}
	return null;
}

/** A zero bucket is "disabled" on the wire — the engine normalises the same way,
 *  so the stored policy and the draft stay comparable. */
function bucketBody(value: number): number | null {
	return Number.isInteger(value) && value > 0 ? value : null;
}

/** Request body for `snapshot_policy.set`. */
export function draftBody(draft: PolicyDraft): Record<string, unknown> {
	return {
		filesystem: draft.filesystem.trim(),
		subvolume: draft.subvolume.trim(),
		keep_last: draft.keepLast,
		keep_daily: bucketBody(draft.keepDaily),
		keep_weekly: bucketBody(draft.keepWeekly),
		keep_monthly: bucketBody(draft.keepMonthly),
		enabled: draft.enabled
	};
}

/** Has the draft diverged from the stored policy?
 *
 *  Preview and apply run against the *saved* policy — never against an unsaved
 *  draft — so the plan an operator is shown is exactly the plan a run will use.
 *  The page disables Preview/Apply while this is true instead of quietly
 *  previewing stale numbers. */
export function draftMatchesPolicy(draft: PolicyDraft, policy: SnapshotPolicy): boolean {
	return (
		draft.filesystem.trim() === policy.filesystem &&
		draft.subvolume.trim() === policy.subvolume &&
		draft.keepLast === policy.keep_last &&
		draft.keepDaily === (policy.keep_daily ?? 0) &&
		draft.keepWeekly === (policy.keep_weekly ?? 0) &&
		draft.keepMonthly === (policy.keep_monthly ?? 0) &&
		draft.enabled === policy.enabled
	);
}

// ── Plan display ───────────────────────────────────────────────────

export interface PlanCounts {
	total: number;
	kept: number;
	delete: number;
	unmanaged: number;
}

export function planCounts(plan: RetentionPlan): PlanCounts {
	return {
		total: plan.total_snapshots,
		kept: plan.kept.length,
		delete: plan.delete.length,
		unmanaged: plan.unmanaged.length
	};
}

/** How many snapshots one `apply` will actually delete: the plan, capped by the
 *  engine's per-run limit. The confirmation dialog names this number, so it never
 *  over-promises. */
export function deletionsInOneRun(plan: RetentionPlan): number {
	return Math.min(plan.delete.length, MAX_DELETIONS_PER_RUN);
}

/** How many candidates a capped run leaves for later. */
export function deferredCount(plan: RetentionPlan): number {
	return Math.max(0, plan.delete.length - MAX_DELETIONS_PER_RUN);
}

const KNOWN_REASONS = [
	'newest',
	'keep_last',
	'keep_daily',
	'keep_weekly',
	'keep_monthly',
	'outside_retention',
	// A write-once lock (`snapshot.lock.*`): the plan keeps the snapshot because
	// deleting it is refused, not because a bucket kept it. Without this entry it
	// would render as the generic "kept", which hides the reason a preview does
	// not list the snapshot among its deletions.
	'locked'
] as const;

/** Catalog key for a retention reason. An unknown reason (a newer engine) maps to
 *  a generic label instead of rendering the raw token. */
export function reasonLabelKey(reason: string): string {
	return (KNOWN_REASONS as readonly string[]).includes(reason)
		? `snapshots.policy.reason.${reason}`
		: 'snapshots.policy.reason.other';
}

/** The reasons a snapshot survived, translated and joined. */
export function entryReasons(entry: Pick<PlanEntry, 'reasons'>, t: Translator): string {
	return entry.reasons.map((reason) => t(reasonLabelKey(reason))).join(' · ');
}

/** The date a plan entry is judged by (Unix seconds → formatter input in ms).
 *  `0` means the engine had no timestamp, which is not 1970. */
export function entryWhen(
	entry: Pick<PlanEntry, 'created_at'>,
	formatDateTime: (epochMs: number) => string
): string {
	return entry.created_at > 0 ? formatDateTime(entry.created_at * 1000) : '';
}

/** One-line rule summary: `7 last · 7 daily · 4 weekly · 6 monthly`. */
export function ruleSummary(policy: SnapshotPolicy, t: Translator): string {
	const bucket = (value: number | null | undefined) =>
		value && value > 0 ? String(value) : t('snapshots.policy.off');
	return t('snapshots.policy.ruleSummary', {
		last: String(policy.keep_last),
		daily: bucket(policy.keep_daily),
		weekly: bucket(policy.keep_weekly),
		monthly: bucket(policy.keep_monthly)
	});
}

// ── The destructive confirmation ───────────────────────────────────

/**
 * The message the confirmation dialog shows before anything is deleted.
 *
 * It names the count that *this run* will delete (not the whole plan when the
 * plan exceeds the per-run cap), how many survive, and — when the plan is bigger
 * than one run — how many stay behind. That is the honest sentence; a message that
 * only said "delete 88 snapshots" while the engine deletes 64 would be wrong.
 */
export function applyConfirmMessage(plan: RetentionPlan, t: Translator): string {
	const count = deletionsInOneRun(plan);
	if (deferredCount(plan) > 0) {
		return t('snapshots.policy.applyConfirmDeferred', {
			count,
			kept: plan.kept.length,
			deferred: deferredCount(plan),
			limit: MAX_DELETIONS_PER_RUN
		});
	}
	return t('snapshots.policy.applyConfirm', { count, kept: plan.kept.length });
}

/** The string an operator must type to arm the destructive apply: the subvolume
 *  the snapshots belong to. */
export function confirmationExpected(policy: Pick<SnapshotPolicy, 'subvolume'>): string {
	return policy.subvolume;
}

/** `snapshot_policy.apply` body. `dry_run: false` is written explicitly and only
 *  here — the engine treats an absent field as a dry run on purpose. */
export function applyBody(policy: Pick<SnapshotPolicy, 'filesystem' | 'subvolume'>): Record<string, unknown> {
	return { filesystem: policy.filesystem, subvolume: policy.subvolume, dry_run: false };
}

/** `snapshot_policy.preview` / `.delete` body. */
export function keyBody(policy: Pick<SnapshotPolicy, 'filesystem' | 'subvolume'>): Record<string, unknown> {
	return { filesystem: policy.filesystem, subvolume: policy.subvolume };
}

/** Toast after an apply: what actually happened, including failures. */
export function applySummary(report: ApplyReport, t: Translator): string {
	return t('snapshots.policy.applySummary', {
		deleted: report.deleted.length,
		failed: report.failed.length,
		deferred: report.deferred
	});
}

/** Does anything need the operator's attention after a run? */
export function applyNeedsAttention(report: ApplyReport): boolean {
	return report.failed.length > 0;
}

/** `Last applied …` / `Never applied` for a policy row. */
export function lastApplyText(
	policy: Pick<SnapshotPolicy, 'last_apply'>,
	t: Translator,
	formatDateTime: (epochMs: number) => string
): string {
	if (!policy.last_apply) return t('snapshots.policy.neverApplied');
	return t('snapshots.policy.lastApply', {
		when: formatDateTime(policy.last_apply * 1000)
	});
}
