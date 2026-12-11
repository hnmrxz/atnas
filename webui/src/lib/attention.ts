/**
 * Needs attention — the dashboard's answer to one question: **is anything wrong
 * right now?**
 *
 * ## Why this module exists
 *
 * Every problem ATNAS can detect already has an owning page that shows it: a
 * failed restore drill lives on `/backups`, a scrub that found errors on
 * `/operations`, a dying disk on `/disks`, a nearly-full pool on
 * `/filesystems`, an expiring certificate on `/tls`, a waiting update on
 * `/update`. Finding out that *anything* is wrong therefore required visiting
 * all of them, which is exactly the work a home screen is supposed to save.
 * fnOS and ZimaOS put "is anything wrong" on the home screen and DSM has an
 * Attention badge for it.
 *
 * This file is the whole decision layer: given one snapshot per source it
 * produces a ranked list of items with a severity, a stable id, a catalog key
 * plus its params, an optional detail and the route that owns the problem.
 * `$lib/components/dashboard/attention-panel.svelte` is only markup, so every
 * rule, threshold and ordering decision below is testable without a DOM.
 *
 * ## How it differs from the two aggregation surfaces that already exist
 *
 * - **First-run checklist** (`lib/first-run.ts`) answers "what have I not set up
 *   yet?". Its facts are booleans about *configuration* (a filesystem exists, a
 *   share exists, a backup schedule exists) and it disappears once the box is
 *   configured. This panel answers "what is wrong *now*" — its rows never stop
 *   being true because the box is old, and they carry a severity because a
 *   failing disk and an available update must not read the same.
 * - **Task centre** (`lib/task-center.ts`) answers "what is running / what just
 *   finished?". Running work is *not* a problem, and finished work is only a
 *   problem once something judges the result. This panel judges results:
 *   a scrub that *finished* with errors is an item here, a scrub that is still
 *   running is not.
 *
 * ## Sources — what is actually readable, and what is not
 *
 * Read from `engine/nasty-engine/src/registry/methods.rs` and the handlers
 * behind it. Each source is exactly the RPC the owning page polls, so the panel
 * cannot disagree with the page it links to:
 *
 *   backupVerification ← `backup.schedule.list`
 *     Each entry carries `last_run: BackupRunResult | null`, and a run carries
 *     the persisted `verification: BackupVerificationRecord | null` written by
 *     the last restore drill (`backup.verify`). That is the only wire shape
 *     that exposes a *verdict* together with its timestamp, which is what both
 *     the "failed" and the "never / stale verified" rules need.
 *     Gap: `backup.schedule.list` only lists profiles that have a schedule, so
 *     a manually-run profile's verdict is not aggregated. `backup.profile.list`
 *     would cover it but is a second backup RPC for a case the owning page
 *     already shows; the gap is reported rather than papered over.
 *     `backup.status` was deliberately NOT used: it reports only "is a run in
 *     flight", which is the task centre's question, not this one.
 *
 *   operations ← `system.operations.list`
 *     One row per filesystem per operation kind, with the typed
 *     `last_outcome`/`last_run_at` of the scrub. (`system.status`, which the
 *     dashboard already polls, carries `ActiveOperation` rows with **no**
 *     outcome field at all, so it cannot answer "did the scrub find errors".)
 *     Gap: reconcile rows always carry `last_outcome: null` — the engine has no
 *     typed reconcile verdict on this endpoint (`fs.reconcile.status` returns a
 *     raw CLI dump only), so a reconcile that reported errors cannot become an
 *     item here. The shipped `bcachefs-reconcile-stalled` alert rule covers the
 *     stall case through the alerts source.
 *
 *   disks ← `system.disks` (`DiskHealth[]`, SMART via the metrics service)
 *   filesystems ← `fs.list` (`Filesystem.used_bytes`/`available_bytes`)
 *   certificates ← `system.tls.host_statuses` (`HostTlsStatus[]`, with
 *     `expires_in_days` computed by the engine)
 *   update ← the shell's release check (`lib/release-update.ts`). The shell
 *     already polls `system.update.version` / `system.update.check_cached`
 *     every five minutes and publishes the result; the dashboard reads that
 *     snapshot instead of adding a second caller.
 *   alerts ← `system.alerts` (`ActiveAlert[]`, severity carried verbatim)
 *
 * `system.sessions.list` is not a health source and is not read.
 *
 * ## What this module is not
 *
 * No DOM, no RPC, no `i18n` import *and no rune*: every user-visible string is
 * a catalog key resolved by the component, and the one formatter that depends
 * on a UI preference (℃ → the operator's unit) is injected by the caller. That
 * is what keeps this file pure and testable, and it is why a language switch
 * re-renders the panel instead of freezing labels at import time.
 */

import type { SourceState } from './task-center';
import type { HostTlsStatus } from './tls-status';
import type {
	ActiveAlert,
	BackupScheduleEntry,
	DiskHealth,
	Filesystem,
	Operation,
	UpdateInfo
} from './types';

