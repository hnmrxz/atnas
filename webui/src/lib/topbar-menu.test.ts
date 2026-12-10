import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { en, zhCN } from './i18n/catalogs/shell';

// STRUCTURAL GUARD — not behaviour proof.
//
// `+layout.svelte` needs a browser to test: this vitest setup runs in the `node`
// environment with no DOM and no layout engine, so nothing here can press a key,
// move focus, or observe an attribute being added by Svelte. What these tests do
// is fail loudly when the menu scaffolding is deleted or half-wired, which is the
// realistic regression (a later edit restoring `onmouseleave` or dropping
// `role="menuitem"` from one entry). The behaviour that would need a browser —
// that focus really moves, that Escape really restores it, that Chromium honours
// the reduced-motion block — is NOT proven by this file.
//
// The index arithmetic behind Arrow/Home/End is *really* tested, in
// `menu-nav.test.ts`, because it is pure logic extracted from the component.

const layout = readFileSync(join(process.cwd(), 'src', 'routes', '+layout.svelte'), 'utf8');
const appCss = readFileSync(join(process.cwd(), 'src', 'app.css'), 'utf8');
const layoutLines = layout.split('\n');

/** Body of a top-level `function name(...) { ... }` in the component script. */
function functionBody(name: string): string {
	const start = layout.indexOf(`function ${name}(`);
	expect(start, `function ${name} not found in +layout.svelte`).toBeGreaterThan(-1);
	const open = layout.indexOf('{', start);
	expect(open, `function ${name} has no body`).toBeGreaterThan(-1);
	let depth = 0;
	for (let i = open; i < layout.length; i++) {
		if (layout[i] === '{') depth++;
		else if (layout[i] === '}') {
			depth--;
			if (depth === 0) return layout.slice(open, i + 1);
		}
	}
	throw new Error(`unbalanced braces in ${name}`);
}

/** Line range of a panel whose `role="menu"` attribute is on `roleLine`. */
function panelRange(roleLine: number): { start: number; end: number } {
	// The attribute sits on its own line; walk back to the element's `<div`.
	let start = roleLine;
	while (start > 0 && !/^\s*<[a-z]/.test(layoutLines[start])) start--;
	const indent = (layoutLines[start].match(/^\s*/) ?? [''])[0].length;
	for (let i = roleLine + 1; i < layoutLines.length; i++) {
		const line = layoutLines[i];
		const lineIndent = (line.match(/^\s*/) ?? [''])[0].length;
		if (lineIndent === indent && line.trim() === '</div>') return { start, end: i };
	}
	throw new Error(`no closing </div> for the menu panel at line ${roleLine + 1}`);
}

const menuPanels = layoutLines
	.map((line, i) => ({ line, i }))
	// Only real attributes: the explanation comment above the state block also
	// contains the literal `role="menu"`.
	.filter(({ line }) => !line.trim().startsWith('//') && line.includes('role="menu"'))
	.map(({ i }) => panelRange(i));

