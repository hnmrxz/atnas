/**
 * Tests for the "needs attention" aggregation.
 *
 * The module is pure, so these are the *real* tests: every rule fires and stays
 * silent, every threshold is pinned on both sides, and the ranking/folding is
 * arithmetic rather than markup. The component test (`components/dashboard/
 * attention-panel.test.ts`) only proves the catalog binding and the rendered
 * states.
 */

import { describe, expect, test } from 'vitest';
import {
	ATTENTION_ROUTE_LABEL_KEY,
	ATTENTION_ROUTES,
	ATTENTION_SOURCE_LABEL_KEY,
	ATTENTION_SOURCE_ORDER,
	ATTENTION_VISIBLE_LIMIT,
	BACKUP_VERIFICATION_STALE_DAYS,
	CERTIFICATE_EXPIRY_WARNING_DAYS,
	DISK_TEMPERATURE_WARNING_C,
	FILESYSTEM_USAGE_WARNING_PERCENT,
	SMART_ATTRIBUTE_RAW_THRESHOLD,
	ageInDays,
	attentionHref,
	buildAttention,
	collapseAttention,
	diskKind,
	failingSmartAttribute,
	filesystemUsagePercent,
	formatSourceList,
	rankAttention,
	type AttentionItem,
	type AttentionSources,
	type AttentionSourceId
} from './attention';
import { catalogs } from './i18n/catalogs';
import { flattenNavigation, resolveNavigation } from './navigation';
import type {
	ActiveAlert,
	BackupScheduleEntry,
	BackupVerificationRecord,
	DiskHealth,
	Filesystem,
	Operation,
	UpdateInfo
} from './types';
import type { HostTlsStatus } from './tls-status';

// ── fixtures ───────────────────────────────────────────────────────────────

/** Fixed clock: 2026-12-11T00:00:00Z, so staleness is deterministic. */
const NOW = Date.UTC(2026, 11, 11, 0, 0, 0) / 1000;

function daysAgo(days: number): string {
	return new Date((NOW - days * 86_400) * 1000).toISOString();
}

function disk(overrides: Partial<DiskHealth> = {}): DiskHealth {
	return {
		device: '/dev/sda',
		model: 'WD40EFRX',
		serial: 'SN0001',
		firmware: '82.00A82',
		capacity_bytes: 4_000_787_030_016,
		temperature_c: 40,
		power_on_hours: 12_000,
		health_passed: true,
		smart_status: 'PASSED',
		rotational: true,
		attributes: [],
		...overrides
	};
}

function attribute(id: number, raw: number, overrides: Partial<DiskHealth['attributes'][number]> = {}) {
	return {
		id,
		name: `attr-${id}`,
		value: 100,
		worst: 100,
		threshold: 0,
		raw_value: raw,
		failing: false,
		...overrides
	};
}

function filesystem(overrides: Partial<Filesystem> = {}): Filesystem {
	return {
		name: 'pool1',
		uuid: 'uuid-pool1',
		devices: [],
		mount_point: '/fs/pool1',
		mounted: true,
		total_bytes: 1_000,
		used_bytes: 400,
		available_bytes: 600,
		options: {},
		...overrides
	} as Filesystem;
}

function verification(overrides: Partial<BackupVerificationRecord> = {}): BackupVerificationRecord {
	return {
		verified_at: daysAgo(3),
		state: 'verified',
		sample: false,
		snapshot_id: 'snap-1',
		files_in_snapshot: 100,
		files_sampled: 100,
		files_compared: 100,
		files_matched: 100,
		files_mismatched: 0,
		bytes_verified: 1_000,
		summary: 'Compared 100 of 100 files; all matched.',
		...overrides
	};
}

function scheduleEntry(overrides: Partial<BackupScheduleEntry> = {}): BackupScheduleEntry {
	return {
		profile_id: 'profile-1',
		profile_name: 'Nightly',
		schedule: '*-*-* 03:00:00',
		next_run_at: null,
		schedule_error: null,
		last_run: {
			timestamp: daysAgo(1),
			success: true,
			message: 'ok',
			duration_secs: 120,
			bytes_added: 1_000,
			files_new: 10,
			files_changed: 2,
			snapshot_id: 'snap-1',
			verification: verification()
		},
		...overrides
	};
}

function operation(overrides: Partial<Operation> = {}): Operation {
	return {
		kind: 'scrub',
		fs: 'pool1',
		target: null,
		state: 'idle',
		progress_percent: null,
		last_run_at: NOW - 86_400,
		last_duration_secs: 60,
		last_outcome: 'ok',
		detail: 'Last scrub finished cleanly',
		control: 'start',
		...overrides
	};
}

function certificate(overrides: Partial<HostTlsStatus> = {}): HostTlsStatus {
	return {
		host: 'atnas.example.com',
		state: 'active',
		expires_in_days: 120,
		...overrides
	};
}

function updateInfo(overrides: Partial<UpdateInfo> = {}): UpdateInfo {
	return {
		current_version: '1.0.0',
		latest_version: null,
		update_available: false,
		channel: 'mild',
		last_attempt: null,
		error: null,
		inputs: null,
		...overrides
	};
}

