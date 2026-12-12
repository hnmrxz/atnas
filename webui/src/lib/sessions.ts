/**
 * Active login session view model for `system.sessions.*`.
 *
 * The engine (`engine/atnas-engine/src/router/sessions.rs` + `auth.rs`) owns the
 * store: the interactive sessions `/api/login` creates, held in memory for 8
 * hours and bound to the client IP that created them. This module owns what the
 * Users → Sessions table decides without a DOM: the ordering, the "this is the
 * session you are using" marking, the honest rendering of fields the engine does
 * not have, and the safe default of the "sign out everywhere else" sweep.
 *
 * No user-facing English lives here — outcomes are catalog keys and the page
 * translates them — so a test asserts the key and its parameters instead of the
 * copy.
 *
 * Two facts this type deliberately mirrors:
 *   - `user_agent` is always null: the engine records no browser/user-agent
 *     string, and the UI shows "not recorded" rather than inventing a device.
 *   - `id` is the SHA-256 of the session token, never the token. Rendering it is
 *     harmless; the page still never shows it unless the operator asks, and it
 *     cannot be replayed as a credential (the engine compares the raw token).
 */

import type { UserRole } from './types';

/** One row of `system.sessions.list`, as the engine serializes it. */
export interface LoginSessionInfo {
	/** `sha256:<hex>` of the session token — a name, not a credential. */
	id: string;
	username: string;
	role: UserRole;
	/** Unix seconds; the login that created the session. */
	created_at: number;
	/** Unix seconds; `created_at` + the engine's 8 h TTL. */
	expires_at: number;
	/** Source address recorded at login; the session is bound to it. */
	client_ip: string | null;
	/** Always null today — the engine records no user agent. */
	user_agent: string | null;
	/** True for the session making the call. */
	current: boolean;
}

/** Result of `system.sessions.revoke`. */
export interface SessionRevokeReport {
	/** Sessions actually removed; 0 means the id was already gone. */
	revoked: number;
	target_user: string | null;
	self_revoked: boolean;
	current_revoked: boolean;
}

/** Result of `system.sessions.revoke_all`. */
export interface SessionRevokeAllReport {
	revoked: number;
	/** null = every user on the appliance (the Admin-only sweep). */
	target_user: string | null;
	current_kept: boolean;
	current_revoked: boolean;
}

/** Params for `system.sessions.revoke_all`. */
export interface RevokeAllRequest {
	except_current: boolean;
	username?: string;
}

/** A catalog key plus its interpolation values — the page calls `i18n.t`. */
export interface CatalogMessage {
	key: string;
	params?: Record<string, string | number>;
}

/** A field the engine may or may not have recorded. */
export interface FieldValue {
	/** Whether the engine actually has a value to show. */
	present: boolean;
	/** Trimmed value; empty when `present` is false. */
	value: string;
}

/**
 * Resolve a nullable engine field for display.
 *
 * `null`, `undefined`, `''` and whitespace all mean "the engine has no record",
 * which the table renders with the `users.sessions.notRecorded` label. It must
 * never fall back to a placeholder that looks like data (a fabricated browser or
 * a made-up address).
 */
export function presentField(raw: string | null | undefined): FieldValue {
	const value = (raw ?? '').trim();
	return { present: value.length > 0, value };
}

/** The session the operator is looking through, if the engine marked one. */
export function currentSession(sessions: readonly LoginSessionInfo[]): LoginSessionInfo | null {
	return sessions.find((session) => session.current) ?? null;
}

/** Everything that is not the caller's own session. */
export function otherSessions(sessions: readonly LoginSessionInfo[]): LoginSessionInfo[] {
	return sessions.filter((session) => !session.current);
}

/**
 * Stable table order: the caller's own session first, then newest first, then by
 * username and id. The engine already sorts this way; sorting again keeps the
 * page deterministic if that ever changes, and makes the rule testable here.
 */
export function sortLoginSessions(
	sessions: readonly LoginSessionInfo[],
): LoginSessionInfo[] {
	return [...sessions].sort((left, right) => {
		if (left.current !== right.current) return left.current ? -1 : 1;
		if (left.created_at !== right.created_at) return right.created_at - left.created_at;
		const byUser = left.username.localeCompare(right.username);
		if (byUser !== 0) return byUser;
		return left.id.localeCompare(right.id);
	});
}

/**
 * Params for "Sign out everywhere else".
 *
 * `except_current` defaults to `true` — the panic button must never sign out the
 * browser it is clicked in. Passing `false` is possible but must be explicit.
 */
export function revokeAllRequest(
	options: { except_current?: boolean; username?: string } = {},
): RevokeAllRequest {
	const request: RevokeAllRequest = { except_current: options.except_current ?? true };
	if (options.username) request.username = options.username;
	return request;
}

/**
 * True when the call ended the session it was made from, so the page must tear
 * down the client and show the login screen instead of refreshing a table that
 * can no longer be read.
 */
export function mustSignInAgain(report: {
	current_revoked?: boolean;
}): boolean {
	return report.current_revoked === true;
}

/** Toast message for a single-session revoke, as a catalog key. */
export function revokeOutcome(report: SessionRevokeReport): CatalogMessage {
	if (report.current_revoked) return { key: 'users.sessions.signedOutSelf' };
	if (report.revoked === 0) return { key: 'users.sessions.alreadyGone' };
	return {
		key: 'users.sessions.revokedOne',
		params: { username: report.target_user ?? '' },
	};
}

/** Toast message for a bulk revoke, as a catalog key. */
export function revokeAllOutcome(report: SessionRevokeAllReport): CatalogMessage {
	if (report.current_revoked) return { key: 'users.sessions.signedOutSelf' };
	if (report.revoked === 0) return { key: 'users.sessions.noneToRevoke' };
	return {
		key: 'users.sessions.revokedMany',
		params: { count: report.revoked },
	};
}
