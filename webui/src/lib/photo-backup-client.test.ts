import { describe, expect, it } from 'vitest';
import {
	UploadError,
	appendChunk,
	cancelSession,
	commitSession,
	isTransient,
	readBackupStatus,
	readDuplicates,
	readRecordOutcome,
	sessionStatus,
	startSession,
	type FetchLike
} from './photo-backup-client';

/**
 * The wire boundary: payload readers that must not turn a broken answer into an
 * empty one, and error classification that decides whether the queue pauses
 * (transient) or fails a file (permanent). `fetch` is stubbed, so this runs the
 * real URL/header/body construction without a browser.
 */

function jsonResponse(status: number, body: unknown) {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body
	};
}

function recordingFetch(status: number, body: unknown) {
	const calls: { url: string; init?: { method?: string; body?: BodyInit | null } }[] = [];
	const fetchImpl: FetchLike = async (url, init) => {
		calls.push({ url, init });
		return jsonResponse(status, body);
	};
	return { calls, fetchImpl };
}

const STATUS_BODY = {
	device_id: 'dev_0123456789abcdef0123456789abcdef',
	devices: [
		{
			device_id: 'dev_0123456789abcdef0123456789abcdef',
			name: '我的手机',
			created_at: 1,
			last_seen_at: 2,
			last_success_at: 3,
			last_run: {
				status: 'completed',
				started_at: 1,
				finished_at: 3,
				uploaded: 4,
				skipped: 0,
				duplicates: 2,
				failed: 0,
				bytes_uploaded: 100
			}
		}
	],
	limits: {
		max_devices: 10,
		max_hashes: 20_000,
		max_hashes_per_call: 200,
		max_files_per_record: 200
	}
};

describe('payload readers', () => {
	it('reads the real status shape', () => {
		const status = readBackupStatus(STATUS_BODY);
		expect(status.device_id).toBe('dev_0123456789abcdef0123456789abcdef');
		expect(status.devices[0]).toMatchObject({ name: '我的手机', last_success_at: 3 });
		expect(status.devices[0].last_run?.status).toBe('completed');
		expect(status.limits.max_hashes).toBe(20_000);
	});

	it('keeps last_success_at null rather than inventing a time', () => {
		const status = readBackupStatus({
			...STATUS_BODY,
			devices: [{ ...STATUS_BODY.devices[0], last_success_at: null, last_run: null }]
		});
		expect(status.devices[0].last_success_at).toBeNull();
		expect(status.devices[0].last_run).toBeNull();
	});

	it('rejects a payload that is not a status instead of reporting an empty record', () => {
		for (const bad of [null, undefined, {}, { devices: 'no' }, 42]) {
			expect(() => readBackupStatus(bad)).toThrow(UploadError);
		}
	});

	it('drops device entries without an id', () => {
		const status = readBackupStatus({ ...STATUS_BODY, devices: [{ name: 'x' }, STATUS_BODY.devices[0]] });
		expect(status.devices).toHaveLength(1);
	});

	it('reads duplicates and preserves the unknown order', () => {
		const payload = readDuplicates({
			known: [{ sha256: 'a'.repeat(64), path: 'photos/a.jpg', size: 4 }],
			unknown: ['b'.repeat(64), 'c'.repeat(64)]
		});
		expect(payload.known[0].path).toBe('photos/a.jpg');
		expect(payload.unknown).toEqual(['b'.repeat(64), 'c'.repeat(64)]);
		expect(() => readDuplicates({})).toThrow(UploadError);
	});

	it('reads a record outcome, including the full flag', () => {
		const outcome = readRecordOutcome({ status: STATUS_BODY, stored: 3, full: true });
		expect(outcome.stored).toBe(3);
		expect(outcome.full).toBe(true);
		expect(outcome.status.devices).toHaveLength(1);
	});
});

