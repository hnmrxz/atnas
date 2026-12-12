/**
 * Phone photo backup — everything that can be decided without a browser.
 *
 * The contract is `atnas/PHOTO-BACKUP.md` (FROZEN v1). This module is the
 * §5 state machine, the §7 dedupe rules and the §9.1 policy verdicts, written as
 * pure functions so the phone UI only has to *drive* them: hash a file, ask the
 * engine, append bytes, commit. Nothing here touches `fetch`, `indexedDB`,
 * `navigator` or a component, so a vitest run can prove the transitions instead
 * of the browser having to.
 *
 * Three decisions worth knowing before reading the code:
 *
 *  1. **The server's offset wins.** A chunk request can die after the engine
 *     wrote bytes and before the client learned about it. The client therefore
 *     never trusts its own count: `resumePlan` asks the engine where it is and
 *     continues from there. The local `offset` is only a render hint.
 *  2. **Dedupe is a claim about *this account's own index*.** A hit means "my
 *     account already uploaded these exact bytes", not "the file exists
 *     anywhere" — the engine's index is per user by construction, and this
 *     module has no way to ask about anyone else's.
 *  3. **A policy that cannot be evaluated never blocks.** No
 *     `navigator.connection` means "unknown", not "cellular"; no Battery API
 *     means "unknown", not "unplugged". Blocking on a missing API would stop a
 *     backup the user asked for because of something the browser refuses to
 *     tell us. The verdicts below always say *why* they could not decide.
 */

// ── Wire-level constants (mirror the engine's, in one place) ────────────────

/** Bytes the client asks the engine to accept per PUT. The engine advertises
 *  the same number as `chunk_size`; a larger one is refused with 413. */
export const CHUNK_BYTES = 4 * 1024 * 1024;

/** Hashes per `photos.backup.duplicates` call (engine cap: 200). */
export const HASH_BATCH = 200;

/** Files per `photos.backup.record` call (engine cap: 200). */
export const RECORD_BATCH = 200;

/** Battery level below which the UI warns (0..1). */
export const LOW_BATTERY = 0.2;

/** Attempts per chunk before the run pauses with a network reason. */
export const CHUNK_ATTEMPTS = 3;

/** IndexedDB schema version. Bumped only if the persisted shape changes. */
export const STATE_VERSION = 1;

// ── Per-file state machine (§5) ─────────────────────────────────────────────

/**
 * The exact states the contract defines. `done`, `duplicate` and `failed` are
 * terminal; `failed` is terminal *until the user retries*, which is a new
 * transition out of it rather than an automatic one.
 */
export type ItemState =
	| 'queued'
	| 'hashing'
	| 'duplicate'
	| 'uploading'
	| 'paused'
	| 'committing'
	| 'done'
	| 'failed';

/** Why an item or a run stopped. Rendered through `photoBackup.reason.*`. */
export type StopReason =
	| 'network'
	| 'policy-network'
	| 'policy-battery'
	| 'http'
	| 'engine'
	| 'session-lost'
	| 'unchanged';

export interface BackupFile {
	/** Stable identity: name + size + lastModified. Survives a reload. */
	key: string;
	/** Basename as the picker reported it. */
	name: string;
	size: number;
	/** `File.type` (MIME), used only to decide image vs video for the icon. */
	mime: string;
	/** Destination directory as the Files page names it ('' = `/fs` root). */
	dir: string;
	state: ItemState;
	/** Lowercase SHA-256, once computed. */
	sha256: string | null;
	/** Engine session id, once one exists. */
	sessionId: string | null;
	/** Bytes the engine has acknowledged. A hint: `resumePlan` re-reads it. */
	offset: number;
	/** Chunk attempts used for the current offset. */
	attempts: number;
	/** Set when the item stopped; `null` while it is progressing. */
	reason: StopReason | null;
	/** Where the engine recorded this hash, when it was a duplicate. */
	duplicatePath: string | null;
}

/** Legal transitions. Anything not listed is a bug in the caller, not a state
 *  the UI may render. Kept as data so the test can enumerate it. */