// ── thresholds ─────────────────────────────────────────────────────────────
//
// Every number below is a decision, so each carries the reason it is that
// number rather than a range. They are exported because the tests pin the
// boundary on each side of them (exactly at the value, one unit either way).

/** Severity, most urgent first. The ranking below follows this order. */
export const ATTENTION_SEVERITY_ORDER = ['critical', 'warning', 'info'] as const;

/**
 * A restore drill older than one month is stale.
 *
 * The drill is the only proof a backup can be restored, and it is manual, so
 * the clock is the only thing that catches "we stopped verifying three months
 * ago". 30 days is chosen because:
 *   - it is the monthly retention bucket, so a monthly-scheduled profile has
 *     produced a new snapshot since the last proof;
 *   - it is the same 30-day window the engine already uses for a certificate
 *     going "expiring" (`certificate_state` in `nasty-system/settings.rs`), so
 *     "about to be a problem" means one month everywhere in the product;
 *   - a shorter window (7 days) would warn on every box that drills monthly by
 *     design, which is the noise that makes a panel ignorable.
 */
export const BACKUP_VERIFICATION_STALE_DAYS = 30;

/**
 * A filesystem at more than this percentage used is a warning.
 *
 * 80 is the threshold of the engine's *shipped* `fs-usage-warn` alert rule
 * (`nasty-system/src/alerts.rs`, `default_rules`), so the panel and a default
 * configuration agree on the number. The dashboard's own storage bar uses
 * 75/90 as cosmetics; the alert rule is the one with a stated meaning, so it
 * wins. The comparison is `> 80` — the engine's rule is `condition: above`, so
 * exactly 80 does not fire on either surface.
 *
 * Only a warning exists here. The engine also ships `fs-usage-crit` at 95 with
 * `severity: critical`; that occurrence arrives through the alerts source, and
 * duplicating the threshold here would let the panel and the alert disagree.
 */
export const FILESYSTEM_USAGE_WARNING_PERCENT = 80;

/**
 * A certificate inside this window is a warning.
 *
 * 30 is not a guess: `certificate_state()` in `nasty-system/src/settings.rs`
 * returns `expiring` for `expires_in_days <= 30`, and the shipped
 * `certificate-expiry-warn` alert rule is `below 31` — the same boundary. Using
 * it here means the panel, the `/tls` badge and the default alert rule all
 * change state on the same day.
 */
export const CERTIFICATE_EXPIRY_WARNING_DAYS = 30;

/**
 * Below this, a certificate is critical rather than a warning.
 *
 * The engine counts days *down to* expiry (`div_euclid`, so -1 means it expired
 * yesterday), therefore 0 = "expires today, still valid" and anything negative
 * is already expired. Expiry is the only critical certificate verdict: the
 * shipped `certificate-expiry-crit` alert (below 8 days) stays the authority for
 * "close to expiry", and this panel does not want two critical thresholds.
 */
export const CERTIFICATE_EXPIRY_CRITICAL_DAYS = 0;

/**
 * Disk temperature warning limits per drive kind, in ℃.
 *
 * Mirrors the engine's shipped temperature rules exactly (HDD 50, SSD 60, NVMe
 * 70 — `default_rules` in `nasty-system/src/alerts.rs`) because a solid-state
 * drive runs hotter than a spinning one without harm. A drive of unknown kind
 * gets the HDD limit, which is the strictest — the same defaulting
 * `DiskType::from_smart` applies on the engine side.
 */
export const DISK_TEMPERATURE_WARNING_C: Record<DiskKind, number> = {
	hdd: 50,
	ssd: 60,
	nvme: 70
};

/**
 * Raw-value threshold for the critical ATA SMART attributes.
 *
 * 0, i.e. "any non-zero raw value", because none of the attributes in
 * `SMART_CRITICAL_ATTRIBUTES` should ever be non-zero on a healthy drive. The
 * engine's shipped `smart-attribute` rule is `above 0.0` for the same reason and
 * its comment says operators with a known-bad drive raise it deliberately — the
 * panel follows the default rather than inventing a different number.
 */
export const SMART_ATTRIBUTE_RAW_THRESHOLD = 0;

/**
 * The ATA attributes whose non-zero raw value is a failure signal.
 *
 * Copied from `CRITICAL_ATA_ATTRIBUTES` in `nasty-system/src/alerts.rs`
 * (reallocated sectors, spin retries, end-to-end errors, reported uncorrectable
 * errors, command timeouts, reallocation events, pending sectors, offline
 * uncorrectable sectors, soft read error rate). Kept as ids rather than names so
 * a vendor's renamed attribute string cannot hide a failure.
 */
export const SMART_CRITICAL_ATTRIBUTES: readonly number[] = [
	5, 10, 184, 187, 188, 196, 197, 198, 201
];

