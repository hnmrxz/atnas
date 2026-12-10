/**
 * Drag-and-drop rules for the Files page (#16).
 *
 * This is deliberately a plain module: the interesting behaviour is "may this
 * drag be dropped, what does it carry, in what order does it upload, and does
 * one failure stop the rest". Keeping those decisions out of the .svelte file
 * lets the node test environment exercise them with a DataTransfer-shaped
 * object; the component only wires DOM events to these functions.
 *
 * Two drags reach the page and are told apart by `dataTransfer.types`:
 *   - an OS file-manager drag carries "Files" — dropping it uploads a snapshot
 *     of its File objects into the current directory;
 *   - a drag that starts on a listing row carries ENTRY_DRAG_TYPE — dropping it
 *     on a folder row moves the dragged entries there.
 * Everything else (selected text, links, images from another tab) is ignored:
 * no drop zone, no preventDefault, no upload.
 */

/** MIME type set on an internal row drag. Custom types only exist for drags
 * that started inside this page, which is how a move is told apart from an OS
 * file drag — the latter exposes "Files" instead. */
export const ENTRY_DRAG_TYPE = 'application/x-atnas-files';

/** The subset of `DataTransfer` these rules read, so tests can pass a literal. */
export interface DataTransferLike {
	readonly types?: ArrayLike<string> | null;
	readonly files?: ArrayLike<FileLike> | null;
	getData?(format: string): string;
}

/** The only part of `File` the queue needs; a real `File` satisfies it. */
export interface FileLike {
	name: string;
}

export type DropIntent = 'upload' | 'move' | 'ignore';

export type UploadState = 'queued' | 'uploading' | 'done' | 'failed' | 'skipped';

/** Per-file states a listener is told about once a file starts or settles. */
export type UploadStateListener = (
	index: number,
	state: Exclude<UploadState, 'queued'>,
	error?: string
) => void;

export interface UploadOutcome<F> {
	file: F;
	state: Exclude<UploadState, 'queued' | 'uploading'>;
	error?: string;
}

function typeList(types?: ArrayLike<string> | null): string[] {
	if (!types) return [];
	// `DataTransfer.types` is a frozen array in current browsers and a
	// DOMStringList in older ones; Array.from covers both.
	return Array.from(types);
}

/** True when the drag carries OS file objects. Links, text and internal row
 * drags all return false, so document-level file-navigation suppression stays
 * off for them. */
export function isFileDrag(types?: ArrayLike<string> | null): boolean {
	return typeList(types).includes('Files');
}

/**
 * Classify a drag by its `types` list. The custom entry type is checked before
 * "Files" so a row drag is never mistaken for an upload even if a browser were
 * to also label it as a file drag.
 */
export function dragIntent(types?: ArrayLike<string> | null): DropIntent {
	const list = typeList(types);
	if (list.includes(ENTRY_DRAG_TYPE)) return 'move';
	if (list.includes('Files')) return 'upload';
	return 'ignore';
}

/**
 * Snapshot the dropped files. Must be called synchronously from the `drop`
 * handler: `DataTransfer.files` is only guaranteed to be readable during that
 * event, and the upload queue is async from there on.
 */
export function filesFromDataTransfer<F extends FileLike = FileLike>(
	dt?: DataTransferLike | null
): F[] {
	if (!dt || dragIntent(dt.types) !== 'upload') return [];
	const files = dt.files;
	if (!files) return [];
	const out: F[] = [];
	for (const file of Array.from(files)) {
		if (file && typeof file.name === 'string') out.push(file as F);
	}
	return out;
}

/** Entry names carried by an internal row drag (empty for anything else). */
export function entryNamesFromDrag(dt?: DataTransferLike | null): string[] {
	if (!dt || dragIntent(dt.types) !== 'move') return [];
	try {
		const parsed: unknown = JSON.parse(dt.getData?.(ENTRY_DRAG_TYPE) ?? '');
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((name): name is string => typeof name === 'string' && name.length > 0);
	} catch {
		return [];
	}
}

export interface DropZoneVerdict {
	/** The handler must call `preventDefault()` — the drop is ours to handle. */
	handled: boolean;
	/** The upload overlay should be visible. */
	showZone: boolean;
	intent: DropIntent;
}

/**
 * Decision table for the listing's drag-over/drop handlers.
 *
 * A drag with no recognised type is a no-op, which is what keeps selected text
 * and links behaving normally. Files are refused (`handled: false`) where the
 * Upload button is not offered, so the page never promises a write it cannot
 * perform.
 */
export function dropZoneDragOver(
	types: ArrayLike<string> | null | undefined,
	uploadsAllowed: boolean
): DropZoneVerdict {
	const intent = dragIntent(types);
	if (intent === 'ignore') return { handled: false, showZone: false, intent };
	if (intent === 'move') return { handled: true, showZone: false, intent };
	return { handled: uploadsAllowed, showZone: uploadsAllowed, intent };
}

/**
 * Upload `files` one at a time, in order. Each file gets its own try/catch, so
 * a rejected upload is recorded and the next file still runs. The callback may
 * resolve `false` to mean "the operator declined to overwrite"; that is
 * reported as `skipped`, not as a failure.
 */
export async function runSequentialUploads<F>(
	files: readonly F[],
	upload: (file: F, index: number) => Promise<boolean | void>,
	onState?: UploadStateListener
): Promise<UploadOutcome<F>[]> {
	const outcomes: UploadOutcome<F>[] = [];
	for (let index = 0; index < files.length; index++) {
		onState?.(index, 'uploading');
		try {
			const resolved = await upload(files[index], index);
			const state = resolved === false ? 'skipped' : 'done';
			outcomes.push({ file: files[index], state });
			onState?.(index, state);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			outcomes.push({ file: files[index], state: 'failed', error: message });
			onState?.(index, 'failed', message);
		}
	}
	return outcomes;
}
