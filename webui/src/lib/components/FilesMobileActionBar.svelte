<script lang="ts">
	import { Button, type ButtonVariant } from '$lib/components/ui/button';
	import {
		Copy,
		FolderInput,
		FolderPlus,
		RotateCcw,
		SquareCheck,
		Trash2,
		Upload,
		X
	} from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import type { FilesBarAction, FilesBarActionId } from '$lib/files-mobile-actions';

	// Mobile bottom action bar for the Files page (`/files`).
	//
	// Below `lg` the page's primary actions sit at the top of a listing that is
	// long by definition — on a 375px screen they are not thumb-reachable. This
	// bar keeps the actions that act on the current directory or selection
	// pinned to the bottom edge, where one thumb can reach them, and nothing
	// else: it is not a second place to put every control.
	//
	// It must never be the only way to reach an action — every action here also
	// exists in the page above, and the desktop layout is untouched (`lg:hidden`
	// plus the page's `lg`-scoped padding).
	//
	// Which actions appear, and whether they are enabled, is decided by
	// `filesBarState()` in `$lib/files-mobile-actions` so the rules are unit
	// tested without a DOM; this component only renders them and reports clicks.

	interface Props {
		/** The decided action list. Empty means "render nothing". */
		actions: FilesBarAction[];
		/** Selection size, so Copy/Move/Delete say what they will act on. */
		selectedCount?: number;
		/** Fired with the action id; the page owns the behaviour. */
		onAction: (id: FilesBarActionId) => void;
	}

	let { actions, selectedCount = 0, onAction }: Props = $props();

	// Labels reuse the keys the desktop controls already use, so the bar cannot
	// drift out of step with the toolbar or the bulk bar. Only the landmark
	// label is new.
	const META: Record<FilesBarActionId, { labelKey: string; variant: ButtonVariant }> = {
		selectAll: { labelKey: 'files.selectAll', variant: 'outline' },
		newFolder: { labelKey: 'files.newFolder', variant: 'outline' },
		upload: { labelKey: 'files.upload', variant: 'default' },
		copy: { labelKey: 'files.copy', variant: 'outline' },
		move: { labelKey: 'files.move', variant: 'outline' },
		delete: { labelKey: 'common.delete', variant: 'destructive' },
		restore: { labelKey: 'files.restore', variant: 'default' },
		clearSelection: { labelKey: 'files.clear', variant: 'ghost' }
	};
</script>

{#if actions.length > 0}
	<nav
		class="files-mobile-action-bar fixed inset-x-0 bottom-0 z-20 flex items-center gap-2 border-t border-border bg-card px-3 lg:hidden"
		aria-label={i18n.t('files.mobileBar.label')}>
		{#if selectedCount > 0}
			<!-- A bare number keeps four buttons on one 375px row; the full
			     sentence goes to screen readers through the sibling below. -->
			<span class="shrink-0 text-xs font-medium tabular-nums text-muted-foreground" aria-hidden="true">
				{selectedCount}
			</span>
			<span class="sr-only">{i18n.t('files.selectedCount', { count: selectedCount })}</span>
		{/if}
		{#each actions as action (action.id)}
			{@const meta = META[action.id]}
			<!-- flex-1 shares one row between whatever the decision function
			     returned, so a fourth action or a long translation can never push
			     a button off-screen or into a horizontal scroll; `h-9` lifts the
			     28px `sm` height to a 36px thumb target inside the 56px bar. -->
			<Button
				variant={meta.variant}
				size="sm"
				class="h-9 min-w-0 flex-1 shrink"
				disabled={action.disabled}
				onclick={() => onAction(action.id)}>
				{#if action.id === 'selectAll'}<SquareCheck size={14} />{/if}
				{#if action.id === 'newFolder'}<FolderPlus size={14} />{/if}
				{#if action.id === 'upload'}<Upload size={14} />{/if}
				{#if action.id === 'copy'}<Copy size={14} />{/if}
				{#if action.id === 'move'}<FolderInput size={14} />{/if}
				{#if action.id === 'delete'}<Trash2 size={14} />{/if}
				{#if action.id === 'restore'}<RotateCcw size={14} />{/if}
				{#if action.id === 'clearSelection'}<X size={14} />{/if}
				<span class="truncate">{i18n.t(meta.labelKey)}</span>
			</Button>
		{/each}
	</nav>
{/if}

<style>
	.files-mobile-action-bar {
		/* The Files page reserves exactly this much space at the end of its
		   content (`--files-mobile-bar-height` on the page wrapper), so the last
		   row can always be scrolled clear of the bar. The variable is inherited
		   from that wrapper; the fallback makes the component usable on its own. */
		height: calc(var(--files-mobile-bar-height, 3.5rem) + env(safe-area-inset-bottom));
		/* Clear the home indicator / rounded corners on notched phones. */
		padding-bottom: env(safe-area-inset-bottom);
	}
</style>
