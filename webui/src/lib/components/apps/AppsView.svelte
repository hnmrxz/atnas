<script lang="ts">
	/**
	 * The application centre — ONE implementation, two hosts.
	 *
	 * Route mode: `src/routes/apps/+page.svelte` builds the host from the URL and
	 * mounts this component. Window mode: the desktop's `WindowFrame` provides
	 * `APP_HOST_CONTEXT` and mounts the same component with an explicit `initial`.
	 * That split is DESKTOP.md R2 C4, and it is why this file reads no
	 * `window.location.search` of its own: the query belongs to the browser tab,
	 * not to a window, so two instances would fight over it. The adapter owns the
	 * URL; this view only consumes `host.initial`.
	 *
	 * The product change (R2-05) is that this is an APP CENTRE, not an admin page:
	 *
	 *   - the catalogue comes first — installed apps pinned as cards, then the
	 *     official-template gallery grouped by category;
	 *   - clicking an app opens a DETAIL DRAWER over the grid instead of navigating
	 *     away, so the operator keeps their place;
	 *   - installing is a WIZARD (source → configure → review → progress) instead of
	 *     one long form, with the review step showing what will be exposed and
	 *     where data will live BEFORE anything is created.
	 *
	 * What did NOT change is the engine contract, on purpose (APP-STORE.md's first
	 * design rule: no second installer). The wizard's final step calls exactly the
	 * RPCs the old page called — `apps.compose.install` for both the compose editor
	 * and the template one-click path (via `apps.template.install`, which the
	 * engine routes through the same compose deploy), `apps.update` for edits — and
	 * per-app storage provisioning still goes through `$lib/app-provisioning`, the
	 * same pure module with the same validators.
	 */
	import { getContext, onDestroy, onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { getClient } from '$lib/client';
	import { withToast, success, errorMessage } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		APP_HOST_CONTEXT,
		routeHost,
		type AppHostContext
	} from '$lib/components/desktop/context';
	import { pickAppHost } from './host-mode';
	import {
		appCardId,
		closeWizard,
		createAppsViewState,
		dataLocations,
		installedStrip,
		mergeDeployLine,
		openWizard,
		wizardBack,
		wizardBusy,
		wizardCanAdvance,
		wizardFinish,
		wizardNext,
		wizardStartProgress,
		wizardStepIndex,
		wizardStepLabelKey,
		wizardSteps,
		wizardTemplateId,
		type InstallSource
	} from '$lib/apps-view-state';
	import {
		PARAM_ERROR_KEYS,
		hardwareAccelKey,
		isUpdatableFromTemplate,
		loadTemplateLibrary,
		localized,
		normalizeTemplateDetail,
		renderComposePreview,
		seedParamValues,
		serializeTemplateParams,
		suggestInstanceName,
		summarizeTemplatePorts,
		summarizeTemplateVolumes,
		unresolvedComposePlaceholders,
		validateTemplateParams,
		type AppTemplate,
		type AppTemplateDetail,
		type ParamValue,
		type ParamValues,
		type TemplateInstallRecord,
		type TemplateLibraryState,
		type TemplateLibraryUnavailableReason
	} from '$lib/app-templates';
	import {
		MAX_QUOTA_GIB,
		deriveSubvolumeName,
		emptyProvisioningDraft,
		hasProvisioningErrors,
		installToast,
		provisioningBody,
		provisioningErrors,
		provisioningSummary,
		type ProvisioningDraft
	} from '$lib/app-provisioning';
	import TemplateGallery from './TemplateGallery.svelte';
	import DeployActivity from './DeployActivity.svelte';
	import { deployOnly, summarize, type DeployJob } from '$lib/app-deploy-activity';
	import AppDetailDrawer from './AppDetailDrawer.svelte';
	import type {
		AppsStatus,
		App,
		AppIngress,
		AppConfig,
		AppContainer,
		ImageInspectResult,
		AppStats,
		MappedPort,
		PruneResult,
		SubPathRecipe,
		NetworkSummary,
		ManagedNetwork,
		NetworkState,
		ComposeStartupEntry,
		RegistryCredential
	} from '$lib/types';
	import type { Filesystem, FsDependents } from '$lib/types';
	import { formatBytes, formatFixed } from '$lib/format';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Card, CardContent } from '$lib/components/ui/card';
	import * as Dialog from '$lib/components/ui/dialog';
	import CodeEditor from '$lib/components/CodeEditor.svelte';
	import PathPicker from '$lib/components/PathPicker.svelte';
	import AppIcon from '$lib/components/AppIcon.svelte';
	import { FolderOpen, Lock } from '@lucide/svelte';
	import { unlockFs } from '$lib/unlock-fs.svelte';

	/**
	 * The host. Order matters and each fallback is deliberate:
	 *   1. the context a window frame installs — window mode. It WINS over a
	 *      `host` prop, because the desktop registry hosts the `/apps` ROUTE
	 *      ADAPTER inside the frame: that adapter passes a route-mode host
	 *      (`windowId: null`, `active: true`, `initial` from the tab's URL), and
	 *      letting it win silently turned every window into a second route
	 *      instance — `host.active` could never go false, so the C8 polling gate
	 *      never fired, and `openWindow`/`closeWindow`/`setTitle` were no-ops.
	 *      Window mode is identified by `windowId !== null` (C4), never by which
	 *      channel carried the object;
	 *   2. an explicit `host` prop with a window id — a frame that prefers props
	 *      (the registry's `AppViewComponent` shape) does not have to choose
	 *      between the two channels;
	 *   3. a route-mode host from the adapter, or one built here with no
	 *      parameters — a component mounted with neither (a test, a story, or a
	 *      future call site that forgot). It behaves like `/apps` with a clean
	 *      URL, which is the only safe assumption: inventing
	 *      `window.location.search` here is the exact bug C4 forbids.
	 */
	let { host: hostProp }: { host?: AppHostContext } = $props();
	const contextHost = getContext<AppHostContext | undefined>(APP_HOST_CONTEXT);
	/** Mounted by neither an adapter nor a window frame: behave like a clean `/apps`. */
	const fallbackHost = routeHost({ initial: {} });
	const host: AppHostContext = $derived(
		pickAppHost({ prop: hostProp, context: contextHost, fallback: fallbackHost })
	);

	/**
	 * Per-instance UI state: never module-level, or two windows would share it.
	 *
	 * `untrack` is deliberate: the initial parameters belong to THIS instance and
	 * are read once, at construction. A window's `initial` does not change while
	 * the window exists (a new set of parameters is a new window), so making the
	 * view state reactive to it would only reset the operator's selection every
	 * time the host object re-rendered.
	 */
	let view = $state(createAppsViewState(untrack(() => host.initial)));

	// ── Deploy stream ────────────────────────────────────────
	let deployLog: string[] = $state([]);
	let deploying = $state(false);
	let deployDone = $state(false);
	let deployError = $state('');

	function streamDeploy(params: Record<string, unknown>): Promise<boolean> {
		return new Promise((resolve) => {
			deploying = true;
			deployDone = false;
			deployError = '';
			deployLog = [];
			deployAction = null;

			const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
			const ws = new WebSocket(`${wsProto}//${window.location.host}/ws/apps/deploy`);

			ws.onopen = () => {
				// Cookie auth — the WS upgrade already carried the session.
				ws.send(JSON.stringify(params));
			};

			ws.onmessage = (event) => {
				try {
					const msg = JSON.parse(event.data);
					if (msg.type === 'log') {
						// Progress lines are merged by the pure helper so the pane shows
						// one row per layer instead of one per percentage tick.
						deployLog = mergeDeployLine(deployLog, String(msg.data));
					} else if (msg.type === 'error') {
						deployError = msg.data;
						deployLog = [...deployLog, `ERROR: ${msg.data}`];
						deploying = false;
						resolve(false);
						ws.close();
					} else if (msg.type === 'done') {
						deployDone = true;
						deploying = false;
						resolve(true);
						ws.close();
					} else if (msg.type === 'action' && msg.action === 'create_macvlan' && msg.bridge) {
						// Structured hint (#429): the referenced external network
						// is a host bridge. Surface a "create macvlan + retry" button.
						deployAction = { action: msg.action, bridge: msg.bridge };
						deployLog = [...deployLog, msg.data];
					}
				} catch {
					/* not a protocol frame — ignore */
				}
			};

			ws.onerror = () => {
				deployError = i18n.t('apps.wsConnectionFailed');
				deploying = false;
				resolve(false);
			};

			ws.onclose = async () => {
				if (deployDone || deployError) return;
				// WS closed without a 'done' or 'error' message. The install the
				// engine kicked off may have finished anyway — the deploy stream is
				// just the progress channel, not the source of truth. Ask apps.list
				// before declaring failure.
				const expectedName = (params.name as string) ?? '';
				try {
					const list = await client.call<App[]>('apps.list');
					const installed = list.some((a) => a.name === expectedName);
					if (installed) {
						deployDone = true;
						deploying = false;
						deployLog = [...deployLog, i18n.t('apps.deployTreatedAsSuccess')];
						resolve(true);
						return;
					}
				} catch {
					/* fall through to the error path */
				}
				deployError = i18n.t('apps.connectionClosedUnexpectedly');
				deploying = false;
				resolve(false);
			};
		});
	}

	function closeDeployLog() {
		deployLog = [];
		deployDone = false;
		deployError = '';
	}

	$effect(() => {
		if (deployLog.length > 0) {
			requestAnimationFrame(() => {
				const el = document.getElementById('deploy-output');
				if (el) el.scrollTop = el.scrollHeight;
			});
		}
	});

	// ── Engine state ─────────────────────────────────────────
	let status: AppsStatus | null = $state(null);
	let apps: App[] = $state([]);
	let composeStartup: ComposeStartupEntry[] = $state([]);
	/** app-name → locked filesystem name, for the per-card badge. */
	let lockedFsByApp = $state(new Map<string, string>());
	let appStats = $state<Record<string, AppStats>>({});
	let loading = $state(true);
	let enabling = $state(false);
	let disabling = $state(false);
	let showEnablePrompt = $state(false);
	let editingApp: string | null = $state(null);
	let logsApp: string | null = $state(null);
	let logsContent = $state('');
	let inspectData: string | null = $state(null);
	let inspectName: string | null = $state(null);
	let showRuntimeDetails = $state(false);
	let showPasteDocker = $state(false);
	let pasteDockerCmd = $state('');

	/** Expand common shell variables in pasted `docker run` paths. */
	function expandShellVars(s: string): string {
		return s
			.replace(/\$HOME|\$\{HOME\}|~/g, '/root')
			.replace(/\$PWD|\$\{PWD\}/g, '/var/lib/atnas/apps')
			.replace(/\$[A-Z_]+/g, ''); // strip any remaining unresolved vars
	}

	function highlightJson(json: string): string {
		// Escape first so attacker-controlled values inside the JSON (container
		// names, env vars, labels) cannot reconstruct script tags. Spans below
		// are added after escaping, so they remain live HTML.
		const escaped = json
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
		return escaped
			.replace(/(&quot;(?:\\.|[^&\\]|&(?!quot;))*?&quot;)\s*:/g, '<span class="text-[var(--tone-plum-ink)]">$1</span>:')
			.replace(/:\s*(&quot;(?:\\.|[^&\\]|&(?!quot;))*?&quot;)/g, ': <span class="text-success-foreground">$1</span>')
			.replace(/:\s*(true|false)/g, ': <span class="text-warning-foreground">$1</span>')
			.replace(/:\s*(\d+\.?\d*)/g, ': <span class="text-info-foreground">$1</span>')
			.replace(/:\s*(null)/g, ': <span class="text-destructive-foreground">$1</span>');
	}

	function parseDockerRun(cmd: string) {
		// Normalize: join backslash-continuations, trim
		const line = cmd.replace(/\\\s*\n/g, ' ').replace(/^\s*(sudo\s+)?docker\s+run\s*/, '').trim();
		const tokens: string[] = [];
		let current = '';
		let inQuote = '';
		for (const ch of line) {
			if (inQuote) {
				if (ch === inQuote) {
					inQuote = '';
				} else {
					current += ch;
				}
			} else if (ch === "'" || ch === '"') {
				inQuote = ch;
			} else if (ch === ' ' || ch === '\t') {
				if (current) {
					tokens.push(current);
					current = '';
				}
			} else {
				current += ch;
			}
		}
		if (current) tokens.push(current);

		let name = '';
		let image = '';
		const ports: typeof newPorts = [];
		const envs: typeof newEnvs = [];
		const volumes: typeof newVolumes = [];

		let i = 0;
		while (i < tokens.length) {
			const t = tokens[i];
			if (t === '--name' && i + 1 < tokens.length) {
				name = tokens[++i];
			} else if ((t === '-p' || t === '--publish') && i + 1 < tokens.length) {
				const parts = tokens[++i].split(':');
				const host = parts.length >= 2 ? parts[0] : '';
				const container = parts.length >= 2 ? parts[1] : parts[0];
				const proto = parts.length >= 3 ? parts[2]?.toUpperCase() : 'TCP';
				// Handle port ranges (e.g. `2301-2305:2301-2305`). `parseInt`
				// alone stops at the dash and silently truncates a range to its
				// first port — instead split start/end and emit a range row
				// (container_port + container_port_end), which expands back on
				// deploy. host_port stays blank for a 1:1 publish; a remapped
				// range keeps the host start so the offset is preserved.
				const [cStart, cEnd] = container.split('-');
				const containerPort = parseInt(cStart) || 80;
				const containerPortEnd = cEnd ? parseInt(cEnd) || undefined : undefined;
				const hostPort = host && host !== container ? host.split('-')[0] : '';
				ports.push({
					name: `port-${ports.length}`,
					container_port: containerPort,
					container_port_end: containerPortEnd,
					host_port: hostPort,
					protocol: proto || 'TCP'
				});
			} else if ((t === '-e' || t === '--env') && i + 1 < tokens.length) {
				const val = tokens[++i];
				const eq = val.indexOf('=');
				if (eq > 0) {
					envs.push({ name: val.slice(0, eq), value: val.slice(eq + 1) });
				}
			} else if ((t === '-v' || t === '--volume') && i + 1 < tokens.length) {
				const parts = tokens[++i].split(':');
				if (parts.length >= 2) {
					// `-v src:dest`: src is a *bind mount* only when it's an
					// absolute host path (Docker rule — anything else, like
					// `haze-data:/var/lib/haze`, is a Docker named volume).
					// For named volumes we want ATNAS's auto-managed storage
					// instead — leave host_path empty, the install pipeline
					// auto-creates a chowned dir under /fs/<x>/apps/<name>/.
					const src = parts[0];
					const isBindMount = src.startsWith('/');
					volumes.push({
						name: isBindMount ? `vol-${volumes.length}` : src,
						host_path: isBindMount ? expandShellVars(src) : '',
						mount_path: parts[1]
					});
				}
			} else if (t === '-d' || t === '--detach' || t === '--restart' || t === '--restart=always' || t.startsWith('--restart=')) {
				// skip flags we handle implicitly
			} else if (t.startsWith('-')) {
				// Unknown flag — skip its value if it looks like a flag with arg
				if (!t.includes('=') && i + 1 < tokens.length && !tokens[i + 1].startsWith('-')) {
					i++;
				}
			} else {
				// Positional: image name (last non-flag token)
				image = t;
			}
			i++;
		}

		if (name) newName = name.toLowerCase();
		if (image) newImage = image;
		if (ports.length > 0) newPorts = ports;
		if (envs.length > 0) newEnvs = envs;
		if (volumes.length > 0) newVolumes = volumes;

		showPasteDocker = false;
		pasteDockerCmd = '';
	}

	// ── Form state ───────────────────────────────────────────
	let filesystems: Filesystem[] = $state([]);
	let selectedFs = $state('');

	let composeName = $state('');
	let composeContent = $state('');
	// Optional .env pasted alongside the compose file (Immich/Nextcloud
	// style). Written to the project dir for ${VAR} substitution.
	let composeEnv = $state('');
	let editingCompose: string | null = $state(null);

	let newName = $state('');
	let newImage = $state('');
	let newPorts = $state<
		{ name: string; container_port: number; container_port_end?: number; host_port: string; protocol: string }[]
	>([]);

	/** Collapse a flat list of single-port rows into range rows: a maximal
	 * run of consecutive container ports with the same protocol and no
	 * explicit host port (publish 1:1) becomes one row spanning
	 * `container_port`..`container_port_end`. Used on image inspect so an
	 * image that EXPOSEs e.g. 2300-2399 shows as a single row, not 100. */
	function collapsePortRows(
		rows: { name: string; container_port: number; host_port: string; protocol: string }[]
	): { name: string; container_port: number; container_port_end?: number; host_port: string; protocol: string }[] {
		const sorted = [...rows].sort((a, b) => a.container_port - b.container_port);
		const out: { name: string; container_port: number; container_port_end?: number; host_port: string; protocol: string }[] = [];
		for (const r of sorted) {
			const last = out[out.length - 1];
			const lastEnd = last ? (last.container_port_end ?? last.container_port) : -1;
			if (last && last.protocol === r.protocol && !last.host_port && !r.host_port && lastEnd + 1 === r.container_port) {
				last.container_port_end = r.container_port;
			} else {
				out.push({ ...r });
			}
		}
		for (const r of out) {
			if (r.container_port_end != null && r.container_port_end > r.container_port) {
				r.name = `ports-${r.container_port}-${r.container_port_end}`;
			}
		}
		return out;
	}

	/** Inverse of {@link collapsePortRows}: expand range rows back into the
	 * individual `{container_port, host_port}` entries the deploy API
	 * expects. A range with a host port offsets each host port from the
	 * start; a blank host port stays blank (engine publishes 1:1). */
	function expandPortRows(
		rows: { name: string; container_port: number; container_port_end?: number; host_port: string; protocol: string }[]
	): { name: string; container_port: number; host_port: number | undefined; protocol: string }[] {
		const out: { name: string; container_port: number; host_port: number | undefined; protocol: string }[] = [];
		for (const p of rows) {
			const isRange = p.container_port_end != null && p.container_port_end > p.container_port;
			const end = isRange ? (p.container_port_end as number) : p.container_port;
			const hostStart = p.host_port ? parseInt(p.host_port) : null;
			for (let c = p.container_port; c <= end; c++) {
				out.push({
					name: isRange ? `${p.name}-${c}` : p.name,
					container_port: c,
					host_port: hostStart !== null ? hostStart + (c - p.container_port) : undefined,
					protocol: p.protocol
				});
			}
		}
		return out;
	}

	/** `is_image_default` = the row's value came from the image's own
	 * `Config.Env` (not set by the user). Greyed out in Edit, shown with
	 * an "Override" button that flips `overriding` to true and makes the
	 * row editable — only overridden rows end up in updateApp's req.env,
	 * so the user's override list stays clean of image internals. */
	let newEnvs = $state<{ name: string; value: string; is_image_default?: boolean; overriding?: boolean }[]>([]);
	let newVolumes = $state<{ name: string; mount_path: string; host_path: string }[]>([]);
	/** Index into `newVolumes` of the row whose host_path picker is open. */
	let volumePickerIndex = $state<number | null>(null);
	let newCpuLimit = $state('');
	let newMemoryLimit = $state('');
	let newSubdomain = $state('');
	let newSubdomainConflict = $state('');
	let newSubdomainCheckSeq = 0;
	let newSubdomainCheckTimer: ReturnType<typeof setTimeout> | null = null;
	let newAllowUnsafe = $state(false);
	let composeAllowUnsafe = $state(false);

	// ── Registry credentials ─────────────────────────────────
	let registryCredentials = $state<RegistryCredential[]>([]);
	let registryCredentialsLoaded = $state(false);
	let canManageRegistryCredentials = $state(false);
	let newRegistryCredentialId = $state('');
	let composeRegistryCredentialIds = $state<string[]>([]);
	let showRegistryCredentialForm = $state(false);
	let editingRegistryCredentialId = $state<string | null>(null);
	let registryLabel = $state('');
	let registryHost = $state('');
	let registryUsername = $state('');
	let registrySecret = $state('');
	let registrySaving = $state(false);
	let registryError = $state('');

	async function loadRegistryCredentials() {
		try {
			const credentials = await client.call<RegistryCredential[]>('apps.registry_credentials.list');
			registryCredentials = credentials;
			registryCredentialsLoaded = true;
			canManageRegistryCredentials = true;
			const validIds = new Set(credentials.map((credential) => credential.id));
			composeRegistryCredentialIds = composeRegistryCredentialIds.filter((id) => validIds.has(id));
		} catch {
			/* keep the last known state on transient failures */
		}
	}

	function closeRegistryCredentialForm() {
		showRegistryCredentialForm = false;
		registrySecret = '';
		registryError = '';
	}

	function openRegistryCredentialForm(credential?: RegistryCredential) {
		editingRegistryCredentialId = credential?.id ?? null;
		registryLabel = credential?.label ?? '';
		registryHost = credential?.registry ?? '';
		registryUsername = credential?.username ?? '';
		registrySecret = '';
		registryError = '';
		showRegistryCredentialForm = true;
	}

	async function saveRegistryCredential() {
		registrySaving = true;
		registryError = '';
		try {
			if (editingRegistryCredentialId) {
				await client.call('apps.registry_credentials.update', {
					id: editingRegistryCredentialId,
					label: registryLabel,
					username: registryUsername,
					...(registrySecret ? { secret: registrySecret } : {})
				});
			} else {
				await client.call('apps.registry_credentials.create', {
					label: registryLabel,
					registry: registryHost,
					username: registryUsername,
					secret: registrySecret
				});
			}
			closeRegistryCredentialForm();
			await loadRegistryCredentials();
		} catch (error) {
			registryError = error instanceof Error ? error.message : String(error);
		} finally {
			registrySaving = false;
		}
	}

	async function removeRegistryCredential(credential: RegistryCredential) {
		if (
			!await confirm(
				i18n.t('apps.removeRegistryTitle', { label: credential.label }),
				i18n.t('apps.removeRegistryBody')
			)
		)
			return;
		const result = await withToast(
			() => client.call('apps.registry_credentials.delete', { id: credential.id }),
			i18n.t('apps.toastRegistryRemoved')
		);
		if (result !== undefined) await loadRegistryCredentials();
	}

	function toggleComposeRegistryCredential(id: string, checked: boolean) {
		if (!checked) {
			composeRegistryCredentialIds = composeRegistryCredentialIds.filter((value) => value !== id);
			return;
		}
		const selected = registryCredentials.find((credential) => credential.id === id);
		composeRegistryCredentialIds = [
			...composeRegistryCredentialIds.filter((value) => {
				const credential = registryCredentials.find((candidate) => candidate.id === value);
				return credential?.registry !== selected?.registry;
			}),
			id
		];
	}

	function imageRegistry(image: string): string {
		const name = image.trim().split('@', 1)[0] ?? '';
		const slash = name.indexOf('/');
		if (slash < 0) return 'docker.io';
		const first = name.slice(0, slash);
		const explicit = first === 'localhost' || first.includes('.') || first.includes(':');
		if (!explicit) return 'docker.io';
		try {
			const parsed = new URL(`https://${first}`);
			let parsedHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
			if (['docker.io', 'index.docker.io', 'registry-1.docker.io'].includes(parsedHost)) parsedHost = 'docker.io';
			if (parsedHost.includes(':')) parsedHost = `[${parsedHost}]`;
			return parsed.port ? `${parsedHost}:${parsed.port}` : parsedHost;
		} catch {
			return first.toLowerCase();
		}
	}

	function credentialMatchesImage(credential: RegistryCredential, image: string): boolean {
		return !image.trim() || credential.registry === imageRegistry(image);
	}

	function appRegistryCredentials(app: App): RegistryCredential[] {
		const pinned = new Set(app.registry_credential_ids ?? []);
		if (pinned.size > 0) return registryCredentials.filter((credential) => pinned.has(credential.id));
		const images = app.containers?.map((container) => container.image) ?? [app.image];
		const registries = new Set(images.map(imageRegistry));
		return registryCredentials.filter(
			(credential) =>
				registries.has(credential.registry) &&
				registryCredentials.filter((candidate) => candidate.registry === credential.registry).length === 1
		);
	}

	$effect(() => {
		if (registryCredentialsLoaded && newRegistryCredentialId) {
			const selected = registryCredentials.find((credential) => credential.id === newRegistryCredentialId);
			if (!selected || !credentialMatchesImage(selected, newImage)) newRegistryCredentialId = '';
		}
	});
	let matchingRegistryCredentials = $derived(
		newImage.trim() ? registryCredentials.filter((credential) => credentialMatchesImage(credential, newImage)) : []
	);
	let registryCredentialRequired = $derived(matchingRegistryCredentials.length > 1 && !newRegistryCredentialId);

	// ── Docker networks ──────────────────────────────────────
	let newNetwork = $state('');
	let newStaticIp = $state('');
	let appNetworks = $state<NetworkSummary[]>([]);
	let netState = $state<NetworkState | null>(null);
	let installLanIp = $derived(
		appNetworks.some((n) => n.name === newNetwork && (n.driver === 'macvlan' || n.driver === 'ipvlan'))
	);
	let installHostNet = $derived(newNetwork === 'host');
	let showNetCreate = $state(false);
	let ncName = $state('');
	let ncDriver = $state('macvlan');
	let ncParent = $state('');
	let ncSubnet = $state('');
	let ncGateway = $state('');
	let ncIpRange = $state('');
	let ncVlan = $state('');
	let ncHostShim = $state(false);
	let ncShimIp = $state('');
	let ncError = $state('');
	let ncSaving = $state(false);
	let ncParentIsMgmt = $derived(!!netState && netState.mgmt_iface === ncParent);
	let deployAction = $state<{ action: string; bridge: string } | null>(null);

	async function loadAppNetworks() {
		try {
			appNetworks = await client.call<NetworkSummary[]>('apps.networks.list');
		} catch {
			appNetworks = [];
		}
	}

	/** Parent candidates for macvlan/ipvlan: bridges (preferred) + standalone
	 * NICs, each labeled with its role. Bridge-member NICs are excluded — the
	 * bridge itself is the correct parent (engine rejects otherwise). */
	let parentChoices = $derived.by(() => {
		const out: { name: string; label: string }[] = [];
		if (!netState) return out;
		const members = new Set(netState.config.bridges.flatMap((b) => b.members));
		for (const b of netState.config.bridges) {
			const role = b.members.length ? b.members.join(', ') : i18n.t('apps.hostInternal');
			const mgmt = netState.mgmt_iface === b.name ? i18n.t('apps.mgmtSuffix') : '';
			out.push({ name: b.name, label: i18n.t('apps.parentBridge', { name: b.name, role, mgmt }) });
		}
		for (const i of netState.interfaces) {
			if (members.has(i.name) || i.kind === 'bridge' || i.kind === 'virtual') continue;
			const mgmt = netState.mgmt_iface === i.name ? i18n.t('apps.mgmtSuffixDash') : '';
			out.push({ name: i.name, label: i18n.t('apps.parentNic', { name: i.name, kind: i.kind, mgmt }) });
		}
		return out;
	});

	async function openNetCreate(prefillBridge?: string) {
		ncName = prefillBridge ?? '';
		ncDriver = 'macvlan';
		ncParent = prefillBridge ?? '';
		ncSubnet = '';
		ncGateway = '';
		ncIpRange = '';
		ncVlan = '';
		ncHostShim = false;
		ncShimIp = '';
		ncError = '';
		try {
			netState = await client.call<NetworkState>('system.network.get');
		} catch {
			netState = null;
		}
		showNetCreate = true;
	}

	async function createNetwork() {
		ncSaving = true;
		ncError = '';
		const spec: ManagedNetwork = {
			name: ncName.trim(),
			driver: ncDriver,
			parent: ncDriver === 'bridge' ? null : ncParent || null,
			subnet: ncSubnet.trim() || null,
			gateway: ncGateway.trim() || null,
			ip_range: ncIpRange.trim() || null,
			vlan: ncVlan.trim() ? parseInt(ncVlan) : null,
			host_shim: ncDriver === 'macvlan' && ncHostShim && !ncParentIsMgmt,
			shim_ip: ncDriver === 'macvlan' && ncHostShim ? ncShimIp.trim() || null : null
		};
		try {
			await client.call('apps.networks.create', spec);
			showNetCreate = false;
			await loadAppNetworks();
		} catch (e) {
			ncError = e instanceof Error ? e.message : String(e);
		} finally {
			ncSaving = false;
		}
	}

	async function removeNetwork(n: NetworkSummary) {
		// External networks weren't created by ATNAS (left behind by an app that
		// brings its own, or made outside ATNAS), so confirm before removing one.
		// Managed networks keep the existing one-click behaviour.
		if (
			!n.managed &&
			!(await confirm(
				i18n.t('apps.removeExternalNetTitle', { name: n.name }),
				i18n.t('apps.removeExternalNetBody')
			))
		)
			return;
		const r = await withToast(
			() => client.call('apps.networks.remove', { name: n.name }),
			i18n.t('apps.toastNetworkRemoved')
		);
		if (r !== undefined) await loadAppNetworks();
	}

	/** Has the operator submitted this form at least once? Gates the amber
	 * required-field decoration so a fresh form opens clean. */
	let installTried = $state(false);
	let composeTried = $state(false);
	let inspecting = $state(false);
	let lastInspectedImage = '';
	let inspectingImage = '';
	let inspectSequence = 0;
	let inspectMsg: string | null = $state(null);
	let subpathRecipe = $state<SubPathRecipe | null>(null);

	let portConflicts = $state<{ port: number; used_by: string }[]>([]);
	let composePortErrorLines = $state<number[]>([]);
	let composePortLineMap = $state<Map<number, number>>(new Map());
	let checkingPorts = $state(false);
	let portCheckTimer: ReturnType<typeof setTimeout> | null = null;

	let deviceMissing = $state<{ path: string; parent_exists: boolean }[]>([]);
	let composeDeviceErrorLines = $state<number[]>([]);
	let composeDeviceLineMap = $state<Map<string, number>>(new Map());

	let composeTcpPorts = $state<{ host_port: number; container_port: number; line: number }[]>([]);
	let newIngressPort = $state<number | null>(null);
	$effect(() => {
		if (composeTcpPorts.length === 0) {
			newIngressPort = null;
		} else if (newIngressPort == null || !composeTcpPorts.some((p) => p.host_port === newIngressPort)) {
			newIngressPort = composeTcpPorts[0].host_port;
		}
	});

	type VolumeMismatch = {
		service: string;
		host_path: string;
		mount_path: string;
		expected_uid: number;
		expected_gid: number | null;
		current_uid: number | null;
		current_gid: number | null;
		exists: boolean;
		filesystem_missing?: boolean;
		line: number | null;
	};
	let volumeMismatches = $state<VolumeMismatch[]>([]);
	let composeVolumeErrorLines = $derived(
		volumeMismatches.filter((m) => (m.exists || m.filesystem_missing) && m.line != null).map((m) => m.line as number)
	);
	let fixingVolume = $state<string | null>(null);

	type AggregatedMismatch = {
		parent: VolumeMismatch;
		descendants: VolumeMismatch[];
	};

	function effectiveGid(m: VolumeMismatch): number {
		return m.expected_gid ?? m.expected_uid;
	}

	function aggregateOwnerMismatches(items: VolumeMismatch[]): AggregatedMismatch[] {
		// Shortest paths first — any parent is shorter than its child.
		const sorted = [...items].sort((a, b) => a.host_path.length - b.host_path.length);
		const taken = new Set<number>();
		const out: AggregatedMismatch[] = [];
		for (let i = 0; i < sorted.length; i++) {
			if (taken.has(i)) continue;
			const parent = sorted[i];
			const descendants: VolumeMismatch[] = [];
			for (let j = i + 1; j < sorted.length; j++) {
				if (taken.has(j)) continue;
				const child = sorted[j];
				// Strict-prefix check with the `/` separator so
				// `/data` doesn't capture `/data-other`.
				if (!child.host_path.startsWith(parent.host_path + '/')) continue;
				// Recursive chown only covers descendants if they
				// share the parent's expected owner. Different
				// `user:` per service → can't fold.
				if (child.expected_uid !== parent.expected_uid) continue;
				if (effectiveGid(child) !== effectiveGid(parent)) continue;
				descendants.push(child);
				taken.add(j);
			}
			out.push({ parent, descendants });
		}
		return out;
	}

	type ComposeDiagnostic = { line?: number | null; message: string };
	type CheckComposeResult = {
		schema_checked: boolean;
		valid: boolean;
		diagnostics: ComposeDiagnostic[];
	};
	let composeLint = $state<CheckComposeResult | null>(null);
	let composeLintTimer: ReturnType<typeof setTimeout> | null = null;
	let composeLintErrorLines = $derived(
		(composeLint?.diagnostics ?? []).filter((d) => d.line != null).map((d) => d.line as number)
	);

	const composeErrorLines = $derived([
		...composeLintErrorLines,
		...composePortErrorLines,
		...composeDeviceErrorLines,
		...composeVolumeErrorLines
	]);

	const client = getClient();
	let startupPoll: ReturnType<typeof setInterval> | null = null;
	let startupTimeout: ReturnType<typeof setTimeout> | null = null;
	let startupPollGeneration = 0;
	let startupTimedOut = $state(false);
	let statsPoll: ReturnType<typeof setInterval> | null = null;
	let listPoll: ReturnType<typeof setInterval> | null = null;
	// Deploy activity (jobs.list, kind `apps.`). The engine records every deploy in
	// its job registry, so a deploy that failed after the operator navigated away is
	// still visible here. Polled on a self-rescheduling timeout: 2.5 s while
	// something runs, 20 s when idle, paused entirely while the tab is hidden.
	let deployJobs = $state<DeployJob[]>([]);
	let deployTimer: ReturnType<typeof setTimeout> | null = null;
	// Set when the view is torn down (a minimized desktop window is unmounted, not
	// hidden). A poll already in flight must not schedule the next one: A15 caught
	// exactly one leaked jobs.list after minimize.
	let deployDisposed = false;
	const APP_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
	const EXISTING_APP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,249}$/;

	function isValidAppName(name: string): boolean {
		return APP_NAME_RE.test(name);
	}

	function isValidExistingAppName(name: string): boolean {
		return EXISTING_APP_NAME_RE.test(name);
	}

	async function inspectImage() {
		const image = newImage.trim();
		const inspectKey = `${image}\0${newRegistryCredentialId}`;
		if (!image || inspectKey === lastInspectedImage || inspectKey === inspectingImage) return;
		const sequence = ++inspectSequence;
		inspectingImage = inspectKey;
		inspecting = true;
		inspectMsg = null;
		try {
			const result = await client.call<ImageInspectResult>('apps.inspect_image', {
				image,
				registry_credential_id: newRegistryCredentialId || null
			});
			if (sequence !== inspectSequence || inspectKey !== `${newImage.trim()}\0${newRegistryCredentialId}`) {
				if (sequence === inspectSequence) {
					inspecting = false;
					inspectingImage = '';
				}
				return;
			}
			lastInspectedImage = inspectKey;
			if (result.ports.length > 0) {
				// Collapse contiguous exposed ports (e.g. a game server's
				// EXPOSE 2300-2399) into a single range row instead of one
				// row per port.
				newPorts = collapsePortRows(
					result.ports.map((p) => ({
						name: p.name,
						container_port: p.container_port,
						host_port: '',
						protocol: p.protocol
					}))
				);
			} else {
				// Image declares no EXPOSE — let the user know they need to
				// set the internal port manually below.
				inspectMsg = i18n.t('apps.inspectNoPorts');
			}
			// Prefill VOLUME declarations from the image so single-image apps
			// that need persistent storage don't get installed with a
			// writable-layer-only mount and crash-loop on first write.
			if (result.volumes && result.volumes.length > 0 && newVolumes.length === 0) {
				newVolumes = result.volumes.map((v) => ({
					name: v.name,
					mount_path: v.mount_path,
					host_path: v.host_path ?? ''
				}));
			}
			// Surface the runtime user so the operator knows what UID the
			// auto-created volume dirs will be chowned to.
			if (result.user) {
				const userMsg = i18n.t('apps.inspectRunsAs', { user: result.user });
				inspectMsg = inspectMsg ? `${inspectMsg} ${userMsg}` : userMsg;
			}
			// Stash any sub-path recipe so the UI can render the
			// "Apply <recipe> sub-path mode" button. We don't auto-apply;
			// the user opts in so they see what's being added.
			subpathRecipe = result.subpath_recipe ?? null;
		} catch (e) {
			if (sequence !== inspectSequence || inspectKey !== `${newImage.trim()}\0${newRegistryCredentialId}`) {
				if (sequence === inspectSequence) {
					inspecting = false;
					inspectingImage = '';
				}
				return;
			}
			// Registry unreachable / image not found / private without auth.
			const msg =
				e instanceof Error
					? e.message
					: typeof e === 'object' && e !== null && 'message' in e
						? String((e as { message: unknown }).message)
						: String(e);
			inspectMsg = i18n.t('apps.inspectFailed', { error: msg });
		}
		if (sequence === inspectSequence) {
			inspecting = false;
			inspectingImage = '';
			checkPortConflicts();
		}
	}

	/** Apply the engine-supplied sub-path recipe to the install form.
	 * Substitutes `{name}` with the App Name field, and `{host}`/`{scheme}`
	 * with what the browser sees right now — so Vaultwarden's `DOMAIN`
	 * matches the origin the user will type into their browser (CSRF
	 * checks rely on exact match). Appends entries to newEnvs rather
	 * than overwriting, and skips keys the user has already set. */
	function applySubpathRecipe() {
		if (!subpathRecipe) return;
		const browserHost = window.location.host;
		const scheme = window.location.protocol.replace(/:$/, '');
		const existing = new Set(newEnvs.map((e) => e.name));
		const additions = subpathRecipe.env
			.filter((e) => !existing.has(e.name))
			.map((e) => ({
				name: e.name,
				value: e.value.replaceAll('{name}', newName || 'app').replaceAll('{host}', browserHost).replaceAll('{scheme}', scheme)
			}));
		if (additions.length > 0) {
			newEnvs = [...newEnvs, ...additions];
		}
		subpathRecipe = null;
	}

	function checkPortConflicts(excludeApp?: string) {
		if (portCheckTimer) clearTimeout(portCheckTimer);
		portCheckTimer = setTimeout(async () => {
			const ports = newPorts
				.map((p) => (p.host_port ? parseInt(p.host_port) : p.container_port))
				.filter((p) => p > 0);
			if (ports.length === 0) {
				portConflicts = [];
				return;
			}
			checkingPorts = true;
			try {
				portConflicts = await client.call<{ port: number; used_by: string }[]>('apps.check_ports', {
					ports,
					exclude_app: excludeApp ?? null
				});
			} catch {
				portConflicts = [];
			}
			checkingPorts = false;
		}, 300);
	}

	function checkComposeConflicts() {
		checkComposePortConflicts();
		checkComposeDeviceConflicts();
		checkComposeVolumePerms();
		scheduleComposeLint();
	}

	function scheduleComposeLint() {
		// Schema validation spawns `docker compose config` server-side —
		// debounce so we lint typing pauses, not every keystroke.
		if (composeLintTimer) clearTimeout(composeLintTimer);
		composeLintTimer = setTimeout(() => {
			client
				.call<CheckComposeResult>('apps.check_compose', { compose: composeContent })
				.then((r) => {
					composeLint = r;
				})
				.catch(() => {
					composeLint = null;
				});
		}, 500);
	}

	function checkComposeVolumePerms() {
		// Server parses the YAML and stat()s each bind source. We just
		// hand it the full text — keeps client-side parsing minimal and
		// avoids drifting from the deploy-time validator.
		client
			.call<VolumeMismatch[]>('apps.check_volumes', { compose: composeContent })
			.then((r) => {
				volumeMismatches = r;
			})
			.catch(() => {
				volumeMismatches = [];
			});
	}

	async function fixVolume(host_path: string, uid: number, gid: number | null, recursive: boolean) {
		const gidEffective = gid ?? uid; // mirror docker's "user: 1000" → gid=1000 default
		fixingVolume = host_path;
		try {
			await withToast(
				() =>
					client.call('apps.fix_volume_perms', {
						host_path,
						uid,
						gid: gidEffective,
						recursive
					}),
				recursive
					? i18n.t('apps.toastChownedRecursive', { path: host_path, owner: `${uid}:${gidEffective}` })
					: i18n.t('apps.toastChowned', { path: host_path, owner: `${uid}:${gidEffective}` })
			);
			// Re-check so the row disappears from the warning list.
			checkComposeVolumePerms();
		} finally {
			fixingVolume = null;
		}
	}

	function checkComposePortConflicts() {
		// Parse host ports from compose YAML (best-effort), tracking line
		// numbers + protocol. Compose accepts `8096:8096`, `8096:8096/tcp`,
		// or `8096:8096/udp`. Missing protocol defaults to TCP per the
		// docker spec.
		const portLines: { port: number; container_port: number; proto: string; line: number }[] = [];
		const lines = composeContent.split('\n');
		for (let i = 0; i < lines.length; i++) {
			const m = lines[i].match(/^\s*-\s*"?(\d+):(\d+)(?:\/(tcp|udp))?/i);
			if (m) {
				portLines.push({
					port: parseInt(m[1]),
					container_port: parseInt(m[2]),
					proto: (m[3] ?? 'tcp').toLowerCase(),
					line: i + 1
				});
			}
		}
		// Refresh the ingress picker's source list — TCP only.
		composeTcpPorts = portLines
			.filter((p) => p.proto === 'tcp')
			.map((p) => ({ host_port: p.port, container_port: p.container_port, line: p.line }));

		const ports = portLines.map((p) => p.port);
		if (ports.length === 0) {
			portConflicts = [];
			composePortErrorLines = [];
			composePortLineMap = new Map();
			return;
		}
		checkingPorts = true;
		client
			.call<{ port: number; used_by: string }[]>('apps.check_ports', { ports, exclude_app: editingCompose ?? null })
			.then((r) => {
				portConflicts = r;
				const conflictPorts = new Set(r.map((c) => c.port));
				composePortErrorLines = portLines.filter((p) => conflictPorts.has(p.port)).map((p) => p.line);
				composePortLineMap = new Map(portLines.map((p) => [p.port, p.line]));
			})
			.catch(() => {
				portConflicts = [];
				composePortErrorLines = [];
				composePortLineMap = new Map();
			})
			.finally(() => {
				checkingPorts = false;
			});
	}

	/** Parse `devices:` block entries from compose YAML, tracking the host
	 * path of each entry and its source-line number. We track the section by
	 * indent rather than regex-on-every-line so we don't mis-classify volumes
	 * or env vars that happen to start with a dash. */
	function parseComposeDeviceLines(content: string): { path: string; line: number }[] {
		const out: { path: string; line: number }[] = [];
		const lines = content.split('\n');
		let inDevices = false;
		let devicesIndent = -1;
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			const indentMatch = line.match(/^(\s*)/);
			const indent = indentMatch ? indentMatch[1].length : 0;
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith('#')) continue;
			if (inDevices && indent <= devicesIndent && !trimmed.startsWith('-')) {
				inDevices = false;
			}
			if (trimmed.match(/^devices:\s*(#.*)?$/)) {
				inDevices = true;
				devicesIndent = indent;
				continue;
			}
			if (inDevices) {
				// `- /dev/foo`, `- /dev/foo:/dev/foo`, `- "/dev/foo:/dev/foo:rwm"`
				const m = line.match(/^\s*-\s*"?([^":\s]+)/);
				if (m) out.push({ path: m[1], line: i + 1 });
			}
		}
		return out;
	}

	function checkComposeDeviceConflicts() {
		const deviceLines = parseComposeDeviceLines(composeContent);
		if (deviceLines.length === 0) {
			deviceMissing = [];
			composeDeviceErrorLines = [];
			composeDeviceLineMap = new Map();
			return;
		}
		const paths = deviceLines.map((d) => d.path);
		client
			.call<{ path: string; parent_exists: boolean }[]>('apps.check_devices', { paths })
			.then((r) => {
				deviceMissing = r;
				const missingSet = new Set(r.map((m) => m.path));
				composeDeviceErrorLines = deviceLines.filter((d) => missingSet.has(d.path)).map((d) => d.line);
				composeDeviceLineMap = new Map(deviceLines.map((d) => [d.path, d.line]));
			})
			.catch(() => {
				deviceMissing = [];
				composeDeviceErrorLines = [];
				composeDeviceLineMap = new Map();
			});
	}

	/**
	 * C8 (DESKTOP.md R2): high-frequency polling runs only while this surface is
	 * ACTIVE and the tab is visible. `host.active` is false when a window is
	 * covered by another window or minimized — minimized unmounts the view
	 * entirely, which is the real suspend; this effect covers the "open but not
	 * on top" case and any future host that keeps an inactive view mounted.
	 */
	$effect(() => {
		const active = host.active;
		if (!active) {
			stopStartupPolling();
			stopStatsPolling();
			stopListPolling();
			return;
		}
		if (typeof document === 'undefined' || document.hidden) return;
		const running = untrack(() => status?.enabled === true && status.running === true);
		if (running) {
			startStatsPolling();
			startListPolling();
		}
	});

	onMount(async () => {
		await Promise.all([refresh(), loadFilesystems(), refreshAppdataStatus(), loadRegistryCredentials()]);
		loading = false;
		if (shouldPollForStartup()) startStartupPolling();
		if (status?.enabled && status?.running && host.active) {
			startStatsPolling();
			startListPolling();
		}
		document.addEventListener('visibilitychange', onVisibilityChange);
		startDeployPolling();
		// Universal search and window openers hand in `app` / `template`; resolve
		// them after the first refresh so there is data to point at.
		await applyInitial();
	});

	onDestroy(() => {
		stopStartupPolling();
		stopStatsPolling();
		stopListPolling();
		stopAppdataPolling();
		stopDeployPolling();
		document.removeEventListener('visibilitychange', onVisibilityChange);
		registrySecret = '';
	});

	// ── Appdata location (#436) ──────────────────────────────
	type AppdataRelocateStatus = {
		running: boolean;
		phase: string;
		target_fs: string;
		error?: string;
		old_path?: string;
		affected_apps: string[];
	};
	let appdataRelocate = $state<AppdataRelocateStatus | null>(null);
	let appdataTargetFs = $state('');
	let appdataPoll: ReturnType<typeof setInterval> | null = null;

	async function refreshAppdataStatus() {
		try {
			appdataRelocate = await client.call<AppdataRelocateStatus | null>('apps.appdata.status');
			if (appdataRelocate?.running) startAppdataPolling();
		} catch {
			/* apps disabled — card stays passive */
		}
	}

	function startAppdataPolling() {
		if (appdataPoll) return;
		appdataPoll = setInterval(async () => {
			await refreshAppdataStatus();
			if (!appdataRelocate?.running && appdataPoll) {
				clearInterval(appdataPoll);
				appdataPoll = null;
				// Pick up restarted apps + the new appdata path.
				void refresh();
			}
		}, 2000);
	}

	function stopAppdataPolling() {
		if (appdataPoll) {
			clearInterval(appdataPoll);
			appdataPoll = null;
		}
	}

	async function relocateAppdata() {
		if (!appdataTargetFs) return;
		if (
			!await confirm(
				i18n.t('apps.relocateTitle', { fs: appdataTargetFs }),
				i18n.t('apps.relocateBody')
			)
		)
			return;
		await withToast(
			() => client.call('apps.appdata.relocate', { filesystem: appdataTargetFs }),
			i18n.t('apps.toastRelocating', { fs: appdataTargetFs })
		);
		appdataTargetFs = '';
		await refreshAppdataStatus();
	}

	function startStartupPolling() {
		stopStartupPolling();
		const generation = ++startupPollGeneration;
		startupTimedOut = false;
		startupPoll = setInterval(async () => {
			if (!await refreshStartupStatus(generation)) return;
			if (!shouldPollForStartup()) {
				stopStartupPolling();
				if (status?.running) {
					startStatsPolling();
					startListPolling();
				}
			}
		}, 5000);
		startupTimeout = setTimeout(async () => {
			if (!await refreshStartupStatus(generation)) return;
			if (!shouldPollForStartup()) {
				stopStartupPolling();
				if (status?.running) {
					startStatsPolling();
					startListPolling();
				}
				return;
			}
			if (startupPoll) clearInterval(startupPoll);
			startupPoll = null;
			startupTimeout = null;
			startupTimedOut = true;
		}, 60_000);
	}

	function stopStartupPolling() {
		startupPollGeneration++;
		if (startupPoll) {
			clearInterval(startupPoll);
			startupPoll = null;
		}
		if (startupTimeout) {
			clearTimeout(startupTimeout);
			startupTimeout = null;
		}
	}

	function shouldPollForStartup(): boolean {
		return status?.enabled === true && !status.running && (!status.storage_path || status.storage_ok);
	}

	async function refreshStartupStatus(generation: number): Promise<boolean> {
		try {
			const next = await client.call<AppsStatus>('apps.status');
			if (generation !== startupPollGeneration) return false;
			status = next;
			if (!next.enabled || next.running) startupTimedOut = false;
			return true;
		} catch {
			return generation === startupPollGeneration;
		}
	}

	// Live per-app resource usage. Docker's stats endpoint walks cgroups on
	// every call, so we pace at 2s and pause entirely when the surface is not
	// active — a hidden window polling stats earns no useful information and
	// costs real CPU on the box.
	function startStatsPolling() {
		if (statsPoll) return;
		void refreshStats();
		statsPoll = setInterval(refreshStats, 2000);
	}

	function stopStatsPolling() {
		if (statsPoll) {
			clearInterval(statsPoll);
			statsPoll = null;
		}
	}

	/**
	 * C8's second gate: may this surface spend a frame on background data?
	 *
	 * The effect above is the first gate (it stops the intervals when the window
	 * stops being the focused one). This one is the guard INSIDE each tick, and it
	 * exists because "stop the timer" is not provable on its own: a tick already
	 * in flight, or a timer that survived a missed effect run, still costs an RPC.
	 * A tick that finds the surface inactive returns before touching the socket,
	 * so a covered window's frame count is zero rather than "fewer".
	 *
	 * Route mode is always active (`routeHost().active === true`), so this is a
	 * no-op on the `/apps` page.
	 */
	function mayPoll(): boolean {
		if (!host.active) return false;
		return typeof document === 'undefined' || !document.hidden;
	}
	/** Read the engine's deploy jobs (`jobs.list`, kind `apps.`). An engine older
	 * than that method answers MethodNotFound; the strip then stays empty rather
	 * than showing an error nobody can act on. */
	async function refreshDeployJobs() {
		try {
			const jobs = await client.call<DeployJob[]>('jobs.list', { kind: 'apps.', limit: 50 });
			deployJobs = deployOnly(jobs);
		} catch {
			deployJobs = [];
		}
	}

	function pollDeployJobs() {
		deployTimer = null;
		if (deployDisposed || !mayPoll()) return;
		void refreshDeployJobs().then(() => {
			// Re-check after the await: the window can be minimized (unmounted) while
			// the request is in flight, and scheduling the next tick then would leak
			// exactly one poll past teardown — which A15 observes on the wire.
			if (deployDisposed || !mayPoll()) return;
			// 2.5 s while a deploy runs (the row is live), 20 s when idle (the strip
			// only needs to notice a deploy started in another tab).
			const every = summarize(deployJobs).poll ? 2500 : 20000;
			deployTimer = setTimeout(pollDeployJobs, every);
		});
	}

	function startDeployPolling() {
		if (deployTimer) return;
		deployDisposed = false;
		deployTimer = setTimeout(pollDeployJobs, 0);
	}

	function stopDeployPolling() {
		deployDisposed = true;
		if (deployTimer) {
			clearTimeout(deployTimer);
			deployTimer = null;
		}
	}

	/** Poll apps.list (+ status + ingresses) so the catalogue reflects
	 * out-of-band changes — a container crashing on its own, an install kicked
	 * off from another tab. Paused while the tab is hidden, same reason as the
	 * stats poll. */
	function startListPolling() {
		if (listPoll) return;
		listPoll = setInterval(() => {
			if (!mayPoll()) return;
			void refresh();
		}, 5000);
	}

	function stopListPolling() {
		if (listPoll) {
			clearInterval(listPoll);
			listPoll = null;
		}
	}

	async function refreshStats() {
		if (!mayPoll()) return;
		try {
			const list = await client.call<AppStats[]>('apps.stats');
			const next: Record<string, AppStats> = {};
			for (const s of list) next[s.name] = s;
			appStats = next;
		} catch {
			/* ignore — keep last good values */
		}
	}

	function onVisibilityChange() {
		if (document.hidden) {
			stopStartupPolling();
			stopStatsPolling();
			stopListPolling();
			stopDeployPolling();
		} else {
			startDeployPolling();
			void loadRegistryCredentials();
			const generation = ++startupPollGeneration;
			void refreshStartupStatus(generation).then((updated) => {
				if (!updated) return;
				if (status?.enabled && status.running && host.active) {
					startStatsPolling();
					startListPolling();
					void refresh();
				} else if (shouldPollForStartup()) {
					startStartupPolling();
				}
			});
		}
	}

	async function loadFilesystems() {
		try {
			const all = await client.call<Filesystem[]>('fs.list');
			filesystems = all.filter((f) => f.mounted);
			if (filesystems.length > 0 && !selectedFs) {
				selectedFs = filesystems[0].name;
			}
		} catch {
			/* ignore */
		}
	}

	async function refresh() {
		try {
			status = await client.call<AppsStatus>('apps.status');
			if (!status.enabled || status.running) startupTimedOut = false;
			apps = await client.call<App[]>('apps.list');
			if (status.enabled && status.running) {
				await loadIngresses();
				await loadAppNetworks();
				try {
					composeStartup = await client.call<ComposeStartupEntry[]>('apps.compose.startup.list');
				} catch {
					composeStartup = [];
				}
				// Lift the polls here so Docker coming up after the view loaded
				// kicks polling on without needing a manual reload. Skip when the
				// surface is not active or the tab is hidden — the effect above
				// and onVisibilityChange will lift them when it is.
				if (host.active && !document.hidden) {
					startStatsPolling();
					startListPolling();
				}
			} else {
				ingresses = [];
				stopStatsPolling();
				stopListPolling();
				appStats = {};
			}
		} catch {
			/* ignore */
		}
		await loadLockedFsByApp();
	}

	// ── Compose startup ordering (#437) ──────────────────────
	let startupBusy = $state<string | null>(null);
	const composeStacks = $derived(apps.filter((a) => a.kind === 'compose'));
	/** Startup config for a stack, defaulting to unmanaged when absent. */
	function startupOf(name: string): ComposeStartupEntry {
		return composeStartup.find((e) => e.name === name) ?? { name, managed: false, order: 0, delay_secs: 0 };
	}
	async function setComposeStartup(name: string, managed: boolean, order: number, delay_secs: number) {
		startupBusy = name;
		await withToast(
			() =>
				client.call('apps.compose.set_startup', {
					name,
					managed,
					order: Math.max(0, Math.floor(order) || 0),
					delay_secs: Math.max(0, Math.floor(delay_secs) || 0)
				}),
			managed ? i18n.t('apps.toastStartupUpdated') : i18n.t('apps.toastStartupRemoved')
		);
		startupBusy = null;
		await refresh();
	}

	/** Build the {appName: lockedFsName} map for the per-card badge.
	 * Best-effort — failure leaves the map empty (no badges, no error toast). */
	async function loadLockedFsByApp() {
		try {
			const locked = await client.call<FsDependents[]>('fs.locked_dependents');
			const next = new Map<string, string>();
			for (const fs of locked) {
				for (const appName of fs.apps) next.set(appName, fs.filesystem);
			}
			lockedFsByApp = next;
		} catch {
			lockedFsByApp = new Map();
		}
	}

	async function unlockBlockingFs(fsName: string) {
		// Imperative dialog mounted in root layout. Truthy resolution
		// = unlock RPC succeeded; refresh to clear the badge.
		if (await unlockFs(fsName)) {
			await refresh();
		}
	}

	async function enableApps() {
		enabling = true;
		await withToast(
			() => client.call('apps.enable', { filesystem: selectedFs || undefined }),
			i18n.t('apps.toastEnabled')
		);
		enabling = false;
		await refresh();
		if (shouldPollForStartup()) startStartupPolling();
	}

	async function disableAppsForMissingStorage() {
		if (
			!await confirm(
				i18n.t('apps.disableTitle'),
				i18n.t('apps.disableBody')
			)
		)
			return;
		disabling = true;
		const disabled = await withToast(() => client.call('apps.disable', undefined, 60_000), i18n.t('apps.toastDisabled'));
		disabling = false;
		if (disabled !== undefined) {
			stopStartupPolling();
			startupTimedOut = false;
			await refresh();
		}
	}

	function addPort() {
		newPorts = [
			...newPorts,
			{ name: newPorts.length === 0 ? 'http' : `port-${newPorts.length}`, container_port: 80, host_port: '', protocol: 'TCP' }
		];
	}

	function removePort(i: number) {
		newPorts = newPorts.filter((_, idx) => idx !== i);
	}

	function addEnv() {
		newEnvs = [...newEnvs, { name: '', value: '' }];
	}

	function removeEnv(i: number) {
		newEnvs = newEnvs.filter((_, idx) => idx !== i);
	}

	function addVolume() {
		newVolumes = [...newVolumes, { name: `data${newVolumes.length}`, mount_path: '', host_path: '' }];
	}

	function removeVolume(i: number) {
		newVolumes = newVolumes.filter((_, idx) => idx !== i);
	}

	/** Wait until Docker is actually ready before submitting. */
	async function waitForDocker(): Promise<boolean> {
		if (status?.running) return true;
		for (let i = 0; i < 30; i++) {
			await new Promise((r) => setTimeout(r, 2000));
			await refresh();
			if (status?.running) return true;
		}
		await withToast(async () => {
			throw new Error(i18n.t('apps.errDockerTimeout'));
		}, '');
		return false;
	}

	/**
	 * The install/uninstall request bodies, unchanged from the pre-wizard page.
	 *
	 * These are deliberately the SAME two payload shapes the engine received
	 * before R2: `apps.compose.install` for the simple `kind: 'simple'` stream,
	 * `apps.update` for an edit. Rebuilding them here would be the "second
	 * deploy path" APP-STORE.md forbids, so they are moved, not rewritten.
	 */
	function simpleInstallBody(appName: string): Record<string, unknown> {
		const params: Record<string, unknown> = { name: appName, image: newImage };
		// A LAN-IP (macvlan/ipvlan) app gets its own address — published host
		// ports and reverse-proxy ingress don't apply (engine rejects them).
		if (newPorts.length > 0 && !installLanIp && !installHostNet) {
			params.ports = expandPortRows(newPorts);
		}
		if (newEnvs.length > 0) {
			params.env = newEnvs
				.filter((e) => e.name && (!e.is_image_default || e.overriding))
				.map((e) => ({ name: e.name, value: e.value }));
		}
		if (newVolumes.length > 0) {
			params.volumes = newVolumes
				.filter((v) => v.name && v.mount_path)
				.map((v) => ({ name: v.name, mount_path: v.mount_path, host_path: v.host_path || '' }));
		}
		if (newCpuLimit) params.cpu_limit = newCpuLimit;
		if (newMemoryLimit) params.memory_limit = newMemoryLimit;
		const subdomainTrimmed = newSubdomain.trim();
		if (subdomainTrimmed && !installLanIp && !installHostNet) params.subdomain = subdomainTrimmed;
		if (newNetwork) params.network = newNetwork;
		if (newStaticIp.trim()) params.static_ip = newStaticIp.trim();
		if (newRegistryCredentialId) params.registry_credential_ids = [newRegistryCredentialId];
		return {
			kind: 'simple',
			name: appName,
			image: newImage,
			install_params: params,
			allow_unsafe: newAllowUnsafe,
			registry_credential_ids: newRegistryCredentialId ? [newRegistryCredentialId] : []
		};
	}

	function simpleUpdateBody(name: string): Record<string, unknown> {
		const params: Record<string, unknown> = { name, image: newImage };
		if (newPorts.length > 0 && !installLanIp && !installHostNet) {
			params.ports = expandPortRows(newPorts);
		}
		if (newEnvs.length > 0) {
			// Drop image-default rows unless the user explicitly clicked
			// Override on them. Without this, every Edit + Save would
			// pin all image defaults into req.env.
			params.env = newEnvs
				.filter((e) => e.name && (!e.is_image_default || e.overriding))
				.map((e) => ({ name: e.name, value: e.value }));
		}
		if (newVolumes.length > 0) {
			params.volumes = newVolumes
				.filter((v) => v.name && v.mount_path)
				.map((v) => ({ name: v.name, mount_path: v.mount_path, host_path: v.host_path || '' }));
		}
		if (newCpuLimit) params.cpu_limit = newCpuLimit;
		if (newMemoryLimit) params.memory_limit = newMemoryLimit;
		params.allow_unsafe = newAllowUnsafe;
		// Round-trip the managed-network attachment so Edit doesn't detach it.
		if (newNetwork) params.network = newNetwork;
		if (newStaticIp.trim()) params.static_ip = newStaticIp.trim();
		params.registry_credential_ids = newRegistryCredentialId ? [newRegistryCredentialId] : [];
		// A blank subdomain field is left to the engine, which preserves the
		// existing subdomain rather than dropping it.
		if (newSubdomain.trim() && !installLanIp && !installHostNet) params.subdomain = newSubdomain.trim();
		return params;
	}

	async function editApp(name: string): Promise<boolean> {
		const config = await withToast(() => client.call<AppConfig>('apps.config', { name }), '');
		if (!config) return false;
		editingApp = name;
		newName = config.name;
		newImage = config.image;
		newPorts = config.ports.map((p) => ({
			name: p.name,
			container_port: p.container_port,
			host_port: p.host_port?.toString() ?? '',
			protocol: p.protocol
		}));
		newEnvs = config.env.map((e) => ({
			name: e.name,
			value: e.value,
			is_image_default: e.is_image_default ?? false,
			overriding: false
		}));
		newVolumes = config.volumes.map((v) => ({ name: v.name, mount_path: v.mount_path, host_path: v.host_path }));
		newCpuLimit = config.cpu_limit ?? '';
		newMemoryLimit = config.memory_limit ?? '';
		newAllowUnsafe = config.allow_unsafe ?? false;
		newNetwork = config.network ?? '';
		newStaticIp = config.static_ip ?? '';
		newRegistryCredentialId = config.registry_credential_ids?.[0] ?? '';
		inspectSequence++;
		inspecting = false;
		inspectingImage = '';
		// Pre-fill the existing subdomain so it's visible and round-trips on
		// Save — otherwise an empty field would drop the ingress.
		newSubdomain = config.subdomain ?? '';
		void loadAppNetworks();
		return true;
	}

	function resetForm() {
		// Simple-installer create form. One field per line so a newly
		// added `new*` state var only needs to land here in addition
		// to its declaration — the scan-for-omissions cost stays
		// linear instead of hiding inside a dense one-liner.
		newName = '';
		newImage = '';
		newPorts = [];
		newEnvs = [];
		newVolumes = [];
		newCpuLimit = '';
		newMemoryLimit = '';
		newAllowUnsafe = false;
		newSubdomain = '';
		newSubdomainConflict = '';
		newNetwork = '';
		newStaticIp = '';
		newRegistryCredentialId = '';
		installTried = false;
		lastInspectedImage = '';
		inspectSequence++;
		inspecting = false;
		inspectingImage = '';
		subpathRecipe = null;
	}

	/** Debounced 300ms check of the install-form Subdomain field against
	 * engine state. Same RPC and sequence guard as the per-app dialog so a
	 * stale slow response can't overwrite a fresh fast one. */
	function scheduleNewSubdomainConflictCheck() {
		if (newSubdomainCheckTimer) clearTimeout(newSubdomainCheckTimer);
		const trimmed = newSubdomain.trim();
		if (!trimmed) {
			newSubdomainConflict = '';
			return;
		}
		newSubdomainCheckSeq += 1;
		const seq = newSubdomainCheckSeq;
		const appName = (newName || '').trim().toLowerCase();
		newSubdomainCheckTimer = setTimeout(async () => {
			try {
				const reason = await client.call<string>('apps.ingress.check_conflict', {
					name: appName,
					subdomain: trimmed
				});
				if (seq === newSubdomainCheckSeq) {
					newSubdomainConflict = reason ?? '';
				}
			} catch {
				/* leave the previous result rather than flashing "no conflict" */
			}
		}, 300);
	}

	function cancelEdit() {
		editingApp = null;
		portConflicts = [];
		resetForm();
	}

		/**
	 * Uninstall. Both engine methods take `keep_data` now (default false, which is
	 * the old behaviour); this dialog never picks a side for the operator:
	 *
	 *   1. the first question is the recommended one - uninstall and KEEP the
	 *      Docker volumes, naming the bind sources that survive either way;
	 *   2. answering "delete data" opens a second, destructive question. Only a
	 *      second explicit confirmation deletes volumes, because that answer is
	 *      irreversible while "keep" is not.
	 *
	 * Host bind mounts under /fs or /appdata are never deleted by either path -
	 * they belong to the storage layer, not to the app - and the dialog says so
	 * instead of implying the choice covers them.
	 */async function removeApp(app: App) {
		const paths = await uninstallPaths(app);
		// Two explicit answers, never an implicit one. The first dialog is the
		// recommended path (uninstall, keep the volumes); its "cancel" leads to the
		// destructive question rather than aborting, because "no, not like that"
		// and "delete everything" are different intents and the second one needs a
		// second, clearly labelled confirmation.
		const keepBody =
			app.kind === 'compose'
				? i18n.t('apps.uninstallKeepBodyCompose')
				: paths.length > 0
					? i18n.t('apps.uninstallKeepBodySimple', { paths: paths.join(', ') })
					: i18n.t('apps.uninstallNoBindPaths');
		const keep = await confirm(i18n.t('apps.uninstallTitle', { name: app.name }), keepBody, {
			confirmLabel: i18n.t('apps.uninstallKeepData'),
			cancelLabel: i18n.t('apps.uninstallDeleteData')
		});
		let keepData = true;
		if (!keep) {
			const deleteBody =
				app.kind === 'compose'
					? i18n.t('apps.uninstallComposeBody')
					: i18n.t('apps.uninstallDeleteBody');
			const drop = await confirm(
				i18n.t('apps.uninstallDeleteTitle', { name: app.name }),
				deleteBody,
				{ confirmLabel: i18n.t('apps.uninstallDeleteData') }
			);
			if (!drop) return;
			keepData = false;
		}
		await withToast(
			async () => {
				try {
					await client.call('apps.remove', { name: app.name, keep_data: keepData });
				} catch (e: unknown) {
					// The remove RPC takes a few seconds (docker stop + rm
					// + ingress detach) and can land on a brief WS blip.
					// Verify the actual state after a reconnect before
					// surfacing the failure.
					const msg =
						e instanceof Error
							? e.message
							: typeof e === 'object' && e !== null && 'message' in e
								? String((e as { message: unknown }).message)
								: String(e);
					if (msg !== 'WebSocket disconnected') throw e;
					try {
						const list = await client.call<App[]>('apps.list');
						if (!list.some((a) => a.name === app.name)) return;
					} catch {
						/* fall through */
					}
					throw e;
				}
			},
			i18n.t('apps.toastAppRemoved')
		);
		if (view.selectedApp === app.name) view.selectedApp = null;
		await refresh();
	}

	/** The bind sources that survive an uninstall, as far as they are provable. */
	async function uninstallPaths(app: App): Promise<string[]> {
		if (app.kind === 'compose') return [];
		if (drawerConfig?.name === app.name) return dataLocations(drawerConfig.volumes);
		try {
			const config = await client.call<AppConfig>('apps.config', { name: app.name });
			return dataLocations(config.volumes);
		} catch {
			return [];
		}
	}

	async function stopApp(name: string) {
		await withToast(() => client.call('apps.stop', { name }), i18n.t('apps.toastStopped'));
		await refresh();
	}

	async function startApp(name: string) {
		await withToast(() => client.call('apps.start', { name }), i18n.t('apps.toastStarted'));
		await refresh();
	}

	async function restartApp(name: string) {
		await withToast(() => client.call('apps.restart', { name }), i18n.t('apps.toastRestarted'));
		await refresh();
	}

	async function pullApp(name: string) {
		await streamDeploy({ kind: 'pull', name });
		await refresh();
	}

	async function pruneDocker() {
		const result = await withToast(() => client.call<PruneResult>('apps.prune'), i18n.t('apps.toastPruneDone'));
		if (result) {
			await withToast(async () => {
				const msg = i18n.t('apps.toastPruneResult', {
					count: result.images_removed,
					size: formatBytes(result.space_reclaimed_bytes)
				});
				return msg;
			}, '');
		}
		await refresh();
	}

	/**
	 * Window-aware navigation.
	 *
	 * In route mode this is a normal `goto`. In window mode a desktop app must not
	 * replace the whole tab, so a target that the registry can host becomes a
	 * second window through `host.openWindow()`, and anything else (the terminal,
	 * which is not a desktop app yet) falls back to `goto` — surprising, but
	 * better than a link that silently does nothing.
	 */
	function navigate(href: string, appId?: string): void {
		if (host.windowId !== null && appId) {
			const opened = host.openWindow(appId);
			if (opened) return;
		}
		void goto(href);
	}

	async function openShell(name: string) {
		// apps.exec_command errors when the container has no shell (scratch
		// or distroless images). Without the try/catch the rejected promise
		// silently swallowed the click: no goto, no toast, the user just saw
		// nothing happen.
		let cmd: string;
		try {
			cmd = await client.call<string>('apps.exec_command', { name });
		} catch (e) {
			const msg =
				e instanceof Error
					? e.message
					: typeof e === 'object' && e !== null && 'message' in e
						? String((e as { message: unknown }).message)
						: String(e);
			await withToast(async () => {
				throw new Error(msg);
			}, '');
			return;
		}
		void goto(`/terminal?cmd=${encodeURIComponent(cmd)}`);
	}

	async function inspectApp(name: string) {
		inspectName = name;
		inspectData = i18n.t('apps.loading');
		try {
			const result = await client.call<unknown>('apps.inspect', { name });
			inspectData = JSON.stringify(result, null, 2);
		} catch (e) {
			inspectData = i18n.t('apps.failedToInspect', { error: String(e) });
		}
	}

	async function showLogs(name: string, kind: string) {
		logsApp = name;
		logsContent = i18n.t('apps.loading');
		try {
			if (kind === 'container') {
				logsContent = await client.call<string>('apps.container.logs', { container_id: name, tail: 200 });
			} else {
				const method = kind === 'compose' ? 'apps.compose.logs' : 'apps.logs';
				logsContent = await client.call<string>(method, { name, tail: 200 });
			}
		} catch (e) {
			logsContent = i18n.t('apps.failedToLoadLogs', { error: String(e) });
		}
	}

	async function editCompose(name: string): Promise<boolean> {
		const content = await withToast(
			() =>
				client.call<{ compose_file: string; env_file: string | null; registry_credential_ids?: string[] }>(
					'apps.compose.get',
					{ name }
				),
			''
		);
		if (content === undefined) return false;
		editingCompose = name;
		composeName = name;
		composeContent = content.compose_file;
		composeEnv = content.env_file ?? '';
		composeRegistryCredentialIds = content.registry_credential_ids ?? [];
		await loadIngresses();
		newIngressPort = getIngress(name)?.host_port ?? null;
		checkComposePortConflicts();
		// Pre-fill the unsafe flag from the live apps list — compose apps store
		// it in .nasty-meta.json next to the yaml; the engine surfaces it on App.
		composeAllowUnsafe = apps.find((a) => a.name === name)?.unsafe_mode ?? false;
		return true;
	}

	function cancelCompose() {
		editingCompose = null;
		portConflicts = [];
		composePortErrorLines = [];
		composePortLineMap = new Map();
		deviceMissing = [];
		composeDeviceErrorLines = [];
		composeDeviceLineMap = new Map();
		volumeMismatches = [];
		composeLint = null;
		if (composeLintTimer) {
			clearTimeout(composeLintTimer);
			composeLintTimer = null;
		}
		composeTcpPorts = [];
		newIngressPort = null;
		composeName = '';
		composeContent = '';
		composeEnv = '';
		composeTried = false;
		composeAllowUnsafe = false;
		composeRegistryCredentialIds = [];
	}

	// ── Ingress ──────────────────────────────────────────────
	let ingresses: AppIngress[] = $state([]);

	async function loadIngresses() {
		try {
			ingresses = await client.call('apps.ingress.list');
		} catch {
			ingresses = [];
		}
	}

	function getIngress(appName: string) {
		return ingresses.find((r) => r.name === appName);
	}

	/** Pick the port the reverse-proxy "Open" button should target. Prefers
	 * the user's chosen ingress port; falls back to the first TCP port.
	 * Returns null when the app has no TCP-reachable port. */
	function primaryPort(app: App): MappedPort | null {
		const ing = getIngress(app.name);
		if (ing && app.ports) {
			const match = app.ports.find((p) => p.host_port === ing.host_port);
			if (match) return match;
		}
		return (app.ports ?? []).find((p) => p.protocol?.toLowerCase() === 'tcp') ?? null;
	}

	let switchingIngressFor = $state<string | null>(null);

	async function setIngressPort(appName: string, hostPort: number) {
		switchingIngressFor = appName;
		try {
			const current = getIngress(appName);
			await withToast(
				() =>
					client.call('apps.ingress.set', {
						name: appName,
						host_port: hostPort,
						// Sticky: switching the host port shouldn't drop a
						// subdomain choice the operator already made.
						subdomain: current?.subdomain ?? null
					}),
				i18n.t('apps.toastIngressSet', { name: appName, port: hostPort })
			);
			await loadIngresses();
		} finally {
			switchingIngressFor = null;
		}
	}

	// ── Subdomain mode dialog ────────────────────────────────
	let subdomainDialog = $state<{ appName: string; value: string; host_port: number } | null>(null);
	let dialogTcpPorts = $derived(
		subdomainDialog
			? (apps.find((a) => a.name === subdomainDialog!.appName)?.ports ?? []).filter(
					(p) => p.protocol?.toLowerCase() === 'tcp'
				)
			: []
	);
	let subdomainConflict = $state('');
	let subdomainCheckSeq = 0;
	let subdomainCheckTimer: ReturnType<typeof setTimeout> | null = null;

	function openSubdomainDialog(appName: string) {
		const current = getIngress(appName);
		// When no ingress exists (the post-install probe disabled one for a
		// haze-class app), fall back to the app's first TCP port so saveSubdomain
		// can synthesise a fresh ingress.
		const app = apps.find((a) => a.name === appName);
		const fallbackPort = app?.ports?.find((p) => p.protocol?.toLowerCase() === 'tcp')?.host_port;
		const host_port = current?.host_port ?? fallbackPort ?? 0;
		subdomainDialog = { appName, value: current?.subdomain ?? '', host_port };
		subdomainConflict = '';
	}

	/** Debounced conflict check — runs 300ms after the operator stops
	 * typing so we don't fire an RPC on every keystroke. */
	function scheduleSubdomainConflictCheck() {
		if (subdomainCheckTimer) clearTimeout(subdomainCheckTimer);
		const dialog = subdomainDialog;
		if (!dialog) return;
		const trimmed = dialog.value.trim();
		if (!trimmed) {
			subdomainConflict = '';
			return;
		}
		subdomainCheckSeq += 1;
		const seq = subdomainCheckSeq;
		subdomainCheckTimer = setTimeout(async () => {
			try {
				const reason = await client.call<string>('apps.ingress.check_conflict', {
					name: dialog.appName,
					subdomain: trimmed
				});
				if (seq === subdomainCheckSeq) {
					subdomainConflict = reason ?? '';
				}
			} catch {
				/* Network glitch — leave the previous result rather than
				   flashing a misleading "no conflict" when we can't tell. */
			}
		}, 300);
	}

	async function saveSubdomain() {
		if (!subdomainDialog) return;
		const { appName, value, host_port } = subdomainDialog;
		const current = getIngress(appName);
		const subdomain = value.trim() || null;
		// No-op guard for the haze-class case: app has no current ingress AND
		// operator saved with an empty subdomain.
		if (!current && !subdomain) {
			subdomainDialog = null;
			return;
		}
		if (host_port === 0) {
			subdomainDialog = null;
			return;
		}
		switchingIngressFor = appName;
		try {
			await withToast(
				() =>
					client.call('apps.ingress.set', {
						name: appName,
						host_port,
						subdomain
					}),
				subdomain
					? i18n.t('apps.toastIngressSubdomain', { name: appName, subdomain })
					: i18n.t('apps.toastIngressPath', { name: appName })
			);
			await loadIngresses();
			subdomainDialog = null;
		} finally {
			switchingIngressFor = null;
		}
	}

	// ── Installed strip ──────────────────────────────────────
	const strip = $derived(installedStrip(apps, view.search));
	// R88 (v3.1 P1): state filter for installed apps — real `app.status` only.
	type InstalledState = 'all' | 'running' | 'stopped';
	let installedState = $state<InstalledState>('all');
	const stripRowsAll = $derived.by(() =>
		strip.shown
			.map((name) => apps.find((a) => a.name === name))
			.filter((app): app is App => app !== undefined)
	);
	const stripRows = $derived(
		installedState === 'all'
			? stripRowsAll
			: installedState === 'running'
				? stripRowsAll.filter((app) => app.status === 'running')
				: stripRowsAll.filter((app) => app.status !== 'running')
	);
	const stripRunning = $derived(stripRowsAll.filter((app) => app.status === 'running').length);

	// ── Drawer data ──────────────────────────────────────────
	/** `apps.config` for the app in the drawer (bind sources live there). */
	let drawerConfig = $state<AppConfig | null>(null);

	async function loadDrawerData(name: string) {
		drawerConfig = null;
		const app = apps.find((a) => a.name === name);
		if (!app) return;
		if (app.kind === 'simple') {
			try {
				drawerConfig = await client.call<AppConfig>('apps.config', { name });
			} catch {
				drawerConfig = null;
			}
		}
		// The template link is resolved from the library, which is loaded lazily
		// in route mode and may not be there for a deep-linked drawer.
		if ((app.template_id ?? '').trim() !== '' && templateState !== 'ready') {
			await loadTemplates();
		}
	}

	$effect(() => {
		const name = view.selectedApp;
		if (!name) {
			drawerConfig = null;
			return;
		}
		void loadDrawerData(name);
	});

	const selectedAppRow = $derived(
		view.selectedApp === null ? null : (apps.find((a) => a.name === view.selectedApp) ?? null)
	);

	async function openAppDrawer(name: string) {
		view.selectedApp = name;
	}

	async function containerAction(container: AppContainer, action: 'shell' | 'logs' | 'inspect') {
		if (action === 'shell') {
			void goto(`/terminal?cmd=${encodeURIComponent(`docker exec -it ${container.container_id} /bin/sh`)}`);
		} else if (action === 'logs') {
			await showLogs(container.container_id, 'container');
		} else {
			await inspectApp(container.name);
		}
	}

	// ── Official templates ───────────────────────────────────
	/** Data state of the template library (`loading` while the list loads). */
	let templateState = $state<TemplateLibraryState>('loading');
	let templateUnavailableReason = $state<TemplateLibraryUnavailableReason | undefined>(undefined);
	let templateList = $state<AppTemplate[]>([]);

	/**
	 * Extra template→app links seen in `apps.template.install` results.
	 *
	 * The durable source of truth is `App.template_id`: the engine stores the id
	 * with the compose project and `apps.list` returns it, so the gallery marks
	 * installed cards from the app records after any reload. These records are only
	 * a fallback for an engine that reports `template_id` from the install result
	 * but not on the app record; they never add an app that is not in the list.
	 */
	let templateInstallRecords = $state<TemplateInstallRecord[]>([]);

	async function loadTemplates() {
		// Ready is final for this visit: the library is versioned on the box and
		// does not change under a view that just listed it. Unavailable is
		// retried on every open, because the operator may have just installed
		// the library (or reconnected to a different engine).
		if (templateState === 'ready') return;
		templateState = 'loading';
		const result = await loadTemplateLibrary((method) => client.call(method));
		templateList = result.templates;
		templateUnavailableReason = result.reason;
		templateState = result.state;
	}

	/** The template being configured. */
	let templateDraft = $state<AppTemplate | null>(null);
	let templateDetail = $state<AppTemplateDetail | null>(null);
	let templateDetailLoading = $state(false);
	let templateDetailError = $state('');
	let templateDetailSeq = 0;
	let templateName = $state('');
	let templateValues = $state<ParamValues>({});
	let templateTried = $state(false);
	let templateInstalling = $state(false);
	let templateInstallError = $state('');
	let templatePickerParam = $state<string | null>(null);
	let showComposePreview = $state(false);

	/**
	 * Optional dedicated storage for the template being created.
	 *
	 * With the switch off the request carries none of this, so a plain install
	 * sends exactly what the page sent before provisioning existed. Everything
	 * here is validated by `$lib/app-provisioning`, which mirrors the engine's own
	 * refusals so Create is never enabled for a request guaranteed to fail.
	 */
	let provisioning = $state<ProvisioningDraft>(emptyProvisioningDraft());
	const derivedSubvolumeName = $derived(deriveSubvolumeName(templateName));
	const provisioningIssues = $derived(provisioningErrors(provisioning, templateName));
	const provisioningRows = $derived(
		provisioningSummary(provisioning, templateName, (key, params) => i18n.t(key, params))
	);

	function toggleProvisioningSubvolume() {
		provisioning = {
			...provisioning,
			subvolume: { ...provisioning.subvolume, enabled: !provisioning.subvolume.enabled }
		};
	}

	function setProvisioningSubvolume(patch: Partial<ProvisioningDraft['subvolume']>) {
		provisioning = { ...provisioning, subvolume: { ...provisioning.subvolume, ...patch } };
	}

	function setProvisioningRetention(patch: Partial<ProvisioningDraft['retention']>) {
		provisioning = { ...provisioning, retention: { ...provisioning.retention, ...patch } };
	}

	function setProvisioningSchedule(patch: Partial<ProvisioningDraft['schedule']>) {
		provisioning = { ...provisioning, schedule: { ...provisioning.schedule, ...patch } };
	}

	/** Detail wins once loaded; before that the list entry is enough to render
	 *  the form (the contract gives every entry the full `params` array). */
	const templateParams = $derived(templateDetail?.params ?? templateDraft?.params ?? []);
	const templateParamErrors = $derived(validateTemplateParams({ params: templateParams }, templateValues));
	const templateNameInvalid = $derived(!!templateName && !isValidAppName(templateName));
	const templateFormValid = $derived(
		!!templateName &&
			isValidAppName(templateName) &&
			Object.keys(templateParamErrors).length === 0 &&
			!hasProvisioningErrors(provisioningIssues)
	);
	const templatePortSummaries = $derived(
		summarizeTemplatePorts({ ports: templateDraft?.ports ?? [] }, templateValues)
	);
	const templateVolumeSummaries = $derived(
		summarizeTemplateVolumes({ volumes: templateDraft?.volumes ?? [] }, templateValues)
	);
	/** Display-only compose preview (engine re-renders the real file). */
	const templatePreview = $derived(
		templateDetail?.compose
			? renderComposePreview(templateDetail.compose, { params: templateParams }, templateValues)
			: ''
	);
	const templatePreviewUnresolved = $derived(
		templatePreview ? unresolvedComposePlaceholders(templatePreview) : []
	);

	function paramError(paramId: string) {
		return templateParamErrors[paramId];
	}

	/** Show a field's error once the operator has typed in it, or after a
	 *  submit attempt — never as a wall of red on a freshly opened form. */
	function showParamError(paramId: string): boolean {
		const error = templateParamErrors[paramId];
		if (!error) return false;
		const value = templateValues[paramId];
		return templateTried || value === true || String(value ?? '').trim() !== '';
	}

	function setTemplateValue(paramId: string, value: ParamValue) {
		templateValues = { ...templateValues, [paramId]: value };
	}

	async function openTemplateCreate(template: AppTemplate) {
		templateDraft = template;
		templateDetail = null;
		templateDetailError = '';
		templateDetailLoading = true;
		templateName = suggestInstanceName(template.id);
		templateValues = seedParamValues(template);
		templateTried = false;
		templateInstallError = '';
		showComposePreview = false;
		provisioning = emptyProvisioningDraft();
		const seq = ++templateDetailSeq;
		try {
			const raw = await client.call<unknown>('apps.template.get', { id: template.id });
			if (seq !== templateDetailSeq || templateDraft?.id !== template.id) return;
			const detail = normalizeTemplateDetail(raw);
			if (!detail) {
				templateDetailError = i18n.t('apps.templates.unavailableBody');
				return;
			}
			templateDetail = detail;
			// `defaults` from the detail is the authoritative seeding; re-seed so a
			// template whose list entry omitted defaults opens with the engine's
			// values rather than with empty fields.
			templateValues = seedParamValues(detail);
		} catch (error) {
			if (seq !== templateDetailSeq) return;
			// Not a toast: the form can still be submitted with the values the
			// operator can see, and the engine is the final judge.
			templateDetailError = errorMessage(error);
		} finally {
			if (seq === templateDetailSeq) templateDetailLoading = false;
		}
	}

	function closeTemplateCreate() {
		templateDetailSeq++;
		templateDraft = null;
		templateDetail = null;
		templateDetailLoading = false;
		templateDetailError = '';
		templateInstalling = false;
		templateInstallError = '';
		templateTried = false;
		templateValues = {};
		templatePickerParam = null;
		showComposePreview = false;
		provisioning = emptyProvisioningDraft();
	}

	function pickTemplatePath(path: string) {
		if (templatePickerParam) setTemplateValue(templatePickerParam, path);
		templatePickerParam = null;
	}

	/** App whose `apps.template.update` call is in flight. */
	let templateUpdating = $state<string | null>(null);
	/** The engine's refusal per app, kept so the exact text stays readable. */
	let templateUpdateErrors = $state<Record<string, string>>({});

	/**
	 * Re-deploy one app from the template it was installed from.
	 *
	 * The engine re-renders the template with the parameters the INSTALL
	 * persisted — never the template's current defaults — so the app's host
	 * ports and bind paths are reproduced. Every refusal comes back as a message
	 * that names the app and, when there is one, the parameter.
	 */
	async function updateFromTemplate(appName: string) {
		if (templateUpdating) return;
		templateUpdating = appName;
		templateUpdateErrors = { ...templateUpdateErrors, [appName]: '' };
		try {
			await client.call<unknown>('apps.template.update', { name: appName });
			await refresh();
			success(i18n.t('apps.templates.toastUpdated', { name: appName }));
		} catch (error) {
			templateUpdateErrors = { ...templateUpdateErrors, [appName]: errorMessage(error) };
		} finally {
			templateUpdating = null;
		}
	}

	// ── Drawer projection (needs the template library, hence this position) ──
	/** The template the selected app was installed from, when it is in the library. */
	const selectedTemplate = $derived(
		selectedAppRow?.template_id
			? (templateList.find((t) => t.id === selectedAppRow?.template_id) ?? null)
			: null
	);
	const selectedTemplateUpdatable = $derived(isUpdatableFromTemplate(selectedAppRow));
	/** Reverse-proxy URL for the drawer's Open button, or null when unrouted. */
	const drawerProxyHref = $derived.by(() => {
		if (!selectedAppRow) return null;
		const ingress = getIngress(selectedAppRow.name);
		if (!ingress) return null;
		if (ingress.subdomain) return `https://${ingress.subdomain}/`;
		return `/apps/${selectedAppRow.name}/`;
	});
	const drawerDirectHref = $derived.by(() => {
		if (!selectedAppRow || typeof window === 'undefined') return null;
		const port = primaryPort(selectedAppRow);
		return port ? `http://${window.location.hostname}:${port.host_port}` : null;
	});

	// ── Wizard ───────────────────────────────────────────────
	const wizard = $derived(view.wizard);
	const wizardStepList = $derived(wizardSteps(view.wizard));
	const wizardIndex = $derived(wizardStepIndex(view.wizard));
	const wizardTitle = $derived(
		wizard.mode === 'edit'
			? i18n.t('apps.wizard.editTitle', { name: editingApp ?? editingCompose ?? '' })
			: i18n.t('apps.wizard.title')
	);

	/**
	 * What the wizard's Continue/Install button may do right now.
	 *
	 * `formValid` re-states each source's own validation (the template form's
	 * derived validator, the simple installer's name/image rules, the compose
	 * editor's name + non-empty body). It is deliberately NOT a second
	 * implementation of any of them — each value is the same derived expression
	 * the form itself renders its errors from.
	 */
	const wizardFacts = $derived.by(() => {
		const sourceChosen = wizard.source === 'template' ? wizardTemplateId(wizard) !== null : true;
		let formValid = false;
		if (wizard.source === 'template') {
			formValid = templateFormValid;
		} else if (wizard.source === 'compose') {
			const name = editingCompose ? composeName : composeName.toLowerCase();
			formValid =
				name.trim() !== '' &&
				composeContent.trim() !== '' &&
				(editingCompose ? isValidExistingAppName(name) : isValidAppName(name));
		} else {
			formValid =
				(editingApp !== null || newName.trim() !== '') &&
				newImage.trim() !== '' &&
				(editingApp !== null || isValidAppName(newName.toLowerCase())) &&
				!newSubdomainConflict &&
				!registryCredentialRequired;
		}
		const submittable = formValid && !templateInstalling && !deploying;
		return { sourceChosen, formValid, submittable };
	});

	/** Primary footer label: Continue, Install/Save, or Close when finished. */
	const wizardPrimaryLabel = $derived.by(() => {
		if (wizard.step === 'progress') return i18n.t('apps.wizard.close');
		if (wizard.step === 'review') {
			return wizard.mode === 'edit' ? i18n.t('apps.wizard.save') : i18n.t('apps.wizard.install');
		}
		return i18n.t('apps.wizard.continue');
	});

	const wizardPrimaryDisabled = $derived(
		wizard.step === 'progress'
			? wizardBusy(wizard)
			: !wizardCanAdvance(wizard, wizardFacts) || templateInstalling || deploying
	);

	function openInstallWizard() {
		if (!status?.enabled) {
			showEnablePrompt = true;
			return;
		}
		view.selectedApp = null;
		editingApp = null;
		editingCompose = null;
		installTried = false;
		composeTried = false;
		// A fresh install always starts with one HTTP port row pre-filled, which
		// is what the old form did; the operator edits or removes it.
		if (newPorts.length === 0) {
			newPorts = [{ name: 'http', container_port: 80, host_port: '', protocol: 'TCP' }];
		}
		openWizard(view, { mode: 'install', source: 'template' });
	}

	/** A gallery card: the source IS the template that was clicked. */
	async function startInstallFromTemplate(template: AppTemplate) {
		view.selectedApp = null;
		editingApp = null;
		editingCompose = null;
		openWizard(view, { mode: 'install', source: 'template', templateId: template.id });
		await openTemplateCreate(template);
	}

	/** Pick the source in the wizard's first step (template needs a template). */
	function chooseSource(source: InstallSource) {
		wizard.source = source;
		if (source !== 'template') {
			// Leaving the template source drops the draft so an image/compose
			// install cannot carry a half-filled template form along.
			wizard.templateId = null;
			if (templateDraft) closeTemplateCreate();
		}
	}

	/** Source-step template picker: same gallery component, same data. */
	async function pickTemplateInWizard(template: AppTemplate) {
		wizard.templateId = template.id;
		await openTemplateCreate(template);
	}

	async function startEdit(app: App) {
		view.selectedApp = null;
		if (app.kind === 'compose') {
			if (!await editCompose(app.name)) return;
			openWizard(view, { mode: 'edit', source: 'compose' });
		} else {
			if (!await editApp(app.name)) return;
			openWizard(view, { mode: 'edit', source: 'image' });
		}
	}

	function requestCloseWizard() {
		// A running deploy owns the surface: closing would hide an install that
		// is still happening server-side.
		if (wizardBusy(wizard)) return;
		cancelEdit();
		cancelCompose();
		if (templateDraft) closeTemplateCreate();
		closeDeployLog();
		portConflicts = [];
		installTried = false;
		composeTried = false;
		closeWizard(view);
	}

	function onWizardOpenChange(open: boolean) {
		if (!open) requestCloseWizard();
	}

	/**
	 * Validate the current source's form the SAME way its submit handler always
	 * did — including flipping the "tried" flag so the amber required-field
	 * decoration appears exactly when the operator pressed the button.
	 */
	function validateBeforeSubmit(): boolean {
		if (wizard.mode === 'edit') {
			if (wizard.source === 'compose') {
				if (!editingCompose || !composeContent.trim()) {
					composeTried = true;
					return false;
				}
				return true;
			}
			if (!editingApp || !newImage) {
				installTried = true;
				return false;
			}
			return !registryCredentialRequired;
		}
		if (wizard.source === 'template') {
			templateTried = true;
			return templateFormValid;
		}
		if (wizard.source === 'compose') {
			composeTried = true;
			if (!composeName || !composeContent.trim()) return false;
			const name = composeName.toLowerCase();
			return isValidAppName(name);
		}
		installTried = true;
		if (!newName || !newImage) return false;
		if (!isValidAppName(newName.toLowerCase())) return false;
		if (newSubdomainConflict) return false;
		return !registryCredentialRequired;
	}

	async function submitWizard() {
		if (wizardBusy(wizard) || !wizardFacts.formValid) return;
		if (!validateBeforeSubmit()) return;
		wizardStartProgress(wizard);
		if (wizard.mode === 'edit') {
			if (wizard.source === 'compose') await commitCompose();
			else await commitSimpleEdit();
			return;
		}
		if (wizard.source === 'template') await commitTemplate();
		else if (wizard.source === 'compose') await commitCompose();
		else await commitSimpleInstall();
	}

	/** Image/container install — the original `install()` payload + stream. */
	async function commitSimpleInstall() {
		if (!await waitForDocker()) {
			wizardFinish(wizard, false);
			return;
		}
		const appName = newName.toLowerCase();
		const ok = await streamDeploy(simpleInstallBody(appName));
		wizardFinish(wizard, ok);
		await refresh();
		if (ok) {
			resetForm();
			view.tab = 'catalogue';
		}
	}

	/** Edit an existing simple app — the original `updateApp` path. */
	async function commitSimpleEdit() {
		if (!editingApp) {
			wizardFinish(wizard, false);
			return;
		}
		if (!await waitForDocker()) {
			wizardFinish(wizard, false);
			return;
		}
		const result = await withToast(
			() => client.call('apps.update', simpleUpdateBody(editingApp!), 300_000),
			i18n.t('apps.toastAppUpdated')
		);
		const ok = result !== undefined;
		if (ok) {
			editingApp = null;
			resetForm();
		}
		wizardFinish(wizard, ok);
		await refresh();
	}

	/** Compose deploy — create is `apps.compose.install`, edit is the same call
	 * with `editingCompose` set, exactly as the pre-wizard page did. */
	async function commitCompose() {
		if (!await waitForDocker()) {
			wizardFinish(wizard, false);
			return;
		}
		const name = editingCompose ? composeName : composeName.toLowerCase();
		if (!(editingCompose ? isValidExistingAppName(name) : isValidAppName(name))) {
			await withToast(async () => {
				throw new Error(i18n.t('apps.errInvalidNameShort'));
			}, '');
			wizardFinish(wizard, false);
			return;
		}
		const ok = await streamDeploy({
			kind: 'compose',
			name,
			compose_file: composeContent,
			env_file: composeEnv.trim() ? composeEnv : null,
			allow_unsafe: composeAllowUnsafe,
			ingress_host_port: newIngressPort,
			registry_credential_ids: composeRegistryCredentialIds
		});
		wizardFinish(wizard, ok);
		await refresh();
	}

	/** The one-click template path — `apps.template.install`, which the ENGINE
	 * routes through the same compose deploy (APP-STORE.md: no second installer). */
	async function commitTemplate() {
		if (!templateDraft) {
			wizardFinish(wizard, false);
			return;
		}
		// Captured before the close, so the fallback record below still knows
		// which template was being installed after the draft is cleared.
		const templateId = templateDraft.id;
		templateInstalling = true;
		templateInstallError = '';
		try {
			const result = await client.call<{
				name: string;
				template_id?: string;
				compose: string;
				provisioning?: { subvolume?: string; path?: string } | null;
			}>('apps.template.install', {
				id: templateDraft.id,
				name: templateName.trim(),
				params: serializeTemplateParams({ params: templateParams }, templateValues),
				// Optional dedicated storage. An empty object while the switch is
				// off, so a plain install sends exactly the request it always did.
				...provisioningBody(provisioning, templateName.trim())
			});
			const created = result?.name || templateName.trim();
			// The engine persists the link with the compose project and returns it
			// on `apps.list`, so the refresh below is what makes the gallery marker
			// durable. This record is only a fallback for an engine that does not
			// expose `template_id` on the app record.
			const recordedTemplateId = result?.template_id || templateId;
			templateInstallRecords = [...templateInstallRecords, { template_id: recordedTemplateId, name: created }];
			wizardFinish(wizard, true);
			await refresh();
			view.tab = 'catalogue';
			// The toast names the provisioned subvolume when the engine created
			// one, so "where did my data go" is answered in the same sentence.
			success(
				result?.provisioning?.subvolume
					? installToast(result, created, (key, params) => i18n.t(key, params))
					: i18n.t('apps.templates.toastInstalled', { name: created })
			);
		} catch (error) {
			// Refusals name the offending placeholder or parameter — keep that text
			// on screen next to the form instead of collapsing the wizard.
			templateInstallError = errorMessage(error);
			wizardFinish(wizard, false);
		} finally {
			templateInstalling = false;
		}
	}

	function wizardPrimary() {
		if (wizard.step === 'progress') {
			requestCloseWizard();
			return;
		}
		if (wizard.step === 'review') {
			void submitWizard();
			return;
		}
		if (wizardCanAdvance(wizard, wizardFacts)) wizardNext(wizard);
	}

	function wizardBackOne() {
		if (wizard.step === 'progress') {
			// A failed install goes back to the form it came from; a successful one
			// has nothing to go back to (the widget is torn down on close).
			if (!wizardBusy(wizard)) {
				wizard.step = 'review';
				wizard.phase = 'idle';
				closeDeployLog();
			}
			return;
		}
		wizardBack(wizard);
	}

	// ── Deep links / initial parameters ──────────────────────
	/**
	 * Apply `host.initial` ONCE, after the first refresh.
	 *
	 * Route mode gets this from `page.url.searchParams` (the adapter builds the
	 * host); window mode gets it from `openWindow`. The view itself never reads
	 * the browser's query string, which is what makes two windows safe (C4).
	 */
	async function applyInitial() {
		const appName = (host.initial.app ?? '').trim();
		const templateId = (host.initial.template ?? '').trim();

		if (appName) {
			// Open the drawer on that app rather than filtering it out of view:
			// the drawer is where the desktop shows one app's facts.
			view.selectedApp = appName;
			view.scrollTo = appName;
		}

		if (templateId) {
			await loadTemplates();
			const match = templateList.find((t) => t.id === templateId);
			if (match) await startInstallFromTemplate(match);
		}
	}

	/** Consume a reveal request once the card exists. Browser-only: the scroll
	 *  itself is verified by the browser gate, not by a unit test. */
	$effect(() => {
		const name = view.scrollTo;
		if (!name || typeof document === 'undefined') return;
		requestAnimationFrame(() => {
			document.getElementById(appCardId(name))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		});
		view.scrollTo = null;
	});

	// The template library is the catalogue's data source now, so it loads with
	// the view instead of behind a toggle.
	$effect(() => {
		if (view.tab === 'catalogue' && templateState === 'loading' && templateList.length === 0) {
			void loadTemplates();
		}
	});

	/** Card menu replacement: "open + then act" helpers used by the drawer. */
	async function openWithTemplateUpdate(name: string) {
		await updateFromTemplate(name);
	}