function activeAlert(overrides: Partial<ActiveAlert> = {}): ActiveAlert {
	return {
		rule_id: 'fs-usage-warn',
		rule_name: 'Filesystem usage warning',
		severity: 'warning',
		metric: 'fs_usage_percent',
		message: 'pool1 usage at 83.0% (threshold: 80%)',
		current_value: 83,
		threshold: 80,
		source: 'pool1',
		instance_id: 'instance-1',
		acknowledged: false,
		acknowledged_at: null,
		acknowledged_by: null,
		...overrides
	};
}

/** Every source healthy: one verified backup, a clean scrub, a cool disk, a
 *  half-full pool, a long-lived certificate, no update, no alerts. */
function healthySources(): AttentionSources {
	return {
		backupVerification: { data: [scheduleEntry()], error: null },
		operations: { data: [operation()], error: null },
		disks: { data: [disk()], error: null },
		filesystems: { data: [filesystem()], error: null },
		certificates: { data: [certificate()], error: null },
		update: { data: [updateInfo()], error: null },
		alerts: { data: [], error: null }
	};
}

function model(sources: AttentionSources, now = NOW) {
	return buildAttention(sources, { now });
}

function ids(sources: AttentionSources, now = NOW): string[] {
	return model(sources, now).items.map((item) => item.id);
}

function severities(sources: AttentionSources, now = NOW): string[] {
	return model(sources, now).items.map((item) => item.severity);
}

/** The whole module's key surface, collected from a snapshot where every rule fires. */
function everyRuleKeySnapshot(): AttentionSources {
	return {
		backupVerification: {
			data: [
				scheduleEntry({
					profile_id: 'failed',
					last_run: {
						...scheduleEntry().last_run!,
						verification: verification({ state: 'failed', files_mismatched: 3 })
					}
				}),
				scheduleEntry({
					profile_id: 'never',
					last_run: { ...scheduleEntry().last_run!, verification: null }
				}),
				scheduleEntry({
					profile_id: 'stale',
					last_run: {
						...scheduleEntry().last_run!,
						verification: verification({ verified_at: daysAgo(60) })
					}
				}),
				scheduleEntry({
					profile_id: 'staleOne',
					last_run: {
						...scheduleEntry().last_run!,
						verification: verification({ verified_at: daysAgo(31) })
					}
				})
			],
			error: null
		},
		operations: {
			data: [
				operation({ fs: 'poolErrors', last_outcome: 'errors' }),
				operation({ fs: 'poolFailed', last_outcome: 'failed' }),
				operation({ fs: 'poolNever', last_outcome: null, last_run_at: null })
			],
			error: null
		},
		disks: {
			data: [
				disk({ device: '/dev/sdb', health_passed: false, smart_status: 'FAILED' }),
				disk({
					device: '/dev/sdc',
					attributes: [attribute(5, 8, { name: 'Reallocated_Sector_Ct' })]
				}),
				disk({ device: '/dev/sdd', temperature_c: 61 })
			],
			error: null
		},
		filesystems: {
			data: [filesystem({ name: 'poolFull', used_bytes: 900, available_bytes: 100 })],
			error: null
		},
		certificates: {
			data: [
				certificate({ host: 'expired.example.com', state: 'expired', expires_in_days: -2 }),
				certificate({ host: 'soon.example.com', state: 'expiring', expires_in_days: 12 }),
				certificate({ host: 'today.example.com', state: 'expiring', expires_in_days: 0 }),
				certificate({ host: 'tomorrow.example.com', state: 'expiring', expires_in_days: 1 })
			],
			error: null
		},
		update: {
			data: [updateInfo({ update_available: true, latest_version: '1.2.0' })],
			error: null
		},
		alerts: { data: [activeAlert()], error: null }
	};
}

// ── the quiet case ─────────────────────────────────────────────────────────

describe('a healthy system', () => {
	test('produces zero items and reports every source as answered', () => {
		const result = model(healthySources());

		expect(result.items).toEqual([]);
		expect(result.counts).toEqual({ critical: 0, warning: 0, info: 0 });
		expect(result.visible).toEqual([]);
		expect(result.hidden).toBe(0);
		expect(result.answered).toEqual([...ATTENTION_SOURCE_ORDER]);
		expect(result.failed).toEqual([]);
		expect(result.absent).toEqual([]);
		expect(result.allUnknown).toBe(false);
	});

	test('an empty snapshot set is "unknown", not "remembered as calm"', () => {
		const result = model({});

		expect(result.items).toEqual([]);
		expect(result.allUnknown).toBe(true);
		expect(result.answered).toEqual([]);
		expect(result.absent).toEqual([...ATTENTION_SOURCE_ORDER]);
	});
});

// ── one rule at a time: fires when it should, silent when it should not ────

