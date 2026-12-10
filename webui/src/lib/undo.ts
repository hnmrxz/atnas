/**
 * Undo inventory: which WebUI actions can honestly offer "Undo", and what the
 * real inverse request is.
 *
 * Offering "Undo" for something that cannot be undone is worse than offering
 * nothing, so every state-changing action is classified here *before* a page is
 * allowed to show an undo toast. An action is reversible only when the inverse
 * is a request against the same API the forward action used, and when that
 * request cannot destroy state created since.
 *
 * That test is what admits the Files actions this table used to exclude:
 *
 *   - delete is reversible because the engine does not unlink — it *moves* the
 *     entry into the per-filesystem recycle bin and answers with the bin id
 *     (`file_trash::move_to_trash`). Restoring that id is the inverse, and the
 *     engine re-validates the original path, the parent and the name before it
 *     puts anything back.
 *   - rename and move are each other's inverse, and the rename endpoint refuses
 *     an existing destination, so the inverse cannot clobber a file created
 *     meanwhile.
 *   - a mode change is another mode change, replayed from the octal the dialog
 *     captured before saving.
 *   - a copy leaves *new* paths behind. The copy endpoint refuses an existing
 *     destination, so a successful copy overwrote nothing; its inverse moves
 *     those destinations to the recycle bin, which means even a copy the
 *     operator has already edited is recoverable from the bin rather than gone.
 *
 * What stays out, with the reason attached: permanent deletion, emptying the
 * bin, and overwriting a file in place. The table carries both the reversible
 * entries and a denylist of the destructive ones *with the reason*.
 * `buildInverse` refuses anything not marked reversible at the type level
 * (`UndoActionId` excludes it) and again at runtime, so a later author cannot
 * quietly attach undo to a permanent delete.
 */

import { errorMessage } from './toast.svelte';
import { isOutcomeUnknown } from './rpc';
import { i18n } from './i18n/i18n.svelte';
import { modeFromOctal, modeToRequest } from './file-permissions';

/**
 * A request that performs the inverse of an action. `rest` goes through the
 * files REST surface the forward action used; `rpc` goes through the engine's
 * JSON-RPC registry.
 *
 * `method` is not fixed to POST: undoing a copy is the ordinary delete request
 * (`DELETE /api/files?path=…`), which is also what moves the entry to the
 * recycle bin.
 */
export type UndoRequest =
	| { transport: 'rpc'; method: string; params: Record<string, unknown> }
	| { transport: 'rest'; method: 'POST' | 'DELETE'; url: string; body?: unknown };

/** Loose input shape so every entry can be looked up through the same table. */
type UndoInput = Readonly<Record<string, string>>;

/** Actions the UI is allowed to offer undo for. */
export type UndoActionId =
	| 'files.rename'
	| 'files.move'
	| 'files.delete'
	| 'files.bulkDelete'
	| 'files.copy'
	| 'files.permissions'
	| 'sharing.protocol.enable'
	| 'sharing.protocol.disable'
	| 'filesystems.mount'
	| 'filesystems.unmount';

/**
 * Destructive actions that must never grow an undo affordance. They are listed
 * so the reason is reviewable next to the code, and so a test can assert they
 * stay non-reversible.
 */
export type DestructiveActionId =
	| 'files.deletePermanent'
	| 'files.trashEmpty'
	| 'files.overwrite'
	| 'subvolume.delete'
	| 'fs.destroy'
	| 'device.wipe'
	| 'snapshot.delete'
	| 'apps.remove'
	| 'apps.compose.remove'
	| 'system.generations.delete'
	| 'system.diagnostics.clear';

export type UndoClassifiedActionId = UndoActionId | DestructiveActionId;

export interface UndoEntry {
	/** True only when a real, safe inverse request exists and is offered. */
	reversible: boolean;
	/** Why this action is or is not reversible. Developer-facing, not UI copy. */
	why: string;
	/** Present only on reversible entries; builds the real inverse request. */
	inverse?: (input: UndoInput) => UndoRequest | undefined;
}

/**
 * The inventory. Adding a reversible action here is the only way to make
 * `buildInverse` return a request for it; adding an irreversible one to the
 * list documents why the answer is "no".
 */
