/**
 * The caching policy is the security- and staleness-critical half of the
 * service worker, and it is written as a pure function precisely so it can be
 * tested here: no browser, no Cache API, no worker.
 *
 * Two of these tests are load-bearing beyond "the code does what it says":
 *  - `/api/**` may never be cached (a worker cache is origin-wide and outlives
 *    logout), and
 *  - no navigation document may ever be stored (a cached document is how an
 *    upgraded appliance keeps serving yesterday's build).
 */

import { describe, expect, it } from 'vitest';
import {
	API_PREFIX,
	CACHE_PREFIX,
	IMMUTABLE_PREFIX,
	OFFLINE_URL,
	cacheNameFor,
	cacheStrategy,
	isApiPath,
	isIntercepted,
	isNeverCacheable,
	precacheSet,
	shouldCache,
	toAbsolutePath,
	type CacheRequest
} from './cache-policy';

// No explicit port: WHATWG URL parsing normalises `https://host:443` to
// `https://host`, which would make every request in this file look cross-origin.
const ORIGIN = 'https://atnas.local';

/** A same-origin request for `path`, with the fields the policy reads. */
function request(path: string, extra: Partial<CacheRequest> = {}): CacheRequest {
	return { url: `${ORIGIN}${path}`, origin: ORIGIN, ...extra };
}

describe('cacheStrategy: authenticated appliance data', () => {
	it('never caches anything under /api', () => {
		for (const path of [
			'/api',
			'/api/',
			'/api/fs.list',
			'/api/auth/check',
			'/api/files/content?path=/data/secret.txt',
			'/api/downloads/1'
		]) {
			const strategy = cacheStrategy(request(path));
			expect(strategy, path).toBe('network-only');
			expect(shouldCache(request(path)), path).toBe(false);
		}
	});

	it('never *intercepts* /api, so the engine answers the page directly', () => {
		expect(isIntercepted(request('/api/fs.list'))).toBe(false);
	});

	it('does not cache non-GET writes anywhere, including immutable assets', () => {
		expect(cacheStrategy(request(`${IMMUTABLE_PREFIX}entry/start.js`, { method: 'POST' }))).toBe(
			'network-only'
		);
		expect(cacheStrategy(request('/api/fs.list', { method: 'PUT' }))).toBe('network-only');
	});

	it('respects a query string without letting it escape the API rule', () => {
		expect(cacheStrategy(request('/api/system.info?pretty=1'))).toBe('network-only');
	});

	it('does not treat /apis or /apiary as the API', () => {
		// Only `/api` and `/api/...` belong to the engine.
		expect(isApiPath('/apis')).toBe(false);
		expect(isApiPath('/api')).toBe(true);
		expect(isApiPath('/api/')).toBe(true);
		expect(isApiPath('/api/v1/x')).toBe(true);
		expect(API_PREFIX).toBe('/api/');
	});

	it('isNeverCacheable covers /api and the build-version probe', () => {
		expect(isNeverCacheable('/api/fs.list')).toBe(true);
		expect(isNeverCacheable('/_app/version.json')).toBe(true);
		expect(isNeverCacheable('/_app/immutable/entry/start.js')).toBe(false);
		expect(cacheStrategy(request('/_app/version.json'))).toBe('network-only');
	});
});

describe('cacheStrategy: build output', () => {
	it('is cache-first for content-hashed assets', () => {
		const path = `${IMMUTABLE_PREFIX}chunks/abc123.js`;
		expect(cacheStrategy(request(path))).toBe('cache-first');
		expect(shouldCache(request(path))).toBe(true);
		expect(isIntercepted(request(path))).toBe(true);
	});

	it('is cache-first for a precached static file, but only by exact path', () => {
		const precached = precacheSet(['manifest.webmanifest', 'icons/icon-192.png']);
		expect(cacheStrategy(request('/manifest.webmanifest'), precached)).toBe('cache-first');
		expect(cacheStrategy(request('/icons/icon-192.png'), precached)).toBe('cache-first');
		// Without the precache list it is just an unknown same-origin file.
		expect(cacheStrategy(request('/manifest.webmanifest'))).toBe('network-only');
	});

	it('trusts the manifest prefix but does not guess from the file extension', () => {
		// /_app/immutable is content-addressed by the bundler, so a prefix match
		// is safe. Everywhere else an image extension must not imply cacheability:
		// the same origin serves appliance data at /files/**.
		expect(cacheStrategy(request('/_app/immutable/assets/logo.abc.svg'))).toBe('cache-first');
		expect(cacheStrategy(request('/files/photo.png'))).toBe('network-only');
		expect(cacheStrategy(request('/share/abc/preview.jpg'))).toBe('network-only');
	});
});

