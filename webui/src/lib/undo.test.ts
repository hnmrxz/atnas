import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	UNDO_ACTIONS,
	UNDO_WINDOW_MS,
	boundedUndo,
	buildInverse,
	modeUndoCheck,
	runUndo,
	undoDeadline,
	undoDispatcher,
	undoHasExpired,
	undoModeStale,
	type DestructiveActionId,
	type UndoActionId,
	type UndoRequest
} from './undo';
import { UNDO_TOAST_MS } from './toast.svelte';
import { i18n } from './i18n/i18n.svelte';

/**
 * The actions whose data cannot be put back. This list is duplicated from
 * `DestructiveActionId` on purpose: if someone removes an entry from the union
 * or flips it to reversible, this test still names it and fails.
 */
const DESTRUCTIVE: DestructiveActionId[] = [
	'files.deletePermanent',
	'files.trashEmpty',
	'files.overwrite',
	'subvolume.delete',
	'fs.destroy',
	'device.wipe',
	'snapshot.delete',
	'apps.remove',
	'apps.compose.remove',
	'system.generations.delete',
	'system.diagnostics.clear'
];

const RENAME_BACK: UndoRequest = {
	transport: 'rest',
	method: 'POST',
	url: '/api/files/rename',
	body: { from: 'docs/final.txt', to: 'docs/report.txt' }
};

/**
 * Every field any inverse reads, so the "every reversible entry has an inverse"
 * assertions exercise the real builders rather than an empty input.
 */
const anyInput = {
	from: 'a/b',
	to: 'a/c',
	name: 'smb',
	id: 'bin-0001',
	path: 'a/b',
	mode: '0644',
	recursive: 'false'
};

/**
 * The actions a page may offer undo for, and the reason each one is now in this
 * list rather than the destructive one:
 *
 *   - `files.delete` / `files.bulkDelete`: the engine moves the entry into the
 *     recycle bin and answers with its id, so a restore by id is a real inverse.
 *     This is the classification that was wrong before the Files page could show
 *     undo at all — the table said "there is no trash", and the trash ships.
 *   - `files.copy`: the copy refuses an existing destination, so its inverse
 *     (delete the created paths, which themselves go to the bin) removes only
 *     what the copy made.
 *   - `files.permissions`: a mode change replayed from the captured octal.
 */
const REVERSIBLE: UndoActionId[] = [
	'files.rename',
	'files.move',
	'files.delete',
	'files.bulkDelete',
	'files.copy',
	'files.permissions',
	'sharing.protocol.enable',
	'sharing.protocol.disable',
	'filesystems.mount',
	'filesystems.unmount'
];

describe('reversibility inventory', () => {
	it('classifies every data-destroying action as NOT reversible', () => {
		for (const id of DESTRUCTIVE) {
			const entry = UNDO_ACTIONS[id];
			expect(entry, `${id} is missing from the inventory`).toBeDefined();
			expect(entry.reversible, `${id} must never offer undo`).toBe(false);
			expect(entry.why.trim(), `${id} needs a documented reason`).not.toBe('');
		}
	});

	it('marks every offerable action reversible and gives it an inverse', () => {
		for (const id of REVERSIBLE) {
			const entry = UNDO_ACTIONS[id];
			expect(entry, `${id} is missing from the inventory`).toBeDefined();
			expect(entry.reversible, `${id} must be reversible`).toBe(true);
			expect(buildInverse(id, anyInput), `${id} produced no inverse request`).toBeDefined();
		}
	});

	it('builds no inverse request for a destructive action', () => {
		for (const id of DESTRUCTIVE) {
			// The union type already excludes these, so the runtime guard is what a
			// later caller with a plain string would hit.
			expect(buildInverse(id, anyInput), `${id} produced an inverse request`).toBeUndefined();
		}
	});

	it('gives every reversible entry an inverse, and no other entry one', () => {
		for (const [id, entry] of Object.entries(UNDO_ACTIONS)) {
			if (entry.reversible) expect(entry.inverse, `${id} is reversible but has no inverse`).toBeTypeOf('function');
			else expect(entry.inverse, `${id} is not reversible but has an inverse`).toBeUndefined();
		}
	});
});