/**
 * How many rows the panel shows before folding the rest into "and N more".
 *
 * Five, because the panel is a fixed element above the widget grid: the
 * first-run card it sits next to is roughly five rows tall, and a longer list
 * would push the operator's widgets below the fold on a 1080p screen. Rows are
 * ranked, so the fold can only ever hide the least urgent end of the list.
 */
export const ATTENTION_VISIBLE_LIMIT = 5;

// ── vocabulary ─────────────────────────────────────────────────────────────

export type AttentionSeverity = (typeof ATTENTION_SEVERITY_ORDER)[number];

/** One source the panel aggregates. */
export type AttentionSourceId =
	| 'backupVerification'
	| 'operations'
	| 'disks'
	| 'filesystems'
	| 'certificates'
	| 'update'
	| 'alerts';

/**
 * Rule-evaluation order, which is also the tie-break inside one severity. Rules
 * come in the order an operator is expected to care: data you cannot restore,
 * then data integrity on disk, then hardware, then capacity, then the outside
 * world (certificates, releases), then the operator's own alert rules.
 */
export const ATTENTION_SOURCE_ORDER: readonly AttentionSourceId[] = [
	'backupVerification',
	'operations',
	'disks',
	'filesystems',
	'certificates',
	'update',
	'alerts'
];

/** Catalog key naming each source, used by the "Checked:" / "Did not answer:" lines. */
export const ATTENTION_SOURCE_LABEL_KEY: Record<AttentionSourceId, string> = {
	backupVerification: 'dashboard.attention.source.backupVerification',
	operations: 'dashboard.attention.source.operations',
	disks: 'dashboard.attention.source.disks',
	filesystems: 'dashboard.attention.source.filesystems',
	certificates: 'dashboard.attention.source.certificates',
	update: 'dashboard.attention.source.update',
	alerts: 'dashboard.attention.source.alerts'
};

/**
 * Pages an item may send the operator to.
 *
 * Every route here is also a navigation entry, so it is in the sidebar, in the
 * command palette and behind `PAGE_POLICY` — a link to a page the operator
 * cannot open would be worse than no link. `attention.test.ts` asserts that
 * against `lib/navigation.ts` itself rather than against a copied list.
 */
export const ATTENTION_ROUTES = [
	'/backups',
	'/operations',
	'/disks',
	'/filesystems',
	'/alerts',
	'/tls',
	'/update'
] as const;

export type AttentionRoute = (typeof ATTENTION_ROUTES)[number];

/**
 * Catalog key for the *page name* shown on the right of each row.
 *
 * These are the sidebar's own `nav.*` keys rather than a second set of page
 * names, so the link says the same word the sidebar does (`Backups` / `备份`)
 * and a rename cannot drift between the two places. `attention.test.ts` asserts
 * every key exists in both catalogs.
 */
export const ATTENTION_ROUTE_LABEL_KEY: Record<AttentionRoute, string> = {
	'/backups': 'nav.backups',
	'/operations': 'nav.operations',
	'/disks': 'nav.disks',
	'/filesystems': 'nav.filesystems',
	'/alerts': 'nav.alerts',
	'/tls': 'nav.tls',
	'/update': 'nav.update'
};

/**
 * The in-page anchors the owning pages actually read, and nothing else. A hash
 * outside this map would be ignored by the target page, so `attentionHref()`
 * appends only what is listed here. (`/filesystems` reads `#diagnostics`;
 * `/update` reads `#version`, `#generations`, `#firmware`.)
 */
export const ATTENTION_DESTINATION_ANCHORS: Partial<Record<AttentionRoute, readonly string[]>> = {
	'/update': ['version', 'generations', 'firmware']
};

/** Where the row sends you: the owning page, plus a filter when one exists. */
export interface AttentionDestination {
	route: AttentionRoute;
	/** `?query` — only when the page reads it. No item uses one today. */
	query?: string;
	/** `#anchor` — only when the page reads it. */
	hash?: string;
}

export type AttentionParams = Record<string, string | number>;

/** One ranked row of the panel, already normalised. */
export interface AttentionItem {
	/** Stable across polls: the same problem keeps the same id. */
	id: string;
	severity: AttentionSeverity;
	source: AttentionSourceId;
	/** Catalog key for the headline; always translated. */
	titleKey: string;
	titleParams: AttentionParams;
	/** Catalog key for the second line, when the copy is ours. */
	detailKey: string | null;
	detailParams: AttentionParams;
	/** Engine-supplied sentence, shown verbatim (server data, not UI copy). */
	detailText: string | null;
	destination: AttentionDestination;
}

/**
 * One snapshot per source, in the task centre's own contract: `data` survives a
 * failed round (so a transient blip keeps the last good rows instead of
 * flashing "all clear") and `error` is per source, so one failing RPC can never
 * blank another source's rows. `undefined` means "not asked" — an older engine
 * without the RPC, or a role that may not call it — which is not evidence of
 * health and is reported separately.
 */
