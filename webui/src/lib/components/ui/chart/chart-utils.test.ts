import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatTooltipValue, getTooltipLabelValue, type ChartConfig, type TooltipPayload } from './chart-utils';
import { i18n } from '$lib/i18n/i18n.svelte';

const config: ChartConfig = {
	in: { label: 'Read', color: 'blue' },
	out: { label: 'Write', color: 'green' },
};
const series: TooltipPayload[] = [
	{ key: 'in', label: 'Read', value: 42 },
	{ key: 'out', label: 'Write', value: 21 },
];

describe('tooltip label selection', () => {
	it('passes the raw sample Date rather than a series name to the time formatter', () => {
		const time = new Date('2026-10-15T12:34:56Z');
		const value = getTooltipLabelValue(config, series, { time, in: 42, out: 21 }, 'time');
		expect(value).toBe(time);
		expect((value as Date).toLocaleTimeString('en-US', { timeZone: 'UTC' })).toBe('12:34:56 PM');
	});

	it('also uses the shared datum for a single series', () => {
		const time = new Date('2026-10-15T12:34:56Z');
		expect(getTooltipLabelValue(config, series.slice(0, 1), { time }, 'time')).toBe(time);
	});

	it('preserves default series labels and explicit configured labels', () => {
		expect(getTooltipLabelValue(config, series, {})).toBe('Read');
		expect(getTooltipLabelValue(config, series, {}, undefined, 'out')).toBe('Write');
		expect(getTooltipLabelValue(config, series, {}, undefined, 'Custom')).toBe('Custom');
	});

	it('does not pass a series name to a datum formatter when the field is absent', () => {
		for (const data of [null, undefined, {}, 'Read', Object.create({ time: new Date() })]) {
			expect(getTooltipLabelValue(config, series, data, 'time')).toBeUndefined();
		}
		expect(getTooltipLabelValue(config, [], { time: new Date() }, 'time')).toBeUndefined();
	});
});

// The tooltip value used to be rendered with `value.toLocaleString()`, which
// follows the *browser* language. `formatTooltipValue` follows the selected
// language instead, and is exported so this table can prove it without
// rendering a layerchart tooltip.
afterEach(() => i18n.set('en'));

describe('tooltip value formatting', () => {
	it('keeps the previous grouping for counts, in both languages', () => {
		for (const locale of ['en', 'zh-CN'] as const) {
			i18n.set(locale);
			// 4,194,304 was the old toLocaleString() output for this value in
			// both languages — en and zh-CN share the separators.
			expect(formatTooltipValue(4194304), locale).toBe('4,194,304');
			expect(formatTooltipValue(1234.5), locale).toBe('1,234.5');
			expect(formatTooltipValue(0), locale).toBe('0');
			expect(formatTooltipValue(-42), locale).toBe('-42');
		}
	});

	it('leaves non-numeric values to their own string form', () => {
		expect(formatTooltipValue('Read')).toBe('Read');
		expect(formatTooltipValue(true)).toBe('true');
		expect(formatTooltipValue(null)).toBe('null');
	});

	it('the chart primitive no longer uses the browser locale for values', () => {
		const src = readFileSync(
			join(process.cwd(), 'src', 'lib', 'components', 'ui', 'chart', 'chart-tooltip.svelte'),
			'utf8'
		);
		expect(src).not.toMatch(/\.toLocale(?:String|DateString|TimeString)\(/);
		expect(src).toContain('formatTooltipValue(item.value)');
	});
});