describe('buildInverse', () => {
	it('turns a file rename into a rename back', () => {
		expect(buildInverse('files.rename', { from: 'docs/report.txt', to: 'docs/final.txt' })).toEqual(
			RENAME_BACK
		);
	});

	it('turns a move into a move back', () => {
		expect(buildInverse('files.move', { from: 'docs/report.txt', to: 'archive/final.txt' })).toEqual({
			transport: 'rest',
			method: 'POST',
			url: '/api/files/rename',
			body: { from: 'archive/final.txt', to: 'docs/report.txt' }
		});
	});

	it('turns a protocol toggle into the opposite call', () => {
		expect(buildInverse('sharing.protocol.enable', { name: 'smb' })).toEqual({
			transport: 'rpc',
			method: 'service.protocol.disable',
			params: { name: 'smb' }
		});
		expect(buildInverse('sharing.protocol.disable', { name: 'nfs' })).toEqual({
			transport: 'rpc',
			method: 'service.protocol.enable',
			params: { name: 'nfs' }
		});
	});

	it('turns a mount into an unmount and an unmount into a mount', () => {
		expect(buildInverse('filesystems.mount', { name: 'tank' })).toEqual({
			transport: 'rpc',
			method: 'fs.unmount',
			params: { name: 'tank' }
		});
		expect(buildInverse('filesystems.unmount', { name: 'tank' })).toEqual({
			transport: 'rpc',
			method: 'fs.mount',
			params: { name: 'tank' }
		});
	});
});

describe('buildInverse: the Files actions', () => {
	it('turns a delete into the recycle-bin restore of the id it answered with', () => {
		// The engine's DELETE answers `{ ok, trashed, id, restore_path }`; the id
		// is the whole undo. Recreating the path would not restore the entry.
		expect(buildInverse('files.delete', { id: 'bin-0007' })).toEqual({
			transport: 'rest',
			method: 'POST',
			url: '/api/files/trash/restore',
			body: { id: 'bin-0007' }
		});
	});

	it('turns each bulk delete into a restore, so a batch is an array of them', () => {
		const requests = ['bin-1', 'bin-2']
			.map((id) => buildInverse('files.bulkDelete', { id }))
			.filter((request): request is UndoRequest => request !== undefined);
		expect(requests).toHaveLength(2);
		expect(requests.map((request) => (request as { body: { id: string } }).body.id)).toEqual([
			'bin-1',
			'bin-2'
		]);
	});

	it('turns a copy into a delete of the destination it created', () => {
		// A delete, not a truncation: the destination goes to the recycle bin, so
		// even a copy that has already been edited is recoverable.
		expect(buildInverse('files.copy', { to: 'tank/photos/holiday.jpg' })).toEqual({
			transport: 'rest',
			method: 'DELETE',
			url: '/api/files?path=tank%2Fphotos%2Fholiday.jpg'
		});
	});

	it('turns a mode change into the previous mode, through the same endpoint', () => {
		expect(
			buildInverse('files.permissions', { path: 'tank/docs/a.txt', mode: '0640', recursive: 'false' })
		).toEqual({
			transport: 'rest',
			method: 'POST',
			url: '/api/files/chmod',
			body: {
				path: 'tank/docs/a.txt',
				// The structured mode the chmod endpoint takes, not an octal string.
				mode: {
					owner: { read: true, write: true, execute: false },
					group: { read: true, write: false, execute: false },
					other: { read: false, write: false, execute: false },
					setuid: false,
					setgid: false,
					sticky: false
				},
				recursive: false,
				allow_special: false
			}
		});
	});

	it('carries the recursive scope and the special bits of the mode it restores', () => {
		const request = buildInverse('files.permissions', {
			path: 'tank/docs',
			mode: '4755',
			recursive: 'true'
		}) as { body: { recursive: boolean; allow_special: boolean; mode: { setuid: boolean } } };
		expect(request.body.recursive).toBe(true);
		// setuid has to be requested explicitly or the engine refuses to set it.
		expect(request.body.mode.setuid).toBe(true);
		expect(request.body.allow_special).toBe(true);
	});

	it('refuses to build a mode inverse from something that is not an octal mode', () => {
		expect(buildInverse('files.permissions', { path: 'a', mode: 'rw-r--r--' })).toBeUndefined();
	});
});

