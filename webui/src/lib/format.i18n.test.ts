/**
 * Locale matrix for the formatting layer (I18N.md §3 item 5, §5 item 3).
 *
 * These are the assertions that make "the values inside a Chinese sentence are
 * Chinese-formatted" a fact rather than a claim. `format.test.ts` keeps the
 * English behaviour and the pure maths; this file is the en ↔ zh-CN table plus
 * the proof that no formatter freezes the language at import time.
 *
 * Deliberately NOT locale-dependent (see the policy block in `format.ts`):
 * binary unit names (`MiB`, `GiB`), the 1024 step, precision, and the choice of
 * unit a value lands in.
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { i18n, type Locale } from '$lib/i18n/i18n.svelte';
import {
	formatBytes,
	formatDate,
	formatDateTime,
	formatDuration,
	formatFixed,
	formatNumber,
	formatPercent,
	formatTime,
	formatUptime,
	makeBytesFormatter
} from './format';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** A fixed instant so date assertions do not depend on the wall clock. */
const INSTANT = new Date(Date.UTC(2026, 11, 10, 18, 47, 43));

const LOCALES: Locale[] = ['en', 'zh-CN'];

// Tests in one file share the i18n singleton; pin English, then restore it so
// this file cannot influence another test's expectations (I18N.md §4.4).
beforeEach(() => {
	i18n.set('en');
});
afterEach(() => {
	i18n.set('en');
});

/**
 * Imperative-only probe for a locale the selector does not offer. It exists to
 * prove that a helper reads `i18n.locale` per call: English and Simplified
 * Chinese share "." and ",", so en ↔ zh-CN alone cannot demonstrate that a
 * formatter is locale-driven rather than hardcoded.
 */
function probeLocale(locale: string): void {
	(i18n as unknown as { locale: string }).locale = locale;
}

/**
 * `Intl.DurationFormat` is what turns `2h 1m` into `2小时1分钟`. Without it
 * `format.ts` deliberately falls back to the ASCII compact shape (see the
 * "Pre-DurationFormat browsers" comment on the fallback return in `format.ts`).
 *
 * That API shipped in V8 12.9 (Chrome 129 / Node 23). The repository's declared
 * toolchain is Node 22 (`atnas/ENVIRONMENT.md`, `atnas/scripts/setup-wsl.sh`),
 * which does not have it — so asserting the Chinese words unconditionally made
 * this file pass on a developer machine (Node 24) and fail in CI (Node 22).
 *
 * Both branches stay pinned instead of dropping the assertion: a runtime with
 * the API must produce the localised form, and one without it must produce the
 * documented fallback. Neither can regress into the other unnoticed.
 */
const HAS_DURATION_FORMAT =
	typeof (Intl as unknown as { DurationFormat?: unknown }).DurationFormat === 'function';

/** zh-CN expectation for a duration, given the two legal renderings. */
function zhDuration(localized: string, fallback: string): string {
	return HAS_DURATION_FORMAT ? localized : fallback;
}

describe('formatBytes — both locales', () => {
	// value | en | zh-CN
	const CASES: Array<[number, string, string]> = [
		[0, '0 B', '0 B'],
		[1, '1 B', '1 B'],
		[512, '512 B', '512 B'],
		[1023, '1023 B', '1023 B'], // one byte below the first binary step
		[1024, '1.0 KiB', '1.0 KiB'],
		[1536, '1.5 KiB', '1.5 KiB'],
		[8.4 * MIB, '8.4 MiB', '8.4 MiB'],
		[1.5 * GIB, '1.5 GiB', '1.5 GiB'],
		[1024 ** 4, '1.0 TiB', '1.0 TiB'],
		[1024 ** 5, '1.0 PiB', '1.0 PiB'],
		// Rounds up to a whole number of the displayed unit: 1023.999… KiB.
		[1048575.9, '1024.0 KiB', '1024.0 KiB']
	];

	for (const [bytes, en, zh] of CASES) {
		test(`formatBytes(${bytes})`, () => {
			expect(formatBytes(bytes, 'en')).toBe(en);
			expect(formatBytes(bytes, 'zh-CN')).toBe(zh);
		});
	}

	test('units stay Latin in Chinese — the unit system is not localised', () => {
		for (const bytes of [1024, 1536, MIB, GIB, 1024 ** 4]) {
			expect(formatBytes(bytes, 'zh-CN')).not.toMatch(/[千兆太拍]/);
			expect(formatBytes(bytes, 'zh-CN')).toMatch(/(KiB|MiB|GiB|TiB)$/);
		}
	});

	test('the default locale is the one in force, not a hardcoded English', () => {
		i18n.set('zh-CN');
		// No locale argument: reads i18n.locale at call time. The size digits are
		// identical in both languages, so assert the duration helper follows the
		// same path and that the size still renders (no throw, no blank).
		expect(formatBytes(1536)).toBe('1.5 KiB');
		expect(formatDuration(45)).toBe(zhDuration('45秒', '45s'));
		i18n.set('en');
		expect(formatDuration(45)).toBe('45s');
	});
});

