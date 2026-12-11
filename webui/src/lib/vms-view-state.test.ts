import { describe, expect, it } from 'vitest';
import type { VmStatus } from './types';
import {
	closeConsoleState,
	createVmsViewState,
	openConsoleFor,
	toggleExpanded,
	toggleSortDir
} from './vms-view-state';

// The VMs per-instance state factory (DESKTOP.md R2 C4). Pure, so Node can
// prove two instances never share an open console or an open configuration
// panel; a browser still owns the xterm/noVNC connections themselves.

function vm(id = 'vm-1'): VmStatus {
	return { id, name: id, running: false } as VmStatus;
}

describe('vms view state factory', () => {
	it('starts where the page started: no filter, no panel, no console', () => {
		const state = createVmsViewState();
		expect(state.search).toBe('');
		expect(state.sortDir).toBe('asc');
		expect(state.expanded).toEqual({});
		expect(state.wizardStep).toBe(0);
		expect(state.editTab).toBe('general');
		expect(state.consoleVm).toBeNull();
		expect(state.consoleMode).toBe('vnc');
		expect(state.importOpen).toBe(false);
		expect(state.snapshotVm).toBeNull();
		expect(state.cloneVm).toBeNull();
		expect(state.pendingCdromRows).toEqual({});
	});

	it('returns a new object, with fresh maps, per instance', () => {
		const left = createVmsViewState();
		const right = createVmsViewState();
		expect(left).not.toBe(right);
		left.expanded['vm-1'] = true;
		left.pendingCdromRows['vm-1'] = 2;
		expect(right.expanded).toEqual({});
		expect(right.pendingCdromRows).toEqual({});
	});

	it('copies a seed instead of aliasing its maps', () => {
		const expanded = { 'vm-1': true };
		const pending = { 'vm-1': 1 };
		const state = createVmsViewState({ expanded, pendingCdromRows: pending });
		expect(state.expanded).toEqual({ 'vm-1': true });
		expect(state.expanded).not.toBe(expanded);
		expect(state.pendingCdromRows).not.toBe(pending);
	});

	it('two instances keep separate searches, panels and consoles', () => {
		const left = createVmsViewState();
		const right = createVmsViewState();
		left.search = 'db';
		toggleExpanded(left, 'vm-1');
		openConsoleFor(left, vm(), 'serial');
		expect(right.search).toBe('');
		expect(right.expanded).toEqual({});
		expect(right.consoleVm).toBeNull();
	});
});

describe('vms view state helpers', () => {
	it('the panel toggle flips only the named VM', () => {
		const state = createVmsViewState();
		toggleExpanded(state, 'vm-1');
		expect(state.expanded).toEqual({ 'vm-1': true });
		toggleExpanded(state, 'vm-2');
		expect(state.expanded).toEqual({ 'vm-1': true, 'vm-2': true });
		toggleExpanded(state, 'vm-1');
		expect(state.expanded).toEqual({ 'vm-1': false, 'vm-2': true });
	});

	it('the name sort flips between the two directions', () => {
		const state = createVmsViewState();
		toggleSortDir(state);
		expect(state.sortDir).toBe('desc');
		toggleSortDir(state);
		expect(state.sortDir).toBe('asc');
	});

	it('opening a console records the target and the mode; closing clears it', () => {
		const state = createVmsViewState();
		openConsoleFor(state, vm('vm-2'), 'serial');
		expect(state.consoleVm?.id).toBe('vm-2');
		expect(state.consoleMode).toBe('serial');
		openConsoleFor(state, vm('vm-3'), 'vnc');
		expect(state.consoleVm?.id).toBe('vm-3');
		expect(state.consoleMode).toBe('vnc');
		closeConsoleState(state);
		expect(state.consoleVm).toBeNull();
		// Closing leaves the mode at the last choice, so "reopen serial" works.
		expect(state.consoleMode).toBe('vnc');
	});
});
