import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The shell used to carry a classic sidebar that became an off-canvas drawer
// below `md`. P1 of docs/desktop-consolidation-plan.md deleted that rail
// entirely: navigation is the desktop, at every width. These guards pin the new
// contract — and, just as important, that the old one cannot grow back.
//
// Source guards, not DOM assertions: the test environment has no layout engine.
// The rendered behaviour is verified on the deployed box (smoke-desktop / A6).

const layout = readFileSync(join(process.cwd(), 'src', 'routes', '+layout.svelte'), 'utf8');

describe('the shell has no navigation rail at any width', () => {
	it('renders no sidebar and keeps no drawer machinery', () => {
		expect(layout).not.toContain('<aside');
		expect(layout).not.toContain('id="app-sidebar"');
		expect(layout).not.toContain('aria-controls="app-sidebar"');
	});

	it('offers exactly one way back to the desk, labelled for every width', () => {
		expect((layout.match(/data-desktop-home-link/g) ?? []).length).toBe(1);
		expect(layout).toContain('href={DESKTOP_HOME}');
		// The label must survive at 375px, where the visible text is hidden: the
		// sr-only copy is the accessible name.
		expect(layout).toContain("{i18n.t('desktop.desktopMode')}");
		expect(layout).toContain('sr-only');
	});
});