describe('runUndo', () => {
	it('performs the inverse request through the dispatcher', async () => {
		const dispatch = vi.fn(async () => undefined);
		await expect(runUndo(RENAME_BACK, dispatch)).resolves.toEqual({ ok: true });
		expect(dispatch).toHaveBeenCalledWith(RENAME_BACK);
	});

	it('reports a failed inverse instead of swallowing it', async () => {
		const outcome = await runUndo(RENAME_BACK, async () => {
			throw new Error('Destination already exists');
		});
		expect(outcome).toEqual({
			ok: false,
			message: 'Destination already exists',
			unknown: false
		});
	});

	it('does not claim failure when the reply was lost', async () => {
		// A timed-out request may still have run; the outcome must say so rather
		// than assert that the undo failed.
		const outcome = await runUndo(RENAME_BACK, async () => {
			throw { code: -32000, message: 'Request timed out', outcomeUnknown: true };
		});
		expect(outcome).toMatchObject({ ok: false, unknown: true, message: 'Request timed out' });
	});

	it('says how many batch items were restored before a failure', async () => {
		const requests: UndoRequest[] = [
			{ transport: 'rest', method: 'POST', url: '/api/files/rename', body: { from: 'b', to: 'a' } },
			{ transport: 'rest', method: 'POST', url: '/api/files/rename', body: { from: 'd', to: 'c' } }
		];
		let calls = 0;
		const outcome = await runUndo(requests, async () => {
			calls++;
			if (calls === 2) throw new Error('Destination already exists');
		});
		expect(outcome).toMatchObject({
			ok: false,
			done: 1,
			total: 2,
			message: 'Destination already exists'
		});
	});
});

describe('undoDispatcher', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('delegates RPC requests to the engine call', async () => {
		const call = vi.fn(async () => 'rpc-result');
		const dispatch = undoDispatcher(call);
		await expect(
			dispatch({ transport: 'rpc', method: 'fs.mount', params: { name: 'tank' } })
		).resolves.toBe('rpc-result');
		expect(call).toHaveBeenCalledWith('fs.mount', { name: 'tank' });
	});

	it('posts the inverse REST request', async () => {
		const fetchMock = vi.fn(async () => ({
			ok: true,
			status: 200,
			statusText: 'OK',
			json: async () => ({})
		}) as unknown as Response);
		vi.stubGlobal('fetch', fetchMock);

		const dispatch = undoDispatcher(async () => undefined);
		await dispatch({
			transport: 'rest',
			method: 'POST',
			url: '/api/files/rename',
			body: { from: 'docs/final.txt', to: 'docs/report.txt' }
		});

		expect(fetchMock).toHaveBeenCalledWith(
			'/api/files/rename',
			expect.objectContaining({
				method: 'POST',
				body: JSON.stringify({ from: 'docs/final.txt', to: 'docs/report.txt' })
			})
		);
	});

	it('turns a refused inverse into a thrown engine message', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => ({
			ok: false,
			status: 409,
			statusText: 'Conflict',
			json: async () => ({ error: 'Destination already exists' })
		}) as unknown as Response));

		const dispatch = undoDispatcher(async () => undefined);
		await expect(
			dispatch({ transport: 'rest', method: 'POST', url: '/api/files/rename', body: {} })
		).rejects.toThrow('Destination already exists');
	});

	it('surfaces a refused inverse end to end through runUndo', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => ({
			ok: false,
			status: 409,
			statusText: 'Conflict',
			json: async () => ({ error: 'Destination already exists' })
		}) as unknown as Response));

		const inverse = buildInverse('files.rename', { from: 'docs/report.txt', to: 'docs/final.txt' });
		if (!inverse) throw new Error('expected the rename to be classified reversible');

		const outcome = await runUndo(inverse, undoDispatcher(async () => undefined));
		expect(outcome).toEqual({
			ok: false,
			message: 'Destination already exists',
			unknown: false
		});
	});

	it('sends no body and no JSON content type when the inverse is a DELETE', async () => {
		const fetchMock = vi.fn(
			async (_url: string, _init?: RequestInit) =>
				({
					ok: true,
					status: 200,
					statusText: 'OK',
					json: async () => ({})
				}) as unknown as Response
		);
		vi.stubGlobal('fetch', fetchMock);

		const inverse = buildInverse('files.copy', { to: 'tank/a.txt' });
		if (!inverse) throw new Error('expected the copy to be classified reversible');
		await undoDispatcher(async () => undefined)(inverse);

		expect(fetchMock).toHaveBeenCalledWith(
			'/api/files?path=tank%2Fa.txt',
			expect.objectContaining({ method: 'DELETE' })
		);
		const init = fetchMock.mock.calls[0][1] as RequestInit;
		expect(init.body).toBeUndefined();
		expect(init.headers).toBeUndefined();
	});
});

