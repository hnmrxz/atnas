/**
 * The wire client for phone photo backup — RPC calls and the chunk endpoints.
 *
 * Split from `photo-backup.ts` so the state machine stays pure: this module is
 * the only place that knows about `fetch`, cookie auth and HTTP status codes.
 * The engine side is `engine/atnas-engine/src/upload_session.rs` and
 * `photo_backup.rs`; the contract is `atnas/PHOTO-BACKUP.md` §4 and §6.
 *
 * Two rules keep the UI honest:
 *
 *  1. **Every failure carries a `code`.** The session endpoints answer
 *     `{code, error}`; this module turns that into an [`UploadError`] whose
 *     `code` the UI maps to a translated sentence. The engine's English `error`
 *     is a fallback for a code this build does not know — never a thing the UI
 *     parses.
 *  2. **A network failure is not a data failure.** `fetch` throwing (offline,
 *     DNS, tab suspended mid-request) becomes `code: 'network'`, which the queue
 *     treats as "pause and retry", while a 4xx keeps its own code and can be
 *     permanent. Conflating them is how an uploader marks a file failed because
 *     the phone went through a tunnel.
 */

/** The subset of `NastyClient` this module needs, so a test can stub it. */
export interface RpcCaller {
	call<T = unknown>(method: string, params?: unknown): Promise<T>;
}

/** `fetch`-shaped function, injectable for tests. */
export type FetchLike = (
	input: string,
	init?: { method?: string; body?: BodyInit | null; headers?: Record<string, string> }
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export const RPC_STATUS = 'photos.backup.status';
export const RPC_DUPLICATES = 'photos.backup.duplicates';
export const RPC_REGISTER = 'photos.backup.device.register';
export const RPC_RECORD = 'photos.backup.record';

// ── Payload types (mirror the engine's serde shapes) ────────────────────────

export interface BackupRunPayload {
	status: string;
	started_at: number;
	finished_at: number;
	uploaded: number;
	skipped: number;
	duplicates: number;
	failed: number;
	bytes_uploaded: number;
}

export interface BackupDevicePayload {
	device_id: string;
	name: string;
	created_at: number;
	last_seen_at: number;
	last_success_at: number | null;
	last_run: BackupRunPayload | null;
}

export interface BackupLimitsPayload {
	max_devices: number;
	max_hashes: number;
	max_hashes_per_call: number;
	max_files_per_record: number;
}

export interface BackupStatusPayload {
	device_id: string | null;
	devices: BackupDevicePayload[];
	limits: BackupLimitsPayload;
}

export interface KnownHashPayload {
	sha256: string;
	path: string;
	size: number;
}

export interface DuplicatesPayload {
	known: KnownHashPayload[];
	unknown: string[];
}

export interface RecordOutcomePayload {
	status: BackupStatusPayload;
	stored: number;
	full: boolean;
}

// ── Error surface ───────────────────────────────────────────────────────────

/**
 * Codes the engine can answer with, plus the two the browser adds.
 *
 * `network` and `aborted` are client-side: the request never produced a
 * response, so there is no server code to report.
 */
export type UploadErrorCode =
	| 'network'
	| 'aborted'
	| 'session_unknown'
	| 'offset_mismatch'
	| 'session_busy'
	| 'size_overflow'
	| 'size_mismatch'
	| 'destination_exists'
	| 'invalid_name'
	| 'invalid_size'
	| 'invalid_path'
	| 'invalid_offset'
	| 'write_failed'
	| 'too_large'
	| 'forbidden'
	| 'unauthorized'
	| 'http';

export class UploadError extends Error {
	constructor(
		readonly code: UploadErrorCode,
		message: string,
		/** HTTP status, 0 when the request never completed. */
		readonly status: number = 0,
		/** The engine's `offset`/`size` when the code carries them. */
		readonly detail: { offset?: number; size?: number; overwriteAllowed?: boolean } = {}
	) {
		super(message);
		this.name = 'UploadError';
	}
}

/**
 * Retryable without user action?
 *
 * A network drop and a busy session are transient; a rejected name is not. The
 * runner uses this to decide between "pause the run" and "fail the file".
 */
export function isTransient(error: unknown): boolean {
	if (!(error instanceof UploadError)) return false;
	return (
		error.code === 'network' ||
		error.code === 'aborted' ||
		error.code === 'session_busy' ||
		error.code === 'offset_mismatch' ||
		error.status >= 500
	);
}

// ── RPC payload readers ─────────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
	return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function asNumber(value: unknown, fallback = 0): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ''): string {
	return typeof value === 'string' ? value : fallback;
}

