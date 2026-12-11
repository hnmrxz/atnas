/**
 * Structural guards for the backup centre's window lifecycle (DESKTOP.md R2
 * C4/C8).
 *
 * These are NOT behaviour tests and they do not pretend to be: vitest here is
 * Node with no DOM, so whether a real browser closes a window, whether a
 * pointer event lands or whether a floating panel paints is a browser-gate
 * fact. What this file can prove — the way `desktop-shell.test.ts` and
 * `ui-surfaces.test.ts` prove their wiring — is that the source still:
 *
 *   1. mounts the single view from the thin route adapter;
 *   2. gates every display poller on `active && !document.hidden`;
 *   3. never sends a cancel RPC, and whose destroy handler only clears timers;
 *   4. tracks engine work through the engine registry (`backup.jobs.list`).
 *
 * Point 3 is the rule that matters (R2.1-05): closing or minimising a window is
 * not a cancellation. The engine's `JobRegistry` owns the job and has no cancel
 * RPC at all, so a guard that keeps a cancel call out of this view is a guard
 * against inventing one later.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(process.cwd(), 'src');
const VIEW = join(SRC, 'lib', 'components', 'backups', 'BackupsView.svelte');
const ROUTE = join(SRC, 'routes', 'backups', '+page.svelte');
const ADAPTERS = [
	join(SRC, 'routes', 'files', '+page.svelte'),
	join(SRC, 'routes', 'apps', '+page.svelte'),
	join(SRC, 'routes', 'backups', '+page.svelte')
];

function source(path: string): string {
	return readFileSync(path, 'utf8');
}

/** Strip comments so prose that names an API cannot satisfy a `toContain`. */
function code(path: string): string {
	return source(path)
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/^\s*\/\/.*$/gm, '');
}

describe('the route adapter is thin (C4)', () => {
	it('mounts the shared view and owns the only URL read', () => {
		const src = code(ROUTE);
		expect(src).toContain("from '$lib/components/backups/BackupsView.svelte'");
		expect(src).toContain('<BackupsView');
		expect(src).toContain("page.url.searchParams.get('create')");
		// No RPC, no listing, no timers: those all live in the view, so the route
		// and a desktop window cannot drift apart.
		expect(src).not.toContain('client.call');
		expect(src).not.toContain('setInterval');
		expect(src).not.toContain('setTimeout');
		// The same shape as the other R2 adapters.
		for (const adapter of ADAPTERS) {
			expect(code(adapter), adapter).not.toContain('client.call');
		}
	});

	it('the view does not read window.location.search (C4)', () => {
		const src = code(VIEW);
		expect(src).not.toContain('window.location.search');
		expect(src).not.toContain('page.url.searchParams');
		expect(src).toContain('APP_HOST_CONTEXT');
		expect(src).toContain('routeHost');
	});
});

describe('the engine owns the job; the window cannot cancel it (R2.1-05)', () => {
	it('no cancel RPC is referenced anywhere in the view', () => {
		const src = code(VIEW);
		expect(src).not.toMatch(/backup\.(?:jobs\.)?cancel/i);
		expect(src).not.toMatch(/backup\.(?:jobs\.)?stop/i);
		// The only job RPCs this surface may use are the documented read/start
		// ones. A `backup.jobs.get` poll per profile was replaced by one
		// `backup.jobs.list` poll over the whole registry.
		expect(src).toContain("'backup.jobs.list'");
		expect(src).not.toContain("'backup.jobs.get'");
	});

	it('onDestroy clears timers and subscriptions, never calls the client', () => {
		const src = code(VIEW);
		const start = src.indexOf('onDestroy(');
		expect(start).toBeGreaterThan(-1);
		const end = src.indexOf('\t});', start);
		expect(end).toBeGreaterThan(start);
		const destroy = src.slice(start, end);
		expect(destroy).toContain('clearJobPoll()');
		expect(destroy).toContain('clearStatePoll()');
		expect(destroy).toContain("removeEventListener('visibilitychange'");
		expect(destroy).not.toContain('client.call');
	});
});

describe('display polling obeys the C8 gate', () => {
	it('every scheduled poller is gated on active && !document.hidden', () => {
		const src = code(VIEW);
		expect(src).toContain('backupPollingAllowed(active, documentHidden)');
		expect(src).toContain('shouldPollJobs(active, documentHidden, true)');
		expect(src).toContain("document.addEventListener('visibilitychange'");
		// The gate is the shared truth table, not a local reimplementation.
		expect(src).toContain("from '$lib/backups-view-state'");
	});

	it('one job poller reads the whole registry instead of one per profile', () => {
		const src = code(VIEW);
		expect(src).toMatch(/async function pollEngineJobs\(\)/);
		expect(src).toContain('client.call<BackupJob[]>');
		// No per-profile interval map survives the move.
		expect(src).not.toContain('jobPollers');
		expect(src).not.toContain('setInterval(');
	});

	it('the restore panel minimise/hide controls only change UI state', () => {
		const src = code(VIEW);
		expect(src).toContain('restorePanelMinimised = true');
		expect(src).toContain('restorePanelHidden = true');
		// Hiding is not dismissing the job either: the panel's state is display
		// state, and the job remains in the registry.
		expect(src).toContain('dismissRestorePanel');
	});
});
