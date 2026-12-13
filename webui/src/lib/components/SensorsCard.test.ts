/**
 * SSR assertions over the hardware-sensor card.
 *
 * What this proves:
 *   - a machine WITH sensors renders the values, the chip's own limits and the
 *     normal/hot/critical tone as TEXT (not only as colour);
 *   - a machine with NO sensors renders nothing at all on the dashboard (the VM
 *     case, which is the common one on an appliance), while the Hardware page can
 *     ask for an explanatory line instead;
 *   - both locales render their own copy, so no English is hardcoded in the
 *     template.
 *
 * What it cannot prove: polling, the dashboard's load path, or that the engine
 * really reads `/sys/class/hwmon` — those live in `lib/sensors.test.ts` (the
 * presentation model) and in the engine's own tests.
 */

import { beforeEach, describe, expect, test } from 'vitest';
import { render } from 'svelte/server';
import { i18n } from '$lib/i18n/i18n.svelte';
import type { SensorsReport } from '$lib/sensors';
import SensorsCard from './SensorsCard.svelte';

beforeEach(() => {
	i18n.set('en');
});

const REPORT: SensorsReport = {
	temperatures: [
		{
			chip: 'coretemp',
			label: 'Package id 0',
			attribute: 'temp1',
			celsius: 45,
			max_celsius: 80,
			critical_celsius: 100
		},
		{
			chip: 'coretemp',
			label: 'Core 0',
			attribute: 'temp2',
			celsius: 99,
			max_celsius: null,
			critical_celsius: 100
		},
		{
			chip: 'nvme',
			label: 'Composite',
			attribute: 'temp1',
			celsius: 71.5,
			max_celsius: null,
			critical_celsius: null
		}
	],
	fans: [
		{ chip: 'nct6775', label: 'CPU Fan', attribute: 'fan1', rpm: 1200 },
		{ chip: 'nct6775', label: 'Chassis', attribute: 'fan2', rpm: 0 }
	],
	voltages: [{ chip: 'nct6775', label: 'Vcore', attribute: 'in0', volts: 1.224 }]
};

const EMPTY: SensorsReport = { temperatures: [], fans: [], voltages: [] };

function card(report: SensorsReport | null, showEmpty = false): string {
	return render(SensorsCard, { props: { report, showEmpty } }).body;
}

function text(body: string): string {
	// Collapse Svelte's whitespace between elements so assertions read like the
	// rendered page instead of like markup.
	return body.replace(/\s+/g, ' ');
}

/** The markup with Svelte's hydration markers and whitespace stripped: what an
 * operator would actually see, or `''` when the card renders nothing. */
function visible(body: string): string {
	return body.replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, '');
}

describe('a machine with sensors', () => {
	test('renders every family with its values and the chip limits', () => {
		const body = text(card(REPORT));

		expect(body).toContain('Hardware sensors');
		expect(body).toContain('Temperatures');
		expect(body).toContain('Fans');
		expect(body).toContain('Voltages');

		// Values, one decimal, in the operator's unit.
		expect(body).toContain('45.0°C');
		expect(body).toContain('71.5°C');
		// The chip's own limits show next to the reading they qualify.
		expect(body).toContain('max 80.0°C');
		expect(body).toContain('crit 100.0°C');

		// Fans in RPM — a stopped fan is a reading, not a missing row.
		expect(body).toContain('1200');
		expect(body).toContain('0');
		expect(body).toContain('RPM');
		// Rails at millivolt precision.
		expect(body).toContain('1.224');
	});

	test('states the tone in text, not only in colour', () => {
		const body = text(card(REPORT));

		// 45 °C on a 100 °C chip is normal; 99 °C is hot; the NVMe with no limits
		// published is normal rather than unknown.
		expect(body.match(/>Normal</g)?.length).toBe(2);
		expect(body.match(/>Hot</g)?.length).toBe(1);
		// The alarming reading is also the only one carrying the emphasis class.
		expect(body.match(/text-destructive-foreground/g)?.length).toBe(1);
	});

	test('marks a reading at or above the critical trip point as critical', () => {
		const body = text(
			card({
				temperatures: [
					{
						chip: 'coretemp',
						label: 'Package id 0',
						attribute: 'temp1',
						celsius: 101,
						max_celsius: 80,
						critical_celsius: 100
					}
				],
				fans: [],
				voltages: []
			})
		);

		expect(body).toContain('Critical');
		expect(body).toContain('101.0°C');
	});

	test('renders Chinese copy once zh-CN is selected', () => {
		i18n.set('zh-CN');
		const body = text(card(REPORT));

		expect(body).toContain('硬件传感器');
		expect(body).toContain('温度');
		expect(body).toContain('风扇');
		expect(body).toContain('电压');
		expect(body).toContain('正常');
		expect(body).toContain('偏热');
		expect(body).toContain('上限 80.0°C');
		expect(body).toContain('临界点 100.0°C');
		expect(body).not.toContain('Hardware sensors');
	});
});

describe('a machine with no sensors (the VM case)', () => {
	test('renders nothing at all on the dashboard', () => {
		// Not an empty box with a title: nothing. The dashboard hides the card.
		expect(visible(card(EMPTY))).toBe('');
	});

	test('renders no card before the first answer arrives either', () => {
		expect(visible(card(null))).toBe('');
	});

	test('still renders nothing on the dashboard when the report is null, even with showEmpty', () => {
		// "Not fetched / failed" is not the same answer as "there are none", so the
		// explanatory line must not appear for it.
		expect(visible(card(null, true))).toBe('');
	});

	test('the Hardware page can explain the absence instead', () => {
		const body = text(card(EMPTY, true));
		expect(body).toContain('Hardware sensors');
		expect(body).toContain('no hardware sensors');
		expect(body).toContain('Virtual machines usually have none');
		expect(body).not.toContain('Temperatures');
	});

	test('explains the absence in Chinese too', () => {
		i18n.set('zh-CN');
		const body = text(card(EMPTY, true));
		expect(body).toContain('硬件传感器');
		expect(body).toContain('没有暴露任何硬件传感器');
	});
});