function readRun(value: unknown): BackupRunPayload | null {
	const run = asRecord(value);
	if (!run) return null;
	return {
		status: asString(run.status, 'failed'),
		started_at: asNumber(run.started_at),
		finished_at: asNumber(run.finished_at),
		uploaded: asNumber(run.uploaded),
		skipped: asNumber(run.skipped),
		duplicates: asNumber(run.duplicates),
		failed: asNumber(run.failed),
		bytes_uploaded: asNumber(run.bytes_uploaded)
	};
}

function readDevice(value: unknown): BackupDevicePayload | null {
	const device = asRecord(value);
	if (!device || typeof device.device_id !== 'string') return null;
	return {
		device_id: device.device_id,
		name: asString(device.name, device.device_id),
		created_at: asNumber(device.created_at),
		last_seen_at: asNumber(device.last_seen_at),
		last_success_at:
			typeof device.last_success_at === 'number' && Number.isFinite(device.last_success_at)
				? device.last_success_at
				: null,
		last_run: readRun(device.last_run)
	};
}

/**
 * Read `photos.backup.status`, rejecting a payload that is not one.
 *
 * A wrong shape is an error rather than an empty answer: showing "no devices"
 * because the engine answered something else would look like a wiped record.
 */
export function readBackupStatus(payload: unknown): BackupStatusPayload {
	const value = asRecord(payload);
	if (!value || !Array.isArray(value.devices)) {
		throw new UploadError('http', 'unexpected photos.backup.status payload');
	}
	const limits = asRecord(value.limits) ?? {};
	return {
		device_id: typeof value.device_id === 'string' ? value.device_id : null,
		devices: value.devices.map(readDevice).filter((device): device is BackupDevicePayload => device !== null),
		limits: {
			max_devices: asNumber(limits.max_devices),
			max_hashes: asNumber(limits.max_hashes),
			max_hashes_per_call: asNumber(limits.max_hashes_per_call),
			max_files_per_record: asNumber(limits.max_files_per_record)
		}
	};
}

/** Read `photos.backup.duplicates`. Unknown hashes keep the caller's order. */
export function readDuplicates(payload: unknown): DuplicatesPayload {
	const value = asRecord(payload);
	if (!value || !Array.isArray(value.known) || !Array.isArray(value.unknown)) {
		throw new UploadError('http', 'unexpected photos.backup.duplicates payload');
	}
	const known: KnownHashPayload[] = [];
	for (const entry of value.known) {
		const hit = asRecord(entry);
		if (!hit || typeof hit.sha256 !== 'string' || typeof hit.path !== 'string') continue;
		known.push({ sha256: hit.sha256, path: hit.path, size: asNumber(hit.size) });
	}
	const unknown = value.unknown.filter((hash): hash is string => typeof hash === 'string');
	return { known, unknown };
}

/** Read `photos.backup.record`. */
export function readRecordOutcome(payload: unknown): RecordOutcomePayload {
	const value = asRecord(payload);
	if (!value) throw new UploadError('http', 'unexpected photos.backup.record payload');
	return {
		status: readBackupStatus(value.status),
		stored: asNumber(value.stored),
		full: value.full === true
	};
}

// ── RPC convenience ─────────────────────────────────────────────────────────

export async function fetchStatus(
	rpc: RpcCaller,
	deviceId?: string
): Promise<BackupStatusPayload> {
	const payload = deviceId
		? await rpc.call(RPC_STATUS, { device_id: deviceId })
		: await rpc.call(RPC_STATUS);
	return readBackupStatus(payload);
}

export async function registerDevice(
	rpc: RpcCaller,
	deviceId: string,
	name: string
): Promise<BackupStatusPayload> {
	return readBackupStatus(await rpc.call(RPC_REGISTER, { device_id: deviceId, name }));
}

export async function findDuplicates(
	rpc: RpcCaller,
	hashes: readonly string[]
): Promise<DuplicatesPayload> {
	return readDuplicates(await rpc.call(RPC_DUPLICATES, { sha256: [...hashes] }));
}

export interface RecordRunArgs {
	deviceId: string;
	files: { sha256: string; path: string; size: number }[];
	run: BackupRunPayload;
}

export async function recordRun(rpc: RpcCaller, args: RecordRunArgs): Promise<RecordOutcomePayload> {
	return readRecordOutcome(
		await rpc.call(RPC_RECORD, {
			device_id: args.deviceId,
			files: args.files,
			run: args.run
		})
	);
}

// ── Session endpoints (§6) ─────────────────────────────────────────────────

