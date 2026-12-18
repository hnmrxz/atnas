import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalogs } from './i18n/catalogs';

const PAGE = readFileSync(join(process.cwd(), 'src', 'routes', 'logs', '+page.svelte'), 'utf8');

describe('logs keyword filter semantics (R170)', () => {
	it('does not call the text scan structured severity or log level', () => {
		expect(PAGE).not.toContain('LogLevelFilter');
		expect(PAGE).not.toContain('levelFilter');
		expect(PAGE).not.toContain('logLevelOf');
		expect(PAGE).toContain('KeywordFilter');
		expect(PAGE).toContain('keywordFilter');
		expect(PAGE).toContain('keywordClassOf');
		expect(catalogs.en['logs.levelLabel']).toContain('Keyword filter');
		expect(catalogs['zh-CN']['logs.levelLabel']).toContain('关键词筛选');
	});

	it('explains the distinction and gives a clear way out of an empty filtered view', () => {
		expect(PAGE).toContain("i18n.t('logs.keywordFilterNote')");
		expect(PAGE).toContain('data-logs-filtered-empty');
		expect(PAGE).toContain("i18n.t('logs.noMatch')");
		expect(PAGE).toContain('function clearLogFilters()');
		expect(PAGE).toContain("searchQuery = ''");
		expect(PAGE).toContain("keywordFilter = 'all'");
		expect(catalogs.en['logs.keywordFilterNote']).toContain('not structured severity');
		expect(catalogs['zh-CN']['logs.keywordFilterNote']).toContain('不代表结构化严重级别');
	});

	it('never hides a real load error behind a keyword/search filter', () => {
		expect(PAGE).toContain('if (loadError) return out;');
		expect(PAGE).toContain('const filteredOut = $derived(');
		expect(PAGE).toContain('!loadError && displayContent.length > 0');
	});
});
