import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), 'src', ...parts), 'utf8');
const CSS = read('app.css');
const USERS = read('routes', 'users', '+page.svelte');
const GUESTS = read('routes', 'sharing', 'GuestSharesPanel.svelte');
const SORT_TH = read('lib', 'components', 'SortTh.svelte');

describe('responsive data tables (R169)', () => {
	it('uses the window/container width, not only the viewport, and keeps table semantics', () => {
		expect(CSS).toContain('container: rwd-table / inline-size');
		expect(CSS).toContain('@container rwd-table (max-width: 720px) and (min-width: 561px)');
		expect(CSS).toContain("@container rwd-table (max-width: 560px)");
		// Low-priority columns drop from the table only in the medium band; the
		// narrow card view shows every labelled field again.
		expect(CSS).toContain(".rwd-table [data-priority='low']");
		expect(CSS).toContain('content: attr(data-label)');
		expect(CSS).not.toContain('.rwd-table thead { display: none; } @media');
	});

	it('labels Users / API tokens / Guest shares cells and orders their column priority', () => {
		expect(USERS.match(/rwd-table-wrap/g)?.length).toBeGreaterThanOrEqual(2);
		expect(USERS).toContain('data-label={i18n.t(\'login.username\')}');
		expect(USERS).toContain('data-label={i18n.t(\'users.tokens.expires\')}');
		expect(USERS).toContain('data-priority="low"');
		expect(GUESTS).toContain('class="rwd-table-wrap"');
		expect(GUESTS).toContain('class="w-full text-sm rwd-table"');
		expect(GUESTS).toContain('data-label={i18n.t(\'sharing.guests.colExpires\')}');
		expect(GUESTS).toContain('data-label={i18n.t(\'sharing.panel.colActions\')}');
		expect(SORT_TH).toContain('data-priority={priority}');
	});

	it('keeps keyboard focus and touch targets usable in card mode', () => {
		expect(CSS).toContain('min-height: 2.25rem');
		expect(CSS).toContain('overflow-wrap: anywhere');
		expect(CSS).toContain('@media (prefers-reduced-motion: reduce)');
		// Tables are real <table> elements, so headers/cells remain reachable by AT.
		expect(USERS).toContain('<table class="w-full text-sm rwd-table">');
		expect(GUESTS).toContain('<table class="w-full text-sm rwd-table">');
	});
});
