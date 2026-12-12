/**
 * Dedicated storage provisioning for one-click template installs — the pure
 * logic behind the create dialog's optional "Dedicated storage" block.
 *
 * The engine owns the real decision (`engine/atnas-engine/src/app_templates.rs`):
 * it resolves the filesystem from the chosen data path, derives or validates the
 * subvolume name, creates the subvolume, rewrites every `filesystem_path`
 * parameter into it, deploys the app, then binds the retention policy and the
 * scheduled snapshot. This module mirrors only what the browser can honestly
 * compute ahead of time:
 *
 *   - the default subvolume name for an app (`app-<slug>`), sanitised the same way
 *     the engine sanitises it, so the form previews the name that will be used;
 *   - local validation mirroring the engine's refusals (empty / too long /
 *     unsafe character / out-of-range quota / a retention rule that keeps
 *     nothing / a malformed schedule), so Create is never enabled for a request
 *     that is guaranteed to be refused;
 *   - the request body (`subvolume`, `snapshot_policy`, `scheduled_snapshot`) and
 *     the "before you create" summary.
 *
 * The engine re-validates everything, so a mirror that is wrong can only make the
 * UI stricter or later, never unsafe.
 *
 * No user-facing English lives here: every label is a catalog key, and the
 * formatters take the translator in, so a test asserts keys instead of copy.
 */

import { checkSchedule } from './scheduler';
import { MAX_KEEP_LAST, MAX_PERIODS, type Translator } from './snapshot-policy';

/** Re-exported so callers of this module do not need a second import. */
export type { Translator } from './snapshot-policy';

// ── Mirrored engine facts (docs, not authority) ───────────────────────

/** `SUBVOLUME_PREFIX` in `app_templates.rs`. */
export const SUBVOLUME_PREFIX = 'app-';

/** `MAX_SUBVOLUME_NAME_BYTES` in `app_templates.rs` (and `atnas-storage`). */
export const MAX_SUBVOLUME_NAME_BYTES = 200;

/** `MAX_QUOTA_BYTES` in `app_templates.rs`: 256 TiB. */
export const MAX_QUOTA_BYTES = 256 * 1024 ** 4;

/** Bytes in one GiB — the unit the quota field is typed in. */
export const GIB = 1024 ** 3;

/** Largest quota the field accepts, in GiB. */
export const MAX_QUOTA_GIB = MAX_QUOTA_BYTES / GIB;

// ── Draft ─────────────────────────────────────────────────────────────

/** The dedicated-subvolume half of the block. */
export interface SubvolumeDraft {
	/** The operator switched dedicated storage on. */
	enabled: boolean;
	/** Explicit name; empty means "derive it from the app name". */
	name: string;
	/** Quota in GiB as typed; empty means no limit. */
	quotaGib: string;
}

/** The retention half of the block. */
export interface RetentionDraft {
	enabled: boolean;
	keepLast: string;
	keepDaily: string;
	keepWeekly: string;
	keepMonthly: string;
}

/** The scheduled-snapshot half of the block. */
export interface ScheduleDraft {
	enabled: boolean;
	/** Existing scheduler grammar: `daily 03:30`, `every 6h`, … (UTC). */
	schedule: string;
}

export interface ProvisioningDraft {
	subvolume: SubvolumeDraft;
	retention: RetentionDraft;
	schedule: ScheduleDraft;
}

/** A draft with dedicated storage off — exactly today's install. */
export function emptyProvisioningDraft(): ProvisioningDraft {
	return {
		subvolume: { enabled: false, name: '', quotaGib: '' },
		// The policy fields carry the documented default even while hidden, so
		// switching retention on does not open with an empty rule (which the
		// engine would refuse).
		retention: { enabled: true, keepLast: '7', keepDaily: '7', keepWeekly: '4', keepMonthly: '6' },
		schedule: { enabled: false, schedule: 'daily 03:30' }
	};
}

/** Does the draft ask for anything at all? */
export function provisioningActive(draft: ProvisioningDraft): boolean {
	return draft.subvolume.enabled;
}

// ── Name derivation ───────────────────────────────────────────────────

/**
 * Lowercase ASCII, a single `-` per run of anything else, no leading or trailing
 * `-`. Mirrors `sanitize_name_component` in the engine.
 */
export function sanitizeSubvolumeName(text: string): string {
	let out = '';
	for (const character of text.toLowerCase()) {
		const mapped = /[a-z0-9_]/.test(character) ? character : '-';
		if (mapped === '-' && (out === '' || out.endsWith('-'))) continue;
		out += mapped;
	}
	return out.replace(/-+$/, '');
}

/**
 * `app-<slug>`: the name the engine will pick when the field is left empty.
 * Total by construction — an empty or unusable app name still yields a name.
 */