export const UNDO_ACTIONS: Record<UndoClassifiedActionId, UndoEntry> = {
	// ── reversible ──
	'files.rename': {
		reversible: true,
		why: 'A rename is another rename. The old leaf name is captured before the call, and the server refuses a destination that already exists, so the inverse cannot clobber a file created meanwhile.',
		inverse: (input) => ({
			transport: 'rest',
			method: 'POST',
			url: '/api/files/rename',
			body: { from: input.to, to: input.from }
		})
	},
	'files.move': {
		reversible: true,
		why: 'A move is a rename into another directory; the inverse renames each item back to its captured source path. Same destination-collision guarantee as a rename.',
		inverse: (input) => ({
			transport: 'rest',
			method: 'POST',
			url: '/api/files/rename',
			body: { from: input.to, to: input.from }
		})
	},
	'files.delete': {
		reversible: true,
		why: 'Delete moves the entry into the recycle bin and answers with its bin id (the API never unlinks). Restoring that id is the inverse; the engine re-checks the original path against the /fs boundary, the session scope and the name, and refuses rather than overwriting if something now occupies it. Undo stops working if the bin is emptied in the meantime, which the engine reports as a plain failure.',
		inverse: (input) => ({
			transport: 'rest',
			method: 'POST',
			url: '/api/files/trash/restore',
			body: { id: input.id }
		})
	},
	'files.bulkDelete': {
		reversible: true,
		why: 'The same delete issued once per selected path, and every successful call answers with its own bin id, so the inverse is one restore per id. A failure part-way says how many were restored instead of presenting a partial undo as complete.',
		inverse: (input) => ({
			transport: 'rest',
			method: 'POST',
			url: '/api/files/trash/restore',
			body: { id: input.id }
		})
	},
	'files.copy': {
		reversible: true,
		why: 'A copy creates new paths and refuses an existing destination, so a successful copy overwrote nothing. The inverse moves exactly those destinations to the recycle bin (the ordinary delete request): it removes only what this copy created, and a copy the operator has edited since is still recoverable from the bin. The page offers it only for a copy job that finished cleanly — one item error is enough to make "which destinations exist" unknown, and a refused item\'s destination may be a pre-existing file.',
		inverse: (input) => ({
			transport: 'rest',
			method: 'DELETE',
			url: `/api/files?path=${encodeURIComponent(input.to)}`
		})
	},
	'files.permissions': {
		reversible: true,
		why: 'A mode change is another mode change: the dialog captures the octal mode before saving and the inverse replays it through the same chmod endpoint, with the same recursive scope. A change made after the one being undone would be overwritten, so the page re-reads the current mode first and refuses when it no longer matches what it set (see `undoModeStale`).',
		inverse: (input) => {
			const previous = modeFromOctal(input.mode);
			if (!previous) return undefined;
			return {
				transport: 'rest',
				method: 'POST',
				url: '/api/files/chmod',
				body: {
					path: input.path,
					mode: modeToRequest(previous),
					recursive: input.recursive === 'true',
					// A special bit has to be requested explicitly; the mode the
					// dialog captured may carry one, and the inverse is meant to
					// put back exactly that mode.
					allow_special: previous.setuid || previous.setgid
				}
			};
		}
	},
	'sharing.protocol.enable': {
		reversible: true,
		why: 'Enabling a protocol starts a service; disabling it again stops the service and leaves every share definition and its data untouched.',
		inverse: (input) => ({
			transport: 'rpc',
			method: 'service.protocol.disable',
			params: { name: input.name }
		})
	},
	'sharing.protocol.disable': {
		reversible: true,
		why: 'Disabling a protocol only stops the service; the share definitions persist, so enabling it again restores exactly what was there.',
		inverse: (input) => ({
			transport: 'rpc',
			method: 'service.protocol.enable',
			params: { name: input.name }
		})
	},
	'filesystems.mount': {
		reversible: true,
		why: 'Undoing a fresh mount is an unmount — the state the filesystem was in before. Draining the mount does not modify data, and no filesystem config is removed.',
		inverse: (input) => ({
			transport: 'rpc',
			method: 'fs.unmount',
			params: { name: input.name }
		})
	},
	'filesystems.unmount': {
		reversible: true,
		why: 'Undoing an unmount is a mount through the same call the page\'s mount button uses, with the filesystem options still in engine config. The undo fails and says so if the devices are no longer available.',
		inverse: (input) => ({
			transport: 'rpc',
			method: 'fs.mount',
			params: { name: input.name }
		})
	},

	// ── destructive, never reversible ──
	'files.deletePermanent': {
		reversible: false,
		why: 'Deleting an entry that is already in the recycle bin (or emptying it) unlinks the only copy that existed. No later request can put those bytes back, which is exactly what delete-to-bin exists to prevent.'
	},
	'files.trashEmpty': {
		reversible: false,
		why: 'Emptying the bin removes every entry it holds, one unlink per entry. The bin was the recovery channel, so there is nothing left to restore from.'
	},
	'files.overwrite': {
		reversible: false,
		why: 'Uploading over an existing name truncates the old file. The previous bytes are not kept, so there is nothing to put back.'
	},
	'subvolume.delete': {
		reversible: false,
		why: 'Deletes the subvolume and all of its snapshots. The UI has no copy to restore, and recreating an empty subvolume would not be the same data.'
	},
	'fs.destroy': {
		reversible: false,
		why: 'Unmounts the filesystem and wipes its signatures from the member devices. Re-creating a filesystem produces an empty one; the contents are gone.'
	},
	'device.wipe': {
		reversible: false,
		why: 'Clears device signatures / prepares the disk. Whatever was on the device is not preserved for an undo.'
	},
	'snapshot.delete': {
		reversible: false,
		why: 'The saved point-in-time copy is removed. No later call can recreate that exact snapshot.'
	},
	'apps.remove': {
		reversible: false,
		why: 'Removes the container and deletes its volume directories. The app can be reinstalled, but its data directories are gone.'
	},
	'apps.compose.remove': {
		reversible: false,
		why: 'Runs `docker compose down -v`, which deletes named volumes, then removes the project directory. The stack config and the data both go.'
	},
	'system.generations.delete': {
		reversible: false,
		why: 'Removes a NixOS generation from the boot menu. That generation\'s system closure is what makes rollback possible, so it cannot be recreated by the UI.'
	},
	'system.diagnostics.clear': {
		reversible: false,
		why: 'Clears the captured local performance history. The samples were the only copy.'
	}
};

