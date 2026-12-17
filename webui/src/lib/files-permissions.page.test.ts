import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import FilesPage from '../routes/files/+page.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import { refusalKey } from './file-permissions';

// The permissions dialog is conditional, so SSR renders none of it. What this
// proves is narrower but real:
//   - the page still mounts in both locales with the permissions code in it;
//   - every catalogue key the dialog uses exists in both locales and the
//     Chinese value is a translation, not a copy;
//   - the 3×3 grid is made of buttons (no new native `<input>`), and the
//     recursive switch is off by default;
//   - the save path posts the structured mode and the explicit special flag.
//
// What still needs a browser: opening the dialog, toggling cells, the
// debounced preview count, the refusal message inline, and Save changing the
// mode on disk.

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', () => ({ page: { url: new URL('http://atnas.test/files') } }));

// The dialog markup and every key it names live in the view; the route file is
// a thin adapter with no listing logic of its own.
const PAGE = join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesView.svelte');
const LISTING_FILE = join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesListing.svelte');
const PERMISSIONS_FILE = join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesPermissionsDialog.svelte');
const view = readFileSync(PAGE, 'utf8');
const listing = readFileSync(LISTING_FILE, 'utf8');
const dialog = readFileSync(PERMISSIONS_FILE, 'utf8');
const source = `${view}\n${listing}\n${dialog}`;

/** Keys the page template or script names literally. */
const PAGE_KEYS = [
	'files.perm.action',
	'files.perm.aria',
	'files.perm.titleFile',
	'files.perm.titleFolder',
	'files.perm.titleSymlink',
	'files.perm.mode',
	'files.perm.symbolic',
	'files.perm.ownerUid',
	'files.perm.groupGid',
	'files.perm.bit',
	'files.perm.special',
	'files.perm.specialHint',
	'files.perm.unknownUser',
	'files.perm.unknownGroup',
	'files.perm.recursive',
	'files.perm.recursiveHint',
	'files.perm.recursiveCountOne',
	'files.perm.recursiveCountMany',
	'files.perm.recursiveSkippedOne',
	'files.perm.recursiveSkippedMany',
	'files.perm.recursiveLoading',
	'files.perm.loading',
	'files.perm.loadFailed',
	'files.perm.noChange',
	'files.perm.saving',
	'files.perm.saved',
	'files.perm.failed',
	'files.perm.invalidIds',
	'files.perm.partialFailedOne',
	'files.perm.partialFailedMany',
	'files.perm.denied'
];

/** Codes the engine can return; the page translates them through this map. */
const REFUSALS: [string, string][] = [
	['invalid_mode', 'invalidMode'],
	['chown_needs_id', 'chownNeedsId'],
	['recursive_not_directory', 'recursiveNotDirectory'],
	['unsupported_type', 'unsupportedType'],
	['symlink', 'symlink'],
	['trash', 'trash'],
	['engine_state', 'engineState'],
	['block_subvolume', 'blockSubvolume'],
	['storage_root', 'storageRoot'],
	['managed_dir_0777', 'managedDirectory0777'],
	['subvolume_inside', 'subvolumeInside'],
	['subvolumes_unavailable', 'subvolumesUnavailable'],
	['setuid_requires_flag', 'setuidRequiresFlag'],
	['clearing_sticky', 'clearingSticky'],
	['too_large', 'tooLarge'],
	['outside_filesystem', 'outsideFilesystem'],
	['owner_scoped', 'ownerScoped'],
	['role', 'role'],
	['admin_required', 'adminRequired'],
	['io_error', 'ioError'],
	['not_found', 'notFound']
];

const REFUSAL_KEYS = [...REFUSALS.map(([, name]) => `files.perm.refusal.${name}`), 'files.perm.refusal.generic'];

/** Keys whose value is a Linux technical token and stays Latin in both locales. */
const TECHNICAL = new Set([
	'files.perm.special.setuid',
	'files.perm.special.setgid',
	'files.perm.special.sticky'
]);

const DYNAMIC = [
	['files.perm.who.', ['owner', 'group', 'other']],
	['files.perm.what.', ['read', 'write', 'execute']]
] as const;

