// The pure half of "dedicated storage" in the template create dialog.
//
// What this CAN prove: the default subvolume name mirrors the engine's
// derivation (including dots and capitals), the local validation refuses what the
// engine would refuse, the request body is omitted entirely for a plain install,
// and the pre-create summary names the subvolume, the quota and the retention
// rule. What it CANNOT prove, and a real browser plus an appliance is needed for:
// that the dialog reveals these fields on the switch, that Create is disabled by
// the live errors, and that the engine accepts the request.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	MAX_QUOTA_GIB,
	QUOTA_ERROR_KEY,
	RETENTION_NOTHING_KEY,
	RETENTION_RANGE_KEY,
	SUBVOLUME_NAME_ERROR_KEYS,
	deriveSubvolumeName,
	emptyProvisioningDraft,
	hasProvisioningErrors,
	installToast,
	provisioningActive,
	provisioningBody,
	provisioningErrors,
	provisioningSummary,
	quotaBytes,
	retentionRule,
	sanitizeSubvolumeName,
	validateQuotaGib,
	validateRetention,
	validateSubvolumeName,
	type ProvisioningDraft,
	type Translator
} from './app-provisioning';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';

function translator(): { keys: Set<string>; t: Translator } {
	const keys = new Set<string>();
	return {
		keys,
		t: (key: string) => {
			keys.add(key);
			return key;
		}
	};
}

function draft(overrides: {
	subvolume?: Partial<ProvisioningDraft['subvolume']>;
	retention?: Partial<ProvisioningDraft['retention']>;
	schedule?: Partial<ProvisioningDraft['schedule']>;
} = {}): ProvisioningDraft {
	const base = emptyProvisioningDraft();
	return {
		subvolume: { ...base.subvolume, enabled: true, ...overrides.subvolume },
		retention: { ...base.retention, ...overrides.retention },
		schedule: { ...base.schedule, ...overrides.schedule }
	};
}

beforeEach(() => {
	i18n.set('en');
});

afterEach(() => {
	i18n.set('en');
});

describe('subvolume name derivation', () => {
	it('prefixes the app name, the way the engine does', () => {
		expect(deriveSubvolumeName('jellyfin')).toBe('app-jellyfin');
		expect(deriveSubvolumeName('nextcloud_2')).toBe('app-nextcloud_2');
	});

	it('sanitises dots and capitals instead of rejecting them', () => {
		// A new app name cannot carry these, but an app created by an older
		// release can, and the derivation must stay total.
		expect(sanitizeSubvolumeName('My.App')).toBe('my-app');
		expect(deriveSubvolumeName('My.App')).toBe('app-my-app');
		expect(deriveSubvolumeName('UPPER')).toBe('app-upper');
		expect(deriveSubvolumeName('Nextcloud 2')).toBe('app-nextcloud-2');
	});

	it('collapses separators and never starts or ends with one', () => {
		expect(sanitizeSubvolumeName('a--b')).toBe('a-b');
		expect(sanitizeSubvolumeName('...')).toBe('');
		expect(deriveSubvolumeName('')).toBe('app-app');
		expect(deriveSubvolumeName('   ')).toBe('app-app');
	});

	it('always produces a name the engine accepts, and never one longer than its bound', () => {
		for (const app of ['jellyfin', 'My.App', 'Nextcloud 2', 'UPPER', 'x'.repeat(400)]) {
			const name = deriveSubvolumeName(app);
			expect(name.length).toBeLessThanOrEqual(200);
			expect(validateSubvolumeName(name), `${app} -> ${name}`).toBeNull();
		}
	});
});

describe('subvolume name validation', () => {
	it('accepts the shape the engine accepts', () => {
		for (const name of ['data', 'app-jellyfin', 'a.b_c-1', '0app']) {
			expect(validateSubvolumeName(name)).toBeNull();
		}
	});

	it('refuses everything the engine refuses', () => {
		expect(validateSubvolumeName('')).toBe('name_empty');
		expect(validateSubvolumeName('x'.repeat(201))).toBe('name_too_long');
		expect(validateSubvolumeName('App')).toBe('name_leading_separator');
		expect(validateSubvolumeName('.hidden')).toBe('name_leading_separator');
		expect(validateSubvolumeName('-leading')).toBe('name_leading_separator');
		expect(validateSubvolumeName('a/b')).toBe('name_characters');
		expect(validateSubvolumeName('data@snap')).toBe('name_characters');
		expect(validateSubvolumeName('with space')).toBe('name_characters');
		expect(validateSubvolumeName(' app')).toBe('name_characters');
	});

	it('maps every failure to a catalog key', () => {
		const keys = Object.values(SUBVOLUME_NAME_ERROR_KEYS);
		expect(new Set(keys).size).toBe(keys.length);
		for (const key of keys) {
			expect(catalogs.en[key], key).toBeTruthy();
			expect(catalogs['zh-CN'][key], key).toMatch(/[\u4e00-\u9fff]/);
		}
	});
});

