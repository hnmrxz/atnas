import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Structural gate for the backup write-protection field (B3a).
//
// The semantics live in `engine/atnas-backup/src/lib.rs` (four unit tests pin
// "extend only", "prune skipped", "delete refused"). What a reviewer cannot see
// from a screenshot, and what this file pins instead, is the wiring:
//
//   * the field only travels when the operator typed a number — an empty input
//     must not send `immutable_until: null`, which would be an attempt to clear
//     a lock the engine refuses to clear while active;
//   * the current state is shown with its expiry rather than a bare "protected";
//   * the hint keeps saying this is *app-side* protection, because the one thing
//     that must not drift is the public claim about what it stops.

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, 'src', ...path.split('/')), 'utf8');

const VIEW = read('lib/components/backups/BackupsView.svelte');
const EDITOR = read('lib/components/backups/EditBackupProfileForm.svelte');
const PROTECTION_UI = [VIEW, EDITOR].join('\n');
const TYPES = read('lib/types.ts');
const SHARING = read('lib/i18n/catalogs/sharing.ts');

const KEYS = [...PROTECTION_UI.matchAll(/i18n\.t\('(backups\.protection[A-Za-z]*)'/g)].map((m) => m[1]);

describe('backup write protection field', () => {
	it('types the field on the profile the view sends back', () => {
		expect(TYPES).toContain('immutable_until?: number | null');
		// The doc comment must keep saying what this protects and what it does not.
		expect(TYPES).toContain('does not stop someone holding the');
	});

	it('only sends the field when the operator typed a number', () => {
		expect(VIEW).toContain('if (editImmutableDays.trim())');
		expect(VIEW).toMatch(/updated\.immutable_until = Math\.floor\(Date\.now\(\) \/ 1000\)/);
		// Empty input must fall through to the spread-in existing value, never to
		// an explicit null.
		expect(VIEW).not.toMatch(/immutable_until: null/);
	});

	it('resets the input when the editor opens, so it never leaks between profiles', () => {
		const startEdit = VIEW.slice(VIEW.indexOf('function startEdit'), VIEW.indexOf('function startEdit') + 4000);
		expect(startEdit).toContain("editImmutableDays = ''");
	});

	it('shows the expiry, not a bare flag', () => {
		expect(EDITOR).toContain("profile.immutable_until * 1000 > Date.now()");
		expect(EDITOR).toMatch(/formatDateTime\(profile\.immutable_until \* 1000\)/);
	});

	it('keeps the "app-side only" boundary in the hint', () => {
		expect(KEYS).toContain('backups.protectionHint');
		const hints = [...SHARING.matchAll(/'backups\.protectionHint':\s*'([^']*)'/g)].map((m) => m[1]);
		expect(hints.length).toBe(2);
		expect(hints[0]).toContain('app-side');
		expect(hints[1]).toContain('应用层');
	});

	it('translates every protection key in both locales', () => {
		expect(new Set(KEYS).size).toBeGreaterThanOrEqual(5);
		for (const key of new Set(KEYS)) {
			const seen = SHARING.split(`'${key}':`).length - 1;
			expect(seen, `${key} must exist exactly twice (en + zh)`).toBe(2);
		}
	});
});
