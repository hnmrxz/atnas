import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// D5 of docs/ui-design-system.md: ONE page header. Before this, three shapes
// coexisted — `.page-head` + `.page-title` (backups, storage), a hand-rolled
// `text-2xl font-semibold` h1 (downloads), and a toolbar-embedded title
// (photos). Same information, three type scales.
//
// The component wraps the pre-existing `.page-*` CSS, so pages that already used
// that convention are unchanged. The guards below keep new pages from inventing
// a fourth shape.

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, 'src', ...path.split('/')), 'utf8');

const COMPONENT = read('lib/components/ui/page-header.svelte');
const MIGRATED = [
	'lib/components/downloads/DownloadsView.svelte',
	'lib/components/backups/BackupsView.svelte',
	'lib/components/storage/StorageView.svelte'
];

describe('one page header (D5)', () => {
	it('the component carries title, subtitle and the actions slot', () => {
		expect(COMPONENT).toContain('data-page-header');
		expect(COMPONENT).toContain('data-page-title');
		expect(COMPONENT).toContain('data-page-subtitle');
		expect(COMPONENT).toContain('class="page-head"');
		expect(COMPONENT).toContain('class="page-title"');
		expect(COMPONENT).toContain('{@render actions()}');
	});

	it('the migrated views use it and no longer hand-roll a heading scale', () => {
		for (const path of MIGRATED) {
			const source = read(path);
			expect(source, path).toContain('ui/page-header.svelte');
			expect(source, path).toContain('<PageHeader');
			expect(source, path).not.toContain('text-2xl font-semibold');
			expect(source, path).not.toContain('<h1 class="page-title"');
		}
	});
});
