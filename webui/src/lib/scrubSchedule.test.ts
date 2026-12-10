import { beforeEach, describe, expect, test } from 'vitest';
import { i18n } from '$lib/i18n/i18n.svelte';
import {
	formatUtcTimestamp,
	scrubSchedulePreset,
	scrubScheduleSummary,
	scrubScheduleValue,
	type ScrubSchedulePreset,
} from './scrubSchedule';

// The summary is locale-dependent, so pin the locale instead of inheriting
// whatever the previous test file left in the singleton (see I18N.md §4.4).
beforeEach(() => {
	i18n.set('en');
});

describe('scrub schedule presets', () => {
	test('recognizes manual and canonical schedules', () => {
		expect(scrubSchedulePreset(null)).toBe('manual');
		expect(scrubSchedulePreset('')).toBe('manual');
		expect(scrubSchedulePreset(' 0 2 * * * ')).toBe('daily');
		expect(scrubSchedulePreset('0 2 * * 0')).toBe('weekly');
		expect(scrubSchedulePreset('0 2 1 * *')).toBe('monthly');
		expect(scrubSchedulePreset('15 4 * * 2')).toBe('custom');
	});

	test('produces the API value, with only Manual mapping to null', () => {
		expect(scrubScheduleValue('manual', 'ignored')).toBeNull();
		expect(scrubScheduleValue('daily', '')).toBe('0 2 * * *');
		expect(scrubScheduleValue('weekly', '')).toBe('0 2 * * 0');
		expect(scrubScheduleValue('monthly', '')).toBe('0 2 1 * *');
		expect(scrubScheduleValue('custom', ' 15 4 * * 2 ')).toBe('15 4 * * 2');
		expect(scrubScheduleValue('custom', '')).toBeUndefined();
		expect(scrubScheduleValue('custom', '   ')).toBeUndefined();
	});

	test('keeps the preset id and the stored cron in English in every locale', () => {
		// The preset is what the editor's <select> is bound to and `scrubScheduleValue`
		// is what the engine persists - translating either would change the API value
		// and, for a saved schedule, the meaning of the stored setting.
		i18n.set('zh-CN');
		expect(scrubSchedulePreset('0 2 * * *')).toBe('daily');
		expect(scrubSchedulePreset(null)).toBe('manual');
		expect(scrubScheduleValue('daily', '')).toBe('0 2 * * *');
		expect(scrubScheduleValue('weekly', '')).toBe('0 2 * * 0');
		expect(scrubScheduleValue('manual', '0 2 * * *')).toBeNull();
		const preset: ScrubSchedulePreset = scrubSchedulePreset('15 4 * * 2');
		expect(preset).toBe('custom');
		expect(scrubScheduleValue(preset, '15 4 * * 2')).toBe('15 4 * * 2');
	});
});

describe('scrub schedule display', () => {
	test('uses readable summaries for presets and raw cron for custom schedules', () => {
		expect(scrubScheduleSummary(null)).toBe('Manual only');
		expect(scrubScheduleSummary('0 2 * * *')).toBe('Daily (02:00 UTC)');
		expect(scrubScheduleSummary('0 2 * * 0')).toBe('Weekly (Sun 02:00 UTC)');
		expect(scrubScheduleSummary('0 2 1 * *')).toBe('Monthly (day 1, 02:00 UTC)');
		expect(scrubScheduleSummary('15 4 * * 2')).toBe('15 4 * * 2 (UTC)');
	});

	test('summarizes the presets in the selected locale', () => {
		i18n.set('zh-CN');
		expect(scrubScheduleSummary(null)).toBe('仅手动');
		expect(scrubScheduleSummary('0 2 * * *')).toBe('每天（UTC 02:00）');
		expect(scrubScheduleSummary('0 2 * * 0')).toBe('每周（周日 UTC 02:00）');
		expect(scrubScheduleSummary('0 2 1 * *')).toBe('每月（1 日 UTC 02:00）');
		// A custom schedule keeps the operator's own cron expression and the UTC
		// marker: both are data, not copy.
		expect(scrubScheduleSummary('15 4 * * 2')).toBe('15 4 * * 2（UTC）');
	});

	test('is recomputed per call rather than frozen at import time', () => {
		// A module-level `const summary = i18n.t(...)` would never change again; this
		// asserts the value follows the locale singleton on every call.
		const before = scrubScheduleSummary(null);
		i18n.set('zh-CN');
		const after = scrubScheduleSummary(null);
		expect(before).not.toBe(after);
		expect(after).toBe('仅手动');
	});

	test('formats backend timestamps as an explicit UTC value', () => {
		expect(formatUtcTimestamp('2026-09-15T02:00:00Z')).toBe('2026-09-15 02:00:00 UTC');
		expect(formatUtcTimestamp('2026-09-15T04:00:00+02:00')).toBe('2026-09-15 02:00:00 UTC');
		// The suffix is the time-zone id, not prose: it stays Latin in both locales.
		i18n.set('zh-CN');
		expect(formatUtcTimestamp('2026-09-15T02:00:00Z')).toBe('2026-09-15 02:00:00 UTC');
	});
});
