import { describe, expect, it } from 'vitest';
import {
	CHUNK_BYTES,
	HASH_BATCH,
	ITEM_TRANSITIONS,
	LOW_BATTERY,
	RECORD_BATCH,
	STATE_VERSION,
	applyDuplicates,
	batchHashes,
	batteryLow,
	batteryVerdict,
	canTransition,
	createItem,
	fileKey,
	generateDeviceId,
	isTerminal,
	isValidDeviceId,
	mergePicked,
	networkVerdict,
	nextStep,
	parseState,
	resumePlan,
	runOutcome,
	runSummary,
	serializeState,
	targetPath,
	transition,
	type BackupFile,
	type ItemState,
	type PersistedState
} from './photo-backup';

/**
 * The queue state machine, the dedupe rules and the two policy verdicts.
 *
 * These are the properties a phone UI in the field depends on and a browser
 * cannot check: that an illegal transition cannot happen, that a re-pick does
 * not reset progress, that a duplicate needs an exact digest, that a missing
 * capability never blocks an upload, and that `last_success_at` is only claimed
 * for a run that actually finished clean.
 */

const ALL_STATES: ItemState[] = [
	'queued',
	'hashing',
	'duplicate',
	'uploading',
	'paused',
	'committing',
	'done',
	'failed'
];

function item(overrides: Partial<BackupFile> = {}): BackupFile {
	return {
		...createItem({ name: 'IMG_0001.HEIC', size: 1000, lastModified: 1 }, 'photos'),
		...overrides
	};
}

function digest(seed: string): string {
	return seed.repeat(64).slice(0, 64);
}

describe('the state machine is exactly the frozen contract', () => {
	it('has a transition list for every state, and no unknown target', () => {
		expect(Object.keys(ITEM_TRANSITIONS).sort()).toEqual([...ALL_STATES].sort());
		for (const state of ALL_STATES) {
			for (const target of ITEM_TRANSITIONS[state]) {
				expect(ALL_STATES, `${state} -> ${target}`).toContain(target);
			}
		}
	});

	it('treats done, duplicate and failed as terminal', () => {
		expect(ITEM_TRANSITIONS.done).toEqual([]);
		expect(ITEM_TRANSITIONS.duplicate).toEqual([]);
		expect(isTerminal('done')).toBe(true);
		expect(isTerminal('duplicate')).toBe(true);
		expect(isTerminal('failed')).toBe(true);
		expect(isTerminal('uploading')).toBe(false);
		expect(isTerminal('paused')).toBe(false);
	});

	it('walks the documented happy path', () => {
		const path: ItemState[] = ['queued', 'hashing', 'uploading', 'committing', 'done'];
		for (let index = 0; index < path.length - 1; index++) {
			expect(canTransition(path[index], path[index + 1]), `${path[index]} -> ${path[index + 1]}`).toBe(true);
		}
	});

	it('allows the duplicate shortcut from hashing and from uploading', () => {
		expect(canTransition('hashing', 'duplicate')).toBe(true);
		expect(canTransition('uploading', 'duplicate')).toBe(true);
	});

	it('refuses transitions the contract does not define', () => {
		// A finished file cannot go backwards...
		expect(canTransition('done', 'uploading')).toBe(false);
		expect(canTransition('duplicate', 'hashing')).toBe(false);
		// ...and a queued file cannot jump straight to done.
		expect(canTransition('queued', 'done')).toBe(false);
		expect(canTransition('queued', 'committing')).toBe(false);
		// Committing cannot skip back to hashing.
		expect(canTransition('committing', 'hashing')).toBe(false);
		// A failure is only repaired by an explicit retry.
		expect(canTransition('failed', 'uploading')).toBe(true);
		expect(canTransition('failed', 'done')).toBe(false);
	});

	it('throws on an illegal move instead of quietly dropping it', () => {
		const done = item({ state: 'done' });
		expect(() => transition(done, 'uploading')).toThrow(/illegal photo-backup transition done -> uploading/);
	});

	it('returns a new object and never mutates the input', () => {
		const queued = item();
		const hashing = transition(queued, 'hashing');
		expect(hashing.state).toBe('hashing');
		expect(queued.state).toBe('queued');
		expect(hashing).not.toBe(queued);
	});

	it('carries the patch into the new item', () => {
		const uploading = transition(item({ state: 'hashing' }), 'uploading', {
			sessionId: '8f1c2b3a-0000-4000-8000-000000000000',
			offset: 4
		});
		expect(uploading.sessionId).toBe('8f1c2b3a-0000-4000-8000-000000000000');
		expect(uploading.offset).toBe(4);
	});
});

