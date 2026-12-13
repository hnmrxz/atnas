<script lang="ts">
	import { getContext, onMount, onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { attachableVmDisks, validNewVmDisk, otherDiskConsumers, type VmDiskCandidate } from '$lib/vm-disk-safety';
	import { formatFixed } from '$lib/format';
	import UnavailableVmDisks from '$lib/components/UnavailableVmDisks.svelte';
	import type { VmStatus, VmCapabilities, Subvolume, FsDependents, NetworkState, UsbPassthrough, HardwareSummary, UsbDevice } from '$lib/types';
	import { unlockFs } from '$lib/unlock-fs.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Card, CardContent } from '$lib/components/ui/card';
	import SortTh from '$lib/components/SortTh.svelte';
	import BridgeCreator from '$lib/components/BridgeCreator.svelte';
	import { CircleCheck, Circle, CircleX, Lock } from '@lucide/svelte';
	import type { Terminal } from '@xterm/xterm';
	import type { FitAddon } from '@xterm/addon-fit';
	import { APP_HOST_CONTEXT, routeHost, type AppHostContext } from '$lib/components/desktop/context';
	import { pickAppHost } from '$lib/components/apps/host-mode';
	import {
		closeConsoleState,
		createVmsViewState,
		openConsoleFor,
		toggleExpanded,
		toggleSortDir
	} from '$lib/vms-view-state';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let vms: VmStatus[] = $state([]);
	let capabilities: VmCapabilities | null = $state(null);
	// Map of vm-name → locked-FS-name. Same shape and population
	// pattern as the apps page; lets each VM row show a "🔒 on tank"
	// badge so the user sees why their stopped VM can't start.
	let lockedFsByVm = $state(new Map<string, string>());
	let blockSubvolumes: Subvolume[] = $state([]);
	let diskConsumers: Record<string, string[]> = $state({});
	let diskInventoryReady = $state(false);
	let extraDiskFs = $state('');
	let extraDiskName = $state('');
	let extraDiskSize = $state(10);
	let creatingExtraDisk = $state(false);
	function diskUsage(sv: Subvolume): string[] { return diskConsumers[`${sv.filesystem}/${sv.name}`] ?? []; }
	let freeDisks = $derived(diskInventoryReady ? attachableVmDisks(blockSubvolumes.map(subvolume => ({ subvolume, consumers: diskUsage(subvolume) }))) : []);
	let diskResizeValue = $state('');
	let networkState: NetworkState | null = $state(null);
	let loading = $state(true);
	/** Pending (not-yet-picked) CD-ROM rows per VM in the edit panel.
	 * "Add ISO" adds a local empty row instead of persisting an empty
	 * cdrom path — the engine rejects a blank path ("CD-ROM ISO does not
	 * exist", #514). The row is persisted only once a real ISO is picked. */

	const WIZARD_STEPS = $derived([
		['1', i18n.t('vms.stepGeneral')],
		['2', i18n.t('vms.stepSystem')],
		['3', i18n.t('vms.stepStorage')],
		['4', i18n.t('vms.stepNetwork')],
		['5', i18n.t('vms.stepPassthrough')],
		['6', i18n.t('vms.stepReview')],
	]);
	/** Edit-panel tab ids → catalog keys. Keys only, never translations. */
	const EDIT_TAB_KEY: Record<string, string> = {
		general: 'vms.tabGeneral',
		system: 'vms.tabSystem',
		storage: 'vms.tabStorage',
		network: 'vms.tabNetwork',
		passthrough: 'vms.tabPassthrough',
	};
	let actionInProgress: Record<string, boolean> = $state({});

	// Create form
	let newName = $state('');
	/** True after the operator clicks Next/Create on the wizard with
	 * an empty Name — gates the amber decoration so the form opens
	 * clean and only flags the missing field after a submit attempt. */
	let vmNameTried = $state(false);
	let newCpus = $state(1);
	let newMemory = $state(1024);
	let newDisk = $state('');
	let newDiskCreate = $state(false);
	let newDiskFs = $state('');
	let newDiskSize = $state(10); // GiB
	// ISO list for the install form — starts with one empty row so the
	// common single-ISO case stays one-click. Operators add more rows
	// when they need the Win11 + virtio-win combo (#285).
	let newIsos = $state<string[]>(['']);
	let imageFiles: { name: string; path: string; filesystem: string; size_bytes: number }[] = $state([]);
	let noImagesSubvolume = $state(false);
	let uploading = $state(false);
	let uploadProgress = $state(0);
	let newDescription = $state('');
	let newBootOrder = $state('disk');
	let newAutostart = $state(false);
	let newPassthrough = $state<string[]>([]);
	/** USB devices selected for the new-VM wizard. Stored as `vid:pid`
	 * strings so we can reuse Set/array operations; converted to
	 * `UsbPassthrough` objects right before the create call. */
	let newUsbPassthrough = $state<string[]>([]);
	let usbDevices = $state<UsbDevice[]>([]);

	// Passthrough edit state (for running/stopped VM detail view)

	// Snapshot/clone dialogs
	let snapshotName = $state('');
	let cloneName = $state('');

	// Console state
	let consoleEl: HTMLDivElement | undefined = $state(undefined);
	let consoleTerm: Terminal | null = $state(null);
	let consoleWs: WebSocket | null = $state(null);
	let consoleFit: FitAddon | null = $state(null);
	// VNC state
	let vncEl: HTMLDivElement | undefined = $state(undefined);
	let vncRfb: any = $state(null);

	const client = getClient();

	// VMs — ONE implementation, two hosts (DESKTOP.md C4). The route adapter
	// passes a route host; a desktop frame installs `APP_HOST_CONTEXT`, and the
	// window host wins whichever channel carried it (the registry hosts the
	// adapter). Mounted with neither, this behaves like a clean /vms.
	let { host: hostProp }: { host?: AppHostContext } = $props();
	const contextHost = getContext<AppHostContext | undefined>(APP_HOST_CONTEXT);
	const fallbackHost = routeHost({ initial: {} });
	const host: AppHostContext = $derived(
		pickAppHost({ prop: hostProp, context: contextHost, fallback: fallbackHost })
	);

	/** Per-instance surface state (C4): one window's open console is not another's. */
	const view = $state(createVmsViewState());

	let filesystems: { name: string; mounted: boolean }[] = $state([]);

	/** Reset every wizard field to its declared default. Single source of
	 * truth so a newly-added `new*` state var only needs to land in one
	 * place — adding the field to the declarations above and to this
	 * function keeps `openWizard` and the post-create cleanup in sync
	 * automatically. */
	function resetCreateForm() {
		newName = '';
		vmNameTried = false;
		newCpus = 1;
		newMemory = 1024;
		newDisk = '';
		newDiskCreate = false;
		newDiskFs = '';
		newDiskSize = 10;
		newIsos = [''];
		newDescription = '';
		newBootOrder = 'disk';
		newAutostart = false;
		newPassthrough = [];
		newUsbPassthrough = [];
		newNetMode = 'user';
		newNetBridge = '';
		newNetMac = '';
	}

	async function openWizard() {
		resetCreateForm();
		await Promise.all([loadSubvolumes(), loadFilesystems(), loadImages(), loadUsbDevices()]);
		view.wizardStep = canCreateVm ? 1 : -1; // -1 = prerequisites
	}

	async function loadUsbDevices() {
		try {
			const hw = await client.call<HardwareSummary>('system.hardware.summary');
			usbDevices = hw.usb;
		} catch {
			usbDevices = [];
		}
	}

	// Network state for create wizard
	let newNetMode = $state('user');
	let newNetBridge = $state('');
	let newNetMac = $state('');
	let showInlineBridgeForm = $state(false);

	// Auto-select first bridge when switching into bridge mode with bridges available.
	$effect(() => {
		if (newNetMode === 'bridge' && !newNetBridge && networkState && networkState.config.bridges.length > 0) {
			newNetBridge = networkState.config.bridges[0].name;
		}
	});

	async function loadFilesystems() {
		try {
			filesystems = await client.call<{ name: string; mounted: boolean }[]>('fs.list');
			filesystems = filesystems.filter(f => f.mounted);
		} catch { /* ignore */ }
	}

	async function loadImages() {
		try {
			const result = await client.call<{ subvolume_exists: boolean; images: typeof imageFiles }>('vm.images.list');
			imageFiles = result.images;
			noImagesSubvolume = !result.subvolume_exists;
		} catch { imageFiles = []; noImagesSubvolume = true; }
	}

	async function createImagesSubvolume(filesystem: string) {
		await withToast(
			() => client.call('vm.images.ensure', { filesystem }),
			i18n.t('vms.toastImageStorageCreated')
		);
		await loadImages();
		noImagesSubvolume = false;
	}

	async function uploadImage(event: Event) {
		const input = event.target as HTMLInputElement;
		if (!input.files || input.files.length === 0) return;

		const file = input.files[0];
		uploading = true;
		uploadProgress = 0;

		try {
			const formData = new FormData();
			formData.append('file', file);

			const xhr = new XMLHttpRequest();
			xhr.open('POST', '/api/upload/vm-image');
			// Cookie auth — XHR sends same-origin cookies automatically.

			xhr.upload.onprogress = (e) => {
				if (e.lengthComputable) {
					uploadProgress = Math.round((e.loaded / e.total) * 100);
				}
			};
			xhr.timeout = 3600_000; // 1 hour, matching Caddy reverse_proxy timeouts

			await new Promise<void>((resolve, reject) => {
				xhr.ontimeout = () => reject(new Error(i18n.t('vms.errUploadTimedOut')));
				xhr.onload = () => {
					if (xhr.status >= 200 && xhr.status < 300) {
						resolve();
					} else {
						reject(new Error(xhr.responseText || i18n.t('vms.errUploadFailed')));
					}
				};
				xhr.onerror = () => reject(new Error(i18n.t('vms.errUploadFailed')));
				xhr.send(formData);
			});

			await withToast(
				async () => { await loadImages(); },
				i18n.t('vms.toastUploaded', { name: file.name })
			);
			// If the upload happened from the import modal, auto-select
			// the freshly-uploaded image so the user doesn't have to
			// scroll the picker looking for it. Match on filename — the
			// upload endpoint refuses collisions, so this is unique.
			if (view.importOpen) {
				const match = imageFiles.find((img) => img.name === file.name);
				if (match) importImageKey = `${match.filesystem}/${match.name}`;
			}
		} catch (e) {
			alert(i18n.t('vms.alertUploadFailed', { error: String(e) }));
		} finally {
			uploading = false;
			uploadProgress = 0;
			input.value = '';
		}
	}

	function formatSize(bytes: number): string {
		if (bytes >= 1024 * 1024 * 1024) return `${formatFixed(bytes / (1024 * 1024 * 1024), 1)} GiB`;
		if (bytes >= 1024 * 1024) return `${formatFixed(bytes / (1024 * 1024), 0)} MiB`;
		return `${bytes} B`;
	}

	// ── Disk-image import (qcow2/img → block subvolume) ────────────
	// Streams `qemu-img convert -p -O raw` over /ws/vm/disk-import. The
	// flow is "lay an upstream image down on a pre-allocated block
	// subvolume so the VM can boot from it" — the canonical use case is
	// distros that ship as qcow2 (HAOS, OPNsense, CoreOS) which can't
	// be used as installer ISOs.
	type ImageInfo = {
		format: string;
		virtual_size: number;
		actual_size: number;
		/** Set when the source is a compressed wrapper (xz/gz/bz2). In
		 * that case virtual_size is 0 — the engine doesn't decompress
		 * just to peek, so the true virtual size is only known after
		 * the WS import starts. */
		compression?: string | null;
	};
	let importImageKey = $state(''); // "filesystem/name" to drive a <select>
	let importTargetMode: 'existing' | 'create' = $state('existing');
	let importTargetKey = $state(''); // "filesystem/subvolume" same idea
	let importInfo: ImageInfo | null = $state(null);
	let importInfoError = $state('');
	let importInfoLoading = $state(false);
	let importLog: string[] = $state([]);
	let importProgress: number | null = $state(null);
	let importBusy = $state(false);
	let importDone = $state(false);
	let importError = $state('');
	let importWs: WebSocket | null = null;
	// Auto-create target subvolume state. Only consulted when
	// importTargetMode === 'create'. The size auto-fills from the
	// image's virtual_size when an image is picked (see effect below),
	// but stays user-editable for the "I want some headroom" case.
	let importNewSvFs = $state('');
	let importNewSvName = $state('');
	let importNewSvSize = $state(0); // GiB
	let importSvSizeTouched = $state(false);
	let importCreating = $state(false);

	// Only images that can become a disk show in the picker — ISOs are
	// installer media and the engine rejects them up front, so hiding
	// them here keeps the affordance honest. Compressed wrappers
	// (xz/gz/bz2) are accepted around any disk format — the engine
	// decompresses to a sibling tmp file before running qemu-img.
	const IMPORTABLE_BASE_EXTS = ['.qcow2', '.img', '.raw', '.vdi', '.vmdk'];
	// Human hint derived from the same list, so the dialog copy can't drift
	// from what the uploader/importer actually accept.
	const IMPORT_FORMATS_HINT = $derived(
		i18n.t('vms.importFormatsHint', {
			formats: IMPORTABLE_BASE_EXTS.map((e) => e.slice(1)).join(', '),
		}),
	);
	const IMPORTABLE_COMPRESSION = ['', '.xz', '.gz', '.bz2'];
	const IMPORTABLE_EXTS = IMPORTABLE_BASE_EXTS.flatMap((b) =>
		IMPORTABLE_COMPRESSION.map((c) => `${b}${c}`),
	);
	let importableImages = $derived(
		imageFiles.filter((img) => IMPORTABLE_EXTS.some((ext) => img.name.toLowerCase().endsWith(ext))),
	);

	async function openImportModal() {
		await Promise.all([loadImages(), loadSubvolumes(), loadFilesystems()]);
		importImageKey = '';
		importTargetMode = blockSubvolumes.length === 0 ? 'create' : 'existing';
		importTargetKey = '';
		importNewSvFs = filesystems[0]?.name ?? '';
		importNewSvName = '';
		importNewSvSize = 0;
		importSvSizeTouched = false;
		importCreating = false;
		importInfo = null;
		importInfoError = '';
		importLog = [];
		importProgress = null;
		importBusy = false;
		importDone = false;
		importError = '';
		view.importOpen = true;
	}

	function closeImportModal() {
		if (importBusy) return; // can't dismiss mid-flight; would orphan the WS
		view.importOpen = false;
		importWs?.close();
		importWs = null;
	}

	// Default the new-subvolume name from the image filename — the
	// stem is usually a recognizable distro/version identifier (e.g.
	// haos_ova-12.0), which makes a fine subvolume name. User can
	// override. We strip both layers of known suffix (compression
	// wrapper + image format) so `haos_ova-17.3.qcow2.xz` becomes
	// `haos-ova-17-3` rather than `haos-ova-17-3-qcow2`.
	function stripImageSuffixes(filename: string): string {
		let s = filename;
		for (const ext of ['.xz', '.gz', '.bz2']) {
			if (s.toLowerCase().endsWith(ext)) {
				s = s.slice(0, -ext.length);
				break;
			}
		}
		for (const ext of ['.qcow2', '.img', '.raw', '.vdi', '.vmdk', '.iso']) {
			if (s.toLowerCase().endsWith(ext)) {
				s = s.slice(0, -ext.length);
				break;
			}
		}
		return s;
	}

	$effect(() => {
		const key = importImageKey;
		if (!key || importNewSvName !== '') return;
		const [, ...rest] = key.split('/');
		const filename = rest.join('/');
		importNewSvName = stripImageSuffixes(filename)
			.toLowerCase()
			.replace(/[^a-z0-9-]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 40);
	});

	// Auto-fill the size from the image's virtual_size (rounded up to
	// the next whole GiB) once we've fetched the info, unless the user
	// has already typed a size — clobbering their input would be rude.
	// For compressed sources the engine doesn't decompress for the
	// preflight (would block the modal for ~30s on HAOS), so
	// virtual_size is 0 and we leave the field for the user to fill.
	$effect(() => {
		if (importInfo && importInfo.virtual_size > 0 && !importSvSizeTouched) {
			const gib = Math.ceil(importInfo.virtual_size / (1024 * 1024 * 1024));
			importNewSvSize = Math.max(gib, 1);
		}
	});

	// Whenever the user picks an image, fetch virtual-size so we can
	// disable target subvolumes that are too small before any bytes
	// move.
	$effect(() => {
		const key = importImageKey;
		if (!key) {
			importInfo = null;
			importInfoError = '';
			return;
		}
		const [filesystem, ...rest] = key.split('/');
		const name = rest.join('/');
		importInfoLoading = true;
		importInfo = null;
		importInfoError = '';
		client
			.call<ImageInfo>('vm.images.import_info', { filesystem, name })
			.then((info) => {
				// Guard against a stale response after the user picked a
				// different image while this one was inflight.
				if (importImageKey === key) importInfo = info;
			})
			.catch((e) => {
				if (importImageKey === key) importInfoError = String(e);
			})
			.finally(() => {
				if (importImageKey === key) importInfoLoading = false;
			});
	});

	async function startImport() {
		if (!importImageKey || !importInfo) return;

		// Create the target subvolume first if the user picked the
		// "create new" mode. We do this before flipping importBusy so
		// the create error surfaces in importError and the user can
		// retry without losing the modal.
		if (importTargetMode === 'create') {
			if (!importNewSvFs || !importNewSvName || importNewSvSize <= 0) return;
			importCreating = true;
			importError = '';
			try {
				const sv = await client.call<{ name: string; block_device: string | null }>('vm.disk.create', {
					filesystem: importNewSvFs,
					name: importNewSvName,
					volsize_bytes: importNewSvSize * 1024 * 1024 * 1024,
				});
				if (!sv.block_device) {
					importError = i18n.t('vms.errSubvolumeNoLoop');
					importCreating = false;
					return;
				}
				importTargetKey = `${importNewSvFs}/${sv.name}`;
				await loadSubvolumes(); // so the new sv shows up if the user retries
			} catch (e) {
				importError = i18n.t('vms.errCreateSubvolume', { error: String(e) });
				importCreating = false;
				return;
			}
			importCreating = false;
		}

		if (!importTargetKey) return;
		const [image_filesystem, ...iRest] = importImageKey.split('/');
		const image_name = iRest.join('/');
		const [target_filesystem, ...tRest] = importTargetKey.split('/');
		const target_subvolume = tRest.join('/');

		importBusy = true;
		importDone = false;
		importError = '';
		importLog = [];
		importProgress = 0;

		const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
		const ws = new WebSocket(`${wsProto}//${window.location.host}/ws/vm/disk-import`);
		importWs = ws;

		ws.onopen = () => {
			ws.send(
				JSON.stringify({
					image_filesystem,
					image_name,
					target_filesystem,
					target_subvolume,
				}),
			);
		};
		ws.onmessage = (event) => {
			try {
				const msg = JSON.parse(event.data);
				if (msg.type === 'log') {
					importLog = [...importLog, msg.data];
				} else if (msg.type === 'progress') {
					importProgress = msg.percent;
				} else if (msg.type === 'error') {
					importError = msg.data;
					importLog = [...importLog, `ERROR: ${msg.data}`];
					importBusy = false;
					ws.close();
				} else if (msg.type === 'done') {
					importDone = true;
					importBusy = false;
					importProgress = 100;
					ws.close();
				}
			} catch {
				/* ignore */
			}
		};
		ws.onerror = () => {
			importError = i18n.t('vms.errWebSocket');
			importBusy = false;
		};
		ws.onclose = () => {
			if (!importDone && !importError) {
				importError = i18n.t('vms.errConnectionClosed');
				importBusy = false;
			}
		};
	}

	// Initialize serial console (xterm) when element mounts
	// Initialize serial console (xterm) when the element mounts. xterm is loaded
	// on demand: both packages touch DOM/navigator at import time, so a static
	// import would break every Node test that imports the app registry.
	$effect(() => {
		if (!(consoleEl && view.consoleVm && view.consoleMode === 'serial' && !consoleTerm)) return;
		let cancelled = false;
		void loadSerialConsole().then((loaded) => {
			if (cancelled || !loaded || !consoleEl) return;
			const term = new loaded.Terminal({
				cursorBlink: true,
				fontSize: 14,
				fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
				theme: {
					background: '#0f1117',
					foreground: '#e0e0e0',
					cursor: '#e0e0e0'
				}
			});
			const fit = new loaded.FitAddon();
			term.loadAddon(fit);
			term.open(consoleEl);
			fit.fit();

			consoleTerm = term;
			consoleFit = fit;

			// Cookie auth — the WS upgrade carries `nasty_session` automatically.
			const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
			const ws = new WebSocket(`${proto}//${window.location.host}/ws/vm/${view.consoleVm?.id}/serial`);
			ws.binaryType = 'arraybuffer';

			ws.onopen = () => {
				term.writeln(`\x1b[33m${i18n.t('vms.consoleConnecting')}\x1b[0m\r\n`);
			};

			ws.onmessage = (event) => {
				if (event.data instanceof ArrayBuffer) {
					term.write(new Uint8Array(event.data));
				} else {
					term.write(event.data);
				}
			};

			ws.onclose = () => {
				term.writeln(`\r\n\x1b[31m${i18n.t('vms.consoleDisconnected')}\x1b[0m`);
			};

			term.onData((input) => {
				if (ws.readyState === WebSocket.OPEN) {
					ws.send(input);
				}
			});

			consoleWs = ws;
		});
		return () => {
			cancelled = true;
		};
	});

	/** Load the two xterm packages once, on the first serial console. */
	let serialConsole: Promise<{ Terminal: typeof Terminal; FitAddon: typeof FitAddon }> | null = null;
	function loadSerialConsole() {
		serialConsole ??= Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]).then(
			([xterm, fit]) => ({ Terminal: xterm.Terminal, FitAddon: fit.FitAddon })
		);
		return serialConsole;
	}

	// Initialize VNC console (noVNC) when element mounts
	$effect(() => {
		if (vncEl && view.consoleVm && view.consoleMode === 'vnc' && !vncRfb) {
			// Cookie auth — noVNC's WebSocket carries `nasty_session` on upgrade.
			const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
			const url = `${proto}//${window.location.host}/ws/vm/${view.consoleVm.id}/vnc`;

			import('@novnc/novnc').then(({ default: RFB }) => {
				const rfb = new RFB(vncEl!, url, {
					wsProtocols: [],
				});
				rfb.scaleViewport = true;
				rfb.resizeSession = true;

				vncRfb = rfb;

				rfb.addEventListener('disconnect', () => {
					vncRfb = null;
				});
			}).catch((e) => {
				console.error('Failed to load noVNC:', e);
			});
		}
	});

	onMount(async () => {
		await Promise.all([refresh(), loadCapabilities(), loadFilesystems(), loadImages(), loadSubvolumes(), loadNetwork(), loadUsbDevices()]);
		loading = false;
	});

	// Tear down any open WS / xterm / noVNC instances on SPA navigation —
	// closeConsole() handles consoleWs, consoleTerm and vncRfb; importWs is
	// owned by the disk-import dialog so we close it explicitly.
	onDestroy(() => {
		closeConsole();
		importWs?.close();
		importWs = null;
	});

	async function loadNetwork() {
		try {
			networkState = await client.call<NetworkState>('system.network.get');
		} catch { /* ignore — bridge picker will show empty state */ }
	}

	async function refresh() {
		await withToast(async () => {
			vms = await client.call<VmStatus[]>('vm.list');
		});
		await loadLockedFsByVm();
	}

	/** Build the {vmName: lockedFsName} map for the per-row badge.
	 * Best-effort — failure leaves the map empty. */
	async function loadLockedFsByVm() {
		try {
			const locked = await client.call<FsDependents[]>('fs.locked_dependents');
			const next = new Map<string, string>();
			for (const fs of locked) {
				for (const vmName of fs.vms) next.set(vmName, fs.filesystem);
			}
			lockedFsByVm = next;
		} catch {
			lockedFsByVm = new Map();
		}
	}

	async function unlockBlockingFs(fsName: string) {
		// Imperative dialog mounted in root layout. VMs aren't
		// auto-restarted on unlock — user explicitly took them down
		// when they locked the FS, so they explicitly bring them up.
		if (await unlockFs(fsName)) {
			await refresh();
		}
	}

	async function loadCapabilities() {
		try {
			capabilities = await client.call<VmCapabilities>('vm.capabilities');
		} catch { /* ignore */ }
	}

	async function loadSubvolumes() {
		diskInventoryReady = false;
		await withToast(async () => {
			const all = await client.call<VmDiskCandidate[]>('vm.disk.candidates');
			blockSubvolumes = all.map(c => c.subvolume).filter(s => s.block_device);
			diskConsumers = Object.fromEntries(all.map(c => [`${c.subvolume.filesystem}/${c.subvolume.name}`, c.consumers]));
			diskInventoryReady = true;
		});
	}

	function toggle(id: string) {
		toggleExpanded(view, id);
	}

	async function create() {
		if (!newName) { vmNameTried = true; return; }
		vmNameTried = false;
		if (!newDiskCreate && newDisk) {
			const candidate = freeDisks.find(s => s.block_device === newDisk);
			if (!candidate || !await confirmExistingDisk(candidate)) return;
		}

		let diskPath = newDisk;

		// Create a new block subvolume if requested
		if (newDiskCreate && newDiskFs && newDiskSize > 0) {
			const sizeBytes = newDiskSize * 1024 * 1024 * 1024;
			const svResult = await withToast(
				() => client.call('vm.disk.create', {
					filesystem: newDiskFs,
					name: newName,
					volsize_bytes: sizeBytes,
				}),
				i18n.t('vms.toastDiskSubvolumeCreated')
			);
			if (svResult === undefined) return; // creation failed
			diskPath = (svResult as any).block_device ?? '';
			if (!diskPath) {
				await withToast(async () => { throw new Error(i18n.t('vms.errBlockDeviceNotAttached')); }, '');
				return;
			}
		}

		const params: Record<string, unknown> = {
			name: newName,
			cpus: newCpus,
			memory_mib: newMemory,
			boot_order: newBootOrder,
			autostart: newAutostart,
		};
		if (diskPath) {
			params.disks = [{ path: diskPath, interface: 'virtio', readonly: false }];
		}
		const cdroms = newIsos.filter((p) => p);
		if (cdroms.length > 0) {
			params.cdroms = cdroms;
			if (!newDisk) params.boot_order = 'cdrom';
		}
		if (newDescription) params.description = newDescription;
		// Network
		if (newNetMode === 'bridge' && !newNetBridge) {
			await withToast(async () => { throw new Error(i18n.t('vms.errPickBridge')); }, '');
			return;
		}
		const net: Record<string, unknown> = { mode: newNetMode };
		if (newNetMode === 'bridge') net.bridge = newNetBridge;
		if (newNetMac) net.mac = newNetMac;
		params.networks = [net];
		// Passthrough
		if (newPassthrough.length > 0) {
			params.passthrough_devices = newPassthrough.map(addr => {
				const dev = capabilities?.passthrough_devices.find(d => d.address === addr);
				return { address: addr, label: dev?.description ?? null };
			});
		}
		if (newUsbPassthrough.length > 0) {
			params.usb_devices = newUsbPassthrough.map(key => {
				const [vendor_id, product_id] = key.split(':');
				const dev = usbDevices.find(d => d.vendor_id === vendor_id && d.product_id === product_id);
				return { vendor_id, product_id, label: dev?.description ?? null };
			});
		}

		const ok = await withToast(
			() => client.call('vm.create', params),
			i18n.t('vms.toastVmCreated')
		);
		if (ok !== undefined) {
			view.wizardStep = 0;
			resetCreateForm();
			await refresh();
		}
	}

	async function startVm(id: string) {
		actionInProgress[id] = true;
		await withToast(
			() => client.call('vm.start', { id }),
			i18n.t('vms.toastVmStarted')
		);
		actionInProgress[id] = false;
		await refresh();
	}

	async function stopVm(id: string) {
		actionInProgress[id] = true;
		await withToast(
			() => client.call('vm.stop', { id }),
			i18n.t('vms.toastShutdownSent')
		);
		actionInProgress[id] = false;
		// Poll for status change
		setTimeout(() => refresh(), 3000);
	}

	async function killVm(id: string) {
		if (!await confirm(i18n.t('vms.killTitle'), i18n.t('vms.killBody'))) return;
		actionInProgress[id] = true;
		await withToast(
			() => client.call('vm.kill', { id }),
			i18n.t('vms.toastVmKilled')
		);
		actionInProgress[id] = false;
		await refresh();
	}

	async function deleteVm(id: string) {
		if (!await confirm(i18n.t('vms.deleteTitle'), i18n.t('vms.deleteBody'))) return;
		await withToast(
			() => client.call('vm.delete', { id }),
			i18n.t('vms.toastVmDeleted')
		);
		await refresh();
	}

	async function snapshotVmAction() {
		if (!view.snapshotVm || !snapshotName) return;
		await withToast(
			() => client.call('vm.snapshot', { id: view.snapshotVm, name: snapshotName }),
			i18n.t('vms.toastSnapshotCreated')
		);
		view.snapshotVm = null;
		snapshotName = '';
	}

	async function cloneVmAction() {
		if (!view.cloneVm || !cloneName) return;
		await withToast(
			() => client.call('vm.clone', { id: view.cloneVm, new_name: cloneName }),
			i18n.t('vms.toastVmCloned')
		);
		view.cloneVm = null;
		cloneName = '';
		await refresh();
	}

	async function updateVmField(vmId: string, field: string, value: unknown) {
		await withToast(
			() => client.call('vm.update', { id: vmId, [field]: value }),
			i18n.t('vms.toastVmUpdated')
		);
		await refresh();
	}

	async function detachDisk(vm: VmStatus, index: number) {
		const disks = vm.disks.filter((_, i) => i !== index);
		await withToast(
			() => client.call('vm.update', { id: vm.id, disks }),
			i18n.t('vms.toastDiskDetached')
		);
		await refresh();
	}
	// VM NIC editing (stopped VMs only — vm.update rejects hardware changes while
	// running). Each edit rewrites the whole networks list, like disk attach/detach.
	async function updateNic(vm: VmStatus, index: number, patch: Record<string, unknown>) {
		const networks = vm.networks.map((n, i) => (i === index ? { ...n, ...patch } : { ...n }));
		const nic = networks[index] as { mode: string; bridge?: string };
		if (nic.mode === 'user') {
			nic.bridge = undefined;
		} else if (nic.mode === 'bridge' && !nic.bridge && networkState && networkState.config.bridges.length > 0) {
			nic.bridge = networkState.config.bridges[0].name;
		}
		await withToast(() => client.call('vm.update', { id: vm.id, networks }), i18n.t('vms.toastNetworkUpdated'));
		await refresh();
	}
	async function addNic(vm: VmStatus) {
		const hasBridge = networkState && networkState.config.bridges.length > 0;
		const nic = hasBridge
			? { mode: 'bridge', bridge: networkState!.config.bridges[0].name }
			: { mode: 'user' };
		const networks = [...vm.networks, nic];
		await withToast(() => client.call('vm.update', { id: vm.id, networks }), i18n.t('vms.toastNicAdded'));
		await refresh();
	}
	async function removeNic(vm: VmStatus, index: number) {
		const networks = vm.networks.filter((_, i) => i !== index);
		await withToast(() => client.call('vm.update', { id: vm.id, networks }), i18n.t('vms.toastNicRemoved'));
		await refresh();
	}
	// Resizing a VM disk = resizing its backing block subvolume. Gated to stopped
	// VMs so we never grow a loop device QEMU has open (the guest wouldn't see the
	// change anyway without a rescan).
	async function resizeDisk(sv: Subvolume) {
		const gib = parseFloat(diskResizeValue);
		if (!sv || !Number.isFinite(gib) || gib <= 0) return;
		const bytes = Math.round(gib * 1073741824);
		await withToast(
			() => client.call('subvolume.resize', { filesystem: sv.filesystem, name: sv.name, volsize_bytes: bytes }),
			i18n.t('vms.toastDiskResized', { size: gib })
		);
		view.resizingDisk = null;
		diskResizeValue = '';
		await loadSubvolumes();
		await refresh();
	}

	async function confirmExistingDisk(candidate: Subvolume): Promise<boolean> {
		return confirm(
			i18n.t('vms.attachExistingTitle'),
			i18n.t('vms.attachExistingBody', {
				path: `${candidate.filesystem}/${candidate.name}`,
			}),
		);
	}

	async function attachDisk(vmId: string, currentDisks: VmStatus['disks'], blockDevice: string) {
		if (!diskInventoryReady) return;
		const candidate = blockSubvolumes.find(s => s.block_device === blockDevice);
		if (!candidate || diskUsage(candidate).length > 0) return;
		if (!await confirmExistingDisk(candidate)) return;
		const disks = [...currentDisks, { path: blockDevice, interface: 'virtio', readonly: false }];
		await withToast(
			() => client.call('vm.update', { id: vmId, disks }),
			i18n.t('vms.toastDiskAttached')
		);
		await refresh();
		await loadSubvolumes();
	}

	async function createExtraDisk(vm: VmStatus) {
		if (creatingExtraDisk || vm.running || !validNewVmDisk(extraDiskFs, extraDiskName, extraDiskSize)) return;
		creatingExtraDisk = true;
		try {
			const disk = await withToast(() => client.call<Subvolume>('vm.disk.create', { filesystem: extraDiskFs, name: extraDiskName.trim(), volsize_bytes: extraDiskSize * 1073741824 }), i18n.t('vms.toastNewDiskCreated'));
			if (!disk) return;
			if (!disk.block_device) {
				await confirm(
					i18n.t('vms.diskNotAttachedTitle'),
					i18n.t('vms.diskNotAttachedBody', {
						path: `${disk.filesystem}/${disk.name}`,
					}),
				);
				return;
			}
			// Reload config so editing another field cannot make us drop an existing disk.
			const current = await withToast(() => client.call<VmStatus>('vm.get', { id: vm.id }));
			if (!current) {
				await confirm(
					i18n.t('vms.diskKeptTitle'),
					i18n.t('vms.diskKeptVmUnknown', {
						path: `${disk.filesystem}/${disk.name}`,
					}),
				);
				return;
			}
			const attached = await withToast(() => client.call('vm.update', { id: vm.id, disks: [...current.disks, { path: disk.block_device, interface: 'virtio', readonly: false }] }), i18n.t('vms.toastDiskAttachedTo', { name: vm.name }));
			if (attached === undefined) await confirm(
				i18n.t('vms.diskKeptTitle'),
				i18n.t('vms.diskKeptAttachFailed', {
					path: `${disk.filesystem}/${disk.name}`,
				}),
			);
			else view.createDiskVm = null;
		} finally {
			creatingExtraDisk = false;
			await Promise.all([loadSubvolumes(), refresh()]);
		}
	}

	async function toggleAutostart(vm: VmStatus) {
		await withToast(
			() => client.call('vm.update', { id: vm.id, autostart: !vm.autostart }),
			vm.autostart ? i18n.t('vms.toastAutostartDisabled') : i18n.t('vms.toastAutostartEnabled')
		);
		await refresh();
	}

	function openConsole(vm: VmStatus, mode: 'serial' | 'vnc' = 'vnc') {
		closeConsole();
		openConsoleFor(view, vm, mode);
	}

	function switchConsoleMode(mode: 'serial' | 'vnc') {
		const vm = view.consoleVm;
		if (!vm) return;
		closeConsole();
		openConsoleFor(view, vm, mode);
	}

	function closeConsole() {
		consoleWs?.close();
		consoleTerm?.dispose();
		if (vncRfb) {
			try { vncRfb.disconnect(); } catch { /* ignore */ }
		}
		closeConsoleState(view);
		consoleTerm = null;
		consoleWs = null;
		consoleFit = null;
		vncRfb = null;
	}

	async function addPassthroughDevice(vmId: string, address: string) {
		const vm = vms.find(v => v.id === vmId);
		if (!vm) return;
		const existing = vm.passthrough_devices.map(d => d.address);
		if (existing.includes(address)) return;
		const dev = capabilities?.passthrough_devices.find(d => d.address === address);
		const updated = [...vm.passthrough_devices, { address, label: dev?.description ?? null }];
		await withToast(
			() => client.call('vm.update', { id: vmId, passthrough_devices: updated }),
			i18n.t('vms.toastPassthroughAdded')
		);
		await refresh();
	}

	async function removePassthroughDevice(vmId: string, address: string) {
		const vm = vms.find(v => v.id === vmId);
		if (!vm) return;
		const updated = vm.passthrough_devices.filter(d => d.address !== address);
		await withToast(
			() => client.call('vm.update', { id: vmId, passthrough_devices: updated }),
			i18n.t('vms.toastPassthroughRemoved')
		);
		await refresh();
	}

	async function addUsbDevice(vmId: string, vendor_id: string, product_id: string) {
		const vm = vms.find(v => v.id === vmId);
		if (!vm) return;
		const existing = vm.usb_devices ?? [];
		if (existing.some(d => d.vendor_id === vendor_id && d.product_id === product_id)) return;
		const dev = usbDevices.find(d => d.vendor_id === vendor_id && d.product_id === product_id);
		const updated = [...existing, { vendor_id, product_id, label: dev?.description ?? null }];
		await withToast(
			() => client.call('vm.update', { id: vmId, usb_devices: updated }),
			i18n.t('vms.toastUsbAdded')
		);
		await refresh();
	}

	async function removeUsbDevice(vmId: string, vendor_id: string, product_id: string) {
		const vm = vms.find(v => v.id === vmId);
		if (!vm) return;
		const updated = (vm.usb_devices ?? []).filter(
			d => !(d.vendor_id === vendor_id && d.product_id === product_id)
		);
		await withToast(
			() => client.call('vm.update', { id: vmId, usb_devices: updated }),
			i18n.t('vms.toastUsbRemoved')
		);
		await refresh();
	}

	// PCI devices not assigned to any VM
	const availablePciDevices = $derived.by(() => {
		if (!capabilities) return [];
		const assigned = new Set(vms.flatMap(v => v.passthrough_devices.map(d => d.address)));
		return capabilities.passthrough_devices.filter(d => !assigned.has(d.address));
	});

	function formatMemory(mib: number): string {
		if (mib >= 1024) return `${formatFixed(mib / 1024, 1)} GiB`;
		return `${mib} MiB`;
	}


	function toggleSort() {
		toggleSortDir(view);
	}

	const filtered = $derived(
		view.search.trim()
			? vms.filter(v => v.name.toLowerCase().includes(view.search.toLowerCase()))
			: vms
	);

	const sorted = $derived.by(() => {
		return [...filtered].sort((a, b) => {
			const cmp = a.name.localeCompare(b.name);
			return view.sortDir === 'asc' ? cmp : -cmp;
		});
	});

	const envReady = $derived.by(() => {
		if (!capabilities) return null;
		return {
			kvm: capabilities.kvm_available,
			uefi: capabilities.uefi_available,
			filesystem: filesystems.length > 0,
			imageStorage: !noImagesSubvolume,
		};
	});

	const envFullyReady = $derived(
		envReady !== null &&
		envReady.kvm &&
		envReady.uefi &&
		envReady.filesystem &&
		envReady.imageStorage
	);

	const canCreateVm = $derived(
		envReady !== null &&
		envReady.kvm &&
		envReady.uefi &&
		envReady.filesystem
	);
