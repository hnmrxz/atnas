import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The registry imports every registered route, and the windowed routes read
// `$app/state` / `$app/navigation` — modules that only exist under SvelteKit.
// Stub them: this file asserts on SOURCE and on the registry's pure functions,
// it never renders a route.
vi.mock('$app/state', () => ({
	page: { url: new URL('http://localhost/filesystems'), params: {}, route: { id: null } }
}));
vi.mock('$app/navigation', () => ({
	goto: () => Promise.resolve(),
	invalidateAll: () => Promise.resolve(),
	beforeNavigate: () => () => {}
}));

import {
	appInstances,
	desktopPageEntry,
	desktopPageTitle,
	canOpenDesktopPage,
	isDesktopPageId
} from './appRegistry';

// `/filesystems` is now an ADAPTER (DESKTOP.md R2.1-04, contract C4): one shared
// implementation in `lib/components/storage/StorageView.svelte`, mounted by the
// route and by a desktop window.
//
// This test is the structural half of that claim:
//
//   1. the adapter reads the URL and passes `initial` — it contains no RPC, no
//      client and no business logic, so it cannot drift from the view;
//   2. the app is REGISTERED as a windowable app with `instances: 'single'`;
//   3. the engine-side guards for every destructive operation still exist. The
//      task book forbids relying on a frontend dialog, so the last block is not
//      decoration: it reads the engine and fails if a guard is removed.

const ROOT = join(process.cwd(), 'src');
const ADAPTER = join(ROOT, 'routes', 'filesystems', '+page.svelte');
const VIEW = join(ROOT, 'lib', 'components', 'storage', 'StorageView.svelte');
const adapterSource = readFileSync(ADAPTER, 'utf8');
const viewSource = readFileSync(VIEW, 'utf8');

/** Remove comments so prose about RPCs cannot satisfy or fail a check. */
function code(source: string): string {
	return source
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/^\s*\/\/.*$/gm, '');
}

const ADAPTER_CODE = code(adapterSource);

describe('the /filesystems route adapter is thin (C4)', () => {
	it('mounts the shared view and passes the URL-derived inputs', () => {
		expect(ADAPTER_CODE).toContain('StorageView');
		expect(ADAPTER_CODE).toContain('initialTab');
		expect(ADAPTER_CODE).toContain('createOnRequest');
		expect(ADAPTER_CODE).toContain('storageTabFromUrl');
	});

	it('carries no RPC, no client and no fetch', () => {
		expect(ADAPTER_CODE).not.toContain('getClient');
		expect(ADAPTER_CODE).not.toContain('client.call');
		expect(ADAPTER_CODE).not.toContain('fs.list');
		expect(ADAPTER_CODE).not.toContain('fs.destroy');
		expect(ADAPTER_CODE).not.toContain('fetch(');
		// It may not grow its own copy of the view either.
		expect(ADAPTER_CODE).not.toContain('confirmDangerous');
		expect(ADAPTER_CODE).not.toContain('onMount');
	});

	it('stays an adapter: tiny, and it does not re-implement the tab switch', () => {
		expect(adapterSource.split('\n').length).toBeLessThan(40);
		expect(ADAPTER_CODE).not.toContain('history.replaceState');
	});

	it('the view is where the RPCs live, so the route cannot bypass the gates', () => {
		expect(viewSource).toContain("client.call('fs.destroy'");
		expect(viewSource).toContain('canMutatePage');
		// The single-instance contract: two windows would fight over one inventory.
		expect(viewSource).not.toContain('openWindow(');
	});
});

describe('registration as a windowable app', () => {
	it('is a registered desktop page with the single-instance policy', () => {
		expect(isDesktopPageId('filesystems')).toBe(true);
		expect(desktopPageEntry('filesystems').pageId).toBe('filesystems');
		expect(desktopPageEntry('filesystems').titleKey).toBe('nav.filesystems');
		expect(appInstances('filesystems')).toBe('single');
		expect(desktopPageTitle('filesystems').length).toBeGreaterThan(0);
	});

	it('is openable by the roles the shell allows and denied otherwise', () => {
		expect(canOpenDesktopPage('admin', 'filesystems')).toBe(true);
		expect(canOpenDesktopPage('readonly', 'filesystems')).toBe(true);
		// Fail closed: an unknown or empty role cannot mount a window.
		expect(canOpenDesktopPage(null, 'filesystems')).toBe(false);
		expect(canOpenDesktopPage(undefined, 'filesystems')).toBe(false);
		expect(canOpenDesktopPage('', 'filesystems')).toBe(false);
		expect(canOpenDesktopPage('user', 'filesystems')).toBe(false);
	});

	it('the component the registry hosts is the adapter that mounts the view', () => {
		const entry = desktopPageEntry('filesystems');
		// The registry stores a component, so the assertion that matters is that the
		// page id is the authorization key and the module it imports is the adapter.
		expect(entry.instances).toBe('single');
		expect(ADAPTER_CODE).toContain("import StorageView from '$lib/components/storage/StorageView.svelte'");
	});
});

