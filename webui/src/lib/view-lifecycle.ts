/**
 * The lifecycle rule shared by every windowed view (DESKTOP.md R2 C8).
 *
 * A view runs in two places: as a route (always active) and inside a desktop
 * window (active only while it is the topmost, non-minimized surface). High
 * frequency work — polling, live refreshes — is only allowed while BOTH halves
 * of the C8 condition hold:
 *
 *   - `active`: the host says this surface is the one the operator is looking at;
 *   - `!document.hidden`: the browser tab itself is visible.
 *
 * A minimized window is UNMOUNTED by the shell (C8), so its timers die with the
 * component; pulling the tab into the background is the case this predicate
 * covers, and the view stops scheduling until `visibilitychange` says otherwise.
 *
 * Why a shared module rather than one copy per view: the condition has to be
 * identical everywhere, and "did this view forget the `document.hidden` half?"
 * is exactly the kind of drift a per-view copy invites. It is pure and DOM-free
 * so it is unit-testable in Node, where no `document` exists.
 */
export function viewPollingAllowed(active: boolean, documentHidden: boolean): boolean {
	return active && !documentHidden;
}

/**
 * Should a view START its polling chain now?
 *
 * The second half is "is there anything to poll": an empty or terminal queue
 * does not need the engine's CPU. Kept beside the C8 predicate so a caller
 * cannot apply one and forget the other.
 */
export function shouldSchedulePolling(
	active: boolean,
	documentHidden: boolean,
	hasPendingWork: boolean
): boolean {
	return hasPendingWork && viewPollingAllowed(active, documentHidden);
}