export const ITEM_TRANSITIONS: Record<ItemState, readonly ItemState[]> = {
	queued: ['hashing', 'failed'],
	hashing: ['uploading', 'duplicate', 'paused', 'failed'],
	uploading: ['committing', 'paused', 'duplicate', 'failed'],
	paused: ['uploading', 'hashing', 'failed', 'queued'],
	committing: ['done', 'uploading', 'failed'],
	duplicate: [],
	done: [],
	// A failed item can be retried; retry re-queues it (bytes already on the
	// engine stay usable through the session, so retry also allows `uploading`).
	failed: ['queued', 'uploading', 'hashing']
};

/** Is `to` reachable from `from`? */
export function canTransition(from: ItemState, to: ItemState): boolean {
	return ITEM_TRANSITIONS[from].includes(to);
}

/**
 * Move one item, returning a new object (never mutating the argument).
 *
 * An illegal transition throws rather than being silently dropped: a queue that
 * quietly ignores a transition shows the wrong state forever, and the failure
 * would surface as "stuck at 90%" in the field instead of in a test.
 */
export function transition(
	item: BackupFile,
	to: ItemState,
	patch: Partial<BackupFile> = {}
): BackupFile {
	if (!canTransition(item.state, to)) {
		throw new Error(`illegal photo-backup transition ${item.state} -> ${to} for ${item.name}`);
	}
	return { ...item, ...patch, state: to };
}

/** Is every state terminal (nothing left for the runner to do)? */
export function isTerminal(state: ItemState): boolean {
	return state === 'done' || state === 'duplicate' || state === 'failed';
}

// ── Building items ──────────────────────────────────────────────────────────

/** A `File`-shaped subset so tests do not need a real `File`. */
export interface PickedFile {
	name: string;
	size: number;
	lastModified: number;
	type?: string;
}

/** Identity of one picked file. `lastModified` is part of it because two photos
 *  can legitimately share a name (DSC_0001.JPG from two different cameras) and
 *  size alone would then merge them. */
export function fileKey(file: PickedFile): string {
	return `${file.name}\u0000${file.size}\u0000${file.lastModified}`;
}

/** The path the engine will record: `dir` is a `/fs`-relative directory. */
export function targetPath(dir: string, name: string): string {
	const clean = dir.replace(/^\/+|\/+$/g, '');
	return clean ? `${clean}/${name}` : name;
}

/** A fresh `queued` item for one picked file. */
export function createItem(file: PickedFile, dir: string): BackupFile {
	return {
		key: fileKey(file),
		name: file.name,
		size: file.size,
		mime: file.type ?? '',
		dir: dir.replace(/^\/+|\/+$/g, ''),
		state: 'queued',
		sha256: null,
		sessionId: null,
		offset: 0,
		attempts: 0,
		reason: null,
		duplicatePath: null
	};
}

/**
 * Merge newly picked files into an existing queue.
 *
 * A file already in the queue is left exactly as it is — re-picking the same
 * photo must not reset a half-uploaded item to `queued` and re-send bytes.
 * Order is preserved, new items go last.
 */
export function mergePicked(
	existing: readonly BackupFile[],
	picked: readonly PickedFile[],
	dir: string
): BackupFile[] {
	const byKey = new Map(existing.map((item) => [item.key, item]));
	const merged = [...existing];
	for (const file of picked) {
		const key = fileKey(file);
		if (byKey.has(key)) continue;
		const item = createItem(file, dir);
		byKey.set(key, item);
		merged.push(item);
	}
	return merged;
}

// ── Dedupe (§7) ─────────────────────────────────────────────────────────────

/** One hit from `photos.backup.duplicates`. */
export interface KnownHash {
	sha256: string;
	path: string;
}

/** Which of these files does the engine already have, by hash? */
export interface DuplicateVerdict {
	duplicate: BackupFile[];
	fresh: BackupFile[];
}

