<script lang="ts">
	import { untrack } from 'svelte';
	import type { AlertRule, AlertSeverity, TempUnit } from '$lib/types';
	import { alertRuleEditPatch, diskTypeLabels, displayedAlertThreshold } from '$lib/alert-rule-edit';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Card, CardContent } from '$lib/components/ui/card';
	let { rule, unit, metricLabel, conditionLabel, onSave, onCancel }: {
		rule: AlertRule; unit: TempUnit; metricLabel: string; conditionLabel: string;
		onSave: (patch: ReturnType<typeof alertRuleEditPatch>) => Promise<boolean>;
		onCancel: () => void;
	} = $props();
	let name = $state(untrack(() => rule.name));
	let threshold = $state<number | undefined>(untrack(() => displayedAlertThreshold(rule, unit)));
	let severity = $state<AlertSeverity>(untrack(() => rule.severity));
	let saving = $state(false);
	let error = $state('');

	/** `HDD`, `SATA SSD` and `NVMe` stay Latin in both languages. */
	const thresholdScope = $derived(
		rule.disk_type
			? i18n.t('components.alertRuleEditor.scopeEveryDisk', { type: diskTypeLabels[rule.disk_type] })
			: i18n.t('components.alertRuleEditor.scopeAllDisks')
	);

	const thresholdUnit = $derived(
		rule.metric === 'disk_temperature'
			? i18n.t(
					unit === 'fahrenheit'
						? 'components.alertRuleEditor.unitFahrenheit'
						: 'components.alertRuleEditor.unitCelsius'
				)
			: ''
	);

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (saving) return;
		error = '';
		try {
			const patch = alertRuleEditPatch(rule, unit, name, threshold, severity);
			saving = true;
			if (await onSave(patch)) onCancel();
		} catch (e) { error = e instanceof Error ? e.message : i18n.t('components.alertRuleEditor.saveFailed'); }
		finally { saving = false; }
	}
</script>

<Card class="mb-6 max-w-lg">
	<CardContent class="pt-6">
		<form onsubmit={save}>
			<h3 class="mb-4 text-lg font-semibold">{i18n.t('components.alertRuleEditor.title')}</h3>
			<p class="mb-4 text-sm text-muted-foreground">{i18n.t('components.alertRuleEditor.detail', { metric: metricLabel, condition: conditionLabel })}</p>
			<div class="mb-4">
				<Label for="edit-rule-name">{i18n.t('components.alertRuleEditor.name')}</Label>
				<Input id="edit-rule-name" bind:value={name} required disabled={saving} class="mt-1" />
			</div>
			{#if rule.metric !== 'backup_failure'}
				<div class="mb-4">
					<Label for="edit-rule-threshold">{i18n.t('components.alertRuleEditor.threshold', { unit: thresholdUnit })}</Label>
					<Input id="edit-rule-threshold" type="number" step="any" bind:value={threshold} required disabled={saving} class="mt-1" />
					{#if rule.metric === 'disk_temperature'}<p class="mt-1 text-xs text-muted-foreground">{i18n.t('components.alertRuleEditor.thresholdNote', { scope: thresholdScope })}</p>{/if}
				</div>
			{/if}
			<div class="mb-4">
				<Label for="edit-rule-severity">{i18n.t('components.alertRuleEditor.severity')}</Label>
				<select id="edit-rule-severity" bind:value={severity} disabled={saving} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
					<option value="warning">{i18n.t('components.alertRuleEditor.severityWarning')}</option><option value="critical">{i18n.t('components.alertRuleEditor.severityCritical')}</option>
				</select>
			</div>
			{#if error}<p role="alert" class="mb-3 text-sm text-destructive-foreground">{error}</p>{/if}
			<div class="flex gap-2">
				<Button type="submit" disabled={saving}>{saving ? i18n.t('components.alertRuleEditor.saving') : i18n.t('components.alertRuleEditor.saveChanges')}</Button>
				<Button type="button" variant="secondary" disabled={saving} onclick={onCancel}>{i18n.t('common.cancel')}</Button>
			</div>
		</form>
	</CardContent>
</Card>