describe('picking and merging', () => {
	it('keys a file by name, size and modification time', () => {
		expect(fileKey({ name: 'a.jpg', size: 10, lastModified: 5 })).toBe('a.jpg\u000010\u00005');
		// Two cameras can produce the same name and size; the timestamp separates
		// them so one does not shadow the other in the queue.
		expect(fileKey({ name: 'a.jpg', size: 10, lastModified: 6 })).not.toBe(
			fileKey({ name: 'a.jpg', size: 10, lastModified: 5 })
		);
	});

	it('builds the engine-relative destination path', () => {
		expect(targetPath('photos/2024', 'a.jpg')).toBe('photos/2024/a.jpg');
		expect(targetPath('/photos/2024/', 'a.jpg')).toBe('photos/2024/a.jpg');
		expect(targetPath('', 'a.jpg')).toBe('a.jpg');
		expect(targetPath('/', 'a.jpg')).toBe('a.jpg');
	});

	it('starts every item queued with nothing known yet', () => {
		const fresh = createItem({ name: 'a.jpg', size: 10, lastModified: 1, type: 'image/jpeg' }, '/photos/');
		expect(fresh).toMatchObject({
			state: 'queued',
			sha256: null,
			sessionId: null,
			offset: 0,
			attempts: 0,
			reason: null,
			duplicatePath: null,
			dir: 'photos',
			mime: 'image/jpeg'
		});
	});

	it('does not reset a half-uploaded item when the same file is picked again', () => {
		const picked = { name: 'a.jpg', size: 10, lastModified: 1 };
		const inFlight = transition(createItem(picked, 'photos'), 'hashing');
		const merged = mergePicked([inFlight], [picked, { name: 'b.jpg', size: 20, lastModified: 2 }], 'photos');
		expect(merged).toHaveLength(2);
		expect(merged[0].state).toBe('hashing');
		expect(merged[1].name).toBe('b.jpg');
	});

	it('keeps queue order and appends new files last', () => {
		const existing = [createItem({ name: 'b.jpg', size: 2, lastModified: 2 }, 'photos')];
		const merged = mergePicked(existing, [{ name: 'a.jpg', size: 1, lastModified: 1 }], 'photos');
		expect(merged.map((entry) => entry.name)).toEqual(['b.jpg', 'a.jpg']);
	});

	it('uses the destination at pick time for new items only', () => {
		const existing = [createItem({ name: 'a.jpg', size: 1, lastModified: 1 }, 'old')];
		const merged = mergePicked(existing, [{ name: 'b.jpg', size: 1, lastModified: 1 }], 'new');
		expect(merged[0].dir).toBe('old');
		expect(merged[1].dir).toBe('new');
	});
});

