import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import SnapshotsPage from '../routes/snapshots/+page.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import { canMutatePage, PAGE_POLICY } from './permissions';

// Server-side rendering of `/snapshots`.
//
// What this CAN prove: the page mounts in both locales with only translated
// copy, it never claims "no snapshots" before the engine answered, it calls the
// methods the engine registers, and its write gate is the policy entry the nav
// visibility already uses.
//
// What this CANNOT prove, and a browser with a real appliance is still needed
// for: that a snapshot tree descends and its breadcrumb updates, that the
// PathPicker dialog opens, and that a running restore's progress bar advances
// (the poll is `onMount`-only, which never runs here).

const PAGE = join(process.cwd(), 'src', 'routes', 'snapshots', '+page.svelte');

beforeEach(() => {
	i18n.set('en');
});

function page(): string {
	return render(SnapshotsPage).body;
}

describe('snapshots page: first paint, both locales', () => {
	it('renders its heading, both pickers and the restore form in English', () => {
		const body = page();
		expect(body).toContain('<h1');
		expect(body).toContain('Snapshots');
		expect(body).toContain('Open a past snapshot as if it were a folder');
		expect(body).toContain('Filesystem');
		expect(body).toContain('Snapshot');
		expect(body).toContain('Restore to the live filesystem');
		expect(body).toContain('Destination folder');
		// The first paint is the form plus "loading", not a claim about the
		// inventory: `fs.list` has not answered yet.
		expect(body).toContain('Loading snapshots');
	});

	it('renders the same page in Chinese without leaving English copy behind', () => {
		i18n.set('zh-CN');
		const body = page();
		expect(body).toContain('快照');
		expect(body).toContain('把过去的快照当作文件夹打开');
		expect(body).toContain('文件系统');
		expect(body).toContain('还原到活动文件系统');
		expect(body).toContain('目标文件夹');
		for (const english of [
			'Restore to the live filesystem',
			'Destination folder',
			'Loading snapshots',
			'Choose a destination folder first.'
		]) {
			expect(body, `zh-CN still renders "${english}"`).not.toContain(english);
		}
	});

	it('does not claim a filesystem or snapshot inventory it has not read yet', () => {
		// "This filesystem has no snapshots" before `snapshot.list` answered would
		// be a claim the operator cannot tell apart from a real empty result.
		const body = page();
		expect(body).toContain('aria-busy');
		expect(body).not.toContain('This filesystem has no snapshots yet.');
		expect(body).not.toContain('No restore has run in this session.');
		expect(body).not.toContain('Restore started');
	});
});

describe('snapshots page: wiring', () => {
	const source = readFileSync(PAGE, 'utf8');

	it('calls exactly the methods the engine registers', () => {
		for (const method of [
			'fs.list',
			'snapshot.list',
			'snapshot_files.list',
			'snapshot_files.restore',
			'snapshot_files.restore.status'
		]) {
			expect(source, method).toContain(`'${method}'`);
		}
	});

	it('gates the restore on the same policy the navigation uses', () => {
		expect(source).toContain('canMutatePage(');
		expect(PAGE_POLICY.snapshots).toEqual({ minRole: 'readonly', mutateRole: 'operator' });
		// Every management role may browse a snapshot...
		expect(canMutatePage('readonly', 'snapshots')).toBe(false);
		// ... but only an operator or admin may write into the live tree.
		expect(canMutatePage('operator', 'snapshots')).toBe(true);
		expect(canMutatePage('admin', 'snapshots')).toBe(true);
		// A filesystem-scoped operator is allowed: the engine confines it to its
		// own filesystem (an owner-scoped token is refused engine-side).
		expect(canMutatePage('operator', 'snapshots', true)).toBe(true);
	});

	it('defaults to keeping the live file and asks for `overwrite` explicitly', () => {
		// The engine refuses an existing destination unless `overwrite` is true.
		// A page that started in "replace" mode would defeat that guard.
		expect(source).toContain('let overwrite = $state(false)');
		expect(source).toContain('overwrite');
	});

	it('uses the shared path browser instead of a free-text-only folder field', () => {
		expect(source).toContain('PathPicker');
	});

	it('polls the restore job only while one is running', () => {
		expect(source).toContain('shouldKeepPolling(');
		expect(source).toContain('onDestroy(stopPolling)');
	});

	it('routes all copy through the catalog, and every key exists in both locales', () => {
		expect(source).toContain("i18n.t('snapshots.");
		for (const key of Object.keys(catalogs.en).filter((key) => key.startsWith('snapshots.'))) {
			expect(catalogs['zh-CN'][key], key).toBeTruthy();
		}
		// Every translated label the page uses is a real catalog key, so a typo
		// cannot ship as an untranslated English literal.
		const used = [...source.matchAll(/i18n\.t\('([^']+)'/g)]
			.map((match) => match[1])
			.filter((key) => key.startsWith('snapshots.'));
		expect(used.length).toBeGreaterThan(20);
		for (const key of used) {
			if (key.endsWith('.')) continue; // `nav.`-style dynamic prefix
			expect(Object.keys(catalogs.en), key).toContain(key);
		}
	});
});