export interface SessionPayload {
	session_id: string;
	path: string;
	name: string;
	size: number;
	offset: number;
	chunk_size: number;
	expires_at: number;
	state?: string;
}

const BASE = '/api/files/upload/session';

function defaultFetch(): FetchLike {
	// Same-origin, cookie auth; no token is put in a URL.
	return (input, init) => fetch(input, init as RequestInit) as unknown as ReturnType<FetchLike>;
}

async function readError(response: { status: number; json(): Promise<unknown> }): Promise<UploadError> {
	let code: UploadErrorCode = 'http';
	let message = `HTTP ${response.status}`;
	let detail: UploadError['detail'] = {};
	try {
		const body = asRecord(await response.json());
		if (body) {
			const engineCode = asString(body.code);
			if (engineCode) code = engineCode as UploadErrorCode;
			if (typeof body.error === 'string' && body.error) message = body.error;
			if (typeof body.offset === 'number') detail = { ...detail, offset: body.offset };
			if (typeof body.size === 'number') detail = { ...detail, size: body.size };
			if (body.overwrite_allowed === true) detail = { ...detail, overwriteAllowed: true };
		}
	} catch {
		/* a non-JSON body keeps the status-code default */
	}
	if (response.status === 403) code = 'forbidden';
	if (response.status === 401) code = 'unauthorized';
	if (response.status === 413) code = 'too_large';
	return new UploadError(code, message, response.status, detail);
}

function networkError(error: unknown): UploadError {
	const message = error instanceof Error ? error.message : String(error);
	return new UploadError('network', message, 0);
}

/** `POST /api/files/upload/session` */
export async function startSession(
	args: { path: string; name: string; size: number; overwrite?: boolean },
	fetchImpl: FetchLike = defaultFetch()
): Promise<SessionPayload> {
	let response;
	try {
		response = await fetchImpl(BASE, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				path: args.path,
				name: args.name,
				size: args.size,
				overwrite: args.overwrite === true
			})
		});
	} catch (error) {
		throw networkError(error);
	}
	if (!response.ok) throw await readError(response);
	return (await response.json()) as SessionPayload;
}

/** `GET /api/files/upload/session/{id}` — the only authority on the offset. */
export async function sessionStatus(
	id: string,
	fetchImpl: FetchLike = defaultFetch()
): Promise<SessionPayload> {
	let response;
	try {
		response = await fetchImpl(`${BASE}/${encodeURIComponent(id)}`, { method: 'GET' });
	} catch (error) {
		throw networkError(error);
	}
	if (!response.ok) throw await readError(response);
	return (await response.json()) as SessionPayload;
}

/**
 * `PUT /api/files/upload/session/{id}?offset=N` with a raw body.
 *
 * `blob` is one slice of the file; the caller decides its size (default
 * `CHUNK_BYTES`). The answer's `offset` is what the caller may believe.
 */
export async function appendChunk(
	id: string,
	offset: number,
	blob: Blob,
	fetchImpl: FetchLike = defaultFetch()
): Promise<{ offset: number; size: number }> {
	let response;
	try {
		response = await fetchImpl(`${BASE}/${encodeURIComponent(id)}?offset=${offset}`, {
			method: 'PUT',
			headers: { 'content-type': 'application/octet-stream' },
			body: blob
		});
	} catch (error) {
		throw networkError(error);
	}
	if (!response.ok) throw await readError(response);
	const body = asRecord(await response.json()) ?? {};
	return { offset: asNumber(body.offset, offset), size: asNumber(body.size) };
}

/** `POST /api/files/upload/session/{id}/commit` */
export async function commitSession(
	id: string,
	fetchImpl: FetchLike = defaultFetch()
): Promise<{ name: string; path: string; size: number }> {
	let response;
	try {
		response = await fetchImpl(`${BASE}/${encodeURIComponent(id)}/commit`, { method: 'POST' });
	} catch (error) {
		throw networkError(error);
	}
	if (!response.ok) throw await readError(response);
	const body = asRecord(await response.json()) ?? {};
	return {
		name: asString(body.name),
		path: asString(body.path),
		size: asNumber(body.size)
	};
}

/** `DELETE /api/files/upload/session/{id}` — idempotent by contract. */
export async function cancelSession(id: string, fetchImpl: FetchLike = defaultFetch()): Promise<boolean> {
	let response;
	try {
		response = await fetchImpl(`${BASE}/${encodeURIComponent(id)}`, { method: 'DELETE' });
	} catch (error) {
		throw networkError(error);
	}
	if (!response.ok) throw await readError(response);
	const body = asRecord(await response.json()) ?? {};
	return body.cancelled === true;
}