export interface AttentionSources {
	backupVerification?: SourceState<BackupScheduleEntry>;
	operations?: SourceState<Operation>;
	disks?: SourceState<DiskHealth>;
	filesystems?: SourceState<Filesystem>;
	certificates?: SourceState<HostTlsStatus>;
	/** A singleton source is still a list, so every rule reads the same shape. */
	update?: SourceState<UpdateInfo>;
	alerts?: SourceState<ActiveAlert>;
}

export interface AttentionCounts {
	critical: number;
	warning: number;
	info: number;
}

export interface AttentionModel {
	/** Ranked: critical, then warning, then info; stable inside a severity. */
	items: AttentionItem[];
	/** The rows the panel renders (the first `ATTENTION_VISIBLE_LIMIT`). */
	visible: AttentionItem[];
	/** How many rows are folded into "and N more". Always `items - visible`. */
	hidden: number;
	/** Row counts per severity, over *all* items, not just the visible ones. */
	counts: AttentionCounts;
	/** Sources that answered this round (possibly with zero rows). */
	answered: AttentionSourceId[];
	/** Sources that reported an error this round. */
	failed: AttentionSourceId[];
	/** Sources the caller could not even ask. */
	absent: AttentionSourceId[];
	/**
	 * True while nothing at all has answered: the panel must not claim the
	 * machine is calm, which is the opposite of what a fresh page knows.
	 */
	allUnknown: boolean;
}

export interface AttentionOptions {
	/** Unix seconds; injected so staleness is testable and SSR-stable. */
	now?: number;
	/**
	 * ℃ → display string. Injected because the operator's unit (℃/℉) is a UI
	 * preference and the unit glyph comes from `Intl`; this module stays pure and
	 * the dashboard passes `formatTemp`.
	 */
	formatTemperature?: (celsius: number) => string;
}

export type Translator = (key: string, params?: AttentionParams) => string;

// ── destinations ───────────────────────────────────────────────────────────

/** `/route`, `/route#anchor` or `/route?query` — never a hash the page ignores. */
export function attentionHref(destination: AttentionDestination): string {
	const search = destination.query ? `?${destination.query.replace(/^\?/, '')}` : '';
	// Only anchors a page actually reads survive; anything else would be a link
	// that looks like a filter and silently does nothing.
	const anchors = ATTENTION_DESTINATION_ANCHORS[destination.route] ?? [];
	const hash = destination.hash && anchors.includes(destination.hash) ? `#${destination.hash}` : '';
	return `${destination.route}${search}${hash}`;
}

// ── small pure helpers ─────────────────────────────────────────────────────

function clean(value: string | null | undefined): string | null {
	const trimmed = (value ?? '').trim();
	return trimmed.length > 0 ? trimmed : null;
}

/** Days since an RFC3339 stamp; `null` when absent or unparseable (never NaN). */
export function ageInDays(value: string | null | undefined, nowSeconds: number): number | null {
	if (!value) return null;
	const parsed = Date.parse(value);
	if (Number.isNaN(parsed)) return null;
	return Math.floor((nowSeconds - parsed / 1000) / 86_400);
}

/**
 * Percent of a filesystem's user capacity that is used, as the integer the panel
 * prints — or `null` when the capacity is unknown (an unmounted pool, or a box
 * whose `fs.list` has no sizes yet).
 *
 * The rule compares *this integer*, not the raw ratio, for two reasons:
 *   - the number in the sentence and the threshold in the constant can then
 *     never contradict each other. A pool at 80.4% prints "80% full", so it must
 *     not appear above a limit of 80 — that row would read as a bug;
 *   - a ratio carries an ulp of noise in general (`7 / 1000 * 100` is
 *     0.7000000000000001), so an exact threshold comparison would turn on
 *     binary representation rather than on the filesystem. Rounding once and
 *     using that same value for both the comparison and the copy removes the
 *     question.
 *
 * `used + available` (not `total`) is the denominator because that is what
 * bcachefs actually lets the operator fill — the same figure the dashboard's
 * storage widget shows.
 */
export function filesystemUsagePercent(filesystem: Filesystem): number | null {
	if (!filesystem.mounted) return null;
	const capacity = filesystem.used_bytes + filesystem.available_bytes;
	if (!Number.isFinite(capacity) || capacity <= 0) return null;
	const percent = Math.round((filesystem.used_bytes / capacity) * 100);
	return Math.max(0, Math.min(100, percent));
}

/** Drive kind for the temperature limits; unknown gets the strictest bucket. */
export type DiskKind = 'hdd' | 'ssd' | 'nvme';

export function diskKind(disk: DiskHealth): DiskKind {
	// Same precedence as `alerts::DiskType::from_smart`: an NVMe drive is NVMe
	// even if it reports rotational data.
	if (disk.nvme != null || disk.native_interface === 'nvme') return 'nvme';
	if (disk.rotational === false) return 'ssd';
	return 'hdd';
}

/** One stable key per physical drive: RAID controllers share a device path. */
function diskKey(disk: DiskHealth): string {
	const device = clean(disk.device) ?? 'unknown';
	const transport = clean(disk.transport);
	return transport ? `${device}#${transport}` : device;
}

