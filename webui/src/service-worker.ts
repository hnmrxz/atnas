/**
 * ATNAS service worker — the offline shell.
 *
 * This file is bundled by SvelteKit into `/service-worker.js` (ES module, scope
 * `/`, so it needs no `Service-Worker-Allowed` header) and is registered from
 * `+layout.svelte` in production builds only. The *policy* it applies lives in
 * `$lib/pwa/cache-policy.ts`, where it is unit-tested without a browser.
 *
 * Three decisions worth reading before changing anything here:
 *
 * 1. **Authenticated data is never cached.** Anything under `/api/**` is handed
 *    straight back to the browser: no `respondWith`, no cache read, no cache
 *    write. A service-worker cache is origin-wide and outlives logout; replaying
 *    an admin's `/api/fs.list` answer to the next person who opens the tab would
 *    be a data leak that no server log records. This is why the fetch handler
 *    below returns early for `network-only` instead of "just cache the GETs".
 *
 * 2. **No HTML document is ever cached.** Not even the SPA shell. A cached
 *    document is precisely how an upgraded appliance ends up serving yesterday's
 *    WebUI, and offline the shell is not useful anyway: every page it renders
 *    needs the engine. So a navigation goes to the network, and when the network
 *    cannot answer, the operator gets `offline.html` — a page that says what is
 *    happening, in their language — instead of the browser's dinosaur.
 *
 * 3. **The cache is versioned by the build and old caches are deleted.** The
 *    cache name carries Kit's build version, so a new build installs into a
 *    fresh cache and `activate` drops every older one. Hashed `_app/immutable/**`
 *    URLs can then be served cache-first forever: their names change when their
 *    bytes change.
 */

import { assets, immutable } from '$app/manifest';
import {
	CACHE_PREFIX,
	OFFLINE_URL,
	cacheNameFor,
	cacheStrategy,
	precacheSet,
	shouldCache,
	type CacheRequest
} from '$lib/pwa/cache-policy';

/** The message the shell posts when the operator clicks "Reload". */
const SKIP_WAITING = 'SKIP_WAITING';

/**
 * Exact paths precached at install: the content-hashed build output plus the
 * static files from `webui/static` (manifest, icons, offline page, licences).
 * An exact-path set, not an extension heuristic: `/files/photo.png` must not
 * become cacheable because it happens to end in `.png`.
 */
const PRECACHE_PATHS = [
	...immutable.map((entry) => entry.path),
	...assets.map((entry) => entry.path)
];

/** Kit reports relative paths; the policy compares `URL.pathname`s. */
const PRECACHED = precacheSet(PRECACHE_PATHS);

/**
 * One cache per build. The name is derived from the precache list itself (every
 * content change renames the hashed assets), so it needs no version API from
 * the framework and cannot go stale while the build stays the same.
 */
const CACHE_NAME = cacheNameFor(PRECACHE_PATHS);

/**
 * The service-worker global scope.
 *
 * The project's tsconfig carries the DOM lib (the app is a browser app). A
 * worker needs the WebWorker lib, and including both is the classic way to get
 * a page of duplicate-identifier errors, so this file names only the surface it
 * actually uses instead of forking a second tsconfig for one file.
 */
interface ExtendableEventLike extends Event {
	waitUntil(promise: Promise<unknown>): void;
}
interface FetchEventLike extends Event {
	readonly request: Request;
	respondWith(response: Promise<Response>): void;
}
interface MessageEventLike extends ExtendableEventLike {
	readonly data: unknown;
}
type WorkerGlobal = {
	addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEventLike) => void): void;
	addEventListener(type: 'fetch', listener: (event: FetchEventLike) => void): void;
	addEventListener(type: 'message', listener: (event: MessageEventLike) => void): void;
	skipWaiting(): Promise<void>;
	clients: {
		claim(): Promise<void>;
	};
	readonly location: { readonly origin: string };
};

const scope = globalThis as unknown as WorkerGlobal;

