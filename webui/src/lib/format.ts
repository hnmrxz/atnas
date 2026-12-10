/**
 * Locale-aware value formatting (I18N.md §3 "未汉化" item 5, §5 item 3).
 *
 * ## Policy — what follows the language, and what deliberately does not
 *
 * Follows `i18n.locale` (via `Intl`, no dependency):
 *   - the decimal separator of every rendered number — `1.5 KiB` / `1,5 KiB`
 *   - date/time order, month and weekday names, `AM/PM` vs `上午/下午`
 *   - duration unit words — `2h 1m` / `2小时1分钟`
 *   - the degree glyph in the temperature label (`°C` / a locale's own symbol)
 *
 * Does NOT follow the language, on purpose:
 *   - **The unit system.** `B`/`KiB`/`MiB`/`GiB`/`TiB`/`PiB` stay Latin in both
 *     languages. They are binary (IEC) units, both benchmark products keep them
 *     Latin, and translating them would make a figure on screen
 *     unrecognisable against `smartctl`, the CLI and the engine's own output.
 *   - **Precision and thresholds.** One decimal above B and none below, the
 *     same 1024 step, the same unit a value lands in. Only presentation moves.
 *   - **Grouping for sizes and percentages** (`useGrouping: false`). Those
 *     values are copied and compared more often than summed, and `1023 B`
 *     (never `1,023 B`) is what every existing page showed. `formatNumber`
 *     keeps the locale's grouping for counts.
 *
 * ## Call-time locale (I18N.md §4.2)
 *
 * A module-level `i18n.t(...)`/`Intl.*(i18n.locale)` constant freezes the
 * language at import time. Every helper here resolves the locale **inside the
 * function**, so formatting recomputes when the operator switches language and
 * a `$derived` that calls one of these re-runs. `Intl` objects are memoised
 * *per locale*, which is safe: the cache key is the call-time locale, not the
 * import-time one.
 *
 * Every helper keeps its previous call signature and takes an optional trailing
 * `locale` for tests and one-off overrides; omitted, it uses the current
 * language, so not a single call site had to change.
 */

import { i18n, type Locale } from './i18n/i18n.svelte';

const BINARY_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const;

/** The locale in force at the moment of the call — never cached at import. */
function resolveLocale(locale?: Locale): Locale {
	return locale ?? i18n.locale;
}

// ── Intl formatter cache (keyed by locale + options, never by time) ──────────

const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();

function numberFormat(locale: Locale, options: Intl.NumberFormatOptions): Intl.NumberFormat {
	const key = `${locale}|${JSON.stringify(options)}`;
	let fmt = numberFormats.get(key);
	if (!fmt) {
		fmt = new Intl.NumberFormat(locale, options);
		numberFormats.set(key, fmt);
	}
	return fmt;
}

function dateFormat(locale: Locale, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
	const key = `${locale}|${JSON.stringify(options)}`;
	let fmt = dateFormats.get(key);
	if (!fmt) {
		fmt = new Intl.DateTimeFormat(locale, options);
		dateFormats.set(key, fmt);
	}
	return fmt;
}

// ── Numbers ─────────────────────────────────────────────────────────────────

/**
 * A plain number in the operator's locale. This is the replacement for the
 * `value.toLocaleString()` calls scattered through the pages: those follow the
 * *browser* language, which on an English browser stayed English after the
 * operator picked 中文.
 */
export function formatNumber(
	value: number,
	options: Intl.NumberFormatOptions = {},
	locale?: Locale
): string {
	if (value == null || !Number.isFinite(value)) return '0';
	return numberFormat(resolveLocale(locale), options).format(value);
}

/**
 * Fixed-precision number with grouping off — the primitive behind byte sizes
 * and the files page. Exported so `files-view.ts` can keep its own unit
 * thresholds while sharing the decimal separator.
 */
export function formatFixed(value: number, digits: number, locale?: Locale): string {
	const safe = value == null || !Number.isFinite(value) ? 0 : value;
	return numberFormat(resolveLocale(locale), {
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
		useGrouping: false
	}).format(safe);
}

/**
 * Human byte size in binary (1024) units: `8.4 MiB`, `91.2 GiB`, `0 B`.
 *
 * Units stay Latin and binary; only the number follows the locale. Negative
 * values keep their sign (`-1.5 KiB`) instead of the previous `NaN undefined`,
 * and values past PiB stay in PiB rather than overflowing the unit table.
 * `null`/`undefined`/`NaN` render as `0 B` so a missing dashboard reading
 * cannot throw.
 */