describe('backup verification', () => {
	const withVerification = (value: BackupVerificationRecord | null) => ({
		backupVerification: {
			data: [
				scheduleEntry({
					last_run: { ...scheduleEntry().last_run!, verification: value }
				})
			],
			error: null
		}
	});

	test('a failed verdict is critical and carries the engine summary verbatim', () => {
		const result = model(
			withVerification(verification({ state: 'failed', files_mismatched: 4 }))
		);

		expect(result.items).toHaveLength(1);
		expect(result.items[0].severity).toBe('critical');
		expect(result.items[0].id).toBe('backupVerification:profile-1:failed');
		expect(result.items[0].titleKey).toBe('dashboard.attention.item.verifyFailed.title');
		expect(result.items[0].titleParams).toEqual({ profile: 'Nightly' });
		expect(result.items[0].detailText).toContain('Compared 100 of 100 files');
		expect(result.items[0].detailKey).toBeNull();
	});

	test('a never-verified backup is a warning, and is NOT the same item as a stale one', () => {
		const never = model(withVerification(null));
		const stale = model(withVerification(verification({ verified_at: daysAgo(60) })));

		expect(severities(withVerification(null))).toEqual(['warning']);
		expect(never.items[0].id).toBe('backupVerification:profile-1:never');
		expect(never.items[0].titleKey).toBe('dashboard.attention.item.neverVerified.title');

		expect(severities(withVerification(verification({ verified_at: daysAgo(60) })))).toEqual([
			'warning'
		]);
		expect(stale.items[0].id).toBe('backupVerification:profile-1:stale');
		expect(stale.items[0].titleKey).toBe('dashboard.attention.item.verifyStale.title');

		// The two rules cannot collapse into one: "nothing was ever proven" and
		// "nothing was proven for two months" are different problems.
		expect(never.items[0].id).not.toBe(stale.items[0].id);
	});

	test('the stale detail states how many days ago', () => {
		const many = model(withVerification(verification({ verified_at: daysAgo(45) })));

		expect(many.items[0].detailKey).toBe('dashboard.attention.item.verifyStale.detail');
		expect(many.items[0].detailParams.days).toBe(45);
	});

	test('a profile that has never run says nothing — that is the first-run card, not attention', () => {
		expect(
			ids({ backupVerification: { data: [scheduleEntry({ last_run: null })], error: null } })
		).toEqual([]);
	});

	test('stale boundary: exactly 30 days is silent, 31 days is stale', () => {
		expect(BACKUP_VERIFICATION_STALE_DAYS).toBe(30);
		expect(
			ids(withVerification(verification({ verified_at: daysAgo(30) })))
		).toEqual([]);
		expect(
			ids(withVerification(verification({ verified_at: daysAgo(31) })))
		).toEqual(['backupVerification:profile-1:stale']);
	});

	test('an unparseable verification stamp is not silently rendered as stale', () => {
		expect(ids(withVerification(verification({ verified_at: 'not a date' })))).toEqual([]);
	});

	test('a clock-skewed future stamp is not stale either', () => {
		expect(ids(withVerification(verification({ verified_at: daysAgo(-5) })))).toEqual([]);
	});
});

describe('scrub and reconcile', () => {
	const withScrub = (overrides: Partial<Operation>) => ({
		operations: { data: [operation(overrides)], error: null }
	});

	test('a scrub that found uncorrected errors is critical', () => {
		const result = model(withScrub({ last_outcome: 'uncorrected', detail: 'found 3 errors' }));

		expect(result.items).toHaveLength(1);
		expect(result.items[0].severity).toBe('critical');
		expect(result.items[0].id).toBe('operations:scrub:pool1:errors');
		expect(result.items[0].detailText).toBe('found 3 errors');
		expect(attentionHref(result.items[0].destination)).toBe('/operations');
	});

	test('a legacy `errors` verdict is critical too', () => {
		expect(severities(withScrub({ last_outcome: 'errors' }))).toEqual(['critical']);
	});

	test('a scrub that could not finish is a warning, not a corruption verdict', () => {
		for (const outcome of ['failed', 'failed_corrected', 'failed_uncorrected'] as const) {
			expect(severities(withScrub({ last_outcome: outcome }))).toEqual(['warning']);
		}
	});

	test('a clean scrub stays silent, and so does a cancelled one', () => {
		expect(ids(withScrub({ last_outcome: 'ok' }))).toEqual([]);
		expect(ids(withScrub({ last_outcome: 'cancelled' }))).toEqual([]);
	});

	test('errors that were corrected stay silent — the pool is consistent again', () => {
		expect(ids(withScrub({ last_outcome: 'corrected' }))).toEqual([]);
	});

	test('a scrub that has never run is info, once per filesystem', () => {
		const result = model({
			operations: {
				data: [
					operation({ fs: 'pool1', last_outcome: null, last_run_at: null }),
					operation({ fs: 'pool2', last_outcome: null, last_run_at: null }),
					operation({ fs: 'pool3', last_outcome: 'ok' })
				],
				error: null
			}
		});

		expect(result.items.map((item) => item.severity)).toEqual(['info', 'info']);
		expect(result.items.map((item) => item.titleParams.filesystem)).toEqual(['pool1', 'pool2']);
	});

	test('reconcile rows carry no typed verdict, so they contribute nothing', () => {
		expect(
			ids({
				operations: {
					data: [operation({ kind: 'reconcile', state: 'paused', last_outcome: null, last_run_at: null })],
					error: null
				}
			})
		).toEqual([]);
	});
});

