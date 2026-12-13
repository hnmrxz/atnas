<script lang="ts">
	import { onMount } from 'svelte';
	import { getClient } from '$lib/client';
	import { hasRootEquivalentAccess } from '$lib/access';
	import type { AuthMe } from '$lib/types';
	import { buildDiagnosticExport, clearClientTimings, resumeDiagnosticCapture, type DiagnosticReport } from '$lib/performance-diagnostics';
	import { i18n } from '$lib/i18n/i18n.svelte';
	let allowed = $state(false);
	let busy = $state(false);
	let error = $state('');
	let detailed = $state(false);
	let rebootCapture = $state(false);
	let expanded = $state(false);
	let preview = $state<ReturnType<typeof buildDiagnosticExport> | null>(null);
	onMount(() => {
		let disposed = false;
		void (async () => {
			try {
				const client = getClient();
				const me = await client.call<AuthMe>('auth.me');
				if (disposed) return;
				allowed = hasRootEquivalentAccess(me.role, me.scoped);
				if (!allowed) return;
				const report = await resumeDiagnosticCapture(client, me);
				if (!disposed && report) {
					detailed = report.detailed_capture; rebootCapture = report.persistent_capture?.active ?? false;
					expanded = true; preview = buildDiagnosticExport(report);
				}
			} catch { /* Fail closed if session details are unavailable. */ }
		})();
		return () => { disposed = true; };
	});
	async function action(method: string, params?: unknown) {
		busy = true; error = '';
		try {
			if (method !== 'system.diagnostics.report') await getClient().call(method, params);
			if (method === 'system.diagnostics.clear') { clearClientTimings(); preview = null; expanded = false; detailed = false; rebootCapture = false; }
			else {
				const report = await getClient().call<DiagnosticReport>('system.diagnostics.report');
				detailed = report.detailed_capture;
				rebootCapture = report.persistent_capture?.active ?? false;
				preview = buildDiagnosticExport(report);
				expanded = true;
			}
		} catch { error = i18n.t('components.performanceDiagnostics.collectFailed'); }
		finally { busy = false; }
	}
	function download() {
		if (!preview) return;
		const url = URL.createObjectURL(new Blob([JSON.stringify(preview, null, 2)], { type: 'application/json' }));
		const link = document.createElement('a'); link.href = url; link.download = 'atnas-performance-report.json'; link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	/** `active` / `inactive` are copy; the neighbouring counters are data. */
	function captureState(active: boolean): string {
		return i18n.t(active ? 'components.performanceDiagnostics.active' : 'components.performanceDiagnostics.inactive');
	}
</script>

{#if allowed}
<section class="mb-6 rounded-lg border border-border p-4 space-y-3">
	<h2 class="text-lg font-semibold">{i18n.t('components.performanceDiagnostics.title')}</h2>
	<p class="text-sm text-muted-foreground">{i18n.t('components.performanceDiagnostics.intro')}</p>
	<p class="text-sm text-muted-foreground">{i18n.t('components.performanceDiagnostics.privacyIntro')}</p>
	<p class="text-sm text-muted-foreground">{i18n.t('components.performanceDiagnostics.rebootIntro')}</p>
	<div class="flex flex-wrap gap-2">
		<button class="rounded border px-3 py-2 text-sm" disabled={busy || rebootCapture} onclick={() => action('system.diagnostics.capture', { enabled: !detailed })}>{detailed ? i18n.t('components.performanceDiagnostics.stopDetailed') : i18n.t('components.performanceDiagnostics.startDetailed')}</button>
		<button class="rounded border px-3 py-2 text-sm" disabled={busy} onclick={() => action('system.diagnostics.capture_reboot', { enabled: !rebootCapture })}>{rebootCapture ? i18n.t('components.performanceDiagnostics.stopReboot') : i18n.t('components.performanceDiagnostics.startReboot')}</button>
		<button class="rounded border px-3 py-2 text-sm" disabled={busy} onclick={() => action('system.diagnostics.report')}>{i18n.t('components.performanceDiagnostics.previewReport')}</button>
		<button class="rounded border px-3 py-2 text-sm" disabled={busy} onclick={() => action('system.diagnostics.clear')}>{i18n.t('components.performanceDiagnostics.clearHistory')}</button>
	</div>
	{#if error}<p role="alert" class="text-sm text-destructive-foreground">{error}</p>{/if}
	{#if preview}
		<p class="text-sm">{i18n.t('components.performanceDiagnostics.summary', { backends: preview.backend_timings.length, browser: preview.client_timings.length, dropped: preview.dropped_records, state: captureState(preview.detailed_capture) })}</p>
		<p class="text-sm">{i18n.t('components.performanceDiagnostics.sessions', { sessions: preview.persistent_capture.previous_sessions.length, state: captureState(preview.persistent_capture.active) })}</p>
		{#if preview.persistent_capture.checkpoint_failed}<p role="alert" class="text-sm text-destructive-foreground">{i18n.t('components.performanceDiagnostics.checkpointFailed')}</p>{/if}
		<div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr><th class="text-left">{i18n.t('components.performanceDiagnostics.tableOperation')}</th><th>{i18n.t('components.performanceDiagnostics.tableCount')}</th><th>{i18n.t('components.performanceDiagnostics.tableTotal')}</th><th>{i18n.t('components.performanceDiagnostics.tableMax')}</th><th>{i18n.t('components.performanceDiagnostics.tableP95')}</th></tr></thead><tbody>
		{#each preview.summary.slice(0, 10) as row}<tr><td>{row.operation_stage}</td><td class="text-center">{row.count}</td><td class="text-center">{row.total_ms}</td><td class="text-center">{row.max_ms}</td><td class="text-center">{row.p95_ms}</td></tr>{/each}
		</tbody></table></div>
		<p class="text-sm text-muted-foreground">{i18n.t('components.performanceDiagnostics.stageNote')}</p>
		<details bind:open={expanded}><summary class="cursor-pointer text-sm">{i18n.t('components.performanceDiagnostics.reviewReport')}</summary><pre class="mt-2 max-h-96 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(preview, null, 2)}</pre></details>
		<button class="rounded border px-3 py-2 text-sm" onclick={download}>{i18n.t('components.performanceDiagnostics.download')}</button>
		<p class="text-sm text-muted-foreground">{i18n.t('components.performanceDiagnostics.privacyNote')}</p>
	{/if}
</section>
{/if}
