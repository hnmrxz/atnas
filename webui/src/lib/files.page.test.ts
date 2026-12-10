import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import FilesPage from '../routes/files/+page.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import { fileLeafProblem } from './files-archive';

// `vitest.config.ts` deliberately brings in only the Svelte plugin, not
// SvelteKit, so `$app/navigation` has no implementation here. The files page
// imports `goto` for its one "Create filesystem" shortcut; stubbing it is what
// lets the page itself render.
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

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

const PAGE = join(process.cwd(), 'src', 'routes', 'files', '+page.svelte');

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
	const source = readFileSync(PAGE, 'utf8');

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
