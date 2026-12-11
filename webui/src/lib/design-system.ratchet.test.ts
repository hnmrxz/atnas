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

// ─── Z-INDEX RATCHET (DESKTOP.md §4.4) ──────────────────────────────────────
//
// The named scale lives in `src/app.css` (`--z-base` … `--z-toast`) and is
// addressed only through `src/lib/z.ts`. A literal `z-10` / `z-[60]` is a
// stacking layer with no declared relationship to any other layer — the exact
// condition the technical review blocked the desktop on. A new raw utility is
// therefore a new, unordered layer and must fail here.
//
// This is a shrink-only ceiling, not a ban yet, because R0 owned only the shell.
// The sites counted below are deliberately left behind, all for the same two
// reasons (scope and drift risk):
//
//   - the route pages (`routes/files`, `routes/apps`, `routes/vms`,
//     `routes/terminal`, `routes/portal`, `routes/filesystems`, `routes/+page`)
//     and the page components (`dashboard/widget-options`, `FilesGrid`,
//     `FilesMobileActionBar`, `PathPicker`, `PhotoLightbox`, `PhotoWall`,
//     `MaintenanceReboot`) are outside this change's file ownership; migrating
//     them would touch nine unrelated features at once;
//   - `components/Toasts.svelte` (z-[1000]) and `components/FileContextMenu.svelte`
//     (z-[60]) were also not in scope. Both sit exactly on the token values, so
//     migrating them later is a one-line change per file.
//
// `routes/+layout.svelte`'s drawer backdrop keeps its literal `z-30` ON PURPOSE:
// the mobile drawer is the one pair this scale cannot express without changing
// order. Its backdrop must stay below the fixed sidebar (`--z-dock: 30`), i.e.
// at the same value and earlier in the DOM; `responsive.test.ts` also asserts
// the literal class. The drawer (and its backdrop) is replaced by the desktop
// shell in R1, so it is left untouched and reported rather than half-migrated.
//
// `ui/` is already excluded by the walker: the primitives are not debt.
// `src/lib/z.ts` is excluded because it is the token module — its class strings
// contain no digits, but an exemption keeps a future fallback (`z-[999]`) from
// hiding there.
//
// WHEN RAISING THIS NUMBER IS NEVER CORRECT. Lower it when a leftover is
// migrated; if a new surface needs a stacking layer, add it to `app.css` and use
// `Z.<layer>`.

const TOKEN_MODULE = join(SRC, 'lib', 'z.ts');
/**
 * `z-10`, `z-[60]`, `focus-within:z-50`, `-z-10`; a token's `z-[var(--z-…)]` has
 * no digits. The leading lookbehind keeps `translate-z-0` (a 3D transform, not a
 * stacking layer) out of the count.
 */
const RAW_Z = /(?<![\w-])-?z-\[?\d+\]?/g;

/**
 * Comments are stripped so prose ("we used to write z-50 here") cannot fail the
 * gate, the same rule `permissions.test.ts` applies to its gate detector. This
 * only removes non-code text; a class attribute is never inside a comment.
 */
function codeOnly(source: string): string {
	return source
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/^\s*\/\/.*$/gm, '');
}

function rawZIndexSites(): { file: string; count: number }[] {
	const sites: { file: string; count: number }[] = [];
	for (const file of FILES) {
		if (file === TOKEN_MODULE) continue;
		const count = (codeOnly(readFileSync(file, 'utf8')).match(RAW_Z) ?? []).length;
		if (count > 0) sites.push({ file: file.slice(SRC.length + 1), count });
	}
	return sites.sort((a, b) => a.file.localeCompare(b.file));
}

describe('z-index ratchet', () => {
	it('raw z-index utilities may only decrease', () => {
		const sites = rawZIndexSites();
		const total = sites.reduce((sum, site) => sum + site.count, 0);
		const breakdown = sites.map((site) => `${site.file} (${site.count})`).join(', ');
		// Measured 2026-12-11 after migrating the shell: command palette (was
		// z-[60]), task centre (was z-50), the top-bar menus (z-50), the sidebar
		// (z-40), the busy/reconnect overlays (z-50). The R1 desktop components
		// (`components/desktop/**`) already use the token map, so they contribute
		// zero here.
		expect(
			total,
			`raw z-index utilities: ${total}, ceiling 43. ` +
				`Every one is an unordered stacking layer — use Z.<layer> from $lib/z.ts ` +
				`or lower this ceiling. Sites: ${breakdown}`
		).toBeLessThanOrEqual(43);
	});

	it('the shell surfaces use the token map, not literals', () => {
		// A regression that puts `z-50` back on a migrated surface would still be
		// under the ceiling above (the leftovers dominate); this pins the shells
		// that R0 explicitly moved.
		for (const file of [
			'routes/+layout.svelte',
			'lib/components/CommandPalette.svelte',
			'lib/components/TaskCenter.svelte'
		]) {
			const source = codeOnly(readFileSync(join(SRC, file), 'utf8'));
			const literals = (source.match(RAW_Z) ?? []).filter(
				// The drawer backdrop's z-30 is the one documented leave-behind:
				// it must stay below the dock (30) at the same value, and R1
				// replaces the mobile drawer wholesale.
				(literal) => !(file === 'routes/+layout.svelte' && literal === 'z-30')
			);
			expect(literals, `${file} reintroduced a raw z utility`).toEqual([]);
			expect(source, `${file} does not use the token map`).toContain('Z.');
		}
	});
});
