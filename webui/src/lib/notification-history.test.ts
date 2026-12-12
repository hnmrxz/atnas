/**
 * Notification-history view model, really tested.
 *
 * Fixtures are payloads as `atnas_system::notifications::DeliveryRecord`
 * serializes them (see `engine/atnas-system/src/notifications.rs`). The masking
 * and error-scrubbing assertions belong to the Rust store, which owns them; the
 * UI must never see a raw recipient, so every fixture here already carries the
 * masked form the engine sends.
 *
 * Not proven here (needs a browser): the section's layout and the inline test
 * result rendering.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { catalogs } from '$lib/i18n/catalogs';
import { i18n } from '$lib/i18n/i18n.svelte';
import {
	channelFilterOptions,
	channelKindLabel,
	filterDeliveries,
	isFailureOutcome,
	outcomeBadgeVariant,
	outcomeLabelKey,
	type DeliveryOutcome,
	type NotificationDelivery
} from './notification-history';

afterEach(() => {
	i18n.set('en');
});

const t = (key: string) => i18n.t(key);

function delivery(overrides: Partial<NotificationDelivery> = {}): NotificationDelivery {
	return {
		ts: 1_800_000_000,
		event_type: 'alert.fired',
		event_id: 'alert-1',
		alert_rule: 'Disk failing',
		channel_id: 'mail',
		channel_name: 'Email',
		channel_kind: 'smtp',
		target: 'j***@example.com',
		outcome: 'delivered',
		error: null,
		retries: 0,
		...overrides
	};
}

describe('outcome badges', () => {
	it('maps every engine outcome to a badge variant', () => {
		const expected: Record<DeliveryOutcome, 'secondary' | 'destructive' | 'outline'> = {
			delivered: 'secondary',
			failed: 'destructive',
			skipped: 'outline',
			rate_limited: 'outline'
		};
		for (const [outcome, variant] of Object.entries(expected)) {
			expect(outcomeBadgeVariant(outcome as DeliveryOutcome), outcome).toBe(variant);
		}
	});

	it('labels every outcome through the catalog', () => {
		const outcomes: DeliveryOutcome[] = ['delivered', 'failed', 'skipped', 'rate_limited'];
		for (const outcome of outcomes) {
			const key = outcomeLabelKey(outcome);
			const label = catalogs.en[key];
			expect(label, `en is missing ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN is missing ${key}`).toBeTruthy();
			expect(outcomeLabelKey(outcome)).toBe(`settings.notif.outcome.${outcome}`);
		}
	});

	it('only treats failed and rate-limited as "a human was not told"', () => {
		expect(isFailureOutcome('failed')).toBe(true);
		expect(isFailureOutcome('rate_limited')).toBe(true);
		expect(isFailureOutcome('delivered')).toBe(false);
		expect(isFailureOutcome('skipped')).toBe(false);
	});

	it('labels a known channel kind and degrades an unknown one to its wire value', () => {
		expect(channelKindLabel('smtp', t)).toBe(catalogs.en['settings.notif.kind.smtp']);
		expect(channelKindLabel('carrier-pigeon', t)).toBe('carrier-pigeon');
	});
});

describe('channel filter', () => {
	it('offers configured channels in config order', () => {
		const options = channelFilterOptions(
			[
				{ id: 'mail', name: 'Email' },
				{ id: 'phone', name: 'My phone' }
			],
			[]
		);
		expect(options).toEqual([
			{ value: 'mail', label: 'Email' },
			{ value: 'phone', label: 'My phone' }
		]);
	});

	it('keeps a deleted channel reachable through its recorded rows', () => {
		const options = channelFilterOptions(
			[{ id: 'mail', name: 'Email' }],
			[
				delivery({ channel_id: 'mail', channel_name: 'Email' }),
				delivery({ channel_id: 'old-hook', channel_name: 'Old hook' }),
				// A second row from the same deleted channel must not duplicate
				// the filter chip.
				delivery({ channel_id: 'old-hook', channel_name: 'Old hook' })
			]
		);
		expect(options).toEqual([
			{ value: 'mail', label: 'Email' },
			{ value: 'old-hook', label: 'Old hook' }
		]);
	});

	it('filters by channel id and drops every other channel', () => {
		const rows = [
			delivery({ channel_id: 'mail' }),
			delivery({ channel_id: 'phone', channel_kind: 'telegram' })
		];
		expect(filterDeliveries(rows, { channel: 'phone', failuresOnly: false })).toEqual([rows[1]]);
		expect(filterDeliveries(rows, { channel: '', failuresOnly: false })).toEqual(rows);
	});

	it('failures-only keeps failed and rate-limited rows, not skipped or delivered', () => {
		const rows = [
			delivery({ outcome: 'delivered' }),
			delivery({ outcome: 'failed', error: 'webhook error 404' }),
			delivery({ outcome: 'skipped', error: 'channel disabled' }),
			delivery({ outcome: 'rate_limited' })
		];
		expect(
			filterDeliveries(rows, { channel: '', failuresOnly: true }).map((row) => row.outcome)
		).toEqual(['failed', 'rate_limited']);
	});

	it('applies both filters together', () => {
		const rows = [
			delivery({ channel_id: 'mail', outcome: 'failed' }),
			delivery({ channel_id: 'phone', outcome: 'failed' }),
			delivery({ channel_id: 'phone', outcome: 'delivered' })
		];
		expect(
			filterDeliveries(rows, { channel: 'phone', failuresOnly: true }).map((row) => row.channel_id)
		).toEqual(['phone']);
	});

	it('preserves newest-first order rather than re-sorting', () => {
		const rows = [
			delivery({ ts: 300, channel_id: 'mail' }),
			delivery({ ts: 200, channel_id: 'mail' }),
			delivery({ ts: 100, channel_id: 'mail' })
		];
		expect(filterDeliveries(rows, { channel: 'mail', failuresOnly: false }).map((row) => row.ts)).toEqual([
			300, 200, 100
		]);
	});
});
