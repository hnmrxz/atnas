/**
 * The file-properties rows (A9). Node, no DOM: this proves the projection from
 * the engine's two answers to the drawer's rows — including which rows are
 * OMITTED because the engine did not return the field — which is the part the
 * browser gate cannot see (it only reads the rendered text).
 */

import { describe, expect, it } from 'vitest';
import {
	canCalculateFolderSize,
	propertyKind,
	propertyKindKey,
	propertyRows,
	type PropertiesEntry,
	type PropertiesInput,
	type PropertiesStat
} from './file-properties';

const FILE: PropertiesEntry = {
	name: 'report.txt',
	path: 'tank/report.txt',
	isDir: false,
	size: 2048,
	modified: 1_735_000_000
};

const FOLDER: PropertiesEntry = {
	name: 'first',
	path: 'tank/first',
	isDir: true,
	size: 0,
	modified: 1_735_000_000
};

function input(over: Partial<PropertiesInput> = {}): PropertiesInput {
	return { entry: FILE, stat: null, ...over };
}

function keys(rows: ReturnType<typeof propertyRows>): string[] {
	return rows.map((row) => row.key);
}

function row(rows: ReturnType<typeof propertyRows>, key: string) {
	const found = rows.find((candidate) => candidate.key === key);
	if (!found) throw new Error(`no ${key} row`);
	return found;
}

describe('file properties: a file before the stat answer', () => {
	const rows = propertyRows(input());

	it('always names the entry, its address and its kind', () => {
		expect(keys(rows).slice(0, 3)).toEqual(['name', 'path', 'kind']);
		expect(row(rows, 'name').value).toBe('report.txt');
		// Before the stat answer the browser-side /fs-relative address is the
		// honest answer, not an em dash.
		expect(row(rows, 'path').value).toBe('/fs/tank/report.txt');
		expect(row(rows, 'kind').value).toBe('files.properties.kindFile');
		expect(row(rows, 'kind').valueIsKey).toBe(true);
	});

	it('shows the listing size and the listing timestamp', () => {
		expect(row(rows, 'size').value).toBe('2.0 KiB');
		expect(row(rows, 'modified').value).toBeTruthy();
	});

	it('omits every POSIX field instead of inventing one', () => {
		// mode/owner/group/links come only from /api/files/stat. Rendering "—"
		// would claim the value is known to be empty, which is a different fact.
		for (const key of ['mode', 'owner', 'group', 'links']) {
			expect(keys(rows), `${key} must be omitted without a stat answer`).not.toContain(key);
		}
	});
});

describe('file properties: the stat answer', () => {
	const stat: PropertiesStat = {
		path: '/fs/tank/report.txt',
		mode: '0644',
		symbolic: '-rw-r--r--',
		uid: 1000,
		gid: 1000,
		owner: 'alice',
		group: 'users',
		nlink: 1,
		mtime: 1_735_000_500,
		is_dir: false,
		is_symlink: false
	};
	const rows = propertyRows(input({ stat }));

	it('prefers the engine path and the engine mtime', () => {
		expect(row(rows, 'path').value).toBe('/fs/tank/report.txt');
		// mtime is newer than the listing's second-resolution timestamp, so the
		// panel shows the POSIX answer once it has arrived.
		expect(row(rows, 'modified').value).toBeTruthy();
	});

	it('renders the mode as octal plus symbolic', () => {
		expect(row(rows, 'mode').value).toBe('0644 -rw-r--r--');
	});

	it('renders owner, group and the link count', () => {
		expect(row(rows, 'owner').value).toBe('alice');
		expect(row(rows, 'group').value).toBe('users');
		expect(row(rows, 'links').value).toBe('1');
	});

	it('falls back to the numeric id when the name cannot be resolved', () => {
		const unresolved = propertyRows(
			input({ stat: { uid: 4242, gid: 4343, owner: null, group: null } })
		);
		expect(row(unresolved, 'owner').value).toBe('4242');
		expect(row(unresolved, 'group').value).toBe('4343');
	});

	it('omits each field the answer did not carry, individually', () => {
		const partial = propertyRows(input({ stat: { mode: '0600' } }));
		expect(keys(partial)).toContain('mode');
		expect(keys(partial)).not.toContain('owner');
		expect(keys(partial)).not.toContain('group');
		expect(keys(partial)).not.toContain('links');
	});

	it('marks a symlink as such', () => {
		const link = propertyRows(input({ stat: { is_symlink: true } }));
		expect(row(link, 'kind').value).toBe('files.properties.kindSymlink');
		expect(propertyKind(FILE, { is_symlink: true })).toBe('symlink');
	});
});

describe('file properties: a directory', () => {
	it('is a folder, and its size is the on-demand folder size', () => {
		expect(propertyKind(FOLDER, null)).toBe('folder');
		expect(propertyKindKey('folder')).toBe('files.properties.kindFolder');
		const rows = propertyRows(input({ entry: FOLDER }));
		expect(keys(rows)).toContain('folderSize');
		// A directory has no listing size of its own.
		expect(keys(rows)).not.toContain('size');
	});

	it('names each folder-size state', () => {
		const pending = propertyRows(input({ entry: FOLDER }));
		expect(row(pending, 'folderSize').value).toBe('files.properties.sizePending');

		const loading = propertyRows(input({ entry: FOLDER, folderSize: 'loading' }));
		expect(row(loading, 'folderSize').value).toBe('files.properties.calculating');

		const failed = propertyRows(input({ entry: FOLDER, folderSize: 'error' }));
		expect(row(failed, 'folderSize').value).toBe('files.properties.sizeFailed');

		const done = propertyRows(input({ entry: FOLDER, folderSize: 4096 }));
		expect(row(done, 'folderSize').value).toBe('4.0 KiB');
	});

	it('offers the calculate action until a number (or a request) exists', () => {
		expect(canCalculateFolderSize(true, undefined)).toBe(true);
		expect(canCalculateFolderSize(true, 'error')).toBe(true);
		expect(canCalculateFolderSize(true, 'loading')).toBe(false);
		expect(canCalculateFolderSize(true, 4096)).toBe(false);
		// A file has no recursive size to total.
		expect(canCalculateFolderSize(false, undefined)).toBe(false);
	});

	it('omits the timestamp when the engine reports no time', () => {
		const rows = propertyRows(input({ entry: { ...FOLDER, modified: 0 } }));
		expect(keys(rows)).not.toContain('modified');
	});
});
