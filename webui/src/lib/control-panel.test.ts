import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pageIdForPath, PAGE_POLICY } from './permissions';

/**
 * R68 guard for the DSM-style Control Panel landing page.
 *
 * The page is a pure directory over existing routes: it must keep the eight
 * domains, every link must point at a real management page (a PageId with a
 * policy), and the page must keep reading the role-filtered navigation rather
 * than listing every route, phoning an RPC or mounting privileged components.
 * Source-level like the other shell guards in this repo.
 */
const SOURCE = readFileSync(new URL('../routes/control-panel/+page.svelte', import.meta.url), 'utf8');

const DOMAIN_IDS = [
	'files-media',
	'storage',
	'protection',
	'apps',
	'network',
	'compute',
	'monitor',
	'system'
];

describe('control panel landing page (v3, R68)', () => {
	it('keeps the eight DSM domains, in order', () => {
		const positions = DOMAIN_IDS.map((id) => SOURCE.indexOf(`id: '${id}'`));
		expect(positions.every((p) => p > 0)).toBe(true);
		expect([...positions].sort((a, b) => a - b)).toEqual(positions);
	});

	it('links only to pages that exist and have a permission policy', () => {
		const hrefs = [...SOURCE.matchAll(/hrefs: \[([^\]]*)\]/g)].flatMap((match) =>
			[...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
		);
		expect(hrefs.length).toBeGreaterThan(15);
		for (const href of hrefs) {
			const pageId = pageIdForPath(href);
			expect(pageId, href).not.toBeNull();
			expect(PAGE_POLICY[pageId!], href).toBeDefined();
		}
	});

	it('is read-only, lists the role-filtered navigation and makes no RPC of its own', () => {
		expect(PAGE_POLICY['control-panel']).toEqual({ minRole: 'readonly', mutateRole: 'readonly' });
		expect(SOURCE).toContain('resolveNavigation(navigationContext)');
		expect(SOURCE).toContain('byHref.get(href)');
		expect(SOURCE).not.toContain('client.call');
		expect(SOURCE).not.toContain('{@html');
	});
});


/**
 * R87 guard — the Control Panel workspace: searchable, two-pane (grouped left
 * nav + content). Still a pure directory over role-filtered navigation: it may
 * not add an RPC, a second visibility list or raw HTML.
 */
describe('control panel workspace (v3.1, R87)', () => {
	it('has the search field and the two-pane workspace with a breadcrumb', () => {
		expect(SOURCE).toContain('data-control-panel-workspace');
		expect(SOURCE).toContain('bind:value={query}');
		expect(SOURCE).toContain("aria-current={domain.id === selected ? 'page' : undefined}");
		expect(SOURCE).toContain("i18n.t('controlPanel.noMatch', { query: query.trim() })");
		expect(SOURCE).toContain('selectedView');
	});

	it('filters by domain text and link label/href, without a new data source', () => {
		expect(SOURCE).toContain('.map((href) => byHref.get(href))');
		expect(SOURCE).toContain('link.label.toLowerCase().includes(q)');
		expect(SOURCE).not.toContain('client.call');
		expect(SOURCE).not.toContain('{@html');
	});
});
