<script lang="ts">
	/**
	 * UserDetailDrawer (v3.4 R190) — a per-user detail panel for the Users
	 * page. Presentational: the page keeps ownership of the selected user,
	 * password/reset/delete dialogs, sessions RPC and every mutation; this
	 * drawer only shows real reported fields and invokes existing callbacks.
	 */
	import { Drawer } from '$lib/components/ui/drawer';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatDateTime } from '$lib/format';
	import type { UserInfo, UserRole } from '$lib/types';
	import type { LoginSessionInfo } from '$lib/sessions';

	let {
		open,
		user,
		canDelete,
		deletingBusy = false,
		resettingKeys = false,
		canManageSessions,
		sessions,
		sessionsLoading,
		sessionsError,
		sessionsLoaded,
		onClose,
		onChangePassword,
		onResetKeys,
		onDeleteUser,
		onRevokeSession
	}: {
		open: boolean;
		user: UserInfo | null;
		canDelete: boolean;
		deletingBusy?: boolean;
		resettingKeys?: boolean;
		canManageSessions: boolean;
		sessions: LoginSessionInfo[];
		sessionsLoading: boolean;
		sessionsError: string | null;
		sessionsLoaded: boolean;
		onClose: () => void;
		onChangePassword: (user: UserInfo) => void;
		onResetKeys: (user: UserInfo) => void;
		onDeleteUser: (user: UserInfo) => void;
		onRevokeSession: (session: LoginSessionInfo) => void;
	} = $props();

	function roleLabel(role: UserRole): string {
		return role === 'admin'
			? i18n.t('users.role.admin')
			: role === 'operator'
				? i18n.t('users.role.operator')
				: role === 'user'
					? i18n.t('users.role.userPortal')
					: i18n.t('users.role.readonly');
	}

	function roleDescription(role: UserRole): string {
		return role === 'admin'
			? i18n.t('users.roleDesc.admin')
			: role === 'operator'
				? i18n.t('users.roleDesc.operator')
				: role === 'user'
					? i18n.t('users.roleDesc.user')
					: i18n.t('users.roleDesc.readonly');
	}

	const userSessions = $derived(
		user ? sessions.filter((session) => session.username === user.username) : []
	);
</script>

<Drawer
	bind:open
	title={user ? i18n.t('users.detail.title', { username: user.username }) : i18n.t('users.detail.titleFallback')}
	description={i18n.t('users.detail.description')}
	onOpenChange={(next) => {
		if (!next) onClose();
	}}
>
	{#if user}
		<div class="space-y-4" data-user-detail={user.username}>
			<dl class="grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
				<dt class="text-muted-foreground">{i18n.t('login.username')}</dt>
				<dd class="font-semibold">{user.username}</dd>

				<dt class="text-muted-foreground">{i18n.t('users.role')}</dt>
				<dd class="space-y-1">
					<Badge variant="secondary">{roleLabel(user.role)}</Badge>
					<p class="text-xs text-muted-foreground">{roleDescription(user.role)}</p>
				</dd>

				<dt class="text-muted-foreground">{i18n.t('users.filePrincipal')}</dt>
				<dd class="font-mono text-xs">
					{#if user.role === 'user'}
						{user.file_principal ?? i18n.t('users.missing')}
					{:else}
						<span class="font-sans text-muted-foreground">{i18n.t('users.detail.filePrincipalNotApplicable')}</span>
					{/if}
				</dd>

				<dt class="text-muted-foreground">{i18n.t('users.detail.securityKeys')}</dt>
				<dd>
					{#if (user.webauthn_credential_count ?? 0) > 0}
						{i18n.t('users.detail.keyCount', { count: user.webauthn_credential_count ?? 0 })}
					{:else}
						<span class="text-muted-foreground">{i18n.t('users.detail.keysNone')}</span>
					{/if}
				</dd>
			</dl>

			<div class="space-y-2 rounded-lg border border-border p-3">
				<h3 class="text-sm font-semibold">{i18n.t('users.detail.actions')}</h3>
				<div class="flex flex-wrap gap-2">
					<Button size="sm" variant="secondary" onclick={() => onChangePassword(user)}>
						{i18n.t('users.changePassword')}
					</Button>
					{#if (user.webauthn_credential_count ?? 0) > 0}
						<Button size="sm" variant="secondary" disabled={resettingKeys} onclick={() => onResetKeys(user)}>
							{resettingKeys
								? i18n.t('users.webauthn.resetting')
								: i18n.t('users.webauthn.resetKeys', { count: user.webauthn_credential_count ?? 0 })}
						</Button>
					{/if}
					{#if canDelete}
						<Button size="sm" variant="destructive" disabled={deletingBusy} onclick={() => onDeleteUser(user)}>
							{i18n.t('common.delete')}
						</Button>
					{:else}
						<p class="text-xs text-muted-foreground">{i18n.t('users.detail.lastAdminNote')}</p>
					{/if}
				</div>
			</div>

			{#if canManageSessions}
				<div class="rounded-lg border border-border p-3">
					<h3 class="text-sm font-semibold">{i18n.t('users.detail.sessions')}</h3>
					<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('users.detail.sessionsHint')}</p>
					{#if !sessionsLoaded || sessionsLoading}
						<p class="mt-2 text-xs text-muted-foreground" role="status">{i18n.t('users.sessions.loading')}</p>
					{:else if sessionsError}
						<p class="mt-2 text-xs text-destructive-foreground" role="alert">{sessionsError}</p>
					{:else if userSessions.length === 0}
						<p class="mt-2 text-xs text-muted-foreground">{i18n.t('users.detail.noSessions')}</p>
					{:else}
						<ul class="mt-2 space-y-2">
							{#each userSessions as session (session.id)}
								<li class="rounded-md border border-border/70 p-2 text-xs" data-user-session={session.id}>
									<div class="flex flex-wrap items-center gap-2">
										<span class="font-medium">{roleLabel(session.role)}</span>
										{#if session.current}
											<Badge variant="secondary">{i18n.t('users.sessions.current')}</Badge>
										{/if}
										<Button
											size="xs"
											variant="destructive"
											class="ml-auto"
											disabled={sessionsLoading}
											onclick={() => onRevokeSession(session)}>
											{i18n.t('users.sessions.revoke')}
										</Button>
									</div>
									<div class="mt-1 text-muted-foreground">
										{i18n.t('users.sessions.created')}: {formatDateTime(session.created_at * 1000)}
									</div>
									<div class="text-muted-foreground">
										{i18n.t('users.sessions.expires')}: {formatDateTime(session.expires_at * 1000)}
									</div>
									<div class="font-mono text-muted-foreground">
										{i18n.t('users.sessions.clientIp')}: {session.client_ip || i18n.t('users.sessions.notRecorded')}
									</div>
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			{/if}
		</div>
	{/if}
</Drawer>
