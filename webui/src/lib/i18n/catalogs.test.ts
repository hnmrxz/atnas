import { describe, expect, it } from 'vitest';
import { catalogs } from './catalogs';
import { LOCALES } from './i18n.svelte';
import {
	blankExpressions,
	moduleFiles,
	proseLiteral,
	relPath,
	scanCopySinks,
	scanTextNodes,
	sentenceCopy,
	svelteFiles,
	svelteSource,
	tokenizeMarkup,
	type Hit
} from './walker';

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

/**
 * Coverage ratchet.
 *
 * The number may only shrink: translating a page lowers it, and adding a new
 * untranslated template raises it, which fails here on purpose.
 *
 * ## Scope (widened in R2.1-08)
 *
 * The old walker read `src/routes/**\/+page.svelte` plus
 * `src/lib/components/**\/*.svelte` and skipped `ui/`. That left real shipped
 * surface unscanned, and the shipped surface is the thing the ceiling is a claim
 * about. It now reads:
 *
 *   1. **every `.svelte` file under `src/routes/` and `src/lib/`** — not just
 *      `+page.svelte`, so route-level panel/wizard components are covered, and
 *      not just `lib/components/`, which is how the entire
 *      `lib/directory/DcPanel.svelte` (the Settings → Directory panel) shipped
 *      in English with every gate green;
 *   2. **`ui/` primitives are now included**, so a default label inside one
 *      (`Drawer`'s close button, which correctly reads `i18n.t('common.close')`)
 *      is held to the same rule as page copy;
 *   3. **`.ts` / `.svelte.ts` modules, at copy sinks** — the literal string
 *      arguments of `withToast`/`confirm`/`confirmDangerous`/`undoable`/
 *      `toast.*`. A toast sentence lives in a library module, not in a
 *      template, so the old walker could not see it at all
 *      (`dc.svelte.ts`'s "Domain provisioned", `domain.svelte.ts`'s five
 *      strings, `toast.svelte.ts`'s "The action may still be running…").
 *
 * Read the walker's module docblock for what counts as copy and why. Two files
 * are out of scope on purpose and measured by `audit.test.ts` instead:
 * `src/routes/+layout.svelte` (owned by the parallel shell/mobile change) and
 * the generated `lib/smart_attribute_metadata.ts`.
 *
 * ## Known blind spot
 *
 * The heuristic needs three words. A one- or two-word English label
 * (`Enable`, `Danger zone`, `Back up now`) is indistinguishable from a product
 * noun or an identifier without a parser, so the ratchet finds the *component*
 * and the author translates the whole file — which is what happened for
 * `DcPanel.svelte`, whose `Enable`/`Disable`/`No users.` went with the sentences
 * that did trip the walker.
 */
describe('i18n coverage ratchet', () => {
	const ROOT = process.cwd();
	const SVELTE = svelteFiles(ROOT);
	const MODULES = moduleFiles(ROOT);

	function report(hits: Hit[]): string {
		return hits.map((h) => `  ${h.file}:${h.line}  ${JSON.stringify(h.text)}`).join('\n');
	}

	it('the walker reads the whole shipped tree (non-vacuous)', () => {
		// A walker that silently returned nothing would make the ceiling below
		// trivially pass. These are the file counts at the moment the scope was
		// widened; they may grow, never collapse.
		expect(SVELTE.length, `svelte files in scope:\n${SVELTE.join('\n')}`).toBeGreaterThanOrEqual(185);
		expect(MODULES.length, `module files in scope:\n${MODULES.join('\n')}`).toBeGreaterThanOrEqual(120);
		// The two files that must be in scope: the panel that shipped English and
		// a primitive whose default label is catalog-backed.
		const rel = SVELTE.map((f) => relPath(ROOT, f));
		expect(rel).toContain('src/lib/directory/DcPanel.svelte');
		expect(rel).toContain('src/lib/components/ui/drawer/drawer.svelte');
	});

	it('hardcoded copy in templates and in toast/confirm calls may only decrease', () => {
		const template = scanTextNodes(ROOT, SVELTE);
		const sink = scanCopySinks(ROOT, [...MODULES, ...SVELTE]);
		const total = template.length + sink.length;

		// Printed on every run so the next author can tighten the ceiling in the
		// same commit that lowers it.
		console.log(
			`i18n coverage: ${total} hardcoded English sentence candidates ` +
				`(${template.length} in templates, ${sink.length} in toast/confirm calls)`
		);

		expect(
			template.length,
			`hardcoded copy in templates: ${template.length} (ceiling 0 — the whole UI is translated)\n${report(template)}`
		).toBeLessThanOrEqual(0);
		expect(
			sink.length,
			`hardcoded copy passed to toast/confirm: ${sink.length} (ceiling 0)\n${report(sink)}`
		).toBeLessThanOrEqual(0);
	});

	/**
	 * The ceiling is only meaningful if the walker can actually reach the
	 * strings. These are the cases the previous single-line heuristic missed, and
	 * the identifiers it must not flag — pinned so a later "improvement" to the
	 * regex cannot quietly turn the ratchet off in one direction or the other.
	 */
	it('the heuristic catches inline sentences and ignores identifiers', () => {
		// Inline text: the old walker only matched a text node that occupied a
		// whole line, so `<h2>Change your password</h2>` scored zero.
		expect(sentenceCopy('Change your password')).toBe('Change your password');
		expect(sentenceCopy('Connecting to engine...')).toBe('Connecting to engine...');
		expect(sentenceCopy('No computers joined.')).toBe('No computers joined.');
		// Any Chinese literal in a template is hardcoded copy, whatever its length.
		expect(sentenceCopy('从域中退出')).toBe('从域中退出');
		// Identifiers and menu paths are not prose.
		expect(sentenceCopy('dirty_background_ratio (%)')).toBeNull();
		expect(sentenceCopy('Options → QEMU Guest Agent')).toBeNull();
		// Commands are handled by the tokenizer, not by the text test: a
		// `<code>`/`<pre>` block is program text the operator copies, even though
		// `sudo atnas-maintenance exit` reads as words.
		const tokens = tokenizeMarkup(
			blankExpressions(svelteSource('<p>x</p><code>sudo atnas-maintenance exit</code>'))
		);
		expect(tokens.filter((t) => t.kind === 'text' && !t.inCode).map((t) => sentenceCopy(t.raw))).toEqual([null]);
		// Documented blind spot: a one-word label cannot be told from a product
		// noun, so the ratchet relies on the author translating the whole file.
		expect(sentenceCopy('Enable')).toBeNull();

		// Attribute/argument literals: prose vs worked example.
		expect(proseLiteral('Domain provisioned')).toBe('Domain provisioned');
		expect(proseLiteral('Reboot pending — running module differs from the pinned version')).toBeTruthy();
		expect(proseLiteral('corp.example.com')).toBeNull();
		expect(proseLiteral('fs/first/backups')).toBeNull();
		expect(proseLiteral('iqn.2024-01.com.client:initiator1')).toBeNull();
		expect(proseLiteral('jdoe')).toBeNull();
	});
});