beforeEach(() => i18n.set('en'));
afterEach(() => i18n.set('en'));

describe('files permissions dialog: catalogues', () => {
	it('defines every key in both locales', () => {
		for (const key of [...PAGE_KEYS, ...REFUSAL_KEYS, ...TECHNICAL]) {
			expect(catalogs.en[key], `en is missing ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN is missing ${key}`).toBeTruthy();
		}
		for (const [prefix, values] of DYNAMIC) {
			for (const value of values) {
				const key = `${prefix}${value}`;
				expect(catalogs.en[key], `en is missing ${key}`).toBeTruthy();
				expect(catalogs['zh-CN'][key], `zh-CN is missing ${key}`).toBeTruthy();
			}
		}
	});

	it('translates every non-technical value instead of copying English', () => {
		const keys = [
			...PAGE_KEYS,
			...REFUSAL_KEYS,
			...DYNAMIC.flatMap(([prefix, values]) => values.map((value) => prefix + value))
		];
		for (const key of keys) {
			if (TECHNICAL.has(key)) continue;
			expect(catalogs['zh-CN'][key], `${key} is still English`).not.toBe(catalogs.en[key]);
		}
		// The technical tokens are deliberately identical.
		for (const key of TECHNICAL) {
			expect(catalogs['zh-CN'][key]).toBe(catalogs.en[key]);
		}
	});

	it('references each page key from the source and maps each refusal code', () => {
		for (const key of PAGE_KEYS) {
			expect(source, `the page never uses ${key}`).toContain(`'${key}'`);
		}
		for (const [code, name] of REFUSALS) {
			expect(refusalKey(code), code).toBe(`files.perm.refusal.${name}`);
		}
		for (const [prefix] of DYNAMIC) {
			expect(source, `the page never builds ${prefix}… keys`).toContain(prefix);
		}
	});
});

describe('files permissions dialog: SSR in both locales', () => {
	it('mounts in English', () => {
		const body = render(FilesPage).body;
		expect(body).toContain('Recycle bin');
	});

	it('mounts in Chinese with no English permissions copy', () => {
		i18n.set('zh-CN');
		const body = render(FilesPage).body;
		expect(body).toContain('回收站');
		for (const english of ['Permissions', 'Apply to contents', 'Special bits']) {
			expect(body, `zh-CN still renders "${english}"`).not.toContain(english);
		}
	});
});

describe('files permissions dialog: design-system and safety wiring', () => {
	it('exists between its markers', () => {
		expect(dialog.length).toBeGreaterThan(1000);
	});

	it('uses toggle buttons rather than native checkboxes for the grid', () => {
		// Comments are stripped first: one of them explains the rule with the
		// literal tag name, which would otherwise satisfy/fail the check by
		// prose. The two owner/group fields use the <Input> primitive, whose own
		// native input lives under components/ui and is excluded from the
		// ratchet.
		const markup = dialog.replace(/<!--[\s\S]*?-->/g, '');
		expect(markup).not.toContain('<input');
		expect(markup).toContain('aria-pressed');
		expect(markup).toContain('PERM_WHOS');
		expect(markup).toContain('PERM_WHATS');
	});

	it('keeps "apply to contents" off by default and gates Save on the count', () => {
		expect(source).toContain('let permRecursive = $state(false);');
		expect(dialog).toContain('files.perm.recursiveCountMany');
		expect(dialog).toContain('disabled={permSaveDisabled}');
		expect(source).toContain("'/api/files/permissions/preview'");
	});

	it('posts the structured mode and the explicit special-bits flag', () => {
		expect(source).toContain('mode: modeToRequest(permMode)');
		expect(source).toContain(
			'allow_special: !permStat.is_dir && (permMode.setuid || permMode.setgid)'
		);
		expect(source).toContain("'/api/files/chmod'");
		expect(source).toContain("'/api/files/chown'");
	});

	it('offers the action on list rows, not on read-only trees', () => {
		expect(listing).toContain('onclick={() => onOpenPermissions(entry)}');
		expect(listing).toContain('{#if !inExternal && !inSnapshot}');
		expect(view).toContain('onOpenPermissions={openPermissions}');
	});
});
