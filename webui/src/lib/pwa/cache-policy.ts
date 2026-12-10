/**
 * Service-worker caching policy — the single place that decides what a fetch
 * request is allowed to do with the Cache API.
 *
 * Why this is a separate, pure module: the worker itself only runs inside a
 * browser, so a policy buried in it can be verified by hand and by nothing
 * else. The two expensive mistakes are both invisible until they are in the
 * field:
 *
 *  1. caching an authenticated `/api/**` response — a service worker cache is
 *     origin-wide and survives logout, so the next person to open the tab (or
 *     the same admin after a reboot) can be served someone else's data from a
 *     cache no server sees; and
 *  2. serving yesterday's build after an appliance upgrade — the operator has
 *     no way to tell a stale shell from a broken one.
 *
 * Keeping the decision a pure function of the request lets
 * `cache-policy.test.ts` assert both cases without a browser, and lets the
 * worker and the tests share one source of truth instead of two hand-
 * synchronised copies.
 *
 * The rules, in order:
 *
 *  - Non-GET/HEAD (`POST`, `PUT`, …) is never cached, and never intercepted.
 *  - A request for another origin is not ours to touch: `bypass`.
 *  - `/api/**` is `network-only` — read from the network, never stored, never
 *    answered from a cache. This is a security decision, not a performance one.
 *    It is also deliberately NOT the same as `bypass`: `network-only` says "we
 *    looked at this and caching it is forbidden", so a future refactor that
 *    starts intercepting it fails the policy test instead of silently caching.
 *  - `/_app/version.json` is Kit's "is there a new build" probe: always network.
 *  - Navigations are `network-first`: an upgraded appliance is picked up on the
 *    next load, and a client with no network gets the offline page instead of
 *    the browser's dinosaur.
 *  - `/_app/immutable/**` is `cache-first`: every name carries a content hash,
 *    so a cached copy can never be stale — the app's own bootstrap asks for a
 *    different URL the moment the bytes change.
 *  - Other precached static files (manifest, icons, offline page) are
 *    `cache-first` for the same reason: they change only with a new build, and
 *    a new build installs into a new, versioned cache.
 *
 * Nothing else is cached. In particular no HTML *document* is ever written to
 * a cache, including the SPA shell (`index.html`): a cached document is exactly
 * the stale-build trap this policy exists to avoid, and offline the shell has
 * nothing useful to show (every page it can render needs the engine), so the
 * offline page is the honest answer. See `src/service-worker.ts`.
 */

/** How the worker handles one request. */
export type CacheStrategy =
	/** Not intercepted at all — cross-origin, or not something we touch. */
	| 'bypass'
	/** Intercepted by nobody either, but for a reason the policy owns: never cached. */
	| 'network-only'
	/** Navigations: network wins; the cached offline page answers when it cannot. */
	| 'network-first'
	/** Content-addressed build output and precached static files. */
	| 'cache-first';

/** The subset of `Request` the policy needs, so it stays testable without DOM. */
export interface CacheRequest {
	/** Absolute URL of the request (what `Request.url` returns). */
	url: string;
	/** The worker's own origin (`self.location.origin`). */
	origin: string;
	/** HTTP method; `GET` when omitted. */
	method?: string;
	/** `Request.mode`; `'navigate'` is what marks a document navigation. */
	mode?: string;
}

/** The offline document the worker serves when a navigation cannot reach the appliance. */
export const OFFLINE_URL = '/offline.html';

/** Everything the worker's caches own starts with this, so `activate` can find them. */
export const CACHE_PREFIX = 'atnas-shell';

/** Engine API root. Never cached — see the module comment. */
export const API_PREFIX = '/api/';

/** Vite's content-hashed build output. */
export const IMMUTABLE_PREFIX = '/_app/immutable/';

/**
 * 32-bit FNV-1a over the precache list.
 *
 * Not a checksum anyone should trust for integrity — it exists so the cache
 * name changes whenever the build output changes. Any content change renames
 * the hashed `_app/immutable/**` files, so the list is a faithful proxy for
 * "this is a different build".
 */
function fingerprint(paths: readonly string[]): string {
	let hash = 0x811c9dc5;
	const input = [...paths].map(toAbsolutePath).sort().join('\n');
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(36);
}

