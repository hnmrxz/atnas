<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import type {
		UpdateInfo,
		UpdateStatus,
		Generation,
		FirmwareDevice,
		FirmwareUpdateResult,
		FirmwareConstraints,
		AuthMe,
		VersionInfo,
		VersionInputInfo,
		VersionTaggedReleaseStatus,
		UpdateBuildDirConfig
	} from '$lib/types';
	import { hasRootEquivalentAccess } from '$lib/access';
	import { Tag, Trash2, ArrowRightLeft, X, Check, ChevronDown, ChevronRight } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import { refreshState } from '$lib/refresh.svelte';
	import { rebootState } from '$lib/reboot.svelte';
	import { sysInfoRefresh } from '$lib/sysInfoRefresh.svelte';
	import { buildBcachefsSyncInputs, type VersionSwitchInput } from '$lib/bcachefs-update';
	import {
		reachedUpdatePhase,
		shouldShowUpdateStatus,
		versionUpdatePhases
	} from '$lib/update-progress';
	import { getReleaseUpdateSnapshot, invalidateReleaseUpdateCheck, publishReleaseUpdate, RELEASE_UPDATE_CHANGED_EVENT, requestReleaseUpdateCheck, type ReleaseUpdateChangedDetail } from '$lib/release-update';
	import { i18n } from '$lib/i18n/i18n.svelte';

	type Tab = 'version' | 'generations' | 'firmware';
	type VersionRow = {
		name: string;
		url: string;
		rev: string | null;
		tag: string | null;
		update: boolean;
		initialUrl: string;
		initialRev: string | null;
	};

	/**
	 * Pick the user-friendlier label for a flake input's pinned
	 * version. Prefer the tag (`v1.38.3`) over the 12-char rev SHA
	 * (`ff765d6b9dea`) when the lock has one; fall back to the rev
	 * otherwise, then to em-dash. The tag is what nasty's flake.lock
	 * records under `nodes[<name>].original.ref` — present whenever
	 * the input was declared as a ref string rather than a raw commit
	 * hash, which is the common case.
	 */
	function pinnedLabel(tag: string | null, rev: string | null): string {
		if (tag) return tag;
		if (rev) return rev;
		return '—';
	}

	type TaggedReleaseBannerState =
		| { kind: 'loading' }
		| { kind: 'switching' }
		| { kind: 'failure'; message: string }
		| ({ kind: 'ready' } & VersionTaggedReleaseStatus);

	const client = getClient();
	const VERSION_PAGE_ACTION_KEY = 'nasty.version-page.action';
	const initialReleaseUpdate = getReleaseUpdateSnapshot();

	let activeTab: Tab = $state(
		typeof window !== 'undefined' && window.location.hash === '#generations' ? 'generations'
		: typeof window !== 'undefined' && window.location.hash === '#firmware' ? 'firmware'
		: 'version'
	);

	let info = $state<UpdateInfo | null>(null);
	let checkInfo = $state<UpdateInfo | null>(
		initialReleaseUpdate?.requestState === 'ready' ? initialReleaseUpdate.info : null
	);
	let buildDir = $state<UpdateBuildDirConfig | null>(null);
	let buildDirDraft = $state<string>('');
	let savingBuildDir = $state(false);
	const summaryInputs: VersionInputInfo[] | null = $derived(
		checkInfo?.inputs ?? info?.inputs ?? null
	);
	let checking = $state(initialReleaseUpdate?.requestState === 'loading');
	let manualReleaseCheckPending = false;
	let startingDevUpgrade = $state(false);
	let taggedReleaseBanner: TaggedReleaseBannerState = $state({ kind: 'loading' });
	let versionRows: VersionRow[] = $state([]);
	/** bcachefs-tools ref this ATNAS build ships with (system.info). When
	 * it differs from the pinned bcachefs row, we offer a one-click sync. */
	let recommendedBcachefs = $state<string | null>(null);
	let syncingBcachefs = $state(false);
	let status: UpdateStatus | null = $state(null);
	let loading = $state(true);
	let startingSwitch = $state(false);
	let startingUpgrade = $state(false);
	let upstreamExpanded = $state(false);
	let buildDirExpanded = $state(false);
	let pollInterval: ReturnType<typeof setInterval> | null = null;
	let logEl: HTMLPreElement | undefined = $state();
	let logCollapsed = $state(true);
	let taggedReleaseBannerRequestId = 0;
	let releaseCheckRequestId = 0;

	let generations: Generation[] = $state([]);
	let generationsLoading = $state(false);
	let generationsLoaded = $state(false);
	let editingLabel: number | null = $state(null);
	let editLabelValue = $state('');
	let labelFilter = $state('');

	let firmwareAvailable = $state(false);
	let firmwareDevices: FirmwareDevice[] = $state([]);
	let firmwareLoading = $state(false);
	let firmwareLoaded = $state(false);
	let firmwareUpdating: Record<string, boolean> = $state({});
	let canFlashFirmware = $state(false);
	// Apply-side blockers (today: Secure Boot enforcing — upstream
	// lanzaboote#591 breaks fwupd's EFI-capsule shim). Engine owns
	// the reason string; we render it verbatim in the banner and
	// tooltip so the wording stays consistent across surfaces.
	let firmwareConstraints: FirmwareConstraints | null = $state(null);

	const phases = versionUpdatePhases;

	// `versionUpdatePhases` lives in `lib/update-progress.ts` — outside this
	// route's translation scope — so its step labels are mapped by name here.
	// An unknown label (upstream added a step) falls back to the English text
	// rather than rendering a bare key.
	const VERSION_PHASE_KEYS: Record<string, string> = {
		Fetch: 'update.phaseFetch',
		Build: 'update.phaseBuild',
		Activate: 'update.phaseActivate',
		Done: 'update.phaseDone'
	};
	function phaseLabel(label: string): string {
		const key = VERSION_PHASE_KEYS[label];
		return key ? i18n.t(key) : label;
	}

	// Generation phases are local to this page, so their labels translate
	// directly. `marker` strings are journal text from systemd and must stay
	// byte-identical in both locales.
	const genPhases = $derived([
		{ label: i18n.t('update.phaseSwitch'), marker: '==> Switching to generation' },
		{ label: i18n.t('update.phaseActivate'), marker: '==> Activating generation' },
		{ label: i18n.t('update.phaseDone'), marker: '==> Switch to generation' }
	]);

	const currentPhase = $derived.by(() => {
		return reachedUpdatePhase(status?.log ?? '', phases);
	});

	const genCurrentPhase = $derived.by(() => {
		return reachedUpdatePhase(status?.log ?? '', genPhases);
	});

	const versionDirty = $derived.by(() =>
		versionRows.some((row) => row.url.trim() !== row.initialUrl || row.update)
	);

	const isDevBuild = $derived.by(() => {
		// Use banner data if available (most accurate)
		if (taggedReleaseBanner.kind === 'ready') {
			return !isOfficialTaggedReleaseUrl(taggedReleaseBanner.current_url);
		}
		// Fall back to version rows while banner is loading/switching
		const nastyRow = versionRows.find(r => r.name === 'nasty');
		if (nastyRow) {
			return !isOfficialTaggedReleaseUrl(nastyRow.url);
		}
		return false;
	});

	const upstreamBusy = $derived.by(() =>
		startingSwitch || startingUpgrade || startingDevUpgrade || status?.state === 'running'
	);

	const versionSelectionCount = $derived.by(() =>
		versionRows.filter((row) => row.update || row.url.trim() !== row.initialUrl).length
	);

	const filteredGenerations = $derived(
		labelFilter
			? generations.filter((g) => g.label?.toLowerCase().includes(labelFilter.toLowerCase()))
			: generations
	);

	const availableLabels = $derived(
		[...new Set(generations.map((g) => g.label).filter((l): l is string => !!l))].sort()
	);

	const versionStatusVisible = $derived.by(() => {
		return shouldShowUpdateStatus(status?.state ?? null);
	});

	const generationStatusVisible = $derived.by(() => {
		if (!status || status.state === 'idle') return false;
		return genCurrentPhase >= 0;
	});

	$effect(() => {
		if (status?.log && logEl) {
			logEl.scrollTop = logEl.scrollHeight;
		}
	});

	onMount(() => {
		const applyReleaseUpdate = (detail: ReleaseUpdateChangedDetail) => {
			if (manualReleaseCheckPending) return;
			checking = detail.requestState === 'loading';
			if (detail.requestState === 'ready') checkInfo = detail.info;
		};
		const handleReleaseUpdateChanged = (event: Event) => {
			applyReleaseUpdate((event as CustomEvent<ReleaseUpdateChangedDetail>).detail);
		};
		const onReconnect = () => {
			Promise.all([
				loadVersionPage(),
				loadStatus(),
				activeTab === 'firmware' && firmwareLoaded ? loadFirmware() : Promise.resolve()
			]);
		};

		Promise.all([
			loadVersionPage(),
			loadStatus()
		]).finally(() => {
			loading = false;
		});

		client.onReconnect(onReconnect);
		window.addEventListener(RELEASE_UPDATE_CHANGED_EVENT, handleReleaseUpdateChanged);
		const releaseUpdate = getReleaseUpdateSnapshot();
		if (releaseUpdate) applyReleaseUpdate(releaseUpdate);

		return () => {
			client.offReconnect(onReconnect);
			window.removeEventListener(RELEASE_UPDATE_CHANGED_EVENT, handleReleaseUpdateChanged);
		};
	});

	onDestroy(() => {
		stopPolling();
	});

	function versionLabel(name: string): string {
		switch (name) {
			case 'bcachefs-tools': return 'bcachefs-tools';
			case 'tailscale-nixpkgs': return i18n.t('update.labelTailscale');
			// v3: the wrapper flake's input key is still `nasty` (engine/flake identifier); show the product name.
		case 'nasty': return 'ATNAS';
			// Input names are flake identifiers, not copy.
			default: return name;
		}
	}

	/**
	 * Pull the human-meaningful ref out of a `github:owner/repo/ref` URL.
	 * For bcachefs-tools this lands on a tag (`v1.38.3`); for nasty and
	 * the Tailscale package source it is usually a tracked branch;
	 * either a tag or branch depending on channel. Fallback: the
	 * trailing path segment, or the raw URL if we can't parse it (e.g.
	 * git+https forks). nixpkgs isn't surfaced by the engine in
	 * canonical 0.0.9 shape (it always follows nasty), so it's not
	 * something this helper has to render.
	 */
	function trackingRef(url: string | null | undefined): string {
		if (!url) return '—';
		const match = url.match(/^github:[^/]+\/[^/]+\/(.+)$/);
		if (match) return match[1];
		return url;
	}

	function syncVersionRows(next: VersionInfo) {
		versionRows = next.inputs.map((input) => ({
			name: input.name,
			url: input.url,
			rev: input.rev,
			tag: input.tag ?? null,
			update: false,
			initialUrl: input.url,
			initialRev: input.rev
		}));
	}

	function isForcedVersionUpdate(row: VersionRow): boolean {
		return row.url.trim() !== row.initialUrl;
	}

	function isOfficialTaggedReleaseUrl(url: string): boolean {
		// ATNAS's engine pins the wrapper input to github:hnmrxz/atnas (see
		// DEFAULT_NASTY_OWNER/REPO in engine/atnas-system/src/update.rs). The
		// pre-rebrand upstream slug stays accepted because a wrapper rendered
		// before the rebrand still points there.
		return /^github:(hnmrxz\/atnas|nasty-project\/nasty)\/v\d+\.\d+\.\d+$/.test(url.trim());
	}

	function setTab(tab: Tab) {
		activeTab = tab;
		if (typeof window !== 'undefined') {
			window.location.hash = tab === 'version' ? '#version' : `#${tab}`;
		}
		if (tab === 'generations' && !generationsLoaded) void loadGenerations();
		if (tab === 'firmware' && !firmwareLoaded) void loadFirmware();
	}

	function readVersionPageAction(): string | null {
		if (typeof window === 'undefined') return null;
		return window.sessionStorage.getItem(VERSION_PAGE_ACTION_KEY);
	}

	function writeVersionPageAction(action: string | null) {
		if (typeof window === 'undefined') return;
		if (action) {
			window.sessionStorage.setItem(VERSION_PAGE_ACTION_KEY, action);
		} else {
			window.sessionStorage.removeItem(VERSION_PAGE_ACTION_KEY);
		}
	}

	async function loadVersionPage() {
		await withToast(async () => {
			const [nextInfo, nextVersion, nextBuildDir, sys] = await Promise.all([
				client.call<VersionInfo>('system.version.get'),
				client.call<UpdateInfo>('system.update.version'),
				client.call<UpdateBuildDirConfig>('system.update.build_dir.get'),
				client.call<{ bcachefs_recommended_ref: string | null }>('system.info').catch(() => null)
			]);
			info = nextVersion;
			buildDir = nextBuildDir;
			buildDirDraft = nextBuildDir.path ?? '';
			recommendedBcachefs = sys?.bcachefs_recommended_ref ?? null;
			syncVersionRows(nextInfo);
			if (readVersionPageAction() === 'version-switch') {
				taggedReleaseBanner = { kind: 'switching' };
			} else {
				void loadTaggedReleaseBanner();
			}
		});
	}

	async function loadTaggedReleaseBanner() {
		if (readVersionPageAction() === 'version-switch') {
			taggedReleaseBanner = { kind: 'switching' };
			return;
		}
		const requestId = ++taggedReleaseBannerRequestId;
		const prev = taggedReleaseBanner;
		if (prev.kind !== 'ready') {
			taggedReleaseBanner = { kind: 'loading' };
		}
		try {
			const releaseStatus = await client.call<VersionTaggedReleaseStatus>(
				'system.version.tagged_release_notice'
			);
			if (requestId === taggedReleaseBannerRequestId) {
				taggedReleaseBanner = { kind: 'ready', ...releaseStatus };
			}
		} catch (error) {
			if (requestId === taggedReleaseBannerRequestId && prev.kind !== 'ready') {
				taggedReleaseBanner = {
					kind: 'failure',
					message: error instanceof Error ? error.message : String(error)
				};
			}
			// If we already had release info, keep it rather than showing an error
		}
	}

	async function loadStatus() {
		await withToast(async () => {
			// Version-update start RPCs can spend several minutes in remote
			// preflight before they launch the transient unit. Requests on this
			// socket are serialized, so status reconciliation queued behind a
			// timed-out start must outwait that handler instead of timing out in
			// the default 10 seconds and leaving optimistic UI state behind.
			status = await client.call<UpdateStatus>('system.update.status', undefined, 300000);
			if (readVersionPageAction() === 'version-switch') {
				if (status?.state === 'running') {
					taggedReleaseBanner = { kind: 'switching' };
				} else {
					writeVersionPageAction(null);
					void loadTaggedReleaseBanner();
					// The switch finished. A bcachefs-tools-only switch
					// rebuilds + activates without restarting the engine, so
					// the WS never drops and the layout's reconnect-driven
					// sysInfo refresh never fires — the top-bar bcachefs chip
					// would stay stale until a manual reload. Nudge it (with a
					// few spaced retries, since a single fetch can race the
					// just-settling rebuild), and reload our rows so the
					// pinned ref / sync button update.
					sysInfoRefresh.triggerReconcile();
					void loadVersionPage();
				}
			}
			if (status?.state === 'running') startPolling();
		});
	}

	async function requestVersionSwitch() {
		if (!versionDirty) return;
		const changedUrls = versionRows.filter((row) => row.url.trim() !== row.initialUrl);
		const refreshed = versionRows.filter((row) => row.update || row.url.trim() !== row.initialUrl);
		const changedLabel = changedUrls.length > 0
			? changedUrls.map((row) => row.name).join(', ')
			: i18n.t('update.none');
		const refreshedLabel = refreshed.map((row) => row.name).join(', ');

		if (!await confirm(
			i18n.t('update.switchConfirmTitle'),
			i18n.t('update.switchConfirmBody', { refreshed: refreshedLabel, changed: changedLabel })
		)) return;

		await doVersionSwitch();
	}

	async function doVersionSwitch(inputs: VersionSwitchInput[] = versionRows.map((row) => ({
		name: row.name,
		url: row.url.trim(),
		update: row.update
	}))) {
		startingSwitch = true;
		writeVersionPageAction('version-switch');
		taggedReleaseBanner = { kind: 'switching' };
		logCollapsed = false;
		status = { state: 'running', log: '', reboot_required: false, webui_changed: false };
		clearReleaseUpdateCheck();
		const result = await withToast(
			() => client.call('system.version.switch', {
				inputs
			}, 120000),
			i18n.t('update.switchStarted')
		);
		if (result !== undefined) {
			startPolling();
		} else {
			writeVersionPageAction(null);
			// Reconcile with systemd instead of leaving the optimistic empty
			// running state behind. This also catches a request that started
			// server-side despite a transport timeout.
			await loadStatus();
			void loadTaggedReleaseBanner();
		}
		startingSwitch = false;
	}

	// Offer a one-click bcachefs sync when the operator's pinned ref
	// differs from the ref this ATNAS build ships with (#457-adjacent).
	const bcachefsRow = $derived(versionRows.find((r) => r.name === 'bcachefs-tools'));
	const bcachefsSyncAvailable = $derived(
		!!recommendedBcachefs &&
			!!bcachefsRow &&
			trackingRef(bcachefsRow.initialUrl) !== recommendedBcachefs
	);

	async function syncBcachefsToBundled() {
		if (!recommendedBcachefs) return;
		const inputs = buildBcachefsSyncInputs(versionRows, recommendedBcachefs);
		if (!inputs) return;
		if (
			!(await confirm(
				i18n.t('update.bcachefsConfirmTitle', { ref: recommendedBcachefs }),
				i18n.t('update.bcachefsConfirmBody', { ref: recommendedBcachefs }),
				{ confirmLabel: i18n.t('update.confirmSwitch'), cancelLabel: i18n.t('common.cancel') }
			))
		)
			return;
		syncingBcachefs = true;
		await doVersionSwitch(inputs);
		syncingBcachefs = false;
	}

	async function upgradeTaggedRelease() {
		if (taggedReleaseBanner.kind !== 'ready' || taggedReleaseBanner.current_is_latest_standard_url) return;
		if (!await confirm(
			i18n.t('update.taggedConfirmTitle'),
			i18n.t('update.taggedConfirmBody', { tag: taggedReleaseBanner.latest_tag }),
			{ confirmLabel: i18n.t('update.confirmGoOn'), cancelLabel: i18n.t('update.confirmDecline') }
		)) return;
		startingUpgrade = true;
		logCollapsed = false;
		status = { state: 'running', log: '', reboot_required: false, webui_changed: false };
		clearReleaseUpdateCheck();
		const result = await withToast(
			() => client.call('system.version.upgrade_tagged_release', undefined, 120000),
			i18n.t('update.taggedStarted')
		);
		if (result !== undefined) {
			startPolling();
		} else {
			await loadStatus();
		}
		startingUpgrade = false;
	}

	async function checkForUpdates() {
		const requestId = ++releaseCheckRequestId;
		manualReleaseCheckPending = true;
		checking = true;
		publishReleaseUpdate(checkInfo ?? info, 'loading');
		try {
			const next = await requestReleaseUpdateCheck(client);
			if (requestId !== releaseCheckRequestId) return;
			checkInfo = next;
			publishReleaseUpdate(checkInfo, 'ready');
		} catch {
			if (requestId !== releaseCheckRequestId) return;
			checkInfo = null;
			publishReleaseUpdate(null, 'failed');
		} finally {
			if (requestId === releaseCheckRequestId) {
				manualReleaseCheckPending = false;
				checking = false;
			}
		}
	}

	function clearReleaseUpdateCheck() {
		releaseCheckRequestId++;
		manualReleaseCheckPending = false;
		invalidateReleaseUpdateCheck();
		checking = false;
		checkInfo = null;
		publishReleaseUpdate(null, 'idle');
	}

	async function saveBuildDir() {
		savingBuildDir = true;
		const next = await withToast(
			() => client.call<UpdateBuildDirConfig>('system.update.build_dir.set', {
				path: buildDirDraft || null
			}),
			buildDirDraft
				? i18n.t('update.buildSpilloverSet', { path: buildDirDraft })
				: i18n.t('update.buildSpilloverDisabled')
		);
		if (next) {
			buildDir = next;
			buildDirDraft = next.path ?? '';
		}
		savingBuildDir = false;
	}

	async function upgradeDevBuild() {
		if (!await confirm(
			i18n.t('update.devConfirmTitle'),
			i18n.t('update.devConfirmBody')
		)) return;

		startingDevUpgrade = true;
		logCollapsed = false;
		status = { state: 'running', log: '', reboot_required: false, webui_changed: false };
		clearReleaseUpdateCheck();
		const result = await withToast(
			() => client.call('system.version.switch', {
				inputs: versionRows.map((row) => ({
					name: row.name,
					url: row.url.trim(),
					// Development upgrades keep the deliberately independent
					// Tailscale channel pinned. Its row in Upstream is the only
					// place that opts into refreshing that package source.
					update: row.name !== 'tailscale-nixpkgs'
				}))
			}, 120000),
			i18n.t('update.devStarted')
		);
		if (result !== undefined) {
			startPolling();
		} else {
			await loadStatus();
		}
		startingDevUpgrade = false;
	}

	function startPolling() {
		stopPolling();
		// Tell the RPC client an engine restart is imminent — the activate
		// phase will tear down the WebSocket and the reconnect should be
		// aggressive (sub-second retries, fast reload escape hatch) instead
		// of the normal 1-5 s backoff. See rpc.ts:setAggressiveReconnect.
		client.setAggressiveReconnect(true);
		pollInterval = setInterval(async () => {
			try {
					status = await client.call<UpdateStatus>('system.update.status');
					if (status && (status.state === 'success' || status.state === 'failed')) {
						stopPolling();
						clearReleaseUpdateCheck();
						await loadVersionPage();
						writeVersionPageAction(null);
						// Nudge the layout's cached sysInfo so the top-bar
						// bcachefs chip clears without a manual reload. The
						// same nudge exists in loadStatus() for the
						// came-back-to-the-page case, but when the operator
						// sits here watching the rebuild, THIS branch detects
						// completion — and a bcachefs-tools-only switch never
						// restarts the engine, so the reconnect-driven refresh
						// doesn't fire either. Reconcile (spaced retries), not
						// a single trigger: the fetch can race the settling
						// rebuild.
						sysInfoRefresh.triggerReconcile();
						if (status.state === 'success') {
						if (status.webui_changed) refreshState.set();
						if (status.reboot_required) rebootState.set();
						setTimeout(() => { logCollapsed = true; }, 3000);
					}
				}
			} catch {
				// Rebuild can restart services and briefly drop the socket.
			}
		}, 3000);
	}

	function stopPolling() {
		if (pollInterval) {
			clearInterval(pollInterval);
			pollInterval = null;
		}
		// Restart window over (success / failed / cancelled / navigated away)
		// — go back to the normal reconnect cadence.
		client.setAggressiveReconnect(false);
	}

	function formatLog(log: string): string {
		return log.replace(
			/(^.+: Consumed .+)$/m,
			(line) => line.replace(/, /g, ',\n  ')
		);
	}

	async function loadGenerations() {
		generationsLoading = true;
		try {
			generations = await client.call<Generation[]>('system.generations.list');
		} catch {
			generations = [];
		}
		generationsLoading = false;
		generationsLoaded = true;
	}

	async function switchGeneration(gen: number) {
		if (!await confirm(
			i18n.t('update.genSwitchConfirmTitle', { generation: gen }),
			i18n.t('update.genSwitchConfirmBody')
		)) return;

		logCollapsed = false;
		status = { state: 'running', log: '', reboot_required: false, webui_changed: false };
		clearReleaseUpdateCheck();
		const ok = await withToast(
			() => client.call('system.generations.switch', { generation: gen }),
			i18n.t('update.genSwitching', { generation: gen })
		);
		if (ok !== undefined) startPolling();
	}

	async function saveLabel(gen: number) {
		await withToast(
			() => client.call('system.generations.label', {
				generation: gen,
				label: editLabelValue.trim() || null
			}),
			editLabelValue.trim() ? i18n.t('update.labelSaved') : i18n.t('update.labelRemoved')
		);
		editingLabel = null;
		await loadGenerations();
	}

	async function deleteGeneration(gen: number) {
		if (!await confirm(
			i18n.t('update.genDeleteConfirmTitle', { generation: gen }),
			i18n.t('update.genDeleteConfirmBody')
		)) return;

		await withToast(
			() => client.call('system.generations.delete', { generation: gen }),
			i18n.t('update.genDeleted', { generation: gen })
		);
		await loadGenerations();
	}

	function startEditLabel(gen: Generation) {
		editingLabel = gen.generation;
		editLabelValue = gen.label ?? '';
	}

	async function loadFirmware() {
		firmwareLoading = true;
		canFlashFirmware = false;
		try {
			const identity = await client.call<AuthMe>('auth.me');
			canFlashFirmware = hasRootEquivalentAccess(identity.role, identity.scoped);
		} catch { /* Fail closed if session details are unavailable. */ }
		try {
			firmwareAvailable = await client.call<boolean>('firmware.available');
			if (firmwareAvailable) {
				const [devices, constraints] = await Promise.all([
					canFlashFirmware
						? client.call<FirmwareDevice[]>('firmware.check')
						: client.call<FirmwareDevice[]>('firmware.devices'),
					client.call<FirmwareConstraints>('firmware.constraints'),
				]);
				firmwareDevices = devices;
				firmwareConstraints = constraints;
			}
		} catch {
			// Ignore fwupd errors in the page shell.
		}
		firmwareLoading = false;
		firmwareLoaded = true;
	}

	async function updateFirmware(deviceId: string) {
		if (!canFlashFirmware) return;
		if (!await confirm(
			i18n.t('update.firmwareConfirmTitle'),
			i18n.t('update.firmwareConfirmBody')
		)) return;
		firmwareUpdating[deviceId] = true;
		const result = await withToast(
			() => client.call<FirmwareUpdateResult>('firmware.update', { device_id: deviceId }),
			i18n.t('update.firmwareApplied')
		);
		firmwareUpdating[deviceId] = false;
		if (result?.reboot_required) rebootState.set();
		await loadFirmware();
	}
