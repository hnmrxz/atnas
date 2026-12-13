<script lang="ts">
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import type { UserRole } from '$lib/types';

	/**
	 * Step 2 — the account you are already signed in as.
	 *
	 * Safety: this component can only ever change the password of the session's
	 * OWN account. There is no username field, the parent passes the name read
	 * from `auth.me`, and the form is shown only when the engine itself flagged
	 * this session with `must_change_password`. That is self-service, not a way
	 * to take over another account or an existing install.
	 */
	let {
		username = null,
		role = null,
		scoped = false,
		adminCount = null,
		mustChangePassword = false,
		pending = false,
		error = '',
		changed = false,
		onSetPassword = undefined
	}: {
		username?: string | null;
		role?: UserRole | null;
		scoped?: boolean;
		adminCount?: number | null;
		mustChangePassword?: boolean;
		pending?: boolean;
		error?: string;
		changed?: boolean;
		onSetPassword?: (newPassword: string) => void;
	} = $props();

	let newPassword = $state('');
	let confirmPassword = $state('');
	let formError = $state('');

	function submit(event: SubmitEvent) {
		event.preventDefault();
		formError = '';
		if (newPassword.length < 8) {
			formError = i18n.t('welcome.step.admin.passwordTooShort');
			return;
		}
		if (newPassword !== confirmPassword) {
			formError = i18n.t('welcome.step.admin.passwordMismatch');
			return;
		}
		onSetPassword?.(newPassword);
		newPassword = '';
		confirmPassword = '';
	}
</script>

<div class="space-y-4">
	<p class="text-sm text-muted-foreground">{i18n.t('welcome.step.admin.body')}</p>

	<dl class="space-y-2 rounded-md border border-border px-4 py-3 text-sm">
		<div class="flex flex-wrap items-center justify-between gap-2">
			<dt class="text-xs text-muted-foreground">{i18n.t('welcome.step.admin.signedInAs', { username: username ?? '—' })}</dt>
			<dd>
				{#if role !== null}
					<Badge variant={role === 'admin' ? 'default' : 'secondary'}>
						{role === 'admin' ? i18n.t('welcome.step.admin.roleAdmin') : i18n.t('welcome.step.admin.notAdmin')}
					</Badge>
				{/if}
			</dd>
		</div>
		<div class="flex flex-wrap items-center justify-between gap-2">
			<dt class="text-xs text-muted-foreground">
				{scoped ? i18n.t('welcome.step.admin.scoped') : i18n.t('welcome.step.admin.unscoped')}
			</dt>
			{#if adminCount !== null}
				<dd class="text-xs text-muted-foreground">
					{i18n.t('welcome.step.admin.adminCount', { count: adminCount })}
				</dd>
			{/if}
		</div>
	</dl>

	<div>
		<Button href="/users" variant="outline" size="sm">{i18n.t('welcome.step.admin.manageUsers')}</Button>
	</div>

	{#if mustChangePassword}
		<form class="space-y-3 rounded-md border border-border bg-muted/30 p-4" onsubmit={submit}>
			<div>
				<h3 class="text-sm font-medium">{i18n.t('welcome.step.admin.defaultPasswordTitle')}</h3>
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('welcome.step.admin.defaultPasswordBody')}</p>
			</div>
			<div>
				<Label for="welcome-new-password">{i18n.t('welcome.step.admin.newPassword')}</Label>
				<Input
					id="welcome-new-password"
					class="mt-1 max-w-xs"
					type="password"
					autocomplete="new-password"
					bind:value={newPassword}
				/>
			</div>
			<div>
				<Label for="welcome-confirm-password">{i18n.t('welcome.step.admin.confirmPassword')}</Label>
				<Input
					id="welcome-confirm-password"
					class="mt-1 max-w-xs"
					type="password"
					autocomplete="new-password"
					bind:value={confirmPassword}
				/>
			</div>
			{#if formError}
				<p class="text-sm text-destructive-foreground" role="alert">{formError}</p>
			{/if}
			{#if error}
				<p class="text-sm text-destructive-foreground" role="alert">
					{i18n.t('welcome.step.admin.passwordFailed', { message: error })}
				</p>
			{/if}
			<Button type="submit" disabled={pending}>
				{i18n.t('welcome.step.admin.setPassword')}
			</Button>
		</form>
	{:else if changed}
		<p class="text-sm text-muted-foreground" role="status">{i18n.t('welcome.step.admin.passwordSet')}</p>
	{/if}
</div>