export function formatBytes(bytes: number, locale?: Locale): string {
	if (bytes == null || typeof bytes !== 'number' || !Number.isFinite(bytes)) return '0 B';
	const negative = bytes < 0;
	const magnitude = Math.abs(bytes);
	if (magnitude === 0) return '0 B';
	const rawIndex = Math.floor(Math.log(magnitude) / Math.log(1024));
	const index = Math.min(BINARY_UNITS.length - 1, Math.max(0, rawIndex));
	const value = magnitude / Math.pow(1024, index);
	const digits = index > 0 ? 1 : 0;
	const sign = negative ? '-' : '';
	return `${sign}${formatFixed(value, digits, locale)} ${BINARY_UNITS[index]}`;
}

/**
 * Returns a formatter that always uses the unit determined by `maxBytes`,
 * so all Y-axis ticks on a chart share the same unit. The returned closure
 * resolves the locale on every call — creating the formatter once must not
 * freeze the language.
 */
export function makeBytesFormatter(maxBytes: number, locale?: Locale): (v: number) => string {
	const safeMax = maxBytes != null && Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : 0;
	const index =
		safeMax > 0
			? Math.min(
					BINARY_UNITS.length - 1,
					Math.max(0, Math.floor(Math.log(safeMax) / Math.log(1024)))
				)
			: 0;
	const divisor = Math.pow(1024, index);
	const unit = BINARY_UNITS[index];
	const digits = index > 0 ? 1 : 0;
	return (v: number) => {
		const value = v != null && Number.isFinite(v) ? v : 0;
		return `${formatFixed(value / divisor, digits, locale)} ${unit}`;
	};
}

/**
 * `used / total` as a percentage, one decimal: `50.0%`, `33.3%`.
 *
 * A zero, missing or non-finite total renders `0%` — the same answer the
 * previous implementation gave for `total === 0`, and never `NaN%` in a table
 * cell.
 */
export function formatPercent(used: number, total: number, locale?: Locale): string {
	const loc = resolveLocale(locale);
	const missing =
		used == null ||
		total == null ||
		total === 0 ||
		!Number.isFinite(used) ||
		!Number.isFinite(total);
	if (missing) {
		return numberFormat(loc, {
			style: 'percent',
			maximumFractionDigits: 0,
			useGrouping: false
		}).format(0);
	}
	return numberFormat(loc, {
		style: 'percent',
		minimumFractionDigits: 1,
		maximumFractionDigits: 1,
		useGrouping: false
	}).format(used / total);
}

// ── Durations ───────────────────────────────────────────────────────────────

/**
 * `Intl.DurationFormat` is Stage 4 and shipped in Chrome 129 / Node 22, but the
 * WebUI is a static bundle that runs in whatever browser the operator has, so
 * it is feature-detected rather than assumed. Typed structurally to stay
 * independent of the TS lib target.
 */
interface DurationFormatLike {
	format(parts: Record<string, number>): string;
}
type DurationFormatConstructor = new (
	locale: string,
	options: Record<string, string>
) => DurationFormatLike;

const DurationFormatCtor: DurationFormatConstructor | undefined = (
	Intl as unknown as { DurationFormat?: DurationFormatConstructor }
).DurationFormat;

type DurationField = 'days' | 'hours' | 'minutes' | 'seconds';

const DURATION_FALLBACK_SUFFIX: Record<DurationField, string> = {
	days: 'd',
	hours: 'h',
	minutes: 'm',
	seconds: 's'
};

const durationFormats = new Map<string, DurationFormatLike>();

/**
 * Render the given fields in the locale's compact form. Fields listed in
 * `fields` display even when zero (`1h 0m`), exactly like the previous
 * template-based implementation.
 */
function renderDuration(
	parts: Partial<Record<DurationField, number>>,
	fields: readonly DurationField[],
	locale?: Locale
): string {
	const loc = resolveLocale(locale);
	if (DurationFormatCtor) {
		const key = `${loc}|${fields.join(',')}`;
		let fmt = durationFormats.get(key);
		if (!fmt) {
			const options: Record<string, string> = { style: 'narrow' };
			for (const field of fields) options[`${field}Display`] = 'always';
			fmt = new DurationFormatCtor(loc, options);
			durationFormats.set(key, fmt);
		}
		try {
			// DurationFormat requires integral values (it throws a RangeError for
			// a fractional second), and every caller truncates its own units.
			const integral: Record<string, number> = {};
			for (const field of fields) integral[field] = Math.trunc(parts[field] ?? 0);
			return fmt.format(integral);
		} catch {
			/* fall through to the ASCII form below */
		}
	}
	// Pre-DurationFormat browsers keep the previous English compact shape
	// (`7d 12h 30m`) instead of a blank cell. This is the one path that stays
	// English in a Chinese UI; every current browser uses the branch above.
	return fields.map((field) => `${parts[field] ?? 0}${DURATION_FALLBACK_SUFFIX[field]}`).join(' ');
}

