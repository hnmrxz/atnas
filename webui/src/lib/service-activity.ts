/**
 * The services page's activity feed — the row shape and the two functions that
 * turn a stored row into a sentence.
 *
 * This lives outside `routes/services/+page.svelte` so the composition can be
 * tested without mounting the page, and because the interesting property is a
 * data-shape one: a row stores a **key** and an **instant**, never a rendered
 * string. That is what lets a language switch re-label rows that are already on
 * screen instead of leaving them in the language they were created in
 * (I18N.md §4.2). The page calls these two functions from its template, so the
 * `i18n.locale` they read is tracked by the render.
 */

import { i18n } from './i18n/i18n.svelte';

export type ServiceActivity = {
	id: number;
	service: string;
	/** Which verb the row reports. */
	action: 'enable' | 'disable';
	status: 'pending' | 'success' | 'error';
	/** Why the row is still pending — a key, identical in every locale. */
	pendingKey?: 'services.nutApplyDetail' | 'services.waitingForManager';
	/** The manager's answer once the call returned; `null` when it failed. */
	result?: { enabled: boolean; running: boolean } | null;
	/** Instant the row was created/updated; formatted at render time. */
	time: Date;
};

/** The verb at the head of a feed row, in the language selected *now*. */
export function activityAction(entry: ServiceActivity): string {
	return i18n.t(entry.action === 'enable' ? 'services.enabling' : 'services.disabling');
}

/** The sentence under a feed row, in the language selected *now*. */
export function activityDetail(entry: ServiceActivity): string {
	if (entry.status === 'pending') return i18n.t(entry.pendingKey ?? 'services.waitingForManager');
	if (entry.status === 'success' && entry.result) {
		return i18n.t('services.resultSentence', {
			state: entry.result.enabled
				? i18n.t('services.enabledState')
				: i18n.t('services.disabledState'),
			run: entry.result.running
				? i18n.t('services.runningState')
				: i18n.t('services.stoppedState')
		});
	}
	return i18n.t('services.requestFailed');
}