export function deriveSubvolumeName(appName: string): string {
	const slug = sanitizeSubvolumeName(appName) || 'app';
	const name = `${SUBVOLUME_PREFIX}${slug}`;
	if (name.length <= MAX_SUBVOLUME_NAME_BYTES) return name;
	return name.slice(0, MAX_SUBVOLUME_NAME_BYTES).replace(/[-._]+$/, '');
}

// ── Validation ────────────────────────────────────────────────────────

export type SubvolumeNameError =
	| 'name_empty'
	| 'name_too_long'
	| 'name_leading_separator'
	| 'name_characters';

/**
 * The engine's stricter provisioning rule (`validate_provisioned_subvolume_name`):
 * the storage layer's own rules plus "one path component from a conservative
 * alphabet", because the name becomes a path component of a rendered YAML
 * document.
 */
export function validateSubvolumeName(name: string): SubvolumeNameError | null {
	if (name.trim() !== name) return 'name_characters';
	if (name === '') return 'name_empty';
	if (name.length > MAX_SUBVOLUME_NAME_BYTES) return 'name_too_long';
	if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) {
		return /^[a-z0-9]/.test(name) ? 'name_characters' : 'name_leading_separator';
	}
	return null;
}

/** Catalog key for each name failure, so the markup has no message table. */
export const SUBVOLUME_NAME_ERROR_KEYS: Record<SubvolumeNameError, string> = {
	name_empty: 'apps.templates.provisioning.errNameEmpty',
	name_too_long: 'apps.templates.provisioning.errNameLong',
	name_leading_separator: 'apps.templates.provisioning.errNameStart',
	name_characters: 'apps.templates.provisioning.errNameCharacters'
};

export type QuotaError = 'quota_range';

/** The catalog key for a quota failure. */
export const QUOTA_ERROR_KEY = 'apps.templates.provisioning.errQuota';

/** `''` is "no quota"; anything else must be a whole number of GiB in range. */
export function validateQuotaGib(text: string): QuotaError | null {
	const trimmed = text.trim();
	if (trimmed === '') return null;
	if (!/^\d+$/.test(trimmed)) return 'quota_range';
	const gib = Number(trimmed);
	if (!Number.isSafeInteger(gib) || gib <= 0 || gib > MAX_QUOTA_GIB) return 'quota_range';
	if (gib * GIB > MAX_QUOTA_BYTES) return 'quota_range';
	return null;
}

/** The quota in bytes, or `null` when the field is empty or invalid. */
export function quotaBytes(text: string): number | null {
	if (validateQuotaGib(text) !== null) return null;
	const trimmed = text.trim();
	return trimmed === '' ? null : Number(trimmed) * GIB;
}

export type RetentionError = 'retention_range' | 'retention_nothing';

/** Catalog keys for the retention failures. */
export const RETENTION_RANGE_KEY = 'apps.templates.provisioning.errRetention';
export const RETENTION_NOTHING_KEY = 'apps.templates.provisioning.errRetentionNothing';

/** An empty field counts as zero; anything else must be a whole number ≥ 0. */
function countOf(text: string): number {
	const trimmed = text.trim();
	if (trimmed === '') return 0;
	if (!/^\d+$/.test(trimmed)) return Number.NaN;
	return Number(trimmed);
}

/** Mirrors `prepare_policy`: every count in range, and the rule keeps something. */
export function validateRetention(retention: RetentionDraft): RetentionError | null {
	const last = countOf(retention.keepLast);
	const buckets: [number, number][] = [
		[countOf(retention.keepDaily), MAX_PERIODS],
		[countOf(retention.keepWeekly), MAX_PERIODS],
		[countOf(retention.keepMonthly), MAX_PERIODS]
	];
	if (!Number.isInteger(last) || last < 0 || last > MAX_KEEP_LAST) return 'retention_range';
	for (const [count, max] of buckets) {
		if (!Number.isInteger(count) || count < 0 || count > max) return 'retention_range';
	}
	if (last === 0 && buckets.every(([count]) => count === 0)) return 'retention_nothing';
	return null;
}

/** Every problem with the draft, as catalog keys. Empty means "can submit". */
export interface ProvisioningErrors {
	name?: string;
	quota?: string;
	retention?: string;
	schedule?: string;
}

export function provisioningErrors(
	draft: ProvisioningDraft,
	appName: string
): ProvisioningErrors {
	const errors: ProvisioningErrors = {};
	if (!draft.subvolume.enabled) return errors;

	const explicit = draft.subvolume.name.trim();
	const name = explicit || deriveSubvolumeName(appName);
	const nameProblem = validateSubvolumeName(name);
	if (nameProblem) errors.name = SUBVOLUME_NAME_ERROR_KEYS[nameProblem];

	if (validateQuotaGib(draft.subvolume.quotaGib)) errors.quota = QUOTA_ERROR_KEY;

	if (draft.retention.enabled) {
		const retentionProblem = validateRetention(draft.retention);
		if (retentionProblem === 'retention_range') errors.retention = RETENTION_RANGE_KEY;
		if (retentionProblem === 'retention_nothing') errors.retention = RETENTION_NOTHING_KEY;
	}

	if (draft.schedule.enabled) {
		const check = checkSchedule(draft.schedule.schedule);
		if (!check.ok) errors.schedule = check.errorKey;
	}
	return errors;
}

