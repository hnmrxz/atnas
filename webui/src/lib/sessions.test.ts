import { describe, expect, it } from 'vitest';
import {
	currentSession,
	mustSignInAgain,
	otherSessions,
	presentField,
	revokeAllOutcome,
	revokeAllRequest,
	revokeOutcome,
	sortLoginSessions,
	type LoginSessionInfo,
	type SessionRevokeAllReport,
	type SessionRevokeReport,
} from './sessions';

function session(overrides: Partial<LoginSessionInfo> = {}): LoginSessionInfo {
	return {
		id: 'sha256:aaa',
		username: 'alice',
		role: 'admin',
		created_at: 1_000,
		expires_at: 1_000 + 8 * 3600,
		client_ip: '10.0.0.5',
		user_agent: null,
		current: false,
		...overrides,
	};
}

describe('session list ordering and current-session marking', () => {
	it('puts the current session first, then newest first', () => {
		const rows = sortLoginSessions([
			session({ id: 'sha256:old', created_at: 100, username: 'alice' }),
			session({ id: 'sha256:new', created_at: 300, username: 'bob' }),
			session({ id: 'sha256:me', created_at: 50, username: 'alice', current: true }),
		]);
		expect(rows.map((row) => row.id)).toEqual(['sha256:me', 'sha256:new', 'sha256:old']);
		expect(rows[0].current).toBe(true);
	});

	it('is deterministic for sessions created in the same second', () => {
		const rows = sortLoginSessions([
			session({ id: 'sha256:b', username: 'bob', created_at: 100 }),
			session({ id: 'sha256:a', username: 'alice', created_at: 100 }),
		]);
		expect(rows.map((row) => row.id)).toEqual(['sha256:a', 'sha256:b']);
		// Sorting does not mutate the engine's array.
		const original = [session({ id: 'x', created_at: 1 }), session({ id: 'y', created_at: 2 })];
		const snapshot = [...original];
		sortLoginSessions(original);
		expect(original).toEqual(snapshot);
	});

	it('finds the current session and lists the others', () => {
		const me = session({ id: 'sha256:me', current: true });
		const rows = [me, session({ id: 'sha256:other' })];
		expect(currentSession(rows)?.id).toBe('sha256:me');
		expect(otherSessions(rows).map((row) => row.id)).toEqual(['sha256:other']);
		expect(currentSession([session()])).toBeNull();
	});
});

describe('honest field display', () => {
	it('marks a recorded client IP as present', () => {
		expect(presentField('10.0.0.5')).toEqual({ present: true, value: '10.0.0.5' });
	});

	it('treats null, undefined, empty and whitespace as "not recorded"', () => {
		for (const raw of [null, undefined, '', '   ']) {
			expect(presentField(raw), `raw=${JSON.stringify(raw)}`).toEqual({
				present: false,
				value: '',
			});
		}
	});

	it('never fabricates a user agent the engine does not record', () => {
		// The engine serializes user_agent as null on every row today. The table
		// must show "not recorded", not "Chrome on Windows".
		const row = session();
		expect(presentField(row.user_agent).present).toBe(false);
	});

	it('keeps a token-shaped value out of the view model', () => {
		// The id is a hash, so it cannot be mistaken for the session cookie. This
		// is a type-level promise; the check here documents the shape.
		const row = session();
		expect(row.id.startsWith('sha256:')).toBe(true);
		expect(Object.keys(row)).not.toContain('token');
	});
});

describe('the "sign out everywhere else" default', () => {
	it('keeps the caller signed in unless explicitly told otherwise', () => {
		expect(revokeAllRequest()).toEqual({ except_current: true });
		expect(revokeAllRequest({}).except_current).toBe(true);
		expect(revokeAllRequest({ except_current: undefined }).except_current).toBe(true);
		expect(revokeAllRequest({ except_current: false })).toEqual({ except_current: false });
	});

	it('omits username unless the sweep targets one account', () => {
		expect(revokeAllRequest()).not.toHaveProperty('username');
		expect(revokeAllRequest({ username: 'bob' })).toEqual({
			except_current: true,
			username: 'bob',
		});
	});
});

describe('revocation outcomes', () => {
	function single(overrides: Partial<SessionRevokeReport> = {}): SessionRevokeReport {
		return { revoked: 1, target_user: 'bob', self_revoked: false, current_revoked: false, ...overrides };
	}
	function all(overrides: Partial<SessionRevokeAllReport> = {}): SessionRevokeAllReport {
		return { revoked: 2, target_user: null, current_kept: true, current_revoked: false, ...overrides };
	}

	it('asks for a fresh sign-in when the current session was revoked', () => {
		expect(mustSignInAgain(single({ current_revoked: true }))).toBe(true);
		expect(mustSignInAgain(all({ current_kept: false, current_revoked: true }))).toBe(true);
		expect(mustSignInAgain(single())).toBe(false);
		expect(mustSignInAgain(all())).toBe(false);
	});

	it('names the target user on a single revoke and the count on a sweep', () => {
		expect(revokeOutcome(single())).toEqual({
			key: 'users.sessions.revokedOne',
			params: { username: 'bob' },
		});
		expect(revokeAllOutcome(all())).toEqual({
			key: 'users.sessions.revokedMany',
			params: { count: 2 },
		});
	});

	it('reports an idempotent no-op instead of an error', () => {
		expect(revokeOutcome(single({ revoked: 0, target_user: null }))).toEqual({
			key: 'users.sessions.alreadyGone',
		});
		expect(revokeAllOutcome(all({ revoked: 0 }))).toEqual({
			key: 'users.sessions.noneToRevoke',
		});
	});

	it('tells the page to tear the client down after a self-revoke', () => {
		expect(revokeOutcome(single({ current_revoked: true })).key).toBe(
			'users.sessions.signedOutSelf',
		);
		expect(revokeAllOutcome(all({ current_revoked: true })).key).toBe(
			'users.sessions.signedOutSelf',
		);
	});
});
