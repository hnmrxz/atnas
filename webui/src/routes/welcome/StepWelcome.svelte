<script lang="ts">
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';

	/**
	 * Step 1 — what this box is.
	 *
	 * It reads hostname / version / kernel from `system.info` in the parent and
	 * offers the one write the step owns: the device name, through the same
	 * narrow `system.settings.update` field the Settings page uses. The input is
	 * bound to the parent so Back/Next does not lose an unsaved edit.
	 */
	let {
		hostname = null,
		version = null,
		kernel = null,
		saved = false,
		saving = false,
		error = '',
		onSave = undefined,
		draft = $bindable('')
	}: {
		hostname?: string | null;
		version?: string | null;
		kernel?: string | null;
		saved?: boolean;
		saving?: boolean;
		error?: string;
		onSave?: (name: string) => void;
		draft?: string;
	} = $props();

	function submit(event: SubmitEvent) {
		event.preventDefault();
		if (saving) return;
		onSave?.(draft.trim());
	}
</script>

<div class="space-y-4">
	<p class="text-sm text-muted-foreground">{i18n.t('welcome.step.welcome.body')}</p>

	<dl class="grid gap-3 sm:grid-cols-2">
		<div class="rounded-md border border-border px-3 py-2">
			<dt class="text-xs text-muted-foreground">{i18n.t('welcome.step.welcome.version')}</dt>
			<dd class="mt-0.5 font-mono text-sm">{version ?? '—'}</dd>
		</div>
		<div class="rounded-md border border-border px-3 py-2">
			<dt class="text-xs text-muted-foreground">{i18n.t('welcome.step.welcome.kernel')}</dt>
			<dd class="mt-0.5 truncate font-mono text-sm" title={kernel ?? undefined}>{kernel ?? '—'}</dd>
		</div>
	</dl>

	<form class="space-y-2" onsubmit={submit}>
		<Label for="welcome-device-name">{i18n.t('welcome.step.welcome.deviceName')}</Label>
		<div class="flex flex-wrap items-center gap-2">
			<Input
				id="welcome-device-name"
				class="max-w-xs"
				bind:value={draft}
				autocomplete="off"
				spellcheck={false}
				aria-describedby="welcome-device-name-hint"
			/>
			<Button
				type="submit"
				size="sm"
				disabled={saving || draft.trim() === '' || draft.trim() === (hostname ?? '')}
			>
				{saving ? i18n.t('welcome.step.welcome.savingName') : i18n.t('welcome.step.welcome.saveName')}
			</Button>
		</div>
		<p id="welcome-device-name-hint" class="max-w-xl text-xs text-muted-foreground">
			{i18n.t('welcome.step.welcome.deviceNameHint')}
		</p>
		{#if error}
			<p class="text-sm text-destructive-foreground" role="alert">{error}</p>
		{/if}
		{#if saved}
			<p class="text-sm text-muted-foreground" role="status">{i18n.t('welcome.step.welcome.savedName')}</p>
		{/if}
	</form>
</div>
