import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getClient, registerSessionReset, resetClient } from './client';
import { i18n } from './i18n/i18n.svelte';

beforeEach(() => resetClient());
afterEach(() => i18n.set('en'));

describe('client session lifecycle', () => {
	test('creates a fresh client after reset', () => {
		const first = getClient();
		expect(getClient()).toBe(first);

		resetClient();

		expect(getClient()).not.toBe(first);
	});

	test('runs registered session reset handlers', () => {
		const reset = vi.fn();
		const unregister = registerSessionReset(reset);

		resetClient();
		expect(reset).toHaveBeenCalledOnce();

		unregister();
		resetClient();
		expect(reset).toHaveBeenCalledOnce();
	});
});

// ── Engine error localization ───────────────────────────────────────
// The client is the one place an RPC error becomes user-visible text: pages and
// the toast store all read `error.message`. These tests prove the translation
// happens there and that nothing else changes.

let sockets: MockWebSocket[] = [];

class MockWebSocket {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;

	readyState = MockWebSocket.CONNECTING;
	sent: string[] = [];

	onopen: ((e: Event) => void) | null = null;
	onmessage: ((e: MessageEvent) => void) | null = null;
	onclose: ((e: CloseEvent) => void) | null = null;
	onerror: ((e: Event) => void) | null = null;

	constructor(public url: string) {
		sockets.push(this);
	}

	send(data: string) {
		this.sent.push(data);
	}

	close() {
		this.readyState = MockWebSocket.CLOSED;
	}

	open() {
		this.readyState = MockWebSocket.OPEN;
		this.onopen?.({} as Event);
	}

	receive(data: unknown) {
		this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
	}
}

/** Connect the shared client, then reject its next call with `message`. */
async function rejectNextCall(message: string): Promise<unknown> {
	const client = getClient();
	const pending = client.connect();
	const socket = sockets[sockets.length - 1];
	socket.open();
	socket.receive({ authenticated: true, username: 'admin', role: 'admin' });
	await pending;

	const call = client.call('fs.create', { name: 'tank' });
	const request = JSON.parse(socket.sent[0]) as { id: number };
	socket.receive({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message } });
	return call;
}

describe('client engine error localization', () => {
	beforeEach(() => {
		sockets = [];
		vi.stubGlobal('WebSocket', MockWebSocket);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	test('localizes a known engine message under zh-CN', async () => {
		i18n.set('zh-CN');
		await expect(rejectNextCall('Permission denied')).rejects.toMatchObject({
			code: -32603,
			message: '权限不足'
		});
	});

	test('keeps the English literal under en', async () => {
		i18n.set('en');
		await expect(rejectNextCall('Permission denied')).rejects.toMatchObject({
			code: -32603,
			message: 'Permission denied'
		});
	});

	test('passes an unmapped engine message through unchanged', async () => {
		i18n.set('zh-CN');
		// A dynamic message: the tail is the operator's own filesystem name, so
		// translating it would corrupt data.
		await expect(rejectNextCall('filesystem not found: tank')).rejects.toMatchObject({
			code: -32603,
			message: 'filesystem not found: tank'
		});
	});

	test('passes a message that merely contains a mapped literal through unchanged', async () => {
		i18n.set('zh-CN');
		await expect(rejectNextCall('fs.create failed: access denied')).rejects.toMatchObject({
			message: 'fs.create failed: access denied'
		});
	});
});