/** A drive's label: its device path, falling back to the model when the path is blank. */
function diskLabel(disk: DiskHealth): string {
	return clean(disk.device) ?? clean(disk.model) ?? 'unknown';
}

/**
 * A failing ATA attribute, if the drive has one.
 *
 * Two signals, both the engine's own:
 *   - `health_passed === false` is the overall SMART verdict (handled by the
 *     caller, since it is the loudest thing a drive can say);
 *   - a *critical* attribute with a raw value above the threshold, which is the
 *     "reallocated sectors climbing" case that fires long before the overall
 *     verdict flips. Restricted to spinning disks for the same reason the engine
 *     restricts it: those attribute ids carry benign, cumulative counters on
 *     SSDs (#503).
 * `UNAVAILABLE` SMART is skipped entirely — smartctl could not read the drive,
 * which is not the same as a failure, and treating it as one would fire a
 * critical row for every drive behind an unprobed controller.
 */
export function failingSmartAttribute(
	disk: DiskHealth
): { attribute: string; value: number } | null {
	if (disk.smart_status === 'UNAVAILABLE') return null;
	if (disk.rotational === true) {
		for (const attribute of disk.attributes ?? []) {
			if (!SMART_CRITICAL_ATTRIBUTES.includes(attribute.id)) continue;
			if (attribute.raw_value > SMART_ATTRIBUTE_RAW_THRESHOLD) {
				return {
					attribute: clean(attribute.name) ?? `id ${attribute.id}`,
					value: attribute.raw_value
				};
			}
		}
	}
	// An attribute smartctl itself flags as failing (value at or below its
	// threshold) counts on any drive kind: that is the drive's own verdict, not
	// a heuristic on raw counters.
	const flagged = (disk.attributes ?? []).find((attribute) => attribute.failing);
	if (!flagged) return null;
	return { attribute: clean(flagged.name) ?? `id ${flagged.id}`, value: flagged.raw_value };
}

// ── per-source rules ───────────────────────────────────────────────────────

/**
 * `backup.schedule.list` → verification items.
 *
 * Three rules, deliberately distinct because they mean different things:
 *   - a `failed` verdict is critical: the last thing the box proved is that a
 *     restore does NOT match the backup;
 *   - a run that has never been verified is a warning: nothing is known to work;
 *   - a verdict older than the stale window is also a warning, but says how long
 *     ago, which is the number that makes someone act.
 * A profile that has never *run* produces nothing here — "schedule your first
 * backup" is the first-run checklist's sentence, and repeating it on a box that
 * has not been set up yet is noise, not attention.
 */
function backupVerificationItems(
	state: SourceState<BackupScheduleEntry> | undefined,
	nowSeconds: number
): AttentionItem[] {
	const items: AttentionItem[] = [];
	for (const entry of state?.data ?? []) {
		const profile = clean(entry.profile_name) ?? clean(entry.profile_id) ?? 'unknown';
		const run = entry.last_run;
		if (!run) continue;
		const verification = run.verification ?? null;

		if (verification?.state === 'failed') {
			items.push({
				id: `backupVerification:${entry.profile_id}:failed`,
				severity: 'critical',
				source: 'backupVerification',
				titleKey: 'dashboard.attention.item.verifyFailed.title',
				titleParams: { profile },
				detailKey: null,
				detailParams: {},
				// The verdict's own sentence: what was checked, what was skipped,
				// whether it was a sample. Engine prose, exactly as `/backups`
				// renders it.
				detailText: clean(verification.summary),
				destination: { route: '/backups' }
			});
			continue;
		}

		if (!verification) {
			items.push({
				id: `backupVerification:${entry.profile_id}:never`,
				severity: 'warning',
				source: 'backupVerification',
				titleKey: 'dashboard.attention.item.neverVerified.title',
				titleParams: { profile },
				detailKey: 'dashboard.attention.item.neverVerified.detail',
				detailParams: {},
				detailText: null,
				destination: { route: '/backups' }
			});
			continue;
		}

		const days = ageInDays(verification.verified_at, nowSeconds);
		if (days === null || days <= BACKUP_VERIFICATION_STALE_DAYS) continue;
		items.push({
			id: `backupVerification:${entry.profile_id}:stale`,
			severity: 'warning',
			source: 'backupVerification',
			titleKey: 'dashboard.attention.item.verifyStale.title',
			titleParams: { profile },
			// No singular form: a *stale* verdict is older than 30 days by
			// definition, so the day count here can never be 1.
			detailKey: 'dashboard.attention.item.verifyStale.detail',
			detailParams: { days },
			detailText: null,
			destination: { route: '/backups' }
		});
	}
	return items;
}

/** Scrub outcomes that mean "this pool has corruption on it". */
const SCRUB_ERROR_OUTCOMES: readonly NonNullable<Operation['last_outcome']>[] = [
	'errors',
	'uncorrected'
];