// ─── Engine-side guards: the part a frontend dialog must not replace ────────
//
// The task book says destructive operations must not rely on a frontend popup.
// These assertions read the Rust engine and fail if the guard that actually
// enforces each action disappears. (`existsSync` guards the case where the WebUI
// is checked out without the engine; that is reported, not silently passed.)

const ENGINE = join(process.cwd(), '..', 'engine');
const hasEngine = existsSync(join(ENGINE, 'atnas-storage', 'src', 'filesystem.rs'));

function engineSource(relative: string): string {
	return readFileSync(join(ENGINE, relative), 'utf8');
}

describe.skipIf(!hasEngine)('engine-side guards exist for every destructive action', () => {
	it('fs.destroy requires confirm_name === name, and refuses in-use pools', () => {
		const filesystem = engineSource('atnas-storage/src/filesystem.rs');
		expect(filesystem).toContain('pub confirm_name: String');
		expect(filesystem).toMatch(/if req\.confirm_name != req\.name/);
		expect(filesystem).toContain('confirmation name does not match filesystem name');

		const router = engineSource('atnas-engine/src/router/fs.rs');
		expect(router).toContain('check_filesystem_in_use');
		// The check itself lives in the dispatcher module.
		expect(engineSource('atnas-engine/src/router/mod.rs')).toContain(
			'pub(super) async fn check_filesystem_in_use'
		);
		// Default-deny: the central gate lets a method through only when it is in
		// one of the allowlists, so "not operator-allowed" means Admin.
		const dispatcher = engineSource('atnas-engine/src/router/mod.rs');
		const operatorAllowlist = dispatcher.match(/fn is_operator_allowed[\s\S]*?\n\}/)?.[0] ?? '';
		expect(operatorAllowlist.length).toBeGreaterThan(0);
		expect(operatorAllowlist).not.toContain('fs.destroy');
		expect(operatorAllowlist).not.toContain('device.wipe');
	});

	it('fs.forget requires confirm_name AND the persisted uuid', () => {
		const filesystem = engineSource('atnas-storage/src/filesystem.rs');
		expect(filesystem).toContain('pub expected_uuid: String');
		expect(filesystem).toContain('expected UUID does not match the persisted UUID');
	});

	it('fs.create over a whole disk requires an inspected snapshot (the real format guard)', () => {
		const filesystem = engineSource('atnas-storage/src/filesystem.rs');
		expect(filesystem).toContain('pub prepare_disks: Vec<DiskPreparation>');
		// checked_preparation() re-reads the live inventory and refuses if the disk
		// changed since `device.prepare.inspect`.
		expect(filesystem).toMatch(/fn checked_preparation/);
		expect(filesystem).toContain('changed since confirmation; refresh and try again');

		const router = engineSource('atnas-engine/src/router/fs.rs');
		// RootEquivalent, on top of the Admin gate.
		const rootGuard = router.match(/fn requires_root_equivalent[\s\S]*?\n\}/)?.[0] ?? '';
		expect(rootGuard).toContain('"fs.create"');
		expect(rootGuard).toContain('"device.wipe"');
		expect(rootGuard).toContain('"device.prepare.inspect"');
	});

	it('device.wipe documents the same snapshot requirement', () => {
		const filesystem = engineSource('atnas-storage/src/filesystem.rs');
		expect(filesystem).toMatch(/pub struct DeviceWipeRequest[\s\S]{0,300}expected: Option<DiskPreparation>/);
		expect(filesystem).toContain('Required for whole disks; obtained from `device.prepare.inspect`');
	});

	// FINDING, asserted so it cannot be forgotten: removal and evacuation have NO
	// typed confirmation server-side. The engine's boundary for them is
	// authorization + a state preflight, which is exactly what the report says.
	it('device removal and evacuation have no confirm token — authorization + preflight only', () => {
		const filesystem = engineSource('atnas-storage/src/filesystem.rs');
		const request = filesystem.match(/pub struct DeviceActionRequest \{[\s\S]*?\n\}/)?.[0] ?? '';
		expect(request).toContain('pub filesystem: String');
		expect(request).toContain('pub device: String');
		expect(request).toContain('pub force: bool');
		expect(request).not.toContain('confirm');

		const router = engineSource('atnas-engine/src/router/fs.rs');
		expect(router).toContain('device_remove_preflight');
		// The preflight itself: mounted + is a member.
		expect(filesystem).toContain('fn device_remove_preflight');
		expect(filesystem).toContain('is not a member of filesystem');
		// Evacuation: mounted + single-flight, no confirmation.
		expect(filesystem).toContain('fn device_evacuate');
		expect(filesystem).toContain('evacuation of {} is already in progress');
	});
});
