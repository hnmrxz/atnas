import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The shell had no mobile layout: at a 400px viewport the 200px sidebar stayed in
// flow and left main exactly 200px wide, which a previous live capture measured
// (main.getBoundingClientRect().width === 200). Below `md` the sidebar is now an
// off-canvas drawer.
//
// These are source guards, not DOM assertions: the test environment has no layout
// engine, so measuring real rendered widths is not possible here. What they can do
// is fail loudly if the drawer's structural classes are deleted, which is the
// realistic regression (someone "tidying" the class list). The rendered behaviour
// is verified separately on the deployed box at 375/400px.

const layout = readFileSync(
	join(process.cwd(), 'src', 'routes', '+layout.svelte'),
	'utf8'
);

describe('responsive shell', () => {
	it('keeps the sidebar off-canvas below md and static above it', () => {
		const asideLine = layout
			.split('\n')
			.find((line) => line.includes('<aside class='));
		expect(asideLine, 'no <aside> found in the shell').toBeTruthy();
		const line = asideLine as string;
		// Off-canvas below md ...
		expect(line).toContain('fixed');
		expect(line).toContain('-translate-x-full');
		// ... back in flow from md up, so desktop layout is unchanged.
		expect(line).toContain('md:static');
		expect(line).toContain('md:translate-x-0');
	});

	it('has a backdrop that only exists below md', () => {
		// Without this, an open drawer has no way back except the toggle.
		const backdrop = layout
			.split('\n')
			.find((line) => line.includes('fixed inset-0 z-30'));
		expect(backdrop, 'no drawer backdrop found').toBeTruthy();
		expect(backdrop as string).toContain('md:hidden');
	});

	it('has a toggle that is keyboard reachable and labelled', () => {
		// The toggle must be a real control with an accessible name: it is the only
		// way to reach navigation on a phone.
		expect(layout).toContain("aria-label={i18n.t('nav.openMenu')}");
		expect(layout).toContain('aria-expanded={mobileSidebarOpen}');
		expect(layout).toContain('class="mr-1 md:hidden"');
	});

	it('closes the drawer when a navigation item is chosen', () => {
		// Both sidebar renderers call onNavigate; wrapping it keeps the drawer from
		// staying open over the page the user just picked.
		const wrapped = layout.match(/onNavigate=\{\(\) => \{[^}]*closeMobileSidebar\(\)/g) ?? [];
		expect(wrapped.length, 'onNavigate does not close the drawer').toBeGreaterThan(0);
	});
});
