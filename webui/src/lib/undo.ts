/**
 * Undo inventory: which WebUI actions can honestly offer "Undo", and what the
 * real inverse request is.
 *
 * Offering "Undo" for something that cannot be undone is worse than offering
 * nothing, so every state-changing action is classified here *before* a page is
 * allowed to show an undo toast. An action is reversible only when the inverse
 * is a request against the same API the forward action used, and when that
 * request cannot destroy state created since. That rules out every delete: the
 * files API unlinks (there is no trash), subvolume deletion also drops its
 * snapshots, and an overwrite truncates the previous bytes.
 *
 * The table carries both the reversible entries and a denylist of the
 * destructive ones *with the reason*. `buildInverse` refuses anything not
 * marked reversible at the type level (`UndoActionId` excludes it) and again at
 * runtime, so a later author cannot quietly attach undo to a delete.
 */

import { errorMessage } from './toast.svelte';
import { isOutcomeUnknown } from './rpc';

/**
 * A request that performs the inverse of an action. `rest` goes through the
 * files REST surface the forward action used; `rpc` goes through the engine's
 * JSON-RPC registry.
 */
export type UndoRequest =
	| { transport: 'rpc'; method: string; params: Record<string, unknown> }
	| { transport: 'rest'; method: 'POST'; url: string; body: unknown };

/** Loose input shape so every entry can be looked up through the same table. */
type UndoInput = Readonly<Record<string, string>>;

/** Actions the UI is allowed to offer undo for. */
export type UndoActionId =
	| 'files.rename'
	| 'files.move'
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
	| 'files.delete'
	| 'files.bulkDelete'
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
	inverse?: (input: UndoInput) => UndoRequest;
}

/**
 * The inventory. Adding a reversible action here is the only way to make
 * `buildInverse` return a request for it; adding an irreversible one to the
 * list documents why the answer is "no".
 */
export const UNDO_ACTIONS: Record<UndoClassifiedActionId, UndoEntry> = {
	// ── reversible ──
	// `files.rename` and `files.move` are classified here but not yet wired: the
	// files page is being edited by another workstream, so wiring it waits rather
	// than racing the same file. The inverse request is already tested.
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
	'files.delete': {
		reversible: false,
		why: 'The files API unlinks the path (remove_file / remove_dir_all). There is no trash, so the bytes are gone; recreating a path is not the same data.'
	},
	'files.bulkDelete': {
		reversible: false,
		why: 'Same as files.delete, issued once per selected path. Nothing is retained to restore from.'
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

		const response = await fetch(request.url, {
			method: request.method,
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(request.body ?? null)
		});
		if (!response.ok) {
			const data = (await response.json().catch(() => ({}))) as { error?: string };
			throw new Error(data.error || response.statusText || `HTTP ${response.status}`);
		}
		return response;
	};
}