</script>

{#if capabilities}
	<div class="mb-4 flex items-center gap-4 rounded-lg border border-border px-4 py-2.5 text-sm">
		<div class="flex items-center gap-2">
			<span class="h-2 w-2 rounded-full {capabilities.kvm_available ? 'bg-green-400' : 'bg-red-400'}"></span>
			<span class="text-muted-foreground">{i18n.t(vms.length === 1 ? 'vms.vmCountOne' : 'vms.vmCountMany', { count: vms.length })}</span>
		</div>
		<span class="text-muted-foreground">{i18n.t('vms.runningCount', { count: vms.filter(v => v.running).length })}</span>
	</div>
{/if}
<div class="mb-4 flex items-center gap-3">
	<Button size="sm" onclick={() => view.wizardStep === 0 ? openWizard() : (view.wizardStep = 0)}>
		{view.wizardStep !== 0 ? i18n.t('common.cancel') : i18n.t('vms.createVm')}
	</Button>
	<Button size="sm" variant="outline" onclick={openImportModal} disabled={view.wizardStep !== 0}>
		{i18n.t('vms.importDiskImage')}
	</Button>
	{#if vms.length > 3}
		<Input bind:value={view.search} placeholder={i18n.t('vms.filterPlaceholder')} class="h-9 w-40" />
	{/if}
</div>

{#if view.wizardStep !== 0}
	<Card class="mb-6 max-w-4xl">
		<CardContent class="pt-6">
			<!-- Step indicator -->
			<div class="mb-6 flex items-center gap-0">
				{#each WIZARD_STEPS as [num, label], i}
					<div class="flex items-center">
						<div class="flex items-center gap-2">
							<div class="flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold
								{view.wizardStep > i + 1 ? 'bg-primary text-primary-foreground' :
								 view.wizardStep === i + 1 ? 'bg-primary text-primary-foreground' :
								 'bg-secondary text-muted-foreground'}">
								{num}
							</div>
							<span class="text-xs {view.wizardStep === i + 1 ? 'text-foreground font-medium' : 'text-muted-foreground'}">{label}</span>
						</div>
						{#if i < WIZARD_STEPS.length - 1}
							<div class="mx-3 h-px w-8 bg-border"></div>
						{/if}
					</div>
				{/each}
			</div>

			<!-- Prerequisites -->
			{#if view.wizardStep === -1}
			<h3 class="mb-1 text-lg font-semibold">{i18n.t('vms.envSetupTitle')}</h3>
			<p class="mb-4 text-sm text-muted-foreground">{i18n.t('vms.envSetupBody')}</p>
			<div class="space-y-2">
				{#if envReady}
					<div class="flex items-start gap-3 rounded-lg border border-border px-3 py-2.5">
						{#if envReady.kvm}
							<CircleCheck size={18} class="mt-0.5 shrink-0 text-success-foreground" />
						{:else}
							<CircleX size={18} class="mt-0.5 shrink-0 text-destructive-foreground" />
						{/if}
						<div class="flex-1 min-w-0">
							<div class="text-sm font-medium">{i18n.t('vms.kvmTitle')}</div>
							<div class="text-xs text-muted-foreground">
								{i18n.t(envReady.kvm ? 'vms.kvmAvailable' : 'vms.kvmUnavailable')}
							</div>
						</div>
					</div>
					<div class="flex items-start gap-3 rounded-lg border border-border px-3 py-2.5">
						{#if envReady.uefi}
							<CircleCheck size={18} class="mt-0.5 shrink-0 text-success-foreground" />
						{:else}
							<CircleX size={18} class="mt-0.5 shrink-0 text-destructive-foreground" />
						{/if}
						<div class="flex-1 min-w-0">
							<div class="text-sm font-medium">{i18n.t('vms.uefiTitle')}</div>
							<div class="text-xs text-muted-foreground">
								{i18n.t(envReady.uefi ? 'vms.uefiReady' : 'vms.uefiMissing')}
							</div>
						</div>
					</div>
					<div class="flex items-start gap-3 rounded-lg border border-border px-3 py-2.5">
						{#if envReady.filesystem}
							<CircleCheck size={18} class="mt-0.5 shrink-0 text-success-foreground" />
						{:else}
							<Circle size={18} class="mt-0.5 shrink-0 text-muted-foreground" />
						{/if}
						<div class="flex-1 min-w-0">
							<div class="text-sm font-medium">{i18n.t('vms.filesystem')}</div>
							<div class="text-xs text-muted-foreground">
								{envReady.filesystem
								? i18n.t(filesystems.length === 1 ? 'vms.fsAvailableOne' : 'vms.fsAvailableMany', { count: filesystems.length })
								: i18n.t('vms.noFilesystem')}
							</div>
						</div>
						{#if !envReady.filesystem}
							<Button size="sm" onclick={() => goto('/filesystems')}>{i18n.t('nav.filesystems')}</Button>
						{/if}
					</div>
					<div class="flex items-start gap-3 rounded-lg border border-border px-3 py-2.5">
						{#if envReady.imageStorage}
							<CircleCheck size={18} class="mt-0.5 shrink-0 text-success-foreground" />
						{:else}
							<Circle size={18} class="mt-0.5 shrink-0 text-muted-foreground" />
						{/if}
						<div class="flex-1 min-w-0">
							<div class="text-sm font-medium">{i18n.t('vms.imageStorage')}</div>
							<div class="text-xs text-muted-foreground">
								{i18n.t(envReady.imageStorage ? 'vms.imagesReady' : envReady.filesystem ? 'vms.createImagesSub' : 'vms.requiresFilesystem')}
							</div>
						</div>
						{#if !envReady.imageStorage && envReady.filesystem}
							{#each filesystems as fs}
								<Button size="xs" variant="outline" onclick={() => createImagesSubvolume(fs.name)}>{i18n.t('vms.createOn', { name: fs.name })}</Button>
							{/each}
						{/if}
					</div>
				{/if}
			</div>
			<div class="mt-4">
				<Button size="sm" onclick={() => view.wizardStep = 1} disabled={!canCreateVm}>
					{canCreateVm ? i18n.t('vms.nextGeneral') : i18n.t('vms.completePrereqs')}
				</Button>
			</div>

			<!-- Step 1: General -->
			{:else if view.wizardStep === 1}
			<div class="mb-4">
				<Label for="vm-name">{i18n.t('vms.name')} {#if !newName && vmNameTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('vms.required')}</span>{/if}</Label>
				<Input id="vm-name" bind:value={newName} placeholder={i18n.t('vms.nameExample')} class="mt-1 {requiredFieldCls(!newName, vmNameTried)}" />
			</div>
			<div class="mb-4">
				<Label for="vm-desc">{i18n.t('vms.description')}</Label>
				<Input id="vm-desc" bind:value={newDescription} placeholder={i18n.t('vms.descriptionPlaceholder')} class="mt-1" />
			</div>
			<div class="mb-4 flex items-center gap-2">
				<input id="vm-autostart" type="checkbox" bind:checked={newAutostart} class="rounded border-input" />
				<Label for="vm-autostart">{i18n.t('vms.autostartOnBoot')}</Label>
			</div>
			<div class="flex gap-2">
				<Button size="sm" onclick={() => { if (!newName) { vmNameTried = true; return; } vmNameTried = false; view.wizardStep = 2; }}>{i18n.t('vms.nextSystem')}</Button>
			</div>

			<!-- Step 2: System -->
			{:else if view.wizardStep === 2}
			<div class="grid grid-cols-2 gap-4 mb-4">
				<div>
					<Label for="vm-cpus">{i18n.t('vms.cpuCores')}</Label>
					<Input id="vm-cpus" type="number" bind:value={newCpus} min={1} max={64} class="mt-1" />
				</div>
				<div>
					<Label for="vm-memory">{i18n.t('vms.memoryMib')}</Label>
					<Input id="vm-memory" type="number" bind:value={newMemory} min={128} step={128} class="mt-1" />
				</div>
			</div>
			<details class="mb-4">
				<summary class="cursor-pointer text-xs text-muted-foreground hover:text-foreground">{i18n.t('vms.advancedSystemOptions')}</summary>
				<div class="mt-2 grid grid-cols-2 gap-4">
					<div>
						<Label class="text-xs">{i18n.t('vms.cpuModel')}</Label>
						<select class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
							<option value="host">{i18n.t('vms.cpuModelHost')}</option>
							<option value="max">{i18n.t('vms.cpuModelMax')}</option>
							<option value="qemu64">{i18n.t('vms.cpuModelQemu64')}</option>
						</select>
					</div>
					<div>
						<Label class="text-xs">{i18n.t('vms.machineType')}</Label>
						<select class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
							<option value="q35">{i18n.t('vms.machineQ35')}</option>
							<option value="i440fx">{i18n.t('vms.machineI440fx')}</option>
						</select>
					</div>
					<div>
						<Label class="text-xs">{i18n.t('vms.vgaType')}</Label>
						<select class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
							<option value="virtio">{i18n.t('vms.vgaVirtio')}</option>
							<option value="qxl">{i18n.t('vms.vgaQxl')}</option>
							<option value="std">{i18n.t('vms.vgaStd')}</option>
							<option value="none">{i18n.t('vms.none')}</option>
						</select>
					</div>
				</div>
			</details>
			<div class="flex gap-2">
				<Button variant="secondary" size="sm" onclick={() => view.wizardStep = 1}>← {i18n.t('common.back')}</Button>
				<Button size="sm" onclick={() => view.wizardStep = 3}>{i18n.t('vms.nextStorage')}</Button>
			</div>

			<!-- Step 3: Storage -->
			{:else if view.wizardStep === 3}
			<div class="mb-4">
				<div class="flex items-center justify-between">
					<Label>{i18n.t('vms.bootDisk')}</Label>
					<label class="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
						<input type="checkbox" bind:checked={newDiskCreate} class="rounded border-input" />
						{i18n.t('vms.createNewDisk')}
					</label>
				</div>
				{#if newDiskCreate}
					<div class="grid grid-cols-2 gap-3 mt-1">
						<div>
							<Label class="text-xs">{i18n.t('vms.filesystem')}</Label>
							<select bind:value={newDiskFs} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
								<option value="">{i18n.t('vms.selectPlaceholder')}</option>
								{#each filesystems as fs}
									<option value={fs.name}>{fs.name}</option>
								{/each}
							</select>
						</div>
						<div>
							<Label class="text-xs">{i18n.t('vms.sizeGib')}</Label>
							<Input type="number" bind:value={newDiskSize} min={1} class="mt-1" />
						</div>
					</div>
					<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('vms.blockSubvolumeNamed', { name: newName || '...' })}</span>
				{:else}
					<select bind:value={newDisk} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
						<option value="">{i18n.t('vms.noneIsoBoot')}</option>
						{#each freeDisks as sv}
							<option value={sv.block_device}>{sv.filesystem}/{sv.name} ({sv.block_device})</option>
						{/each}
					</select>
				{/if}
			</div>
			<div class="mb-4">
				<Label>{i18n.t(newIsos.length > 1 ? 'vms.bootImageMany' : 'vms.bootImageOne')}</Label>
				{#if !noImagesSubvolume}
					{#each newIsos as _iso, i (i)}
						<div class="mt-1 flex items-center gap-2">
							<select bind:value={newIsos[i]} class="h-9 flex-1 rounded-md border border-input bg-transparent px-3 text-sm">
								<option value="">{i === 0 ? i18n.t('vms.none') : i18n.t('vms.removeOption')}</option>
								{#each imageFiles as iso}
									<option value={iso.path}>{iso.name} ({iso.filesystem}, {formatSize(iso.size_bytes)})</option>
								{/each}
							</select>
							{#if newIsos.length > 1}
								<Button size="sm" variant="outline" onclick={() => newIsos = newIsos.filter((_, idx) => idx !== i)}>{i18n.t('common.remove')}</Button>
							{/if}
						</div>
					{/each}
					<div class="mt-2 flex items-center gap-3">
						<Button
							size="sm"
							variant="outline"
							onclick={() => newIsos = [...newIsos, '']}
						>{i18n.t('vms.addIso')}</Button>
						<Button
							size="sm"
							variant="outline"
							disabled={uploading}
							onclick={() => document.getElementById('file-upload')?.click()}
						>
							{uploading ? i18n.t('vms.uploading') : i18n.t('vms.uploadNewImage')}
						</Button>
						<input
							id="file-upload"
							type="file"
							accept=".iso,.qcow2,.img,.raw,.vdi,.vmdk,.xz,.gz,.bz2"
							class="hidden"
							onchange={uploadImage}
							disabled={uploading}
						/>
						<span class="text-xs text-muted-foreground">{i18n.t('vms.uploadFormatsHint')}</span>
					</div>
					{#if newIsos.filter(Boolean).length > 1}
						<p class="mt-1 text-xs text-muted-foreground">{i18n.t('vms.multiIsoNote')}</p>
					{/if}
					{#if uploading}
						<div class="mt-2 flex items-center gap-2">
							<div class="h-2 flex-1 rounded-full bg-muted overflow-hidden">
								<div class="h-full bg-primary transition-all" style="width: {uploadProgress}%"></div>
							</div>
							<span class="text-xs text-muted-foreground w-10 text-right">{uploadProgress}%</span>
						</div>
					{/if}
				{:else if filesystems.length > 0}
					<div class="mt-1 rounded border border-dashed border-muted-foreground/30 p-3 text-sm text-muted-foreground">
						<p class="mb-2">{i18n.t('vms.noImageStorageShort')}</p>
						<div class="flex gap-2 items-center">
							{#each filesystems as fs}
								<Button size="xs" variant="outline" onclick={() => createImagesSubvolume(fs.name)}>
									{i18n.t('vms.createOn', { name: fs.name })}
								</Button>
							{/each}
						</div>
					</div>
				{:else}
					<Input value="" placeholder={i18n.t('vms.noImagesAvailable')} class="mt-1" disabled />
				{/if}
			</div>
			<div class="mb-4">
				<Label for="vm-boot">{i18n.t('vms.bootOrder')}</Label>
				<select id="vm-boot" bind:value={newBootOrder} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
					<option value="disk">{i18n.t('vms.bootOrderDisk')}</option>
					<option value="cdrom">{i18n.t('vms.bootOrderCdrom')}</option>
					<option value="network">{i18n.t('vms.bootOrderNetwork')}</option>
				</select>
			</div>
			<div class="flex gap-2">
				<Button variant="secondary" size="sm" onclick={() => view.wizardStep = 2}>← {i18n.t('common.back')}</Button>
				<Button size="sm" onclick={() => view.wizardStep = 4}>{i18n.t('vms.nextNetwork')}</Button>
			</div>

			<!-- Step 4: Network -->
			{:else if view.wizardStep === 4}
			<div class="mb-4">
				<Label>{i18n.t('vms.networkMode')}</Label>
				<select bind:value={newNetMode} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
					<option value="user">{i18n.t('vms.natOption')}</option>
					<option value="bridge">{i18n.t('vms.bridgeOption')}</option>
				</select>
			</div>
			{#if newNetMode === 'bridge'}
				<div class="mb-4">
					<Label>{i18n.t('vms.bridgeInterface')}</Label>
					{#if !networkState}
						<p class="mt-1 text-xs text-muted-foreground">{i18n.t('vms.loadingBridges')}</p>
					{:else if showInlineBridgeForm}
						<div class="mt-2">
							<BridgeCreator
								{networkState}
								onCreated={async (name) => {
									await loadNetwork();
									newNetBridge = name;
									showInlineBridgeForm = false;
								}}
								onCancel={() => { showInlineBridgeForm = false; }}
							/>
						</div>
					{:else if networkState.config.bridges.length === 0}
						<div class="mt-1 rounded border border-amber-500/40 bg-amber-500/5 p-3 text-xs">
							<p class="font-medium mb-1">{i18n.t('vms.noBridgesConfigured')}</p>
							<p class="text-muted-foreground mb-2">{i18n.t('vms.noBridgesBody')}</p>
							<Button size="sm" variant="secondary" onclick={() => { showInlineBridgeForm = true; }}>{i18n.t('vms.createBridge')}</Button>
						</div>
					{:else}
						<div class="mt-1 flex gap-2">
							<select bind:value={newNetBridge} class="h-9 flex-1 rounded-md border border-input bg-transparent px-3 text-sm">
								<option value="" disabled>{i18n.t('vms.selectBridgePlaceholder')}</option>
								{#each networkState.config.bridges as br}
									<option value={br.name}>{br.name}{br.members.length > 0 ? ` (${br.members.join(', ')})` : ` ${i18n.t('vms.bridgeHostInternal')}`}</option>
								{/each}
							</select>
							<Button size="sm" variant="ghost" onclick={() => { showInlineBridgeForm = true; }}>{i18n.t('vms.newBridgeShort')}</Button>
						</div>
					{/if}
				</div>
			{/if}
			<details class="mb-4">
				<summary class="cursor-pointer text-xs text-muted-foreground hover:text-foreground">{i18n.t('vms.advancedNetworkOptions')}</summary>
				<div class="mt-2">
					<Label class="text-xs">{i18n.t('vms.macAddress')}</Label>
					<Input bind:value={newNetMac} placeholder={i18n.t('vms.macPlaceholder')} class="mt-1 font-mono text-xs" />
				</div>
			</details>
			<div class="flex gap-2">
				<Button variant="secondary" size="sm" onclick={() => view.wizardStep = 3}>← {i18n.t('common.back')}</Button>
				<Button size="sm" onclick={() => view.wizardStep = 5}>{i18n.t('vms.nextPassthrough')}</Button>
			</div>

			<!-- Step 5: Passthrough -->
			{:else if view.wizardStep === 5}
			<div class="mb-4">
				<Label>{i18n.t('vms.pciPassthrough')}</Label>
				{#if availablePciDevices.length > 0}
					<div class="mt-1 max-h-40 overflow-y-auto rounded border border-input p-2 space-y-1">
						{#each availablePciDevices as dev}
							<label class="flex items-start gap-2 text-xs cursor-pointer hover:bg-muted/30 rounded p-1">
								<input
									type="checkbox"
									class="mt-0.5 rounded border-input"
									checked={newPassthrough.includes(dev.address)}
									onchange={() => {
										if (newPassthrough.includes(dev.address)) {
											newPassthrough = newPassthrough.filter(a => a !== dev.address);
										} else {
											newPassthrough = [...newPassthrough, dev.address];
										}
									}}
								/>
								<div>
									<span class="font-mono">{dev.address}</span>
									{#if dev.virtual_function}<Badge variant="secondary" class="ml-1 text-[0.6rem]">VF</Badge>{/if}
									<span class="text-muted-foreground ml-1">{dev.description}</span>
									<span class="text-muted-foreground ml-1">{i18n.t('vms.iommuGroup', { group: dev.iommu_group })}</span>
								</div>
							</label>
						{/each}
					</div>
					<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('vms.vfioNote')}</span>
				{:else}
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('vms.noPciDevices')}</p>
				{/if}
			</div>
			<div class="mb-4">
				<Label>{i18n.t('vms.usbPassthrough')}</Label>
				{#if usbDevices.length > 0}
					<div class="mt-1 max-h-40 overflow-y-auto rounded border border-input p-2 space-y-1">
						{#each usbDevices as dev}
							{@const key = `${dev.vendor_id}:${dev.product_id}`}
							<label class="flex items-start gap-2 text-xs cursor-pointer hover:bg-muted/30 rounded p-1">
								<input
									type="checkbox"
									class="mt-0.5 rounded border-input"
									checked={newUsbPassthrough.includes(key)}
									onchange={() => {
										if (newUsbPassthrough.includes(key)) {
											newUsbPassthrough = newUsbPassthrough.filter(k => k !== key);
										} else {
											newUsbPassthrough = [...newUsbPassthrough, key];
										}
									}}
								/>
								<div>
									<span class="font-mono">{dev.vendor_id}:{dev.product_id}</span>
									<span class="text-muted-foreground ml-1">{dev.description}</span>
								</div>
							</label>
						{/each}
					</div>
					<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('vms.usbMatchNote')}</span>
				{:else}
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('vms.noUsbDevices')}</p>
				{/if}
			</div>
			<div class="flex gap-2">
				<Button variant="secondary" size="sm" onclick={() => view.wizardStep = 4}>← {i18n.t('common.back')}</Button>
				<Button size="sm" onclick={() => view.wizardStep = 6}>{i18n.t('vms.nextReview')}</Button>
			</div>

			<!-- Step 6: Review -->
			{:else if view.wizardStep === 6}
			<div class="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
				<span class="text-muted-foreground">{i18n.t('vms.name')}</span>
				<span class="font-mono">{newName}</span>
				<span class="text-muted-foreground">CPU</span>
				<span>{i18n.t(newCpus === 1 ? 'vms.coreCountOne' : 'vms.coreCountMany', { count: newCpus })}</span>
				<span class="text-muted-foreground">{i18n.t('vms.memory')}</span>
				<span>{newMemory} MiB</span>
				<span class="text-muted-foreground">{i18n.t('vms.bootOrder')}</span>
				<span>{newBootOrder}</span>
				{#if newDisk || newDiskCreate}
					<span class="text-muted-foreground">{i18n.t('vms.disk')}</span>
					<span class="font-mono text-xs">{newDiskCreate ? i18n.t('vms.newDiskSummary', { name: newName, size: newDiskSize }) : newDisk}</span>
				{/if}
				{#if newIsos.some(Boolean)}
					{@const selectedIsos = newIsos.filter(Boolean)}
					<span class="text-muted-foreground">{i18n.t(selectedIsos.length > 1 ? 'vms.cdromMany' : 'vms.cdromOne')}</span>
					<span class="font-mono text-xs">{selectedIsos.join(', ')}</span>
				{/if}
				<span class="text-muted-foreground">{i18n.t('vms.tabNetwork')}</span>
				<span>{newNetMode === 'bridge' ? i18n.t('vms.reviewBridge', { name: newNetBridge || i18n.t('vms.noneSelected') }) : 'NAT'}</span>
				{#if newPassthrough.length > 0}
					<span class="text-muted-foreground">{i18n.t('vms.pciPassthrough')}</span>
					<span>{i18n.t(newPassthrough.length === 1 ? 'vms.deviceCountOne' : 'vms.deviceCountMany', { count: newPassthrough.length })}</span>
				{/if}
				{#if newUsbPassthrough.length > 0}
					<span class="text-muted-foreground">{i18n.t('vms.usbPassthrough')}</span>
					<span>{i18n.t(newUsbPassthrough.length === 1 ? 'vms.deviceCountOne' : 'vms.deviceCountMany', { count: newUsbPassthrough.length })}</span>
				{/if}
				{#if newDescription}
					<span class="text-muted-foreground">{i18n.t('vms.description')}</span>
					<span>{newDescription}</span>
				{/if}
				{#if newAutostart}
					<span class="text-muted-foreground">{i18n.t('vms.autostart')}</span>
					<span>{i18n.t('vms.yes')}</span>
				{/if}
			</div>
			<div class="flex gap-2">
				<Button variant="secondary" size="sm" onclick={() => view.wizardStep = 5}>← {i18n.t('common.back')}</Button>
				<Button size="sm" onclick={create}>{i18n.t('vms.createVm')}</Button>
			</div>
			{/if}
		</CardContent>
	</Card>
{/if}

{#if loading}
	<p class="text-muted-foreground">{i18n.t('vms.loading')}</p>
{:else if vms.length === 0}
	<p class="text-muted-foreground">{i18n.t('vms.noVms')}</p>
{:else}
	<table class="w-full text-sm">
		<thead>
			<tr>
				<SortTh label={i18n.t('vms.name')} active={true} dir={view.sortDir} onclick={toggleSort} />
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('vms.resources')}</th>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('vms.status')}</th>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('vms.actions')}</th>
			</tr>
		</thead>
		<tbody>
			{#each sorted as vm}
				<tr class="border-b border-border cursor-pointer hover:bg-muted/30 transition-colors" onclick={() => toggle(vm.id)}>
					<td class="p-3">
						<span class="font-semibold">{vm.name}</span>
						{#if vm.autostart}
							<Badge variant="secondary" class="ml-2 text-[0.6rem]">{i18n.t('vms.autostartBadge')}</Badge>
						{/if}
						{#if lockedFsByVm.get(vm.name)}
							{@const blockingFs = lockedFsByVm.get(vm.name)!}
							<button
								type="button"
								onclick={(e) => { e.stopPropagation(); unlockBlockingFs(blockingFs); }}
								class="ml-2 inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[0.6rem] font-medium text-warning-foreground hover:bg-amber-500/25"
								title={i18n.t('vms.lockedFsTitle')}
							>
								<Lock size={10} />
								{i18n.t('vms.onFs', { fs: blockingFs })}
							</button>
						{/if}
						{#if vm.description}
							<span class="ml-2 text-xs text-muted-foreground">{vm.description}</span>
						{/if}
					</td>
					<td class="p-3 text-xs text-muted-foreground">
						{i18n.t('vms.vcpuCount', { count: vm.cpus })}
						&middot; {formatMemory(vm.memory_mib)}
						&middot; {i18n.t(vm.disks.length === 1 ? 'vms.diskCountOne' : 'vms.diskCountMany', { count: vm.disks.length })}
					</td>
					<td class="p-3">
						<Badge variant={vm.running ? 'default' : 'secondary'}>
							{i18n.t(vm.running ? 'vms.running' : 'vms.stopped')}
						</Badge>
						{#if vm.pid}
							<span class="ml-1 text-xs text-muted-foreground">PID {vm.pid}</span>
						{/if}
					</td>
					<td class="p-3" onclick={(e) => e.stopPropagation()}>
						<div class="flex gap-2">
							{#if vm.running}
								<Button variant="outline" size="xs" onclick={() => openConsole(vm, 'vnc')}>
									{i18n.t('vms.display')}
								</Button>
								<Button variant="outline" size="xs" onclick={() => openConsole(vm, 'serial')}>
									{i18n.t('vms.serial')}
								</Button>
								<Button variant="secondary" size="xs" onclick={() => stopVm(vm.id)} disabled={actionInProgress[vm.id]}>
									{i18n.t('vms.stop')}
								</Button>
								<Button variant="destructive" size="xs" onclick={() => killVm(vm.id)} disabled={actionInProgress[vm.id]}>
									{i18n.t('vms.kill')}
								</Button>
							{:else}
								<Button variant="default" size="xs" onclick={() => startVm(vm.id)} disabled={actionInProgress[vm.id]}>
									{i18n.t('vms.start')}
								</Button>
								<Button variant="destructive" size="xs" onclick={() => deleteVm(vm.id)}>
									{i18n.t('common.delete')}
								</Button>
							{/if}
						</div>
					</td>
				</tr>
				{#if view.expanded[vm.id]}
					<tr class="border-b border-border bg-secondary/20">
						<td colspan="4" class="px-4 py-4">
							<!-- Detail view tabs -->
							<div class="mb-4 flex border-b border-border">
								{#each ['general', 'system', 'storage', 'network', 'passthrough'] as tab}
									<button
										onclick={() => view.editTab = tab as typeof view.editTab}
										class="px-3 py-1.5 text-xs font-medium transition-colors capitalize border-b-2 -mb-px
											{view.editTab === tab
												? 'border-primary text-foreground'
												: 'border-transparent text-muted-foreground hover:text-foreground'}"
									>{i18n.t(EDIT_TAB_KEY[tab])}</button>
								{/each}
							</div>

							<div>
								<!-- General tab -->
								<!-- General tab -->
								{#if view.editTab === 'general'}
								<div class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
									<span class="text-muted-foreground">{i18n.t('vms.name')}</span>
									<span class="font-semibold">{vm.name}</span>
									<span class="text-muted-foreground">{i18n.t('vms.description')}</span>
									{#if !vm.running}
										<input type="text" value={vm.description ?? ''} placeholder={i18n.t('vms.optionalPlaceholder')}
											class="h-7 rounded-md border border-input bg-transparent px-2 text-sm"
											onchange={(e) => updateVmField(vm.id, 'description', (e.target as HTMLInputElement).value)} />
									{:else}
										<span>{vm.description || '—'}</span>
									{/if}
									<span class="text-muted-foreground">{i18n.t('vms.autostart')}</span>
									<span>{vm.autostart ? i18n.t('vms.yes') : i18n.t('vms.no')}
										{#if !vm.running}
											<Button variant="ghost" size="xs" class="ml-2" onclick={() => toggleAutostart(vm)}>
												{i18n.t(vm.autostart ? 'vms.disable' : 'vms.enable')}
											</Button>
										{/if}
									</span>
								</div>
								{#if vm.disks.length > 0}
									<div class="mt-3 flex flex-wrap gap-2">
										<Button size="xs" variant="outline" onclick={() => { view.snapshotVm = vm.id; snapshotName = ''; }}>{i18n.t('vms.snapshot')}</Button>
										{#if !vm.running}
											<Button size="xs" variant="outline" onclick={() => { view.cloneVm = vm.id; cloneName = ''; }}>{i18n.t('vms.clone')}</Button>
										{/if}
									</div>
								{/if}

								<!-- System tab -->
								{:else if view.editTab === 'system'}
								{#if vm.running}
									<div class="grid grid-cols-2 gap-x-8 gap-y-1 text-sm">
										<div><span class="text-muted-foreground">{i18n.t('vms.cpuLabel')}</span> {vm.cpus} core{vm.cpus !== 1 ? 's' : ''}{vm.cpu_model ? ` (${vm.cpu_model})` : ''}</div>
										<div><span class="text-muted-foreground">{i18n.t('vms.memoryLabel')}</span> {formatMemory(vm.memory_mib)}</div>
										<div><span class="text-muted-foreground">{i18n.t('vms.uefiLabel')}</span> {vm.uefi ? i18n.t('vms.yes') : i18n.t('vms.no')}</div>
										{#if vm.vga}<div><span class="text-muted-foreground">{i18n.t('vms.vgaLabel')}</span> {vm.vga}</div>{/if}
										{#if vm.machine_type}<div><span class="text-muted-foreground">{i18n.t('vms.machineLabel')}</span> {vm.machine_type}</div>{/if}
									</div>
								{:else}
									<div class="grid grid-cols-2 gap-4 text-sm">
										<div>
											<span class="text-xs text-muted-foreground">{i18n.t('vms.cpuCores')}</span>
											<input type="number" value={vm.cpus} min={1} max={64}
												class="mt-0.5 h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
												onchange={(e) => updateVmField(vm.id, 'cpus', parseInt((e.target as HTMLInputElement).value))} />
										</div>
										<div>
											<span class="text-xs text-muted-foreground">{i18n.t('vms.memoryMib')}</span>
											<input type="number" value={vm.memory_mib} min={128} step={128}
												class="mt-0.5 h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
												onchange={(e) => updateVmField(vm.id, 'memory_mib', parseInt((e.target as HTMLInputElement).value))} />
										</div>
										<div>
											<span class="text-xs text-muted-foreground">{i18n.t('vms.cpuModel')}</span>
											<select value={vm.cpu_model ?? 'host'}
												class="mt-0.5 h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
												onchange={(e) => updateVmField(vm.id, 'cpu_model', (e.target as HTMLSelectElement).value)}>
												<option value="host">{i18n.t('vms.cpuModelHost')}</option>
												<option value="max">{i18n.t('vms.cpuModelMax')}</option>
												<option value="qemu64">{i18n.t('vms.cpuModelQemu64')}</option>
											</select>
										</div>
										<div>
											<span class="text-xs text-muted-foreground">{i18n.t('vms.machineType')}</span>
											<select value={vm.machine_type ?? 'q35'}
												class="mt-0.5 h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
												onchange={(e) => updateVmField(vm.id, 'machine_type', (e.target as HTMLSelectElement).value)}>
												<option value="q35">{i18n.t('vms.machineQ35')}</option>
												<option value="i440fx">{i18n.t('vms.machineI440fx')}</option>
											</select>
										</div>
										<div>
											<span class="text-xs text-muted-foreground">{i18n.t('vms.vgaType')}</span>
											<select value={vm.vga ?? 'virtio'}
												class="mt-0.5 h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
												onchange={(e) => updateVmField(vm.id, 'vga', (e.target as HTMLSelectElement).value)}>
												<option value="virtio">{i18n.t('vms.vgaVirtio')}</option>
												<option value="qxl">{i18n.t('vms.vgaQxl')}</option>
												<option value="std">{i18n.t('vms.vgaStd')}</option>
												<option value="none">{i18n.t('vms.none')}</option>
											</select>
										</div>
										<div>
											<span class="text-xs text-muted-foreground">{i18n.t('vms.extraQemuArgs')}</span>
											<input type="text" value={vm.extra_args?.join(' ') ?? ''} placeholder="-device usb-tablet"
												class="mt-0.5 h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs font-mono"
												onchange={(e) => {
													const val = (e.target as HTMLInputElement).value.trim();
													updateVmField(vm.id, 'extra_args', val ? val.split(/\s+/) : []);
												}} />
										</div>
									</div>
								{/if}

								<!-- Storage tab -->
								{:else if view.editTab === 'storage'}
								<div class="mb-3">
									<div class="grid grid-cols-2 gap-4 text-sm mb-3">
										<div>
											<span class="text-xs text-muted-foreground">{i18n.t('vms.bootOrder')}</span>
											{#if !vm.running}
												<select value={vm.boot_order}
													class="mt-0.5 h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
													onchange={(e) => updateVmField(vm.id, 'boot_order', (e.target as HTMLSelectElement).value)}>
													<option value="disk">{i18n.t('vms.bootOrderDisk')}</option>
													<option value="cdrom">{i18n.t('vms.bootOrderCdrom')}</option>
													<option value="network">{i18n.t('vms.bootOrderNetwork')}</option>
												</select>
											{:else}
												<div class="mt-0.5 text-sm">{vm.boot_order}</div>
											{/if}
										</div>
										<div>
											<span class="text-xs text-muted-foreground">{i18n.t('vms.cdromIsos')}</span>
											{#if !vm.running}
												{@const currentCdroms = vm.cdroms ?? (vm.boot_iso ? [vm.boot_iso] : [])}
												{@const rows = [...currentCdroms, ...Array(view.pendingCdromRows[vm.id] ?? 0).fill('')]}
												{#each rows as iso, i (i)}
													<div class="mt-0.5 flex items-center gap-1">
														<select value={iso}
															class="h-8 flex-1 rounded-md border border-input bg-transparent px-2 text-xs"
															onchange={(e) => {
																const next = [...rows];
																next[i] = (e.target as HTMLSelectElement).value;
																// The pick is now persisted into cdroms; clear the
																// local empty rows so we don't double-render them.
																view.pendingCdromRows[vm.id] = 0;
																updateVmField(vm.id, 'cdroms', next.filter(Boolean));
															}}>
															<option value="">{i18n.t('vms.none')}</option>
															{#each imageFiles as img}
																<option value={img.path}>{img.name}</option>
															{/each}
														</select>
														<Button size="xs" variant="outline"
															onclick={() => {
																if (i < currentCdroms.length) {
																	updateVmField(vm.id, 'cdroms', currentCdroms.filter((_, idx) => idx !== i));
																} else {
																	// A still-empty pending row — drop it locally, no save.
																	view.pendingCdromRows[vm.id] = Math.max(0, (view.pendingCdromRows[vm.id] ?? 0) - 1);
																}
															}}>×</Button>
													</div>
												{/each}
												<Button size="xs" variant="outline" class="mt-1"
													onclick={() => view.pendingCdromRows[vm.id] = (view.pendingCdromRows[vm.id] ?? 0) + 1}>{i18n.t('vms.addIso')}</Button>
											{:else}
												{@const cdroms = vm.cdroms ?? (vm.boot_iso ? [vm.boot_iso] : [])}
												{#if cdroms.length === 0}
													<div class="mt-0.5 text-xs font-mono">{i18n.t('vms.none')}</div>
												{:else}
													{#each cdroms as iso}
														<div class="mt-0.5 text-xs font-mono">{iso}</div>
													{/each}
												{/if}
											{/if}
										</div>
									</div>
								</div>

								<!-- Disks -->
								<div>
									<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('vms.disks')}</h4>
									{#if vm.disks.length === 0}
										<p class="text-xs text-muted-foreground">{i18n.t('vms.noDisksAttached')}</p>
									{:else}
										<div class="space-y-1">
											{#each vm.disks as disk, i}
												{@const sv = blockSubvolumes.find(s => disk.source ? `${s.path}/vol.img` === disk.source : s.block_device === disk.path || `${s.path}/vol.img` === disk.path)}
												<div class="flex flex-wrap items-center gap-3 rounded bg-secondary/50 px-2 py-1.5">
													<span class="font-mono text-xs font-semibold">{i18n.t('vms.diskIndex', { index: i })}</span>
													{#if sv}
														<span class="text-xs">{sv.filesystem}/{sv.name}</span>
														{#if diskInventoryReady && otherDiskConsumers(diskUsage(sv), vm.name).length > 0}
															<details class="text-xs text-warning-foreground">
																<summary class="cursor-pointer">{i18n.t('vms.alsoUsedElsewhere', { count: otherDiskConsumers(diskUsage(sv), vm.name).length })}</summary>
																<ul class="mt-1 max-w-lg list-disc space-y-1 pl-4 text-muted-foreground">{#each otherDiskConsumers(diskUsage(sv), vm.name) as consumer}<li class="break-words [overflow-wrap:anywhere]">{consumer}</li>{/each}</ul>
															</details>
														{/if}
														<span class="text-xs text-muted-foreground">{disk.path}</span>
														{#if sv.volsize_bytes}
															<span class="text-xs text-muted-foreground">{formatFixed(sv.volsize_bytes / 1073741824, 0)} GiB</span>
														{/if}
													{:else}
														<span class="text-xs text-muted-foreground">{disk.path}</span>
													{/if}
													<Badge variant="secondary" class="text-[0.6rem]">{disk.interface}</Badge>
													{#if disk.readonly}
														<Badge variant="secondary" class="text-[0.6rem]">readonly</Badge>
													{/if}
													{#if disk.cache}
														<Badge variant="secondary" class="text-[0.6rem]">cache={disk.cache}</Badge>
													{/if}
													{#if disk.discard}
														<Badge variant="secondary" class="text-[0.6rem]">discard={disk.discard}</Badge>
													{/if}
													{#if !vm.running}
														<div class="ml-auto flex items-center gap-1">
															{#if sv && view.resizingDisk === `${vm.id}:${i}`}
																<Input
																	type="number"
																	bind:value={diskResizeValue}
																	class="h-7 w-24 text-xs"
																	placeholder="GiB"
																	min="1"
																	onkeydown={(e) => { if (e.key === 'Enter') resizeDisk(sv); if (e.key === 'Escape') { view.resizingDisk = null; diskResizeValue = ''; } }} />
																<Button variant="outline" size="xs" onclick={() => resizeDisk(sv)}>{i18n.t('common.save')}</Button>
																<Button variant="ghost" size="xs" onclick={() => { view.resizingDisk = null; diskResizeValue = ''; }}>{i18n.t('common.cancel')}</Button>
															{:else}
																{#if sv}
																	<Button variant="ghost" size="xs" onclick={() => { view.resizingDisk = `${vm.id}:${i}`; diskResizeValue = sv.volsize_bytes ? (sv.volsize_bytes / 1073741824).toFixed(0) : ''; }}>
																		{i18n.t('vms.resize')}
																	</Button>
																{/if}
																<Button variant="ghost" size="xs" class="text-destructive-foreground hover:text-destructive-foreground" onclick={() => detachDisk(vm, i)}>
																	{i18n.t('vms.detach')}
																</Button>
															{/if}
														</div>
													{/if}
												</div>
											{/each}
										</div>
									{/if}
									{#if !vm.running}
										{@const attachedPaths = new Set(vm.disks.map(d => d.path))}
										{@const available = freeDisks.filter(s => s.block_device && !attachedPaths.has(s.block_device))}
											{#if !diskInventoryReady}<p class="text-xs text-destructive-foreground">{i18n.t('vms.diskUsageUnverified')}</p>{/if}
										<Button variant="outline" size="xs" class="mt-2" onclick={async () => { await loadFilesystems(); view.createDiskVm = vm.id; extraDiskFs = filesystems.find(f => f.mounted)?.name ?? ''; extraDiskName = `${vm.name}-data`; extraDiskSize = 10; }}>{i18n.t('vms.createNewDisk')}</Button>
										{#if view.createDiskVm === vm.id}
											<div class="mt-2 flex flex-wrap items-center gap-2">
												<select aria-label={i18n.t('vms.ariaNewDiskFs')} bind:value={extraDiskFs} class="rounded-md border border-input bg-transparent px-2 py-1 text-xs">{#each filesystems.filter(f => f.mounted) as fs}<option value={fs.name}>{fs.name}</option>{/each}</select>
												<Input aria-label={i18n.t('vms.ariaNewDiskName')} bind:value={extraDiskName} placeholder={i18n.t('vms.diskNamePlaceholder')} class="w-48" />
												<Input aria-label={i18n.t('vms.ariaNewDiskSize')} type="number" min="1" bind:value={extraDiskSize} class="w-24" /><span class="text-xs">GiB</span>
												<Button size="xs" disabled={creatingExtraDisk || !validNewVmDisk(extraDiskFs, extraDiskName, extraDiskSize)} onclick={() => createExtraDisk(vm)}>{i18n.t('vms.createAndAttach')}</Button>
												<Button size="xs" variant="ghost" disabled={creatingExtraDisk} onclick={() => view.createDiskVm = null}>{i18n.t('common.cancel')}</Button>
											</div>
										{/if}
											{#if available.length > 0}
												<p class="mt-3 text-xs text-warning-foreground">{i18n.t('vms.existingDisksWarning')}</p>
											<div class="mt-2 flex items-center gap-2">
												<select
													id="attach-disk-{vm.id}"
													class="h-7 rounded-md border border-input bg-transparent px-2 text-xs"
												>
													{#each available as sv}
														<option value={sv.block_device}>{sv.filesystem}/{sv.name} ({sv.block_device})</option>
													{/each}
												</select>
												<Button variant="outline" size="xs" onclick={() => {
													const sel = document.getElementById(`attach-disk-${vm.id}`) as HTMLSelectElement;
													if (sel?.value) attachDisk(vm.id, vm.disks, sel.value);
												}}>
													{i18n.t('vms.attachDisk')}
												</Button>
											</div>
											{:else if diskInventoryReady}
												<p class="mt-2 text-xs text-muted-foreground">{i18n.t('vms.noUnusedDisks')}</p>
											{/if}
											{#if diskInventoryReady}
												<UnavailableVmDisks candidates={blockSubvolumes.filter(s => !attachedPaths.has(s.block_device ?? '') && diskUsage(s).length > 0).map(subvolume => ({ subvolume, consumers: diskUsage(subvolume) }))} />
											{/if}
									{/if}
								</div>

								<!-- Network tab -->
								{:else if view.editTab === 'network'}
								<div>
									<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('vms.networks')}</h4>
									{#if vm.networks.length === 0}
										<p class="text-xs text-muted-foreground">{i18n.t('vms.noNetworkInterfaces')}</p>
									{:else}
										<div class="space-y-1">
											{#each vm.networks as net, i}
												<div class="flex items-center gap-3 rounded bg-secondary/50 px-2 py-1.5">
													<span class="font-mono text-xs font-semibold">{i18n.t('vms.nicIndex', { index: i })}</span>
													{#if vm.running}
														<Badge variant="secondary" class="text-[0.6rem]">{net.mode}</Badge>
														{#if net.bridge}
															<span class="text-xs text-muted-foreground">{i18n.t('vms.bridgeLabel', { name: net.bridge })}</span>
														{/if}
													{:else}
														<select
															class="h-7 rounded-md border border-input bg-transparent px-2 text-xs"
															value={net.mode}
															onchange={(e) => updateNic(vm, i, { mode: (e.currentTarget as HTMLSelectElement).value })}
														>
															<option value="user">{i18n.t('vms.netModeUser')}</option>
															<option value="bridge">{i18n.t('vms.netModeBridge')}</option>
														</select>
														{#if net.mode === 'bridge'}
															{#if networkState && networkState.config.bridges.length > 0}
																<select
																	class="h-7 rounded-md border border-input bg-transparent px-2 text-xs"
																	value={net.bridge ?? networkState.config.bridges[0].name}
																	onchange={(e) => updateNic(vm, i, { bridge: (e.currentTarget as HTMLSelectElement).value })}
																>
																	{#each networkState.config.bridges as br}
																		<option value={br.name}>{br.name}</option>
																	{/each}
																</select>
															{:else}
																<span class="text-xs text-destructive-foreground">{i18n.t('vms.noBridgesShort')}</span>
															{/if}
														{/if}
													{/if}
													{#if net.mac}
														<span class="font-mono text-xs text-muted-foreground">{net.mac}</span>
													{/if}
													{#if !vm.running}
														<Button variant="ghost" size="xs" class="ml-auto text-destructive-foreground hover:text-destructive-foreground" onclick={() => removeNic(vm, i)}>
															{i18n.t('common.remove')}
														</Button>
													{/if}
												</div>
											{/each}
										</div>
									{/if}
									{#if !vm.running}
										<Button size="xs" variant="outline" class="mt-2" onclick={() => addNic(vm)}>{i18n.t('vms.addNic')}</Button>
									{/if}
								</div>

								<!-- Passthrough tab -->
								{:else if view.editTab === 'passthrough'}
								<div>
									<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('vms.pciPassthrough')}</h4>
									{#if vm.passthrough_devices.length === 0}
										<p class="text-xs text-muted-foreground">{i18n.t('vms.noDevicesAssigned')}</p>
									{:else}
										<div class="space-y-1">
											{#each vm.passthrough_devices as dev}
												<div class="flex items-center gap-3 rounded bg-secondary/50 px-2 py-1.5">
													<span class="font-mono text-xs">{dev.address}</span>
													{#if dev.label}
														<span class="text-xs text-muted-foreground truncate">{dev.label}</span>
													{/if}
													{#if !vm.running}
														<Button variant="destructive" size="xs" onclick={() => removePassthroughDevice(vm.id, dev.address)}>{i18n.t('common.remove')}</Button>
													{/if}
												</div>
											{/each}
										</div>
									{/if}
									{#if !vm.running && availablePciDevices.length > 0}
										{#if view.editPtVm === vm.id}
											<div class="mt-2 max-h-32 overflow-y-auto rounded border p-2 space-y-1">
												{#each availablePciDevices as dev}
													<div class="flex items-center gap-2 text-xs hover:bg-muted/30 rounded p-1">
														<Button size="xs" variant="outline" onclick={() => { addPassthroughDevice(vm.id, dev.address); view.editPtVm = null; }}>{i18n.t('vms.add')}</Button>
														<span class="font-mono">{dev.address}</span>
														<span class="text-muted-foreground truncate">{dev.description}</span>
													</div>
												{/each}
											</div>
											<Button size="xs" variant="ghost" class="mt-1" onclick={() => view.editPtVm = null}>{i18n.t('common.cancel')}</Button>
										{:else}
											<Button size="xs" variant="outline" class="mt-2" onclick={() => view.editPtVm = vm.id}>{i18n.t('vms.addDevice')}</Button>
										{/if}
									{/if}
								</div>

								<div class="mt-4">
									<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('vms.usbPassthrough')}</h4>
									{#if !vm.usb_devices || vm.usb_devices.length === 0}
										<p class="text-xs text-muted-foreground">{i18n.t('vms.noDevicesAssigned')}</p>
									{:else}
										<div class="space-y-1">
											{#each vm.usb_devices as dev}
												<div class="flex items-center gap-3 rounded bg-secondary/50 px-2 py-1.5">
													<span class="font-mono text-xs">{dev.vendor_id}:{dev.product_id}</span>
													{#if dev.label}
														<span class="text-xs text-muted-foreground truncate">{dev.label}</span>
													{/if}
													{#if !vm.running}
														<Button variant="destructive" size="xs" onclick={() => removeUsbDevice(vm.id, dev.vendor_id, dev.product_id)}>{i18n.t('common.remove')}</Button>
													{/if}
												</div>
											{/each}
										</div>
									{/if}
									{#if !vm.running}
										{@const assignedKeys = new Set((vm.usb_devices ?? []).map(d => `${d.vendor_id}:${d.product_id}`))}
										{@const availableUsb = usbDevices.filter(d => !assignedKeys.has(`${d.vendor_id}:${d.product_id}`))}
										{#if availableUsb.length > 0}
											{#if view.editUsbVm === vm.id}
												<div class="mt-2 max-h-32 overflow-y-auto rounded border p-2 space-y-1">
													{#each availableUsb as dev}
														<div class="flex items-center gap-2 text-xs hover:bg-muted/30 rounded p-1">
															<Button size="xs" variant="outline" onclick={() => { addUsbDevice(vm.id, dev.vendor_id, dev.product_id); view.editUsbVm = null; }}>{i18n.t('vms.add')}</Button>
															<span class="font-mono">{dev.vendor_id}:{dev.product_id}</span>
															<span class="text-muted-foreground truncate">{dev.description}</span>
														</div>
													{/each}
												</div>
												<Button size="xs" variant="ghost" class="mt-1" onclick={() => view.editUsbVm = null}>{i18n.t('common.cancel')}</Button>
											{:else}
												<Button size="xs" variant="outline" class="mt-2" onclick={() => view.editUsbVm = vm.id}>{i18n.t('vms.addDevice')}</Button>
											{/if}
										{/if}
									{/if}
								</div>

								{/if}

								<!-- Inline snapshot form -->
								{#if view.snapshotVm === vm.id}
									<div class="mt-3 rounded border p-3 max-w-sm">
										<Label class="text-xs">{i18n.t('vms.snapshotName')}</Label>
										<div class="flex gap-2 mt-1">
											<Input bind:value={snapshotName} placeholder={i18n.t('vms.snapshotNameExample')} class="h-8 text-xs" />
											<Button size="xs" onclick={snapshotVmAction} disabled={!snapshotName}>{i18n.t('common.create')}</Button>
											<Button size="xs" variant="ghost" onclick={() => view.snapshotVm = null}>{i18n.t('common.cancel')}</Button>
										</div>
										<span class="mt-1 block text-xs text-muted-foreground">
											{i18n.t(vm.running ? 'vms.snapshotRunningHint' : 'vms.snapshotStoppedHint')}
										</span>
									</div>
								{/if}

								<!-- Inline clone form -->
								{#if view.cloneVm === vm.id}
									<div class="mt-3 rounded border p-3 max-w-sm">
										<Label class="text-xs">{i18n.t('vms.cloneName')}</Label>
										<div class="flex gap-2 mt-1">
											<Input bind:value={cloneName} placeholder={i18n.t('vms.cloneNameExample')} class="h-8 text-xs" />
											<Button size="xs" onclick={cloneVmAction} disabled={!cloneName}>{i18n.t('vms.clone')}</Button>
											<Button size="xs" variant="ghost" onclick={() => view.cloneVm = null}>{i18n.t('common.cancel')}</Button>
										</div>
										<span class="mt-1 block text-xs text-muted-foreground">
											{i18n.t('vms.cloneHint')}
										</span>
									</div>
								{/if}
							</div>
						</td>
					</tr>
				{/if}
			{/each}
		</tbody>
	</table>
{/if}

<!-- Disk-Image Import Modal -->
{#if view.importOpen}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
		<div class="flex flex-col w-[90vw] max-w-3xl max-h-[85vh] rounded-lg border border-border bg-card shadow-2xl">
			<div class="flex items-center justify-between px-4 py-2 border-b border-border">
				<span class="text-sm font-semibold">{i18n.t('vms.importTitle')}</span>
				<Button variant="ghost" size="xs" onclick={closeImportModal} disabled={importBusy}>
					{i18n.t('common.close')}
				</Button>
			</div>
			<div class="flex-1 overflow-auto px-4 py-3 space-y-3">
				<div>
					<div class="flex items-center justify-between">
						<Label class="text-xs">{i18n.t('vms.sourceImage')}</Label>
						{#if !noImagesSubvolume}
							<Button
								size="xs"
								variant="outline"
								disabled={uploading || importBusy}
								onclick={() => document.getElementById('import-modal-file-upload')?.click()}
							>
								{uploading ? i18n.t('vms.uploading') : i18n.t('vms.uploadNew')}
							</Button>
							<input
								id="import-modal-file-upload"
								type="file"
								accept=".iso,.qcow2,.img,.raw,.vdi,.vmdk,.xz,.gz,.bz2"
								class="hidden"
								onchange={uploadImage}
								disabled={uploading}
							/>
						{/if}
					</div>
					<p class="mt-1 text-xs text-muted-foreground">
						{i18n.t('vms.importAccepts', { formats: IMPORT_FORMATS_HINT })}
					</p>
					{#if noImagesSubvolume && filesystems.length > 0}
						<div class="mt-1 rounded border border-dashed border-muted-foreground/30 p-3 text-xs text-muted-foreground">
							<p class="mb-2">{i18n.t('vms.noImageStorageUpload', { path: 'vms/images' })}</p>
							<div class="flex gap-2 items-center">
								{#each filesystems as fs}
									<Button size="xs" variant="outline" onclick={() => createImagesSubvolume(fs.name)}>
										{i18n.t('vms.createOn', { name: fs.name })}
									</Button>
								{/each}
							</div>
						</div>
					{:else if importableImages.length === 0}
						<p class="mt-1 text-xs text-muted-foreground">
							{i18n.t('vms.noDiskImagesYet')}
						</p>
					{:else}
						<select
							bind:value={importImageKey}
							disabled={importBusy}
							class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
						>
							<option value="">{i18n.t('vms.selectImagePlaceholder')}</option>
							{#each importableImages as img}
								<option value={`${img.filesystem}/${img.name}`}>
									{img.name} ({img.filesystem}, {formatSize(img.size_bytes)})
								</option>
							{/each}
						</select>
					{/if}
					{#if uploading}
						<div class="mt-2 flex items-center gap-2">
							<div class="h-2 flex-1 rounded-full bg-muted overflow-hidden">
								<div class="h-full bg-primary transition-all" style="width: {uploadProgress}%"></div>
							</div>
							<span class="text-xs text-muted-foreground w-10 text-right">{uploadProgress}%</span>
						</div>
					{/if}
					{#if importInfoLoading}
						<p class="mt-1 text-xs text-muted-foreground">{i18n.t('vms.readingMetadata')}</p>
					{:else if importInfoError}
						<p class="mt-1 text-xs text-destructive-foreground">{importInfoError}</p>
					{:else if importInfo}
						{#if importInfo.compression}
							<p class="mt-1 text-xs text-muted-foreground">
								{i18n.t('vms.imageInfoCompressed', {
									format: importInfo.format,
									compression: importInfo.compression ?? '',
									disk: formatSize(importInfo.actual_size),
								})}
							</p>
						{:else}
							<p class="mt-1 text-xs text-muted-foreground">
								{i18n.t('vms.imageInfo', {
									format: importInfo.format,
									size: formatSize(importInfo.virtual_size),
									disk: formatSize(importInfo.actual_size),
								})}
							</p>
						{/if}
					{/if}
				</div>

				<div>
					<div class="flex items-center justify-between">
						<Label class="text-xs">{i18n.t('vms.targetBlockSubvolume')}</Label>
						<div class="flex rounded-md overflow-hidden border border-input text-xs">
							<button
								type="button"
								class="px-2 py-0.5 transition-colors {importTargetMode === 'existing' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}"
								onclick={() => (importTargetMode = 'existing')}
								disabled={importBusy || importCreating}
							>{i18n.t('vms.modeExisting')}</button>
							<button
								type="button"
								class="px-2 py-0.5 transition-colors {importTargetMode === 'create' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}"
								onclick={() => (importTargetMode = 'create')}
								disabled={importBusy || importCreating}
							>{i18n.t('vms.modeCreate')}</button>
						</div>
					</div>
					{#if importTargetMode === 'existing'}
						{#if blockSubvolumes.length === 0}
							<p class="mt-1 text-xs text-muted-foreground">
								{i18n.t('vms.noBlockSubvolumes')}
							</p>
						{:else}
							<select
								bind:value={importTargetKey}
								disabled={importBusy}
								class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
							>
								<option value="">{i18n.t('vms.selectTargetPlaceholder')}</option>
								{#each blockSubvolumes as sv}
									{@const tooSmall = !!importInfo && !!sv.volsize_bytes && sv.volsize_bytes < importInfo.virtual_size}
									<option value={`${sv.filesystem}/${sv.name}`} disabled={tooSmall}>
										{sv.filesystem}/{sv.name}
										({sv.volsize_bytes ? formatSize(sv.volsize_bytes) : '—'}, {sv.block_device})
										{tooSmall ? i18n.t('vms.tooSmall') : ''}
									</option>
								{/each}
							</select>
							<p class="mt-1 text-xs text-muted-foreground">
								{i18n.t('vms.overwriteWarning')}
							</p>
						{/if}
					{:else}
						<div class="grid grid-cols-3 gap-2 mt-1">
							<div class="col-span-1">
								<Label class="text-[0.65rem] text-muted-foreground uppercase tracking-wide">{i18n.t('vms.filesystem')}</Label>
								<select
									bind:value={importNewSvFs}
									disabled={importBusy || importCreating}
									class="mt-0.5 h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
								>
									{#each filesystems as fs}
										<option value={fs.name}>{fs.name}</option>
									{/each}
								</select>
							</div>
							<div class="col-span-1">
								<Label class="text-[0.65rem] text-muted-foreground uppercase tracking-wide">{i18n.t('vms.name')}</Label>
								<Input
									bind:value={importNewSvName}
									disabled={importBusy || importCreating}
									placeholder={i18n.t('vms.diskNameExample')}
									class="mt-0.5 h-9 text-sm"
								/>
							</div>
							<div class="col-span-1">
								<Label class="text-[0.65rem] text-muted-foreground uppercase tracking-wide">{i18n.t('vms.sizeGib')}</Label>
								<Input
									type="number"
									min={1}
									value={importNewSvSize}
									disabled={importBusy || importCreating}
									oninput={(e) => {
										importSvSizeTouched = true;
										importNewSvSize = parseInt((e.target as HTMLInputElement).value, 10) || 0;
									}}
									class="mt-0.5 h-9 text-sm"
								/>
							</div>
						</div>
						<p class="mt-1 text-xs text-muted-foreground">
							{#if importInfo && importInfo.virtual_size > 0}
								{i18n.t('vms.sizePrefilled', { size: Math.ceil(importInfo.virtual_size / (1024 * 1024 * 1024)) })}
							{:else if importInfo && importInfo.compression}
								{i18n.t('vms.sizeCompressed')}
							{:else}
								{i18n.t('vms.pickImageForSize')}
							{/if}
						</p>
					{/if}
				</div>

				{#if importProgress !== null || importLog.length > 0}
					<div>
						<div class="flex items-center gap-2 mb-1">
							{#if importBusy}
								<div class="h-3 w-3 animate-spin rounded-full border-2 border-muted border-t-primary"></div>
							{:else if importError}
								<div class="h-3 w-3 rounded-full bg-destructive"></div>
							{:else if importDone}
								<div class="h-3 w-3 rounded-full bg-green-500"></div>
							{/if}
							<span class="text-xs font-medium">
								{i18n.t(importDone ? 'vms.importComplete' : importError ? 'vms.importFailed' : 'vms.importing')}
							</span>
							{#if importProgress !== null}
								<span class="text-xs text-muted-foreground ml-auto font-mono">{formatFixed(importProgress, 1)}%</span>
							{/if}
						</div>
						<div class="h-2 rounded-full bg-muted overflow-hidden">
							<div
								class="h-full transition-all {importError ? 'bg-destructive' : 'bg-primary'}"
								style="width: {importProgress ?? 0}%"
							></div>
						</div>
						{#if importLog.length > 0}
							<pre
								class="mt-2 max-h-40 overflow-auto rounded border border-border bg-[#0f1117] p-2 text-xs font-mono text-success-foreground whitespace-pre-wrap"
							>{importLog.join('\n')}</pre>
						{/if}
					</div>
				{/if}
			</div>
			<div class="flex items-center justify-end gap-2 px-4 py-2 border-t border-border">
				{#if !importBusy && !importDone}
					<Button variant="ghost" size="sm" onclick={closeImportModal} disabled={importCreating}>{i18n.t('common.cancel')}</Button>
					{@const targetReady = importTargetMode === 'existing'
						? !!importTargetKey
						: !!importNewSvFs && !!importNewSvName && importNewSvSize > 0}
					<Button
						size="sm"
						onclick={startImport}
						disabled={!importImageKey || !targetReady || !importInfo || importInfoLoading || importCreating}
					>
						{i18n.t(importCreating ? 'vms.creatingSubvolume' : importTargetMode === 'create' ? 'vms.createAndImport' : 'vms.startImport')}
					</Button>
				{:else if importDone}
					<Button size="sm" onclick={closeImportModal}>{i18n.t('vms.done')}</Button>
				{/if}
			</div>
		</div>
	</div>
{/if}

<!-- Console Modal -->
{#if view.consoleVm}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
		<div class="flex flex-col w-[90vw] max-w-4xl h-[70vh] rounded-lg border border-border bg-[#0f1117] shadow-2xl">
			<div class="flex items-center justify-between px-4 py-2 border-b border-border">
				<div class="flex items-center gap-3">
					<span class="text-sm font-semibold text-white">{view.consoleVm.name}</span>
					<div class="flex rounded-md overflow-hidden border border-white/20">
						<button
							class="px-2 py-0.5 text-xs transition-colors {view.consoleMode === 'vnc' ? 'bg-white/20 text-white' : 'text-white/50 hover:text-white/80'}"
							onclick={() => switchConsoleMode('vnc')}
						>{i18n.t('vms.display')}</button>
						<button
							class="px-2 py-0.5 text-xs transition-colors {view.consoleMode === 'serial' ? 'bg-white/20 text-white' : 'text-white/50 hover:text-white/80'}"
							onclick={() => switchConsoleMode('serial')}
						>{i18n.t('vms.serial')}</button>
					</div>
				</div>
				<Button variant="ghost" size="xs" onclick={closeConsole} class="text-white hover:text-white/80">
					{i18n.t('common.close')}
				</Button>
			</div>
			{#if view.consoleMode === 'serial'}
				<div class="flex-1 p-2 overflow-hidden relative" bind:this={consoleEl}>
					<div class="absolute bottom-3 right-4 text-xs text-white/30 pointer-events-none">
						{i18n.t('vms.serialHint')}
					</div>
				</div>
			{:else}
				<div class="flex-1 overflow-hidden" bind:this={vncEl}></div>
			{/if}
		</div>
	</div>
{/if}
