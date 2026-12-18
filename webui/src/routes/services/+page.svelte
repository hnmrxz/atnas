<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { getClient } from '$lib/client';
	import { canMutateProtocol } from '$lib/access';
	import { withToast, error } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import type { AuthMe, ProtocolStatus, AppsStatus, Filesystem, TuningConfig, NutConfig, UpsStatus, WatchdogConfig } from '$lib/types';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import PageHeader from '$lib/components/ui/page-header.svelte';
	import { formatFixed, formatTime } from '$lib/format';
	import { activityAction, activityDetail, type ServiceActivity } from '$lib/service-activity';

	let protocols: ProtocolStatus[] = $state([]);
	let dockerStatus: AppsStatus | null = $state(null);
	let filesystems: Filesystem[] = $state([]);
	let selectedFs = $state('');
	let dockerEnabling = $state(false);
	let loading = $state(true);
	let identity: AuthMe | null = $state(null);
	let busyProtocols: string[] = $state([]);
	let serviceActivity: ServiceActivity[] = $state([]);
	let nextActivityId = 0;

	// Per-service config panels
	let configOpen = $state<string | null>(null);

	// Tuning
	let tuning: TuningConfig | null = $state(null);
	let savingTuning = $state(false);
	let tNfsThreads = $state(''); let tNfsLeaseTime = $state(''); let tNfsGraceTime = $state('');
	let tSmbMaxConnections = $state(''); let tSmbDeadtime = $state(''); let tSmbSocketOptions = $state('');
	let tIscsiCmdsnDepth = $state(''); let tIscsiLoginTimeout = $state('');

	async function loadTuning() {
		if (tuning) return;
		tuning = await client.call<TuningConfig>('system.tuning.get');
		if (tuning) {
			tNfsThreads = tuning.nfs_threads.toString();
			tNfsLeaseTime = tuning.nfs_lease_time.toString();
			tNfsGraceTime = tuning.nfs_grace_time.toString();
			tSmbMaxConnections = tuning.smb_max_connections.toString();
			tSmbDeadtime = tuning.smb_deadtime.toString();
			tSmbSocketOptions = tuning.smb_socket_options;
			tIscsiCmdsnDepth = tuning.iscsi_default_cmdsn_depth.toString();
			tIscsiLoginTimeout = tuning.iscsi_login_timeout.toString();
		}
	}

	async function saveTuning() {
		savingTuning = true;
		await withToast(
			() => client.call('system.tuning.update', {
				nfs_threads: parseInt(tNfsThreads) || undefined,
				nfs_lease_time: parseInt(tNfsLeaseTime) || undefined,
				nfs_grace_time: parseInt(tNfsGraceTime) || undefined,
				smb_max_connections: parseInt(tSmbMaxConnections) ?? undefined,
				smb_deadtime: parseInt(tSmbDeadtime) ?? undefined,
				smb_socket_options: tSmbSocketOptions || undefined,
				iscsi_default_cmdsn_depth: parseInt(tIscsiCmdsnDepth) || undefined,
				iscsi_login_timeout: parseInt(tIscsiLoginTimeout) || undefined,
			}),
			i18n.t('services.settingsApplied')
		);
		savingTuning = false;
		tuning = null; // force reload
		await loadTuning();
	}

	// UPS (NUT) config
	let nutConfig: NutConfig | null = $state(null);
	let upsStatus: UpsStatus | null = $state(null);
	let savingNut = $state(false);
	let nutDriver = $state(''); let nutPort = $state(''); let nutUpsName = $state('');
	let nutDescription = $state('');
	let nutShutdownPercent = $state(''); let nutShutdownSeconds = $state('');

	async function loadNut() {
		if (nutConfig) return;
		nutConfig = await client.call<NutConfig>('system.nut.config.get');
		if (nutConfig) {
			nutDriver = nutConfig.driver;
			nutPort = nutConfig.port;
			nutUpsName = nutConfig.ups_name;
			nutDescription = nutConfig.description;
			nutShutdownPercent = nutConfig.shutdown_on_battery_percent.toString();
			nutShutdownSeconds = nutConfig.shutdown_on_battery_seconds.toString();
		}
		try { upsStatus = await client.call<UpsStatus>('system.nut.status'); } catch { /* ignore */ }
	}

	async function saveNut() {
		savingNut = true;
		await withToast(
			async () => {
				await client.call('system.nut.config.update', {
					driver: nutDriver, port: nutPort, ups_name: nutUpsName,
					description: nutDescription || undefined,
					shutdown_on_battery_percent: parseInt(nutShutdownPercent) || undefined,
					shutdown_on_battery_seconds: parseInt(nutShutdownSeconds) || undefined,
				});
				for (let attempt = 0; attempt < 60; attempt++) {
					const status = await client.call<{ state: 'idle' | 'applying' | 'applied' | 'failed'; error: string | null }>('system.nut.apply_status');
					if (status.state === 'applied') return;
					if (status.state === 'failed') throw new Error(i18n.t('services.upsRestartFailed', { error: status.error ?? i18n.t('services.unknownError') }));
					if (status.state === 'idle') throw new Error(i18n.t('services.upsApplyLost'));
					await new Promise(resolve => setTimeout(resolve, 2000));
				}
				throw new Error(i18n.t('services.upsRestartPending'));
			},
			i18n.t('services.upsApplied')
		);
		savingNut = false;
		nutConfig = null;
		await loadNut();
	}

	// Linux watchdog config
	let watchdogConfig: WatchdogConfig | null = $state(null);
	let savingWatchdog = $state(false);
	let watchdogLoad1 = $state(''); let watchdogLoad5 = $state(''); let watchdogLoad15 = $state('');
	let watchdogMinMemory = $state(''); let watchdogPingHosts = $state('');

	function setWatchdogForm(config: WatchdogConfig) {
		watchdogConfig = config;
		watchdogLoad1 = config.max_load_1.toString();
		watchdogLoad5 = config.max_load_5.toString();
		watchdogLoad15 = config.max_load_15.toString();
		watchdogMinMemory = config.min_memory_mib.toString();
		watchdogPingHosts = config.ping_hosts.join('\n');
	}

	async function loadWatchdog() {
		if (watchdogConfig) return;
		setWatchdogForm(await client.call<WatchdogConfig>('system.watchdog.config.get'));
	}

	function parseNonNegativeInteger(value: string): number | null {
		if (!/^\d+$/.test(value.trim())) return null;
		const parsed = Number(value);
		return Number.isSafeInteger(parsed) ? parsed : null;
	}

	const watchdogValidationError = $derived.by((): string | null => {
		const loads = [watchdogLoad1, watchdogLoad5, watchdogLoad15].map(parseNonNegativeInteger);
		if (loads.some(value => value === null)) return i18n.t('services.wdLoadWhole');
		const enabledLoads = loads.filter(value => value !== 0);
		if (enabledLoads.length !== 0 && enabledLoads.length !== 3) {
			return i18n.t('services.wdLoadAll');
		}
		if (enabledLoads.some(value => value! < 2)) return i18n.t('services.wdLoadMin');
		if (parseNonNegativeInteger(watchdogMinMemory) === null) {
			return i18n.t('services.wdMemoryWhole');
		}
		return null;
	});

	async function saveWatchdog() {
		if (watchdogValidationError) return;
		savingWatchdog = true;
		const pingHosts = watchdogPingHosts.split(/[\s,]+/).filter(Boolean);
		const saved = await withToast(
			() => client.call<WatchdogConfig>('system.watchdog.config.update', {
				max_load_1: parseNonNegativeInteger(watchdogLoad1),
				max_load_5: parseNonNegativeInteger(watchdogLoad5),
				max_load_15: parseNonNegativeInteger(watchdogLoad15),
				min_memory_mib: parseNonNegativeInteger(watchdogMinMemory),
				ping_hosts: pingHosts,
			}),
			i18n.t('services.watchdogSaved')
		);
		if (saved) setWatchdogForm(saved);
		savingWatchdog = false;
	}

	// SSH config
	let sshKeys: string[] = $state([]);
	let sshPasswordAuth = $state(true);
	let sshNewKey = $state('');
	let sshLoaded = $state(false);

	async function loadSsh() {
		if (sshLoaded) return;
		try {
			const result = await client.call<{ password_auth: boolean; keys: string[] }>('system.ssh.status');
			sshKeys = result.keys;
			sshPasswordAuth = result.password_auth;
			sshLoaded = true;
		} catch { /* ignore */ }
	}

	async function addSshKey() {
		if (!sshNewKey.trim()) return;
		await withToast(() => client.call('system.ssh.add_key', { key: sshNewKey.trim() }), i18n.t('services.sshKeyAdded'));
		sshNewKey = '';
		sshLoaded = false;
		await loadSsh();
	}

	async function removeSshKey(key: string) {
		// Removing an SSH key is destructive AND potentially self-locking
		// (operator's current SSH session may be holding the only other
		// path back into the box). Confirm before yanking it.
		const fingerprint = key.split(/\s+/).slice(0, 2).join(' ');
		if (!await confirm(
			i18n.t('services.sshRemoveTitle'),
			i18n.t('services.sshRemoveBody', { fingerprint }),
		)) return;
		await withToast(() => client.call('system.ssh.remove_key', { key }), i18n.t('services.sshKeyRemoved'));
		sshLoaded = false;
		await loadSsh();
	}

	async function toggleSshPasswordAuth() {
		const newVal = !sshPasswordAuth;
		await withToast(
			() => client.call('system.ssh.set_password_auth', { enabled: newVal }),
			newVal ? i18n.t('services.sshPwEnabled') : i18n.t('services.sshPwDisabled')
		);
		sshLoaded = false;
		await loadSsh();
	}

	// Base name config for iSCSI/NVMe-oF
	let baseIqn = $state('');
	let baseNqn = $state('');
	let baseNamesLoaded = $state(false);

	async function loadBaseNames() {
		if (baseNamesLoaded) return;
		try {
			const cfg = await client.call<{ iqn_prefix: string; nqn_prefix: string }>('service.base_names.get');
			baseIqn = cfg.iqn_prefix;
			baseNqn = cfg.nqn_prefix;
			baseNamesLoaded = true;
		} catch { /* ignore */ }
	}

	async function saveBaseIqn() {
		await withToast(() => client.call('service.base_names.update', { iqn_prefix: baseIqn }), i18n.t('services.baseIqnUpdated'));
	}

	async function saveBaseNqn() {
		await withToast(() => client.call('service.base_names.update', { nqn_prefix: baseNqn }), i18n.t('services.baseNqnUpdated'));
	}

	function toggleConfig(name: string) {
		if (configOpen === name) { configOpen = null; return; }
		configOpen = name;
		if (['nfs', 'smb', 'iscsi'].includes(name)) loadTuning();
		if (['iscsi', 'nvmeof'].includes(name)) loadBaseNames();
		if (name === 'nut') loadNut();
		if (name === 'watchdog') loadWatchdog();
		if (name === 'ssh') loadSsh();
		if (name === 'rest-server' && !restConfigLoaded) loadRestConfig();
	}

	// Backup Server config
	let restServerPath = $state('');
	let showRestConfig = $state(false);
	let restConfigLoaded = $state(false);
	/** Decrypted basic-auth creds for the rest-server. Loaded lazily
	 * when the operator clicks Show, never on initial page render —
	 * the engine returns plaintext from this RPC and we don't want
	 * it sitting in the WebUI state any longer than needed. */
	let restCredentials: { username: string; password: string } | null = $state(null);
	let restCredentialsLoading = $state(false);
	let restPasswordRevealed = $state(false);

	/** PEM-encoded internal CA cert that signed this box's TLS leaf —
	 * source boxes pointing backups at this Backup Server paste it
	 * into the profile's "Trusted CA certificate" textarea so their
	 * HTTPS connection to the rest-server validates. Loaded lazily
	 * via `system.tls.local_ca_root` (same RPC the /tls page uses
	 * for its file download). */
	let caCertPem: string | null = $state(null);
	let caCertLoading = $state(false);
	let caCertExpanded = $state(true);
	/** `null` until the section opens; drives whether the CA cert
	 * block defaults to expanded. When ACME succeeded, source boxes
	 * already trust the leaf via the system root store, so the
	 * internal CA cert is irrelevant for backups — collapse the
	 * block but still let the operator open it (some operators run
	 * mixed trust setups, or want it for parallel non-backup use). */
	let acmeIsPublic: boolean | null = $state(null);

	async function loadCaCert() {
		if (caCertPem !== null || caCertLoading) return;
		caCertLoading = true;
		try {
			caCertPem = await client.call<string>('system.tls.local_ca_root');
		} catch (e) {
			error(i18n.t('services.caCertError', { error: String(e) }));
		}
		caCertLoading = false;
	}

	function downloadCaCert() {
		if (!caCertPem) return;
		const blob = new Blob([caCertPem], { type: 'application/x-pem-file' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = 'atnas-local-ca.crt';
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		URL.revokeObjectURL(url);
	}

	async function loadRestConfig() {
		try {
			const cfg = await client.call<{ path: string }>('service.rest_server.config');
			restServerPath = cfg.path;
			restConfigLoaded = true;
		} catch { /* ignore */ }
		// Best-effort ACME state — only used to decide whether the CA
		// cert block defaults expanded or collapsed. A failure here
		// just means we default to expanded (the safer assumption
		// since the internal-CA case is the only one that actually
		// needs operator action source-side).
		try {
			const acme = await client.call<{ state: string }>('system.acme.status');
			acmeIsPublic = acme.state === 'success';
			caCertExpanded = !acmeIsPublic;
		} catch {
			acmeIsPublic = false;
			caCertExpanded = true;
		}
		if (caCertExpanded) loadCaCert();
	}

	async function saveRestConfig() {
		const saved = await withToast(
			() => client.call('service.rest_server.configure', { path: restServerPath }),
			i18n.t('services.restPathUpdated')
		);
		if (saved === undefined) return;
		showRestConfig = false;
		await refresh();
	}

	async function loadRestCredentials() {
		restCredentialsLoading = true;
		try {
			restCredentials = await client.call<{ username: string; password: string }>(
				'service.rest_server.credentials',
			);
		} catch { /* leave null; UI shows the error state */ }
		restCredentialsLoading = false;
	}

	async function rotateRestCredentials() {
		if (!await confirm(
			i18n.t('services.rotateTitle'),
			i18n.t('services.rotateBody'),
		)) return;
		const fresh = await withToast(
			() => client.call<{ username: string; password: string }>(
				'service.rest_server.rotate_credentials',
				{},
			),
			i18n.t('services.rotateDone'),
		);
		if (fresh) {
			restCredentials = fresh;
			restPasswordRevealed = true;
		}
	}

	/** Per-button "Copied!" indicator. Holds the caller-supplied key
	 * (e.g. 'rest-username') for ~1.5s after a successful copy, then
	 * resets to null. A failed copy (clipboard API unavailable on
	 * http:// origins, or denied permission) surfaces an error toast
	 * instead so the operator doesn't paste yesterday's value
	 * thinking the new one took. */
	let copiedKey: string | null = $state(null);
	let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
	async function copyToClipboard(s: string, key: string) {
		if (!navigator.clipboard?.writeText) {
			error(i18n.t('services.clipboardUnavailable'));
			return;
		}
		try {
			await navigator.clipboard.writeText(s);
		} catch {
			error(i18n.t('services.copyFailed'));
			return;
		}
		copiedKey = key;
		if (copyResetTimer !== null) clearTimeout(copyResetTimer);
		copyResetTimer = setTimeout(() => { copiedKey = null; }, 1500);
	}

	const client = getClient();

	function handleEvent(_: string, params: unknown) {
		const p = params as { collection?: string };
		if (p?.collection === 'protocol') refresh();
		if (p?.collection === 'watchdog' && watchdogConfig) {
			watchdogConfig = null;
			if (configOpen === 'watchdog') loadWatchdog();
		}
	}

	// Page-scoped handles for the post-enable Docker-status poll so onDestroy
	// can cancel them on SPA navigation.
	let dockerEnablePoll: ReturnType<typeof setInterval> | null = null;
	let dockerEnableTimeout: ReturnType<typeof setTimeout> | null = null;
	function stopDockerEnablePoll() {
		if (dockerEnablePoll !== null) { clearInterval(dockerEnablePoll); dockerEnablePoll = null; }
		if (dockerEnableTimeout !== null) { clearTimeout(dockerEnableTimeout); dockerEnableTimeout = null; }
	}

	onMount(async () => {
		client.onEvent(handleEvent);
		await Promise.all([
			refresh(),
			client.call<AuthMe>('auth.me').then((value) => { identity = value; }).catch(() => { identity = null; }),
		]);
		loading = false;
		// Deep-link: /services?configure=<name> opens that service's config panel.
		// Used by the SSH "Manage SSH" banner button (and any future banners).
		const target = page.url.searchParams.get('configure');
		if (target) toggleConfig(target);
	});

	onDestroy(() => {
		client.offEvent(handleEvent);
		stopDockerEnablePoll();
	});

	async function refresh() {
		await withToast(async () => {
			[protocols, dockerStatus] = await Promise.all([
				client.call<ProtocolStatus[]>('service.protocol.list'),
				client.call<AppsStatus>('apps.status').catch(() => null),
			]);
		});
	}

	async function loadFilesystems() {
		try { filesystems = await client.call<Filesystem[]>('fs.list'); } catch { /* ignore */ }
		const mounted = filesystems.filter(f => f.mounted);
		if (mounted.length > 0 && !selectedFs) selectedFs = mounted[0].name;
	}

	async function enableDocker() {
		if (!selectedFs) await loadFilesystems();
		dockerEnabling = true;
		await withToast(
			() => client.call('apps.enable', { filesystem: selectedFs || undefined }),
			i18n.t('services.dockerEnabled')
		);
		dockerEnabling = false;
		// Poll until running.
		stopDockerEnablePoll();
		dockerEnablePoll = setInterval(async () => {
			dockerStatus = await client.call<AppsStatus>('apps.status').catch(() => null);
			if (dockerStatus?.running) stopDockerEnablePoll();
		}, 3000);
		dockerEnableTimeout = setTimeout(stopDockerEnablePoll, 60_000);
	}

	async function disableDocker() {
		await withToast(() => client.call('apps.disable'), i18n.t('services.dockerDisabled'));
		await refresh();
	}

	async function toggle(proto: ProtocolStatus) {
		if (proto.name === 'watchdog' && !proto.enabled && !await confirm(
			i18n.t('services.watchdogConfirmTitle'),
			i18n.t('services.watchdogConfirmBody'),
		)) return;
		const enabling = !proto.enabled;
		const action = enabling ? 'enable' : 'disable';
		const activityId = nextActivityId++;
		const activity: ServiceActivity = {
			id: activityId,
			service: proto.display_name,
			action: enabling ? 'enable' : 'disable',
			status: 'pending',
			pendingKey: proto.name === 'nut' && enabling
				? 'services.nutApplyDetail'
				: 'services.waitingForManager',
			time: new Date(),
		};
		serviceActivity = [activity, ...serviceActivity].slice(0, 8);
		busyProtocols = [...busyProtocols, proto.name];
		const result = await withToast(
			() => client.call<ProtocolStatus>(
				`service.protocol.${action}`,
				{ name: proto.name },
				proto.name === 'nut' ? 120_000 : 10_000,
			),
			proto.enabled
				? i18n.t('services.toggledOff', { service: proto.display_name })
				: i18n.t('services.toggledOn', { service: proto.display_name })
		);
		busyProtocols = busyProtocols.filter((name) => name !== proto.name);
		serviceActivity = serviceActivity.map((entry) => entry.id === activityId ? {
			...entry,
			status: result ? 'success' : 'error',
			result: result ? { enabled: result.enabled, running: result.running } : null,
			time: new Date(),
		} : entry);
		await refresh();
	}

	function canToggle(proto: ProtocolStatus): boolean {
		return identity !== null && canMutateProtocol(identity.role, identity.scoped, proto.system_service);
	}

	const sharingProtocols = $derived(protocols.filter(p => !p.system_service));
	const systemServices = $derived(protocols.filter(p => p.system_service));
</script>
<PageHeader title={i18n.t('nav.services')} />

{#snippet serviceRow(proto: ProtocolStatus)}
				<tr class="border-b border-border">
					<td class="p-3"><strong>{proto.display_name}</strong></td>
					<td class="p-3">
						<Badge variant={proto.enabled ? 'default' : 'secondary'}>
							{proto.enabled ? i18n.t('services.enabledState') : i18n.t('services.disabledState')}
						</Badge>
					</td>
					<td class="p-3">
						<span class="inline-block h-2 w-2 rounded-full {proto.running ? 'bg-success' : 'bg-muted-foreground'}"></span>
						<span class="ml-1 text-xs text-muted-foreground">{proto.running ? i18n.t('services.runningState') : i18n.t('services.stoppedState')}</span>
					</td>
					<td class="p-3">
						<div class="flex gap-1.5">
							<Button
								variant="secondary"
								size="xs"
								class="min-w-[65px] justify-center"
								onclick={() => toggle(proto)}
								disabled={!canToggle(proto) || busyProtocols.includes(proto.name)}
								title={canToggle(proto) ? i18n.t('services.toggleTitle', { action: proto.enabled ? i18n.t('services.disable') : i18n.t('services.enable'), service: proto.display_name }) : proto.system_service ? i18n.t('services.titleAdmin') : i18n.t('services.titleUnscoped')}
							>
								{busyProtocols.includes(proto.name) ? (proto.enabled ? i18n.t('services.disablingProgress') : i18n.t('services.enablingProgress')) : (proto.enabled ? i18n.t('services.disable') : i18n.t('services.enable'))}
							</Button>
							{#if ['nfs', 'smb', 'iscsi', 'nvmeof'].includes(proto.name)}
								<Button variant="secondary" size="xs" onclick={() => goto(`/sharing#${proto.name}`)}>
									{i18n.t('services.openSharing')}
								</Button>
							{:else if proto.name === 'nut'}
								<Button variant="secondary" size="xs" onclick={() => goto('/ups')}>
									{i18n.t('services.openUps')}
								</Button>
							{:else if ['ssh', 'watchdog', 'rest-server'].includes(proto.name)}
								<Button variant="secondary" size="xs" onclick={() => toggleConfig(proto.name)}>
									{configOpen === proto.name ? i18n.t('common.close') : i18n.t('services.configure')}
								</Button>
							{/if}
						</div>
					</td>
				</tr>
				{#if configOpen === proto.name}
					<tr class="border-b border-border bg-muted/20">
						<td colspan="4" class="p-4">
							{#if proto.name === 'nfs' && tuning}
								<div class="grid grid-cols-1 gap-3 sm:grid-cols-3 max-w-xl">
									<div>
										<label for="s-nfs-threads" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.nfsThreads')}</label>
										<input id="s-nfs-threads" type="number" min="1" bind:value={tNfsThreads} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
										<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('services.nfsThreadsHelp')}</p>
									</div>
									<div>
										<label for="s-nfs-lease" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.nfsLeaseTime')}</label>
										<input id="s-nfs-lease" type="number" min="1" bind:value={tNfsLeaseTime} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
									</div>
									<div>
										<label for="s-nfs-grace" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.nfsGraceTime')}</label>
										<input id="s-nfs-grace" type="number" min="1" bind:value={tNfsGraceTime} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
									</div>
								</div>
								<Button size="sm" class="mt-3" onclick={saveTuning} disabled={savingTuning}>{savingTuning ? i18n.t('services.applying') : i18n.t('common.apply')}</Button>
							{:else if proto.name === 'smb' && tuning}
								<div class="grid grid-cols-1 gap-3 sm:grid-cols-3 max-w-xl">
									<div>
										<label for="s-smb-max" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.smbMaxConnections')}</label>
										<input id="s-smb-max" type="number" min="0" bind:value={tSmbMaxConnections} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
										<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('services.smbUnlimited')}</p>
									</div>
									<div>
										<label for="s-smb-dead" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.smbDeadTime')}</label>
										<input id="s-smb-dead" type="number" min="0" bind:value={tSmbDeadtime} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
									</div>
									<div class="sm:col-span-3">
										<label for="s-smb-sock" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.smbSocketOptions')}</label>
										<input id="s-smb-sock" type="text" bind:value={tSmbSocketOptions} placeholder="SO_RCVBUF=131072 SO_SNDBUF=131072" class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm font-mono" />
									</div>
								</div>
								<Button size="sm" class="mt-3" onclick={saveTuning} disabled={savingTuning}>{savingTuning ? i18n.t('services.applying') : i18n.t('common.apply')}</Button>
							{:else if proto.name === 'iscsi' && tuning}
								<div class="grid grid-cols-1 gap-3 sm:grid-cols-3 max-w-xl">
									<div>
										<label for="s-iscsi-cmd" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.iscsiQueueDepth')}</label>
										<input id="s-iscsi-cmd" type="number" min="1" bind:value={tIscsiCmdsnDepth} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
									</div>
									<div>
										<label for="s-iscsi-timeout" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.iscsiLoginTimeout')}</label>
										<input id="s-iscsi-timeout" type="number" min="1" bind:value={tIscsiLoginTimeout} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
									</div>
									<div class="sm:col-span-3">
										<label for="s-base-iqn" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.baseIqn')}</label>
										<input id="s-base-iqn" type="text" bind:value={baseIqn} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm font-mono" />
										<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('services.baseIqnHelp')}</p>
									</div>
								</div>
								<div class="mt-3 flex gap-2">
									<Button size="sm" onclick={saveTuning} disabled={savingTuning}>{savingTuning ? i18n.t('services.applying') : i18n.t('services.applyTuning')}</Button>
									<Button size="sm" variant="secondary" onclick={saveBaseIqn}>{i18n.t('services.saveIqn')}</Button>
								</div>
							{:else if proto.name === 'nvmeof'}
								<div class="max-w-xl">
									<label for="s-base-nqn" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.baseNqn')}</label>
									<input id="s-base-nqn" type="text" bind:value={baseNqn} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm font-mono" />
										<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('services.baseNqnHelp')}</p>
								</div>
								<Button size="sm" class="mt-3" onclick={saveBaseNqn}>{i18n.t('common.save')}</Button>
							{:else if proto.name === 'nut'}
								{#if upsStatus?.available}
									<div class="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4 max-w-xl text-xs">
										<div><span class="text-muted-foreground">{i18n.t('services.upsStatus')}</span><br/><strong>{upsStatus.status}</strong></div>
										{#if upsStatus.battery_charge != null}<div><span class="text-muted-foreground">{i18n.t('ups.battery')}</span><br/><strong>{formatFixed(upsStatus.battery_charge, 0)}%</strong></div>{/if}
										{#if upsStatus.input_voltage != null}<div><span class="text-muted-foreground">{i18n.t('services.upsInput')}</span><br/><strong>{formatFixed(upsStatus.input_voltage, 1)}V</strong></div>{/if}
										{#if upsStatus.ups_model}<div><span class="text-muted-foreground">{i18n.t('ups.model')}</span><br/><strong>{upsStatus.ups_model}</strong></div>{/if}
									</div>
								{/if}
								<div class="grid grid-cols-1 gap-3 sm:grid-cols-3 max-w-xl">
									<div>
										<label for="s-nut-driver" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.nutDriver')}</label>
										<select id="s-nut-driver" bind:value={nutDriver} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm">
											<option value="usbhid-ups">{i18n.t('ups.driverUsbhid')}</option>
											<option value="blazer_usb">{i18n.t('ups.driverBlazerShort')}</option>
											<option value="nutdrv_qx">{i18n.t('ups.driverNutdrvQxShort')}</option>
											<option value="snmp-ups">{i18n.t('ups.driverSnmp')}</option>
											<option value="apcsmart">{i18n.t('ups.driverApcsmartShort')}</option>
										</select>
									</div>
									<div>
										<label for="s-nut-port" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.port')}</label>
										<input id="s-nut-port" type="text" bind:value={nutPort} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm font-mono" />
										<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('services.nutPortHelp')}</p>
									</div>
									<div>
										<label for="s-nut-name" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.upsName')}</label>
										<input id="s-nut-name" type="text" bind:value={nutUpsName} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
									</div>
									<div>
										<label for="s-nut-pct" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.nutShutdownAtBattery')}</label>
										<input id="s-nut-pct" type="number" min="0" max="100" bind:value={nutShutdownPercent} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
									</div>
									<div>
										<label for="s-nut-secs" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.onBatteryTimeout')}</label>
										<input id="s-nut-secs" type="number" min="0" bind:value={nutShutdownSeconds} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
										<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('services.nutDisabledNote')}</p>
									</div>
								</div>
								<Button size="sm" class="mt-3" onclick={saveNut} disabled={savingNut}>{savingNut ? i18n.t('services.applying') : i18n.t('common.save')}</Button>
							{:else if proto.name === 'watchdog' && watchdogConfig}
								<div class="max-w-2xl space-y-4">
									<div class="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-warning-foreground">
										{i18n.t('services.watchdogIntro')}
									</div>
									<div>
										<p class="mb-2 text-xs font-semibold text-muted-foreground">{i18n.t('services.watchdogMaxLoad')}</p>
										<div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
											<div>
												<label for="s-watchdog-load1" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.watchdogOneMinute')}</label>
												<input id="s-watchdog-load1" type="text" inputmode="numeric" bind:value={watchdogLoad1} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
											</div>
											<div>
												<label for="s-watchdog-load5" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.watchdogFiveMinutes')}</label>
												<input id="s-watchdog-load5" type="text" inputmode="numeric" bind:value={watchdogLoad5} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
											</div>
											<div>
												<label for="s-watchdog-load15" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.watchdogFifteenMinutes')}</label>
												<input id="s-watchdog-load15" type="text" inputmode="numeric" bind:value={watchdogLoad15} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
											</div>
										</div>
										<p class="mt-1 text-xs text-muted-foreground">{i18n.t('services.watchdogLoadHelp')}</p>
									</div>
									<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
										<div>
											<label for="s-watchdog-memory" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.watchdogMinMemory')}</label>
											<input id="s-watchdog-memory" type="text" inputmode="numeric" bind:value={watchdogMinMemory} class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
											<p class="mt-1 text-xs text-muted-foreground">{i18n.t('services.watchdogMinMemoryHelp')}</p>
										</div>
										<div>
											<label for="s-watchdog-ping" class="mb-1 block text-xs text-muted-foreground">{i18n.t('services.watchdogPingTargets')}</label>
											<textarea id="s-watchdog-ping" rows="3" bind:value={watchdogPingHosts} placeholder="192.168.1.1" class="w-full rounded-md border border-input bg-background px-2 py-1.5 font-mono text-sm"></textarea>
											<p class="mt-1 text-xs text-muted-foreground">{i18n.t('services.watchdogPingHelp')}</p>
										</div>
									</div>
									{#if watchdogValidationError}<p class="text-xs text-destructive-foreground">{watchdogValidationError}</p>{/if}
									<Button size="sm" onclick={saveWatchdog} disabled={savingWatchdog || watchdogValidationError !== null}>{savingWatchdog ? i18n.t('services.saving') : i18n.t('common.save')}</Button>
								</div>
							{:else if proto.name === 'ssh' && sshLoaded}
								<div class="max-w-xl space-y-3">
									<label class="flex items-center gap-2 text-sm cursor-pointer">
										<input type="checkbox" checked={sshPasswordAuth} onchange={toggleSshPasswordAuth} class="rounded border-input" />
										<span>{i18n.t('services.sshAllowPassword')}</span>
									</label>
									{#if sshPasswordAuth}
										<p class="text-xs text-warning-foreground">{i18n.t('services.sshPasswordWarning')}</p>
									{/if}

									<div>
										<p class="mb-2 text-xs font-semibold text-muted-foreground">{i18n.t('services.sshAuthorizedKeys', { count: sshKeys.length })}</p>
										{#if sshKeys.length > 0}
											<div class="space-y-1 mb-3">
												{#each sshKeys as key}
													<div class="flex items-center gap-2 rounded bg-muted/30 px-2 py-1">
														<code class="flex-1 text-xs truncate">{key}</code>
														<button onclick={() => removeSshKey(key)} class="text-xs text-destructive-foreground hover:text-destructive-foreground/80 shrink-0">{i18n.t('common.remove')}</button>
													</div>
												{/each}
											</div>
										{:else}
											<p class="mb-3 text-xs text-muted-foreground">{i18n.t('services.sshNoKeys')}</p>
										{/if}
										<div class="flex gap-2">
											<input type="text" bind:value={sshNewKey} placeholder="ssh-ed25519 AAAA... user@host"
												class="flex-1 h-8 rounded-md border border-input bg-background px-2 text-xs font-mono" />
											<Button size="xs" onclick={addSshKey} disabled={!sshNewKey.trim()}>{i18n.t('services.sshAddKey')}</Button>
										</div>
									</div>
								</div>
							{:else if proto.name === 'rest-server'}
								<div class="space-y-4">
									<div class="max-w-md">
										<label for="rest-path" class="text-xs text-muted-foreground">{i18n.t('services.restStoragePath')}</label>
										<div class="mt-1 flex items-stretch gap-2">
											<input id="rest-path" type="text" bind:value={restServerPath} placeholder="/fs/first/backups"
												class="flex-1 rounded-md border border-input bg-background px-3 py-1.5 font-mono text-sm" />
											<Button size="sm" onclick={saveRestConfig}>{i18n.t('common.save')}</Button>
										</div>
										<p class="mt-1 text-xs text-muted-foreground">{i18n.t('services.restStoragePathHelp')}</p>
									</div>

									<div class="rounded-md border border-border p-3 max-w-md">
										<div class="flex items-center justify-between gap-3">
											<div>
												<p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('services.restCredentials')}</p>
												<p class="mt-1 text-xs text-muted-foreground">{i18n.t('services.restCredentialsHelp')} <code class="font-mono">https://&lt;user&gt;:&lt;password&gt;@&lt;host&gt;:8000/&lt;path&gt;</code></p>
											</div>
											<div class="flex gap-2">
												{#if restCredentials}
													<Button size="xs" variant="secondary" onclick={() => { restPasswordRevealed = !restPasswordRevealed; }}>
														{restPasswordRevealed ? i18n.t('services.hide') : i18n.t('services.show')}
													</Button>
												{:else}
													<Button size="xs" variant="secondary" onclick={loadRestCredentials} disabled={restCredentialsLoading}>
														{restCredentialsLoading ? i18n.t('services.loading') : i18n.t('services.show')}
													</Button>
												{/if}
												<Button size="xs" variant="destructive" onclick={rotateRestCredentials}>{i18n.t('services.rotate')}</Button>
											</div>
										</div>
										{#if restCredentials}
											<div class="mt-3 space-y-2 text-xs">
												<div class="flex items-center gap-2">
													<span class="w-24 text-muted-foreground">{i18n.t('services.username')}</span>
													<code class="flex-1 rounded bg-muted/40 px-2 py-1 font-mono">{restCredentials.username}</code>
													<Button size="xs" variant="ghost" onclick={() => copyToClipboard(restCredentials!.username, 'rest-username')}>
														{copiedKey === 'rest-username' ? i18n.t('services.copied') : i18n.t('services.copy')}
													</Button>
												</div>
												<div class="flex items-center gap-2">
													<span class="w-24 text-muted-foreground">{i18n.t('services.password')}</span>
													<code class="flex-1 rounded bg-muted/40 px-2 py-1 font-mono">
														{restPasswordRevealed ? restCredentials.password : '•'.repeat(restCredentials.password.length)}
													</code>
													<Button size="xs" variant="ghost" onclick={() => copyToClipboard(restCredentials!.password, 'rest-password')}>
														{copiedKey === 'rest-password' ? i18n.t('services.copied') : i18n.t('services.copy')}
													</Button>
												</div>
											</div>
										{/if}
									</div>

									<div class="rounded-md border border-border p-3 max-w-md">
										<button type="button"
											onclick={() => { caCertExpanded = !caCertExpanded; if (caCertExpanded) loadCaCert(); }}
											class="flex w-full items-start justify-between gap-3 text-left">
											<div>
												<p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('services.trustedCa')}</p>
												<p class="mt-1 text-xs text-muted-foreground">
													{#if acmeIsPublic}
														{i18n.t('services.trustedCaAcme')}
													{:else}
														{i18n.t('services.trustedCaHelp')}
													{/if}
												</p>
											</div>
											<span class="mt-0.5 shrink-0 text-xs text-muted-foreground">{caCertExpanded ? '▾' : '▸'}</span>
										</button>
										{#if caCertExpanded}
											<div class="mt-3 space-y-2">
												{#if caCertLoading}
													<p class="text-xs text-muted-foreground">{i18n.t('services.loading')}</p>
												{:else if caCertPem}
													<textarea readonly rows="6" value={caCertPem}
														class="w-full rounded-md border border-input bg-muted/20 px-3 py-2 font-mono text-xs"></textarea>
													<div class="flex gap-2">
														<Button size="xs" variant="ghost" onclick={() => copyToClipboard(caCertPem!, 'ca-cert')}>
															{copiedKey === 'ca-cert' ? i18n.t('services.copied') : i18n.t('services.copy')}
														</Button>
														<Button size="xs" variant="ghost" onclick={downloadCaCert}>{i18n.t('services.downloadCrt')}</Button>
													</div>
												{:else}
													<Button size="xs" variant="secondary" onclick={loadCaCert}>{i18n.t('services.loadCertificate')}</Button>
												{/if}
											</div>
										{/if}
									</div>
								</div>
							{:else}
								<p class="text-xs text-muted-foreground">{i18n.t('services.loading')}</p>
							{/if}
						</td>
					</tr>
				{/if}
{/snippet}

{#if loading}
	<p class="text-muted-foreground">{i18n.t('services.loading')}</p>
{:else}
	<div class="grid items-start gap-8 xl:grid-cols-[minmax(0,48rem)_minmax(18rem,1fr)]">
	<table class="w-full text-sm">
		<thead>
			<tr>
				<th class="w-[180px] border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('services.colService')}</th>
				<th class="w-[100px] border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('services.colStatus')}</th>
				<th class="w-[100px] border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('services.colRunning')}</th>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('services.colActions')}</th>
			</tr>
		</thead>
		<tbody>
			<!-- Sharing Protocols -->
			<tr><td colspan="4" class="pt-4 pb-1 px-3 text-xs font-semibold uppercase tracking-widest text-muted-foreground">{i18n.t('services.groupSharing')}</td></tr>
			{#each sharingProtocols as proto}
				{@render serviceRow(proto)}
			{/each}

			<!-- App Runtime -->
			<tr><td colspan="4" class="pt-6 pb-1 px-3 text-xs font-semibold uppercase tracking-widest text-muted-foreground">{i18n.t('services.groupAppRuntime')}</td></tr>
			<tr class="border-b border-border">
				<td class="p-3"><strong>Docker</strong></td>
				<td class="p-3">
					<Badge variant={dockerStatus?.enabled ? 'default' : 'secondary'}>
						{dockerStatus?.enabled ? i18n.t('services.enabledState') : i18n.t('services.disabledState')}
					</Badge>
				</td>
				<td class="p-3">
					<span class="inline-block h-2 w-2 rounded-full {dockerStatus?.running ? 'bg-success' : 'bg-muted-foreground'}"></span>
					<span class="ml-1 text-xs text-muted-foreground">{dockerStatus?.running ? i18n.t('services.runningState') : i18n.t('services.stoppedState')}</span>
				</td>
				<td class="p-3">
					<div class="flex gap-1.5">
					{#if dockerStatus?.enabled}
							<Button variant="secondary" size="xs" class="w-[65px] justify-center" onclick={disableDocker}>{i18n.t('services.disable')}</Button>
					{:else}
							<Button variant="secondary" size="xs" class="w-[65px] justify-center" onclick={async () => { if (!selectedFs) await loadFilesystems(); enableDocker(); }} disabled={dockerEnabling}>
								{dockerEnabling ? i18n.t('services.enablingProgress') : i18n.t('services.enable')}
							</Button>
					{/if}
						<Button variant="secondary" size="xs" onclick={() => { configOpen = configOpen === 'docker' ? null : 'docker'; if (configOpen === 'docker' && !dockerStatus?.enabled) loadFilesystems(); }}>
							{configOpen === 'docker' ? i18n.t('common.close') : i18n.t('services.configure')}
						</Button>
					</div>
				</td>
			</tr>
			{#if configOpen === 'docker'}
				<tr class="border-b border-border bg-muted/20">
					<td colspan="4" class="p-4">
						{#if dockerStatus?.enabled}
							<div class="flex flex-wrap gap-4 text-xs">
								{#if dockerStatus.storage_path}
									<span class="text-muted-foreground">{i18n.t('services.dockerStorage')} <code class="font-mono">{dockerStatus.storage_path}</code></span>
								{/if}
								{#if dockerStatus.docker_version}
									<span class="text-muted-foreground">{i18n.t('services.dockerVersion')} {dockerStatus.docker_version}</span>
								{/if}
								{#if dockerStatus.memory_bytes}
									<span class="text-muted-foreground">{i18n.t('services.dockerMemory')} {formatFixed(dockerStatus.memory_bytes / 1048576, 0)} MiB</span>
								{/if}
							</div>
							<div class="mt-3">
								<Button size="sm" variant="secondary" onclick={async () => {
									await withToast(() => client.call('apps.prune'), i18n.t('services.cleanupComplete'));
								}}>{i18n.t('services.cleanupUnusedImages')}</Button>
							</div>
						{:else}
							<div class="flex items-center gap-2">
								<label for="docker-fs" class="text-xs text-muted-foreground">{i18n.t('services.dockerStorageFs')}</label>
								<select id="docker-fs" bind:value={selectedFs} class="h-7 rounded-md border border-input bg-transparent px-2 text-xs">
									{#each filesystems.filter(f => f.mounted) as fs}
										<option value={fs.name}>{fs.name}</option>
									{/each}
								</select>
								<p class="text-xs text-muted-foreground">{i18n.t('services.dockerStorageFsHelp')}</p>
							</div>
						{/if}
					</td>
				</tr>
			{/if}
			<!-- System Services -->
			<tr><td colspan="4" class="pt-6 pb-1 px-3 text-xs font-semibold uppercase tracking-widest text-muted-foreground">{i18n.t('services.groupSystem')}</td></tr>
			{#each systemServices as proto}
				{@render serviceRow(proto)}
			{/each}
		</tbody>
	</table>
	<aside class="rounded-lg border border-border bg-muted/10 p-4 xl:sticky xl:top-4">
		<div class="flex items-center justify-between gap-3">
			<div>
				<h2 class="text-sm font-semibold">{i18n.t('services.activityTitle')}</h2>
				<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('services.activitySubtitle')}</p>
			</div>
			{#if serviceActivity.length > 0}
				<Button variant="ghost" size="xs" onclick={() => { serviceActivity = []; }}>{i18n.t('services.clear')}</Button>
			{/if}
		</div>
		{#if serviceActivity.length === 0}
			<div class="mt-4 rounded-md border border-dashed border-border p-4 text-xs text-muted-foreground">
				{i18n.t('services.activityEmpty')}
			</div>
		{:else}
			<div class="mt-4 space-y-3">
				{#each serviceActivity as entry (entry.id)}
					<div class="rounded-md border border-border/70 bg-background/50 p-3">
						<div class="flex items-start gap-2">
							<span class="mt-1.5 h-2 w-2 shrink-0 rounded-full {entry.status === 'pending' ? 'animate-pulse bg-warning' : entry.status === 'success' ? 'bg-success' : 'bg-destructive'}"></span>
							<div class="min-w-0 flex-1">
								<div class="flex items-baseline justify-between gap-2">
									<p class="text-xs font-medium">{activityAction(entry)} {entry.service}</p>
									<span class="shrink-0 text-xs text-muted-foreground">{formatTime(entry.time, { timeStyle: 'medium' })}</span>
								</div>
								<p class="mt-1 text-xs leading-relaxed text-muted-foreground">{activityDetail(entry)}</p>
							</div>
						</div>
					</div>
				{/each}
			</div>
		{/if}
		<a href="/logs" class="mt-4 inline-flex text-xs font-medium text-primary hover:underline">{i18n.t('services.viewLogs')}</a>
	</aside>
	</div>
{/if}
