/**
 * The file-properties rows — what the properties DRAWER (A9) may claim.
 *
 * ## Why this is a pure module
 *
 * The panel is a read-only projection of two engine answers:
 *
 *   - the listing entry (`/api/files/browse`): name, is_dir, size, modified;
 *   - `GET /api/files/stat`: the POSIX view (octal mode, symbolic mode, uid/gid,
 *     resolved owner/group names, nlink, mtime, symlink flag).
 *
 * Deciding which row is shown, in what order, and — the part that matters — which
 * row is OMITTED because the engine did not return the field, is the whole job.
 * Keeping it here means it can be asserted in Node without a DOM
 * (`file-properties.test.ts`), and the drawer stays presentational.
 *
 * ## "Do not invent a field"
 *
 * Every row below comes from one of those two answers. Fields a Finder/Explorer
 * property panel shows that this engine does NOT return (inode, device, block
 * usage, extended attributes, ACLs, birth time) are deliberately absent rather
 * than rendered as an em dash: an em dash claims "known to be empty", which would
 * be a lie. When the stat call itself is refused (an owner-scoped session, a
 * storage root), mode/owner/group/links are omitted and the drawer says so with
 * `files.properties.detailsUnavailable` — see `FilePropertiesDrawer.svelte`.
 *
 * The translated labels live in the catalogue; this module only names the keys
 * (plus a `valueIsKey` flag for values that are words rather than data).
 */

import { formatDateTime } from '$lib/format';
import { formatSize } from '$lib/files-view';

/** The one thing the drawer's subject can be. */
export type PropertyKind = 'folder' | 'file' | 'symlink';

/**
 * The on-demand folder size, as the page tracks it: a number once `du` answered,
 * `'loading'` while the request is in flight, `'error'` when it was refused, and
 * `undefined` when nobody asked yet.
 */
export type FolderSizeState = number | 'loading' | 'error';

/** The listing row, normalised to what this panel reads. */
export interface PropertiesEntry {
	name: string;
	/** `/fs`-relative path (a search hit carries its own; otherwise the folder + name). */
	path: string;
	isDir: boolean;
	/** Bytes from the listing. Not meaningful for a directory — see `folderSize`. */
	size: number;
	/** Epoch SECONDS from the listing. */
	modified: number;
}

/** The subset of `GET /api/files/stat` this panel renders. All optional on purpose. */
export interface PropertiesStat {
	/** The engine's display path (`/fs/...`). */
	path?: string;
	/** Octal, e.g. `0644`. */
	mode?: string;
	/** Symbolic, e.g. `-rw-r--r--`. */
	symbolic?: string;
	uid?: number;
	gid?: number;
	/** Resolved name; null when the uid/gid has no passwd/group entry. */
	owner?: string | null;
	group?: string | null;
	nlink?: number;
	/** Epoch SECONDS. */
	mtime?: number;
	is_dir?: boolean;
	is_symlink?: boolean;
}

export interface PropertiesInput {
	entry: PropertiesEntry;
	/** `null` until the stat call answered (or when it was refused). */
	stat: PropertiesStat | null;
	/** Only meaningful for a directory. */
	folderSize?: FolderSizeState;
}

export type PropertyRowKey =
	| 'name'
	| 'path'
	| 'kind'
	| 'size'
	| 'folderSize'
	| 'modified'
	| 'mode'
	| 'owner'
	| 'group'
	| 'links';

export interface PropertyRow {
	key: PropertyRowKey;
	/** Catalogue key for the row label. */
	labelKey: string;
	/**
	 * The value text. When `valueIsKey` is true this is itself a catalogue key
	 * (the value is a word — "Folder", "Calculating…"), not data.
	 */
	value: string;
	valueIsKey?: boolean;
	/** Render in the monospace face (paths, modes, ids). */
	mono?: boolean;
}

/** The kind word for the entry, after the stat call has had its say about symlinks. */
export function propertyKind(entry: PropertiesEntry, stat: PropertiesStat | null): PropertyKind {
	if (stat?.is_symlink) return 'symlink';
	return entry.isDir ? 'folder' : 'file';
}