describe('disk health', () => {
	const withDisks = (...disks: DiskHealth[]) => ({ disks: { data: disks, error: null } });

	test('a failed SMART health check is critical', () => {
		const result = model(withDisks(disk({ health_passed: false, smart_status: 'FAILED' })));

		expect(result.items).toHaveLength(1);
		expect(result.items[0].severity).toBe('critical');
		expect(result.items[0].titleKey).toBe('dashboard.attention.item.smartFailed.title');
		expect(result.items[0].detailParams).toEqual({ status: 'FAILED' });
		expect(attentionHref(result.items[0].destination)).toBe('/disks');
	});

	test('a drive with unreadable SMART is not reported as failing', () => {
		// The engine's own rule: "no data" is not "FAILED", and firing on it would
		// light up every drive behind a controller smartctl cannot pass through.
		expect(
			ids(withDisks(disk({ smart_status: 'UNAVAILABLE', health_passed: false })))
		).toEqual([]);
	});

	test('elevated reallocated sectors are critical and name the attribute', () => {
		const result = model(
			withDisks(disk({ attributes: [attribute(5, 12, { name: 'Reallocated_Sector_Ct' })] }))
		);

		expect(result.items).toHaveLength(1);
		expect(result.items[0].severity).toBe('critical');
		expect(result.items[0].titleKey).toBe('dashboard.attention.item.smartAttribute.title');
		expect(result.items[0].detailParams).toEqual({
			attribute: 'Reallocated_Sector_Ct',
			value: 12
		});
	});

	test('SMART attribute boundary: raw 0 is silent, raw 1 fires', () => {
		expect(SMART_ATTRIBUTE_RAW_THRESHOLD).toBe(0);
		expect(ids(withDisks(disk({ attributes: [attribute(5, 0)] })))).toEqual([]);
		expect(ids(withDisks(disk({ attributes: [attribute(5, 1)] })))).toEqual([
			'disks:/dev/sda:attribute'
		]);
	});

	test('a non-critical attribute with a huge raw value stays silent', () => {
		// Power-on hours (id 9) is enormous on every healthy drive.
		expect(ids(withDisks(disk({ attributes: [attribute(9, 99_999)] })))).toEqual([]);
	});

	test('the critical-attribute rule is for spinning disks only', () => {
		// #503: those ids are cumulative, benign counters on SSDs.
		expect(
			ids(withDisks(disk({ rotational: false, attributes: [attribute(5, 12)] })))
		).toEqual([]);
		// An attribute the drive itself flags counts on any drive kind.
		expect(
			ids(withDisks(disk({ rotational: false, attributes: [attribute(202, 9, { failing: true })] })))
		).toEqual(['disks:/dev/sda:attribute']);
	});

	test('a drive says one thing about its health, not one per bad attribute', () => {
		const result = model(
			withDisks(
				disk({
					attributes: [
						attribute(5, 12),
						attribute(197, 4),
						attribute(198, 2)
					]
				})
			)
		);

		expect(result.items).toHaveLength(1);
	});

	test('overall health wins over an attribute on the same drive', () => {
		const result = model(
			withDisks(disk({ health_passed: false, attributes: [attribute(5, 12)] }))
		);

		expect(result.items).toHaveLength(1);
		expect(result.items[0].titleKey).toBe('dashboard.attention.item.smartFailed.title');
	});

	test('a hot HDD is a warning using the injected temperature formatter', () => {
		const result = buildAttention(withDisks(disk({ temperature_c: 61 })), {
			now: NOW,
			formatTemperature: (celsius) => `${celsius}C-custom`
		});

		expect(result.items).toHaveLength(1);
		expect(result.items[0].severity).toBe('warning');
		expect(result.items[0].titleKey).toBe('dashboard.attention.item.diskHot.title');
		expect(result.items[0].detailParams).toEqual({
			temperature: '61C-custom',
			threshold: '50C-custom'
		});
	});

	test('temperature boundaries per drive kind: at the limit is silent, one above fires', () => {
		const cases: { kind: DiskHealth; limit: number }[] = [
			{ kind: disk({ rotational: true }), limit: DISK_TEMPERATURE_WARNING_C.hdd },
			{ kind: disk({ rotational: false }), limit: DISK_TEMPERATURE_WARNING_C.ssd },
			{ kind: disk({ native_interface: 'nvme', nvme: {} as DiskHealth['nvme'] }), limit: DISK_TEMPERATURE_WARNING_C.nvme }
		];

		for (const { kind, limit } of cases) {
			expect(diskKind(kind)).toBe(
				kind.native_interface === 'nvme' ? 'nvme' : kind.rotational === false ? 'ssd' : 'hdd'
			);
			expect(ids(withDisks({ ...kind, temperature_c: limit }))).toEqual([]);
			expect(ids(withDisks({ ...kind, temperature_c: limit + 1 }))).toEqual([
				'disks:/dev/sda:temperature'
			]);
		}
	});

	test('a drive with no rotation rate gets the strictest (HDD) limit', () => {
		expect(diskKind(disk({ rotational: null }))).toBe('hdd');
		expect(diskKind(disk({ rotational: undefined }))).toBe('hdd');
	});

	test('a spun-down drive is not hot: its temperature predates the spin-down', () => {
		expect(ids(withDisks(disk({ temperature_c: 90, standby: true })))).toEqual([]);
		// Health is still judged on a standby drive.
		expect(severities(withDisks(disk({ health_passed: false, standby: true })))).toEqual([
			'critical'
		]);
	});

	test('a missing temperature reading is not a temperature problem', () => {
		expect(ids(withDisks(disk({ temperature_c: null })))).toEqual([]);
	});

	test('two drives behind one controller keep separate items', () => {
		const result = model({
			disks: {
				data: [
					disk({ device: '/dev/sda', transport: 'megaraid,0', health_passed: false }),
					disk({ device: '/dev/sda', transport: 'megaraid,1', health_passed: false })
				],
				error: null
			}
		});

		expect(result.items).toHaveLength(2);
		expect(new Set(result.items.map((item) => item.id)).size).toBe(2);
	});

	test('failingSmartAttribute picks the first critical attribute and ignores UNAVAILABLE', () => {
		expect(
			failingSmartAttribute(
				disk({ smart_status: 'UNAVAILABLE', attributes: [attribute(5, 100)] })
			)
		).toBeNull();
		expect(
			failingSmartAttribute(disk({ attributes: [attribute(5, 3, { name: 'Reallocated' })] }))
		).toEqual({ attribute: 'Reallocated', value: 3 });
	});
});

