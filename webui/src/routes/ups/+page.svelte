<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { getClient } from '$lib/client';
	import { withToast, error as toastError } from '$lib/toast.svelte';
	import { canMutatePage, mutationDeniedReason } from '$lib/permissions';
	import { formatFixed } from '$lib/format';
	import type { NutConfig, NutMode, UpsStatus } from '$lib/types';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';

	const client = getClient();

	// NUT configuration writes are admin-only server-side. ReadOnly keeps the
	// battery and runtime readout, which is the main reason to open this page.
	let upsRole = $state<string | null>(null);
	let upsScoped = $state(false);
	const canMutate = $derived(canMutatePage(upsRole, 'ups', upsScoped));
	const mutateReason = $derived(
		mutationDeniedReason(upsRole, 'ups', upsScoped) ?? undefined
	);

	function deniedByRole(): boolean {
		if (canMutate) return false;
		toastError(mutateReason ?? i18n.t('ups.denied'));
		return true;
	}

	let nutConfig: NutConfig | null = $state(null);
	let savingNut = $state(false);
	let upsStatus: UpsStatus | null = $state(null);
	let upsStatusInterval: ReturnType<typeof setInterval> | null = null;
	let nutMode: NutMode = $state('local');
	let nutDriver = $state('');
	let nutPort = $state('');
	let nutUpsName = $state('');
	let nutDescription = $state('');
	let nutRemoteHost = $state('');
	let nutRemotePort = $state('3493');
	let nutRemoteUsername = $state('');
	let nutRemotePassword = $state('');
	let nutShutdownPercent = $state('');
	let nutShutdownSeconds = $state('');
	let nutShutdownCommand = $state('');

	onMount(async () => {
		try {
			const identity = await client.call<{ role: string; scoped: boolean }>('auth.me');
			upsRole = identity.role;
			upsScoped = identity.scoped === true;
		} catch {
			upsRole = null;
		}
		await loadNut();
	});

	onDestroy(() => {
		stopUpsPolling();
	});

	async function loadNut() {
		nutConfig = await client.call<NutConfig>('system.nut.config.get');
		if (nutConfig) {
			nutMode = nutConfig.mode;
			nutDriver = nutConfig.driver;
			nutPort = nutConfig.port;
			nutUpsName = nutConfig.ups_name;
			nutDescription = nutConfig.description;
			nutRemoteHost = nutConfig.remote_host;
			nutRemotePort = nutConfig.remote_port.toString();
			nutRemoteUsername = nutConfig.remote_username;
			nutRemotePassword = nutConfig.remote_password;
			nutShutdownPercent = nutConfig.shutdown_on_battery_percent.toString();
			nutShutdownSeconds = nutConfig.shutdown_on_battery_seconds.toString();
			nutShutdownCommand = nutConfig.shutdown_command;
		}
		await refreshUpsStatus();
		startUpsPolling();
	}

	async function saveNut() {
		if (deniedByRole()) return;
		savingNut = true;
		await withToast(
			() => client.call('system.nut.config.update', {
				mode: nutMode,
				driver: nutDriver,
				port: nutPort,
				ups_name: nutUpsName,
				description: nutDescription,
				remote_host: nutRemoteHost,
				remote_port: parseInt(nutRemotePort) || 3493,
				remote_username: nutRemoteUsername,
				remote_password: nutRemotePassword,
				shutdown_on_battery_percent: parseInt(nutShutdownPercent) || undefined,
				shutdown_on_battery_seconds: parseInt(nutShutdownSeconds) || undefined,
				shutdown_command: nutShutdownCommand || undefined,
			}),
			i18n.t('ups.saved')
		);
		savingNut = false;
		await loadNut();
	}

	async function refreshUpsStatus() {
		try {
			upsStatus = await client.call<UpsStatus>('system.nut.status');
		} catch {
			upsStatus = null;
		}
	}

	function startUpsPolling() {
		stopUpsPolling();
		upsStatusInterval = setInterval(refreshUpsStatus, 5000);
	}

	function stopUpsPolling() {
		if (upsStatusInterval) {
			clearInterval(upsStatusInterval);
			upsStatusInterval = null;
		}
	}

	function upsStatusColor(s: string): string {
		if (s === 'OL' || s.startsWith('OL ')) return 'text-success-foreground';
		if (s.includes('OB')) return 'text-yellow-500';
		if (s.includes('LB')) return 'text-destructive-foreground';
		return 'text-muted-foreground';
	}

	function upsStatusLabel(s: string): string {
		return s.split(' ').map(code => {
			switch (code) {
				case 'OL': return i18n.t('ups.stateOL');
				case 'OB': return i18n.t('ups.stateOB');
				case 'LB': return i18n.t('ups.stateLB');
				case 'HB': return i18n.t('ups.stateHB');
				case 'RB': return i18n.t('ups.stateRB');
				case 'CHRG': return i18n.t('ups.stateCHRG');
				case 'DISCHRG': return i18n.t('ups.stateDISCHRG');
				case 'BYPASS': return i18n.t('ups.stateBYPASS');
				case 'CAL': return i18n.t('ups.stateCAL');
				case 'OFF': return i18n.t('ups.stateOFF');
				case 'OVER': return i18n.t('ups.stateOVER');
				case 'TRIM': return i18n.t('ups.stateTRIM');
				case 'BOOST': return i18n.t('ups.stateBOOST');
				case 'FSD': return i18n.t('ups.stateFSD');
				// Unknown NUT status flags are engine data; show them as-is.
				default: return code;
			}
		}).join(' / ');
	}

	function formatUpsRuntime(seconds: number): string {
		if (seconds >= 3600) {
			const h = Math.floor(seconds / 3600);
			const m = Math.floor((seconds % 3600) / 60);
			return i18n.t('ups.runtimeHoursMinutes', { hours: h, minutes: m });
		}
		const m = Math.floor(seconds / 60);
		const s = seconds % 60;
		return i18n.t('ups.runtimeMinutesSeconds', { minutes: m, seconds: s });
	}
