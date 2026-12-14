<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { getClient } from '$lib/client';
	import { withToast, error as toastError } from '$lib/toast.svelte';
	import type { Settings } from '$lib/types';
	import { Button } from '$lib/components/ui/button';
	import SortTh from '$lib/components/SortTh.svelte';
	import { selectPrimaryTlsStatus, type AcmeStatus, type HostTlsStatus } from '$lib/tls-status';
	import { TlsDnsProviderForm } from '$lib/tls-dns-provider.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { canMutatePage, mutationDeniedReason } from '$lib/permissions';

	const client = getClient();

	// TLS writes are admin-only server-side (MethodRole::Admin). A ReadOnly
	// session may inspect the certificate state but must not be able to
	// re-issue or swap the certificate.
	let tlsRole = $state<string | null>(null);
	let tlsScoped = $state(false);
	const canMutate = $derived(canMutatePage(tlsRole, 'tls', tlsScoped));
	const mutateReason = $derived(
		mutationDeniedReason(tlsRole, 'tls', tlsScoped) ?? undefined
	);

	function deniedByRole(): boolean {
		if (canMutate) return false;
		toastError(mutateReason ?? i18n.t('tls.deniedToast'));
		return true;
	}

	let settings: Settings | null = $state(null);
	let tlsDomain = $state('');
	let configuredTlsDomain = $state('');
	let filesDomain = $state('');
	let configuredFilesDomain = $state('');
	let tlsAcmeEmail = $state('');
	let tlsAcmeEnabled = $state(false);
	let acmeStatus: AcmeStatus | null = $state(null);
	let tlsAcmeStaging = $state(false);
	let tlsChallengeType = $state<'tls-alpn' | 'http' | 'dns'>('tls-alpn');
	const tlsDnsProviderForm = new TlsDnsProviderForm();
	let tlsDnsProvider = $derived(tlsDnsProviderForm.provider);
	const dnsProviderError = $derived(tlsDnsProviderForm.validationError(tlsAcmeEnabled, tlsChallengeType));
	let tlsDnsCredentials = $state('');
	/** Credentials exist server-side (sealed or legacy) — the engine
	 * never returns them, so this drives the "stored" marker and the
	 * keep-on-blank-save behavior. */
	let dnsCredsStored = $state(false);
	/** Operator explicitly asked to clear the stored credentials. */
	let dnsCredsClear = $state(false);
	let tlsDnsResolver = $state('');
	let tlsDnsPropagationWait = $state(0);
	let showAdvancedDns = $state(false);
	let savingTls = $state(false);
	let tlsChanged = $state(false);
	let editing = $state(false);
	let hostStatuses: HostTlsStatus[] = $state([]);
	const displayAcmeStatus = $derived.by(() =>
		selectPrimaryTlsStatus(configuredTlsDomain, acmeStatus, hostStatuses)
	);
	const certActive = $derived.by(() => Boolean(displayAcmeStatus?.state === 'success' && tlsAcmeEnabled));
	const configuredFilesPortalUrl = $derived(configuredFilesDomain ? `https://${configuredFilesDomain}/portal` : '');
	const filesDomainError = $derived(validateOptionalFilesDomain(filesDomain, tlsDomain));
	const dnsCredentialsPlaceholder = $derived.by(() => {
		switch (tlsDnsProvider) {
			case 'cloudflare': return 'CLOUDFLARE_DNS_API_TOKEN=xxxxx';
			case 'duckdns': return 'DUCKDNS_TOKEN=xxxxx';
			case 'linode': return 'LINODE_TOKEN=xxxxx';
			case 'desec': return 'DESEC_TOKEN=xxxxx';
			case 'hetzner': return 'HETZNER_API_TOKEN=xxxxx';
			case 'porkbun': return 'PORKBUN_API_KEY=xxxxx\nPORKBUN_SECRET_API_KEY=xxxxx';
			case 'namecheap': return 'NAMECHEAP_USER=xxxxx\nNAMECHEAP_API_KEY=xxxxx\nNAMECHEAP_CLIENT_IP=192.0.2.1';
			case 'rfc2136': return 'RFC2136_KEY_NAME=xxxxx\nRFC2136_KEY=xxxxx\nRFC2136_KEY_ALG=hmac-sha256\nRFC2136_SERVER=192.0.2.1:53';
			case 'route53': return 'AWS_REGION=xxxxx\nAWS_ACCESS_KEY_ID=xxxxx\nAWS_SECRET_ACCESS_KEY=xxxxx\nAWS_SESSION_TOKEN=xxxxx';
			case 'alidns': return 'ALIYUN_ACCESS_KEY_ID=xxxxx\nALIYUN_ACCESS_KEY_SECRET=xxxxx';
			default: return 'KEY=VALUE';
		}
	});

	function validateOptionalFilesDomain(value: string, mainDomain: string): string | null {
		const host = value.trim();
		if (!host) return null;
		if (!/^[\x00-\x7F]+$/.test(host)) return i18n.t('tls.errAsciiHostname');
		if (host.length > 253) return i18n.t('tls.errHostnameLength');
		if (!host.includes('.')) return i18n.t('tls.errNotFqdn');
		if (host.toLowerCase() === mainDomain.trim().toLowerCase()) return i18n.t('tls.errSameAsMainDomain');
		for (const label of host.split('.')) {
			if (!label) return i18n.t('tls.errEmptyLabel');
			if (label.length > 63) return i18n.t('tls.errLabelLength');
			if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label)) {
				return i18n.t('tls.errLabelChars');
			}
		}
		return null;
	}

	// DNS-01 plugins compiled into the Caddy binary shipped with ATNAS
	// (see `pkgs.caddy.withPlugins` in nixos/modules/atnas.nix). Picking
	// anything outside this list will fail at Caddy reload time with an
	// "unknown module" error, so we don't expose them.
	const popularDnsProviders = [
		{ code: 'cloudflare', name: 'Cloudflare' },
		{ code: 'route53', name: 'Amazon Route 53' },
		{ code: 'alidns', name: 'Aliyun (AliDNS)' },
		{ code: 'hetzner', name: 'Hetzner' },
		{ code: 'linode', name: 'Linode' },
		{ code: 'porkbun', name: 'Porkbun' },
		{ code: 'namecheap', name: 'Namecheap' },
		{ code: 'duckdns', name: 'Duck DNS' },
		{ code: 'desec', name: 'deSEC.io' },
		{ code: 'rfc2136', name: 'RFC 2136 (BIND / Knot / PowerDNS)' },
	];

	onMount(async () => {
		try {
			const identity = await client.call<{ role: string; scoped: boolean }>('auth.me');
			tlsRole = identity.role;
			tlsScoped = identity.scoped === true;
		} catch {
			// Fail closed: until auth.me answers, the page must not offer writes.
			tlsRole = null;
		}
		settings = await client.call<Settings>('system.settings.get');
		tlsDomain = settings?.tls_domain ?? '';
		configuredTlsDomain = tlsDomain;
		filesDomain = settings?.files_domain ?? '';
		configuredFilesDomain = filesDomain;
		tlsAcmeEmail = settings?.tls_acme_email ?? '';
		tlsAcmeEnabled = settings?.tls_acme_enabled ?? false;
		tlsChallengeType = settings?.tls_challenge_type ?? 'tls-alpn';
		tlsDnsProviderForm.load(settings?.tls_dns_provider ?? '', popularDnsProviders);
		// Credentials are encrypted at rest and not returned once sealed —
		// the textarea starts blank and a marker shows whether something
		// is stored. Saving with the field blank keeps the stored value
		// (the engine receives the "<unchanged>" sentinel).
		tlsDnsCredentials = '';
		dnsCredsStored = !!(settings?.tls_dns_credentials || settings?.tls_dns_credentials_encrypted);
		dnsCredsClear = false;
		tlsDnsResolver = settings?.tls_dns_resolver ?? '';
		tlsDnsPropagationWait = settings?.tls_dns_propagation_wait ?? 0;
		// Expand the advanced section if the operator has previously
		// set either knob — they shouldn't have to hunt for the
		// non-default value they last saved.
		showAdvancedDns = !!tlsDnsResolver || tlsDnsPropagationWait > 0;
		tlsAcmeStaging = settings?.tls_acme_staging ?? false;
		try { acmeStatus = await client.call('system.acme.status'); } catch { /* ignore */ }
		refreshHostStatuses();
		// Poll every 10s so the operator sees state transitions
		// (issuing → active) without manually refreshing. Cheap
		// (admin-API read + journalctl tail).
		hostStatusPollHandle = setInterval(refreshHostStatuses, 10_000) as unknown as number;
	});

	let hostStatusPollHandle: number | null = $state(null);

	// ── Column sorting ──────────────────────────────────────────────────
	type HostSortKey = 'host' | 'state' | 'expires';
	let hostSortKey = $state<HostSortKey>('host');
	let hostSortDir = $state<'asc' | 'desc'>('asc');
	function toggleHostSort(key: HostSortKey) {
		if (hostSortKey === key) hostSortDir = hostSortDir === 'asc' ? 'desc' : 'asc';
		else { hostSortKey = key; hostSortDir = 'asc'; }
	}
	const sortedHostStatuses = $derived.by(() => {
		const sign = hostSortDir === 'asc' ? 1 : -1;
		return [...hostStatuses].sort((a, b) => {
			let cmp = 0;
			if (hostSortKey === 'host') cmp = a.host.localeCompare(b.host, undefined, { numeric: true });
			else if (hostSortKey === 'state') cmp = a.state.localeCompare(b.state);
			else {
				// Sort by days-to-expiry; unknown expiry sorts last.
				const av = a.expires_in_days ?? Infinity;
				const bv = b.expires_in_days ?? Infinity;
				cmp = av - bv;
			}
			if (cmp === 0) cmp = a.host.localeCompare(b.host, undefined, { numeric: true });
			return sign * cmp;
		});
	});
	// Page-scoped handles for the post-save / Retry ACME-status pollers so
	// onDestroy can cancel them on SPA navigation — otherwise the 2-second
	// interval (plus its 5-min setTimeout backstop) keeps hammering
	// system.acme.status long after the user has left the page.
	let acmePollHandle: ReturnType<typeof setInterval> | null = null;
	let acmePollTimeout: ReturnType<typeof setTimeout> | null = null;

	async function refreshHostStatuses() {
		try {
			hostStatuses = await client.call<HostTlsStatus[]>('system.tls.host_statuses');
		} catch {
			// engine restart / transient network — keep prior list, retry next tick
		}
	}

	function stopAcmePolling() {
		if (acmePollHandle !== null) { clearInterval(acmePollHandle); acmePollHandle = null; }
		if (acmePollTimeout !== null) { clearTimeout(acmePollTimeout); acmePollTimeout = null; }
	}

	function startAcmePolling() {
		stopAcmePolling();
		acmePollHandle = setInterval(async () => {
			try { acmeStatus = await client.call('system.acme.status'); } catch { /* ignore */ }
			if (acmeStatus && (acmeStatus.state === 'success' || acmeStatus.state === 'error')) {
				stopAcmePolling();
			}
		}, 2000);
		// 5 min backstop: DNS propagation can be slow, but at some point
		// the poller stops being useful and just costs RPC traffic.
		acmePollTimeout = setTimeout(stopAcmePolling, 300_000);
	}

	onDestroy(() => {
		if (hostStatusPollHandle !== null) clearInterval(hostStatusPollHandle);
		stopAcmePolling();
	});

	function badgeForState(s: string): { label: string; cls: string } {
		switch (s) {
			case 'active': return { label: i18n.t('tls.stateActive'), cls: 'bg-success/15 text-success-foreground border-success/40' };
			case 'expiring': return { label: i18n.t('tls.stateExpiring'), cls: 'bg-warning/15 text-warning-foreground border-warning/40' };
			case 'expired': return { label: i18n.t('tls.stateExpired'), cls: 'bg-destructive/15 text-destructive-foreground border-destructive/40' };
			case 'issuing': return { label: i18n.t('tls.stateIssuing'), cls: 'bg-warning/15 text-warning-foreground border-warning/40' };
			case 'failed': return { label: i18n.t('tls.stateFailed'), cls: 'bg-destructive/15 text-destructive-foreground border-destructive/40' };
			default: return { label: i18n.t('tls.statePending'), cls: 'bg-muted text-muted-foreground border-border' };
		}
	}

	let downloadingCaRoot = $state(false);

	async function downloadCaRoot() {
		downloadingCaRoot = true;
		try {
			const pem = await client.call<string>('system.tls.local_ca_root');
			const blob = new Blob([pem], { type: 'application/x-pem-file' });
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = `atnas-local-ca-${settings?.hostname || 'root'}.crt`;
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			URL.revokeObjectURL(url);
		} catch (e) {
			const toast = await import('$lib/toast.svelte');
			toast.error(String(e));
		}
		downloadingCaRoot = false;
	}

	async function saveTls() {
		if (deniedByRole()) return;
		if (dnsProviderError) return;
		savingTls = true;
		const result = await withToast(
			() => client.call<Settings>('system.settings.update', {
				tls_domain: tlsDomain || null,
				files_domain: tlsAcmeEnabled ? filesDomain.trim() : '',
				tls_acme_email: tlsAcmeEmail || null,
				tls_acme_enabled: tlsAcmeEnabled,
				tls_challenge_type: tlsChallengeType,
				tls_dns_provider: tlsDnsProvider || null,
				tls_dns_credentials: tlsDnsCredentials
					? tlsDnsCredentials
					: dnsCredsStored && !dnsCredsClear
						? '<unchanged>'
						: null,
				tls_dns_resolver: tlsDnsResolver || '',
				tls_dns_propagation_wait: tlsDnsPropagationWait || 0,
				tls_acme_staging: tlsAcmeStaging,
			}),
			tlsAcmeEnabled ? i18n.t('tls.acmeRequestedToast') : i18n.t('tls.savedToast')
		);
		if (result !== undefined) {
			settings = result;
			configuredTlsDomain = result.tls_domain ?? '';
			filesDomain = result.files_domain ?? '';
			configuredFilesDomain = filesDomain;
			tlsChanged = false;
			editing = false;
			tlsDnsCredentials = '';
			dnsCredsStored = !!(result.tls_dns_credentials || result.tls_dns_credentials_encrypted);
			dnsCredsClear = false;
			if (tlsAcmeEnabled) startAcmePolling();
		}
		savingTls = false;
	}