describe('formatUptime — both locales', () => {
	// seconds | en | zh-CN
	const CASES: Array<[number, string, string]> = [
		[0, '0m', '0分钟'],
		[59, '0m', '0分钟'],
		[60, '1m', '1分钟'],
		[3599, '59m', '59分钟'],
		[3600, '1h 0m', '1小时0分钟'],
		[3600 + 90, '1h 1m', '1小时1分钟'],
		[86400, '1d 0h 0m', '1天0小时0分钟'],
		[86400 + 3600 + 60, '1d 1h 1m', '1天1小时1分钟'],
		[7 * 86400 + 12 * 3600 + 30 * 60, '7d 12h 30m', '7天12小时30分钟']
	];

	for (const [seconds, en, zh] of CASES) {
		test(`formatUptime(${seconds})`, () => {
			expect(formatUptime(seconds, 'en')).toBe(en);
			expect(formatUptime(seconds, 'zh-CN')).toBe(zhDuration(zh, en));
		});
	}
});

describe('formatDuration — both locales', () => {
	// seconds | en | zh-CN
	const CASES: Array<[number, string, string]> = [
		[0, '0s', '0秒'],
		[45, '45s', '45秒'],
		[59, '59s', '59秒'],
		[60, '1m', '1分钟'],
		[3599, '59m', '59分钟'],
		[3600, '1h', '1小时'],
		[3601, '1h', '1小时'],
		[3690, '1h 1m', '1小时1分钟'],
		[7260, '2h 1m', '2小时1分钟']
	];

	for (const [seconds, en, zh] of CASES) {
		test(`formatDuration(${seconds})`, () => {
			expect(formatDuration(seconds, 'en')).toBe(en);
			expect(formatDuration(seconds, 'zh-CN')).toBe(zhDuration(zh, en));
		});
	}

	test('matches the operations detail line exactly — one formatter, no drift', () => {
		// `lib/operations.ts` delegates here, so this pair cannot diverge.
		expect(formatDuration(7260, 'zh-CN')).toBe(zhDuration('2小时1分钟', '2h 1m'));
		expect(formatDuration(7260, 'en')).toBe('2h 1m');
	});
});

describe('formatPercent — both locales', () => {
	const CASES: Array<[number, number, string]> = [
		[0, 0, '0%'],
		[5, 0, '0%'],
		[1, 100, '1.0%'],
		[33, 100, '33.0%'],
		[50, 100, '50.0%'],
		[1, 3, '33.3%'],
		[100, 100, '100.0%'],
		[150, 100, '150.0%']
	];

	for (const [used, total, expected] of CASES) {
		test(`formatPercent(${used}, ${total})`, () => {
			expect(formatPercent(used, total, 'en')).toBe(expected);
			expect(formatPercent(used, total, 'zh-CN')).toBe(expected);
		});
	}

	test('zero total is a one-decimal-free "0%" in both locales', () => {
		expect(formatPercent(0, 0, 'en')).toBe('0%');
		expect(formatPercent(0, 0, 'zh-CN')).toBe('0%');
	});
});

