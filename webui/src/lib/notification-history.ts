/**
 * Notification delivery history — the view model behind the Notifications tab.
 *
 * ## What this is, and what it is not
 *
 * The question this answers is "was a human actually told?". Each row is one
 * *attempt* the engine made to deliver one event through one channel, including
 * the attempts that failed, got rate-limited, or were skipped because the
 * channel was disabled. The recipient is already masked by the engine, the
 * error text is already bounded and scrubbed there, and the rows are read-only.
 *
 * It is deliberately **not** part of the global task centre
 * (`$lib/task-center.ts`). That panel aggregates *work the machine is doing* —
 * scrubs, backups, restores, downloads — and each row deep-links to the page
 * that owns the job. A delivered message is not a job: there is nothing to open,
 * it has no progress and no owner page. A rejected one is not a failed job
 * either: the machine did exactly what it was asked and the remote channel said
 * no. Folding delivery outcomes into the task centre would put a Telegram 429
 * next to a failing backup and leave the recipient — the only fact that matters
 * here — out of the row. So they stay separate, and this module owns the rows.
 *
 * ## What lives here
 *
 * Pure functions only, with no import of i18n at module scope (the same rule
 * `task-center.ts` follows): the translator is passed in, so a language switch
 * re-renders instead of freezing labels at import time, and the filter/badge
 * arithmetic is testable without a DOM.
 *
 * The wire types mirror `nasty_system::notifications::DeliveryRecord` /
 * `NotificationHistory` / `TestSendResult`, which are declared in
 * `engine/nasty-system/src/notifications.rs` and registered in
 * `engine/nasty-engine/src/registry/methods.rs`.
 */

/** Outcome of one delivery attempt, as the engine records it. */
export type DeliveryOutcome = 'delivered' | 'failed' | 'skipped' | 'rate_limited';

/**
 * One row. `target` and `error` are already masked/scrubbed by the engine; the
 * UI must render them verbatim and never re-derive them from channel config.
 */
export interface NotificationDelivery {
	/** Unix seconds (UTC). */
	ts: number;
	/** `alert.fired`, `alert.resolved`, or `test`. */
	event_type: string;
	event_id: string;
	/** Alert rule name when the send came from an alert. */
	alert_rule?: string | null;
	channel_id: string;
	channel_name: string;
	channel_kind: string;
	/** Masked recipient: `j***@example.com`, `***1234`, `https://host/***`. */
	target: string;
	outcome: DeliveryOutcome;
	/** Channel error text (failures) or skip reason, bounded by the engine. */
	error?: string | null;
	/** Retries spent before the outcome was final (webhook only, today). */
	retries: number;
}

/** One page of history plus the bounds the engine served it from. */
export interface NotificationHistory {
	records: NotificationDelivery[];
	/** Ring-buffer size; equal to the row count means older attempts were evicted. */
	capacity: number;
	/** Engine version that started recording — the honest lower bound. */
	since_version: string;
}

/** Result of a recorded test send (`system.notifications.test`). */
export interface TestSendResult {
	channel_id: string;
	channel_kind: string;
	target: string;
	outcome: DeliveryOutcome;
	error?: string | null;
	retries: number;
}

/** Active filters for the history list. */
export interface HistoryFilters {
	/** Channel id; `''` means every channel. */
	channel: string;
	/** Only failed / rate-limited attempts. */
	failuresOnly: boolean;
}

/** Catalog key naming an outcome badge. */
export function outcomeLabelKey(outcome: DeliveryOutcome): string {
	return `settings.notif.outcome.${outcome}`;
}

/**
 * Badge variant per outcome. `destructive` is reserved for a real failure;
 * a rate limit and a skip are not errors the operator must act on now, and
 * colouring them like a failure would hide the one row that matters.
 */
export function outcomeBadgeVariant(
	outcome: DeliveryOutcome
): 'secondary' | 'destructive' | 'outline' {
	switch (outcome) {
		case 'delivered':
			return 'secondary';
		case 'failed':
			return 'destructive';
		case 'skipped':
			return 'outline';
		case 'rate_limited':
			return 'outline';
	}
}

/** Outcomes that mean "a human was not told". */
export function isFailureOutcome(outcome: DeliveryOutcome): boolean {
	return outcome === 'failed' || outcome === 'rate_limited';
}

/**
 * Channel filter options: the configured channels (by display name, in config
 * order), then any channel that appears in history but no longer exists in the
 * config — deleted channels keep their rows, and hiding the filter for them
 * would make those rows unreachable.
 */
export function channelFilterOptions(
	channels: readonly { id: string; name: string }[],
	records: readonly NotificationDelivery[]
): { value: string; label: string }[] {
	const options = channels.map((channel) => ({
		value: channel.id,
		label: channel.name
	}));
	const known = new Set(options.map((option) => option.value));
	const orphans = new Map<string, string>();
	for (const record of records) {
		if (!known.has(record.channel_id) && !orphans.has(record.channel_id)) {
			orphans.set(record.channel_id, record.channel_name || record.channel_kind);
		}
	}
	for (const [value, label] of orphans) options.push({ value, label });
	return options;
}

/** Apply the channel and failure filters. Newest-first order is preserved. */
export function filterDeliveries(
	records: readonly NotificationDelivery[],
	filters: HistoryFilters
): NotificationDelivery[] {
	return records.filter((record) => {
		if (filters.channel && record.channel_id !== filters.channel) return false;
		if (filters.failuresOnly && !isFailureOutcome(record.outcome)) return false;
		return true;
	});
}

/**
 * Label for a channel kind. Known kinds resolve through the catalog; a kind
 * from a newer engine than this UI build falls back to the wire value, the same
 * way the task centre degrades an unknown operation kind.
 */
export function channelKindLabel(kind: string, t: (key: string) => string): string {
	const key = `settings.notif.kind.${kind}`;
	const label = t(key);
	return label === key ? kind : label;
}