describe('cacheStrategy: navigations', () => {
	it('is network-first, so an upgraded appliance is picked up on the next load', () => {
		for (const path of ['/', '/files', '/settings', '/share/token']) {
			expect(cacheStrategy(request(path, { mode: 'navigate' })), path).toBe('network-first');
			expect(isIntercepted(request(path, { mode: 'navigate' })), path).toBe(true);
		}
	});

	it('never stores a navigation document', () => {
		// shouldCache() is "may this response be written into the shell cache?".
		// A cached document is exactly how a stale build survives an upgrade, and
		// offline the shell has nothing to show without the engine, so the offline
		// page answers instead.
		for (const path of ['/', '/files', '/settings', '/_app/immutable/entry/app.js']) {
			expect(shouldCache(request(path, { mode: 'navigate' })), path).toBe(false);
		}
	});
});

describe('cacheStrategy: everything else is not ours', () => {
	it('does not intercept cross-origin requests', () => {
		const crossOrigin: CacheRequest = {
			url: 'https://cdn.example.com/lib.js',
			origin: ORIGIN,
			mode: 'no-cors'
		};
		expect(cacheStrategy(crossOrigin)).toBe('bypass');
		expect(isIntercepted(crossOrigin)).toBe(false);
		expect(shouldCache(crossOrigin)).toBe(false);
	});

	it('leaves the engine health probe alone', () => {
		expect(cacheStrategy(request('/health'))).toBe('bypass');
		expect(isIntercepted(request('/health'))).toBe(false);
	});

	it('leaves unknown same-origin subresources to the network', () => {
		expect(cacheStrategy(request('/sitemap.xml'))).toBe('network-only');
		expect(isIntercepted(request('/sitemap.xml'))).toBe(false);
	});

	it('bypasses an unparseable URL instead of guessing', () => {
		expect(cacheStrategy({ url: 'http://[::1', origin: ORIGIN })).toBe('bypass');
	});

	it('defaults the method to GET', () => {
		expect(cacheStrategy({ url: `${ORIGIN}/_app/immutable/a.js`, origin: ORIGIN })).toBe(
			'cache-first'
		);
	});
});

describe('precache paths', () => {
	it('normalises build-output paths to URL pathnames', () => {
		// Kit's $app/manifest reports paths without a leading slash; the policy
		// compares against URL.pathname, which always has one. A mismatch here is
		// silent — the static files would just quietly never be cache-first.
		expect(toAbsolutePath('icons/icon-192.png')).toBe('/icons/icon-192.png');
		expect(toAbsolutePath('/icons/icon-192.png')).toBe('/icons/icon-192.png');
		const set = precacheSet(['icons/icon-192.png', '/offline.html']);
		expect(set.has('/icons/icon-192.png')).toBe(true);
		expect(set.has('/offline.html')).toBe(true);
	});

	it('names the offline page through the same constant the worker uses', () => {
		expect(OFFLINE_URL.startsWith('/')).toBe(true);
		expect(OFFLINE_URL.endsWith('.html')).toBe(true);
	});
});

describe('cacheNameFor', () => {
	const build = ['_app/immutable/entry/start.aaa.js', '_app/immutable/nodes/0.bbb.js'];

	it('is derived from the build and prefixed so activate can find it', () => {
		const name = cacheNameFor(build);
		expect(name.startsWith(`${CACHE_PREFIX}-`)).toBe(true);
		expect(CACHE_PREFIX).toBe('atnas-shell');
		expect(name.length).toBeGreaterThan(CACHE_PREFIX.length + 1);
	});

	it('is deterministic and independent of the list order', () => {
		expect(cacheNameFor(build)).toBe(cacheNameFor([...build].reverse()));
		expect(cacheNameFor(build)).toBe(cacheNameFor(build));
	});

	it('changes when any asset name changes', () => {
		const upgraded = ['_app/immutable/entry/start.zzz.js', '_app/immutable/nodes/0.bbb.js'];
		expect(cacheNameFor(upgraded)).not.toBe(cacheNameFor(build));
	});

	it('does not depend on the leading-slash spelling of a path', () => {
		expect(cacheNameFor(['icons/a.png'])).toBe(cacheNameFor(['/icons/a.png']));
	});
});
