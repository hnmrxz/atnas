import { t } from './i18n/i18n.svelte';

/**
 * Scrub schedule model + display.
 *
 * The preset id is a persisted/API value: it is what the schedule editor's
 * dropdown is bound to, and `scrubScheduleValue()` turns it into the cron string
 * the engine stores. Those stay English (and `manual` becomes `null` on the
 * wire); only the human-readable summary is translated.
 */
export type ScrubSchedulePreset = 'manual' | 'daily' | 'weekly' | 'monthly' | 'custom';

const PRESET_CRON: Record<Exclude<ScrubSchedulePreset, 'manual' | 'custom'>, string> = {
	daily: '0 2 * * *',
	weekly: '0 2 * * 0',
	monthly: '0 2 1 * *',
};

export function scrubSchedulePreset(schedule: string | null | undefined): ScrubSchedulePreset {
	const cron = schedule?.trim();
	if (!cron) return 'manual';
	if (cron === PRESET_CRON.daily) return 'daily';
	if (cron === PRESET_CRON.weekly) return 'weekly';
	if (cron === PRESET_CRON.monthly) return 'monthly';
	return 'custom';
}

export function scrubScheduleValue(preset: ScrubSchedulePreset, custom: string): string | null | undefined {
	if (preset === 'manual') return null;
	if (preset === 'custom') return custom.trim() || undefined;
	return PRESET_CRON[preset];
}

/**
 * Human-readable summary for a stored cron string.
 *
 * The four presets reuse the `operations.*` labels the schedule editor's own
 * options use, so the summary and the dropdown cannot describe the same schedule
 * two different ways. A custom schedule is shown as its cron expression (kept
 * Latin - it is what the operator typed and what the engine evaluates) plus a
 * `UTC` marker, which is a time-zone id rather than a word to translate.
 *
 * Computed per call, not at module scope: `t()` is reactive.
 */
export function scrubScheduleSummary(schedule: string | null | undefined): string {
	const cron = schedule?.trim();
	switch (scrubSchedulePreset(cron)) {
		case 'manual': return t('operations.manualOnly');
		case 'daily': return t('operations.daily');
		case 'weekly': return t('operations.weekly');
		case 'monthly': return t('operations.monthly');
		case 'custom': return t('operations.customSchedule', { cron: cron ?? '' });
	}
}

/**
 * Backend timestamps are UTC instants; the rendered form keeps them explicit and
 * zone-neutral ("2026-09-15 02:00:00 UTC"). The suffix is the time-zone id, so it
 * stays Latin in both locales - the same reason `operations.nextCron` wraps it.
 */
export function formatUtcTimestamp(timestamp: string): string {
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return `${timestamp} (UTC)`;
	return date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}