/**
 * Build the real inverse request for a completed action, or `undefined` when the
 * action is not classified reversible.
 *
 * `UndoActionId` lists what a page may ask about, but the `reversible` and
 * `inverse` checks here are the runtime guard: an id that is only classified as
 * destructive — or a plain string from elsewhere — still cannot produce a
 * request.
 */
export function buildInverse(
	action: UndoClassifiedActionId,
	input: UndoInput
): UndoRequest | undefined {
	const entry = UNDO_ACTIONS[action];
	if (!entry || entry.reversible !== true || !entry.inverse) return undefined;
	return entry.inverse(input);
}

/** Performs one inverse request; provided by the page that owns the transport. */
export type UndoDispatcher = (request: UndoRequest) => Promise<unknown>;

export type UndoOutcome =
	| { ok: true }
	| {
			ok: false;
			message: string;
			/** Set when the transport lost the reply: the inverse may or may not have run. */
			unknown?: boolean;
			done?: number;
			total?: number;
	  };

/**
 * Run the inverse request(s) and report what happened.
 *
 * A failure is returned, not thrown or swallowed: the toast layer turns it into
 * an error toast, so the operator learns the undo did not happen instead of
 * seeing the toast close as if it had.
 */
export async function runUndo(
	requests: UndoRequest | UndoRequest[],
	dispatch: UndoDispatcher
): Promise<UndoOutcome> {
	const list = Array.isArray(requests) ? requests : [requests];
	for (let i = 0; i < list.length; i++) {
		try {
			await dispatch(list[i]);
		} catch (error) {
			const message = errorMessage(error);
			// A request that timed out may still have executed; reporting it as a
			// plain failure would claim something we do not know.
			const unknown = isOutcomeUnknown(error);
			// For a batch, say how many were actually restored; a silent partial
			// undo is exactly the kind of dishonest feedback this module exists to
			// prevent.
			return list.length === 1
				? { ok: false, message, unknown }
				: { ok: false, message, unknown, done: i, total: list.length };
		}
	}
	return { ok: true };
}

