/** A partial or complete locale dictionary. */
export type Catalog = Record<string, string>;

/**
 * One fragment contributes both locales for a domain. Keeping both in one file
 * means an agent translating a page cannot add an English key without also
 * facing its Chinese counterpart in the same edit.
 */
export interface Cell {
	en: Catalog;
	zhCN: Catalog;
}

export type Locale = 'en' | 'zh-CN';