</script>
<!-- Heading level 1 for this route: the shell repeats the same text in the top
     bar, but a screen-reader user needs a heading landmark on the page itself. -->
	<h1 class="sr-only">{i18n.t('nav.ups')}</h1>


<div>
	<p class="text-sm text-muted-foreground mt-0.5">{i18n.t('ups.subtitle')}</p>
</div>

<div class="mt-6">
	{#if !nutConfig}
		<p class="text-muted-foreground">{i18n.t('ups.loading')}</p>
	{:else}
		<div class="flex flex-col gap-6">
			{#if upsStatus?.available}
				<section class="rounded-lg border border-border p-5">
					<h3 class="mb-4 text-sm font-semibold">{i18n.t('ups.statusTitle')}</h3>
					<div class="grid grid-cols-2 gap-4 sm:grid-cols-4">
						<div>
							<p class="text-xs text-muted-foreground">{i18n.t('ups.status')}</p>
							<p class="text-lg font-semibold {upsStatusColor(upsStatus.status)}">
								{upsStatusLabel(upsStatus.status)}
							</p>
						</div>
						{#if upsStatus.battery_charge != null}
							<div>
								<p class="text-xs text-muted-foreground">{i18n.t('ups.battery')}</p>
								<p class="text-lg font-semibold">{formatFixed(upsStatus.battery_charge, 0)}%</p>
							</div>
						{/if}
						{#if upsStatus.battery_runtime != null}
							<div>
								<p class="text-xs text-muted-foreground">{i18n.t('ups.runtime')}</p>
								<p class="text-lg font-semibold">{formatUpsRuntime(upsStatus.battery_runtime)}</p>
							</div>
						{/if}
						{#if upsStatus.ups_load != null}
							<div>
								<p class="text-xs text-muted-foreground">{i18n.t('ups.load')}</p>
								<p class="text-lg font-semibold">{formatFixed(upsStatus.ups_load, 0)}%</p>
							</div>
						{/if}
						{#if upsStatus.input_voltage != null}
							<div>
								<p class="text-xs text-muted-foreground">{i18n.t('ups.inputVoltage')}</p>
								<p class="text-sm">{formatFixed(upsStatus.input_voltage, 1)} V</p>
							</div>
						{/if}
						{#if upsStatus.output_voltage != null}
							<div>
								<p class="text-xs text-muted-foreground">{i18n.t('ups.outputVoltage')}</p>
								<p class="text-sm">{formatFixed(upsStatus.output_voltage, 1)} V</p>
							</div>
						{/if}
						{#if upsStatus.ups_model}
							<div>
								<p class="text-xs text-muted-foreground">{i18n.t('ups.model')}</p>
								<p class="text-sm">{upsStatus.ups_model}</p>
							</div>
						{/if}
						{#if upsStatus.ups_serial}
							<div>
								<p class="text-xs text-muted-foreground">{i18n.t('ups.serial')}</p>
								<p class="text-sm font-mono">{upsStatus.ups_serial}</p>
							</div>
						{/if}
					</div>
				</section>
			{/if}

			<section class="rounded-lg border border-border p-5">
				<h3 class="mb-4 text-sm font-semibold">{i18n.t('ups.sourceTitle')}</h3>
				<div class="mb-4 inline-flex rounded-md border border-input bg-background p-0.5 text-sm">
					<button type="button"
						class="rounded px-3 py-1 {nutMode === 'local' ? 'bg-muted font-semibold' : 'text-muted-foreground'}"
						onclick={() => nutMode = 'local'}>{i18n.t('ups.sourceLocal')}</button>
					<button type="button"
						class="rounded px-3 py-1 {nutMode === 'remote' ? 'bg-muted font-semibold' : 'text-muted-foreground'}"
						onclick={() => nutMode = 'remote'}>{i18n.t('ups.sourceRemote')}</button>
				</div>

				{#if nutMode === 'local'}
					<div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
						<div>
							<label for="nut-driver" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.driver')}</label>
							<select id="nut-driver" bind:value={nutDriver}
								class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm">
								<option value="usbhid-ups">{i18n.t('ups.driverUsbhid')}</option>
								<option value="blazer_usb">{i18n.t('ups.driverBlazer')}</option>
								<option value="nutdrv_qx">{i18n.t('ups.driverNutdrvQx')}</option>
								<option value="snmp-ups">{i18n.t('ups.driverSnmp')}</option>
								<option value="apcsmart">{i18n.t('ups.driverApcsmart')}</option>
							</select>
							<p class="mt-0.5 text-[0.6rem] text-muted-foreground">{i18n.t('ups.driverHelp')}</p>
						</div>
						<div>
							<label for="nut-port" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.port')}</label>
							<input id="nut-port" type="text" bind:value={nutPort}
								class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm font-mono" />
							<p class="mt-0.5 text-[0.6rem] text-muted-foreground">{i18n.t('ups.portHelp')}</p>
						</div>
						<div>
							<label for="nut-name" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.upsName')}</label>
							<input id="nut-name" type="text" bind:value={nutUpsName}
								class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
							<p class="mt-0.5 text-[0.6rem] text-muted-foreground">{i18n.t('ups.upsNameHelp')}</p>
						</div>
						<div class="sm:col-span-2 lg:col-span-3">
							<label for="nut-desc" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.description')}</label>
							<input id="nut-desc" type="text" bind:value={nutDescription} placeholder={i18n.t('ups.descriptionPlaceholder')}
								class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
						</div>
					</div>
				{:else}
					<div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
						<div class="sm:col-span-2">
							<label for="nut-rhost" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.serverHost')}</label>
							<input id="nut-rhost" type="text" bind:value={nutRemoteHost} placeholder={i18n.t('ups.serverHostPlaceholder')}
								class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm font-mono" />
							<p class="mt-0.5 text-[0.6rem] text-muted-foreground">{i18n.t('ups.serverHostHelp')}</p>
						</div>
						<div>
							<label for="nut-rport" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.port')}</label>
							<input id="nut-rport" type="number" min="1" max="65535" bind:value={nutRemotePort}
								class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm font-mono" />
							<p class="mt-0.5 text-[0.6rem] text-muted-foreground">{i18n.t('ups.remotePortHelp')}</p>
						</div>
						<div>
							<label for="nut-rname" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.upsName')}</label>
							<input id="nut-rname" type="text" bind:value={nutUpsName}
								class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
							<p class="mt-0.5 text-[0.6rem] text-muted-foreground">{i18n.t('ups.remoteUpsNameHelp')}</p>
						</div>
						<div>
							<label for="nut-ruser" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.username')}</label>
							<input id="nut-ruser" type="text" bind:value={nutRemoteUsername}
								class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
							<p class="mt-0.5 text-[0.6rem] text-muted-foreground">{i18n.t('ups.usernameHelp')}</p>
						</div>
						<div>
							<label for="nut-rpass" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.password')}</label>
							<input id="nut-rpass" type="password" bind:value={nutRemotePassword}
								class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
						</div>
					</div>
				{/if}
			</section>

			<section class="rounded-lg border border-border p-5">
				<h3 class="mb-4 text-sm font-semibold">{i18n.t('ups.shutdownPolicy')}</h3>
				<div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
					<div>
						<label for="nut-pct" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.batteryThreshold')}</label>
						<input id="nut-pct" type="number" min="0" max="100" bind:value={nutShutdownPercent}
							class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
						<p class="mt-0.5 text-[0.6rem] text-muted-foreground">{i18n.t('ups.batteryThresholdHelp')}</p>
					</div>
					<div>
						<label for="nut-secs" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.onBatteryTimeout')}</label>
						<input id="nut-secs" type="number" min="0" bind:value={nutShutdownSeconds}
							class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
						<p class="mt-0.5 text-[0.6rem] text-muted-foreground">{i18n.t('ups.onBatteryTimeoutHelp')}</p>
					</div>
					<div>
						<label for="nut-cmd" class="mb-1 block text-xs text-muted-foreground">{i18n.t('ups.shutdownCommand')}</label>
						<input id="nut-cmd" type="text" bind:value={nutShutdownCommand}
							class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm font-mono" />
					</div>
				</div>
			</section>

			<div>
				<Button onclick={saveNut} disabled={savingNut}>
					{savingNut ? i18n.t('ups.saving') : i18n.t('ups.save')}
				</Button>
				<span class="ml-2 text-xs text-muted-foreground">{i18n.t('ups.restartNote')}</span>
			</div>
		</div>
	{/if}
</div>
