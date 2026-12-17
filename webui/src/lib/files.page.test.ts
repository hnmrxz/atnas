import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import FilesPage from '../routes/files/+page.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import { fileLeafProblem } from './files-archive';

// `vitest.config.ts` deliberately brings in only the Svelte plugin, not
// SvelteKit, so `$app/navigation` and `$app/state` have no implementation here.
// `FilesView` imports `goto` for its one "Create filesystem" shortcut, and the
// route adapter (`routes/files/+page.svelte`) reads the query through
// `$app/state`; stubbing both is what lets the real page render.
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', () => ({ page: { url: new URL('http://atnas.test/files') } }));

// Server-side rendering of `/files`.
//
// What this can prove: the page mounts in both locales with only translated
// copy, and that the archive / batch-rename dialogs are wired to catalogue keys
// that exist in both locales.
//
// What this CANNOT prove, and a browser is still needed for: that a Compress
// dialog opens and its progress bar moves, that the batch-rename preview shows
// the engine's dry run after typing (the debounce and the fetch never run here
// — `onMount` does not run during SSR), that the confirm button disables while
// a row is invalid, and that a finished job refreshes the listing.

// The keys the dialogs use are in the VIEW now (the route adapter is a thin
// pass-through that must contain no listing logic), so the source scan points
// there; the SSR half still renders the real `/files` route.
const PAGE = join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesView.svelte');

beforeEach(() => {
	i18n.set('en');
});

afterEach(() => {
	i18n.set('en');
});

function page(): string {
	return render(FilesPage).body;
}

describe('files page: first paint, both locales', () => {
	it('renders the browser chrome in English', () => {
		const body = page();
		// The first paint is the root of /fs: navigation, the view toggle, the
		// recycle-bin entry and the search box — but no Upload / New Folder,
		// which need a directory to write into.
		expect(body).toContain('Recycle bin');
		expect(body).toContain('Show hidden');
		expect(body).toContain('Search names in this folder and below');
		expect(body).toContain('List');
		expect(body).toContain('Loading...');
	});

	it('renders the same page in Chinese without leaving English copy behind', () => {
		i18n.set('zh-CN');
		const body = page();
		expect(body).toContain('回收站');
		expect(body).toContain('显示隐藏项');
		expect(body).toContain('在此文件夹及其子文件夹中搜索名称');
		expect(body).toContain('列表');
		expect(body).toContain('加载中…');
		for (const english of [
			'Recycle bin',
			'Show hidden',
			'Search names in this folder and below',
			'Loading...',
			'Grid view'
		]) {
			expect(body, `zh-CN still renders "${english}"`).not.toContain(english);
		}
	});
});

