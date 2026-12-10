/**
 * The Secure Boot wizard is normally hidden, but when it is shown it is the
 * operator's only guide through a firmware ceremony, so its copy has to follow
 * the selected language like every page (I18N.md §3 item 5).
 *
 * Server rendering reaches the header/warning/loading branch (the engine call
 * happens in `onMount`, which does not run server-side); the phase-specific
 * copy is covered by the parameterized table below, which is where the
 * `{phase}` / `{vendor}` / `{code}` / `{date}` interpolations live.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import SecureBootEnrollmentWizard from './SecureBootEnrollmentWizard.svelte';
import { i18n } from '$lib/i18n/i18n.svelte';

function wizard(): string {
	const { body } = render(SecureBootEnrollmentWizard, {
		props: { visible: true, manufacturer: 'Supermicro' }
	});
	return body;
}

afterEach(() => i18n.set('en'));

describe('Secure Boot wizard chrome', () => {
	it('renders its heading, badge and warning in English', () => {
		const body = wizard();
		expect(body).toContain('Secure Boot enrollment');
		expect(body).toContain('Experimental');
		expect(body).toContain('Highly experimental.');
		expect(body).toContain('Back up your bcachefs encryption keys before starting.');
		expect(body).toContain('Loading…');
	});

	it('renders the same chrome in Chinese', () => {
		i18n.set('zh-CN');
		const body = wizard();
		expect(body).toContain('安全启动注册');
		expect(body).toContain('实验性');
		expect(body).toContain('高度实验性。');
		expect(body).toContain('开始前请先备份 bcachefs 加密密钥。');
		expect(body).toContain('正在加载…');
		expect(body).not.toContain('Highly experimental.');
	});

	it('stays hidden when the parent says it is not applicable', () => {
		const { body } = render(SecureBootEnrollmentWizard, {
			props: { visible: false, manufacturer: null }
		});
		expect(body).not.toContain('Secure Boot enrollment');
	});
});

describe('Secure Boot wizard interpolations', () => {
	const cases: {
		key: string;
		params: Record<string, string | number>;
		en: string;
		zh: string;
	}[] = [
		{
			key: 'secureBoot.forHardware',
			params: { vendor: 'Supermicro' },
			en: 'For your hardware (Supermicro)',
			zh: '针对你的硬件（Supermicro）'
		},
		{
			key: 'secureBoot.rebuildFailedExit',
			params: { code: 1 },
			en: 'Rebuild failed (exit 1).',
			zh: '重建失败（退出码 1）。'
		},
		{
			key: 'secureBoot.completeOn',
			params: { date: '12/10/2026, 6:47 PM' },
			en: 'Secure Boot enrollment complete on 12/10/2026, 6:47 PM.',
			zh: '安全启动注册已于 12/10/2026, 6:47 PM 完成。'
		}
	];

	for (const c of cases) {
		it(`${c.key} — en`, () => {
			i18n.set('en');
			expect(i18n.t(c.key, c.params)).toBe(c.en);
		});

		it(`${c.key} — zh-CN`, () => {
			i18n.set('zh-CN');
			expect(i18n.t(c.key, c.params)).toBe(c.zh);
		});
	}

	it('labels the engine phase through the catalogue, not with the raw identifier', () => {
		i18n.set('en');
		const english = i18n.t('secureBoot.phaseNotStarted');
		expect(english).toBe('not started');
		expect(i18n.t('secureBoot.phase', { phase: english })).toBe('Phase: not started');

		i18n.set('zh-CN');
		const chinese = i18n.t('secureBoot.phaseNotStarted');
		expect(chinese).toBe('未开始');
		expect(i18n.t('secureBoot.phase', { phase: chinese })).toBe('阶段：未开始');
	});

	it('keeps the BIOS menu path in English because the firmware prints it that way', () => {
		const steps = [
			'stepsSupermicro',
			'stepsAsrock',
			'stepsAsus',
			'stepsGigabyte',
			'stepsLenovo',
			'stepsFramework',
			'stepsDell',
			'stepsHpe'
		];
		i18n.set('en');
		const english = steps.map((name) => i18n.t(`secureBoot.${name}`));
		i18n.set('zh-CN');
		const chinese = steps.map((name) => i18n.t(`secureBoot.${name}`));

		for (const [index, step] of english.entries()) {
			const arrows = (step.match(/→/g) ?? []).length;
			expect(arrows, `${steps[index]} has a menu path`).toBeGreaterThan(0);
			// Translated instructions …
			expect(chinese[index], steps[index]).not.toBe(step);
			// … around an untranslated firmware menu path.
			expect(chinese[index], steps[index]).toContain('Secure Boot');
			expect((chinese[index].match(/→/g) ?? []).length, steps[index]).toBe(arrows);
		}
	});
});