describe('filesystem capacity', () => {
	const withFilesystem = (overrides: Partial<Filesystem>) => ({
		filesystems: { data: [filesystem(overrides)], error: null }
	});

	test('usage above the threshold is a warning that names the pool and the number', () => {
		const result = model(withFilesystem({ used_bytes: 850, available_bytes: 150 }));

		expect(result.items).toHaveLength(1);
		expect(result.items[0].severity).toBe('warning');
		expect(result.items[0].titleParams).toEqual({ filesystem: 'pool1', percent: 85 });
		expect(result.items[0].detailParams).toEqual({ percent: 15 });
		expect(attentionHref(result.items[0].destination)).toBe('/filesystems');
	});

	test('threshold boundary: exactly 80% is silent, 81% fires', () => {
		expect(FILESYSTEM_USAGE_WARNING_PERCENT).toBe(80);
		// The rule compares the integer the row prints, so a pool that reads
		// "80% full" never sits above a limit of 80.
		expect(ids(withFilesystem({ used_bytes: 800, available_bytes: 200 }))).toEqual([]);
		expect(ids(withFilesystem({ used_bytes: 810, available_bytes: 190 }))).toEqual([
			'filesystems:pool1:usage'
		]);
	});

	test('one percentage point either side of the threshold', () => {
		expect(ids(withFilesystem({ used_bytes: 790, available_bytes: 210 }))).toEqual([]);
		expect(ids(withFilesystem({ used_bytes: 810, available_bytes: 190 }))).toEqual([
			'filesystems:pool1:usage'
		]);
		// 80.1% rounds to the 80 the row would print, so it stays silent: the
		// comparison and the sentence always agree on which side of the line it is.
		expect(ids(withFilesystem({ used_bytes: 801, available_bytes: 199 }))).toEqual([]);
	});

	test('an unmounted pool has no meaningful usage and says nothing', () => {
		expect(ids(withFilesystem({ mounted: false, used_bytes: 999, available_bytes: 1 }))).toEqual(
			[]
		);
	});

	test('a pool whose capacity is unknown says nothing rather than 100%', () => {
		expect(ids(withFilesystem({ used_bytes: 0, available_bytes: 0 }))).toEqual([]);
		expect(filesystemUsagePercent(filesystem({ mounted: false }))).toBeNull();
		expect(filesystemUsagePercent(filesystem({ used_bytes: 0, available_bytes: 0 }))).toBeNull();
	});

	test('filesystemUsagePercent uses used+available, the space an operator can fill', () => {
		// Deliberately not `total_bytes`: bcachefs reserves for metadata.
		expect(
			filesystemUsagePercent(
				filesystem({ total_bytes: 4_000, used_bytes: 250, available_bytes: 750 })
			)
		).toBe(25);
	});
});