describe('dedupe is an exact-digest question about this account', () => {
	it('marks a hit as duplicate and records where the engine has it', () => {
		const hashed = item({ state: 'uploading', sha256: digest('a'), offset: 4 });
		const verdict = applyDuplicates([hashed], [{ sha256: digest('a'), path: 'photos/2024/a.jpg' }]);
		expect(verdict.fresh).toHaveLength(0);
		expect(verdict.duplicate).toHaveLength(1);
		expect(verdict.duplicate[0].state).toBe('duplicate');
		expect(verdict.duplicate[0].duplicatePath).toBe('photos/2024/a.jpg');
		// The whole file counts as progressed: no bytes were sent, but nothing is
		// left to send either.
		expect(verdict.duplicate[0].offset).toBe(verdict.duplicate[0].size);
	});

	it('leaves an unknown digest fresh', () => {
		const hashed = item({ state: 'uploading', sha256: digest('b') });
		const verdict = applyDuplicates([hashed], [{ sha256: digest('a'), path: 'x.jpg' }]);
		expect(verdict.fresh).toHaveLength(1);
		expect(verdict.duplicate).toHaveLength(0);
	});

	it('never matches a prefix, an uppercase digest or an unhashed item', () => {
		const prefix = item({ state: 'uploading', sha256: digest('a').slice(0, 32) });
		const upper = item({ state: 'uploading', sha256: digest('A').toUpperCase() });
		const unhashed = item({ state: 'queued', sha256: null });
		const verdict = applyDuplicates(
			[prefix, upper, unhashed],
			[{ sha256: digest('a'), path: 'x.jpg' }]
		);
		expect(verdict.duplicate).toHaveLength(0);
		expect(verdict.fresh).toHaveLength(3);
	});

	it('splits hashes into the engine cap without losing order or duplicates', () => {
		const hashes = Array.from({ length: HASH_BATCH * 2 + 5 }, (_, index) => `h${index}`);
		const batches = batchHashes(hashes);
		expect(batches).toHaveLength(3);
		expect(batches[0]).toHaveLength(HASH_BATCH);
		expect(batches[2]).toHaveLength(5);
		expect(batches.flat()).toEqual(hashes);

		// The same digest twice costs one question, not two.
		expect(batchHashes(['a', 'a', 'b'])).toEqual([['a', 'b']]);
		expect(batchHashes([])).toEqual([]);
		// A batch size below one cannot loop forever.
		expect(batchHashes(['a', 'b'], 0)).toEqual([['a'], ['b']]);
	});

	it('uses the same batch caps the engine enforces', () => {
		expect(RECORD_BATCH).toBe(200);
		expect(HASH_BATCH).toBe(200);
		expect(CHUNK_BYTES).toBe(4 * 1024 * 1024);
	});
});

describe('run summary and outcome', () => {
	it('counts every state and measures progress in bytes', () => {
		const items = [
			item({ state: 'done', size: 100 }),
			item({ state: 'duplicate', size: 50 }),
			item({ state: 'uploading', size: 400, offset: 100 }),
			item({ state: 'paused', size: 200, offset: 50 }),
			item({ state: 'failed', size: 10 })
		];
		const summary = runSummary(items);
		expect(summary).toMatchObject({
			total: 5,
			done: 1,
			duplicate: 1,
			failed: 1,
			paused: 1,
			pending: 1,
			totalBytes: 760,
			progressedBytes: 300
		});
		expect(summary.fraction).toBeCloseTo(300 / 760, 6);
	});

	it('reports 0 % for an empty queue rather than NaN', () => {
		expect(runSummary([]).fraction).toBe(0);
	});

	it('never claims a success for a run with a failure', () => {
		expect(runOutcome([item({ state: 'done' }), item({ state: 'failed' })])).toBe('partial');
		expect(runOutcome([item({ state: 'done' })])).toBe('completed');
		expect(runOutcome([item({ state: 'duplicate' })])).toBe('completed');
		// An empty queue is not a completed backup.
		expect(runOutcome([])).toBeNull();
		// Work left means no verdict yet.
		expect(runOutcome([item({ state: 'done' }), item({ state: 'uploading' })])).toBeNull();
		expect(runOutcome([item({ state: 'queued' })])).toBeNull();
		// A file that failed with nothing else is not a "complete" backup either.
		expect(runOutcome([item({ state: 'failed' })])).toBe('partial');
	});
});

