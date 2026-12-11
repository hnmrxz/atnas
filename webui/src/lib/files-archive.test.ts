import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	batchRenamePlanCount,
	batchRenameReasonKey,
	batchRenameRows,
	canApplyBatchRename,
	defaultArchiveName,
	fileLeafProblem,
	isZipArchive,
	renameNameProblem,
	type BatchRenameReport,
	type PlannedRenameRow
} from './files-archive';
import { catalogs } from './i18n/catalogs';
import { i18n } from './i18n/i18n.svelte';

// The archive and batch-rename dialog decisions, without a browser.
//
// What this can prove: the name rules the dialog refuses before a request, the
// default archive name, which rows offer Extract, how a dry-run report becomes
// the confirm button, and that every engine reason the engine can emit has a
// translation in both locales.
//
// What this cannot prove (a browser is still needed): that the dialog opens,
// that typing re-runs the dry run after the debounce, that the confirm button
// is disabled at the right moment on screen, and that a job's progress bar
// moves while an archive is written.

// The dialogs and their job wiring moved into the FilesView component with the
// rest of the listing (DESKTOP.md R2), so the structural half of this file reads
// the view's source; the route adapter is a pass-through with none of it.
const PAGE = join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesView.svelte');

afterEach(() => {
	// The i18n singleton is shared across test files; never leak a language.
	i18n.set('en');
});

function row(overrides: Partial<PlannedRenameRow> = {}): PlannedRenameRow {
	return {
		path: 'docs/a.txt',
		from_name: 'a.txt',
		new_name: 'b.txt',
		to: 'docs/b.txt',
		status: 'ok',
		reason: '',
		...overrides
	};
}

function report(rows: PlannedRenameRow[]): BatchRenameReport {
	const count = (status: PlannedRenameRow['status']) =>
		rows.filter((item) => item.status === status).length;
	return {
		dry_run: true,
		applied: false,
		items: rows,
		summary: {
			ok: count('ok'),
			noop: count('noop'),
			invalid: count('invalid'),
			conflict: count('conflict')
		}
	};
}

describe('file name validation mirrors the engine', () => {
	it('refuses the names the engine refuses', () => {
		const cases: Array<[string, string]> = [
			['', 'empty'],
			['   ', 'empty'],
			[' padded.txt', 'whitespace'],
			['padded.txt ', 'whitespace'],
			['a/b', 'separator'],
			['a\\b', 'separator'],
			['.', 'dot'],
			['..', 'dot'],
			['a\tb', 'control'],
			['a\nb', 'control'],
			['a'.repeat(256), 'tooLong']
		];
		for (const [name, problem] of cases) {
			expect(fileLeafProblem(name), `${JSON.stringify(name)}`).toBe(problem);
			// The batch-rename name is the same rule under a different label.
			expect(renameNameProblem(name)).toBe(problem);
		}
	});

	it('accepts ordinary names, including 255 bytes of them', () => {
		for (const name of ['b.txt', 'Ünïcode.txt', '.hidden', 'two words.txt', 'a'.repeat(255)]) {
			expect(fileLeafProblem(name), name).toBeNull();
		}
	});

	it('counts bytes, not characters, for the length cap', () => {
		// 130 two-byte characters are 260 bytes: over the limit even though the
		// string is shorter than 255 characters.
		expect(fileLeafProblem('é'.repeat(130))).toBe('tooLong');
		expect(fileLeafProblem('é'.repeat(127))).toBeNull();
	});
});

describe('archive defaults', () => {
	it('names a single folder after itself and drops one extension from a file', () => {
		expect(defaultArchiveName([{ name: 'photos', is_dir: true }])).toBe('photos.zip');
		expect(defaultArchiveName([{ name: 'report.txt', is_dir: false }])).toBe('report.zip');
		expect(defaultArchiveName([{ name: 'archive.tar.gz', is_dir: false }])).toBe('archive.tar.zip');
		expect(defaultArchiveName([{ name: 'README', is_dir: false }])).toBe('README.zip');
	});

	it('falls back to a neutral name for a multi-selection', () => {
		expect(
			defaultArchiveName([
				{ name: 'a.txt', is_dir: false },
				{ name: 'b.txt', is_dir: false }
			])
		).toBe('archive.zip');
		expect(defaultArchiveName([])).toBe('archive.zip');
	});

	it('offers Extract only for files named .zip, case-insensitively', () => {
		expect(isZipArchive('backup.zip')).toBe(true);
		expect(isZipArchive('BACKUP.ZIP')).toBe(true);
		expect(isZipArchive('backup.zip.part')).toBe(false);
		expect(isZipArchive('backup.7z')).toBe(false);
		expect(isZipArchive('zip')).toBe(false);
	});
});

