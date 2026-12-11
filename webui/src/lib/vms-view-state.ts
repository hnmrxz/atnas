/**
 * The VMs view's per-INSTANCE state (DESKTOP.md R2 C4).
 *
 * The VMs page was a singleton: one mount, one search box, one open detail
 * panel, one console. It is now a VIEW a desktop window can host, so the fields
 * that describe *where the operator is* — the filter, the sort, which VM's
 * configuration panel is open and on which tab, which console is connected, and
 * the small inline confirmation forms — are built per mount by
 * `createVmsViewState()`. Two instances must not share an open console or an
 * open snapshot form.
 *
 * What deliberately stays in the component:
 *
 *   - `vms`, `capabilities`, `filesystems`, `blockSubvolumes`, the disk-consumer
 *     map and the image/USB lists: those are engine DATA. This module must not
 *     become a second description of the `vm.*` payloads.
 *   - the create wizard's draft fields (`newName`, `newCpus`, …) and the import
 *     dialog's fields. They belong to ONE flow in ONE flow's component, and they
 *     are already per instance because the component is; moving them here would
 *     grow the module without changing any multi-window outcome.
 *
 * Data only: no Svelte imports, no module-level mutable state, so it can be
 * wrapped in `$state(...)` by the component and tested in Node.
 */
import type { VmStatus } from './types';

/** A console can be a graphical display or the serial port; one at a time. */
export type VmConsoleMode = 'vnc' | 'serial';

/** Edit-panel tab ids, exactly the keys the page already used. */
export type VmEditTab = 'general' | 'system' | 'storage' | 'network' | 'passthrough';

export interface VmsViewState {
	/** Filter text for the list. */
	search: string;
	/** Name sort direction. */
	sortDir: 'asc' | 'desc';
	/** Which VM's configuration/detail panel is open. */
	expanded: Record<string, boolean>;
	/** Create/import wizard step: 0 is hidden, -1 is prerequisites, 1..6 the steps. */
	wizardStep: -1 | 0 | 1 | 2 | 3 | 4 | 5 | 6;
	/** Active tab of the detail panel. */
	editTab: VmEditTab;
	/** The VM whose console is connected, if any. */
	consoleVm: VmStatus | null;
	/** Which console is shown while `consoleVm` is set. */
	consoleMode: VmConsoleMode;
	/** Is the disk-image import dialog open? */
	importOpen: boolean;
	/** The VM an extra disk is being created for (`null` = no form). */
	createDiskVm: string | null;
	/** `${vmId}:${index}` of the disk row being resized (`null` = none). */
	resizingDisk: string | null;
	/** The VM whose snapshot form is open. */
	snapshotVm: string | null;
	/** The VM whose clone form is open. */
	cloneVm: string | null;
	/** The VM whose PCI passthrough picker is open. */
	editPtVm: string | null;
	/** The VM whose USB passthrough picker is open. */
	editUsbVm: string | null;
	/** Not-yet-picked CD-ROM rows per VM (an empty row is never persisted). */
	pendingCdromRows: Record<string, number>;
}

export type VmsViewStateInit = Partial<VmsViewState>;

/** Build the state for ONE view instance. Call it once per mount. */
export function createVmsViewState(init: VmsViewStateInit = {}): VmsViewState {
	return {
		search: init.search ?? '',
		sortDir: init.sortDir ?? 'asc',
		expanded: { ...(init.expanded ?? {}) },
		wizardStep: init.wizardStep ?? 0,
		editTab: init.editTab ?? 'general',
		consoleVm: init.consoleVm ?? null,
		consoleMode: init.consoleMode ?? 'vnc',
		importOpen: init.importOpen ?? false,
		createDiskVm: init.createDiskVm ?? null,
		resizingDisk: init.resizingDisk ?? null,
		snapshotVm: init.snapshotVm ?? null,
		cloneVm: init.cloneVm ?? null,
		editPtVm: init.editPtVm ?? null,
		editUsbVm: init.editUsbVm ?? null,
		pendingCdromRows: { ...(init.pendingCdromRows ?? {}) }
	};
}

/** The panel toggle the row header uses: one VM at a time stays predictable. */
export function toggleExpanded(state: VmsViewState, vmId: string): void {
	state.expanded[vmId] = !state.expanded[vmId];
}

/** Flip the name sort. Same rule the old page had. */
export function toggleSortDir(state: VmsViewState): void {
	state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
}

/**
 * Open a console for one VM.
 *
 * Exactly one console at a time: opening another closes the first (the old page
 * assigned the same fields). The component's effect connects the WebSocket and
 * `closeConsole()` disposes it, so this only records the target.
 */
export function openConsoleFor(state: VmsViewState, vm: VmStatus, mode: VmConsoleMode): void {
	state.consoleVm = vm;
	state.consoleMode = mode;
}

/** Close the console (the WS/xterm teardown is the component's).
 *
 * `consoleVm` is cleared first so the component's init effect cannot immediately
 * re-open a console for the VM being closed.
 */
export function closeConsoleState(state: VmsViewState): void {
	state.consoleVm = null;
}
