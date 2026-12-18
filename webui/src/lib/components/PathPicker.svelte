<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Drawer } from '$lib/components/ui/drawer';
	import { Input } from '$lib/components/ui/input';
	import { getClient } from '$lib/client';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { translateRestError } from '$lib/i18n/restMessages';
	import { withToast } from '$lib/toast.svelte';
	import { createUnsavedGuard } from '$lib/unsaved-guard.svelte';
	import { FolderOpen, FolderPlus, ArrowUp, Database } from '@lucide/svelte';

	// The host-path chooser.
	//
	// Migrated (R2-06) off its own `fixed inset-0` backdrop onto the unified
	// `ui/drawer` primitive: that removed a hand-rolled modal overlay and, with it,
	// the second Escape listener the backdrop carried. Escape, focus trapping,
	// focus return and the body scroll lock are now the primitive's
	// (`bits-ui` Dialog), and the dismiss stack arbitrates which surface the key
	// belongs to.
	//
	// The panel is still a chooser, so it keeps its own layout: breadcrumbs, the
	// inline "new folder / new subvolume" forms, the listing, and a footer with the
	// selected path and its two actions.

	interface BrowseEntry {
		name: string;
		is_dir: boolean;
	}

	interface Props {
		open: boolean;
		/** Initial path to browse to. Accepts absolute /fs/... or a rel
		 * path under /fs ("first/foo"). Empty string lands on the FS
		 * root listing (all mounted filesystems). */
		initialPath?: string;
		/** Title shown in the modal header. Omitted -> the component's own
		 * translated default, so the picker is never English by itself. */
		title?: string;
		/** Called with the chosen absolute host path (e.g. /fs/tank/media). */
		onPick: (path: string) => void;
		onClose: () => void;
	}

	let { open, initialPath = '', title, onPick, onClose }: Props = $props();

	// $derived, not a default in the props destructuring: the fallback title must
	// follow a locale switch while the dialog is open.
	const heading = $derived(title || i18n.t('components.pathPicker.title'));

	let currentPath = $state('');
	let entries = $state<BrowseEntry[]>([]);
	let loading = $state(false);
	let mkdirOpen = $state(false);
	let mkdirName = $state('');
	let subvolOpen = $state(false);
	let subvolName = $state('');
	let busy = $state(false);

	const client = getClient();

	// Closing with a folder/subvolume name typed but not created asks first, and it
	// asks through the same path for every close gesture — the X, a backdrop press
	// and Escape all arrive as `onBeforeClose` (see `lib/unsaved-guard.svelte.ts`).
	// A cancelled inline form is NOT pending work: the operator cancelled it.
	const guard = createUnsavedGuard({
		id: 'path-picker',
		dirty: () =>
			(mkdirOpen && mkdirName.trim() !== '') || (subvolOpen && subvolName.trim() !== ''),
		close: () => onClose(),
		title: () => i18n.t('components.pathPicker.discardTitle'),
		message: () => i18n.t('components.pathPicker.discardMessage')
	});
	// Unmount must not leave the confirm registration behind: a leaked surface id
	// would swallow Escape for whoever opens a surface next.
	$effect(() => () => guard.dispose());

	/** Strip a leading /fs prefix and any leading slashes so the path
	 * matches what `/api/files/browse` expects. */
	function normalizeRel(input: string): string {
		let p = input.replace(/^\/fs\/?/, '').replace(/^\/+/, '').replace(/\/+$/, '');
		return p;
	}

	function absolute(rel: string): string {
		return rel ? `/fs/${rel}` : '/fs';
	}

	const breadcrumbs = $derived.by(() => {
		const parts = currentPath.split('/').filter(Boolean);
		return parts.map((part, i) => ({
			label: part,
			path: parts.slice(0, i + 1).join('/'),
		}));
	});

	/** Depth-1 paths under /fs (e.g. `tank`) are bcachefs filesystem
	 * roots — that's the only place a new subvolume can be created. */
	const atFilesystemRoot = $derived(
		currentPath.split('/').filter(Boolean).length === 1
	);

	$effect(() => {
		if (open) {
			// Snapshot the starting path into a local before writing
			// to the reactive `currentPath` — passing `currentPath`
			// itself to `browse()` here would make it a dependency of
			// this effect (Svelte 5 tracks reactive reads regardless of
			// any prior write in the same run). When `browse()` later
			// async-updates `currentPath` after a fetch, the effect
			// would re-run, reset `currentPath` back to `initialPath`,
			// and re-fetch the root — wiping the descent and producing
			// the "click does nothing but blink" behaviour from #252.
			const start = normalizeRel(initialPath);
			currentPath = start;
			mkdirOpen = false;
			subvolOpen = false;
			mkdirName = '';
			subvolName = '';
			browse(start);
		}
	});

	async function browse(path: string) {
		loading = true;
		try {
			const res = await fetch(`/api/files/browse?path=${encodeURIComponent(path)}`);
			const data = await res.json();
			if (res.ok) {
				currentPath = data.path || '';
				entries = (data.entries || []).filter((e: BrowseEntry) => e.is_dir);
			} else {
				// Fall back to root if the path doesn't exist (e.g. user
				// passed a stale initialPath).
				currentPath = '';
				entries = [];
			}
		} catch {
			entries = [];
		} finally {
			loading = false;
		}
	}

	function descend(name: string) {
		const next = currentPath ? `${currentPath}/${name}` : name;
		browse(next);
	}

	function goUp() {
		const parts = currentPath.split('/').filter(Boolean);
		parts.pop();
		browse(parts.join('/'));
	}

	function pickCurrent() {
		// Reject the bare /fs root — it's not a valid bind-mount source.
		if (!currentPath) return;
		onPick(absolute(currentPath));
	}

	async function createFolder() {
		const name = mkdirName.trim();
		if (!name) return;
		if (name.includes('/')) {
			alert(i18n.t('components.pathPicker.folderNameNoSlashes'));
			return;
		}
		busy = true;
		try {
			const path = currentPath ? `${currentPath}/${name}` : name;
			const res = await fetch(`/api/files/mkdir?path=${encodeURIComponent(path)}`, {
				method: 'POST',
			});
			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				// Translate a known engine literal, keep any other text verbatim,
				// and fall back to our own copy when the body carries no `error`.
				alert(translateRestError(data) || i18n.t('components.pathPicker.mkdirFailed'));
				return;
			}
			mkdirOpen = false;
			mkdirName = '';
			await browse(currentPath);
		} finally {
			busy = false;
		}
	}

	async function createSubvolume() {
		const name = subvolName.trim();
		if (!name || !atFilesystemRoot) return;
		if (name.includes('/')) {
			alert(i18n.t('components.pathPicker.subvolumeNameNoSlashes'));
			return;
		}
		busy = true;
		try {
			const filesystem = currentPath.split('/')[0];
			await withToast(
				() => client.call('subvolume.create', {
					filesystem,
					name,
					subvolume_type: 'filesystem',
				}),
				i18n.t('components.pathPicker.subvolumeCreated', { name })
			);
			subvolOpen = false;
			subvolName = '';
			await browse(currentPath);
		} finally {
			busy = false;
		}
	}