describe('the runner picks the next step in a fixed order', () => {
	it('does nothing unless the run is running', () => {
		const items = [item({ state: 'queued' })];
		expect(nextStep(items, 'idle')).toBeNull();
		expect(nextStep(items, 'paused')).toBeNull();
		expect(nextStep(items, 'cancelled')).toBeNull();
		expect(nextStep(items, 'running')).not.toBeNull();
	});

	it('commits first: one request away from done', () => {
		const items = [
			item({ key: 'q', state: 'queued' }),
			item({ key: 'u', state: 'uploading', sessionId: 's', offset: 10 }),
			item({ key: 'c', state: 'committing', sessionId: 't', offset: 100 })
		];
		const step = nextStep(items, 'running');
		expect(step?.kind).toBe('commit');
		expect(step?.item.key).toBe('c');
	});

	it('resumes a live session before starting a new file', () => {
		const items = [
			item({ key: 'q', state: 'queued' }),
			item({ key: 'u', state: 'paused', sessionId: 's', offset: 10 })
		];
		const step = nextStep(items, 'running');
		expect(step?.kind).toBe('resume');
		expect(step?.item.key).toBe('u');
	});

	it('starts a queued file when nothing else is pending', () => {
		const step = nextStep([item({ key: 'q', state: 'queued' })], 'running');
		expect(step?.kind).toBe('start');
	});

	it('does not resume a paused file that has no session', () => {
		// No session means the engine has no bytes; a resume would send a request
		// for an id that does not exist.
		const items = [item({ key: 'p', state: 'paused', sessionId: null })];
		expect(nextStep(items, 'running')).toBeNull();
	});
});

describe('resume planning trusts the engine, not the local hint', () => {
	it('continues from the server offset', () => {
		const entry = item({ state: 'paused', size: 1000, offset: 100 });
		expect(resumePlan(entry, { size: 1000, offset: 400 })).toEqual({ action: 'append', offset: 400 });
	});

	it('commits when the engine already has every byte', () => {
		const entry = item({ state: 'paused', size: 1000, offset: 100 });
		expect(resumePlan(entry, { size: 1000, offset: 1000 })).toEqual({ action: 'commit' });
		// A server ahead of the declared size is still "all bytes there".
		expect(resumePlan(entry, { size: 1000, offset: 1200 })).toEqual({ action: 'commit' });
	});

	it('starts over when the session belongs to a different length', () => {
		const entry = item({ state: 'paused', size: 1000 });
		expect(resumePlan(entry, { size: 999, offset: 500 })).toEqual({ action: 'append', offset: 0 });
	});

	it('treats a negative or missing offset as zero', () => {
		const entry = item({ size: 1000 });
		expect(resumePlan(entry, { size: 1000, offset: 0 })).toEqual({ action: 'append', offset: 0 });
	});
});

describe('network policy is best effort and never blocks on a missing API', () => {
	it('is a no-op when the toggle is off', () => {
		expect(networkVerdict(null, false)).toEqual({ allowed: true, reason: null });
		expect(networkVerdict({ type: 'cellular', effectiveType: '4g' }, false)).toEqual({
			allowed: true,
			reason: null
		});
	});

	it('allows wifi and ethernet', () => {
		expect(networkVerdict({ type: 'wifi', effectiveType: '4g' }, true)).toEqual({
			allowed: true,
			reason: null
		});
		expect(networkVerdict({ type: 'ethernet', effectiveType: null }, true)).toEqual({
			allowed: true,
			reason: null
		});
	});

	it('blocks cellular and the other expensive types', () => {
		for (const type of ['cellular', 'bluetooth', 'wimax', 'none', 'other']) {
			expect(networkVerdict({ type, effectiveType: '3g' }, true)).toEqual({
				allowed: false,
				reason: 'wifi-only'
			});
		}
	});

	it('does not block when the browser reports nothing — and says so', () => {
		expect(networkVerdict(null, true)).toEqual({ allowed: true, reason: 'network-unknown' });
		expect(networkVerdict({ type: null, effectiveType: '3g' }, true)).toEqual({
			allowed: true,
			reason: 'network-unknown'
		});
	});

	it('is case-insensitive about the reported type', () => {
		expect(networkVerdict({ type: 'WIFI', effectiveType: null }, true).allowed).toBe(true);
	});
});

