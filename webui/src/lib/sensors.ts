/**
 * Hardware sensors — the `system.sensors` wire shape plus every presentation
 * decision that can be tested without a DOM.
 *
 * The engine already reads `/sys/class/hwmon` and converts the kernel's
 * millidegrees / millivolts / tach counts into human units, so this module does
 * no unit conversion of its own — except the operator's own °C/°F preference,
 * which is a display setting, not data.
 *
 * The one piece of judgement that lives here is the normal/hot/critical
 * classification: "78 °C on a chip that trips at 105 °C" is not the same answer
 * as on a chip that trips at 80 °C, so the thresholds are a tested function
 * rather than a constant pasted into three templates.
 */

import { formatFixed } from './format';
import { i18n, type Locale } from './i18n/i18n.svelte';
import { cToF } from './temperature.svelte';
import type { TempUnit } from './types';

/** One temperature reading, as `system.sensors` sends it. */
export interface TemperatureSensor {
	/** hwmon chip name (`coretemp`, `nct6775`, `nvme`, …). */
	chip: string;
	/** Driver label, or the chip name when the driver publishes none. */
	label: string;
	/** hwmon attribute base (`temp1`), stable row identity. */
	attribute: string;
	/** Current reading in degrees Celsius, one decimal. */
	celsius: number;
	/** The chip's own `tempN_max` ceiling, when published. */
	max_celsius: number | null;
	/** The chip's own `tempN_crit` trip point, when published. */
	critical_celsius: number | null;
}

/** One fan tachometer reading. `rpm: 0` is a stopped fan, not a missing one. */
export interface FanSensor {
	chip: string;
	label: string;
	attribute: string;
	rpm: number;
}

/** One voltage rail reading, in volts. */
export interface VoltageSensor {
	chip: string;
	label: string;
	attribute: string;
	volts: number;
}

/** `system.sensors` result. All three arrays are empty on a machine with no sensors. */
export interface SensorsReport {
	temperatures: TemperatureSensor[];
	fans: FanSensor[];
	voltages: VoltageSensor[];
}

/** How a temperature reading is presented. */
export type SensorTone = 'normal' | 'hot' | 'critical';

/**
 * A temperature is "hot" from this fraction of the chip's own critical trip
 * point. 90 % — a chip that counts down at 105 °C is worth flagging at 94.5 °C,
 * which is where throttling usually already started, and one that trips at
 * 80 °C is flagged at 72 °C rather than at the same absolute number.
 */
export const HOT_AT_FRACTION_OF_CRITICAL = 0.9;

export type ToneThresholds = Pick<
	TemperatureSensor,
	'celsius' | 'max_celsius' | 'critical_celsius'
>;

/**
 * Classify one temperature reading.
 *
 *   - `critical` — at or above the chip's `crit` (the hard trip point);
 *   - `hot` — within the last 10 % below `crit`, or at/above `max`;
 *   - `normal` — everything else, **including** a chip that publishes no limits
 *     at all. "No limit published" is not evidence of a problem, and inventing
 *     an absolute threshold here (say "80 °C is hot") would cry wolf on a
 *     passive NVMe that idles at 70 °C and stay silent on a CPU that throttles
 *     at 65 °C.
 *
 * Limits of `0` (or any non-positive value) are treated as absent: a driver that
 * leaves `tempN_crit` at zero must not paint every reading red.
 */
export function sensorTone(temp: ToneThresholds): SensorTone {
	if (!Number.isFinite(temp.celsius)) return 'normal';

	const critical = temp.critical_celsius;
	if (critical != null && critical > 0) {
		if (temp.celsius >= critical) return 'critical';
		if (temp.celsius >= critical * HOT_AT_FRACTION_OF_CRITICAL) return 'hot';
	}

	const max = temp.max_celsius;
	if (max != null && max > 0 && temp.celsius >= max) return 'hot';

	return 'normal';
}