/** Engine JSON-RPC call, injected so this module stays transport-agnostic. */
export type RpcCall = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/**
 * Build the dispatcher pages pass to `runUndo`: RPC requests go through the
 * engine client, REST requests through `fetch`. A non-2xx response is turned
 * into a thrown error carrying the engine's own message, so `runUndo` can
 * report it verbatim.
 */
export function undoDispatcher(call: RpcCall): UndoDispatcher {
	return async (request) => {
		if (request.transport === 'rpc') return call(request.method, request.params);

		const init: RequestInit = { method: request.method };
		// Only a POST carries a body; the inverse of a copy is a plain DELETE.
		if (request.method === 'POST') {
			init.headers = { 'Content-Type': 'application/json' };
			init.body = JSON.stringify(request.body ?? null);
		}
		const response = await fetch(request.url, init);
		if (!response.ok) {
			const data = (await response.json().catch(() => ({}))) as { error?: string };
			throw new Error(data.error || response.statusText || `HTTP ${response.status}`);
		}
		return response;
	};
}

// ── the undo window ────────────────────────────────────────────────────
//
// An undo is an offer, not a right: the world may have moved on. Two bounds,
// both enforced before the inverse request is sent:
//
//   1. a deadline (`UNDO_WINDOW_MS`), so a toast left on screen while the
//      operator did something else cannot be pressed into reverting a much
//      later state;
//   2. for a mode change, a freshness check against the mode on disk
//      (`undoModeStale`), because "restore the old mode" is only correct if the
//      mode we set is still the current one.
//
// Both produce an ordinary failed outcome with a message. Nothing is forced
// through, and nothing is silently skipped.

/**
 * How long an undo offer stays valid. The toast lives exactly this long: an
 * offer you cannot reach is not an offer, so `UNDO_TOAST_MS` in the toast layer
 * is pinned to this number by a test rather than by a second hard-coded 30 000.
 */
export const UNDO_WINDOW_MS = 30_000;

export interface UndoDeadline {
	/** Epoch milliseconds after which the offer is void. */
	expiresAt: number;
}

/** Start the window for an action that has just completed. */
export function undoDeadline(now: number = Date.now()): UndoDeadline {
	return { expiresAt: now + UNDO_WINDOW_MS };
}

/** True once the offer is no longer honest to execute. */
export function undoHasExpired(deadline: UndoDeadline, now: number = Date.now()): boolean {
	return now > deadline.expiresAt;
}

/**
 * Wrap an inverse in its deadline: inside the window it runs, after it the call
 * is refused with `undo.expired` and the engine is never contacted.
 *
 * `now` is injectable so expiry is testable without fake timers on module
 * state.
 */
export function boundedUndo(
	deadline: UndoDeadline,
	run: () => Promise<UndoOutcome>,
	now: () => number = Date.now
): () => Promise<UndoOutcome> {
	return async () => {
		if (undoHasExpired(deadline, now())) {
			return { ok: false, message: i18n.t('undo.expired') };
		}
		return run();
	};
}

/**
 * The freshness of a mode-change undo, checked against the mode on disk now.
 *
 * `current` means the mode we set is still in place and replaying the previous
 * one is a true inverse. `changed` means somebody changed it again — restoring
 * the older mode would silently revert *their* work, which is exactly the "does
 * the wrong thing" failure an undo must not have. `unreadable` means the page
 * could not tell (the stat failed, the file went away): guessing is not better
 * than refusing.
 */
export type ModeUndoCheck = 'current' | 'changed' | 'unreadable';

/**
 * Compare the mode on disk with the one the page set.
 *
 * Both arguments are octal mode strings (`"0755"`). Unparseable input is
 * `unreadable` rather than a mismatch: the caller has to say so, not pretend the
 * mode moved.
 */
export function modeUndoCheck(current: string, applied: string): ModeUndoCheck {
	const now = octalValue(current);
	const was = octalValue(applied);
	if (now === null || was === null) return 'unreadable';
	return now === was ? 'current' : 'changed';
}

/** Convenience predicate: anything but `current` blocks the undo. */
export function undoModeStale(current: string, applied: string): boolean {
	return modeUndoCheck(current, applied) !== 'current';
}

/** Parse an octal mode string; `null` when it is not one. */
function octalValue(text: string): number | null {
	const trimmed = text.trim();
	if (!/^[0-7]{1,6}$/.test(trimmed)) return null;
	return parseInt(trimmed, 8);
}
