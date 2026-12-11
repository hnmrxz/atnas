import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { catalogs } from './catalogs';
import { LOCALES } from './i18n.svelte';

describe('i18n catalogs', () => {
	it('has exactly the locales the selector offers', () => {
		const declared = LOCALES.map((l) => l.id).sort();
		const present = Object.keys(catalogs).sort();
		expect(present).toEqual(declared);
	});

	it('every locale carries the same key set as English', () => {
		// A half-translated addition must fail here rather than silently falling
		// back to English at runtime for one locale only.
		const english = Object.keys(catalogs.en).sort();
		for (const locale of Object.keys(catalogs)) {
			const keys = Object.keys(catalogs[locale as keyof typeof catalogs]).sort();
			const missing = english.filter((k) => !keys.includes(k));
			const extra = keys.filter((k) => !english.includes(k));
			expect(missing, `${locale} is missing keys: ${missing.join(', ')}`).toEqual([]);
			expect(extra, `${locale} has keys English lacks: ${extra.join(', ')}`).toEqual([]);
		}
	});

	it('no value is empty, and no zh-CN value is left in English by accident', () => {
		for (const [locale, dict] of Object.entries(catalogs)) {
			for (const [key, value] of Object.entries(dict)) {
				expect(value.trim(), `${locale} ${key} is empty`).not.toBe('');
			}
		}
		// Spot-check the strings a user sees first, so an accidental copy-paste of
		// the English file into zh-CN cannot pass.
		expect(catalogs['zh-CN']['nav.filesystems']).toBe('文件系统');
		expect(catalogs['zh-CN']['login.signIn']).toBe('登录');
		expect(catalogs['zh-CN']['common.save']).toBe('保存');
	});

	it('placeholders in a translation match the English placeholders', () => {
		// `{page} needs {role} access` translated without {role} would render a
		// sentence with a hole in it.
		const holders = (s: string) => (s.match(/\{(\w+)\}/g) ?? []).sort();
		for (const locale of Object.keys(catalogs)) {
			for (const [key, value] of Object.entries(catalogs.en)) {
				const other = catalogs[locale as keyof typeof catalogs][key];
				expect(holders(other), `${locale}/${key} placeholder mismatch`).toEqual(holders(value));
			}
		}
	});
});

describe('i18n coverage ratchet', () => {
	// Count user-visible English sentences still hardcoded in templates.
	// The number may only shrink: translating a page lowers it, and adding a new
	// untranslated page raises it, which fails here on purpose.
	//
	// Scope (widened for the desktop work, DESKTOP.md §4.5 last row): route pages
	// AND shared components. The old walker looked at `src/routes/**/+page.svelte`
	// only, which meant an entire new piece of shell chrome — a dock, a window
	// title bar, a taskbar — could ship in English with every gate green. The
	// `ui/` primitives are excluded because they carry no copy of their own, and
	// non-component `lib/**` files are excluded because they are code, not
	// templates. `src/lib/components/**/*.svelte` is now in scope.
	//
	// This is a heuristic: it looks for literal text nodes inside templates that
	// contain at least three words and start with a capital, which is what a
	// reviewer would call "a sentence the user can read". Keys and code are
	// excluded by construction (they are not text nodes).
	const ROUTES = join(process.cwd(), 'src', 'routes');
	const COMPONENTS = join(process.cwd(), 'src', 'lib', 'components');
	const PRIMITIVES = join(COMPONENTS, 'ui');

	function pageFiles(dir: string, out: string[] = []): string[] {
		for (const name of readdirSync(dir)) {
			const p = join(dir, name);
			if (statSync(p).isDirectory()) pageFiles(p, out);
			else if (name === '+page.svelte') out.push(p);
		}
		return out;
	}

	function componentFiles(dir: string = COMPONENTS, out: string[] = []): string[] {
		for (const name of readdirSync(dir)) {
			const p = join(dir, name);
			if (statSync(p).isDirectory()) {
				if (p === PRIMITIVES) continue;
				componentFiles(p, out);
			} else if (name.endsWith('.svelte')) {
				out.push(p);
			}
		}
		return out;
	}

	it('hardcoded English in pages and shell components may only decrease', () => {
		const files = [...pageFiles(ROUTES), ...componentFiles()];
		// Non-vacuous: route pages plus the shared component tree. A walker that
		// silently returned nothing would make the ceiling trivially pass.
		expect(files.length).toBeGreaterThan(70);

		let candidates = 0;
		for (const f of files) {
			const src = readFileSync(f, 'utf8');
			// Only the markup half, and only markup that a user can read:
			//   - <script> blocks are code, not copy
			//   - HTML comments are developer notes; the last two "candidates" left in the
			//     repo were both continuation lines inside a comment, which made the
			//     ratchet look like it still had work left when it did not
			//   - CSS comments are stripped for the same reason (a page's <style> block
			//     once pushed the count up by one)
			const body = src
				.replace(/<script[\s\S]*?<\/script>/g, '')
				.replace(/<!--[\s\S]*?-->/g, '')
				.replace(/\/\*[\s\S]*?\*\//g, '');
			for (const line of body.split('\n')) {
				const trimmed = line.trim();
				if (trimmed.startsWith('//') || trimmed.startsWith('<!--')) continue;
				// A text node of three or more words, starting with a capital letter,
				// not sitting inside an attribute.
				const m = trimmed.match(/^>?\s*([A-Z][a-z]+(?:\s+\S+){2,})\s*<*$/);
				if (m && !/=/.test(trimmed.split(m[1])[0] ?? '')) candidates++;
			}
		}

		// Baseline captured when the i18n framework landed. Lower it as pages are
		// translated; never raise it.
		// The number is printed on every run so the next author can tighten the
		// ceiling in the same commit that lowers it.
		console.log(`i18n coverage: ${candidates} hardcoded English sentence candidates`);
		expect(
			candidates,
			`hardcoded English sentence candidates: ${candidates} (ceiling 0 — the whole UI is translated)`
		).toBeLessThanOrEqual(0);
	});
});