/** Catalogue key for `propertyKind()`. */
export function propertyKindKey(kind: PropertyKind): string {
	switch (kind) {
		case 'folder':
			return 'files.properties.kindFolder';
		case 'symlink':
			return 'files.properties.kindSymlink';
		case 'file':
			return 'files.properties.kindFile';
	}
}

/**
 * Whether the drawer should offer the "calculate size" action.
 *
 * Not while a request is in flight (pressing again would queue a second walk), and
 * not once a number is known (the engine is asked on demand, never per listing —
 * see `files_size_handler`). An error is retryable.
 */
export function canCalculateFolderSize(isDir: boolean, folderSize: FolderSizeState | undefined): boolean {
	return isDir && folderSize !== 'loading' && typeof folderSize !== 'number';
}

/** A directory's size row: calculated, calculating, refused, or not asked yet. */
function folderSizeRow(folderSize: FolderSizeState | undefined): Pick<PropertyRow, 'value' | 'valueIsKey' | 'mono'> {
	if (typeof folderSize === 'number') return { value: formatSize(folderSize) };
	if (folderSize === 'loading') return { value: 'files.properties.calculating', valueIsKey: true };
	if (folderSize === 'error') return { value: 'files.properties.sizeFailed', valueIsKey: true };
	return { value: 'files.properties.sizePending', valueIsKey: true };
}

/**
 * The rows to render, in display order.
 *
 * A row is included only when the fact behind it exists:
 *   - `size` for a file, `folderSize` for a directory (never both);
 *   - `modified` only with a non-zero timestamp (a 1970 epoch means "unknown");
 *   - `mode`/`owner`/`group`/`links` only after a stat answer, and each only when
 *     that particular field came back.
 */
export function propertyRows(input: PropertiesInput): PropertyRow[] {
	const { entry, stat, folderSize } = input;
	const kind = propertyKind(entry, stat);
	const rows: PropertyRow[] = [
		{ key: 'name', labelKey: 'files.properties.name', value: entry.name },
		{
			key: 'path',
			labelKey: 'files.properties.path',
			// The engine's own display path wins once known; before that the
			// browser-side `/fs`-relative address is the honest answer.
			value: stat?.path || `/fs/${entry.path}`,
			mono: true
		},
		{ key: 'kind', labelKey: 'files.properties.kind', value: propertyKindKey(kind), valueIsKey: true }
	];

	if (entry.isDir) {
		rows.push({ key: 'folderSize', labelKey: 'files.properties.folderSize', ...folderSizeRow(folderSize) });
	} else {
		rows.push({ key: 'size', labelKey: 'files.properties.size', value: formatSize(entry.size) });
	}

	const modified = stat?.mtime ?? entry.modified;
	if (modified > 0) {
		rows.push({
			key: 'modified',
			labelKey: 'files.properties.modified',
			value: formatDateTime(modified * 1000)
		});
	}

	if (stat) {
		const mode = [stat.mode, stat.symbolic].filter((part) => !!part).join(' ');
		if (mode) {
			rows.push({ key: 'mode', labelKey: 'files.properties.mode', value: mode, mono: true });
		}
		// A missing passwd entry leaves `owner` null but the numeric id is still a
		// real answer, so the row shows the id rather than disappearing.
		const owner = stat.owner || (typeof stat.uid === 'number' ? String(stat.uid) : '');
		if (owner) {
			rows.push({ key: 'owner', labelKey: 'files.properties.owner', value: owner });
		}
		const group = stat.group || (typeof stat.gid === 'number' ? String(stat.gid) : '');
		if (group) {
			rows.push({ key: 'group', labelKey: 'files.properties.group', value: group });
		}
		// Hard links are the one extra POSIX fact the engine returns; on a directory
		// it is the subvolume's link count, which is information, not noise.
		if (typeof stat.nlink === 'number' && stat.nlink > 0) {
			rows.push({ key: 'links', labelKey: 'files.properties.links', value: String(stat.nlink) });
		}
	}

	return rows;
}
