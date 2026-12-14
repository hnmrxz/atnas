import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// D3 of docs/ui-design-system.md: every app page has the SAME three parts —
// toolbar (where am I + what is the main action), filter bar, content — plus an
// empty state that invites. This is the template the other apps copy, so it is
// pinned structurally: the anchors are what a later app must also provide.

const ROOT = process.cwd();
const PHOTOS = readFileSync(
	join(ROOT, 'src', 'lib', 'components', 'photos', 'PhotosView.svelte'),
	'utf8'
);

describe('app page template (D3)', () => {
	it('has a toolbar that states the scope and the primary action', () => {
		expect(PHOTOS).toContain('data-app-toolbar');
		expect(PHOTOS).toContain('data-app-scope');
		// The primary action is the default (filled) button, not another outline:
		// Choosing the photo folder is THE first thing a new library needs.
		expect(PHOTOS).toMatch(/<Button size="sm" onclick=\{\(\) => \(view\.pickerOpen = true\)\}>/);
	});

	it('has a filter bar that is its own band', () => {
		expect(PHOTOS).toContain('data-app-filters');
	});

	it('has exactly one content region', () => {
		expect((PHOTOS.match(/data-app-content/g) ?? []).length).toBe(1);
	});

	it('has an empty state with a way out of it', () => {
		expect(PHOTOS).toContain('data-app-empty');
		// The empty state carries an action, not just an apology.
		const empty = PHOTOS.slice(PHOTOS.indexOf('data-app-empty'));
		expect(empty.slice(0, 500)).toContain('view.pickerOpen = true');
	});
});
