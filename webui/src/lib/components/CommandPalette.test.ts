import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { render } from 'svelte/server';
import CommandPalette from './CommandPalette.svelte';
import { catalogs } from '$lib/i18n/catalogs';
import { i18n } from '$lib/i18n/i18n.svelte';
import { resolveNavigation } from '$lib/navigation';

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
// matches, how the active index moves, when a key may open the palette) is
// tested for real in `$lib/command-palette.test.ts`.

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
