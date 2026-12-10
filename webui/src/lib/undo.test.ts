import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	UNDO_ACTIONS,
	buildInverse,
	runUndo,
	undoDispatcher,
	type DestructiveActionId,
	type UndoActionId,
	type UndoRequest
} from './undo';

/**
 * The actions whose data cannot be put back. This list is duplicated from
 * `DestructiveActionId` on purpose: if someone removes an entry from the union
 * or flips it to reversible, this test still names it and fails.
 */
const DESTRUCTIVE: DestructiveActionId[] = [
	'files.delete',
	'files.bulkDelete',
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

const anyInput = { from: 'a/b', to: 'a/c', name: 'smb' };

/** The actions a page may offer undo for. Kept here so the table cannot shrink silently. */
const REVERSIBLE: UndoActionId[] = [
	'files.rename',
	'files.move',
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
});