describe('files page: archive and batch-rename copy is translated', () => {
	// The dialogs are conditional, so SSR cannot render them; the wiring is
	// checked against the source and the catalogues, which is where a missing
	// key or an English literal would live.
	// v3.4 (R168): the bulk-selection bar (copy/move/restore/compress/extract/batch
	// rename/delete/clear) lives in FilesSelectionBar.svelte; the page mounts it.
	const source = [
		readFileSync(PAGE, 'utf8'),
		readFileSync(join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesSelectionBar.svelte'), 'utf8'),
		readFileSync(join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesListing.svelte'), 'utf8'),
		readFileSync(join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesArchiveDialogs.svelte'), 'utf8'),
	].join('\n');

	const KEYS = [
		'files.archive.action',
		'files.archive.titleOne',
		'files.archive.titleMany',
		'files.archive.body',
		'files.archive.name',
		'files.archive.failed',
		'files.archiveJob.running',
		'files.archiveJob.succeeded',
		'files.archiveJob.failed',
		'files.extract.action',
		'files.extract.aria',
		'files.extract.title',
		'files.extract.body',
		'files.extract.overwrite',
		'files.extract.overwriteHint',
		'files.extract.failed',
		'files.extractJob.running',
		'files.extractJob.succeeded',
		'files.extractJob.failed',
		'files.job.skippedOne',
		'files.job.skippedMany',
		'files.batchRename.action',
		'files.batchRename.titleOne',
		'files.batchRename.titleMany',
		'files.batchRename.body',
		'files.batchRename.columnOld',
		'files.batchRename.columnNew',
		'files.batchRename.summary',
		'files.batchRename.previewing',
		'files.batchRename.none',
		'files.batchRename.confirm',
		'files.batchRename.blocked',
		'files.batchRename.applied',
		'files.batchRename.failed'
	];

	it('references each key from the page and defines it in both locales', () => {
		for (const key of KEYS) {
			expect(source, `the page never uses ${key}`).toContain(`'${key}'`);
			expect(catalogs.en[key], `en is missing ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN is missing ${key}`).toBeTruthy();
			expect(
				catalogs['zh-CN'][key],
				`zh-CN ${key} is still English`
			).not.toBe(catalogs.en[key]);
		}
	});

	it('renders the per-row status labels from the catalogue', () => {
		expect(source).toContain('files.batchRename.status.');
		for (const status of ['ok', 'noop', 'invalid', 'conflict']) {
			const key = `files.batchRename.status.${status}`;
			expect(catalogs.en[key], `en ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN ${key}`).toBeTruthy();
		}
	});

	it('shows a name problem in Chinese when the form refuses it', () => {
		// The page maps a problem to `files.batchRename.problem.<id>`; every id
		// `fileLeafProblem` can return must have a Chinese string.
		i18n.set('zh-CN');
		for (const name of ['', ' padded', 'a/b', '.', 'a\u0000b', 'a'.repeat(256)]) {
			const problem = fileLeafProblem(name);
			expect(problem).toBeTruthy();
			const text = i18n.t(`files.batchRename.problem.${problem}`);
			expect(text, `${name} problem ${problem}`).toMatch(/[\u4e00-\u9fff]/);
		}
	});
});

// DESKTOP.md R2 C4: ONE implementation, mounted two ways. These are structural
// guards, not behaviour proof — that two windows really behave independently is
// the browser gate's job (and `files-view-state.test.ts` proves the state is
// not shared). What they pin down is the split itself: a later edit that moves
// listing logic back into the route, or lets the view read the tab URL again,
// fails here.
describe('files: the route adapter vs the view (R2 C4)', () => {
	const ROUTE = join(process.cwd(), 'src', 'routes', 'files', '+page.svelte');
	const VIEW = join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesView.svelte');
	/**
	 * Source with comments blanked. These guards must not trip on their own
	 * prose: both files explain "we used to read `window.location.search`" and
	 * "the old `onMount`", and matching that text would fail the fix it
	 * documents (same rule as `format.sites.test.ts`).
	 */
	function code(source: string): string {
		return source
			.replace(/<!--[\s\S]*?-->/g, '')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, '');
	}
	const routeSource = code(readFileSync(ROUTE, 'utf8'));
	const viewSource = code(readFileSync(VIEW, 'utf8'));

	it('the route file is an adapter: no listing, no RPC, no view state', () => {
		expect(routeSource).toContain('<FilesView');
		expect(routeSource).toContain('initialFromQuery');
		expect(routeSource).toContain("from '$app/state'");
		for (const banned of [
			'fetch(',
			'/api/files',
			'$state',
			'onMount',
			'window.location',
			'FileContextMenu',
			'<table',
			'<button'
		]) {
			expect(routeSource, `the adapter must not contain "${banned}"`).not.toContain(banned);
		}
		// Non-vacuous, and the reason the adapter cannot hide logic in helpers.
		expect(routeSource.split('\n').length).toBeLessThan(60);
	});

	it('the view never reads the browser tab URL (C4)', () => {
		// In window mode `window.location.search` belongs to the tab, so two
		// Files windows would read the same query and fight over the directory.
		expect(viewSource).not.toContain('window.location');
		expect(viewSource).toContain('getContext<AppHostContext | undefined>(APP_HOST_CONTEXT)');
		expect(viewSource).toContain('routeHost({ initial: initialParams })');
		// `?path=` / `?file=` are parsed once, in the pure module the adapter
		// and the tests share.
		expect(routeSource).toContain('initialFromQuery(page.url.search)');
	});

	it('the deep link is still opened from the listing the view loads', () => {
		// The old page waited for the listing and then opened `?file=`; that
		// behaviour moved with the code instead of being dropped.
		expect(viewSource).toContain('openDeepLinkedEntry(deepLinkedFile, ready)');
		expect(viewSource).toContain('const deepLinkedFile = initialParams.file;');
	});
});
