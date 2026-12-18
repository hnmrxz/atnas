import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(process.cwd(), 'src');
const page = readFileSync(join(root, 'routes', 'sharing', '+page.svelte'), 'utf8');
const panel = readFileSync(
	join(root, 'routes', 'sharing', 'SharedPathsPanel.svelte'),
	'utf8'
);
const catalog = readFileSync(
	join(root, 'lib', 'i18n', 'catalogs', 'sharing.ts'),
	'utf8'
);

describe('v3.5 Sharing path-first overview', () => {
	it('opens on the shared-paths overview and links protocol configuration from it', () => {
		expect(page).toContain("type Tab = 'paths' | 'nfs'");
		expect(page).toMatch(/\{\s*key:\s*'paths'/);
		expect(page).toContain('return \'paths\'');
		expect(page).toContain('<SharedPathsPanel');
		expect(page).toContain('onopen={(tab) => switchTab(tab)}');
		expect(page).toContain('oncreate={() => { if (isAdmin) openShareWizard(); }}');
		// At 375/390px the seven tabs must wrap as whole labels, not squeeze
		// one Chinese character per line or push the page horizontally.
		expect(page).toContain('flex flex-wrap items-center border-b border-border');
		expect(page).toContain('shrink-0 items-center gap-2 whitespace-nowrap');
	});

	it('groups real NFS/SMB shares and block LUN/namespace paths without inventing data', () => {
		for (const store of [
			"from '$lib/sharing/nfs.svelte'",
			"from '$lib/sharing/smb.svelte'",
			"from '$lib/sharing/iscsi.svelte'",
			"from '$lib/sharing/nvmeof.svelte'"
		]) {
			expect(panel).toContain(store);
		}
		for (const field of ['share.path', 'lun.backstore_path', 'namespace.device_path']) {
			expect(panel).toContain(field);
		}
		expect(panel).toContain("new Map<string, Entry[]>()");
		expect(panel).toContain('aria-label={i18n.t(\'sharing.paths.title\')}');
	});

	it('keeps first-level path strings and the overview copy translated in both locales', () => {
		for (const key of [
			'sharing.paths.tab',
			'sharing.paths.body',
			'sharing.paths.empty',
			'sharing.paths.configure',
			'sharing.paths.guestHint'
		]) {
			expect(catalog.match(new RegExp(`'${key}'`, 'g'))?.length ?? 0).toBeGreaterThanOrEqual(2);
		}
	});
});
