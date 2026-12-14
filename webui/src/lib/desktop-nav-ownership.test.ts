import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// D2 of docs/ui-design-system.md: the desktop icon area lists the operator's
// PINNED apps, the dock lists favourites + running windows, and the app list is
// the ONE complete catalogue. Before this, all three offered every app, which is
// the "four navigation systems" complaint in the review.
//
// These are structural guards: the visible arrangement is covered by the
// browser gates (and, on a real appliance, by smoke-desktop).

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, 'src', ...path.split('/')), 'utf8');

const PAGE = read('routes/desktop/+page.svelte');
const WORKSPACE = read('lib/components/desktop/DesktopWorkspace.svelte');
const DOCK = read('lib/components/desktop/DesktopDock.svelte');

describe('desktop navigation has one owner per job (D2)', () => {
	it('the icon area lists pinned apps, not every app', () => {
		// The membership is `dockFavourites` — the same set the dock's favourite
		// group uses, so the two cannot disagree.
		expect(PAGE).toContain('desktopPreferences.dockFavourites.includes(item.pageId as string)');
		// The full derivation is still what it filters: no second visibility list.
		expect(PAGE).toContain('deriveDockItems(navigationContext)');
	});

	it('the app list stays the complete catalogue', () => {
		// `desktopCatalogue(...)` is the one derivation the launcher renders.
		expect(PAGE).toContain('desktopCatalogue(navigationContext, {');
		expect(WORKSPACE).toContain('<DesktopAppList');
	});

	it('the dock takes membership from the same preference, not from the page', () => {
		expect(DOCK).toContain('desktopPreferences.dockFavourites');
	});

	it('an empty pin set is an invitation, not an error', () => {
		expect(PAGE).toContain('const noPinned = $derived(');
		expect(PAGE).toContain('{noPinned}');
		expect(WORKSPACE).toContain('data-desktop-pin-empty');
		expect(WORKSPACE).toContain("i18n.t('desktop.pinEmpty.action')");
	});
});
