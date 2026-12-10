<script lang="ts">
	import * as Chart from '$lib/components/ui/chart/index.js';
	import { AreaChart } from 'layerchart';
	import { scaleUtc } from 'd3-scale';
	import { curveMonotoneX } from 'd3-shape';
	import { formatBytes, formatComponents, formatTime, makeBytesFormatter } from '$lib/format';
	import { i18n } from '$lib/i18n/i18n.svelte';

	interface Props {
		samples: { time: Date; in: number; out: number }[];
		inLabel: string;
		outLabel?: string;
		inColor?: string;
		outColor?: string;
		yFormat?: (v: number) => string;
		tooltipFormat?: (v: number) => string;
		ariaLabel?: string;
		emptyMessage?: string;
	}

	let {
		samples,
		inLabel,
		outLabel,
		inColor = 'var(--chart-1)',
		outColor = 'var(--chart-2)',
		yFormat,
		tooltipFormat = (v: number) => formatBytes(v) + '/s',
		ariaLabel,
		emptyMessage,
	}: Props = $props();

	// The default belongs to the component, not to a prop default: a default in
	// the destructuring would freeze the sentence at mount (I18N.md §4.2).
	const emptyText = $derived(emptyMessage ?? i18n.t('components.ioChart.collecting'));

	/**
	 * `Date#toLocaleString()`'s numeric date + time shape, spelled out because a
	 * `short` date style would drop the century (`12/10/26`) and `medium` would
	 * pull in the month name — either would change what the stamp says.
	 */
	const RANGE_STAMP: Intl.DateTimeFormatOptions = {
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric'
	};

	// Derive the Y-axis formatter from the peak value so all ticks share one unit.
	const yFormatDerived = $derived.by(() => {
		if (yFormat) return yFormat;
		const max = Math.max(0, ...samples.map((s) => Math.max(s.in, s.out)));
		return (v: number) => makeBytesFormatter(max)(v) + '/s';
	});

	const singleSeries = $derived(!outLabel);

	const chartConfig = $derived.by((): Chart.ChartConfig => {
		const cfg: Chart.ChartConfig = { in: { label: inLabel, color: inColor } };
		if (!singleSeries) cfg.out = { label: outLabel!, color: outColor };
		return cfg;
	});

	const series = $derived(
		singleSeries
			? [{ key: 'in', label: inLabel, color: inColor }]
			: [
					{ key: 'in', label: inLabel, color: inColor },
					{ key: 'out', label: outLabel!, color: outColor },
				]
	);

	const accessibleSummary = $derived.by(() => {
		// The summary only reaches the DOM inside the `samples.length >= 2` branch
		// below; with fewer samples the visible `emptyText` line is the message.
		if (samples.length === 0) return '';
		const subject = ariaLabel ?? (outLabel
			? i18n.t('components.ioChart.subjectPaired', { inLabel, outLabel })
			: i18n.t('components.ioChart.subjectSingle', { inLabel }));
		const first = samples[0];
		const latest = samples.at(-1)!;
		const peakIn = Math.max(...samples.map((sample) => sample.in));
		const peakOut = Math.max(...samples.map((sample) => sample.out));
		const values = i18n.t('components.ioChart.valueLine', {
			inLabel,
			latest: tooltipFormat(latest.in),
			peak: tooltipFormat(peakIn)
		});
		const outgoing = outLabel
			? i18n.t('components.ioChart.valueLineOut', {
					outLabel,
					latest: tooltipFormat(latest.out),
					peak: tooltipFormat(peakOut)
				})
			: '';
		return i18n.t('components.ioChart.summary', {
			subject,
			count: samples.length,
			from: formatComponents(first.time, RANGE_STAMP),
			to: formatComponents(latest.time, RANGE_STAMP),
			values,
			outgoing
		});
	});
</script>

{#if samples.length >= 2}
	<div role="img" aria-label={accessibleSummary}>
		<Chart.Container config={chartConfig} class="aspect-[4/1] w-full pl-20">
			<AreaChart
				data={samples}
				x="time"
				xScale={scaleUtc()}
				{series}
				props={{
					area: {
						curve: curveMonotoneX,
						'fill-opacity': 0.3,
						line: { class: 'stroke-1' },
					},
					xAxis: {
						format: (v: Date) => formatComponents(v, { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
						ticks: 4,
					},
					yAxis: {
						format: yFormatDerived,
						ticks: 3,
					},
				}}
			>
				{#snippet tooltip()}
					<Chart.Tooltip
						labelKey="time"
						labelFormatter={(v: Date) => formatTime(v, { timeStyle: 'medium' })}
						indicator="line"
					>
						{#snippet formatter({ value })}
							<span class="text-foreground font-mono font-medium tabular-nums">{tooltipFormat(value as number)}</span>
						{/snippet}
					</Chart.Tooltip>
				{/snippet}
			</AreaChart>
		</Chart.Container>
	</div>
{:else}
	<div class="flex h-16 items-center justify-center text-xs text-muted-foreground" role="status">
		{emptyText}
	</div>
{/if}
