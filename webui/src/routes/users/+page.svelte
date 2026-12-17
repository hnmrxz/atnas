<script lang="ts">
	import { onMount } from 'svelte';
	import { getClient, resetClient } from '$lib/client';
	import { hasUnscopedMutationAccess } from '$lib/access';
	import { withToast, success, errorMessage } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import { confirmDangerous } from '$lib/confirm-dangerous.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import {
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
	} from '$lib/sessions';
	import type {
		UserInfo,
		ApiTokenInfo,
		ApiTokenCreated,
		Filesystem,
		SmbGroup,
		OidcSettings,
		WebauthnConfigInfo,
		WebauthnCredentialSummary,
		WebauthnRegisterStart,
		UserRole,
		AuthMe,
	} from '$lib/types';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Card, CardContent } from '$lib/components/ui/card';
	import * as Dialog from '$lib/components/ui/dialog';
	import SortTh from '$lib/components/SortTh.svelte';
	import { Trash2, Plus } from '@lucide/svelte';
	import { startRegistration } from '@simplewebauthn/browser';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import PageHeader from '$lib/components/ui/page-header.svelte';
	import UserDetailDrawer from '$lib/components/users/UserDetailDrawer.svelte';
	import { formatDate, formatDateTime } from '$lib/format';

	let activeTab: 'users' | 'tokens' | 'sso' | 'sessions' = $state('users');

	let users: UserInfo[] = $state([]);
	let detailUser: UserInfo | null = $state(null);
	let deletingUser: string | null = $state(null);
	const detailUserView = $derived(
		detailUser ? (users.find((user) => user.username === detailUser?.username) ?? detailUser) : null
	);
	const detailCanDelete = $derived(
		detailUserView
			? !(detailUserView.role === 'admin' && users.filter((user) => user.role === 'admin').length === 1)
			: false
	);

	// ── Column sorting (main users table) ───────────────────────────────
	type UserSortKey = 'username' | 'role';
	let userSortKey = $state<UserSortKey>('username');
	let userSortDir = $state<'asc' | 'desc'>('asc');
	function toggleUserSort(key: UserSortKey) {
		if (userSortKey === key) userSortDir = userSortDir === 'asc' ? 'desc' : 'asc';
		else { userSortKey = key; userSortDir = 'asc'; }
	}
	const sortedUsers = $derived.by(() => {
		const sign = userSortDir === 'asc' ? 1 : -1;
		// admin > operator > read-only when descending.
		const roleRank = (r: string) => (r === 'admin' ? 4 : r === 'operator' ? 3 : r === 'readonly' ? 2 : 1);
		return [...users].sort((a, b) => {
			let cmp =
				userSortKey === 'role'
					? roleRank(a.role) - roleRank(b.role)
					: a.username.localeCompare(b.username, undefined, { numeric: true });
			if (cmp === 0) cmp = a.username.localeCompare(b.username, undefined, { numeric: true });
			return sign * cmp;
		});
	});
	let apiTokens: ApiTokenInfo[] = $state([]);
	let filesystems: Filesystem[] = $state([]);
	let loading = $state(true);
	let showCreate = $state(false);
	let showCreateToken = $state(false);

	// ── Active login sessions (`system.sessions.*`) ──
	// Admin-only on the engine side: the listing names every signed-in
	// account and the client IP each session is bound to. `isAdmin` comes
	// from `auth.me`; the tab is hidden for everyone else rather than
	// offering a control the engine would refuse.
	let isAdmin = $state(false);
	let loginSessions: LoginSessionInfo[] = $state([]);
	let sessionsLoaded = $state(false);
	let sessionsLoading = $state(false);
	let sessionsError = $state<string | null>(null);
	const sortedSessions = $derived(sortLoginSessions(loginSessions));

	let newUsername = $state('');
	let newPassword = $state('');
	let newPasswordConfirm = $state('');
	let newRole = $state<UserRole>('readonly');
	let newFilePrincipal = $state('');
	const newRoleDescription = $derived(
		newRole === 'admin' ? i18n.t('users.roleDesc.admin')
		: newRole === 'operator' ? i18n.t('users.roleDesc.operator')
		: newRole === 'readonly' ? i18n.t('users.roleDesc.readonly')
		: i18n.t('users.roleDesc.user')
	);
	const newFilePrincipalError = $derived.by((): string | null => {
		if (newRole !== 'user') return null;
		const principal = newFilePrincipal.trim();
		if (!principal) return i18n.t('users.filePrincipal.required');
		if (principal.length > 256 || [...principal].some((character) => character.charCodeAt(0) < 32)) {
			return i18n.t('users.filePrincipal.invalid');
		}
		return null;
	});

	let newTokenName = $state('');
	let newTokenRole = $state<'admin' | 'readonly' | 'operator'>('operator');
	let newTokenFs = $state('');
	let newTokenExpiry = $state('');
	let newTokenAllowedIPs = $state('');
	let createdToken = $state<ApiTokenCreated | null>(null);
	let tokenCopied = $state(false);

	let pwUser = $state<string | null>(null);
	let pwNew = $state('');
	let pwConfirm = $state('');

	// ── WebAuthn security keys for the current user (#289 PR #1) ──
	// Lives here rather than on a separate page because security
	// keys are an authentication factor — same access-control bucket
	// as users / tokens / OIDC. List + config are loaded alongside
	// the rest of the page's data in `refresh()`. Origin-precheck
	// (IP / non-https / wrong hostname) gates the Add button so the
	// operator never types a label only to hit a cryptic browser
	// rejection from a doomed `navigator.credentials.create`.
	let webauthnCreds: WebauthnCredentialSummary[] = $state([]);
	let webauthnConfig: WebauthnConfigInfo | null = $state(null);
	let webauthnShowAdd = $state(false);
	let webauthnLabel = $state('');
	let webauthnRegistering = $state(false);
	let webauthnDeleting = $state<string | null>(null);
	let webauthnResetting = $state<string | null>(null);
	let webauthnRegisterError = $state<string | null>(null);
	const webauthnBrowserSupported = $derived(
		typeof window !== 'undefined'
			&& 'PublicKeyCredential' in window
			&& typeof navigator !== 'undefined'
			&& !!navigator.credentials?.create,
	);
	const webauthnIsLikelyIp = $derived.by((): boolean => {
		if (typeof window === 'undefined') return false;
		const h = window.location.hostname;
		return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.startsWith('[');
	});
	const webauthnIsSecureContext = $derived(
		typeof window !== 'undefined'
			&& (window.isSecureContext || window.location.hostname === 'localhost'),
	);
	const webauthnHostnameMatchesRp = $derived.by((): boolean => {
		if (typeof window === 'undefined' || !webauthnConfig) return true;
		const h = window.location.hostname.toLowerCase();
		const rp = webauthnConfig.rp_id.toLowerCase();
		// The engine accepts only the exact host (any port), not subdomains.
		return h === rp;
	});
	const webauthnOriginBlocker = $derived.by((): string | null => {
		if (webauthnIsLikelyIp) {
			return webauthnConfig
				? i18n.t('users.webauthn.ipWithRp', { rp: webauthnConfig.rp_id })
				: i18n.t('users.webauthn.ipNoRp');
		}
		if (!webauthnIsSecureContext) {
			return webauthnConfig
				? i18n.t('users.webauthn.httpsWithRp', { rp: webauthnConfig.rp_id })
				: i18n.t('users.webauthn.httpsNoRp');
		}
		if (!webauthnHostnameMatchesRp && webauthnConfig) {
			return i18n.t('users.webauthn.hostMismatch', { host: window.location.hostname, rp: webauthnConfig.rp_id });
		}
		return null;
	});
	const webauthnCanRegister = $derived(
		webauthnBrowserSupported && webauthnOriginBlocker === null,
	);

	// System users (protocol access)
	interface SystemUser { username: string; uid: number; }
	let systemUsers: SystemUser[] = $state([]);
	let canMutateSmbIdentities = $state(false);
	let showCreateSystemUser = $state(false);
	let newSysUsername = $state('');
	let newSysPassword = $state('');
	let newSysPasswordConfirm = $state('');
	let newSysSmbAccess = $state(true);
	let creatingSysUser = $state(false);
	let newSysGroups: string[] = $state([]);
	let expandedUser = $state<string | null>(null);
	let sysPwUser = $state<string | null>(null);
	let sysPwNew = $state('');
	let sysPwConfirm = $state('');

	// Groups
	let groups: SmbGroup[] = $state([]);
	let showCreateGroup = $state(false);
	let newGroupName = $state('');
	let expandedGroup = $state<string | null>(null);
	let addMemberGroup = $state<string | null>(null);
	let addMemberUser = $state('');
	// Per-form "tried" flags. Amber required-field decoration only kicks
	// in after the operator clicks the submit button at least once on
	// each form, so a freshly-opened dialog isn't lit up like an alarm.
	let createUserTried = $state(false);
	let changePwTried = $state(false);
	let sysPwTried = $state(false);
	let newGroupTried = $state(false);
	let newTokenTried = $state(false);

	// ── Single Sign-On (OIDC) ──────────────────────────────────
	let oidc: OidcSettings | null = $state(null);
	let oidcSecretSet = $state(false);
	let oidcSecretInput = $state('');
	let oidcSavingConfig = $state(false);
	let oidcTesting = $state(false);
	let oidcTestSampleClaims = $state('{\n  "groups": ["atnas-admins"]\n}');
	let oidcTestResult = $state<string | null>(null);
	const SECRET_PLACEHOLDER = '<unchanged>';

	async function loadOidc() {
		try {
			const cfg = await client.call<OidcSettings>('auth.oidc.config_status');
			oidc = cfg;
			oidcSecretSet = cfg.client_secret === '<set>';
			oidcSecretInput = '';
		} catch (e) {
			console.error('failed to load OIDC config', e);
		}
	}

	async function saveOidc() {
		if (!oidc) return;
		oidcSavingConfig = true;
		try {
			const payload: OidcSettings = {
				...oidc,
				// Send the placeholder when the operator hasn't typed a new secret —
				// engine keeps the previous value.
				client_secret: oidcSecretInput.length > 0 ? oidcSecretInput : SECRET_PLACEHOLDER,
			};
			await withToast(() => client.call('auth.oidc.update_config', payload), i18n.t('users.oidc.saved'));
			oidcSecretInput = '';
			await loadOidc();
		} finally {
			oidcSavingConfig = false;
		}
	}

	async function testOidcMapping() {
		oidcTesting = true;
		oidcTestResult = null;
		try {
			const claims = JSON.parse(oidcTestSampleClaims);
			const res = await client.call<{ role: string | null }>('auth.oidc.test', { claims });
			oidcTestResult = res.role ? i18n.t('users.oidc.mappedRole', { role: res.role }) : i18n.t('users.oidc.noRole');
		} catch (e) {
			oidcTestResult = i18n.t('users.oidc.error', { message: e instanceof Error ? e.message : String(e) });
		} finally {
			oidcTesting = false;
		}
	}

	function addRoleMapping() {
		if (!oidc) return;
		oidc.role_mappings = [...oidc.role_mappings, { group: '', role: 'readonly' }];
	}

	function removeRoleMapping(idx: number) {
		if (!oidc) return;
		oidc.role_mappings = oidc.role_mappings.filter((_, i) => i !== idx);
	}

	function suggestedRedirectUri(): string {
		if (typeof window === 'undefined') return '';
		return `${window.location.origin}/api/auth/oidc/callback`;
	}

	const client = getClient();

	onMount(async () => {
		await Promise.all([
			refresh(),
			client.call<AuthMe>('auth.me').then((identity) => {
				canMutateSmbIdentities = hasUnscopedMutationAccess(identity.role, identity.scoped);
				// The engine requires an unscoped Admin for the listing (it
				// names every account and source address), so a scoped admin
				// gets no tab that would only fail.
				isAdmin = identity.role === 'admin' && !identity.scoped;
				if (isAdmin) void loadSessions();
			}).catch(() => { canMutateSmbIdentities = false; isAdmin = false; }),
		]);
		loadOidc();
		loading = false;
	});

	async function refresh() {
		await withToast(async () => {
			[users, apiTokens, filesystems, systemUsers, groups, webauthnCreds, webauthnConfig] = await Promise.all([
				client.call<UserInfo[]>('auth.list_users'),
				client.call<ApiTokenInfo[]>('auth.token.list'),
				client.call<Filesystem[]>('fs.list'),
				client.call<SystemUser[]>('smb.user.list').catch(() => [] as SystemUser[]),
				client.call<SmbGroup[]>('smb.group.list').catch(() => [] as SmbGroup[]),
				client.call<WebauthnCredentialSummary[]>('auth.webauthn.list').catch(() => [] as WebauthnCredentialSummary[]),
				client.call<WebauthnConfigInfo>('auth.webauthn.config').catch(() => null),
			]);
		});
	}

	async function webauthnRegister(e: SubmitEvent) {
		e.preventDefault();
		const label = webauthnLabel.trim();
		if (!label) return;
		webauthnRegistering = true;
		webauthnRegisterError = null;
		try {
			const start = await client.call<WebauthnRegisterStart>(
				'auth.webauthn.register.start',
				{ label },
			);
			// simplewebauthn handles the WebAuthn JSON ↔ ArrayBuffer
			// conversion both ways. The engine sends webauthn-rs's
			// `CreationChallengeResponse` shape directly — same JSON
			// shape simplewebauthn accepts.
			const response = await startRegistration({
				optionsJSON: (start.creation_options as { publicKey?: unknown }).publicKey
					?? start.creation_options,
			} as Parameters<typeof startRegistration>[0]);
			await withToast(
				() => client.call('auth.webauthn.register.finish', {
					registration_id: start.registration_id,
					response,
				}),
				i18n.t('users.webauthn.registered', { label: label }),
			);
			webauthnLabel = '';
			webauthnShowAdd = false;
			await refresh();
		} catch (err) {
			// Surface inline so the message is read where the operator
			// is looking. The fallback-factor error (no password +
			// no OIDC) and the user-dismissed-prompt error read very
			// differently; the inline panel gives both room to be
			// informative without truncating into a toast.
			webauthnRegisterError = err instanceof Error ? err.message : String(err);
		} finally {
			webauthnRegistering = false;
		}
	}

	async function webauthnResetForUser(target: UserInfo) {
		const ok = await confirm(
			i18n.t('users.webauthn.resetTitle'),
			i18n.t('users.webauthn.resetConfirm', { username: target.username }),
			{ confirmLabel: i18n.t('users.webauthn.reset') },
		);
		if (!ok) return;
		webauthnResetting = target.username;
		try {
			const result = await withToast(
				() => client.call<{ removed: number }>('auth.webauthn.reset_for_user', {
					username: target.username,
				}),
				i18n.t('users.webauthn.resetDone', { username: target.username }),
			);
			if (result !== undefined) {
				await refresh();
			}
		} finally {
			webauthnResetting = null;
		}
	}

	async function webauthnDelete(cred: WebauthnCredentialSummary) {
		const ok = await confirm(
			i18n.t('users.webauthn.deleteTitle'),
			i18n.t('users.webauthn.deleteConfirm', { label: cred.label }),
			{ confirmLabel: i18n.t('common.delete') },
		);
		if (!ok) return;
		webauthnDeleting = cred.credential_id;
		try {
			await withToast(
				() => client.call('auth.webauthn.delete', {
					credential_id: cred.credential_id,
				}),
				i18n.t('users.webauthn.deleted', { label: cred.label }),
			);
			await refresh();
		} finally {
			webauthnDeleting = null;
		}
	}

	function webauthnFormatDate(unix: number): string {
		return formatDateTime(unix * 1000);
	}

	async function createUser() {
		if (!newUsername || !newPassword || !newPasswordConfirm) { createUserTried = true; return; }
		if (newPassword.length < 8) { createUserTried = true; return; }
		if (newPassword !== newPasswordConfirm) { createUserTried = true; return; }
		if (newRole === 'user' && (!newFilePrincipal.trim() || newFilePrincipalError)) { createUserTried = true; return; }
		createUserTried = false;
		const ok = await withToast(
			() => client.call('auth.create_user', {
				username: newUsername,
				password: newPassword,
				role: newRole,
				...(newRole === 'user' ? { file_principal: newFilePrincipal.trim() } : {}),
			}),
			i18n.t('users.toast.userCreated', { username: newUsername })
		);
		if (ok !== undefined) {
			showCreate = false;
			newUsername = '';
			newPassword = '';
			newPasswordConfirm = '';
			newRole = 'readonly';
			newFilePrincipal = '';
			createUserTried = false;
			await refresh();
		}
	}

	function openUserDetail(user: UserInfo) {
		detailUser = user;
		if (isAdmin) void loadSessions();
	}

	async function deleteUser(username: string) {
		if (!await confirm(i18n.t('users.confirm.deleteUserTitle', { username: username }), i18n.t('users.confirm.deleteUserBody'))) return;
		deletingUser = username;
		try {
			await withToast(
				() => client.call('auth.delete_user', { username }),
				i18n.t('users.toast.userDeleted', { username: username })
			);
			await refresh();
			if (detailUser?.username === username && !users.some((user) => user.username === username)) {
				detailUser = null;
			}
		} finally {
			deletingUser = null;
		}
	}

	async function changePassword() {
		if (!pwUser) return;
		if (!pwNew || !pwConfirm) { changePwTried = true; return; }
		if (pwNew.length < 8) { changePwTried = true; return; }
		if (pwNew !== pwConfirm) { changePwTried = true; return; }
		changePwTried = false;
		const ok = await withToast(
			() => client.call('auth.change_password', {
				username: pwUser,
				new_password: pwNew,
			}),
			i18n.t('users.toast.passwordChanged', { username: pwUser })
		);
		if (ok !== undefined) {
			pwUser = null;
			pwNew = '';
			pwConfirm = '';
			changePwTried = false;
		}
	}

	async function createToken() {
		if (!newTokenName) { newTokenTried = true; return; }
		newTokenTried = false;
		const expires_in_secs = newTokenExpiry ? parseInt(newTokenExpiry) : null;
		const allowed_ips = newTokenAllowedIPs.trim()
			? newTokenAllowedIPs.split(',').map(ip => ip.trim()).filter(Boolean)
			: [];
		const result = await withToast(
			() => client.call<ApiTokenCreated>('auth.token.create', {
				name: newTokenName,
				role: newTokenRole,
				filesystem: newTokenFs || null,
				expires_in_secs,
				allowed_ips,
			}),
			i18n.t('users.toast.tokenCreated', { name: newTokenName })
		);
		if (result !== undefined) {
			createdToken = result;
			showCreateToken = false;
			newTokenName = '';
			newTokenRole = 'operator';
			newTokenTried = false;
			newTokenFs = '';
			newTokenExpiry = '';
			newTokenAllowedIPs = '';
			await refresh();
		}
	}

	async function deleteToken(id: string, name: string) {
		if (!await confirm(i18n.t('users.confirm.revokeToken', { name: name }))) return;
		await withToast(
			() => client.call('auth.token.delete', { id }),
			i18n.t('users.toast.tokenRevoked', { name: name })
		);
		await refresh();
	}

	async function copyToken() {
		if (!createdToken) return;
		await navigator.clipboard.writeText(createdToken.token);
		tokenCopied = true;
		setTimeout(() => tokenCopied = false, 2000);
	}

	async function createGroup() {
		if (!newGroupName.trim()) { newGroupTried = true; return; }
		newGroupTried = false;
		const ok = await withToast(
			() => client.call('smb.group.create', { name: newGroupName.trim() }),
			i18n.t('users.toast.groupCreated', { name: newGroupName })
		);
		if (ok !== undefined) {
			showCreateGroup = false;
			newGroupName = '';
			newGroupTried = false;
			await refresh();
		}
	}

	async function deleteGroup(name: string) {
		if (!await confirm(i18n.t('users.confirm.deleteGroupTitle', { name: name }), i18n.t('users.confirm.deleteGroupBody'))) return;
		await withToast(
			() => client.call('smb.group.delete', { name }),
			i18n.t('users.toast.groupDeleted', { name: name })
		);
		await refresh();
	}

	async function addMember() {
		if (!addMemberGroup || !addMemberUser) return;
		await withToast(
			() => client.call('smb.group.add_member', { group: addMemberGroup, user: addMemberUser }),
			i18n.t('users.toast.memberAdded', { user: addMemberUser, group: addMemberGroup })
		);
		addMemberUser = '';
		addMemberGroup = null;
		await refresh();
	}

	async function removeMember(group: string, user: string) {
		await withToast(
			() => client.call('smb.group.remove_member', { group, user }),
			i18n.t('users.toast.memberRemoved', { user: user, group: group })
		);
		await refresh();
	}

	async function createSystemUser() {
		if (!newSysUsername || !newSysPassword || newSysPassword !== newSysPasswordConfirm) return;
		creatingSysUser = true;
		const ok = await withToast(
			() => client.call('smb.user.create', { username: newSysUsername, password: newSysPassword }),
			i18n.t('users.toast.sysUserCreated', { username: newSysUsername })
		);
		if (ok !== undefined) {
			// Add to selected groups
			for (const group of newSysGroups) {
				await client.call('smb.group.add_member', { group, user: newSysUsername }).catch(() => {});
			}
			showCreateSystemUser = false;
			newSysUsername = '';
			newSysPassword = '';
			newSysPasswordConfirm = '';
			newSysSmbAccess = true;
			newSysGroups = [];
			await refresh();
		}
		creatingSysUser = false;
	}

	async function deleteSystemUser(username: string) {
		if (!await confirm(i18n.t('users.confirm.deleteSysUserTitle', { username: username }), i18n.t('users.confirm.deleteSysUserBody'))) return;
		await withToast(() => client.call('smb.user.delete', { username }), i18n.t('users.toast.sysUserDeleted', { username: username }));
		await refresh();
	}

	async function changeSysPassword() {
		if (!sysPwUser) return;
		if (!sysPwNew || !sysPwConfirm) { sysPwTried = true; return; }
		if (sysPwNew !== sysPwConfirm) { sysPwTried = true; return; }
		sysPwTried = false;
		await withToast(
			() => client.call('smb.user.set_password', { username: sysPwUser, password: sysPwNew }),
			i18n.t('users.toast.passwordChanged', { username: sysPwUser })
		);
		sysPwUser = null;
		sysPwNew = '';
		sysPwConfirm = '';
		sysPwTried = false;
	}

	// ── Active login sessions ──────────────────────────────────────────
	function roleLabel(role: UserRole): string {
		return role === 'admin' ? i18n.t('users.role.admin')
			: role === 'operator' ? i18n.t('users.role.operator')
			: role === 'user' ? i18n.t('users.role.userPortal')
			: i18n.t('users.role.readonly');
	}

	async function loadSessions() {
		sessionsLoading = true;
		// Inline error, not a toast: a failed listing must not look like an
		// empty appliance (the "no sessions" state is a security claim, and
		// "could not read" is a different claim).
		try {
			loginSessions = await client.call<LoginSessionInfo[]>('system.sessions.list');
			sessionsError = null;
		} catch (e) {
			loginSessions = [];
			sessionsError = errorMessage(e);
		} finally {
			sessionsLoading = false;
			sessionsLoaded = true;
		}
	}

	// Revoking the session you are reading the page through ends this
	// connection, so there is nothing left to refresh: drop the client and
	// let a reload land on the sign-in screen. The engine has already
	// revoked the session by the time we get here.
	function signOutLocally() {
		success(i18n.t('users.sessions.signedOutSelf'));
		resetClient();
		if (typeof window !== 'undefined') window.location.reload();
	}

	async function revokeSession(target: LoginSessionInfo) {
		// Signing yourself out is allowed, but it must be deliberate: the
		// engine applies no special protection to your own session, and a
		// mis-click here would bounce you to the login page mid-edit.
		if (target.current) {
			const ok = await confirmDangerous(
				i18n.t('users.sessions.confirmSelfTitle'),
				i18n.t('users.sessions.confirmSelfBody'),
				i18n.t('users.sessions.confirmSelfValue'),
				{ confirmLabel: i18n.t('users.sessions.confirmSelfValue') },
			);
			if (!ok) return;
		}
		const report = await withToast(() =>
			client.call<SessionRevokeReport>('system.sessions.revoke', { id: target.id }),
		);
		if (!report) return;
		if (mustSignInAgain(report)) { signOutLocally(); return; }
		const outcome = revokeOutcome(report);
		success(i18n.t(outcome.key, outcome.params));
		await loadSessions();
	}

	async function revokeAllSessions() {
		const ok = await confirmDangerous(
			i18n.t('users.sessions.confirmAllTitle'),
			i18n.t('users.sessions.confirmAllBody'),
			i18n.t('users.sessions.confirmAllValue'),
			{ confirmLabel: i18n.t('users.sessions.confirmAllValue') },
		);
		if (!ok) return;
		// `except_current` is true: the panic button must never sign out the
		// browser it is clicked in. `revokeAllRequest()` is the single place
		// that default lives, and it is unit-tested.
		const report = await withToast(() =>
			client.call<SessionRevokeAllReport>('system.sessions.revoke_all', revokeAllRequest()),
		);
		if (!report) return;
		if (mustSignInAgain(report)) { signOutLocally(); return; }
		const outcome = revokeAllOutcome(report);
		success(i18n.t(outcome.key, outcome.params));
		await loadSessions();
	}