/** Clamp a duration to a finite, non-negative number of seconds. */
function normaliseSeconds(seconds: number): number {
	if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return 0;
	return seconds;
}

/**
 * Compact duration without a day component: `45s`, `2m`, `2h 1m`
 * (`45秒`, `2分钟`, `2小时1分钟`). Unit choice and truncation are unchanged:
 * under a minute shows seconds, under an hour minutes, above that hours and
 * minutes; the minutes part is omitted when it is zero.
 */
export function formatDuration(seconds: number, locale?: Locale): string {
	const total = normaliseSeconds(seconds);
	if (total < 60) return renderDuration({ seconds: total }, ['seconds'], locale);
	if (total < 3600) return renderDuration({ minutes: Math.floor(total / 60) }, ['minutes'], locale);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	return minutes > 0
		? renderDuration({ hours, minutes }, ['hours', 'minutes'], locale)
		: renderDuration({ hours }, ['hours'], locale);
}

/**
 * Uptime: days, hours and minutes, with every component up to the largest
 * present one shown even when zero (`1d 0h 0m`, `1h 0m`, `0m`).
 * In Chinese the same shape reads `1天0小时0分钟`, `1小时0分钟`, `0分钟`.
 */
export function formatUptime(seconds: number, locale?: Locale): string {
	const total = normaliseSeconds(seconds);
	const days = Math.floor(total / 86400);
	const hours = Math.floor((total % 86400) / 3600);
	const mins = Math.floor((total % 3600) / 60);
	if (days > 0) return renderDuration({ days, hours, minutes: mins }, ['days', 'hours', 'minutes'], locale);
	if (hours > 0) return renderDuration({ hours, minutes: mins }, ['hours', 'minutes'], locale);
	return renderDuration({ minutes: mins }, ['minutes'], locale);
}

// ── Dates and times ─────────────────────────────────────────────────────────

/** A `Date`, epoch milliseconds, or an ISO string; `null` means "no value". */
export type DateInput = Date | number | string | null | undefined;

export interface DateFormatOptions {
	/** `medium` by default: `Dec 10, 2026` / `2026年12月10日`. */
	dateStyle?: 'full' | 'long' | 'medium' | 'short';
	/** `medium` by default: `6:47:43 PM` / `18:47:43`. */
	timeStyle?: 'full' | 'long' | 'medium' | 'short';
	/** Render with a 12/24-hour clock regardless of the locale default. */
	hour12?: boolean;
	/** IANA zone; the host timezone settings in ATNAS are not the browser's. */
	timeZone?: string;
	/**
	 * Append the zone's own name (`UTC`, `GMT+8`) after the time — the two
	 * backup pages label their timestamps with it because the engine records
	 * them in UTC.
	 *
	 * `Intl` refuses to combine `timeZoneName` with `timeStyle` (a `TypeError`),
	 * so the name is rendered by a second formatter and appended. The value
	 * still comes from `Intl`, so it is localised wherever the locale has its
	 * own word for the zone. Honoured by `formatDateTime` and `formatTime`
	 * only — a date alone has no time to label.
	 */
	timeZoneName?: 'short' | 'long';
}

