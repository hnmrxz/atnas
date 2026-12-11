import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { catalogs } from './catalogs';
import {
	blankExpressions,
	codeSource,
	svelteSource,
	lineAt,
	moduleFiles,
	proseLiteral,
	relPath,
	scanAttributes,
	scanCopySinks,
	sentenceCopy,
	svelteFiles,
	type Hit
} from './walker';

/**
 * The audit half of the i18n ratchet (R2.1-08).
 *
 * `catalogs.test.ts` counts the one thing a text-node heuristic can see:
 * literal sentences in templates and literal `toast`/`confirm` arguments. That
 * leaves several whole classes of shipped English invisible — the same UI text
 * sitting in an attribute, in `document.title`, in a template literal, or in a
 * library module that builds a sentence by concatenation. This file measures
 * those classes and holds each to a ceiling that may only shrink.
 *
 * Unlike `catalogs.test.ts`, the file list here **includes** the two exempt
 * files, because the point is to keep the debt visible:
 *
 *   - `src/routes/+layout.svelte` — owned by the parallel shell/mobile change;
 *     its copy is counted below so the owning agent can see the number drop.
 *   - `src/lib/smart_attribute_metadata.ts` — generated, translated through the
 *     catalog, excluded only from the *sink* scan for the same reason it is out
 *     of `moduleFiles()`.
 *
 * Each `console.log` prints the current number, so lowering a ceiling in the
 * same commit that lowers the count is a copy-paste, not a re-derivation.
 */

const ROOT = process.cwd();
const ALL_SVELTE = svelteFiles(ROOT, { includeExempt: true });
const ALL_MODULES = moduleFiles(ROOT, { includeExempt: true });

/**
 * Measured ceilings. Set from the run that introduced this file; only ever
 * lowered. A `0` means the class is genuinely clean today, not that it was
 * skipped.
 */
const CEILING = {
	'aria-label': 0,
	'aria-description': 0,
	'aria-roledescription': 0,
	placeholder: 0,
	title: 8,
	alt: 0,
	documentTitle: 0,
	tooltip: 0,
	/** `toast`/`confirm` arguments in files the main ratchet does not read. */
	sinkOutsideScope: 9,
	/** Backtick literals whose static text is a sentence. */
	templateLiteral: 15,
	/**
	 * en and zh-CN values that are byte-identical AND prose-shaped.
	 *
	 * Not zero, and that is the finding rather than a failure of this test: the
	 * five values listed on every run are four proper nouns plus one term that
	 * looks like a real miss. See the report in the PR / `I18N.md`.
	 */
	identicalSentenceValue: 5
} as const;

/**
 * Read a file as the scanners should see it: HTML comments and <script>/<style>
 * blanked for .svelte (they are documentation, like docblocks in a module), then
 * line comments and block comments removed respecting string literals.
 */
function sourceOf(file: string): string {
	const raw = readFileSync(file, 'utf8');
	return codeSource(file.endsWith('.svelte') ? svelteSource(raw) : raw);
}

const ATTRS = ['aria-label', 'aria-description', 'aria-roledescription', 'placeholder', 'title', 'alt'];

function report(hits: Hit[]): string {
	return hits.map((h) => `  ${h.file}:${h.line}  ${JSON.stringify(h.text)}`).join('\n');
}