</script>
<!-- Heading level 1 for this route: the shell repeats the same text in the top
     bar, but a screen-reader user needs a heading landmark on the page itself. -->
	<h1 class="sr-only">{i18n.t('nav.update')}</h1>


{#if loading}
	<p class="text-muted-foreground">{i18n.t('update.loading')}</p>
{:else}
	<div class="mb-6 flex border-b border-border">
		<button
			onclick={() => setTab('version')}
			class="px-4 py-2 text-sm font-medium transition-colors {activeTab === 'version'
				? 'border-b-2 border-primary text-foreground'
				: 'text-muted-foreground hover:text-foreground'}"
		>{i18n.t('update.tabVersion')}</button>
		<button
			onclick={() => setTab('generations')}
			class="px-4 py-2 text-sm font-medium transition-colors {activeTab === 'generations'
				? 'border-b-2 border-primary text-foreground'
				: 'text-muted-foreground hover:text-foreground'}"
		>{i18n.t('update.tabGenerations')}</button>
		<button
			onclick={() => setTab('firmware')}
			class="px-4 py-2 text-sm font-medium transition-colors {activeTab === 'firmware'
				? 'border-b-2 border-primary text-foreground'
				: 'text-muted-foreground hover:text-foreground'}"
		>{i18n.t('update.tabFirmware')}</button>
	</div>

	{#if activeTab === 'version'}
		{#if info?.last_attempt === 'failed' && status?.state !== 'running'}
			<Card class="mb-4 border-warning/50 bg-warning/5">
				<CardContent class="py-3">
					<div class="flex items-start gap-3 text-sm">
						<span class="mt-0.5 text-warning-foreground">⚠</span>
						<div class="flex-1">
							<div class="font-medium text-warning-foreground">{i18n.t('update.lastAttemptFailed')}</div>
							<p class="mt-1 text-muted-foreground">
								{i18n.t('update.lastAttemptBody1')}
								<code class="font-mono text-xs">atnas-cleanup all</code>{i18n.t('update.lastAttemptBody2')}
								<code class="font-mono text-xs">/boot</code>{i18n.t('update.lastAttemptBody3')}
							</p>
						</div>
					</div>
				</CardContent>
			</Card>
		{/if}
		{#if checkInfo?.error}
			<Card class="mb-4 border-warning/50 bg-warning/5">
				<CardContent class="py-3">
					<div class="flex items-start gap-3 text-sm">
						<span class="mt-0.5 text-warning-foreground">⚠</span>
						<div class="flex-1">
							<div class="flex flex-wrap items-center justify-between gap-2">
								<div class="font-medium text-warning-foreground">{i18n.t('update.githubUnreachable')}</div>
								<Button size="xs" variant="secondary" onclick={checkForUpdates} disabled={checking}>
									{checking ? i18n.t('update.retrying') : i18n.t('common.retry')}
								</Button>
							</div>
							<p class="mt-1 break-words font-mono text-xs text-muted-foreground">{checkInfo.error}</p>
							<p class="mt-2 text-muted-foreground">
								{i18n.t('update.staleTracking')}
							</p>
						</div>
					</div>
				</CardContent>
			</Card>
		{/if}
		<Card class="mb-6">
			<CardContent class="pt-6">
				<div class="rounded-lg border border-border/60 text-sm">
					<div class="grid grid-cols-1 lg:grid-cols-2">
						<!-- Left: Current build / updates -->
						<div class="{isDevBuild ? 'bg-primary/5' : 'bg-muted/10'}">
							<div class="flex items-center gap-2 border-b border-border/30 px-4 py-2">
								<span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{isDevBuild ? i18n.t('update.developmentBuild') : i18n.t('update.currentVersion')}</span>
								{#if isDevBuild}
									<span class="text-xs text-muted-foreground">·</span>
									<code class="text-xs text-muted-foreground">{taggedReleaseBanner.kind === 'ready' ? taggedReleaseBanner.current_url : ''}</code>
								{/if}
							</div>
							<div class="px-4 py-3">
								<table class="w-full text-sm">
									<thead>
										<tr class="text-left text-xs uppercase tracking-wide text-muted-foreground">
											<th class="pb-1 pr-4 font-medium">{i18n.t('update.colInput')}</th>
											<th class="pb-1 pr-4 font-medium">{i18n.t('update.colLocked')}</th>
											<th class="pb-1 font-medium">{i18n.t('update.colTracking')}</th>
										</tr>
									</thead>
									<tbody>
										{#if summaryInputs}
											{#each summaryInputs as input}
												<tr>
													<td class="pr-4 align-top text-muted-foreground">{versionLabel(input.name)}</td>
													<td class="pr-4 align-top font-mono font-semibold">{pinnedLabel(input.tag ?? null, input.rev)}</td>
													<td class="align-top font-mono">
														{#if input.name === 'nasty'}
															{#if !isDevBuild && taggedReleaseBanner.kind === 'ready'}
																{#if taggedReleaseBanner.current_is_latest_standard_url}
																	{taggedReleaseBanner.latest_tag} <span class="text-xs text-muted-foreground">{i18n.t('update.upToDate')}</span>
																{:else}
																	<span class="text-warning-foreground">{taggedReleaseBanner.latest_tag}</span> <span class="text-xs text-muted-foreground">{i18n.t('update.new')}</span>
																{/if}
															{:else if isDevBuild && checkInfo?.update_available === true}
																<span class="text-warning-foreground">{checkInfo.latest_version}</span>
															{:else if isDevBuild && checkInfo?.update_available === false}
																<span class="text-muted-foreground">{trackingRef(input.url)} <span class="text-xs">{i18n.t('update.upToDate')}</span></span>
															{:else}
																<span class="text-muted-foreground">{trackingRef(input.url)}</span>
															{/if}
														{:else}
															<span class="text-muted-foreground">{trackingRef(input.url)}</span>
														{/if}
													</td>
												</tr>
											{/each}
										{:else}
											<tr>
												<td class="pr-4 text-muted-foreground">nasty</td>
												<td class="pr-4 font-mono font-semibold">{info?.current_version ?? '—'}</td>
												<td class="font-mono text-muted-foreground">—</td>
											</tr>
										{/if}
									</tbody>
								</table>
								<div class="mt-3 flex gap-2">
									{#if isDevBuild}
										<Button size="sm" variant="secondary" onclick={checkForUpdates} disabled={checking || upstreamBusy}>
											{checking ? i18n.t('update.checking') : i18n.t('update.checkForUpdates')}
										</Button>
										{#if checkInfo?.update_available}
											<Button size="sm" class="border-warning/70 hover:border-warning" onclick={upgradeDevBuild} disabled={startingDevUpgrade || status?.state === 'running'}>
												{startingDevUpgrade ? i18n.t('update.starting') : i18n.t('update.upgrade')}
											</Button>
										{/if}
										{#if bcachefsSyncAvailable}
											<Button size="sm" variant="secondary" onclick={syncBcachefsToBundled} disabled={syncingBcachefs || status?.state === 'running'}
												title={i18n.t('update.syncBcachefsTitle')}>
												{syncingBcachefs ? i18n.t('update.switching') : i18n.t('update.syncBcachefs', { ref: recommendedBcachefs ?? '' })}
											</Button>
										{/if}
									{:else if taggedReleaseBanner.kind === 'ready' && !taggedReleaseBanner.current_is_latest_standard_url}
										<Button size="sm" class="border-warning/70 hover:border-warning" onclick={upgradeTaggedRelease} disabled={startingUpgrade || status?.state === 'running'}>
											{startingUpgrade ? i18n.t('update.starting') : i18n.t('update.upgrade')}
										</Button>
									{/if}
								</div>
							</div>
						</div>

						<!-- Right: Tagged release -->
						<div class="border-t lg:border-t-0 lg:border-l border-border/30">
							<div class="flex items-center gap-2 border-b border-border/30 px-4 py-2">
								<span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{i18n.t('update.taggedRelease')}</span>
								{#if taggedReleaseBanner.kind === 'loading'}
									<span class="text-xs text-muted-foreground">· {i18n.t('update.fetching')}</span>
								{:else if taggedReleaseBanner.kind === 'failure'}
									<span class="text-xs text-warning-foreground">· {i18n.t('update.lookupFailed')}</span>
								{/if}
							</div>
							<div class="px-4 py-3">
								{#if taggedReleaseBanner.kind === 'ready'}
									<table class="text-sm">
										<tbody>
										<tr>
											<td class="pr-4 text-muted-foreground">{i18n.t('update.latest')}</td>
											<td class="font-mono font-semibold">{taggedReleaseBanner.latest_tag}</td>
										</tr>
										</tbody>
									</table>
									{#if isDevBuild && !taggedReleaseBanner.current_is_latest_standard_url}
										<div class="mt-3">
											<Button size="sm" variant="secondary" onclick={upgradeTaggedRelease} disabled={startingUpgrade || status?.state === 'running'}>
												{startingUpgrade ? i18n.t('update.starting') : i18n.t('update.switchToRelease')}
											</Button>
										</div>
									{:else if taggedReleaseBanner.current_is_latest_standard_url}
										<div class="mt-2 text-xs text-muted-foreground">{i18n.t('update.onThisRelease')}</div>
									{/if}
								{:else if taggedReleaseBanner.kind === 'failure'}
									<div class="text-xs text-muted-foreground">{taggedReleaseBanner.message}</div>
								{:else if taggedReleaseBanner.kind !== 'loading'}
									<div class="text-xs text-muted-foreground">{i18n.t('update.releaseFetchFailed')}</div>
								{/if}
							</div>
						</div>
					</div>
				</div>

				<div class="rounded-lg border border-border/60">
					<button
						onclick={() => { upstreamExpanded = !upstreamExpanded; }}
						class="flex w-full items-center gap-2 px-4 py-3 text-left transition-colors hover:bg-muted/20"
					>
						{#if upstreamExpanded}
							<ChevronDown class="h-4 w-4 shrink-0 text-muted-foreground" />
						{:else}
							<ChevronRight class="h-4 w-4 shrink-0 text-muted-foreground" />
						{/if}
						<div class="flex-1">
							<div class="font-medium">{i18n.t('update.upstream')}</div>
							<div class="text-xs text-muted-foreground">{i18n.t('update.upstreamHelp')}</div>
						</div>
					</button>

					{#if upstreamExpanded}
						<div class="space-y-4 border-t border-border/60 p-4 {upstreamBusy ? 'pointer-events-none opacity-50' : ''}">
							<div class="space-y-3">
								{#each versionRows as row}
									<div class="rounded-lg border border-border/60 p-4">
										<div class="mb-2 flex items-center justify-between gap-3">
											<div class="font-medium">{versionLabel(row.name)}</div>
											<div class="flex items-center gap-2 text-xs">
												<span class="text-muted-foreground">{i18n.t('update.locked')}</span>
												<Badge variant="secondary" class="font-mono">{pinnedLabel(row.tag, row.rev)}</Badge>
											</div>
										</div>
										<div class="flex flex-col gap-3 lg:flex-row lg:items-center">
											<div class="flex-1">
												<Input
													bind:value={row.url}
													disabled={startingSwitch || status?.state === 'running'}
													class="font-mono text-sm"
												/>
											</div>
											<label class="flex items-center gap-2 text-sm text-muted-foreground lg:w-28 lg:justify-end">
												<input
													type="checkbox"
													checked={row.update || isForcedVersionUpdate(row)}
													disabled={startingSwitch || status?.state === 'running' || isForcedVersionUpdate(row)}
													onchange={(event) => {
														row.update = (event.currentTarget as HTMLInputElement).checked;
													}}
													class="h-4 w-4 rounded border-input"
												/>
												<span>{i18n.t('update.updateLabel')}</span>
											</label>
										</div>
										{#if row.name === 'tailscale-nixpkgs'}
											<p class="mt-2 text-xs text-muted-foreground">
												{i18n.t('update.tailscaleNote')}
											</p>
										{/if}
									</div>
								{/each}
							</div>

							<div class="flex flex-wrap items-center justify-between gap-3">
								<p class="text-xs text-muted-foreground">
									{#if versionSelectionCount > 0}
										{i18n.t(versionSelectionCount === 1 ? 'update.inputSelectedOne' : 'update.inputSelectedMany', { count: versionSelectionCount })}
									{:else}
										{i18n.t('update.noSelection')}
									{/if}
								</p>
								<Button
									size="sm"
									onclick={requestVersionSwitch}
									disabled={!versionDirty || startingSwitch || status?.state === 'running'}
								>
									{startingSwitch ? i18n.t('update.starting') : i18n.t('update.switchButton')}
								</Button>
							</div>
						</div>
					{/if}
				</div>

				{#if buildDir && buildDir.available_pools.length > 0}
					<div class="mt-3 rounded-lg border border-border/60">
						<button
							onclick={() => { buildDirExpanded = !buildDirExpanded; }}
							class="flex w-full items-center gap-2 px-4 py-3 text-left transition-colors hover:bg-muted/20"
						>
							{#if buildDirExpanded}
								<ChevronDown class="h-4 w-4 shrink-0 text-muted-foreground" />
							{:else}
								<ChevronRight class="h-4 w-4 shrink-0 text-muted-foreground" />
							{/if}
							<div class="flex-1">
								<div class="font-medium">{i18n.t('update.buildOverrideTitle')}</div>
								<div class="text-xs text-muted-foreground">
									{#if buildDir.path}
									{i18n.t('update.buildOverrideActive')} <code class="font-mono">{buildDir.resolved}</code>{i18n.t('update.sentenceEnd')}
									{:else}
										{i18n.t('update.buildOverrideHint')}
									{/if}
								</div>
							</div>
						</button>

						{#if buildDirExpanded}
							<div class="space-y-3 border-t border-border/60 p-4">
								<p class="text-xs text-muted-foreground">
									{i18n.t('update.buildIntro1')} <code class="font-mono">/tmp</code> {i18n.t('update.buildIntro2')} <strong>{i18n.t('update.buildIntroWarn')}</strong> {i18n.t('update.buildIntro3')} <code class="font-mono">NIX_REMOTE=local</code>{i18n.t('update.buildIntro4')} <code class="font-mono">--option build-dir &lt;pool&gt;/.atnas-nix-build</code>{i18n.t('update.buildIntro5')}
									<strong>{i18n.t('update.buildNote1')} <code class="font-mono">/nix/store</code>{i18n.t('update.buildNote2')}</strong> {i18n.t('update.buildNote3')} <code class="font-mono">atnas-cleanup</code>{i18n.t('update.buildNote4')}
								</p>
								<div class="flex flex-col gap-3 sm:flex-row sm:items-center">
									<select
										bind:value={buildDirDraft}
										disabled={savingBuildDir || status?.state === 'running'}
										class="h-9 flex-1 rounded-md border border-input bg-transparent px-2 text-sm"
									>
										<option value="">{i18n.t('update.buildDefault')}</option>
										{#each buildDir.available_pools as pool}
											<option value={pool}>{i18n.t('update.buildSpillTo', { pool })}</option>
										{/each}
									</select>
									<Button
										size="sm"
										onclick={saveBuildDir}
										disabled={savingBuildDir || status?.state === 'running' || buildDirDraft === (buildDir.path ?? '')}
									>
										{savingBuildDir ? i18n.t('update.saving') : i18n.t('common.save')}
									</Button>
								</div>
							</div>
						{/if}
					</div>
				{/if}
			</CardContent>
		</Card>

		{#if versionStatusVisible}
			<Card class="mb-6">
				<CardContent class="py-5">
					<div class="mb-5 flex items-center">
						{#each phases as phase, i}
							{@const done = currentPhase >= i}
							{@const active = status?.state === 'running' && currentPhase === i - 1}
							{@const failed = status?.state === 'failed' && !done}
							<div class="flex items-center gap-0">
								<div class="flex flex-col items-center gap-1">
									<div class="flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-semibold transition-all {
										done   ? 'border-primary bg-primary text-primary-foreground' :
										active ? 'border-primary/60 bg-transparent text-primary animate-pulse' :
										failed ? 'border-destructive bg-transparent text-destructive-foreground' :
										         'border-border bg-transparent text-muted-foreground'
									}">
										{#if done}✓{:else if active}…{:else if failed}✕{:else}{i + 1}{/if}
									</div>
									<span class="text-xs font-medium {done ? 'text-info-foreground' : active ? 'text-info-foreground' : failed ? 'text-destructive-foreground' : 'text-muted-foreground'}">{phaseLabel(phase.label)}</span>
								</div>
								{#if i < phases.length - 1}
									<div class="mx-1 mb-3.5 h-px w-12 {currentPhase > i ? 'bg-primary' : 'bg-border'}"></div>
								{/if}
							</div>
						{/each}
						{#if status?.state === 'failed'}
							<span class="ml-4 text-sm text-destructive-foreground">{i18n.t('update.failed')}</span>
						{/if}
					</div>

					{#if status?.log}
						{#if status.state !== 'running'}
							<button
								onclick={() => logCollapsed = !logCollapsed}
								class="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
							>
								<span class="inline-block transition-transform {logCollapsed ? '' : 'rotate-180'}">▾</span>
								{logCollapsed ? i18n.t('update.showOutput') : i18n.t('update.hideOutput')}
							</button>
						{/if}
						{#if status.state === 'running' || !logCollapsed}
							<!-- svelte-ignore a11y_no_noninteractive_tabindex (scrollable log region: keyboard focusable, axe scrollable-region-focusable) -->
							<pre role="region" aria-label={i18n.t('update.outputLabel')} tabindex="0" bind:this={logEl} class="mt-3 max-h-64 overflow-auto rounded bg-secondary p-3 text-xs leading-relaxed">{formatLog(status.log)}</pre>
						{/if}
					{/if}

					{#if status?.state === 'failed'}
						<p class="mt-4 text-xs text-muted-foreground">
							{i18n.t('update.failedHintBefore')} <code class="font-mono">atnas-cleanup all</code>{i18n.t('update.failedHintAfter')}
						</p>
						<div class="mt-3 flex gap-2">
							<Button variant="secondary" size="sm" onclick={() => status = { state: 'idle', log: '', reboot_required: false, webui_changed: false }}>{i18n.t('common.dismiss')}</Button>
						</div>
					{/if}
				</CardContent>
			</Card>
		{/if}
	{:else if activeTab === 'generations'}
		<Card>
			<CardContent class="py-5">
				<div class="mb-4 flex items-center justify-between">
					<div>
						<h2 class="text-base font-semibold">{i18n.t('update.generationsTitle')}</h2>
						<p class="text-xs text-muted-foreground">{i18n.t('update.generationsHelp')}</p>
					</div>
					<div class="flex items-center gap-2">
						{#if availableLabels.length > 0}
							<select
								bind:value={labelFilter}
								class="rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
							>
								<option value="">{i18n.t('update.allLabels')}</option>
								{#each availableLabels as label}
									<option value={label}>{label}</option>
								{/each}
							</select>
						{/if}
						<Button size="sm" variant="outline" onclick={loadGenerations} disabled={generationsLoading}>
							{generationsLoading ? i18n.t('update.loading') : i18n.t('common.reload')}
						</Button>
					</div>
				</div>

				<!--
					Learned the hard way, on a real appliance, twice: crossing the nftables
					table rename is only safe through a generation's own baseline
					transaction. A live switch leaves the OTHER generation's table in place,
					and deleting either one from a remote shell can remove the rules that are
					actually enforcing - which is exactly what took the box off the network
					during the migration drill. So the instruction is: reboot.
				-->
				<div class="mb-4 rounded-md border border-destructive/40 bg-destructive/5 p-3">
					<p class="text-sm font-semibold text-destructive-foreground">{i18n.t('update.rollbackTitle')}</p>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('update.rollbackBody')}</p>
					<ul class="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
						<li>{i18n.t('update.rollbackStep1')}</li>
						<li>{i18n.t('update.rollbackStep2')}</li>
						<li>{i18n.t('update.rollbackStep3')}</li>
					</ul>
				</div>

				{#if generationsLoading && !generationsLoaded}
					<p class="text-sm text-muted-foreground">{i18n.t('update.generationsLoading')}</p>
				{:else if filteredGenerations.length === 0}
					<p class="text-sm text-muted-foreground">{labelFilter ? i18n.t('update.noGenerationsMatch') : i18n.t('update.noGenerations')}</p>
				{:else}
					<div class="overflow-x-auto">
						<table class="w-full text-sm">
							<thead>
								<tr class="border-b border-border text-left text-xs text-muted-foreground">
									<th class="pb-2 pr-4">#</th>
									<th class="pb-2 pr-4">{i18n.t('update.colDate')}</th>
									<th class="pb-2 pr-4">ATNAS</th>
									<th class="pb-2 pr-4">{i18n.t('update.colKernel')}</th>
									<th class="pb-2 pr-4">{i18n.t('update.colStatus')}</th>
									<th class="pb-2 pr-4">{i18n.t('update.colLabel')}</th>
									<th class="pb-2 text-right">{i18n.t('update.colActions')}</th>
								</tr>
							</thead>
							<tbody>
								{#each filteredGenerations as gen}
									<tr class="border-b border-border/50 {gen.current ? 'bg-primary/5' : ''} {gen.booted && !gen.current ? 'bg-warning/5' : ''}">
										<td class="py-2.5 pr-4 font-mono font-semibold">{gen.generation}</td>
										<td class="py-2.5 pr-4 font-mono text-xs">{gen.date}</td>
										<td class="py-2.5 pr-4 font-mono text-xs">{gen.nasty_version ?? '—'}</td>
										<td class="py-2.5 pr-4 font-mono text-xs">{gen.kernel_version}</td>
										<td class="py-2.5 pr-4">
											{#if gen.current && gen.booted}
												<span class="rounded-md border border-success/50 bg-success/15 px-2 py-0.5 text-xs font-medium text-success-foreground">{i18n.t('update.genActiveBooted')}</span>
											{:else if gen.current}
												<span class="rounded-md border border-info/50 bg-info/15 px-2 py-0.5 text-xs font-medium text-info-foreground">{i18n.t('update.genActive')}</span>
											{:else if gen.booted}
												<span class="rounded-md border border-warning/50 bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-foreground">{i18n.t('update.genBooted')}</span>
											{/if}
										</td>
										<td class="py-2.5 pr-4">
											{#if editingLabel === gen.generation}
												<div class="flex items-center gap-1">
													<input
														type="text"
														bind:value={editLabelValue}
														class="w-28 rounded-md border border-input bg-background px-2 py-0.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
														placeholder={i18n.t('update.labelPlaceholder')}
														onkeydown={(e) => {
															if (e.key === 'Enter') saveLabel(gen.generation);
															if (e.key === 'Escape') editingLabel = null;
														}}
													/>
													<button onclick={() => saveLabel(gen.generation)} class="text-success-foreground hover:text-success-foreground" title={i18n.t('common.save')}>
														<Check class="h-3.5 w-3.5" />
													</button>
													<button onclick={() => editingLabel = null} class="text-muted-foreground hover:text-foreground" title={i18n.t('common.cancel')}>
														<X class="h-3.5 w-3.5" />
													</button>
												</div>
											{:else if gen.label}
												<button
													onclick={() => startEditLabel(gen)}
													class="flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs text-foreground transition-colors hover:bg-accent"
												>
													<Tag class="h-3 w-3" />{gen.label}
												</button>
											{:else}
												<button
													onclick={() => startEditLabel(gen)}
													class="text-muted-foreground transition-colors hover:text-muted-foreground"
													title={i18n.t('update.addLabel')}
												>
													<Tag class="h-3.5 w-3.5" />
												</button>
											{/if}
										</td>
										<td class="py-2.5 text-right">
											<div class="flex items-center justify-end gap-1">
												{#if !gen.current}
													<button
														onclick={() => switchGeneration(gen.generation)}
														class="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
														title={i18n.t('update.switchToGeneration')}
														disabled={status?.state === 'running'}
													>
														<ArrowRightLeft class="h-4 w-4" />
													</button>
													<button
														onclick={() => deleteGeneration(gen.generation)}
														class="rounded-md p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive-foreground"
														title={i18n.t('update.deleteGeneration')}
														disabled={gen.booted || status?.state === 'running'}
													>
														<Trash2 class="h-4 w-4" />
													</button>
												{/if}
											</div>
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{/if}
			</CardContent>
		</Card>

		{#if generationStatusVisible}
			<Card class="mt-6">
				<CardContent class="py-5">
					<div class="mb-5 flex items-center">
						{#each genPhases as phase, i}
							{@const done = genCurrentPhase >= i}
							{@const active = status?.state === 'running' && genCurrentPhase === i - 1}
							{@const failed = status?.state === 'failed' && !done}
							<div class="flex items-center gap-0">
								<div class="flex flex-col items-center gap-1">
									<div class="flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-semibold transition-all {
										done   ? 'border-primary bg-primary text-primary-foreground' :
										active ? 'border-primary/60 bg-transparent text-primary animate-pulse' :
										failed ? 'border-destructive bg-transparent text-destructive-foreground' :
										         'border-border bg-transparent text-muted-foreground'
									}">
										{#if done}✓{:else if active}…{:else if failed}✕{:else}{i + 1}{/if}
									</div>
									<span class="text-xs font-medium {done ? 'text-info-foreground' : active ? 'text-info-foreground' : failed ? 'text-destructive-foreground' : 'text-muted-foreground'}">{phase.label}</span>
								</div>
								{#if i < genPhases.length - 1}
									<div class="mx-1 mb-3.5 h-px w-12 {genCurrentPhase > i ? 'bg-primary' : 'bg-border'}"></div>
								{/if}
							</div>
						{/each}
						{#if status?.state === 'failed'}
							<span class="ml-4 text-sm text-destructive-foreground">{i18n.t('update.failed')}</span>
						{/if}
					</div>

					{#if status?.log}
						{#if status.state !== 'running'}
							<button
								onclick={() => logCollapsed = !logCollapsed}
								class="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
							>
								<span class="inline-block transition-transform {logCollapsed ? '' : 'rotate-180'}">▾</span>
								{logCollapsed ? i18n.t('update.showOutput') : i18n.t('update.hideOutput')}
							</button>
						{/if}
						{#if status.state === 'running' || !logCollapsed}
							<!-- svelte-ignore a11y_no_noninteractive_tabindex (scrollable log region: keyboard focusable, axe scrollable-region-focusable) -->
							<pre role="region" aria-label={i18n.t('update.outputLabel')} tabindex="0" bind:this={logEl} class="mt-3 max-h-64 overflow-auto rounded bg-secondary p-3 text-xs leading-relaxed">{formatLog(status.log)}</pre>
						{/if}
					{/if}
				</CardContent>
			</Card>
		{/if}
	{:else if activeTab === 'firmware'}
		{#if firmwareLoading}
			<p class="text-muted-foreground">{i18n.t('update.checkingFirmware')}</p>
		{:else if !firmwareAvailable}
			<Card>
				<CardContent class="py-5">
					<p class="text-muted-foreground">{i18n.t('update.firmwareUnavailable')}</p>
				</CardContent>
			</Card>
		{:else}
			<Card class="mb-4">
				<CardContent class="py-5">
					<div class="mb-4 flex items-center justify-between">
						<div>
							<h3 class="text-lg font-semibold">{i18n.t('update.firmwareTitle')}</h3>
							<p class="text-sm text-muted-foreground">{i18n.t('update.firmwareSubtitle')}</p>
						</div>
						<Button size="sm" onclick={loadFirmware} disabled={firmwareLoading}>
							{firmwareLoading ? i18n.t('update.checking') : i18n.t('update.checkForUpdates')}
						</Button>
					</div>

					{#if firmwareConstraints?.sb_blocks_apply}
						<!-- Apply path is broken under Secure Boot (upstream
							 lanzaboote#591). Listing + check still work, so
							 the table renders normally; only the Apply button
							 is replaced with a tooltip explaining why. -->
						<div class="mb-4 rounded border border-warning/50 bg-warning/15 px-3 py-2 text-xs text-warning-foreground">
							<strong>{i18n.t('update.firmwareBlocked')}</strong>
							<div class="mt-1">{firmwareConstraints.sb_blocks_apply_reason}</div>
						</div>
					{/if}

					{#if firmwareDevices.length === 0}
						<p class="text-sm text-muted-foreground">{i18n.t('update.noFirmwareDevices')}</p>
					{:else}
						<table class="w-full text-sm">
							<thead>
								<tr>
									<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('update.colDevice')}</th>
									<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('update.colVendor')}</th>
									<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('update.colVersion')}</th>
									<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('update.updateLabel')}</th>
									<th class="w-px border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground whitespace-nowrap">{i18n.t('update.colActions')}</th>
								</tr>
							</thead>
							<tbody>
								{#each firmwareDevices as dev}
									<tr class="border-b border-border">
										<td class="p-3 font-semibold whitespace-nowrap">{dev.name}</td>
										<td class="p-3 text-muted-foreground whitespace-nowrap">{dev.vendor}</td>
										<td class="p-3 font-mono text-xs">{dev.version}</td>
										<td class="p-3">
											{#if dev.update_available}
												<Badge variant="default">{dev.update_version}</Badge>
												{#if dev.update_description}
													<span class="ml-2 text-xs text-muted-foreground">{dev.update_description}</span>
												{/if}
											{:else}
												<span class="text-xs text-muted-foreground">{i18n.t('update.upToDatePlain')}</span>
											{/if}
										</td>
										<td class="p-3">
											{#if dev.update_available}
												<Button
													size="xs"
												onclick={() => updateFirmware(dev.device_id)}
												disabled={!canFlashFirmware || firmwareUpdating[dev.device_id] || firmwareConstraints?.sb_blocks_apply}
													title={!canFlashFirmware
														? i18n.t('update.firmwareNeedsAdmin')
														: firmwareConstraints?.sb_blocks_apply
															? firmwareConstraints.sb_blocks_apply_reason
															: undefined}
												>
													{firmwareUpdating[dev.device_id] ? i18n.t('update.updating') : i18n.t('update.updateLabel')}
												</Button>
											{/if}
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					{/if}
				</CardContent>
			</Card>
		{/if}
	{/if}
{/if}