export function hasProvisioningErrors(errors: ProvisioningErrors): boolean {
	return Object.keys(errors).length > 0;
}

// ── Request body ──────────────────────────────────────────────────────

/**
 * The three provisioning fields of `apps.template.install`.
 *
 * Omitted entirely when dedicated storage is off, so a request built from the
 * default draft is byte-for-byte the request the page sent before provisioning
 * existed.
 */
export interface ProvisioningRequest {
	subvolume?: { create: true; name: string; quota_bytes?: number };
	snapshot_policy?: {
		keep_last: number;
		keep_daily?: number;
		keep_weekly?: number;
		keep_monthly?: number;
	};
	scheduled_snapshot?: { schedule: string };
}

export function provisioningBody(draft: ProvisioningDraft, appName: string): ProvisioningRequest {
	if (!draft.subvolume.enabled) return {};
	const name = draft.subvolume.name.trim() || deriveSubvolumeName(appName);
	const quota = quotaBytes(draft.subvolume.quotaGib);
	const body: ProvisioningRequest = {
		subvolume: quota === null ? { create: true, name } : { create: true, name, quota_bytes: quota }
	};
	if (draft.retention.enabled) {
		const policy: NonNullable<ProvisioningRequest['snapshot_policy']> = {
			keep_last: countOf(draft.retention.keepLast)
		};
		for (const [field, value] of [
			['keep_daily', countOf(draft.retention.keepDaily)],
			['keep_weekly', countOf(draft.retention.keepWeekly)],
			['keep_monthly', countOf(draft.retention.keepMonthly)]
		] as const) {
			if (value > 0) policy[field] = value;
		}
		body.snapshot_policy = policy;
	}
	if (draft.schedule.enabled) {
		body.scheduled_snapshot = { schedule: draft.schedule.schedule.trim() };
	}
	return body;
}

// ── "Before you create" summary ───────────────────────────────────────

export interface ProvisioningSummary {
	/** The name the install will use: explicit, or the derived default. */
	subvolume: string;
	/** Quota in GiB, or null when the field is empty. */
	quotaGiB: number | null;
	/** The translated retention rule, or null when retention is off. */
	retention: string | null;
	/** The schedule text, or null when snapshots are not scheduled. */
	schedule: string | null;
}

/** `7 latest · 7 daily · 4 weekly · off monthly`, translated. */
export function retentionRule(retention: RetentionDraft, t: Translator): string {
	const bucket = (count: number) => (count > 0 ? String(count) : t('snapshots.policy.off'));
	return t('apps.templates.provisioning.retentionRule', {
		last: String(countOf(retention.keepLast)),
		daily: bucket(countOf(retention.keepDaily)),
		weekly: bucket(countOf(retention.keepWeekly)),
		monthly: bucket(countOf(retention.keepMonthly))
	});
}

/** The summary rows for the pre-create confirmation, or null when off. */
export function provisioningSummary(
	draft: ProvisioningDraft,
	appName: string,
	t: Translator
): ProvisioningSummary | null {
	if (!draft.subvolume.enabled) return null;
	const quota = quotaBytes(draft.subvolume.quotaGib);
	return {
		subvolume: draft.subvolume.name.trim() || deriveSubvolumeName(appName),
		quotaGiB: quota === null ? null : Number(draft.subvolume.quotaGib.trim()),
		retention: draft.retention.enabled ? retentionRule(draft.retention, t) : null,
		schedule: draft.schedule.enabled ? draft.schedule.schedule.trim() : null
	};
}

// ── The result the engine returns ─────────────────────────────────────

/** The `provisioning` field of `apps.template.install`'s result, as far as the
 *  UI reads it. The engine's own shape is richer (policy counts, data paths). */
export interface ProvisionedStorageWire {
	filesystem?: string;
	subvolume?: string;
	path?: string;
	created?: boolean;
}

export interface InstallTemplateResultWire {
	name?: string;
	provisioning?: ProvisionedStorageWire | null;
}

/**
 * The toast after a create: names the subvolume when the engine provisioned one,
 * so "where did my data go" is answered in the same sentence as "it worked".
 * A plain install keeps the sentence it always had.
 */
export function installToast(
	result: InstallTemplateResultWire | null | undefined,
	fallbackName: string,
	t: Translator
): string {
	const name = result?.name || fallbackName;
	const subvolume = result?.provisioning?.subvolume;
	return subvolume
		? t('apps.templates.toastProvisioned', { name, subvolume })
		: t('apps.templates.toastInstalled', { name });
}
