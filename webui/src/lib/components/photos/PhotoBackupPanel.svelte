<script lang="ts">
	/**
	 * Phone-first photo backup: entry point, queue, and the honest limits.
	 *
	 * Contract: `atnas/PHOTO-BACKUP.md` (FROZEN v1). This component is the UI
	 * carrier the parity table's evidence column names; everything decidable
	 * without a browser lives in `$lib/photo-backup.ts` (state machine, dedupe,
	 * policy verdicts) and its vitest file, and the wire shapes live in
	 * `$lib/photo-backup-client.ts`. What is left here is the part only a browser
	 * can do: read a picked file, drive the loop, and say what the browser will
	 * not tell us.
	 *
	 * ## The one claim this panel refuses to make
	 *
	 * There is no background upload. This runs in the foreground tab, and the
	 * note at the top says so before the first byte moves
	 * (`photoBackup.foregroundOnly`). A page that silently stopped at 40 % when
	 * the operator locked their phone would be worse than one that never started.
	 *
	 * ## Why the file bytes are not persisted
	 *
	 * The queue survives a reload (`photo-backup-idb.ts`), the bytes do not: a
	 * browser cannot re-read a picked file without a new user gesture, so after a
	 * reload this panel asks for the same files again and continues from the
	 * engine's acknowledged offset. `photoBackup.storage.persistent` says that
	 * out loud rather than letting a "resume" button lie.
	 *
	 * ## Pause is a chunk boundary, not a kill switch
	 *
	 * `pause()` sets the run to `paused`; the in-flight chunk finishes and
	 * `appendFrom` returns at the next boundary. Cutting a chunk in half would put
	 * the client's idea of the offset out of step with the engine's, and the
	 * engine's offset is the only one that counts.
	 */
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import ProgressBar from '$lib/components/ProgressBar.svelte';
	import { getClient } from '$lib/client';
	import { errorMessage, success as toastSuccess, error as toastError } from '$lib/toast.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes, formatDateTime } from '$lib/format';
	import { hashFile } from '$lib/sha256';
	import {
		CHUNK_ATTEMPTS,
		CHUNK_BYTES,
		DEFAULT_SETTINGS,
		applyDuplicates,
		batteryLow,
		batteryVerdict,
		generateDeviceId,
		mergePicked,
		networkVerdict,
		nextStep,
		resumePlan,
		runOutcome,
		runSummary,
		transition,
		type BackupFile,
		type BackupSettings,
		type BatteryInfo,
		type ItemState,
		type NetworkInfo,
		type RunState,
		type StopReason
	} from '$lib/photo-backup';
	import {
		UploadError,
		appendChunk,
		cancelSession,
		commitSession,
		findDuplicates,
		fetchStatus,
		isTransient,
		registerDevice,
		recordRun,
		sessionStatus,
		startSession,
		type BackupRunPayload,
		type BackupStatusPayload
	} from '$lib/photo-backup-client';
	import { openBackupStore } from '$lib/photo-backup-idb';

	let {
		open = $bindable(false),
		defaultDir = '',
		onClose
	}: { open?: boolean; defaultDir?: string; onClose?: () => void } = $props();

	/** Per-instance id prefix: `aria-labelledby` must not collide between two
	 *  mounted panels (a desktop window plus a route, or a test that mounts two). */
	const instanceId = $props.id();

	const client = getClient();
	const store = openBackupStore();

	/** Metadata-only queue, restored from IndexedDB on mount. */
	let items = $state<BackupFile[]>([]);
	/** The picked `File` objects, by item key. Never persisted (see header). */
	const blobs = new Map<string, File>();
	let run = $state<RunState>('idle');
	let pauseReason = $state<StopReason | null>(null);
	let settings = $state<BackupSettings>({ ...DEFAULT_SETTINGS });
	// Filled from the persisted document (or `defaultDir`) by the load effect; an
	// initial value here would freeze the prop, which the wall changes when the
	// operator picks a different folder.
	let dir = $state('');
	let deviceId = $state('');
	let deviceName = $state('');
	let status = $state<BackupStatusPayload | null>(null);
	let statusError = $state('');
	let runError = $state('');
	let repickNeeded = $state(false);
	let storedPersistently = $state(store.persistent);
	let limitsFull = $state(false);
	let networkInfo = $state<NetworkInfo | null>(null);
	let battery = $state<BatteryInfo | null>(null);
	let batterySupported = $state(false);
	/** Items uploaded by THIS run, for `photos.backup.record`. */
	let uploadedThisRun: { sha256: string; path: string; size: number }[] = [];
	let runStartedAt = 0;
	let fileInput: HTMLInputElement | null = null;
	let busy = $state(false);

	const summary = $derived(runSummary(items));
	const lastSuccess = $derived(
		status?.devices.find((device) => device.device_id === deviceId)?.last_success_at ?? null
	);
	const lastRun = $derived(
		status?.devices.find((device) => device.device_id === deviceId)?.last_run ?? null
	);
	const progressText = $derived(
		i18n.t('photoBackup.summary.progress', {
			done: summary.done + summary.duplicate,
			total: summary.total,
			percent: Math.round(summary.fraction * 100)
		})
	);
	const maxHashes = $derived(status?.limits.max_hashes ?? 0);

	// ── Helpers ───────────────────────────────────────────────────────────

	function current(key: string): BackupFile | undefined {
		return items.find((item) => item.key === key);
	}

	function update(key: string, change: (item: BackupFile) => BackupFile): void {
		items = items.map((item) => (item.key === key ? change(item) : item));
	}

	function stateLabel(state: ItemState): string {
		return i18n.t(`photoBackup.state.${state}`);
	}

	function reasonLabel(reason: StopReason | null): string {
		return reason ? i18n.t(`photoBackup.reason.${reason}`) : '';
	}

	function describe(error: unknown): string {
		if (error instanceof UploadError) {
			switch (error.code) {
				case 'network':
					return reasonLabel('network');
				case 'session_unknown':
					return reasonLabel('session-lost');
				case 'destination_exists':
					return error.message;
				default:
					return error.message;
			}
		}
		return errorMessage(error);
	}

	async function persist(): Promise<void> {
		try {
			await store.save({
				version: 1,
				deviceId,
				deviceName,
				dir,
				settings,
				items
			});
			storedPersistently = store.persistent;
		} catch {
			// A storage failure must not stop the transfer; it only means this
			// queue will not survive the reload, which the panel already says.
			storedPersistently = false;
		}
	}

	async function refreshStatus(): Promise<void> {
		statusError = '';
		try {
			status = await fetchStatus(client, deviceId || undefined);
		} catch (error) {
			statusError = i18n.t('photoBackup.error.status', { message: describe(error) });
		}
	}

	// ── Environment: network + battery, both best effort (§9.1) ────────────

	function readNetwork(): void {
		const connection = (
			navigator as Navigator & {
				connection?: { type?: string; effectiveType?: string };
			}
		).connection;
		if (!connection) {
			networkInfo = null;
			return;
		}
		networkInfo = {
			type: typeof connection.type === 'string' ? connection.type : null,
			effectiveType:
				typeof connection.effectiveType === 'string' ? connection.effectiveType : null
		};
	}

	async function readBattery(): Promise<void> {
		const getBattery = (
			navigator as Navigator & {
				getBattery?: () => Promise<{
					level: number;
					charging: boolean;
					addEventListener?: (type: string, listener: () => void) => void;
				}>;
			}
		).getBattery;
		if (typeof getBattery !== 'function') {
			batterySupported = false;
			battery = null;
			return;
		}
		try {
			const manager = await getBattery.call(navigator);
			batterySupported = true;
			const sync = () => {
				battery = { level: manager.level, charging: manager.charging };
			};
			sync();
			manager.addEventListener?.('levelchange', sync);
			manager.addEventListener?.('chargingchange', sync);
		} catch {
			batterySupported = false;
			battery = null;
		}
	}

	/**
	 * Both policy verdicts, in the order a person would state them.
	 *
	 * A missing capability never blocks (the verdict says `network-unknown`);
	 * a *present* capability that fails its rule does, and the run pauses with the
	 * reason the panel then shows.
	 */
	function policyVerdict(): { allowed: boolean; reason: StopReason | null } {
		const network = networkVerdict(networkInfo, settings.wifiOnly);
		if (!network.allowed) return { allowed: false, reason: 'policy-network' };
		const power = batteryVerdict(battery, settings.chargingOnly);
		if (!power.allowed) return { allowed: false, reason: 'policy-battery' };
		return { allowed: true, reason: null };
	}

	// ── Picking files ─────────────────────────────────────────────────────

	function pickFiles(): void {
		fileInput?.click();
	}

	function onPicked(event: Event): void {
		const input = event.currentTarget as HTMLInputElement;
		const picked = Array.from(input.files ?? []);
		input.value = '';
		if (picked.length === 0) {
			toastError(i18n.t('photoBackup.error.pickFirst'));
			return;
		}
		const fresh = mergePicked(items, picked, dir);
		// Re-attach bytes for every item the picker can satisfy (first occurrence
		// wins: two picks of one name/size/mtime are the same file).
		const added = fresh.length - items.length;
		for (const file of picked) {
			const key = `${file.name}\u0000${file.size}\u0000${file.lastModified}`;
			if (!blobs.has(key)) blobs.set(key, file);
		}
		items = fresh;
		// A restored queue that was waiting for a re-pick can continue now.
		const wasWaiting = items.some((item) => item.state === 'paused' && item.reason === 'unchanged');
		repickNeeded = false;
		if (added === 0 && picked.length > 0) {
			toastSuccess(i18n.t('photoBackup.device.saved'));
		}
		if (wasWaiting && run === 'paused') {
			// Deliberately does not auto-start: the user pressed Pause/Stop, or the
			// page was reloaded. They press Resume.
			pauseReason = null;
		}
		void persist();
	}

	// ── The runner ────────────────────────────────────────────────────────

	function sleep(ms: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}

	async function ensureDevice(): Promise<boolean> {
		if (!deviceId) {
			deviceId = generateDeviceId((bytes) => crypto.getRandomValues(bytes));
			await persist();
		}
		try {
			const next = await registerDevice(client, deviceId, deviceName || i18n.t('photoBackup.device.namePlaceholder'));
			status = next;
			return true;
		} catch (error) {
			runError = i18n.t('photoBackup.error.device', { message: describe(error) });
			return false;
		}
	}

	async function start(): Promise<void> {
		if (run === 'running') return;
		runError = '';
		if (items.every((item) => item.state === 'done' || item.state === 'duplicate')) {
			toastError(i18n.t('photoBackup.error.pickFirst'));
			return;
		}
		if (!(await ensureDevice())) return;
		runStartedAt = Math.floor(Date.now() / 1000);
		uploadedThisRun = [];
		run = 'running';
		pauseReason = null;
		busy = true;
		try {
			while (run === 'running') {
				const verdict = policyVerdict();
				if (!verdict.allowed) {
					run = 'paused';
					pauseReason = verdict.reason;
					break;
				}
				const step = nextStep(items, run);
				if (!step) break;
				await process(step.kind, step.item.key);
				await persist();
			}
		} finally {
			busy = false;
			await finish();
		}
	}

	/** One step, with every failure attributed to the file it happened on. */
	async function process(kind: 'start' | 'resume' | 'commit', key: string): Promise<void> {
		const item = current(key);
		if (!item) return;
		try {
			if (kind === 'start') {
				await startOne(item);
			} else if (kind === 'resume') {
				await resumeOne(item);
			} else {
				await commitOne(item);
			}
		} catch (error) {
			const transient = isTransient(error);
			if (transient) {
				// A network drop pauses the whole run: every remaining file would
				// fail the same way, and the queue keeps its sessions for a retry.
				update(key, (value) => {
					const next = transition(value, 'paused', { reason: 'network' });
					return next;
				});
				run = 'paused';
				pauseReason = 'network';
				return;
			}
			update(key, (value) => transition(value, 'failed', { reason: 'http' }));
			runError = describe(error);
		}
	}

	async function startOne(item: BackupFile): Promise<void> {
		const blob = blobs.get(item.key);
		if (!blob) {
			update(item.key, (value) => transition(value, 'paused', { reason: 'unchanged' }));
			repickNeeded = true;
			run = 'paused';
			pauseReason = 'unchanged';
			return;
		}
		update(item.key, (value) => transition(value, 'hashing', { reason: null }));
		let sha = item.sha256;
		if (!sha) {
			try {
				sha = await hashFile(blob);
			} catch (error) {
				runError = i18n.t('photoBackup.error.hash', {
					name: item.name,
					message: describe(error)
				});
				update(item.key, (value) => transition(value, 'failed', { reason: 'engine' }));
				return;
			}
			update(item.key, (value) => ({ ...value, sha256: sha }));
		}

		// Ask the caller's own index. The batch helper lives in the tested module
		// so the UI cannot invent a second dedupe rule.
		const answer = await findDuplicates(client, [sha]);
		const candidate: BackupFile = { ...(current(item.key) as BackupFile), sha256: sha };
		const verdict = applyDuplicates([candidate], answer.known);
		const duplicate = verdict.duplicate[0];
		if (duplicate) {
			update(item.key, (value) =>
				transition(value, 'duplicate', {
					duplicatePath: duplicate.duplicatePath,
					offset: value.size,
					reason: null
				})
			);
			return;
		}

		const session = await startSession({ path: item.dir, name: item.name, size: item.size });
		update(item.key, (value) =>
			transition(value, 'uploading', {
				sessionId: session.session_id,
				offset: session.offset,
				attempts: 0,
				reason: null
			})
		);
		await appendFrom(item.key, session.offset);
	}

	async function resumeOne(item: BackupFile): Promise<void> {
		if (!item.sessionId) {
			// No session survived (or none was ever created): this file goes back
			// through the normal start path, hash included.
			update(item.key, (value) => transition(value, 'queued', { offset: 0 }));
			const requeued = current(item.key);
			if (requeued) await startOne(requeued);
			return;
		}
		try {
			const server = await sessionStatus(item.sessionId);
			const plan = resumePlan(item, { size: server.size, offset: server.offset });
			if (plan.action === 'commit') {
				update(item.key, (value) => transition(value, 'uploading', { offset: value.size }));
				update(item.key, (value) => transition(value, 'committing'));
				await commitOne({ ...(current(item.key) as BackupFile) });
				return;
			}
			update(item.key, (value) => transition(value, 'uploading', { offset: plan.offset }));
			await appendFrom(item.key, plan.offset);
		} catch (error) {
			if (error instanceof UploadError && error.code === 'session_unknown') {
				// The engine lost the session (restart or TTL): this file starts
				// over, and the reason says exactly that.
				update(item.key, (value) =>
					transition(value, 'failed', { reason: 'session-lost', sessionId: null, offset: 0 })
				);
				return;
			}
			throw error;
		}
	}

	/**
	 * Send chunks until the engine has every byte, or the run stops.
	 *
	 * The engine's answer is the offset (contract §6.3): an `offset_mismatch`
	 * carries the number to continue from, and the next chunk is re-sliced from
	 * it. Retries inside a chunk are bounded (`CHUNK_ATTEMPTS`) so a dead network
	 * pauses the run instead of spinning forever.
	 */
	async function appendFrom(key: string, startOffset: number): Promise<void> {
		let offset = startOffset;
		for (;;) {
			const item = current(key);
			if (!item || !item.sessionId) return;
			if (run !== 'running') {
				update(key, (value) => transition(value, 'paused', { reason: value.reason ?? null }));
				return;
			}
			const verdict = policyVerdict();
			if (!verdict.allowed) {
				update(key, (value) => transition(value, 'paused', { reason: verdict.reason }));
				run = 'paused';
				pauseReason = verdict.reason;
				return;
			}
			if (offset >= item.size) {
				update(key, (value) => transition(value, 'committing'));
				await commitOne({ ...(current(key) as BackupFile) });
				return;
			}
			const blob = blobs.get(key);
			if (!blob) {
				update(key, (value) => transition(value, 'paused', { reason: 'unchanged' }));
				repickNeeded = true;
				run = 'paused';
				pauseReason = 'unchanged';
				return;
			}
			const slice = blob.slice(offset, Math.min(offset + CHUNK_BYTES, item.size));
			offset = await sendChunk(key, item.sessionId, offset, slice);
		}
	}

	async function sendChunk(
		key: string,
		sessionId: string,
		offset: number,
		slice: Blob
	): Promise<number> {
		let attempt = 0;
		for (;;) {
			try {
				const answer = await appendChunk(sessionId, offset, slice);
				update(key, (value) => ({ ...value, offset: answer.offset, attempts: 0 }));
				return answer.offset;
			} catch (error) {
				if (error instanceof UploadError && error.code === 'offset_mismatch') {
					const serverOffset = error.detail.offset;
					if (typeof serverOffset === 'number' && serverOffset >= 0) {
						// The engine has a different number; it is the one that counts.
						update(key, (value) => ({ ...value, offset: serverOffset, attempts: 0 }));
						return serverOffset;
					}
				}
				attempt += 1;
				if (attempt >= CHUNK_ATTEMPTS || !isTransient(error)) throw error;
				await sleep(400 * 2 ** attempt);
			}
		}
	}

	async function commitOne(item: BackupFile): Promise<void> {
		if (!item.sessionId) {
			update(item.key, (value) => transition(value, 'failed', { reason: 'engine' }));
			return;
		}
		const result = await commitSession(item.sessionId);
		update(item.key, (value) =>
			transition(value, 'done', { offset: value.size, reason: null, attempts: 0 })
		);
		if (item.sha256) {
			uploadedThisRun.push({ sha256: item.sha256, path: relativePath(result.path, item), size: item.size });
		}
	}

	/** The engine answers an absolute path; the index stores `/fs`-relative. */
	function relativePath(enginePath: string, item: BackupFile): string {
		if (enginePath.startsWith('/fs/')) return enginePath.slice(4);
		const name = enginePath.split('/').pop() ?? item.name;
		return item.dir ? `${item.dir}/${name}` : name;
	}

	async function finish(): Promise<void> {
		const outcome = runOutcome(items);
		if (outcome === null) return;
		run = outcome;
		const finishedAt = Math.floor(Date.now() / 1000);
		const counts = runSummary(items);
		const payload: BackupRunPayload = {
			status: outcome,
			started_at: runStartedAt,
			finished_at: finishedAt,
			uploaded: counts.done,
			skipped: 0,
			duplicates: counts.duplicate,
			failed: counts.failed,
			bytes_uploaded: uploadedThisRun.reduce((total, file) => total + file.size, 0)
		};
		if (uploadedThisRun.length > 0 || counts.duplicate > 0) {
			try {
				const recorded = await recordRun(client, {
					deviceId,
					files: uploadedThisRun.slice(0, status?.limits.max_files_per_record || 200),
					run: payload
				});
				status = recorded.status;
				limitsFull = recorded.full;
			} catch (error) {
				runError = i18n.t('photoBackup.error.record', { message: describe(error) });
			}
		}
		if (outcome === 'completed') toastSuccess(i18n.t('photoBackup.run.completed'));
		if (outcome === 'partial')
			toastError(i18n.t('photoBackup.run.partial', { failed: counts.failed }));
		uploadedThisRun = [];
	}

	function pause(): void {
		if (run !== 'running') return;
		run = 'paused';
		pauseReason = null;
	}

	async function resume(): Promise<void> {
		if (run === 'running' || busy) return;
		await start();
	}

	async function stop(): Promise<void> {
		run = 'cancelled';
		for (const item of items) {
			if (item.sessionId && (item.state === 'uploading' || item.state === 'paused')) {
				try {
					await cancelSession(item.sessionId);
				} catch {
					/* the session expiry sweeps it */
				}
				update(item.key, (value) => ({
					...value,
					sessionId: null,
					offset: 0,
					state: 'queued',
					reason: null
				}));
			}
		}
		await persist();
	}

	async function retry(key: string): Promise<void> {
		const item = current(key);
		if (!item) return;
		// A retry starts this file over: the previous session's bytes are kept on
		// the engine only if it still exists, and `resume` would have found it.
		update(key, (value) =>
			transition(value, 'queued', { reason: null, offset: 0, sessionId: null })
		);
		if (run !== 'running') await start();
	}

	function remove(key: string): void {
		const item = current(key);
		if (item?.sessionId) void cancelSession(item.sessionId).catch(() => {});
		blobs.delete(key);
		items = items.filter((existing) => existing.key !== key);
		void persist();
	}

	function clearFinished(): void {
		for (const item of items) {
			if (item.state === 'done' || item.state === 'duplicate') blobs.delete(item.key);
		}
		items = items.filter((item) => item.state !== 'done' && item.state !== 'duplicate');
		void persist();
	}

	async function saveName(): Promise<void> {
		if (!deviceId) return;
		try {
			status = await registerDevice(client, deviceId, deviceName || i18n.t('photoBackup.device.namePlaceholder'));
			toastSuccess(i18n.t('photoBackup.device.saved'));
			await persist();
		} catch (error) {
			toastError(i18n.t('photoBackup.error.device', { message: describe(error) }));
		}
	}

	function handleOpenChange(next: boolean): void {
		open = next;
		if (!next) onClose?.();
	}

	/** Set once the persisted document has been read (or found absent). */
	let loaded = $state(false);

	// ── Lifecycle ─────────────────────────────────────────────────────────

	/**
	 * Load on first open, not on mount.
	 *
	 * The panel is mounted with the Photos page (so the entry button can toggle
	 * it), but reading the queue, generating a device id and asking
	 * `photos.backup.status` are all work nobody asked for until the operator
	 * opens the panel. More importantly, the persist effect below must not run
	 * before this read: an empty queue written over a stored one would silently
	 * discard the operator's queue.
	 */
	$effect(() => {
		if (!open || loaded) return;
		let cancelled = false;
		void (async () => {
			const persisted = await store.load();
			if (cancelled) return;
			if (persisted) {
				items = persisted.items;
				settings = persisted.settings;
				dir = persisted.dir || defaultDir;
				deviceName = persisted.deviceName;
				if (persisted.deviceId) deviceId = persisted.deviceId;
				storedPersistently = store.persistent;
				// Anything that was mid-flight has no bytes after a reload.
				if (items.some((item) => item.state === 'uploading' || item.state === 'committing')) {
					items = items.map((item) =>
						item.state === 'uploading' || item.state === 'committing'
							? { ...item, state: 'paused', reason: 'unchanged' }
							: item
					);
					repickNeeded = true;
				}
			} else {
				dir = defaultDir;
			}
			if (!deviceId) deviceId = generateDeviceId((bytes) => crypto.getRandomValues(bytes));
			loaded = true;
			await readBattery();
			readNetwork();
			await refreshStatus();
		})();
		return () => {
			cancelled = true;
		};
	});

	/**
	 * Persist whenever the queue or the settings change — but only after the
	 * stored document has been read (`loaded`) and never while a re-pick is
	 * pending, because both of those would write a state the page has not
	 * actually established yet.
	 *
	 * The reads inside `persist` happen synchronously before its first `await`,
	 * so they are what this effect depends on — no separate dependency list to
	 * drift from the document it writes.
	 */
	$effect(() => {
		if (!loaded || repickNeeded) return;
		void persist();
	});
