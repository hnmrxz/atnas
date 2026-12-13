/**
 * Hardware-sensor presentation logic.
 *
 * Two things are pinned here because both are judgement calls that used to be
 * plausible as inline literals in a template:
 *
 *   1. the normal/hot/critical thresholds — driven by the chip's own `crit` and
 *      `max`, never by an absolute temperature;
 *   2. the one-decimal formatting, including the °C→°F preference and the
 *      `-0.0` case, in both languages.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { i18n } from './i18n/i18n.svelte';
import {
	HOT_AT_FRACTION_OF_CRITICAL,
	formatSensorRpm,
	formatSensorTemperature,
	formatSensorVolts,
	hasSensors,
	sensorCounts,
	sensorTone,
	sensorToneValueClass,
	sensorToneVariant,
	type SensorsReport,
	type TemperatureSensor
} from './sensors';

afterEach(() => i18n.set('en'));

function temp(patch: Partial<TemperatureSensor> = {}): TemperatureSensor {
	return {
		chip: 'coretemp',
		label: 'Package id 0',
		attribute: 'temp1',
		celsius: 45,
		max_celsius: null,
		critical_celsius: null,
		...patch
	};
}

describe('sensorTone', () => {
	it('is critical at or above the chip\'s own crit, and only there', () => {
		const sensor = temp({ celsius: 99.9, critical_celsius: 100 });
		expect(sensorTone(sensor)).toBe('hot');
		expect(sensorTone({ ...sensor, celsius: 100 })).toBe('critical');
		expect(sensorTone({ ...sensor, celsius: 100.1 })).toBe('critical');
	});

	it('is hot from 90% of crit, so a 105°C chip warns at 94.5°C', () => {
		expect(HOT_AT_FRACTION_OF_CRITICAL).toBe(0.9);
		const sensor = temp({ critical_celsius: 105 });
		expect(sensorTone({ ...sensor, celsius: 94.4 })).toBe('normal');
		expect(sensorTone({ ...sensor, celsius: 94.5 })).toBe('hot');
	});

	it('is hot at or above max even when crit is far away', () => {
		const sensor = temp({ celsius: 79.9, max_celsius: 80, critical_celsius: 105 });
		expect(sensorTone(sensor)).toBe('normal');
		expect(sensorTone({ ...sensor, celsius: 80 })).toBe('hot');
	});

	it('is normal when the chip publishes no limits', () => {
		// Many NVMe and SoC sensors have neither `max` nor `crit`. Inventing an
		// absolute threshold here would flag a passive drive that idles at 70°C.
		expect(sensorTone(temp({ celsius: 70 }))).toBe('normal');
		expect(sensorTone(temp({ celsius: 70, max_celsius: null, critical_celsius: null }))).toBe(
			'normal'
		);
	});

	it('ignores a zero limit instead of painting every reading red', () => {
		// Some drivers leave `tempN_crit` at 0 until the chip is probed.
		const sensor = temp({ celsius: 45, critical_celsius: 0, max_celsius: 0 });
		expect(sensorTone(sensor)).toBe('normal');
	});

	it('treats an unreadable reading as normal rather than alarming', () => {
		expect(sensorTone(temp({ celsius: Number.NaN, critical_celsius: 100 }))).toBe('normal');
	});

	it('maps tones onto badge variants and value emphasis', () => {
		expect(sensorToneVariant('normal')).toBe('secondary');
		expect(sensorToneVariant('hot')).toBe('outline');
		expect(sensorToneVariant('critical')).toBe('destructive');
		// Normal carries no colour class: the badge still says "Normal", so the
		// tone is never colour-only.
		expect(sensorToneValueClass('normal')).toBe('');
		expect(sensorToneValueClass('hot')).toBe('text-destructive-foreground');
		expect(sensorToneValueClass('critical')).toBe('text-destructive-foreground');
	});
});

describe('formatting', () => {
	it('keeps one decimal in both languages', () => {
		for (const locale of ['en', 'zh-CN'] as const) {
			expect(formatSensorTemperature(45, 'celsius', locale), locale).toBe('45.0°C');
			expect(formatSensorTemperature(44.94, 'celsius', locale), locale).toBe('44.9°C');
			expect(formatSensorTemperature(44.95, 'celsius', locale), locale).toBe('45.0°C');
			expect(formatSensorTemperature(-5, 'celsius', locale), locale).toBe('-5.0°C');
		}
	});

	it('honours the °F preference without changing the stored value', () => {
		// The engine always sends Celsius; only the render switches.
		expect(formatSensorTemperature(45, 'fahrenheit', 'en')).toBe('113.0°F');
		expect(formatSensorTemperature(0, 'fahrenheit', 'en')).toBe('32.0°F');
	});

	it('never renders the -0 sign for a reading that rounds to zero', () => {
		expect(formatSensorTemperature(-0.04, 'celsius', 'en')).toBe('0.0°C');
		expect(formatSensorTemperature(0, 'celsius', 'zh-CN')).toBe('0.0°C');
	});

	it('renders a missing reading as an em dash', () => {
		expect(formatSensorTemperature(Number.NaN, 'celsius', 'en')).toBe('—');
		expect(formatSensorRpm(Number.NaN, 'en')).toBe('—');
		expect(formatSensorVolts(Number.NaN, 'en')).toBe('—');
	});

	it('formats fans as whole RPM and rails at millivolt precision', () => {
		expect(formatSensorRpm(1200, 'en')).toBe('1200');
		// A stopped fan is a reading, not a blank.
		expect(formatSensorRpm(0, 'en')).toBe('0');
		expect(formatSensorVolts(1.224, 'en')).toBe('1.224');
		expect(formatSensorVolts(3.3, 'en')).toBe('3.300');
	});
});

describe('counts', () => {
	const report: SensorsReport = {
		temperatures: [temp(), temp({ attribute: 'temp2' })],
		fans: [{ chip: 'nct6775', label: 'CPU Fan', attribute: 'fan1', rpm: 0 }],
		voltages: []
	};

	it('counts each family and the total', () => {
		expect(sensorCounts(report)).toEqual({ temperatures: 2, fans: 1, voltages: 0, total: 3 });
		expect(hasSensors(report)).toBe(true);
	});

	it('treats an empty report and an unfetched one as "nothing to show"', () => {
		expect(hasSensors({ temperatures: [], fans: [], voltages: [] })).toBe(false);
		expect(hasSensors(null)).toBe(false);
		expect(sensorCounts(null)).toEqual({ temperatures: 0, fans: 0, voltages: 0, total: 0 });
	});
});
