import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { render } from 'svelte/server';
import CommandPalette from './CommandPalette.svelte';
import { catalogs } from '$lib/i18n/catalogs';
import { i18n } from '$lib/i18n/i18n.svelte';
import { resolveNavigation } from '$lib/navigation';
import type { UniversalSearchResponse } from '$lib/universal-search';

// Two kinds of assertion live here, and they are not equally strong:
//
//  1. SSR renders of the palette in both locales. These are real: they prove the
//     dialog/listbox/option markup, the ARIA wiring and the translated copy are
//     emitted for a role. They cannot prove a screen reader announces it, that
//     ArrowDown actually moves the highlight, or that focus returns to the
//     trigger — that needs a browser (see the report's "needs a real browser").
//  2. Structural guards (the `describe` block at the bottom) read the component
//     source. They are a supplement only, and prove nothing about behaviour.
//
// The behaviour behind this markup (which items are listed, what a query
// matches, how the active index moves, when a key may open the palette, how
// grouped results are flattened and how a stale answer is discarded) is tested
// for real in `$lib/command-palette.test.ts` and `$lib/universal-search.test.ts`.

const adminEntries = () => resolveNavigation({ role: 'admin', kvmAvailable: true });
const userEntries = () => resolveNavigation({ role: 'user', kvmAvailable: true });

function page(open: boolean, entries = adminEntries()): string {
	return render(CommandPalette, { props: { entries, open } }).body;
}

beforeEach(() => {
	i18n.set('en');
});
afterEach(() => {
	i18n.set('en');
});

