import { describe, expect, it } from 'vitest';
import {
	ENTRY_DRAG_TYPE,
	dragIntent,
	dropZoneDragOver,
	entryNamesFromDrag,
	filesFromDataTransfer,
	isFileDrag,
	runSequentialUploads,
	type DataTransferLike,
	type FileLike
} from './files-dnd';

/** Minimal DataTransfer stand-in. The real object only matters through these
 * members, and the node test environment has no DragEvent at all. */
function dataTransfer(
	types: string[],
	files: FileLike[] = [],
	data: Record<string, string> = {}
): DataTransferLike {
	return {
		types,
		files,
		getData: (format: string) => data[format] ?? ''
	};
}

const file = (name: string): FileLike => ({ name });

describe('drag payload classification', () => {
	it('accepts an OS file-manager drag as an upload', () => {
		expect(dragIntent(['Files'])).toBe('upload');
		expect(isFileDrag(['Files'])).toBe(true);
	});

	it('ignores text and link drags, so no drop zone appears', () => {
		expect(dragIntent(['text/plain', 'text/html'])).toBe('ignore');
		expect(dragIntent(['text/uri-list'])).toBe('ignore');
		expect(dragIntent([])).toBe('ignore');
		expect(dragIntent(undefined)).toBe('ignore');
		expect(isFileDrag(['text/plain'])).toBe(false);
	});

	it('treats an internal row drag as a move, never as an upload', () => {
		expect(dragIntent([ENTRY_DRAG_TYPE])).toBe('move');
		expect(isFileDrag([ENTRY_DRAG_TYPE])).toBe(false);
	});

	it('reads the dragged entry names for a move', () => {
		const dt = dataTransfer([ENTRY_DRAG_TYPE], [], {
			[ENTRY_DRAG_TYPE]: JSON.stringify(['one', 'two'])
		});
		expect(entryNamesFromDrag(dt)).toEqual(['one', 'two']);
		// Not a move drag: nothing is parsed.
		expect(entryNamesFromDrag(dataTransfer(['Files']))).toEqual([]);
		// Malformed payloads degrade to an empty list instead of throwing.
		expect(
			entryNamesFromDrag(
				dataTransfer([ENTRY_DRAG_TYPE], [], { [ENTRY_DRAG_TYPE]: 'not json' })
			)
		).toEqual([]);
	});
});

describe('drop-zone drag-over decision', () => {
	it('is a no-op when types carries no Files', () => {
		const verdict = dropZoneDragOver(['text/plain'], true);
		expect(verdict.handled).toBe(false);
		expect(verdict.showZone).toBe(false);
		expect(verdict.intent).toBe('ignore');
		expect(dropZoneDragOver(undefined, true).handled).toBe(false);
		expect(dropZoneDragOver([], true).showZone).toBe(false);
	});

	it('handles a Files drag-over and shows the zone where uploads are allowed', () => {
		const verdict = dropZoneDragOver(['Files'], true);
		expect(verdict.handled).toBe(true);
		expect(verdict.showZone).toBe(true);
		expect(verdict.intent).toBe('upload');
	});

	it('does not offer an upload zone where uploads are not allowed', () => {
		const verdict = dropZoneDragOver(['Files'], false);
		expect(verdict.handled).toBe(false);
		expect(verdict.showZone).toBe(false);
	});

	it('handles a move drag but never shows the upload zone', () => {
		const verdict = dropZoneDragOver([ENTRY_DRAG_TYPE], true);
		expect(verdict.handled).toBe(true);
		expect(verdict.showZone).toBe(false);
		expect(verdict.intent).toBe('move');
	});
});

describe('files carried by a drop', () => {
	it('extracts no files from a text-only drop even if File objects are present', () => {
		const dt = dataTransfer(['text/plain'], [file('sneaky.txt')]);
		expect(filesFromDataTransfer(dt)).toEqual([]);
	});

	it('snapshots the dropped File objects in their original order', () => {
		const dt = dataTransfer(['Files'], [file('a.txt'), file('b.txt')]);
		expect(filesFromDataTransfer<FileLike>(dt).map((f) => f.name)).toEqual(['a.txt', 'b.txt']);
	});
});

describe('upload queue', () => {
	it('uploads each dropped file exactly once, in order', async () => {
		const calls: string[] = [];
		const states: string[] = [];
		const dt = dataTransfer(['Files'], [file('a.txt'), file('b.txt'), file('c.txt')]);

		const outcomes = await runSequentialUploads(
			filesFromDataTransfer(dt),
			async (f) => {
				calls.push(f.name);
			},
			(_index, state) => {
				states.push(state);
			}
		);

		expect(calls).toEqual(['a.txt', 'b.txt', 'c.txt']);
		expect(outcomes.map((o) => o.state)).toEqual(['done', 'done', 'done']);
		expect(states).toEqual(['uploading', 'done', 'uploading', 'done', 'uploading', 'done']);
	});

	it('never calls upload for a text-only drop', async () => {
		let calls = 0;
		const dt = dataTransfer(['text/plain'], [file('sneaky.txt')]);
		const files = filesFromDataTransfer(dt);

		await runSequentialUploads(files, async () => {
			calls++;
		});

		expect(files).toHaveLength(0);
		expect(calls).toBe(0);
	});

	it('waits for one file to finish before starting the next', async () => {
		const started: string[] = [];
		let release: () => void = () => {};
		const dt = dataTransfer(['Files'], [file('first.txt'), file('second.txt')]);

		const pending = runSequentialUploads(filesFromDataTransfer(dt), async (f) => {
			started.push(f.name);
			if (f.name === 'first.txt') {
				await new Promise<void>((resolve) => {
					release = resolve;
				});
			}
		});

		// The queue is serial: the second upload must not have started yet.
		await Promise.resolve();
		expect(started).toEqual(['first.txt']);

		release();
		await pending;
		expect(started).toEqual(['first.txt', 'second.txt']);
	});

	it('keeps uploading after one file fails', async () => {
		const calls: string[] = [];
		const dt = dataTransfer(['Files'], [file('ok-1'), file('broken'), file('ok-2')]);

		const outcomes = await runSequentialUploads(filesFromDataTransfer(dt), async (f) => {
			calls.push(f.name);
			if (f.name === 'broken') throw new Error('disk full');
		});

		expect(calls).toEqual(['ok-1', 'broken', 'ok-2']);
		expect(outcomes.map((o) => o.state)).toEqual(['done', 'failed', 'done']);
		expect(outcomes[1].error).toBe('disk full');
	});

	it('reports a declined overwrite as skipped, not failed, and continues', async () => {
		const dt = dataTransfer(['Files'], [file('declined.txt'), file('accepted.txt')]);

		const outcomes = await runSequentialUploads(filesFromDataTransfer(dt), async (f) => {
			return f.name !== 'declined.txt';
		});

		expect(outcomes.map((o) => o.state)).toEqual(['skipped', 'done']);
		expect(outcomes[0].error).toBeUndefined();
	});
});