describe('batch rename preview shaping', () => {
	it('keeps the engine order and answers with no report as an empty list', () => {
		const rows = [row(), row({ path: 'docs/b.txt', from_name: 'b.txt', new_name: 'c.txt' })];
		expect(batchRenameRows(report(rows))).toEqual(rows);
		expect(batchRenameRows(null)).toEqual([]);
	});

	it('enables the confirm button only for a clean, non-empty plan', () => {
		expect(canApplyBatchRename(null)).toBe(false);
		expect(canApplyBatchRename(report([row()]))).toBe(true);
		expect(canApplyBatchRename(report([row(), row({ status: 'noop' })]))).toBe(true);
		// One bad row refuses the whole batch: all-or-nothing.
		expect(canApplyBatchRename(report([row(), row({ status: 'conflict' })]))).toBe(false);
		expect(canApplyBatchRename(report([row(), row({ status: 'invalid' })]))).toBe(false);
		// Nothing to do is not an error, but there is nothing to confirm either.
		expect(canApplyBatchRename(report([row({ status: 'noop' })]))).toBe(false);
		expect(canApplyBatchRename({ ...report([row()]), applied: true })).toBe(false);
	});

	it('counts only the rows that would actually be renamed', () => {
		expect(batchRenamePlanCount(null)).toBe(0);
		expect(batchRenamePlanCount(report([row(), row({ status: 'noop' })]))).toBe(1);
	});
});

describe('engine reasons the batch preview translates', () => {
	// Every literal `plan_batch_rename` / the handler can put in `reason`. If
	// the engine grows a new one this list is where to notice it — the runtime
	// falls back to the raw English string, which is visible but untranslated.
	const LITERALS = [
		'the new name is empty',
		'the new name starts or ends with whitespace',
		'the new name contains control characters',
		'the new name contains a path separator',
		'the new name is not a valid file name',
		'the new name is longer than 255 bytes',
		'the path must include a filesystem and directory',
		'this path appears more than once in the batch',
		'another item in this batch renames to the same name',
		'a file with that name already exists',
		'the path is not available in this session',
		'cannot rename filesystem or subvolume roots — use the Subvolumes page',
		'cannot rename block subvolume contents — manage via the Subvolumes page',
		'restore items from the recycle bin instead of renaming them'
	];

	it('maps every engine literal to a key that exists in both locales', () => {
		for (const literal of LITERALS) {
			const key = batchRenameReasonKey(literal);
			expect(key, `no key for ${literal}`).toBeTruthy();
			expect(catalogs.en[key as string], `en ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key as string], `zh-CN ${key}`).toBeTruthy();
		}
	});

	it('renders a mapped reason in Chinese without leaving English behind', () => {
		i18n.set('zh-CN');
		const key = batchRenameReasonKey('a file with that name already exists') as string;
		const text = i18n.t(key);
		expect(text).toContain('已存在');
		expect(text).not.toBe('a file with that name already exists');
	});

	it('leaves an unknown reason alone: it is data, not copy', () => {
		expect(batchRenameReasonKey('rename /fs/tank/x: Input/output error')).toBeNull();
	});
});

describe('files page wiring', () => {
	const source = readFileSync(PAGE, 'utf8');

	it('starts both archive jobs on their own endpoints and polls the shared job list', () => {
		expect(source).toContain("fetch('/api/files/archive'");
		expect(source).toContain("fetch('/api/files/archive/extract'");
		expect(source).toContain("fetch('/api/files/rename/batch'");
		// Both archive endpoints answer 202 with a job, so the page must add it
		// to the same poller the copy jobs use instead of inventing a second one.
		expect(source).toContain("await loadFileJobs();");
	});

	it('sends the dry run before the real batch rename', () => {
		expect(source).toContain('postBatchRename(true)');
		expect(source).toContain('postBatchRename(false)');
		expect(source).toContain('dry_run: dryRun');
	});

	it('routes every new error through the shared REST translator', () => {
		// `restSites.test.ts` counts the raw translator call sites; the archive
		// and rename flows must go through the shared helper so the count stays
		// truthful and the fallback cannot be forgotten.
		expect(source).toContain("i18n.t('files.archive.failed', { detail: restDetail(res, data) })");
		expect(source).toContain('detail: restDetail(res, data)');
	});

	it('refreshes the listing by re-reading the directory, not by recursing', () => {
		// Regression guard: the non-search branch called `refreshListing()`
		// itself, so every mutation that refreshed the listing recursed until
		// the stack ran out. Both new flows call it after they succeed.
		// (`currentPath` became the per-instance `view.path` in DESKTOP.md R2.)
		expect(source).toContain('await browse(view.path);');
		const body = source.slice(source.indexOf('async function refreshListing()'));
		const end = body.indexOf('\n\t}', body.indexOf('await browse(view.path);'));
		expect(body.slice(0, end)).toContain('await browse(view.path);');
	});
});