/** Reduce a `Request` to the policy's input. */
function describe(request: Request): CacheRequest {
	return {
		url: request.url,
		origin: scope.location.origin,
		method: request.method,
		mode: request.mode
	};
}

/**
 * Download the shell into this build's cache.
 *
 * Every entry is fetched individually and a failure is tolerated: one asset
 * that 404s (or a flaky link) must not abort the whole install and leave the
 * appliance with no worker at all. The offline document is then verified by
 * name, because losing it turns "offline" into a browser error page.
 */
async function precache(): Promise<void> {
	const cache = await caches.open(CACHE_NAME);
	const urls = [...PRECACHED];

	await Promise.all(
		urls.map(async (url) => {
			try {
				await cache.add(url);
			} catch (error) {
				console.warn(`[sw] could not precache ${url}`, error);
			}
		})
	);

	// If the offline document did not make it in (it is a static file, so this
	// only happens on a genuinely broken deployment), say so once.
	const offline = await cache.match(OFFLINE_URL);
	if (!offline) {
		console.warn(`[sw] ${OFFLINE_URL} is not in the precache; navigations will fail hard offline`);
	}
}

/** Cache-first: hashed build output and precached static files. */
async function cacheFirst(request: Request): Promise<Response> {
	const cache = await caches.open(CACHE_NAME);
	const cached = await cache.match(request);
	if (cached) return cached;

	const response = await fetch(request);
	// Never store redirects, errors, or a response the browser marked opaque:
	// only a real same-origin body is worth keeping, and the policy decides
	// whether this request is allowed to be stored at all.
	if (shouldCache(describe(request), PRECACHED) && response.ok && response.type === 'basic') {
		await cache.put(request, response.clone());
	}
	return response;
}

/**
 * Network-first for navigations.
 *
 * No document is written to the cache (see the module comment), so the fallback
 * is the offline page — reachable, honest, and localized.
 */
async function networkFirst(request: Request): Promise<Response> {
	try {
		return await fetch(request);
	} catch {
		return offlineResponse();
	}
}

/** The cached offline document, or a minimal built-in fallback. */
async function offlineResponse(): Promise<Response> {
	const cache = await caches.open(CACHE_NAME);
	const cached = await cache.match(OFFLINE_URL);
	if (cached) return cached;
	return new Response('ATNAS is unreachable and the offline page is not available.', {
		status: 503,
		headers: { 'Content-Type': 'text/plain; charset=utf-8' }
	});
}

scope.addEventListener('install', (event) => {
	// The shell is precached here, but this worker does NOT call skipWaiting():
	// a new version waits for the operator's explicit "Reload" (posted below).
	event.waitUntil(precache());
});

scope.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			// Drop every cache from an older build. Hashed asset names make a
			// stale entry harmless *inside* one cache, but a cache from an older
			// build holds names nothing will ever ask for again.
			const names = await caches.keys();
			await Promise.all(
				names
					.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
					.map((name) => caches.delete(name))
			);
			// Take over pages that loaded before this worker did, so the offline
			// page is available on the first navigation after installation.
			await scope.clients.claim();
		})()
	);
});

scope.addEventListener('message', (event) => {
	// The explicit half of the update handshake: +layout.svelte posts this when
	// the operator accepts the "new version ready" banner.
	if (event.data === SKIP_WAITING) void scope.skipWaiting();
});

scope.addEventListener('fetch', (event) => {
	const request = event.request;
	// Only GET/HEAD can reach the cache layer; the policy answers for the rest.
	const strategy = cacheStrategy(describe(request), PRECACHED);

	// `bypass` and `network-only` both leave the request to the browser. For
	// `/api/**` that is the whole point: the worker must not stand between the
	// engine and the page.
	if (strategy === 'bypass' || strategy === 'network-only') return;

	if (strategy === 'cache-first') {
		event.respondWith(cacheFirst(request));
		return;
	}

	event.respondWith(networkFirst(request));
});
