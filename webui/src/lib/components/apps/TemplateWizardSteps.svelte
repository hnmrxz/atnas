<script lang="ts">
	/**
	 * TemplateWizardSteps (v3.4 R163) — the presentational step rail of the
	 * install/edit wizard: where you are, and the ordered list of steps.
	 * AppsView's wizard state machine (wizardStepList / wizardIndex /
	 * wizardStepLabelKey) stays the single owner; this component only renders.
	 */
	import { Badge } from '$lib/components/ui/badge';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let {
		steps,
		currentIndex,
		labelKey
	}: {
		steps: readonly any[];
		currentIndex: number;
		labelKey: (step: any) => string;
	} = $props();
</script>

<!-- Step rail: where you are, and that there are exactly four steps. -->
<ol class="flex flex-wrap gap-1.5" aria-label={i18n.t('apps.wizard.stepsLabel')}>
	{#each steps as step, index (step)}
		<li>
			<Badge variant={index <= currentIndex ? 'default' : 'outline'}>
				{index + 1}. {i18n.t(labelKey(step))}
			</Badge>
		</li>
	{/each}
</ol>
