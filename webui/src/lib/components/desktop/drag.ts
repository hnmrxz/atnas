/**
 * The desktop's drag payloads — one place for the three MIME types.
 *
 * HTML5 drag-and-drop is the only gesture that can move a tile between two
 * sibling containers without a pointer-tracking state machine, and it is the one
 * the dashboard already uses (`saveWidgetPlacement`). Its one trap is the payload:
 * `text/plain` is shared with every other drag in the page (a file dragged from
 * the OS, a text selection), so a drop handler that reads `text/plain` can be
 * fed a value the desktop never wrote. Each desktop drag therefore carries a
 * private type as well.
 *
 * Nothing here touches the DOM beyond the `DataTransfer` it is handed, which is
 * why the *encoding* is testable-ish and the *gesture* is not: whether a real
 * drag fires `dragstart`/`drop` at all is a browser question (the report says so).
 */

/** An app tile dragged out of the icon grid, carrying its page id. */
export const APP_DRAG_TYPE = 'application/x-atnas-app';

/** A shortcut tile being reordered or dropped into a folder. */
export const SHORTCUT_DRAG_TYPE = 'application/x-atnas-shortcut';

/** A folder tile being reordered. */
export const FOLDER_DRAG_TYPE = 'application/x-atnas-folder';

/** A dock favourite being dragged to a new position (payload: its page id). */
export const DOCK_DRAG_TYPE = 'application/x-atnas-dock';

/** Publish a payload for one of the desktop gestures. */
export function setDragPayload(event: DragEvent, type: string, value: string): void {
	if (!event.dataTransfer) return;
	event.dataTransfer.setData(type, value);
	// A fallback keeps the drag from being rejected by a browser that refuses an
	// unknown type; the handler still reads the private type first.
	event.dataTransfer.setData('text/plain', value);
	event.dataTransfer.effectAllowed = 'copyMove';
}

/** Read one of the desktop payloads, or null when this drag is not ours. */
export function readDragPayload(event: DragEvent, type: string): string | null {
	const raw = event.dataTransfer?.getData(type) ?? '';
	return raw.length > 0 ? raw : null;
}

/**
 * Mark a drop zone as accepting this drag.
 *
 * `preventDefault()` on `dragover` is what makes an element a valid drop target;
 * without it the browser refuses the drop and `ondrop` never fires. It is the one
 * line every HTML5 drop handler gets wrong.
 */
export function acceptDrop(event: DragEvent): void {
	event.preventDefault();
	if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
}