function toDate(value: DateInput): Date | null {
	if (value == null) return null;
	const date = value instanceof Date ? value : new Date(value as string | number);
	return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Append the zone name when the caller asked for one. Rendered separately
 * because `Intl` rejects `timeZoneName` next to `timeStyle`.
 */
function appendZoneName(
	formatted: string,
	date: Date,
	locale: Locale,
	name: DateFormatOptions['timeZoneName'],
	timeZone: string | undefined
): string {
	if (!name) return formatted;
	const zone = dateFormat(locale, { timeZoneName: name, timeZone })
		.formatToParts(date)
		.find((part) => part.type === 'timeZoneName')?.value;
	return zone ? `${formatted} ${zone}` : formatted;
}

/**
 * Localised date + time. `null`/`undefined`/an invalid date render as an empty
 * string so a cell with a missing timestamp renders blank instead of throwing.
 */
export function formatDateTime(
	value: DateInput,
	options: DateFormatOptions = {},
	locale?: Locale
): string {
	const date = toDate(value);
	if (!date) return '';
	const { dateStyle = 'medium', timeStyle = 'medium', hour12, timeZone, timeZoneName } = options;
	const intlOptions: Intl.DateTimeFormatOptions = { dateStyle, timeStyle, timeZone };
	if (hour12 !== undefined) intlOptions.hour12 = hour12;
	const loc = resolveLocale(locale);
	return appendZoneName(dateFormat(loc, intlOptions).format(date), date, loc, timeZoneName, timeZone);
}

/** Localised date only: `Dec 10, 2026` / `2026年12月10日`. */
export function formatDate(
	value: DateInput,
	options: DateFormatOptions = {},
	locale?: Locale
): string {
	const date = toDate(value);
	if (!date) return '';
	const { dateStyle = 'medium', timeZone } = options;
	return dateFormat(resolveLocale(locale), { dateStyle, timeZone }).format(date);
}

/**
 * Localised time only. Pass `hour12: true` to honour a 12-hour clock setting;
 * the AM/PM marker is itself localised (`6:47 PM` / `下午06:47`) because it
 * comes from `Intl`, not from a hardcoded string.
 */
export function formatTime(
	value: DateInput,
	options: DateFormatOptions = {},
	locale?: Locale
): string {
	const date = toDate(value);
	if (!date) return '';
	const { timeStyle = 'medium', hour12, timeZone, timeZoneName } = options;
	const intlOptions: Intl.DateTimeFormatOptions = { timeStyle, timeZone };
	if (hour12 !== undefined) intlOptions.hour12 = hour12;
	const loc = resolveLocale(locale);
	return appendZoneName(dateFormat(loc, intlOptions).format(date), date, loc, timeZoneName, timeZone);
}

/**
 * Format a date/time from explicit `Intl` components.
 *
 * Three call sites need a shape that a `dateStyle`/`timeStyle` pair cannot
 * express, and `Intl` refuses to mix the two sets (`TypeError: Invalid option :
 * option weekday cannot be used with formatStyle`):
 *   - the dashboard's metrics range stamp, `12/10/2026, 6:47:43 PM`, which is
 *     exactly `Date#toLocaleString()`'s numeric date + time shape (a `short`
 *     date style would drop the century: `12/10/26`);
 *   - a chart axis tick with a two-digit hour (`06:47:43 PM`, where `medium`
 *     time style gives `6:47:43 PM`);
 *   - the schedule widget's calendar chip, which shows a month name and a
 *     day-of-month on its own, and a `Thu 18:47` label.
 *
 * It is the component-level counterpart to `formatDate`/`formatTime`: the same
 * call-time locale (never cached at import), the same per-locale formatter
 * cache, and no dependency on the browser language. Precision and zone stay the
 * caller's decision, passed in `components`.
 */
export function formatComponents(
	value: DateInput,
	components: Intl.DateTimeFormatOptions,
	locale?: Locale
): string {
	const date = toDate(value);
	if (!date) return '';
	return dateFormat(resolveLocale(locale), components).format(date);
}

/**
 * Fraction of the sum of physical disk sizes that bcachefs actually reports
 * as filesystem capacity after format. The rest is reserved for metadata,
 * journal, btree, and gc_reserve_percent (which defaults to 8). 0.91 is
 * what we observe for fresh single-tier mirrors against bcachefs 1.38 — it
 * varies a couple of points up or down depending on filesystem size and
 * bcachefs version, so anything that uses it is labelled "approximate" in
 * the UI.
 */
export const BCACHEFS_FS_OVERHEAD = 0.91;

/**
 * Estimate user-facing usable bytes given a raw byte total, a device count,
 * a replica count, and whether erasure coding is on. The math:
 *
 *   - Mirror (no EC): usable ≈ rawTotal / replicas
 *   - Erasure code (RAID-5 if replicas=2, RAID-6 if replicas=3):
 *       parity = replicas - 1
 *       usable ≈ rawTotal × (deviceCount - parity) / deviceCount
 *
 * Returns 0 for nonsensical inputs (no devices, EC with too few devices, etc.).
 *
 * Caveat baked into the doc and the UI tooltip: bcachefs lets subvolumes
 * override replica counts and apply different durability per file, so this
 * is an approximation for the simple-case configuration.
 */
export function estimateUsableBytes(
	rawTotal: number,
	deviceCount: number,
	replicas: number,
	erasureCode: boolean
): number {
	if (rawTotal <= 0 || deviceCount <= 0 || replicas <= 0) return 0;
	let factor: number;
	if (erasureCode) {
		const parity = replicas - 1;
		if (parity <= 0 || deviceCount <= parity) return 0;
		factor = (deviceCount - parity) / deviceCount;
	} else {
		factor = 1 / replicas;
	}
	return Math.floor(rawTotal * factor);
}
