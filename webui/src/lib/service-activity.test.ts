/**
 * The activity feed is the event-snapshot case from I18N.md §4.2: a row used to
 * be created with `i18n.t(...)` already applied, so every row that existed
 * before a language switch stayed in the old language for its whole lifetime
 * (the feed keeps 8 rows and never re-renders their text).
 *
 * Rows now store keys and engine values; these tests hold a row fixed and
 * re-read it in both languages, which is exactly what a switch does.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { i18n } from './i18n/i18n.svelte';
import { activityAction, activityDetail, type ServiceActivity } from './service-activity';

const AT = new Date('2026-12-10T18:47:43Z');

function row(overrides: Partial<ServiceActivity> = {}): ServiceActivity {
	return {
		id: 1,
		service: 'NUT (UPS)',
		action: 'enable',
		status: 'pending',
		pendingKey: 'services.waitingForManager',
		time: AT,
		...overrides
	};
}

afterEach(() => i18n.set('en'));

describe('activity rows', () => {
	const cases: {
		name: string;
		entry: ServiceActivity;
		enAction: string;
		zhAction: string;
		enDetail: string;
		zhDetail: string;
	}[] = [
		{
			name: 'pending behind the service manager',
			entry: row(),
			enAction: 'Enabling',
			zhAction: '正在启用',
			enDetail: 'Waiting for the service manager to finish.',
			zhDetail: '正在等待服务管理器完成。'
		},
		{
			name: 'pending because NUT applies a config',
			entry: row({ pendingKey: 'services.nutApplyDetail' }),
			enAction: 'Enabling',
			zhAction: '正在启用',
			enDetail:
				'Applying firewall rules, probing the UPS over USB, and starting NUT services. This can take up to two minutes.',
			zhDetail: '正在应用防火墙规则、通过 USB 探测 UPS，并启动 NUT 服务。这最多可能需要两分钟。'
		},
		{
			name: 'succeeded and enabled/running',
			entry: row({ status: 'success', result: { enabled: true, running: true } }),
			enAction: 'Enabling',
			zhAction: '正在启用',
			enDetail: 'Enabled and running.',
			zhDetail: '已启用，运行中。'
		},
		{
			name: 'succeeded and disabled/stopped',
			entry: row({ action: 'disable', status: 'success', result: { enabled: false, running: false } }),
			enAction: 'Disabling',
			zhAction: '正在停用',
			enDetail: 'Disabled and stopped.',
			zhDetail: '已停用，已停止。'
		},
		{
			name: 'failed',
			entry: row({ status: 'error', result: null }),
			enAction: 'Enabling',
			zhAction: '正在启用',
			enDetail: 'The request failed. Refreshing the current service state.',
			zhDetail: '请求失败，正在刷新当前服务状态。'
		}
	];

	for (const c of cases) {
		it(`${c.name} — en`, () => {
			i18n.set('en');
			expect(activityAction(c.entry)).toBe(c.enAction);
			expect(activityDetail(c.entry)).toBe(c.enDetail);
		});

		it(`${c.name} — zh-CN`, () => {
			i18n.set('zh-CN');
			expect(activityAction(c.entry)).toBe(c.zhAction);
			expect(activityDetail(c.entry)).toBe(c.zhDetail);
		});
	}

	it('re-renders a row that already happened when the language changes', () => {
		// One row object, created once — the switch must not need a new row.
		const entry = row({ status: 'success', result: { enabled: true, running: false } });
		i18n.set('en');
		const english = `${activityAction(entry)} ${entry.service}: ${activityDetail(entry)}`;
		i18n.set('zh-CN');
		const chinese = `${activityAction(entry)} ${entry.service}: ${activityDetail(entry)}`;

		expect(english).toBe('Enabling NUT (UPS): Enabled and stopped.');
		expect(chinese).toBe('正在启用 NUT (UPS): 已启用，已停止。');
		expect(english).not.toBe(chinese);
	});

	it('keeps the engine display name verbatim in both languages', () => {
		for (const locale of ['en', 'zh-CN'] as const) {
			i18n.set(locale);
			// The row's `service` is `proto.display_name` from the engine, not copy.
			expect(activityAction(row())).not.toContain('NUT');
		}
	});
});