describe('date and time — both locales', () => {
	const UTC = { timeZone: 'UTC' } as const;

	test('formatDateTime follows the language', () => {
		expect(formatDateTime(INSTANT, UTC, 'en')).toBe('Dec 10, 2026, 6:47:43 PM');
		expect(formatDateTime(INSTANT, UTC, 'zh-CN')).toBe('2026年12月10日 18:47:43');
	});

	test('formatDate follows the language', () => {
		expect(formatDate(INSTANT, UTC, 'en')).toBe('Dec 10, 2026');
		expect(formatDate(INSTANT, UTC, 'zh-CN')).toBe('2026年12月10日');
		expect(formatDate(INSTANT, { dateStyle: 'full', ...UTC }, 'en')).toBe(
			'Thursday, December 10, 2026'
		);
		expect(formatDate(INSTANT, { dateStyle: 'full', ...UTC }, 'zh-CN')).toBe(
			'2026年12月10日星期四'
		);
	});

	test('formatTime localises the AM/PM marker, and honours hour12', () => {
		// The old shell clock hardcoded "AM"/"PM" while the page was Chinese.
		expect(formatTime(INSTANT, { hour12: true, ...UTC }, 'en')).toBe('6:47:43 PM');
		expect(formatTime(INSTANT, { hour12: true, ...UTC }, 'zh-CN')).toBe('下午06:47:43');
		expect(formatTime(INSTANT, { hour12: false, ...UTC }, 'en')).toBe('18:47:43');
		expect(formatTime(INSTANT, { hour12: false, ...UTC }, 'zh-CN')).toBe('18:47:43');
	});

	test('accepts epoch milliseconds, ISO strings and Date', () => {
		expect(formatDate(INSTANT.getTime(), UTC, 'zh-CN')).toBe('2026年12月10日');
		expect(formatDate('2026-12-10T18:47:43Z', UTC, 'zh-CN')).toBe('2026年12月10日');
		expect(formatDate(INSTANT.toISOString(), UTC, 'en')).toBe('Dec 10, 2026');
	});
});

describe('the two clocks — locale × clock_24h', () => {
	// The shell clock passes `hour12: !clock24h`; the dashboard widget passes
	// `hour12: !(settings.clock_24h ?? true)`. These are the two produced shapes.
	const UTC = { timeZone: 'UTC' } as const;

	test('12-hour mode localises the marker (the "2:47:43 AM in a Chinese UI" bug)', () => {
		const twelve = { timeStyle: 'medium' as const, hour12: true, ...UTC };
		expect(formatTime(INSTANT, twelve, 'en')).toBe('6:47:43 PM');
		expect(formatTime(INSTANT, twelve, 'zh-CN')).toBe('下午06:47:43');
		expect(formatTime(INSTANT, twelve, 'en')).not.toBe(formatTime(INSTANT, twelve, 'zh-CN'));
	});

	test('clock_24h = true renders a 24-hour clock in both languages', () => {
		const twentyFour = { timeStyle: 'medium' as const, hour12: false, ...UTC };
		for (const locale of LOCALES) {
			const rendered = formatTime(INSTANT, twentyFour, locale);
			expect(rendered).not.toMatch(/[AP]M|上午|下午/);
		}
		expect(formatTime(INSTANT, twentyFour, 'en')).toBe('18:47:43');
		expect(formatTime(INSTANT, twentyFour, 'zh-CN')).toBe('18:47:43');
	});

	test('clock_24h = false renders a 12-hour clock in both languages', () => {
		const twelve = { timeStyle: 'medium' as const, hour12: true, ...UTC };
		for (const locale of LOCALES) {
			expect(formatTime(INSTANT, twelve, locale), `${locale} must mark AM/PM`).toMatch(
				/[AP]M|上午|下午/
			);
		}
	});

	test('formatDateTime produces different output per language', () => {
		expect(formatDateTime(INSTANT, UTC, 'en')).toBe('Dec 10, 2026, 6:47:43 PM');
		expect(formatDateTime(INSTANT, UTC, 'zh-CN')).toBe('2026年12月10日 18:47:43');
		expect(formatDateTime(INSTANT, UTC, 'en')).not.toBe(formatDateTime(INSTANT, UTC, 'zh-CN'));
	});
});

describe('formatDateTime timeZoneName — the backup row timestamps', () => {
	const UTC = { timeZone: 'UTC' } as const;

	test('appends the zone name after a localised date and time', () => {
		const options = {
			dateStyle: 'medium' as const,
			timeStyle: 'short' as const,
			timeZoneName: 'short' as const,
			...UTC
		};
		expect(formatDateTime(INSTANT, options, 'en')).toBe('Dec 10, 2026, 6:47 PM UTC');
		expect(formatDateTime(INSTANT, options, 'zh-CN')).toBe('2026年12月10日 18:47 UTC');
	});

	test('omits the suffix when not asked, so existing output is unchanged', () => {
		expect(formatDateTime(INSTANT, UTC, 'en')).toBe('Dec 10, 2026, 6:47:43 PM');
	});
});

