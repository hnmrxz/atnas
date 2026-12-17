import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// D4 of docs/ui-design-system.md: ONE empty state. Every app page used to
// hand-roll its own — a bare sentence here, an icon and three lines there,
// sometimes an action, sometimes none. The rule: an empty state says what is
// empty, why it matters, and gives exactly one way out.
//
// The component is the source; these guards keep views from drifting back to
// bespoke markup. The rendered result is covered by the visual baselines.

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, 'src', ...path.split('/')), 'utf8');

const COMPONENT = read('lib/components/ui/empty-state.svelte');

const MIGRATED = [
	'lib/components/downloads/DownloadsView.svelte',
	'lib/components/files/FilesListing.svelte',
	'lib/components/files/FilesTrashDialogs.svelte',
	'lib/components/apps/TemplateGallery.svelte'
];

describe('one empty state (D4)', () => {
	it('the component carries the three parts and the optional action', () => {
		expect(COMPONENT).toContain('data-empty-state');
		expect(COMPONENT).toContain('data-empty-title');
		expect(COMPONENT).toContain('data-empty-body');
		expect(COMPONENT).toContain('actionLabel');
		// It reuses the shared `.empty` CSS block instead of inventing new styles.
		expect(COMPONENT).toContain('class="empty"');
	});

	it('the migrated views use it instead of their own markup', () => {
		for (const path of MIGRATED) {
			const source = read(path);
			expect(source, path).toContain('empty-state.svelte');
			expect(source, path).toContain('<EmptyState');
			// No hand-rolled empty title/icon left in the migrated views.
			expect(source, path).not.toContain('class="empty-title"');
			expect(source, path).not.toContain('<span class="empty-icon">');
		}
		// FilesView keeps composing the listing and trash surfaces that render it.
		const files = read('lib/components/files/FilesView.svelte');
		expect(files).toContain('<FilesListing');
		expect(files).toContain('<FilesTrashDialogs');
	});
});