// ── the undo window ─────────────────────────────────────────────────────
//
// An offer is bounded twice: by a deadline, and — for a mode change — by
// re-reading the mode on disk. Both are pure functions of numbers and strings,
// so the refusal paths are tested for real rather than asserted in a comment.

describe('undo deadline', () => {
	const start = 1_000_000;

	it('lasts exactly one window from the moment the action finished', () => {
		const deadline = undoDeadline(start);
		expect(deadline.expiresAt).toBe(start + UNDO_WINDOW_MS);
		expect(undoHasExpired(deadline, start)).toBe(false);
		expect(undoHasExpired(deadline, start + UNDO_WINDOW_MS)).toBe(false);
		expect(undoHasExpired(deadline, start + UNDO_WINDOW_MS + 1)).toBe(true);
	});

	it('is still reachable as long as its toast is on screen', () => {
		// The toast is the only way to press the offer, so a toast that outlived
		// the window would advertise an undo that refuses to run, and one that
		// died early would hide an offer that is still valid. Two constants in two
		// modules (the import graph has to stay acyclic) — this is the pin.
		expect(UNDO_TOAST_MS).toBe(UNDO_WINDOW_MS);
	});

	it('runs the inverse inside the window', async () => {
		const run = vi.fn(async () => ({ ok: true as const }));
		const guarded = boundedUndo(undoDeadline(start), run, () => start + 1);
		await expect(guarded()).resolves.toEqual({ ok: true });
		expect(run).toHaveBeenCalledTimes(1);
	});

	it('refuses after the window and never contacts the engine', async () => {
		i18n.set('en');
		const run = vi.fn(async () => ({ ok: true as const }));
		const guarded = boundedUndo(undoDeadline(start), run, () => start + UNDO_WINDOW_MS + 1);
		const outcome = await guarded();
		expect(outcome).toEqual({ ok: false, message: i18n.t('undo.expired') });
		expect(run, 'an expired undo ran anyway').not.toHaveBeenCalled();
	});
});

describe('mode-change freshness', () => {
	it('accepts the undo while the mode on disk is still the one applied', () => {
		expect(modeUndoCheck('0640', '0640')).toBe('current');
		// Octal with and without the leading zero is the same mode.
		expect(modeUndoCheck('640', '0640')).toBe('current');
		expect(undoModeStale('640', '0640')).toBe(false);
	});

	it('refuses when somebody changed the mode again', () => {
		expect(modeUndoCheck('0777', '0640')).toBe('changed');
		expect(undoModeStale('0777', '0640')).toBe(true);
	});

	it('refuses when the current mode cannot be read', () => {
		// An empty string is what a failed stat leaves behind; guessing here would
		// replay an older mode over whatever is really there.
		expect(modeUndoCheck('', '0640')).toBe('unreadable');
		expect(modeUndoCheck('not-a-mode', '0640')).toBe('unreadable');
		expect(undoModeStale('', '0640')).toBe(true);
	});
});
