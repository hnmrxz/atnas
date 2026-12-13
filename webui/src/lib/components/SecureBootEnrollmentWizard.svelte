<!--
	Highly-experimental Secure Boot enrollment ceremony wizard. Polls
	`system.secure_boot.enrollment.status` and renders the right step
	for the current phase. Shown only when the readiness probe is
	green — the parent decides visibility via the `visible` prop.

	The state machine lives in the engine; this component is a thin
	view + button driver. Per-vendor BIOS hints are matched on the
	DMI manufacturer string. The generic block is always visible —
	vendor hints rot faster than the generic "Erase PK" instruction.

	Every operator-visible sentence comes from the catalogue
	(`secureBoot.*`, owned by the hardware fragment) and is read at
	render time, so switching language re-labels the step that is
	currently on screen. Engine values stay verbatim: the phase
	identifier (mapped to a label, with the raw identifier as the
	fallback for a phase this build does not know), the abort reason,
	the filesystem names, and the BIOS menu paths inside the vendor
	hints, which the firmware prints in English.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { rebootState } from '$lib/reboot.svelte';
	import { formatComponents } from '$lib/format';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import type { SecureBootEnrollmentStatusResponse } from '$lib/types';
	import { ShieldCheck, AlertTriangle, RefreshCw } from '@lucide/svelte';

	interface Props {
		/** Parent gates visibility — typically true when readiness is
		 * green or when enrollment is already in flight. */
		visible: boolean;
		/** `summary.system?.manufacturer` from system.hardware.summary.
		 * Used to pick the vendor-specific BIOS hint. */
		manufacturer: string | null | undefined;
	}
	const { visible, manufacturer }: Props = $props();

	const client = getClient();

	let enrollment: SecureBootEnrollmentStatusResponse | null = $state(null);
	let loading = $state(true);
	let busy = $state(false);
	let showJournal = $state(false);
	let pollTimer: ReturnType<typeof setInterval> | null = null;

	async function refresh() {
		try {
			enrollment = await client.call<SecureBootEnrollmentStatusResponse>(
				'system.secure_boot.enrollment.status',
			);
		} catch {
			enrollment = null;
		}
		loading = false;
	}

	onMount(() => {
		refresh();
		// Light polling so a state transition that happened in another
		// tab (or after the operator's BIOS dance + reboot) shows up
		// without manual refresh. 5 s is conservative; the engine call
		// is just a JSON read so the cost is negligible.
		pollTimer = setInterval(refresh, 5_000);
	});

	onDestroy(() => {
		if (pollTimer) clearInterval(pollTimer);
	});

	async function begin() {
		const ok = await confirm(
			i18n.t('secureBoot.beginTitle'),
			i18n.t('secureBoot.beginBody'),
			{ confirmLabel: i18n.t('secureBoot.beginAction') },
		);
		if (!ok) return;
		busy = true;
		const result = await withToast(
			() => client.call<SecureBootEnrollmentStatusResponse>('system.secure_boot.enrollment.begin'),
			i18n.t('secureBoot.startedToast'),
		);
		busy = false;
		if (result) {
			enrollment = result;
			rebootState.set();
		}
	}

	async function abort() {
		// Abort copy depends on whether a rebuild has actually
		// happened in this ceremony. Without that distinction the
		// dialog used to tell every operator they'd need to run
		// atnas-rebuild again to revert — even when the overlay
		// file was the only thing written and the running system
		// was untouched. The engine tracks rebuild_triggered_at;
		// we just branch on it.
		const rebuilt = enrollment?.rebuild_triggered_at !== null
			&& enrollment?.rebuild_triggered_at !== undefined;
		const ok = await confirm(
			i18n.t('secureBoot.abortTitle'),
			i18n.t(rebuilt ? 'secureBoot.abortRebuiltBody' : 'secureBoot.abortBody'),
			{ confirmLabel: i18n.t('secureBoot.abortAction') },
		);
		if (!ok) return;
		busy = true;
		const result = await withToast(
			() => client.call<SecureBootEnrollmentStatusResponse>(
				'system.secure_boot.enrollment.abort',
				{ reason: 'operator aborted via wizard' },
			),
			i18n.t('secureBoot.abortedToast'),
		);
		busy = false;
		if (result) enrollment = result;
	}

	async function rebuild() {
		busy = true;
		const result = await withToast(
			() => client.call<{ triggered: boolean }>('system.secure_boot.enrollment.rebuild'),
			i18n.t('secureBoot.rebuildToast'),
		);
		busy = false;
		if (result) {
			// Bump the poll immediately so the status flips to
			// `running` without waiting the 5 s tick.
			await refresh();
		}
	}

	async function complete() {
		busy = true;
		const result = await withToast(
			() => client.call<SecureBootEnrollmentStatusResponse>('system.secure_boot.enrollment.complete'),
			i18n.t('secureBoot.completeToast'),
		);
		busy = false;
		if (result) enrollment = result;
	}

	/** Engine phase identifier → catalogue key. */
	const PHASE_KEYS: Record<string, string> = {
		not_started: 'secureBoot.phaseNotStarted',
		overlay_written: 'secureBoot.phaseOverlayWritten',
		post_enrollment: 'secureBoot.phasePostEnrollment',
		complete: 'secureBoot.phaseComplete',
		aborted: 'secureBoot.phaseAborted'
	};

	/** A phase this build does not know still shows something meaningful. */
	function phaseLabel(kind: string): string {
		const key = PHASE_KEYS[kind];
		return key ? i18n.t(key) : kind.replace('_', ' ');
	}

	// Per-vendor BIOS hints. Matched case-insensitively on the leading
	// token of the DMI manufacturer string. New vendors land here as
	// operators report them. Falling back to the generic block is fine
	// — vendor steps shouldn't be the only path to enrollment.
	//
	// The menu paths stay in English: they name entries the firmware
	// itself prints in English, so translating them would point the
	// operator at a menu that does not exist on their screen.
	function vendorHint(mfr: string | null | undefined): { vendor: string; stepsKey: string } | null {
		if (!mfr) return null;
		const m = mfr.toLowerCase();
		if (m.startsWith('supermicro')) {
			return { vendor: 'Supermicro', stepsKey: 'secureBoot.stepsSupermicro' };
		}
		if (m.startsWith('asrock')) {
			return { vendor: 'ASRock Rack', stepsKey: 'secureBoot.stepsAsrock' };
		}
		if (m.startsWith('asus')) {
			return { vendor: 'ASUS', stepsKey: 'secureBoot.stepsAsus' };
		}
		if (m.startsWith('gigabyte')) {
			return { vendor: 'Gigabyte', stepsKey: 'secureBoot.stepsGigabyte' };
		}
		if (m.startsWith('lenovo')) {
			return { vendor: 'Lenovo', stepsKey: 'secureBoot.stepsLenovo' };
		}
		if (m.startsWith('framework')) {
			return { vendor: 'Framework', stepsKey: 'secureBoot.stepsFramework' };
		}
		if (m.startsWith('dell')) {
			return { vendor: 'Dell', stepsKey: 'secureBoot.stepsDell' };
		}
		if (m.startsWith('hewlett packard') || m.startsWith('hp')) {
			return { vendor: 'HPE / HP', stepsKey: 'secureBoot.stepsHpe' };
		}
		return null;
	}

	const hint = $derived(vendorHint(manufacturer));
