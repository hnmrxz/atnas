/**
 * Share-access matrix — pure-logic and template tests.
 *
 * What this proves without a browser or an appliance:
 *   - the cell-state visual contract, including that `unknown` is not shown like
 *     `none` on any of the axes that carry meaning;
 *   - the mobile presentation decision;
 *   - which edits the engine can express, matching `plan_membership`'s refusals;
 *   - that every `sharing.access.*` key really exists in BOTH locales, and the
 *     Chinese value is a translation rather than a copy;
 *   - that the grid is built from divs + ARIA roles (the project ratchets native
 *     `<table>` elements) with a pinned first column;
 *   - that the panel mounts in the forbidden state.
 *
 * What still needs a browser: opening the cell editor, the resize switch, the
 * inline refusal list and an actual `share.access.set` round trip.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import ShareAccessPanel from '../routes/sharing/ShareAccessPanel.svelte';
import { catalogs } from './i18n/catalogs';
import { i18n } from './i18n/i18n.svelte';
import {
	ACCESS_SOURCES,
	MOBILE_BREAKPOINT,
	SHARE_ACCESS_STATES,
	cellVisual,
	describeCell,
	expressibleTarget,
	modelCaveats,
	principalKindKey,
	presentationFor,
	shareFlags,
	sourceLabelKey,
	summarize,
	targetChoices,
	type AccessCell,
	type AccessModel,
	type ShareAccessColumn,
	type ShareAccessMatrix,
	type PrincipalRow
} from './share-access';

function key(cell: Partial<AccessCell> = {}): AccessCell {
	return {
		share: 'share-1',
		share_name: 'docs',
		access: 'read',
		source: 'read_only',
		reason: 'listed as alice in valid users; read only = yes caps it at read',
		portal: true,
		...cell
	};
}

function column(overrides: Partial<ShareAccessColumn> = {}): ShareAccessColumn {
	return {
		id: 'share-1',
		name: 'docs',
		path: '/fs/tank/docs',
		enabled: true,
		read_only: true,
		guest_ok: false,
		valid_users: ['bob', 'alice'],
		forced_user: 'bob',
		mode: '0777',
		path_exists: true,
		...overrides
	};
}

function row(overrides: Partial<PrincipalRow> = {}): PrincipalRow {
	return {
		principal: 'alice',
		kind: 'user',
		groups: ['staff'],
		cells: [key()],
		...overrides
	};
}

// ── the wire contract ──────────────────────────────────────────────────────

describe('share access wire contract', () => {
	it('pins the state and source strings the engine serialises', () => {
		// The engine's `ShareAccess` / `AccessSource` enums are `rename_all =
		// snake_case`; if a variant is renamed, every cell label silently falls
		// back to nothing. These literals are the contract.
		expect([...SHARE_ACCESS_STATES]).toEqual(['read', 'write', 'none', 'unknown']);
		expect([...ACCESS_SOURCES]).toEqual([
			'valid_users',
			'read_only',
			'posix',
			'guest',
			'implicit',
			'disabled',
			'unknown'
		]);
	});

	it('offers only the three writable targets', () => {
		expect(targetChoices()).toEqual(['read', 'write', 'none']);
	});
});

// ── presentation of a cell ─────────────────────────────────────────────────

describe('cell state presentation', () => {
	it('maps every state to a glyph, a tone and a class', () => {
		for (const state of SHARE_ACCESS_STATES) {
			const visual = cellVisual(state);
			expect(visual.glyph.length).toBeLessThanOrEqual(2);
			expect(visual.className.length).toBeGreaterThan(0);
			expect(visual.labelKey).toMatch(/^sharing\.access\.state\./);
		}
	});

	it('shows "unknown" differently from "no access" on every meaningful axis', () => {
		const unknown = cellVisual('unknown');
		const none = cellVisual('none');

		// A glyph vs no glyph: readable in greyscale and by a screen reader.
		expect(unknown.glyph).toBe('?');
		expect(none.glyph).toBe('');
		// Different tone, so the by-principal list can label it differently.
		expect(unknown.tone).toBe('undecided');
		expect(none.tone).toBe('absent');
		// Different border *style*, not just colour.
		expect(unknown.className).toContain('border-dotted');
		expect(none.className).toContain('border-dashed');
		// Different translated label.
		expect(unknown.labelKey).not.toBe(none.labelKey);
	});

	it('uses semantic tokens, never hard-coded palette shades', () => {
		// The design-system ratchet counts `bg-<palette>-<digit>` occurrences; a
		// matrix is exactly where dozens of those would sneak in.
		const palette =
			/(?:bg|text|border|ring|from|to|via)-(?:red|green|blue|yellow|amber|orange|purple|pink|indigo|teal|cyan|lime|emerald|rose|fuchsia|violet|sky|slate|gray|zinc|neutral|stone)-\d{2,3}/;
		for (const state of SHARE_ACCESS_STATES) {
			expect(cellVisual(state).className).not.toMatch(palette);
		}
	});
});

// ── the reason travels with the cell ───────────────────────────────────────

describe('cell description', () => {
	it('keeps the engine evidence in the tooltip data', () => {
		const description = describeCell(key({ access: 'unknown', source: 'unknown' }));
		expect(description.reason).toContain('valid users');
		expect(description.labelKey).toBe('sharing.access.state.unknown');
		expect(description.sourceKey).toBe('sharing.access.source.unknown');
	});

	it('names the read-only portal verdict separately from the SMB verdict', () => {
		// A share can be writable over SMB and still invisible in the portal.
		const visible = describeCell(key({ access: 'write', portal: true }));
		const hidden = describeCell(key({ access: 'write', portal: false }));
		expect(visible.portalKey).toBe('sharing.access.portalVisible');
		expect(hidden.portalKey).toBe('sharing.access.portalHidden');
	});
});

// ── wide vs narrow ─────────────────────────────────────────────────────────

describe('matrix presentation decision', () => {
	it('switches to one card per principal below the breakpoint', () => {
		expect(presentationFor(375)).toBe('by-principal');
		expect(presentationFor(MOBILE_BREAKPOINT - 1)).toBe('by-principal');
		expect(presentationFor(MOBILE_BREAKPOINT)).toBe('matrix');
		expect(presentationFor(1280)).toBe('matrix');
	});

	it('an operator-sized matrix does not fit a phone', () => {
		// The justification for the switch, as arithmetic: 5 users × 6 shares at
		// a minimum readable cell width is wider than a 375px viewport.
		const shares = 6;
		const principalColumn = 144;
		const cell = 72;
		expect(principalColumn + shares * cell).toBeGreaterThan(375);
	});
});

// ── the write surface ──────────────────────────────────────────────────────

describe('expressible per-principal changes', () => {
	it('allows revoking one of several entries', () => {
		expect(expressibleTarget(column(), key({ access: 'read' }), 'none').allowed).toBe(true);
	});

	it('refuses to empty the list, because empty means "everyone"', () => {
		const single = column({ valid_users: ['alice'] });
		expect(expressibleTarget(single, key(), 'none')).toEqual({
			allowed: false,
			whyKey: 'sharing.access.why.lastPrincipal'
		});
	});

	it('refuses a group-only share, where access belongs to the group', () => {
		const groupOnly = column({ valid_users: ['@staff'] });
		expect(expressibleTarget(groupOnly, key(), 'none').whyKey).toBe(
			'sharing.access.why.groupOnly'
		);
	});

	it('refuses a level the share flag cannot express', () => {
		// One `read only` flag per share: read cannot be granted on a writable
		// share, write cannot be granted on a read-only one.
		expect(
			expressibleTarget(column({ read_only: false }), key({ access: 'none' }), 'read').whyKey
		).toBe('sharing.access.why.readOnWritable');
		expect(
			expressibleTarget(column({ read_only: true }), key({ access: 'none' }), 'write').whyKey
		).toBe('sharing.access.why.writeOnReadOnly');
		// …and the level that matches the flag is fine.
		expect(expressibleTarget(column({ read_only: true }), key({ access: 'none' }), 'read')).toEqual(
			{ allowed: true }
		);
		expect(
			expressibleTarget(column({ read_only: false }), key({ access: 'none' }), 'write')
		).toEqual({ allowed: true });
	});

	it('refuses an unrestricted share, a guest share and an undecided cell', () => {
		expect(
			expressibleTarget(column({ valid_users: [] }), key({ access: 'none' }), 'read').whyKey
		).toBe('sharing.access.why.unrestricted');
		expect(
			expressibleTarget(column({ guest_ok: true }), key({ access: 'write' }), 'none').whyKey
		).toBe('sharing.access.why.guestMapped');
		expect(
			expressibleTarget(column(), key({ access: 'unknown' }), 'read').whyKey
		).toBe('sharing.access.why.indeterminate');
		expect(
			expressibleTarget(column(), key({ access: 'none' }), 'unknown').whyKey
		).toBe('sharing.access.why.unknownTarget');
		expect(
			expressibleTarget(column({ enabled: false }), key({ access: 'none' }), 'read').whyKey
		).toBe('sharing.access.why.disabled');
	});

	it('treats a no-op change as expressible', () => {
		expect(expressibleTarget(column(), key({ access: 'read' }), 'read')).toEqual({ allowed: true });
	});
});

// ── share flags and summary ────────────────────────────────────────────────

describe('share flags', () => {
	it('spots a share root that is not world-writable', () => {
		expect(shareFlags(column({ mode: '0777' })).narrowMode).toBe(false);
		expect(shareFlags(column({ mode: '0755' })).narrowMode).toBe(true);
		expect(shareFlags(column({ mode: null })).narrowMode).toBe(false);
	});

	it('carries the forced identity the engine reported', () => {
		expect(shareFlags(column({ forced_user: 'bob' })).forcedUser).toBe('bob');
		expect(shareFlags(column({ forced_user: null })).forcedUser).toBeNull();
		expect(shareFlags(column({ enabled: false })).disabled).toBe(true);
		expect(shareFlags(column({ guest_ok: true })).guest).toBe(true);
	});
});

describe('matrix summary', () => {
	it('counts every cell state, including unknown', () => {
		const matrix: ShareAccessMatrix = {
			principals: [
				row({ cells: [key({ access: 'write' }), key({ access: 'unknown', share: 'b' })] }),
				row({
					principal: 'bob',
					cells: [key({ access: 'none', share: 'a' }), key({ access: 'read', share: 'b' })]
				})
			],
			shares: [column(), column({ id: 'b', name: 'media' })],
			model: {
				posix_acl_managed: false,
				per_principal_level: false,
				per_principal_identity: false,
				modelled_protocols: ['smb'],
				unmodelled_protocols: ['nfs']
			}
		};
		expect(summarize(matrix)).toEqual({ write: 1, read: 1, none: 1, unknown: 1, total: 4 });
	});
});

// ── the honesty banner ─────────────────────────────────────────────────────

describe('model caveats', () => {
	const model: AccessModel = {
		posix_acl_managed: false,
		per_principal_level: false,
		per_principal_identity: false,
		modelled_protocols: ['smb'],
		unmodelled_protocols: ['nfs']
	};

	it('states the three limits and the unmodelled protocol', () => {
		expect(modelCaveats(model)).toEqual([
			'sharing.access.caveat.noAcl',
			'sharing.access.caveat.oneLevelPerShare',
			'sharing.access.caveat.oneIdentity',
			'sharing.access.caveat.unmodelled'
		]);
	});

	it('drops a claim that becomes true', () => {
		expect(modelCaveats({ ...model, posix_acl_managed: true }).length).toBe(3);
		expect(
			modelCaveats({ ...model, unmodelled_protocols: [], modelled_protocols: ['smb', 'nfs'] })
				.length
		).toBe(3);
	});
});

// ── every key the screen uses exists in both locales ──────────────────────

describe('i18n coverage for the access matrix', () => {
	const LIB = join(process.cwd(), 'src', 'lib', 'share-access.ts');
	const PANEL = join(process.cwd(), 'src', 'routes', 'sharing', 'ShareAccessPanel.svelte');
	const PAGE = join(process.cwd(), 'src', 'routes', 'sharing', '+page.svelte');

	function keysIn(path: string): string[] {
		const source = readFileSync(path, 'utf8');
		return [...new Set(source.match(/sharing\.access\.[A-Za-z0-9_.]+/g) ?? [])];
	}

	it('finds keys in the lib, the panel and the page', () => {
		expect(keysIn(LIB).length).toBeGreaterThan(10);
		expect(keysIn(PANEL).length).toBeGreaterThan(5);
		expect(keysIn(PAGE)).toContain('sharing.access.tab');
	});

	it('has every one of them in English and Chinese, translated not copied', () => {
		const used = [...new Set([...keysIn(LIB), ...keysIn(PANEL), ...keysIn(PAGE)])];
		const missingEn = used.filter((k) => !(k in catalogs.en));
		const missingZh = used.filter((k) => !(k in catalogs['zh-CN']));
		expect(missingEn, `missing English keys: ${missingEn.join(', ')}`).toEqual([]);
		expect(missingZh, `missing Chinese keys: ${missingZh.join(', ')}`).toEqual([]);

		const untranslated = used.filter(
			(k) => catalogs.en[k] === catalogs['zh-CN'][k] && /[a-z]{4}/i.test(catalogs.en[k])
		);
		expect(untranslated, `left in English: ${untranslated.join(', ')}`).toEqual([]);
	});

	it('resolves the dynamic label helpers to real keys', () => {
		for (const state of SHARE_ACCESS_STATES) {
			expect(catalogs.en[cellVisual(state).labelKey]).toBeTruthy();
			expect(catalogs['zh-CN'][cellVisual(state).labelKey]).toBeTruthy();
		}
		for (const source of ACCESS_SOURCES) {
			expect(catalogs.en[sourceLabelKey(source)]).toBeTruthy();
			expect(catalogs['zh-CN'][sourceLabelKey(source)]).toBeTruthy();
		}
		for (const kind of ['user', 'group', 'domain', 'guest'] as const) {
			expect(catalogs.en[principalKindKey(kind)]).toBeTruthy();
			expect(catalogs['zh-CN'][principalKindKey(kind)]).toBeTruthy();
		}
	});
});

// ── template shape ─────────────────────────────────────────────────────────

describe('panel template', () => {
	const source = readFileSync(
		join(process.cwd(), 'src', 'routes', 'sharing', 'ShareAccessPanel.svelte'),
		'utf8'
	);

	it('builds the grid from divs with ARIA roles, not a native table', () => {
		expect(source).not.toMatch(/<table/);
		expect(source).toContain('role="grid"');
		expect(source).toContain('role="gridcell"');
		expect(source).toContain('role="columnheader"');
		expect(source).toContain('role="rowheader"');
	});

	it('pins the principal column and scrolls the shares', () => {
		expect(source).toContain('overflow-x-auto');
		expect(source).toContain('sticky left-0');
	});

	it('renders both presentations and the reason for an undecidable cell', () => {
		expect(source).toContain("presentation === 'matrix'");
		expect(source).toContain('cell.reason');
		expect(source).toContain('title={cellTitle(cell)}');
	});

	it('mounts and explains itself when the session may not read the matrix', () => {
		const { body } = render(ShareAccessPanel, { props: { canRead: false } });
		i18n.set('en');
		expect(body).toContain(i18n.t('sharing.access.title'));
		expect(body).toContain(i18n.t('sharing.access.forbidden'));
		// No matrix fetch is attempted, so no cell markup is rendered.
		expect(body).not.toContain('role="grid"');
	});
});
