<script lang="ts">
	/**
	 * The files manager — ONE implementation, mounted two ways (DESKTOP.md R2
	 * C4/C8).
	 *
	 * It runs as the `/files` route (through the thin adapter in
	 * `routes/files/+page.svelte`, which passes `initial` from `page.url`) and
	 * inside a desktop window (which provides an `AppHostContext` and a per
	 * window `initial`). Nothing here distinguishes the two beyond that: the
	 * listing, the search, the preview, the recycle bin, the archive/extract and
	 * batch-rename dialogs, the permissions editor, sharing, copy/move/delete,
	 * the drag-and-drop queue, the keyboard map, the context menu and the mobile
	 * action bar are the same code in both modes.
	 *
	 * Two rules make a second instance safe, and both are visible below:
	 *   1. everything that describes *what this surface is showing* lives in
	 *      `view` (`$lib/files-view-state.ts`), built per mount — never in a
	 *      module-level singleton;
	 *   2. the URL is never read here. `?path=` / `?file=` arrive as `initial`,
	 *      because `window.location.search` belongs to the tab and two windows
	 *      would otherwise fight over the directory.
	 *
	 * Per C4 the view also decides its own host: `getContext(APP_HOST_CONTEXT)`
	 * absent means route mode (`active` is always true, window actions are
	 * no-ops). Per C8 its display polling runs only while
	 * `active && !document.hidden` — see `scheduleJobPoll`.
	 */
	import { getContext, onMount, tick, untrack } from 'svelte';
	import type { ExternalDrive, Job } from '$lib/types';
	import { goto } from '$app/navigation';
	import {
		APP_HOST_CONTEXT,
		routeHost,
		type AppHostContext,
		type AppInitial
	} from '$lib/components/desktop/context';
	import {
		createFilesViewState,
		jobPollingAllowed,
		resetSelectionForNavigation,
		toggleSort as toggleSortViewState
	} from '$lib/files-view-state';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { FolderOpen, File, ArrowUp, Upload, FolderPlus, Trash2, Image, Film, Music, FileText, Download, Pencil, Copy, FolderInput, Share2, Check, RotateCcw, Calculator, Loader2, HardDrive, CircleAlert, CircleSlash, Clock, LayoutGrid, List as ListIcon, Search, SearchX, X, Archive, PackageOpen, ShieldCheck, Square, SquareCheck, ChevronRight } from '@lucide/svelte';
	import EmptyState from '$lib/components/ui/empty-state.svelte';
	import SortTh from '$lib/components/SortTh.svelte';
	import PathPicker from '$lib/components/PathPicker.svelte';
	import FilesMobileActionBar from '$lib/components/FilesMobileActionBar.svelte';
	import FilesGrid from '$lib/components/FilesGrid.svelte';
	import FileContextMenu from '$lib/components/FileContextMenu.svelte';
	import LiveRegion from '$lib/components/LiveRegion.svelte';
	import { Input } from '$lib/components/ui/input';
	import { getClient, getSessionGeneration } from '$lib/client';
	import { normalizeShareDownloadLimit } from '$lib/public-share';
	import {
		withToast,
		error as toastError,
		success as toastSuccess,
		undoable
	} from '$lib/toast.svelte';
	import {
		boundedUndo,
		buildInverse,
		modeUndoCheck,
		runUndo,
		undoDeadline,
		undoDispatcher,
		type UndoOutcome,
		type UndoRequest
	} from '$lib/undo';
	import {
		contextMenuItems,
		isContextMenuKey,
		resolveContextSelection,
		shouldOpenContextMenu,
		type FileMenuActionId,
		type MenuTarget
	} from '$lib/files-context-menu';
	import { confirm } from '$lib/confirm.svelte';
	import { createUnsavedGuard } from '$lib/unsaved-guard.svelte';
	import FileDialog from '$lib/components/files/FileDialog.svelte';
	import FilePropertiesDrawer from '$lib/components/files/FilePropertiesDrawer.svelte';
	import type { FolderSizeState, PropertiesEntry } from '$lib/components/files/file-properties';
	import { requiredFieldCls } from '$lib/utils';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { translateRestError } from '$lib/i18n/restMessages';
	import { formatDateTime } from '$lib/format';
	import { uiPrefs, type FilesViewMode } from '$lib/uiPrefs.svelte';
	import MediaPreview from '$lib/components/MediaPreview.svelte';
	import {
		ENTRY_DRAG_TYPE,
		dragIntent,
		dropZoneDragOver,
		entryNamesFromDrag,
		filesFromDataTransfer,
		isFileDrag,
		runSequentialUploads,
		type UploadState
	} from '$lib/files-dnd';
	import { filesBarState, type FilesBarActionId } from '$lib/files-mobile-actions';
	import {
		isAllTrashSelected,
		pruneTrashSelection,
		selectAllTrash,
		selectedTrashEntries,
		toggleTrashSelection,
		trashPurgeConfirmation,
		type TrashPurgeConfirmation
	} from '$lib/files-trash';
	import {
		batchRenamePlanCount,
		batchRenameReasonKey,
		batchRenameRows,
		canApplyBatchRename,
		defaultArchiveName,
		fileLeafProblem,
		isZipArchive,
		type BatchRenameReport,
		type NameProblem,
		type PlannedRenameRow
	} from '$lib/files-archive';
	import {
		FILES_COMPACT_QUERY,
		breadcrumbPlan,
		fileCategory,
		filesToolbarVisibility,
		formatSize,
		type FileEntry
	} from '$lib/files-view';
	import {
		applyClick,
		applyKeyboardMove,
		columnsFromGridTemplate,
		emptySelection,
		isFilesNavKey,
		revealBehavior,
		rowTabIndex,
		selectAll,
		toggleAt,
		typeaheadMatch,
		typeaheadStep,
		type FilesSelectionState,
		type TypeaheadState
	} from '$lib/files-keyboard';
	import {
		PERM_WHOS,
		PERM_WHATS,
		formatOctal,
		formatSymbolic,
		idChanged,
		modeEquals,
		modeFromOctal,
		modeToRequest,
		parseId,
		refusalKey,
		toggleBit,
		type EntryKind,
		type ModeState,
		type PermWhat,
		type PermWho
	} from '$lib/file-permissions';

	// A row of the listing as this page renders it. `browse` rows have no path
	// of their own (the current directory supplies it); a search hit carries the
	// full `/fs`-relative path so it can be opened, previewed and deleted
	// without navigating there first.
	type ListEntry = FileEntry & { path?: string };

	interface TrashEntry {
		id: string;
		name: string;
		original_path: string;
		/**
		 * Where the entry directory lives inside the bin
		 * (`<mount>/.atnas-trash/<id>`). Engine-internal: the page acts by `id`
		 * and must never render this as user-facing text.
		 */
		path: string;
		deleted_at: number;
		deleted_by: string;
		size: number;
		kind: string;
		is_dir: boolean;
	}

	/**
	 * Initial state for server-rendered tests.
	 *
	 * The listing normally arrives after `onMount`, which never runs during
	 * SSR, so a view rendered without this seam could not prove that the grid
	 * roles / `aria-selected` / selection state ever reach the markup. Neither
	 * the route adapter nor a desktop window passes it; it defaults to null and
	 * the view behaves exactly as before. The welcome page uses the same narrow
	 * seam (`initialStep`) for its SSR tests.
	 */
	interface FilesViewSeed {
		path?: string;
		entries?: ListEntry[];
		selected?: string[];
		anchor?: number;
		focus?: number;
	}

	/**
	 * The three inputs a host may give this view (DESKTOP.md R2 C4).
	 *
	 * `host` and `initial` exist as PROPS as well as a context because the two
	 * mounting modes reach the view differently:
	 *
	 *   - a desktop window provides `AppHostContext` through `setContext`; the
	 *     view reads it with `getContext(APP_HOST_CONTEXT)`;
	 *   - the `/files` route adapter reads `page.url.searchParams` and passes
	 *     the result as `initial`. Route mode is then just "no context", which
	 *     is the single flag C4 froze — there is no second one.
	 *
	 * Accepting `host` as a prop as well means a frame that prefers explicit
	 * props (the registry's `AppViewComponent` shape) does not have to choose
	 * between the two channels. A prop wins over the context; both are read
	 * once, at mount, because they describe *this* instance's starting point.
	 */
	let {
		host = undefined,
		initial = undefined,
		seed = null
	}: {
		host?: AppHostContext;
		/** Route mode: parameters the adapter read from the URL. */
		initial?: AppInitial;
		seed?: FilesViewSeed | null;
	} = $props();

	// ── Host or route: where the initial parameters come from ────────────
	// `getContext` returning undefined IS route mode (C4). Nothing below reads
	// `window.location.search`: in window mode that global belongs to the tab,
	// so two Files windows would read the same query and fight over the
	// directory. The adapter is the only place allowed to touch the URL.
	const contextHost = getContext<AppHostContext | undefined>(APP_HOST_CONTEXT);

	const seedValue = untrack(() => seed);
	// Mount-time inputs: read through `untrack` because the later state is
	// owned by the view, not by a prop a host would re-pass. A mounted host is
	// authoritative for `initial` — falling back to the adapter's URL-derived
	// value in window mode is exactly the cross-window leak C4 forbids.
	const mountedHost = untrack(() => host ?? contextHost);
	const initialParams = untrack(() => (mountedHost ? mountedHost.initial : initial) ?? {});
	/**
	 * The host this instance talks to. In route mode the view builds the
	 * route host itself: `active` is constantly true and every window action is
	 * a no-op, which is exactly the C4 definition.
	 */
	const hostCtx: AppHostContext = mountedHost ?? routeHost({ initial: initialParams });
	/** C8: the display-polling gate's first half. Route mode is always active. */
	const active = $derived(hostCtx.active);

	/**
	 * A per-instance id prefix for every `<label for>` / `id` pair below.
	 *
	 * The page had fixed ids (`files-new-folder-name`, `perm-uid`, …), which is
	 * fine for one mount and wrong for two: duplicate ids make every `for=`
	 * point at the first instance's field, and `document.getElementById` would
	 * focus the other window's input. `$props.id()` is unique per instance and
	 * identical between SSR and hydration.
	 */
	const instanceId = $props.id();

	/** `/fs/tank` and `tank` both mean `tank` — the page's old URL rule. */
	function stripFsPrefix(path: string): string {
		return path.replace(/^\/fs\/?/, '');
	}

	// ── Per-instance state (R2 C4) ───────────────────────────────────────
	// Everything that used to be a page-level singleton for "which directory,
	// which search, which rows, which sort" now lives in one object built per
	// mount by `createFilesViewState()`. Two mounted views therefore have two
	// objects: see `$lib/files-view-state.ts` and its test.
	let view = $state(
		createFilesViewState({
			path: stripFsPrefix(seedValue?.path ?? initialParams.path ?? ''),
			selection: seedValue?.selected
				? { selected: new Set(seedValue.selected), anchor: seedValue.anchor ?? -1 }
				: undefined,
			focusIndex: seedValue?.focus ?? -1,
			// A new instance starts in the persisted mode; from then on it owns
			// its own (see setViewMode).
			viewMode: uiPrefs.filesViewMode
		})
	);
	let entries: ListEntry[] = $state(seedValue?.entries ?? []);
	let loading = $state(seedValue === null);

	/**
	 * Switch THIS instance's view mode and remember the choice.
	 *
	 * The mode used to be read straight off the persisted `uiPrefs` store, so
	 * every mounted Files page flipped together. Two windows are two surfaces:
	 * the one whose toggle was pressed switches, the other keeps what it shows.
	 * The preference still persists, so the next mount starts in the chosen
	 * mode — the old "a reload remembers your view" behaviour is intact.
	 */
	function setViewMode(mode: FilesViewMode) {
		view.viewMode = mode;
		uiPrefs.setFilesViewMode(mode);
	}

	// Below `lg` the bottom action bar is on screen, so the toolbar drops the
	// actions it duplicates. Read the media query synchronously (this app is
	// SPA-only: `ssr = false`), so the first render after navigation already
	// has the right toolbar, then keep it in sync on resize/rotation.
	let compact = $state(
		typeof window !== 'undefined' && window.matchMedia(FILES_COMPACT_QUERY).matches
	);

	onMount(() => {
		const media = window.matchMedia(FILES_COMPACT_QUERY);
		const onChange = (event: MediaQueryListEvent) => {
			compact = event.matches;
		};
		compact = media.matches;
		media.addEventListener('change', onChange);
		return () => media.removeEventListener('change', onChange);
	});

	// Preview state
	let previewFile: ListEntry | null = $state(null);
	/** Set when the preview image cannot be decoded (HEIC/HEIF today) so the dialog can
	 *  offer the file instead of a broken image. Reset whenever a new file is opened. */
	let previewImageFailed = $state(false);

	// ── Shared request-failure copy ──────────────────────────────────────
	/**
	 * The engine's message for a failed request, translated, falling back to the
	 * HTTP status. One helper so a new endpoint on this page cannot forget the
	 * translation (the structural guard in `restSites.test.ts` counts sites).
	 */
	function restDetail(response: Response, data: unknown): string {
		return translateRestError(data) || response.statusText;
	}

	// ── Name search ──────────────────────────────────────────────────────
	// The engine walks the tree with hard caps (results, depth, scanned
	// entries, wall clock) and reports which cap it hit, so `truncated` is
	// shown rather than a partial answer being presented as complete.
	const SEARCH_DEBOUNCE_MS = 300;
	// `view.searchQuery` is the box's text (per instance, like the directory it
	// searches); everything below it is the transient result of that search.
	/** `null` = not searching (the directory listing is shown). */
	let searchResults: ListEntry[] | null = $state(null);
	let searchBusy = $state(false);
	let searchTruncated = $state(false);
	let searchScanned = $state(0);
	let searchError = $state('');
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	// Monotonic id: a slow response for an older keystroke is dropped instead of
	// overwriting the newer result.
	let searchSeq = 0;
	const searching = $derived(searchResults !== null);

	// ── Recycle bin ──────────────────────────────────────────────────────
	let trashOpen = $state(false);
	let trashEntries: TrashEntry[] = $state([]);
	let trashLoading = $state(false);
	let trashBusy = $state(false);
	let trashTruncated = $state(false);
	let trashError = $state('');
	let emptyTrashConfirm = $state(false);
	/** Ids ticked in the trash list (multi-select for restore / delete). */
	let trashSelected = $state<Set<string>>(new Set());
	/** The pending "delete forever" confirmation, or null when the dialog is closed. */
	let purgeConfirmation = $state<TrashPurgeConfirmation | null>(null);
	const trashSelectedRows = $derived(selectedTrashEntries(trashEntries, trashSelected));
	const trashAllSelected = $derived(isAllTrashSelected(trashEntries, trashSelected));

	/**
	 * The `/fs`-relative path of a row. A listing row is named by the current
	 * directory; a search hit brings its own path, so both views can share every
	 * action below (preview, download, rename, delete, copy…) unchanged.
	 */
	function entryPath(entry: ListEntry): string {
		if (entry.path !== undefined) return entry.path;
		return view.path ? `${view.path}/${entry.name}` : entry.name;
	}

	/** The folder a row lives in — shown next to a search hit so identical names
	 *  in different folders stay distinguishable. */
	function entryFolder(entry: ListEntry): string {
		const path = entryPath(entry);
		const cut = path.lastIndexOf('/');
		return cut < 0 ? '/' : `/${path.slice(0, cut)}`;
	}

	function isPreviewable(entry: ListEntry): boolean {		return !entry.is_dir && fileCategory(entry.name) !== 'other';
	}

	function contentUrl(entry: ListEntry): string {
		// No ?token= — browsers send the session cookie automatically with
		// same-origin <img>/<video>/<audio>/<iframe> requests.
		return `/api/files/content?path=${encodeURIComponent(entryPath(entry))}`;
	}

	function openPreview(entry: ListEntry) {
		if (isPreviewable(entry)) {
			previewImageFailed = false;
			previewFile = entry;
		} else {
			// Non-previewable files — trigger download
			downloadEntry(entry);
		}
	}

	/**
	 * Open the entry a `?file=` deep link names, once the listing that contains it has
	 * loaded. Universal search's content hits carry the full path of the file whose text
	 * matched, so landing in the folder alone is not enough.
	 *
	 * The listing is fetched asynchronously, so this waits for the entry to appear rather
	 * than assuming it is already there - a bounded wait, and a silent no-op on timeout
	 * (the operator is still in the right folder, which is the honest degradation).
	 */
	async function openDeepLinkedEntry(fullPath: string, listingReady: Promise<void> | undefined) {
		const name = fullPath.split('/').filter(Boolean).pop();
		if (!name) return;
		await Promise.resolve(listingReady).catch(() => undefined);
		for (let attempt = 0; attempt < 40; attempt++) {
			const entry = entries.find((candidate) => candidate.name === name);
			if (entry) {
				if (isPreviewable(entry)) openPreview(entry);
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	}

	/** Start a browser download of one entry's bytes (same URL the preview uses). */
	function downloadEntry(entry: ListEntry) {
		const a = document.createElement('a');
		a.href = contentUrl(entry);
		a.download = entry.name;
		a.click();
	}

	let previewText = $state('');
	async function loadTextPreview(entry: ListEntry) {
		try {
			const res = await fetch(`/api/files/content?path=${encodeURIComponent(entryPath(entry))}`);
			previewText = await res.text();
		} catch {
			previewText = i18n.t('files.err.loadContent');
		}
	}

	$effect(() => {
		if (previewFile && fileCategory(previewFile.name) === 'text') {
			loadTextPreview(previewFile);
		} else {
			previewText = '';
		}
		// Switching files (or closing the modal) must drop the edit
		// buffer so the next open starts in read mode.
		editing = false;
		editBuffer = '';
	});

	const visibleEntries = $derived.by(() => {
		// While a search is active the same renderer, sorter and selection code
		// runs over the hits, so the list/grid behaves exactly as it does for a
		// directory listing.
		const source = searchResults ?? entries;
		const filtered = view.showHidden ? source : source.filter(e => !e.name.startsWith('.'));
		const sign = view.sortDir === 'asc' ? 1 : -1;
		const sorted = [...filtered].sort((a, b) => {
			// Directories first regardless of column. Most users navigate
			// by folder, and inverting that within a "size" or "modified"
			// sort would make the listing harder to scan.
			if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
			let cmp = 0;
			if (view.sortKey === 'name') {
				cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
			} else if (view.sortKey === 'size') {
				cmp = a.size - b.size;
			} else {
				cmp = a.modified - b.modified;
			}
			// Fall back to name as a tiebreaker so equal-mtime/size rows
			// stay stably ordered between renders.
			if (cmp === 0) {
				cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
			}
			return sign * cmp;
		});
		return sorted;
	});

	// Upload state
	let uploading = $state(false);
	let uploadProgress = $state(0);
	let uploadName = $state('');

	// Drag-and-drop (#16). The rules live in $lib/files-dnd so they are unit
	// testable; this component only turns drag events into calls to them.
	let dropZoneVisible = $state(false);
	let draggedEntryNames: string[] | null = $state<string[] | null>(null);
	let folderDropTarget = $state<string | null>(null);
	let dndBusy = $state(false);
	let dndQueue: DndUploadItem[] = $state([]);
	let nextQueueId = 0;

	interface DndUploadItem {
		id: number;
		name: string;
		state: UploadState;
		percent: number;
		error?: string;
	}

	class FileUploadError extends Error {
		status: number;
		overwriteAllowed: boolean;

		constructor(message: string, status: number, overwriteAllowed = false) {
			super(message);
			this.status = status;
			this.overwriteAllowed = overwriteAllowed;
		}
	}

	// Mkdir state
	// A8: the New Folder control opens a MODAL dialog now, not an inline field.
	// The name being typed lives in `newDirName`; the dialog and its errors are
	// rendered inside the dialog (`FileDialog`), never beside it.
	let newFolderOpen = $state(false);
	let newDirName = $state('');
	let mkdirTried = $state(false);

	// Delete confirmation
	let deleteTarget: FileEntry | null = $state(null);

	// Guest share creation (#474). `shareTarget` opens the dialog; once the
	// link is minted `shareUrl` holds the one-time URL (the engine never
	// returns it again).
	let shareTarget: FileEntry | null = $state(null);
	let shareExpiry = $state('7'); // days; '0' = never
	let sharePassword = $state('');
	let shareMaxDownloads = $state<number | undefined>(undefined);
	let shareNote = $state('');
	let shareBusy = $state(false);
	let shareError = $state('');
	let shareUrl: string | null = $state(null);
	let shareCopied = $state(false);
	let canCreateGuestShares = $state(false);
	let isAdmin = $state(false);

	function openShare(entry: FileEntry) {
		shareTarget = entry;
		shareExpiry = '7';
		sharePassword = '';
		shareMaxDownloads = undefined;
		shareNote = '';
		shareError = '';
		shareUrl = null;
		shareCopied = false;
	}

	async function createShare() {
		if (!shareTarget) return;
		shareError = '';
		const rel = entryPath(shareTarget);
		// The engine takes absolute paths under /fs; the browser works in
		// /fs-relative paths, so re-add the prefix here.
		const abs = `/fs/${rel}`;
		const days = parseInt(shareExpiry, 10);
		const expires_at = days > 0 ? Math.floor(Date.now() / 1000) + days * 86400 : null;
		let maxDl: number | null;
		try {
			maxDl = normalizeShareDownloadLimit(shareMaxDownloads);
		} catch (error) {
			shareError = error instanceof Error ? error.message : i18n.t('files.err.invalidDownloadLimit');
			toastError(shareError);
			return;
		}
		shareBusy = true;
		try {
			const res = await getClient().call<{ share: unknown; token: string }>('guestshare.create', {
				paths: [abs],
				expires_at,
				password: sharePassword ? sharePassword : null,
				max_downloads: maxDl,
				note: shareNote.trim() ? shareNote.trim() : null
			});
			shareUrl = `${location.origin}/share/${res.token}`;
			toastSuccess(i18n.t('files.toast.shareCreated'));
		} catch (error) {
			shareError = error instanceof Error ? error.message : i18n.t('files.err.createShare');
			toastError(shareError);
		} finally {
			shareBusy = false;
		}
	}

	async function copyShareUrl() {
		if (!shareUrl) return;
		try {
			await navigator.clipboard.writeText(shareUrl);
			shareCopied = true;
			setTimeout(() => (shareCopied = false), 2000);
		} catch {
			toastError(i18n.t('files.err.copyClipboard'));
		}
	}

	// Rename state. R2: a MODAL (`FileDialog`), not the hand-rolled overlay, and
	// per instance like the new-folder dialog.
	let renameOpen = $state(false);
	let renameTarget: FileEntry | null = $state(null);
	let renameValue = $state('');
	let renameTried = $state(false);

	// ── Unsaved-changes guards (A14) ─────────────────────────────────────
	// One guard per dialog, each with a PER-INSTANCE id: two Files windows must be
	// able to have two different New Folder dialogs open, and a prompt registered by
	// one must never be addressed by the other. `createUnsavedGuard` also registers
	// `<id>:confirm` on the dismiss stack while it asks, which is what makes Escape
	// mean "answer the question", not "close the dialog underneath it".
	//
	// "Dirty" is "closing now would lose what the operator typed":
	//   - New Folder: any non-empty name (an untouched dialog is not work);
	//   - Rename: a name that differs from the one the dialog opened with;
	//   - Batch rename: any row whose new name differs from its current one.
	// `discardLabel` is the files view's own "Discard"/"放弃" (the shared copy says
	// "Discard changes"); this is the button the acceptance gate drives, and the
	// shorter word is what the confirm's message carries the rest of.
	const newFolderGuard = createUnsavedGuard({
		id: `files-new-folder-${instanceId}`,
		dirty: () => newDirName.trim() !== '',
		close: () => closeNewFolder(),
		discardLabel: () => i18n.t('files.dialog.discard')
	});
	const renameGuard = createUnsavedGuard({
		id: `files-rename-${instanceId}`,
		dirty: () =>
			renameTarget !== null && renameValue.trim() !== '' && renameValue !== renameTarget.name,
		close: () => closeRename(),
		discardLabel: () => i18n.t('files.dialog.discard')
	});
	const batchRenameGuard = createUnsavedGuard({
		id: `files-batch-rename-${instanceId}`,
		dirty: () => batchRows.some((row) => row.newName !== row.name),
		close: () => closeBatchRename(),
		discardLabel: () => i18n.t('files.dialog.discard')
	});

	// Unmount must not leave a `:confirm` registration behind: a phantom owner on
	// the dismiss stack swallows Escape forever (see `lib/dismiss-stack.ts`).
	$effect(() => {
		return () => {
			newFolderGuard.dispose();
			renameGuard.dispose();
			batchRenameGuard.dispose();
		};
	});

	// ── Selection: one model for mouse and keyboard ──────────────────────
	// `selected` (names, stable across re-sorts) plus `anchor` (the index a
	// Shift extension grows from) live in one object. Every mutation below goes
	// through the pure functions in $lib/files-keyboard, so a click, a checkbox
	// and an arrow key are three inputs into the same model rather than three
	// implementations of "selected".
	// `view.selection` (the selected names + the Shift anchor) and
	// `view.focusIndex` (the roving tab stop) are part of the per-instance
	// state object built above — see `$lib/files-view-state.ts`. They are NOT
	// declared here: two mounted views must not share either collection.
	/** Type-ahead buffer; nothing renders it, so it needs no reactivity. */
	let typeahead: TypeaheadState | null = null;
	let listHost = $state<HTMLTableElement | null>(null);
	let gridHost = $state<HTMLElement | null>(null);

	// On-demand recursive folder sizes (the Calculate-size action), keyed by
	// entry.name within the current directory. Cleared on navigate.
	let folderSizes = $state<Record<string, number | 'loading' | 'error'>>({});
	$effect(() => {
		// Navigation resets the view-specific state. A new listing has no
		// meaningful focus index or anchor, and an old selection would name rows
		// that are no longer on screen. (`browse()` owns the search half of the
		// reset through `clearSearch()`; the selection half is the tested helper.)
		void view.path;
		resetSelectionForNavigation(view);
		typeahead = null;
		folderSizes = {};
	});

	// ── Polite selection announcement ────────────────────────────────────
	// Shift+Arrow fires one selection change per key repeat, so the live region
	// is debounced: the count is spoken once the user stops moving, not on every
	// intermediate range. 400ms is below the ~700ms a screen reader needs to
	// finish a sentence, so a held key does not produce queued announcements.
	const SELECTION_ANNOUNCE_MS = 400;
	let selectionMessage = $state('');
	let announceTimer: ReturnType<typeof setTimeout> | undefined;
	onMount(() => () => clearTimeout(announceTimer));

	function scheduleSelectionAnnouncement() {
		clearTimeout(announceTimer);
		announceTimer = setTimeout(() => {
			selectionMessage =
				view.selection.selected.size > 0
					? i18n.t('files.selectedCount', { count: view.selection.selected.size })
					: i18n.t('files.a11y.selectionCleared');
		}, SELECTION_ANNOUNCE_MS);
	}

	/**
	 * Commit a selection from a handler.
	 *
	 * Announcement is keyed to the *names* changing. Ctrl/Cmd+Arrow moves focus
	 * and the anchor but leaves the selected set untouched (same Set identity),
	 * so parking the focus must not make a screen reader say "3 selected" again.
	 */
	function commitSelection(next: FilesSelectionState, announce = true) {
		const changed = next.selected !== view.selection.selected;
		view.selection = next;
		if (changed && announce) scheduleSelectionAnnouncement();
	}

	function viewNames(): string[] {
		return visibleEntries.map((entry) => entry.name);
	}

	function isSelected(name: string): boolean {
		return view.selection.selected.has(name);
	}
	function toggleSelected(name: string) {
		const index = visibleEntries.findIndex((entry) => entry.name === name);
		if (index < 0) return;
		view.focusIndex = index;
		commitSelection(toggleAt(view.selection, viewNames(), index));
	}
	function clearSelection() {
		commitSelection(emptySelection());
	}
	function toggleSelectAll() {
		const all = view.selection.selected.size === visibleEntries.length && visibleEntries.length > 0;
		commitSelection(
			all ? emptySelection() : selectAll(viewNames(), view.focusIndex)
		);
	}
	function selectedEntries(): FileEntry[] {
		return visibleEntries.filter((entry) => view.selection.selected.has(entry.name));
	}

	// ── Keyboard navigation ──────────────────────────────────────────────
	// The list rows and the grid tiles differ only in how focus is found and how
	// arrows are projected onto the layout; the key decisions themselves are the
	// same `handleListKey` call, and the view.selection arithmetic is the tested
	// module, not a second copy.

	/** Read at use time: the OS preference may change while the page is open. */
	function prefersReducedMotion(): boolean {
		return (
			typeof window !== 'undefined' &&
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches
		);
	}

	async function focusRowAt(index: number) {
		await tick();
		const row = listHost?.querySelector<HTMLElement>(`[data-file-index="${index}"]`);
		if (!row) return;
		row.focus({ preventScroll: true });
		row.scrollIntoView({ block: 'nearest', behavior: revealBehavior(prefersReducedMotion()) });
	}

	function gridTiles(): HTMLElement[] {
		const list = gridHost?.querySelector('ul');
		return list ? Array.from(list.querySelectorAll<HTMLElement>('button.files-grid-tile')) : [];
	}

	function gridColumnCount(): number {
		const list = gridHost?.querySelector('ul');
		if (!list || typeof getComputedStyle !== 'function') return 1;
		return columnsFromGridTemplate(getComputedStyle(list).gridTemplateColumns);
	}

	async function focusGridAt(index: number) {
		await tick();
		const tile = gridTiles()[index];
		if (!tile) return;
		tile.focus({ preventScroll: true });
		tile.scrollIntoView({ block: 'nearest', behavior: revealBehavior(prefersReducedMotion()) });
	}

	// Roving tabindex for the grid view.
	//
	// FilesGrid.svelte is owned by another workstream this round and exposes no
	// focus/tabindex props, so the page applies the roving tabindex to the
	// rendered tile buttons after render instead of editing that component. The
	// per-tile selection toggle is a mouse affordance: Space on the focused tile
	// already toggles, so it is not a second tab stop. Remove this effect once
	// FilesGrid accepts a focused index (and can carry role="option" /
	// aria-selected per tile — see the report).
	$effect(() => {
		void visibleEntries;
		const focused = view.focusIndex;
		const host = gridHost;
		if (!host) return;
		const list = host.querySelector('ul');
		if (!list) return;
		gridTiles().forEach((tile, index) => {
			tile.tabIndex = index === focused || (focused < 0 && index === 0) ? 0 : -1;
		});
		for (const toggle of list.querySelectorAll<HTMLElement>('button[aria-pressed]')) {
			toggle.tabIndex = -1;
		}
	});

	function activateEntry(index: number) {
		const entry = visibleEntries[index];
		if (!entry) return;
		if (entry.is_dir) navigateTo(entry);
		else openPreview(entry);
	}

	/** Matches the row control: renaming is not offered in a read-only drive. */
	function renameFocused(index: number) {
		const entry = visibleEntries[index];
		if (!entry || isRoot || inExternal) return;
		startRename(entry);
	}

	/**
	 * Delete asks first, through the dialogs the toolbar already uses: one row
	 * names it, several use the batch confirmation. The read-only guards mirror
	 * the controls (no delete on an external drive; no batch delete in a
	 * snapshot) rather than letting the keyboard reach a write the engine
	 * refuses.
	 */
	function deleteFocused(index: number) {
		if (isRoot || inExternal) return;
		const targets = selectedEntries();
		if (targets.length > 1) {
			if (!inSnapshot) bulkDeleteConfirm = true;
			return;
		}
		const entry = targets[0] ?? visibleEntries[index];
		if (entry) deleteTarget = entry;
	}

	/**
	 * One key map for both views.
	 *
	 * `spatial` only changes how the arrow key is projected (list: one row;
	 * grid: one cell / one grid row) and how focus is moved afterwards.
	 */
	function handleListKey(event: KeyboardEvent, index: number, spatial: boolean) {
		// The row's own ContextMenu / Shift+F10 handler (files-context-menu.ts)
		// already owns this key; handling it twice would open two menus.
		if (isContextMenuKey(event.key, event.shiftKey)) return;

		const keys = viewNames();
		const accel = event.ctrlKey || event.metaKey;

		if (event.key === 'Enter') {
			event.preventDefault();
			activateEntry(index);
			return;
		}
		if (event.key === 'F2') {
			event.preventDefault();
			renameFocused(index);
			return;
		}
		if (event.key === 'Delete') {
			event.preventDefault();
			deleteFocused(index);
			return;
		}
		if (event.key === 'Escape') {
			// Selection only: the search field has its own Escape handler, and
			// clearing the selection must not end the search results being read.
			if (view.selection.selected.size > 0) {
				event.preventDefault();
				commitSelection(emptySelection());
			}
			return;
		}
		if (event.key === 'a' && accel && !event.altKey) {
			if (isRoot) return;
			event.preventDefault();
			commitSelection(selectAll(keys, view.focusIndex));
			return;
		}
		if (event.key === ' ' && !event.altKey) {
			// Space must not scroll the page, and on a grid tile (a real button
			// element) it must not run the native click that opens the entry.
			event.preventDefault();
			if (isRoot) return;
			view.focusIndex = index;
			commitSelection(toggleAt(view.selection, keys, index));
			return;
		}
		if (isFilesNavKey(event.key)) {
			event.preventDefault();
			const extend = event.shiftKey;
			// Ctrl/Cmd+Arrow parks the focus; Space is the toggle. Toggling on
			// every repeated arrow key would make a held key change the selection
			// unpredictably (see files-keyboard.ts).
			const keep = !extend && accel;
			const result = applyKeyboardMove(view.selection, keys, index, event.key, {
				spatial,
				columns: spatial ? gridColumnCount() : 1,
				extend,
				keep
			});
			view.focusIndex = result.focus;
			commitSelection(result.selection);
			if (spatial) void focusGridAt(result.focus);
			else void focusRowAt(result.focus);
			return;
		}
		if (accel || event.altKey) return;

		// Type-ahead: a fresh buffer advances to the next match; a growing one
		// keeps the current row when it still matches.
		const step = typeaheadStep(typeahead, event.key, Date.now());
		if (!step) return;
		typeahead = step;
		// Even when nothing matches, a printable key belongs to the type-ahead
		// (not to the browser's find-as-you-type or a scroll shortcut).
		event.preventDefault();
		const match = typeaheadMatch(keys, step.buffer, step.fresh ? index + 1 : index);
		if (match < 0) return;
		view.focusIndex = match;
		commitSelection({ selected: new Set([keys[match]]), anchor: match });
		if (spatial) void focusGridAt(match);
		else void focusRowAt(match);
	}

	/** Keys only when the row itself has focus; inner buttons keep their own. */
	function onRowKeydown(event: KeyboardEvent, index: number) {
		if (event.target !== event.currentTarget) return;
		handleListKey(event, index, false);
	}

	/** The grid's tiles are real buttons; find the focused one by DOM order. */
	function onGridKeydown(event: KeyboardEvent) {
		const target = event.target;
		if (!(target instanceof Element)) return;
		const tile = target.closest('button.files-grid-tile');
		if (!tile || tile !== target) return;
		const index = gridTiles().indexOf(tile as HTMLElement);
		if (index < 0) return;
		handleListKey(event, index, true);
	}

	/**
	 * Row clicks are the mouse path into the same selection model.
	 *
	 * Clicks on the name button, the checkbox or an action icon keep their own
	 * behaviour; only a click on the row background selects. Ctrl/Cmd toggles,
	 * Shift extends from the anchor — exactly what the keys do.
	 */
	function onRowClick(event: MouseEvent, index: number) {
		if (isRoot) return;
		const target = event.target;
		if (target instanceof Element && target.closest('button, a, input, select, textarea')) return;
		const result = applyClick(view.selection, viewNames(), index, {
			toggle: event.ctrlKey || event.metaKey,
			range: event.shiftKey
		});
		view.focusIndex = result.focus;
		commitSelection(result.selection);
		void focusRowAt(index);
	}

	// Copy / Move picker. `pickerMode` controls which API the chosen
	// destination is fed into; `pickerTargets` is the list of entries the
	// action will iterate (either a single row or the current multi-select).
	// Using a list keeps the single and bulk flows on one code path.
	let pickerOpen = $state(false);
	let pickerMode: 'copy' | 'move' = $state('copy');
	let pickerTargets: FileEntry[] = $state([]);
	let bulkActionRunning = $state(false);
	let bulkActionStatus = $state('');
	let bulkDeleteConfirm = $state(false);

	function openPicker(targets: FileEntry[], mode: 'copy' | 'move') {
		if (targets.length === 0) return;
		pickerTargets = targets;
		pickerMode = mode;
		pickerOpen = true;
	}

	// PathPicker returns absolute paths like "/fs/tank/photos". The
	// files API takes paths relative to /fs, so we strip that prefix
	// before issuing the per-entry request.
	function relFromHostPath(abs: string): string {
		const stripped = abs.replace(/^\/fs\/?/, '');
		return stripped;
	}

	async function runPickerAction(destAbs: string) {
		pickerOpen = false;
		const destRel = relFromHostPath(destAbs);
		const targets = pickerTargets.slice();
		pickerTargets = [];
		// Copying or moving onto itself is skipped silently.
		const items = targets
			.map((entry) => ({
				name: entry.name,
				from: entryPath(entry),
				to: destRel ? `${destRel}/${entry.name}` : entry.name,
			}))
			.filter((item) => item.from !== item.to);
		if (pickerMode === 'copy') {
			await startCopy(items);
		} else {
			await runMove(items);
		}
		clearSelection();
		await refreshListing();
	}

	// Copies run as engine jobs (#1080): one request starts the whole batch,
	// and its progress is polled from /api/files/jobs.
	async function startCopy(items: { from: string; to: string }[]) {
		if (items.length === 0) return;
		try {
			const res = await fetch('/api/files/copy', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ items: items.map(({ from, to }) => ({ from, to })) }),
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				toastError(i18n.t('files.err.copyFailed', { detail: translateRestError(data) || res.statusText }));
				return;
			}
			const jobId = (data as Job).id;
			watchedJobs = [...watchedJobs, jobId];
			// Remember what this job creates, keyed by its id, so the finished job
			// can offer to remove exactly those destinations. Only jobs started in
			// this tab are ever recorded, so a page reload cannot resurrect an old
			// copy's undo.
			copyUndoTargets = { ...copyUndoTargets, [jobId]: items.slice() };
		} catch (e) {
			toastError(i18n.t('files.err.copyFailed', { detail: e instanceof Error ? e.message : String(e) }));
			return;
		}
		await loadFileJobs();
	}

	/**
	 * Offer to undo a copy that has just finished.
	 *
	 * The inverse is the ordinary delete (which moves the destination into the
	 * recycle bin, not out of existence), so this never destroys anything: a copy
	 * the operator already edited is still recoverable from the bin. It is
	 * offered only when the job reported success — after a failure we do not know
	 * which destinations exist, and a menu of guesses is not better than none.
	 */
	function offerCopyUndo(jobId: string) {
		const targets = copyUndoTargets[jobId];
		if (!targets || targets.length === 0) return;
		const remaining = { ...copyUndoTargets };
		delete remaining[jobId];
		copyUndoTargets = remaining;

		const requests = targets
			.map((item) => buildInverse('files.copy', { to: item.to }))
			.filter((request): request is UndoRequest => request !== undefined);
		if (requests.length === 0) return;
		const dest = `/${parentPath(targets[0].to)}`;
		offerUndo(
			targets.length === 1
				? i18n.t('files.toast.copiedOne', { name: leafName(targets[0].to), dest })
				: i18n.t('files.toast.copiedMany', { count: targets.length, dest }),
			requests
		);
	}

	async function runMove(items: { name: string; from: string; to: string }[]) {
		bulkActionRunning = true;
		const errors: string[] = [];
		// Each successful move is a rename; its inverse renames back.
		const moved: { name: string; dest: string; request: UndoRequest }[] = [];
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			bulkActionStatus = i18n.t('files.progress.moving', { index: i + 1, total: items.length, name: item.name });
			try {
				const res = await fetch('/api/files/rename', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ from: item.from, to: item.to }),
				});
				if (!res.ok) {
					const data = await res.json().catch(() => ({}));
					errors.push(`${item.name}: ${translateRestError(data) || res.statusText}`);
				} else {
					const request = buildInverse('files.move', { from: item.from, to: item.to });
					if (request) {
						moved.push({ name: item.name, dest: parentPath(item.to), request });
					}
				}
			} catch (e) {
				errors.push(`${item.name}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		bulkActionRunning = false;
		bulkActionStatus = '';
		if (errors.length > 0) {
			alert(`${i18n.t('files.err.moveFinished', { count: errors.length })}\n\n${errors.join('\n')}`);
		}
		if (moved.length === 1) {
			offerUndo(
				i18n.t('files.toast.movedOne', {
					name: moved[0].name,
					dest: `/${moved[0].dest}`
				}),
				moved[0].request
			);
		} else if (moved.length > 1) {
			offerUndo(
				i18n.t('files.toast.movedMany', {
					count: moved.length,
					dest: `/${moved[moved.length - 1].dest}`
				}),
				moved.map((item) => item.request)
			);
		}
	}

	const DISMISSED_JOBS_KEY = 'nasty.files.dismissedCopyJobs';
	let fileJobs: Job[] = $state([]);
	// Jobs started or seen running here; they stay listed when they succeed.
	let watchedJobs: string[] = $state([]);
	// Destinations created by a copy this page started, keyed by job id. The
	// finished job offers to remove exactly these; an entry is consumed once.
	let copyUndoTargets: Record<string, { from: string; to: string }[]> = $state({});
	let dismissedJobs: string[] = $state(readDismissedJobs());
	let fileJobsTimer: ReturnType<typeof setTimeout> | undefined;

	// ── Display polling: allowed only while active and visible (C8) ──────
	// 1s is the progress cadence; there is no other timer on this surface (no
	// stats poller — the file manager has none). The engine side is unaffected:
	// `/api/files/{copy,archive,archive/extract}` start jobs the SERVER runs to
	// completion, so backgrounding or minimizing a window pauses the progress
	// display, never the copy. On minimize the view is unmounted and the timer
	// dies with it; on becoming inactive-but-mounted the timer is cleared here.
	const JOB_POLL_MS = 1000;
	/** True when a poll WOULD have been scheduled but the gate refused it. */
	let jobPollDeferred = false;
	/** Mirrors `document.visibilityState === 'hidden'` reactively (C8). */
	let documentHidden = $state(false);

	function isDocumentHidden(): boolean {
		return typeof document !== 'undefined' && document.visibilityState === 'hidden';
	}

	function onVisibilityChange() {
		documentHidden = isDocumentHidden();
	}

	/** Schedule the next jobs poll, or remember that one is owed (C8). */
	function scheduleJobPoll() {
		clearTimeout(fileJobsTimer);
		fileJobsTimer = undefined;
		if (!fileJobs.some((job) => job.state === 'running')) {
			jobPollDeferred = false;
			return;
		}
		if (!jobPollingAllowed(active, documentHidden)) {
			// The window is in the background (or the tab is): stop the display
			// polling and let the resume effect below pick it up.
			jobPollDeferred = true;
			return;
		}
		jobPollDeferred = false;
		fileJobsTimer = setTimeout(loadFileJobs, JOB_POLL_MS);
	}

	// The other half of the C8 gate: react to `active` / visibility CHANGING,
	// not just to the next scheduled poll.
	//   - becoming inactive or hidden pauses immediately, clearing a poll that
	//     was already queued (one more request must not slip out after the
	//     window lost the foreground);
	//   - becoming active again (or the tab being shown) fetches once straight
	//     away — waiting a full interval would show a stale percentage for a
	//     second — and `loadFileJobs` reschedules the 1s loop.
	$effect(() => {
		const running = fileJobs.some((job) => job.state === 'running');
		const allowed = jobPollingAllowed(active, documentHidden);
		if (!running) return;
		if (!allowed) {
			if (fileJobsTimer !== undefined) {
				clearTimeout(fileJobsTimer);
				fileJobsTimer = undefined;
				jobPollDeferred = true;
			}
			return;
		}
		if (!jobPollDeferred) return;
		jobPollDeferred = false;
		void loadFileJobs();
	});

	// Running copies, failed ones until dismissed (so a closed tab does not
	// lose them), and successes this page watched.
	const visibleJobs = $derived(
		fileJobs.filter((job) =>
			job.state === 'running' ||
			(!dismissedJobs.includes(job.id) && (job.state !== 'succeeded' || watchedJobs.includes(job.id)))
		)
	);

	function readDismissedJobs(): string[] {
		try {
			return JSON.parse(localStorage.getItem(DISMISSED_JOBS_KEY) ?? '[]');
		} catch {
			return [];
		}
	}

	function dismissJob(id: string) {
		// Finished jobs leave the engine within a day; keep only ids still listed.
		dismissedJobs = [...dismissedJobs.filter((d) => fileJobs.some((j) => j.id === d)), id];
		try {
			localStorage.setItem(DISMISSED_JOBS_KEY, JSON.stringify(dismissedJobs));
		} catch {
			// Private windows can refuse storage; the dismissal still holds here.
		}
	}

	async function loadFileJobs() {
		clearTimeout(fileJobsTimer);
		try {
			const res = await fetch('/api/files/jobs');
			if (res.ok) {
				const next: Job[] = await res.json();
				const wasRunning = fileJobs.filter((j) => j.state === 'running').map((j) => j.id);
				const finished = next.some((j) => j.state !== 'running' && wasRunning.includes(j.id));
				// A copy that ended successfully while we were watching is the one
				// case where we know both that it finished and what it created.
				const finishedCopies = next.filter((job) => {
					if (job.state !== 'succeeded' || !wasRunning.includes(job.id)) return false;
					if (copyUndoTargets[job.id] === undefined) return false;
					// A job that recorded even one item error leaves it unknown which
					// destinations exist — a refused item's destination was never
					// created and may well be a pre-existing file — so no undo is
					// offered rather than a destructive guess.
					const progress = job.progress;
					return !progress || (progress.error_count === 0 && progress.errors.length === 0);
				});
				watchedJobs = [...new Set([...watchedJobs, ...next.filter((j) => j.state === 'running').map((j) => j.id)])];
				fileJobs = next;
				if (finished) await refreshListing();
				for (const job of finishedCopies) offerCopyUndo(job.id);
			}
		} catch {
			// Keep the last list; the next poll retries.
		}
		if (fileJobs.some((j) => j.state === 'running')) {
			// The one reschedule site, so the C8 gate cannot be bypassed by a
			// second `setTimeout` added later.
			scheduleJobPoll();
		}
	}

	function jobTitle(job: Job): string {
		const name = job.target.replace(/^\/fs\/?/, '') || '/';
		// Archive jobs share the list (and the poller, and the finish→refresh),
		// so the title has to say which of the three actions produced the row.
		if (job.kind === 'files.archive') {
			if (job.state === 'running') return i18n.t('files.archiveJob.running', { name });
			if (job.state === 'succeeded') return i18n.t('files.archiveJob.succeeded', { name });
			return i18n.t('files.archiveJob.failed', { name });
		}
		if (job.kind === 'files.archive.extract') {
			if (job.state === 'running') return i18n.t('files.extractJob.running', { name });
			if (job.state === 'succeeded') return i18n.t('files.extractJob.succeeded', { name });
			return i18n.t('files.extractJob.failed', { name });
		}
		if (job.state === 'running') return i18n.t('files.copyJob.running', { dest: name });
		if (job.state === 'succeeded') return i18n.t('files.copyJob.succeeded', { dest: name });
		return i18n.t('files.copyJob.failed', { dest: name });
	}

	// ── Archive: compress / extract ─────────────────────────────────────
	// Both endpoints answer 202 with a job, so this page only starts the work;
	// the `/api/files/jobs` poller above reports progress and refreshes the
	// listing when the job ends — the same path copies take.
	let archiveTargets: FileEntry[] = $state([]);
	let archiveName = $state('');
	let archiveProblem = $state<NameProblem | null>(null);
	let archiveTried = $state(false);
	let archiveBusy = $state(false);
	let archiveError = $state('');

	let extractTarget: FileEntry | null = $state(null);
	let extractOverwrite = $state(false);
	let extractBusy = $state(false);
	let extractError = $state('');

	function openCompress(targets: FileEntry[]) {
		if (targets.length === 0) return;
		archiveTargets = targets;
		archiveName = defaultArchiveName(targets);
		archiveProblem = fileLeafProblem(archiveName);
		archiveTried = false;
		archiveError = '';
	}

	function closeCompress() {
		archiveTargets = [];
		archiveName = '';
		archiveTried = false;
		archiveError = '';
	}

	async function startCompress() {
		archiveTried = true;
		archiveProblem = fileLeafProblem(archiveName);
		if (archiveProblem || archiveTargets.length === 0) return;
		archiveBusy = true;
		archiveError = '';
		try {
			const res = await fetch('/api/files/archive', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					paths: archiveTargets.map((entry) => entryPath(entry)),
					destination: view.path,
					name: archiveName.trim(),
					format: 'zip'
				})
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				archiveError = i18n.t('files.archive.failed', { detail: restDetail(res, data) });
				return;
			}
			watchedJobs = [...watchedJobs, (data as Job).id];
			closeCompress();
			clearSelection();
			await loadFileJobs();
		} catch (e) {
			archiveError = i18n.t('files.archive.failed', {
				detail: e instanceof Error ? e.message : String(e)
			});
		} finally {
			archiveBusy = false;
		}
	}

	function openExtract(entry: FileEntry) {
		if (entry.is_dir || !isZipArchive(entry.name)) return;
		extractTarget = entry;
		extractOverwrite = false;
		extractError = '';
	}

	async function startExtract() {
		if (!extractTarget) return;
		const target = extractTarget;
		extractBusy = true;
		extractError = '';
		try {
			const res = await fetch('/api/files/archive/extract', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					path: entryPath(target),
					destination: view.path,
					overwrite: extractOverwrite
				})
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				extractError = i18n.t('files.extract.failed', {
					name: target.name,
					detail: restDetail(res, data)
				});
				return;
			}
			watchedJobs = [...watchedJobs, (data as Job).id];
			extractTarget = null;
			await loadFileJobs();
		} catch (e) {
			extractError = i18n.t('files.extract.failed', {
				name: target.name,
				detail: e instanceof Error ? e.message : String(e)
			});
		} finally {
			extractBusy = false;
		}
	}

	// ── Batch rename ────────────────────────────────────────────────────
	// One dialog, one dry-run preview, one confirmation. The engine is
	// all-or-nothing, so the confirm button is enabled only for a clean plan —
	// the button and the request say the same thing.
	const BATCH_RENAME_DEBOUNCE_MS = 250;
	let batchOpen = $state(false);
	let batchRows: { path: string; name: string; newName: string }[] = $state([]);
	let batchReport = $state<BatchRenameReport | null>(null);
	let batchPreviewing = $state(false);
	let batchApplying = $state(false);
	let batchError = $state('');
	let batchTimer: ReturnType<typeof setTimeout> | undefined;
	// Monotonic id: a slow preview for older typing is dropped instead of
	// replacing a newer one.
	let batchSeq = 0;

	function openBatchRename(targets: FileEntry[] = selectedEntries()) {
		if (targets.length === 0) return;
		batchRows = targets.map((entry) => ({
			path: entryPath(entry),
			name: entry.name,
			newName: entry.name
		}));
		batchReport = null;
		batchError = '';
		batchOpen = true;
		void runBatchPreview();
	}

	function closeBatchRename() {
		clearTimeout(batchTimer);
		batchSeq += 1;
		batchOpen = false;
		batchRows = [];
		batchReport = null;
		batchPreviewing = false;
		batchError = '';
	}

	/** Cancel / the X / Escape: a typed-but-unapplied plan asks before it is lost. */
	function requestCloseBatchRename() {
		if (batchRenameGuard.confirmClose()) closeBatchRename();
	}

	function scheduleBatchPreview() {
		clearTimeout(batchTimer);
		batchTimer = setTimeout(() => void runBatchPreview(), BATCH_RENAME_DEBOUNCE_MS);
	}

	/** The engine's report row for a form row, by submission order. */
	function batchRowReport(index: number): PlannedRenameRow | null {
		return batchRenameRows(batchReport)[index] ?? null;
	}

	function batchRowStatus(index: number): string {
		const row = batchRowReport(index);
		if (!row) return '';
		return i18n.t(`files.batchRename.status.${row.status}`);
	}

	/** A row's reason, translated when the engine's literal is known. */
	function batchRowReason(index: number): string {
		const row = batchRowReport(index);
		if (!row || !row.reason) return '';
		const key = batchRenameReasonKey(row.reason);
		return key ? i18n.t(key) : row.reason;
	}

	function batchLocalProblem(row: { newName: string }): string {
		const problem = fileLeafProblem(row.newName);
		return problem ? i18n.t(`files.batchRename.problem.${problem}`) : '';
	}

	/** The plan is only trustworthy while it matches what is on screen. */
	const batchConfirmable = $derived(
		!batchPreviewing &&
			!batchApplying &&
			batchRows.every((row) => fileLeafProblem(row.newName) === null) &&
			canApplyBatchRename(batchReport) &&
			batchRenamePlanCount(batchReport) > 0
	);

	async function postBatchRename(
		dryRun: boolean
	): Promise<{ ok: boolean; data: unknown; detail: string }> {
		const res = await fetch('/api/files/rename/batch', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				items: batchRows.map((row) => ({ path: row.path, newName: row.newName })),
				dry_run: dryRun
			})
		});
		const data = await res.json().catch(() => ({}));
		// One read site for both calls; `restDetail` is the shared translator.
		return { ok: res.ok, data, detail: restDetail(res, data) };
	}

	async function runBatchPreview() {
		const sequence = ++batchSeq;
		batchPreviewing = true;
		batchError = '';
		try {
			const { ok, data, detail } = await postBatchRename(true);
			if (sequence !== batchSeq) return;
			if (!ok) {
				batchReport = null;
				batchError = i18n.t('files.batchRename.failed', { detail });
				return;
			}
			batchReport = data as BatchRenameReport;
		} catch (e) {
			if (sequence !== batchSeq) return;
			batchReport = null;
			batchError = i18n.t('files.batchRename.failed', {
				detail: e instanceof Error ? e.message : String(e)
			});
		} finally {
			if (sequence === batchSeq) batchPreviewing = false;
		}
	}

	async function applyBatchRename() {
		if (!batchConfirmable) return;
		const expected = batchRenamePlanCount(batchReport);
		batchApplying = true;
		batchError = '';
		try {
			// Capture the inverses before the dialog state is cleared: each row
			// that actually changed names is undone by renaming it back.
			const inverses = batchRows
				.filter((row) => row.name !== row.newName)
				.map((row) => {
					const parent = parentPath(row.path);
					const to = parent ? `${parent}/${row.newName}` : row.newName;
					return buildInverse('files.rename', { from: row.path, to });
				})
				.filter((request): request is UndoRequest => request !== undefined);
			const { ok, data } = await postBatchRename(false);
			const report = data as BatchRenameReport;
			if (!ok || !report.applied) {
				// 409: the engine refused the batch and renamed nothing. Show its
				// plan so the operator can fix the rows; nothing changed.
				batchReport = report?.items ? report : batchReport;
				batchError = i18n.t('files.batchRename.blocked');
				return;
			}
			toastSuccess(i18n.t('files.batchRename.applied', { count: expected }));
			// The plan was applied, so there is nothing left to ask about.
			batchRenameGuard.discard();
			clearSelection();
			await refreshListing();
			// The engine is all-or-nothing, so every planned rename happened; the
			// inverse is one rename back per row, reported item by item if one of
			// them is refused.
			if (inverses.length > 0) {
				offerUndo(i18n.t('files.toast.batchRenamed', { count: inverses.length }), inverses);
			}
		} catch (e) {
			batchError = i18n.t('files.batchRename.failed', {
				detail: e instanceof Error ? e.message : String(e)
			});
		} finally {
			batchApplying = false;
		}
	}

	async function runBulkDelete() {
		bulkDeleteConfirm = false;
		const targets = selectedEntries();
		if (targets.length === 0) return;
		bulkActionRunning = true;
		const errors: string[] = [];
		// One bin id per successful delete: that is the whole undo, per item.
		const trashIds: string[] = [];
		for (let i = 0; i < targets.length; i++) {
			const entry = targets[i];
			bulkActionStatus = i18n.t('files.progress.deleting', { index: i + 1, total: targets.length, name: entry.name });
			const path = entryPath(entry);
			try {
				const res = await fetch(`/api/files?path=${encodeURIComponent(path)}`, { method: 'DELETE' });
				if (!res.ok) {
					const data = await res.json().catch(() => ({}));
					errors.push(`${entry.name}: ${translateRestError(data) || res.statusText}`);
				} else {
					const data = await res.json().catch(() => ({}));
					if (typeof data.id === 'string' && data.id) trashIds.push(data.id);
				}
			} catch (e) {
				errors.push(`${entry.name}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		bulkActionRunning = false;
		bulkActionStatus = '';
		if (errors.length > 0) {
			alert(`${i18n.t('files.err.deleteFinished', { count: errors.length })}\n\n${errors.join('\n')}`);
		}
		clearSelection();
		await refreshListing();
		const requests = trashIds
			.map((id) => buildInverse('files.bulkDelete', { id }))
			.filter((request): request is UndoRequest => request !== undefined);
		if (requests.length > 0) {
			offerUndo(
				i18n.t('files.toast.trashedMany', { count: requests.length }),
				requests,
				'files.restore'
			);
		}
	}

	// Edit (text files in the preview modal)
	let editing = $state(false);
	let editBuffer = $state('');
	let editSaving = $state(false);

	// Sort state — directories always group above files; within each
	// group we order by the user's chosen column and direction.
	// `view.sortKey` / `view.sortDir` are per instance (two windows may sort
	// differently); the arithmetic is the tested `toggleSort()` in
	// `$lib/files-view-state.ts`, so this is only the template's entry point.
	type SortKey = 'name' | 'size' | 'modified';
	function toggleSort(key: SortKey) {
		toggleSortViewState(view, key);
	}

	// The `?path=` deep link (used by the Subvolumes page's "Restore files…" to
	// drop the operator straight into a snapshot) and an optional `?file=`
	// naming one entry inside it, which universal search's CONTENT hits use: a
	// content hit means "this file, line N", so landing in the folder and
	// stopping would leave the operator to find it themselves.
	//
	// Both values now arrive through the host (`hostCtx.initial`, read once at
	// mount) instead of `window.location.search`. That global is the browser
	// tab's, so with two Files windows on screen both would read the same query
	// and the second window would yank the first one's directory. In route mode
	// the adapter fills `initial` from `page.url.searchParams`, so a bookmarked
	// link keeps exactly its old meaning.
	onMount(() => {
		// The visibility flag is read before the first poll so the C8 gate is
		// honest from the very first reschedule.
		documentHidden = isDocumentHidden();
		const deepLinkedFile = initialParams.file;
		const ready = browse(stripFsPrefix(initialParams.path ?? ''));
		loadFileJobs();
		if (deepLinkedFile) void openDeepLinkedEntry(deepLinkedFile, ready);
		getClient().call<{ role: string; scoped: boolean }>('auth.me')
			.then((session) => {
				canCreateGuestShares = !session.scoped && (session.role === 'admin' || session.role === 'operator');
				isAdmin = !session.scoped && session.role === 'admin';
				if (isAdmin) loadExternalDrives();
			})
			.catch(() => { canCreateGuestShares = false; });
		// Suppress the browser's "navigate to the dropped file" default outside
		// the listing while this view is mounted (see onDocumentDragOver).
		document.addEventListener('dragover', onDocumentDragOver);
		document.addEventListener('drop', onDocumentDrop);
		document.addEventListener('dragend', resetDragState);
		document.addEventListener('visibilitychange', onVisibilityChange);
		return () => {
			// C8: closing (or minimizing, which unmounts) a window must leave no
			// timer or listener behind. The engine-side jobs keep running; only
			// this surface's reporting stops.
			clearTimeout(fileJobsTimer);
			fileJobsTimer = undefined;
			document.removeEventListener('dragover', onDocumentDragOver);
			document.removeEventListener('drop', onDocumentDrop);
			document.removeEventListener('dragend', resetDragState);
			document.removeEventListener('visibilitychange', onVisibilityChange);
		};
	});

	// External drives (#1080) mount read-only and browse as `@external/<name>`.
	const EXTERNAL_PREFIX = '@external';
	const inExternal = $derived(view.path.split('/').filter(Boolean)[0] === EXTERNAL_PREFIX);
	let externalDrives: ExternalDrive[] = $state([]);
	let externalBusy = $state('');

	async function loadExternalDrives() {
		try {
			externalDrives = await getClient().call<ExternalDrive[]>('device.external.list');
		} catch {
			externalDrives = [];
		}
	}

	async function mountExternal(drive: ExternalDrive) {
		externalBusy = drive.name;
		const mounted = await withToast(
			() => getClient().call<ExternalDrive>('device.external.mount', { device: drive.device }),
			i18n.t('files.externalMounted', { name: drive.label || drive.name })
		);
		externalBusy = '';
		await loadExternalDrives();
		if (mounted) await browse(`${EXTERNAL_PREFIX}/${mounted.name}`);
	}

	async function ejectExternal(drive: ExternalDrive) {
		externalBusy = drive.name;
		await withToast(
			() => getClient().call('device.external.unmount', { device: drive.name }),
			i18n.t('files.externalEjected', { name: drive.label || drive.name })
		);
		externalBusy = '';
		await loadExternalDrives();
		if (inExternal) await browse('');
	}

	// True when the current path is inside a read-only snapshot, i.e. the
	// component after the filesystem (`<fs>/<subvol>@<snap>/…`) contains '@'.
	// In this mode the action bar offers Restore (copy back to the live
	// subvolume) and hides Move/Delete, which can't work on a RO snapshot.
	const inSnapshot = $derived.by(() => {
		const parts = view.path.split('/').filter(Boolean);
		return parts.length >= 2 && parts[1].includes('@');
	});

	let restoreConfirm = $state(false);
	async function runRestore() {
		restoreConfirm = false;
		const targets = selectedEntries();
		if (targets.length === 0) return;
		const items = targets.map((e) => entryPath(e));
		bulkActionRunning = true;
		bulkActionStatus = i18n.t('files.progress.restoring', { count: items.length });
		try {
			const res = await fetch('/api/files/restore', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ items }),
			});
			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				alert(i18n.t('files.err.restoreFailed', { detail: translateRestError(data) || res.statusText }));
			}
		} catch (e) {
			alert(i18n.t('files.err.restoreFailed', { detail: e instanceof Error ? e.message : String(e) }));
		}
		bulkActionRunning = false;
		bulkActionStatus = '';
		clearSelection();
		await refreshListing();
	}

	async function browse(path: string) {
		// A directory listing and a search result set are two views of this page;
		// navigating to a folder ends the search it was started from (and cancels
		// any search still in flight).
		clearSearch();
		loading = true;
		// OPTIMISTIC NAVIGATION. The operator's click already decided where this
		// window is, so the path (breadcrumb, title, and the toolbar's
		// write-scoped actions, which are derived from it) follows the intent
		// immediately instead of after the listing round trip. Waiting for the
		// response made every "enter a folder then act" gesture need a second look:
		// the toolbar still described the PREVIOUS directory — at the top level
		// that meant no New Folder / Upload for the whole request. The response
		// still owns the final value (the engine normalises it).
		view.path = path;
		// A drive plugged in since the last visit shows up at the top level.
		if (isAdmin && !path) loadExternalDrives();
		try {
			const res = await fetch(`/api/files/browse?path=${encodeURIComponent(path)}`);
			const data = await res.json();
			if (res.ok) {
				view.path = data.path || '';
				entries = data.entries || [];
			}
		} catch { /* ignore */ }
		loading = false;
	}

	function navigateTo(entry: ListEntry) {
		if (entry.is_dir) {
			// A search hit names its own folder; a listing row is under the
			// current directory. browse() ends the search either way.
			browse(entry.path !== undefined ? entry.path : view.path ? `${view.path}/${entry.name}` : entry.name);
		}
	}

	function goUp() {
		const parts = view.path.split('/').filter(Boolean);
		parts.pop();
		browse(parts.join('/'));
	}

	// ── Name search ──────────────────────────────────────────────────────
	function onSearchInput(event: Event) {
		const target = event.currentTarget as HTMLInputElement | null;
		view.searchQuery = target?.value ?? '';
		scheduleSearch();
	}

	function scheduleSearch() {
		clearTimeout(searchTimer);
		const query = view.searchQuery.trim();
		if (!query) {
			// Emptying the box returns to the directory listing immediately; no
			// request is sent for a blank query (the engine refuses those too).
			clearSearch();
			return;
		}
		searchBusy = true;
		searchTimer = setTimeout(() => void runSearch(query, view.path), SEARCH_DEBOUNCE_MS);
	}

	async function runSearch(query: string, path: string) {
		const sequence = ++searchSeq;
		searchBusy = true;
		try {
			const params = new URLSearchParams({ path, q: query });
			const res = await fetch(`/api/files/search?${params}`);
			const data = await res.json().catch(() => ({}));
			if (sequence !== searchSeq) return;
			if (!res.ok) {
				searchResults = [];
				searchTruncated = false;
				searchScanned = 0;
				searchError = i18n.t('files.search.failed', { detail: restDetail(res, data) });
				return;
			}
			searchResults = (data.entries ?? []) as ListEntry[];
			searchTruncated = data.truncated === true;
			searchScanned = typeof data.scanned === 'number' ? data.scanned : 0;
			searchError = '';
		} catch (e) {
			if (sequence !== searchSeq) return;
			searchResults = [];
			searchTruncated = false;
			searchScanned = 0;
			searchError = i18n.t('files.search.failed', {
				detail: e instanceof Error ? e.message : String(e)
			});
		} finally {
			if (sequence === searchSeq) searchBusy = false;
		}
	}

	function clearSearch() {
		clearTimeout(searchTimer);
		searchSeq += 1;
		view.searchQuery = '';
		searchResults = null;
		searchTruncated = false;
		searchScanned = 0;
		searchError = '';
		searchBusy = false;
	}

	/**
	 * Re-read whatever the page is currently showing: the search results while a
	 * search is active, the directory listing otherwise. Every mutation below
	 * calls this instead of `browse` so deleting a search hit refreshes the hits
	 * rather than silently dropping the search.
	 */
	async function refreshListing() {
		if (searchResults !== null) {
			await runSearch(view.searchQuery.trim(), view.path);
			return;
		}
		// Re-read the directory. (This branch used to call `refreshListing()`
		// again, which recursed until the stack ran out on every delete,
		// rename or upload.)
		await browse(view.path);
	}

	// ── Recycle bin ──────────────────────────────────────────────────────
	async function openTrash() {
		trashOpen = true;
		await loadTrash();
	}

	async function loadTrash() {
		trashLoading = true;
		trashError = '';
		try {
			const res = await fetch(`/api/files/trash?path=${encodeURIComponent(view.path)}`);
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				trashEntries = [];
				trashTruncated = false;
				trashSelected = new Set();
				trashError = i18n.t('files.err.trashLoad', { detail: restDetail(res, data) });
				return;
			}
			trashEntries = (data.entries ?? []) as TrashEntry[];
			trashTruncated = data.truncated === true;
			// A refresh can happen while the dialog is open (after every mutation):
			// drop selections whose rows are no longer listed.
			trashSelected = pruneTrashSelection(trashSelected, trashEntries);
		} catch (e) {
			trashEntries = [];
			trashTruncated = false;
			trashSelected = new Set();
			trashError = i18n.t('files.err.trashLoad', {
				detail: e instanceof Error ? e.message : String(e)
			});
		} finally {
			trashLoading = false;
		}
	}

	async function restoreTrashEntry(entry: TrashEntry) {
		trashBusy = true;
		try {
			const res = await fetch('/api/files/trash/restore', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: entry.id }),
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				toastError(
					i18n.t('files.err.trashRestore', { name: entry.name, detail: restDetail(res, data) })
				);
			} else {
				toastSuccess(i18n.t('files.toast.restored', { name: entry.name }));
				await refreshListing();
			}
		} catch (e) {
			toastError(
				i18n.t('files.err.trashRestore', {
					name: entry.name,
					detail: e instanceof Error ? e.message : String(e)
				})
			);
		} finally {
			trashBusy = false;
		}
		await loadTrash();
	}

	/** Toggle one trash row's tick in the multi-select set. */
	function toggleTrashEntry(id: string) {
		trashSelected = toggleTrashSelection(trashSelected, id);
	}

	/** Select every listed row, or clear the view.selection when all are selected. */
	function toggleAllTrash() {
		trashSelected = trashAllSelected ? new Set() : selectAllTrash(trashEntries);
	}

	/**
	 * Restore every ticked entry. The engine restores one id per request, so a
	 * selection is a short sequential loop: partial success is reported as such
	 * instead of being flattened into one vague failure.
	 */
	async function restoreSelectedTrash() {
		const targets = trashSelectedRows;
		if (targets.length === 0) return;
		trashBusy = true;
		let restored = 0;
		let detail = '';
		for (const entry of targets) {
			try {
				const res = await fetch('/api/files/trash/restore', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ id: entry.id }),
				});
				const data = await res.json().catch(() => ({}));
				if (res.ok) restored += 1;
				else if (!detail) detail = restDetail(res, data);
			} catch (e) {
				if (!detail) detail = e instanceof Error ? e.message : String(e);
			}
		}
		trashBusy = false;
		trashSelected = new Set();
		if (restored > 0) {
			toastSuccess(i18n.t('files.toast.restoredMany', { count: restored }));
			// Restoring changes the live folder, not just the bin.
			await refreshListing();
		}
		if (restored < targets.length) {
			toastError(
				i18n.t('files.err.trashRestoreMany', {
					count: targets.length - restored,
					detail
				})
			);
		}
		await loadTrash();
	}

	/** Open the named "delete forever" confirmation for the ticked rows. */
	function askPurgeSelected() {
		const confirmation = trashPurgeConfirmation(trashEntries, trashSelected);
		if (confirmation) purgeConfirmation = confirmation;
	}

	/** Open the named confirmation for one row, selected or not. */
	function askPurgeEntry(entry: TrashEntry) {
		const confirmation = trashPurgeConfirmation(trashEntries, new Set([entry.id]));
		if (confirmation) purgeConfirmation = confirmation;
	}

	/**
	 * Permanently delete the confirmed ids through the id-based endpoint.
	 * `POST /api/files/trash/purge` deletes exactly those entries, so the page
	 * never names the engine's `.atnas-trash` layout and cannot over-delete.
	 */
	async function runPurge() {
		const confirmation = purgeConfirmation;
		purgeConfirmation = null;
		if (!confirmation) return;
		trashBusy = true;
		try {
			const res = await fetch('/api/files/trash/purge', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ids: confirmation.ids }),
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				toastError(i18n.t('files.err.trashPurge', { detail: restDetail(res, data) }));
			} else if (confirmation.ids.length === 1) {
				toastSuccess(
					i18n.t('files.toast.trashPurgedOne', { name: confirmation.names[0] })
				);
			} else {
				toastSuccess(
					i18n.t('files.toast.trashPurgedMany', {
						count:
							typeof data.removed === 'number'
								? data.removed
								: confirmation.ids.length
					})
				);
			}
		} catch (e) {
			toastError(
				i18n.t('files.err.trashPurge', {
					detail: e instanceof Error ? e.message : String(e)
				})
			);
		} finally {
			trashBusy = false;
		}
		trashSelected = new Set();
		// A permanent delete changes the bin only, never the live listing.
		await loadTrash();
	}

	/** Close the dialog, dropping the view.selection and any pending confirmation. */
	function closeTrash() {
		trashOpen = false;
		trashSelected = new Set();
		purgeConfirmation = null;
	}

	async function emptyTrash() {
		emptyTrashConfirm = false;
		trashBusy = true;
		try {
			const res = await fetch('/api/files/trash/empty', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ path: view.path }),
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				toastError(
					i18n.t('files.err.trashEmpty', { detail: restDetail(res, data) })
				);
			} else {
				toastSuccess(
					i18n.t('files.toast.trashEmptied', {
						count: typeof data.removed === 'number' ? data.removed : 0
					})
				);
			}
		} catch (e) {
			toastError(
				i18n.t('files.err.trashEmpty', { detail: e instanceof Error ? e.message : String(e) })
			);
		} finally {
			trashBusy = false;
		}
		await loadTrash();
	}

	// ── Undo offers ──────────────────────────────────────────────────────
	// Every reversible action on this page ends in one of these, and nothing
	// else on the page shows an "Undo" button. The reversibility decision is
	// not made here: `buildInverse` refuses any action the inventory in
	// lib/undo.ts has not classified as reversible, so a future edit cannot
	// attach undo to a permanent delete by accident.
	//
	// The window is bounded (`undoDeadline`) and the inverse is re-checked
	// against the engine's own guards, which is what makes a stale undo fail
	// with a message instead of doing something wrong.

	const dispatchUndo = undoDispatcher((method, params) => getClient().call(method, params));

	/** Re-read what is on screen after an inverse ran, so the undo is visible. */
	async function afterUndo() {
		await refreshListing();
		if (trashOpen) await loadTrash();
	}

	/**
	 * Offer "Undo" for a completed action.
	 *
	 * The toast is the only way to reach the offer, so its lifetime is the undo
	 * window (`UNDO_TOAST_MS` is asserted equal to `UNDO_WINDOW_MS`). Pressing
	 * it after the window closes is refused with a message rather than replayed.
	 */
	function offerUndoRun(message: string, run: () => Promise<UndoOutcome>, labelKey = 'undo.action') {
		const generation = getSessionGeneration();
		undoable(
			message,
			boundedUndo(undoDeadline(), async () => {
				const outcome = await run();
				// A partial batch undo changed some of the listing too, so the
				// refresh happens on both outcomes.
				if (generation === getSessionGeneration()) await afterUndo();
				return outcome;
			}),
			i18n.t(labelKey)
		);
	}

	/** Offer "Undo" for one or more real inverse requests. */
	function offerUndo(
		message: string,
		request: UndoRequest | UndoRequest[],
		labelKey = 'undo.action'
	) {
		const requests = Array.isArray(request) ? request : [request];
		if (requests.length === 0) return;
		offerUndoRun(message, () => runUndo(requests, dispatchUndo), labelKey);
	}

	/**
	 * Undo a mode change.
	 *
	 * Replaying the previous octal is only a true inverse while the mode on disk
	 * is still the one this page set. If somebody changed it again — or the file
	 * can no longer be read — the revert would silently undo *their* change, so
	 * it refuses and says which case it hit.
	 */
	async function offerModeUndo(
		path: string,
		previousOctal: string,
		appliedOctal: string,
		recursive: boolean
	) {
		const inverse = buildInverse('files.permissions', {
			path,
			mode: previousOctal,
			recursive: String(recursive)
		});
		if (!inverse) return;
		offerUndoRun(
			i18n.t('files.toast.modeChanged', { name: leafName(path), mode: appliedOctal }),
			async () => {
				let current = '';
				try {
					const res = await fetch(`/api/files/stat?path=${encodeURIComponent(path)}`);
					const data = await res.json().catch(() => ({}));
					if (res.ok && typeof data.mode === 'string') current = data.mode;
				} catch {
					// `current` stays empty, which reads as "unreadable" below.
				}
				const check = modeUndoCheck(current, appliedOctal);
				if (check === 'changed') {
					return { ok: false, message: i18n.t('undo.modeChanged') };
				}
				if (check === 'unreadable') {
					return { ok: false, message: i18n.t('undo.modeUnreadable') };
				}
				return runUndo(inverse, dispatchUndo);
			}
		);
	}

	/** Last path component, for messages that name the file rather than its path. */
	function leafName(path: string): string {
		const cut = path.lastIndexOf('/');
		return cut < 0 ? path : path.slice(cut + 1);
	}

	/** Parent directory of an `/fs`-relative path ('' for a top-level name). */
	function parentPath(path: string): string {
		const cut = path.lastIndexOf('/');
		return cut < 0 ? '' : path.slice(0, cut);
	}

	function formatDate(epoch: number): string {
		if (!epoch) return '—';
		return formatDateTime(epoch * 1000);
	}

	// Total a folder's apparent size on demand (server walks it with `du`).
	async function calcFolderSize(entry: ListEntry) {
		const path = entryPath(entry);
		folderSizes = { ...folderSizes, [entry.name]: 'loading' };
		try {
			const res = await fetch(`/api/files/size?path=${encodeURIComponent(path)}`);
			const data = await res.json();
			if (res.ok && typeof data.size === 'number') {
				folderSizes = { ...folderSizes, [entry.name]: data.size };
			} else {
				folderSizes = { ...folderSizes, [entry.name]: 'error' };
				toastError(translateRestError(data) || i18n.t('files.err.folderSize'));
			}
		} catch {
			folderSizes = { ...folderSizes, [entry.name]: 'error' };
			toastError(i18n.t('files.err.folderSize'));
		}
	}

	const breadcrumbs = $derived.by(() => {
		const parts = view.path.split('/').filter(Boolean);
		return parts.map((part, i) => ({
			label: i === 0 && part === EXTERNAL_PREFIX ? i18n.t('files.externalDrives') : part,
			path: parts.slice(0, i + 1).join('/'),
		}));
	});

	// True for top-level dirs (filesystems) — don't allow deleting them here
	const isRoot = $derived(view.path.split('/').filter(Boolean).length === 0);

	// A dropped file may only be accepted where the Upload button is offered:
	// not at the filesystem root (nothing to write into) and not on a read-only
	// external drive.
	const canDropFiles = $derived(!isRoot && !inExternal);
	// Rows are draggable only where Move is offered (the same guards the Move
	// button uses: snapshots and external drives are read-only). Search hits
	// come from several folders at once, so dragging them is not offered.
	const canMoveEntries = $derived(!isRoot && !inExternal && !inSnapshot && !searching);

	// Toolbar contents and breadcrumb depth for the current viewport. Both
	// rules live in $lib/files-view so they are unit tested without a DOM; the
	// template only renders what they decide. Below `lg` the toolbar keeps
	// navigation (breadcrumbs, Up) because the bottom action bar now carries
	// the duplicate create/upload actions — the duplicated set is what was
	// clipped at 375px (UI-BENCHMARK).
	const toolbar = $derived(
		filesToolbarVisibility({ compact, isRoot, inExternal, hasParent: view.path !== '' })
	);
	const breadcrumbNav = $derived(breadcrumbPlan(breadcrumbs, compact));

	// Mobile bottom action bar (UI-BENCHMARK #2, the remaining half). Below `lg`
	// the primary actions sit at the top of a long listing, which a phone thumb
	// cannot reach; the bar mirrors them at the bottom edge. The rules live in
	// $lib/files-mobile-actions so they are unit tested without a DOM, and this
	// only feeds it the page's real state.
	const mobileBar = $derived(
		filesBarState({
			isRoot,
			inExternal,
			inSnapshot,
			entryCount: visibleEntries.length,
			selectedCount: view.selection.selected.size,
			uploading,
			bulkRunning: bulkActionRunning
		})
	);

	// ── Context menu ─────────────────────────────────────────────────────
	// A row's actions were only reachable by selecting the row and then going
	// back up to the toolbar (or by hunting the six hover icons), which is the
	// mouse-miles interaction UI-BENCHMARK records against DSM/Finder. The menu
	// is a *second* surface onto the same functions, never a different
	// implementation of them.
	//
	// Which entries exist for a target, and which are refused with a reason, is
	// decided by `contextMenuItems` in lib/files-context-menu.ts (unit tested
	// without a DOM). This page only decides *where* the menu opens and runs the
	// chosen id.
	let menu = $state<{ x: number; y: number; rows: ListEntry[] } | null>(null);
	/** Where focus returns when the menu closes: the control that opened it. */
	let menuAnchor: HTMLElement | null = null;

	const menuTarget = $derived.by<MenuTarget>(() => {
		const rows = menu?.rows ?? [];
		const one = rows.length === 1 ? rows[0] : null;
		return {
			count: rows.length,
			single: one ? { isDir: one.is_dir, isZip: isZipArchive(one.name) } : null
		};
	});

	const menuItems = $derived(
		contextMenuItems({
			target: menuTarget,
			atRoot: isRoot,
			external: inExternal,
			snapshot: inSnapshot,
			canShare: canCreateGuestShares
		})
	);

	const menuLabel = $derived.by(() => {
		const rows = menu?.rows ?? [];
		return rows.length === 1
			? i18n.t('files.menu.labelOne', { name: rows[0].name })
			: i18n.t('files.menu.labelMany', { count: rows.length });
	});

	// ── Properties drawer (A9) ───────────────────────────────────────────
	// A panel beside the listing, not the centred permissions editor: it answers
	// "what is this?" with the listing's own facts plus the POSIX view from
	// `/api/files/stat` (mode, owner/group, nlink, symlink flag). The fetch lives
	// here because the view is the one place that talks to the engine; the drawer
	// stays presentational (`FilePropertiesDrawer` + `file-properties.ts`).
	let propTarget = $state<ListEntry | null>(null);
	let propStat = $state<PermissionStat | null>(null);
	let propLoading = $state(false);
	let propError = $state('');
	/** Monotonic id: a slow stat answer for an older entry is dropped. */
	let propSeq = 0;

	async function openProperties(entry: ListEntry) {
		const sequence = ++propSeq;
		propTarget = entry;
		propStat = null;
		propError = '';
		propLoading = true;
		try {
			const res = await fetch(`/api/files/stat?path=${encodeURIComponent(entryPath(entry))}`);
			const data = await res.json().catch(() => ({}));
			if (sequence !== propSeq) return;
			if (!res.ok) {
				// Owner-scoped sessions and storage roots cannot read the POSIX view;
				// the drawer says which rows are therefore missing.
				propError = data.code ? refusalText(data.code) : i18n.t('files.perm.loadFailed');
				return;
			}
			propStat = data as PermissionStat;
		} catch {
			if (sequence === propSeq) propError = i18n.t('files.perm.loadFailed');
		} finally {
			if (sequence === propSeq) propLoading = false;
		}
	}

	function closeProperties() {
		propSeq += 1;
		propTarget = null;
		propStat = null;
		propError = '';
		propLoading = false;
	}

	/** The drawer's subject, narrowed to the fields the panel renders. */
	const propertyEntry = $derived.by<PropertiesEntry | null>(() => {
		const entry = propTarget;
		if (!entry) return null;
		return {
			name: entry.name,
			path: entryPath(entry),
			isDir: entry.is_dir,
			size: entry.size,
			modified: entry.modified
		};
	});

	/** This entry's on-demand folder size (the page's existing `folderSizes`). */
	const propertyFolderSize = $derived<FolderSizeState | undefined>(
		propTarget ? folderSizes[propTarget.name] : undefined
	);

	/**
	 * Open the menu for one row at a point on screen.
	 *
	 * The selection rule is the standard one and is applied here, once: pressing
	 * on a row *inside* the selection keeps the selection and the menu acts on
	 * all of it; pressing a row *outside* the selection selects just that row
	 * first. The rows are captured now, so a listing refresh cannot quietly
	 * retarget a menu that is already open.
	 */
	function openMenuFor(entry: ListEntry, x: number, y: number) {
		const selected = view.selection.selected;
		const chosen = resolveContextSelection(entry.name, selected);
		if (chosen.replaceSelection) {
			const index = visibleEntries.findIndex((item) => item.name === entry.name);
			view.selection = { selected: new Set(chosen.names), anchor: index };
		}
		const rows = visibleEntries.filter((item) => chosen.names.includes(item.name));
		const focusedElement = typeof document === 'undefined' ? null : document.activeElement;
		// A `contextmenu` from the pointer may leave focus on <body>; restoring
		// that is a no-op, while restoring the row's control is what a keyboard
		// user needs.
		menuAnchor =
			focusedElement instanceof HTMLElement && focusedElement !== document.body ? focusedElement : null;
		menu = { x, y, rows };
	}

	function closeMenu() {
		// Focus first: the panel is about to unmount, and the control that opened
		// it is the only sensible place for focus to land.
		menuAnchor?.focus({ preventScroll: true });
		menuAnchor = null;
		menu = null;
	}

	/** Right-click on a row (list). */
	function onRowContextMenu(event: MouseEvent, entry: ListEntry) {
		// A touch long-press also fires `contextmenu`, and Chromium reports it as
		// a PointerEvent whose `pointerType` is 'touch'; TypeScript types the
		// handler argument as MouseEvent, which has no such field. The read is
		// therefore explicit, and undefined (other browsers, a real mouse) is
		// treated as a mouse.
		const pointerType = (event as PointerEvent).pointerType;
		// The mobile bottom action bar owns touch on this page, and a long-press
		// that fights text selection and drag-to-move is worse than none — so
		// touch keeps the browser's own behaviour (see files-context-menu.ts).
		if (!shouldOpenContextMenu({ pointerType })) return;
		event.preventDefault();
		openMenuFor(entry, event.clientX, event.clientY);
	}

	/** Right-click on a tile (grid): the same rows, a different renderer. */
	function onGridContextMenu(event: MouseEvent, entry: FileEntry) {
		const row = visibleEntries.find((item) => item.name === entry.name && item.is_dir === entry.is_dir);
		if (row) onRowContextMenu(event, row);
	}

	/**
	 * The keyboard equivalents of a right-click: the dedicated ContextMenu key
	 * and Shift+F10 (WAI-ARIA APG). The menu opens next to the focused row
	 * instead of at the pointer, because there is no pointer.
	 */
	function onRowMenuKey(event: KeyboardEvent, entry: ListEntry) {
		if (!isContextMenuKey(event.key, event.shiftKey)) return;
		const host = event.currentTarget;
		if (!(host instanceof HTMLElement)) return;
		const box = host.getBoundingClientRect();
		event.preventDefault();
		openMenuFor(entry, box.left + 24, box.top + Math.min(28, box.height / 2));
	}

	function onGridMenuKey(event: KeyboardEvent, entry: FileEntry) {
		const row = visibleEntries.find((item) => item.name === entry.name);
		if (row) onRowMenuKey(event, row);
	}

	/**
	 * Run one entry. Every case calls the function the toolbar or the row icon
	 * already calls, so the menu cannot drift from the rest of the page.
	 */
	function runMenuAction(id: FileMenuActionId) {
		const rows = menu?.rows ?? [];
		closeMenu();
		if (rows.length === 0) return;
		const one = rows[0];
		switch (id) {
			case 'open':
				if (one.is_dir) navigateTo(one);
				else openPreview(one);
				break;
			case 'download':
				downloadEntry(one);
				break;
			case 'properties':
				void openProperties(one);
				break;
			case 'rename':
				startRename(one);
				break;
			case 'batchRename':
				openBatchRename(rows);
				break;
			case 'copy':
				openPicker(rows, 'copy');
				break;
			case 'move':
				openPicker(rows, 'move');
				break;
			case 'compress':
				openCompress(rows);
				break;
			case 'extract':
				openExtract(one);
				break;
			case 'share':
				openShare(one);
				break;
			case 'permissions':
				void openPermissions(one);
				break;
			case 'delete':
				// One row keeps the single-entry confirmation that names it; more
				// than one uses the batch confirmation.
				if (rows.length === 1) deleteTarget = one;
				else bulkDeleteConfirm = true;
				break;
		}
	}

	// Every case calls the same function the desktop control calls, so the two
	// paths cannot diverge in behaviour (only in reachability).
	function runMobileBarAction(id: FilesBarActionId) {
		switch (id) {
			case 'selectAll':
				toggleSelectAll();
				break;
			case 'upload':
				triggerUpload();
				break;
			case 'newFolder':
				openNewFolder();
				break;
			case 'copy':
				openPicker(selectedEntries(), 'copy');
				break;
			case 'move':
				openPicker(selectedEntries(), 'move');
				break;
			case 'delete':
				bulkDeleteConfirm = true;
				break;
			case 'restore':
				restoreConfirm = true;
				break;
			case 'clearSelection':
				clearSelection();
				break;
		}
	}

	function triggerUpload() {
		const input = document.createElement('input');
		input.type = 'file';
		input.multiple = true;
		input.onchange = async () => {
			if (!input.files?.length) return;
			const uploadPath = view.path;
			for (const file of input.files) {
				await uploadFile(file, uploadPath);
			}
		};
		input.click();
	}

	function sendUpload(
		file: globalThis.File,
		path: string,
		overwrite: boolean,
		onProgress?: (percent: number) => void,
	): Promise<void> {
		// The button path reports into the single progress bar; the drag queue
		// reports into its own per-file row instead.
		const report = onProgress ?? ((percent: number) => { uploadProgress = percent; });
		report(0);
		const form = new FormData();
		form.append('file', file);
		const query = new URLSearchParams({ path });
		if (overwrite) query.set('overwrite', 'true');

		return new Promise<void>((resolve, reject) => {
			const xhr = new XMLHttpRequest();
			xhr.open('POST', `/api/files/upload?${query}`);
			// Cookie auth — XHR sends same-origin cookies automatically.
			xhr.upload.onprogress = (e) => {
				if (e.lengthComputable) report(Math.round((e.loaded / e.total) * 100));
			};
			xhr.onload = () => {
				if (xhr.status >= 200 && xhr.status < 300) {
					resolve();
					return;
				}
				let message = i18n.t('files.err.uploadFailed');
				let overwriteAllowed = false;
				try {
					const body = JSON.parse(xhr.responseText);
					message = translateRestError(body) ?? message;
					overwriteAllowed = body?.overwrite_allowed === true;
				} catch {
					if (xhr.statusText) message = xhr.statusText;
				}
				reject(new FileUploadError(message, xhr.status, overwriteAllowed));
			};
			xhr.onerror = () => reject(new FileUploadError(i18n.t('files.err.network'), 0));
			xhr.send(form);
		});
	}

	/**
	 * Upload one file, asking before overwriting. Resolves `false` when the
	 * operator kept the existing file; throws on every other failure so the drag
	 * queue can attribute the error to that file (the button path alerts, as
	 * before). This is the single upload helper both paths share.
	 */
	async function putFile(
		file: globalThis.File,
		uploadPath: string,
		onProgress?: (percent: number) => void,
	): Promise<boolean> {
		try {
			await sendUpload(file, uploadPath, false, onProgress);
			return true;
		} catch (e) {
			if (!(e instanceof FileUploadError) || e.status !== 409 || !e.overwriteAllowed) throw e;
			const approved = await confirm(
				i18n.t('files.confirm.overwriteTitle', { name: file.name }),
				i18n.t('files.confirm.overwriteBody'),
				{ confirmLabel: i18n.t('files.confirm.overwriteAction'), cancelLabel: i18n.t('files.confirm.keepExisting') },
			);
			if (!approved) return false;
			await sendUpload(file, uploadPath, true, onProgress);
			return true;
		}
	}

	async function uploadFile(file: globalThis.File, uploadPath: string) {
		uploading = true;
		uploadName = file.name;

		try {
			await putFile(file, uploadPath, (percent) => { uploadProgress = percent; });
		} catch (e: unknown) {
			alert(e instanceof Error ? e.message : i18n.t('files.err.uploadFailed'));
		} finally {
			uploading = false;
			uploadProgress = 0;
			uploadName = '';
			await refreshListing();
		}
	}

	// ── Drag and drop (#16) ──────────────────────────────────────────────
	function resetDragState() {
		dropZoneVisible = false;
		draggedEntryNames = null;
		folderDropTarget = null;
	}

	function onListDragOver(e: DragEvent) {
		const verdict = dropZoneDragOver(e.dataTransfer?.types, canDropFiles);
		// Nothing recognised (text, link, image): leave the browser's own
		// behaviour alone — no preventDefault, no drop zone.
		if (!verdict.handled) return;
		e.preventDefault();
		if (verdict.intent === 'upload') {
			if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
			dropZoneVisible = verdict.showZone;
		} else if (e.dataTransfer) {
			e.dataTransfer.dropEffect = 'move';
		}
	}

	function onListDragLeave(e: DragEvent) {
		const entered = e.relatedTarget as Node | null;
		// relatedTarget is the element being entered. Staying inside the listing
		// (moving over a row or cell) must not flicker the zone off.
		if (!entered || !(e.currentTarget as Element).contains(entered)) dropZoneVisible = false;
	}

	async function onListDrop(e: DragEvent) {
		const intent = dragIntent(e.dataTransfer?.types);
		if (intent === 'ignore') return;
		e.preventDefault();
		// Keep the document-level fallback from also running: this drop is ours.
		e.stopPropagation();
		const droppedOn = folderDropTarget;
		const names = draggedEntryNames ?? entryNamesFromDrag(e.dataTransfer);
		resetDragState();
		if (intent === 'move') {
			if (droppedOn) await moveDraggedInto(droppedOn, names);
			return;
		}
		if (!canDropFiles) return;
		// Snapshot synchronously: DataTransfer.files is only guaranteed to be
		// readable during the drop event, and the queue is async from here on.
		const files = filesFromDataTransfer<globalThis.File>(e.dataTransfer);
		if (files.length > 0) await enqueueUploads(files);
	}

	function onRowDragStart(e: DragEvent, entry: FileEntry) {
		if (!canMoveEntries) return;
		// A download link in the row is natively draggable and its dragstart
		// bubbles here. Dragging a link out of the page must stay a link drag,
		// not turn into a file move.
		const origin = e.target;
		if (origin instanceof Element && origin.closest('a')) return;
		// Likewise, a drag that begins with text selected is a text drag, not a
		// file move — leave it alone (it will simply be ignored by the drop
		// zone, which only accepts file/entry drags).
		const text = typeof window !== 'undefined' ? window.getSelection() : null;
		if (text && !text.isCollapsed && text.toString().trim()) return;
		// Dragging one of several selected rows moves the whole selection.
		const names = view.selection.selected.has(entry.name)
			? selectedEntries().map((item) => item.name)
			: [entry.name];
		draggedEntryNames = names;
		dropZoneVisible = false;
		if (e.dataTransfer) {
			e.dataTransfer.effectAllowed = 'move';
			e.dataTransfer.setData(ENTRY_DRAG_TYPE, JSON.stringify(names));
		}
	}

	function onRowDragOver(e: DragEvent, entry: FileEntry) {
		if (dragIntent(e.dataTransfer?.types) !== 'move' || !entry.is_dir) return;
		e.preventDefault();
		// The folder row owns this drop; the listing handler must not turn it
		// into an upload.
		e.stopPropagation();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		folderDropTarget = entry.name;
	}

	function onRowDragLeave(e: DragEvent, entry: FileEntry) {
		const entered = e.relatedTarget as Node | null;
		if (entered && (e.currentTarget as Element).contains(entered)) return;
		if (folderDropTarget === entry.name) folderDropTarget = null;
	}

	async function onRowDrop(e: DragEvent, entry: FileEntry) {
		if (dragIntent(e.dataTransfer?.types) !== 'move' || !entry.is_dir) return;
		e.preventDefault();
		e.stopPropagation();
		const names = draggedEntryNames ?? entryNamesFromDrag(e.dataTransfer);
		resetDragState();
		await moveDraggedInto(entry.name, names);
	}

	/**
	 * Drag-to-move reuses the existing move path (`/api/files/rename` via
	 * runMove) — no second transport is introduced. Dropping a folder on itself
	 * is filtered out; a folder dropped on its own descendant is left to the
	 * server to reject, exactly like the Move-to… picker.
	 */
	async function moveDraggedInto(folder: string, names: string[]) {
		const items = names
			.filter((name) => name !== folder)
			.map((name) => ({
				name,
				from: view.path ? `${view.path}/${name}` : name,
				to: view.path ? `${view.path}/${folder}/${name}` : `${folder}/${name}`,
			}));
		if (items.length === 0) return;
		await runMove(items);
		clearSelection();
		await refreshListing();
	}

	async function enqueueUploads(files: globalThis.File[]) {
		if (uploading || dndBusy) {
			toastError(i18n.t('files.drop.busy'));
			return;
		}
		const targetPath = view.path;
		const base = nextQueueId;
		nextQueueId += files.length;
		dndQueue = files.map((file, index) => ({
			id: base + index,
			name: file.name,
			state: 'queued' as const,
			percent: 0,
		}));
		dndBusy = true;
		try {
			await runSequentialUploads(
				files,
				(file, index) =>
					putFile(file, targetPath, (percent) => {
						dndQueue = dndQueue.map((item, i) => (i === index ? { ...item, percent } : item));
					}),
				(index, state, error) => {
					dndQueue = dndQueue.map((item, i) => (i === index ? { ...item, state, error } : item));
				},
			);
		} finally {
			dndBusy = false;
			await refreshListing();
		}
	}

	function dismissUploadQueue() {
		if (dndBusy) return;
		dndQueue = [];
	}

	function uploadStateLabel(state: UploadState): string {
		switch (state) {
			case 'queued': return i18n.t('files.drop.stateQueued');
			case 'uploading': return i18n.t('files.drop.stateUploading');
			case 'done': return i18n.t('files.drop.stateDone');
			case 'failed': return i18n.t('files.drop.stateFailed');
			case 'skipped': return i18n.t('files.drop.stateSkipped');
		}
	}

	// A file dropped outside the listing must not navigate the browser to it
	// (the default), which would discard the page. Only file drags are
	// suppressed, only while this page is mounted, and the drop itself is still
	// acted on solely by the listing zone — text and link drags keep the
	// browser's native behaviour.
	function onDocumentDragOver(e: DragEvent) {
		if (isFileDrag(e.dataTransfer?.types)) e.preventDefault();
	}

	function onDocumentDrop(e: DragEvent) {
		if (!isFileDrag(e.dataTransfer?.types)) return;
		e.preventDefault();
		resetDragState();
	}

	/**
	 * Open THIS instance's New Folder dialog. The toolbar button and the mobile
	 * action bar call the same function, so the two entry points cannot diverge —
	 * and because the state is per instance, two Files windows can have two
	 * dialogs open at once.
	 */
	function openNewFolder() {
		newDirName = '';
		mkdirTried = false;
		newFolderOpen = true;
	}

	/** Close it for real (the guard has allowed it, or nothing was typed). */
	function closeNewFolder() {
		newFolderOpen = false;
		newDirName = '';
		mkdirTried = false;
	}

	/**
	 * Every USER-initiated close path (the X, Cancel, Escape, an outside press)
	 * asks the guard first. A name being typed is unsaved work (A14).
	 */
	function requestCloseNewFolder() {
		if (newFolderGuard.confirmClose()) closeNewFolder();
	}

	async function createDir() {
		if (!newDirName.trim()) { mkdirTried = true; return; }
		mkdirTried = false;
		const path = view.path ? `${view.path}/${newDirName.trim()}` : newDirName.trim();
		const res = await fetch(`/api/files/mkdir?path=${encodeURIComponent(path)}`, {
			method: 'POST',
		});
		if (!res.ok) {
			const data = await res.json();
			alert(translateRestError(data) || i18n.t('files.err.createDir'));
			return;
		}
		// The name is an entry now, so there is nothing left to lose: close without
		// asking (the guard already allowed this programmatic path).
		newFolderGuard.discard();
		await refreshListing();
	}

	async function confirmDelete() {
		if (!deleteTarget) return;
		const target = deleteTarget;
		const path = entryPath(target);
		deleteTarget = null;
		const res = await fetch(`/api/files?path=${encodeURIComponent(path)}`, {
			method: 'DELETE',
		});
		const data = await res.json().catch(() => ({}));
		if (!res.ok) {
			alert(translateRestError(data) || i18n.t('files.err.delete'));
		}
		await refreshListing();
		// The engine answers a delete into the recycle bin with the bin entry's
		// id. That id *is* the undo, so the offer is conditional on it: a delete
		// that reported no id has nothing to restore, and a toast with a dead
		// button would be worse than none.
		if (typeof data.id === 'string' && data.id) {
			const inverse = buildInverse('files.delete', { id: data.id });
			if (inverse) {
				offerUndo(i18n.t('files.toast.trashed', { name: target.name }), inverse, 'files.restore');
			}
		}
	}

	function startRename(entry: FileEntry) {
		renameTarget = entry;
		renameValue = entry.name;
		renameTried = false;
		renameOpen = true;
	}

	function closeRename() {
		renameOpen = false;
		renameTarget = null;
		renameValue = '';
		renameTried = false;
	}

	/** Escape / Cancel / the X: an edited name asks before it is thrown away. */
	function requestCloseRename() {
		if (renameGuard.confirmClose()) closeRename();
	}

	async function confirmRename() {
		if (!renameTarget) return;
		const target = renameTarget;
		const newName = renameValue.trim();
		if (!newName || newName === target.name) {
			renameTried = true;
			return;
		}
		renameTried = false;
		if (newName.includes('/')) {
			alert(i18n.t('files.err.slashName'));
			return;
		}
		const from = entryPath(target);
		// The rename happens where the row actually lives: for a search hit that
		// is its own folder, not the directory being searched.
		const parent = parentPath(from);
		const to = parent ? `${parent}/${newName}` : newName;
		const res = await fetch('/api/files/rename', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ from, to }),
		});
		if (!res.ok) {
			const data = await res.json().catch(() => ({}));
			alert(translateRestError(data) || i18n.t('files.err.rename'));
			return;
		}
		// The rename happened; the typed name is no longer unsaved work.
		closeRename();
		await refreshListing();
		// The inverse renames the new name back to the old one. The engine
		// refuses a destination that already exists, so this cannot clobber a
		// file created in the meantime — it fails and the toast says why.
		const inverse = buildInverse('files.rename', { from, to });
		if (inverse) {
			offerUndo(i18n.t('files.toast.renamed', { from: target.name, to: newName }), inverse);
		}
	}

	// ── Permissions dialog ───────────────────────────────────────────────
	// The engine decides what the session may do; this page renders the
	// answer from /api/files/stat and posts the structured mode the chmod
	// endpoint accepts. Every rule below (setuid on a file, sticky clearing,
	// 0777 on a managed directory, protected paths) lives on the engine, so a
	// refusal always arrives with a stable code this page translates.

	interface PermissionStat {
		path: string;
		mode: string;
		symbolic: string;
		uid: number;
		gid: number;
		owner: string | null;
		group: string | null;
		nlink: number;
		size: number;
		mtime: number;
		is_dir: boolean;
		is_symlink: boolean;
		can_chmod: boolean;
		can_chown: boolean;
		chmod_denied: string | null;
		chown_denied: string | null;
		can_chmod_recursive: boolean;
		can_chown_recursive: boolean;
	}

	let permTarget: ListEntry | null = $state(null);
	let permStat: PermissionStat | null = $state(null);
	let permLoading = $state(false);
	let permLoadError = $state('');
	let permMode: ModeState | null = $state(null);
	let permOriginal: ModeState | null = $state(null);
	let permUid = $state('');
	let permGid = $state('');
	let permRecursive = $state(false);
	let permCount: number | null = $state(null);
	let permSkipped = $state(0);
	let permPreviewCode = $state<string | null>(null);
	let permPreviewBusy = $state(false);
	let permSaving = $state(false);
	let permError = $state('');
	let permSeq = 0;
	let permPreviewSeq = 0;
	let permPreviewTimer: ReturnType<typeof setTimeout> | undefined;

	const permKind: EntryKind = $derived.by(() =>
		permStat ? (permStat.is_symlink ? 'symlink' : permStat.is_dir ? 'dir' : 'file') : 'file'
	);
	const permOctal = $derived.by(() => (permMode ? formatOctal(permMode) : ''));
	const permSymbolic = $derived.by(() => (permMode ? formatSymbolic(permMode, permKind) : ''));
	const permTitle = $derived.by(() =>
		permStat?.is_symlink
			? i18n.t('files.perm.titleSymlink')
			: permStat?.is_dir
				? i18n.t('files.perm.titleFolder')
				: i18n.t('files.perm.titleFile')
	);
	const permCanEditMode = $derived.by(() => permStat?.can_chmod === true);
	const permCanEditOwner = $derived.by(() => permStat?.can_chown === true);
	const permEditable = $derived.by(() => permCanEditMode || permCanEditOwner);
	const permCanRecursive = $derived.by(
		() =>
			permStat !== null && (permStat.can_chmod_recursive || permStat.can_chown_recursive)
	);
	const permModeDirty = $derived.by(
		() => permCanEditMode && permMode !== null && permOriginal !== null && !modeEquals(permMode, permOriginal)
	);
	const permUidValid = $derived.by(() => permUid.trim() === '' || parseId(permUid) !== null);
	const permGidValid = $derived.by(() => permGid.trim() === '' || parseId(permGid) !== null);
	const permIdsValid = $derived.by(() => permUidValid && permGidValid);
	const permOwnerDirty = $derived.by(() => {
		if (!permCanEditOwner || permStat === null) return false;
		return (
			(permUid.trim() !== '' && idChanged(permStat.uid, permUid)) ||
			(permGid.trim() !== '' && idChanged(permStat.gid, permGid))
		);
	});
	const permDirty = $derived.by(() => permModeDirty || permOwnerDirty);
	const permSaveDisabled = $derived.by(
		() =>
			!permDirty ||
			permSaving ||
			!permIdsValid ||
			(permRecursive && (permPreviewBusy || permCount === null || permPreviewCode !== null))
	);
	const permDenials = $derived.by(() => {
		if (!permStat) return [] as string[];
		return [
			...new Set([permStat.chmod_denied, permStat.chown_denied].filter((code): code is string => !!code))
		];
	});

	function refusalText(code: string | null | undefined): string {
		const key = refusalKey(code);
		return key ? i18n.t(key) : i18n.t('files.perm.denied');
	}

	function bitAt(who: PermWho, what: PermWhat): boolean {
		return permMode ? permMode[who][what] : false;
	}

	function resetPermissions() {
		permSeq += 1;
		permPreviewSeq += 1;
		clearTimeout(permPreviewTimer);
		permTarget = null;
		permStat = null;
		permLoading = false;
		permLoadError = '';
		permMode = null;
		permOriginal = null;
		permUid = '';
		permGid = '';
		permRecursive = false;
		permCount = null;
		permSkipped = 0;
		permPreviewCode = null;
		permPreviewBusy = false;
		permSaving = false;
		permError = '';
	}

	async function openPermissions(entry: ListEntry) {
		resetPermissions();
		const sequence = permSeq;
		permTarget = entry;
		permLoading = true;
		try {
			const res = await fetch(`/api/files/stat?path=${encodeURIComponent(entryPath(entry))}`);
			const data = await res.json().catch(() => ({}));
			if (sequence !== permSeq) return;
			if (!res.ok) {
				permLoadError = data.code ? refusalText(data.code) : i18n.t('files.perm.loadFailed');
				return;
			}
			const parsed = modeFromOctal(typeof data.mode === 'string' ? data.mode : '');
			const original = modeFromOctal(typeof data.mode === 'string' ? data.mode : '');
			if (!parsed || !original) {
				permLoadError = i18n.t('files.perm.loadFailed');
				return;
			}
			permStat = data as PermissionStat;
			permMode = parsed;
			permOriginal = original;
			permUid = String(data.uid ?? '');
			permGid = String(data.gid ?? '');
		} catch {
			if (sequence === permSeq) permLoadError = i18n.t('files.perm.loadFailed');
		} finally {
			if (sequence === permSeq) permLoading = false;
		}
	}

	function togglePermBit(who: PermWho, what: PermWhat) {
		if (!permMode || !permCanEditMode) return;
		permMode = toggleBit(permMode, who, what);
	}

	// Preview the recursive count while "apply to contents" is on. The count is
	// what the operator confirms against, so it is refreshed (debounced) if the
	// mode changes too: a mode-specific refusal must disable Save *before* the
	// click, not after it.
	$effect(() => {
		const target = permTarget;
		const mode = permMode;
		const stat = permStat;
		const recursive = permRecursive;
		clearTimeout(permPreviewTimer);
		if (!target || !mode || !stat || !recursive || !(stat.can_chmod || stat.can_chown)) {
			permCount = null;
			permSkipped = 0;
			permPreviewCode = null;
			permPreviewBusy = false;
			return;
		}
		const sequence = ++permPreviewSeq;
		permPreviewBusy = true;
		permPreviewCode = null;
		permPreviewTimer = setTimeout(() => {
			void runPermissionsPreview(sequence, target, mode, stat);
		}, 250);
		return () => clearTimeout(permPreviewTimer);
	});

	async function runPermissionsPreview(
		sequence: number,
		target: ListEntry,
		mode: ModeState,
		stat: PermissionStat
	) {
		const body: Record<string, unknown> = {
			path: entryPath(target),
			recursive: true,
			allow_special: !stat.is_dir && (mode.setuid || mode.setgid)
		};
		if (stat.can_chmod) body.mode = modeToRequest(mode);
		try {
			const res = await fetch('/api/files/permissions/preview', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body)
			});
			const data = await res.json().catch(() => ({}));
			if (sequence !== permPreviewSeq) return;
			if (!res.ok) {
				permCount = null;
				permPreviewCode = typeof data.code === 'string' ? data.code : 'io_error';
				return;
			}
			permCount = typeof data.affected === 'number' ? data.affected : null;
			permSkipped = typeof data.skipped_symlinks === 'number' ? data.skipped_symlinks : 0;
			permPreviewCode = data.refused
				? typeof data.code === 'string'
					? data.code
					: 'generic'
				: null;
		} catch {
			if (sequence === permPreviewSeq) permPreviewCode = 'io_error';
		} finally {
			if (sequence === permPreviewSeq) permPreviewBusy = false;
		}
	}

	async function savePermissions() {
		if (!permTarget || !permStat || !permMode || !permOriginal || !permDirty) return;
		if (!permIdsValid) {
			permError = i18n.t('files.perm.invalidIds');
			return;
		}
		const path = entryPath(permTarget);
		const wantUid = permUid.trim() === '' ? null : parseId(permUid);
		const wantGid = permGid.trim() === '' ? null : parseId(permGid);
		const ownerChanged =
			permCanEditOwner &&
			((wantUid !== null && wantUid !== permStat.uid) ||
				(wantGid !== null && wantGid !== permStat.gid));
		const modeChanged = permCanEditMode && !modeEquals(permMode, permOriginal);
		permSaving = true;
		permError = '';
		try {
			// Ownership first: chown clears setuid/setgid on a file, so the
			// chmod afterwards is what makes the final mode exactly the one the
			// operator chose.
			if (ownerChanged) {
				const body: Record<string, unknown> = { path, recursive: permRecursive };
				if (wantUid !== null && wantUid !== permStat.uid) body.uid = wantUid;
				if (wantGid !== null && wantGid !== permStat.gid) body.gid = wantGid;
				const res = await fetch('/api/files/chown', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(body)
				});
				const data = await res.json().catch(() => ({}));
				if (!res.ok) {
					permError = refusalText(data.code);
					return;
				}
				if (typeof data.failed === 'number' && data.failed > 0) {
					permError = i18n.t(
						data.failed === 1 ? 'files.perm.partialFailedOne' : 'files.perm.partialFailedMany',
						{ count: data.failed }
					);
					return;
				}
			}
			if (modeChanged) {
				const res = await fetch('/api/files/chmod', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						path,
						mode: modeToRequest(permMode),
						recursive: permRecursive,
						// A special bit that is already set is preserved, never
						// added: the engine requires the explicit flag precisely
						// so a setuid binary cannot appear by accident.
						allow_special: !permStat.is_dir && (permMode.setuid || permMode.setgid)
					})
				});
				const data = await res.json().catch(() => ({}));
				if (!res.ok) {
					permError = refusalText(data.code);
					return;
				}
				if (typeof data.failed === 'number' && data.failed > 0) {
					permError = i18n.t(
						data.failed === 1 ? 'files.perm.partialFailedOne' : 'files.perm.partialFailedMany',
						{ count: data.failed }
					);
					return;
				}
			}
			toastSuccess(i18n.t('files.perm.saved'));
			// Capture what the undo would need before the dialog state is cleared.
			// A save can change ownership and mode in one click; restoring only the
			// mode would leave half the change in place while the toast implied the
			// whole save was taken back, so undo is offered for a pure mode change
			// only.
			const undoPath = path;
			const previousOctal = permOriginal ? formatOctal(permOriginal) : '';
			const appliedOctal = permMode ? formatOctal(permMode) : '';
			const undoRecursive = permRecursive;
			const modeUndoable =
				modeChanged &&
				!ownerChanged &&
				previousOctal !== '' &&
				appliedOctal !== '' &&
				previousOctal !== appliedOctal;
			resetPermissions();
			await refreshListing();
			if (modeUndoable) {
				await offerModeUndo(undoPath, previousOctal, appliedOctal, undoRecursive);
			}
		} catch {
			permError = i18n.t('files.perm.failed');
		} finally {
			permSaving = false;
		}
	}

	function startEdit() {
		if (!previewFile) return;
		editBuffer = previewText;
		editing = true;
	}

	function cancelEdit() {
		editing = false;
		editBuffer = '';
	}

	async function saveEdit() {
		if (!previewFile) return;
		editSaving = true;
		const path = entryPath(previewFile);
		try {
			const res = await fetch(`/api/files/content?path=${encodeURIComponent(path)}`, {
				method: 'PUT',
				headers: { 'Content-Type': 'text/plain; charset=utf-8' },
				body: editBuffer,
			});
			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				alert(translateRestError(data) || i18n.t('files.err.save'));
				return;
			}
			previewText = editBuffer;
			editing = false;
			// Refresh the listing so the modified timestamp updates.
			await refreshListing();
		} finally {
			editSaving = false;
		}
	}