/**
 * Apply the engine's answer to a batch of items that carry a hash.
 *
 * Only `hashed` items are considered, and a hit requires an exact 64-char hex
 * match — the engine answers lowercase hex and this does not normalise, because
 * a digest that does not match exactly is a different digest.
 */
export function applyDuplicates(
	items: readonly BackupFile[],
	known: readonly KnownHash[]
): DuplicateVerdict {
	const found = new Map(known.map((hit) => [hit.sha256, hit.path]));
	const duplicate: BackupFile[] = [];
	const fresh: BackupFile[] = [];
	for (const item of items) {
		const path = item.sha256 ? found.get(item.sha256) : undefined;
		if (path === undefined) {
			fresh.push(item);
			continue;
		}
		duplicate.push(
			transition(item, 'duplicate', { duplicatePath: path, reason: null, offset: item.size })
		);
	}
	return { duplicate, fresh };
}

/**
 * Split hashes into the engine's 200-per-call batches.
 *
 * Deduplicated and order-preserving: the answer is zipped back onto items by
 * hash, so asking twice about the same digest would only cost a round trip.
 */
export function batchHashes(hashes: readonly string[], batch: number = HASH_BATCH): string[][] {
	const unique = [...new Set(hashes)];
	const size = Math.max(1, Math.floor(batch));
	const batches: string[][] = [];
	for (let index = 0; index < unique.length; index += size) {
		batches.push(unique.slice(index, index + size));
	}
	return batches;
}

// ── Run state and the runner's next step ────────────────────────────────────

export type RunState = 'idle' | 'running' | 'paused' | 'finishing' | 'completed' | 'partial' | 'cancelled' | 'failed';

export interface RunSummary {
	total: number;
	done: number;
	duplicate: number;
	failed: number;
	paused: number;
	/** queued + hashing + uploading + committing */
	pending: number;
	/** Bytes acknowledged by the engine (done + offset of in-flight). */
	progressedBytes: number;
	totalBytes: number;
	/** 0..1, or 0 when nothing is queued. */
	fraction: number;
}

export function runSummary(items: readonly BackupFile[]): RunSummary {
	let done = 0;
	let duplicate = 0;
	let failed = 0;
	let paused = 0;
	let pending = 0;
	let progressedBytes = 0;
	let totalBytes = 0;
	for (const item of items) {
		totalBytes += item.size;
		switch (item.state) {
			case 'done':
				done++;
				progressedBytes += item.size;
				break;
			case 'duplicate':
				duplicate++;
				progressedBytes += item.size;
				break;
			case 'failed':
				failed++;
				break;
			case 'paused':
				paused++;
				progressedBytes += Math.min(item.offset, item.size);
				break;
			default:
				pending++;
				progressedBytes += Math.min(item.offset, item.size);
				break;
		}
	}
	return {
		total: items.length,
		done,
		duplicate,
		failed,
		paused,
		pending,
		progressedBytes,
		totalBytes,
		fraction: totalBytes > 0 ? Math.min(1, progressedBytes / totalBytes) : 0
	};
}

/**
 * The terminal run status for a finished queue, or `null` while work remains.
 *
 * Mirrors the engine's `last_success_at` rule (`photo_backup::run_is_success`):
 * `completed` needs zero failures *and* at least one file actually handled.
 * An empty queue is not a success.
 */
export function runOutcome(items: readonly BackupFile[]): 'completed' | 'partial' | null {
	if (items.length === 0) return null;
	if (items.some((item) => !isTerminal(item.state))) return null;
	const handled = items.filter((item) => item.state === 'done' || item.state === 'duplicate').length;
	const failed = items.filter((item) => item.state === 'failed').length;
	if (failed > 0) return 'partial';
	return handled > 0 ? 'completed' : null;
}

/** What the runner should do next, or `null` when there is nothing to do. */
export type NextStep =
	| { kind: 'start'; item: BackupFile }
	| { kind: 'resume'; item: BackupFile }
	| { kind: 'commit'; item: BackupFile };