</script>
<PageHeader title={i18n.t('nav.users')} />

<UserDetailDrawer
	open={detailUser !== null}
	user={detailUserView}
	canDelete={detailCanDelete}
	deletingBusy={deletingUser !== null}
	resettingKeys={webauthnResetting !== null && webauthnResetting === detailUserView?.username}
	canManageSessions={isAdmin}
	sessions={loginSessions}
	sessionsLoading={sessionsLoading}
	sessionsError={sessionsError}
	sessionsLoaded={sessionsLoaded}
	onClose={() => (detailUser = null)}
	onChangePassword={(user) => {
		pwUser = user.username;
		pwNew = '';
		pwConfirm = '';
	}}
	onResetKeys={(user) => void webauthnResetForUser(user)}
	onDeleteUser={(user) => void deleteUser(user.username)}
	onRevokeSession={(session) => void revokeSession(session)}
/>

<!-- v3.3 (R150): DSM-style secondary rail on the left, the active panel on the right.
	The four tabs keep their ids/labels/permission gate (sessions is admin-only); only the
	layout changed. All four are the Button primitive (native-control ratchet). -->
<div class="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)] md:items-start" data-users-workspace>
	<nav aria-label={i18n.t('nav.users')} class="h-fit rounded-xl border border-border/70 bg-card p-2 shadow-[var(--raised-shadow)] max-md:overflow-x-auto">
		<ul class="flex gap-1 md:flex-col md:gap-0.5">
			<li>
				<Button
					variant="ghost"
					size="sm"
					class="h-auto w-full justify-start rounded-lg px-2.5 py-1.5 text-left text-sm {activeTab === 'users'
						? 'bg-accent font-medium text-foreground'
						: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}"
					aria-current={activeTab === 'users' ? 'page' : undefined}
					onclick={() => { activeTab = 'users' }}
				>{i18n.t('users.tab.users')}</Button>
			</li>
			<li>
				<Button
					variant="ghost"
					size="sm"
					class="h-auto w-full justify-start rounded-lg px-2.5 py-1.5 text-left text-sm {activeTab === 'tokens'
						? 'bg-accent font-medium text-foreground'
						: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}"
					aria-current={activeTab === 'tokens' ? 'page' : undefined}
					onclick={() => { activeTab = 'tokens' }}
				>{i18n.t('users.tab.tokens')}</Button>
			</li>
			<li>
				<Button
					variant="ghost"
					size="sm"
					class="h-auto w-full justify-start rounded-lg px-2.5 py-1.5 text-left text-sm {activeTab === 'sso'
						? 'bg-accent font-medium text-foreground'
						: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}"
					aria-current={activeTab === 'sso' ? 'page' : undefined}
					onclick={() => { activeTab = 'sso' }}
				>{i18n.t('users.tab.sso')}</Button>
			</li>
			{#if isAdmin}
			<li>
				<Button
					variant="ghost"
					size="sm"
					class="h-auto w-full justify-start rounded-lg px-2.5 py-1.5 text-left text-sm {activeTab === 'sessions'
						? 'bg-accent font-medium text-foreground'
						: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}"
					aria-current={activeTab === 'sessions' ? 'page' : undefined}
					onclick={() => { activeTab = 'sessions'; void loadSessions(); }}
				>{i18n.t('users.tab.sessions')}</Button>
			</li>
			{/if}
		</ul>
	</nav>
	<div class="min-w-0">
{#if activeTab === 'users'}

<h2 class="mb-3 text-xl font-semibold">{i18n.t('users.webuiUsers.title')}</h2>
<p class="mb-4 text-sm text-muted-foreground">
	{i18n.t('users.webuiUsers.help')}
</p>

<div class="mb-4">
	<Button size="sm" onclick={() => showCreate = !showCreate}>
		{showCreate ? i18n.t('common.cancel') : i18n.t('users.webuiUsers.create')}
	</Button>
</div>

{#if showCreate}
	<Card class="mb-6 max-w-md">
		<CardContent class="pt-6">
			<h3 class="mb-4 text-lg font-semibold">{i18n.t('users.newUser.title')}</h3>
			{@const newUserPwTooShort = !!newPassword && newPassword.length < 8}
			{@const newUserPwMismatch = !!newPasswordConfirm && newPassword !== newPasswordConfirm}
			<div class="mb-4">
				<Label for="new-username">{i18n.t('login.username')} {#if !newUsername && createUserTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('users.required')}</span>{/if}</Label>
				<Input id="new-username" bind:value={newUsername} placeholder="johndoe" autocomplete="off" class="mt-1 {requiredFieldCls(!newUsername, createUserTried)}" />
			</div>
			<div class="mb-4">
				<Label for="new-password">{i18n.t('login.password')} {#if !newPassword && createUserTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('users.required')}</span>{/if}</Label>
				<Input id="new-password" type="password" bind:value={newPassword} placeholder={i18n.t('users.placeholder.passwordMin')} autocomplete="new-password" class="mt-1 {requiredFieldCls(!newPassword, createUserTried) || requiredFieldCls(newUserPwTooShort)}" />
				{#if newUserPwTooShort}
					<span class="mt-1 block text-xs text-destructive-foreground">{i18n.t('users.error.passwordTooShort')}</span>
				{/if}
			</div>
			<div class="mb-4">
				<Label for="new-password-confirm">{i18n.t('users.confirmPassword')} {#if !newPasswordConfirm && createUserTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('users.required')}</span>{/if}</Label>
				<Input id="new-password-confirm" type="password" bind:value={newPasswordConfirm} autocomplete="new-password" class="mt-1 {requiredFieldCls(!newPasswordConfirm, createUserTried) || requiredFieldCls(newUserPwMismatch)}" />
				{#if newUserPwMismatch}
					<span class="mt-1 block text-xs text-destructive-foreground">{i18n.t('users.error.passwordMismatch')}</span>
				{/if}
			</div>
			<div class="mb-4">
				<Label for="new-role">{i18n.t('users.role')}</Label>
				<select id="new-role" bind:value={newRole} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
					<option value="readonly">{i18n.t('users.role.readonly')}</option>
					<option value="admin">{i18n.t('users.role.admin')}</option>
					<option value="operator">{i18n.t('users.role.operator')}</option>
					<option value="user">{i18n.t('users.role.userPortal')}</option>
				</select>
				<span class="mt-1 block text-xs text-muted-foreground">{newRoleDescription}</span>
			</div>
			{#if newRole === 'user'}
				<div class="mb-4">
					<Label for="new-file-principal">{i18n.t('users.filePrincipal')} {#if !newFilePrincipal.trim() && createUserTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('users.required')}</span>{/if}</Label>
					<Input id="new-file-principal" list="file-principal-options" bind:value={newFilePrincipal} placeholder={i18n.t('users.filePrincipal.placeholder')} autocomplete="off" aria-invalid={!!newFilePrincipalError && (!!newFilePrincipal.trim() || createUserTried) ? 'true' : undefined} aria-describedby="new-file-principal-help" class="mt-1 {requiredFieldCls(!newFilePrincipal.trim(), createUserTried) || requiredFieldCls(!!newFilePrincipal.trim() && !!newFilePrincipalError)}" />
					<datalist id="file-principal-options">
						{#each systemUsers as systemUser (systemUser.username)}
							<option value={systemUser.username}>{i18n.t('users.filePrincipal.localSmbUser', { name: systemUser.username })}</option>
						{/each}
					</datalist>
					{#if newFilePrincipalError && (newFilePrincipal.trim() || createUserTried)}
						<span id="new-file-principal-help" class="mt-1 block text-xs text-destructive-foreground">{newFilePrincipalError}</span>
					{:else}
						<span id="new-file-principal-help" class="mt-1 block text-xs text-muted-foreground">{i18n.t('users.filePrincipal.help')}</span>
					{/if}
				</div>
			{/if}
			<!-- Stays enabled; createUser validates and triggers the amber
			     decoration on a missing-field click. -->
			<Button onclick={createUser}>{i18n.t('common.create')}</Button>
		</CardContent>
	</Card>
{/if}

{#if loading}
	<p class="text-muted-foreground">{i18n.t('users.loading')}</p>
{:else if users.length === 0}
	<p class="text-muted-foreground">{i18n.t('users.emptyUsers')}</p>
{:else}
	<div class="mb-10 rwd-table-wrap">
	<table class="w-full text-sm rwd-table">
		<thead>
			<tr>
				<SortTh label={i18n.t('login.username')} active={userSortKey === 'username'} dir={userSortDir} onclick={() => toggleUserSort('username')} />
				<SortTh label={i18n.t('users.role')} active={userSortKey === 'role'} dir={userSortDir} onclick={() => toggleUserSort('role')} />
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground" data-priority="low">{i18n.t('users.filePrincipal')}</th>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('users.actions')}</th>
			</tr>
		</thead>
		<tbody>
			{#each sortedUsers as user}
				<tr class="border-b border-border">
					<td class="p-3" data-label={i18n.t('login.username')}><strong>{user.username}</strong></td>
					<td class="p-3" data-label={i18n.t('users.role')}>
						<Badge variant="secondary" class={user.role === 'admin' ? 'bg-[var(--tone-indigo-soft)] text-[var(--tone-indigo-ink)]' : user.role === 'operator' ? 'bg-[var(--tone-ochre-soft)] text-[var(--tone-ochre-ink)]' : user.role === 'user' ? 'bg-[var(--tone-sage-soft)] text-[var(--tone-sage-ink)]' : ''}>
							{user.role === 'admin' ? i18n.t('users.role.admin') : user.role === 'operator' ? i18n.t('users.role.operator') : user.role === 'user' ? i18n.t('users.role.user') : i18n.t('users.role.readonly')}
						</Badge>
					</td>
					<td class="p-3 font-mono text-xs text-muted-foreground" data-label={i18n.t('users.filePrincipal')} data-priority="low">{user.role === 'user' ? (user.file_principal ?? i18n.t('users.missing')) : '-'}</td>
					<td class="p-3" data-label={i18n.t('users.actions')}>
						<div class="flex gap-2">
							<Button variant="secondary" size="xs" onclick={() => openUserDetail(user)}>
								{i18n.t('common.details')}
							</Button>
							<Button variant="secondary" size="xs" onclick={() => { pwUser = user.username; pwNew = ''; pwConfirm = ''; }}>
								{i18n.t('users.changePassword')}
							</Button>
							{#if (user.webauthn_credential_count ?? 0) > 0}
								<!-- Admin recovery for the "lost every security key"
									 case. Visible only on rows that actually have
									 keys to reset; the button is a no-op otherwise
									 and clutters the row. Engine enforces admin-
									 only on the server side. -->
								<Button
									variant="secondary"
									size="xs"
									disabled={webauthnResetting === user.username}
									onclick={() => webauthnResetForUser(user)}
									title={i18n.t('users.webauthn.resetTitleAttr')}
								>
									{webauthnResetting === user.username ? i18n.t('users.webauthn.resetting') : i18n.t('users.webauthn.resetKeys', { count: user.webauthn_credential_count ?? 0 })}
								</Button>
							{/if}
							{#if !(user.role === 'admin' && users.filter(u => u.role === 'admin').length === 1)}
								<Button variant="destructive" size="xs" onclick={() => deleteUser(user.username)}>{i18n.t('common.delete')}</Button>
							{/if}
						</div>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
	</div>
{/if}


<!-- System Users -->
<h2 class="mb-3 text-xl font-semibold">{i18n.t('users.systemUsers.title')}</h2>
<p class="mb-4 text-sm text-muted-foreground">
	{i18n.t('users.systemUsers.help')}
</p>
{#if !canMutateSmbIdentities}
	<p class="mb-4 text-sm text-warning-foreground">{i18n.t('users.systemUsers.noPermission')}</p>
{/if}

<div class="mb-4">
	<Button size="sm" onclick={() => showCreateSystemUser = !showCreateSystemUser} disabled={!canMutateSmbIdentities}>
		{showCreateSystemUser ? i18n.t('common.cancel') : i18n.t('users.systemUsers.create')}
	</Button>
</div>

{#if showCreateSystemUser}
	<Card class="mb-6 max-w-md">
		<CardContent class="pt-6">
			<h3 class="mb-4 text-lg font-semibold">{i18n.t('users.systemUsers.newTitle')}</h3>
			<div class="mb-4">
				<Label for="sys-username">{i18n.t('login.username')}</Label>
				<Input id="sys-username" bind:value={newSysUsername} placeholder="nasty-csi" autocomplete="off" class="mt-1" />
			</div>
			<div class="mb-4">
				<Label for="sys-password">{i18n.t('login.password')}</Label>
				<Input id="sys-password" type="password" bind:value={newSysPassword} autocomplete="new-password" class="mt-1" />
			</div>
			<div class="mb-4">
				<Label for="sys-password-confirm">{i18n.t('users.confirmPassword')}</Label>
				<Input id="sys-password-confirm" type="password" bind:value={newSysPasswordConfirm} autocomplete="new-password" class="mt-1" />
				{#if newSysPasswordConfirm && newSysPassword !== newSysPasswordConfirm}
					<span class="mt-1 block text-xs text-destructive-foreground">{i18n.t('users.error.passwordMismatch')}</span>
				{/if}
			</div>
			{#if groups.length > 0}
				<div class="mb-4">
					<h4 class="mb-2 text-sm font-medium">{i18n.t('users.systemUsers.addToGroups')}</h4>
					<div class="flex flex-wrap gap-2">
						{#each groups as group}
							<label class="flex items-center gap-1.5 text-sm cursor-pointer rounded border border-border px-2 py-1 hover:bg-muted/30">
								<input type="checkbox" class="rounded border-input"
									onchange={(e) => {
										const checked = (e.target as HTMLInputElement).checked;
										if (checked) newSysGroups = [...newSysGroups, group.name];
										else newSysGroups = newSysGroups.filter(g => g !== group.name);
									}}
									checked={newSysGroups.includes(group.name)}
								/>
								{group.name}
							</label>
						{/each}
					</div>
				</div>
			{/if}
			<Button onclick={createSystemUser} disabled={!canMutateSmbIdentities || creatingSysUser || !newSysUsername || !newSysPassword || newSysPassword !== newSysPasswordConfirm}>
				{creatingSysUser ? i18n.t('users.creating') : i18n.t('common.create')}
			</Button>
		</CardContent>
	</Card>
{/if}

{#if !loading}
	{#if systemUsers.length === 0}
		<p class="text-sm text-muted-foreground">{i18n.t('users.systemUsers.empty')}</p>
	{:else}
		<table class="w-full text-sm">
			<thead>
				<tr>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('login.username')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('users.uid')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('users.access')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('users.actions')}</th>
				</tr>
			</thead>
			<tbody>
				{#each systemUsers as user}
					{@const userGroups = groups.filter(g => g.members.includes(user.username))}
					<tr class="border-b border-border cursor-pointer hover:bg-muted/20" onclick={() => expandedUser = expandedUser === user.username ? null : user.username}>
						<td class="p-3 font-mono text-xs"><strong>{user.username}</strong></td>
						<td class="p-3 text-xs text-muted-foreground">{user.uid}</td>
						<td class="p-3">
							<Badge variant="secondary" class="bg-info/15 text-info-foreground">SMB</Badge>
							{#each userGroups as g}
								<Badge variant="secondary" class="ml-1 text-xs">@{g.name}</Badge>
							{/each}
						</td>
						<td class="p-3" onclick={(e) => e.stopPropagation()}>
							<div class="flex gap-2">
								<Button variant="secondary" size="xs" onclick={() => { sysPwUser = user.username; sysPwNew = ''; sysPwConfirm = ''; }} disabled={!canMutateSmbIdentities}>
									{i18n.t('users.changePassword')}
								</Button>
								<Button variant="destructive" size="xs" onclick={() => deleteSystemUser(user.username)} disabled={!canMutateSmbIdentities}>{i18n.t('common.delete')}</Button>
							</div>
						</td>
					</tr>
					{#if expandedUser === user.username && groups.length > 0}
						<tr class="border-b border-border bg-muted/20">
							<td colspan="4" class="p-3">
								<span class="text-xs font-medium text-muted-foreground">{i18n.t('users.groupsLabel')}</span>
								<div class="mt-1 flex flex-wrap gap-2">
									{#each groups as group}
										{@const isMember = group.members.includes(user.username)}
										<label class="flex items-center gap-1.5 text-sm cursor-pointer rounded border px-2 py-1 transition-colors {isMember ? 'border-info/40 bg-info/10' : 'border-border hover:bg-muted/30'}">
											<input type="checkbox" class="rounded border-input"
												checked={isMember}
												disabled={!canMutateSmbIdentities}
												onchange={async (e) => {
													if (isMember) {
														// Removing membership via a checkbox toggle is
														// easy to misclick. Confirm before yanking the
														// user out of an SMB group — depending on the
														// share's valid_users list, this can sever
														// their access entirely.
														if (!await confirm(
															i18n.t('users.confirm.removeMemberTitle', { user: user.username, group: group.name }),
															i18n.t('users.confirm.removeMemberBody', { group: group.name }),
														)) {
															// Operator canceled — revert the checkbox
															// (Svelte's onchange already flipped it).
															(e.currentTarget as HTMLInputElement).checked = true;
															return;
														}
														await withToast(() => client.call('smb.group.remove_member', { group: group.name, user: user.username }), i18n.t('users.toast.removedFromGroup', { group: group.name }));
													} else {
														await withToast(() => client.call('smb.group.add_member', { group: group.name, user: user.username }), i18n.t('users.toast.addedToGroup', { group: group.name }));
													}
													await refresh();
												}}
											/>
											{group.name}
										</label>
									{/each}
								</div>
							</td>
						</tr>
					{/if}
				{/each}
			</tbody>
		</table>
	{/if}
{/if}

<!-- Change System User Password Dialog -->
<Dialog.Root open={sysPwUser !== null} onOpenChange={(open) => { if (!open) sysPwUser = null; }}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{i18n.t('users.changePasswordFor', { username: sysPwUser ?? '' })}</Dialog.Title>
		</Dialog.Header>
		{@const sysPwMismatch = !!sysPwConfirm && sysPwNew !== sysPwConfirm}
		<div class="mb-4">
			<Label for="sys-pw-new">{i18n.t('users.newPassword')} {#if !sysPwNew && sysPwTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('users.required')}</span>{/if}</Label>
			<Input id="sys-pw-new" type="password" bind:value={sysPwNew} autocomplete="new-password" class="mt-1 {requiredFieldCls(!sysPwNew, sysPwTried)}" />
		</div>
		<div class="mb-4">
			<Label for="sys-pw-confirm">{i18n.t('users.confirmPassword')} {#if !sysPwConfirm && sysPwTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('users.required')}</span>{/if}</Label>
			<Input id="sys-pw-confirm" type="password" bind:value={sysPwConfirm} autocomplete="new-password" class="mt-1 {requiredFieldCls(!sysPwConfirm, sysPwTried) || requiredFieldCls(sysPwMismatch)}" />
			{#if sysPwMismatch}
				<span class="mt-1 block text-xs text-destructive-foreground">{i18n.t('users.error.passwordMismatch')}</span>
			{/if}
		</div>
		<Dialog.Footer>
			<Button size="sm" onclick={changeSysPassword} disabled={!canMutateSmbIdentities}>
				{i18n.t('users.changePassword')}
			</Button>
			<Button variant="secondary" size="sm" onclick={() => sysPwUser = null}>{i18n.t('common.cancel')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<!-- Groups -->
<h2 class="mb-3 text-xl font-semibold">{i18n.t('users.groups.title')}</h2>
<p class="mb-4 text-sm text-muted-foreground">
	{i18n.t('users.groups.helpBefore')} <code>@groupname</code> {i18n.t('users.groups.helpAfter')}
</p>

<div class="mb-4">
	<Button size="sm" onclick={() => showCreateGroup = !showCreateGroup} disabled={!canMutateSmbIdentities}>
		{showCreateGroup ? i18n.t('common.cancel') : i18n.t('users.groups.create')}
	</Button>
</div>

{#if showCreateGroup}
	<Card class="mb-4 max-w-md">
		<CardContent class="pt-4 space-y-3">
			<div>
				<Label for="group-name">{i18n.t('users.groups.name')} {#if !newGroupName.trim() && newGroupTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('users.required')}</span>{/if}</Label>
				<Input id="group-name" bind:value={newGroupName} placeholder={i18n.t('users.groups.namePlaceholder')} class="mt-1 {requiredFieldCls(!newGroupName.trim(), newGroupTried)}" />
			</div>
			<Button size="sm" onclick={createGroup} disabled={!canMutateSmbIdentities}>{i18n.t('common.create')}</Button>
		</CardContent>
	</Card>
{/if}

{#if groups.length === 0 && !showCreateGroup}
	<p class="mb-6 text-sm text-muted-foreground">{i18n.t('users.groups.empty')}</p>
{:else if groups.length > 0}
	<table class="mb-6 w-full text-sm">
		<thead>
			<tr>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('users.groups.name')}</th>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('users.groups.gid')}</th>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('users.groups.members')}</th>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('users.actions')}</th>
			</tr>
		</thead>
		<tbody>
			{#each groups as group}
				<tr class="border-b border-border cursor-pointer hover:bg-muted/20" onclick={() => expandedGroup = expandedGroup === group.name ? null : group.name}>
					<td class="p-3 font-mono text-xs"><strong>{group.name}</strong></td>
					<td class="p-3 text-xs text-muted-foreground">{group.gid}</td>
					<td class="p-3">
						{#if group.members.length > 0}
							{#each group.members as member}
								<Badge variant="secondary" class="mr-1 text-xs">{member}</Badge>
							{/each}
						{:else}
							<span class="text-xs text-muted-foreground">{i18n.t('users.groups.noMembers')}</span>
						{/if}
					</td>
					<td class="p-3" onclick={(e) => e.stopPropagation()}>
						<Button variant="destructive" size="xs" onclick={() => deleteGroup(group.name)} disabled={!canMutateSmbIdentities}>{i18n.t('common.delete')}</Button>
					</td>
				</tr>
				{#if expandedGroup === group.name}
					<tr class="border-b border-border bg-muted/20">
						<td colspan="4" class="p-3">
							<span class="text-xs font-medium text-muted-foreground">{i18n.t('users.groups.membersLabel')}</span>
							{#if group.members.length > 0}
								<div class="mt-1 flex flex-wrap gap-2 mb-3">
									{#each group.members as member}
										<span class="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs">
											{member}
											<button class="ml-1 text-muted-foreground hover:text-destructive-foreground disabled:cursor-not-allowed disabled:opacity-50" onclick={() => removeMember(group.name, member)} title={i18n.t('common.remove')} disabled={!canMutateSmbIdentities}>&times;</button>
										</span>
									{/each}
								</div>
							{:else}
								<p class="mt-1 mb-3 text-xs text-muted-foreground">{i18n.t('users.groups.noMembersYet')}</p>
							{/if}
							{#if addMemberGroup === group.name}
								<div class="flex items-center gap-2">
									<select bind:value={addMemberUser} class="h-8 rounded-md border border-input bg-transparent px-2 text-sm">
										<option value="">{i18n.t('users.groups.selectUser')}</option>
										{#each systemUsers.filter(u => !group.members.includes(u.username)) as user}
											<option value={user.username}>{user.username}</option>
										{/each}
									</select>
									<Button size="xs" onclick={addMember} disabled={!canMutateSmbIdentities || !addMemberUser}>{i18n.t('users.action.add')}</Button>
									<Button size="xs" variant="secondary" onclick={() => addMemberGroup = null}>{i18n.t('common.cancel')}</Button>
								</div>
							{:else}
								<Button size="xs" variant="secondary" onclick={() => addMemberGroup = group.name} disabled={!canMutateSmbIdentities}>{i18n.t('users.groups.addMember')}</Button>
							{/if}
						</td>
					</tr>
				{/if}
			{/each}
		</tbody>
	</table>
{/if}

<!-- Change Password Dialog -->
<Dialog.Root open={pwUser !== null} onOpenChange={(open) => { if (!open) pwUser = null; }}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{i18n.t('users.changePasswordFor', { username: pwUser ?? '' })}</Dialog.Title>
		</Dialog.Header>
		{@const pwTooShort = !!pwNew && pwNew.length < 8}
		{@const pwMismatch = !!pwConfirm && pwNew !== pwConfirm}
		<div class="mb-4">
			<Label for="pw-new">{i18n.t('users.newPassword')} {#if !pwNew && changePwTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('users.required')}</span>{/if}</Label>
			<Input id="pw-new" type="password" bind:value={pwNew} placeholder={i18n.t('users.placeholder.passwordMin')} autocomplete="new-password" class="mt-1 {requiredFieldCls(!pwNew, changePwTried) || requiredFieldCls(pwTooShort)}" />
			{#if pwTooShort}
				<span class="mt-1 block text-xs text-destructive-foreground">{i18n.t('users.error.passwordTooShort')}</span>
			{/if}
		</div>
		<div class="mb-4">
			<Label for="pw-confirm">{i18n.t('users.confirmPassword')} {#if !pwConfirm && changePwTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('users.required')}</span>{/if}</Label>
			<Input id="pw-confirm" type="password" bind:value={pwConfirm} autocomplete="new-password" class="mt-1 {requiredFieldCls(!pwConfirm, changePwTried) || requiredFieldCls(pwMismatch)}" />
			{#if pwMismatch}
				<span class="mt-1 block text-xs text-destructive-foreground">{i18n.t('users.error.passwordMismatch')}</span>
			{/if}
		</div>
		<Dialog.Footer>
			<Button size="sm" onclick={changePassword}>
				{i18n.t('users.changePassword')}
			</Button>
			<Button variant="secondary" size="sm" onclick={() => pwUser = null}>{i18n.t('common.cancel')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

{:else if activeTab === 'tokens'}

<!-- API Tokens (admin-managed long-lived credentials) -->
<h2 class="mb-3 text-xl font-semibold">{i18n.t('users.tokens.title')}</h2>
<div class="mb-4 flex items-center gap-3">
	<Button size="sm" onclick={() => showCreateToken = !showCreateToken}>
		{showCreateToken ? i18n.t('common.cancel') : i18n.t('users.tokens.create')}
	</Button>
</div>
<p class="mb-4 text-sm text-muted-foreground">{i18n.t('users.tokens.help')}</p>

{#if showCreateToken}
	<Card class="mb-6 max-w-md">
		<CardContent class="pt-6">
			<h3 class="mb-4 text-lg font-semibold">{i18n.t('users.tokens.newTitle')}</h3>
			<div class="mb-4">
				<Label for="token-name">{i18n.t('users.tokens.name')} {#if !newTokenName && newTokenTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('users.required')}</span>{/if}</Label>
				<Input id="token-name" bind:value={newTokenName} placeholder={i18n.t('users.tokens.namePlaceholder')} autocomplete="off" class="mt-1 {requiredFieldCls(!newTokenName, newTokenTried)}" />
			</div>
			<div class="mb-4">
				<Label for="token-role">{i18n.t('users.role')}</Label>
				<select id="token-role" bind:value={newTokenRole} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
					<option value="operator">{i18n.t('users.tokens.roleOperator')}</option>
					<option value="readonly">{i18n.t('users.role.readonly')}</option>
					<option value="admin">{i18n.t('users.role.admin')}</option>
				</select>
			</div>
			<div class="mb-4">
				<Label for="token-fs">{i18n.t('users.tokens.fsRestriction')}</Label>
				<select id="token-fs" bind:value={newTokenFs} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
					<option value="">{i18n.t('users.tokens.allFilesystems')}</option>
					{#each filesystems as fs}
						<option value={fs.name}>{fs.name}</option>
					{/each}
				</select>
				<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('users.tokens.fsHelp')}</span>
			</div>
			<div class="mb-4">
				<Label for="token-expiry">{i18n.t('users.tokens.expiration')}</Label>
				<select id="token-expiry" bind:value={newTokenExpiry} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
					<option value="">{i18n.t('users.tokens.never')}</option>
					<option value="86400">{i18n.t('users.tokens.oneDay')}</option>
					<option value="604800">{i18n.t('users.tokens.sevenDays')}</option>
					<option value="2592000">{i18n.t('users.tokens.thirtyDays')}</option>
					<option value="7776000">{i18n.t('users.tokens.ninetyDays')}</option>
					<option value="31536000">{i18n.t('users.tokens.oneYear')}</option>
				</select>
			</div>
			<div class="mb-4">
				<Label for="token-ips">{i18n.t('users.tokens.allowedIps')}</Label>
				<Input id="token-ips" bind:value={newTokenAllowedIPs} placeholder={i18n.t('users.tokens.allowedIpsPlaceholder')} autocomplete="off" class="mt-1" />
				<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('users.tokens.allowedIpsHelp')}</span>
			</div>
			<Button onclick={createToken}>{i18n.t('users.tokens.create')}</Button>
		</CardContent>
	</Card>
{/if}

{#if !loading}
	{#if apiTokens.length === 0}
		<p class="mb-10 text-sm text-muted-foreground">{i18n.t('users.tokens.empty')}</p>
	{:else}
		<div class="mb-10 rwd-table-wrap">
		<table class="w-full text-sm rwd-table">
			<thead>
				<tr>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('users.tokens.name')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('users.role')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground" data-priority="low">{i18n.t('users.tokens.filesystem')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground" data-priority="low">{i18n.t('users.tokens.created')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('users.tokens.expires')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground" data-priority="low">{i18n.t('users.tokens.allowedIps')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('users.actions')}</th>
				</tr>
			</thead>
			<tbody>
				{#each apiTokens as token}
					<tr class="border-b border-border">
						<td class="p-3 font-mono text-xs" data-label={i18n.t('users.tokens.name')}>{token.name}</td>
						<td class="p-3" data-label={i18n.t('users.role')}>
							<Badge variant="secondary" class={token.role === 'admin' ? 'bg-[var(--tone-indigo-soft)] text-[var(--tone-indigo-ink)]' : token.role === 'operator' ? 'bg-[var(--tone-ochre-soft)] text-[var(--tone-ochre-ink)]' : ''}>
								{token.role === 'admin' ? i18n.t('users.role.admin') : token.role === 'operator' ? i18n.t('users.role.operator') : i18n.t('users.role.readonly')}
							</Badge>
						</td>
						<td class="p-3 font-mono text-xs text-muted-foreground" data-label={i18n.t('users.tokens.filesystem')} data-priority="low">{token.filesystem ?? '—'}</td>
						<td class="p-3 text-xs text-muted-foreground" data-label={i18n.t('users.tokens.created')} data-priority="low">{formatDate(token.created_at * 1000)}</td>
						<td class="p-3 text-xs {token.expires_at && token.expires_at * 1000 < Date.now() ? 'text-destructive-foreground' : 'text-muted-foreground'}" data-label={i18n.t('users.tokens.expires')}>
							{token.expires_at ? formatDate(token.expires_at * 1000) : '—'}
						</td>
						<td class="p-3 font-mono text-xs text-muted-foreground" data-label={i18n.t('users.tokens.allowedIps')} data-priority="low">
							{token.allowed_ips?.length ? token.allowed_ips.join(', ') : i18n.t('users.tokens.anyIp')}
						</td>
						<td class="p-3" data-label={i18n.t('users.actions')}>
							<Button variant="destructive" size="xs" onclick={() => deleteToken(token.id, token.name)}>{i18n.t('users.tokens.revoke')}</Button>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
		</div>
	{/if}
{/if}

<!-- New Token Created Dialog -->
<Dialog.Root open={createdToken !== null} onOpenChange={(open) => { if (!open) createdToken = null; }}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{i18n.t('users.tokens.createdTitle')}</Dialog.Title>
		</Dialog.Header>
		<p class="mb-3 text-sm text-muted-foreground">
			{i18n.t('users.tokens.createdHelp')}
		</p>
		{#if createdToken}
			<div class="mb-4 rounded-lg border border-border bg-secondary p-3">
				<p class="mb-1 text-xs text-muted-foreground">{i18n.t('users.tokens.tokenFor', { name: createdToken.name })}</p>
				<code class="break-all text-xs">{createdToken.token}</code>
			</div>
		{/if}
		<Dialog.Footer>
			<Button size="sm" onclick={copyToken}>{tokenCopied ? i18n.t('users.tokens.copied') : i18n.t('users.tokens.copy')}</Button>
			<Button variant="secondary" size="sm" onclick={() => createdToken = null}>{i18n.t('common.close')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<!-- Security Keys (current user, self-managed WebAuthn credentials) -->
<h2 class="mb-3 text-xl font-semibold">{i18n.t('users.webauthn.title')}</h2>
<p class="mb-4 text-sm text-muted-foreground">
	{i18n.t('users.webauthn.help')}
</p>

{#if !webauthnBrowserSupported}
	<div class="mb-3 rounded border border-warning/40 bg-warning/40 px-3 py-2 text-xs text-warning-foreground">
		{i18n.t('users.webauthn.browserUnsupported')}
	</div>
{:else if webauthnOriginBlocker}
	<!-- Origin precheck — browser refuses `credentials.create` on
		 origins that can't satisfy the engine's pinned RP ID (IPs,
		 plain http://, hostname ≠ rp_id). Surface the real cause
		 inline so the operator switches origins instead of typing
		 a label and hitting a cryptic toast. -->
	<div class="mb-3 rounded border border-warning/40 bg-warning/40 px-3 py-2 text-xs text-warning-foreground">
		<strong>{i18n.t('users.webauthn.originBlocked')}</strong>
		<div class="mt-1">{webauthnOriginBlocker}</div>
	</div>
{/if}

<div class="mb-4">
	{#if !webauthnShowAdd && webauthnCanRegister}
		<Button size="sm" onclick={() => (webauthnShowAdd = true)}>
			<Plus size={14} />
			{i18n.t('users.webauthn.add')}
		</Button>
	{/if}
</div>

{#if webauthnShowAdd}
	<form onsubmit={webauthnRegister} class="mb-4 rounded border border-border bg-muted/20 p-4">
		<Label class="block text-xs font-medium" for="webauthn-label">
			{i18n.t('users.webauthn.labelField')}
		</Label>
		<Input
			id="webauthn-label"
			bind:value={webauthnLabel}
			placeholder={i18n.t('users.webauthn.labelPlaceholder')}
			class="mt-1"
			disabled={webauthnRegistering}
			maxlength={128}
			autocomplete="off"
		/>
		{#if webauthnRegisterError}
			<!-- Engine-side errors that the operator needs to see in
				 context: the fallback-factor refusal, label-too-long,
				 in-flight cap, etc. Toast wouldn't give them room to be
				 useful. -->
			<div class="mt-3 rounded border border-warning/40 bg-warning/40 px-3 py-2 text-xs text-warning-foreground">
				{webauthnRegisterError}
			</div>
		{/if}
		<div class="mt-3 flex gap-2">
			<Button type="submit" size="sm" disabled={webauthnRegistering || !webauthnLabel.trim()}>
				{#if webauthnRegistering}{i18n.t('users.webauthn.tapKey')}{:else}{i18n.t('users.webauthn.register')}{/if}
			</Button>
			<Button
				type="button"
				size="sm"
				variant="secondary"
				disabled={webauthnRegistering}
				onclick={() => {
					webauthnShowAdd = false;
					webauthnLabel = '';
					webauthnRegisterError = null;
				}}
			>
				{i18n.t('common.cancel')}
			</Button>
		</div>
	</form>
{/if}

{#if webauthnCreds.length === 0}
	<p class="text-sm text-muted-foreground">{i18n.t('users.webauthn.empty')}</p>
{:else}
	<table class="w-full text-sm">
		<thead>
			<tr class="text-left text-xs uppercase tracking-wide text-muted-foreground">
				<th class="pb-2 font-medium">{i18n.t('users.webauthn.labelColumn')}</th>
				<th class="pb-2 font-medium">{i18n.t('users.webauthn.addedColumn')}</th>
				<th class="pb-2 text-right font-medium">{i18n.t('users.actions')}</th>
			</tr>
		</thead>
		<tbody>
			{#each webauthnCreds as cred (cred.credential_id)}
				<tr class="border-t border-border/40">
					<td class="py-2"><strong>{cred.label}</strong></td>
					<td class="py-2 text-xs text-muted-foreground">{webauthnFormatDate(cred.created_at)}</td>
					<td class="py-2 text-right">
						<Button
							size="xs"
							variant="ghost"
							disabled={webauthnDeleting === cred.credential_id}
							onclick={() => webauthnDelete(cred)}
							title={i18n.t('users.webauthn.deleteTitleAttr')}
						>
							<Trash2 size={14} />
						</Button>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/if}

{:else if activeTab === 'sso'}

<h2 class="mb-3 text-xl font-semibold">{i18n.t('users.oidc.title')}</h2>
<p class="mb-4 text-sm text-muted-foreground">
	{i18n.t('users.oidc.help')}
</p>

{#if !oidc}
	<p class="text-sm text-muted-foreground">{i18n.t('users.loading')}</p>
{:else}
	<div class="max-w-3xl space-y-4 rounded-lg border border-border p-5">
		<label class="flex items-center gap-3">
			<input type="checkbox" bind:checked={oidc.enabled} />
			<span class="text-sm font-medium">{i18n.t('users.oidc.enable')}</span>
		</label>

		<div>
			<label class="block text-xs font-medium text-muted-foreground" for="oidc-issuer">{i18n.t('users.oidc.issuer')}</label>
			<input
				id="oidc-issuer"
				type="url"
				placeholder="https://auth.example.com"
				class="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
				bind:value={oidc.issuer_url}
			/>
		</div>

		<div class="grid grid-cols-1 gap-4 md:grid-cols-2">
			<div>
				<label class="block text-xs font-medium text-muted-foreground" for="oidc-cid">{i18n.t('users.oidc.clientId')}</label>
				<input
					id="oidc-cid"
					type="text"
					class="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
					bind:value={oidc.client_id}
				/>
			</div>
			<div>
				<label class="block text-xs font-medium text-muted-foreground" for="oidc-csec">
					{i18n.t('users.oidc.clientSecret')} {#if oidcSecretSet}<span class="text-success-foreground">{i18n.t('users.oidc.stored')}</span>{:else}<span class="text-warning-foreground">{i18n.t('users.oidc.unset')}</span>{/if}
				</label>
				<input
					id="oidc-csec"
					type="password"
					placeholder={oidcSecretSet ? i18n.t('users.oidc.secretPlaceholder') : ''}
					class="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
					bind:value={oidcSecretInput}
				/>
			</div>
		</div>

		<div>
			<label class="block text-xs font-medium text-muted-foreground" for="oidc-redir">{i18n.t('users.oidc.redirectUri')}</label>
			<div class="mt-1 flex gap-2">
				<input
					id="oidc-redir"
					type="url"
					class="flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm"
					bind:value={oidc.redirect_uri}
				/>
				<Button size="sm" variant="outline" onclick={() => { if (oidc) oidc.redirect_uri = suggestedRedirectUri(); }}>
					{i18n.t('users.oidc.useOrigin')}
				</Button>
			</div>
			<p class="mt-1 text-xs text-muted-foreground">{i18n.t('users.oidc.redirectHelp')}</p>
		</div>

		<div class="grid grid-cols-1 gap-4 md:grid-cols-2">
			<div>
				<label class="block text-xs font-medium text-muted-foreground" for="oidc-scopes">{i18n.t('users.oidc.scopes')}</label>
				<input
					id="oidc-scopes"
					type="text"
					class="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm font-mono"
					value={oidc.scopes.join(' ')}
					oninput={(e) => { if (oidc) oidc.scopes = (e.currentTarget as HTMLInputElement).value.split(/\s+/).filter(Boolean); }}
				/>
			</div>
			<div>
				<label class="block text-xs font-medium text-muted-foreground" for="oidc-gclaim">{i18n.t('users.oidc.groupsClaim')}</label>
				<input
					id="oidc-gclaim"
					type="text"
					class="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm font-mono"
					bind:value={oidc.groups_claim}
				/>
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('users.oidc.groupsClaimBefore')} <code>realm_access.roles</code>{i18n.t('users.oidc.groupsClaimAfter')}</p>
			</div>
		</div>

		<div>
			<div class="mb-2 flex items-center justify-between">
				<label class="text-xs font-medium text-muted-foreground" for="oidc-rolemap">{i18n.t('users.oidc.roleMappings')}</label>
				<Button size="xs" variant="outline" onclick={addRoleMapping}>{i18n.t('users.oidc.addMapping')}</Button>
			</div>
			<div id="oidc-rolemap" class="space-y-2">
				{#each oidc.role_mappings as mapping, i}
					<div class="flex gap-2">
						<input
							type="text"
							placeholder={i18n.t('users.oidc.groupPlaceholder')}
							class="flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm font-mono"
							bind:value={mapping.group}
						/>
						<select
							class="rounded-md border border-border bg-background px-3 py-2 text-sm"
							bind:value={mapping.role}
						>
							<option value="admin">{i18n.t('users.roleValue.admin')}</option>
							<option value="operator">{i18n.t('users.roleValue.operator')}</option>
							<option value="readonly">{i18n.t('users.roleValue.readonly')}</option>
						</select>
						<Button size="sm" variant="ghost" onclick={() => removeRoleMapping(i)}>×</Button>
					</div>
				{/each}
				{#if oidc.role_mappings.length === 0}
					<p class="text-xs text-muted-foreground italic">{i18n.t('users.oidc.noMappings')}</p>
				{/if}
			</div>
		</div>

		<div>
			<label class="block text-xs font-medium text-muted-foreground" for="oidc-default">{i18n.t('users.oidc.defaultRole')}</label>
			<select
				id="oidc-default"
				class="mt-1 rounded-md border border-border bg-background px-3 py-2 text-sm"
				value={oidc.default_role ?? ''}
				onchange={(e) => { if (oidc) oidc.default_role = (e.currentTarget as HTMLSelectElement).value || null; }}
			>
				<option value="">{i18n.t('users.oidc.denyLogin')}</option>
				<option value="readonly">{i18n.t('users.roleValue.readonly')}</option>
				<option value="operator">{i18n.t('users.roleValue.operator')}</option>
				<option value="admin">{i18n.t('users.roleValue.admin')}</option>
			</select>
		</div>

		<label class="flex items-center gap-3">
			<input type="checkbox" bind:checked={oidc.auto_provision} />
			<span class="text-sm">{i18n.t('users.oidc.autoProvision')}</span>
		</label>

		<div class="flex gap-2 pt-2">
			<Button onclick={saveOidc} disabled={oidcSavingConfig}>
				{oidcSavingConfig ? i18n.t('users.saving') : i18n.t('common.save')}
			</Button>
			<Button variant="outline" onclick={loadOidc} disabled={oidcSavingConfig}>{i18n.t('users.oidc.reset')}</Button>
		</div>
	</div>

	<div class="mt-6 max-w-3xl rounded-lg border border-border p-5">
		<h3 class="mb-2 text-sm font-semibold">{i18n.t('users.oidc.testTitle')}</h3>
		<p class="mb-2 text-xs text-muted-foreground">
			{i18n.t('users.oidc.testHelp')}
		</p>
		<textarea
			class="w-full rounded-md border border-border bg-background px-3 py-2 text-xs font-mono"
			rows="4"
			bind:value={oidcTestSampleClaims}
		></textarea>
		<div class="mt-2 flex items-center gap-3">
			<Button size="sm" variant="outline" onclick={testOidcMapping} disabled={oidcTesting}>
				{oidcTesting ? i18n.t('users.oidc.testing') : i18n.t('users.oidc.runTest')}
			</Button>
			{#if oidcTestResult}
				<span class="text-xs">{oidcTestResult}</span>
			{/if}
		</div>
	</div>
	{/if}
{:else if activeTab === 'sessions'}
	{@const th = 'border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground'}
	{@const td = 'p-3 align-top'}
	<h2 class="mb-3 text-xl font-semibold">{i18n.t('users.sessions.title')}</h2>
	<p class="mb-3 max-w-4xl text-sm text-muted-foreground">{i18n.t('users.sessions.help')}</p>
	<div class="mb-4 max-w-4xl rounded-lg border border-border bg-muted/20 p-3 text-xs text-muted-foreground">
		{i18n.t('users.sessions.restartNote')}
	</div>
	<div class="mb-4 flex flex-wrap items-center gap-3">
		<Button
			size="sm"
			variant="destructive"
			onclick={revokeAllSessions}
			disabled={sessionsLoading || otherSessions(loginSessions).length === 0}
		>{i18n.t('users.sessions.revokeAll')}</Button>
		<span class="max-w-xl text-xs text-muted-foreground">{i18n.t('users.sessions.revokeAllNote')}</span>
	</div>
	{#if !sessionsLoaded}
		<p class="text-muted-foreground">{i18n.t('users.sessions.loading')}</p>
	{:else if sessionsError}
		<p class="text-destructive-foreground">{sessionsError}</p>
	{:else if loginSessions.length === 0}
		<p class="text-muted-foreground">{i18n.t('users.sessions.empty')}</p>
	{:else}
		<div class="overflow-x-auto">
			<div role="table" aria-label={i18n.t('users.sessions.tableLabel')} class="w-full min-w-[56rem] text-sm">
				<div role="row" class="flex border-b-2 border-border">
					<div role="columnheader" class="{th} w-48">{i18n.t('users.sessions.username')}</div>
					<div role="columnheader" class="{th} w-28">{i18n.t('users.role')}</div>
					<div role="columnheader" class="{th} w-44">{i18n.t('users.sessions.created')}</div>
					<div role="columnheader" class="{th} w-44">{i18n.t('users.sessions.expires')}</div>
					<div role="columnheader" class="{th} w-40">{i18n.t('users.sessions.clientIp')}</div>
					<div role="columnheader" class="{th} flex-1">{i18n.t('users.sessions.userAgent')}</div>
					<div role="columnheader" class="{th} w-32">{i18n.t('users.actions')}</div>
				</div>
				{#each sortedSessions as row (row.id)}
					{@const ip = presentField(row.client_ip)}
					{@const agent = presentField(row.user_agent)}
					<div role="row" class="flex items-start border-b border-border {row.current ? 'bg-primary/5' : ''}">
						<div role="cell" class="{td} w-48">
							<div class="flex flex-wrap items-center gap-2">
								<span class="font-medium">{row.username}</span>
								{#if row.current}
									<Badge variant="secondary">{i18n.t('users.sessions.current')}</Badge>
								{/if}
							</div>
						</div>
						<div role="cell" class="{td} w-28 text-xs text-muted-foreground">{roleLabel(row.role)}</div>
						<div role="cell" class="{td} w-44 text-xs text-muted-foreground">{formatDateTime(row.created_at * 1000)}</div>
						<div role="cell" class="{td} w-44 text-xs text-muted-foreground">{formatDateTime(row.expires_at * 1000)}</div>
						<div role="cell" class="{td} w-40 font-mono text-xs">
							{ip.present ? ip.value : i18n.t('users.sessions.notRecorded')}
						</div>
						<div role="cell" class="{td} flex-1 text-xs text-muted-foreground">
							{agent.present ? agent.value : i18n.t('users.sessions.notRecorded')}
						</div>
						<div role="cell" class="{td} w-32">
							<Button variant="destructive" size="xs" onclick={() => revokeSession(row)} disabled={sessionsLoading}>
								{i18n.t('users.sessions.revoke')}
							</Button>
						</div>
					</div>
				{/each}
			</div>
		</div>
	{/if}
{/if}
	</div>
</div>