/** Badge variant for a tone: solid red = critical, outlined red = hot, muted = normal. */
export function sensorToneVariant(tone: SensorTone): 'secondary' | 'outline' | 'destructive' {
	if (tone === 'critical') return 'destructive';
	if (tone === 'hot') return 'outline';
	return 'secondary';
}

/**
 * Extra class for the numeric value. Deliberately only `text-destructive-foreground` for
 * the two alarming tones and nothing for normal: the tone is also carried in
 * text by the badge, so colour is never the only signal.
 */
export function sensorToneValueClass(tone: SensorTone): string {
	return tone === 'normal' ? '' : 'text-destructive-foreground';
}

/**
 * Formatter cache keyed by locale + unit, deliberately not by time: a formatter
 * built for the previous language must not be reused after the operator
 * switches (I18N.md §4.2), and `Intl` objects are safe to keep per locale.
 *
 * `temperature.svelte.ts` holds the whole-degree renderer; sensor readings need
 * one decimal, which is the only reason for a second formatter.
 */
const unitFormats = new Map<string, Intl.NumberFormat>();

function unitFormat(locale: Locale, unit: TempUnit): Intl.NumberFormat {
	const key = `${locale}|${unit}`;
	let format = unitFormats.get(key);
	if (!format) {
		format = new Intl.NumberFormat(locale, {
			style: 'unit',
			unit: unit === 'fahrenheit' ? 'fahrenheit' : 'celsius',
			unitDisplay: 'short',
			minimumFractionDigits: 1,
			maximumFractionDigits: 1
		});
		unitFormats.set(key, format);
	}
	return format;
}

/** The locale in force at the moment of the call — never captured at import. */
function resolveLocale(locale?: Locale): Locale {
	return locale ?? i18n.locale;
}

/**
 * Render a Celsius reading in the operator's unit and locale, with the degree
 * glyph `Intl` uses for that language (`45.0°C` in both English and 中文 today,
 * but the spacing and glyph are the locale's own, not a hardcoded `°C`).
 *
 * One decimal throughout: the engine quantises to 0.1 °C, so a whole-degree
 * display would hide the difference between 44.9 and 45.1. A missing or
 * non-finite reading renders as an em dash rather than `NaN°C`.
 */
export function formatSensorTemperature(celsius: number, unit: TempUnit, locale?: Locale): string {
	if (!Number.isFinite(celsius)) return '—';
	const value = unit === 'fahrenheit' ? cToF(celsius) : celsius;
	// Round to the displayed precision first, then normalise `-0`: a reading of
	// -0.04 °C rounds to zero and must read `0.0°C`, not `-0.0°C`.
	const rounded = Math.round(value * 10) / 10;
	return unitFormat(resolveLocale(locale), unit).format(rounded === 0 ? 0 : rounded);
}

/** Fan speed digits only; the unit word comes from the catalog so it can be translated. */
export function formatSensorRpm(rpm: number, locale?: Locale): string {
	return Number.isFinite(rpm) ? formatFixed(rpm, 0, locale) : '—';
}

/** Rail voltage with the millivolt precision the kernel reports (3 decimals). */
export function formatSensorVolts(volts: number, locale?: Locale): string {
	return Number.isFinite(volts) ? formatFixed(volts, 3, locale) : '—';
}

export interface SensorCounts {
	temperatures: number;
	fans: number;
	voltages: number;
	total: number;
}

export function sensorCounts(report: SensorsReport | null): SensorCounts {
	const temperatures = report?.temperatures.length ?? 0;
	const fans = report?.fans.length ?? 0;
	const voltages = report?.voltages.length ?? 0;
	return { temperatures, fans, voltages, total: temperatures + fans + voltages };
}

/**
 * Whether there is anything to show. `null` (not fetched yet, or the RPC failed)
 * is "no": an empty card is worse than no card, so the dashboard hides it until
 * a real reading arrives.
 */
export function hasSensors(report: SensorsReport | null): boolean {
	return sensorCounts(report).total > 0;
}