</script>

<!-- Shared by the post-enrollment and complete phases: the same block was
     duplicated in both before it was localized, and one copy is enough. -->
{#snippet manualUnenroll()}
	<details class="mt-4 rounded border border-border bg-muted/10 p-3 text-xs">
		<summary class="cursor-pointer font-semibold">{i18n.t('secureBoot.manualTitle')}</summary>
		<div class="mt-2 space-y-2 text-muted-foreground">
			<p>
				{i18n.t('secureBoot.manualIntro')}
			</p>
			<ol class="list-decimal space-y-1 pl-5">
				<li><strong>{i18n.t('secureBoot.manualDisableLead')}</strong>{i18n.t('secureBoot.manualDisableBody')}</li>
				<li>
					<strong>{i18n.t('secureBoot.manualDropLead')}</strong>{i18n.t('secureBoot.manualDropTail')}
					<pre class="mt-1 rounded bg-black/40 p-2 text-[10px] leading-tight">rm /etc/nixos/secure-boot.nix /var/lib/atnas/secure-boot-enrollment.json</pre>
				</li>
				<li>
					<strong>{i18n.t('secureBoot.manualRebuildLead')}</strong>
					<pre class="mt-1 rounded bg-black/40 p-2 text-[10px] leading-tight">atnas-rebuild</pre>
					{i18n.t('secureBoot.manualRebuildBodyLead')}<code class="rounded bg-muted px-1">services.atnas.secureBoot.enable</code>{i18n.t('secureBoot.manualRebuildBodyTail')}
				</li>
				<li><strong>{i18n.t('secureBoot.manualRebindLead')}</strong>{i18n.t('secureBoot.manualRebindBodyLead')}<code class="rounded bg-muted px-1">.tpm</code>{i18n.t('secureBoot.manualRebindBodyMid')}<em>{i18n.t('secureBoot.rebindBind')}</em>{i18n.t('secureBoot.manualRebindBodyTail')}</li>
			</ol>
		</div>
	</details>
{/snippet}

{#if visible}
	<Card class="mb-6">
		<CardContent class="pt-4 pb-4">
			<div class="mb-3 flex items-baseline justify-between">
				<div class="flex items-center gap-2">
					<ShieldCheck size={18} class="text-muted-foreground" />
					<h2 class="text-base font-semibold">{i18n.t('secureBoot.title')}</h2>
					<span class="rounded bg-warning/60 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-warning-foreground">
						{i18n.t('secureBoot.badge')}
					</span>
				</div>
				{#if enrollment}
					<span class="text-xs text-muted-foreground">
						{i18n.t('secureBoot.phase', { phase: phaseLabel(enrollment.phase.kind) })}
					</span>
				{/if}
			</div>

			<div class="mb-3 rounded border border-amber-700/40 bg-warning/40 px-3 py-2 text-xs text-warning-foreground">
				<div class="flex items-start gap-2">
					<AlertTriangle size={14} class="mt-0.5 shrink-0" />
					<div>
						<strong>{i18n.t('secureBoot.warnLead')}</strong>
						{i18n.t('secureBoot.warnBody')}
					</div>
				</div>
			</div>

			{#if loading}
				<div class="text-sm text-muted-foreground">{i18n.t('secureBoot.loading')}</div>
			{:else if !enrollment}
				<div class="text-sm text-muted-foreground">{i18n.t('secureBoot.loadFailed')}</div>
			{:else if enrollment.phase.kind === 'not_started' || enrollment.phase.kind === 'aborted'}
				{#if enrollment.phase.kind === 'aborted'}
					<p class="mb-3 text-xs text-muted-foreground">
						{i18n.t('secureBoot.abortedNoticeLead')}<em>{enrollment.phase.reason}</em>{i18n.t('secureBoot.abortedNoticeTail')}
					</p>
				{/if}
				<Button size="sm" disabled={busy} onclick={begin}>
					{busy ? i18n.t('secureBoot.starting') : i18n.t('secureBoot.beginEnrollment')}
				</Button>
			{:else if enrollment.phase.kind === 'overlay_written'}
				{@const rebuildStatus = enrollment.rebuild.status}
				{@const rebuildRunning = rebuildStatus === 'running'}
				{@const rebuildSucceeded = rebuildStatus === 'succeeded'}
				{@const rebuildFailed = rebuildStatus === 'failed'}

				<ol class="mb-4 list-decimal space-y-4 pl-5 text-sm">
					<li>
						<strong>{i18n.t('secureBoot.applyOverlayLead')}</strong>
						{i18n.t('secureBoot.applyOverlayBodyLead')}<code class="rounded bg-muted px-1 font-mono text-xs">atnas-rebuild</code>{i18n.t('secureBoot.applyOverlayBodyTail')}
						<div class="mt-2 flex flex-wrap items-center gap-2">
							{#if !rebuildRunning && !rebuildSucceeded}
								<Button size="sm" disabled={busy} onclick={rebuild}>
									{rebuildFailed ? i18n.t('secureBoot.retryRebuild') : i18n.t('secureBoot.rebuildNow')}
								</Button>
							{:else if rebuildRunning}
								<span class="inline-flex items-center gap-2 text-xs text-warning-foreground">
									<RefreshCw size={14} class="animate-spin" />
									{i18n.t('secureBoot.rebuilding')}
								</span>
							{:else if rebuildSucceeded}
								<span class="inline-flex items-center gap-2 text-xs text-success-foreground">
									<ShieldCheck size={14} />
									{i18n.t('secureBoot.rebuildSucceeded')}
								</span>
							{/if}
							{#if rebuildFailed}
								<span class="text-xs text-warning-foreground">
									{enrollment.rebuild.exit_code !== null
										? i18n.t('secureBoot.rebuildFailedExit', { code: enrollment.rebuild.exit_code })
										: i18n.t('secureBoot.rebuildFailed')}
								</span>
							{/if}
							{#if enrollment.rebuild.journal_tail.length > 0}
								<button
									type="button"
									class="text-xs underline text-muted-foreground hover:text-foreground"
									onclick={() => (showJournal = !showJournal)}
								>
									{showJournal ? i18n.t('secureBoot.hideOutput') : i18n.t('secureBoot.showOutput')}
								</button>
							{/if}
						</div>
						{#if showJournal && enrollment.rebuild.journal_tail.length > 0}
							<pre class="mt-2 max-h-64 overflow-auto rounded border border-border bg-black/50 p-2 text-[10px] leading-tight text-muted-foreground">{enrollment.rebuild.journal_tail.join('\n')}</pre>
						{/if}
					</li>
					<li class:opacity-50={!rebuildSucceeded}>
						<strong>{i18n.t('secureBoot.rebootBiosLead')}</strong>{i18n.t('secureBoot.rebootBiosMid')}<em>{i18n.t('secureBoot.rebootBiosMode')}</em>{i18n.t('secureBoot.rebootBiosTail')}
						{#if hint}
							<div class="mt-2 rounded border border-border bg-muted/30 p-3 text-xs">
								<div class="mb-1 font-semibold">{i18n.t('secureBoot.forHardware', { vendor: hint.vendor })}</div>
								<div class="text-muted-foreground">{i18n.t(hint.stepsKey)}</div>
							</div>
						{/if}
						<div class="mt-2 rounded border border-border bg-muted/10 p-3 text-xs">
							<div class="mb-1 font-semibold">{i18n.t('secureBoot.genericBlock')}</div>
							<div class="text-muted-foreground">
								{i18n.t('secureBoot.genericLead')}<em>{i18n.t('secureBoot.genericMode')}</em>{i18n.t('secureBoot.genericMidOne')}<em>{i18n.t('secureBoot.genericEraseKey')}</em>{i18n.t('secureBoot.genericMidTwo')}<em>{i18n.t('secureBoot.genericClearKeys')}</em>{i18n.t('secureBoot.genericTail')}
							</div>
						</div>
					</li>
					<li class:opacity-50={!rebuildSucceeded}>
						<strong>{i18n.t('secureBoot.rebootBackLead')}</strong>{i18n.t('secureBoot.rebootBackBody')}
					</li>
				</ol>

				<div class="flex flex-wrap gap-2">
					<Button size="sm" variant="secondary" disabled={busy} onclick={refresh}>
						{busy ? '…' : i18n.t('secureBoot.refreshStatus')}
					</Button>
					<Button size="sm" variant="outline" disabled={busy} onclick={abort}>
						{i18n.t('secureBoot.abortStillPossible')}
					</Button>
				</div>
				<p class="mt-2 text-xs text-muted-foreground">
					{#if enrollment.rebuild_triggered_at === null}
						<strong>{i18n.t('secureBoot.abortCleanLead')}</strong>{i18n.t('secureBoot.abortCleanBody')}
					{:else}
						<strong>{i18n.t('secureBoot.abortPossibleLead')}</strong>{i18n.t('secureBoot.abortPossibleBody')}
					{/if}
				</p>
			{:else if enrollment.phase.kind === 'post_enrollment'}
				<div class="mb-3 flex items-start gap-2 rounded border border-emerald-700/40 bg-success/40 px-3 py-2 text-xs text-success-foreground">
					<ShieldCheck size={14} class="mt-0.5 shrink-0" />
					<div>
						<strong>{i18n.t('secureBoot.enforcingLead')}</strong>{i18n.t('secureBoot.enforcingBody')}
					</div>
				</div>

				{#if enrollment.phase.stale_tpm_bindings.length > 0}
					<div class="mb-3">
						<div class="mb-2 text-sm font-semibold">
							{i18n.t('secureBoot.rebindTitle')}
						</div>
						<p class="mb-2 text-xs text-muted-foreground">
							{i18n.t('secureBoot.rebindBodyLead')}<a href="/filesystems" class="underline">{i18n.t('secureBoot.rebindLink')}</a>{i18n.t('secureBoot.rebindBodyMid')}<em>{i18n.t('secureBoot.rebindBind')}</em>{i18n.t('secureBoot.rebindBodyTail')}
						</p>
						<ul class="mb-2 list-disc pl-5 text-sm font-mono text-warning-foreground">
							{#each enrollment.phase.stale_tpm_bindings as fs (fs)}
								<li>{fs}</li>
							{/each}
						</ul>
					</div>
				{:else}
					<p class="mb-3 text-xs text-muted-foreground">
						{i18n.t('secureBoot.noRebind')}
					</p>
				{/if}

				<Button size="sm" disabled={busy} onclick={complete}>
					{busy ? '…' : i18n.t('secureBoot.markComplete')}
				</Button>
				<p class="mt-2 text-xs text-muted-foreground">
					{i18n.t('secureBoot.markCompleteBody')}
				</p>

				{@render manualUnenroll()}
			{:else if enrollment.phase.kind === 'complete'}
				<div class="rounded border border-emerald-700/40 bg-success/40 px-3 py-2 text-xs text-success-foreground">
					<ShieldCheck size={14} class="mr-1 inline" />
					{i18n.t('secureBoot.completeOn', {
						date: formatComponents(enrollment.phase.completed_at * 1000, {
							year: 'numeric',
							month: 'numeric',
							day: 'numeric',
							hour: 'numeric',
							minute: 'numeric',
							second: 'numeric'
						})
					})}
				</div>

				{@render manualUnenroll()}
			{/if}
		</CardContent>
	</Card>
{/if}