describe('formatNumber / formatFixed', () => {
	test('formatNumber keeps grouping in both locales', () => {
		expect(formatNumber(1234.5, {}, 'en')).toBe('1,234.5');
		expect(formatNumber(1234.5, {}, 'zh-CN')).toBe('1,234.5');
		expect(formatNumber(1234567.5, {}, 'en')).toBe('1,234,567.5');
	});

	test('formatFixed drops grouping (sizes are copied, not summed)', () => {
		expect(formatFixed(1023, 0, 'en')).toBe('1023');
		expect(formatFixed(1023, 0, 'zh-CN')).toBe('1023');
		expect(formatFixed(1535.94, 1, 'en')).toBe('1535.9');
	});
});

describe('locale is read at call time — no import-time freeze (I18N.md §4.2)', () => {
	test('set zh-CN, format, set en, format: the results differ', () => {
		i18n.set('zh-CN');
		const chinese = formatDuration(7260);
		const chineseDate = formatDateTime(INSTANT, { timeZone: 'UTC' });
		i18n.set('en');
		const english = formatDuration(7260);
		const englishDate = formatDateTime(INSTANT, { timeZone: 'UTC' });

		expect(chinese).toBe(zhDuration('2小时1分钟', '2h 1m'));
		expect(english).toBe('2h 1m');
		expect(chineseDate).toBe('2026年12月10日 18:47:43');
		expect(englishDate).toBe('Dec 10, 2026, 6:47:43 PM');
		// Without Intl.DurationFormat both renderings of the duration coincide by
		// design (the documented ASCII fallback), so the "the locale moved"
		// evidence has to come from the date, which is always localised.
		if (HAS_DURATION_FORMAT) expect(chinese).not.toBe(english);
		expect(chineseDate).not.toBe(englishDate);
	});

	test('a formatter created before the switch still reads the new locale', () => {
		const ticks = makeBytesFormatter(100 * MIB);
		expect(ticks(MIB)).toBe('1.0 MiB');

		// de-DE has a decimal comma; en and zh-CN do not. Only a helper that asks
		// for the locale on every call can produce this after construction.
		probeLocale('de-DE');
		expect(ticks(1536 * 1024)).toBe('1,5 MiB');
		expect(formatBytes(1536)).toBe('1,5 KiB');
		expect(formatFixed(1.5, 1)).toBe('1,5');

		probeLocale('en');
		expect(ticks(1536 * 1024)).toBe('1.5 MiB');
		expect(formatBytes(1536)).toBe('1.5 KiB');
	});
});

describe('robustness — a missing value must not throw', () => {
	test('null / undefined / NaN / Infinity bytes', () => {
		expect(formatBytes(null as unknown as number)).toBe('0 B');
		expect(formatBytes(undefined as unknown as number)).toBe('0 B');
		expect(formatBytes(Number.NaN)).toBe('0 B');
		expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
	});

	test('negative and absurdly large values stay finite and readable', () => {
		// Previously `Math.log(-1)` produced "NaN undefined".
		expect(formatBytes(-1536, 'en')).toBe('-1.5 KiB');
		expect(formatBytes(-1536, 'zh-CN')).toBe('-1.5 KiB');
		// Beyond PiB the unit table used to run off its end.
		expect(formatBytes(1024 ** 7, 'en')).toBe('1048576.0 PiB');
	});

	test('null / undefined / NaN percentages', () => {
		expect(formatPercent(null as unknown as number, 100)).toBe('0%');
		expect(formatPercent(undefined as unknown as number, 100)).toBe('0%');
		expect(formatPercent(Number.NaN, 100)).toBe('0%');
		expect(formatPercent(50, Number.NaN)).toBe('0%');
	});

	test('negative / non-finite uptimes clamp to zero', () => {
		expect(formatUptime(-5, 'en')).toBe('0m');
		expect(formatUptime(Number.NaN, 'zh-CN')).toBe(zhDuration('0分钟', '0m'));
		expect(formatDuration(-1, 'zh-CN')).toBe(zhDuration('0秒', '0s'));
	});

	test('missing or invalid dates render blank, never "Invalid Date"', () => {
		expect(formatDateTime(null)).toBe('');
		expect(formatDateTime(undefined)).toBe('');
		expect(formatDate('not-a-date')).toBe('');
		expect(formatTime(Number.NaN)).toBe('');
	});

	test('makeBytesFormatter tolerates a non-positive or NaN maximum', () => {
		const zero = makeBytesFormatter(0);
		expect(zero(0)).toBe('0 B');
		expect(zero(42)).toBe('42 B');
		const nan = makeBytesFormatter(Number.NaN);
		expect(nan(Number.NaN)).toBe('0 B');
	});
});
