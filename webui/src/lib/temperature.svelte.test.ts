import { beforeEach, describe, expect, it } from 'vitest';
import { i18n } from '$lib/i18n/i18n.svelte';
import { cToF, formatTemp, tempUnitLabel } from './temperature.svelte';

// The unit glyph and the number now come from Intl keyed off the current
// locale, so pin English instead of inheriting another test's language.
beforeEach(() => {
	i18n.set('en');
});

describe('cToF', () => {
	it('converts the canonical reference points', () => {
		// Sanity — verifies the formula isn't reversed.
		expect(cToF(0)).toBe(32);
		expect(cToF(100)).toBe(212);
		expect(cToF(-40)).toBe(-40);
	});

	it('handles non-integer inputs', () => {
		expect(cToF(36.6)).toBeCloseTo(97.88, 2);
	});
});

describe('formatTemp', () => {
	it('renders Celsius with the degree symbol when unit is celsius', () => {
		expect(formatTemp(45, 'celsius')).toBe('45°C');
	});

	it('rounds and converts to Fahrenheit when unit is fahrenheit', () => {
		// 55°C ≈ 131°F. The disks page uses 55°C as the red threshold —
		// the user should see "131°F" there if they switched units.
		expect(formatTemp(55, 'fahrenheit')).toBe('131°F');
	});

	it('rounds rather than truncating', () => {
		// 45.6°C → 114.08°F → "114°F" (round to nearest, not floor).
		expect(formatTemp(45.6, 'fahrenheit')).toBe('114°F');
	});

	it('returns null for null inputs so callers can render their own placeholder', () => {
		expect(formatTemp(null, 'celsius')).toBeNull();
		expect(formatTemp(null, 'fahrenheit')).toBeNull();
	});
});

describe('formatTemp — locale', () => {
	it('renders the same whole-degree value in both languages', () => {
		// The °C/°F symbol is identical in en and zh-CN, but it is produced by
		// Intl unit formatting rather than a hardcoded string, so a locale whose
		// unit glyph differs would follow.
		expect(formatTemp(45, 'celsius', 'en')).toBe('45°C');
		expect(formatTemp(45, 'celsius', 'zh-CN')).toBe('45°C');
		expect(formatTemp(55, 'fahrenheit', 'en')).toBe('131°F');
		expect(formatTemp(55, 'fahrenheit', 'zh-CN')).toBe('131°F');
	});

	it('never prints a negative zero after rounding', () => {
		// Math.round(-0.4) is -0; a naive template renders "-0°C".
		expect(formatTemp(-0.4, 'celsius', 'en')).toBe('0°C');
		expect(formatTemp(-0.4, 'celsius', 'zh-CN')).toBe('0°C');
	});

	it('follows a locale change at call time', () => {
		i18n.set('zh-CN');
		const chinese = formatTemp(45);
		i18n.set('en');
		const english = formatTemp(45);
		expect(chinese).toBe('45°C');
		expect(english).toBe('45°C');
	});

	it('treats a non-finite reading as missing', () => {
		expect(formatTemp(Number.NaN)).toBeNull();
		expect(formatTemp(Number.POSITIVE_INFINITY)).toBeNull();
	});
});

describe('tempUnitLabel — locale', () => {
	it('returns the bare degree label for headers/metric names', () => {
		expect(tempUnitLabel('celsius', 'en')).toBe('°C');
		expect(tempUnitLabel('fahrenheit', 'en')).toBe('°F');
		expect(tempUnitLabel('celsius', 'zh-CN')).toBe('°C');
		expect(tempUnitLabel('fahrenheit', 'zh-CN')).toBe('°F');
	});
});