describe('CommandPalette SSR', () => {
	it('is not rendered at all while closed', () => {
		// Only the empty `{#if}` anchor comments remain — no dialog, no overlay.
		const body = page(false);
		expect(body).not.toContain('role="dialog"');
		expect(body).not.toContain('role="listbox"');
	});

	it('renders a modal dialog with a name and the combobox/listbox pair', () => {
		const body = page(true);

		expect(body).toContain('role="dialog"');
		expect(body).toContain('aria-modal="true"');
		expect(body).toContain('aria-labelledby="command-palette-title"');
		expect(body).toContain('id="command-palette-title"');
		expect(body).toContain('Command palette');

		// The input is the combobox; the listbox is what it controls.
		expect(body).toContain('role="combobox"');
		expect(body).toContain('aria-expanded="true"');
		expect(body).toContain('aria-controls="command-palette-listbox"');
		expect(body).toContain('aria-autocomplete="list"');
		expect(body).toContain('role="listbox"');
		expect(body).toContain('id="command-palette-listbox"');
		expect(body).toContain('role="option"');
		// The first row is active on open, and the input points at it.
		expect(body).toContain('aria-activedescendant="command-palette-option-dashboard"');
		expect(body).toMatch(/id="command-palette-option-dashboard"[^>]*aria-selected="true"/);
	});

	it('lists the pages a management role may open', () => {
		const body = page(true);
		expect(body).toContain('command-palette-option-dashboard');
		expect(body).toContain('command-palette-option-files');
		expect(body).toContain('command-palette-option-settings');
	});

	it('renders only the portal for a standard user', () => {
		const body = render(CommandPalette, { props: { entries: userEntries(), open: true } }).body;
		expect(body).toContain('command-palette-option-portal');
		expect(body).not.toContain('command-palette-option-settings');
		expect(body).not.toContain('command-palette-option-filesystems');
	});

	it('renders its English copy', () => {
		const body = page(true);
		expect(body).toContain('Search pages');
		expect(body).toContain('Type a page name — English or 中文');
		expect(body).toContain('↑↓ to move · ↵ to open · Esc to close');
		expect(body).toContain('Keyboard shortcuts');
	});

	it('renders its Chinese copy once zh-CN is selected', () => {
		i18n.set('zh-CN');
		const body = page(true);

		expect(body).toContain('命令面板');
		expect(body).toContain('搜索页面');
		expect(body).toContain('输入页面名称 —— 中英文均可');
		expect(body).toContain('页面列表');
		expect(body).toContain('↑↓ 选择 · ↵ 打开 · Esc 关闭');
		expect(body).toContain('键盘快捷键');
		expect(body).not.toContain('Command palette');
		// The page labels themselves are translated too, not just the chrome.
		expect(body).toContain('文件系统');
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// Grouped universal-search results.
//
// The answer is seeded through `initialQuery`/`initialResult` because SSR cannot
// await the debounced RPC. The behaviour around it — debounce, the sequence rule
// that discards a stale answer, the flattening — is proved in
// `$lib/universal-search.test.ts`; what these tests prove is that the flattened
// rows reach the listbox with exactly one selectable order and translated copy.
// ─────────────────────────────────────────────────────────────────────────────

/** What `search.universal {query: "immich"}` returns for a host with one match
 *  in each group (the shape the Rust arm serialises). */
const SEARCH_RESULT: UniversalSearchResponse = {
	query: 'immich',
	files: [
		{
			filesystem: 'tank',
			path: 'tank/photos/immich-backup.zip',
			name: 'immich-backup.zip',
			is_dir: false,
			size: 1024,
			modified: 1_700_000_000
		}
	],
	content: [
		{
			filesystem: 'tank',
			path: 'tank/etc/hosts.conf',
			name: 'hosts.conf',
			line: 3,
			excerpt: '10.0.0.5 immich-server',
			prefix_only: false
		}
	],
	apps: [{ name: 'immich', image: 'ghcr.io/immich-app/immich-server', status: 'running', kind: 'simple' }],
	templates: [
		{
			id: 'immich',
			slug: 'immich',
			name: { en: 'Immich Photos', zh: 'Immich 相册' },
			description: { en: 'Photo backup', zh: '照片备份' },
			valid: true
		}
	],
	truncated: true,
	truncated_groups: ['files'],
	files_stopped: 'results',
	content_stopped: '',
	scanned: 1234,
	content_bytes_read: 4096,
	content_unreadable: 0,
	content_skipped: 2,
	elapsed_ms: 12,
	bounds: {
		limit: 30,
		files: 12,
		content: 6,
		apps: 6,
		templates: 6,
		max_duration_ms: 5_000,
		max_scanned: 50_000,
		max_depth: 32,
		max_content_bytes: 268_435_456,
		max_content_file_bytes: 524_288,
		content_prefix_bytes: 65_536
	}
};

function grouped(query: string, result: UniversalSearchResponse | null): string {
	return render(CommandPalette, {
		props: { entries: adminEntries(), open: true, initialQuery: query, initialResult: result }
	}).body;
}

function optionIds(body: string): string[] {
	return [...body.matchAll(/id="command-palette-option-([^"]+)"/g)].map((match) => match[1]);
}

describe('CommandPalette SSR — grouped universal search', () => {
	it('renders the file, content, app and template sections below the page matches', () => {
		const body = grouped('immich', SEARCH_RESULT);

		// Section headings, translated.
		expect(body).toContain('Files');
		expect(body).toContain('Content');
		expect(body).toContain('Apps');
		expect(body).toContain('Templates');
		// The listbox announces itself as search results, not merely "Pages".
		expect(body).toContain('aria-label="Search results"');
		// One row per hit, with the hit's own text.
		expect(body).toContain('immich-backup.zip');
		expect(body).toContain('tank/photos');
		expect(body).toContain('hosts.conf');
		expect(body).toContain('10.0.0.5 ');
		// The content row names the line the match is on.
		expect(body).toContain('line 3');
		expect(body).toContain('ghcr.io/immich-app/immich-server');
		expect(body).toContain('Immich Photos');
		expect(body).toContain('Photo backup');
		// The truncation the engine reported is visible, naming the group.
		expect(body).toContain('Showing the first matches for Files');
	});

	it('highlights the match as text: <mark> around escaped content, never HTML from the engine', () => {
		const body = grouped('immich', SEARCH_RESULT);
		// The excerpt is split into text runs, and the matching run is marked.
		expect(body).toContain('<mark');
		expect(body).toContain('>immich<');
		// The rest of the excerpt is still there as text.
		expect(body).toContain('10.0.0.5 ');
		expect(body).toContain('-server');

		// File content that looks like markup is escaped by Svelte: the page
		// contains the text `&lt;img`, not a real img element, so a file cannot
		// inject HTML through the search excerpt.
		const evil = grouped('onerror', {
			...SEARCH_RESULT,
			query: 'onerror',
			content: [
				{
					filesystem: 'tank',
					path: 'tank/evil.txt',
					name: 'evil.txt',
					line: 1,
					excerpt: '<img src=x onerror="alert(1)">',
					prefix_only: false
				}
			]
		});
		expect(evil).toContain('&lt;img');
		// The literal text is present, highlighted…
		expect(evil).toContain('<mark');
		// …and no element from the file reached the DOM.
		expect(evil).not.toContain('<img src=x');
	});

	it('keeps ONE navigable order: section headings are not options', () => {
		const body = grouped('immich', SEARCH_RESULT);
		// "immich" matches no page, so the options are exactly the four hits —
		// the four section headings and the truncation note are not among them.
		expect(optionIds(body)).toEqual([
			'hit-file-0',
			'hit-content-0',
			'hit-app-0',
			'hit-template-0'
		]);
		expect((body.match(/role="option"/g) ?? []).length).toBe(4);
		// The active row is the first option, and the input names it.
		expect(body).toContain('aria-activedescendant="command-palette-option-hit-file-0"');
		expect(body).toMatch(/id="command-palette-option-hit-file-0"[^>]*aria-selected="true"/);
		// Headings render as presentational rows, so listbox semantics do not
		// claim a choice that does not exist.
		expect((body.match(/role="presentation"/g) ?? []).length).toBeGreaterThan(3);
	});

	it('puts the page matches above the sections and numbers every option across both', () => {
		const body = grouped('files', { ...SEARCH_RESULT, query: 'files' });
		const ids = optionIds(body);

		// Page matches first (they are local and instant), engine hits after.
		expect(ids).toContain('files');
		expect(ids.indexOf('hit-file-0')).toBeGreaterThan(ids.indexOf('files'));
		expect(ids.indexOf('hit-content-0')).toBeGreaterThan(ids.indexOf('hit-file-0'));
		expect(ids.indexOf('hit-app-0')).toBeGreaterThan(ids.indexOf('hit-content-0'));
		// The active row is the first selectable row, whatever it is.
		expect(body).toContain(`aria-activedescendant="command-palette-option-${ids[0]}"`);
		// Options are a single contiguous sequence: no heading ever becomes one.
		expect((body.match(/role="option"/g) ?? []).length).toBe(ids.length);
	});

	it('renders the Chinese grouped copy once zh-CN is selected', () => {
		i18n.set('zh-CN');
		const body = grouped('immich', SEARCH_RESULT);

		expect(body).toContain('搜索结果');
		expect(body).toContain('文件');
		expect(body).toContain('内容');
		expect(body).toContain('应用');
		expect(body).toContain('模板');
		expect(body).toContain('第 3 行');
		expect(body).toContain('Immich 相册');
		expect(body).toContain('照片备份');
		expect(body).toContain('仅显示文件的前若干条匹配');
		expect(body).not.toContain('Search results');
	});

	it('behaves exactly as before when the engine has no universal search', () => {
		// No seeded answer and no query match: the pre-feature palette. The engine
		// answer for `search.universal` on an old appliance is MethodNotFound, which
		// the component recognises as "page results only" (see the pure tests).
		const body = grouped('zzzz-no-such-page', null);
		expect(body).not.toContain('aria-label="Search results"');
		expect(body).not.toContain('Searching…');
		expect(body).toContain('No pages match');
		expect((body.match(/role="option"/g) ?? []).length).toBe(0);
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// Structural guards — SUPPLEMENT ONLY. These read the .svelte source as text.
// They cannot prove behaviour, they only stop an obvious silent removal (e.g. a
// later refactor deleting the dialog semantics or re-adding a native control
// where a primitive exists). Behaviour lives in command-palette.test.ts.
// ─────────────────────────────────────────────────────────────────────────────
describe('CommandPalette structural guards (not behaviour proof)', () => {
	const SOURCE = readComponentSource();

	it('keeps the dialog semantics and the activedescendant wiring', () => {
		expect(SOURCE).toContain('aria-modal="true"');
		expect(SOURCE).toContain('aria-activedescendant');
		expect(SOURCE).toContain('role="listbox"');
		expect(SOURCE).toContain('role="option"');
	});

	it('keeps the focus contract: input focused on open, trigger restored on close', () => {
		expect(SOURCE).toContain('searchInput?.focus()');
		expect(SOURCE).toContain('restoreFocus');
		expect(SOURCE).toContain('target.focus()');
	});

	it('keeps the typing guard in the key decision path', () => {
		expect(SOURCE).toContain('isEditableTarget');
		expect(SOURCE).toContain('paletteIntent');
	});

	it('uses the design-system primitives instead of new native controls', () => {
		// The palette needs a text input and buttons; both come from the
		// primitives, so the ratchet's native-control counts do not move.
		expect(SOURCE).not.toMatch(/<input\b/);
		expect(SOURCE).not.toMatch(/<button\b/);
		expect(SOURCE).toContain("from '$lib/components/ui/input'");
		expect(SOURCE).toContain("from '$lib/components/ui/button'");
	});

	it('adds no animation, so prefers-reduced-motion needs no exception', () => {
		expect(SOURCE).not.toMatch(/animate-|transition-/);
	});

	it('names only i18n keys that exist in the catalog', () => {
		// The SSR tests above only render the pages view, so a typo in a string
		// used by the shortcut view would ship as "palette.shortcut.foo" on screen.
		const keys = [...SOURCE.matchAll(/i18n\.t\('([^']+)'/g)].map((match) => match[1]);
		expect(keys.length).toBeGreaterThan(8);
		for (const key of keys) {
			expect(catalogs.en[key], `${key} is missing from the English catalog`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `${key} is missing from the Chinese catalog`).toBeTruthy();
		}
	});
});

/**
 * Read the component's source text. The vitest root is `webui/`, and this test
 * file sits next to the component.
 */
function readComponentSource(): string {
	return readFileSync(fileURLToPath(new URL('./CommandPalette.svelte', import.meta.url)), 'utf8');
}