</script>

<Drawer
	open={open}
	id="path-picker"
	title={heading}
	onOpenChange={(next) => {
		if (!next) onClose();
	}}
	onBeforeClose={() => guard.confirmClose()}
>
	{#snippet footer()}
		<span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
			{currentPath ? absolute(currentPath) : i18n.t('components.pathPicker.pickFolderHint')}
		</span>
		<Button onclick={pickCurrent} disabled={!currentPath || busy}>
			{i18n.t('components.pathPicker.useThisPath')}
		</Button>
		<Button
			variant="secondary"
			onclick={() => {
				// The picker closes itself here (the drawer owns the other paths), so a
				// permitted answer must be acted on.
				if (guard.confirmClose()) onClose();
			}}
		>
			{i18n.t('common.cancel')}
		</Button>
	{/snippet}

	<!-- Breadcrumb. Real buttons, so the trail is reachable by keyboard: the old
	     markup used native <button>s, which this migration also retires. -->
	<div class="mb-2 flex flex-wrap items-center gap-1 font-mono text-sm">
		<Button
			variant="ghost"
			size="xs"
			class="h-6 px-1.5 font-mono font-normal"
			onclick={() => browse('')}
		>
			/fs
		</Button>
		{#each breadcrumbs as crumb}
			<span class="text-muted-foreground">/</span>
			<Button
				variant="ghost"
				size="xs"
				class="h-6 px-1.5 font-mono font-normal"
				onclick={() => browse(crumb.path)}
			>
				{crumb.label}
			</Button>
		{/each}
	</div>

	<!-- Up + actions -->
	<div class="mb-3 flex flex-wrap items-center gap-2">
		{#if currentPath}
			<Button variant="outline" size="xs" onclick={goUp} disabled={loading || busy}>
				<ArrowUp size={12} class="mr-1" /> {i18n.t('components.pathPicker.up')}
			</Button>
		{/if}
		{#if currentPath}
			<Button
				variant="outline"
				size="xs"
				onclick={() => {
					mkdirOpen = !mkdirOpen;
					subvolOpen = false;
				}}
				disabled={busy}
			>
				<FolderPlus size={12} class="mr-1" />
				{mkdirOpen ? i18n.t('common.cancel') : i18n.t('components.pathPicker.newFolder')}
			</Button>
		{/if}
		{#if atFilesystemRoot}
			<Button
				variant="outline"
				size="xs"
				onclick={() => {
					subvolOpen = !subvolOpen;
					mkdirOpen = false;
				}}
				disabled={busy}
			>
				<Database size={12} class="mr-1" />
				{subvolOpen
					? i18n.t('common.cancel')
					: i18n.t('components.pathPicker.newSubvolume')}
			</Button>
		{/if}
	</div>

	{#if mkdirOpen}
		<div class="mb-3 flex gap-2">
			<Input
				bind:value={mkdirName}
				placeholder={i18n.t('components.pathPicker.newFolderName')}
				class="h-8 text-xs"
				onkeydown={(e) => {
					if (e.key === 'Enter') createFolder();
					if (e.key === 'Escape') {
						// The inline form owns Escape while it is editing: it closes the form,
						// not the panel. Without the stop the same keypress would also open the
						// unsaved-changes question about the name it just discarded.
						e.stopPropagation();
						mkdirOpen = false;
					}
				}}
			/>
			<Button size="xs" onclick={createFolder} disabled={!mkdirName.trim() || busy}>
				{i18n.t('common.create')}
			</Button>
		</div>
	{/if}
	{#if subvolOpen}
		<div class="mb-3 flex gap-2">
			<Input
				bind:value={subvolName}
				placeholder={i18n.t('components.pathPicker.newSubvolumeName')}
				class="h-8 text-xs"
				onkeydown={(e) => {
					if (e.key === 'Enter') createSubvolume();
					if (e.key === 'Escape') {
						e.stopPropagation();
						subvolOpen = false;
					}
				}}
			/>
			<Button size="xs" onclick={createSubvolume} disabled={!subvolName.trim() || busy}>
				{i18n.t('common.create')}
			</Button>
		</div>
	{/if}

	<!-- Listing -->
	<div class="rounded-md border border-border">
		{#if loading}
			<p class="p-3 text-sm text-muted-foreground">{i18n.t('components.pathPicker.loading')}</p>
		{:else if entries.length === 0}
			<p class="p-3 text-sm text-muted-foreground">
				{i18n.t('components.pathPicker.noSubfolders')}
			</p>
		{:else}
			{#each entries as entry}
				<Button
					variant="ghost"
					size="sm"
					class="h-8 w-full justify-start gap-2 rounded-none px-3 font-normal"
					onclick={() => descend(entry.name)}
				>
					<FolderOpen size={14} class="shrink-0 text-warning-foreground" />
					<span class="truncate">{entry.name}</span>
				</Button>
			{/each}
		{/if}
	</div>
</Drawer>