</script>

<!-- Page content. The wrapper exists for its two mobile-only rules (see <style>
     below): the fixed action bar at the bottom needs the page to end with
     enough padding that the last row can always be scrolled clear of it, and it
     passes --files-mobile-bar-height down to the bar so the reserved space and
     the bar's own height are literally the same number. Both rules are scoped
     to widths below `lg`, so the desktop page renders as before. -->
<div class="files-mobile-shell" class:files-mobile-shell-raised={mobileBar.visible}>
<!-- Toolbar. Below `lg` it keeps navigation only (breadcrumbs, Up): the bottom
     action bar already carries Upload / New Folder there, and rendering both
     copies is what pushed "New Folder" past the right edge at 375px
     (UI-BENCHMARK "375px 下仍未解决的细节"). From `lg` up every action renders
     exactly as before. -->
<div class="mb-4 flex items-center justify-between gap-2 sm:gap-4">
	<nav
		class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-sm"
		aria-label={i18n.t('files.breadcrumbs')}>
		<!-- v2: the root stays monospaced because it is a mount path (`/fs`), not a
		     name; every segment after it is a directory NAME and is set in the UI
		     face. The last segment is the current location and carries the weight. -->
		<button class="shrink-0 font-mono text-xs text-muted-foreground transition-colors hover:text-foreground" onclick={() => browse('')}>
			/fs
		</button>
		{#if breadcrumbNav.collapsedCount > 0}
			<!-- Truncation, not scrolling: the hidden ancestors are one Up press
			     away, and the current directory always stays visible. -->
			<ChevronRight class="size-3 shrink-0 text-muted-foreground/60" aria-hidden="true" />
			<span class="shrink-0 text-muted-foreground" aria-hidden="true">…</span>
			<span class="sr-only">{i18n.t('files.breadcrumbsHidden', { count: breadcrumbNav.collapsedCount })}</span>
		{/if}
		{#each breadcrumbNav.visible as crumb, index (crumb.path)}
			<ChevronRight class="size-3 shrink-0 text-muted-foreground/60" aria-hidden="true" />
			<button
				class="min-w-0 truncate transition-colors {index === breadcrumbNav.visible.length - 1 ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}"
				title={crumb.label}
				onclick={() => browse(crumb.path)}>
				{crumb.label}
			</button>
		{/each}
	</nav>
	<div class="flex shrink-0 items-center gap-2">
		<!-- List / grid toggle. `aria-pressed` makes each button a real toggle
		     control in the accessibility tree; the text label is dropped on the
		     narrowest screens to keep the row from overflowing, but the
		     aria-label always names the target view. -->
		<div
			class="flex items-center rounded-md border border-border bg-card p-0.5"
			role="group"
			aria-label={i18n.t('files.view.label')}>
			<Button
				variant={view.viewMode === 'list' ? 'secondary' : 'ghost'}
				size="sm"
				class="gap-1 px-1.5"
				aria-pressed={view.viewMode === 'list'}
				aria-label={i18n.t('files.view.listAria')}
				onclick={() => setViewMode('list')}>
				<ListIcon class="size-3.5" />
				<span class="hidden sm:inline">{i18n.t('files.view.list')}</span>
			</Button>
			<Button
				variant={view.viewMode === 'grid' ? 'secondary' : 'ghost'}
				size="sm"
				class="gap-1 px-1.5"
				aria-pressed={view.viewMode === 'grid'}
				aria-label={i18n.t('files.view.gridAria')}
				onclick={() => setViewMode('grid')}>
				<LayoutGrid class="size-3.5" />
				<span class="hidden sm:inline">{i18n.t('files.view.grid')}</span>
			</Button>
		</div>
		{#if toolbar.up}
			<Button variant="outline" size="sm" onclick={goUp}>
				<ArrowUp size={14} class="mr-1" /> {i18n.t('files.up')}
			</Button>
		{/if}
		<!-- The recycle bin is a page-level view, not a folder: it is reachable
		     from anywhere, including the top level where deletions land in one
		     bin per filesystem. External drives are read-only (nothing is ever
		     deleted into a bin there), so the entry point is not offered. -->
		{#if !inExternal}
			<Button
				variant="outline"
				size="sm"
				class="gap-1"
				aria-label={i18n.t('files.trash.open')}
				title={i18n.t('files.trash.open')}
				onclick={openTrash}>
				<Trash2 class="size-3.5" />
				<span class="hidden sm:inline">{i18n.t('files.trash.open')}</span>
			</Button>
		{/if}
		{#if toolbar.upload}
			<Button variant="outline" size="sm" onclick={triggerUpload} disabled={uploading}>
				<Upload size={14} class="mr-1" /> {i18n.t('files.upload')}
			</Button>
			<span class="hidden text-xs text-muted-foreground lg:inline">{i18n.t('files.drop.hint')}</span>
		{/if}
		{#if toolbar.newFolder}
			<!-- `data-files-new-folder` is the acceptance gate's preferred hook
			     (smoke-desktop A8); the visible label stays the fallback. -->
			<Button variant="outline" size="sm" data-files-new-folder onclick={openNewFolder}>
				<FolderPlus size={14} class="mr-1" /> {i18n.t('files.newFolder')}
			</Button>
		{/if}
		{#if toolbar.showHidden}
			<label class="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
				<input type="checkbox" bind:checked={view.showHidden} class="h-3.5 w-3.5" />
				{i18n.t('files.showHidden')}
			</label>
		{/if}
	</div>
</div>

<!-- Name search. It gets its own row rather than a slot in the toolbar: the
     toolbar is already at its 375px budget, and a search that replaces the
     listing needs room for its own status line. -->
<div class="mb-4 flex flex-wrap items-center gap-2">
	<div class="relative min-w-0 flex-1 sm:max-w-md">
		<Search size={14} class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
		<Input
			value={view.searchQuery}
			class="pl-8"
			type="search"
			autocomplete="off"
			spellcheck="false"
			aria-label={i18n.t('files.search.label')}
			placeholder={i18n.t('files.search.placeholder')}
			oninput={onSearchInput}
			onkeydown={(event) => { if (event.key === 'Escape') clearSearch(); }} />
	</div>
	{#if searching}
		<Button variant="ghost" size="sm" class="gap-1" onclick={clearSearch}>
			<X class="size-3.5" /> {i18n.t('files.search.clear')}
		</Button>
	{/if}
	{#if searchBusy}
		<span class="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
			<Loader2 size={13} class="animate-spin" /> {i18n.t('files.search.busy')}
		</span>
	{:else if searching && !searchError}
		<span class="text-xs text-muted-foreground" role="status">
			{visibleEntries.length === 1
				? i18n.t('files.search.resultsOne')
				: i18n.t('files.search.resultsMany', { count: visibleEntries.length })}
		</span>
	{/if}
</div>

{#if searching && searchTruncated}
	<div class="mb-4 flex items-start gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground" role="status">
		<CircleAlert size={14} class="mt-0.5 shrink-0" />
		<span>{i18n.t('files.search.truncated', { count: visibleEntries.length, scanned: searchScanned })}</span>
	</div>
{/if}

{#if searching && searchError}
	<div class="mb-4 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">
		{searchError}
	</div>
{/if}

<!-- Bulk action bar (visible only when at least one row is selected) -->
{#if inSnapshot}
	<div class="mb-3 flex items-start gap-2 rounded-md border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-sm text-info-foreground">
		<RotateCcw size={16} class="mt-0.5 shrink-0" />
		<span>
			{i18n.t('files.snapshot.lead')}<span class="font-medium">{i18n.t('files.snapshot.badge')}</span>{i18n.t('files.snapshot.mid')}
			<span class="font-medium">{i18n.t('files.restore')}</span>{i18n.t('files.snapshot.tail')}
		</span>
	</div>
{/if}

{#if inExternal}
	<div class="mb-3 flex items-start gap-2 rounded-md border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-sm text-info-foreground">
		<HardDrive size={16} class="mt-0.5 shrink-0" />
		<span>
			{i18n.t('files.external.lead')}<span class="font-medium">{i18n.t('files.external.badge')}</span>{i18n.t('files.external.mid')}
			<span class="font-medium">{i18n.t('files.copy')}</span>{i18n.t('files.external.tail')}
		</span>
	</div>
{/if}

{#if view.selection.selected.size > 0 && !isRoot}
	<div class="mb-3 flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
		<span class="text-sm font-medium">{i18n.t('files.selectedCount', { count: view.selection.selected.size })}</span>
		<div class="ml-auto flex items-center gap-2">
			{#if inExternal}
				<Button size="sm" variant="outline" onclick={() => openPicker(selectedEntries(), 'copy')} disabled={bulkActionRunning}>
					<Copy size={14} class="mr-1" /> {i18n.t('files.copy')}
				</Button>
			{:else if inSnapshot}
				<Button size="sm" onclick={() => restoreConfirm = true} disabled={bulkActionRunning}>
					<RotateCcw size={14} class="mr-1" /> {i18n.t('files.restore')}
				</Button>
				<Button size="sm" variant="outline" onclick={() => openPicker(selectedEntries(), 'copy')} disabled={bulkActionRunning}>
					<Copy size={14} class="mr-1" /> {i18n.t('files.copy')}
				</Button>
			{:else}
				<Button size="sm" variant="outline" onclick={() => openPicker(selectedEntries(), 'copy')} disabled={bulkActionRunning}>
					<Copy size={14} class="mr-1" /> {i18n.t('files.copy')}
				</Button>
				<Button size="sm" variant="outline" onclick={() => openPicker(selectedEntries(), 'move')} disabled={bulkActionRunning}>
					<FolderInput size={14} class="mr-1" /> {i18n.t('files.move')}
				</Button>
				<!-- Compress writes into the folder being viewed, so it is offered
				     only where a file may be created: not on a read-only external
				     drive or inside a snapshot (the branches above). -->
				<Button size="sm" variant="outline" class="gap-1" onclick={() => openCompress(selectedEntries())} disabled={bulkActionRunning}>
					<Archive size={14} /> {i18n.t('files.archive.action')}
				</Button>
				{#if view.selection.selected.size === 1 && isZipArchive(selectedEntries()[0]?.name ?? '')}
					<Button size="sm" variant="outline" class="gap-1" onclick={() => openExtract(selectedEntries()[0])} disabled={bulkActionRunning}>
						<PackageOpen size={14} /> {i18n.t('files.extract.action')}
					</Button>
				{/if}
				{#if view.selection.selected.size >= 2}
					<Button size="sm" variant="outline" class="gap-1" onclick={() => openBatchRename()} disabled={bulkActionRunning}>
						<Pencil size={14} /> {i18n.t('files.batchRename.action')}
					</Button>
				{/if}
				<Button size="sm" variant="destructive" onclick={() => bulkDeleteConfirm = true} disabled={bulkActionRunning}>
					<Trash2 size={14} class="mr-1" /> {i18n.t('common.delete')}
				</Button>
			{/if}
			<Button size="sm" variant="ghost" onclick={clearSelection} disabled={bulkActionRunning}>
				{i18n.t('files.clear')}
			</Button>
		</div>
	</div>
{/if}

<!-- Bulk action progress strip -->
{#if bulkActionRunning}
	<div class="mb-3 rounded-md border border-border bg-muted/20 px-3 py-2 text-sm text-muted-foreground">
		{bulkActionStatus || i18n.t('files.working')}
	</div>
{/if}

<!-- Copy jobs -->
{#each visibleJobs as job (job.id)}
	{@const progress = job.progress}
	<div class="mb-3 rounded-md border border-border px-3 py-2 text-sm">
		<div class="flex items-center gap-2">
			{#if job.state === 'running'}
				<Loader2 size={14} class="shrink-0 animate-spin text-muted-foreground" />
			{:else if job.state === 'succeeded'}
				<Check size={14} class="shrink-0 text-success-foreground" />
			{/if}
			<span class="min-w-0 flex-1 truncate font-mono" title={job.target}>{jobTitle(job)}</span>
			{#if progress}
				<span class="shrink-0 tabular-nums text-muted-foreground">
					{formatSize(progress.bytes_done)} / {formatSize(progress.bytes_total)}
				</span>
			{/if}
			{#if job.state !== 'running'}
				<Button size="sm" variant="ghost" onclick={() => dismissJob(job.id)}>{i18n.t('common.dismiss')}</Button>
			{/if}
		</div>
		{#if job.state === 'running' && progress}
			<div class="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted">
				<div
					class="h-full rounded-full bg-primary transition-all"
					style="width: {progress.bytes_total > 0 ? Math.min(100, (progress.bytes_done / progress.bytes_total) * 100) : 0}%"
				></div>
			</div>
			{#if progress.current}
				<div class="mt-1 truncate font-mono text-xs text-muted-foreground" title={progress.current}>{progress.current}</div>
			{/if}
		{/if}
		<!-- Failures and skips share one list: the engine records a skipped
		     extraction entry as `skipped: …` without counting it as an error,
		     so a successful extract with three existing files still says so. -->
		{#if progress && (progress.error_count > 0 || progress.errors.length > 0)}
			<details class="mt-1 text-xs text-destructive-foreground">
				<summary class="cursor-pointer">
					{#if progress.error_count > 0}
						{progress.error_count === 1 ? i18n.t('files.errorOne') : i18n.t('files.errorMany', { count: progress.error_count })}
					{:else}
						{progress.errors.length === 1 ? i18n.t('files.job.skippedOne') : i18n.t('files.job.skippedMany', { count: progress.errors.length })}
					{/if}
				</summary>
				<ul class="mt-1 space-y-0.5">
					{#each progress.errors as error, i (i)}
						<li class="break-all font-mono">{error}</li>
					{/each}
					{#if progress.error_count > progress.errors.length}
						<li>{i18n.t('files.andMore', { count: progress.error_count - progress.errors.length })}</li>
					{/if}
				</ul>
			</details>
		{/if}
	</div>
{/each}

<!-- Upload progress -->
{#if uploading}
	<div class="mb-4 rounded-md border border-border p-3">
		<div class="mb-1 flex items-center justify-between text-sm">
			<span class="text-muted-foreground">{i18n.t('files.uploadingLead')} <span class="font-mono">{uploadName}</span></span>
			<span class="tabular-nums">{uploadProgress}%</span>
		</div>
		<div class="h-2 w-full overflow-hidden rounded-full bg-muted">
			<div class="h-full rounded-full bg-primary transition-all" style="width: {uploadProgress}%"></div>
		</div>
	</div>
{/if}

<!-- Drag-and-drop upload queue (per-file state, one file at a time) -->
{#if dndQueue.length > 0}
	<div class="mb-4 rounded-md border border-border p-3" role="status">
		<div class="mb-2 flex items-center justify-between gap-2 text-sm">
			<span class="font-medium">{i18n.t('files.drop.queueTitle', { count: dndQueue.length })}</span>
			<Button size="sm" variant="ghost" onclick={dismissUploadQueue} disabled={dndBusy}>
				{i18n.t('common.dismiss')}
			</Button>
		</div>
		<ul class="space-y-1">
			{#each dndQueue as item (item.id)}
				<li class="flex items-center gap-2 text-sm">
					{#if item.state === 'done'}
						<Check size={14} class="shrink-0 text-primary" />
					{:else if item.state === 'failed'}
						<CircleAlert size={14} class="shrink-0 text-destructive-foreground" />
					{:else if item.state === 'skipped'}
						<CircleSlash size={14} class="shrink-0 text-muted-foreground" />
					{:else if item.state === 'uploading'}
						<Loader2 size={14} class="shrink-0 animate-spin" />
					{:else}
						<Clock size={14} class="shrink-0 text-muted-foreground" />
					{/if}
					<span class="min-w-0 flex-1 truncate font-mono" title={item.name}>{item.name}</span>
					{#if item.state === 'uploading'}
						<span class="shrink-0 tabular-nums text-xs text-muted-foreground">{item.percent}%</span>
					{/if}
					<span
						class="shrink-0 text-xs {item.state === 'failed' ? 'text-destructive-foreground' : item.state === 'done' ? 'text-primary' : 'text-muted-foreground'}"
						title={item.error ?? undefined}>
						{uploadStateLabel(item.state)}
					</span>
				</li>
			{/each}
		</ul>
	</div>
{/if}

<!-- New folder is a MODAL now (A8): see the `FileDialog` block after the listing. -->

<!-- External drives (admins, top level only) -->
{#if isRoot && isAdmin && externalDrives.length > 0}
	<div class="mb-4 rounded-md border border-border">
		<div class="border-b border-border px-3 py-2 text-sm font-semibold">{i18n.t('files.externalDrives')}</div>
		{#each externalDrives as drive (drive.name)}
			<div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2 text-sm last:border-b-0">
				<HardDrive size={16} class="shrink-0 text-muted-foreground" />
				<div class="min-w-0 flex-1">
					<div class="truncate font-medium">{drive.label || drive.model || drive.name}</div>
					<div class="truncate text-xs text-muted-foreground">
						{#if drive.device}
							{drive.device} · {drive.fs_type} · {formatSize(drive.size_bytes)}{drive.transport ? ` · ${drive.transport.toUpperCase()}` : ''}
						{:else}
							{i18n.t('files.unpluggedWithoutEject')} · {drive.fs_type}
						{/if}
					</div>
				</div>
				{#if drive.mounted}
					{#if drive.device}
						<Button size="sm" variant="outline" onclick={() => browse(`${EXTERNAL_PREFIX}/${drive.name}`)}>{i18n.t('files.open')}</Button>
					{/if}
					<Button size="sm" variant="outline" onclick={() => ejectExternal(drive)} disabled={externalBusy === drive.name}>{i18n.t('files.eject')}</Button>
				{:else}
					<Button size="sm" variant="outline" onclick={() => mountExternal(drive)} disabled={externalBusy === drive.name}>{i18n.t('files.mount')}</Button>
				{/if}
			</div>
		{/each}
	</div>
{/if}

<!-- File listing (also the drag-and-drop drop target) -->
<div
	class="surface relative min-h-24"
	role="region"
	aria-label={i18n.t('files.drop.listAria')}
	ondragover={onListDragOver}
	ondragleave={onListDragLeave}
	ondrop={onListDrop}>
	{#if dropZoneVisible}
		<div
			class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background/80"
			aria-hidden="true">
			<div class="flex items-center gap-2 rounded-md border border-border bg-card px-4 py-3 text-sm font-medium shadow-lg">
				<Upload size={18} class="shrink-0 text-primary" />
				<span>{i18n.t('files.drop.uploadHere', { path: view.path || '/fs' })}</span>
			</div>
		</div>
	{/if}
	{#if loading}
		<p class="text-muted-foreground">{i18n.t('files.loading')}</p>
	{:else if visibleEntries.length === 0 && searching}
		<div class="empty">
			<EmptyState
				icon={SearchX}
				title={i18n.t('files.search.none', { query: view.searchQuery.trim() })}
				actionLabel={i18n.t('files.search.clear')}
				onaction={clearSearch}
			/>
		</div>
	{:else if visibleEntries.length === 0}
		<EmptyState
			icon={FolderOpen}
			title={view.path ? i18n.t('files.emptyDirectory') : i18n.t('files.noFilesystems')}
			actionLabel={view.path ? undefined : i18n.t('nav.filesystems')}
			onaction={view.path ? undefined : () => goto('/filesystems')}
		/>
	{:else if view.viewMode === 'list'}
	<table
		class="w-full text-sm"
		role="grid"
		aria-multiselectable={isRoot ? 'false' : 'true'}
		aria-label={i18n.t('files.drop.listAria')}
		bind:this={listHost}>
		<thead>
			<tr>
				{#if !isRoot}
					<th class="w-10 border-b border-border px-3 py-2">
						<input
							type="checkbox"
							class="h-3.5 w-3.5"
							aria-label={i18n.t('files.selectAll')}
							checked={view.selection.selected.size > 0 && view.selection.selected.size === visibleEntries.length}
							indeterminate={view.selection.selected.size > 0 && view.selection.selected.size < visibleEntries.length}
							onchange={toggleSelectAll} />
					</th>
				{/if}
				<SortTh label={i18n.t('files.col.name')} active={view.sortKey === 'name'} dir={view.sortDir} onclick={() => toggleSort('name')} />
				<SortTh label={i18n.t('files.col.size')} active={view.sortKey === 'size'} dir={view.sortDir} onclick={() => toggleSort('size')} align="right" />
				<SortTh label={i18n.t('files.col.modified')} active={view.sortKey === 'modified'} dir={view.sortDir} onclick={() => toggleSort('modified')} align="right" />
				{#if !isRoot}
					<th class="w-10 border-b border-border px-3 py-2"></th>
				{/if}
			</tr>
		</thead>
		<tbody>
			{#each visibleEntries as entry, index}
				<tr
					data-file-index={index}
					tabindex={rowTabIndex(index, view.focusIndex, visibleEntries.length)}
					aria-selected={isSelected(entry.name) ? 'true' : 'false'}
					class="border-b border-border/70 outline-none transition-colors group hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring {isSelected(entry.name) ? 'bg-muted/20' : ''} {index === view.focusIndex ? 'ring-2 ring-inset ring-ring' : ''} {folderDropTarget === entry.name ? 'bg-primary/10' : ''}"
					onfocus={() => { if (view.focusIndex !== index) view.focusIndex = index; }}
					onclick={(e) => onRowClick(e, index)}
					draggable={canMoveEntries}
					oncontextmenu={(e) => onRowContextMenu(e, entry)}
					onkeydown={(e) => { onRowKeydown(e, index); onRowMenuKey(e, entry); }}
					ondragstart={(e) => onRowDragStart(e, entry)}
					ondragend={resetDragState}
					ondragover={(e) => onRowDragOver(e, entry)}
					ondragleave={(e) => onRowDragLeave(e, entry)}
					ondrop={(e) => onRowDrop(e, entry)}>
					{#if !isRoot}
						<td class="px-3 py-2">
							<input
								type="checkbox"
								class="h-3.5 w-3.5"
								tabindex="-1"
								aria-label={i18n.t('files.selectEntry', { name: entry.name })}
								checked={isSelected(entry.name)}
								onchange={() => toggleSelected(entry.name)} />
						</td>
					{/if}
					<td class="px-3 py-2">
						{#if entry.is_dir}
							<button class="flex items-center gap-2 hover:text-primary transition-colors" tabindex="-1" onclick={() => navigateTo(entry)}>
								<FolderOpen size={16} class="text-yellow-500 shrink-0" />
								<span class="font-medium">{entry.name}</span>
							</button>
							{#if folderDropTarget === entry.name}
								<span class="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">
									{i18n.t('files.drop.moveHere', { folder: entry.name })}
								</span>
							{/if}
						{:else}
							{@const cat = fileCategory(entry.name)}
							<button class="flex items-center gap-2 hover:text-primary transition-colors text-left" tabindex="-1" onclick={() => openPreview(entry)}>
								{#if cat === 'image'}
									<Image size={16} class="text-info-foreground shrink-0" />
								{:else if cat === 'video'}
									<Film size={16} class="text-purple-400 shrink-0" />
								{:else if cat === 'audio'}
									<Music size={16} class="text-success-foreground shrink-0" />
								{:else if cat === 'pdf' || cat === 'text'}
									<FileText size={16} class="text-orange-400 shrink-0" />
								{:else}
									<File size={16} class="text-muted-foreground shrink-0" />
								{/if}
								<span class={isPreviewable(entry) ? '' : 'text-foreground'}>{entry.name}</span>
							</button>
						{/if}
						{#if searching}
							<!-- The containing folder, so two hits with the same name are
							     distinguishable and the row's location is explicit. -->
							<span class="ml-2 truncate font-mono text-xs text-muted-foreground" title={entryFolder(entry)}>
								{entryFolder(entry)}
							</span>
						{/if}
					</td>
					<td class="px-3 py-2 text-right text-sm text-muted-foreground tabular-nums">
						{#if !entry.is_dir}
							{formatSize(entry.size)}
						{:else if typeof folderSizes[entry.name] === 'number'}
							{folderSizes[entry.name] === 0 ? i18n.t('files.emptyFolder') : formatSize(folderSizes[entry.name] as number)}
						{:else if folderSizes[entry.name] === 'loading'}
							<Loader2 size={14} class="inline animate-spin" />
						{:else}
							—
						{/if}
					</td>
					<td class="px-3 py-2 text-right text-xs text-muted-foreground tabular-nums">{formatDate(entry.modified)}</td>
					{#if !isRoot}
						<td class="px-3 py-2 text-right">
							<div class="file-row-actions flex items-center justify-end gap-2 transition-opacity">
								{#if entry.is_dir}
									<button
										class="text-muted-foreground hover:text-foreground transition-colors"
										tabindex="-1"
										onclick={() => calcFolderSize(entry)}
										disabled={folderSizes[entry.name] === 'loading'}
										aria-label={i18n.t('files.calcSizeAria', { name: entry.name })}
										title={i18n.t('files.calcSize')}>
										<Calculator size={14} />
									</button>
								{/if}
								{#if !entry.is_dir}
									<a
										href={contentUrl(entry)}
										download={entry.name}
										tabindex="-1"
										class="text-muted-foreground hover:text-foreground transition-colors"
										aria-label={i18n.t('files.downloadAria', { name: entry.name })}
										title={i18n.t('files.download')}>
										<Download size={14} />
									</a>
								{/if}
								{#if !entry.is_dir && isZipArchive(entry.name) && !inExternal && !inSnapshot}
									<!-- Extract next to the archive: the destination is the
									     folder being viewed, the same rule Compress follows. -->
									<Button
										variant="ghost"
										size="xs"
										class="h-5 px-1 text-muted-foreground hover:text-foreground"
										tabindex={-1}
										onclick={() => openExtract(entry)}
										aria-label={i18n.t('files.extract.aria', { name: entry.name })}
										title={i18n.t('files.extract.action')}>
										<PackageOpen size={14} />
									</Button>
								{/if}
								{#if canCreateGuestShares && !inExternal}
									<button
										class="text-muted-foreground hover:text-foreground transition-colors"
										tabindex="-1"
										onclick={() => openShare(entry)}
										aria-label={i18n.t('files.shareCreateAria', { name: entry.name })}
										title={i18n.t('files.shareCreateTitle')}>
										<Share2 size={14} />
									</button>
								{/if}
								{#if !inExternal && !inSnapshot}
									<!-- Snapshot trees and external drives are read-only, so
									     the mode editor is not offered there. -->
									<Button
										variant="ghost"
										size="xs"
										class="h-5 px-1 text-muted-foreground hover:text-foreground"
										tabindex={-1}
										onclick={() => openPermissions(entry)}
										aria-label={i18n.t('files.perm.aria', { name: entry.name })}
										title={i18n.t('files.perm.action')}>
										<ShieldCheck size={14} />
									</Button>
								{/if}
								{#if !inExternal}
								<button
									class="text-muted-foreground hover:text-foreground transition-colors"
									tabindex="-1"
									onclick={() => startRename(entry)}
									aria-label={i18n.t('files.renameAria', { name: entry.name })}
									title={i18n.t('files.rename')}>
									<Pencil size={14} />
								</button>
								{/if}
								<button
									class="text-muted-foreground hover:text-foreground transition-colors"
									tabindex="-1"
									onclick={() => openPicker([entry], 'copy')}
									aria-label={i18n.t('files.copyAria', { name: entry.name })}
									title={i18n.t('files.copyTo')}>
									<Copy size={14} />
								</button>
								{#if !inExternal}
								<button
									class="text-muted-foreground hover:text-foreground transition-colors"
									tabindex="-1"
									onclick={() => openPicker([entry], 'move')}
									aria-label={i18n.t('files.moveAria', { name: entry.name })}
									title={i18n.t('files.moveTo')}>
									<FolderInput size={14} />
								</button>
								<button
									class="text-muted-foreground hover:text-destructive-foreground transition-colors"
									tabindex="-1"
									onclick={() => deleteTarget = entry}
									aria-label={i18n.t('files.deleteAria', { name: entry.name })}
									title={i18n.t('common.delete')}>
									<Trash2 size={14} />
								</button>
								{/if}
							</div>
						</td>
					{/if}
				</tr>
			{/each}
		</tbody>
	</table>
	{:else}
		<!-- Grid view (UI-BENCHMARK #7). Keyed on the directory so the grid's
		     failed-thumbnail fallback set starts clean on navigation.
		     The wrapper owns the keyboard handler and the roving tabindex; the
		     tiles themselves are drawn by FilesGrid, which this workstream does
		     not own. See the report: tile-level role/aria-selected needs a
		     FilesGrid prop. `role="group"` is deliberate — claiming role="grid"
		     without the per-tile roles would describe a widget that is not
		     really there. -->
		<!-- role="group" is not interactive by role, but every event that
		     reaches this handler originated on a real tile button element; the
		     wrapper only listens so movement survives a tile re-render. -->
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div
			class="min-w-0"
			role="group"
			aria-label={i18n.t('files.grid.label')}
			bind:this={gridHost}
			onkeydown={onGridKeydown}>
			{#key view.path}
				<FilesGrid
					entries={visibleEntries}
					selected={view.selection.selected}
					selectable={!isRoot}
					allSelected={view.selection.selected.size > 0 && view.selection.selected.size === visibleEntries.length}
					onToggleSelectAll={toggleSelectAll}
					canMove={canMoveEntries}
					folderDropTarget={folderDropTarget}
					contentUrl={contentUrl}
					onOpen={(entry) => (entry.is_dir ? navigateTo(entry) : openPreview(entry))}
					onToggleSelected={toggleSelected}
					onContextMenu={onGridContextMenu}
					onMenuKey={onGridMenuKey}
					onDragStart={onRowDragStart}
					onDragEnd={resetDragState}
					onDragOver={onRowDragOver}
					onDragLeave={onRowDragLeave}
					onDrop={onRowDrop} />
			{/key}
		</div>
	{/if}
</div>

	<!-- Polite live region for view.selection changes. It stays in the DOM with an
	     empty message until the first debounced change, so screen readers do
	     not announce a region that was just inserted with text in it. -->
	<LiveRegion message={selectionMessage} />

	<!-- Mobile bottom action bar: below `lg` only, and only when the page can
	     offer an action here. Rendering it inside this wrapper lets it inherit
	     the reserved-space variable; `position: fixed` still anchors it to the
	     viewport, so where it sits in the markup does not move it. -->
	<FilesMobileActionBar
		actions={mobileBar.actions}
		selectedCount={view.selection.selected.size}
		onAction={runMobileBarAction} />
</div>

<!-- New folder modal (A8). The old inline field is gone: a name is typed in a real
     dialog with an accessible title, an autofocused field, a Create button and the
     validation message INSIDE the panel. Everything it renders is per instance
     (`newFolderOpen`, `newDirName`, the guard id), so two Files windows own two
     independent dialogs. -->
<FileDialog
	bind:open={newFolderOpen}
	title={i18n.t('files.newFolder')}
	description={i18n.t('files.newFolderIn', { path: `/fs/${view.path}` })}
	onBeforeClose={() => newFolderGuard.confirmClose()}
	onOpenChange={(next) => {
		if (!next) closeNewFolder();
	}}>
	<label class="block">
		<span class="sr-only">{i18n.t('files.folderName')}</span>
		<!-- svelte-ignore a11y_autofocus -->
		<Input
			id="files-new-folder-name-{instanceId}"
			data-files-new-folder-input
			type="text"
			bind:value={newDirName}
			placeholder={i18n.t('files.folderName')}
			class={requiredFieldCls(!newDirName.trim(), mkdirTried)}
			onkeydown={(e) => {
				if (e.key === 'Enter') createDir();
			}}
			autofocus
		/>
	</label>
	{#if mkdirTried && !newDirName.trim()}
		<p class="text-xs text-destructive-foreground" role="alert">
			{i18n.t('files.batchRename.problem.empty')}
		</p>
	{/if}
	{#snippet footer()}
		<Button variant="secondary" onclick={requestCloseNewFolder}>{i18n.t('common.cancel')}</Button>
		<Button onclick={createDir}>{i18n.t('common.create')}</Button>
	{/snippet}
</FileDialog>

<!-- Rename modal (A8's sibling: the task book says rename is a Modal too). The
     panel is `FileDialog` — the project's dialog composition — so the close
     paths, focus restore and Escape are the primitives', not a hand-rolled
     overlay's, and an edited name goes through the unsaved guard. -->
<FileDialog
	bind:open={renameOpen}
	title={renameTarget?.is_dir ? i18n.t('files.renameTitleFolder') : i18n.t('files.renameTitleFile')}
	description={renameTarget ? i18n.t('files.renameNewName', { name: renameTarget.name }) : ''}
	onBeforeClose={() => renameGuard.confirmClose()}
	onOpenChange={(next) => {
		if (!next) closeRename();
	}}>
	<label class="block">
		<span class="sr-only">{i18n.t('files.renameNewName', { name: renameTarget?.name ?? '' })}</span>
		<!-- svelte-ignore a11y_autofocus -->
		<Input
			id="files-rename-name-{instanceId}"
			type="text"
			bind:value={renameValue}
			class="font-mono {requiredFieldCls(!renameValue.trim() || renameValue === renameTarget?.name, renameTried)}"
			onkeydown={(e) => {
				if (e.key === 'Enter') confirmRename();
			}}
			autofocus
		/>
	</label>
	{#if renameTried && !renameValue.trim()}
		<p class="text-xs text-destructive-foreground" role="alert">
			{i18n.t('files.batchRename.problem.empty')}
		</p>
	{:else if renameTried && renameValue === renameTarget?.name}
		<p class="text-xs text-destructive-foreground" role="alert">{i18n.t('files.renameUnchanged')}</p>
	{/if}
	{#snippet footer()}
		<Button variant="secondary" onclick={requestCloseRename}>{i18n.t('common.cancel')}</Button>
		<Button onclick={confirmRename}>{i18n.t('files.rename')}</Button>
	{/snippet}
</FileDialog>

<!-- Delete confirmation -->
{#if deleteTarget}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
		<Card class="w-full max-w-sm">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">{deleteTarget.is_dir ? i18n.t('files.deleteTitleFolder') : i18n.t('files.deleteTitleFile')}</h3>
				<p class="mb-4 text-sm text-muted-foreground">
					{#if deleteTarget.is_dir}
						{i18n.t('files.deleteFolderBody', { name: deleteTarget.name })}
					{:else}
						{i18n.t('files.deleteFileBody', { name: deleteTarget.name })}
					{/if}
				</p>
				<div class="flex gap-2">
					<Button variant="destructive" onclick={confirmDelete}>{i18n.t('common.delete')}</Button>
					<Button variant="secondary" onclick={() => deleteTarget = null}>{i18n.t('common.cancel')}</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

<!-- Guest share creation -->
{#if shareTarget}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
		<Card class="w-full max-w-md">
			<CardContent class="pt-6">
				{#if shareUrl}
					<h3 class="mb-2 text-lg font-semibold">{i18n.t('files.share.linkReady')}</h3>
					<p class="mb-3 text-sm text-muted-foreground">
						{i18n.t('files.share.copyNow')}<a href="/sharing#guest" class="underline">{i18n.t('files.share.guestShares')}</a>{i18n.t('files.share.copyNowTail')}
					</p>
					<div class="mb-4 flex items-center gap-2">
						<input
							class="h-9 w-full rounded-md border border-input bg-transparent px-3 font-mono text-xs"
							readonly
							value={shareUrl} />
						<Button variant="secondary" size="sm" onclick={copyShareUrl}>
							{#if shareCopied}<Check size={14} class="mr-1" /> {i18n.t('files.share.copied')}{:else}<Copy size={14} class="mr-1" /> {i18n.t('files.copy')}{/if}
						</Button>
					</div>
					<div class="flex justify-end">
						<Button onclick={() => (shareTarget = null)}>{i18n.t('files.share.done')}</Button>
					</div>
				{:else}
					<h3 class="mb-1 text-lg font-semibold">{shareTarget.is_dir ? i18n.t('files.shareTitleFolder') : i18n.t('files.shareTitleFile')}</h3>
					<p class="mb-4 text-sm text-muted-foreground">
						{i18n.t('files.share.body', { name: shareTarget.name })}
					</p>

					<div class="mb-4">
						<label for="share-expiry-{instanceId}" class="text-sm font-medium">{i18n.t('files.share.expires')}</label>
						<select
							id="share-expiry-{instanceId}"
							bind:value={shareExpiry}
							class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
							<option value="1">{i18n.t('files.share.expiry1')}</option>
							<option value="7">{i18n.t('files.share.expiry7')}</option>
							<option value="30">{i18n.t('files.share.expiry30')}</option>
							<option value="0">{i18n.t('files.share.never')}</option>
						</select>
					</div>

					<div class="mb-4">
						<label for="share-password-{instanceId}" class="text-sm font-medium">{i18n.t('files.share.password')} <span class="text-muted-foreground">{i18n.t('files.share.optional')}</span></label>
						<input
							id="share-password-{instanceId}"
							type="password"
							autocomplete="new-password"
							bind:value={sharePassword}
							placeholder={i18n.t('files.share.noPassword')}
							class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm" />
					</div>

					<div class="mb-4">
						<label for="share-maxdl-{instanceId}" class="text-sm font-medium">{i18n.t('files.share.downloadLimit')} <span class="text-muted-foreground">{i18n.t('files.share.optional')}</span></label>
						<input
							id="share-maxdl-{instanceId}"
							type="number"
							min="1"
							bind:value={shareMaxDownloads}
							placeholder={i18n.t('files.share.unlimited')}
							class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm" />
					</div>

					<div class="mb-4">
						<label for="share-note-{instanceId}" class="text-sm font-medium">{i18n.t('files.share.note')} <span class="text-muted-foreground">{i18n.t('files.share.optional')}</span></label>
						<input
							id="share-note-{instanceId}"
							bind:value={shareNote}
							placeholder={i18n.t('files.share.notePlaceholder')}
							class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm" />
					</div>
					{#if shareError}
						<p class="mb-4 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{shareError}</p>
					{/if}

					<div class="flex justify-end gap-2">
						<Button variant="secondary" onclick={() => (shareTarget = null)} disabled={shareBusy}>{i18n.t('common.cancel')}</Button>
						<Button onclick={createShare} disabled={shareBusy}>{shareBusy ? i18n.t('files.share.creating') : i18n.t('files.share.createLink')}</Button>
					</div>
				{/if}
			</CardContent>
		</Card>
	</div>
{/if}

<!-- Permissions dialog -->
{#if permTarget}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
		<Card class="w-full max-w-lg" role="dialog" aria-modal="true" aria-labelledby="perm-dialog-title-{instanceId}">
			<CardContent class="pt-6">
				<h3 id="perm-dialog-title-{instanceId}" class="mb-1 text-lg font-semibold">{permTitle}</h3>
				<p class="mb-4 truncate font-mono text-xs text-muted-foreground" title={permStat?.path ?? entryPath(permTarget)}>
					{permStat?.path ?? entryPath(permTarget)}
				</p>

				{#if permLoading}
					<p class="mb-4 flex items-center gap-2 text-sm text-muted-foreground" role="status">
						<Loader2 size={14} class="animate-spin" /> {i18n.t('files.perm.loading')}
					</p>
					<div class="flex justify-end">
						<Button variant="secondary" onclick={resetPermissions}>{i18n.t('common.close')}</Button>
					</div>
				{:else if permLoadError}
					<p class="mb-4 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{permLoadError}</p>
					<div class="flex justify-end">
						<Button variant="secondary" onclick={resetPermissions}>{i18n.t('common.close')}</Button>
					</div>
				{:else if permStat && permMode}
					<!-- Operators read both spellings; the numeric is the one the
					     chmod endpoint's structured object round-trips, the symbolic
					     is the one `ls` prints. -->
					<div class="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
						<span class="text-sm font-medium">{i18n.t('files.perm.mode')}</span>
						<span class="font-mono text-sm">{permOctal}</span>
						<span class="font-mono text-sm text-muted-foreground" title={i18n.t('files.perm.symbolic')}>{permSymbolic}</span>
					</div>

					<!-- The 3×3 rwx grid. Each cell is a toggle Button with
					     `aria-pressed`, not a native checkbox: the design-system
					     ratchet allows no new native input element, and to a
					     keyboard/screen reader this is the same two-state control. -->
					<div class="mb-3 grid grid-cols-4 items-center gap-1" role="group" aria-label={i18n.t('files.perm.mode')}>
						<span></span>
						{#each PERM_WHOS as who}
							<span class="text-center text-xs font-medium text-muted-foreground">{i18n.t(`files.perm.who.${who}`)}</span>
						{/each}
						{#each PERM_WHATS as what}
							<span class="text-xs text-muted-foreground">{i18n.t(`files.perm.what.${what}`)}</span>
							{#each PERM_WHOS as who}
								<Button
									size="xs"
									variant={bitAt(who, what) ? 'secondary' : 'ghost'}
									class="h-7 justify-center px-0"
									aria-pressed={bitAt(who, what)}
									aria-label={i18n.t('files.perm.bit', {
										who: i18n.t(`files.perm.who.${who}`),
										what: i18n.t(`files.perm.what.${what}`)
									})}
									disabled={!permCanEditMode}
									onclick={() => togglePermBit(who, what)}>
									{#if bitAt(who, what)}<Check size={12} />{:else}<span class="opacity-25">·</span>{/if}
								</Button>
							{/each}
						{/each}
					</div>

					<div class="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
						<span>{i18n.t('files.perm.special')}</span>
						<span class="rounded border border-border px-1.5 py-0.5 font-mono {permMode.setuid ? 'text-primary' : 'text-muted-foreground'}">{i18n.t('files.perm.special.setuid')} {permMode.setuid ? '1' : '0'}</span>
						<span class="rounded border border-border px-1.5 py-0.5 font-mono {permMode.setgid ? 'text-primary' : 'text-muted-foreground'}">{i18n.t('files.perm.special.setgid')} {permMode.setgid ? '1' : '0'}</span>
						<span class="rounded border border-border px-1.5 py-0.5 font-mono {permMode.sticky ? 'text-primary' : 'text-muted-foreground'}">{i18n.t('files.perm.special.sticky')} {permMode.sticky ? '1' : '0'}</span>
					</div>
					<p class="mb-4 text-xs text-muted-foreground">{i18n.t('files.perm.specialHint')}</p>

					<div class="mb-3 grid gap-3 sm:grid-cols-2">
						<div>
							<label for="perm-uid-{instanceId}" class="text-xs font-medium text-muted-foreground">{i18n.t('files.perm.ownerUid')}</label>
							{#if permCanEditOwner}
								<Input
									id="perm-uid-{instanceId}"
									type="text"
									inputmode="numeric"
									autocomplete="off"
									class="mt-1 font-mono"
									bind:value={permUid} />
							{:else}
								<p class="mt-1 font-mono text-sm">{permStat.uid}</p>
							{/if}
							<p class="mt-1 text-xs text-muted-foreground">
								{permStat.owner ?? i18n.t('files.perm.unknownUser', { uid: permStat.uid })}
							</p>
						</div>
						<div>
							<label for="perm-gid-{instanceId}" class="text-xs font-medium text-muted-foreground">{i18n.t('files.perm.groupGid')}</label>
							{#if permCanEditOwner}
								<Input
									id="perm-gid-{instanceId}"
									type="text"
									inputmode="numeric"
									autocomplete="off"
									class="mt-1 font-mono"
									bind:value={permGid} />
							{:else}
								<p class="mt-1 font-mono text-sm">{permStat.gid}</p>
							{/if}
							<p class="mt-1 text-xs text-muted-foreground">
								{permStat.group ?? i18n.t('files.perm.unknownGroup', { gid: permStat.gid })}
							</p>
						</div>
					</div>

					{#each permDenials as code}
						<p class="mb-1 text-xs text-muted-foreground">{refusalText(code)}</p>
					{/each}

					{#if permCanRecursive}
						<div class="mt-3 mb-3 rounded-md border border-border p-3">
							<Button
								variant={permRecursive ? 'secondary' : 'outline'}
								size="sm"
								class="gap-1"
								aria-pressed={permRecursive}
								onclick={() => (permRecursive = !permRecursive)}>
								{#if permRecursive}<Check size={12} />{/if}
								{i18n.t('files.perm.recursive')}
							</Button>
							<p class="mt-2 text-xs text-muted-foreground">{i18n.t('files.perm.recursiveHint')}</p>
							{#if permRecursive}
								{#if permPreviewBusy}
									<p class="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
										<Loader2 size={12} class="animate-spin" /> {i18n.t('files.perm.recursiveLoading')}
									</p>
								{:else if permPreviewCode}
									<p class="mt-2 text-xs text-destructive-foreground" role="alert">{refusalText(permPreviewCode)}</p>
								{:else if permCount !== null}
									<p class="mt-2 text-xs text-foreground" role="status">
										{permCount === 1
											? i18n.t('files.perm.recursiveCountOne')
											: i18n.t('files.perm.recursiveCountMany', { count: permCount })}
										{#if permSkipped > 0}
											{permSkipped === 1
												? i18n.t('files.perm.recursiveSkippedOne')
												: i18n.t('files.perm.recursiveSkippedMany', { count: permSkipped })}
										{/if}
									</p>
								{/if}
							{/if}
						</div>
					{/if}

					{#if permError}
						<p class="mb-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{permError}</p>
					{/if}

					<div class="flex items-center justify-end gap-2">
						{#if permEditable}
							<Button
								onclick={savePermissions}
								disabled={permSaveDisabled}
								title={permDirty ? undefined : i18n.t('files.perm.noChange')}>
								{permSaving ? i18n.t('files.perm.saving') : i18n.t('common.save')}
							</Button>
						{/if}
						<Button variant="secondary" onclick={resetPermissions} disabled={permSaving}>
							{permEditable ? i18n.t('common.cancel') : i18n.t('common.close')}
						</Button>
					</div>
				{/if}
			</CardContent>
		</Card>
	</div>
{/if}

<!-- File preview modal -->
{#if previewFile}
	{@const cat = fileCategory(previewFile.name)}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm" role="button" tabindex="-1" onclick={() => { if (!editing) previewFile = null; }} onkeydown={(e) => { if (e.key === 'Escape' && !editing) previewFile = null; }}>
		<div class="relative flex flex-col max-w-[90vw] max-h-[90vh] rounded-lg border border-border bg-[#0f1117] shadow-2xl" role="presentation" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
			<!-- Header -->
			<div class="shrink-0 flex items-center justify-between px-4 py-2 border-b border-border">
				<span class="text-sm font-semibold text-white font-mono">{previewFile.name}{editing ? i18n.t('files.preview.editing') : ''}</span>
				<div class="flex items-center gap-2">
					{#if cat === 'text' && !isRoot && !inExternal}
						{#if editing}
							<Button size="xs" onclick={saveEdit} disabled={editSaving}>
								{editSaving ? i18n.t('files.preview.saving') : i18n.t('common.save')}
							</Button>
							<Button variant="ghost" size="xs" onclick={cancelEdit} disabled={editSaving} class="text-white hover:text-white/80">
								{i18n.t('common.cancel')}
							</Button>
						{:else}
							<button
								class="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
								onclick={startEdit}
								title={i18n.t('files.preview.editTitle')}>
								<Pencil size={12} /> {i18n.t('files.preview.edit')}
							</button>
						{/if}
					{/if}
					<a
						href={contentUrl(previewFile)}
						download={previewFile.name}
						class="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground transition-colors">
						<Download size={12} /> {i18n.t('files.download')}
					</a>
					<Button variant="ghost" size="xs" onclick={() => { if (!editing) previewFile = null; }} disabled={editing} class="text-white hover:text-white/80">
						{i18n.t('common.close')}
					</Button>
				</div>
			</div>

			<!-- Content -->
			<!-- Tall media properties must start at the scroll origin, not above it. -->
			<div class="flex-1 overflow-auto p-4 {cat === 'video' || cat === 'audio' ? 'min-h-0' : 'flex items-center justify-center min-h-[200px]'}">
				{#if cat === 'image'}
					{#if previewImageFailed}
						<!-- HEIC/HEIF arrive here today: the engine reads their capture date
						     but cannot decode them (no licence-compatible HEVC decoder), so an
						     <img> can only fail. Say so and offer the file, rather than
						     showing a broken image. -->
						<div class="text-center" role="status">
							<p class="text-sm text-muted-foreground">{i18n.t('files.preview.cannotPreview')}</p>
							<a
								class="mt-2 inline-block text-sm underline"
								href={contentUrl(previewFile)}
								download={previewFile.name}
							>
								{i18n.t('files.preview.download')}
							</a>
						</div>
					{:else}
						<img
							src={contentUrl(previewFile)}
							alt={previewFile.name}
							class="max-w-full max-h-[80vh] object-contain"
							onerror={() => (previewImageFailed = true)}
						/>
					{/if}
				{:else if cat === 'video' || cat === 'audio'}
					{#key contentUrl(previewFile)}
						<div class="dark w-[80vw] max-w-4xl text-foreground"><MediaPreview url={contentUrl(previewFile)} name={previewFile.name} mediaKind={cat} /></div>
					{/key}
				{:else if cat === 'pdf'}
					<iframe src={contentUrl(previewFile)} class="w-full h-[80vh]" title={previewFile.name}></iframe>
				{:else if cat === 'text'}
					{#if editing}
						<textarea
							bind:value={editBuffer}
							spellcheck="false"
							class="w-[80vw] max-w-3xl h-[70vh] resize-none rounded-md border border-input bg-background p-3 text-xs text-foreground font-mono"
							disabled={editSaving}
						></textarea>
					{:else}
						<pre class="w-full max-h-[80vh] overflow-auto text-xs text-success-foreground font-mono whitespace-pre-wrap p-4">{previewText || i18n.t('files.loading')}</pre>
					{/if}
				{/if}
			</div>
		</div>
	</div>
{/if}

<!-- Bulk delete confirm modal -->
{#if restoreConfirm}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
		<Card class="w-full max-w-md">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">{view.selection.selected.size === 1 ? i18n.t('files.restoreTitleOne') : i18n.t('files.restoreTitleMany', { count: view.selection.selected.size })}</h3>
				<p class="mb-4 text-sm text-muted-foreground">
					{view.selection.selected.size === 1 ? i18n.t('files.restoreBodyLeadOne') : i18n.t('files.restoreBodyLeadMany')}<span class="font-medium text-foreground">{i18n.t('files.restoreBodyDanger')}</span>{i18n.t('files.restoreBodyTail')}
				</p>
				<div class="flex gap-2">
					<Button onclick={runRestore}>{i18n.t('files.restoreAction', { count: view.selection.selected.size })}</Button>
					<Button variant="secondary" onclick={() => restoreConfirm = false}>{i18n.t('common.cancel')}</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

{#if bulkDeleteConfirm}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
		<Card class="w-full max-w-sm">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">{view.selection.selected.size === 1 ? i18n.t('files.bulkDeleteTitleOne') : i18n.t('files.bulkDeleteTitleMany', { count: view.selection.selected.size })}</h3>
				<p class="mb-4 text-sm text-muted-foreground">
					{i18n.t('files.bulkDeleteBody')}
				</p>
				<div class="flex gap-2">
					<Button variant="destructive" onclick={runBulkDelete}>{i18n.t('files.bulkDeleteAction', { count: view.selection.selected.size })}</Button>
					<Button variant="secondary" onclick={() => bulkDeleteConfirm = false}>{i18n.t('common.cancel')}</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

<!-- Recycle bin. A page-level list rather than a folder in the listing: the
     entries live inside `<mount>/.atnas-trash/`, which browsing and search both
     hide, and restoring needs the original path from the bin's metadata. -->
{#if trashOpen}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
		<Card class="flex max-h-[85vh] w-full max-w-2xl flex-col">
			<CardContent class="flex min-h-0 flex-col pt-6">
				<div class="mb-1 flex items-center justify-between gap-2">
					<h3 class="text-lg font-semibold">{i18n.t('files.trash.title')}</h3>
					<div class="flex items-center gap-2">
						<Button variant="outline" size="sm" onclick={loadTrash} disabled={trashLoading || trashBusy}>
							{i18n.t('common.reload')}
						</Button>
						<Button
							variant="destructive"
							size="sm"
							class="gap-1"
							onclick={() => (emptyTrashConfirm = true)}
							disabled={trashLoading || trashBusy || trashEntries.length === 0}>
							<Trash2 class="size-3.5" /> {i18n.t('files.trash.empty')}
						</Button>
					</div>
				</div>
				<p class="mb-3 text-xs text-muted-foreground">
					{i18n.t('files.trash.hint', { path: view.path ? `/${view.path}` : '/fs' })}
				</p>

				{#if trashEntries.length > 0 && !trashLoading}
					<div class="mb-3 flex flex-wrap items-center gap-2">
						<Button
							variant="ghost"
							size="sm"
							onclick={toggleAllTrash}
							disabled={trashBusy}>
							{trashAllSelected ? i18n.t('files.trash.clearSelection') : i18n.t('files.trash.selectAll')}
						</Button>
						{#if trashSelected.size > 0}
							<span class="text-xs text-muted-foreground" role="status">
								{i18n.t('files.trash.selectedCount', { count: trashSelected.size })}
							</span>
							<Button
								variant="outline"
								size="sm"
								class="gap-1"
								onclick={restoreSelectedTrash}
								disabled={trashBusy}>
								<RotateCcw class="size-3.5" /> {i18n.t('files.trash.restoreSelected')}
							</Button>
							<Button
								variant="destructive"
								size="sm"
								class="gap-1"
								onclick={askPurgeSelected}
								disabled={trashBusy}>
								<Trash2 class="size-3.5" /> {i18n.t('files.trash.deleteForeverSelected')}
							</Button>
						{/if}
					</div>
				{/if}

				{#if trashLoading}
					<p class="py-6 text-center text-sm text-muted-foreground" role="status">{i18n.t('files.trash.loading')}</p>
				{:else if trashError}
					<p class="mb-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{trashError}</p>
				{:else if trashEntries.length === 0}
					<p class="py-8 text-center text-sm text-muted-foreground">{i18n.t('files.trash.emptyState')}</p>
				{:else}
					<ul class="min-h-0 flex-1 divide-y divide-border overflow-auto" aria-label={i18n.t('files.trash.title')}>
						{#each trashEntries as entry (entry.id)}
							<li class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
								<Button
									variant="ghost"
									size="icon-sm"
									class="shrink-0"
									aria-pressed={trashSelected.has(entry.id)}
									aria-label={trashSelected.has(entry.id)
										? i18n.t('files.trash.deselectAria', { name: entry.name })
										: i18n.t('files.trash.selectAria', { name: entry.name })}
									onclick={() => toggleTrashEntry(entry.id)}
									disabled={trashBusy}>
									{#if trashSelected.has(entry.id)}
										<SquareCheck class="size-4" />
									{:else}
										<Square class="size-4" />
									{/if}
								</Button>
								<div class="flex min-w-0 flex-1 items-start gap-2">
									{#if entry.is_dir}
										<FolderOpen class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									{:else}
										<File class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									{/if}
									<div class="min-w-0">
										<div class="truncate text-sm font-medium">{entry.name}</div>
										<div class="truncate font-mono text-xs text-muted-foreground" title={entry.original_path}>{entry.original_path}</div>
										<div class="text-xs text-muted-foreground">
											{i18n.t('files.trash.deletedAt', { when: formatDate(entry.deleted_at) })}
											{#if entry.deleted_by}
												· {i18n.t('files.trash.deletedBy', { user: entry.deleted_by })}
											{/if}
										</div>
									</div>
								</div>
								<span class="shrink-0 text-xs tabular-nums text-muted-foreground">
									{entry.is_dir ? i18n.t('files.trash.kindFolder') : formatSize(entry.size)}
								</span>
								<Button
									size="sm"
									variant="outline"
									class="gap-1"
									onclick={() => restoreTrashEntry(entry)}
									disabled={trashBusy}
									aria-label={i18n.t('files.trash.restoreAria', { name: entry.name })}>
									<RotateCcw class="size-3.5" /> {i18n.t('files.restore')}
								</Button>
								<Button
									size="sm"
									variant="destructive"
									class="gap-1"
									onclick={() => askPurgeEntry(entry)}
									disabled={trashBusy}
									aria-label={i18n.t('files.trash.deleteForeverAria', { name: entry.name })}>
									<Trash2 class="size-3.5" /> {i18n.t('files.trash.deleteForever')}
								</Button>
							</li>
						{/each}
					</ul>
				{/if}

				{#if trashTruncated}
					<p class="mt-2 text-xs text-muted-foreground">{i18n.t('files.trash.truncated', { count: trashEntries.length })}</p>
				{/if}
				<div class="mt-4 flex justify-end">
					<Button variant="secondary" onclick={closeTrash}>{i18n.t('common.close')}</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

{#if emptyTrashConfirm}
	<div class="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm">
		<Card class="w-full max-w-sm">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">{i18n.t('files.trash.emptyTitle')}</h3>
				<p class="mb-4 text-sm text-muted-foreground">{i18n.t('files.trash.emptyBody')}</p>
				<div class="flex gap-2">
					<Button variant="destructive" onclick={emptyTrash} disabled={trashBusy}>{i18n.t('files.trash.emptyAction')}</Button>
					<Button variant="secondary" onclick={() => (emptyTrashConfirm = false)}>{i18n.t('common.cancel')}</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

<!-- Named "delete forever" confirmation: one row is named in the title, a
     view.selection is counted and listed. The body states that this is permanent. -->
{#if purgeConfirmation}
	<div class="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
		<Card class="w-full max-w-md">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">
					{i18n.t(purgeConfirmation.titleKey, purgeConfirmation.titleVars)}
				</h3>
				<p class="mb-3 text-sm text-muted-foreground">
					{i18n.t(purgeConfirmation.bodyKey, purgeConfirmation.bodyVars)}
				</p>
				{#if purgeConfirmation.ids.length > 1}
					<ul class="mb-4 max-h-40 overflow-auto rounded-md border border-border px-3 py-2 text-sm">
						{#each purgeConfirmation.shownNames as name, index (index)}
							<li class="truncate font-medium">{name}</li>
						{/each}
						{#if purgeConfirmation.hiddenCount > 0}
							<li class="text-xs text-muted-foreground">
								{i18n.t('files.trash.deleteForeverMore', { count: purgeConfirmation.hiddenCount })}
							</li>
						{/if}
					</ul>
				{/if}
				<div class="flex gap-2">
					<Button variant="destructive" onclick={runPurge} disabled={trashBusy}>
						{i18n.t('files.trash.deleteForeverAction')}
					</Button>
					<Button variant="secondary" onclick={() => (purgeConfirmation = null)}>
						{i18n.t('common.cancel')}
					</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

<!-- Copy / Move destination picker -->
<PathPicker
	open={pickerOpen}
	initialPath={view.path}
	title={pickerMode === 'copy'
		? (pickerTargets.length === 1 ? i18n.t('files.picker.copyOne') : i18n.t('files.picker.copyMany', { count: pickerTargets.length }))
		: (pickerTargets.length === 1 ? i18n.t('files.picker.moveOne') : i18n.t('files.picker.moveMany', { count: pickerTargets.length }))}
	onPick={runPickerAction}
	onClose={() => { pickerOpen = false; pickerTargets = []; }}
/>

<!-- Compress (ZIP) dialog. The destination is the folder being viewed, which
     the body states: the operator cannot see it from the name alone. -->
{#if archiveTargets.length > 0}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
		<Card class="w-full max-w-md">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">
					{archiveTargets.length === 1
						? i18n.t('files.archive.titleOne')
						: i18n.t('files.archive.titleMany', { count: archiveTargets.length })}
				</h3>
				<p class="mb-3 text-sm text-muted-foreground">{i18n.t('files.archive.body')}</p>
				<label for="files-archive-name-{instanceId}" class="text-sm font-medium">{i18n.t('files.archive.name')}</label>
				<Input
					id="files-archive-name-{instanceId}"
					bind:value={archiveName}
					class="mt-1 font-mono {requiredFieldCls(archiveProblem !== null, archiveTried)}"
					oninput={() => { archiveProblem = fileLeafProblem(archiveName); }}
					onkeydown={(e) => { if (e.key === 'Enter') startCompress(); if (e.key === 'Escape') closeCompress(); }} />
				{#if archiveTried && archiveProblem}
					<p class="mt-1 text-xs text-destructive-foreground" role="alert">
						{i18n.t(`files.batchRename.problem.${archiveProblem}`)}
					</p>
				{/if}
				{#if archiveError}
					<p class="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{archiveError}</p>
				{/if}
				<div class="mt-4 flex justify-end gap-2">
					<Button variant="secondary" onclick={closeCompress} disabled={archiveBusy}>{i18n.t('common.cancel')}</Button>
					<Button onclick={startCompress} disabled={archiveBusy}>
						{archiveBusy ? i18n.t('files.archive.starting') : i18n.t('files.archive.action')}
					</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

<!-- Extract dialog. Overwrite is a toggle rather than a checkbox so the state
     is one control with a visible pressed state on a phone too. -->
{#if extractTarget}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
		<Card class="w-full max-w-md">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">{i18n.t('files.extract.title')}</h3>
				<p class="mb-3 text-sm text-muted-foreground">
					{i18n.t('files.extract.body', { name: extractTarget.name })}
				</p>
				<Button
					variant={extractOverwrite ? 'secondary' : 'outline'}
					size="sm"
					class="gap-1"
					aria-pressed={extractOverwrite}
					onclick={() => (extractOverwrite = !extractOverwrite)}>
					{#if extractOverwrite}<Check size={14} />{/if}
					{i18n.t('files.extract.overwrite')}
				</Button>
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('files.extract.overwriteHint')}</p>
				{#if extractError}
					<p class="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{extractError}</p>
				{/if}
				<div class="mt-4 flex justify-end gap-2">
					<Button variant="secondary" onclick={() => (extractTarget = null)} disabled={extractBusy}>{i18n.t('common.cancel')}</Button>
					<Button onclick={startExtract} disabled={extractBusy}>
						{extractBusy ? i18n.t('files.extract.starting') : i18n.t('files.extract.action')}
					</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

<!-- Batch rename. The preview is always the engine's dry run, so what the rows
     say is exactly what the confirmation would do. It is the third surface moved
     onto `FileDialog` (the task book's "rename uses a Modal" covers the batch
     form too): same focus restore, same Escape ladder, same unsaved guard. -->
<FileDialog
	bind:open={batchOpen}
	title={batchRows.length === 1
		? i18n.t('files.batchRename.titleOne')
		: i18n.t('files.batchRename.titleMany', { count: batchRows.length })}
	description={i18n.t('files.batchRename.body')}
	class="max-h-[85vh] overflow-y-auto sm:max-w-2xl"
	showCloseButton={!batchApplying}
	onBeforeClose={() => batchRenameGuard.confirmClose()}
	onOpenChange={(next) => {
		if (!next) closeBatchRename();
	}}>
	<div class="min-h-0">
		<ul class="max-h-[55vh] divide-y divide-border overflow-auto">
			{#each batchRows as row, index (row.path)}
				{@const report = batchRowReport(index)}
				{@const local = batchLocalProblem(row)}
				<li class="grid grid-cols-1 gap-2 py-2 sm:grid-cols-[1fr_1fr_auto] sm:items-center">
					<div class="min-w-0">
						<div class="text-xs text-muted-foreground">{i18n.t('files.batchRename.columnOld')}</div>
						<div class="truncate font-mono text-sm" title={row.name}>{row.name}</div>
					</div>
					<div class="min-w-0">
						<label class="text-xs text-muted-foreground" for="files-batch-name-{instanceId}-{index}">
							{i18n.t('files.batchRename.columnNew')}
						</label>
						<Input
							id="files-batch-name-{instanceId}-{index}"
							bind:value={row.newName}
							class="font-mono {requiredFieldCls(!!local, true)}"
							oninput={scheduleBatchPreview} />
					</div>
					<div class="min-w-0 text-xs sm:text-right">
						{#if local}
							<span class="text-destructive-foreground">{local}</span>
						{:else if report}
							<span
								class={report.status === 'ok'
									? 'text-primary'
									: report.status === 'noop'
										? 'text-muted-foreground'
										: 'text-destructive-foreground'}>
								{batchRowStatus(index)}
							</span>
							{#if batchRowReason(index)}
								<div class="text-muted-foreground">{batchRowReason(index)}</div>
							{/if}
						{/if}
					</div>
				</li>
			{/each}
		</ul>
		<div class="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground" role="status">
			{#if batchPreviewing}
				<Loader2 size={13} class="animate-spin" /> {i18n.t('files.batchRename.previewing')}
			{:else if batchReport}
				{i18n.t('files.batchRename.summary', {
					ok: batchReport.summary.ok,
					noop: batchReport.summary.noop,
					invalid: batchReport.summary.invalid,
					conflict: batchReport.summary.conflict
				})}
			{:else}
				{i18n.t('files.batchRename.none')}
			{/if}
		</div>
		{#if batchError}
			<p class="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{batchError}</p>
		{/if}
	</div>
	{#snippet footer()}
		<Button variant="secondary" onclick={requestCloseBatchRename} disabled={batchApplying}>
			{i18n.t('common.cancel')}
		</Button>
		<Button onclick={applyBatchRename} disabled={!batchConfirmable}>
			{batchApplying
				? i18n.t('files.working')
				: i18n.t('files.batchRename.confirm', { count: batchRenamePlanCount(batchReport) })}
		</Button>
	{/snippet}
</FileDialog>

<!-- Properties DRAWER (A9). Opened from the row context menu's "Properties"
     entry; the permissions EDITOR stays its own dialog (the task book lists them
     separately), reachable from this panel's button and from the row menu. -->
<FilePropertiesDrawer
	entry={propertyEntry}
	stat={propStat}
	statLoading={propLoading}
	statError={propError}
	folderSize={propertyFolderSize}
	oncalcfoldersize={() => {
		if (propTarget) void calcFolderSize(propTarget);
	}}
	onopenpermissions={() => {
		const target = propTarget;
		closeProperties();
		if (target) void openPermissions(target);
	}}
	onclose={closeProperties} />

<!-- Row context menu. Rendered outside the listing region on purpose: an
     absolutely-positioned child of a table row is clipped by the scroll
     container, while a `fixed` panel placed here is not. It needs no portal
     root in `+layout.svelte` (and none is added) because nothing between this
     node and <body> establishes a fixed-position containing block. -->
{#if menu}
	<FileContextMenu
		x={menu.x}
		y={menu.y}
		items={menuItems}
		label={menuLabel}
		onPick={runMenuAction}
		onClose={closeMenu} />
{/if}

<style>
	/* ── mobile bottom action bar (below `lg` only) ─────────────────────
	   why this wrapper carries two rules: the page renders inside the
	   layout's scrolling <main>, which this workstream does not own, so
	   the space the fixed bar occupies is reserved here instead — at the
	   end of the page content, on the wrapper that holds every block the
	   user can scroll past. One variable drives both sides (the bar reads
	   it as its own height), so the reserved space can never fall short of
	   the bar. Above `lg` the media query stops matching and the bar's
	   `lg:hidden` removes it, leaving the desktop layout untouched. */
	.files-mobile-shell {
		--files-mobile-bar-height: 3.5rem;
	}

	@media (max-width: 1023.98px) {
		.files-mobile-shell-raised {
			padding-bottom: calc(var(--files-mobile-bar-height) + env(safe-area-inset-bottom));
		}
	}

	@media (hover: hover) and (pointer: fine) and (min-width: 768px) {
		.group .file-row-actions {
			opacity: 0;
		}

		.group:hover .file-row-actions,
		.group:focus-within .file-row-actions {
			opacity: 1;
		}
	}
</style>
