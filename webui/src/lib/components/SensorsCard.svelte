<script lang="ts">
	/**
	 * Hardware sensors card: temperatures (with a normal/hot/critical tone), fan
	 * speeds and voltage rails from `system.sensors`.
	 *
	 * Both the dashboard and the Hardware page render this. It renders NOTHING
	 * when there are no sensors — a VM has none, and an empty "Sensors" box on
	 * every VM dashboard would be noise. `showEmpty` opts the Hardware page into
	 * an explanatory line instead, because there the question "does this box have
	 * sensors?" is one the operator came to have answered.
	 */
	import { Badge } from '$lib/components/ui/badge';
	import { Card, CardContent, CardHeader, CardTitle } from '$lib/components/ui/card';
	import type { DashboardDensity } from '$lib/dashboard.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	// A hwmon tree can report two chips with the same `name` (two NVMe drives
	// both called "nvme", two ACPI zones), so `chip/attribute` is not guaranteed
	// unique. Raw keyed `{#each}` threw `each_key_duplicate` and took the whole
	// route down with a 500 under the hermetic browser gate (issue #50); this is
	// the list it was actually coming from.
	import { uniqueKeys } from '$lib/list-keys';
	import {
		formatSensorRpm,
		formatSensorTemperature,
		formatSensorVolts,
		hasSensors,
		sensorTone,
		sensorToneValueClass,
		sensorToneVariant,
		type SensorsReport
	} from '$lib/sensors';
	import { tempUnit } from '$lib/temperature.svelte';
	import { Gauge } from '@lucide/svelte';

	let {
		report,
		showEmpty = false,
		density = 'comfortable'
	}: {
		report: SensorsReport | null;
		showEmpty?: boolean;
		density?: DashboardDensity;
	} = $props();

	let present = $derived(hasSensors(report));
	const unit = $derived(tempUnit.current);

	function toneLabel(tone: ReturnType<typeof sensorTone>): string {
		return i18n.t(`hardware.sensors.tone.${tone}`);
	}
</script>

{#if present || (showEmpty && report !== null)}
	<Card>
		<CardHeader class={density === 'compact' ? 'px-4 py-2.5' : 'pb-2'}>
			<CardTitle
				class="flex flex-wrap items-center gap-2 text-xs uppercase tracking-wide text-muted-foreground"
			>
				<Gauge class="h-4 w-4" />
				{i18n.t('hardware.sensors.title')}
			</CardTitle>
		</CardHeader>
		<CardContent class={density === 'compact' ? 'px-4 pb-3' : ''}>
			{#if !present}
				<p class="text-sm text-muted-foreground">{i18n.t('hardware.sensors.none')}</p>
			{:else}
				<div class="space-y-4">
					{#if report && report.temperatures.length > 0}
						<section>
							<h4 class="mb-1 flex items-baseline gap-1 text-xs font-semibold">
								{i18n.t('hardware.sensors.temperatures')}
								<span class="font-normal text-muted-foreground">{report.temperatures.length}</span>
							</h4>
							<ul class="divide-y divide-border/50">
								{#each uniqueKeys(report.temperatures, (sensor) => `${sensor.chip}/${sensor.attribute}`, 'sensors.temperatures') as { key: listKey, item: sensor } (listKey)}
									{@const tone = sensorTone(sensor)}
									<li class="flex flex-wrap items-center gap-2 py-1 text-sm">
										<span class="min-w-0 flex-1 truncate" title={`${sensor.chip} ${sensor.attribute}`}>
											{sensor.label}
											<span class="ml-1 text-xs text-muted-foreground">{sensor.chip}</span>
										</span>
										{#if sensor.max_celsius != null || sensor.critical_celsius != null}
											<span class="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
												{#if sensor.max_celsius != null}
													<span>
														{i18n.t('hardware.sensors.maxLabel', {
															value: formatSensorTemperature(sensor.max_celsius, unit, i18n.locale)
														})}
													</span>
												{/if}
												{#if sensor.critical_celsius != null}
													<span>
														{i18n.t('hardware.sensors.criticalLabel', {
															value: formatSensorTemperature(
																sensor.critical_celsius,
																unit,
																i18n.locale
															)
														})}
													</span>
												{/if}
											</span>
										{/if}
										<span class="font-medium tabular-nums {sensorToneValueClass(tone)}">
											{formatSensorTemperature(sensor.celsius, unit, i18n.locale)}
										</span>
										<Badge variant={sensorToneVariant(tone)}>{toneLabel(tone)}</Badge>
									</li>
								{/each}
							</ul>
						</section>
					{/if}

					{#if report && report.fans.length > 0}
						<section>
							<h4 class="mb-1 flex items-baseline gap-1 text-xs font-semibold">
								{i18n.t('hardware.sensors.fans')}
								<span class="font-normal text-muted-foreground">{report.fans.length}</span>
							</h4>
							<ul class="divide-y divide-border/50">
								{#each uniqueKeys(report.fans, (fan) => `${fan.chip}/${fan.attribute}`, 'sensors.fans') as { key: listKey, item: fan } (listKey)}
									<li class="flex flex-wrap items-center gap-2 py-1 text-sm">
										<span class="min-w-0 flex-1 truncate" title={`${fan.chip} ${fan.attribute}`}>
											{fan.label}
											<span class="ml-1 text-xs text-muted-foreground">{fan.chip}</span>
										</span>
										<span class="font-medium tabular-nums">
											{formatSensorRpm(fan.rpm, i18n.locale)}
											{i18n.t('hardware.sensors.rpmUnit')}
										</span>
									</li>
								{/each}
							</ul>
						</section>
					{/if}

					{#if report && report.voltages.length > 0}
						<section>
							<h4 class="mb-1 flex items-baseline gap-1 text-xs font-semibold">
								{i18n.t('hardware.sensors.voltages')}
								<span class="font-normal text-muted-foreground">{report.voltages.length}</span>
							</h4>
							<ul class="divide-y divide-border/50">
								{#each uniqueKeys(report.voltages, (rail) => `${rail.chip}/${rail.attribute}`, 'sensors.voltages') as { key: listKey, item: rail } (listKey)}
									<li class="flex flex-wrap items-center gap-2 py-1 text-sm">
										<span class="min-w-0 flex-1 truncate" title={`${rail.chip} ${rail.attribute}`}>
											{rail.label}
											<span class="ml-1 text-xs text-muted-foreground">{rail.chip}</span>
										</span>
										<span class="font-medium tabular-nums">
											{formatSensorVolts(rail.volts, i18n.locale)}
											{i18n.t('hardware.sensors.voltUnit')}
										</span>
									</li>
								{/each}
							</ul>
						</section>
					{/if}
				</div>
			{/if}
		</CardContent>
	</Card>
{/if}
