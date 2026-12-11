/**
 * The z-index scale: tokens in `src/app.css`, utilities in `src/lib/z.ts`.
 *
 * No DOM is needed for the contract that matters — "is every named layer
 * declared, and does the numeric order match the meaning?" — so this test reads
 * both files and asserts them together. Whether a given element actually paints
 * on top is a browser question; the browser gate owns that.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Z, Z_ORDER, type ZLayer } from './z';

const APP_CSS = readFileSync(join(process.cwd(), 'src', 'app.css'), 'utf8');
const TOKEN_SOURCE = readFileSync(join(process.cwd(), 'src', 'lib', 'z.ts'), 'utf8');

/** `--z-<name>: <number>;` declarations, comments stripped so prose cannot count. */
const css = APP_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = new Map<string, number>();
for (const match of css.matchAll(/--z-([a-z]+):\s*(\d+)\s*;/g)) {
	tokens.set(match[1], Number(match[2]));
}

describe('z-index tokens', () => {
	it('declares exactly the named layers', () => {
		expect([...tokens.keys()].sort()).toEqual([...Z_ORDER].sort());
	});

	it('orders layers so the dock covers windows, overlays cover popovers, and toasts cover everything', () => {
		const z = (layer: ZLayer) => tokens.get(layer) as number;
		// The relations the R0 brief states, in one place.
		expect(z('base'), 'content is the floor').toBe(0);
		expect(z('window'), 'a window is above the base').toBeGreaterThan(z('base'));
		expect(z('dock'), 'the dock is above windows').toBeGreaterThan(z('window'));
		expect(z('overlay'), 'an overlay is above windows').toBeGreaterThan(z('window'));
		expect(z('overlay'), 'a modal covers the shell chrome below it').toBeGreaterThan(z('dock'));
		expect(z('overlay'), 'a modal covers the shell popovers below it').toBeGreaterThan(
			z('popover')
		);
		expect(z('palette'), 'the palette is above overlays').toBeGreaterThan(z('overlay'));
		expect(z('toast'), 'a toast is above everything, including the palette').toBeGreaterThan(
			z('palette')
		);
	});

	it('keeps Z_ORDER identical to the numeric order', () => {
		const numeric = [...tokens.entries()].sort((a, b) => a[1] - b[1]).map(([name]) => name);
		expect([...Z_ORDER]).toEqual(numeric);
	});

	it('exposes every layer as a var() utility class', () => {
		for (const layer of Z_ORDER) {
			expect(Z[layer], `${layer} is missing from the Z map`).toBe(
				`z-[var(--z-${layer})]`
			);
			// The literal must be in the module source: Tailwind v4 scans `.ts`
			// files and generates the class from the string, so an interpolated
			// class would be silently absent from the built CSS.
			expect(TOKEN_SOURCE).toContain(`'z-[var(--z-${layer})]'`);
		}
	});
});