/**
 * Pick the next item and the action for it.
 *
 * Priority: an item the engine has *all* the bytes for commits first (it is one
 * request away from done), then anything with a live session resumes, then a
 * brand-new item starts. Committing before resuming keeps the finished count
 * moving, which is what a person watching a phone screen is looking for.
 */
export function nextStep(items: readonly BackupFile[], run: RunState): NextStep | null {
	if (run !== 'running') return null;
	for (const item of items) {
		if (item.state === 'committing') return { kind: 'commit', item };
	}
	for (const item of items) {
		if (item.state === 'uploading' || item.state === 'paused') {
			if (item.sessionId) return { kind: 'resume', item };
		}
	}
	for (const item of items) {
		if (item.state === 'queued') return { kind: 'start', item };
	}
	return null;
}

// ── Resume (§6.2) ───────────────────────────────────────────────────────────

/** The subset of `GET /api/files/upload/session/{id}` the planner needs. */
export interface SessionStatus {
	size: number;
	offset: number;
}

/**
 * Turn the engine's session status into the next action for one item.
 *
 * `commit` when every byte is already there (a reload landed between the last
 * chunk and the commit); otherwise `append` from the ENGINE's offset, which may
 * be ahead of or behind the local hint.
 */
export function resumePlan(
	item: BackupFile,
	server: SessionStatus
): { action: 'append'; offset: number } | { action: 'commit' } {
	if (server.size !== item.size) {
		// The session was opened for a different length: this is not the item's
		// session any more. Starting over is the only honest move.
		return { action: 'append', offset: 0 };
	}
	if (server.offset >= server.size) return { action: 'commit' };
	return { action: 'append', offset: Math.max(0, server.offset) };
}

// ── Policies (§9.1) ────────────────────────────────────────────────────────

/** What `navigator.connection` exposes on the browsers that have it. */
export interface NetworkInfo {
	/** `wifi` / `cellular` / `ethernet` / … as the browser reports it. */
	type: string | null;
	/** `slow-2g` … `4g`; informational only. */
	effectiveType: string | null;
}

export interface PolicyVerdict {
	allowed: boolean;
	/** Why it was blocked, or why it could not be decided. */
	reason: 'wifi-only' | 'charging-required' | 'network-unknown' | 'battery-unknown' | null;
}

/**
 * "Wi-Fi only" against what the browser reports.
 *
 * `unknown` does NOT block: a browser without `navigator.connection` (Safari,
 * Firefox) would otherwise make the feature unusable without the user ever
 * understanding why. The UI prints the `network-unknown` note instead.
 */
export function networkVerdict(info: NetworkInfo | null, wifiOnly: boolean): PolicyVerdict {
	if (!wifiOnly) return { allowed: true, reason: null };
	if (!info || !info.type) return { allowed: true, reason: 'network-unknown' };
	const type = info.type.toLowerCase();
	if (type === 'wifi' || type === 'ethernet') return { allowed: true, reason: null };
	return { allowed: false, reason: 'wifi-only' };
}

/** What `navigator.getBattery()` exposes on the browsers that have it. */
export interface BatteryInfo {
	/** 0..1 */
	level: number;
	charging: boolean;
}

/**
 * "Only while charging" against the Battery API, best effort.
 *
 * Missing API → allowed with `battery-unknown`; the UI disables the toggle in
 * that case so the setting never looks active while doing nothing.
 */
export function batteryVerdict(info: BatteryInfo | null, chargingOnly: boolean): PolicyVerdict {
	if (!chargingOnly) return { allowed: true, reason: null };
	if (!info) return { allowed: true, reason: 'battery-unknown' };
	if (!info.charging) return { allowed: false, reason: 'charging-required' };
	return { allowed: true, reason: null };
}

/** `true` when the battery is low and not charging — a warning, not a block. */
export function batteryLow(info: BatteryInfo | null): boolean {
	return info !== null && !info.charging && info.level < LOW_BATTERY;
}

// ── Device identity (§2) ───────────────────────────────────────────────────