describe('session requests are shaped like the contract', () => {
	it('POSTs the declared size and name to /api/files/upload/session', async () => {
		const { calls, fetchImpl } = recordingFetch(200, {
			session_id: '8f1c2b3a-0000-4000-8000-000000000000',
			path: 'photos',
			name: 'a.jpg',
			size: 1000,
			offset: 0,
			chunk_size: 4 * 1024 * 1024,
			expires_at: 1
		});
		const session = await startSession(
			{ path: 'photos', name: 'a.jpg', size: 1000 },
			fetchImpl
		);
		expect(calls[0].url).toBe('/api/files/upload/session');
		expect(calls[0].init?.method).toBe('POST');
		expect(JSON.parse(String(calls[0].init?.body))).toEqual({
			path: 'photos',
			name: 'a.jpg',
			size: 1000,
			overwrite: false
		});
		expect(session.offset).toBe(0);
	});

	it('PUTs one slice with the offset in the query string', async () => {
		const { calls, fetchImpl } = recordingFetch(200, { offset: 8, size: 16 });
		const answer = await appendChunk('8f1c2b3a-0000-4000-8000-000000000000', 4, new Blob(['abcd']), fetchImpl);
		expect(calls[0].url).toBe(
			'/api/files/upload/session/8f1c2b3a-0000-4000-8000-000000000000?offset=4'
		);
		expect(calls[0].init?.method).toBe('PUT');
		expect(answer.offset).toBe(8);
	});

	it('commits and cancels on the documented paths', async () => {
		const commit = recordingFetch(200, { name: 'a.jpg', path: '/fs/photos/a.jpg', size: 10 });
		expect((await commitSession('id', commit.fetchImpl)).path).toBe('/fs/photos/a.jpg');
		expect(commit.calls[0].init?.method).toBe('POST');
		expect(commit.calls[0].url).toBe('/api/files/upload/session/id/commit');

		const cancel = recordingFetch(200, { cancelled: true });
		expect(await cancelSession('id', cancel.fetchImpl)).toBe(true);
		expect(cancel.calls[0].init?.method).toBe('DELETE');
	});

	it('reads a session status', async () => {
		const { fetchImpl } = recordingFetch(200, {
			session_id: 'id',
			path: 'photos',
			name: 'a.jpg',
			size: 10,
			offset: 4,
			chunk_size: 1,
			expires_at: 2
		});
		expect((await sessionStatus('id', fetchImpl)).offset).toBe(4);
	});
});

describe('errors keep the code the queue needs', () => {
	async function failure(status: number, body: unknown): Promise<UploadError> {
		const fetchImpl: FetchLike = async () => jsonResponse(status, body);
		try {
			await startSession({ path: 'photos', name: 'a.jpg', size: 1 }, fetchImpl);
		} catch (error) {
			return error as UploadError;
		}
		throw new Error('expected a failure');
	}

	it('surfaces offset_mismatch with the server offset', async () => {
		const error = await failure(409, {
			code: 'offset_mismatch',
			error: 'Offset mismatch',
			offset: 4096,
			size: 10000
		});
		expect(error.code).toBe('offset_mismatch');
		expect(error.detail.offset).toBe(4096);
		expect(error.status).toBe(409);
		expect(isTransient(error)).toBe(true);
	});

	it('surfaces destination_exists with overwrite_allowed', async () => {
		const error = await failure(409, {
			code: 'destination_exists',
			error: 'Destination already exists',
			overwrite_allowed: true
		});
		expect(error.code).toBe('destination_exists');
		expect(error.detail.overwriteAllowed).toBe(true);
		expect(isTransient(error)).toBe(false);
	});

	it('maps a 403 to forbidden and a 413 to too_large', async () => {
		expect((await failure(403, { error: 'Permission denied' })).code).toBe('forbidden');
		expect((await failure(413, {})).code).toBe('too_large');
	});

	it('keeps a session_unknown answer distinguishable from a network drop', async () => {
		const error = await failure(404, { code: 'session_unknown', error: 'Unknown upload session' });
		expect(error.code).toBe('session_unknown');
		expect(isTransient(error)).toBe(false);
	});

	it('turns a thrown fetch into code network, which is retryable', async () => {
		const fetchImpl: FetchLike = async () => {
			throw new TypeError('Failed to fetch');
		};
		try {
			await startSession({ path: 'photos', name: 'a.jpg', size: 1 }, fetchImpl);
			throw new Error('expected a failure');
		} catch (error) {
			expect(error).toBeInstanceOf(UploadError);
			expect((error as UploadError).code).toBe('network');
			expect(isTransient(error)).toBe(true);
		}
	});

	it('treats a 5xx as transient and a 4xx client error as permanent', async () => {
		expect(isTransient(await failure(500, { code: 'write_failed', error: 'disk' }))).toBe(true);
		expect(isTransient(await failure(400, { code: 'invalid_name', error: 'Invalid filename' }))).toBe(
			false
		);
		expect(isTransient(new Error('not an upload error'))).toBe(false);
	});
});