</script>

{#snippet deployOutput()}
	<div class="flex items-center gap-2">
		{#if deploying}
			<span class="h-3 w-3 animate-spin rounded-full border-2 border-muted border-t-green-400"></span>
		{:else if deployError}
			<span class="h-3 w-3 rounded-full bg-destructive"></span>
		{:else}
			<span class="h-3 w-3 rounded-full bg-success"></span>
		{/if}
		<span class="text-sm font-semibold">
			{deploying ? i18n.t('apps.deploying') : deployError ? i18n.t('apps.deployFailed') : i18n.t('apps.deployComplete')}
		</span>
	</div>
	<pre
		class="mt-2 max-h-72 min-h-40 flex-1 overflow-auto rounded-md border border-border bg-muted/40 p-3 text-xs font-mono whitespace-pre-wrap {deployError ? 'text-destructive-foreground' : 'text-success-foreground'}"
		id="deploy-output">{deployLog.join('\n')}</pre>
	{#if deployAction && deployAction.action === 'create_macvlan'}
		<div class="mt-2 flex items-center justify-between gap-2 rounded-md border border-border px-2 py-1.5">
			<span class="text-xs text-warning-foreground">{i18n.t('apps.macvlanHint', { bridge: deployAction.bridge })}</span>
			<Button size="xs" onclick={() => { const b = deployAction!.bridge; closeDeployLog(); openNetCreate(b); }}>
				{i18n.t('apps.createMacvlanOn', { bridge: deployAction.bridge })}
			</Button>
		</div>
	{/if}
{/snippet}

<!--
	The app centre's toolbar is rendered ABOVE the state chain, so its chrome
	exists from the first frame — the catalogue tab and its filter are controls,
	not data, and a window that shows nothing but "loading" until four RPCs land
	is indistinguishable from a failed mount (smoke A2/A10 read the window's
	content and its search box right after it opens). `view.tab` starts on
	`catalogue` in both modes, so the search is reachable without switching.
-->
{#snippet appCentreToolbar()}
	<div class="mb-4 flex flex-wrap items-center gap-2">
		<Button size="sm" onclick={openInstallWizard}>{i18n.t('apps.installApp')}</Button>
		<div class="seg" role="group" aria-label={i18n.t('apps.viewSwitch')}>
			<Button
				size="sm"
				variant="ghost"
				class="seg-item"
				aria-pressed={view.tab === 'catalogue'}
				onclick={() => (view.tab = 'catalogue')}
			>{i18n.t('apps.tabCatalogue')}</Button>
			<Button
				size="sm"
				variant="ghost"
				class="seg-item"
				aria-pressed={view.tab === 'runtime'}
				onclick={() => (view.tab = 'runtime')}
			>{i18n.t('apps.tabRuntime')}</Button>
		</div>
		{#if view.tab === 'catalogue'}
			<!-- The catalogue's filter. Offered whenever the catalogue is the active
			     tab: it narrows the installed strip AND marks the gallery, and an app
			     centre whose own search is missing is a control the operator cannot
			     reach. It used to appear only above three apps, which made it a
			     function of the data instead of a function of the tab. -->
			<Input
				type="search"
				class="h-8 w-52"
				aria-label={i18n.t('apps.searchInstalled')}
				placeholder={i18n.t('apps.filterPlaceholder')}
				value={view.search}
				oninput={(event) => (view.search = event.currentTarget.value)}
			/>
		{/if}
	</div>
{/snippet}

{@render appCentreToolbar()}

{#if loading}
	<!--
		The catalogue's OWN skeleton, not a bare "loading" line: the panel has a
		name and a subject before its data arrives, and it uses the same
		title/subtitle the gallery draws once ready, so the window does not jump.
	-->
	<Card>
		<CardContent class="pt-6">
			<h3 class="text-lg font-semibold">{i18n.t('apps.templates.title')}</h3>
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('apps.templates.subtitle')}</p>
			<p class="mt-3 text-sm text-muted-foreground" aria-busy="true">{i18n.t('apps.loading')}</p>
		</CardContent>
	</Card>
{:else if status?.enabled && status.storage_path && !status.storage_ok}
	<Card class="max-w-2xl border-destructive/40">
		<CardContent class="py-8">
			<h3 class="font-semibold text-destructive-foreground">{i18n.t('apps.storageUnavailableTitle')}</h3>
			<p class="mt-2 text-sm text-muted-foreground">
				{i18n.t('apps.storageUnavailableBody', { path: status.storage_path ?? '' })}
			</p>
			<p class="mt-2 text-sm text-muted-foreground">
				{i18n.t('apps.storageUnavailableHint')}
			</p>
			<div class="mt-4 flex flex-wrap gap-2">
				<Button size="sm" onclick={() => navigate('/filesystems', 'filesystems')}>
					{i18n.t('apps.reviewFilesystems')}
				</Button>
				<Button size="sm" variant="secondary" onclick={disableAppsForMissingStorage} disabled={disabling}>
					{disabling ? i18n.t('apps.disabling') : i18n.t('apps.disableRuntime')}
				</Button>
			</div>
		</CardContent>
	</Card>
{:else if filesystems.length === 0}
	<div class="flex flex-col items-center justify-center py-12 text-center">
		<p class="text-muted-foreground">{i18n.t('apps.needsFilesystem')}</p>
		<Button size="sm" class="mt-2" onclick={() => navigate('/filesystems?create', 'filesystems')}>
			{i18n.t('apps.createFilesystem')}
		</Button>
	</div>
{:else if status?.enabled && !status.running && startupTimedOut}
	<Card class="max-w-2xl border-destructive/40">
		<CardContent class="py-8 text-center">
			<p class="font-medium text-destructive-foreground">{i18n.t('apps.runtimeDidNotStart')}</p>
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('apps.runtimeDidNotStartBody')}</p>
			<div class="mt-4 flex justify-center gap-2">
				<Button size="sm" onclick={startStartupPolling}>{i18n.t('apps.retryStatusCheck')}</Button>
				<Button size="sm" variant="secondary" onclick={() => goto('/services?configure=docker')}>
					{i18n.t('apps.reviewDockerService')}
				</Button>
			</div>
		</CardContent>
	</Card>
{:else if status?.enabled && !status?.running}
	<Card class="mb-4">
		<CardContent class="py-8 text-center">
			<div class="mx-auto mb-4 h-8 w-8 animate-spin rounded-full border-4 border-muted border-t-primary"></div>
			<p class="font-medium">{i18n.t('apps.startingRuntime')}</p>
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('apps.startingRuntimeBody')}</p>
		</CardContent>
	</Card>
{:else}
	<!-- Runtime summary: always visible, both tabs. -->
	{#if status}
		<div class="surface mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm">
			<span class="flex items-center gap-2">
				<span class="size-2 rounded-full {status.running ? 'bg-[var(--success)]' : 'bg-destructive'}"></span>
				<span class="text-muted-foreground">Docker {status.docker_version ?? ''}</span>
			</span>
			{#if status.app_count > 0}
				<span class="text-muted-foreground">
					{i18n.t(status.app_count === 1 ? 'apps.appCountOne' : 'apps.appCountMany', { count: status.app_count })}
				</span>
			{/if}
			{#if status.memory_bytes}
				<span class="text-muted-foreground">{i18n.t('apps.ramUsed', { size: formatBytes(status.memory_bytes) })}</span>
			{/if}
			{#if status.disk_usage_bytes != null && status.disk_usage_bytes > 0}
				<span class="text-muted-foreground">{i18n.t('apps.diskUsed', { size: formatBytes(status.disk_usage_bytes) })}</span>
			{/if}
			{#if !status.storage_ok && status.storage_path}
				<span class="text-destructive-foreground">{i18n.t('apps.storageMissing')}</span>
			{/if}
		</div>
	{/if}

	{#if showEnablePrompt}
		<Card class="mb-4 max-w-xl">
			<CardContent class="py-6">
				<p class="mb-1 font-medium">{i18n.t('apps.needsDockerRuntime')}</p>
				<p class="mb-4 text-sm text-muted-foreground">{i18n.t('apps.enableBody')}</p>
				{#if filesystems.length === 0}
					<p class="mb-4 text-sm text-warning-foreground">{i18n.t('apps.needFilesystemBeforeEnabling')}</p>
					<Button variant="secondary" onclick={() => navigate('/filesystems', 'filesystems')}>
						{i18n.t('apps.goToFilesystems')}
					</Button>
				{:else}
					<div class="mb-4 flex items-center gap-2 text-sm">
						{#if filesystems.length > 1}
							<label for="apps-fs" class="text-muted-foreground">{i18n.t('apps.storageFilesystem')}</label>
							<select
								id="apps-fs"
								bind:value={selectedFs}
								class="h-8 rounded-md border border-input bg-transparent px-2 text-sm"
							>
								{#each filesystems as fs (fs.name)}
									<option value={fs.name}>{fs.name}</option>
								{/each}
							</select>
						{:else}
							<span class="text-muted-foreground">
								{i18n.t('apps.storageFilesystem')} <code class="font-mono">{selectedFs}</code>
							</span>
						{/if}
					</div>
					<div class="flex gap-2">
						<Button
							onclick={async () => {
								await enableApps();
								showEnablePrompt = false;
							}}
							disabled={enabling || !selectedFs}
						>
							{enabling ? i18n.t('apps.enabling') : i18n.t('apps.enableApps')}
						</Button>
						<Button variant="ghost" onclick={() => (showEnablePrompt = false)}>{i18n.t('common.cancel')}</Button>
					</div>
				{/if}
			</CardContent>
		</Card>
	{/if}

	{#if view.tab === 'catalogue'}
		<!-- Installed apps, pinned above the catalogue: what you HAVE first. -->
		<section class="mb-6" aria-labelledby="installed-heading">
			<div class="mb-2 flex items-center justify-between gap-3">
				<h3 id="installed-heading" class="text-[0.9375rem] font-semibold tracking-tight">{i18n.t('apps.installedApps')}</h3>
				{#if strip.total > 0}
					<span class="meta">
						{i18n.t('apps.installedCount', { count: strip.total })}
					</span>
				{/if}
			</div>
			{#if strip.total > 0}
				<div class="mb-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={i18n.t('apps.installedStateLabel')}>
					<Button size="xs" variant="ghost" class="seg-item" aria-pressed={installedState === 'all'} onclick={() => (installedState = 'all')}>{i18n.t('apps.installedStateAll')} ({stripRowsAll.length})</Button>
					<Button size="xs" variant="ghost" class="seg-item" aria-pressed={installedState === 'running'} onclick={() => (installedState = 'running')}>{i18n.t('apps.installedStateRunning')} ({stripRunning})</Button>
					<Button size="xs" variant="ghost" class="seg-item" aria-pressed={installedState === 'stopped'} onclick={() => (installedState = 'stopped')}>{i18n.t('apps.installedStateStopped')} ({stripRowsAll.length - stripRunning})</Button>
				</div>
			{/if}
			{#if strip.total === 0}
				<div class="empty">
					<p class="empty-title">{i18n.t('apps.noAppsInstalled')}</p>
					<p class="empty-text mt-1">{i18n.t('apps.installedHint')}</p>
				</div>
			{:else if stripRows.length === 0}
				<div class="flex items-center gap-2 rounded-md border border-border px-4 py-3">
					<p class="flex-1 text-sm text-muted-foreground">{view.search.trim() ? i18n.t('apps.searchNoMatch', { query: view.search.trim() }) : i18n.t('apps.installedStateEmpty')}</p>
					<Button size="xs" variant="outline" onclick={() => { view.search = ''; installedState = 'all'; }}>{i18n.t('apps.installedStateAll')}</Button>
				</div>
			{:else}
				<ul class="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
					{#each stripRows as app (app.name)}
						{@const stats = appStats[app.name]}
						{@const lockedFs = lockedFsByApp.get(app.name)}
						<li class="min-w-0" id={appCardId(app.name)}>
							<Button
								variant="ghost"
								class="surface h-auto w-full flex-col items-stretch gap-2 whitespace-normal px-3 py-2.5 text-left hover:bg-accent/40"
								onclick={() => openAppDrawer(app.name)}
							>
								<span class="flex items-center gap-2">
									<AppIcon {app} size={28} />
									<span class="min-w-0 flex-1 truncate text-sm font-semibold">{app.name}</span>
									<Badge variant={app.status === 'running' ? 'default' : 'secondary'}>{app.status}</Badge>
								</span>
								<span class="flex flex-wrap items-center gap-1">
									<Badge variant="outline">{app.kind}</Badge>
									{#if app.unsafe_mode}
										<Badge class="border-warning/40 bg-warning/15 text-warning-foreground" variant="outline">
											{i18n.t('apps.unsafeBadge')}
										</Badge>
									{/if}
									{#if lockedFs}
										<Badge class="border-warning/40 bg-warning/15 text-warning-foreground" variant="outline">
											<Lock size={10} aria-hidden="true" />
											{i18n.t('apps.onFs', { fs: lockedFs })}
										</Badge>
									{/if}
								</span>
								<span class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
									<span class="font-mono">
										{#if stats}
											CPU {formatFixed(stats.cpu_percent, 1)}% · {formatBytes(stats.memory_bytes)}
										{:else}
											CPU —
										{/if}
									</span>
									<span class="min-w-0 truncate font-mono" title={app.image}>{app.image}</span>
								</span>
							</Button>
						</li>
					{/each}
				</ul>
			{/if}
		</section>

		<!-- Deploy activity: the engine's job registry, not a local spinner, so a
		     deploy that failed after the tab closed is still one row away. -->
		<DeployActivity jobs={deployJobs} onOpenApp={(name) => void openAppDrawer(name)} />

		<!-- The catalogue itself: the official template gallery, grouped by
		     category. The SEARCH is the toolbar's (one box for the whole
		     catalogue), so the gallery is a controlled filter here and does not
		     draw a second field: typing a template's name narrows these cards,
		     which is what "the app centre's search" means. -->
		<TemplateGallery
			templates={templateList}
			library={templateState}
			reason={templateUnavailableReason}
			query={view.search}
			showSearch={false}
			onPick={startInstallFromTemplate}
			disabled={!status?.running}
			installedApps={apps.map((app) => ({
				name: app.name,
				template_id: app.template_id ?? null,
				template_version: app.template_version ?? null,
				template_params: app.template_params ?? null
			}))}
			installRecords={templateInstallRecords}
			onRevealApp={openAppDrawer}
			onUpdate={updateFromTemplate}
			updating={templateUpdating}
			updateErrors={templateUpdateErrors}
		/>
	{:else}
		<!-- Runtime surface: every engine-wide capability the old page carried,
		     kept but no longer stacked under the gallery. -->
		<div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
			<Card>
				<CardContent class="py-4">
					<div class="mb-2 flex items-center justify-between">
						<h4 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
							{i18n.t('apps.storage')}
						</h4>
						<Button
							size="xs"
							variant="ghost"
							onclick={() => (showRuntimeDetails = !showRuntimeDetails)}
						>
							{showRuntimeDetails ? i18n.t('apps.hideDetails') : i18n.t('common.details')}
						</Button>
					</div>
					<div class="space-y-1 text-sm">
						<div class="flex justify-between gap-2">
							<span class="text-muted-foreground">{i18n.t('apps.path')}</span>
							<code class="text-xs">{status?.storage_path ?? i18n.t('apps.notConfigured')}</code>
						</div>
						<div class="flex justify-between gap-2">
							<span class="text-muted-foreground">{i18n.t('apps.colStatus')}</span>
							<span>{i18n.t(status?.storage_ok ? 'apps.ok' : 'apps.notAvailable')}</span>
						</div>
						{#if showRuntimeDetails}
							<div class="flex justify-between gap-2">
								<span class="text-muted-foreground">{i18n.t('apps.stablePath')}</span>
								<code class="text-xs">/appdata</code>
							</div>
							<div class="flex justify-between gap-2">
								<span class="text-muted-foreground">{i18n.t('apps.livesOn')}</span>
								<code class="text-xs">{status?.appdata_path ?? i18n.t('apps.appdataNotSetUp')}</code>
							</div>
							{#if status?.appdata_path && !status.appdata_ok}
								<p class="text-xs text-destructive-foreground">{i18n.t('apps.appdataUnresolved')}</p>
							{/if}
						{/if}
					</div>
				</CardContent>
			</Card>

			<Card>
				<CardContent class="py-4">
					<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
						{i18n.t('apps.maintenance')}
					</h4>
					<div class="flex flex-col gap-2">
						<div><Button size="sm" variant="outline" onclick={pruneDocker}>{i18n.t('apps.cleanupUnusedImages')}</Button></div>
						<div class="flex items-center gap-2 text-sm text-muted-foreground">
							<span>{i18n.t('apps.manageIn')}</span>
							<Button size="sm" onclick={() => goto('/services')}>{i18n.t('apps.services')}</Button>
						</div>
					</div>
				</CardContent>
			</Card>
		</div>

		<!-- Appdata relocation (#436) -->
		<Card class="mt-3">
			<CardContent class="py-4">
				<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					{i18n.t('apps.appdata')}
				</h4>
				{#if appdataRelocate?.running}
					<div class="rounded-md bg-secondary/50 px-2 py-1.5 text-xs">
						<span class="mr-1 inline-block h-2 w-2 animate-pulse rounded-full bg-warning"></span>
						{i18n.t('apps.relocatingTo', {
							fs: appdataRelocate.target_fs,
							phase: appdataRelocate.phase.replace('_', ' ')
						})}
						{#if appdataRelocate.affected_apps.length}
							<div class="mt-0.5 text-muted-foreground">
								{i18n.t('apps.appsPaused', { names: appdataRelocate.affected_apps.join(', ') })}
							</div>
						{/if}
					</div>
				{:else}
					{#if appdataRelocate?.phase === 'failed'}
						<p class="text-xs text-destructive-foreground">
							{i18n.t('apps.relocationFailed', { error: appdataRelocate.error ?? '' })}
						</p>
					{:else if appdataRelocate?.phase === 'done'}
						<p class="text-xs text-success-foreground">
							{i18n.t('apps.movedOldCopyLeft', { path: appdataRelocate.old_path ?? '' })}{#if appdataRelocate.error} {appdataRelocate.error}{/if}
						</p>
					{/if}
					{#if status?.appdata_path}
						{@const currentFs = status.appdata_path.match(/^\/fs\/([^/]+)\//)?.[1]}
						{@const targets = filesystems.filter((f) => f.name !== currentFs)}
						{#if targets.length > 0}
							<div class="flex items-center gap-2">
								<select
									bind:value={appdataTargetFs}
									class="h-8 flex-1 rounded-md border border-input bg-transparent px-2 text-xs"
								>
									<option value="">{i18n.t('apps.moveToFilesystem')}</option>
									{#each targets as f (f.name)}<option value={f.name}>{f.name}</option>{/each}
								</select>
								<Button size="sm" variant="outline" disabled={!appdataTargetFs} onclick={relocateAppdata}>
									{i18n.t('apps.relocate')}
								</Button>
							</div>
						{/if}
					{/if}
					<p class="mt-2 text-xs text-muted-foreground">{i18n.t('apps.appdataBindHint')}</p>
				{/if}
			</CardContent>
		</Card>

		<!-- Compose startup order (#437) -->
		{#if composeStacks.length > 0}
			<div class="mt-4">
				<h3 class="mb-1 text-base font-semibold">{i18n.t('apps.composeStartupOrder')}</h3>
				<p class="mb-2 max-w-3xl text-xs text-muted-foreground">{i18n.t('apps.composeStartupHelp')}</p>
				<table class="w-full max-w-3xl text-sm">
					<thead>
						<tr>
							<th class="border-b-2 border-border p-2 text-left text-xs uppercase text-muted-foreground">
								{i18n.t('apps.colManaged')}
							</th>
							<th class="border-b-2 border-border p-2 text-left text-xs uppercase text-muted-foreground">
								{i18n.t('apps.colStack')}
							</th>
							<th class="border-b-2 border-border p-2 text-right text-xs uppercase text-muted-foreground">
								{i18n.t('apps.colOrder')}
							</th>
							<th class="border-b-2 border-border p-2 text-right text-xs uppercase text-muted-foreground">
								{i18n.t('apps.colDelay')}
							</th>
						</tr>
					</thead>
					<tbody>
						{#each composeStacks.map((a) => startupOf(a.name)).sort((x, y) => (x.managed === y.managed ? x.order - y.order || x.name.localeCompare(y.name) : x.managed ? -1 : 1)) as e (e.name)}
							<tr class="border-b border-border {e.managed ? '' : 'text-muted-foreground'}">
								<td class="p-2">
									<input
										type="checkbox"
										class="h-4 w-4"
										checked={e.managed}
										disabled={startupBusy === e.name}
										onchange={(ev) => setComposeStartup(e.name, (ev.target as HTMLInputElement).checked, e.order, e.delay_secs)}
									/>
								</td>
								<td class="p-2 font-medium">{e.name}</td>
								<td class="p-2 text-right">
									<input
										type="number"
										min="0"
										class="h-8 w-20 rounded-md border border-input bg-transparent px-2 text-right text-sm disabled:opacity-50"
										value={e.order}
										disabled={!e.managed || startupBusy === e.name}
										onchange={(ev) => setComposeStartup(e.name, true, Number((ev.target as HTMLInputElement).value), e.delay_secs)}
									/>
								</td>
								<td class="p-2 text-right">
									<input
										type="number"
										min="0"
										max="300"
										class="h-8 w-20 rounded-md border border-input bg-transparent px-2 text-right text-sm disabled:opacity-50"
										value={e.delay_secs}
										disabled={!e.managed || startupBusy === e.name}
										onchange={(ev) => setComposeStartup(e.name, true, e.order, Number((ev.target as HTMLInputElement).value))}
									/>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}

		<!-- Docker networks (#435 / #438) -->
		{#if status?.running}
			<div class="mt-6">
				<div class="flex items-center justify-between">
					<h3 class="text-base font-semibold">{i18n.t('apps.networks')}</h3>
					<Button size="xs" variant="outline" onclick={() => openNetCreate()}>{i18n.t('apps.createNetwork')}</Button>
				</div>
				{#if appNetworks.length === 0}
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.noManagedNetworks')}</p>
				{:else}
					<table class="mt-2 w-full text-sm">
						<thead>
							<tr class="text-left text-xs uppercase text-muted-foreground">
								<th class="p-2">{i18n.t('apps.colName')}</th>
								<th class="p-2">{i18n.t('apps.colDriver')}</th>
								<th class="p-2">{i18n.t('apps.colParent')}</th>
								<th class="p-2">{i18n.t('apps.colSubnet')}</th>
								<th class="p-2">{i18n.t('apps.colAttached')}</th>
								<th class="p-2"></th>
							</tr>
						</thead>
						<tbody>
							{#each appNetworks as n (n.name)}
								<tr class="border-t border-border/40">
									<td class="p-2 font-mono">
										{n.name}{#if !n.exists}
											<span class="text-warning-foreground" title={i18n.t('apps.missingFromDockerTitle')}>
												{i18n.t('apps.missingFromDocker')}
											</span>
										{/if}
									</td>
									<td class="p-2">{n.driver}</td>
									<td class="p-2 font-mono">{n.parent ?? '—'}{#if n.vlan}.{n.vlan}{/if}</td>
									<td class="p-2 font-mono">{n.subnet ?? '—'}</td>
									<td class="p-2">{n.attached_apps.length > 0 ? n.attached_apps.join(', ') : '—'}</td>
									<td class="p-2 text-right">
										<div class="flex items-center justify-end gap-2">
											{#if !n.managed}
												<span class="text-xs text-muted-foreground" title={i18n.t('apps.externalTitle')}>
													{i18n.t('apps.external')}
												</span>
											{/if}
											{#if n.name !== 'bridge'}
												<Button
													size="xs"
													variant="ghost"
													disabled={n.attached_apps.length > 0}
													title={n.attached_apps.length > 0 ? i18n.t('apps.detachAllFirst') : i18n.t('apps.removeNetwork')}
													onclick={() => removeNetwork(n)}
												>{i18n.t('common.remove')}</Button>
											{/if}
										</div>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				{/if}
			</div>
		{/if}

		<!-- Named registry credentials are Admin-only. -->
		{#if canManageRegistryCredentials}
			<div class="mt-6">
				<div class="mb-2 flex items-center justify-between">
					<div>
						<h3 class="text-base font-semibold">{i18n.t('apps.registryLoginsTitle')}</h3>
						<p class="text-xs text-muted-foreground">{i18n.t('apps.registryLoginsHelp')}</p>
					</div>
					<Button size="sm" variant="outline" onclick={() => openRegistryCredentialForm()}>
						{i18n.t('apps.addLogin')}
					</Button>
				</div>
				{#if registryCredentials.length === 0}
					<p class="text-sm text-muted-foreground">{i18n.t('apps.noRegistries')}</p>
				{:else}
					<div class="max-w-3xl overflow-x-auto">
						<table class="w-full min-w-[560px] text-sm">
							<thead>
								<tr class="text-left text-xs uppercase text-muted-foreground">
									<th class="p-2">{i18n.t('apps.colLabel')}</th>
									<th class="p-2">{i18n.t('apps.colRegistry')}</th>
									<th class="p-2">{i18n.t('apps.colUsername')}</th>
									<th class="p-2"></th>
								</tr>
							</thead>
							<tbody>
								{#each registryCredentials as credential (credential.id)}
									<tr class="border-t border-border/40">
										<td class="p-2 font-medium">{credential.label}</td>
										<td class="p-2 font-mono">{credential.registry}</td>
										<td class="p-2">{credential.username}</td>
										<td class="p-2 text-right">
											<Button size="xs" variant="ghost" onclick={() => openRegistryCredentialForm(credential)}>
												{i18n.t('apps.edit')}
											</Button>
											<Button size="xs" variant="ghost" onclick={() => removeRegistryCredential(credential)}>
												{i18n.t('common.remove')}
											</Button>
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{/if}
			</div>
		{/if}
	{/if}

	<!-- The app detail DRAWER: the "navigate away" replacement. -->
	<AppDetailDrawer
		app={selectedAppRow}
		stats={selectedAppRow ? (appStats[selectedAppRow.name] ?? null) : null}
		ingress={selectedAppRow ? (getIngress(selectedAppRow.name) ?? null) : null}
		config={drawerConfig}
		appdataPath={status?.appdata_path ?? null}
		templateName={selectedTemplate ? (localized(selectedTemplate.name, i18n.locale) || selectedTemplate.id) : null}
		templateVersion={selectedAppRow?.template_version ?? null}
		templateUpdatable={selectedTemplateUpdatable}
		templateUpdating={templateUpdating === selectedAppRow?.name}
		templateError={selectedAppRow ? (templateUpdateErrors[selectedAppRow.name] ?? '') : ''}
		lockedFs={selectedAppRow ? (lockedFsByApp.get(selectedAppRow.name) ?? null) : null}
		credentials={selectedAppRow ? appRegistryCredentials(selectedAppRow) : []}
		runtimeRunning={status?.enabled === true && status?.running === true}
		proxyHref={drawerProxyHref}
		directHref={drawerDirectHref}
		switchingIngress={switchingIngressFor === selectedAppRow?.name}
		onclose={() => (view.selectedApp = null)}
		onstart={() => selectedAppRow && startApp(selectedAppRow.name)}
		onstop={() => selectedAppRow && stopApp(selectedAppRow.name)}
		onrestart={() => selectedAppRow && restartApp(selectedAppRow.name)}
		onlogs={() => selectedAppRow && showLogs(selectedAppRow.name, selectedAppRow.kind)}
		onpull={() => selectedAppRow && pullApp(selectedAppRow.name)}
		oninspect={() => selectedAppRow && inspectApp(selectedAppRow.name)}
		onshell={() => selectedAppRow && openShell(selectedAppRow.name)}
		onsubdomain={() => selectedAppRow && openSubdomainDialog(selectedAppRow.name)}
		onedit={() => selectedAppRow && startEdit(selectedAppRow)}
		onremove={() => selectedAppRow && removeApp(selectedAppRow)}
		onupdate={() => selectedAppRow && openWithTemplateUpdate(selectedAppRow.name)}
		onsetingress={(port) => selectedAppRow && setIngressPort(selectedAppRow.name, port)}
		onunlock={() => {
			const locked = selectedAppRow ? lockedFsByApp.get(selectedAppRow.name) : null;
			if (locked) void unlockBlockingFs(locked);
		}}
		oncontaineraction={containerAction}
	/>
{/if}

<!-- The install/edit WIZARD -->
<Dialog.Root open={view.wizard.open} onOpenChange={onWizardOpenChange}>
	<Dialog.Content class="max-h-[90dvh] max-w-3xl overflow-y-auto" showCloseButton={!wizardBusy(wizard)}>
		<Dialog.Header>
			<Dialog.Title>{wizardTitle}</Dialog.Title>
			<Dialog.Description>
				{i18n.t('apps.wizard.stepProgress', { current: wizardIndex + 1, total: wizardStepList.length })}
				· {i18n.t(wizardStepLabelKey(wizard.step))}
			</Dialog.Description>
		</Dialog.Header>

		<!-- Step rail: where you are, and that there are exactly four steps. -->
		<ol class="flex flex-wrap gap-1.5" aria-label={i18n.t('apps.wizard.stepsLabel')}>
			{#each wizardStepList as step, index (step)}
				<li>
					<Badge variant={index <= wizardIndex ? 'default' : 'outline'}>
						{index + 1}. {i18n.t(wizardStepLabelKey(step))}
					</Badge>
				</li>
			{/each}
		</ol>

		{#if wizard.step === 'source'}
			<div class="space-y-3">
				<p class="text-sm font-medium">{i18n.t('apps.wizard.sourceTitle')}</p>
				<div class="grid grid-cols-1 gap-2 sm:grid-cols-3">
					<Button
						variant={wizard.source === 'template' ? 'default' : 'outline'}
						class="h-auto flex-col items-start gap-0.5 whitespace-normal p-3 text-left"
						aria-pressed={wizard.source === 'template'}
						onclick={() => chooseSource('template')}
					>
						<span class="text-sm font-semibold">{i18n.t('apps.wizard.sourceTemplate')}</span>
						<span class="text-xs font-normal opacity-80">{i18n.t('apps.wizard.sourceTemplateBody')}</span>
					</Button>
					<Button
						variant={wizard.source === 'image' ? 'default' : 'outline'}
						class="h-auto flex-col items-start gap-0.5 whitespace-normal p-3 text-left"
						aria-pressed={wizard.source === 'image'}
						onclick={() => chooseSource('image')}
					>
						<span class="text-sm font-semibold">{i18n.t('apps.wizard.sourceImage')}</span>
						<span class="text-xs font-normal opacity-80">{i18n.t('apps.wizard.sourceImageBody')}</span>
					</Button>
					<Button
						variant={wizard.source === 'compose' ? 'default' : 'outline'}
						class="h-auto flex-col items-start gap-0.5 whitespace-normal p-3 text-left"
						aria-pressed={wizard.source === 'compose'}
						onclick={() => chooseSource('compose')}
					>
						<span class="text-sm font-semibold">{i18n.t('apps.wizard.sourceCompose')}</span>
						<span class="text-xs font-normal opacity-80">{i18n.t('apps.wizard.sourceComposeBody')}</span>
					</Button>
				</div>

				{#if wizard.source === 'template'}
					<!-- The gallery IS the template picker: one component, one search,
					     one set of lifecycle actions, whether it is rendered here or
					     stands alone as the catalogue. -->
					<p class="text-xs text-muted-foreground">{i18n.t('apps.wizard.pickTemplate')}</p>
					<TemplateGallery
						templates={templateList}
						library={templateState}
						reason={templateUnavailableReason}
						onPick={pickTemplateInWizard}
						disabled={!status?.running}
						pickLabelKey="apps.wizard.selectTemplate"
						installedApps={apps.map((app) => ({
							name: app.name,
							template_id: app.template_id ?? null,
							template_version: app.template_version ?? null,
							template_params: app.template_params ?? null
						}))}
						installRecords={templateInstallRecords}
					/>
				{/if}
			</div>
		{:else if wizard.step === 'configure'}
			{#if wizard.source === 'template'}
				{#if templateDraft}
					<div class="space-y-4">
						<div class="flex flex-wrap items-center gap-1.5">
							<Badge variant="secondary">{localized(templateDraft.name, i18n.locale) || templateDraft.id}</Badge>
							{#each templateDraft.hardware_accel ?? [] as accel (accel)}
								{#if hardwareAccelKey(accel)}
									<Badge variant="outline">{i18n.t(hardwareAccelKey(accel) ?? '')}</Badge>
								{/if}
							{/each}
							<span class="text-xs text-muted-foreground">
								{i18n.t('apps.templates.version', { version: templateDraft.version })}
							</span>
						</div>
						{#if localized(templateDraft.notes, i18n.locale)}
							<p class="rounded-md border border-border p-2 text-xs text-muted-foreground">
								{localized(templateDraft.notes, i18n.locale)}
							</p>
						{/if}
						{#if templateDetailLoading}
							<p class="text-xs text-muted-foreground" aria-busy="true">{i18n.t('apps.templates.loadingCompose')}</p>
						{:else if templateDetailError}
							<div class="rounded-md border border-destructive/40 p-2">
								<p class="text-xs text-destructive-foreground">
									{i18n.t('apps.templates.loadError', { error: templateDetailError })}
								</p>
								<Button size="xs" variant="outline" class="mt-1" onclick={() => openTemplateCreate(templateDraft!)}>
									{i18n.t('apps.templates.retry')}
								</Button>
							</div>
						{/if}

						<div>
							<Label for="template-instance-name">{i18n.t('apps.templates.instanceName')}</Label>
							<Input
								id="template-instance-name"
								value={templateName}
								oninput={(e) => (templateName = (e.currentTarget as HTMLInputElement).value.toLowerCase())}
								placeholder={i18n.t('apps.example.appName')}
								class="mt-1 font-mono {requiredFieldCls(templateNameInvalid)}"
							/>
							{#if templateNameInvalid}
								<p class="mt-1 text-xs text-destructive-foreground">{i18n.t('apps.nameInvalid')}</p>
							{:else}
								<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.templates.instanceNameHint')}</p>
							{/if}
						</div>

						<div>
							<p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
								{i18n.t('apps.templates.params')}
							</p>
							{#if templateParams.length === 0}
								<p class="mt-1 text-sm text-muted-foreground">{i18n.t('apps.templates.noParams')}</p>
							{/if}
							<div class="mt-2 space-y-3">
								{#each templateParams as param (param.id)}
									<div>
										<Label for={'template-param-' + param.id}>
											{localized(param.label, i18n.locale)}
											{#if param.required}
												<span class="text-muted-foreground"> · {i18n.t('apps.required')}</span>
											{/if}
										</Label>
										{#if param.kind === 'bool'}
											<!-- No Switch primitive exists and the design-system ratchet
											     forbids adding a native checkbox, so the boolean is the
											     Button primitive carrying the switch role. -->
											<div class="mt-1">
												<Button
													size="sm"
													role="switch"
													aria-checked={templateValues[param.id] === true}
													variant={templateValues[param.id] === true ? 'default' : 'outline'}
													onclick={() => setTemplateValue(param.id, !(templateValues[param.id] === true))}
												>
													{templateValues[param.id] === true ? i18n.t('apps.templates.on') : i18n.t('apps.templates.off')}
												</Button>
											</div>
										{:else if param.kind === 'enum'}
											<div class="mt-1 flex flex-wrap gap-1.5" role="group" aria-label={localized(param.label, i18n.locale)}>
												{#each param.values ?? [] as choice (choice)}
													<Button
														size="xs"
														variant={templateValues[param.id] === choice ? 'default' : 'outline'}
														aria-pressed={templateValues[param.id] === choice}
														onclick={() => setTemplateValue(param.id, choice)}
													>{choice}</Button>
												{/each}
											</div>
										{:else if param.kind === 'filesystem_path'}
											<div class="mt-1 flex gap-2">
												<Input
													id={'template-param-' + param.id}
													value={String(templateValues[param.id] ?? '')}
													oninput={(e) => setTemplateValue(param.id, (e.currentTarget as HTMLInputElement).value)}
													placeholder={i18n.t('apps.templates.pathPlaceholder')}
													class="font-mono {requiredFieldCls(showParamError(param.id))}"
												/>
												<Button variant="outline" size="sm" onclick={() => (templatePickerParam = param.id)}>
													{i18n.t('apps.templates.browse')}
												</Button>
											</div>
										{:else if param.kind === 'port'}
											<Input
												id={'template-param-' + param.id}
												type="number"
												min="1"
												max="65535"
												value={String(templateValues[param.id] ?? '')}
												oninput={(e) => setTemplateValue(param.id, (e.currentTarget as HTMLInputElement).value)}
												placeholder={i18n.t('apps.templates.portPlaceholder')}
												class="mt-1 w-40 {requiredFieldCls(showParamError(param.id))}"
											/>
										{:else}
											<Input
												id={'template-param-' + param.id}
												value={String(templateValues[param.id] ?? '')}
												oninput={(e) => setTemplateValue(param.id, (e.currentTarget as HTMLInputElement).value)}
												class="mt-1 {requiredFieldCls(showParamError(param.id))}"
											/>
										{/if}
										{#if localized(param.hint, i18n.locale)}
											<p class="mt-1 text-xs text-muted-foreground">{localized(param.hint, i18n.locale)}</p>
										{/if}
										{#if showParamError(param.id)}
											<p class="mt-1 text-xs text-destructive-foreground">
												{i18n.t(PARAM_ERROR_KEYS[paramError(param.id).code], { pattern: paramError(param.id).pattern ?? '' })}
											</p>
										{/if}
									</div>
								{/each}
							</div>
						</div>

						<!-- Optional dedicated storage: the appliance's differentiation over
						     a plain host folder. Additive — with the switch off nothing here
						     reaches the request. -->
						<div class="rounded-md border border-border p-3">
							<div class="flex items-start justify-between gap-3">
								<div>
									<p class="text-sm font-medium">{i18n.t('apps.templates.provisioning.title')}</p>
									<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.templates.provisioning.help')}</p>
								</div>
								<Button
									size="sm"
									role="switch"
									aria-checked={provisioning.subvolume.enabled}
									variant={provisioning.subvolume.enabled ? 'default' : 'outline'}
									onclick={toggleProvisioningSubvolume}
								>
									{provisioning.subvolume.enabled ? i18n.t('apps.templates.on') : i18n.t('apps.templates.off')}
								</Button>
							</div>

							{#if provisioning.subvolume.enabled}
								<div class="mt-3 grid gap-3 sm:grid-cols-2">
									<div>
										<Label for="template-subvolume-name">{i18n.t('apps.templates.provisioning.nameLabel')}</Label>
										<Input
											id="template-subvolume-name"
											value={provisioning.subvolume.name}
											oninput={(e) => setProvisioningSubvolume({ name: (e.currentTarget as HTMLInputElement).value })}
											placeholder={derivedSubvolumeName}
											class="mt-1 font-mono {requiredFieldCls(!!provisioningIssues.name)}"
										/>
										<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.templates.provisioning.nameHint')}</p>
										{#if provisioningIssues.name}
											<p class="mt-1 text-xs text-destructive-foreground">{i18n.t(provisioningIssues.name)}</p>
										{/if}
									</div>
									<div>
										<Label for="template-subvolume-quota">{i18n.t('apps.templates.provisioning.quotaLabel')}</Label>
										<Input
											id="template-subvolume-quota"
											type="number"
											min="1"
											value={provisioning.subvolume.quotaGib}
											oninput={(e) => setProvisioningSubvolume({ quotaGib: (e.currentTarget as HTMLInputElement).value })}
											class="mt-1 w-40 {requiredFieldCls(!!provisioningIssues.quota)}"
										/>
										<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.templates.provisioning.quotaHint')}</p>
										{#if provisioningIssues.quota}
											<p class="mt-1 text-xs text-destructive-foreground">
												{i18n.t(provisioningIssues.quota, { max: MAX_QUOTA_GIB })}
											</p>
										{/if}
									</div>
								</div>

								<div class="mt-4 flex items-start justify-between gap-3">
									<div>
										<p class="text-sm font-medium">{i18n.t('apps.templates.provisioning.retentionTitle')}</p>
										<p class="mt-1 text-xs text-muted-foreground">
											{i18n.t('apps.templates.provisioning.retentionHelp')}
										</p>
									</div>
									<Button
										size="sm"
										role="switch"
										aria-checked={provisioning.retention.enabled}
										variant={provisioning.retention.enabled ? 'default' : 'outline'}
										onclick={() => setProvisioningRetention({ enabled: !provisioning.retention.enabled })}
									>
										{provisioning.retention.enabled ? i18n.t('apps.templates.on') : i18n.t('apps.templates.off')}
									</Button>
								</div>
								{#if provisioning.retention.enabled}
									<div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
										<div>
											<Label for="template-retention-last">{i18n.t('apps.templates.provisioning.keepLast')}</Label>
											<Input
												id="template-retention-last"
												type="number"
												min="0"
												value={provisioning.retention.keepLast}
												oninput={(e) => setProvisioningRetention({ keepLast: (e.currentTarget as HTMLInputElement).value })}
												class="mt-1"
											/>
										</div>
										<div>
											<Label for="template-retention-daily">{i18n.t('apps.templates.provisioning.keepDaily')}</Label>
											<Input
												id="template-retention-daily"
												type="number"
												min="0"
												value={provisioning.retention.keepDaily}
												oninput={(e) => setProvisioningRetention({ keepDaily: (e.currentTarget as HTMLInputElement).value })}
												class="mt-1"
											/>
										</div>
										<div>
											<Label for="template-retention-weekly">{i18n.t('apps.templates.provisioning.keepWeekly')}</Label>
											<Input
												id="template-retention-weekly"
												type="number"
												min="0"
												value={provisioning.retention.keepWeekly}
												oninput={(e) => setProvisioningRetention({ keepWeekly: (e.currentTarget as HTMLInputElement).value })}
												class="mt-1"
											/>
										</div>
										<div>
											<Label for="template-retention-monthly">{i18n.t('apps.templates.provisioning.keepMonthly')}</Label>
											<Input
												id="template-retention-monthly"
												type="number"
												min="0"
												value={provisioning.retention.keepMonthly}
												oninput={(e) => setProvisioningRetention({ keepMonthly: (e.currentTarget as HTMLInputElement).value })}
												class="mt-1"
											/>
										</div>
									</div>
									{#if provisioningIssues.retention}
										<p class="mt-1 text-xs text-destructive-foreground">{i18n.t(provisioningIssues.retention)}</p>
									{/if}
								{/if}

								<div class="mt-4 flex items-start justify-between gap-3">
									<div>
										<p class="text-sm font-medium">{i18n.t('apps.templates.provisioning.scheduleTitle')}</p>
										<p class="mt-1 text-xs text-muted-foreground">
											{i18n.t('apps.templates.provisioning.scheduleHelp')}
										</p>
									</div>
									<Button
										size="sm"
										role="switch"
										aria-checked={provisioning.schedule.enabled}
										variant={provisioning.schedule.enabled ? 'default' : 'outline'}
										onclick={() => setProvisioningSchedule({ enabled: !provisioning.schedule.enabled })}
									>
										{provisioning.schedule.enabled ? i18n.t('apps.templates.on') : i18n.t('apps.templates.off')}
									</Button>
								</div>
								{#if provisioning.schedule.enabled}
									<Input
										id="template-snapshot-schedule"
										value={provisioning.schedule.schedule}
										oninput={(e) => setProvisioningSchedule({ schedule: (e.currentTarget as HTMLInputElement).value })}
										aria-label={i18n.t('apps.templates.provisioning.scheduleTitle')}
										placeholder={i18n.t('scheduler.schedulePlaceholder')}
										class="mt-2 max-w-md font-mono {requiredFieldCls(!!provisioningIssues.schedule)}"
									/>
									{#if provisioningIssues.schedule}
										<p class="mt-1 text-xs text-destructive-foreground">{i18n.t(provisioningIssues.schedule)}</p>
									{/if}
								{/if}
							{/if}
						</div>
					</div>
				{:else}
					<p class="text-sm text-muted-foreground">{i18n.t('apps.wizard.needTemplate')}</p>
				{/if}
			{:else if wizard.source === 'compose'}
				{@const composeNameMissing = !editingCompose && !composeName && composeTried}
				{@const composeNameInvalid = !!composeName && !(editingCompose ? isValidExistingAppName(composeName) : isValidAppName(composeName))}
				{@const composeContentMissing = !composeContent.trim() && composeTried}
				<div class="space-y-4">
					<div>
						<Label for="compose-name">
							{i18n.t('apps.appName')}
							{#if composeNameMissing}
								<span class="text-xs font-normal text-warning-foreground">{i18n.t('apps.required')}</span>
							{/if}
						</Label>
						<Input
							id="compose-name"
							value={composeName}
							oninput={(e) => (composeName = (e.currentTarget as HTMLInputElement).value.toLowerCase())}
							placeholder={i18n.t('apps.example.composeName')}
							class="mt-1 {requiredFieldCls(composeNameMissing || composeNameInvalid)}"
							disabled={!!editingCompose}
						/>
						{#if composeNameInvalid}
							<span class="mt-1 block text-xs text-destructive-foreground">{i18n.t('apps.nameInvalid')}</span>
						{/if}
					</div>
					<div>
						<Label for="compose-file">
							docker-compose.yml
							{#if composeContentMissing}
								<span class="text-xs font-normal text-warning-foreground">{i18n.t('apps.required')}</span>
							{/if}
						</Label>
						<CodeEditor
							bind:value={composeContent}
							lang="yaml"
							errorLines={composeErrorLines}
							oninput={checkComposeConflicts}
							class="mt-1 h-80 {composeContentMissing ? 'ring-1 ring-warning/50 rounded-md' : ''}"
						/>
						{#if composeLint && !composeLint.valid}
							<div class="mt-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
								<p class="mb-1 font-medium">{i18n.t('apps.composeInvalid')}</p>
								{#each composeLint.diagnostics as d}
									<div class="font-mono">
										{#if d.line != null}
											<span class="font-semibold">{i18n.t('apps.lineNumber', { line: d.line })}</span>
										{/if}
										{d.message}
									</div>
								{/each}
							</div>
						{:else if composeLint?.valid && composeLint.schema_checked && composeContent.trim()}
							<p class="mt-1 text-xs text-success-foreground">{i18n.t('apps.composeValid')}</p>
						{/if}
					</div>
					<div>
						<Label for="compose-env">
							.env file <span class="text-xs font-normal text-muted-foreground">{i18n.t('apps.optional')}</span>
						</Label>
						<textarea
							id="compose-env"
							bind:value={composeEnv}
							spellcheck="false"
							autocomplete="off"
							placeholder="DB_PASSWORD=changeme&#10;UPLOAD_LOCATION=/fs/tank/immich"
							class="mt-1 h-32 w-full resize-y rounded-md border border-input bg-background px-3 py-2 font-mono text-sm"
						></textarea>
						<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.envFileHelp')}</p>
					</div>
					{#if composeTcpPorts.length > 0}
						<div class="rounded-md border border-border bg-secondary/20 px-3 py-2 text-xs">
							<p class="mb-1 font-medium">
								<label for="ingress-port">{i18n.t('apps.ingressTarget')}</label>
							</p>
							<select
								id="ingress-port"
								bind:value={newIngressPort}
								class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs"
							>
								{#each composeTcpPorts as p (p.host_port)}
									<option value={p.host_port}>
										{i18n.t('apps.ingressOption', { host: p.host_port, container: p.container_port })}
									</option>
								{/each}
							</select>
							<p class="mt-1.5 text-muted-foreground">{i18n.t('apps.ingressTargetHelp')}</p>
						</div>
					{/if}
					{#if canManageRegistryCredentials && registryCredentials.length > 0}
						<div class="rounded-md border border-border p-3">
							<p class="mb-2 text-sm font-medium">{i18n.t('apps.registryLogins')}</p>
							<div class="space-y-2">
								{#each registryCredentials as credential (credential.id)}
									<label class="flex min-w-0 items-center gap-2 text-xs">
										<input
											type="checkbox"
											checked={composeRegistryCredentialIds.includes(credential.id)}
											onchange={(event) =>
												toggleComposeRegistryCredential(
													credential.id,
													(event.currentTarget as HTMLInputElement).checked
												)}
										/>
										<span class="min-w-0 break-all">
											<strong>{credential.label}</strong> · <code>{credential.registry}</code> ·
											{credential.username}
										</span>
									</label>
								{/each}
							</div>
							<p class="mt-2 text-xs text-muted-foreground">{i18n.t('apps.registryPickOne')}</p>
						</div>
					{/if}
					<div class="rounded-md border border-border p-3">
						<label class="flex items-start gap-2 cursor-pointer">
							<input type="checkbox" bind:checked={composeAllowUnsafe} class="mt-0.5" />
							<span class="flex-1">
								<span class="block text-sm font-medium">{i18n.t('apps.allowUnsafe')}</span>
								<span class="block text-xs text-muted-foreground">{i18n.t('apps.composeAllowUnsafeBody')}</span>
							</span>
						</label>
						{#if composeAllowUnsafe}
							<p class="mt-2 text-xs text-warning-foreground">{i18n.t('apps.allowUnsafeWarnStack')}</p>
						{/if}
					</div>
				</div>
			{:else}
				<!-- Container image: the same fields the old inline form rendered,
				     now one wizard step instead of a page-length form. -->
				{@const appNameMissing = !editingApp && !newName && installTried}
				{@const appNameInvalid = !!newName && !(editingApp ? isValidExistingAppName(newName) : isValidAppName(newName))}
				{@const imageMissing = !editingApp && !newImage && installTried}
				<div class="space-y-4">
					{#if !editingApp}
						{#if showPasteDocker}
							<div class="rounded-lg border border-border bg-secondary/20 p-3 space-y-2">
								<div class="text-xs font-medium">{i18n.t('apps.pasteDockerTitle')}</div>
								<p class="text-xs text-muted-foreground">{i18n.t('apps.pasteDockerHelp')}</p>
								<textarea
									bind:value={pasteDockerCmd}
									placeholder={"docker run -d --name signal-api -p 8080:8080 \\\n  -v /data:/home/.local/share/signal-cli \\\n  -e 'MODE=native' bbernhard/signal-cli-rest-api"}
									rows="4"
									class="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"
								></textarea>
								<div class="flex gap-2">
									<Button size="xs" onclick={() => parseDockerRun(pasteDockerCmd)} disabled={!pasteDockerCmd.trim()}>
										{i18n.t('common.apply')}
									</Button>
									<Button
										size="xs"
										variant="secondary"
										onclick={() => {
											showPasteDocker = false;
											pasteDockerCmd = '';
										}}>{i18n.t('common.cancel')}</Button>
								</div>
							</div>
						{:else}
							<Button variant="outline" size="sm" class="gap-2" onclick={() => (showPasteDocker = true)}>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									width="14"
									height="14"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									stroke-linecap="round"
									stroke-linejoin="round"
									aria-hidden="true"
								>
									<rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
									<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
								</svg>
								{i18n.t('apps.pasteDockerTitle')}
							</Button>
						{/if}
					{/if}

					<div>
						<Label for="app-name">
							{i18n.t('apps.appName')}
							{#if appNameMissing}
								<span class="text-xs font-normal text-warning-foreground">{i18n.t('apps.required')}</span>
							{/if}
						</Label>
						<Input
							id="app-name"
							value={newName}
							oninput={(e) => (newName = (e.currentTarget as HTMLInputElement).value.toLowerCase())}
							placeholder={i18n.t('apps.example.imageName')}
							class="mt-1 {requiredFieldCls(appNameMissing || appNameInvalid)}"
							disabled={!!editingApp}
						/>
						{#if appNameInvalid}
							<span class="mt-1 block text-xs text-destructive-foreground">{i18n.t('apps.nameInvalid')}</span>
						{:else}
							<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('apps.nameHint')}</span>
						{/if}
					</div>
					<div>
						<Label for="app-image">
							{i18n.t('apps.containerImage')}
							{#if imageMissing}
								<span class="text-xs font-normal text-warning-foreground">{i18n.t('apps.required')}</span>
							{/if}
						</Label>
						<Input
							id="app-image"
							bind:value={newImage}
							placeholder={i18n.t('apps.example.image')}
							class="mt-1 {requiredFieldCls(imageMissing)}"
							onblur={inspectImage}
						/>
						{#if inspecting}
							<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('apps.detectingPorts')}</span>
						{:else if inspectMsg}
							<span class="mt-1 block text-xs text-warning-foreground">{inspectMsg}</span>
						{/if}
					</div>
					{#if canManageRegistryCredentials && registryCredentials.length > 0}
						<div>
							<Label for="app-registry-credential">
								{i18n.t('apps.registryLogin')}
								<span class="font-normal text-muted-foreground">{i18n.t('apps.optional')}</span>
							</Label>
							<select
								id="app-registry-credential"
								bind:value={newRegistryCredentialId}
								onchange={inspectImage}
								class="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
							>
								<option value="">{i18n.t('apps.registryAutomatic')}</option>
								{#each registryCredentials.filter((credential) => credentialMatchesImage(credential, newImage)) as credential (credential.id)}
									<option value={credential.id}>
										{credential.label} — {credential.registry} ({credential.username})
									</option>
								{/each}
							</select>
							<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.registryHelp')}</p>
							{#if registryCredentialRequired}
								<p class="mt-1 text-xs text-warning-foreground">{i18n.t('apps.registryRequired')}</p>
							{/if}
						</div>
					{/if}

					<div>
						<div class="mb-1 flex items-center justify-between">
							<Label for="app-network">{i18n.t('apps.network')}</Label>
							<Button size="xs" variant="outline" onclick={() => openNetCreate()}>
								{i18n.t('apps.newNetwork')}
							</Button>
						</div>
						<select
							id="app-network"
							bind:value={newNetwork}
							class="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
						>
							<option value="">{i18n.t('apps.defaultBridge')}</option>
							{#each appNetworks as n (n.name)}
								<option value={n.name}>
									{n.parent
										? i18n.t('apps.networkOptionOn', { name: n.name, driver: n.driver, parent: n.parent })
										: i18n.t('apps.networkOption', { name: n.name, driver: n.driver })}
								</option>
							{/each}
							<option value="host">{i18n.t('apps.hostNetworkOption')}</option>
						</select>
						{#if installLanIp}
							<p class="mt-1 text-xs text-warning-foreground">{i18n.t('apps.lanIpNote')}</p>
							<div class="mt-2">
								<Label for="app-static-ip">{i18n.t('apps.staticIp')}</Label>
								<Input
									id="app-static-ip"
									bind:value={newStaticIp}
									placeholder={i18n.t('apps.staticIpPlaceholder')}
									class="mt-1"
								/>
							</div>
						{/if}
						{#if installHostNet}
							<p class="mt-1 text-xs text-warning-foreground">{i18n.t('apps.hostNetNote')}</p>
						{/if}
					</div>

					{#if !installLanIp && !installHostNet}
						<div>
							<div class="mb-1 flex items-center justify-between">
								<Label>{i18n.t('apps.ports')}</Label>
								<Button size="xs" variant="outline" onclick={addPort}>{i18n.t('apps.addPort')}</Button>
							</div>
							{#if newPorts.length > 0}
								<!-- Column order matches `docker run -p HOST:CONTAINER` — exposed
								     (host) first, internal (container) second. -->
								<div class="mb-1 grid grid-cols-[1fr_90px_176px_64px_auto] gap-2">
									<span class="text-xs text-muted-foreground">{i18n.t('apps.colName')}</span>
									<span class="text-xs text-muted-foreground">{i18n.t('apps.colExposed')}</span>
									<span class="text-xs text-muted-foreground">{i18n.t('apps.colInternal')}</span>
									<span class="text-xs text-muted-foreground"></span>
									<span></span>
								</div>
							{/if}
							{#each newPorts as port, i}
								{@const hasConflict = portConflicts.some((c) => c.port === (parseInt(port.host_port) || port.container_port))}
								<div class="mt-1 grid grid-cols-[1fr_90px_176px_64px_auto] items-center gap-2">
									<Input bind:value={port.name} placeholder={i18n.t('apps.portNamePlaceholder')} class="h-8 text-xs" />
									<Input
										bind:value={port.host_port}
										placeholder={String(port.container_port)}
										class="h-8 text-xs {hasConflict ? 'border-warning ring-1 ring-warning/50' : ''}"
										oninput={() => checkPortConflicts(editingApp ?? undefined)}
									/>
									<div class="flex items-center gap-1">
										<Input
											type="number"
											bind:value={port.container_port}
											placeholder={i18n.t('apps.portPlaceholder')}
											class="h-8 min-w-0 w-full text-xs"
											oninput={() => checkPortConflicts(editingApp ?? undefined)}
										/>
										<span class="text-xs text-muted-foreground">–</span>
										<Input
											type="number"
											bind:value={port.container_port_end}
											placeholder={i18n.t('apps.portEndPlaceholder')}
											class="h-8 min-w-0 w-full text-xs"
										/>
									</div>
									<select bind:value={port.protocol} class="h-8 rounded-md border border-input bg-transparent px-1 text-xs">
										<option>TCP</option>
										<option>UDP</option>
									</select>
									<Button size="xs" variant="ghost" onclick={() => removePort(i)}>x</Button>
								</div>
							{/each}
							{#if portConflicts.length > 0}
								<div class="mt-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
									{#each portConflicts as c (c.port)}
										{@const isAuto = newPorts.some((p) => !p.host_port && p.container_port === c.port)}
										<div>
											{i18n.t('apps.portInUse', { port: c.port })} <span class="font-semibold">{c.used_by}</span>{#if isAuto}
												{i18n.t('apps.portInUseHint')}
											{/if}
										</div>
									{/each}
								</div>
							{/if}
							<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.portHelp')}</p>
						</div>
					{/if}

					<div>
						<div class="mb-1 flex items-center justify-between">
							<Label>{i18n.t('apps.envVars')}</Label>
							<Button size="xs" variant="outline" onclick={addEnv}>{i18n.t('apps.add')}</Button>
						</div>
						{#if subpathRecipe}
							<div class="mt-1 flex items-center gap-2 rounded-md border border-info/30 bg-info/10 px-2 py-1.5 text-xs">
								<span class="text-info-foreground">
									{i18n.t('apps.subpathSupported', { path: newName || '<name>' })}
								</span>
								<Button size="xs" variant="outline" onclick={applySubpathRecipe}>
									{i18n.t('apps.applyRecipe', { name: subpathRecipe.display_name })}
								</Button>
							</div>
						{/if}
						{#each newEnvs as env, i}
							{@const greyed = env.is_image_default && !env.overriding}
							<div
								class="mt-1 grid grid-cols-[1fr_1fr_auto] items-center gap-2"
								title={greyed ? i18n.t('apps.imageDefaultTooltip') : ''}
							>
								<Input
									bind:value={env.name}
									placeholder={i18n.t('apps.colName')}
									class="h-8 text-xs {greyed ? 'opacity-60' : ''}"
									disabled={greyed}
								/>
								<Input
									bind:value={env.value}
									placeholder={i18n.t('apps.valuePlaceholder')}
									class="h-8 text-xs {greyed ? 'opacity-60' : ''}"
									disabled={greyed}
								/>
								{#if env.is_image_default && !env.overriding}
									<Button size="xs" variant="outline" onclick={() => (env.overriding = true)}>
										{i18n.t('apps.override')}
									</Button>
								{:else if env.is_image_default && env.overriding}
									<Button
										size="xs"
										variant="ghost"
										onclick={() => (env.overriding = false)}
										title={i18n.t('apps.revertTooltip')}>↺</Button>
								{:else}
									<Button size="xs" variant="ghost" onclick={() => removeEnv(i)}>x</Button>
								{/if}
							</div>
						{/each}
					</div>

					<div>
						<div class="mb-1 flex items-center justify-between">
							<Label>{i18n.t('apps.volumes')}</Label>
							<Button size="xs" variant="outline" onclick={addVolume}>{i18n.t('apps.addVolume')}</Button>
						</div>
						{#each newVolumes as vol, i}
							<div class="mt-1 grid grid-cols-[1fr_1fr_auto_auto] items-center gap-2">
								<Input bind:value={vol.mount_path} placeholder="/config" class="h-8 text-xs" />
								<Input
									bind:value={vol.host_path}
									placeholder={i18n.t('apps.hostPathPlaceholder')}
									class="h-8 text-xs font-mono"
								/>
								<Button size="xs" variant="outline" onclick={() => (volumePickerIndex = i)} title={i18n.t('apps.browseTitle')}>
									<FolderOpen size={12} />
								</Button>
								<Button size="xs" variant="ghost" onclick={() => removeVolume(i)}>x</Button>
							</div>
						{/each}
						{#if newVolumes.length > 0}
							<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('apps.volumeHint')}</span>
						{/if}
					</div>

					<div>
						<Label>{i18n.t('apps.resourceLimits')}</Label>
						<div class="mt-1 grid grid-cols-2 gap-3">
							<div>
								<Label class="text-xs">CPU</Label>
								<Input bind:value={newCpuLimit} placeholder={i18n.t('apps.cpuLimitPlaceholder')} class="mt-1 h-8 text-xs" />
							</div>
							<div>
								<Label class="text-xs">{i18n.t('apps.memory')}</Label>
								<Input
									bind:value={newMemoryLimit}
									placeholder={i18n.t('apps.memoryLimitPlaceholder')}
									class="mt-1 h-8 text-xs"
								/>
							</div>
						</div>
					</div>

					{#if !installLanIp && !installHostNet}
						<div>
							<Label>
								{i18n.t('apps.subdomainLabel')}
								<span class="text-muted-foreground font-normal">{i18n.t('apps.optional')}</span>
							</Label>
							<Input
								bind:value={newSubdomain}
								oninput={scheduleNewSubdomainConflictCheck}
								placeholder={i18n.t('apps.example.subdomain')}
								class="mt-1 h-8 text-xs {newSubdomainConflict ? 'border-warning ring-1 ring-warning/50' : ''}"
							/>
							{#if newSubdomainConflict}
								<p class="mt-1 text-xs text-warning-foreground">⚠ {newSubdomainConflict}</p>
							{:else}
								<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.subdomainHint')}</p>
							{/if}
						</div>
					{/if}

					<div class="rounded-md border border-border p-3">
						<label class="flex items-start gap-2 cursor-pointer">
							<input type="checkbox" bind:checked={newAllowUnsafe} class="mt-0.5" />
							<span class="flex-1">
								<span class="block text-sm font-medium">{i18n.t('apps.allowUnsafe')}</span>
								<span class="block text-xs text-muted-foreground">{i18n.t('apps.allowUnsafeBody')}</span>
							</span>
						</label>
						{#if newAllowUnsafe}
							<p class="mt-2 text-xs text-warning-foreground">{i18n.t('apps.allowUnsafeWarn')}</p>
						{/if}
					</div>
				</div>
			{/if}
		{:else if wizard.step === 'review'}
			<!-- Trust before create: exactly what will be exposed, where data will
			     live, and (for a template) what dedicated storage will be created. -->
			<div class="space-y-4">
				<p class="text-xs text-muted-foreground">{i18n.t('apps.wizard.reviewHint')}</p>
				{#if wizard.source === 'template' && templateDraft}
					<div class="rounded-md border border-border p-3">
						<p class="text-sm font-medium">{i18n.t('apps.templates.summaryTitle')}</p>
						<p class="mt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
							{i18n.t('apps.templates.summaryPorts')}
						</p>
						{#if templatePortSummaries.length === 0}
							<p class="text-xs text-muted-foreground">{i18n.t('apps.templates.summaryNoPorts')}</p>
						{:else}
							<ul class="mt-1 space-y-0.5 text-xs">
								{#each templatePortSummaries as port, index (index)}
									<li>
										<span class="font-mono">{port.host || '—'} → {port.container}/{port.protocol}</span>
										<span class="text-muted-foreground">{localized(port.label, i18n.locale)}</span>
									</li>
								{/each}
							</ul>
						{/if}
						<p class="mt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
							{i18n.t('apps.templates.summaryVolumes')}
						</p>
						{#if templateVolumeSummaries.length === 0}
							<p class="text-xs text-muted-foreground">{i18n.t('apps.templates.summaryNoVolumes')}</p>
						{:else}
							<ul class="mt-1 space-y-0.5 text-xs font-mono">
								{#each templateVolumeSummaries as volume, index (index)}
									<li>{volume.host || '—'} → {volume.container}</li>
								{/each}
							</ul>
						{/if}
						{#if provisioningRows}
							<p class="mt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
								{i18n.t('apps.templates.provisioning.title')}
							</p>
							<ul class="mt-1 space-y-0.5 text-xs">
								<li>
									<span class="text-muted-foreground">
										{i18n.t('apps.templates.provisioning.summarySubvolume')}:
									</span>
									<span class="font-mono">{provisioningRows.subvolume}</span>
								</li>
								<li>
									<span class="text-muted-foreground">
										{i18n.t('apps.templates.provisioning.summaryQuota')}:
									</span>
									<span class="font-mono">
										{provisioningRows.quotaGiB === null
											? i18n.t('apps.templates.provisioning.summaryNoQuota')
											: provisioningRows.quotaGiB + ' GiB'}
									</span>
								</li>
								{#if provisioningRows.retention}
									<li>
										<span class="text-muted-foreground">
											{i18n.t('apps.templates.provisioning.summaryRetention')}:
										</span>
										<span>{provisioningRows.retention}</span>
									</li>
								{/if}
								{#if provisioningRows.schedule}
									<li>
										<span class="text-muted-foreground">
											{i18n.t('apps.templates.provisioning.summarySchedule')}:
										</span>
										<span class="font-mono">{provisioningRows.schedule}</span>
									</li>
								{/if}
							</ul>
						{/if}
					</div>
					<div>
						<Button
							size="xs"
							variant="outline"
							aria-expanded={showComposePreview}
							onclick={() => (showComposePreview = !showComposePreview)}
						>
							{showComposePreview ? i18n.t('apps.templates.previewHide') : i18n.t('apps.templates.previewToggle')}
						</Button>
						{#if showComposePreview}
							<p class="mt-2 text-xs text-muted-foreground">{i18n.t('apps.templates.previewNote')}</p>
							{#if templatePreviewUnresolved.length > 0}
								<p class="mt-1 text-xs text-destructive-foreground">
									{i18n.t('apps.templates.previewUnresolved', {
										placeholders: templatePreviewUnresolved.map((id) => '{{' + id + '}}').join(', ')
									})}
								</p>
							{/if}
							{#if templatePreview}
								<pre class="mt-2 max-h-64 overflow-auto rounded-md border border-border bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap">{templatePreview}</pre>
							{:else}
								<p class="mt-2 text-xs text-muted-foreground">{i18n.t('apps.templates.previewUnavailable')}</p>
							{/if}
						{/if}
					</div>
					{#if templateInstallError}
						<p class="text-xs text-destructive-foreground">{templateInstallError}</p>
					{/if}
				{:else if wizard.source === 'compose'}
					<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
						<dt class="text-muted-foreground">{i18n.t('apps.appName')}</dt>
						<dd class="text-right font-mono">{editingCompose ?? composeName}</dd>
						<dt class="text-muted-foreground">{i18n.t('apps.ingressTarget')}</dt>
						<dd class="text-right font-mono">{newIngressPort ?? '—'}</dd>
						<dt class="text-muted-foreground">{i18n.t('apps.allowUnsafe')}</dt>
						<dd class="text-right">
							{composeAllowUnsafe ? i18n.t('apps.templates.on') : i18n.t('apps.templates.off')}
						</dd>
					</dl>
					{#if portConflicts.length > 0}
						<div class="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
							<p class="mb-1 font-medium">{i18n.t('apps.portConflicts')}</p>
							{#each portConflicts as c (c.port)}
								{@const alt = c.port < 1000 ? c.port + 8000 : c.port + 1}
								{@const lineNo = composePortLineMap.get(c.port)}
								<div>
									{i18n.t('apps.composePortConflict', { line: lineNo ?? '?', port: c.port, usedBy: c.used_by, alt })}
								</div>
							{/each}
						</div>
					{/if}
					{#if deviceMissing.length > 0}
						<div class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
							<p class="mb-1 font-medium">{i18n.t('apps.missingDevices')}</p>
							{#each deviceMissing as d (d.path)}
								{@const lineNo = composeDeviceLineMap.get(d.path)}
								<div>
									{i18n.t('apps.missingDevice', { line: lineNo ?? '?', path: d.path })}
									{#if !d.parent_exists}
										{i18n.t('apps.missingDeviceNoParent')}
									{:else}
										{i18n.t('apps.missingDeviceCheck', { dir: (d.path.split('/').slice(0, -1).join('/')) || '/' })}
									{/if}
								</div>
							{/each}
						</div>
					{/if}
					{#if volumeMismatches.length > 0}
						{@const fsMissing = volumeMismatches.filter((m) => m.filesystem_missing)}
						{@const ownerMismatches = volumeMismatches.filter((m) => !m.filesystem_missing)}
						{#if fsMissing.length > 0}
							<div class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
								<p class="mb-2 font-medium">{i18n.t('apps.bindFsMissing')}</p>
								{#each fsMissing as m (m.host_path)}
									{@const fsName = m.host_path.replace(/^\/fs\//, '').split('/')[0]}
									<div class="mb-1 last:mb-0">
										{i18n.t('apps.bindFsMissingLine', { line: m.line ?? '?', path: m.host_path, fs: fsName })}
									</div>
								{/each}
							</div>
						{/if}
						{#if ownerMismatches.length > 0}
							<div class="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
								<p class="mb-2 font-medium">{i18n.t('apps.bindPermMismatch')}</p>
								{#each aggregateOwnerMismatches(ownerMismatches) as group (group.parent.host_path)}
									{@const m = group.parent}
									{@const expectedLabel = `${m.expected_uid}:${m.expected_gid ?? m.expected_uid}`}
									{@const nested = group.descendants.length}
									<div class="mb-2 last:mb-0">
										<div>
											{i18n.t(
												m.exists ? 'apps.ownerMismatchLine' : 'apps.ownerMissingLine',
												m.exists
													? {
															line: m.line ?? '?',
															path: m.host_path,
															current: `${m.current_uid}:${m.current_gid}`,
															service: m.service,
															expected: expectedLabel
														}
													: { line: m.line ?? '?', path: m.host_path, service: m.service, expected: expectedLabel }
											)}
										</div>
										{#if nested > 0}
											<div class="mt-1 text-muted-foreground">
												{i18n.t(nested === 1 ? 'apps.nestedBindOne' : 'apps.nestedBindMany', { count: nested })}
												{#each group.descendants as d, i}{#if i === 0} ({:else}, {/if}{i18n.t('apps.lineRef', { line: d.line ?? '?' })}: <code>{d.host_path}</code>{#if i === group.descendants.length - 1}){/if}{/each}
												{i18n.t('apps.nestedBindTail')}
											</div>
										{/if}
										{#if m.exists}
											<div class="mt-1 flex flex-wrap gap-2">
												<Button
													size="xs"
													variant="secondary"
													disabled={fixingVolume === m.host_path}
													onclick={() => fixVolume(m.host_path, m.expected_uid, m.expected_gid, false)}
												>
													{fixingVolume === m.host_path
														? i18n.t('apps.chowning')
														: i18n.t('apps.chownTo', { owner: expectedLabel })}
												</Button>
												<Button
													size="xs"
													variant={nested > 0 ? 'secondary' : 'ghost'}
													disabled={fixingVolume === m.host_path}
													onclick={() => fixVolume(m.host_path, m.expected_uid, m.expected_gid, true)}
													title={i18n.t('apps.chownRecursiveTitle')}
												>
													{i18n.t('apps.andContents')}
												</Button>
											</div>
										{:else}
											<div class="mt-1 text-muted-foreground">
												{i18n.t(nested > 0 ? 'apps.willBeCreatedNested' : 'apps.willBeCreated', nested > 0 ? { count: nested } : undefined)}
											</div>
										{/if}
									</div>
								{/each}
							</div>
						{/if}
					{/if}
				{:else}
					<!-- Container image: name, image, the ports that will be published,
					     and where the data will live. -->
					<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
						<dt class="text-muted-foreground">{i18n.t('apps.wizard.reviewName')}</dt>
						<dd class="text-right font-mono">{editingApp ?? newName}</dd>
						<dt class="text-muted-foreground">{i18n.t('apps.wizard.reviewImage')}</dt>
						<dd class="break-all text-right font-mono">{newImage}</dd>
						<dt class="text-muted-foreground">{i18n.t('apps.wizard.reviewNetwork')}</dt>
						<dd class="text-right font-mono">{newNetwork || i18n.t('apps.wizard.reviewDefaultBridge')}</dd>
						<dt class="text-muted-foreground">{i18n.t('apps.wizard.reviewSubdomain')}</dt>
						<dd class="text-right font-mono">{newSubdomain.trim() || i18n.t('apps.wizard.reviewNone')}</dd>
						<dt class="text-muted-foreground">{i18n.t('apps.wizard.reviewLimits')}</dt>
						<dd class="text-right font-mono">
							{newCpuLimit || '—'} / {newMemoryLimit || '—'}
						</dd>
						<dt class="text-muted-foreground">{i18n.t('apps.allowUnsafe')}</dt>
						<dd class="text-right">
							{newAllowUnsafe ? i18n.t('apps.templates.on') : i18n.t('apps.templates.off')}
						</dd>
					</dl>
					<div>
						<p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
							{i18n.t('apps.templates.summaryPorts')}
						</p>
						{#if !installLanIp && !installHostNet && newPorts.length > 0}
							<ul class="mt-1 space-y-0.5 text-xs font-mono">
								{#each expandPortRows(newPorts) as p, i (i)}
									<li>{p.host_port ?? '—'} → {p.container_port}/{p.protocol}</li>
								{/each}
							</ul>
						{:else}
							<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.templates.summaryNoPorts')}</p>
						{/if}
					</div>
					<div>
						<p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
							{i18n.t('apps.templates.summaryVolumes')}
						</p>
						{#if newVolumes.length > 0}
							<ul class="mt-1 space-y-0.5 text-xs font-mono">
								{#each newVolumes as v, i (i)}
									<li>{v.host_path || '—'} → {v.mount_path}</li>
								{/each}
							</ul>
						{:else}
							<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.templates.summaryNoVolumes')}</p>
						{/if}
					</div>
				{/if}
			</div>
		{:else}
			<!-- Progress: the same deploy stream the old page showed in a modal,
			     now the wizard's last step, so the operator never loses the form. -->
			<div class="space-y-2">
				{@render deployOutput()}
				{#if wizard.source === 'template' && templateInstalling}
					<p class="text-xs text-muted-foreground">{i18n.t('apps.wizard.installStarted')}</p>
				{/if}
				{#if templateInstallError}
					<p class="text-xs text-destructive-foreground">{templateInstallError}</p>
				{/if}
			</div>
		{/if}

		<Dialog.Footer class="mt-5">
			{#if wizard.step === 'progress'}
				{#if wizard.phase === 'error'}
					<Button variant="secondary" onclick={wizardBackOne}>{i18n.t('apps.wizard.retry')}</Button>
				{/if}
				<Button onclick={requestCloseWizard} disabled={wizardBusy(wizard)}>
					{i18n.t('apps.wizard.close')}
				</Button>
			{:else}
				{#if wizardStepList.indexOf(wizard.step) > 0}
					<Button variant="secondary" onclick={wizardBackOne}>{i18n.t('apps.wizard.back')}</Button>
				{:else}
					<Button variant="secondary" onclick={requestCloseWizard}>{i18n.t('common.cancel')}</Button>
				{/if}
				<Button onclick={wizardPrimary} disabled={wizardPrimaryDisabled}>{wizardPrimaryLabel}</Button>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<!-- Template parameter path picker -->
<PathPicker
	open={templatePickerParam !== null}
	initialPath={templatePickerParam ? String(templateValues[templatePickerParam] ?? '') : ''}
	title={i18n.t('apps.templates.pathPickerTitle')}
	onPick={pickTemplatePath}
	onClose={() => (templatePickerParam = null)}
/>

<!-- Volume host-path picker (container-image Volume rows) -->
<PathPicker
	open={volumePickerIndex !== null}
	initialPath={volumePickerIndex !== null ? (newVolumes[volumePickerIndex]?.host_path ?? '') : ''}
	title={i18n.t('apps.volumePickerTitle')}
	onPick={(path) => {
		if (volumePickerIndex !== null) {
			newVolumes[volumePickerIndex].host_path = path;
		}
		volumePickerIndex = null;
	}}
	onClose={() => (volumePickerIndex = null)}
/>

<!-- Deploy output for a stream that is NOT part of the wizard (image pull) -->
{#if !view.wizard.open && (deployLog.length > 0 || deploying)}
	<Dialog.Root open={true} onOpenChange={(open) => { if (!open && !deploying) closeDeployLog(); }}>
		<Dialog.Content class="max-w-3xl">
			<Dialog.Header>
				<Dialog.Title>{i18n.t('apps.deployTitle')}</Dialog.Title>
			</Dialog.Header>
			{@render deployOutput()}
			<Dialog.Footer class="mt-4">
				<Button variant="secondary" onclick={closeDeployLog} disabled={deploying}>
					{i18n.t('common.close')}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
{/if}

<!-- Registry credential dialog (Admin-only surface, unchanged RPC) -->
<Dialog.Root open={showRegistryCredentialForm} onOpenChange={(open) => { if (!open && !registrySaving) closeRegistryCredentialForm(); }}>
	<Dialog.Content class="max-h-[90dvh] max-w-md overflow-y-auto" showCloseButton={!registrySaving}>
		<form onsubmit={(event) => { event.preventDefault(); void saveRegistryCredential(); }}>
			<Dialog.Header>
				<Dialog.Title>{editingRegistryCredentialId ? i18n.t('apps.editRegistryLogin') : i18n.t('apps.addRegistryLogin')}</Dialog.Title>
				<Dialog.Description>{i18n.t('apps.registrySecretHelp')}</Dialog.Description>
			</Dialog.Header>
			<div class="space-y-3">
				<div>
					<Label for="registry-label">{i18n.t('apps.colLabel')}</Label>
					<Input id="registry-label" bind:value={registryLabel} placeholder={i18n.t('apps.labelPlaceholder')} class="mt-1" />
				</div>
				<div>
					<Label for="registry-host">{i18n.t('apps.registryHost')}</Label>
					<Input
						id="registry-host"
						bind:value={registryHost}
						placeholder={i18n.t('apps.registryHostPlaceholder')}
						disabled={!!editingRegistryCredentialId}
						class="mt-1 font-mono"
					/>
					{#if editingRegistryCredentialId}
						<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.registryImmutable')}</p>
					{/if}
				</div>
				<div>
					<Label for="registry-username">{i18n.t('apps.colUsername')}</Label>
					<Input id="registry-username" bind:value={registryUsername} autocomplete="username" class="mt-1" />
				</div>
				<div>
					<Label for="registry-secret">
						{i18n.t('apps.passwordOrToken')}
						{#if editingRegistryCredentialId}
							<span class="font-normal text-muted-foreground">{i18n.t('apps.leaveBlankRetain')}</span>
						{/if}
					</Label>
					<Input id="registry-secret" type="password" bind:value={registrySecret} autocomplete="new-password" class="mt-1" />
				</div>
			</div>
			{#if registryError}
				<p class="mt-3 text-xs text-destructive-foreground" aria-live="polite">{registryError}</p>
			{/if}
			<Dialog.Footer class="mt-5">
				<Button type="button" variant="secondary" onclick={closeRegistryCredentialForm} disabled={registrySaving}>
					{i18n.t('common.cancel')}
				</Button>
				<Button
					type="submit"
					disabled={registrySaving ||
						!registryLabel.trim() ||
						!registryUsername.trim() ||
						(!editingRegistryCredentialId && (!registryHost.trim() || !registrySecret))}
				>
					{registrySaving ? i18n.t('apps.saving') : i18n.t('common.save')}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<!-- Subdomain ingress dialog (drawer's "Subdomain…") -->
<Dialog.Root open={subdomainDialog !== null} onOpenChange={(open) => { if (!open) subdomainDialog = null; }}>
	<Dialog.Content class="max-w-md">
		{#if subdomainDialog}
			<Dialog.Header>
				<Dialog.Title>{i18n.t('apps.subdomainDialogTitle', { name: subdomainDialog.appName })}</Dialog.Title>
				<Dialog.Description>
					{i18n.t('apps.subdomainDialogHelp', { name: subdomainDialog.appName })}
				</Dialog.Description>
			</Dialog.Header>
			<div>
				<Label class="text-xs">{i18n.t('apps.subdomainLabel')}</Label>
				<Input
					bind:value={subdomainDialog.value}
					oninput={scheduleSubdomainConflictCheck}
					placeholder={i18n.t('apps.example.subdomain')}
					class="mt-1 {subdomainConflict ? 'border-warning ring-1 ring-warning/50' : ''}"
				/>
				{#if subdomainConflict}
					<p class="mt-1 text-xs text-warning-foreground">⚠ {subdomainConflict}</p>
				{/if}
				{#if dialogTcpPorts.length > 1}
					<Label class="mt-3 block text-xs">{i18n.t('apps.upstreamPort')}</Label>
					<select
						bind:value={subdomainDialog.host_port}
						class="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
					>
						{#each dialogTcpPorts as p (p.host_port)}
							<option value={p.host_port}>
								{p.host_port}{p.host_port !== p.container_port
									? i18n.t('apps.upstreamToContainer', { port: p.container_port })
									: ''}
							</option>
						{/each}
					</select>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.upstreamPortHelp')}</p>
				{/if}
			</div>
			<Dialog.Footer class="mt-4">
				<Button variant="outline" size="sm" onclick={() => (subdomainDialog = null)}>{i18n.t('common.cancel')}</Button>
				<Button
					size="sm"
					onclick={saveSubdomain}
					disabled={switchingIngressFor === subdomainDialog.appName || !!subdomainConflict}
				>{i18n.t('common.save')}</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>

<!-- Create Docker network dialog (#435 / #438) -->
<Dialog.Root open={showNetCreate} onOpenChange={(open) => { if (!open) showNetCreate = false; }}>
	<Dialog.Content class="max-w-md">
		<Dialog.Header>
			<Dialog.Title>{i18n.t('apps.createDockerNetwork')}</Dialog.Title>
		</Dialog.Header>
		<div class="space-y-3">
			<div>
				<Label for="nc-name">{i18n.t('apps.colName')}</Label>
				<Input id="nc-name" bind:value={ncName} placeholder="lan" class="mt-1" />
			</div>
			<div>
				<Label for="nc-driver">{i18n.t('apps.colDriverShort')}</Label>
				<select
					id="nc-driver"
					bind:value={ncDriver}
					class="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
				>
					<option value="macvlan">{i18n.t('apps.driverMacvlan')}</option>
					<option value="ipvlan">{i18n.t('apps.driverIpvlan')}</option>
					<option value="bridge">{i18n.t('apps.driverBridge')}</option>
				</select>
			</div>
			{#if ncDriver !== 'bridge'}
				<div>
					<Label for="nc-parent">{i18n.t('apps.parentInterface')}</Label>
					<select
						id="nc-parent"
						bind:value={ncParent}
						class="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
					>
						<option value="" disabled>{i18n.t('apps.selectBridgeOrNic')}</option>
						{#each parentChoices as p (p.name)}
							<option value={p.name}>{p.label}</option>
						{/each}
					</select>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.parentHelp')}</p>
				</div>
				<div>
					<Label for="nc-vlan">{i18n.t('apps.vlanTag')}</Label>
					<Input id="nc-vlan" bind:value={ncVlan} placeholder={i18n.t('apps.vlanPlaceholder')} class="mt-1" />
				</div>
			{/if}
			<div>
				<Label for="nc-subnet">{i18n.t('apps.subnetOptional')}</Label>
				<Input id="nc-subnet" bind:value={ncSubnet} placeholder="192.168.1.0/24" class="mt-1" />
			</div>
			<div class="grid grid-cols-2 gap-2">
				<div>
					<Label for="nc-gw">{i18n.t('apps.gatewayOptional')}</Label>
					<Input id="nc-gw" bind:value={ncGateway} placeholder="192.168.1.1" class="mt-1" />
				</div>
				<div>
					<Label for="nc-range">{i18n.t('apps.ipRangeOptional')}</Label>
					<Input id="nc-range" bind:value={ncIpRange} placeholder="192.168.1.64/27" class="mt-1" />
				</div>
			</div>
			{#if ncDriver === 'macvlan'}
				<!-- Host↔container shim (#448): advanced, mutates host networking. -->
				<div class="rounded-md border border-border p-2">
					<label class="flex items-start gap-2 text-xs {ncParentIsMgmt ? 'text-muted-foreground' : 'cursor-pointer'}">
						<input type="checkbox" class="mt-0.5" bind:checked={ncHostShim} disabled={ncParentIsMgmt} />
						<span>
							<span class="font-medium">{i18n.t('apps.hostShim')}</span>
							{i18n.t('apps.hostShimBody')}
							<span class="block text-xs text-warning-foreground">
								{i18n.t('apps.hostShimAdvanced')}{#if ncParentIsMgmt}
									{i18n.t('apps.hostShimDisabledMgmt')}
								{/if}
							</span>
						</span>
					</label>
					{#if ncHostShim && !ncParentIsMgmt}
						<div class="mt-2">
							<Label for="nc-shim-ip">{i18n.t('apps.hostShimIp')}</Label>
							<Input id="nc-shim-ip" bind:value={ncShimIp} placeholder="192.168.1.2/24" class="mt-1" />
							<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.hostShimIpHint')}</p>
						</div>
					{/if}
				</div>
			{/if}
			{#if ncError}<p class="text-xs text-destructive-foreground">{ncError}</p>{/if}
		</div>
		<Dialog.Footer class="mt-4">
			<Button variant="secondary" size="sm" onclick={() => (showNetCreate = false)}>{i18n.t('common.cancel')}</Button>
			<Button
				size="sm"
				onclick={createNetwork}
				disabled={ncSaving ||
					!ncName.trim() ||
					(ncDriver !== 'bridge' && !ncParent) ||
					(ncHostShim && !ncParentIsMgmt && !ncShimIp.trim())}
			>
				{ncSaving ? i18n.t('apps.creating') : i18n.t('common.create')}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<!-- Inspect output -->
<Dialog.Root open={inspectName !== null} onOpenChange={(open) => { if (!open) inspectName = null; }}>
	<Dialog.Content class="max-w-4xl">
		{#if inspectName}
			<Dialog.Header>
				<Dialog.Title>{i18n.t('apps.inspectTitle', { name: inspectName })}</Dialog.Title>
			</Dialog.Header>
			<pre class="max-h-[60dvh] overflow-auto rounded-md border border-border bg-muted/40 p-4 text-xs font-mono whitespace-pre-wrap">{@html highlightJson(inspectData ?? '')}</pre>
			<Dialog.Footer class="mt-4">
				<Button variant="secondary" onclick={() => (inspectName = null)}>{i18n.t('common.close')}</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>

<!-- Logs output -->
<Dialog.Root open={logsApp !== null} onOpenChange={(open) => { if (!open) logsApp = null; }}>
	<Dialog.Content class="max-w-4xl">
		{#if logsApp}
			<Dialog.Header>
				<Dialog.Title>{i18n.t('apps.logsTitle', { name: logsApp })}</Dialog.Title>
			</Dialog.Header>
			<pre class="max-h-[60dvh] overflow-auto rounded-md border border-border bg-muted/40 p-4 text-xs text-success-foreground font-mono whitespace-pre-wrap">{logsContent}</pre>
			<Dialog.Footer class="mt-4">
				<Button variant="secondary" onclick={() => (logsApp = null)}>{i18n.t('common.close')}</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
