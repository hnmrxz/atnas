<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { getClient } from '$lib/client';
	import { formatBytes, formatFixed } from '$lib/format';
	import { isShareCollection } from '$lib/share-events';
	import { withToast, success as toastSuccess, error as toastError, errorMessage } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { readSubvolumeCompressionPolicy, readSubvolumeStoragePolicy, storagePolicyUpdate, type ErasureCodeSetting } from '$lib/subvolume-storage-policy';
	import type { Filesystem, Subvolume, SubvolumeDependents, Snapshot, SubvolumeType, NfsShare, SmbShare, IscsiTarget, NvmeofSubsystem, App, AppsStatus, VmStatus } from '$lib/types';
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import * as Dialog from '$lib/components/ui/dialog';
	import SortTh from '$lib/components/SortTh.svelte';
	import { Camera, Copy, Trash2, Pencil, Check, X, AlertTriangle, RotateCcw, History, Lock, LockOpen } from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let pageTab = $state<'subvolumes' | 'snapshots'>(
		typeof window !== 'undefined' && window.location.hash === '#snapshots' ? 'snapshots' : 'subvolumes'
	);

	let filesystems: Filesystem[] = $state([]);
	// Empty string = "All filesystems" overview (default). A non-empty value
	// narrows the list to that filesystem only. Switching is filtering, not
	// loading: every mounted FS is fetched on every refresh, so changing the
	// dropdown is instant.
	let selectedFs = $state('');
	// Filesystem picked in the create wizard. Must be a real FS name when the
	// user submits — overview mode doesn't know where to create otherwise.
	let newFilesystem = $state('');

	// Snapshots tab state
	let allSnapshots: Snapshot[] = $state([]);
	let snapshotsLoading = $state(false);
	let snapshotSearch = $state('');

	/**
	 * One snapshot lock, as `snapshot.lock.list` returns it.
	 *
	 * The engine refuses `snapshot.delete` and keeps the snapshot out of every
	 * retention plan while `active` is true, so this panel is where the operator
	 * can see *why* a delete would be refused, and when it stops being refused.
	 */
	type SnapshotLock = {
		filesystem: string;
		subvolume: string;
		snapshot: string;
		locked_until: number;
		reason?: string | null;
		active: boolean;
		remaining_seconds: number;
	};

	let snapshotLocks = $state<SnapshotLock[]>([]);
	let lockTarget = $state<Snapshot | null>(null);
	let lockDays = $state(30);
	let lockReason = $state('');
	let lockBusy = $state(false);
	let lockError = $state<string | null>(null);

	const lockId = (filesystem: string, subvolume: string, snapshot: string) =>
		`${filesystem}|${subvolume}|${snapshot}`;
	const lockBySnapshot = $derived(
		new Map(snapshotLocks.map((lock) => [lockId(lock.filesystem, lock.subvolume, lock.snapshot), lock]))
	);

	async function loadSnapshotLocks() {
		try {
			snapshotLocks = await client.call<SnapshotLock[]>('snapshot.lock.list', {});
		} catch {
			// A failed lock read must not hide the snapshot list. With no lock
			// known the delete button stays enabled and the engine still refuses
			// it, with the expiry in the message — the honest degradation.
			snapshotLocks = [];
		}
	}

	function lockFor(snap: Snapshot): SnapshotLock | undefined {
		return lockBySnapshot.get(lockId(snap.filesystem, snap.subvolume, snap.name));
	}

	function lockActive(snap: Snapshot): boolean {
		return lockFor(snap)?.active === true;
	}

	function formatLockUntil(lock: SnapshotLock): string {
		return new Date(lock.locked_until * 1000).toLocaleString();
	}

	function openLockDialog(snap: Snapshot) {
		lockTarget = snap;
		lockDays = 30;
		lockReason = '';
		lockError = null;
	}

	async function submitLock() {
		if (!lockTarget) return;
		lockBusy = true;
		lockError = null;
		try {
			const lock = await client.call<SnapshotLock>('snapshot.lock.set', {
				filesystem: lockTarget.filesystem,
				subvolume: lockTarget.subvolume,
				snapshot: lockTarget.name,
				duration_days: lockDays,
				reason: lockReason.trim() || undefined
			});
			lockTarget = null;
			await loadSnapshotLocks();
			toastSuccess(i18n.t('subvolumes.snapshotLock.lockedToast', { when: formatLockUntil(lock) }));
		} catch (e: unknown) {
			// The dialog stays open: a refused lock (past instant, an attempt to
			// shorten, a bad duration) is something the operator must fix here,
			// not read as a toast that already closed the form.
			lockError = errorMessage(e);
		}
		lockBusy = false;
	}

	async function releaseLock(snap: Snapshot) {
		if (!await confirm(i18n.t('subvolumes.snapshotLock.releaseConfirm', { name: snap.name }))) return;
		try {
			await client.call('snapshot.lock.release', {
				filesystem: snap.filesystem,
				subvolume: snap.subvolume,
				snapshot: snap.name
			});
			await loadSnapshotLocks();
			toastSuccess(i18n.t('subvolumes.snapshotLock.releasedToast'));
		} catch (e: unknown) {
			toastError(i18n.t('subvolumes.snapshotLock.releaseFailed', { error: errorMessage(e) }));
		}
	}

	async function loadSnapshots() {
		const mounted = filesystems.filter(p => p.mounted);
		if (mounted.length === 0) {
			allSnapshots = [];
			return;
		}
		snapshotsLoading = true;
		try {
			const results = await Promise.all(
				mounted.map(fs =>
					client.call<Snapshot[]>('snapshot.list', { filesystem: fs.name }).catch(() => [])
				)
			);
			allSnapshots = results.flat();
		} catch {
			allSnapshots = [];
		}
		snapshotsLoading = false;
		await loadSnapshotLocks();
	}

	const filteredSnapshots = $derived.by(() => {
		let snaps = allSnapshots;
		if (selectedFs) snaps = snaps.filter(s => s.filesystem === selectedFs);
		if (snapshotSearch.trim()) {
			const q = snapshotSearch.toLowerCase();
			snaps = snaps.filter(s =>
				s.name.toLowerCase().includes(q) ||
				s.subvolume.toLowerCase().includes(q)
			);
		}
		return snaps;
	});

	function switchToSubvolumeAndExpand(filesystem: string, subvolumeName: string) {
		pageTab = 'subvolumes';
		history.replaceState(null, '', '#subvolumes');
		const sv = subvolumes.find(s => s.filesystem === filesystem && s.name === subvolumeName);
		if (sv) {
			openDetail(sv);
		}
	}

	async function deleteSnapshotFromTab(filesystem: string, subvolume: string, snap: string) {
		if (!await confirm(i18n.t('subvolumes.confirmDeleteSnapshot', { name: snap }))) return;
		await withToast(
			() => client.call('snapshot.delete', {
				filesystem,
				subvolume,
				name: snap,
			}),
			i18n.t('subvolumes.snapshotDeleted', { name: snap })
		);
		await loadSnapshots();
		await refresh();
	}
	let subvolumes: Subvolume[] = $state([]);
	let loading = $state(true);
	/** fs.list failure on load; shown with a retry instead of an empty state. */
	let fsListError = $state<string | null>(null);

	let wizardStep: 0 | 1 | 2 | 3 = $state(0); // 0=hidden
	let newName = $state('');
	/** Per-form "tried" flags. Amber required-field decoration is gated
	 * on these so each form opens clean and only flags missing fields
	 * after the operator clicks the submit / next button at least once. */
	let createTried = $state(false);
	let snapTried = $state(false);
	let cloneTried = $state(false);
	let newType: SubvolumeType = $state('filesystem');
	let newVolsize = $state('');
	let newCompression = $state('');
	let newForegroundTarget = $state('');
	let newBackgroundTarget = $state('');
	let newPromoteTarget = $state('');
	let newMetadataTarget = $state('');
	let newDataReplicas = $state('');
	let newComments = $state('');
	let newDirectIo = $state(false);
	let showAdvancedStorage = $state(false);

	const WIZARD_STEPS: [string, string][] = [
		['1', 'subvolumes.stepBasic'],
		['2', 'subvolumes.stepStorage'],
		['3', 'subvolumes.stepReview'],
	];

	/** Reset every wizard field to its declared default. One source of
	 * truth keeps the open-wizard path and the post-create cleanup
	 * from drifting — the original `openWizard` only reset 6 fields
	 * while the post-create block reset 11, so target-label fields
	 * persisted across re-opens until this consolidation. */
	function resetCreateForm() {
		newName = '';
		newType = 'filesystem';
		newVolsize = '';
		newCompression = '';
		newForegroundTarget = '';
		newBackgroundTarget = '';
		newPromoteTarget = '';
		newMetadataTarget = '';
		newDataReplicas = '';
		newComments = '';
		newDirectIo = false;
		showAdvancedStorage = false;
	}

	function openWizard() {
		wizardStep = 1;
		resetCreateForm();
		// Default the wizard's FS picker to the active filter (if any),
		// otherwise the first mounted FS so the user can hit Next
		// immediately on single-FS setups.
		const mounted = filesystems.filter(p => p.mounted);
		if (selectedFs && mounted.some(fs => fs.name === selectedFs)) {
			newFilesystem = selectedFs;
		} else if (mounted.length > 0) {
			newFilesystem = mounted[0].name;
		} else {
			newFilesystem = '';
		}
	}

	// Snapshot / clone dialogs carry the source subvolume (not just its name)
	// so the actions know which filesystem to operate on once the overview
	// view can mix subvolumes from multiple filesystems.
	interface SnapSource { filesystem: string; name: string }
	interface CloneSource { filesystem: string; name: string; snapshot?: string }
	let showSnap = $state<SnapSource | null>(null);
	let snapName = $state('');
	let showClone = $state<CloneSource | null>(null);
	let cloneName = $state('');
	let showResize = $state(false);
	let resizeValue = $state('');

	async function resizeSubvolume() {
		if (!detailSv || !resizeValue) return;
		const bytes = parseFloat(resizeValue) * 1073741824;
		const target = detailSv;
		await withToast(
			() => client.call('subvolume.resize', { filesystem: target.filesystem, name: target.name, volsize_bytes: bytes }),
			i18n.t(target.subvolume_type === 'block' ? 'subvolumes.volumeUpdated' : 'subvolumes.quotaUpdated', { size: resizeValue })
		);
		showResize = false;
		resizeValue = '';
		await refresh();
		const updated = subvolumes.find(sv => sv.filesystem === target.filesystem && sv.name === target.name);
		if (updated) detailSv = updated;
	}

	// Inline expanded detail
	let expandedName = $state<string | null>(null);
	let detailSv = $state<Subvolume | null>(null);
	let detailSnapshots = $state<Snapshot[]>([]);
	let nestedSubvolumes = $state<string[]>([]);
	let detailTab = $state<'info' | 'snapshots' | 'shares' | 'browse' | 'properties'>('info');

	// Inline editing
	let editingField = $state<'compression' | 'comments' | null>(null);
	let editValue = $state('');
	let storagePolicySv = $state<Subvolume | null>(null);
	let editDataReplicas = $state('');
	let editErasureCode = $state<ErasureCodeSetting>('inherit');
	let originalStoragePolicy = $state<ReturnType<typeof readSubvolumeStoragePolicy> | null>(null);

	function startEdit(field: 'compression' | 'comments') {
		editingField = field;
		editValue = field === 'compression'
			? (detailSv ? compressionPolicyFor(detailSv).compression : '')
			: (detailSv?.comments ?? '');
	}

	async function saveEdit() {
		if (!detailSv || !editingField) return;
		const target = detailSv;
		const params: Record<string, string> = {
			filesystem: target.filesystem,
			name: target.name,
		};
		params[editingField] = editingField === 'compression' && editValue === '' ? 'inherit' : editValue;
		const ok = await withToast(
			() => client.call('subvolume.update', params),
			i18n.t(editingField === 'compression' ? 'subvolumes.compressionUpdated' : 'subvolumes.commentsUpdated')
		);
		if (ok !== undefined) {
			editingField = null;
			await refresh();
			const updated = subvolumes.find(sv => sv.filesystem === target.filesystem && sv.name === target.name);
			if (updated) detailSv = updated;
		}
	}

	function cancelEdit() {
		editingField = null;
	}

	function filesystemOptionsFor(sv: Subvolume | null) {
		return sv ? filesystems.find(fs => fs.name === sv.filesystem)?.options : undefined;
	}

	function storagePolicyFor(sv: Subvolume) {
		return readSubvolumeStoragePolicy(
			sv.bcachefs_options,
			sv.bcachefs_overrides,
			sv.bcachefs_inherited_options,
			filesystemOptionsFor(sv),
		);
	}

	function compressionPolicyFor(sv: Subvolume) {
		return readSubvolumeCompressionPolicy(
			sv.bcachefs_options,
			sv.bcachefs_overrides,
			sv.bcachefs_inherited_options,
			filesystemOptionsFor(sv),
		);
	}

	function openStoragePolicy(sv: Subvolume) {
		const policy = storagePolicyFor(sv);
		storagePolicySv = sv;
		originalStoragePolicy = policy;
		editDataReplicas = policy.dataReplicas;
		editErasureCode = policy.erasureCode;
	}

	const editedEffectiveDataReplicas = $derived.by(() => {
		if (editDataReplicas) return Number.parseInt(editDataReplicas, 10);
		return storagePolicySv ? storagePolicyFor(storagePolicySv).configuredInheritedDataReplicas : 1;
	});
	const editedErasureCodeEnabled = $derived.by(() => {
		if (editErasureCode === 'enabled') return true;
		if (editErasureCode === 'disabled') return false;
		return storagePolicySv ? storagePolicyFor(storagePolicySv).configuredInheritedErasureCode : false;
	});
	const invalidErasureCodePolicy = $derived(
		editedErasureCodeEnabled && (editedEffectiveDataReplicas < 2 || editedEffectiveDataReplicas > 3)
	);

	async function saveStoragePolicy() {
		if (!storagePolicySv) return;
		const target = storagePolicySv;
		const update = storagePolicyUpdate(editDataReplicas, editErasureCode, originalStoragePolicy ?? undefined);
		if (Object.keys(update).length === 0) {
			storagePolicySv = null;
			return;
		}
		if (invalidErasureCodePolicy) return;
		const ok = await withToast(
			() => client.call('subvolume.update', {
				filesystem: target.filesystem,
				name: target.name,
				...update,
			}),
			i18n.t('subvolumes.storagePolicyUpdated')
		);
		if (ok !== undefined) {
			storagePolicySv = null;
			await refresh();
			const updated = subvolumes.find(sv => sv.filesystem === target.filesystem && sv.name === target.name);
			if (updated) detailSv = updated;
		}
	}

	// Consumers linked to the detail subvolume
	interface LinkedShares {
		nfs: NfsShare[];
		smb: SmbShare[];
		iscsi: IscsiTarget[];
		nvmeof: NvmeofSubsystem[];
		apps: App[];
		vms: VmStatus[];
	}
	let detailShares = $state<LinkedShares>({ nfs: [], smb: [], iscsi: [], nvmeof: [], apps: [], vms: [] });
	// All consumers loaded once at page level so the overview usage column
	// and each detail panel can index them without re-fetching.  Shares,
	// VMs and the apps roster + apps.storage_path all live here.
	let allNfs: NfsShare[] = $state([]);
	let allSmb: SmbShare[] = $state([]);
	let allIscsi: IscsiTarget[] = $state([]);
	let allNvmeof: NvmeofSubsystem[] = $state([]);
	let allVms: VmStatus[] = $state([]);
	let allApps: App[] = $state([]);
	let appsStoragePath: string | null = $state(null);
	let appdataStoragePath: string | null = $state(null);
	/** Engine-computed per-subvolume usage. Source of truth for the
	 * Usage column — see `subvolume.list_dependents` in
	 * atnas-engine/src/subvolume_dependents.rs. The local consumer
	 * lists above (allNfs/allSmb/...) are kept for the detail pane,
	 * which still wants full entity objects for drilldown, but
	 * counts/names in the table proper come from this server-side
	 * compute. Keyed by subvolume path for O(1) lookup per row. */
	let dependentsByPath = $state(new Map<string, SubvolumeDependents>());
	let sharesLoadGeneration = 0;

	async function loadShares() {
		const generation = ++sharesLoadGeneration;
		const [nfs, smb, iscsi, nvmeof, vms, appsList, appsStat, deps] = await Promise.allSettled([
			client.call<NfsShare[]>('share.nfs.list'),
			client.call<SmbShare[]>('share.smb.list'),
			client.call<IscsiTarget[]>('share.iscsi.list'),
			client.call<NvmeofSubsystem[]>('share.nvmeof.list'),
			client.call<VmStatus[]>('vm.list'),
			client.call<App[]>('apps.list'),
			client.call<AppsStatus>('apps.status'),
			client.call<SubvolumeDependents[]>('subvolume.list_dependents'),
		]);
		if (generation !== sharesLoadGeneration) return;
		allNfs = nfs.status === 'fulfilled' ? nfs.value : [];
		allSmb = smb.status === 'fulfilled' ? smb.value : [];
		allIscsi = iscsi.status === 'fulfilled' ? iscsi.value : [];
		allNvmeof = nvmeof.status === 'fulfilled' ? nvmeof.value : [];
		allVms = vms.status === 'fulfilled' ? vms.value : [];
		allApps = appsList.status === 'fulfilled' ? appsList.value : [];
		appsStoragePath = appsStat.status === 'fulfilled' ? (appsStat.value.storage_path ?? null) : null;
		appdataStoragePath = appsStat.status === 'fulfilled' ? (appsStat.value.appdata_path ?? null) : null;
		const next = new Map<string, SubvolumeDependents>();
		if (deps.status === 'fulfilled') {
			for (const d of deps.value) next.set(d.path, d);
		}
		dependentsByPath = next;
	}

	// Tree: find parent chain and children for the selected subvolume
	const detailParentChain = $derived.by((): string[] => {
		if (!detailSv) return [];
		const chain: string[] = [];
		let current = detailSv.parent;
		const seen = new Set<string>();
		const fs = detailSv.filesystem;
		while (current && !seen.has(current)) {
			seen.add(current);
			chain.unshift(current);
			const parentSv = subvolumes.find(sv => sv.filesystem === fs && sv.name === current);
			current = parentSv?.parent ?? null;
		}
		return chain;
	});

	const detailChildren = $derived.by((): { name: string; type: 'clone' | 'snapshot' }[] => {
		if (!detailSv) return [];
		const result: { name: string; type: 'clone' | 'snapshot' }[] = [];
		// Writable clones: subvolumes whose parent is this subvolume.
		// Scope to the same filesystem — clones and parents always share one.
		for (const sv of subvolumes) {
			if (sv.filesystem === detailSv.filesystem && sv.parent === detailSv.name) {
				result.push({ name: sv.name, type: 'clone' });
			}
		}
		// Read-only snapshots
		for (const snap of detailSv.snapshots) {
			result.push({ name: snap, type: 'snapshot' });
		}
		return result;
	});

	const detailShareCount = $derived(
		detailShares.nfs.length + detailShares.smb.length +
		detailShares.iscsi.length + detailShares.nvmeof.length +
		detailShares.apps.length + detailShares.vms.length
	);

	function svKey(sv: { filesystem: string; name: string }): string {
		return `${sv.filesystem}|${sv.name}`;
	}

	async function openDetail(sv: Subvolume) {
		const key = svKey(sv);
		if (expandedName === key) {
			expandedName = null;
			detailSv = null;
			return;
		}
		expandedName = key;
		detailSv = sv;
		detailTab = 'info';
		detailSnapshots = [];
		nestedSubvolumes = [];
		detailShares = { nfs: [], smb: [], iscsi: [], nvmeof: [], apps: [], vms: [] };

		// Snapshots and children are per-FS API calls; share lists are
		// page-level state (loadShares) so we just index them here.
		const [snapResult, childrenResult] = await Promise.allSettled([
			client.call<Snapshot[]>('snapshot.list', { filesystem: sv.filesystem }),
			client.call<string[]>('subvolume.children', { filesystem: sv.filesystem, name: sv.name }),
		]);

		if (snapResult.status === 'fulfilled') {
			detailSnapshots = snapResult.value.filter(s => s.subvolume === sv.name);
		}

		const svPath = sv.path;
		const blockDev = sv.block_device;

		detailShares = {
			nfs: allNfs.filter(s => s.path === svPath),
			smb: allSmb.filter(s => s.path === svPath),
			iscsi: allIscsi.filter(t =>
				blockDev != null && t.luns.some(l => l.backstore_path === blockDev)),
			nvmeof: allNvmeof.filter(sub =>
				blockDev != null && sub.namespaces.some(ns => ns.device_path === blockDev)),
			apps: appsStoragePath && pathIsUnder(appsStoragePath, svPath) ? allApps : [],
			vms: allVms.filter(vm =>
				vm.disks.some(d =>
					(blockDev != null && d.path === blockDev) || pathIsUnder(d.path, svPath)
				)
			),
		};

		if (childrenResult.status === 'fulfilled') {
			nestedSubvolumes = childrenResult.value;
		}
	}

	function closeDetail() {
		expandedName = null;
		detailSv = null;
	}

	const client = getClient();

	function handleEvent(_: string, params: unknown) {
		const p = params as { collection?: string };
		if (p?.collection === 'subvolume' || p?.collection === 'snapshot') {
			void refresh();
			if (pageTab === 'snapshots') void loadSnapshots();
		}
		// Share changes invalidate the usage column — reload so the badges stay accurate.
		if (isShareCollection(p?.collection)) {
			void loadShares();
		}
	}

	function handleReconnect() {
		void refresh();
		void loadShares();
		if (pageTab === 'snapshots') void loadSnapshots();
	}

	onMount(async () => {
		client.onEvent(handleEvent);
		client.onReconnect(handleReconnect);
		await loadPage();
	});

	async function loadPage() {
		loading = true;
		try {
			filesystems = await client.call<Filesystem[]>('fs.list');
			fsListError = null;
		} catch (e: unknown) {
			fsListError = e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e);
			loading = false;
			return;
		}
		const mounted = filesystems.filter(p => p.mounted);
		if (mounted.length > 0) {
			await Promise.all([refresh(), loadShares()]);
			if (pageTab === 'snapshots') await loadSnapshots();
		}
		loading = false;
	}

	onDestroy(() => {
		client.offEvent(handleEvent);
		client.offReconnect(handleReconnect);
	});

	async function refresh() {
		const mounted = filesystems.filter(p => p.mounted);
		if (mounted.length === 0) {
			subvolumes = [];
			return;
		}
		await withToast(async () => {
			const results = await Promise.all(
				mounted.map(fs =>
					client.call<Subvolume[]>('subvolume.list', { filesystem: fs.name }).catch(() => [])
				)
			);
			subvolumes = results.flat();
		});
	}

	// Changing the filter is pure filtering — the underlying data is already
	// loaded for every mounted filesystem. Just keep the snapshots tab in
	// sync if it's the active tab (its derived filter does the rest).
	function selectFs(name: string) {
		selectedFs = name;
	}

	async function createSubvolume() {
		if (!newName || !newFilesystem) return;
		if (newType === 'block' && !newVolsize) return;

		const params: Record<string, unknown> = {
			filesystem: newFilesystem,
			name: newName,
			subvolume_type: newType,
		};
		if (newVolsize) {
			params.volsize_bytes = parseFloat(newVolsize) * 1073741824;
		}
		if (newCompression) params.compression = newCompression;
		if (newForegroundTarget) params.foreground_target = newForegroundTarget;
		if (newBackgroundTarget) params.background_target = newBackgroundTarget;
		if (newPromoteTarget) params.promote_target = newPromoteTarget;
		if (newMetadataTarget) params.metadata_target = newMetadataTarget;
		if (newDataReplicas) params.data_replicas = parseInt(newDataReplicas, 10);
		if (newComments) params.comments = newComments;
		if (newDirectIo) params.direct_io = true;

		const ok = await withToast(
			() => client.call('subvolume.create', params),
			i18n.t('subvolumes.created', { name: newName })
		);
		if (ok !== undefined) {
			wizardStep = 0;
			resetCreateForm();
			await refresh();
		}
	}

	function systemSubvolumeNote(name: string): string | null {
		return name === 'vms' ? i18n.t('subvolumes.systemVms') : null;
	}

	// Delete-with-cascade dialog state. The current confirm() helper
	// only renders a text body, which can't express the structured
	// "these four shares will be removed too" / "these three things
	// you have to clean up first" branching that a real cascade needs.
	let deleteSv: Subvolume | null = $state(null);
	let deleteChildren: string[] = $state([]);
	let deleteDeps: SubvolumeDependents | null = $state(null);
	let cascadeRunning = $state(false);
	let cascadeStatus = $state('');

	/** Dependents we can safely delete on the user's behalf in response
	 * to "delete the subvolume." Each entry maps the human-readable
	 * label shown in the dialog onto the `share.<svc>.delete` RPC and
	 * the entity ID to pass it. NFS/SMB/iSCSI/NVMe-oF are pure config
	 * removals — no data loss outside the subvolume itself, which is
	 * about to go anyway. */
	type CascadableDep = { kind: 'nfs' | 'smb' | 'iscsi' | 'nvmeof'; label: string; id: string };

	const cascadableDeps = $derived.by((): CascadableDep[] => {
		if (!deleteDeps) return [];
		const out: CascadableDep[] = [];
		// dependents stores SmbShare.name (not id) and IscsiTarget.iqn /
		// NvmeofSubsystem.nqn — look up the id via the per-service list
		// so we can pass the right thing to the delete RPC.
		for (const id of deleteDeps.nfs_shares) {
			const s = allNfs.find(x => x.id === id);
			out.push({ kind: 'nfs', label: i18n.t('subvolumes.depNfs', { path: s?.path ?? id }), id });
		}
		for (const name of deleteDeps.smb_shares) {
			const s = allSmb.find(x => x.name === name);
			if (s) out.push({ kind: 'smb', label: i18n.t('subvolumes.depSmb', { name }), id: s.id });
		}
		for (const iqn of deleteDeps.iscsi_targets) {
			const t = allIscsi.find(x => x.iqn === iqn);
			if (t) out.push({ kind: 'iscsi', label: i18n.t('subvolumes.depIscsi', { iqn }), id: t.id });
		}
		for (const nqn of deleteDeps.nvmeof_subsystems) {
			const s = allNvmeof.find(x => x.nqn === nqn);
			if (s) out.push({ kind: 'nvmeof', label: i18n.t('subvolumes.depNvmeof', { nqn }), id: s.id });
		}
		return out;
	});

	/** Dependents that the user has to remove manually before the
	 * subvolume can go. Apps/VMs/backups all imply non-trivial
	 * lifecycles we shouldn't tear down implicitly from a Delete
	 * Subvolume click. */
	const blockingDeps = $derived.by((): { label: string; route?: string }[] => {
		const out: { label: string; route?: string }[] = [];
		for (const child of deleteChildren) out.push({ label: i18n.t('subvolumes.blockNested', { name: child }) });
		if (!deleteDeps) return out;
		for (const role of deleteDeps.apps_storage) out.push({ label: i18n.t('subvolumes.blockAppsStorage', { role }), route: '/apps' });
		for (const v of deleteDeps.vms) out.push({ label: i18n.t('subvolumes.blockVm', { name: v }), route: '/vms' });
		for (const a of deleteDeps.apps) out.push({ label: i18n.t('subvolumes.blockApp', { name: a }), route: '/apps' });
		for (const b of deleteDeps.backup_jobs) out.push({ label: i18n.t('subvolumes.blockBackup', { name: b }), route: '/backups' });
		for (const error of deleteDeps.state_errors) out.push({ label: i18n.t('subvolumes.blockStateError', { error }) });
		return out;
	});

	async function deleteSubvolume(sv: Subvolume) {
		// Look up child subvolumes synchronously into the dialog state
		// so the body renders the full impact before any destructive
		// action is taken.
		let children: string[] = [];
		try { children = await client.call<string[]>('subvolume.children', { filesystem: sv.filesystem, name: sv.name }); } catch {}
		deleteSv = sv;
		deleteChildren = children;
		deleteDeps = dependentsByPath.get(sv.path) ?? null;
	}

	function cancelDelete() {
		if (cascadeRunning) return;
		deleteSv = null;
		deleteChildren = [];
		deleteDeps = null;
		cascadeStatus = '';
	}

	async function runDelete() {
		if (!deleteSv) return;
		const sv = deleteSv;
		cascadeRunning = true;
		try {
			// Walk cascadable dependents first. Order doesn't strictly
			// matter for the four service types (none nest into each
			// other) but iSCSI/NVMe-oF first feels right because they
			// hold the loop device open — clearing them first means the
			// subvolume.delete that follows runs against an idle device.
			const deps = cascadableDeps;
			for (let i = 0; i < deps.length; i++) {
				const d = deps[i];
				cascadeStatus = i18n.t('subvolumes.cascadeRemoving', { label: d.label, index: i + 1, total: deps.length });
				const rpc = `share.${d.kind}.delete`;
				try {
					await client.call(rpc, { id: d.id });
				} catch (e) {
					alert(i18n.t('subvolumes.cascadeFailed', { label: d.label, error: e instanceof Error ? e.message : String(e) }));
					return;
				}
			}
			cascadeStatus = i18n.t('subvolumes.cascadeDeleting');
			const ok = await withToast(
				() => client.call('subvolume.delete', { filesystem: sv.filesystem, name: sv.name }),
				i18n.t('subvolumes.deleted', { name: sv.name })
			);
			if (ok === undefined) return;
			deleteSv = null;
			deleteChildren = [];
			deleteDeps = null;
			await refresh();
		} finally {
			cascadeRunning = false;
			cascadeStatus = '';
		}
	}

	async function attachSubvolume(sv: Subvolume) {
		await withToast(
			() => client.call('subvolume.attach', { filesystem: sv.filesystem, name: sv.name }),
			i18n.t('subvolumes.loopAttached', { name: sv.name })
		);
		await refresh();
	}

	async function detachSubvolume(sv: Subvolume) {
		if (!await confirm(i18n.t('subvolumes.detachConfirm', { name: sv.name }), i18n.t('subvolumes.detachBody'))) return;
		await withToast(
			() => client.call('subvolume.detach', { filesystem: sv.filesystem, name: sv.name }),
			i18n.t('subvolumes.loopDetached', { name: sv.name })
		);
		await refresh();
	}

	async function createSnapshot() {
		if (!showSnap) return;
		if (!snapName) { snapTried = true; return; }
		snapTried = false;
		const src = showSnap;
		const ok = await withToast(
			() => client.call('snapshot.create', {
				filesystem: src.filesystem,
				subvolume: src.name,
				name: snapName,
				read_only: true,
			}),
			i18n.t('subvolumes.snapshotCreated', { name: snapName })
		);
		if (ok !== undefined) {
			showSnap = null;
			snapName = '';
			snapTried = false;
		}
		await refresh();
		// Update detail view so tab count reflects the new snapshot
		if (detailSv) {
			const updated = subvolumes.find(sv => sv.filesystem === detailSv!.filesystem && sv.name === detailSv!.name);
			if (updated) detailSv = updated;
		}
	}

	async function cloneSubvolume() {
		if (!showClone) return;
		if (!cloneName) { cloneTried = true; return; }
		cloneTried = false;
		const src = showClone;
		const ok = src.snapshot
			? await withToast(() =>
				client.call('snapshot.clone', {
					filesystem: src.filesystem,
					subvolume: src.name,
					snapshot: src.snapshot,
					new_name: cloneName,
				}),
				i18n.t('subvolumes.cloneCreatedFromSnapshot', { name: cloneName }))
			: await withToast(
				() => client.call('subvolume.clone', {
					filesystem: src.filesystem,
					name: src.name,
					new_name: cloneName,
				}),
				i18n.t('subvolumes.cloneCreated', { name: cloneName })
			);
		if (ok !== undefined) {
			showClone = null;
			cloneName = '';
			cloneTried = false;
			await refresh();
			// Reopen detail if we cloned the detail subvolume
			if (detailSv) {
				const updated = subvolumes.find(sv => sv.filesystem === detailSv!.filesystem && sv.name === detailSv!.name);
				if (updated) openDetail(updated);
			}
		}
	}

	async function deleteSnapshot(sv: Subvolume, snap: string) {
		if (!await confirm(i18n.t('subvolumes.confirmDeleteSnapshot', { name: snap }))) return;
		await withToast(
			() => client.call('snapshot.delete', {
				filesystem: sv.filesystem,
				subvolume: sv.name,
				name: snap,
			}),
			i18n.t('subvolumes.snapshotDeleted', { name: snap })
		);
		await refresh();
		if (detailSv) {
			const updated = subvolumes.find(s => s.filesystem === detailSv!.filesystem && s.name === detailSv!.name);
			if (updated) detailSv = updated;
		}
	}

	async function rollbackSnapshot(sv: Subvolume, snap: string) {
		if (!await confirm(
			i18n.t('subvolumes.rollbackConfirm', { name: sv.name, snapshot: snap }),
			i18n.t('subvolumes.rollbackBody', { snapshot: snap })
		)) return;
		await withToast(
			// Long timeout — quiescing a VM can take up to ~60s.
			() => client.call('snapshot.rollback', {
				filesystem: sv.filesystem,
				subvolume: sv.name,
				snapshot: snap,
			}, 300_000),
			i18n.t('subvolumes.rollbackDone', { name: sv.name })
		);
		await loadSnapshots();
		await refresh();
		if (detailSv) {
			const updated = subvolumes.find(s => s.filesystem === detailSv!.filesystem && s.name === detailSv!.name);
			if (updated) detailSv = updated;
		}
	}

	const mountedFilesystems = $derived(filesystems.filter(p => p.mounted));

	// Per-subvolume usage tally: what shares / apps / VMs reference it.
	// Keyed by `fs|name`. Recomputed whenever subvolumes or consumers
	// change.  `system` is the hint string from systemSubvolumeNote() — only
	// shown when there's no live consumer (otherwise the live count is
	// the more useful signal).
	interface SubvolumeUsage {
		system: string | null;     // systemSubvolumeNote() description, or null
		nfs: number;
		smb: number;
		iscsi: number;
		nvmeof: number;
		apps: number;
		vms: number;
		backups: number;
	}
	// Counts come from `subvolume.list_dependents` (engine-side, matches
	// `fs.dependents` patterns including longest-prefix path attribution
	// for nested subvolumes). The `system` badge combines reserved layouts
	// with the currently configured Apps paths.
	const subvolumeUsage = $derived.by(() => {
		const out = new Map<string, SubvolumeUsage>();
		for (const sv of subvolumes) {
			const d = dependentsByPath.get(sv.path);
			out.set(svKey(sv), {
				system: sv.path === appsStoragePath
					? i18n.t('subvolumes.usageAppsStorage')
					: sv.path === appdataStoragePath
						? i18n.t('subvolumes.usageAppdata')
						: systemSubvolumeNote(sv.name),
				nfs: d?.nfs_shares.length ?? 0,
				smb: d?.smb_shares.length ?? 0,
				iscsi: d?.iscsi_targets.length ?? 0,
				nvmeof: d?.nvmeof_subsystems.length ?? 0,
				apps: d?.apps.length ?? 0,
				vms: d?.vms.length ?? 0,
				backups: d?.backup_jobs.length ?? 0,
			});
		}
		return out;
	});

	// True when `path` is either exactly `root` or sits below it
	// (`root/...`).  Used to decide whether a consumer's mount point
	// falls inside a given subvolume.
	function pathIsUnder(path: string, root: string): boolean {
		return path === root || path.startsWith(root.endsWith('/') ? root : root + '/');
	}

	function usageFor(sv: Subvolume): SubvolumeUsage {
		return subvolumeUsage.get(svKey(sv)) ?? { system: null, nfs: 0, smb: 0, iscsi: 0, nvmeof: 0, apps: 0, vms: 0, backups: 0 };
	}

	// Pick a ceiling to scale the disk-usage bar against:
	// - block subvolumes: the configured volsize is the hard cap
	// - filesystem subvolumes with a quota: that quota
	// - filesystem subvolumes without a quota: filesystem total — the bar
	//   then reads as "% of FS occupied by this subvolume", which is the
	//   only meaningful denominator we have
	function sizeDisplay(sv: Subvolume): { used: number | null; ceiling: number | null; source: 'volsize' | 'quota' | 'filesystem' | null } {
		if (sv.subvolume_type === 'block') {
			return { used: sv.used_bytes, ceiling: sv.volsize_bytes, source: sv.volsize_bytes ? 'volsize' : null };
		}
		if (sv.quota_bytes != null) {
			return { used: sv.used_bytes, ceiling: sv.quota_bytes, source: 'quota' };
		}
		const fsTotal = filesystems.find(f => f.name === sv.filesystem)?.total_bytes ?? null;
		return { used: sv.used_bytes, ceiling: fsTotal && fsTotal > 0 ? fsTotal : null, source: fsTotal && fsTotal > 0 ? 'filesystem' : null };
	}

	// Unique device labels from the filesystem chosen in the create wizard
	// (for tiering dropdowns). Tracks `newFilesystem`, not the page filter,
	// so the wizard reflects the FS the user is creating in.
	const deviceLabels = $derived(() => {
		const fs = filesystems.find(f => f.name === newFilesystem);
		if (!fs) return [];
		const labels = fs.devices.map(d => d.label).filter((l): l is string => !!l);
		return [...new Set(labels)].sort();
	});

	// Filesystem-level defaults so "Inherit" options can show what they'll
	// actually resolve to. Same target as deviceLabels — the FS the wizard
	// will create the subvolume in, not whatever the page filter shows.
	const fsDefaults = $derived(() =>
		filesystems.find(f => f.name === newFilesystem)?.options ?? null
	);
	function inheritLabel(value: string | number | null | undefined): string {
		if (value == null || value === '') return i18n.t('subvolumes.inherit');
		return i18n.t('subvolumes.inheritValue', { value: String(value) });
	}

	let search = $state('');

	type SortKey = 'name' | 'type' | 'size';
	let sortKey = $state<SortKey | null>('name');
	let sortDir = $state<'asc' | 'desc'>('asc');

	function toggleSort(key: SortKey) {
		if (sortKey === key) {
			sortDir = sortDir === 'asc' ? 'desc' : 'asc';
		} else {
			sortKey = key;
			sortDir = 'asc';
		}
	}

	function svSize(sv: Subvolume): number {
		return sv.subvolume_type === 'block' ? (sv.volsize_bytes ?? 0) : (sv.used_bytes ?? 0);
	}

	// ── Snapshots-table column sorting (separate from the subvolumes table
	// above). Applied to each filesystem group's items. ─────────────────
	type SnapSortKey = 'name' | 'parent' | 'read_only';
	let snapSortKey = $state<SnapSortKey>('name');
	let snapSortDir = $state<'asc' | 'desc'>('asc');
	function toggleSnapSort(key: SnapSortKey) {
		if (snapSortKey === key) snapSortDir = snapSortDir === 'asc' ? 'desc' : 'asc';
		else { snapSortKey = key; snapSortDir = 'asc'; }
	}
	function sortedSnaps<T extends { name: string; subvolume: string; read_only?: boolean }>(items: T[]): T[] {
		const sign = snapSortDir === 'asc' ? 1 : -1;
		return [...items].sort((a, b) => {
			let cmp = 0;
			if (snapSortKey === 'name') cmp = a.name.localeCompare(b.name, undefined, { numeric: true });
			else if (snapSortKey === 'parent') cmp = a.subvolume.localeCompare(b.subvolume, undefined, { numeric: true });
			else cmp = Number(a.read_only ?? false) - Number(b.read_only ?? false);
			if (cmp === 0) cmp = a.name.localeCompare(b.name, undefined, { numeric: true });
			return sign * cmp;
		});
	}

	const filtered = $derived.by(() => {
		let items = subvolumes;
		if (selectedFs) items = items.filter(sv => sv.filesystem === selectedFs);
		if (search.trim()) {
			const q = search.toLowerCase();
			items = items.filter(sv =>
				sv.name.toLowerCase().includes(q) ||
				sv.comments?.toLowerCase().includes(q)
			);
		}
		return items;
	});

	const sorted = $derived.by(() => {
		if (!sortKey) return filtered;
		return [...filtered].sort((a, b) => {
			let cmp = 0;
			if (sortKey === 'name') cmp = a.name.localeCompare(b.name);
			else if (sortKey === 'type') cmp = a.subvolume_type.localeCompare(b.subvolume_type);
			else if (sortKey === 'size') cmp = svSize(a) - svSize(b);
			return sortDir === 'asc' ? cmp : -cmp;
		});
	});

	// One section per filesystem in overview mode; one flat section when the
	// user has filtered to a specific FS or only one FS exists. `fs === null`
	// is the flat case so the template can decide whether to draw a header.
	const subvolumeGroups = $derived.by((): { fs: string | null; items: Subvolume[] }[] => {
		if (selectedFs || mountedFilesystems.length <= 1) {
			return [{ fs: null, items: sorted }];
		}
		const byFs = new Map<string, Subvolume[]>();
		for (const sv of sorted) {
			let bucket = byFs.get(sv.filesystem);
			if (!bucket) { bucket = []; byFs.set(sv.filesystem, bucket); }
			bucket.push(sv);
		}
		return mountedFilesystems
			.filter(fs => byFs.has(fs.name))
			.map(fs => ({ fs: fs.name, items: byFs.get(fs.name)! }));
	});
