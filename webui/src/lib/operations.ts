import type { Operation } from './types';
import { t } from './i18n/i18n.svelte';

/**
 * Operation detail lines are rendered by the (already translated) operations
 * page, so the wording has to come from the catalog too - otherwise a Chinese
 * user reads "Last run 3d ago · clean" inside an otherwise-Chinese card.
 *
 * Everything here is computed inside the function on purpose: `t()` reads the
 * locale from a `$state` singleton, so a value read during render re-renders
 * when the operator switches language. A module-level constant built from `t()`
 * would freeze the language at import time.
 */

/** Compact relative age, e.g. "3d ago" / "3 天前". */
function relativeAge(unixSeconds: number, nowSeconds: number): string {
	const delta = Math.max(0, Math.floor(nowSeconds) - unixSeconds);
	if (delta < 60) return t('operations.agoSeconds', { n: delta });
	if (delta < 3600) return t('operations.agoMinutes', { n: Math.floor(delta / 60) });
	if (delta < 86400) return t('operations.agoHours', { n: Math.floor(delta / 3600) });
	return t('operations.agoDays', { n: Math.floor(delta / 86400) });
}

/** Compact duration, e.g. "2h 1m" / "2 小时 1 分钟". */
function duration(seconds: number): string {
	if (seconds < 60) return t('operations.durSeconds', { n: seconds });
	if (seconds < 3600) return t('operations.durMinutes', { n: Math.floor(seconds / 60) });
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	return minutes
		? t('operations.durHoursMinutes', { hours, minutes })
		: t('operations.durHours', { n: hours });
}

const KIND_KEYS: Record<string, string> = {
	scrub: 'operations.kindScrub',
	evacuate: 'operations.kindEvacuate',
	remove: 'operations.kindRemove',
	reconcile: 'operations.kindReconcile',
	copygc: 'operations.kindCopygc',
	copy: 'operations.kindCopy'
};

/**
 * One operation's identity across polls. The Operations page, the shell status
 * band and the live announcer all key rows the same way, so a row that changes
 * `state` is the same operation while a different `target` is a different one.
 */
export function operationKey(kind: string, fs: string, target?: string | null): string {
	return `${kind}:${fs}:${target ?? ''}`;
}

/** Translate an engine operation kind, falling back to the wire value. */
export function operationKindLabel(kind: string): string {
	const key = KIND_KEYS[kind];
	return key ? t(key) : kind;
}

/**
 * `last_outcome` is an engine enum, not display text: the values stay English on
 * the wire and only the label is translated. `Record<NonNullable<...>>` keeps
 * this exhaustive - a new outcome added to the type breaks the build here.
 */
const OUTCOME_KEYS: Record<NonNullable<Operation['last_outcome']>, string> = {
	ok: 'operations.outcomeOk',
	errors: 'operations.outcomeErrors',
	corrected: 'operations.outcomeCorrected',
	uncorrected: 'operations.outcomeUncorrected',
	failed_corrected: 'operations.outcomeFailedCorrected',
	failed_uncorrected: 'operations.outcomeFailedUncorrected',
	failed: 'operations.outcomeFailed',
	cancelled: 'operations.outcomeCancelled'
};

export function operationDetail(
	operation: Operation,
	nowSeconds = Date.now() / 1000,
): string {
	if (operation.kind !== 'scrub' || operation.state === 'running' || operation.last_run_at == null) {
		// Live progress and engine-supplied detail ("42%", "Enabled") pass through
		// verbatim: they are server data, not UI copy.
		return operation.detail;
	}
	const lastRun = t('operations.lastRun', {
		age: relativeAge(operation.last_run_at, nowSeconds),
	});
	const outcome = operation.last_outcome
		? t(OUTCOME_KEYS[operation.last_outcome])
		: t('operations.outcomeCompleted');
	return operation.last_duration_secs != null
		? t('operations.lastRunTook', {
				lastRun,
				outcome,
				duration: duration(operation.last_duration_secs),
			})
		: t('operations.lastRunOutcome', { lastRun, outcome });
}
