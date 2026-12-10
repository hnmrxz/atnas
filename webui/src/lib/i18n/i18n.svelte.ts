/**
 * ATNAS i18n — reactive locale holder.
 *
 * Svelte 5 runes: `$state` lives on a class instance exported from a `.svelte.ts`
 * module, so any template reading `i18n.t(...)` re-renders when the locale
 * changes. No subscription plumbing at call sites.
 *
 * Persistence is per browser (localStorage). A box-wide default would need an
 * engine setting plus a redeploy; tracked separately.
 */

import { catalogs, type Catalog, type Locale } from './catalogs';

const STORAGE_KEY = 'atnas:locale';

function readStoredLocale(): string | null {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
	} catch {
		// Storage can throw in private mode / blocked-cookie contexts; a UI must
		// still render, so treat it as "no preference".
		return null;
	}
}

function writeStoredLocale(value: string): void {
	try {
		if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, value);
	} catch {
		/* non-fatal: the choice just will not survive a reload */
	}
}

export const LOCALES: { id: Locale; native: string; english: string }[] = [
	{ id: 'en', native: 'English', english: 'English' },
	{ id: 'zh-CN', native: '简体中文', english: 'Chinese (Simplified)' }
];

class I18n {
	locale = $state<Locale>('en');

	/** Called once from the root layout; safe on the server (no-op there). */
	init(): void {
		// Guard on the exact globals used, not on `window`: the test environment
		// stubs localStorage and document without providing window.
		const stored = readStoredLocale();
		if (stored === 'en' || stored === 'zh-CN') {
			this.locale = stored;
		} else {
			const nav = (typeof navigator !== 'undefined' ? navigator.language : '').toLowerCase();
			this.locale = nav.startsWith('zh') ? 'zh-CN' : 'en';
		}
		this.applyDocumentLang();
	}

	set(next: Locale): void {
		if (next !== 'en' && next !== 'zh-CN') return;
		this.locale = next;
		writeStoredLocale(next);
		this.applyDocumentLang();
	}

	/**
	 * Translate `key`, substituting `{name}` placeholders.
	 * Fallback order: requested locale -> English -> the key itself, so a missing
	 * translation degrades to English rather than to a blank label.
	 */
	t(key: string, params?: Record<string, string | number>): string {
		const dict: Catalog = catalogs[this.locale] ?? catalogs.en;
		const raw = dict[key] ?? catalogs.en[key] ?? key;
		if (!params) return raw;
		return raw.replace(/\{(\w+)\}/g, (whole, name: string) =>
			name in params ? String(params[name]) : whole
		);
	}

	private applyDocumentLang(): void {
		if (typeof document === 'undefined') return;
		document.documentElement.setAttribute('lang', this.locale);
	}
}

export const i18n = new I18n();

// Resolve the locale as soon as this module is first imported in a browser, so
// the first render already uses the operator's language. Doing this at module
// load rather than in a component hook removes an ordering dependency: every
// entry point that imports i18n gets the right language, including the login
// screen, which renders before any authenticated layout runs.
if (typeof localStorage !== 'undefined') i18n.init();

/** Convenience for non-component modules (navigation, helpers). */
export function t(key: string, params?: Record<string, string | number>): string {
	return i18n.t(key, params);
}

export type { Locale, Catalog };
