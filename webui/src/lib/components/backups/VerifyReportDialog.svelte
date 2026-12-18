<script lang="ts">
	/**
	 * VerifyReportDialog (v3.4 R174-work) — BackupsView's verification report
	 * dialog: last verification badge, summary/counts, bounds/sample/skipped
	 * notes and the per-file detail rows.
	 *
	 * Presentational only: BackupsView remains the single owner of
	 * viewVerifyProfile, verifyReports, verificationFor(), the verification
	 * helpers and every RPC. The pure helpers are passed in as props.
	 */
	import * as Dialog from '$lib/components/ui/dialog';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes } from '$lib/format';

	let {
		open,
		profile,
		record,
		report,
		badgeFor,
		formatTimestamp,
		rowsFor,
		rowIsFailure,
		outcomeLabelKey,
		onclose
	}: {
		open: boolean;
		profile: any;
		record: any;
		report: any;
		badgeFor: (state: any) => any;
		formatTimestamp: (timestamp: string) => string;
		rowsFor: (report: any) => any[];
		rowIsFailure: (outcome: any) => boolean;
		outcomeLabelKey: (outcome: any) => string;
		onclose: () => void;
	} = $props();
</script>

<!-- Backup verification report dialog -->
<Dialog.Root {open} onOpenChange={(next) => { if (!next) onclose(); }}>
	<Dialog.Content class="flex max-h-[80vh] w-[92vw] max-w-3xl flex-col gap-0 bg-card p-0">
		<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
			<Dialog.Title class="text-sm">{i18n.t('backups.verifyTitle')}</Dialog.Title>
			<Dialog.Description class="text-xs">
				{#if profile}
					{profile.name}
				{/if}
			</Dialog.Description>
		</Dialog.Header>
		{#if profile}
			<div class="min-h-0 flex-1 space-y-3 overflow-auto p-4">
				{#if record}
					{@const reportBadge = badgeFor(record.state)}
					{#if reportBadge}
						<div class="flex flex-wrap items-center gap-2">
							<Badge variant={reportBadge.variant} class="text-xs {reportBadge.className}">
								{i18n.t(reportBadge.labelKey)}
							</Badge>
							<span class="text-xs text-muted-foreground">{i18n.t('backups.lastVerified', { time: formatTimestamp(record.verified_at) })}</span>
							{#if record.snapshot_id}
								<span class="font-mono text-xs text-muted-foreground">{i18n.t('backups.verifySnapshot', { id: record.snapshot_id.slice(0, 8) })}</span>
							{/if}
						</div>
						{#if reportBadge.loud}
							<div class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm font-semibold text-destructive-foreground">
								{i18n.t('backups.verifyFailureBanner')}
							</div>
						{/if}
						<p class="break-words text-sm">{record.summary}</p>
						<p class="text-xs text-muted-foreground">
							{i18n.t('backups.verifyCounts', {
								sampled: record.files_sampled,
								total: record.files_in_snapshot,
								compared: record.files_compared,
								matched: record.files_matched,
								mismatched: record.files_mismatched
							})}
						</p>
						{#if report}
							<p class="text-xs text-muted-foreground">
								{i18n.t('backups.verifyBounds', {
									files: report.bounds.max_files,
									bytes: formatBytes(report.bounds.max_bytes),
									seconds: report.bounds.max_seconds
								})}
							</p>
							{#if report.sample}
								<p class="text-xs text-muted-foreground">
									{i18n.t('backups.verifySampleNote', {
										files: report.bounds.max_files,
										bytes: formatBytes(report.bounds.max_bytes),
										seconds: report.bounds.max_seconds
									})}
								</p>
							{/if}
							{#if report.files_source_changed > 0 || report.files_source_missing > 0 || report.files_unmapped > 0 || report.files_skipped_large > 0}
								<p class="text-xs text-muted-foreground">
									{i18n.t('backups.verifySkipped', {
										changed: report.files_source_changed,
										missing: report.files_source_missing,
										unmapped: report.files_unmapped,
										large: report.files_skipped_large
									})}
								</p>
							{/if}
							{#if report.details.length > 0}
								<div class="space-y-1">
									<div class="text-xs font-semibold">{i18n.t('backups.verifyDetails')}</div>
									{#each rowsFor(report) as row}
										<div class="flex flex-wrap items-baseline gap-x-2 rounded px-2 py-1 text-xs {rowIsFailure(row.outcome) ? 'bg-destructive/10 text-destructive-foreground' : 'text-muted-foreground'}">
											<span class="w-24 shrink-0 font-semibold">{i18n.t(outcomeLabelKey(row.outcome))}</span>
											<span class="break-all font-mono">{row.path}</span>
											<span class="break-words">{row.note}</span>
										</div>
									{/each}
								</div>
							{/if}
						{/if}
					{/if}
				{:else}
					<p class="text-sm text-muted-foreground">{i18n.t('backups.verifyNoReport')}</p>
				{/if}
			</div>
		{/if}
		<Dialog.Footer>
			<Button variant="secondary" size="sm" onclick={onclose}>{i18n.t('common.close')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