</script>
<!-- Heading level 1 for this route: the shell repeats the same text in the top
     bar, but a screen-reader user needs a heading landmark on the page itself. -->
	<h1 class="sr-only">{i18n.t('nav.subvolumes')}</h1>



<!-- Page-level tabs -->
<div class="mb-4 flex items-center gap-4 border-b border-border">
	<button
		onclick={() => { pageTab = 'subvolumes'; history.replaceState(null, '', '#subvolumes'); }}
		class="px-3 py-2 text-sm font-medium transition-colors border-b-2 -mb-px
			{pageTab === 'subvolumes' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}"
	>{i18n.t('nav.subvolumes')}</button>
	<button
		onclick={() => { pageTab = 'snapshots'; history.replaceState(null, '', '#snapshots'); loadSnapshots(); }}
		class="px-3 py-2 text-sm font-medium transition-colors border-b-2 -mb-px
			{pageTab === 'snapshots' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}"
	>{i18n.t('subvolumes.tabSnapshots')}</button>
</div>

{#if pageTab === 'subvolumes'}

{#if mountedFilesystems.length > 0}
	<div class="mb-4 flex items-center gap-4">
		<Button size="sm" onclick={() => wizardStep === 0 ? openWizard() : (wizardStep = 0)}>
			{wizardStep !== 0 ? i18n.t('common.cancel') : i18n.t('subvolumes.create')}
		</Button>
		{#if mountedFilesystems.length > 1}
			<select value={selectedFs} onchange={(e) => selectFs((e.target as HTMLSelectElement).value)} class="h-9 w-auto rounded-md border border-input bg-transparent px-3 text-sm">
				<option value="">{i18n.t('subvolumes.allFilesystems')}</option>
				{#each mountedFilesystems as p}
					<option value={p.name}>{p.name}</option>
				{/each}
			</select>
		{/if}
		<Input bind:value={search} placeholder={i18n.t('common.search')} class="h-9 w-48" />
	</div>
{/if}

{#if wizardStep !== 0}
	<Card class="mb-6 max-w-2xl">
		<CardContent class="pt-6">
			<!-- Step indicator -->
			<div class="mb-6 flex items-center gap-0">
				{#each WIZARD_STEPS as [num, label], i}
					<div class="flex items-center">
						<div class="flex items-center gap-2">
							<div class="flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold
								{wizardStep > i + 1 ? 'bg-primary text-primary-foreground' :
								 wizardStep === i + 1 ? 'bg-primary text-primary-foreground' :
								 'bg-secondary text-muted-foreground'}">
								{num}
							</div>
							<span class="text-xs {wizardStep === i + 1 ? 'text-foreground font-medium' : 'text-muted-foreground'}">{i18n.t(label)}</span>
						</div>
						{#if i < WIZARD_STEPS.length - 1}
							<div class="mx-3 h-px w-8 bg-border"></div>
						{/if}
					</div>
				{/each}
			</div>

			<!-- Step 1: Basic -->
			{#if wizardStep === 1}
			{#if mountedFilesystems.length > 1}
				<div class="mb-4">
					<Label for="sv-filesystem">{i18n.t('subvolumes.filesystem')} {#if !newFilesystem && createTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('subvolumes.required')}</span>{/if}</Label>
					<select id="sv-filesystem" bind:value={newFilesystem} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm {requiredFieldCls(!newFilesystem, createTried)}">
						{#each mountedFilesystems as p}
							<option value={p.name}>{p.name}</option>
						{/each}
					</select>
				</div>
			{/if}
			<div class="mb-4">
				<Label for="sv-name">{i18n.t('subvolumes.name')} {#if !newName && createTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('subvolumes.required')}</span>{/if}</Label>
				<Input id="sv-name" bind:value={newName} placeholder={i18n.t('subvolumes.namePlaceholder')} class="mt-1 {requiredFieldCls(!newName, createTried)}" />
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('subvolumes.nameHelpBefore')}<span class="font-mono">/</span>{i18n.t('subvolumes.nameHelpAfter')}</p>
			</div>
			<div class="mb-4">
				<Label for="sv-type">{i18n.t('subvolumes.type')}</Label>
				<select id="sv-type" bind:value={newType} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
					<option value="filesystem">{i18n.t('subvolumes.typeFileShare')}</option>
					<option value="block">{i18n.t('subvolumes.typeBlockDevice')}</option>
				</select>
			</div>
			<div class="mb-4">
				<Label for="sv-comments">{i18n.t('subvolumes.comments')}</Label>
				<Input id="sv-comments" bind:value={newComments} placeholder={i18n.t('subvolumes.commentsPlaceholder')} class="mt-1" />
			</div>
			<div class="flex gap-2">
				<Button size="sm" onclick={() => { if (!newName || !newFilesystem) { createTried = true; return; } createTried = false; wizardStep = 2; }}>{i18n.t('subvolumes.nextStorage')}</Button>
			</div>

			<!-- Step 2: Storage -->
			{:else if wizardStep === 2}
			<div class="mb-4">
				<Label for="sv-volsize">{newType === 'block' ? i18n.t('subvolumes.volumeSize') : i18n.t('subvolumes.quota')}</Label>
				<Input id="sv-volsize" type="number" bind:value={newVolsize} placeholder={newType === 'block' ? '100' : i18n.t('subvolumes.noLimit')} min="1" class="mt-1" />
				{#if newType === 'filesystem'}
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('subvolumes.quotaHelp')}</p>
				{/if}
			</div>
			<div class="mb-4">
				<Label for="sv-compression">{i18n.t('subvolumes.compression')}</Label>
				<select id="sv-compression" bind:value={newCompression} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
					<option value="">{inheritLabel(fsDefaults()?.compression)}</option>
					<option value="none">{i18n.t('subvolumes.none')}</option>
					<option value="lz4">LZ4</option>
					<option value="zstd">Zstd</option>
					<option value="gzip">Gzip</option>
				</select>
			</div>
			<div class="mb-4">
				<button
					type="button"
					onclick={() => showAdvancedStorage = !showAdvancedStorage}
					class="flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"
				>
					<span class="inline-block w-3 text-xs">{showAdvancedStorage ? '▾' : '▸'}</span>
					{i18n.t('subvolumes.advancedStorage')}
				</button>
				{#if showAdvancedStorage}
					<div class="mt-3 space-y-4 rounded-md border border-border bg-secondary/20 p-3">
						{#if deviceLabels().length > 0}
							<div>
								<Label>{i18n.t('subvolumes.tieringTargets')}</Label>
								<p class="mb-2 text-xs text-muted-foreground">{i18n.t('subvolumes.tieringHelp')}</p>
								<div class="grid grid-cols-2 gap-2">
									<div>
										<label for="sv-fg-target" class="mb-1 block text-xs text-muted-foreground">{i18n.t('subvolumes.foregroundTarget')}</label>
										<select id="sv-fg-target" bind:value={newForegroundTarget} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs">
											<option value="">{inheritLabel(fsDefaults()?.foreground_target)}</option>
											{#each deviceLabels() as label}
												<option value={label}>{label}</option>
											{/each}
										</select>
									</div>
									<div>
										<label for="sv-meta-target" class="mb-1 block text-xs text-muted-foreground">{i18n.t('subvolumes.metadataTarget')}</label>
										<select id="sv-meta-target" bind:value={newMetadataTarget} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs">
											<option value="">{inheritLabel(fsDefaults()?.metadata_target)}</option>
											{#each deviceLabels() as label}
												<option value={label}>{label}</option>
											{/each}
										</select>
									</div>
									<div>
										<label for="sv-bg-target" class="mb-1 block text-xs text-muted-foreground">{i18n.t('subvolumes.backgroundTarget')}</label>
										<select id="sv-bg-target" bind:value={newBackgroundTarget} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs">
											<option value="">{inheritLabel(fsDefaults()?.background_target)}</option>
											{#each deviceLabels() as label}
												<option value={label}>{label}</option>
											{/each}
										</select>
									</div>
									<div>
										<label for="sv-promote-target" class="mb-1 block text-xs text-muted-foreground">{i18n.t('subvolumes.promoteTarget')}</label>
										<select id="sv-promote-target" bind:value={newPromoteTarget} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs">
											<option value="">{inheritLabel(fsDefaults()?.promote_target)}</option>
											{#each deviceLabels() as label}
												<option value={label}>{label}</option>
											{/each}
										</select>
									</div>
								</div>
							</div>
						{/if}
						<div>
							<label for="sv-data-replicas" class="mb-1 block text-xs text-muted-foreground">{i18n.t('subvolumes.dataReplicas')}</label>
							<select id="sv-data-replicas" bind:value={newDataReplicas} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs">
								<option value="">{inheritLabel(fsDefaults()?.data_replicas)}</option>
								<option value="1">1</option>
								<option value="2">2</option>
								<option value="3">3</option>
								<option value="4">4</option>
							</select>
							<p class="mt-1 text-xs text-muted-foreground">{i18n.t('subvolumes.dataReplicasHelp')}</p>
						</div>
						{#if newType === 'block'}
							<div>
								<label class="flex cursor-pointer items-center gap-2 text-sm font-medium">
									<input type="checkbox" bind:checked={newDirectIo} class="h-4 w-4" />
									{i18n.t('subvolumes.directIo')}
								</label>
								<p class="mt-1 text-xs text-muted-foreground">{i18n.t('subvolumes.directIoHelp')}</p>
							</div>
						{/if}
					</div>
				{/if}
			</div>
			<div class="flex gap-2">
				<Button variant="secondary" size="sm" onclick={() => wizardStep = 1}>← {i18n.t('common.back')}</Button>
				<Button size="sm" onclick={() => wizardStep = 3} disabled={newType === 'block' && !newVolsize}>{i18n.t('subvolumes.nextReview')}</Button>
			</div>

			<!-- Step 3: Review -->
			{:else if wizardStep === 3}
			<div class="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
				<span class="text-muted-foreground">{i18n.t('subvolumes.filesystem')}</span>
				<span class="font-mono">{newFilesystem}</span>
				<span class="text-muted-foreground">{i18n.t('subvolumes.name')}</span>
				<span class="font-mono">{newName}</span>
				<span class="text-muted-foreground">{i18n.t('subvolumes.type')}</span>
				<span>{newType === 'filesystem' ? i18n.t('subvolumes.fileShare') : i18n.t('subvolumes.blockDevice')}</span>
				{#if newVolsize}
					<span class="text-muted-foreground">{newType === 'block' ? i18n.t('subvolumes.size') : i18n.t('subvolumes.quotaShort')}</span>
					<span>{newVolsize} GiB</span>
				{/if}
				{#if newCompression}
					<span class="text-muted-foreground">{i18n.t('subvolumes.compression')}</span>
					<span>{newCompression}</span>
				{/if}
				{#if newForegroundTarget}
					<span class="text-muted-foreground">{i18n.t('subvolumes.foregroundTarget')}</span>
					<span>{newForegroundTarget}</span>
				{/if}
				{#if newBackgroundTarget}
					<span class="text-muted-foreground">{i18n.t('subvolumes.backgroundTarget')}</span>
					<span>{newBackgroundTarget}</span>
				{/if}
				{#if newPromoteTarget}
					<span class="text-muted-foreground">{i18n.t('subvolumes.promoteTarget')}</span>
					<span>{newPromoteTarget}</span>
				{/if}
				{#if newMetadataTarget}
					<span class="text-muted-foreground">{i18n.t('subvolumes.metadataTarget')}</span>
					<span>{newMetadataTarget}</span>
				{/if}
				{#if newDataReplicas}
					<span class="text-muted-foreground">{i18n.t('subvolumes.dataReplicas')}</span>
					<span>{newDataReplicas}</span>
				{/if}
				{#if newDirectIo}
					<span class="text-muted-foreground">{i18n.t('subvolumes.directIoRow')}</span>
					<span>{i18n.t('subvolumes.enabled')}</span>
				{/if}
				{#if newComments}
					<span class="text-muted-foreground">{i18n.t('subvolumes.comments')}</span>
					<span>{newComments}</span>
				{/if}
			</div>
			<div class="flex gap-2">
				<Button variant="secondary" size="sm" onclick={() => wizardStep = 2}>← {i18n.t('common.back')}</Button>
				<Button size="sm" onclick={createSubvolume}>{i18n.t('subvolumes.create')}</Button>
			</div>
			{/if}
		</CardContent>
	</Card>
{/if}

{#if loading}
	<p class="text-muted-foreground">{i18n.t('subvolumes.loading')}</p>
{:else if fsListError}
	<div class="flex flex-col items-center justify-center py-12 text-center" role="status">
		<p class="text-muted-foreground">{i18n.t('subvolumes.fsLoadError', { error: fsListError ?? '' })}</p>
		<Button size="sm" class="mt-2" onclick={() => void loadPage()}>{i18n.t('common.retry')}</Button>
	</div>
{:else if filesystems.length === 0}
	<div class="flex flex-col items-center justify-center py-12 text-center">
		<p class="text-muted-foreground">{i18n.t('subvolumes.noFilesystems')}</p>
		<Button size="sm" class="mt-2" onclick={() => goto('/filesystems')}>{i18n.t('nav.filesystems')}</Button>
	</div>
{:else if mountedFilesystems.length === 0}
	<div class="flex flex-col items-center justify-center py-12 text-center">
		<p class="text-muted-foreground">{i18n.t('subvolumes.noMounted')}</p>
		<Button size="sm" class="mt-2" onclick={() => goto('/filesystems')}>{i18n.t('nav.filesystems')}</Button>
	</div>
{:else if filtered.length === 0}
	<div class="flex flex-col items-center justify-center py-12 text-center">
		{#if search.trim()}
			<p class="text-muted-foreground">{i18n.t('subvolumes.noMatch', { query: search })}</p>
		{:else if selectedFs}
			<p class="text-muted-foreground">{i18n.t('subvolumes.noneInFs', { fs: selectedFs })}</p>
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('subvolumes.emptyHintBefore')}<strong>{i18n.t('subvolumes.create')}</strong>{i18n.t('subvolumes.emptyHintAfter')}</p>
		{:else}
			<p class="text-muted-foreground">{i18n.t('subvolumes.empty')}</p>
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('subvolumes.emptyHintBefore')}<strong>{i18n.t('subvolumes.create')}</strong>{i18n.t('subvolumes.emptyHintAfter')}</p>
		{/if}
	</div>
{:else}
	<table class="w-full text-sm">
		<thead>
			<tr>
				<SortTh label={i18n.t('subvolumes.name')} active={sortKey === 'name'} dir={sortDir} onclick={() => toggleSort('name')} />
				<SortTh label={i18n.t('subvolumes.type')} active={sortKey === 'type'} dir={sortDir} onclick={() => toggleSort('type')} />
				<SortTh label={i18n.t('subvolumes.size')} active={sortKey === 'size'} dir={sortDir} onclick={() => toggleSort('size')} />
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('subvolumes.tabUsedBy')}</th>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('subvolumes.colBlockDevice')}</th>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('subvolumes.tabSnapshots')}</th>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('subvolumes.actions')}</th>
			</tr>
		</thead>
		<tbody>
			{#each subvolumeGroups as group (group.fs ?? '__flat__')}
				{#if group.fs}
					<tr class="bg-muted/30">
						<td colspan="7" class="border-b border-border px-3 py-2">
							<span class="font-semibold">{group.fs}</span>
							<span class="ml-2 text-xs text-muted-foreground">{i18n.t(group.items.length === 1 ? 'subvolumes.subvolumeCountOne' : 'subvolumes.subvolumeCount', { count: group.items.length })}</span>
						</td>
					</tr>
				{/if}
				{#each group.items as sv (svKey(sv))}
					{@const usage = usageFor(sv)}
					{@const size = sizeDisplay(sv)}
					{@const sizePct = size.used != null && size.ceiling ? Math.min(100, Math.max(0, (size.used / size.ceiling) * 100)) : 0}
					<tr class="border-b border-border">
						<td class="p-3">
							<button class="text-left hover:text-info-foreground transition-colors" onclick={() => openDetail(sv)}>
								<strong>{sv.name}</strong>
							</button>
							<span class="block font-mono text-xs text-muted-foreground">{sv.path}</span>
							{#if sv.comments}
								<span class="mt-0.5 block text-xs italic text-muted-foreground">{sv.comments}</span>
							{/if}
						</td>
						<td class="p-3">
							<Badge variant="secondary" class={sv.subvolume_type === 'filesystem' ? 'bg-[var(--tone-patina-soft)] text-[var(--tone-patina-ink)]' : 'bg-[var(--tone-plum-soft)] text-[var(--tone-plum-ink)]'}>
								{sv.subvolume_type === 'filesystem' ? i18n.t('subvolumes.fileShare') : i18n.t('subvolumes.block')}
							</Badge>
						</td>
						<td class="p-3 text-sm w-60">
							{#if size.used == null}
								<span class="text-muted-foreground">—</span>
							{:else if size.ceiling == null}
								{formatBytes(size.used)}
							{:else}
								<div class="space-y-0.5">
									<div class="flex items-baseline justify-between gap-2 text-xs">
										<span class="whitespace-nowrap font-mono">{formatBytes(size.used)}</span>
										<span class="whitespace-nowrap text-muted-foreground" title={size.source === 'filesystem' ? i18n.t('subvolumes.pctOfFilesystem', { pct: formatFixed(sizePct, 1) }) : i18n.t('subvolumes.pctOfVolume', { pct: formatFixed(sizePct, 1), size: formatBytes(size.ceiling), kind: size.source === 'volsize' ? i18n.t('subvolumes.volume') : i18n.t('subvolumes.quotaWord') })}>
											{sizePct < 1 && size.used > 0 ? '<1' : formatFixed(sizePct, 0)}% {size.source === 'filesystem' ? i18n.t('subvolumes.pctOfFsShort') : i18n.t('subvolumes.pctOfSizeShort', { size: formatBytes(size.ceiling) })}
										</span>
									</div>
									<div class="h-1 w-full overflow-hidden rounded bg-muted">
										<div
											class="h-full transition-all {sizePct >= 90 ? 'bg-destructive' : sizePct >= 75 ? 'bg-warning' : 'bg-success'}"
											style="width: {sizePct}%"
										></div>
									</div>
								</div>
							{/if}
						</td>
						<td class="p-3">
							<div class="flex flex-wrap gap-1">
								{#if usage.apps > 0}
									<Badge variant="secondary" class="bg-[var(--tone-indigo-soft)] text-[var(--tone-indigo-ink)] text-xs" title={i18n.t('subvolumes.usageAppsTitle', { count: usage.apps })}>{i18n.t('subvolumes.usageApps')}{usage.apps > 1 ? ` ×${usage.apps}` : ''}</Badge>
								{/if}
								{#if usage.vms > 0}
									<Badge variant="secondary" class="bg-[var(--tone-clay-soft)] text-[var(--tone-clay-ink)] text-xs" title={i18n.t('subvolumes.usageVmsTitle', { count: usage.vms })}>{i18n.t('subvolumes.usageVms')}{usage.vms > 1 ? ` ×${usage.vms}` : ''}</Badge>
								{/if}
								{#if usage.nfs > 0}
									<Badge variant="secondary" class="bg-[var(--tone-sage-soft)] text-[var(--tone-sage-ink)] text-xs" title={i18n.t('subvolumes.usageNfsTitle', { count: usage.nfs })}>{i18n.t('subvolumes.usageNfs')}{usage.nfs > 1 ? ` ×${usage.nfs}` : ''}</Badge>
								{/if}
								{#if usage.smb > 0}
									<Badge variant="secondary" class="bg-[var(--tone-ochre-soft)] text-[var(--tone-ochre-ink)] text-xs" title={i18n.t('subvolumes.usageSmbTitle', { count: usage.smb })}>{i18n.t('subvolumes.usageSmb')}{usage.smb > 1 ? ` ×${usage.smb}` : ''}</Badge>
								{/if}
								{#if usage.iscsi > 0}
									<Badge variant="secondary" class="bg-[var(--tone-plum-soft)] text-[var(--tone-plum-ink)] text-xs" title={i18n.t('subvolumes.usageIscsiTitle', { count: usage.iscsi })}>{i18n.t('subvolumes.usageIscsi')}{usage.iscsi > 1 ? ` ×${usage.iscsi}` : ''}</Badge>
								{/if}
								{#if usage.nvmeof > 0}
									<Badge variant="secondary" class="bg-[var(--tone-indigo-soft)] text-[var(--tone-indigo-ink)] text-xs" title={i18n.t('subvolumes.usageNvmeofTitle', { count: usage.nvmeof })}>{i18n.t('subvolumes.usageNvmeof')}{usage.nvmeof > 1 ? ` ×${usage.nvmeof}` : ''}</Badge>
								{/if}
								{#if usage.backups > 0}
									<Badge variant="secondary" class="bg-[var(--tone-patina-soft)] text-[var(--tone-patina-ink)] text-xs" title={i18n.t('subvolumes.usageBackupsTitle', { count: usage.backups })}>{i18n.t('subvolumes.usageBackups')}{usage.backups > 1 ? ` ×${usage.backups}` : ''}</Badge>
								{/if}
								{#if usage.system && usage.apps === 0 && usage.vms === 0 && usage.nfs === 0 && usage.smb === 0 && usage.iscsi === 0 && usage.nvmeof === 0 && usage.backups === 0}
									<Badge variant="secondary" class="text-xs" title={usage.system}>{i18n.t('subvolumes.usageSystem')}</Badge>
								{/if}
								{#if !usage.system && usage.apps === 0 && usage.vms === 0 && usage.nfs === 0 && usage.smb === 0 && usage.iscsi === 0 && usage.nvmeof === 0 && usage.backups === 0}
									<span class="text-xs text-muted-foreground">—</span>
								{/if}
							</div>
						</td>
						<td class="p-3">
							{#if sv.subvolume_type === 'block'}
								{#if sv.block_device}
									<span class="font-mono text-xs">{sv.block_device}</span>
									<Button variant="ghost" size="xs" class="ml-2 text-destructive-foreground hover:bg-destructive/10 hover:text-destructive-foreground" onclick={() => detachSubvolume(sv)}>{i18n.t('subvolumes.detach')}</Button>
								{:else}
									<span class="text-muted-foreground">{i18n.t('subvolumes.detached')}</span>
									<Button variant="secondary" size="xs" class="ml-2" onclick={() => attachSubvolume(sv)}>{i18n.t('subvolumes.attach')}</Button>
								{/if}
							{:else}
								<span class="text-muted-foreground">{i18n.t('subvolumes.na')}</span>
							{/if}
						</td>
						<td class="p-3">
							{#if sv.snapshots.length === 0}
								<span class="text-muted-foreground">{i18n.t('subvolumes.noneBadge')}</span>
							{:else if sv.snapshots.length <= 2}
								{#each sv.snapshots as snap}
									<div class="my-0.5 flex items-center gap-2">
										<span class="font-mono text-xs">{snap}</span>
										<Button variant="ghost" size="xs" class="text-destructive-foreground hover:bg-destructive/10 hover:text-destructive-foreground" onclick={() => deleteSnapshot(sv, snap)}>{i18n.t('common.delete')}</Button>
									</div>
								{/each}
							{:else}
								<button class="text-sm text-info-foreground hover:text-info-foreground transition-colors" onclick={() => { openDetail(sv); detailTab = 'snapshots'; }}>
									{i18n.t('subvolumes.snapshotCount', { count: sv.snapshots.length })}
								</button>
							{/if}
						</td>
						<td class="p-3">
							<div class="flex gap-2">
								<Button variant="secondary" size="xs" onclick={() => openDetail(sv)}>
									{expandedName === svKey(sv) ? i18n.t('subvolumes.hide') : i18n.t('common.details')}
								</Button>
								<Button variant="ghost" size="xs" class="text-destructive-foreground hover:bg-destructive/10 hover:text-destructive-foreground" onclick={() => deleteSubvolume(sv)}>{i18n.t('common.delete')}</Button>
							</div>
						</td>
					</tr>
					{#if expandedName === svKey(sv) && detailSv}
					<tr>
						<td colspan="7" class="border-b border-border bg-muted/20 p-0">
							<div class="p-4">
								<!-- Tabs -->
								<div class="mb-4 flex border-b border-border">
									{#each [['info', i18n.t('subvolumes.tabInfo')], ['snapshots', i18n.t('subvolumes.tabSnapshotsCount', { count: detailSv.snapshots.length })], ['shares', detailShareCount > 0 ? i18n.t('subvolumes.tabUsedByCount', { count: detailShareCount }) : i18n.t('subvolumes.tabUsedBy')], ['browse', i18n.t('subvolumes.tabBrowse')], ['properties', i18n.t('subvolumes.tabProperties')]] as [key, label]}
										<button
											onclick={() => detailTab = key as typeof detailTab}
											class="px-3 py-1.5 text-xs font-medium transition-colors {detailTab === key
												? 'border-b-2 border-primary text-foreground'
												: 'text-muted-foreground hover:text-foreground'}"
										>{label}</button>
									{/each}
								</div>

								{#if detailTab === 'info'}
									{@const storagePolicy = storagePolicyFor(detailSv)}
									{@const compressionPolicy = compressionPolicyFor(detailSv)}
									<div class="grid grid-cols-[auto_1fr_auto_1fr] gap-x-6 gap-y-1.5 text-sm">
										<span class="text-muted-foreground">{i18n.t('subvolumes.type')}</span>
										<span>
											<Badge variant={detailSv.subvolume_type === 'filesystem' ? 'secondary' : 'outline'}
												class={detailSv.subvolume_type === 'filesystem' ? 'bg-info/15 text-info-foreground' : 'bg-purple-950 text-purple-400'}>
												{detailSv.subvolume_type === 'filesystem' ? i18n.t('subvolumes.fileShare') : i18n.t('subvolumes.block')}
											</Badge>
										</span>
										<span class="text-muted-foreground">{i18n.t('subvolumes.path')}</span>
										<span class="font-mono text-xs">{detailSv.path}</span>

										<span class="text-muted-foreground">{i18n.t('subvolumes.compression')}</span>
										<span>
										{#if editingField === 'compression'}
											<span class="flex items-center gap-1">
												<select bind:value={editValue} class="h-7 rounded-md border border-input bg-transparent px-2 text-xs">
													<option value="">{i18n.t('subvolumes.inheritValue', { value: compressionPolicy.inheritedCompression })}</option>
													<option value="none">{i18n.t('subvolumes.none')}</option>
													<option value="lz4">LZ4</option>
														<option value="zstd">Zstd</option>
														<option value="gzip">Gzip</option>
													</select>
													<button onclick={saveEdit} class="p-0.5 text-success-foreground hover:text-success-foreground"><Check class="h-3.5 w-3.5" /></button>
													<button onclick={cancelEdit} class="p-0.5 text-muted-foreground hover:text-foreground"><X class="h-3.5 w-3.5" /></button>
											</span>
										{:else}
											<button class="group flex items-center gap-1 hover:text-info-foreground transition-colors" onclick={() => startEdit('compression')}>
												{compressionPolicy.effectiveCompression} {compressionPolicy.inherited ? i18n.t('subvolumes.inherited') : i18n.t('subvolumes.override')}
												<Pencil class="h-3 w-3 opacity-0 group-hover:opacity-100 transition-opacity" />
												</button>
											{/if}
										</span>
										<span class="text-muted-foreground">{i18n.t('subvolumes.dataReplicas')}</span>
										<button class="group flex items-center gap-1 text-left hover:text-info-foreground transition-colors" onclick={() => openStoragePolicy(detailSv!)}>
											{storagePolicy.effectiveDataReplicas} {storagePolicy.dataReplicasInherited ? i18n.t('subvolumes.inherited') : i18n.t('subvolumes.override')}
											<Pencil class="h-3 w-3 opacity-0 group-hover:opacity-100 transition-opacity" />
										</button>
										<span class="text-muted-foreground">{i18n.t('subvolumes.erasureCoding')}</span>
										<button class="group flex items-center gap-1 text-left hover:text-info-foreground transition-colors" onclick={() => openStoragePolicy(detailSv!)}>
											{storagePolicy.effectiveErasureCode ? i18n.t('subvolumes.enabled') : i18n.t('subvolumes.disabled')} {storagePolicy.erasureCodeInherited ? i18n.t('subvolumes.inherited') : i18n.t('subvolumes.override')}
											<Pencil class="h-3 w-3 opacity-0 group-hover:opacity-100 transition-opacity" />
										</button>
										<span class="text-muted-foreground">{detailSv.subvolume_type === 'block' ? 'Size' : 'Quota'}</span>
										<span>
											{#if showResize}
												<span class="flex items-center gap-1">
													<Input type="number" bind:value={resizeValue} class="h-7 w-24 text-xs" placeholder="GiB" min="1"
														onkeydown={(e) => { if (e.key === 'Enter') resizeSubvolume(); if (e.key === 'Escape') showResize = false; }} />
													<button onclick={resizeSubvolume} class="p-0.5 text-success-foreground hover:text-success-foreground"><Check class="h-3.5 w-3.5" /></button>
													<button onclick={() => showResize = false} class="p-0.5 text-muted-foreground hover:text-foreground"><X class="h-3.5 w-3.5" /></button>
												</span>
											{:else}
												<button class="group flex items-center gap-1 hover:text-info-foreground transition-colors" onclick={() => { showResize = true; resizeValue = detailSv?.volsize_bytes ? String(Math.round(detailSv.volsize_bytes / 1073741824)) : ''; }}>
													{detailSv.volsize_bytes ? formatBytes(detailSv.volsize_bytes) : i18n.t('subvolumes.noLimit')}
													<Pencil class="h-3 w-3 opacity-0 group-hover:opacity-100 transition-opacity" />
												</button>
											{/if}
										</span>
										{#if detailSv.used_bytes !== null}
											<span class="text-muted-foreground">{i18n.t('subvolumes.used')}</span>
											<span>{formatBytes(detailSv.used_bytes)}</span>
										{/if}
										{#if detailSv.block_device}
											<span class="text-muted-foreground">{i18n.t('subvolumes.colBlockDevice')}</span>
											<span class="font-mono text-xs">{detailSv.block_device}</span>
										{/if}
										{#if detailSv.subvolume_type === 'block'}
											<span class="text-muted-foreground">{i18n.t('subvolumes.directIoRow')}</span>
											<span>{detailSv.direct_io ? i18n.t('subvolumes.enabled') : i18n.t('subvolumes.disabled')}</span>
										{/if}
										{#if detailSv.owner}
											<span class="text-muted-foreground">{i18n.t('subvolumes.owner')}</span>
											<span class="font-mono text-xs">{detailSv.owner}</span>
										{/if}
										{#if detailSv.parent}
											<span class="text-muted-foreground">{i18n.t('subvolumes.parent')}</span>
											<button class="font-mono text-xs text-info-foreground hover:text-info-foreground text-left" onclick={() => { const p = subvolumes.find(s => s.filesystem === detailSv!.filesystem && s.name === detailSv!.parent); if (p) openDetail(p); }}>{detailSv.parent}</button>
										{/if}
										{#if detailSv.bcachefs_options && Object.keys(detailSv.bcachefs_options).length > 0}
											<span class="text-muted-foreground">{i18n.t('subvolumes.bcachefsOptions')}</span>
											<div class="flex flex-wrap gap-1.5">
												{#each Object.entries(detailSv.bcachefs_options) as [key, value]}
													<span class="rounded border border-border px-1.5 py-0.5 text-xs font-mono text-muted-foreground">{key}={value}</span>
												{/each}
											</div>
										{/if}
										{#if nestedSubvolumes.length > 0}
											<span class="text-muted-foreground">{i18n.t('subvolumes.nestedSubvolumes')}</span>
											<div class="flex flex-col gap-0.5">
												{#each nestedSubvolumes as child}
													<span class="font-mono text-xs">{child}</span>
												{/each}
											</div>
										{/if}
										<span class="text-muted-foreground">{i18n.t('subvolumes.comments')}</span>
										<span>
											{#if editingField === 'comments'}
												<span class="flex items-center gap-1">
													<Input bind:value={editValue} class="h-7 text-xs" placeholder={i18n.t('subvolumes.commentsPlaceholder')} />
													<button onclick={saveEdit} class="p-0.5 text-success-foreground hover:text-success-foreground"><Check class="h-3.5 w-3.5" /></button>
													<button onclick={cancelEdit} class="p-0.5 text-muted-foreground hover:text-foreground"><X class="h-3.5 w-3.5" /></button>
												</span>
											{:else}
												<button class="group flex items-center gap-1 text-xs hover:text-info-foreground transition-colors text-left" onclick={() => startEdit('comments')}>
													{detailSv.comments || '—'}
													<Pencil class="h-3 w-3 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
												</button>
											{/if}
										</span>
									</div>
									<div class="mt-3 flex gap-2">
										<Button size="xs" variant="secondary" onclick={() => { showSnap = detailSv ? { filesystem: detailSv.filesystem, name: detailSv.name } : null; snapName = ''; }}>
											<Camera class="mr-1 h-3 w-3" />{i18n.t('subvolumes.snapshotAction')}
										</Button>
										<Button size="xs" variant="secondary" onclick={() => { showClone = detailSv ? { filesystem: detailSv.filesystem, name: detailSv.name } : null; cloneName = ''; }}>
											<Copy class="mr-1 h-3 w-3" />{i18n.t('subvolumes.clone')}
										</Button>
									</div>

								{:else if detailTab === 'snapshots'}
									{#if detailSv.snapshots.length === 0}
										<p class="text-sm text-muted-foreground">{i18n.t('subvolumes.noSnapshots')}</p>
									{:else}
										<div class="space-y-1.5">
											{#each detailSnapshots.length > 0 ? detailSnapshots : detailSv.snapshots.map(s => ({ name: s, subvolume: detailSv!.name, filesystem: detailSv!.filesystem, path: '', read_only: true, parent: null })) as snap}
												<div class="flex items-center justify-between rounded-md border border-border px-3 py-2">
													<div>
														<span class="font-mono text-xs">{snap.name}</span>
														<span class="ml-2 text-xs text-muted-foreground">{snap.read_only ? i18n.t('subvolumes.readOnly') : i18n.t('subvolumes.writable')}</span>
													</div>
													<div class="flex gap-1">
														<Button variant="secondary" size="xs" onclick={() => goto(`/files?path=${encodeURIComponent(`${detailSv!.filesystem}/${detailSv!.name}@${snap.name}`)}`)} title={i18n.t('subvolumes.restoreFilesTitle')}><RotateCcw class="mr-1 h-3 w-3" />{i18n.t('subvolumes.restoreFiles')}</Button>
															<Button variant="secondary" size="xs" onclick={() => { showClone = { filesystem: detailSv!.filesystem, name: detailSv!.name, snapshot: snap.name }; cloneName = ''; }}>
															<Copy class="mr-1 h-3 w-3" />{i18n.t('subvolumes.clone')}
										</Button>
														<Button variant="ghost" size="xs" class="text-destructive-foreground hover:bg-destructive/10 hover:text-destructive-foreground" onclick={() => rollbackSnapshot(detailSv!, snap.name)} title={i18n.t('subvolumes.rollbackTitle')}><History class="mr-1 h-3 w-3" />{i18n.t('subvolumes.rollback')}</Button>
															<Button variant="ghost" size="xs" class="text-destructive-foreground hover:bg-destructive/10 hover:text-destructive-foreground" onclick={() => deleteSnapshot(detailSv!, snap.name)}>
															<Trash2 class="h-3 w-3" />
														</Button>
													</div>
												</div>
											{/each}
										</div>
									{/if}

								{:else if detailTab === 'shares'}
									{#if detailShareCount === 0}
										<p class="text-sm text-muted-foreground">{i18n.t('subvolumes.nothingUsing')}</p>
									{:else}
										<div class="space-y-1.5">
											{#each detailShares.apps as app}
												<div class="flex items-center gap-2 rounded-md border border-border px-3 py-2">
													<Badge variant="secondary" class="text-xs">{i18n.t('subvolumes.appBadge')}</Badge>
													<span class="text-sm">{app.name}</span>
													<span class="text-xs text-muted-foreground">{app.status}</span>
												</div>
											{/each}
											{#each detailShares.vms as vm}
												<div class="flex items-center gap-2 rounded-md border border-border px-3 py-2">
													<Badge variant="secondary" class="text-xs">{i18n.t('subvolumes.vmBadge')}</Badge>
													<span class="text-sm">{vm.name}</span>
													<span class="text-xs text-muted-foreground">{vm.running ? i18n.t('subvolumes.running') : i18n.t('subvolumes.stopped')}</span>
												</div>
											{/each}
											{#each detailShares.nfs as share}
												<div class="flex items-center gap-2 rounded-md border border-border px-3 py-2">
													<Badge variant="secondary" class="text-xs">NFS</Badge>
													<span class="font-mono text-xs">{share.path}</span>
													<span class="text-xs text-muted-foreground">{i18n.t('subvolumes.clientCount', { count: share.clients.length })}</span>
												</div>
											{/each}
											{#each detailShares.smb as share}
												<div class="flex items-center gap-2 rounded-md border border-border px-3 py-2">
													<Badge variant="secondary" class="text-xs">SMB</Badge>
													<span class="text-sm">{share.name}</span>
													<span class="text-xs text-muted-foreground">{share.guest_ok ? i18n.t('subvolumes.guest') : share.valid_users.join(', ') || i18n.t('subvolumes.auth')}</span>
												</div>
											{/each}
											{#each detailShares.iscsi as target}
												<div class="flex items-center gap-2 rounded-md border border-border px-3 py-2">
													<Badge variant="secondary" class="text-xs">iSCSI</Badge>
													<span class="font-mono text-xs truncate">{target.iqn}</span>
												</div>
											{/each}
											{#each detailShares.nvmeof as sub}
												<div class="flex items-center gap-2 rounded-md border border-border px-3 py-2">
													<Badge variant="secondary" class="text-xs">NVMe-oF</Badge>
													<span class="font-mono text-xs truncate">{sub.nqn}</span>
												</div>
											{/each}
										</div>
									{/if}

								{:else if detailTab === 'browse'}
									<div class="space-y-3">
										{#if detailParentChain.length > 0 || detailSv.parent}
											<div>
												<h4 class="mb-1 text-xs font-semibold uppercase text-muted-foreground">{i18n.t('subvolumes.lineage')}</h4>
												{#each detailParentChain as ancestor, i}
													<div class="flex items-center gap-1" style="padding-left: {i * 16}px">
														<span class="text-muted-foreground text-xs">└─</span>
														<button class="font-mono text-xs text-info-foreground hover:text-info-foreground" onclick={() => { const s = subvolumes.find(x => x.filesystem === detailSv!.filesystem && x.name === ancestor); if (s) openDetail(s); }}>{ancestor}</button>
													</div>
												{/each}
												<div class="flex items-center gap-1" style="padding-left: {detailParentChain.length * 16}px">
													<span class="text-muted-foreground text-xs">└─</span>
													<span class="font-mono text-xs font-semibold">{detailSv.name}</span>
													<Badge variant="outline" class="text-xs">{i18n.t('subvolumes.current')}</Badge>
												</div>
											</div>
										{:else}
											<div class="flex items-center gap-1">
												<span class="font-mono text-xs font-semibold">{detailSv.name}</span>
												<Badge variant="outline" class="text-xs">{i18n.t('subvolumes.root')}</Badge>
											</div>
										{/if}
										{#if detailChildren.length > 0}
											<div>
												<h4 class="mb-1 text-xs font-semibold uppercase text-muted-foreground">{i18n.t('subvolumes.childrenWithCount', { count: detailChildren.length })}</h4>
												{#each detailChildren as child}
													<div class="flex items-center gap-2 rounded-md border border-border px-3 py-1.5 mb-1">
														<Badge class="{child.type === 'snapshot' ? 'bg-warning/15 text-warning-foreground' : 'bg-success/15 text-success-foreground'} text-xs">{child.type === 'snapshot' ? i18n.t('subvolumes.snapshotType') : i18n.t('subvolumes.cloneType')}</Badge>
														{#if child.type === 'clone'}
															<button class="font-mono text-xs text-info-foreground hover:text-info-foreground" onclick={() => { const s = subvolumes.find(x => x.filesystem === detailSv!.filesystem && x.name === child.name); if (s) openDetail(s); }}>{child.name}</button>
														{:else}
															<span class="font-mono text-xs">{child.name}</span>
														{/if}
													</div>
												{/each}
											</div>
										{:else}
											<p class="text-xs text-muted-foreground">{i18n.t('subvolumes.noChildren')}</p>
										{/if}
									</div>

								{:else if detailTab === 'properties'}
									{#if detailSv.properties && Object.keys(detailSv.properties).length > 0}
										<div class="space-y-1">
											{#each Object.entries(detailSv.properties).sort(([a], [b]) => a.localeCompare(b)) as [key, value]}
												<div class="flex items-start justify-between gap-2 rounded-md border border-border px-3 py-1.5">
													<span class="font-mono text-xs text-muted-foreground break-all">{key}</span>
													<span class="font-mono text-xs text-right break-all">{value}</span>
												</div>
											{/each}
										</div>
									{:else}
										<p class="text-sm text-muted-foreground">{i18n.t('subvolumes.noProperties')}</p>
									{/if}
								{/if}
							</div>
						</td>
					</tr>
				{/if}
			{/each}
			{/each}
		</tbody>
	</table>
{/if}


{/if}

{#if pageTab === 'snapshots'}

{#if mountedFilesystems.length > 0}
	<div class="mb-4 flex items-center gap-4">
		{#if mountedFilesystems.length > 1}
			<select value={selectedFs} onchange={(e) => selectFs((e.target as HTMLSelectElement).value)} class="h-9 w-auto rounded-md border border-input bg-transparent px-3 text-sm">
				<option value="">{i18n.t('subvolumes.allFilesystems')}</option>
				{#each mountedFilesystems as p}
					<option value={p.name}>{p.name}</option>
				{/each}
			</select>
		{/if}
		<Input bind:value={snapshotSearch} placeholder={i18n.t('subvolumes.searchSnapshots')} class="h-9 w-48" />
	</div>
{/if}

{#if snapshotsLoading}
	<p class="text-muted-foreground">{i18n.t('subvolumes.loadingSnapshots')}</p>
{:else if mountedFilesystems.length === 0}
	<p class="text-muted-foreground">{i18n.t('subvolumes.noMounted')}</p>
{:else if filteredSnapshots.length === 0}
	<p class="text-muted-foreground">{snapshotSearch ? i18n.t('subvolumes.noMatchingSnapshots') : selectedFs ? i18n.t('subvolumes.noSnapshotsInFs', { fs: selectedFs }) : i18n.t('subvolumes.noSnapshotsYet')}</p>
{:else}
	{@const showFsHeaders = !selectedFs && mountedFilesystems.length > 1}
	{@const snapsByFs = showFsHeaders
		? mountedFilesystems
			.map(fs => ({ fs: fs.name, items: filteredSnapshots.filter(s => s.filesystem === fs.name) }))
			.filter(g => g.items.length > 0)
		: [{ fs: null as string | null, items: filteredSnapshots }]}
	{#each snapsByFs as group (group.fs ?? '__flat__')}
		{#if group.fs}
			<h2 class="mt-6 mb-2 flex items-baseline gap-2 text-sm font-semibold">
				<span>{group.fs}</span>
				<span class="text-xs font-normal text-muted-foreground">{i18n.t(group.items.length === 1 ? 'subvolumes.snapshotCountOne' : 'subvolumes.snapshotCount', { count: group.items.length })}</span>
			</h2>
		{/if}
		<table class="w-full text-sm">
			<thead>
				<tr>
					<SortTh label={i18n.t('subvolumes.snapshotName')} active={snapSortKey === 'name'} dir={snapSortDir} onclick={() => toggleSnapSort('name')} />
					<SortTh label={i18n.t('subvolumes.parentSubvolume')} active={snapSortKey === 'parent'} dir={snapSortDir} onclick={() => toggleSnapSort('parent')} />
					<SortTh label={i18n.t('subvolumes.readOnlyHeader')} active={snapSortKey === 'read_only'} dir={snapSortDir} onclick={() => toggleSnapSort('read_only')} />
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('subvolumes.type')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('subvolumes.actions')}</th>
				</tr>
			</thead>
			<tbody>
				{#each sortedSnaps(group.items) as snap (`${snap.filesystem}|${snap.subvolume}|${snap.name}`)}
					{@const lock = lockFor(snap)}
					<tr class="border-b border-border">
						<td class="p-3">
							<span class="font-mono text-sm">{snap.name}</span>
							{#if snap.path}
								<span class="block font-mono text-xs text-muted-foreground">{snap.path}</span>
							{/if}
						</td>
						<td class="p-3">
							{#if subvolumes.find(sv => sv.filesystem === snap.filesystem && sv.name === snap.subvolume)}
								<button
									class="font-mono text-sm text-info-foreground hover:text-info-foreground transition-colors"
									onclick={() => switchToSubvolumeAndExpand(snap.filesystem, snap.subvolume)}
								>{snap.subvolume}</button>
							{:else}
								<span class="flex items-center gap-1.5">
									<span class="font-mono text-sm text-muted-foreground">{snap.subvolume}</span>
									<Badge variant="outline" class="bg-warning/15 text-warning-foreground text-xs">
										<AlertTriangle class="mr-0.5 h-2.5 w-2.5" />{i18n.t('subvolumes.deletedBadge')}
									</Badge>
								</span>
							{/if}
						</td>
						<td class="p-3">
							{#if snap.read_only}
								<Badge class="bg-success/15 text-success-foreground">{i18n.t('subvolumes.readOnly')}</Badge>
							{:else}
								<Badge variant="outline" class="text-muted-foreground">{i18n.t('subvolumes.writable')}</Badge>
							{/if}
						</td>
						<td class="p-3">
							<Badge variant="secondary" class="bg-warning/15 text-warning-foreground">{i18n.t('subvolumes.snapshotType')}</Badge>
						</td>
						<td class="p-3">
							<div class="flex flex-wrap items-center gap-2">
								{#if lock?.active}
									<Badge class="bg-info/15 text-info-foreground">
										<Lock class="mr-1 h-3 w-3" aria-hidden="true" />
										{i18n.t('subvolumes.snapshotLock.badge', { when: formatLockUntil(lock) })}
									</Badge>
									{#if lock.reason}
										<span class="text-xs text-muted-foreground">{lock.reason}</span>
									{/if}
								{:else if lock}
									<Badge variant="outline" class="text-muted-foreground">
										<LockOpen class="mr-1 h-3 w-3" aria-hidden="true" />
										{i18n.t('subvolumes.snapshotLock.expired', { when: formatLockUntil(lock) })}
									</Badge>
								{/if}
								<Button
									variant="destructive"
									size="xs"
									disabled={lock?.active === true}
									title={lock?.active ? i18n.t('subvolumes.snapshotLock.deleteBlocked') : undefined}
									onclick={() => deleteSnapshotFromTab(snap.filesystem, snap.subvolume, snap.name)}
								>
									<Trash2 class="mr-1 h-3 w-3" />{i18n.t('common.delete')}
								</Button>
								{#if lock?.active}
									<Button variant="outline" size="xs" onclick={() => openLockDialog(snap)}>
										<Lock class="mr-1 h-3 w-3" />{i18n.t('subvolumes.snapshotLock.extend')}
									</Button>
								{:else if lock}
									<Button variant="outline" size="xs" onclick={() => releaseLock(snap)}>
										<LockOpen class="mr-1 h-3 w-3" />{i18n.t('subvolumes.snapshotLock.release')}
									</Button>
								{:else}
									<Button variant="outline" size="xs" onclick={() => openLockDialog(snap)}>
										<Lock class="mr-1 h-3 w-3" />{i18n.t('subvolumes.snapshotLock.lock')}
									</Button>
								{/if}
							</div>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/each}
{/if}

{/if}

<Dialog.Root open={showSnap !== null} onOpenChange={(open) => { if (!open) showSnap = null; }}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{i18n.t('subvolumes.snapshotDialogTitle', { name: showSnap?.name ?? '' })}</Dialog.Title>
			<p class="text-sm text-muted-foreground">{i18n.t('subvolumes.snapshotDialogBody')}</p>
		</Dialog.Header>
		<div class="mb-4">
			<Label for="snap-name">{i18n.t('subvolumes.snapshotName')} {#if !snapName && snapTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('subvolumes.required')}</span>{/if}</Label>
			<Input id="snap-name" bind:value={snapName} placeholder="snap-2026-03-12" class="mt-1 {requiredFieldCls(!snapName, snapTried)}" />
		</div>
		<Dialog.Footer>
			<Button size="sm" onclick={createSnapshot}>{i18n.t('common.create')}</Button>
			<Button variant="secondary" size="sm" onclick={() => showSnap = null}>{i18n.t('common.cancel')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root open={storagePolicySv !== null} onOpenChange={(open) => { if (!open) storagePolicySv = null; }}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{i18n.t('subvolumes.storagePolicyTitle', { name: storagePolicySv?.name ?? '' })}</Dialog.Title>
		</Dialog.Header>
		<div class="space-y-4 py-2">
			<div>
				<Label for="edit-data-replicas">{i18n.t('subvolumes.dataReplicas')}</Label>
				<select id="edit-data-replicas" bind:value={editDataReplicas} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
					<option value="">{i18n.t('subvolumes.inheritValue', { value: String(storagePolicySv ? storagePolicyFor(storagePolicySv).configuredInheritedDataReplicas : 1) })}</option>
					<option value="1">1</option>
					<option value="2">2</option>
					<option value="3">3</option>
					<option value="4">4</option>
				</select>
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('subvolumes.storagePolicyHelp')}</p>
			</div>
			<div>
				<Label for="edit-erasure-code">{i18n.t('subvolumes.erasureCoding')}</Label>
				<select id="edit-erasure-code" bind:value={editErasureCode} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
					<option value="inherit">{i18n.t('subvolumes.inheritValue', { value: storagePolicySv && storagePolicyFor(storagePolicySv).configuredInheritedErasureCode ? i18n.t('subvolumes.enabled') : i18n.t('subvolumes.disabled') })}</option>
					<option value="enabled">{i18n.t('subvolumes.enabled')}</option>
					<option value="disabled">{i18n.t('subvolumes.disabled')}</option>
				</select>
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('subvolumes.ecHelp')}</p>
			</div>
			{#if invalidErasureCodePolicy}
				<p class="text-sm text-warning-foreground">{i18n.t('subvolumes.ecRequires')}</p>
			{/if}
		</div>
		<Dialog.Footer>
			<Button variant="secondary" onclick={() => storagePolicySv = null}>{i18n.t('common.cancel')}</Button>
			<Button onclick={saveStoragePolicy} disabled={invalidErasureCodePolicy}>{i18n.t('subvolumes.savePolicy')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root open={showClone !== null} onOpenChange={(open) => { if (!open) showClone = null; }}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{i18n.t('subvolumes.cloneDialogTitle', { name: `${showClone?.name ?? ''}${showClone?.snapshot ? `@${showClone.snapshot}` : ''}` })}</Dialog.Title>
			<p class="text-sm text-muted-foreground">{i18n.t('subvolumes.cloneDialogBody')}</p>
		</Dialog.Header>
		<div class="mb-4">
			<Label for="clone-name">{i18n.t('subvolumes.cloneName')} {#if !cloneName && cloneTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('subvolumes.required')}</span>{/if}</Label>
			<Input id="clone-name" bind:value={cloneName} placeholder="my-clone" class="mt-1 {requiredFieldCls(!cloneName, cloneTried)}" />
		</div>
		<Dialog.Footer>
			<Button size="sm" onclick={cloneSubvolume}>{i18n.t('common.create')}</Button>
			<Button variant="secondary" size="sm" onclick={() => showClone = null}>{i18n.t('common.cancel')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<!-- Delete subvolume with cascade. Replaces the old confirm() flow so
     the user can see which shares / targets get cleaned up alongside,
     instead of hitting a wall when the subvolume turns out to be
     in use. -->
<Dialog.Root open={deleteSv !== null} onOpenChange={(open) => { if (!open) cancelDelete(); }}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{i18n.t('subvolumes.deleteTitle', { name: deleteSv?.name ?? '' })}</Dialog.Title>
		</Dialog.Header>

		{#if deleteSv}
			{@const systemUse = systemSubvolumeNote(deleteSv.name)}
			{#if systemUse}
				<div class="mb-3 rounded-md border border-amber-700/50 bg-warning/30 p-3 text-sm">
					<strong class="text-warning-foreground">{i18n.t('subvolumes.systemSubvolume')}</strong>
					<span class="text-muted-foreground">{i18n.t('subvolumes.systemUseNote', { use: systemUse })}</span>
				</div>
			{/if}

			{#if blockingDeps.length > 0}
				<!-- Apps / VMs / backups can't be torn down implicitly from
				     a Delete Subvolume click — those have their own
				     lifecycles. Refuse with a clear pointer to where to
				     clean them up. -->
				<div class="mb-3 rounded-md border border-red-700/50 bg-destructive/30 p-3 text-sm">
					<p class="mb-2 font-semibold text-destructive-foreground">{i18n.t('subvolumes.cannotDelete')}</p>
					<ul class="ml-4 list-disc space-y-1 text-muted-foreground">
						{#each blockingDeps as b}
							<li>
								{b.label}
								{#if b.route}<a href={b.route} class="ml-1 text-xs text-primary underline">{i18n.t('subvolumes.goTo', { route: b.route })}</a>{/if}
							</li>
						{/each}
					</ul>
				</div>
				<Dialog.Footer>
					<Button variant="secondary" size="sm" onclick={cancelDelete}>{i18n.t('common.close')}</Button>
				</Dialog.Footer>
			{:else}
				<p class="mb-3 text-sm text-muted-foreground">{i18n.t('subvolumes.allSnapshotsDeleted')}</p>

				{#if cascadableDeps.length > 0}
					<div class="mb-3 rounded-md border border-border bg-muted/20 p-3 text-sm">
						<p class="mb-2 font-semibold">
							{i18n.t('subvolumes.inUseNote')}
						</p>
						<ul class="ml-4 list-disc space-y-1 text-muted-foreground">
							{#each cascadableDeps as d}
								<li class="font-mono text-xs">{d.label}</li>
							{/each}
						</ul>
					</div>
				{/if}

				{#if cascadeRunning}
					<div class="mb-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
						{cascadeStatus || i18n.t('subvolumes.working')}
					</div>
				{/if}

				<Dialog.Footer>
					<Button variant="destructive" size="sm" onclick={runDelete} disabled={cascadeRunning}>
						{cascadableDeps.length > 0
							? i18n.t(cascadableDeps.length === 1 ? 'subvolumes.deleteWithDepsOne' : 'subvolumes.deleteWithDeps', { count: cascadableDeps.length })
							: i18n.t('subvolumes.deleteAction')}
					</Button>
					<Button variant="secondary" size="sm" onclick={cancelDelete} disabled={cascadeRunning}>{i18n.t('common.cancel')}</Button>
				</Dialog.Footer>
			{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>

<!--
	Snapshot lock (WORM). Deliberately a dialog and not a `prompt()`: the two
	inputs are a bounded number and a one-line reason, and both are validated by
	the engine — the error is shown in place so the operator can correct it
	without reopening the form.
-->
<Dialog.Root
	open={lockTarget !== null}
	onOpenChange={(open) => {
		if (!open) lockTarget = null;
	}}
>
	<Dialog.Content class="flex max-h-[88dvh] w-[94vw] max-w-lg flex-col gap-0 bg-card p-0">
		<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
			<Dialog.Title class="text-sm">{i18n.t('subvolumes.snapshotLock.title')}</Dialog.Title>
		</Dialog.Header>
		{#if lockTarget}
			<div class="min-h-0 flex-1 space-y-4 overflow-auto p-4">
				<p class="text-sm text-muted-foreground">
					{i18n.t('subvolumes.snapshotLock.subtitle', { name: lockTarget.name })}
				</p>
				<div class="space-y-2">
					<Label for="snapshot-lock-days">{i18n.t('subvolumes.snapshotLock.days')}</Label>
					<Input
						id="snapshot-lock-days"
						type="number"
						min="1"
						max="3650"
						bind:value={lockDays}
						disabled={lockBusy}
					/>
				</div>
				<div class="space-y-2">
					<Label for="snapshot-lock-reason">{i18n.t('subvolumes.snapshotLock.reason')}</Label>
					<Input
						id="snapshot-lock-reason"
						bind:value={lockReason}
						maxlength={200}
						placeholder={i18n.t('subvolumes.snapshotLock.reasonPlaceholder')}
						disabled={lockBusy}
					/>
				</div>
				{#if lockError}
					<p class="text-sm text-destructive" role="alert">
						{i18n.t('subvolumes.snapshotLock.failed', { error: lockError })}
					</p>
				{/if}
			</div>
			<Dialog.Footer class="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
				<Button variant="ghost" disabled={lockBusy} onclick={() => (lockTarget = null)}>
					{i18n.t('subvolumes.snapshotLock.cancel')}
				</Button>
				<Button disabled={lockBusy} onclick={() => void submitLock()}>
					{lockBusy ? i18n.t('subvolumes.snapshotLock.busy') : i18n.t('subvolumes.snapshotLock.confirm')}
				</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
