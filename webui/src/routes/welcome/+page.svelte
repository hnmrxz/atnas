<script lang="ts">
	import { getContext, onMount, tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { getClient } from '$lib/client';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { error as showError } from '$lib/toast.svelte';
	import { sysInfoRefresh } from '$lib/sysInfoRefresh.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import type {
		AuthMe,
		BackupScheduleEntry,
		Filesystem,
		NetworkState,
		ProtocolStatus,
		SystemInfo,
		TailscaleStatus,
		UserInfo
	} from '$lib/types';
	import {
		SETUP_SESSION_CONTEXT,
		SETUP_STEP_IDS,
		emptySetupFacts,
		emptySetupPersistence,
		firstRunHref,
		firstRunSteps,
		hasAnyShare,
		readSetupPersistence,
		setupNextIndex,
		setupPreviousIndex,
		setupResumeIndex,
		setupSkipStep,
		setupSteps,
		type SetupFacts,
		type SetupPersistence,
		type SetupSessionContext,
		type SetupStepId
	} from '$lib/first-run';
	import StepWelcome from './StepWelcome.svelte';
	import StepAdmin from './StepAdmin.svelte';
	import StepNetwork from './StepNetwork.svelte';
	import StepStorage from './StepStorage.svelte';
	import StepAccess from './StepAccess.svelte';
	import StepFinish from './StepFinish.svelte';

	/**
	 * First-run setup wizard — its own route so it can be linked, tested and
	 * reached again from Help ("Run setup again").
	 *
	 * State model: the ordered steps and their completion predicates live in
	 * `$lib/first-run.ts` and are derived from real RPC answers. The ONLY state
	 * this page owns is completion/skip/resume, persisted server-side under the
	 * single settings key `setup_wizard`; localStorage is deliberately not used,
	 * so a different browser sees the same answer.
	 *
	 * The page is a normal route inside the authenticated shell, so it is never
	 * a trap: the sidebar and topbar stay available even if a write fails.
	 */

	/** Lets a test render each step server-side; a route never passes this. */
	let { initialStep = null }: { initialStep?: SetupStepId | null } = $props();

	const session = getContext<SetupSessionContext | undefined>(SETUP_SESSION_CONTEXT);

	const SHARE_LIST_METHODS = [
		'share.nfs.list',
		'share.smb.list',
		'share.iscsi.list',
		'share.nvmeof.list'
	] as const;

	interface SetupSettingsResponse {
		tls_domain?: string | null;
		tls_acme_enabled?: boolean;
		[key: string]: unknown;
	}

	let facts = $state<SetupFacts>(emptySetupFacts());
	let persistence = $state<SetupPersistence>(emptySetupPersistence(false));
	let systemInfo = $state<SystemInfo | null>(null);
	let me = $state<AuthMe | null>(null);
	let admins = $state<UserInfo[] | null>(null);
	let filesystems = $state<Filesystem[] | null>(null);
	let skipped = $state<SetupStepId[]>([]);
	let loading = $state(true);
	let loadError = $state('');
	let saveError = $state('');
	let busy = $state(false);
	let stepIndex = $state(
		untrack(() => (initialStep ? Math.max(0, SETUP_STEP_IDS.indexOf(initialStep)) : 0))
	);
	let headingEl = $state<HTMLHeadingElement | null>(null);
	let hostnameDraft = $state('');
	let hostnameSaving = $state(false);
	let hostnameSaved = $state(false);
	let hostnameError = $state('');
	let passwordPending = $state(false);
	let passwordError = $state('');
	let passwordChanged = $state(false);

	let steps = $derived(setupSteps(facts));
	let currentStep = $derived(steps[stepIndex] ?? steps[0]);
	let checklist = $derived(firstRunSteps(facts));
	let adminCount = $derived(admins === null ? null : admins.filter((user) => user.role === 'admin').length);
	let denied = $derived(!loading && me !== null && me.role !== 'admin');

	function settledValue<T>(results: PromiseSettledResult<unknown>[], index: number): T | null {
		const entry = results[index];
		return entry !== undefined && entry.status === 'fulfilled' ? (entry.value as T) : null;
	}

	function rejectionMessage(result: PromiseSettledResult<unknown> | undefined): string {
		if (!result || result.status !== 'rejected') return '';
		return result.reason instanceof Error ? result.reason.message : String(result.reason);
	}

	function addressesOf(network: NetworkState): string[] {
		const lines: string[] = [];
		for (const iface of network.interfaces ?? []) {
			for (const address of iface.ipv4_addresses ?? []) lines.push(`${iface.name}: ${address}`);
			for (const address of iface.ipv6_addresses ?? []) lines.push(`${iface.name}: ${address}`);
		}
		return lines;
	}

	async function load(): Promise<void> {
		loading = true;
		loadError = '';
		const client = getClient();
		const results = await Promise.allSettled([
			client.call<SetupSettingsResponse>('system.settings.get'),
			client.call<SystemInfo>('system.info'),
			client.call<AuthMe>('auth.me'),
			client.call<UserInfo[]>('auth.list_users'),
			client.call<NetworkState>('system.network.get'),
			client.call<Filesystem[]>('fs.list'),
			client.call<ProtocolStatus[]>('service.protocol.list'),
			client.call<TailscaleStatus>('system.tailscale.get'),
			client.call<BackupScheduleEntry[]>('backup.schedule.list'),
			...SHARE_LIST_METHODS.map((method) => client.call<unknown[]>(method))
		]);

		const settings = settledValue<SetupSettingsResponse>(results, 0);
		const info = settledValue<SystemInfo>(results, 1);
		const currentUser = settledValue<AuthMe>(results, 2);
		const users = settledValue<UserInfo[]>(results, 3);
		const network = settledValue<NetworkState>(results, 4);
		const fs = settledValue<Filesystem[]>(results, 5);
		const protocols = settledValue<ProtocolStatus[]>(results, 6);
		const tailscale = settledValue<TailscaleStatus>(results, 7);
		const schedule = settledValue<BackupScheduleEntry[]>(results, 8);

		const shareSizes = SHARE_LIST_METHODS.map((_, offset) => {
			const entry = results[9 + offset];
			if (!entry || entry.status !== 'fulfilled') return null;
			const list = entry.value;
			return Array.isArray(list) ? list.length : 0;
		});

		if (settings === null) {
			loadError = rejectionMessage(results[0]);
		}

		systemInfo = info;
		me = currentUser;
		admins = users;
		filesystems = fs;

		const sshProtocol = protocols?.find((protocol) => protocol.name === 'ssh') ?? null;
		const tlsDomain =
			typeof settings?.tls_domain === 'string' && settings.tls_domain.trim() !== ''
				? settings.tls_domain
				: null;

		facts = {
			hasFilesystem: fs === null ? null : fs.length > 0,
			hasShare: hasAnyShare(shareSizes),
			hasBackupSchedule: schedule === null ? null : schedule.length > 0,
			hostname: info?.hostname ?? null,
			role: currentUser?.role ?? null,
			scoped: currentUser?.scoped === true,
			mustChangePassword: session?.mustChangePassword ?? false,
			networkAddresses: network === null ? null : addressesOf(network),
			ssh: sshProtocol ? { enabled: sshProtocol.enabled, running: sshProtocol.running } : null,
			tls: settings
				? { acmeEnabled: settings.tls_acme_enabled === true, domain: tlsDomain }
				: null,
			remote: tailscale
				? {
						enabled: tailscale.enabled,
						connected: tailscale.connected,
						address: tailscale.ip ?? null
					}
				: null
		};

		persistence = readSetupPersistence(settings) ?? emptySetupPersistence(false);
		// A completed/skipped wizard starts a fresh run ("Run setup again"), so
		// the previous run's skip record must not leak into the new summary.
		skipped =
			persistence.completed || persistence.skipped
				? []
				: [...persistence.skippedSteps];

		if (hostnameDraft === '' && facts.hostname) hostnameDraft = facts.hostname;
		if (!initialStep) stepIndex = setupResumeIndex(persistence, setupSteps(facts));
		loading = false;
	}

	onMount(() => {
		void load();
	});

	async function persist(patch: Partial<SetupPersistence>): Promise<boolean> {
		if (!persistence.supported) return false;
		const next: SetupPersistence = { ...persistence, ...patch };
		try {
			await getClient().call('system.settings.update', {
				setup_wizard: {
					completed: next.completed,
					skipped: next.skipped,
					step: next.step,
					skipped_steps: next.skippedSteps
				}
			});
			persistence = next;
			saveError = '';
			return true;
		} catch (error) {
			saveError = error instanceof Error ? error.message : String(error);
			return false;
		}
	}

	function goTo(index: number, patch: Partial<SetupPersistence> = {}): void {
		const next = Math.min(Math.max(index, 0), steps.length - 1);
		if (next !== stepIndex) stepIndex = next;
		// Remember where to resume (and which steps were skipped) even when the
		// index did not change. A failure is surfaced but does not block
		// navigation: the page stays usable and the state is simply re-derived.
		void persist({ ...patch, step: steps[next]?.id ?? null });
		void tick().then(() => headingEl?.focus());
	}

	function skipCurrentStep(): void {
		const step = currentStep;
		if (!step || !step.skippable) return;
		skipped = setupSkipStep(skipped, step.id);
		goTo(stepIndex + 1, { skippedSteps: skipped });
	}

	async function saveHostname(): Promise<void> {
		const name = hostnameDraft.trim();
		hostnameSaved = false;
		hostnameError = '';
		if (!name) {
			hostnameError = i18n.t('welcome.step.welcome.nameRequired');
			return;
		}
		if (name === facts.hostname) return;
		hostnameSaving = true;
		try {
			await getClient().call('system.settings.update', { hostname: name });
			facts = { ...facts, hostname: name };
			hostnameDraft = name;
			hostnameSaved = true;
			// The shell's footer/title read system.info; refresh it so the new
			// device name is visible without a manual reload.
			sysInfoRefresh.trigger();
		} catch (error) {
			hostnameError = error instanceof Error ? error.message : String(error);
		} finally {
			hostnameSaving = false;
		}
	}

	async function setPassword(newPassword: string): Promise<void> {
		// Never target a username supplied by the caller: only the session's own
		// account can be changed from here, and only when the engine already
		// flagged it as a default password.
		const username = me?.username ?? session?.username ?? null;
		if (!username || newPassword.length < 8) return;
		passwordPending = true;
		passwordError = '';
		passwordChanged = false;
		try {
			await getClient().call('auth.change_password', {
				username,
				new_password: newPassword
			});
			passwordChanged = true;
			facts = { ...facts, mustChangePassword: false };
		} catch (error) {
			passwordError = error instanceof Error ? error.message : String(error);
		} finally {
			passwordPending = false;
		}
	}

	async function finish(): Promise<void> {
		if (busy) return;
		if (!persistence.supported) {
			await goto('/');
			return;
		}
		busy = true;
		const saved = await persist({
			completed: true,
			skipped: false,
			step: null,
			skippedSteps: []
		});
		busy = false;
		if (!saved) {
			showError(i18n.t('welcome.saveFailed', { message: saveError }));
			return;
		}
		await goto('/');
	}

	async function skipSetup(): Promise<void> {
		if (busy) return;
		if (!persistence.supported) {
			await goto('/');
			return;
		}
		busy = true;
		const saved = await persist({
			skipped: true,
			completed: false,
			step: null,
			skippedSteps: []
		});
		busy = false;
		// Escape now even if the write failed: the shell is still around the
		// page, but one click must never leave the operator stuck here.
		if (!saved) showError(i18n.t('welcome.saveFailed', { message: saveError }));
		await goto('/');
	}
