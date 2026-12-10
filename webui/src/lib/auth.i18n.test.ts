// Localization of the login surface — the most visible REST error path.
//
// `auth.ts` reads `data.error` from `/api/login` and the two WebAuthn endpoints.
// Those bodies carry the axum handlers' own literals ("invalid credentials",
// "username mismatch"), which are keyed in `i18n/restMessages.ts`. These tests
// prove the conversion happens at the fetch site and that nothing else about the
// error classification moved.

import { afterEach, describe, expect, test, vi } from 'vitest';
import { EngineUnavailableError, login, loginWebauthn } from './auth';
import { i18n } from './i18n/i18n.svelte';

function jsonResponse(body: unknown, status: number): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

afterEach(() => {
	vi.unstubAllGlobals();
	i18n.set('en');
});

describe('login error localization', () => {
	test('translates a known engine literal under zh-CN', async () => {
		i18n.set('zh-CN');
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(jsonResponse({ error: 'invalid credentials' }, 401))
		);
		await expect(login('admin', 'wrong')).rejects.toThrow('用户名或密码无效');
	});

	test('keeps the engine literal under en', async () => {
		i18n.set('en');
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(jsonResponse({ error: 'invalid credentials' }, 401))
		);
		await expect(login('admin', 'wrong')).rejects.toThrow('invalid credentials');
	});

	test('passes an unmapped engine message through unchanged', async () => {
		i18n.set('zh-CN');
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(jsonResponse({ error: 'auth state is corrupt' }, 401))
		);
		await expect(login('admin', 'wrong')).rejects.toThrow('auth state is corrupt');
	});

	test('falls back to the status default when the body has no error field', async () => {
		// The helper returns `undefined` here; the call site must reach its own
		// copy rather than throwing the string "undefined".
		i18n.set('zh-CN');
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({}, 401)));
		await expect(login('admin', 'wrong')).rejects.toThrow('Invalid username or password.');
	});

	test('leaves the 5xx classification alone', async () => {
		i18n.set('zh-CN');
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 502 })));
		await expect(login('admin', 'secret')).rejects.toBeInstanceOf(EngineUnavailableError);
	});
});

describe('WebAuthn login error localization', () => {
	test('translates a known engine literal from the start endpoint', async () => {
		i18n.set('zh-CN');
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(jsonResponse({ error: 'user has no registered security keys' }, 401))
		);
		await expect(loginWebauthn('admin')).rejects.toThrow('该用户没有已注册的安全密钥');
	});

	test('translates a known engine literal from the finish endpoint', async () => {
		i18n.set('zh-CN');
		const fetchMock = vi
			.fn()
			// start: hand back a challenge so the ceremony proceeds
			.mockResolvedValueOnce(jsonResponse({ auth_id: 'a1', request_options: { publicKey: {} } }, 200))
			// finish: the engine's own literal
			.mockResolvedValueOnce(jsonResponse({ error: 'username mismatch' }, 401));
		vi.stubGlobal('fetch', fetchMock);
		// `loginWebauthn` imports @simplewebauthn/browser lazily; stub it so no real
		// browser ceremony is attempted.
		vi.doMock('@simplewebauthn/browser', () => ({
			startAuthentication: vi.fn().mockResolvedValue({ id: 'credential' })
		}));
		try {
			await expect(loginWebauthn('admin')).rejects.toThrow('用户名不匹配');
		} finally {
			vi.doUnmock('@simplewebauthn/browser');
		}
	});
});
