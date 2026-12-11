import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The registry imports the route components, and the route adapters import
// SvelteKit's virtual modules, which only exist inside a SvelteKit build.
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', () => ({
	page: { url: new URL('http://atnas.test/vms'), params: {}, data: {} }
}));

import { appInstances, canOpenDesktopPage, desktopPageEntry } from './appRegistry';

// Structural gate for the VMs migration (DESKTOP.md R2 C4/C8). VMs had no SSR
// test before, and this file is deliberately NOT a behaviour test: it pins the
// decisions a reviewer cannot see from a screenshot — the adapter carries no
// logic, the view owns the host and the consoles, xterm is loaded on demand (a
// static import breaks the Node suite the moment the registry pulls this view
// in), and the console/WebSocket tear down on destroy.

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, 'src', ...path.split('/')), 'utf8');

const ADAPTER = read('routes/vms/+page.svelte');
const VIEW = read('lib/components/vms/VmsView.svelte');

describe('vms route adapter is thin (not behaviour proof)', () => {
	it('mounts the one view and carries no RPC, fetch or state of its own', () => {
		expect(ADAPTER).toContain("import VmsView from '$lib/components/vms/VmsView.svelte'");
		expect(ADAPTER).toContain('<VmsView {host}');
		expect(ADAPTER).not.toContain('getClient(');
		expect(ADAPTER).not.toContain('fetch(');
		expect(ADAPTER).not.toContain('$state');
		expect(ADAPTER).not.toContain('onMount');
		expect(ADAPTER).not.toContain("'vm.");
	});
});

describe('vms view wiring (not behaviour proof)', () => {
	it('loads xterm on demand, so importing the registry stays Node-safe', () => {
		// Types are erased; the BINDINGS must be dynamic.
		expect(VIEW).toContain("import type { Terminal } from '@xterm/xterm'");
		expect(VIEW).toContain("import type { FitAddon } from '@xterm/addon-fit'");
		expect(VIEW).not.toContain("import { Terminal } from '@xterm/xterm'");
		expect(VIEW).not.toContain("import { FitAddon } from '@xterm/addon-fit'");
		expect(VIEW).toContain("import('@xterm/xterm')");
		expect(VIEW).toContain("import('@xterm/addon-fit')");
		// noVNC was already lazy; the console opener must stay that way.
		expect(VIEW).toContain("import('@novnc/novnc')");
	});

	it('resolves its host through the frozen C4 channel', () => {
		expect(VIEW).toContain('pickAppHost(');
		expect(VIEW).toContain('APP_HOST_CONTEXT');
		expect(VIEW).toContain('routeHost({ initial: {} })');
		// Mounted state comes from the factory, never from module-scope fields.
		expect(VIEW).toContain('createVmsViewState()');
		expect(VIEW).not.toMatch(/^let (search|sortDir|expanded|wizardStep|editTab|consoleVm)\b/m);
	});

	it('tears down the console WebSocket, xterm and noVNC on destroy (C8)', () => {
		expect(VIEW).toContain('onDestroy(');
		expect(VIEW).toContain('closeConsole()');
		expect(VIEW).toContain('importWs?.close()');
		expect(VIEW).toContain('consoleWs');
		expect(VIEW).toContain('vncRfb');
		expect(VIEW).toContain('consoleTerm');
	});

	it('is a single-instance KVM-gated window', () => {
		expect(appInstances('vms')).toBe('single');
		expect(desktopPageEntry('vms').titleKey).toBe('nav.vms');
		expect(canOpenDesktopPage('admin', 'vms', { kvmAvailable: true })).toBe(true);
		expect(canOpenDesktopPage('admin', 'vms', { kvmAvailable: false })).toBe(false);
	});
});
