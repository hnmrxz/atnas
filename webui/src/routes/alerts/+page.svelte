<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { tempUnit, cToF, tempUnitLabel } from '$lib/temperature.svelte';
	import type { AlertRule, ActiveAlert, AlertAcknowledgement, AlertMetric, AlertCondition, AlertSeverity, AuthMe, DiskType, UserRole } from '$lib/types';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Card, CardContent } from '$lib/components/ui/card';
	import SortTh from '$lib/components/SortTh.svelte';
	import AlertRuleEditor from '$lib/components/AlertRuleEditor.svelte';
	import { hasRootEquivalentAccess } from '$lib/access';
	import type { TempUnit } from '$lib/types';
	import type { alertRuleEditPatch } from '$lib/alert-rule-edit';
	import { diskTypeLabels } from '$lib/alert-rule-edit';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let rules: AlertRule[] = $state([]);
	let activeAlerts: ActiveAlert[] = $state([]);
	let loading = $state(true);
	let showCreate = $state(false);
	let role = $state<UserRole>('readonly');
	let scoped = $state(false);
	let editing = $state<AlertRule | null>(null);
	let editingUnit = $state<TempUnit>('celsius');
	let acknowledging = $state<string | null>(null);
	let refreshTimer: ReturnType<typeof setInterval> | undefined;
	const canAcknowledge = $derived(role === 'admin' || role === 'operator');
	const canManageRules = $derived(hasRootEquivalentAccess(role, scoped));

	let newName = $state('');
	let createTried = $state(false);
	let newMetric = $state<AlertMetric>('fs_usage_percent');
	let newCondition = $state<AlertCondition>('above');
	let newThreshold = $state(80);
	let newSeverity = $state<AlertSeverity>('warning');
	let newDiskType = $state<DiskType | ''>('');

	const client = getClient();

	// Disk temperature label tracks the user's display-unit preference;
	// thresholds remain Celsius internally (so an existing rule keeps its
	// alerting semantics if the user toggles units), but we convert at
	// the input/display boundary in `createRule` and the rules table.
	const metricLabels: Record<AlertMetric, string> = $derived({
		fs_usage_percent: i18n.t('alerts.metric.fsUsage'),
		cpu_load_percent: i18n.t('alerts.metric.cpuLoad'),
		memory_usage_percent: i18n.t('alerts.metric.memoryUsage'),
		disk_temperature: i18n.t('alerts.metric.diskTemperature', { unit: tempUnitLabel(tempUnit.current) }),
		smart_health: i18n.t('alerts.metric.smartHealth'),
		smart_attribute: i18n.t('alerts.metric.smartAttribute'),
		swap_usage_percent: i18n.t('alerts.metric.swapUsage'),
		bcachefs_degraded: i18n.t('alerts.metric.bcachefsDegraded'),
		bcachefs_device_error: i18n.t('alerts.metric.bcachefsDeviceError'),
		bcachefs_device_state: i18n.t('alerts.metric.bcachefsDeviceState'),
		bcachefs_io_errors: i18n.t('alerts.metric.bcachefsIoErrors'),
		bcachefs_scrub_errors: i18n.t('alerts.metric.bcachefsScrubErrors'),
		bcachefs_reconcile_stalled: i18n.t('alerts.metric.bcachefsReconcileStalled'),
		root_disk_free_gb: i18n.t('alerts.metric.rootDiskFree'),
		boot_disk_free_mb: i18n.t('alerts.metric.bootDiskFree'),
		certificate_expiry_days: i18n.t('alerts.metric.certificateExpiry'),
		certificate_renewal_failure: i18n.t('alerts.metric.certificateRenewal'),
		backup_failure: i18n.t('alerts.metric.backupFailure'),
		kernel_errors: i18n.t('alerts.metric.kernelErrors'),
	});

	const conditionLabels: Record<AlertCondition, string> = $derived({
		above: i18n.t('alerts.condition.above'),
		below: i18n.t('alerts.condition.below'),
		equals: i18n.t('alerts.condition.equals'),
	});

	/** Raw enum values are rendered as badges, so they need the same
	 * locale awareness as the rest of the table. */
	const severityLabels: Record<AlertSeverity, string> = $derived({
		warning: i18n.t('alerts.severityWarning'),
		critical: i18n.t('alerts.severityCritical'),
	});

	// ── Column sorting ──────────────────────────────────────────────────
	type RuleSortKey = 'name' | 'metric' | 'severity' | 'status';
	let ruleSortKey = $state<RuleSortKey>('name');
	let ruleSortDir = $state<'asc' | 'desc'>('asc');
	function toggleRuleSort(key: RuleSortKey) {
		if (ruleSortKey === key) ruleSortDir = ruleSortDir === 'asc' ? 'desc' : 'asc';
		else { ruleSortKey = key; ruleSortDir = 'asc'; }
	}
	const sortedRules = $derived.by(() => {
		const sign = ruleSortDir === 'asc' ? 1 : -1;
		// critical sorts above warning when descending.
		const sevRank = (s: AlertSeverity) => (s === 'critical' ? 2 : 1);
		return [...rules].sort((a, b) => {
			let cmp = 0;
			if (ruleSortKey === 'name') cmp = a.name.localeCompare(b.name, undefined, { numeric: true });
			else if (ruleSortKey === 'metric')
				cmp = (metricLabels[a.metric] ?? a.metric).localeCompare(metricLabels[b.metric] ?? b.metric);
			else if (ruleSortKey === 'severity') cmp = sevRank(a.severity) - sevRank(b.severity);
			else cmp = Number(a.enabled) - Number(b.enabled);
			if (cmp === 0) cmp = a.name.localeCompare(b.name, undefined, { numeric: true });
			return sign * cmp;
		});
	});

	function handleEvent(_: string, params: unknown) {
		const p = params as { collection?: string };
		if (p?.collection === 'alert') refresh();
	}

	onMount(async () => {
		client.onEvent(handleEvent);
		await refresh();
		loading = false;
		refreshTimer = setInterval(refreshActiveAlerts, 15_000);
	});

	onDestroy(() => {
		client.offEvent(handleEvent);
		if (refreshTimer) clearInterval(refreshTimer);
	});

	async function refresh() {
		await withToast(async () => {
			const [nextRules, nextAlerts, me] = await Promise.all([
				client.call<AlertRule[]>('alert.rules.list'),
				client.call<ActiveAlert[]>('system.alerts'),
				client.call<AuthMe>('auth.me'),
			]);
			rules = nextRules;
			activeAlerts = nextAlerts;
			role = me.role;
			scoped = me.scoped ?? false;
		});
	}

	async function refreshActiveAlerts() {
		try {
			activeAlerts = await client.call<ActiveAlert[]>('system.alerts');
		} catch {
			// Keep the last known rows during a transient polling failure.
		}
	}

	async function acknowledgeAlert(alert: ActiveAlert) {
		if (!await confirm(
			i18n.t('alerts.ackTitle'),
			i18n.t('alerts.ackBody'),
			{ confirmLabel: i18n.t('alerts.acknowledge') }
		)) return;

		acknowledging = alert.instance_id;
		try {
			const acknowledged = await withToast(
				() => client.call<AlertAcknowledgement>('alert.acknowledge', {
					instance_id: alert.instance_id,
				}),
				i18n.t('alerts.acknowledged')
			);
			if (acknowledged !== undefined) {
				activeAlerts = activeAlerts.filter((item) => item.instance_id !== alert.instance_id);
			} else {
				await refreshActiveAlerts();
			}
		} finally {
			acknowledging = null;
		}
	}

	async function createRule() {
		if (!newName) { createTried = true; return; }
		createTried = false;
		// disk_temperature thresholds are stored in Celsius. If the user is
		// viewing Fahrenheit, the value typed in the input is in °F — convert
		// before sending so the alert evaluator sees the canonical unit.
		const condition = newMetric === 'backup_failure' ? 'equals' : newCondition;
		const threshold = newMetric === 'backup_failure' ? 1 : newThreshold;
		const stored =
			newMetric === 'disk_temperature' && tempUnit.current === 'fahrenheit'
				? Math.round(((threshold - 32) * 5) / 9)
				: threshold;
		const ok = await withToast(
			() => client.call('alert.rules.create', {
				id: '',
				name: newName,
				enabled: true,
				metric: newMetric,
				condition,
				threshold: stored,
				severity: newSeverity,
				...(newMetric === 'disk_temperature' && newDiskType ? { disk_type: newDiskType } : {}),
			}),
			i18n.t('alerts.ruleCreated')
		);
		if (ok !== undefined) {
			showCreate = false;
			newName = '';
			createTried = false;
			newCondition = 'above';
			newThreshold = 80;
			newDiskType = '';
			await refresh();
		}
	}

	async function toggleRule(rule: AlertRule) {
		await withToast(
			() => client.call('alert.rules.update', { id: rule.id, enabled: !rule.enabled }),
			i18n.t(rule.enabled ? 'alerts.ruleDisabled' : 'alerts.ruleEnabled')
		);
		await refresh();
	}

	function editRule(rule: AlertRule) {
		editing = { ...rule };
		editingUnit = tempUnit.current;
		showCreate = false;
	}

	async function saveRule(patch: ReturnType<typeof alertRuleEditPatch>): Promise<boolean> {
		if (!canManageRules) return false;
		const updated = await withToast(
			() => client.call<AlertRule>('alert.rules.update', patch),
			i18n.t('alerts.ruleUpdated')
		);
		if (updated === undefined) return false;
		await refresh();
		return true;
	}

	async function deleteRule(id: string) {
		if (!await confirm(i18n.t('alerts.deleteConfirm'))) return;
		await withToast(
			() => client.call('alert.rules.delete', { id }),
			i18n.t('alerts.ruleDeleted')
		);
		await refresh();
	}