</script>

<Dialog.Root {open} onOpenChange={handleOpenChange}>
	<Dialog.Content class="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{i18n.t('photoBackup.title')}</Dialog.Title>
			<Dialog.Description>{i18n.t('photoBackup.subtitle')}</Dialog.Description>
		</Dialog.Header>

		<div class="space-y-5">
			<p class="rounded-md border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
				{i18n.t('photoBackup.foregroundOnly')}
			</p>

			{#if runError}
				<p class="text-xs text-destructive-foreground" role="alert">{runError}</p>
			{/if}
			{#if statusError}
				<p class="text-xs text-destructive-foreground" role="alert">{statusError}</p>
			{/if}
			{#if repickNeeded}
				<p class="text-xs text-muted-foreground" role="status">
					{i18n.t('photoBackup.error.repickRequired')}
				</p>
			{/if}

			<!-- Device -->
			<section class="space-y-2">
				<h3 class="text-sm font-semibold">{i18n.t('photoBackup.device.title')}</h3>
				<div class="flex flex-wrap items-end gap-2">
					<label class="flex-1 space-y-1 text-xs">
						<span class="text-muted-foreground">{i18n.t('photoBackup.device.nameLabel')}</span>
						<Input
							bind:value={deviceName}
							placeholder={i18n.t('photoBackup.device.namePlaceholder')}
							maxlength={64}
							onblur={() => void saveName()}
						/>
					</label>
					<Button variant="outline" size="sm" onclick={() => void saveName()}>
						{i18n.t('photoBackup.device.save')}
					</Button>
				</div>
				<p class="text-xs text-muted-foreground" data-testid="last-success">
					{lastSuccess
						? i18n.t('photoBackup.device.lastSuccess', {
								when: formatDateTime(new Date(lastSuccess * 1000), {
									dateStyle: 'medium',
									timeStyle: 'short'
								})
							})
						: i18n.t('photoBackup.device.never')}
				</p>
				{#if lastRun}
					<p class="text-xs text-muted-foreground">
						{i18n.t('photoBackup.device.lastRun', {
							status: i18n.t(`photoBackup.runStatus.${lastRun.status}`),
							uploaded: lastRun.uploaded,
							failed: lastRun.failed
						})}
					</p>
				{/if}
			</section>

			<!-- Destination -->
			<section class="space-y-2">
				<h3 class="text-sm font-semibold">{i18n.t('photoBackup.destination.title')}</h3>
				<label class="block space-y-1 text-xs">
					<span class="text-muted-foreground">{i18n.t('photoBackup.destination.label')}</span>
					<Input bind:value={dir} placeholder={i18n.t('photoBackup.destination.placeholder')} />
				</label>
				{#if defaultDir && defaultDir !== dir}
					<Button variant="ghost" size="sm" onclick={() => (dir = defaultDir)}>
						{i18n.t('photoBackup.destination.useCurrent')}
					</Button>
				{/if}
				<p class="text-xs text-muted-foreground">{i18n.t('photoBackup.destination.hint')}</p>
			</section>

			<!-- Policies. The three booleans are the Button primitive carrying
			     `role="switch"`: no Switch primitive exists and the design-system
			     ratchet forbids adding native checkboxes (same decision, and the same
			     comment, as `apps/AppsView.svelte`). -->
			<section class="space-y-2">
				<h3 class="text-sm font-semibold">{i18n.t('photoBackup.policy.title')}</h3>
				<div class="flex items-center justify-between gap-2 text-sm">
					<span id={`${instanceId}-wifi`}>{i18n.t('photoBackup.policy.wifiOnly')}</span>
					<Button
						size="sm"
						role="switch"
						aria-checked={settings.wifiOnly}
						aria-labelledby={`${instanceId}-wifi`}
						variant={settings.wifiOnly ? 'default' : 'outline'}
						onclick={() => (settings.wifiOnly = !settings.wifiOnly)}
					>
						{settings.wifiOnly ? i18n.t('photoBackup.policy.on') : i18n.t('photoBackup.policy.off')}
					</Button>
				</div>
				{#if networkInfo?.type}
					<p class="text-xs text-muted-foreground">
						{i18n.t('photoBackup.policy.networkKnown', { type: networkInfo.type })}
					</p>
				{:else}
					<p class="text-xs text-muted-foreground">
						{i18n.t('photoBackup.policy.networkUnknown')}
					</p>
				{/if}
				<div class="flex items-center justify-between gap-2 text-sm">
					<span id={`${instanceId}-charging`}>{i18n.t('photoBackup.policy.chargingOnly')}</span>
					<Button
						size="sm"
						role="switch"
						aria-checked={settings.chargingOnly}
						aria-labelledby={`${instanceId}-charging`}
						disabled={!batterySupported}
						variant={settings.chargingOnly ? 'default' : 'outline'}
						onclick={() => (settings.chargingOnly = !settings.chargingOnly)}
					>
						{settings.chargingOnly
							? i18n.t('photoBackup.policy.on')
							: i18n.t('photoBackup.policy.off')}
					</Button>
				</div>
				{#if batterySupported && battery}
					<p class="text-xs text-muted-foreground">
						{i18n.t('photoBackup.policy.batteryKnown', {
							level: Math.round(battery.level * 100),
							state: battery.charging
								? i18n.t('photoBackup.policy.charging')
								: i18n.t('photoBackup.policy.discharging')
						})}
					</p>
					{#if batteryLow(battery)}
						<p class="text-xs text-muted-foreground">
							{i18n.t('photoBackup.policy.batteryLow', {
								level: Math.round(battery.level * 100)
							})}
						</p>
					{/if}
				{:else if !batterySupported}
					<p class="text-xs text-muted-foreground">
						{i18n.t('photoBackup.policy.batteryUnsupported')}
					</p>
				{/if}
				<div class="flex items-center justify-between gap-2 text-sm">
					<span id={`${instanceId}-resume`}>{i18n.t('photoBackup.policy.autoResume')}</span>
					<Button
						size="sm"
						role="switch"
						aria-checked={settings.autoResume}
						aria-labelledby={`${instanceId}-resume`}
						variant={settings.autoResume ? 'default' : 'outline'}
						onclick={() => (settings.autoResume = !settings.autoResume)}
					>
						{settings.autoResume
							? i18n.t('photoBackup.policy.on')
							: i18n.t('photoBackup.policy.off')}
					</Button>
				</div>
			</section>

			<!-- Pick + run controls -->
			<section class="space-y-2">
				<input
					bind:this={fileInput}
					type="file"
					multiple
					accept="image/*,video/*"
					class="sr-only"
					onchange={onPicked}
				/>
				<div class="flex flex-wrap gap-2">
					<Button onclick={pickFiles}>{i18n.t('photoBackup.pick')}</Button>
					{#if run === 'running'}
						<Button variant="outline" onclick={pause}>{i18n.t('photoBackup.pause')}</Button>
					{:else}
						<Button variant="outline" onclick={() => void resume()}>
							{run === 'paused' ? i18n.t('photoBackup.resume') : i18n.t('photoBackup.start')}
						</Button>
					{/if}
					{#if run === 'running' || run === 'paused'}
						<Button variant="ghost" onclick={() => void stop()}>
							{i18n.t('photoBackup.cancel')}
						</Button>
					{/if}
					{#if items.some((item) => item.state === 'done' || item.state === 'duplicate')}
						<Button variant="ghost" onclick={clearFinished}>
							{i18n.t('photoBackup.clearFinished')}
						</Button>
					{/if}
				</div>
				<p class="text-xs text-muted-foreground">{i18n.t('photoBackup.pickHint')}</p>
				{#if pauseReason}
					<p class="text-xs text-muted-foreground" role="status">{reasonLabel(pauseReason)}</p>
				{/if}
			</section>

			<!-- Summary + queue -->
			{#if items.length > 0}
				<section class="space-y-2">
					<ProgressBar
						value={Math.round(summary.fraction * 100)}
						label={progressText}
						valueText={progressText}
					/>
					<p class="text-xs text-muted-foreground">{progressText}</p>
					<p class="text-xs text-muted-foreground">
						{i18n.t('photoBackup.summary.counts', {
							uploaded: summary.done,
							duplicates: summary.duplicate,
							failed: summary.failed
						})}
					</p>
					<p class="text-xs text-muted-foreground">
						{i18n.t('photoBackup.summary.bytes', {
							done: formatBytes(summary.progressedBytes),
							total: formatBytes(summary.totalBytes)
						})}
					</p>
					{#if limitsFull}
						<p class="text-xs text-muted-foreground">
							{i18n.t('photoBackup.duplicates.full', { max: maxHashes })}
						</p>
					{/if}
					<ul class="space-y-1" data-testid="backup-queue">
						{#each items as item (item.key)}
							<li class="rounded-md border border-border p-2 text-xs">
								<div class="flex items-start justify-between gap-2">
									<span class="min-w-0 flex-1 break-all">{item.name}</span>
									<span class="shrink-0 tabular-nums text-muted-foreground">
										{formatBytes(item.size)}
									</span>
								</div>
								<div class="mt-1 flex flex-wrap items-center gap-2">
									<span class="rounded bg-muted px-1.5 py-0.5">{stateLabel(item.state)}</span>
									{#if item.state === 'uploading' || item.state === 'paused'}
										<span class="tabular-nums text-muted-foreground">
											{formatBytes(item.offset)} / {formatBytes(item.size)}
										</span>
									{/if}
									{#if item.reason}
										<span class="text-muted-foreground">{reasonLabel(item.reason)}</span>
									{/if}
									{#if item.duplicatePath}
										<span class="break-all text-muted-foreground">{item.duplicatePath}</span>
									{/if}
								</div>
								{#if item.state === 'failed' || item.state === 'paused'}
									<div class="mt-1 flex gap-2">
										{#if item.state === 'failed'}
											<Button variant="ghost" size="sm" onclick={() => void retry(item.key)}>
												{i18n.t('photoBackup.retry')}
											</Button>
										{/if}
										<Button variant="ghost" size="sm" onclick={() => remove(item.key)}>
											{i18n.t('photoBackup.remove')}
										</Button>
									</div>
								{/if}
							</li>
						{/each}
					</ul>
				</section>
			{:else}
				<p class="text-xs text-muted-foreground">{i18n.t('photoBackup.empty')}</p>
			{/if}

			<section class="space-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
				<p>
					{storedPersistently
						? i18n.t('photoBackup.storage.persistent')
						: i18n.t('photoBackup.storage.memory')}
				</p>
				<p>{i18n.t('photoBackup.unimplemented')}</p>
			</section>
		</div>
	</Dialog.Content>
</Dialog.Root>