/**
 * Make a build-output path absolute.
 *
 * Kit's `$app/manifest` reports paths relative to the base (`_app/immutable/…`,
 * `icons/icon-192.png`), while `URL.pathname` — what the policy compares
 * against — always starts with `/`. Normalising here is what stops the
 * precached static files from silently missing their own cache-first rule.
 */
export function toAbsolutePath(path: string): string {
	return path.startsWith('/') ? path : `/${path}`;
}

/** The `precached` argument `cacheStrategy()` expects, from build-output paths. */
export function precacheSet(paths: readonly string[]): ReadonlySet<string> {
	return new Set(paths.map(toAbsolutePath));
}

/**
 * The cache name for one build: a prefix plus a fingerprint of everything the
 * build emits. Deterministic for a given asset set, different for any other, so
 * a new appliance release installs into a fresh cache and `activate` can drop
 * every older one.
 */
export function cacheNameFor(paths: readonly string[]): string {
	return `${CACHE_PREFIX}-${fingerprint(paths)}`;
}

/** Kit's build-version probe: must never be answered from a cache. */
const APP_VERSION_URL = '/_app/version.json';

/** The engine's health endpoint: not cacheable and not a page. */
const HEALTH_URL = '/health';

const EMPTY = new Set<string>();

/** True for `/api` and everything below it. */
export function isApiPath(pathname: string): boolean {
	return pathname === '/api' || pathname.startsWith(API_PREFIX);
}

/** True for the engine API and for `/_app/version.json`. */
export function isNeverCacheable(pathname: string): boolean {
	return isApiPath(pathname) || pathname === APP_VERSION_URL;
}

/**
 * The caching decision for one request.
 *
 * @param request the request, reduced to the fields that matter
 * @param precached the exact-path static files the worker precaches at install
 *   (from `$app/manifest`); only their exact paths are `cache-first`, so a
 *   `/files/report.png` with an image extension is *not* swept in by a suffix
 *   heuristic.
 */
export function cacheStrategy(
	request: CacheRequest,
	precached: ReadonlySet<string> = EMPTY
): CacheStrategy {
	const method = (request.method ?? 'GET').toUpperCase();
	if (method !== 'GET' && method !== 'HEAD') return 'network-only';

	let url: URL;
	try {
		url = new URL(request.url, request.origin);
	} catch {
		// An unparseable URL is not ours to interpret.
		return 'bypass';
	}

	// Another origin is another trust domain: the appliance's cache must never
	// answer for it, and a cross-origin response must never be written here.
	if (url.origin !== request.origin) return 'bypass';

	const path = url.pathname;

	// Authenticated appliance data. Never cached, never replayed.
	if (isApiPath(path)) return 'network-only';

	// Kit asks "is this build current?" and must not be lied to.
	if (path === APP_VERSION_URL) return 'network-only';

	// A health probe is engine state, not a page.
	if (path === HEALTH_URL) return 'bypass';

	// A document navigation: the appliance wins whenever it answers.
	if (request.mode === 'navigate') return 'network-first';

	// Content-hashed output first, then the explicit precache list.
	if (path.startsWith(IMMUTABLE_PREFIX)) return 'cache-first';
	if (precached.has(path)) return 'cache-first';

	// Everything else (an SPA route reached as a subresource, a share link's
	// fetches, …): leave it to the network rather than inventing a cache rule.
	return 'network-only';
}

/**
 * Whether the response to this request may be written into the shell cache.
 *
 * Navigations are `network-first` but their documents are deliberately never
 * stored, so this is true only for `cache-first` requests.
 */
export function shouldCache(
	request: CacheRequest,
	precached: ReadonlySet<string> = EMPTY
): boolean {
	return cacheStrategy(request, precached) === 'cache-first';
}

/**
 * Whether the worker should call `respondWith` at all.
 *
 * `bypass` and `network-only` both leave the browser in charge — the difference
 * between them is the reason, and the reason is what the tests pin down.
 */
export function isIntercepted(
	request: CacheRequest,
	precached: ReadonlySet<string> = EMPTY
): boolean {
	const strategy = cacheStrategy(request, precached);
	return strategy === 'cache-first' || strategy === 'network-first';
}
