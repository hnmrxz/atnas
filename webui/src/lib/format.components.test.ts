/**
 * Behavioural matrix for the tail of I18N.md §3 item 5.
 *
 * `format.sites.test.ts` proves the pages and components no longer reach for the
 * browser locale or a bare `toFixed`. This file proves what they render
 * instead, in both languages:
 *
 *   1. numbers — the disks/SMART counters and the `.toFixed()` percentages
 *      migrated onto `formatNumber`/`formatFixed`;
 *   2. the clock — `hour12` (the `clock_24h` setting) still wins over every
 *      locale default;
 *   3. dates — the component shapes `dateStyle`/`timeStyle` cannot express,
 *      which is why `formatComponents` exists.
 *
 * en and zh-CN share `,`/`.` so the number assertions agree today; that is the
 * documented state (I18N.md §3 item 5) — the guard that matters is the call
 * site, and the point of the migration is that a decimal-comma locale would
 * follow the selected language without touching those call sites again.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { formatComponents, formatFixed, formatNumber, formatTime } from './format';
import { i18n } from './i18n/i18n.svelte';

const INSTANT = new Date('2026-12-10T18:47:43Z');
const UTC = { timeZone: 'UTC' } as const;
const LOCALES = ['en', 'zh-CN'] as const;

afterEach(() => i18n.set('en'));

describe('numbers migrated off toLocaleString/toFixed', () => {
	it('keeps the HDD counters grouped, in both languages', () => {
		for (const locale of LOCALES) {
			// reallocated / pending / CRC / power-cycle counters.
			expect(formatNumber(4194304, {}, locale), locale).toBe('4,194,304');
			expect(formatNumber(0, {}, locale), locale).toBe('0');
			expect(formatNumber(1234, {}, locale), locale).toBe('1,234');
		}
	});

	it('keeps fixed precision and no grouping, exactly like toFixed', () => {
		for (const locale of LOCALES) {
			expect(formatFixed(1234.5, 1, locale), locale).toBe('1234.5');
			expect(formatFixed(12.4, 0, locale), locale).toBe('12');
			expect(formatFixed(33.335, 2, locale), locale).toBe('33.34');
			// The percent columns: `12.5%`, `100%`.
			expect(formatFixed(12.5, 1, locale), locale).toBe('12.5');
			expect(formatFixed(100, 0, locale), locale).toBe('100');
		}
	});

	it('keeps the SMART "GB processed" column at one optional decimal', () => {
		for (const locale of LOCALES) {
			expect(
				formatNumber(1234.56, { maximumFractionDigits: 1 }, locale),
				locale
			).toBe('1,234.6');
			expect(formatNumber(99, { maximumFractionDigits: 1 }, locale), locale).toBe('99');
		}
	});

	it('reads the locale in force at call time, not the one at import', () => {
		i18n.set('zh-CN');
		expect(formatNumber(1234)).toBe('1,234');
		expect(formatFixed(1.5, 1)).toBe('1.5');
		i18n.set('en');
		expect(formatNumber(1234)).toBe('1,234');
	});
});

describe('the clock setting still wins over the locale', () => {
	it('clock_24h = true renders a 24-hour clock in both languages', () => {
		for (const locale of LOCALES) {
			expect(formatTime(INSTANT, { timeStyle: 'medium', hour12: false, ...UTC }, locale), locale).toBe(
				'18:47:43'
			);
		}
	});

	it('clock_24h = false renders a localized 12-hour clock in both languages', () => {
		expect(formatTime(INSTANT, { timeStyle: 'medium', hour12: true, ...UTC }, 'en')).toBe(
			'6:47:43 PM'
		);
		expect(formatTime(INSTANT, { timeStyle: 'medium', hour12: true, ...UTC }, 'zh-CN')).toBe(
			'下午06:47:43'
		);
	});

	it('follows the locale when the caller does not pass hour12', () => {
		const en = formatTime(INSTANT, { timeStyle: 'medium', ...UTC }, 'en');
		const zh = formatTime(INSTANT, { timeStyle: 'medium', ...UTC }, 'zh-CN');
		expect(en).not.toBe(zh);
	});
});

describe('the component shapes the remaining sites render', () => {
	const RANGE_STAMP: Intl.DateTimeFormatOptions = {
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric',
		timeZone: 'UTC'
	};

	it('the dashboard range stamp keeps the numeric toLocaleString shape', () => {
		expect(formatComponents(INSTANT, RANGE_STAMP, 'en')).toBe('12/10/2026, 6:47:43 PM');
		expect(formatComponents(INSTANT, RANGE_STAMP, 'zh-CN')).toBe('2026/12/10 18:47:43');
		expect(formatComponents(INSTANT, RANGE_STAMP, 'en')).not.toBe(
			formatComponents(INSTANT, RANGE_STAMP, 'zh-CN')
		);
	});

	it('the chart axis tick keeps its two-digit hour', () => {
		const tick: Intl.DateTimeFormatOptions = {
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			timeZone: 'UTC'
		};
		expect(formatComponents(INSTANT, tick, 'en')).toBe('06:47:43 PM');
		expect(formatComponents(INSTANT, tick, 'zh-CN')).toBe('18:47:43');
	});

	it('the schedule label keeps UTC and its deliberate 24-hour weekday shape', () => {
		const label: Intl.DateTimeFormatOptions = {
			weekday: 'short',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23',
			timeZone: 'UTC'
		};
		expect(formatComponents(INSTANT, label, 'en')).toBe('Thu 18:47');
		expect(formatComponents(INSTANT, label, 'zh-CN')).toBe('周四18:47');
		expect(formatComponents(INSTANT, label, 'en')).not.toBe(
			formatComponents(INSTANT, label, 'zh-CN')
		);
	});

	it('the schedule calendar chip localizes month and day separately', () => {
		expect(formatComponents(INSTANT, { month: 'short', timeZone: 'UTC' }, 'en')).toBe('Dec');
		expect(formatComponents(INSTANT, { month: 'short', timeZone: 'UTC' }, 'zh-CN')).toBe('12月');
		expect(formatComponents(INSTANT, { day: '2-digit', timeZone: 'UTC' }, 'en')).toBe('10');
		expect(formatComponents(INSTANT, { day: '2-digit', timeZone: 'UTC' }, 'zh-CN')).toBe('10日');
	});

	it('follows the locale in force at call time', () => {
		i18n.set('zh-CN');
		expect(formatComponents(INSTANT, { month: 'short', ...UTC })).toBe('12月');
		i18n.set('en');
		expect(formatComponents(INSTANT, { month: 'short', ...UTC })).toBe('Dec');
	});

	it('renders blank for a missing or unparseable value instead of throwing', () => {
		expect(formatComponents(null, { day: '2-digit' })).toBe('');
		expect(formatComponents(undefined, { day: '2-digit' })).toBe('');
		expect(formatComponents('not-a-date', { day: '2-digit' })).toBe('');
		expect(formatComponents(Number.NaN, { day: '2-digit' })).toBe('');
	});
});