describe('quota validation', () => {
	it('treats an empty field as "no limit"', () => {
		expect(validateQuotaGib('')).toBeNull();
		expect(validateQuotaGib('  ')).toBeNull();
		expect(quotaBytes('')).toBeNull();
	});

	it('converts whole GiB to bytes', () => {
		expect(validateQuotaGib('10')).toBeNull();
		expect(quotaBytes('10')).toBe(10 * 1024 ** 3);
		expect(quotaBytes('1')).toBe(1024 ** 3);
	});

	it('refuses zero, negatives, fractions and anything beyond the engine ceiling', () => {
		for (const value of ['0', '-1', '1.5', 'ten', '1e9']) {
			expect(validateQuotaGib(value), value).toBe('quota_range');
			expect(quotaBytes(value), value).toBeNull();
		}
		expect(validateQuotaGib(String(MAX_QUOTA_GIB))).toBeNull();
		expect(validateQuotaGib(String(MAX_QUOTA_GIB + 1))).toBe('quota_range');
	});

	it('has a catalog key of its own', () => {
		expect(catalogs.en[QUOTA_ERROR_KEY]).toBeTruthy();
		expect(catalogs['zh-CN'][QUOTA_ERROR_KEY]).toMatch(/[\u4e00-\u9fff]/);
	});
});

describe('retention validation', () => {
	it('accepts the documented default rule', () => {
		expect(validateRetention(draft().retention)).toBeNull();
	});

	it('refuses a rule that would keep nothing', () => {
		const empty = draft({
			retention: { keepLast: '0', keepDaily: '0', keepWeekly: '0', keepMonthly: '0' }
		});
		expect(validateRetention(empty.retention)).toBe('retention_nothing');
		// An empty field counts as zero, so this is the same rule.
		const blank = draft({
			retention: { keepLast: '', keepDaily: '', keepWeekly: '', keepMonthly: '' }
		});
		expect(validateRetention(blank.retention)).toBe('retention_nothing');
		// Any live bucket satisfies it.
		const monthly = draft({
			retention: { keepLast: '0', keepDaily: '0', keepWeekly: '0', keepMonthly: '6' }
		});
		expect(validateRetention(monthly.retention)).toBeNull();
	});

	it('refuses out-of-range or non-numeric counts', () => {
		expect(validateRetention(draft({ retention: { keepLast: '1001' } }).retention)).toBe(
			'retention_range'
		);
		expect(validateRetention(draft({ retention: { keepDaily: '1001' } }).retention)).toBe(
			'retention_range'
		);
		expect(validateRetention(draft({ retention: { keepWeekly: 'x' } }).retention)).toBe(
			'retention_range'
		);
	});

	it('has catalog keys for both failures', () => {
		for (const key of [RETENTION_RANGE_KEY, RETENTION_NOTHING_KEY]) {
			expect(catalogs.en[key], key).toBeTruthy();
			expect(catalogs['zh-CN'][key], key).toMatch(/[\u4e00-\u9fff]/);
		}
	});
});

describe('draft validation', () => {
	it('says nothing when dedicated storage is off', () => {
		const off = emptyProvisioningDraft();
		expect(provisioningActive(off)).toBe(false);
		expect(provisioningErrors(off, 'jellyfin')).toEqual({});
		expect(hasProvisioningErrors(provisioningErrors(off, 'jellyfin'))).toBe(false);
	});

	it('accepts a complete draft with the derived name', () => {
		const complete = draft();
		expect(hasProvisioningErrors(provisioningErrors(complete, 'My.App'))).toBe(false);
	});

	it('names every problem at once', () => {
		const broken = draft({
			subvolume: { name: 'bad Name', quotaGib: '0' },
			retention: { keepLast: '0', keepDaily: '0', keepWeekly: '0', keepMonthly: '0' },
			schedule: { enabled: true, schedule: 'daily 3:30' }
		});
		const errors = provisioningErrors(broken, 'jellyfin');
		expect(errors.name).toBe(SUBVOLUME_NAME_ERROR_KEYS.name_characters);
		expect(errors.quota).toBe(QUOTA_ERROR_KEY);
		expect(errors.retention).toBe(RETENTION_NOTHING_KEY);
		// A malformed schedule reuses the scheduler's own message key.
		expect(errors.schedule).toBe('scheduler.error.scheduleTime');
		expect(hasProvisioningErrors(errors)).toBe(true);
	});

	it('ignores retention and schedule while their switches are off', () => {
		const disabled = draft({
			retention: { enabled: false, keepLast: '0', keepDaily: '0', keepWeekly: '0', keepMonthly: '0' },
			schedule: { enabled: false, schedule: 'nonsense' }
		});
		expect(provisioningErrors(disabled, 'jellyfin')).toEqual({});
	});
});

