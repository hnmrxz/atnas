<script lang="ts">
	import { getToasts, dismiss, runToastAction } from '$lib/toast.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Button } from '$lib/components/ui/button';

	const toasts = $derived(getToasts());
</script>

{#if toasts.length > 0}
	<div class="fixed bottom-4 right-4 z-[1000] flex max-w-[560px] flex-col-reverse gap-2">
		{#each toasts as toast (toast.id)}
			<div
				class="flex animate-in slide-in-from-bottom-2 items-start gap-2.5 rounded-lg border px-4 py-3 text-sm shadow-lg {
					toast.type === 'success' ? 'border-success/15 bg-success/15 text-success-foreground' :
					toast.type === 'error' ? 'border-destructive/15 bg-destructive/15 text-destructive-foreground' :
					'border-border bg-card text-foreground'
				}"
				role="alert"
			>
				<span class="shrink-0 text-base leading-5">
					{#if toast.type === 'success'}&#10003;{:else if toast.type === 'error'}&#10007;{:else}&#9432;{/if}
				</span>
				<span class="flex-1 break-words leading-snug">
					{toast.message}
					{#if toast.link}
						<a
							href={toast.link.href}
							class="ml-1 shrink-0 font-medium text-primary underline underline-offset-2 hover:text-primary/80"
							onclick={() => dismiss(toast.id)}
						>{toast.link.label}</a>
					{/if}
				</span>
				{#if toast.action}
					<!-- The action button runs the real inverse operation; a failure is
					     reported as an error toast by runToastAction, never swallowed.
					     An explicit label says "Restore" where that is what pressing it
					     does; otherwise the button is the generic "Undo". -->
					<Button
						variant="secondary"
						size="xs"
						class="shrink-0"
						disabled={toast.pending}
						onclick={() => runToastAction(toast)}
					>{toast.action.label ?? i18n.t('undo.action')}</Button>
				{/if}
				<button
					class="shrink-0 bg-transparent p-0 text-lg leading-none opacity-60 hover:bg-transparent hover:opacity-100"
					onclick={() => dismiss(toast.id)}
					aria-label={i18n.t('common.close')}
				>&times;</button>
			</div>
		{/each}
	</div>
{/if}