</script>
<!-- Heading level 1 for this route: the shell repeats the same text in the top
     bar, but a screen-reader user needs a heading landmark on the page itself. -->
	<h1 class="sr-only">{i18n.t('nav.tls')}</h1>


<div>
	<p class="text-sm text-muted-foreground mt-0.5">{i18n.t('tls.subtitle')}</p>
	{#if configuredFilesPortalUrl}
		<p class="mt-1 text-sm">
			{i18n.t('tls.filesPortal')}
			<a class="font-mono text-primary hover:underline break-all" href={configuredFilesPortalUrl}>{configuredFilesPortalUrl}</a>
		</p>
	{/if}
</div>

<div class="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
	<section class="rounded-lg border border-border p-5">
		{#if certActive && !editing}
			<!-- Summary view when cert is active -->
			<div class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
				<span class="text-muted-foreground">{i18n.t('tls.domain')}</span>
				<span class="font-mono">{tlsDomain}</span>
				<span class="text-muted-foreground">{i18n.t('tls.challenge')}</span>
				<span>{tlsChallengeType === 'dns' ? i18n.t('tls.challengeDns', { provider: tlsDnsProvider || i18n.t('tls.customProvider') }) : i18n.t('tls.challengeTlsAlpn')}</span>
				<span class="text-muted-foreground">{i18n.t('tls.email')}</span>
				<span>{tlsAcmeEmail}</span>
			</div>
			<div class="mt-4 flex gap-2">
				<Button size="sm" variant="secondary" onclick={() => editing = true}>{i18n.t('tls.reconfigure')}</Button>
				<Button size="sm" variant="destructive" onclick={async () => {
					tlsAcmeEnabled = false;
					tlsChanged = true;
					await saveTls();
					editing = false;
				}}>{i18n.t('tls.disable')}</Button>
			</div>
		{:else}
		<!-- Full form -->
		<p class="mb-5 text-sm text-muted-foreground">
			{i18n.t('tls.intro')}
		</p>

		<div class="mb-4">
			<label class="flex items-center gap-2 text-sm cursor-pointer">
				<input
					type="checkbox"
					bind:checked={tlsAcmeEnabled}
					onchange={() => tlsChanged = true}
					class="rounded border-input"
				/>
				<span class="font-medium">{i18n.t('tls.enableAcme')}</span>
			</label>
			{#if tlsAcmeEnabled}
				<label class="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer mt-2 ml-6">
					<input type="checkbox" bind:checked={tlsAcmeStaging} onchange={() => tlsChanged = true} class="rounded border-input" />
					{i18n.t('tls.staging')}
				</label>
			{/if}
		</div>

		{#if tlsAcmeEnabled}
			<div class="mb-4">
				<label for="tls-domain" class="mb-1 block text-xs text-muted-foreground">{i18n.t('tls.mainDomain')}</label>
				<input
					id="tls-domain"
					type="text"
					bind:value={tlsDomain}
					oninput={() => tlsChanged = true}
					class="w-full rounded-md border border-input bg-background px-3 py-1.5 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ring"
					placeholder="atnas.example.com"
				/>
				<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('tls.domainHelp')}</span>
			</div>

			<div class="mb-4">
				<label for="files-domain" class="mb-1 block text-xs text-muted-foreground">
					{i18n.t('tls.filesDomain')} <span class="font-normal">{i18n.t('tls.optional')}</span>
				</label>
				<input
					id="files-domain"
					type="text"
					bind:value={filesDomain}
					oninput={() => tlsChanged = true}
					aria-invalid={filesDomainError ? 'true' : undefined}
					aria-describedby={filesDomainError ? 'files-domain-error' : 'files-domain-help'}
					class="w-full rounded-md border bg-background px-3 py-1.5 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ring {filesDomainError ? 'border-destructive' : 'border-input'}"
					placeholder="files.example.com"
				/>
				{#if filesDomainError}
					<span id="files-domain-error" class="mt-1 block text-xs text-destructive-foreground">{filesDomainError}</span>
				{:else}
					<span id="files-domain-help" class="mt-1 block text-xs text-muted-foreground">
						{i18n.t('tls.filesDomainHelp')}
					</span>
				{/if}
			</div>

			<div class="mb-4">
				<label for="tls-email" class="mb-1 block text-xs text-muted-foreground">{i18n.t('tls.email')}</label>
				<input
					id="tls-email"
					type="email"
					bind:value={tlsAcmeEmail}
					oninput={() => tlsChanged = true}
					class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
					placeholder="admin@example.com"
				/>
				<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('tls.emailHelp')}</span>
			</div>

			<div class="mb-4">
				<span class="mb-1 block text-xs text-muted-foreground">{i18n.t('tls.challengeType')}</span>
				<div class="flex w-fit rounded-md border border-border text-sm">
					<button
						onclick={() => { tlsChallengeType = 'tls-alpn'; tlsChanged = true; }}
						class="rounded-l-md px-4 py-1.5 font-medium transition-colors {tlsChallengeType === 'tls-alpn' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
					>{i18n.t('tls.challengeTls')}</button>
					<button
						onclick={() => { tlsChallengeType = 'dns'; tlsChanged = true; }}
						class="rounded-r-md px-4 py-1.5 font-medium transition-colors {tlsChallengeType === 'dns' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
					>DNS</button>
				</div>
			</div>

			{#if tlsChallengeType === 'tls-alpn'}
				<div class="mb-4 rounded-lg border border-info/15 bg-info/15 px-4 py-3 text-xs text-info-foreground">
					{i18n.t('tls.tlsAlpnHelp')}
				</div>
			{:else}
				<div class="mb-4">
					<label for="tls-dns-provider" class="mb-1 block text-xs text-muted-foreground">{i18n.t('tls.dnsProvider')}</label>
					<select
						id="tls-dns-provider"
						bind:value={tlsDnsProviderForm.selection}
						onchange={() => tlsChanged = true}
						aria-invalid={dnsProviderError ? 'true' : undefined}
						aria-describedby={dnsProviderError ? 'tls-dns-provider-error' : undefined}
						class="w-full rounded-md border border-input bg-transparent px-3 py-1.5 text-sm"
					>
						<option value="">{i18n.t('tls.selectProvider')}</option>
						{#each popularDnsProviders as p}
							<option value={p.code}>{p.name}</option>
						{/each}
						<option disabled>───────────</option>
						<option value="other">{i18n.t('tls.otherProvider')}</option>
					</select>
					{#if tlsDnsProviderForm.selection === 'other'}
						<input
							type="text"
							bind:value={tlsDnsProviderForm.customCode}
							oninput={() => tlsChanged = true}
							aria-label={i18n.t('tls.customProviderAria')}
							aria-invalid={dnsProviderError ? 'true' : undefined}
							aria-describedby={dnsProviderError ? 'tls-dns-provider-error' : undefined}
							class="mt-2 w-full rounded-md border border-input bg-background px-3 py-1.5 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ring"
							placeholder={i18n.t('tls.customProviderPlaceholder')}
						/>
					{/if}
					{#if dnsProviderError}
						<span id="tls-dns-provider-error" class="mt-1 block text-xs text-destructive-foreground">{dnsProviderError}</span>
					{/if}
					<span class="mt-1 block text-xs text-muted-foreground">
						{i18n.t('tls.providerHelp')}
					</span>
				</div>

				<div class="mb-4">
					<div class="mb-1 flex items-center justify-between">
						<label for="tls-dns-creds" class="block text-xs text-muted-foreground">{i18n.t('tls.apiCredentials')}</label>
						{#if dnsCredsStored && !dnsCredsClear}
							<span class="flex items-center gap-2 text-xs">
								<span class="text-success-foreground" title={i18n.t('tls.storedEncryptedTitle')}>{i18n.t('tls.storedEncrypted')}</span>
								<button type="button" class="text-muted-foreground underline hover:text-destructive-foreground" onclick={() => { dnsCredsClear = true; tlsChanged = true; }}>{i18n.t('tls.clear')}</button>
							</span>
						{:else if dnsCredsClear}
							<span class="text-xs text-destructive-foreground">{i18n.t('tls.willBeCleared')} <button type="button" class="text-muted-foreground underline" onclick={() => { dnsCredsClear = false; }}>{i18n.t('tls.undo')}</button></span>
						{/if}
					</div>
					<textarea
						id="tls-dns-creds"
						bind:value={tlsDnsCredentials}
						oninput={() => tlsChanged = true}
						rows={4}
						class="w-full rounded-md border border-input bg-background px-3 py-1.5 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-ring"
						placeholder={dnsCredsStored && !dnsCredsClear ? i18n.t('tls.credsPlaceholderStored') : dnsCredentialsPlaceholder}
					></textarea>
					<span class="mt-1 block text-xs text-muted-foreground">
						{i18n.t('tls.credsHelpLine')}
						{i18n.t('tls.credsHelpLead')}<code>EnvironmentFile</code>{i18n.t('tls.credsHelpMid')}<code>tls</code>{i18n.t('tls.credsHelpPost')}<code>{'{env.KEY}'}</code>{i18n.t('tls.credsHelpTail')}
						{i18n.t('tls.credsHelpNoPorts')}
					</span>
					{#if tlsDnsProvider === 'alidns'}
						<span class="mt-1 block text-xs text-muted-foreground">
							{i18n.t('tls.aliyunHelp')}
							{i18n.t('tls.aliyunTokenLead')}<code>ALIYUN_SECURITY_TOKEN</code>{i18n.t('tls.aliyunTokenTail')}
						</span>
					{/if}
				</div>

				<div class="mb-4">
					<button
						type="button"
						onclick={() => showAdvancedDns = !showAdvancedDns}
						class="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
					>
						<span>{showAdvancedDns ? '▾' : '▸'}</span>
						<span>{i18n.t('tls.advancedDns')}</span>
					</button>
					{#if showAdvancedDns}
						<div class="mt-3 space-y-3 rounded-md border border-border p-3">
							<div>
								<label for="tls-dns-resolver" class="mb-1 block text-xs text-muted-foreground">
									{i18n.t('tls.resolvers')}
								</label>
								<input
									id="tls-dns-resolver"
									type="text"
									bind:value={tlsDnsResolver}
									oninput={() => tlsChanged = true}
									class="w-full rounded-md border border-input bg-background px-3 py-1.5 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ring"
									placeholder="1.1.1.1, 8.8.8.8"
								/>
								<span class="mt-1 block text-xs text-muted-foreground">
									{i18n.t('tls.resolversHelpLead')}<code>1.1.1.1, 8.8.8.8</code>{i18n.t('tls.resolversHelpTail')}
								</span>
							</div>
							<div>
								<label for="tls-dns-wait" class="mb-1 block text-xs text-muted-foreground">
									{i18n.t('tls.propagationWait')}
								</label>
								<input
									id="tls-dns-wait"
									type="number"
									min="0"
									bind:value={tlsDnsPropagationWait}
									oninput={() => tlsChanged = true}
									class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
									placeholder="30"
								/>
								<span class="mt-1 block text-xs text-muted-foreground">
									{i18n.t('tls.waitHelpLead')}<code>0</code>{i18n.t('tls.waitHelpTail')}
								</span>
							</div>
						</div>
					{/if}
				</div>
			{/if}

			{#if !tlsDomain.trim() || !tlsAcmeEmail.trim() || (tlsChallengeType === 'dns' && !tlsDnsProvider)}
				<p class="mb-3 text-xs text-destructive-foreground">
					{#if !tlsDomain.trim()}{i18n.t('tls.domainRequired')}
					{:else if !tlsAcmeEmail.trim()}{i18n.t('tls.emailRequired')}
					{:else}{i18n.t('tls.dnsProviderRequired')}
					{/if}
				</p>
			{/if}

		{/if}

		<div class="flex gap-2">
			<Button size="sm" onclick={saveTls} disabled={savingTls || !tlsChanged || !!filesDomainError || !!dnsProviderError}>
				{savingTls ? i18n.t('tls.saving') : i18n.t('common.save')}
			</Button>
			{#if tlsAcmeEnabled && displayAcmeStatus?.state !== 'running'}
				<Button size="sm" variant="secondary" onclick={async () => {
					if (deniedByRole()) return;
					await withToast(() => client.call('system.acme.retry'), i18n.t('tls.provisioningStartedToast'));
					startAcmePolling();
				}}>
					{i18n.t('common.retry')}
				</Button>
			{/if}
		</div>
		{/if}
	</section>

	<!-- Status panel (right column) -->
	<section class="rounded-lg border border-border p-5 self-start">
		<h3 class="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('tls.certStatus')}</h3>
		{#if !displayAcmeStatus || displayAcmeStatus.state === 'idle'}
			<div class="flex items-center gap-2 text-sm">
				<span class="h-2 w-2 rounded-full bg-muted-foreground"></span>
				<span class="text-muted-foreground">{i18n.t('tls.selfSigned')}</span>
			</div>
			<p class="mt-2 text-xs text-muted-foreground">{i18n.t('tls.selfSignedHelp')}</p>
		{:else if displayAcmeStatus.state === 'running'}
			<div class="flex items-center gap-2 text-sm">
				<span class="h-2 w-2 rounded-full bg-warning animate-pulse"></span>
				<span class="text-warning-foreground font-medium">{i18n.t('tls.provisioning')}</span>
			</div>
			{#if displayAcmeStatus.domain}
				<p class="mt-1 text-xs text-muted-foreground">{displayAcmeStatus.domain}</p>
			{/if}
			<div class="mt-3 rounded bg-muted/30 p-3">
				<p class="text-xs text-muted-foreground whitespace-pre-wrap break-words">{displayAcmeStatus.message}</p>
			</div>
			<div class="mt-3 h-1 overflow-hidden rounded-full bg-secondary">
				<div class="h-full w-1/3 bg-warning animate-[indeterminate_1.5s_ease-in-out_infinite]"></div>
			</div>
			{#if displayAcmeStatus === acmeStatus}
				<Button size="xs" variant="secondary" class="mt-3" onclick={async () => { if (deniedByRole()) return; await client.call('system.acme.reset'); acmeStatus = await client.call('system.acme.status'); }}>
					{i18n.t('common.dismiss')}
				</Button>
			{/if}
		{:else if displayAcmeStatus.state === 'success'}
			<div class="flex items-center gap-2 text-sm">
				<span class="h-2 w-2 rounded-full bg-success"></span>
				<span class="text-success-foreground font-medium">{i18n.t('tls.certActive')}</span>
			</div>
			{#if displayAcmeStatus.domain}
				<p class="mt-1 text-xs font-mono">{displayAcmeStatus.domain}</p>
			{/if}
			<div class="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
				{#if displayAcmeStatus.issuer}
					<span class="text-muted-foreground">{i18n.t('tls.issuer')}</span>
					<span>{displayAcmeStatus.issuer}</span>
				{/if}
				{#if displayAcmeStatus.issued}
					<span class="text-muted-foreground">{i18n.t('tls.issued')}</span>
					<span>{displayAcmeStatus.issued}</span>
				{/if}
				{#if displayAcmeStatus.expires}
					<span class="text-muted-foreground">{i18n.t('tls.expires')}</span>
					<span>{displayAcmeStatus.expires}</span>
				{/if}
			</div>
		{:else if displayAcmeStatus.state === 'error'}
			<div class="flex items-center gap-2 text-sm">
				<span class="h-2 w-2 rounded-full bg-destructive"></span>
				<span class="text-destructive-foreground font-medium">{i18n.t('tls.error')}</span>
			</div>
			{#if displayAcmeStatus.domain}
				<p class="mt-1 text-xs font-mono">{displayAcmeStatus.domain}</p>
			{/if}
			{#if displayAcmeStatus.message}
				<pre class="mt-2 max-h-48 overflow-auto rounded bg-destructive/30 p-3 text-xs text-destructive-foreground whitespace-pre-wrap break-words">{displayAcmeStatus.message}</pre>
			{/if}
			{#if displayAcmeStatus === acmeStatus}
				<Button size="xs" variant="secondary" class="mt-3" onclick={async () => { if (deniedByRole()) return; await client.call('system.acme.reset'); acmeStatus = await client.call('system.acme.status'); }}>
					{i18n.t('common.dismiss')}
				</Button>
			{/if}
		{/if}
	</section>

	<!-- Managed certificates — per-host issuance state from Caddy.
	     Auto-refreshes every 10s. Replaces the operator's previous
	     workflow of "ssh in and grep journalctl" when an ingress sits
	     on `pending` for longer than expected. -->
	<section class="rounded-lg border border-border p-5 lg:col-span-2">
		<div class="flex items-baseline justify-between gap-3 mb-3">
			<h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('tls.managedCerts')}</h3>
			<span class="text-xs text-muted-foreground">{i18n.t('tls.updatesEvery')}</span>
		</div>
		{#if hostStatuses.length === 0}
			<p class="text-sm text-muted-foreground">
				{i18n.t('tls.noHosts')}
			</p>
		{:else}
			<table class="w-full text-sm">
				<thead>
					<tr>
						<SortTh label={i18n.t('tls.host')} active={hostSortKey === 'host'} dir={hostSortDir} onclick={() => toggleHostSort('host')} thClass="pb-2 font-medium" />
						<th class="pb-2 font-medium text-left text-xs uppercase text-muted-foreground">{i18n.t('tls.app')}</th>
						<SortTh label={i18n.t('tls.state')} active={hostSortKey === 'state'} dir={hostSortDir} onclick={() => toggleHostSort('state')} thClass="pb-2 font-medium" />
						<SortTh label={i18n.t('tls.issuerExpires')} active={hostSortKey === 'expires'} dir={hostSortDir} onclick={() => toggleHostSort('expires')} thClass="pb-2 font-medium" />
						<th class="pb-2 font-medium text-left text-xs uppercase text-muted-foreground">{i18n.t('common.details')}</th>
					</tr>
				</thead>
				<tbody>
					{#each sortedHostStatuses as h}
						{@const badge = badgeForState(h.state)}
						<tr class="border-t border-border">
							<td class="py-2 pr-3 font-mono text-xs">{h.host}</td>
							<td class="py-2 pr-3 text-xs">
								{#if h.app}
									<a href="/apps" class="text-primary hover:underline">{h.app}</a>
								{:else}
									<span class="text-muted-foreground">—</span>
								{/if}
							</td>
							<td class="py-2 pr-3">
								<span class="inline-flex items-center rounded-md border px-2 py-0.5 text-xs {badge.cls}">{badge.label}</span>
							</td>
							<td class="py-2 pr-3 text-xs">
								{#if h.expires}
									<div>{h.issuer || '—'}</div>
									<div class="text-muted-foreground">{h.expires}{#if h.expires_in_days !== undefined && h.expires_in_days !== null} ({i18n.t('tls.days', { n: h.expires_in_days })}){/if}</div>
								{:else}
									<span class="text-muted-foreground">—</span>
								{/if}
							</td>
							<td class="py-2 text-xs">
								{#if h.renewal_error}
									<span class="text-destructive-foreground break-all">{h.renewal_error}</span>
								{:else if h.message}
									<span class="text-muted-foreground break-all">{h.message}</span>
								{:else if h.state === 'pending'}
									<span class="text-muted-foreground">{i18n.t('tls.waitingIssuance')}</span>
								{:else}
									<span class="text-muted-foreground">—</span>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</section>

	<!-- Local CA root (always shown — covers the IP-direct / no-ACME case) -->
	<section class="rounded-lg border border-border p-5 lg:col-span-2">
		<h3 class="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('tls.localCaTitle')}</h3>
		<p class="text-sm text-muted-foreground mb-3">
			{i18n.t('tls.localCaHelp')}
		</p>
		<Button size="sm" variant="secondary" onclick={downloadCaRoot} disabled={downloadingCaRoot}>
			{downloadingCaRoot ? i18n.t('tls.preparing') : i18n.t('tls.downloadRoot')}
		</Button>
		<p class="mt-2 text-xs text-muted-foreground">
			{i18n.t('tls.localCaFootnoteLead')}<code>certmgr</code>{i18n.t('tls.localCaFootnoteMid')}<code>update-ca-certificates</code>{i18n.t('tls.localCaFootnoteTail')}
		</p>
	</section>
</div>
