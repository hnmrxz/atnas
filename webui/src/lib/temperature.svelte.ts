/** Temperature display helper. Internal storage and alert thresholds are
 * always Celsius — this module only converts at render time so a user
 * preference for Fahrenheit never leaks into stored data.
 *
 * The number and the unit glyph go through `Intl` keyed off the language in
 * force at call time (I18N.md §3 item 5, §5 item 3): `25°C` in English and
 * `25°C` in Chinese today, but the decimal separator and the unit glyph are
 * whatever the locale's unit formatting says rather than a hardcoded `°C`
 * string. What does NOT change is the unit choice (a `celsius`/`fahrenheit`
 * setting is a preference, not a locale) or the rounding: whole degrees, as
 * before, including the red disk threshold. */

import { i18n, type Locale } from './i18n/i18n.svelte';
import type { TempUnit } from './types';

let _unit = $state<TempUnit>('celsius');

export const tempUnit = {
	get current(): TempUnit {
		return _unit;
	},
	set(unit: TempUnit) {
		_unit = unit;
	},
};

export function cToF(c: number): number {
	return c * 9 / 5 + 32;
}

function resolveLocale(locale?: Locale): Locale {
	return locale ?? i18n.locale;
}

// Keyed by locale + unit, so switching language gets a new formatter instead of
// reusing one built for the previous language (I18N.md §4.2).
const unitFormats = new Map<string, Intl.NumberFormat>();

function unitFormat(locale: Locale, unit: TempUnit): Intl.NumberFormat {
	const key = `${locale}|${unit}`;
	let fmt = unitFormats.get(key);
	if (!fmt) {
		fmt = new Intl.NumberFormat(locale, {
			style: 'unit',
			unit: unit === 'fahrenheit' ? 'fahrenheit' : 'celsius',
			unitDisplay: 'short',
			maximumFractionDigits: 0,
		});
		unitFormats.set(key, fmt);
	}
	return fmt;
}

/** Render a Celsius value in the active unit, with the degree symbol.
 * Pass `null` for missing readings — caller decides whether to render
 * "—" or hide the row entirely. */
export function formatTemp(c: number | null, unit: TempUnit = _unit, locale?: Locale): string | null {
	if (c == null || !Number.isFinite(c)) return null;
	const converted = unit === 'fahrenheit' ? cToF(c) : c;
	const rounded = Math.round(converted);
	// `Math.round(-0.4)` is `-0`; Intl renders that as `-0°C`. Normalise so the
	// sign shown is always the sign of the rounded value.
	return unitFormat(resolveLocale(locale), unit).format(rounded === 0 ? 0 : rounded);
}

/** Just the unit's degree label, without a value — for column headers
 * and metric labels like "Disk Temperature (°C)". */
export function tempUnitLabel(unit: TempUnit = _unit, locale?: Locale): string {
	const parts = unitFormat(resolveLocale(locale), unit).formatToParts(0);
	const label = parts.find((part) => part.type === 'unit')?.value;
	return label ?? (unit === 'fahrenheit' ? '°F' : '°C');
}
