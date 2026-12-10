import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { resetClient } from './client';
import { i18n } from './i18n/i18n.svelte';
import {
	dismiss,
	error,
	getToasts,
	info,
	isBusy,
	runToastAction,
	success,
	undoable,
	UNDO_TOAST_MS,
	withToast
} from './toast.svelte';

// Toast state is module-scoped, so each test must start from an empty queue.
function clearAllToasts() {
	for (const t of [...getToasts()]) dismiss(t.id);
}

beforeEach(() => {
	vi.useFakeTimers();
	// The toast layer reads its copy through i18n; pin the locale so these
	// assertions do not depend on a previous suite's choice.
	i18n.set('en');
	clearAllToasts();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('toast queue', () => {
	test('success / error / info push toasts of the right type', () => {
		success('saved');
		error('boom');
		info('heads up');
		const toasts = getToasts();
		expect(toasts).toHaveLength(3);
		expect(toasts[0]).toMatchObject({ type: 'success', message: 'saved' });
		expect(toasts[1]).toMatchObject({ type: 'error', message: 'boom' });
		expect(toasts[2]).toMatchObject({ type: 'info', message: 'heads up' });
	});

	test('info can carry a navigable follow-up link', () => {
		info('Removing sda from "pool".', { href: '/operations', label: 'View on Operations' });
		expect(getToasts()[0]).toMatchObject({
			type: 'info',
			message: 'Removing sda from "pool".',
			link: { href: '/operations', label: 'View on Operations' }
		});
	});

	test('a linked info toast stays long enough to reach the link', () => {
		info('Removing sda from "pool".', { href: '/operations', label: 'View on Operations' });
		vi.advanceTimersByTime(5000);
		expect(getToasts()).toHaveLength(1);
		vi.advanceTimersByTime(7000);
		expect(getToasts()).toHaveLength(0);
	});

	test('every toast gets a unique numeric id', () => {
		success('a');
		success('b');
		success('c');
		const ids = getToasts().map((t) => t.id);
		expect(new Set(ids).size).toBe(3);
	});

	test('dismiss removes only the matching toast', () => {
		success('keep');
		success('drop');
		const dropId = getToasts().find((t) => t.message === 'drop')!.id;
		dismiss(dropId);
		expect(getToasts().map((t) => t.message)).toEqual(['keep']);
	});

	test('success/info auto-dismiss after 5 seconds', () => {
		success('saved');
		expect(getToasts()).toHaveLength(1);
		vi.advanceTimersByTime(4999);
		expect(getToasts()).toHaveLength(1);
		vi.advanceTimersByTime(1);
		expect(getToasts()).toHaveLength(0);
	});

	test('error toasts stay longer (8 seconds) than success/info', () => {
		error('boom');
		vi.advanceTimersByTime(5000);
		expect(getToasts()).toHaveLength(1); // would have been gone if 5s
		vi.advanceTimersByTime(3000);
		expect(getToasts()).toHaveLength(0);
	});
});

describe('withToast', () => {
	test('returns the wrapped function\'s result', async () => {
		const result = await withToast(async () => 42);
		expect(result).toBe(42);
	});

	test('shows a success toast when successMsg is provided', async () => {
		await withToast(async () => 'ok', 'Saved!');
		expect(getToasts()).toMatchObject([{ type: 'success', message: 'Saved!' }]);
	});

	test('catches Error instances and surfaces .message in an error toast', async () => {
		const result = await withToast(async () => {
			throw new Error('disk full');
		});
		expect(result).toBeUndefined();
		expect(getToasts()).toMatchObject([{ type: 'error', message: 'disk full' }]);
	});

	test('catches JSON-RPC error envelopes ({ code, message }) and surfaces message', async () => {
		// rpc.ts's call() rejects with the raw server error object on JSON-RPC
		// failures — that's not an Error instance.
		const result = await withToast(async () => {
			throw { code: -32601, message: 'no such filesystem' };
		});
		expect(result).toBeUndefined();
		expect(getToasts()).toMatchObject([
			{ type: 'error', message: 'no such filesystem' }
		]);
	});

	test('reports a request with no reply as possibly still running, not failed', async () => {
		await withToast(() => Promise.reject({ code: -32000, message: 'Request timed out', outcomeUnknown: true }), 'done');
		expect(getToasts()).toEqual([
			expect.objectContaining({ type: 'info', message: expect.stringMatching(/^Request timed out\. The action may still be running/) })
		]);
	});

	test('falls back to String(e) for primitives and unrecognised shapes', async () => {
		const result = await withToast(async () => {
			throw 'plain string';
		});
		expect(result).toBeUndefined();
		expect(getToasts()).toMatchObject([{ type: 'error', message: 'plain string' }]);
	});

	test('isBusy is true while in flight and false again after', async () => {
		expect(isBusy()).toBe(false);
		let releaseInner!: () => void;
		const inner = new Promise<void>((res) => {
			releaseInner = res;
		});
		const op = withToast(async () => {
			await inner;
		});
		expect(isBusy()).toBe(true);
		releaseInner();
		await op;
		expect(isBusy()).toBe(false);
	});

	test('isBusy stays true while any concurrent op is in flight', async () => {
		let releaseA!: () => void;
		let releaseB!: () => void;
		const a = new Promise<void>((res) => {
			releaseA = res;
		});
		const b = new Promise<void>((res) => {
			releaseB = res;
		});
		const opA = withToast(async () => {
			await a;
		});
		const opB = withToast(async () => {
			await b;
		});
		expect(isBusy()).toBe(true);
		releaseA();
		await opA;
		expect(isBusy()).toBe(true); // b still running
		releaseB();
		await opB;
		expect(isBusy()).toBe(false);
	});

	test('does not surface completion from a previous session', async () => {
		let rejectInner!: (error: Error) => void;
		const inner = new Promise<void>((_, reject) => {
			rejectInner = reject;
		});
		const op = withToast(() => inner, 'Old session saved');

		resetClient();
		rejectInner(new Error('Old session disconnected'));
		await op;

		expect(getToasts()).toEqual([]);
	});

	test('reset clears busy state without an old operation decrementing the new session', async () => {
		let releaseInner!: () => void;
		const inner = new Promise<void>((resolve) => {
			releaseInner = resolve;
		});
		const op = withToast(() => inner);
		expect(isBusy()).toBe(true);

		resetClient();
		expect(isBusy()).toBe(false);
		releaseInner();
		await op;

		expect(isBusy()).toBe(false);
	});
});

describe('undo toasts', () => {
	test('an undoable toast carries an action button', () => {
		undoable('Renamed "a.txt" to "b.txt".', async () => ({ ok: true }));
		expect(getToasts()).toHaveLength(1);
		expect(getToasts()[0]).toMatchObject({ type: 'info', message: 'Renamed "a.txt" to "b.txt".' });
		expect(getToasts()[0].action).toBeDefined();
	});

	test('an undoable toast stays reachable longer than a plain info toast', () => {
		undoable('Moved "a.txt".', async () => ({ ok: true }));
		// A plain info toast is gone at 5s; the operator has to notice the button
		// and decide, so this one is still there well after that.
		vi.advanceTimersByTime(12_000);
		expect(getToasts()).toHaveLength(1);
		vi.advanceTimersByTime(UNDO_TOAST_MS - 12_000);
		expect(getToasts()).toHaveLength(0);
	});

	test('a successful undo dismisses the offer and confirms it', async () => {
		undoable('Moved "a.txt".', async () => ({ ok: true }));
		await runToastAction(getToasts()[0]);
		expect(getToasts()).toMatchObject([{ type: 'success', message: 'Undone.' }]);
	});

	test('a failed inverse is surfaced as an error, not swallowed', async () => {
		undoable('Renamed "a.txt" to "b.txt".', async () => ({
			ok: false,
			message: 'Destination already exists'
		}));
		await runToastAction(getToasts()[0]);
		expect(getToasts()).toMatchObject([
			{ type: 'error', message: 'Undo failed: Destination already exists' }
		]);
	});

	test('an inverse that rejects is surfaced too', async () => {
		undoable('Moved "a.txt".', async () => {
			throw new Error('Not found');
		});
		await runToastAction(getToasts()[0]);
		expect(getToasts()).toMatchObject([{ type: 'error', message: 'Undo failed: Not found' }]);
	});

	test('a lost reply is reported as unknown rather than failed', async () => {
		undoable('Moved "a.txt".', async () => ({
			ok: false,
			message: 'Request timed out',
			unknown: true
		}));
		await runToastAction(getToasts()[0]);
		expect(getToasts()).toMatchObject([
			{
				type: 'info',
				message: 'The undo may not have finished: Request timed out. Check the current state before retrying.'
			}
		]);
	});

	test('a partial batch undo says how many items were restored', async () => {
		undoable('Moved 3 items.', async () => ({
			ok: false,
			message: 'Destination already exists',
			done: 2,
			total: 3
		}));
		await runToastAction(getToasts()[0]);
		expect(getToasts()).toMatchObject([
			{
				type: 'error',
				message: 'Undo restored 2 of 3 items, then failed: Destination already exists'
			}
		]);
	});

	test('the action cannot be run twice', async () => {
		const run = vi.fn(async () => ({ ok: true as const }));
		undoable('Moved "a.txt".', run);
		const toast = getToasts()[0];
		await runToastAction(toast);
		await runToastAction(toast);
		expect(run).toHaveBeenCalledTimes(1);
	});

	test('withToast offers undo when a reversible action succeeds', async () => {
		const undo = vi.fn(async () => ({ ok: true as const }));
		await withToast(async () => 'ok', 'SMB enabled', undo);
		expect(getToasts()).toHaveLength(1);
		expect(getToasts()[0]).toMatchObject({ type: 'info', message: 'SMB enabled' });
		expect(getToasts()[0].action).toBeDefined();
	});

	test('withToast does not offer undo when the action failed', async () => {
		const undo = vi.fn(async () => ({ ok: true as const }));
		await withToast(
			async () => {
				throw new Error('denied');
			},
			'SMB enabled',
			undo
		);
		expect(getToasts()).toMatchObject([{ type: 'error', message: 'denied' }]);
		expect(undo).not.toHaveBeenCalled();
	});
});