/** Scrub outcomes that mean "the check could not finish" — not a clean result. */
const SCRUB_INCOMPLETE_OUTCOMES: readonly NonNullable<Operation['last_outcome']>[] = [
	'failed',
	'failed_corrected',
	'failed_uncorrected'
];

/**
 * `system.operations.list` → scrub items.
 *
 * `errors`/`uncorrected` are critical: the pool contains data the kernel could
 * not read back. `failed*` are a warning rather than critical because the run
 * itself broke — we do not know that there is corruption, only that the check
 * did not produce a verdict. `corrected` is silent: errors were found and
 * repaired, the pool is consistent again, and the Operations page already shows
 * the corrected count; warning forever about a repaired error would train the
 * operator to ignore the panel.
 *
 * A scrub that has never run is `info` — on a fresh pool nothing is wrong, but
 * "silent corruption has never been looked for" is worth one calm line, and it
 * is the only row that tells a new operator the feature exists.
 */
function operationItems(state: SourceState<Operation> | undefined): AttentionItem[] {
	const items: AttentionItem[] = [];
	for (const operation of state?.data ?? []) {
		if (operation.kind !== 'scrub') continue;
		const filesystem = clean(operation.fs) ?? 'unknown';
		const outcome = operation.last_outcome ?? null;
		const neverRun = outcome === null && operation.last_run_at == null;

		if (outcome !== null && SCRUB_ERROR_OUTCOMES.includes(outcome)) {
			items.push({
				id: `operations:scrub:${filesystem}:errors`,
				severity: 'critical',
				source: 'operations',
				titleKey: 'dashboard.attention.item.scrubErrors.title',
				titleParams: { filesystem },
				detailKey: null,
				detailParams: {},
				// The engine's own last-run sentence, verbatim — the same text the
				// Operations page shows for this row.
				detailText: clean(operation.detail),
				destination: { route: '/operations' }
			});
			continue;
		}
		if (outcome !== null && SCRUB_INCOMPLETE_OUTCOMES.includes(outcome)) {
			items.push({
				id: `operations:scrub:${filesystem}:failed`,
				severity: 'warning',
				source: 'operations',
				titleKey: 'dashboard.attention.item.scrubFailed.title',
				titleParams: { filesystem },
				detailKey: null,
				detailParams: {},
				detailText: clean(operation.detail),
				destination: { route: '/operations' }
			});
			continue;
		}
		if (!neverRun) continue;
		items.push({
			id: `operations:scrub:${filesystem}:never`,
			severity: 'info',
			source: 'operations',
			titleKey: 'dashboard.attention.item.scrubNever.title',
			titleParams: { filesystem },
			detailKey: 'dashboard.attention.item.scrubNever.detail',
			detailParams: {},
			detailText: null,
			destination: { route: '/operations' }
		});
	}
	return items;
}

/**
 * `system.disks` → hardware items: at most one health row and one hot row per
 * drive, so a drive with three bad attributes is one thing to act on rather than
 * three.
 *
 * Temperature is skipped for a standby drive: its SMART fields (temperature
 * included) predate the spin-down, so the number is a historical reading and
 * warning on it would be a false positive — the same reasoning the storage
 * widget uses when it labels the reading "last reading".
 */
function diskItems(
	state: SourceState<DiskHealth> | undefined,
	formatTemperature: (celsius: number) => string
): AttentionItem[] {
	const items: AttentionItem[] = [];
	for (const disk of state?.data ?? []) {
		if (disk.smart_status === 'UNAVAILABLE') continue;
		const key = diskKey(disk);
		const device = diskLabel(disk);

		if (!disk.health_passed) {
			items.push({
				id: `disks:${key}:health`,
				severity: 'critical',
				source: 'disks',
				titleKey: 'dashboard.attention.item.smartFailed.title',
				titleParams: { device },
				detailKey: 'dashboard.attention.item.smartFailed.detail',
				detailParams: { status: clean(disk.smart_status) ?? '' },
				detailText: null,
				destination: { route: '/disks' }
			});
		} else {
			const attribute = failingSmartAttribute(disk);
			if (attribute) {
				items.push({
					id: `disks:${key}:attribute`,
					severity: 'critical',
					source: 'disks',
					titleKey: 'dashboard.attention.item.smartAttribute.title',
					titleParams: { device },
					detailKey: 'dashboard.attention.item.smartAttribute.detail',
					detailParams: { attribute: attribute.attribute, value: attribute.value },
					detailText: null,
					destination: { route: '/disks' }
				});
			}
		}

		const kind = diskKind(disk);
		const limit = DISK_TEMPERATURE_WARNING_C[kind];
		const temperature = disk.temperature_c;
		if (disk.standby === true || temperature == null) continue;
		if (!(temperature > limit)) continue;
		items.push({
			id: `disks:${key}:temperature`,
			severity: 'warning',
			source: 'disks',
			titleKey: 'dashboard.attention.item.diskHot.title',
			titleParams: { device },
			detailKey: 'dashboard.attention.item.diskHot.detail',
			detailParams: {
				temperature: formatTemperature(temperature),
				threshold: formatTemperature(limit)
			},
			detailText: null,
			destination: { route: '/disks' }
		});
	}
	return items;
}