describe('top-bar menu semantics (source guard)', () => {
	it('has all three top-bar menus and nothing more', () => {
		expect(menuPanels).toHaveLength(3);
	});

	it('every trigger declares a menu popup and its expanded state', () => {
		// aria-haspopup tells a screen reader "this opens a menu"; without
		// aria-expanded the user cannot tell open from closed.
		const haspopup = layout.match(/aria-haspopup="menu"/g) ?? [];
		expect(haspopup).toHaveLength(3);
		expect(layout).toContain('aria-expanded={helpOpen}');
		expect(layout).toContain('aria-expanded={profileOpen}');
		expect(layout).toContain('aria-expanded={powerOpen}');
	});

	it('labels each menu by its trigger, and the triggers carry those ids', () => {
		for (const id of ['help', 'profile', 'power']) {
			expect(layout, `${id} trigger id`).toContain(`id="topbar-${id}-trigger"`);
			expect(layout, `${id} panel labelling`).toContain(`aria-labelledby="topbar-${id}-trigger"`);
			expect(layout, `${id} panel id`).toContain(`id="topbar-${id}-menu"`);
			expect(layout, `${id} trigger aria-controls`).toContain(`aria-controls="topbar-${id}-menu"`);
		}
	});

	it('gives every actionable entry inside a panel role="menuitem", and only there', () => {
		// The role must not leak onto controls outside the panel: a menuitem that
		// is not inside a menu is worse than no role at all (screen readers then
		// advertise an application-menu item that does not exist).
		//
		// `<Button>` is the design-system primitive; it renders a real
		// `<button role="menuitem">`. Counting it here is the point — adopting the
		// primitive must not let an entry escape the menu semantics, and the
		// native-<button> ratchet forbids writing another bare `<button>`.
		let inPanel = 0;
		for (const { start, end } of menuPanels) {
			const body = layoutLines.slice(start, end + 1).join('\n');
			const entries = (body.match(/<(?:button|a|Button)\b/g) ?? []).length;
			const items = (body.match(/role="menuitem"/g) ?? []).length;
			expect(entries, `panel at line ${start + 1} has no entries`).toBeGreaterThan(0);
			expect(items, `panel at line ${start + 1}: ${entries} entries, ${items} menuitems`).toBe(entries);
			inPanel += items;
		}
		const markup = layoutLines.filter((line) => !line.trim().startsWith('//')).join('\n');
		// Require whitespace before the attribute so the JS selector string
		// `'[role="menuitem"]:not([disabled])'` and the comment are not counted.
		const total = (markup.match(/(?:^|\s)role="menuitem"/g) ?? []).length;
		expect(total, 'role="menuitem" appears outside a menu panel').toBe(inPanel);
	});

	it('keeps entries out of the page tab sequence so Tab leaves the menu', () => {
		// WAI-ARIA menu pattern: items are reached with the arrow keys; Tab moves
		// to the next widget instead of walking every entry of the menu. The panel
		// container itself also carries tabindex="-1" (Svelte requires an
		// interactive role to be focusable; -1 keeps it out of the Tab sequence).
		for (const { start, end } of menuPanels) {
			const body = layoutLines.slice(start, end + 1).join('\n');
			const items = (body.match(/role="menuitem"/g) ?? []).length;
			// `<Button tabindex={-1}>` is the same attribute as `tabindex="-1"`;
			// Svelte's typed props spell it as a number.
			const tabbable = (body.match(/tabindex=(?:"-1"|\{-1\})/g) ?? []).length;
			expect(tabbable, `panel at line ${start + 1}: ${items} items, ${tabbable} tabindex="-1"`).toBe(items + 1);
		}
	});

	it('Escape closes the panel and returns focus to its trigger', () => {
		const panelBody = functionBody('onTopbarPanelKeydown');
		expect(panelBody).toContain("e.key === 'Escape'");
		expect(panelBody).toContain('closeTopbarMenu(id)');
		const triggerBody = functionBody('onTopbarTriggerKeydown');
		expect(triggerBody).toContain("e.key === 'Escape'");
		const closeBody = functionBody('closeTopbarMenu');
		const focusAt = closeBody.indexOf('topbarTrigger(id)?.focus()');
		const hideAt = closeBody.indexOf('setTopbarMenuOpen(id, false)');
		expect(focusAt, 'closeTopbarMenu does not focus the trigger').toBeGreaterThan(-1);
		expect(hideAt, 'closeTopbarMenu does not close the panel').toBeGreaterThan(-1);
		expect(focusAt, 'focus is restored after the panel unmounts, so it is lost').toBeLessThan(hideAt);
	});

	it('moves between items with Arrow/Home/End and does not trap Tab', () => {
		const panelBody = functionBody('onTopbarPanelKeydown');
		expect(panelBody).toContain('isMenuNavKey(e.key)');
		expect(panelBody).toContain('nextMenuIndex(');
		expect(panelBody).not.toContain("e.key === 'Tab'");
		const triggerBody = functionBody('onTopbarTriggerKeydown');
		expect(triggerBody).toContain("e.key !== 'ArrowDown'");
		expect(triggerBody).toContain("e.key !== 'ArrowUp'");
		expect(triggerBody).toContain('nextMenuIndex(');
	});

	it('closes on a press outside the menu, with one listener rather than one per panel', () => {
		const body = functionBody('onDocumentPointerDown');
		expect(body).toContain('closeTopbarMenus()');
		expect(body).toContain('.contains(target)');
		const listeners = layout.match(/addEventListener\('pointerdown', onDocumentPointerDown/g) ?? [];
		expect(listeners, 'pointerdown listener must be registered exactly once').toHaveLength(1);
		expect(layout).toContain("removeEventListener('pointerdown', onDocumentPointerDown");
	});

	it('closes when focus leaves the trigger/panel pair, and no longer closes on hover', () => {
		const body = functionBody('onTopbarWrapperFocusOut');
		expect(body).toContain('setTopbarMenuOpen(id, false)');
		expect(body).toContain('contains(next)');
		// The old hover-close is what made a keyboard-opened menu vanish when the
		// pointer happened to cross it.
		expect(layout).not.toMatch(/onmouseleave=\{/);
	});

	it('gives the icon-only triggers an i18n accessible name', () => {
		expect(layout).toContain("i18n.t('menu.help')");
		expect(layout).toContain("i18n.t('menu.account'");
		expect(layout).toContain("i18n.t('menu.power')");
		// Both locales must carry the keys next to each other.
		for (const key of ['menu.help', 'menu.account', 'menu.power'] as const) {
			expect(en[key], `en ${key}`).toBeTruthy();
			expect(zhCN[key], `zh-CN ${key}`).toBeTruthy();
			expect(zhCN[key]).not.toBe(en[key]);
		}
	});
});

describe('reduced motion and menu focus (source guard)', () => {
	it('disables animation and transitions under prefers-reduced-motion', () => {
		// The shell's drawer/sidebar transitions and the banners' pulse are all
		// covered by one global rule; a per-component flag would drift.
		expect(appCss).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
		const block = appCss.slice(appCss.indexOf('prefers-reduced-motion'));
		expect(block).toContain('animation-duration');
		expect(block).toContain('transition-duration');
		expect(block).toContain('animation-iteration-count');
	});

	it('makes keyboard focus visible on menu items', () => {
		expect(appCss).toContain("[role='menuitem']:focus-visible");
		expect(appCss).toContain('outline: 2px solid var(--ring)');
	});
});
