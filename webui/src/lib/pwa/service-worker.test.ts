/**
 * Structural tests for the service worker itself.
 *
 * The *behaviour* is pinned by `cache-policy.test.ts` (the worker's decision is
 * a pure function there). What is left to prove here is the wiring that only
 * exists in the worker file: it compiles, it routes through the policy, it
 * never reaches for a blanket `cache.addAll`, it never writes a document or an
 * `/api/**` response, and a new version waits instead of taking over.
 *
 * `src/service-worker.ts` is excluded from the app tsconfig because it runs in a
 * WebWorker scope (see tsconfig.json), so "it compiles" is asserted here by
 * transpiling it with TypeScript and parsing the emitted module with acorn —
 * the parser Svelte itself ships with.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'acorn';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SOURCE_PATH = join(process.cwd(), 'src', 'service-worker.ts');
const source = readFileSync(SOURCE_PATH, 'utf8');

/**
 * Comments are prose, not wiring. The worker's own comments say things like
 * "does NOT call skipWaiting()", which a structural assertion must not read as
 * a call. Strip them before any control-flow check.
 */
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Transpile the worker to JS, failing on any parse/syntax diagnostic. */
function compile(text: string): string {
	const result = ts.transpileModule(text, {
		fileName: 'service-worker.ts',
		reportDiagnostics: true,
		compilerOptions: {
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.ESNext,
			verbatimModuleSyntax: false
		}
	});
	const diagnostics = (result.diagnostics ?? []).map((diagnostic) =>
		ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
	);
	expect(diagnostics, 'service-worker.ts does not compile').toEqual([]);
	return result.outputText;
}

const compiled = compile(source);

/** The source of one `addEventListener('x', …)` block, up to the next listener. */
function listener(type: string, next: string | null): string {
	const start = code.indexOf(`addEventListener('${type}'`);
	expect(start, `no ${type} listener`).toBeGreaterThan(-1);
	const end = next ? code.indexOf(`addEventListener('${next}'`) : code.length;
	expect(end, `no ${next} listener after ${type}`).toBeGreaterThan(start);
	return code.slice(start, end);
}

describe('service worker compilation', () => {
	it('transpiles without diagnostics', () => {
		expect(compiled.length).toBeGreaterThan(500);
	});

	it('the emitted module parses as JavaScript', () => {
		expect(() => parse(compiled, { ecmaVersion: 'latest', sourceType: 'module' })).not.toThrow();
	});

	it('is registered from the required path, at the site root', () => {
		// The build emits it next to index.html, so its scope is `/` and no
		// Service-Worker-Allowed header is needed. Keep both halves in sync.
		const registration = readFileSync(join(process.cwd(), 'src', 'lib', 'pwa', 'register.ts'), 'utf8');
		expect(registration).toContain("export const SERVICE_WORKER_URL = '/service-worker.js'");
	});
});

describe('precaching', () => {
	it('never uses a blanket cache.addAll', () => {
		// addAll() is all-or-nothing and is the usual way a stale or
		// session-scoped document ends up in a worker cache.
		expect(source).not.toMatch(/\.addAll\s*\(/);
		expect(compiled).not.toMatch(/\.addAll\s*\(/);
	});

	it('never lists the SPA document as a precache entry', () => {
		// `'/'` or `'/index.html'` in a cache list is exactly the stale-build and
		// cached-HTML trap the policy exists to prevent.
		expect(source).not.toMatch(/['"]\/(?:index\.html)?['"]/);
		expect(compiled).not.toMatch(/['"]\/(?:index\.html)?['"]/);
	});

	it('builds the precache list from the build manifest and normalises it', () => {
		expect(source).toMatch(/from ['"]\$app\/manifest['"]/);
		expect(source).toMatch(/precacheSet\(PRECACHE_PATHS\)/);
		expect(source).toMatch(/cacheNameFor\(/);
	});
});

describe('the policy is the only decision-maker', () => {
	it('imports the tested policy module', () => {
		expect(source).toMatch(/from ['"]\$lib\/pwa\/cache-policy['"]/);
		expect(code).toMatch(/cacheStrategy\(describe\(request\), PRECACHED\)/);
	});

	it('leaves bypass / network-only requests entirely to the browser', () => {
		// This is what keeps `/api/**` out of the worker: no respondWith, no
		// cache read, no cache write, no chance of replaying authenticated data.
		expect(code).toMatch(/strategy === 'bypass' \|\| strategy === 'network-only'/);
	});

	it('writes to the cache in exactly one place, behind shouldCache()', () => {
		const putIndex = code.indexOf('cache.put(');
		const guardIndex = code.indexOf('shouldCache(');
		expect(putIndex).toBeGreaterThan(-1);
		expect(guardIndex).toBeGreaterThan(-1);
		expect(guardIndex).toBeLessThan(putIndex);
		expect(code.match(/cache\.put\(/g) ?? []).toHaveLength(1);
	});

	it('answers navigations from the network, then the offline page', () => {
		const networkFirst = code.slice(code.indexOf('async function networkFirst'));
		expect(networkFirst).toContain('await fetch(request)');
		expect(networkFirst).toContain('offlineResponse()');
		// A navigation is never read back out of a cache: no document is stored.
		expect(networkFirst).not.toContain('cache.match(request)');
	});
});

describe('update strategy', () => {
	it('installs without taking over, so a reload is the operator’s choice', () => {
		const install = listener('install', 'activate');
		expect(install).toContain('precache()');
		expect(install).not.toContain('skipWaiting');
	});

	it('skips waiting only when the shell asks, then claims the clients', () => {
		const message = listener('message', 'fetch');
		expect(message).toContain('SKIP_WAITING');
		expect(message).toContain('skipWaiting()');

		const activate = listener('activate', 'message');
		// Old caches from previous builds are deleted, never left behind.
		expect(activate).toContain('caches.delete');
		expect(activate).toContain('clients.claim()');
	});

	it('names caches after the build so activate can tell them apart', () => {
		expect(source).toContain('CACHE_PREFIX');
		expect(source).not.toMatch(/['"]atnas-shell-[0-9]/);
	});
});
