import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * R88 guard — the installed-app state filter in the App Center.
 *
 * The filter must stay derived from the real `app.status` the engine returns.
 * No made-up states, no extra RPC, and the counts/chips stay in the same file
 * as the installed strip so they cannot drift to a second app list.
 */
const SOURCE = readFileSync(new URL('../lib/components/apps/AppsView.svelte', import.meta.url), 'utf8');

describe('App Center installed state filter (v3.1, R88)', () => {
	it('filters on the real app.status only', () => {
		expect(SOURCE).toContain("app.status === 'running'");
		expect(SOURCE).toContain("installedState === 'all'");
		expect(SOURCE).toContain('stripRowsAll');
		expect(SOURCE).toContain('stripRunning');
	});

	it('has the three honest states and their i18n keys', () => {
		for (const key of [
			'apps.installedStateLabel',
			'apps.installedStateAll',
			'apps.installedStateRunning',
			'apps.installedStateStopped',
			'apps.installedStateEmpty'
		]) {
			expect(SOURCE, key).toContain(key);
		}
		expect(SOURCE).not.toContain('installedStateRecommended');
	});

	it('keeps the empty state reachable by resetting both filters', () => {
		expect(SOURCE).toContain("view.search = ''; installedState = 'all';");
	});
});