describe('certificates', () => {
	const withCert = (...statuses: HostTlsStatus[]) => ({
		certificates: { data: statuses, error: null }
	});

	test('an expired certificate is critical', () => {
		const result = model(withCert(certificate({ state: 'expired', expires_in_days: -3 })));

		expect(result.items).toHaveLength(1);
		expect(result.items[0].severity).toBe('critical');
		expect(result.items[0].titleKey).toBe('dashboard.attention.item.certificateExpired.title');
		expect(result.items[0].titleParams).toEqual({ host: 'atnas.example.com' });
		expect(attentionHref(result.items[0].destination)).toBe('/tls');
	});

	test('expiry boundary: 30 days warns, 31 is silent, 0 warns, -1 is critical', () => {
		expect(CERTIFICATE_EXPIRY_WARNING_DAYS).toBe(30);
		expect(severities(withCert(certificate({ expires_in_days: 30 })))).toEqual(['warning']);
		expect(ids(withCert(certificate({ expires_in_days: 31 })))).toEqual([]);
		expect(severities(withCert(certificate({ expires_in_days: 0 })))).toEqual(['warning']);
		expect(severities(withCert(certificate({ expires_in_days: -1 })))).toEqual(['critical']);
	});

	test('the sentence changes at 0 and 1 days instead of saying "in 0 days"', () => {
		const keys = [0, 1, 2].map(
			(days) => model(withCert(certificate({ expires_in_days: days }))).items[0].titleKey
		);

		expect(keys).toEqual([
			'dashboard.attention.item.certificateExpiresToday.title',
			'dashboard.attention.item.certificateExpires.titleOne',
			'dashboard.attention.item.certificateExpires.title'
		]);
	});

	test('a host without a certificate reading is not judged', () => {
		expect(ids(withCert(certificate({ state: 'pending', expires_in_days: undefined })))).toEqual(
			[]
		);
	});

	test('a failed issuance is left to the alerts source, not duplicated here', () => {
		// `certificate-renewal-failure` is a shipped critical alert rule; one
		// broken hostname must not read as two unrelated items.
		expect(ids(withCert(certificate({ state: 'failed', expires_in_days: undefined })))).toEqual(
			[]
		);
	});
});

describe('update availability', () => {
	test('an available update is info and lands on the version tab', () => {
		const result = model({
			update: { data: [updateInfo({ update_available: true, latest_version: '1.4.0' })], error: null }
		});

		expect(result.items).toHaveLength(1);
		expect(result.items[0].severity).toBe('info');
		expect(result.items[0].titleParams).toEqual({ version: '1.4.0' });
		expect(attentionHref(result.items[0].destination)).toBe('/update#version');
	});

	test('an unchecked or current box says nothing', () => {
		expect(ids({ update: { data: [updateInfo({ update_available: false })], error: null } })).toEqual(
			[]
		);
		expect(ids({ update: { data: [updateInfo({ update_available: null })], error: null } })).toEqual(
			[]
		);
	});

	test('a version-less availability still produces a complete sentence', () => {
		const result = model({
			update: { data: [updateInfo({ update_available: true, latest_version: null })], error: null }
		});

		expect(result.items[0].titleKey).toBe(
			'dashboard.attention.item.updateAvailable.titleUnknown'
		);
		expect(result.items[0].titleParams).toEqual({});
	});
});

describe('active alerts', () => {
	test('the severity the alert already carries is kept', () => {
		expect(severities({ alerts: { data: [activeAlert({ severity: 'warning' })], error: null } })).toEqual([
			'warning'
		]);
		expect(
			severities({ alerts: { data: [activeAlert({ severity: 'critical' })], error: null } })
		).toEqual(['critical']);
	});

	test('the message is shown verbatim and the rule name is the headline', () => {
		const result = model({ alerts: { data: [activeAlert()], error: null } });

		expect(result.items[0].titleParams).toEqual({ name: 'Filesystem usage warning' });
		expect(result.items[0].detailText).toBe('pool1 usage at 83.0% (threshold: 80%)');
		expect(attentionHref(result.items[0].destination)).toBe('/alerts');
	});

	test('an acknowledged alert is still a live problem, so it stays listed', () => {
		expect(
			ids({ alerts: { data: [activeAlert({ acknowledged: true })], error: null } })
		).toEqual(['alerts:instance-1']);
	});

	test('two occurrences of one rule keep separate ids', () => {
		const result = model({
			alerts: {
				data: [activeAlert({ instance_id: 'a' }), activeAlert({ instance_id: 'b' })],
				error: null
			}
		});

		expect(result.items.map((item) => item.id)).toEqual(['alerts:a', 'alerts:b']);
	});
});

// ── ranking and folding ────────────────────────────────────────────────────

describe('ranking', () => {
	test('critical, then warning, then info, whatever the source order', () => {
		const result = model(everyRuleKeySnapshot());
		const order = result.items.map((item) => item.severity);
		const ranks = order.map((severity) => ['critical', 'warning', 'info'].indexOf(severity));

		expect(ranks).toEqual([...ranks].sort((left, right) => left - right));
		expect(result.counts.critical).toBeGreaterThan(0);
		expect(result.counts.warning).toBeGreaterThan(0);
		expect(result.counts.info).toBeGreaterThan(0);
	});

	test('within one severity the rule order holds, and ids break every tie', () => {
		const items = rankAttention([
			{ ...item('zzz', 'critical', 'alerts'), id: 'zzz' },
			{ ...item('bbb', 'critical', 'disks'), id: 'bbb' },
			{ ...item('aaa', 'critical', 'disks'), id: 'aaa' },
			{ ...item('mmm', 'warning', 'disks'), id: 'mmm' }
		]);

		expect(items.map((entry) => entry.id)).toEqual(['aaa', 'bbb', 'zzz', 'mmm']);
	});

	test('the same snapshot always ranks identically (no reordering between polls)', () => {
		const first = ids(everyRuleKeySnapshot());
		const second = ids(everyRuleKeySnapshot());

		expect(second).toEqual(first);
		expect(new Set(first).size).toBe(first.length);
	});

	test('an item with an unknown severity sorts last rather than first', () => {
		const items = rankAttention([
			{ ...item('bogus', 'unknown' as AttentionItem['severity'], 'disks'), id: 'bogus' },
			{ ...item('real', 'info', 'disks'), id: 'real' }
		]);

		expect(items.map((entry) => entry.id)).toEqual(['real', 'bogus']);
	});
});