describe('battery policy is best effort and honest about absence', () => {
	it('is a no-op when the toggle is off', () => {
		expect(batteryVerdict(null, false)).toEqual({ allowed: true, reason: null });
	});

	it('requires the charger only when the API answered', () => {
		expect(batteryVerdict({ level: 0.9, charging: true }, true)).toEqual({
			allowed: true,
			reason: null
		});
		expect(batteryVerdict({ level: 0.9, charging: false }, true)).toEqual({
			allowed: false,
			reason: 'charging-required'
		});
	});

	it('does not block when the API is missing, and says it is unknown', () => {
		expect(batteryVerdict(null, true)).toEqual({ allowed: true, reason: 'battery-unknown' });
	});

	it('warns about a low battery without blocking', () => {
		expect(LOW_BATTERY).toBe(0.2);
		expect(batteryLow({ level: 0.1, charging: false })).toBe(true);
		expect(batteryLow({ level: 0.1, charging: true })).toBe(false);
		expect(batteryLow({ level: 0.5, charging: false })).toBe(false);
		expect(batteryLow(null)).toBe(false);
	});
});

describe('device identity', () => {
	it('is dev_ plus 32 hex characters from the injected randomness', () => {
		const bytes = new Uint8Array(16).fill(0xab);
		const id = generateDeviceId((target) => target.set(bytes));
		expect(id).toBe(`dev_${'ab'.repeat(16)}`);
		expect(isValidDeviceId(id)).toBe(true);
	});

	it('accepts what the engine accepts and rejects the rest', () => {
		// Same rule as `photo_backup::normalize_device_id`.
		expect(isValidDeviceId('dev_0123456789abcdef0123456789abcdef')).toBe(true);
		expect(isValidDeviceId('short')).toBe(false);
		expect(isValidDeviceId('dev_with space')).toBe(false);
		expect(isValidDeviceId('dev/../../etc')).toBe(false);
		expect(isValidDeviceId('')).toBe(false);
		expect(isValidDeviceId('a'.repeat(65))).toBe(false);
	});

	it('produces a different id for different randomness', () => {
		const first = generateDeviceId((target) => target.fill(1));
		const second = generateDeviceId((target) => target.fill(2));
		expect(first).not.toBe(second);
	});
});

describe('persistence drops what it cannot render, and never fakes progress', () => {
	const state: PersistedState = {
		version: STATE_VERSION,
		deviceId: 'dev_0123456789abcdef0123456789abcdef',
		deviceName: '我的手机',
		dir: 'photos',
		settings: { wifiOnly: true, chargingOnly: false, autoResume: true },
		items: [
			item({ key: 'a', state: 'uploading', sessionId: 's', offset: 100, sha256: digest('a') }),
			item({ key: 'b', state: 'done', offset: 1000, sha256: digest('b') })
		]
	};

	it('stores an uploading item as paused, because a reload is not an acknowledgement', () => {
		const stored = serializeState(state);
		expect(stored.items[0].state).toBe('paused');
		expect(stored.items[0].sessionId).toBe('s');
		expect(stored.items[0].offset).toBe(100);
		expect(stored.items[1].state).toBe('done');
	});

	it('round-trips a stored document', () => {
		const parsed = parseState(serializeState(state));
		expect(parsed).not.toBeNull();
		expect(parsed?.deviceId).toBe(state.deviceId);
		expect(parsed?.deviceName).toBe('我的手机');
		expect(parsed?.dir).toBe('photos');
		expect(parsed?.settings).toEqual(state.settings);
		expect(parsed?.items.map((entry) => entry.key)).toEqual(['a', 'b']);
	});

	it('refuses a document from a different schema version instead of guessing', () => {
		expect(parseState({ ...state, version: STATE_VERSION + 1 })).toBeNull();
		expect(parseState({ ...state, version: undefined })).toBeNull();
	});

	it('refuses anything that is not a stored document', () => {
		for (const raw of [null, undefined, 0, 'text', [], { version: STATE_VERSION }]) {
			expect(parseState(raw)).toBeNull();
		}
	});

	it('filters out item entries that are not a queue item', () => {
		const parsed = parseState({
			...state,
			items: [state.items[0], { key: 'broken', state: 'nope' }, 42, null]
		});
		expect(parsed?.items).toHaveLength(1);
		expect(parsed?.items[0].key).toBe('a');
	});

	it('falls back to the default settings when they are missing or wrong', () => {
		const parsed = parseState({ ...state, settings: { wifiOnly: 'yes' } });
		expect(parsed?.settings).toEqual({ wifiOnly: false, chargingOnly: false, autoResume: true });
	});
});
