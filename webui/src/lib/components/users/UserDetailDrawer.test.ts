import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import UserDetailDrawer from './UserDetailDrawer.svelte';
import { catalogs } from '$lib/i18n/catalogs';
import { i18n } from '$lib/i18n/i18n.svelte';
import type { UserInfo } from '$lib/types';
import type { LoginSessionInfo } from '$lib/sessions';

const PAGE = readFileSync(
	new URL('../../../routes/users/+page.svelte', import.meta.url),
	'utf8'
);

const adminUser: UserInfo = { username: 'root', role: 'admin', webauthn_credential_count: 0 };
const portalUser: UserInfo = {
	username: 'alice',
	role: 'user',
	file_principal: 'DOMAIN\\alice',
	webauthn_credential_count: 2
};

const session = (overrides: Partial<LoginSessionInfo> = {}): LoginSessionInfo =>
	({
		id: 's-1',
		username: 'alice',
		role: 'user',
		current: false,
		created_at: 1_700_000_000,
		expires_at: 1_700_003_600,
		client_ip: '192.0.2.10',
		user_agent: null,
		...overrides
	}) as LoginSessionInfo;

function body(user: UserInfo, overrides: Record<string, unknown> = {}) {
	return render(UserDetailDrawer, {
		props: {
			open: true,
			user,
			canDelete: true,
			canManageSessions: false,
			sessions: [],
			sessionsLoading: false,
			sessionsError: null,
			sessionsLoaded: true,
			onClose: () => {},
			onChangePassword: () => {},
			onResetKeys: () => {},
			onDeleteUser: () => {},
			onRevokeSession: () => {},
			...overrides
		}
	}).body;
}

afterEach(() => i18n.set('en'));

describe('UserDetailDrawer', () => {
	it('shows only real identity/role fields and explains the last-admin delete block', () => {
		const html = body(adminUser, { canDelete: false });
		expect(html).toContain('data-user-detail="root"');
		expect(html).toContain(catalogs.en['users.role.admin']);
		expect(html).toContain(catalogs.en['users.roleDesc.admin']);
		expect(html).toContain(catalogs.en['users.detail.filePrincipalNotApplicable']);
		expect(html).toContain(catalogs.en['users.detail.keysNone']);
		expect(html).toContain(catalogs.en['users.detail.lastAdminNote']);
		expect(html).not.toContain(catalogs.en['users.webauthn.resetKeys'].replace('{count}', '0'));
		expect(html).not.toContain('data-user-session');
	});

	it('renders a portal principal, real key count and only that user’s sessions', () => {
		const html = body(portalUser, {
			canManageSessions: true,
			sessions: [
				session({ id: 's-1', username: 'alice', current: true, client_ip: '192.0.2.10' }),
				session({ id: 's-2', username: 'bob', client_ip: '192.0.2.99' })
			]
		});
		expect(html).toContain('DOMAIN\\alice');
		expect(html).toContain('2 registered');
		expect(html).toContain(catalogs.en['users.sessions.current']);
		expect(html).toContain('192.0.2.10');
		expect(html).not.toContain('192.0.2.99');
		expect(html).not.toContain('bob');
		expect(html).toContain(catalogs.en['users.sessions.revoke']);
	});

	it('shows an honest empty or error session state instead of pretending none exist', () => {
		const empty = body(portalUser, { canManageSessions: true });
		expect(empty).toContain(catalogs.en['users.detail.noSessions']);
		const failed = body(portalUser, { canManageSessions: true, sessionsError: 'permission denied' });
		expect(failed).toContain('permission denied');
		expect(failed).not.toContain(catalogs.en['users.detail.noSessions']);
	});

	it('is wired to the existing row actions and session RPC handlers in the Users page', () => {
		expect(PAGE).toContain('<UserDetailDrawer');
		expect(PAGE).toContain('open={detailUser !== null}');
		expect(PAGE).toContain('onclick={() => openUserDetail(user)}');
		expect(PAGE).toContain('if (isAdmin) void loadSessions();');
		expect(PAGE).toContain('onDeleteUser={(user) => void deleteUser(user.username)}');
		expect(PAGE).toContain('onRevokeSession={(session) => void revokeSession(session)}');
		expect(PAGE).toContain('onResetKeys={(user) => void webauthnResetForUser(user)}');
	});
});