function item(
	id: string,
	severity: AttentionItem['severity'],
	source: AttentionSourceId
): AttentionItem {
	return {
		id,
		severity,
		source,
		titleKey: 'dashboard.attention.item.alert.title',
		titleParams: {},
		detailKey: null,
		detailParams: {},
		detailText: null,
		destination: { route: '/alerts' }
	};
}

/** `count` extra warnings on top of whatever the snapshot already yields. */
function withExtraAlerts(count: number): AttentionSources {
	return {
		alerts: {
			data: Array.from({ length: count }, (_, index) =>
				activeAlert({ instance_id: `extra-${index}`, severity: 'warning' })
			),
			error: null
		}
	};
}

describe('folding', () => {
	test('the limit is five rows, and nothing folds below it', () => {
		expect(ATTENTION_VISIBLE_LIMIT).toBe(5);

		const four = model(withExtraAlerts(4));
		expect(four.visible).toHaveLength(4);
		expect(four.hidden).toBe(0);

		const five = model(withExtraAlerts(5));
		expect(five.visible).toHaveLength(5);
		expect(five.hidden).toBe(0);
	});

	test('"and N more" counts every row not rendered', () => {
		const result = model(withExtraAlerts(8));

		expect(result.items).toHaveLength(8);
		expect(result.visible).toHaveLength(5);
		expect(result.hidden).toBe(3);
		expect(result.visible.length + result.hidden).toBe(result.items.length);
	});

	test('the counts cover the whole list, not just the visible rows', () => {
		const result = model(withExtraAlerts(9));

		expect(result.counts.warning).toBe(9);
	});

	test('the fold can only hide the least urgent end', () => {
		const result = model({ ...everyRuleKeySnapshot(), ...withExtraAlerts(6) });
		const hiddenItems = result.items.slice(result.visible.length);

		// Every hidden row is at least as low a severity as every visible one.
		const rank = (severity: string) => ['critical', 'warning', 'info'].indexOf(severity);
		for (const visible of result.visible) {
			for (const item of hiddenItems) {
				expect(rank(item.severity)).toBeGreaterThanOrEqual(rank(visible.severity));
			}
		}
	});

	test('collapseAttention is pure arithmetic, including degenerate limits', () => {
		const items = [item('a', 'info', 'disks'), item('b', 'info', 'disks')];

		expect(collapseAttention(items, 0)).toEqual({ visible: [], hidden: 2 });
		expect(collapseAttention(items, -3)).toEqual({ visible: [], hidden: 2 });
		expect(collapseAttention(items, 1.9)).toEqual({ visible: [items[0]], hidden: 1 });
		expect(collapseAttention([], 5)).toEqual({ visible: [], hidden: 0 });
	});
});

// ── source isolation ───────────────────────────────────────────────────────

describe('source isolation', () => {
	test('a missing source contributes nothing and is reported as absent', () => {
		const result = model({ disks: { data: [disk({ health_passed: false })], error: null } });

		expect(result.items.map((item) => item.source)).toEqual(['disks']);
		expect(result.answered).toEqual(['disks']);
		expect(result.absent).toEqual(
			ATTENTION_SOURCE_ORDER.filter((source) => source !== 'disks')
		);
		expect(result.failed).toEqual([]);
		expect(result.allUnknown).toBe(false);
	});

	test('an errored source with no data contributes nothing while the others still report', () => {
		const result = model({
			...healthySources(),
			disks: { data: null, error: 'Permission denied' },
			alerts: { data: [activeAlert({ severity: 'critical' })], error: null }
		});

		expect(result.failed).toEqual(['disks']);
		expect(result.items.map((item) => item.source)).toEqual(['alerts']);
		expect(result.items[0].severity).toBe('critical');
	});

	test('every source can fail without blanking the panel', () => {
		const result = model({
			backupVerification: { data: null, error: 'x' },
			operations: { data: null, error: 'x' },
			disks: { data: [disk({ health_passed: false })], error: null },
			filesystems: { data: null, error: 'x' },
			certificates: { data: null, error: 'x' },
			update: { data: null, error: 'x' },
			alerts: { data: null, error: 'x' }
		});

		expect(result.failed).toEqual([
			'backupVerification',
			'operations',
			'filesystems',
			'certificates',
			'update',
			'alerts'
		]);
		expect(result.answered).toEqual(['disks']);
		expect(result.items).toHaveLength(1);
	});

	test('an errored source keeps its last good rows instead of flashing "all clear"', () => {
		const failed = model({
			...healthySources(),
			disks: { data: [disk({ health_passed: false })], error: 'timed out' }
		});

		expect(failed.items.map((entry) => entry.id)).toEqual(['disks:/dev/sda:health']);
		expect(failed.failed).toEqual(['disks']);
	});

	test('a source that answers with zero rows is answered, not absent', () => {
		const result = model({ alerts: { data: [], error: null } });

		expect(result.answered).toEqual(['alerts']);
		expect(result.absent).toHaveLength(ATTENTION_SOURCE_ORDER.length - 1);
		expect(result.allUnknown).toBe(false);
	});
});