</script>
<!-- Heading level 1 for this route: the shell repeats the same text in the top
     bar, but a screen-reader user needs a heading landmark on the page itself. -->
	<h1 class="sr-only">{i18n.t('nav.alerts')}</h1>



{#if activeAlerts.length > 0}
	<div class="mb-6">
		<h2 class="mb-3 text-base font-semibold">{i18n.t('alerts.activeAlerts', { count: activeAlerts.length })}</h2>
		<p class="mb-3 text-sm text-muted-foreground">
			{i18n.t('alerts.activeHelp')}
		</p>
		{#each activeAlerts as alert (alert.instance_id)}
			<div class="mb-2 flex items-center gap-3 rounded-lg border px-4 py-2.5 text-sm {
				alert.severity === 'critical' ? 'border-destructive/15 bg-destructive/15 text-destructive-foreground' : 'border-warning/15 bg-warning/15 text-warning-foreground'
			}">
				<span class="rounded px-1.5 py-0.5 text-[0.7rem] font-semibold uppercase {
					alert.severity === 'critical' ? 'bg-destructive/15 text-destructive-foreground' : 'bg-warning/15 text-warning-foreground'
				}">{severityLabels[alert.severity]}</span>
				<span class="flex-1">{alert.message}</span>
				<span class="font-mono text-xs opacity-70">{alert.source}</span>
				{#if canAcknowledge}
					<Button
						variant="secondary"
						size="xs"
						disabled={acknowledging === alert.instance_id}
						onclick={() => acknowledgeAlert(alert)}
					>
						{i18n.t(acknowledging === alert.instance_id ? 'alerts.acknowledging' : 'alerts.acknowledge')}
					</Button>
				{/if}
			</div>
		{/each}
	</div>
{:else if !loading}
	<div class="mb-6 rounded-lg border border-success/15 bg-success/15 px-4 py-2.5 text-sm text-success-foreground">
		{i18n.t('alerts.none')}
	</div>
{/if}

{#if canManageRules}
	<div class="mb-4 flex items-center gap-3">
		<Button size="sm" disabled={editing !== null} onclick={() => showCreate = !showCreate}>
			{showCreate ? i18n.t('common.cancel') : i18n.t('alerts.createRule')}
		</Button>
	</div>
{/if}

{#if editing && canManageRules}
	{#key editing.id}
		<AlertRuleEditor rule={editing} unit={editingUnit}
			metricLabel={editing.metric === 'disk_temperature' ? i18n.t('alerts.metric.diskTemperature', { unit: tempUnitLabel(editingUnit) }) : metricLabels[editing.metric]}
			conditionLabel={conditionLabels[editing.condition]} onSave={saveRule} onCancel={() => editing = null} />
	{/key}
{/if}

{#if showCreate && canManageRules}
	<Card class="mb-6 max-w-lg">
		<CardContent class="pt-6">
			<h3 class="mb-4 text-lg font-semibold">{i18n.t('alerts.newRule')}</h3>
			<div class="mb-4">
				<Label for="rule-name">{i18n.t('alerts.name')} {#if !newName && createTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('alerts.required')}</span>{/if}</Label>
				<Input id="rule-name" bind:value={newName} placeholder={i18n.t('alerts.namePlaceholder')} class="mt-1 {requiredFieldCls(!newName, createTried)}" />
			</div>
			<div class="mb-4 flex gap-4">
				<div class="flex-1">
					<Label for="rule-metric">{i18n.t('alerts.metric')}</Label>
					<select id="rule-metric" bind:value={newMetric} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
						{#each Object.entries(metricLabels) as [val, label]}
							<option value={val}>{label}</option>
						{/each}
					</select>
				</div>
				{#if newMetric !== 'backup_failure'}
					<div class="flex-1">
						<Label for="rule-condition">{i18n.t('alerts.condition')}</Label>
						<select id="rule-condition" bind:value={newCondition} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
							{#each Object.entries(conditionLabels) as [val, label]}
								<option value={val}>{label}</option>
							{/each}
						</select>
					</div>
				{/if}
				{#if newMetric === 'disk_temperature'}
					<div class="flex-1">
						<Label for="rule-disk-type">{i18n.t('alerts.diskType')}</Label>
						<select id="rule-disk-type" bind:value={newDiskType} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
							<option value="">{i18n.t('alerts.allDisks')}</option>
							{#each Object.entries(diskTypeLabels) as [val, label]}
								<option value={val}>{label}</option>
							{/each}
						</select>
					</div>
				{/if}
			</div>
			<div class="mb-4 flex gap-4">
				{#if newMetric !== 'backup_failure'}
					<div class="flex-1">
						<Label for="rule-threshold">{i18n.t('alerts.threshold')}</Label>
						<Input id="rule-threshold" type="number" bind:value={newThreshold} class="mt-1" />
					</div>
				{/if}
				<div class="flex-1">
					<Label for="rule-severity">{i18n.t('alerts.severity')}</Label>
					<select id="rule-severity" bind:value={newSeverity} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
						<option value="warning">{i18n.t('alerts.severityWarning')}</option>
						<option value="critical">{i18n.t('alerts.severityCritical')}</option>
					</select>
				</div>
			</div>
			<Button onclick={createRule}>{i18n.t('common.create')}</Button>
		</CardContent>
	</Card>
{/if}

{#if loading}
	<p class="text-muted-foreground">{i18n.t('alerts.loading')}</p>
{:else}
	<table class="w-full text-sm">
		<thead>
			<tr>
				<SortTh label={i18n.t('alerts.colName')} active={ruleSortKey === 'name'} dir={ruleSortDir} onclick={() => toggleRuleSort('name')} />
				<SortTh label={i18n.t('alerts.colMetric')} active={ruleSortKey === 'metric'} dir={ruleSortDir} onclick={() => toggleRuleSort('metric')} />
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('alerts.colCondition')}</th>
				<SortTh label={i18n.t('alerts.colSeverity')} active={ruleSortKey === 'severity'} dir={ruleSortDir} onclick={() => toggleRuleSort('severity')} />
				<SortTh label={i18n.t('alerts.colStatus')} active={ruleSortKey === 'status'} dir={ruleSortDir} onclick={() => toggleRuleSort('status')} />
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('alerts.colActions')}</th>
			</tr>
		</thead>
		<tbody>
			{#each sortedRules as rule}
				<tr class="border-b border-border {!rule.enabled ? 'opacity-50' : ''}">
					<td class="p-3"><strong>{rule.name}</strong></td>
					<td class="p-3">{metricLabels[rule.metric] ?? rule.metric}{#if rule.disk_type} · {diskTypeLabels[rule.disk_type]}{/if}</td>
					<td class="p-3">
						{conditionLabels[rule.condition] ?? rule.condition}
						{rule.metric === 'disk_temperature' && tempUnit.current === 'fahrenheit'
							? Math.round(cToF(rule.threshold))
							: rule.threshold}
					</td>
					<td class="p-3">
						<span class="rounded px-1.5 py-0.5 text-[0.7rem] font-semibold uppercase {
							rule.severity === 'critical' ? 'bg-destructive/15 text-destructive-foreground' : 'bg-warning/15 text-warning-foreground'
						}">{severityLabels[rule.severity]}</span>
					</td>
					<td class="p-3">
						<Badge variant={rule.enabled ? 'default' : 'secondary'}>
							{rule.enabled ? i18n.t('alerts.enabled') : i18n.t('alerts.disabled')}
						</Badge>
					</td>
					<td class="p-3">
						{#if canManageRules}
							<div class="flex gap-2">
								<Button variant="secondary" size="xs" disabled={editing !== null} onclick={() => editRule(rule)}>{i18n.t('alerts.edit')}</Button>
								<Button variant="secondary" size="xs" onclick={() => toggleRule(rule)}>
									{rule.enabled ? i18n.t('alerts.disable') : i18n.t('alerts.enable')}
								</Button>
								<Button variant="destructive" size="xs" onclick={() => deleteRule(rule.id)}>{i18n.t('common.delete')}</Button>
							</div>
						{:else}
							<span class="text-muted-foreground">—</span>
						{/if}
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/if}