/**
 * `fs.list` → one capacity item per mounted pool above the warning threshold.
 * See `FILESYSTEM_USAGE_WARNING_PERCENT` for why 80, and
 * `filesystemUsagePercent` for why the comparison uses the printed integer.
 */
function filesystemItems(state: SourceState<Filesystem> | undefined): AttentionItem[] {
	const items: AttentionItem[] = [];
	for (const filesystem of state?.data ?? []) {
		const percent = filesystemUsagePercent(filesystem);
		if (percent === null || percent <= FILESYSTEM_USAGE_WARNING_PERCENT) continue;
		const name = clean(filesystem.name) ?? 'unknown';
		items.push({
			id: `filesystems:${name}:usage`,
			severity: 'warning',
			source: 'filesystems',
			titleKey: 'dashboard.attention.item.filesystemFull.title',
			titleParams: { filesystem: name, percent },
			detailKey: 'dashboard.attention.item.filesystemFull.detail',
			detailParams: { percent: 100 - percent },
			detailText: null,
			destination: { route: '/filesystems' }
		});
	}
	return items;
}

/**
 * `system.tls.host_statuses` → certificate items.
 *
 * Only expiry is judged, from the engine's own `expires_in_days` (it counts
 * down, negative = expired). A host in state `failed` — Caddy tried and gave up
 * — is deliberately NOT turned into an item here: the shipped
 * `certificate-renewal-failure` alert rule already reports it through the alerts
 * source, and one broken hostname reported twice is how a panel starts looking
 * like it is exaggerating.
 */
function certificateItems(state: SourceState<HostTlsStatus> | undefined): AttentionItem[] {
	const items: AttentionItem[] = [];
	for (const status of state?.data ?? []) {
		const host = clean(status.host) ?? 'unknown';
		const days = status.expires_in_days;
		if (days == null || !Number.isFinite(days)) continue;

		if (days < CERTIFICATE_EXPIRY_CRITICAL_DAYS) {
			items.push({
				id: `certificates:${host}:expired`,
				severity: 'critical',
				source: 'certificates',
				titleKey: 'dashboard.attention.item.certificateExpired.title',
				titleParams: { host },
				detailKey: null,
				detailParams: {},
				detailText: null,
				destination: { route: '/tls' }
			});
			continue;
		}
		if (days > CERTIFICATE_EXPIRY_WARNING_DAYS) continue;
		items.push({
			id: `certificates:${host}:expiring`,
			severity: 'warning',
			source: 'certificates',
			titleKey:
				days === 0
					? 'dashboard.attention.item.certificateExpiresToday.title'
					: days === 1
						? 'dashboard.attention.item.certificateExpires.titleOne'
						: 'dashboard.attention.item.certificateExpires.title',
			titleParams: { host, days },
			detailKey: null,
			detailParams: {},
			detailText: null,
			destination: { route: '/tls' }
		});
	}
	return items;
}

/**
 * The shell's release snapshot → the "an update is waiting" item.
 *
 * `update_available === null` means "not checked yet" (or the lookup failed),
 * which is not evidence either way, so nothing is emitted; the source's own
 * error surfaces in the "did not answer" line instead. The destination carries
 * the `#version` anchor because `/update` reads it to open the tab where an
 * update is actually applied.
 */
function updateItems(state: SourceState<UpdateInfo> | undefined): AttentionItem[] {
	const items: AttentionItem[] = [];
	for (const info of state?.data ?? []) {
		if (info.update_available !== true) continue;
		const latest = clean(info.latest_version);
		items.push({
			id: 'update:available',
			severity: 'info',
			source: 'update',
			titleKey: latest
				? 'dashboard.attention.item.updateAvailable.title'
				: 'dashboard.attention.item.updateAvailable.titleUnknown',
			titleParams: latest ? { version: latest } : {},
			detailKey: clean(info.current_version)
				? 'dashboard.attention.item.updateAvailable.detail'
				: null,
			detailParams: { current: clean(info.current_version) ?? '' },
			detailText: null,
			destination: { route: '/update', hash: 'version' }
		});
	}
	return items;
}

/**
 * `system.alerts` → the operator's own rules, at the severity each alert already
 * carries. The message is engine prose and is shown verbatim; the rule name is
 * the headline so the row says which policy fired.
 *
 * Acknowledged alerts are still listed: acknowledgement means "I have seen it",
 * not "it stopped being true", and this panel answers the second question.
 */
