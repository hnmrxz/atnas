// Design-system ratchet.
//
// Purpose: the project rule is "a capability counts only when an acceptance test
// proves it, never because a menu or a component file exists". The WebUI had no
// such gate — 4 of the 11 UI primitives were imported zero times, and nothing
// failed when that happened (RISK-REGISTER R8/R14).
//
// This test turns UI debt into numbers that can only move in one direction:
// a refactor that reintroduces a native control, a hard-coded palette colour or a
// sub-12px font fails CI. Lowering a baseline is expected; raising one requires
// editing this file, which is a reviewable act.
//
// Counting rules (must stay identical to how the baselines were measured):
//   - walk src/
//   - include *.svelte and *.ts
//   - EXCLUDE src/lib/components/ui/**  (the primitives themselves are not debt)
//   - EXCLUDE *.test.ts                 (tests are not product UI)
//
// Baselines measured 2026-12-10 on main @ 72d51b1b, 145 files scanned.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(process.cwd(), 'src');
const PRIMITIVES = join(SRC, 'lib', 'components', 'ui');

function walk(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) {
			if (p === PRIMITIVES) continue;
			walk(p, out);
		} else if (name.endsWith('.svelte') || name.endsWith('.ts')) {
			if (name.endsWith('.test.ts')) continue;
			out.push(p);
		}
	}
	return out;
}

const FILES = walk(SRC);

function occ(re: RegExp): number {
	let n = 0;
	for (const f of FILES) n += (readFileSync(f, 'utf8').match(re) ?? []).length;
	return n;
}

/**
 * Assert a metric is at or below its recorded ceiling.
 * Lower is always better; when this fails, either fix the regression or lower
 * the constant here on purpose.
 */
function atMost(name: string, baseline: number, re: RegExp) {
	const actual = occ(re);
	expect(
		actual,
		`${name}: ${actual} occurrences, ceiling is ${baseline}. ` +
			`This gate exists so UI debt cannot silently grow — reduce it, or ` +
			`change the constant deliberately in this file.`
	).toBeLessThanOrEqual(baseline);
}

describe('design system ratchet', () => {
	it('scans a plausible number of source files', () => {
		// Guards against the walker silently returning nothing (which would make
		// every ceiling below trivially pass).
		expect(FILES.length).toBeGreaterThanOrEqual(120);
	});

	describe('native controls may only be replaced, never added', () => {
		// 529 <Button> vs 231 native <button>: the primitive is already the default.
		it('native <button>', () => atMost('native <button>', 231, /<button/g));
		it('native <input>', () => atMost('native <input>', 226, /<input/g));
		// <Select> primitive exists but has never been adopted.
		it('native <select>', () => atMost('native <select>', 117, /<select/g));
		it('native <table>', () => atMost('native <table>', 39, /<table/g));
	});

	describe('primitives that exist but are never imported', () => {
		// These four ship in the tree and are used zero times. They must not grow
		// (there is nothing to grow) and the point is to make the death visible.
		it('<Select> adoption stays at zero until it is really adopted', () =>
			atMost('<Select>', 0, /<Select/g));
		it('<Table> adoption stays at zero until it is really adopted', () =>
			atMost('<Table>', 0, /<Table/g));
		it('<Tooltip> adoption stays at zero until it is really adopted', () =>
			atMost('<Tooltip>', 0, /<Tooltip/g));
		it('<Separator> adoption stays at zero until it is really adopted', () =>
			atMost('<Separator>', 0, /<Separator/g));
		it('<Skeleton> adoption stays at zero until it is really adopted', () =>
			atMost('<Skeleton>', 0, /<Skeleton/g));
	});

	describe('theming and typography', () => {
		// 983 hard-coded Tailwind palette classes vs 10 `dark:` variants: theming is
		// carried by hard-coded colours that happen to look acceptable in both
		// themes, not by semantic tokens.
		it('hard-coded palette classes', () =>
			atMost('hard-coded palette classes', 983, /(?:bg|text|border|ring|from|to|via)-(?:red|green|blue|yellow|amber|orange|purple|pink|indigo|teal|cyan|lime|emerald|rose|fuchsia|violet|sky|slate|gray|zinc|neutral|stone)-\d{2,3}/g));
		// Arbitrary sub-12px sizes: `text-[0.6rem]` is 9.6px.
		it('arbitrary small font sizes', () =>
			atMost('arbitrary small font sizes', 301, /text-\[0\.(?:5|6|7)\d*rem\]|text-\[(?:9|10|11)px\]/g));
		it('dark: variants are not a growth vector', () => atMost('dark: variants', 10, /dark:/g));
	});

	describe('accessibility', () => {
		// 62 required-field hints vs 8 aria-invalid: validation is mostly colour-only.
		it('aria-invalid', () => atMost('aria-invalid', 8, /aria-invalid/g));
		it('role="progressbar"', () => atMost('role="progressbar"', 1, /role="progressbar"/g));
		// WCAG 2.3.3: 16 animate-pulse sites and no reduced-motion escape hatch.
		it('animate-pulse sites without a reduced-motion gate', () =>
			atMost('animate-pulse', 16, /animate-pulse/g));
		it('every page must carry an <h1> (debt may only shrink)', () => {
			const pages: string[] = [];
			const collect = (dir: string) => {
				for (const name of readdirSync(dir)) {
					const p = join(dir, name);
					if (statSync(p).isDirectory()) collect(p);
					else if (name === '+page.svelte') pages.push(p);
				}
			};
			collect(join(SRC, 'routes'));
			const missing = pages.filter((p) => !/<h1/.test(readFileSync(p, 'utf8')));
			expect(pages.length, 'route page count changed unexpectedly').toBeGreaterThanOrEqual(29);
			expect(
				missing.length,
				`pages without <h1> (${missing.length}, ceiling 25): ${missing
					.map((p) => p.slice(SRC.length + 1))
					.join(', ')}`
			).toBeLessThanOrEqual(25);
		});
	});

	describe('dangerous-action confirmation strength', () => {
		// Only 5 sites require typing a name; 79 use single-click `confirm()`.
		// This one is a FLOOR: stronger confirmation is the direction.
		it('typed-name confirmations must not decrease', () => {
			expect(occ(/confirmDangerous\(/g)).toBeGreaterThanOrEqual(5);
		});
		it('single-click confirmations may only shrink', () =>
			atMost('await confirm(', 79, /await confirm\(/g));
	});
});