describe('i18n missed-class audit', () => {
	it('literal attribute values: prose is a failure, example data is reported', () => {
		// `aria-label`/`placeholder`/`title`/`alt` are read by screen readers and
		// by users hovering, and the sentence heuristic never looks inside an
		// attribute. Split the values in two, because they are not the same kind
		// of string:
		//
		//   prose — a sentence the user reads ("Reboot pending — running module
		//           differs from the pinned version"): must be a key.
		//   data  — a worked example ("corp.example.com", "fs/first/backups",
		//           "iqn.2024-01.com.client:initiator1"): the placeholder shows
		//           the *shape* of a valid value, and translating it would make
		//           the example wrong. Deliberately left alone; counted so the
		//           decision is on the record.
		const all = scanAttributes(ROOT, ALL_SVELTE, ATTRS);
		// Strip `{…}` interpolations before judging: `title="{column.path} · {…}"`
		// is all expression, while `title="Optional {algo} level (1–{max}). Blank
		// = default."` is prose wrapped around two holes.
		const value = (hit: Hit) => blankExpressions(hit.text).replace(/\s+/g, ' ').trim();
		const prose = all.filter((hit) => proseLiteral(value(hit)));

		const counts = Object.fromEntries(ATTRS.map((attr) => [attr, prose.filter((h) => h.name === attr).length]));
		const rawCounts = Object.fromEntries(ATTRS.map((attr) => [attr, all.filter((h) => h.name === attr).length]));

		console.log(
			`i18n audit/attributes: ${prose.length} prose literals across ${all.length} literal attribute values ` +
				`(${ATTRS.map((a) => `${a} ${counts[a]}/${rawCounts[a]}`).join(', ')})`
		);
		for (const hit of prose) console.log(`  prose  ${hit.file}:${hit.line} [${hit.name}] ${JSON.stringify(hit.text)}`);
		for (const hit of all.filter((h) => !proseLiteral(value(h)))) {
			console.log(`  data   ${hit.file}:${hit.line} [${hit.name}] ${JSON.stringify(hit.text)}`);
		}

		for (const attr of ATTRS) {
			expect(
				counts[attr],
				`${attr}: ${counts[attr]} hardcoded prose literal(s) (ceiling ${CEILING[attr as keyof typeof CEILING]})\n${report(
					prose.filter((h) => h.name === attr)
				)}`
			).toBeLessThanOrEqual(CEILING[attr as keyof typeof CEILING]);
		}
	});

	it('document.title is set from the catalog', () => {
		// The shell owns the tab title; a literal here is invisible to every
		// template scan.
		const hits: { file: string; line: number; text: string }[] = [];
		for (const file of [...ALL_MODULES, ...ALL_SVELTE]) {
			const src = sourceOf(file);
			const re = /document\.title\s*=\s*(['"`])([\s\S]*?)\1/g;
			let match: RegExpExecArray | null;
			while ((match = re.exec(src))) {
				if (!match[2].trim()) continue;
				hits.push({ file: relPath(ROOT, file), line: lineAt(src, match.index), text: match[2] });
			}
		}
		console.log(`i18n audit/document.title: ${hits.length} literal assignment(s)`);
		for (const hit of hits) console.log(`  ${hit.file}:${hit.line} ${JSON.stringify(hit.text)}`);
		expect(hits.length).toBeLessThanOrEqual(CEILING.documentTitle);
	});

	it('tooltip copy stays out of the UI until the primitive is adopted', () => {
		// `ui/tooltip` exists but has zero consumers — `design-system.ratchet.test.ts`
		// asserts `<Tooltip` adoption is 0 — so there is no tooltip copy to
		// translate yet. When the primitive is adopted this count rises and this
		// ceiling must be raised in the same commit, deliberately.
		const hits: string[] = [];
		for (const file of ALL_SVELTE) {
			const src = readFileSync(file, 'utf8');
			if (/<Tooltip[\s>]/.test(src)) hits.push(relPath(ROOT, file));
		}
		console.log(`i18n audit/tooltip: ${hits.length} file(s) rendering <Tooltip>${hits.length ? ` — ${hits.join(', ')}` : ''}`);
		expect(hits.length).toBeLessThanOrEqual(CEILING.tooltip);
	});

	it('toast/confirm arguments outside the main ratchet are counted, not forgotten', () => {
		// `scanCopySinks` over the full tree, exempt files included: every literal
		// sentence handed to `withToast`/`confirm`/`confirmDangerous`/`undoable`/
		// `toast.*` that the main ratchet cannot see because its file is exempt.
		const all = scanCopySinks(ROOT, [...ALL_MODULES, ...ALL_SVELTE]);
		const inScope = new Set<string>();
		for (const file of [...moduleFiles(ROOT), ...svelteFiles(ROOT)]) inScope.add(relPath(ROOT, file));
		const outside = all.filter((hit) => !inScope.has(hit.file));
		console.log(
			`i18n audit/toast-confirm: ${all.length} literal call argument(s), ` +
				`${outside.length} in files the main ratchet does not read`
		);
		for (const hit of outside) console.log(`  ${hit.file}:${hit.line} [${hit.name}] ${JSON.stringify(hit.text)}`);
		expect(outside.length).toBeLessThanOrEqual(CEILING.sinkOutsideScope);
	});

	it('template literals used as UI text are counted', () => {
		// A sentence assembled with `${…}` is invisible to `sentenceCopy` because
		// the braces are blanked before it runs — but the static words around the
		// hole are exactly as English as a plain text node:
		//   `${msg}. The action may still be running; check its status before retrying.`
		// was a real hardcoded string in `toast.svelte.ts` until this audit existed.
		// The scan is the same prose test applied to the literal's static parts.
		const template = /`(?:\\.|[^`\\])*`/g;
		// A backtick literal is also how Tailwind class lists, URLs, i18n key
		// prefixes, regexes and `[rpc]` debug lines are built. None of those are
		// copy; the filters below are the cheapest signals that separate them
		// from a sentence. They are exclusion-only, so a false negative is
		// possible but a false positive is not.
		const codeish = [
			/^\s*\[/, // debug/log prefix: `[rpc] auth ok…`
			/^\s*[/.:]/, // route, absolute path, fragment
			/\.\*/, // regex body
			/^[a-z][a-z0-9]* .* -{1,2}[A-Za-z]/, // shell command with flags: `docker run -p …`
			/^[a-z][\w-]*(\.[\w-]+)+\.?$/ // dotted identifier / i18n key prefix
		];
		const hits: Hit[] = [];
		for (const file of [...ALL_MODULES, ...ALL_SVELTE]) {
			const src = sourceOf(file);
			for (const match of src.matchAll(template)) {
				const body = match[0].slice(1, -1);
				const staticPart = body.replace(/\$\{[\s\S]*?\}/g, ' ').replace(/\s+/g, ' ').trim();
				// Prose in this codebase always capitalises a word or contains CJK;
				// Tailwind class lists are lowercase.
				if (!/[A-Z]/.test(staticPart) && !/[㐀-䶿一-鿿]/.test(staticPart)) continue;
				if (codeish.some((re) => re.test(staticPart))) continue;
				if (!proseLiteral(staticPart, 3)) continue;
				const text = sentenceCopy(staticPart);
				if (text) hits.push({ file: relPath(ROOT, file), line: lineAt(src, match.index ?? 0), text, kind: 'text' });
			}
		}
		console.log(`i18n audit/template-literals: ${hits.length} backtick literal(s) with sentence-shaped static text`);
		for (const hit of hits) console.log(`  ${hit.file}:${hit.line} ${JSON.stringify(hit.text)}`);
		expect(hits.length).toBeLessThanOrEqual(CEILING.templateLiteral);
	});

	it('the two locales agree, and no sentence is left untranslated', () => {
		// Key parity and placeholder parity are asserted in `catalogs.test.ts`. What
		// is *not* asserted there is the case this audit is for: a key present in
		// both files whose zh-CN value is still the English sentence, which passes
		// every structural check and reads as untranslated in the UI.
		const en = catalogs.en;
		const zh = catalogs['zh-CN'];
		const missing = Object.keys(en).filter((key) => !(key in zh));
		expect(missing, `zh-CN is missing keys: ${missing.join(', ')}`).toEqual([]);

		// Identical values are legitimate for brand and unit tokens (ATNAS, AI,
		// CPU, SMB, NFS, MiB, `{name}`, `/`), so the test only fails on values that
		// are *sentence-shaped*: three or more Latin words, or any CJK-free value
		// with punctuation that no token would carry. A sentence left identical in
		// both locales is either an oversight or a deliberate no-op; the second is
		// fine only when the word is a proper noun, so the list is printed for
		// review rather than silently "fixed".
		// Interpolations are stripped first: a pure format string
		// (`{target} / {average} ms`) is legitimately identical in both locales —
		// there is no word to translate — and must not read as an untranslated
		// sentence.
		const identical = Object.keys(en).filter((key) => en[key] === zh[key]);
		const suspects = identical.filter((key) => proseLiteral(blankExpressions(en[key])));

		console.log(
			`i18n audit/locale-parity: ${identical.length} identical en/zh value(s), ` +
				`${suspects.length} of them sentence-shaped`
		);
		for (const key of identical) {
			const value = en[key];
			const words = (value.match(/[A-Za-z]{2,}/g) ?? []).length;
			console.log(`  ${suspects.includes(key) ? 'SENTENCE' : 'token   '} ${words}w ${JSON.stringify(value)}  <- ${key}`);
		}
		expect(
			suspects.length,
			`identical sentence-length values that look untranslated:\n${suspects
				.map((key) => `  ${key} = ${JSON.stringify(en[key])}`)
				.join('\n')}`
		).toBeLessThanOrEqual(CEILING.identicalSentenceValue);
	});
});