function alertItems(state: SourceState<ActiveAlert> | undefined): AttentionItem[] {
	const items: AttentionItem[] = [];
	for (const alert of state?.data ?? []) {
		const name = clean(alert.rule_name) ?? clean(alert.rule_id) ?? 'unknown';
		const key = clean(alert.instance_id) ?? `${alert.rule_id}:${alert.source}`;
		items.push({
			id: `alerts:${key}`,
			// The wire carries exactly two severities; anything else is a newer
			// engine and is treated as the loud one rather than silently demoted.
			severity: alert.severity === 'warning' ? 'warning' : 'critical',
			source: 'alerts',
			titleKey: 'dashboard.attention.item.alert.title',
			titleParams: { name },
			detailKey: null,
			detailParams: {},
			detailText: clean(alert.message),
			destination: { route: '/alerts' }
		});
	}
	return items;
}

// ── ranking and folding ────────────────────────────────────────────────────

function severityRank(severity: AttentionSeverity): number {
	const index = ATTENTION_SEVERITY_ORDER.indexOf(severity);
	return index < 0 ? ATTENTION_SEVERITY_ORDER.length : index;
}

function sourceRank(source: AttentionSourceId): number {
	const index = ATTENTION_SOURCE_ORDER.indexOf(source);
	return index < 0 ? ATTENTION_SOURCE_ORDER.length : index;
}

/**
 * Severity first, then the rule order above, then the id. The last key is what
 * makes the order total: two rows of the same severity from the same source can
 * never swap places between polls, so the row an operator is reading does not
 * jump while they read it.
 */
export function rankAttention(items: readonly AttentionItem[]): AttentionItem[] {
	return [...items].sort((left, right) => {
		const bySeverity = severityRank(left.severity) - severityRank(right.severity);
		if (bySeverity !== 0) return bySeverity;
		const bySource = sourceRank(left.source) - sourceRank(right.source);
		if (bySource !== 0) return bySource;
		return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
	});
}

/**
 * Split the ranked list into what the panel shows and how many rows are folded
 * into "and N more". `hidden` counts every row not rendered, so the folded
 * number always totals the list (`visible + hidden === items.length`).
 */
export function collapseAttention(
	items: readonly AttentionItem[],
	limit: number = ATTENTION_VISIBLE_LIMIT
): { visible: AttentionItem[]; hidden: number } {
	const capped = Math.max(0, Math.floor(limit));
	return {
		visible: items.slice(0, capped),
		hidden: Math.max(0, items.length - capped)
	};
}

// ── the model ──────────────────────────────────────────────────────────────

function sourceStatus(
	state: SourceState<unknown> | undefined
): 'answered' | 'failed' | 'absent' {
	if (!state) return 'absent';
	return state.error ? 'failed' : 'answered';
}

/** Default ℃ formatter: whole degrees, plain Celsius, for callers that inject none. */
function defaultFormatTemperature(celsius: number): string {
	return `${Math.round(celsius)} °C`;
}

/**
 * Fold every source into the panel's model.
 *
 * Isolation is structural: each source is read through its own slot, so a
 * source that errored — or one an older engine does not implement, or one the
 * session's role may not call — simply contributes what it has (usually
 * nothing) while every other source keeps its own rows. `allUnknown` is only
 * true when nothing was asked at all, and the component renders "checking…"
 * rather than the calm sentence in that state: an empty panel is not evidence
 * that the machine is healthy.
 */
export function buildAttention(
	sources: AttentionSources,
	options: AttentionOptions = {}
): AttentionModel {
	const answered: AttentionSourceId[] = [];
	const failed: AttentionSourceId[] = [];
	const absent: AttentionSourceId[] = [];
	for (const source of ATTENTION_SOURCE_ORDER) {
		const status = sourceStatus(sources[source]);
		if (status === 'absent') absent.push(source);
		else if (status === 'failed') failed.push(source);
		else answered.push(source);
	}

	const now = options.now ?? Math.floor(Date.now() / 1000);
	const formatTemperature = options.formatTemperature ?? defaultFormatTemperature;

	const collected: AttentionItem[] = [
		...backupVerificationItems(sources.backupVerification, now),
		...operationItems(sources.operations),
		...diskItems(sources.disks, formatTemperature),
		...filesystemItems(sources.filesystems),
		...certificateItems(sources.certificates),
		...updateItems(sources.update),
		...alertItems(sources.alerts)
	];

	const items = rankAttention(collected);
	const { visible, hidden } = collapseAttention(items);

	return {
		items,
		visible,
		hidden,
		counts: {
			critical: items.filter((item) => item.severity === 'critical').length,
			warning: items.filter((item) => item.severity === 'warning').length,
			info: items.filter((item) => item.severity === 'info').length
		},
		answered,
		failed,
		absent,
		allUnknown: answered.length === 0 && failed.length === 0
	};
}

// ── display formatters ─────────────────────────────────────────────────────

/** The "which sources did / did not answer" list, joined with the locale's separator. */
export function formatSourceList(sources: readonly AttentionSourceId[], t: Translator): string {
	return sources
		.map((source) => t(ATTENTION_SOURCE_LABEL_KEY[source]))
		.join(t('dashboard.attention.listSeparator'));
}