</script>

<div class="mx-auto w-full max-w-3xl" aria-busy={loading}>
	<div class="mb-4 flex flex-wrap items-start justify-between gap-3">
		<div class="min-w-0">
			<h1 class="text-xl font-bold">{i18n.t('welcome.title')}</h1>
			<p class="mt-1 max-w-2xl text-sm text-muted-foreground">{i18n.t('welcome.subtitle')}</p>
		</div>
		<div class="flex flex-col items-end gap-1">
			<Button variant="ghost" size="sm" onclick={skipSetup} disabled={busy || loading}>
				{i18n.t('welcome.skipSetup')}
			</Button>
			<span class="text-xs text-muted-foreground">{i18n.t('welcome.skipSetupHint')}</span>
		</div>
	</div>

	{#if loadError}
		<div class="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted/40 px-4 py-2 text-sm" role="alert">
			<span class="flex-1">{i18n.t('welcome.loadError', { message: loadError })}</span>
			<Button size="sm" variant="outline" onclick={load}>{i18n.t('welcome.retry')}</Button>
		</div>
	{/if}

	{#if denied}
		<Card>
			<CardContent class="py-6">
				<h2 class="text-base font-bold">{i18n.t('welcome.deniedTitle')}</h2>
				<p class="mt-1 text-sm text-muted-foreground">{i18n.t('welcome.deniedBody')}</p>
				<Button class="mt-4" href="/">{i18n.t('welcome.deniedBack')}</Button>
			</CardContent>
		</Card>
	{:else}
		{#if loading}
			<p class="mb-3 text-xs text-muted-foreground" aria-busy="true">{i18n.t('welcome.loading')}</p>
		{/if}
		<!-- Step indicator. `aria-current="step"` plus a full "Step N of M" name
		     per item means a screen reader announces the current step, not just
		     a row of numbers. -->
		<nav aria-label={i18n.t('welcome.stepsAria')}>
			<ol class="flex flex-wrap gap-1.5">
				{#each steps as step, index (step.id)}
					<li
						aria-current={index === stepIndex ? 'step' : undefined}
						class="flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs {index === stepIndex
							? 'border-primary/50 bg-primary/5 text-foreground'
							: 'border-border text-muted-foreground'}"
					>
						<span aria-hidden="true">{index + 1}</span>
						<span class="sr-only">
							{i18n.t('welcome.stepPosition', { index: index + 1, count: steps.length })}:
							{i18n.t(`welcome.step.${step.id}.title`)}{index === stepIndex
								? `, ${i18n.t('welcome.currentStep')}`
								: ''}
						</span>
						<span aria-hidden="true" class="hidden sm:inline">{i18n.t(`welcome.step.${step.id}.title`)}</span>
						{#if step.done}
							<Badge variant="secondary">{i18n.t('welcome.done')}</Badge>
						{/if}
					</li>
				{/each}
			</ol>
		</nav>

		<section class="mt-4" aria-labelledby="welcome-step-heading">
			<div class="mb-3 flex flex-wrap items-baseline justify-between gap-2">
				<h2
					id="welcome-step-heading"
					bind:this={headingEl}
					tabindex="-1"
					class="text-lg font-semibold focus:outline-none"
				>
					{i18n.t(`welcome.step.${currentStep.id}.title`)}
				</h2>
				<span class="text-xs text-muted-foreground">
					{i18n.t('welcome.stepPosition', { index: stepIndex + 1, count: steps.length })}
				</span>
			</div>

			{#if currentStep.id === 'welcome'}
				<StepWelcome
					bind:draft={hostnameDraft}
					hostname={facts.hostname}
					version={systemInfo?.version ?? null}
					kernel={systemInfo?.kernel ?? null}
					saving={hostnameSaving}
					saved={hostnameSaved}
					error={hostnameError}
					onSave={saveHostname}
				/>
			{:else if currentStep.id === 'admin'}
				<StepAdmin
					username={me?.username ?? null}
					role={me?.role ?? null}
					scoped={me?.scoped === true}
					adminCount={adminCount}
					mustChangePassword={facts.mustChangePassword}
					pending={passwordPending}
					error={passwordError}
					changed={passwordChanged}
					onSetPassword={setPassword}
				/>
			{:else if currentStep.id === 'network'}
				<StepNetwork addresses={facts.networkAddresses} />
			{:else if currentStep.id === 'storage'}
				<StepStorage filesystems={filesystems} createHref={firstRunHref('filesystem')} />
			{:else if currentStep.id === 'access'}
				<StepAccess ssh={facts.ssh} tls={facts.tls} remote={facts.remote} />
			{:else}
				<StepFinish steps={steps} checklist={checklist} skipped={skipped} supported={persistence.supported} />
			{/if}
		</section>

		{#if saveError}
			<p class="mt-3 text-sm text-destructive-foreground" role="alert">
				{i18n.t('welcome.saveFailed', { message: saveError })}
			</p>
		{/if}

		<div class="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
			<div class="flex flex-wrap items-center gap-2">
				<Button variant="outline" onclick={() => goTo(setupPreviousIndex(stepIndex))} disabled={stepIndex === 0}>
					{i18n.t('welcome.back')}
				</Button>
				{#if currentStep.skippable && !currentStep.done}
					<Button variant="ghost" onclick={skipCurrentStep}>{i18n.t('welcome.skipStep')}</Button>
				{/if}
			</div>
			<div class="flex items-center gap-2">
				{#if stepIndex === steps.length - 1}
					<Button onclick={finish} disabled={busy || loading}>{i18n.t('welcome.finishAction')}</Button>
				{:else}
					<Button onclick={() => goTo(setupNextIndex(stepIndex, steps.length))}>
						{i18n.t('welcome.next')}
					</Button>
				{/if}
			</div>
		</div>
	{/if}
</div>