// ── destinations ───────────────────────────────────────────────────────────

describe('destinations', () => {
	const paletteHrefs = new Set(
		flattenNavigation(resolveNavigation({ kvmAvailable: true, role: 'admin' })).map(
			(entry) => entry.href
		)
	);

	test('every destination is a page the sidebar and command palette know', () => {
		for (const route of ATTENTION_ROUTES) {
			expect(paletteHrefs.has(route), `${route} is not in the navigation`).toBe(true);
		}
	});

	test('every emitted item points at one of those routes', () => {
		const result = model(everyRuleKeySnapshot());

		expect(result.items.length).toBeGreaterThan(5);
		for (const entry of result.items) {
			expect(ATTENTION_ROUTES).toContain(entry.destination.route);
			expect(paletteHrefs.has(attentionHref(entry.destination).split('#')[0])).toBe(true);
		}
	});

	test('each rule lands on the page that owns the problem', () => {
		const result = model(everyRuleKeySnapshot());
		const bySource = new Map(result.items.map((entry) => [entry.source, entry.destination.route]));

		expect(bySource.get('backupVerification')).toBe('/backups');
		expect(bySource.get('operations')).toBe('/operations');
		expect(bySource.get('disks')).toBe('/disks');
		expect(bySource.get('filesystems')).toBe('/filesystems');
		expect(bySource.get('certificates')).toBe('/tls');
		expect(bySource.get('update')).toBe('/update');
		expect(bySource.get('alerts')).toBe('/alerts');
	});

	test('only anchors the target page actually reads survive into the href', () => {
		expect(attentionHref({ route: '/update', hash: 'version' })).toBe('/update#version');
		expect(attentionHref({ route: '/update', hash: 'nope' })).toBe('/update');
		expect(attentionHref({ route: '/disks', hash: 'version' })).toBe('/disks');
		expect(attentionHref({ route: '/backups' })).toBe('/backups');
	});

	test('a query is passed through when one exists', () => {
		expect(attentionHref({ route: '/backups', query: 'create=config' })).toBe(
			'/backups?create=config'
		);
		expect(attentionHref({ route: '/backups', query: '?create=config' })).toBe(
			'/backups?create=config'
		);
	});
});

// ── catalog coverage ───────────────────────────────────────────────────────

describe('catalog keys', () => {
	test('every page label reuses a sidebar key that exists in both locales', () => {
		for (const key of Object.values(ATTENTION_ROUTE_LABEL_KEY)) {
			expect(catalogs.en[key], `missing en ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `missing zh-CN ${key}`).toBeTruthy();
		}
	});

	test('every source label exists in both locales', () => {
		for (const key of Object.values(ATTENTION_SOURCE_LABEL_KEY)) {
			expect(catalogs.en[key], `missing en ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `missing zh-CN ${key}`).toBeTruthy();
		}
	});

	test('every key the module can emit is translated in both locales', () => {
		const result = model(everyRuleKeySnapshot());
		const keys = [
			...result.items.map((entry) => entry.titleKey),
			...result.items.map((entry) => entry.detailKey).filter((key): key is string => key !== null),
			'dashboard.attention.listSeparator'
		];

		expect(keys.length).toBeGreaterThan(10);
		for (const key of new Set(keys)) {
			expect(catalogs.en[key], `missing en ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `missing zh-CN ${key}`).toBeTruthy();
		}
	});
});

// ── helpers ────────────────────────────────────────────────────────────────

describe('helpers', () => {
	test('ageInDays is exact at day boundaries and null when unparseable', () => {
		expect(ageInDays(daysAgo(0), NOW)).toBe(0);
		expect(ageInDays(daysAgo(1), NOW)).toBe(1);
		expect(ageInDays(daysAgo(30), NOW)).toBe(30);
		expect(ageInDays(null, NOW)).toBeNull();
		expect(ageInDays('', NOW)).toBeNull();
		expect(ageInDays('yesterday', NOW)).toBeNull();
	});

	test('diskKind follows the engine: nvme wins, then rotation, then HDD', () => {
		expect(diskKind(disk({ native_interface: 'nvme' }))).toBe('nvme');
		expect(diskKind(disk({ nvme: {} as DiskHealth['nvme'] }))).toBe('nvme');
		expect(diskKind(disk({ rotational: false }))).toBe('ssd');
		expect(diskKind(disk({ rotational: true }))).toBe('hdd');
		expect(diskKind(disk({ rotational: null }))).toBe('hdd');
	});

	test('the source list joins with the locale separator', () => {
		const english = (key: string) => catalogs.en[key] ?? key;
		const chinese = (key: string) => catalogs['zh-CN'][key] ?? key;

		expect(formatSourceList(['disks', 'alerts'], english)).toBe('disks, alerts');
		expect(formatSourceList(['disks', 'alerts'], chinese)).toBe('磁盘、告警');
		expect(formatSourceList([], english)).toBe('');
	});
});
