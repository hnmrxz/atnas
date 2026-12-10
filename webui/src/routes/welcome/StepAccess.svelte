<script lang="ts">
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import type { SetupRemoteAccessStatus, SetupSshStatus, SetupTlsStatus } from '$lib/first-run';

	/**
	 * Step 5 — the ways to reach this box.
	 *
	 * Every row is a STATUS plus a link to the page that owns the control. The
	 * wizard deliberately has no toggles: duplicating the SSH/TLS/VPN surfaces
	 * here would drift from /services, /tls and /vpn.
	 */
	let {
		ssh = null,
		tls = null,
		remote = null
	}: {
		ssh?: SetupSshStatus | null;
		tls?: SetupTlsStatus | null;
		remote?: SetupRemoteAccessStatus | null;
	} = $props();

	let sshStatus = $derived(
		ssh === null
			? i18n.t('welcome.step.access.sshUnknown')
			: ssh.running
				? i18n.t('welcome.step.access.sshOn')
				: ssh.enabled
					? i18n.t('welcome.step.access.sshEnabledNotRunning')
					: i18n.t('welcome.step.access.sshOff')
	);
	let tlsStatus = $derived(
		tls === null
			? i18n.t('welcome.step.access.tlsUnknown')
			: tls.domain && tls.acmeEnabled
				? i18n.t('welcome.step.access.tlsDomain', { domain: tls.domain })
				: i18n.t('welcome.step.access.tlsInternal')
	);
	let remoteStatus = $derived(
		remote === null
			? i18n.t('welcome.step.access.remoteUnknown')
			: remote.connected
				? i18n.t('welcome.step.access.remoteOn', { address: remote.address ?? '—' })
				: i18n.t('welcome.step.access.remoteOff')
	);
</script>

<div class="space-y-4">
	<p class="text-sm text-muted-foreground">{i18n.t('welcome.step.access.body')}</p>

	<dl class="divide-y divide-border/60 rounded-md border border-border">
		<div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
			<div class="min-w-0">
				<dt class="flex items-center gap-2 text-sm font-medium">
					{i18n.t('welcome.step.access.ssh')}
					{#if ssh?.running}
						<Badge variant="secondary">{i18n.t('welcome.done')}</Badge>
					{/if}
				</dt>
				<dd class="mt-0.5 text-sm text-muted-foreground">{sshStatus}</dd>
			</div>
			<Button href="/services?configure=ssh" variant="outline" size="sm">
				{i18n.t('welcome.step.access.configureSsh')}
			</Button>
		</div>

		<div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
			<div class="min-w-0">
				<dt class="flex items-center gap-2 text-sm font-medium">
					{i18n.t('welcome.step.access.tls')}
					{#if tls?.domain && tls?.acmeEnabled}
						<Badge variant="secondary">{i18n.t('welcome.done')}</Badge>
					{/if}
				</dt>
				<dd class="mt-0.5 text-sm text-muted-foreground">{tlsStatus}</dd>
			</div>
			<Button href="/tls" variant="outline" size="sm">
				{i18n.t('welcome.step.access.configureTls')}
			</Button>
		</div>

		<div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
			<div class="min-w-0">
				<dt class="flex items-center gap-2 text-sm font-medium">
					{i18n.t('welcome.step.access.remote')}
					{#if remote?.connected}
						<Badge variant="secondary">{i18n.t('welcome.done')}</Badge>
					{/if}
				</dt>
				<dd class="mt-0.5 text-sm text-muted-foreground">{remoteStatus}</dd>
			</div>
			<Button href="/vpn" variant="outline" size="sm">
				{i18n.t('welcome.step.access.configureRemote')}
			</Button>
		</div>
	</dl>
</div>