/**
 * A `dev_` + 32 hex device id.
 *
 * Not a fingerprint: the random source is injected so the caller uses
 * `crypto.getRandomValues` in a browser and a stub in a test. The buffer is
 * typed as `Uint8Array<ArrayBuffer>` so `getRandomValues` accepts it directly
 * without a cast.
 */
export type RandomBytes = (target: Uint8Array<ArrayBuffer>) => void;

export function generateDeviceId(random: RandomBytes): string {
	const bytes = new Uint8Array(16);
	random(bytes);
	return `dev_${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Is this a device id the engine will accept? (mirrors `normalize_device_id`) */
export function isValidDeviceId(id: string): boolean {
	return /^[A-Za-z0-9_-]{8,64}$/.test(id);
}

// ── Persistence (§5) ───────────────────────────────────────────────────────

export interface BackupSettings {
	wifiOnly: boolean;
	chargingOnly: boolean;
	autoResume: boolean;
}

export const DEFAULT_SETTINGS: BackupSettings = {
	wifiOnly: false,
	chargingOnly: false,
	autoResume: true
};

export interface PersistedState {
	version: number;
	deviceId: string;
	deviceName: string;
	/** Destination directory, remembered across reloads. */
	dir: string;
	settings: BackupSettings;
	items: BackupFile[];
}

/**
 * The queue as it is written to IndexedDB.
 *
 * `uploading` items are stored as `paused`: a page that goes away mid-chunk has
 * not been acknowledged, and pretending it is still uploading after a reload
 * would leave the UI lying until the first status call corrects it. `paused`
 * is exactly "has a session, may continue", which is the truth.
 */
export function serializeState(state: PersistedState): PersistedState {
	return {
		...state,
		items: state.items.map((item) =>
			item.state === 'uploading' ? { ...item, state: 'paused' as ItemState } : item
		)
	};
}

/**
 * Read a persisted document back, refusing anything this build cannot render.
 *
 * A different `version` is dropped (returns `null`) rather than migrated: v1 has
 * no previous shape to migrate from, and a guessed migration is how a queue
 * silently loses files. Callers keep the user's device id and settings in the
 * same document, so a drop is a visible "start over", not a crash.
 */
export function parseState(raw: unknown): PersistedState | null {
	if (typeof raw !== 'object' || raw === null) return null;
	const value = raw as Partial<PersistedState>;
	if (value.version !== STATE_VERSION) return null;
	if (!Array.isArray(value.items)) return null;
	const items = value.items.filter(isBackupFile);
	const settings = isSettings(value.settings) ? value.settings : { ...DEFAULT_SETTINGS };
	return {
		version: STATE_VERSION,
		deviceId: typeof value.deviceId === 'string' ? value.deviceId : '',
		deviceName: typeof value.deviceName === 'string' ? value.deviceName : '',
		dir: typeof value.dir === 'string' ? value.dir : '',
		settings,
		items
	};
}

const ITEM_STATES: readonly ItemState[] = [
	'queued',
	'hashing',
	'duplicate',
	'uploading',
	'paused',
	'committing',
	'done',
	'failed'
];

function isBackupFile(value: unknown): value is BackupFile {
	if (typeof value !== 'object' || value === null) return false;
	const item = value as Partial<BackupFile>;
	return (
		typeof item.key === 'string' &&
		typeof item.name === 'string' &&
		typeof item.size === 'number' &&
		Number.isFinite(item.size) &&
		item.size >= 0 &&
		typeof item.dir === 'string' &&
		typeof item.state === 'string' &&
		ITEM_STATES.includes(item.state as ItemState) &&
		(item.sha256 === null || typeof item.sha256 === 'string') &&
		(item.sessionId === null || typeof item.sessionId === 'string') &&
		typeof item.offset === 'number'
	);
}

function isSettings(value: unknown): value is BackupSettings {
	if (typeof value !== 'object' || value === null) return false;
	const settings = value as Partial<BackupSettings>;
	return (
		typeof settings.wifiOnly === 'boolean' &&
		typeof settings.chargingOnly === 'boolean' &&
		typeof settings.autoResume === 'boolean'
	);
}