describe('request body', () => {
	it('is empty for a plain install, so older engines are unaffected', () => {
		expect(provisioningBody(emptyProvisioningDraft(), 'jellyfin')).toEqual({});
	});

	it('sends the derived name and the quota in bytes', () => {
		const body = provisioningBody(
			draft({ subvolume: { quotaGib: '10' }, retention: { enabled: false } }),
			'My.App'
		);
		expect(body.subvolume).toEqual({ create: true, name: 'app-my-app', quota_bytes: 10 * 1024 ** 3 });
		expect(body.snapshot_policy).toBeUndefined();
		expect(body.scheduled_snapshot).toBeUndefined();
	});

	it('lets the engine derive the name when the field is left empty', () => {
		const body = provisioningBody(draft(), 'jellyfin');
		expect(body.subvolume?.name).toBe('app-jellyfin');
	});

	it('sends the retention rule with zero buckets omitted', () => {
		const body = provisioningBody(
			draft({ retention: { keepLast: '7', keepDaily: '7', keepWeekly: '0', keepMonthly: '6' } }),
			'jellyfin'
		);
		expect(body.snapshot_policy).toEqual({ keep_last: 7, keep_daily: 7, keep_monthly: 6 });
		expect(body.snapshot_policy).not.toHaveProperty('keep_weekly');
	});

	it('sends the schedule when it is switched on', () => {
		const body = provisioningBody(
			draft({ schedule: { enabled: true, schedule: '  daily 03:30 ' } }),
			'jellyfin'
		);
		expect(body.scheduled_snapshot).toEqual({ schedule: 'daily 03:30' });
	});
});

describe('pre-create summary', () => {
	it('is absent for a plain install', () => {
		const t = translator();
		expect(provisioningSummary(emptyProvisioningDraft(), 'jellyfin', t.t)).toBeNull();
		expect(t.keys.size).toBe(0);
	});

	it('shapes the subvolume, quota, rule and schedule', () => {
		const t = translator();
		const summary = provisioningSummary(
			draft({
				subvolume: { quotaGib: '25' },
				retention: { keepLast: '7', keepDaily: '7', keepWeekly: '4', keepMonthly: '0' },
				schedule: { enabled: true, schedule: 'daily 03:30' }
			}),
			'My.App',
			t.t
		);
		expect(summary).not.toBeNull();
		expect(summary?.subvolume).toBe('app-my-app');
		expect(summary?.quotaGiB).toBe(25);
		expect(summary?.retention).toBe('apps.templates.provisioning.retentionRule');
		expect(summary?.schedule).toBe('daily 03:30');
		// The rule is built from one key, with "off" for a disabled bucket.
		expect(t.keys).toEqual(
			new Set(['apps.templates.provisioning.retentionRule', 'snapshots.policy.off'])
		);
	});

	it('shows the explicit name instead of the derived one', () => {
		const t = translator();
		const summary = provisioningSummary(draft({ subvolume: { name: 'app-cinema' } }), 'jellyfin', t.t);
		expect(summary?.subvolume).toBe('app-cinema');
	});

	it('renders the retention rule in both locales', () => {
		const rule = draft({
			retention: { keepLast: '7', keepDaily: '7', keepWeekly: '4', keepMonthly: '0' }
		}).retention;
		expect(retentionRule(rule, (key, params) => i18n.t(key, params))).toBe(
			'7 latest · 7 daily · 4 weekly · off monthly'
		);
		i18n.set('zh-CN');
		const chinese = retentionRule(rule, (key, params) => i18n.t(key, params));
		expect(chinese).not.toContain('latest');
		expect(chinese).toMatch(/[\u4e00-\u9fff]/);
	});
});

describe('install toast', () => {
	it('names the app only for a plain install', () => {
		const t = translator();
		expect(installToast({ name: 'cinema' }, 'cinema', t.t)).toBe('apps.templates.toastInstalled');
		expect(t.keys).toEqual(new Set(['apps.templates.toastInstalled']));
	});

	it('names the subvolume when one was provisioned', () => {
		const t = translator();
		const toast = installToast(
			{ name: 'cinema', provisioning: { subvolume: 'app-cinema' } },
			'cinema',
			t.t
		);
		expect(toast).toBe('apps.templates.toastProvisioned');
		expect(t.keys).toEqual(new Set(['apps.templates.toastProvisioned']));
	});

	it('falls back to the typed name when the engine answers without one', () => {
		expect(installToast(null, 'typed', (key) => key)).toBe('apps.templates.toastInstalled');
	});

	it('has both toast sentences in both locales', () => {
		for (const key of ['apps.templates.toastInstalled', 'apps.templates.toastProvisioned']) {
			expect(catalogs.en[key], key).toBeTruthy();
			expect(catalogs['zh-CN'][key], key).toMatch(/[\u4e00-\u9fff]/);
		}
	});
});
