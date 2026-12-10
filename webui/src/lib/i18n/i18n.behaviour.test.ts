import { beforeEach, describe, expect, it } from 'vitest';
import { i18n } from './i18n.svelte';

// These tests exist because the first attempt at wiring the locale shipped a bug
// that no unit test caught: init() was inserted inside a function, so the login
// screen rendered English while the setting said Chinese. The behaviour that
// would have caught it is exactly this - setting a locale must immediately affect
// the document and persist.

describe('i18n runtime behaviour', () => {
	const attrs = new Map<string, string>();

	beforeEach(() => {
		// The node test environment has no DOM. Install the minimum this module
		// touches, per test, instead of stubbing it globally in vitest.setup.ts -
		// a global stub shadows the real-ish document other suites rely on.
		attrs.clear();
		(globalThis as unknown as { document: unknown }).document = {
			documentElement: {
				setAttribute: (k: string, v: string) => void attrs.set(k, v),
				getAttribute: (k: string) => attrs.get(k) ?? null
			}
		};
		i18n.set('en');
	});

	it('applies the locale to <html lang> immediately', () => {
		i18n.set('zh-CN');
		expect(document.documentElement.getAttribute('lang')).toBe('zh-CN');
		i18n.set('en');
		expect(document.documentElement.getAttribute('lang')).toBe('en');
	});

	it('persists the choice so a reload keeps it', () => {
		i18n.set('zh-CN');
		expect(localStorage.getItem('atnas:locale')).toBe('zh-CN');
	});

	it('translates through the merged catalogs, not a per-fragment lookup', () => {
		i18n.set('zh-CN');
		expect(i18n.t('nav.filesystems')).toBe('文件系统');
		expect(i18n.t('login.signIn')).toBe('登录');
		i18n.set('en');
		expect(i18n.t('nav.filesystems')).toBe('Filesystems');
	});

	it('falls back to English, then to the key, rather than rendering blank', () => {
		i18n.set('zh-CN');
		// A key that does not exist anywhere must come back as the key itself.
		expect(i18n.t('definitely.not.a.key')).toBe('definitely.not.a.key');
		// An interpolation that is not supplied must stay literal rather than
		// becoming "undefined" in the UI.
		expect(i18n.t('denied.detail', { page: 'X' })).toContain('{role}');
	});

	it('ignores a locale it does not have', () => {
		i18n.set('en');
		i18n.set('fr' as never);
		expect(i18n.locale).toBe('en');
	});
});
