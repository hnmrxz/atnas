import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * R88 guard — the installed-app state filter in the App Center.
 *
 * The filter must stay derived from the real `app.status` the engine returns.
 * No made-up states, no extra RPC. v3.4 (R163) moved the strip's markup into
 * InstalledAppsPanel.svelte; the state (stripRowsAll/stripRunning) and the
 * InstalledState owner remain in AppsView.svelte, so the guard reads the view
 * for state and the panel for the rendered chips/copy — together they are the
 * one installed-strip surface and cannot drift to a second app list.
 */
const VIEW = readFileSync(new URL('../lib/components/apps/AppsView.svelte', import.meta.url), 'utf8');
const PANEL = readFileSync(new URL('../lib/components/apps/InstalledAppsPanel.svelte', import.meta.url), 'utf8');
const CATALOGUE = readFileSync(new URL('../lib/components/apps/AppsCataloguePanel.svelte', import.meta.url), 'utf8');
const SURFACE = `${VIEW}\n${PANEL}\n${CATALOGUE}`;

describe('App Center installed state filter (v3.1, R88)', () => {
	it('filters on the real app.status only', () => {
		expect(VIEW).toContain("app.status === 'running'");
		expect(VIEW).toContain("installedState === 'all'");
		expect(VIEW).toContain('stripRowsAll');
		expect(VIEW).toContain('stripRunning');
		// The panel renders only the rows the view derived; it never lists apps itself.
		expect(PANEL).toContain('stripRows');
		expect(PANEL).not.toContain('apps.list');
	});

	it('has the three honest states and their i18n keys', () => {
		for (const key of [
			'apps.installedStateLabel',
			'apps.installedStateAll',
			'apps.installedStateRunning',
			'apps.installedStateStopped',
			'apps.installedStateEmpty'
		]) {
			expect(SURFACE, key).toContain(key);
		}
		expect(SURFACE).not.toContain('installedStateRecommended');
	});

	it('keeps the empty state reachable by resetting both filters', () => {
		// The reset button asks the view to clear the search and the state filter;
		// the view remains the owner of both pieces of state.
		expect(PANEL).toContain("onsearch(''); onstate('all');");
		expect(VIEW).toContain('onSearch={(value) => (view.search = value)}');
		expect(VIEW).toContain('bind:installedState');
		expect(CATALOGUE).toContain('onsearch={onSearch}');
		expect(CATALOGUE).toContain('onstate={(state) => (installedState = state)}');
		expect(VIEW).toContain('search={view.search}');
	});
});
