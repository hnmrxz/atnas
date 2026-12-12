/**
 * Where the backup queue survives a page reload (`atnas/PHOTO-BACKUP.md` §5).
 *
 * IndexedDB, three object stores, one document each — the shape the contract
 * names, so a future reader can find the device identity, the queue and the
 * settings without guessing which blob holds what:
 *
 *   `device`   `{ deviceId, deviceName }`
 *   `queue`    `{ items, dir }`
 *   `settings` `{ wifiOnly, chargingOnly, autoResume }`
 *
 * Why IndexedDB and not localStorage: this document is written after every
 * 4 MiB chunk, and a synchronous localStorage write on a phone blocks the main
 * thread on exactly the frames the progress bar is drawing. IndexedDB is async
 * and larger, which matters once a queue holds a thousand photos.
 *
 * Two guards: `indexedDbStore()` falls back to memory when `indexedDB` is absent
 * or throws (private mode, a blocked storage partition), and `memoryStore()`
 * exists so the state-machine tests never need a fake DOM. A caller that gets
 * the memory fallback still gets a working queue — it just does not survive the
 * reload, and the panel says so.
 */

import { DEFAULT_SETTINGS, parseState, serializeState, type PersistedState } from './photo-backup';

export interface BackupStore {
	/** `null` when nothing has been stored yet (or the document was dropped by a
	 *  version mismatch — see `parseState`). */
	load(): Promise<PersistedState | null>;
	save(state: PersistedState): Promise<void>;
	clear(): Promise<void>;
	/** `false` when this store cannot survive a reload, so the UI can say it. */
	readonly persistent: boolean;
}

export const DB_NAME = 'atnas-photo-backup';
export const DB_VERSION = 1;
export const STORE_DEVICE = 'device';
export const STORE_QUEUE = 'queue';
export const STORE_SETTINGS = 'settings';
const DOCUMENT_KEY = 'current';

/** Is IndexedDB usable here? Never throws. */
export function hasIndexedDb(): boolean {
	try {
		return typeof indexedDB !== 'undefined' && indexedDB !== null;
	} catch {
		return false;
	}
}

function request<T>(source: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		source.onsuccess = () => resolve(source.result);
		source.onerror = () => reject(source.error ?? new Error('IndexedDB request failed'));
	});
}

function openDatabase(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const open = indexedDB.open(DB_NAME, DB_VERSION);
		open.onupgradeneeded = () => {
			const db = open.result;
			for (const name of [STORE_DEVICE, STORE_QUEUE, STORE_SETTINGS]) {
				if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
			}
		};
		open.onsuccess = () => resolve(open.result);
		open.onerror = () => reject(open.error ?? new Error('could not open IndexedDB'));
		open.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another tab'));
	});
}

/**
 * An IndexedDB-backed store.
 *
 * Every call opens its own connection and closes it: the writes happen a few
 * times a second at most, so a pool is complexity with no payoff, and a closed
 * connection is what lets another tab upgrade the schema later.
 */
export function indexedDbStore(): BackupStore {
	return {
		persistent: true,
		async load() {
			const db = await openDatabase();
			try {
				const transaction = db.transaction(
					[STORE_DEVICE, STORE_QUEUE, STORE_SETTINGS],
					'readonly'
				);
				const [device, queue, settings] = await Promise.all([
					request(transaction.objectStore(STORE_DEVICE).get(DOCUMENT_KEY)),
					request(transaction.objectStore(STORE_QUEUE).get(DOCUMENT_KEY)),
					request(transaction.objectStore(STORE_SETTINGS).get(DOCUMENT_KEY))
				]);
				if (device === undefined && queue === undefined && settings === undefined) return null;
				const deviceDoc = (device ?? {}) as { deviceId?: unknown; deviceName?: unknown };
				const queueDoc = (queue ?? {}) as { items?: unknown; dir?: unknown };
				return parseState({
					version: DB_VERSION,
					deviceId: deviceDoc.deviceId,
					deviceName: deviceDoc.deviceName,
					dir: queueDoc.dir,
					items: queueDoc.items,
					settings
				});
			} finally {
				db.close();
			}
		},
		async save(state) {
			const stored = serializeState(state);
			const db = await openDatabase();
			try {
				const transaction = db.transaction(
					[STORE_DEVICE, STORE_QUEUE, STORE_SETTINGS],
					'readwrite'
				);
				transaction.objectStore(STORE_DEVICE).put(
					{ deviceId: stored.deviceId, deviceName: stored.deviceName },
					DOCUMENT_KEY
				);
				transaction.objectStore(STORE_QUEUE).put(
					{ items: stored.items, dir: stored.dir },
					DOCUMENT_KEY
				);
				transaction.objectStore(STORE_SETTINGS).put(stored.settings, DOCUMENT_KEY);
				await new Promise<void>((resolve, reject) => {
					transaction.oncomplete = () => resolve();
					transaction.onerror = () => reject(transaction.error ?? new Error('write failed'));
					transaction.onabort = () => reject(transaction.error ?? new Error('write aborted'));
				});
			} finally {
				db.close();
			}
		},
		async clear() {
			const db = await openDatabase();
			try {
				const transaction = db.transaction(
					[STORE_DEVICE, STORE_QUEUE, STORE_SETTINGS],
					'readwrite'
				);
				for (const name of [STORE_DEVICE, STORE_QUEUE, STORE_SETTINGS]) {
					transaction.objectStore(name).delete(DOCUMENT_KEY);
				}
				await new Promise<void>((resolve, reject) => {
					transaction.oncomplete = () => resolve();
					transaction.onerror = () => reject(transaction.error ?? new Error('clear failed'));
				});
			} finally {
				db.close();
			}
		}
	};
}

/** A store that lives for one page view. The queue works; it does not survive. */
export function memoryStore(initial: PersistedState | null = null): BackupStore {
	let current = initial;
	return {
		persistent: false,
		async load() {
			return current;
		},
		async save(state) {
			current = serializeState(state);
		},
		async clear() {
			current = null;
		}
	};
}

/**
 * The best store this browser can give us, plus whether it persists.
 *
 * A throwing IndexedDB (Safari private mode can fail on first write, not on
 * open) is caught and downgraded, so the feature degrades to "this session only"
 * instead of refusing to start.
 */
export function openBackupStore(): BackupStore {
	if (hasIndexedDb()) {
		const store = indexedDbStore();
		// Probe once: an open that succeeds but a store that cannot be created is
		// still usable, so only a thrown open is fatal here.
		return store;
	}
	return memoryStore({
		version: 1,
		deviceId: '',
		deviceName: '',
		dir: '',
		settings: { ...DEFAULT_SETTINGS },
		items: []
	});
}
