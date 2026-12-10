<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { getClient } from '$lib/client';
	import { withToast, success, errorMessage } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		PARAM_ERROR_KEYS,
		hardwareAccelKey,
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
		type TemplateLibraryUnavailableReason,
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
		type ProvisioningDraft,
	} from '$lib/app-provisioning';
	import TemplateGallery from './TemplateGallery.svelte';
	import type { AppsStatus, App, AppIngress, AppConfig, ImageInspectResult, AppContainer, AppStats, MappedPort, PruneResult, SubPathRecipe, NetworkSummary, ManagedNetwork, NetworkState, ComposeStartupEntry, RegistryCredential } from '$lib/types';
	import { formatBytes, formatFixed } from '$lib/format';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Card, CardContent } from '$lib/components/ui/card';
	import * as Dialog from '$lib/components/ui/dialog';
	import SortTh from '$lib/components/SortTh.svelte';
	import CodeEditor from '$lib/components/CodeEditor.svelte';
	import PathPicker from '$lib/components/PathPicker.svelte';
	import AppIcon from '$lib/components/AppIcon.svelte';
	import { CircleCheck, Circle, FolderOpen } from '@lucide/svelte';
	import type { Filesystem, FsDependents } from '$lib/types';
	import { unlockFs } from '$lib/unlock-fs.svelte';
	import { Lock } from '@lucide/svelte';

	// Deploy stream state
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
						// Deduplicate progress lines (Extracting, Downloading, Waiting, Pulling fs layer, etc.)
						// by replacing the previous line if it has the same hash prefix + action
						const prev = deployLog.length > 0 ? deployLog[deployLog.length - 1] : '';
						const progressRe = /^[0-9a-f]{12}\s+(Extracting|Downloading|Waiting|Verifying Checksum|Download complete)\b/;
						const prevMatch = prev.match(progressRe);
						const currMatch = msg.data.match(progressRe);
						if (prevMatch && currMatch && prev.slice(0, 12) === msg.data.slice(0, 12) && prevMatch[1] === currMatch[1]) {
							deployLog = [...deployLog.slice(0, -1), msg.data];
						} else {
							deployLog = [...deployLog, msg.data];
						}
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
				} catch { /* ignore */ }
			};

			ws.onerror = () => {
				deployError = i18n.t('apps.wsConnectionFailed');
				deploying = false;
				resolve(false);
			};

			ws.onclose = async () => {
				if (deployDone || deployError) return;
				// WS closed without a 'done' or 'error' message. The
				// install/uninstall the engine kicked off may have
				// finished anyway — the deploy stream is just the
				// progress channel, not the source of truth. Query
				// apps.list to see what actually happened before
				// declaring failure, otherwise a transient WS blip
				// during the docker create_container step shows a red
				// "Connection closed unexpectedly" modal even though
				// the container is up and running.
				const expectedName = (params.name as string) ?? '';
				try {
					const list = await client.call<App[]>('apps.list');
					const installed = list.some(a => a.name === expectedName);
					if (installed) {
						// The app exists — install must have completed
						// server-side after the WS dropped. Treat as
						// success so the modal closes cleanly.
						deployDone = true;
						deploying = false;
						deployLog = [...deployLog, i18n.t('apps.deployTreatedAsSuccess')];
						resolve(true);
						return;
					}
				} catch { /* fall through to the error path */ }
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
			// Auto-scroll deploy output to bottom
			requestAnimationFrame(() => {
				const el = document.getElementById('deploy-output');
				if (el) el.scrollTop = el.scrollHeight;
			});
		}
	});
	let status: AppsStatus | null = $state(null);
	let apps: App[] = $state([]);
	// Compose stack startup config (#437), for the Startup-order card.
	let composeStartup: ComposeStartupEntry[] = $state([]);
	// Map of app-name → locked-FS-name. Populated from
	// `fs.locked_dependents` so each app row can show a "🔒 on tank"
	// badge that opens the global unlock dialog. Stays empty when
	// nothing's locked, so non-encrypted setups pay zero overhead.
	let lockedFsByApp = $state(new Map<string, string>());
	// Map of app-name → latest stats sample. Empty until `apps.stats`
	// returns its first response, and emptied when the page is hidden so
	// we don't poll Docker from a background tab.
	let appStats = $state<Record<string, AppStats>>({});
	let loading = $state(true);
	let enabling = $state(false);
	let disabling = $state(false);
	// Inline enable prompt shown when the user clicks Install App while the
	// runtime is disabled — keeps the empty-state apps page looking like the
	// running page so the user doesn't see two unrelated layouts.
	let showEnablePrompt = $state(false);
	let showInstall = $state(false);
	let editingApp: string | null = $state(null);
	let logsApp: string | null = $state(null);
	let logsContent = $state('');
	let inspectData: string | null = $state(null);
	let inspectName: string | null = $state(null);
	let installMode: 'simple' | 'compose' = $state('simple');
	let showRuntimeDetails = $state(false);
	let showPasteDocker = $state(false);
	let pasteDockerCmd = $state('');

	/** Expand common shell variables in paths to ATNAS-appropriate defaults. */
	function expandShellVars(s: string): string {
		return s
			.replace(/\$HOME|\$\{HOME\}|~/g, '/root')
			.replace(/\$PWD|\$\{PWD\}/g, '/var/lib/nasty/apps')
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
			.replace(/(&quot;(?:\\.|[^&\\]|&(?!quot;))*?&quot;)\s*:/g, '<span class="text-purple-400">$1</span>:')
			.replace(/:\s*(&quot;(?:\\.|[^&\\]|&(?!quot;))*?&quot;)/g, ': <span class="text-green-400">$1</span>')
			.replace(/:\s*(true|false)/g, ': <span class="text-amber-400">$1</span>')
			.replace(/:\s*(\d+\.?\d*)/g, ': <span class="text-blue-400">$1</span>')
			.replace(/:\s*(null)/g, ': <span class="text-red-400">$1</span>');
	}

	function parseDockerRun(cmd: string) {
		// Normalize: join backslash-continuations, trim
		const line = cmd.replace(/\\\s*\n/g, ' ').replace(/^\s*(sudo\s+)?docker\s+run\s*/, '').trim();
		const tokens: string[] = [];
		let current = '';
		let inQuote = '';
		for (const ch of line) {
			if (inQuote) {
				if (ch === inQuote) { inQuote = ''; } else { current += ch; }
			} else if (ch === "'" || ch === '"') {
				inQuote = ch;
			} else if (ch === ' ' || ch === '\t') {
				if (current) { tokens.push(current); current = ''; }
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
				ports.push({ name: `port-${ports.length}`, container_port: containerPort, container_port_end: containerPortEnd, host_port: hostPort, protocol: proto || 'TCP' });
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
					// Without this branch the parser was stuffing the volume
					// name (`haze-data`) into host_path, which the engine
					// then rejects as not under /fs/.
					const src = parts[0];
					const isBindMount = src.startsWith('/');
					volumes.push({
						name: isBindMount ? `vol-${volumes.length}` : src,
						host_path: isBindMount ? expandShellVars(src) : '',
						mount_path: parts[1],
					});
				}
			} else if (t === '-d' || t === '--detach' || t === '--restart' || t === '--restart=always' || t.startsWith('--restart=')) {
				// skip flags we handle implicitly
			} else if (t.startsWith('-')) {
				// Unknown flag — skip its value if it looks like a flag with arg
				if (!t.includes('=') && i + 1 < tokens.length && !tokens[i + 1].startsWith('-')) { i++; }
			} else {
				// Positional: image name (last non-flag token)
				image = t;
			}
			i++;
		}

		// Apply to form
		if (name) newName = name.toLowerCase();
		if (image) newImage = image;
		if (ports.length > 0) newPorts = ports;
		if (envs.length > 0) newEnvs = envs;
		if (volumes.length > 0) newVolumes = volumes;

		showPasteDocker = false;
		pasteDockerCmd = '';
	}

	// Setup wizard state
	let filesystems: Filesystem[] = $state([]);
	let selectedFs = $state('');

	// Compose mode state
	let composeName = $state('');
	let composeContent = $state('');
	// Optional .env pasted alongside the compose file (Immich/Nextcloud
	// style). Written to the project dir for ${VAR} substitution.
	let composeEnv = $state('');
	let showCompose = $state(false);
	let editingCompose: string | null = $state(null);

	// Install form
	let newName = $state('');
	let newImage = $state('');
	let newPorts = $state<{ name: string; container_port: number; container_port_end?: number; host_port: string; protocol: string }[]>([]);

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
					protocol: p.protocol,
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
	/** Index into `newVolumes` of the row whose host_path picker is
	 * currently open; null when no picker is up. */
	let volumePickerIndex = $state<number | null>(null);
	let newCpuLimit = $state('');
	let newMemoryLimit = $state('');
	/** Optional FQDN for subdomain-mode ingress at install time
	 * (`jellyfin.example.com`). Empty = path-prefix mode, the default.
	 * Live-checked against engine conflict state below as the operator
	 * types so a hostname that's already in use surfaces immediately. */
	let newSubdomain = $state('');
	/** Engine-reported conflict for `newSubdomain`; '' when clear. */
	let newSubdomainConflict = $state('');
	let newSubdomainCheckSeq = 0;
	let newSubdomainCheckTimer: ReturnType<typeof setTimeout> | null = null;
	/** Opt out of the strict bind-mount sandbox for simple apps. Persisted per-app. */
	let newAllowUnsafe = $state(false);
	/** Same flag, separate state for the compose dialog. */
	let composeAllowUnsafe = $state(false);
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
		} catch { /* keep the last known state on transient failures */ }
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
					...(registrySecret ? { secret: registrySecret } : {}),
				});
			} else {
				await client.call('apps.registry_credentials.create', {
					label: registryLabel,
					registry: registryHost,
					username: registryUsername,
					secret: registrySecret,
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
				i18n.t('apps.removeRegistryBody'),
			)
		) return;
		const result = await withToast(
			() => client.call('apps.registry_credentials.delete', { id: credential.id }),
			i18n.t('apps.toastRegistryRemoved'),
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
			id,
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
			let host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
			if (['docker.io', 'index.docker.io', 'registry-1.docker.io'].includes(host)) host = 'docker.io';
			if (host.includes(':')) host = `[${host}]`;
			return parsed.port ? `${host}:${parsed.port}` : host;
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
		return registryCredentials.filter((credential) =>
			registries.has(credential.registry)
			&& registryCredentials.filter((candidate) => candidate.registry === credential.registry).length === 1
		);
	}

	$effect(() => {
		if (registryCredentialsLoaded && newRegistryCredentialId) {
			const selected = registryCredentials.find((credential) => credential.id === newRegistryCredentialId);
			if (!selected || !credentialMatchesImage(selected, newImage)) newRegistryCredentialId = '';
		}
	});
	let matchingRegistryCredentials = $derived(
		newImage.trim()
			? registryCredentials.filter((credential) => credentialMatchesImage(credential, newImage))
			: [],
	);
	let registryCredentialRequired = $derived(
		matchingRegistryCredentials.length > 1 && !newRegistryCredentialId,
	);

	// ── Docker networks (#435 / #438) ─────────────────────────
	/** Managed-network attachment in the simple-app install/edit form. */
	let newNetwork = $state('');
	let newStaticIp = $state('');
	/** All ATNAS-manageable Docker networks (apps.networks.list). */
	let appNetworks = $state<NetworkSummary[]>([]);
	/** Host interfaces/bridges for the create-network parent picker. */
	let netState = $state<NetworkState | null>(null);
	/** True when the chosen install network gives the app its own LAN IP
	 * (macvlan/ipvlan) — published host ports + reverse-proxy ingress don't
	 * apply, so the form hides those sections to match the engine. */
	let installLanIp = $derived(
		appNetworks.some(
			(n) => n.name === newNetwork && (n.driver === 'macvlan' || n.driver === 'ipvlan'),
		),
	);
	/** True when the app shares the NAS's network namespace (--net=host).
	 * Like LAN-IP, published host ports + reverse-proxy ingress don't apply
	 * (the app binds host ports directly), so those sections are hidden. */
	let installHostNet = $derived(newNetwork === 'host');
	// Create-network dialog state.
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
	/** True when the chosen parent is the management interface — a host
	 * shim there risks lockout, so the engine refuses it and we disable it. */
	let ncParentIsMgmt = $derived(!!netState && netState.mgmt_iface === ncParent);
	/** Actionable hint surfaced by the deploy stream (#429): the compose
	 * referenced a host bridge — offer to create a macvlan on it + retry. */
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
			shim_ip: ncDriver === 'macvlan' && ncHostShim ? ncShimIp.trim() || null : null,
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
				i18n.t('apps.removeExternalNetBody'),
			))
		)
			return;
		const r = await withToast(
			() => client.call('apps.networks.remove', { name: n.name }),
			i18n.t('apps.toastNetworkRemoved'),
		);
		if (r !== undefined) await loadAppNetworks();
	}
	/** Has the operator clicked Install / Deploy on this form at least
	 * once? Gates the amber required-field decoration so a fresh form
	 * opens clean rather than lit up with "required" everywhere. Set
	 * true by the submit handlers when a required field is empty;
	 * cleared by resetForm / cancelCompose. */
	let installTried = $state(false);
	let composeTried = $state(false);
	let inspecting = $state(false);
	let lastInspectedImage = '';
	let inspectingImage = '';
	let inspectSequence = 0;
	/** Inline status from the last apps.inspect_image call so the user sees
	 *  why ports weren't auto-detected (image unreachable, no EXPOSE, etc.). */
	let inspectMsg: string | null = $state(null);
	/** Curated recipe for serving this image under /apps/<name>/, if the
	 *  engine recognised the image. Surfaced as an "Apply <Name> sub-path
	 *  mode" button next to the Environment Variables section — clicking
	 *  it appends the recipe's env entries to newEnvs with `{name}`,
	 *  `{host}`, `{scheme}` placeholders substituted. */
	let subpathRecipe = $state<SubPathRecipe | null>(null);

	// Port conflict state
	let portConflicts = $state<{ port: number; used_by: string }[]>([]);
	let composePortErrorLines = $state<number[]>([]);
	let composePortLineMap = $state<Map<number, number>>(new Map()); // port → line number
	let checkingPorts = $state(false);
	let portCheckTimer: ReturnType<typeof setTimeout> | null = null;

	// Device existence state — populated for compose mode only (the simple
	// installer doesn't surface a `devices:` field).
	let deviceMissing = $state<{ path: string; parent_exists: boolean }[]>([]);
	let composeDeviceErrorLines = $state<number[]>([]);
	let composeDeviceLineMap = $state<Map<string, number>>(new Map()); // path → line number

	// Reverse-proxy ingress picker — populated from TCP ports parsed
	// out of the compose YAML. Auto-defaults to the first TCP port,
	// follows user-picks until the port disappears from the compose,
	// at which point it falls back to the new first-TCP. UDP ports
	// are excluded — Caddy's reverse_proxy handles HTTP/TCP only.
	let composeTcpPorts = $state<{ host_port: number; container_port: number; line: number }[]>([]);
	let newIngressPort = $state<number | null>(null);
	$effect(() => {
		if (composeTcpPorts.length === 0) {
			newIngressPort = null;
		} else if (newIngressPort == null || !composeTcpPorts.some(p => p.host_port === newIngressPort)) {
			newIngressPort = composeTcpPorts[0].host_port;
		}
	});

	// Volume-permission warnings — bind-mount sources whose owner doesn't
	// match the service's `user:` field (or PUID/PGID).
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
	// Underline every actionable line: existing-owner mismatches need
	// the user's attention, and a missing-filesystem path is a hard
	// error in the source field.
	let composeVolumeErrorLines = $derived(
		volumeMismatches
			.filter(m => (m.exists || m.filesystem_missing) && m.line != null)
			.map(m => m.line as number)
	);
	let fixingVolume = $state<string | null>(null); // host_path currently being chowned

	/** One owner-mismatch group: a parent path plus any of its
	 * descendant binds that share the same expected (uid, gid). A
	 * single recursive chown of the parent covers all descendants,
	 * so we render them folded under the parent — saves the user
	 * clicking N near-identical Chown buttons in a row. */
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

	// ── Live compose lint (#439): YAML syntax + compose schema, checked
	// server-side with the same `docker compose config` deploy runs, so
	// the editor can't approve something deploy would reject. ──
	type ComposeDiagnostic = { line?: number | null; message: string };
	type CheckComposeResult = {
		schema_checked: boolean;
		valid: boolean;
		diagnostics: ComposeDiagnostic[];
	};
	let composeLint = $state<CheckComposeResult | null>(null);
	let composeLintTimer: ReturnType<typeof setTimeout> | null = null;
	let composeLintErrorLines = $derived(
		(composeLint?.diagnostics ?? []).filter(d => d.line != null).map(d => d.line as number)
	);

	// Editor underlines syntax/schema, port-conflict, missing-device,
	// and existing-but-wrong-owner lines.
	const composeErrorLines = $derived([
		...composeLintErrorLines,
		...composePortErrorLines,
		...composeDeviceErrorLines,
		...composeVolumeErrorLines,
	]);

	const client = getClient();
	let startupPoll: ReturnType<typeof setInterval> | null = null;
	let startupTimeout: ReturnType<typeof setTimeout> | null = null;
	let startupPollGeneration = 0;
	let startupTimedOut = $state(false);
	let statsPoll: ReturnType<typeof setInterval> | null = null;
	/** Idle poll for the apps list itself. Without this, the page only
	 * refreshes apps.list after a user action — so a container that
	 * crashes, or an install kicked off via another browser tab, leaves
	 * the page silently stale until the user reloads. Lighter cadence
	 * than the 2s stats poll: list cardinality changes are rare. */
	let listPoll: ReturnType<typeof setInterval> | null = null;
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
				registry_credential_id: newRegistryCredentialId || null,
			});
			if (sequence !== inspectSequence || inspectKey !== `${newImage.trim()}\0${newRegistryCredentialId}`) {
				if (sequence === inspectSequence) { inspecting = false; inspectingImage = ''; }
				return;
			}
			lastInspectedImage = inspectKey;
			if (result.ports.length > 0) {
				// Collapse contiguous exposed ports (e.g. a game server's
				// EXPOSE 2300-2399) into a single range row instead of one
				// row per port.
				newPorts = collapsePortRows(result.ports.map(p => ({
					name: p.name,
					container_port: p.container_port,
					host_port: '',
					protocol: p.protocol,
				})));
			} else {
				// Image declares no EXPOSE — let the user know they need to
				// set the internal port manually below.
				inspectMsg = i18n.t('apps.inspectNoPorts');
			}
			// Prefill VOLUME declarations from the image so single-image apps
			// that need persistent storage (e.g. haze's /var/lib/haze for
			// SQLite) don't get installed with a writable-layer-only mount
			// and crash-loop on first write. Only seed when the user hasn't
			// already added rows manually.
			if (result.volumes && result.volumes.length > 0 && newVolumes.length === 0) {
				newVolumes = result.volumes.map(v => ({
					name: v.name,
					mount_path: v.mount_path,
					host_path: v.host_path ?? '',
				}));
			}
			// Surface the runtime user so the operator knows what UID the
			// auto-created volume dirs will be chowned to. Most images
			// running as root won't have this field set.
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
				if (sequence === inspectSequence) { inspecting = false; inspectingImage = ''; }
				return;
			}
			// Registry unreachable / image not found / private without auth.
			// Surface inline so the user knows to fall back to manual entry.
			const msg = e instanceof Error ? e.message : typeof e === 'object' && e !== null && 'message' in e ? String((e as { message: unknown }).message) : String(e);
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
	 * than overwriting, and skips keys the user has already set so the
	 * user's manual config wins. After apply, clear the recipe state
	 * so the button doesn't re-trigger on every keystroke.
	 */
	function applySubpathRecipe() {
		if (!subpathRecipe) return;
		const host = window.location.host;
		const scheme = window.location.protocol.replace(/:$/, '');
		const existing = new Set(newEnvs.map(e => e.name));
		const additions = subpathRecipe.env
			.filter(e => !existing.has(e.name))
			.map(e => ({
				name: e.name,
				value: e.value
					.replaceAll('{name}', newName || 'app')
					.replaceAll('{host}', host)
					.replaceAll('{scheme}', scheme),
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
				.map(p => p.host_port ? parseInt(p.host_port) : p.container_port)
				.filter(p => p > 0);
			if (ports.length === 0) {
				portConflicts = [];
				return;
			}
			checkingPorts = true;
			try {
				portConflicts = await client.call<{ port: number; used_by: string }[]>(
					'apps.check_ports',
					{ ports, exclude_app: excludeApp ?? null }
				);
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
			client.call<CheckComposeResult>('apps.check_compose', { compose: composeContent })
				.then(r => { composeLint = r; })
				.catch(() => { composeLint = null; });
		}, 500);
	}

	function checkComposeVolumePerms() {
		// Server parses the YAML and stat()s each bind source. We just
		// hand it the full text — keeps client-side parsing minimal and
		// avoids drifting from the deploy-time validator.
		client.call<VolumeMismatch[]>('apps.check_volumes', { compose: composeContent })
			.then(r => { volumeMismatches = r; })
			.catch(() => { volumeMismatches = []; });
	}

	async function fixVolume(host_path: string, uid: number, gid: number | null, recursive: boolean) {
		const effectiveGid = gid ?? uid; // mirror docker's "user: 1000" → gid=1000 default
		fixingVolume = host_path;
		try {
			await withToast(
				() => client.call('apps.fix_volume_perms', {
					host_path,
					uid,
					gid: effectiveGid,
					recursive,
				}),
				recursive
					? i18n.t('apps.toastChownedRecursive', { path: host_path, owner: `${uid}:${effectiveGid}` })
					: i18n.t('apps.toastChowned', { path: host_path, owner: `${uid}:${effectiveGid}` })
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
					line: i + 1,
				});
			}
		}
		// Refresh the ingress picker's source list — TCP only.
		composeTcpPorts = portLines
			.filter(p => p.proto === 'tcp')
			.map(p => ({ host_port: p.port, container_port: p.container_port, line: p.line }));

		const ports = portLines.map(p => p.port);
		if (ports.length === 0) {
			portConflicts = [];
			composePortErrorLines = [];
			composePortLineMap = new Map();
			return;
		}
		checkingPorts = true;
		client.call<{ port: number; used_by: string }[]>(
			'apps.check_ports',
			{ ports, exclude_app: editingCompose ?? null }
		).then(r => {
			portConflicts = r;
			const conflictPorts = new Set(r.map(c => c.port));
			composePortErrorLines = portLines.filter(p => conflictPorts.has(p.port)).map(p => p.line);
			composePortLineMap = new Map(portLines.map(p => [p.port, p.line]));
		}).catch(() => { portConflicts = []; composePortErrorLines = []; composePortLineMap = new Map(); }).finally(() => { checkingPorts = false; });
	}

	/** Parse `devices:` block entries from compose YAML, tracking the host
	 * path of each entry (everything before the first colon) and its
	 * source-line number. We track the section by indent rather than
	 * regex-on-every-line so we don't mis-classify volumes or env vars
	 * that happen to start with a dash. */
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
		const paths = deviceLines.map(d => d.path);
		client.call<{ path: string; parent_exists: boolean }[]>(
			'apps.check_devices',
			{ paths }
		).then(r => {
			deviceMissing = r;
			const missingSet = new Set(r.map(m => m.path));
			composeDeviceErrorLines = deviceLines.filter(d => missingSet.has(d.path)).map(d => d.line);
			composeDeviceLineMap = new Map(deviceLines.map(d => [d.path, d.line]));
		}).catch(() => { deviceMissing = []; composeDeviceErrorLines = []; composeDeviceLineMap = new Map(); });
	}

	onMount(async () => {
		await Promise.all([refresh(), loadFilesystems(), refreshAppdataStatus(), loadRegistryCredentials()]);
		loading = false;
		if (shouldPollForStartup()) startStartupPolling();
		if (status?.enabled && status?.running) {
			startStatsPolling();
			startListPolling();
		}
		document.addEventListener('visibilitychange', onVisibilityChange);
		// Universal-search deep links (`?template=`, `?app=`) are handled after the first
		// refresh so the page has data to point at.
		await applyDeepLink();
	});

	onDestroy(() => {
		stopStartupPolling();
		stopStatsPolling();
		stopListPolling();
		stopAppdataPolling();
		document.removeEventListener('visibilitychange', onVisibilityChange);
		registrySecret = '';
	});

	// ── Appdata location (#436) ──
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
		} catch { /* apps disabled — card stays passive */ }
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
		if (appdataPoll) { clearInterval(appdataPoll); appdataPoll = null; }
	}

	async function relocateAppdata() {
		if (!appdataTargetFs) return;
		if (!await confirm(
			i18n.t('apps.relocateTitle', { fs: appdataTargetFs }),
			i18n.t('apps.relocateBody'),
		)) return;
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
		return status?.enabled === true
			&& !status.running
			&& (!status.storage_path || status.storage_ok);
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

	// Live per-app resource usage. Docker's stats endpoint walks
	// cgroups on every call, so we pace at 2s (matches the "feels live"
	// threshold without thrashing the daemon) and pause entirely when
	// the tab is backgrounded — a hidden tab polling stats earned no
	// useful information and cost real CPU on the box.
	function startStatsPolling() {
		stopStatsPolling();
		void refreshStats();
		statsPoll = setInterval(refreshStats, 2000);
	}

	function stopStatsPolling() {
		if (statsPoll) {
			clearInterval(statsPoll);
			statsPoll = null;
		}
	}

	/** Poll apps.list (+ status + ingresses) so the table reflects out-of-band
	 * changes — a container crashing on its own, an install kicked off from
	 * another tab, or our own deploy where the WS finished but the post-install
	 * ingress probe was still tightening things up server-side. 5s is the same
	 * pace as the existing startup poll and far enough below the cost of an
	 * apps.list call (one Docker API request + a few manifest reads) that
	 * the daemon won't notice.
	 *
	 * Paused while the tab is hidden — see onVisibilityChange — for the same
	 * reason stats polling pauses: a hidden tab issuing polls every 5s earns
	 * no useful information and just costs CPU on the box. */
	function startListPolling() {
		stopListPolling();
		listPoll = setInterval(() => { void refresh(); }, 5000);
	}

	function stopListPolling() {
		if (listPoll) {
			clearInterval(listPoll);
			listPoll = null;
		}
	}

	async function refreshStats() {
		if (document.hidden) return;
		try {
			const list = await client.call<AppStats[]>('apps.stats');
			const next: Record<string, AppStats> = {};
			for (const s of list) next[s.name] = s;
			appStats = next;
		} catch { /* ignore — keep last good values */ }
	}

	function onVisibilityChange() {
		if (document.hidden) {
			stopStartupPolling();
			stopStatsPolling();
			stopListPolling();
		} else {
			void loadRegistryCredentials();
			const generation = ++startupPollGeneration;
			void refreshStartupStatus(generation).then((updated) => {
				if (!updated) return;
				if (status?.enabled && status.running) {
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
			filesystems = all.filter(f => f.mounted);
			if (filesystems.length > 0 && !selectedFs) {
				selectedFs = filesystems[0].name;
			}
		} catch { /* ignore */ }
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
				} catch { composeStartup = []; }
				if (!statsPoll) startStatsPolling();
				// Also lift the idle list-poll here so Docker coming up
				// after the page loaded (e.g. user enabled apps from this
				// session) kicks polling on without needing a manual reload.
				// Skip when the tab's hidden — onVisibilityChange will lift
				// it when the user comes back.
				if (!listPoll && !document.hidden) startListPolling();
			} else {
				ingresses = [];
				stopStatsPolling();
				stopListPolling();
				appStats = {};
			}
		} catch { /* ignore */ }
		await loadLockedFsByApp();
	}

	// ── Compose startup ordering (#437) ──────────────────────────────
	let startupBusy = $state<string | null>(null);
	const composeStacks = $derived(apps.filter((a) => a.kind === 'compose'));
	/** Startup config for a stack, defaulting to unmanaged when absent. */
	function startupOf(name: string): ComposeStartupEntry {
		return composeStartup.find((e) => e.name === name) ?? { name, managed: false, order: 0, delay_secs: 0 };
	}
	async function setComposeStartup(name: string, managed: boolean, order: number, delay_secs: number) {
		startupBusy = name;
		await withToast(
			() => client.call('apps.compose.set_startup', {
				name,
				managed,
				order: Math.max(0, Math.floor(order) || 0),
				delay_secs: Math.max(0, Math.floor(delay_secs) || 0),
			}),
			managed ? i18n.t('apps.toastStartupUpdated') : i18n.t('apps.toastStartupRemoved')
		);
		startupBusy = null;
		await refresh();
	}

	/** Build the {appName: lockedFsName} map for the per-row badge.
	 * Best-effort — failure leaves the map empty (no badges, no error
	 * toast). Runs alongside every refresh so an unlock from this
	 * page or another tab clears the badge promptly. */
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
		// = unlock RPC succeeded; refresh to clear the badge. The app
		// itself stays stopped — per #86 PR-B's decision, no
		// auto-restart on unlock.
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
		if (!await confirm(
			i18n.t('apps.disableTitle'),
			i18n.t('apps.disableBody'),
		)) return;
		disabling = true;
		const disabled = await withToast(
			() => client.call('apps.disable', undefined, 60_000),
			i18n.t('apps.toastDisabled'),
		);
		disabling = false;
		if (disabled !== undefined) {
			stopStartupPolling();
			startupTimedOut = false;
			await refresh();
		}
	}

	function addPort() {
		newPorts = [...newPorts, { name: newPorts.length === 0 ? 'http' : `port-${newPorts.length}`, container_port: 80, host_port: '', protocol: 'TCP' }];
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
			await new Promise(r => setTimeout(r, 2000));
			await refresh();
			if (status?.running) return true;
		}
		await withToast(async () => { throw new Error(i18n.t('apps.errDockerTimeout')); }, '');
		return false;
	}

	async function install() {
		// Flip the "tried" gate before bailing on missing fields so the
		// amber required-field decoration shows up exactly when the
		// operator expects: after they clicked Install and it didn't
		// proceed, never before.
		if (!newName || !newImage) { installTried = true; return; }
		installTried = false;
		if (!await waitForDocker()) return;
		const appName = newName.toLowerCase();
		if (!isValidAppName(appName)) {
			await withToast(async () => { throw new Error(i18n.t('apps.errInvalidName')); }, '');
			return;
		}
		const params: Record<string, unknown> = {
			name: appName,
			image: newImage,
		};
		// A LAN-IP (macvlan/ipvlan) app gets its own address — published host
		// ports and reverse-proxy ingress don't apply (engine rejects them).
		if (newPorts.length > 0 && !installLanIp && !installHostNet) {
			// Expand any range rows into individual port mappings for the API.
			params.ports = expandPortRows(newPorts);
		}
		if (newEnvs.length > 0) {
			// Same image-default filter as updateApp — symmetric so an
			// install path that somehow seeded image-default rows (e.g.
			// re-using Edit state, or a future paste-from-running flow)
			// wouldn't quietly pin those values either.
			params.env = newEnvs
				.filter(e => e.name && (!e.is_image_default || e.overriding))
				.map(e => ({ name: e.name, value: e.value }));
		}
		if (newVolumes.length > 0) {
			params.volumes = newVolumes.filter(v => v.name && v.mount_path).map(v => ({
				name: v.name,
				mount_path: v.mount_path,
				host_path: v.host_path || '',
			}));
		}
		if (newCpuLimit) params.cpu_limit = newCpuLimit;
		if (newMemoryLimit) params.memory_limit = newMemoryLimit;
		// Subdomain-mode opt-in. Engine validates again (and re-checks
		// for conflicts on its own) so this is just passthrough — if the
		// operator typed a hostname that became taken between the live
		// conflict check and Save, install fails with a clear error.
		const subdomainTrimmed = newSubdomain.trim();
		if (subdomainTrimmed && !installLanIp && !installHostNet) params.subdomain = subdomainTrimmed;
		// Managed-network attachment (+ optional static IP).
		if (newNetwork) params.network = newNetwork;
		if (newStaticIp.trim()) params.static_ip = newStaticIp.trim();
		if (newRegistryCredentialId) params.registry_credential_ids = [newRegistryCredentialId];

		const ok = await streamDeploy({
			kind: 'simple',
			name: appName,
			image: newImage,
			install_params: params,
			allow_unsafe: newAllowUnsafe,
			registry_credential_ids: newRegistryCredentialId ? [newRegistryCredentialId] : [],
		});
		if (ok) {
			showInstall = false;
			resetForm();
		}
		await refresh();
	}

	async function editApp(name: string) {
		const config = await withToast(
			() => client.call<AppConfig>('apps.config', { name }),
			''
		);
		if (!config) return;
		editingApp = name;
		newName = config.name;
		newImage = config.image;
		newPorts = config.ports.map(p => ({
			name: p.name,
			container_port: p.container_port,
			host_port: p.host_port?.toString() ?? '',
			protocol: p.protocol,
		}));
		newEnvs = config.env.map(e => ({
			name: e.name,
			value: e.value,
			is_image_default: e.is_image_default ?? false,
			overriding: false,
		}));
		newVolumes = config.volumes.map(v => ({ name: v.name, mount_path: v.mount_path, host_path: v.host_path }));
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
		loadAppNetworks();
		installMode = 'simple';
		showInstall = true;
	}

	async function updateApp() {
		if (!editingApp || !newImage) return;
		const params: Record<string, unknown> = {
			name: editingApp,
			image: newImage,
		};
		if (newPorts.length > 0 && !installLanIp && !installHostNet) {
			// Expand any range rows into individual port mappings for the API.
			params.ports = expandPortRows(newPorts);
		}
		if (newEnvs.length > 0) {
			// Drop image-default rows unless the user explicitly clicked
			// Override on them. Without this, every Edit + Save would
			// pin all image defaults into req.env — silently masking
			// any future upstream change to those defaults.
			params.env = newEnvs
				.filter(e => e.name && (!e.is_image_default || e.overriding))
				.map(e => ({ name: e.name, value: e.value }));
		}
		if (newVolumes.length > 0) {
			params.volumes = newVolumes.filter(v => v.name && v.mount_path).map(v => ({
				name: v.name,
				mount_path: v.mount_path,
				host_path: v.host_path || '',
			}));
		}
		if (newCpuLimit) params.cpu_limit = newCpuLimit;
		if (newMemoryLimit) params.memory_limit = newMemoryLimit;
		params.allow_unsafe = newAllowUnsafe;
		// Round-trip the managed-network attachment so Edit doesn't detach it.
		if (newNetwork) params.network = newNetwork;
		if (newStaticIp.trim()) params.static_ip = newStaticIp.trim();
		params.registry_credential_ids = newRegistryCredentialId ? [newRegistryCredentialId] : [];
		// Round-trip (or change) the subdomain ingress. A blank field is left
		// to the engine, which preserves the existing subdomain rather than
		// dropping it; clear a subdomain via the dedicated Subdomain dialog.
		if (newSubdomain.trim() && !installLanIp && !installHostNet) params.subdomain = newSubdomain.trim();

		const result = await withToast(
			() => client.call('apps.update', params, 300_000),
			i18n.t('apps.toastAppUpdated')
		);
		if (result !== undefined) {
			showInstall = false;
			editingApp = null;
			resetForm();
		}
		await refresh();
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
	 * engine state (other apps' subdomains + the WebUI hostname). Mirrors
	 * the per-app dialog's check from #231 — same RPC, same sequence guard
	 * so a stale slow response can't overwrite a fresh fast one. The
	 * `name` we send is the install form's appName so the engine's
	 * self-exclusion lines up with what install() will register. */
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
					subdomain: trimmed,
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
		showInstall = false;
		editingApp = null;
		portConflicts = [];
		resetForm();
	}

	async function removeApp(name: string) {
		if (
			!await confirm(
				i18n.t('apps.removeAppTitle', { name }),
				i18n.t('apps.removeAppBody'),
			)
		) return;
		await withToast(
			async () => {
				try {
					await client.call('apps.remove', { name });
				} catch (e: unknown) {
					// The remove RPC takes a few seconds (docker stop + rm
					// + ingress detach) and can land on a brief WS blip,
					// at which point the call rejects with "WebSocket
					// disconnected" even though the server-side work is
					// in flight and usually completes. Verify the actual
					// state after a reconnect before surfacing the
					// failure — re-issuing apps.remove is idempotent if
					// the engine already finished (returns AppNotFound
					// → we treat that as success too).
					const msg = e instanceof Error ? e.message :
						(typeof e === 'object' && e !== null && 'message' in e) ?
						String((e as { message: unknown }).message) : String(e);
					if (msg !== 'WebSocket disconnected') throw e;
					// Wait for the client to reconnect (its internal
					// _readyPromise resolves on next successful auth),
					// then verify by listing apps.
					try {
						const list = await client.call<App[]>('apps.list');
						if (!list.some(a => a.name === name)) return;
					} catch { /* fall through */ }
					throw e;
				}
			},
			i18n.t('apps.toastAppRemoved')
		);
		await refresh();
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
		const result = await withToast(
			() => client.call<PruneResult>('apps.prune'),
			i18n.t('apps.toastPruneDone')
		);
		if (result) {
			await withToast(async () => {
				const msg = i18n.t('apps.toastPruneResult', {
					count: result.images_removed,
					size: formatBytes(result.space_reclaimed_bytes),
				});
				return msg;
			}, '');
		}
		await refresh();
	}

	async function openShell(name: string) {
		// apps.exec_command errors when the container has no shell (scratch
		// or distroless images — haze is the canonical case). Without the
		// try/catch the rejected promise silently swallowed the click: no
		// goto, no toast, the user just saw nothing happen. Surface the
		// engine's message so the operator knows *why* Shell didn't work.
		let cmd: string;
		try {
			cmd = await client.call<string>('apps.exec_command', { name });
		} catch (e) {
			const msg = e instanceof Error ? e.message :
				(typeof e === 'object' && e !== null && 'message' in e) ?
				String((e as { message: unknown }).message) : String(e);
			await withToast(async () => { throw new Error(msg); }, '');
			return;
		}
		// Navigate to terminal with pre-filled command
		goto(`/terminal?cmd=${encodeURIComponent(cmd)}`);
	}

	let expanded: Record<string, boolean> = $state({});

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

	// Compose functions
	async function installCompose() {
		if (!composeName || !composeContent.trim()) { composeTried = true; return; }
		composeTried = false;
		if (!await waitForDocker()) return;
		const name = editingCompose ? composeName : composeName.toLowerCase();
		if (!(editingCompose ? isValidExistingAppName(name) : isValidAppName(name))) {
			await withToast(async () => { throw new Error(i18n.t('apps.errInvalidNameShort')); }, '');
			return;
		}
		const ok = await streamDeploy({
			kind: 'compose',
			name,
			compose_file: composeContent,
			env_file: composeEnv.trim() ? composeEnv : null,
			allow_unsafe: composeAllowUnsafe,
			ingress_host_port: newIngressPort,
			registry_credential_ids: composeRegistryCredentialIds,
		});
		if (ok) {
			showCompose = false;
			editingCompose = null;
			composeName = ''; composeContent = ''; composeEnv = ''; composeTried = false;
			composeAllowUnsafe = false;
			composeRegistryCredentialIds = [];
		}
		await refresh();
	}

	async function editCompose(name: string) {
		const content = await withToast(
			() => client.call<{ compose_file: string; env_file: string | null; registry_credential_ids?: string[] }>('apps.compose.get', { name }),
			''
		);
		if (content === undefined) return;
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
		composeAllowUnsafe = apps.find(a => a.name === name)?.unsafe_mode ?? false;
		installMode = 'compose';
		showCompose = true;
	}

	function cancelCompose() {
		showCompose = false;
		editingCompose = null;
		portConflicts = [];
		composePortErrorLines = [];
		composePortLineMap = new Map();
		deviceMissing = [];
		composeDeviceErrorLines = [];
		composeDeviceLineMap = new Map();
		volumeMismatches = [];
		composeLint = null;
		if (composeLintTimer) { clearTimeout(composeLintTimer); composeLintTimer = null; }
		composeTcpPorts = [];
		newIngressPort = null;
		composeName = ''; composeContent = ''; composeEnv = ''; composeTried = false;
		composeAllowUnsafe = false;
		composeRegistryCredentialIds = [];
	}

	// Ingress
	let ingresses: AppIngress[] = $state([]);

	async function loadIngresses() {
		try { ingresses = await client.call('apps.ingress.list'); } catch { ingresses = []; }
	}

	function getIngress(appName: string) {
		return ingresses.find(r => r.name === appName);
	}

	/** Pick the port the direct-LAN link and reverse-proxy "Open" button
	 * should target. Prefers the user's chosen ingress port; falls back
	 * to the first TCP port (UDP can't serve HTTP). Returns null when
	 * the app has no TCP-reachable port. */
	function primaryPort(app: App): MappedPort | null {
		const ing = getIngress(app.name);
		if (ing && app.ports) {
			const match = app.ports.find(p => p.host_port === ing.host_port);
			if (match) return match;
		}
		return (app.ports ?? []).find(p => p.protocol?.toLowerCase() === 'tcp') ?? null;
	}

	let switchingIngressFor = $state<string | null>(null);

	/** Re-point an app's ingress at the given host port. Used by the
	 * port chips when the user clicks a non-current TCP port. Preserves
	 * subdomain mode if the current ingress already had one. */
	async function setIngressPort(appName: string, hostPort: number) {
		switchingIngressFor = appName;
		try {
			const current = getIngress(appName);
			await withToast(
				() => client.call('apps.ingress.set', {
					name: appName,
					host_port: hostPort,
					// Sticky: switching the host port shouldn't drop a
					// subdomain choice the operator already made.
					subdomain: current?.subdomain ?? null,
				}),
				i18n.t('apps.toastIngressSet', { name: appName, port: hostPort })
			);
			await loadIngresses();
		} finally {
			switchingIngressFor = null;
		}
	}

	// ── Subdomain mode dialog ─────────────────────────────────
	/** Per-app modal opened by the "···" menu's "Subdomain" item.
	 * `null` = closed; otherwise carries the app name being edited
	 * (host_port is read from the current ingress at submit time). */
	let subdomainDialog = $state<{ appName: string; value: string; host_port: number } | null>(null);
	/** Published TCP ports of the app whose ingress dialog is open — the
	 * choices for which port the reverse proxy forwards to. */
	let dialogTcpPorts = $derived(
		subdomainDialog
			? (apps.find(a => a.name === subdomainDialog!.appName)?.ports ?? [])
				.filter(p => p.protocol?.toLowerCase() === 'tcp')
			: []
	);
	/** Live conflict-check feedback for the subdomain input. Empty
	 * string when the value is fine, non-empty when the engine detected
	 * a conflict (another app already using it, or the WebUI hostname).
	 * Save remains gated server-side too — this is just for fast feedback. */
	let subdomainConflict = $state('');
	let subdomainCheckSeq = 0;
	let subdomainCheckTimer: ReturnType<typeof setTimeout> | null = null;

	function openSubdomainDialog(appName: string) {
		const current = getIngress(appName);
		// When no ingress exists (e.g. the post-install probe disabled
		// one for a haze-class app), fall back to the app's first TCP
		// port so saveSubdomain can synthesise a fresh ingress. Without
		// this fallback the dialog used to be hidden entirely from the
		// menu — operators of probe-disabled apps had no UI path to
		// rescue them into subdomain mode.
		const app = apps.find(a => a.name === appName);
		const fallbackPort = app?.ports?.find(p => p.protocol?.toLowerCase() === 'tcp')?.host_port;
		const host_port = current?.host_port ?? fallbackPort ?? 0;
		subdomainDialog = { appName, value: current?.subdomain ?? '', host_port };
		subdomainConflict = '';
	}

	/** Debounced conflict check — runs 300ms after the operator stops
	 * typing so we don't fire an RPC on every keystroke. Sequence number
	 * guards against an older-but-slower response overwriting a newer
	 * answer. */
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
					subdomain: trimmed,
				});
				if (seq === subdomainCheckSeq) {
					subdomainConflict = reason ?? '';
				}
			} catch {
				// Network glitch — leave the previous result rather than
				// flashing a misleading "no conflict" when we can't tell.
			}
		}, 300);
	}

	async function saveSubdomain() {
		if (!subdomainDialog) return;
		const { appName, value, host_port } = subdomainDialog;
		const current = getIngress(appName);
		const subdomain = value.trim() || null;
		// No-op guard for the haze-class case: app has no current ingress
		// (probe disabled it) AND operator saved with an empty subdomain.
		// Creating a path-prefix ingress in that scenario would just be
		// killed by the probe again, leaving the operator confused. Close
		// the dialog silently — saving with a non-empty subdomain still
		// creates the ingress, which is the actual rescue path.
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
				() => client.call('apps.ingress.set', {
					name: appName,
					host_port,
					subdomain,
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

	let search = $state('');
	let sortDir = $state<'asc' | 'desc'>('asc');

	function toggleSort() {
		sortDir = sortDir === 'asc' ? 'desc' : 'asc';
	}

	const filtered = $derived(
		search.trim()
			? apps.filter(a => a.name.toLowerCase().includes(search.toLowerCase()))
			: apps
	);

	const sorted = $derived.by(() => {
		return [...filtered].sort((a, b) => {
			const cmp = a.name.localeCompare(b.name);
			return sortDir === 'asc' ? cmp : -cmp;
		});
	});

	// ── Official templates — the first step of the app store ────────────────
	//
	// One-click Docker apps, deliberately without a full store UI. The engine
	// owns the template library, the compose rendering and the lifecycle; this
	// page owns the gallery, the per-parameter form and the "what will be
	// exposed / where data lives" summary an operator needs before trusting a
	// one-click install.
	//
	// Two lifecycle actions, and the second only exists because the engine now
	// remembers what the first one chose. `apps.template.install` persists the
	// template id, its version and the resolved parameter map with the app;
	// `apps.template.update` re-renders the template with THOSE parameters and
	// deploys through the same compose-update pipeline the editor uses. Without
	// that record an update button would re-render the template's defaults and
	// silently reset host ports and bind paths — worse than no button. The
	// gallery decides from the app record alone whether an app is updatable; the
	// engine decides whether its stored parameters still validate, and its
	// message is shown verbatim on the card.
	//
	// Older appliance: `apps.template.*` may not exist. The library is loaded
	// lazily — only when the gallery is opened — and `loadTemplateLibrary`
	// turns a missing method into the `unavailable` state instead of an error
	// toast on every page load.
	let showTemplates = $state(false);
	let templateState = $state<TemplateLibraryState>('loading');
	let templateUnavailableReason = $state<TemplateLibraryUnavailableReason | undefined>(undefined);
	let templateList = $state<AppTemplate[]>([]);

	/**
	 * Extra template→app links seen in `apps.template.install` results.
	 *
	 * The durable source of truth is `App.template_id`: the engine stores the id
	 * with the compose project and `apps.list` returns it, so the gallery marks
	 * installed cards from the app records after any reload — see
	 * `matchInstalledApps` in `$lib/app-templates`. These records are only a
	 * fallback for an engine that reports `template_id` from the install result
	 * but not on the app record; they never add an app that is not in the list.
	 */
	let templateInstallRecords = $state<TemplateInstallRecord[]>([]);

	async function loadTemplates() {
		// Ready is final for this visit: the library is versioned on the box and
		// does not change under a page that just listed it. Unavailable is
		// retried on every open, because the operator may have just installed
		// the library (or reconnected to a different engine).
		if (templateState === 'ready') return;
		templateState = 'loading';
		const result = await loadTemplateLibrary((method) => client.call(method));
		templateList = result.templates;
		templateUnavailableReason = result.reason;
		templateState = result.state;
	}

	async function toggleTemplates() {
		if (showTemplates) {
			showTemplates = false;
			return;
		}
		showTemplates = true;
		await loadTemplates();
	}

	/**
	 * Arrive from universal search: `/apps?template=<id>` opens the gallery and the create
	 * dialog for that template, `/apps?app=<name>` scrolls to the installed app.
	 *
	 * Universal search emits these links, and without this they landed on `/apps` and
	 * looked broken - the query was ignored. The parameter is read once on mount; the
	 * helper waits for the library to load rather than assuming it is already there,
	 * because `loadTemplates` is a network call.
	 */
	async function applyDeepLink() {
		if (typeof window === 'undefined') return;
		const params = new URLSearchParams(window.location.search);
		const templateId = params.get('template');
		const appName = params.get('app');

		if (appName) {
			// Give the installed list a tick to render, then scroll to the row and filter.
			await new Promise((resolve) => setTimeout(resolve, 0));
			revealInstalledApp(appName);
		}

		if (templateId) {
			showTemplates = true;
			await loadTemplates();
			const match = templateList.find((t) => t.id === templateId);
			if (match) {
				await openTemplateCreate(match);
			}
		}
	}

	/** The template being configured (list entry). Non-null = dialog open. */
	let templateDraft = $state<AppTemplate | null>(null);
	/** Full detail (raw compose + authoritative defaults); null until `get`. */
	let templateDetail = $state<AppTemplateDetail | null>(null);
	let templateDetailLoading = $state(false);
	let templateDetailError = $state('');
	/** Guards against an answer for a template the operator already left. */
	let templateDetailSeq = 0;
	let templateName = $state('');
	let templateValues = $state<ParamValues>({});
	/** Gates the per-field error text so a fresh dialog opens clean. */
	let templateTried = $state(false);
	let templateInstalling = $state(false);
	let templateInstallError = $state('');
	/** Param id whose path picker is open; null when closed. */
	let templatePickerParam = $state<string | null>(null);
	let showComposePreview = $state(false);

	/**
	 * Optional dedicated storage for the template being created.
	 *
	 * With the switch off the request carries none of this, so a plain install
	 * sends exactly what this page sent before provisioning existed. Everything
	 * here is validated by `$lib/app-provisioning`, which mirrors the engine's own
	 * refusals (name shape, quota bounds, a rule that keeps nothing, a malformed
	 * schedule) so Create is never enabled for a request guaranteed to fail.
	 */
	let provisioning = $state<ProvisioningDraft>(emptyProvisioningDraft());
	/** The name the engine will pick when the name field is left empty. */
	const derivedSubvolumeName = $derived(deriveSubvolumeName(templateName));
	/** Per-field problems, as catalog keys. Empty object = submittable. */
	const provisioningIssues = $derived(provisioningErrors(provisioning, templateName));
	/** "Before you create" rows, or null while dedicated storage is off. */
	const provisioningRows = $derived(
		provisioningSummary(provisioning, templateName, (key, params) => i18n.t(key, params)),
	);

	function toggleProvisioningSubvolume() {
		provisioning = {
			...provisioning,
			subvolume: { ...provisioning.subvolume, enabled: !provisioning.subvolume.enabled },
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
		!!templateName
			&& isValidAppName(templateName)
			&& Object.keys(templateParamErrors).length === 0
			&& !hasProvisioningErrors(provisioningIssues),
	);
	const templatePortSummaries = $derived(
		summarizeTemplatePorts({ ports: templateDraft?.ports ?? [] }, templateValues),
	);
	const templateVolumeSummaries = $derived(
		summarizeTemplateVolumes({ volumes: templateDraft?.volumes ?? [] }, templateValues),
	);
	/** Display-only compose preview (engine re-renders the real file). */
	const templatePreview = $derived(
		templateDetail?.compose
			? renderComposePreview(templateDetail.compose, { params: templateParams }, templateValues)
			: '',
	);
	const templatePreviewUnresolved = $derived(
		templatePreview ? unresolvedComposePlaceholders(templatePreview) : [],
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
			// Not a toast: the dialog can still be submitted with the values the
			// operator can see, and the engine is the final judge. Keep the
			// message next to the form and offer a retry for the metadata.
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

	async function installTemplate() {
		if (!templateDraft) return;
		// Captured before the dialog closes, so the fallback record below still
		// knows which template was being installed after the draft is cleared.
		const templateId = templateDraft.id;
		templateTried = true;
		if (!templateFormValid) return;
		templateInstalling = true;
		templateInstallError = '';
		try {
			const result = await client.call<{
				name: string;
				template_id?: string;
				compose: string;
				provisioning?: { subvolume?: string; path?: string } | null;
			}>(
				'apps.template.install',
				{
					id: templateDraft.id,
					name: templateName.trim(),
					params: serializeTemplateParams({ params: templateParams }, templateValues),
					// Optional dedicated storage. An empty object while the switch is
					// off, so a plain install sends exactly the request it always did.
					...provisioningBody(provisioning, templateName.trim()),
				},
			);
			const created = result?.name || templateName.trim();
			// The engine persists the link with the compose project and returns
			// it on `apps.list`, so the refresh below is what makes the gallery
			// marker durable. This record is only a fallback for an engine that
			// does not expose `template_id` on the app record; it is scoped to
			// apps that are actually in the list, so it cannot invent one.
			const recordedTemplateId = result?.template_id || templateId;
			templateInstallRecords = [
				...templateInstallRecords,
				{ template_id: recordedTemplateId, name: created },
			];
			closeTemplateCreate();
			// The new app belongs in the list the page already shows; a store that
			// leaves the operator staring at an unchanged list after Create reads
			// as a failed install.
			await refresh();
			// The toast names the provisioned subvolume when the engine created one,
			// so "where did my data go" is answered in the same sentence. A plain
			// install keeps the sentence it always had.
			success(
				result?.provisioning?.subvolume
					? installToast(result, created, (key, params) => i18n.t(key, params))
					: i18n.t('apps.templates.toastInstalled', { name: created }),
			);
		} catch (error) {
			// Refusals name the offending placeholder or parameter — keep that text
			// on screen next to the form instead of collapsing a fixable dialog.
			templateInstallError = errorMessage(error);
		} finally {
			templateInstalling = false;
		}
	}

	/**
	 * Jump from a gallery card to the app it created: filter the installed list
	 * down to that app and scroll it into view.
	 *
	 * The list's own search field only exists above three apps, so below that the
	 * few rows are already on screen and only the scroll happens — setting the
	 * filter would hide rows with no visible way to undo it.
	 */
	function revealInstalledApp(name: string) {
		if (apps.length > 3) search = name;
		if (typeof document !== 'undefined') {
			document
				.getElementById('installed-apps')
				?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		}
	}

	/** App whose `apps.template.update` call is in flight; null when idle. */
	let templateUpdating = $state<string | null>(null);

	/**
	 * The engine's refusal for one app's update, kept per app so the exact text
	 * (which names the offending parameter) is readable on the card instead of
	 * disappearing with an 8-second toast.
	 */
	let templateUpdateErrors = $state<Record<string, string>>({});

	/**
	 * Re-deploy one app from the template it was installed from.
	 *
	 * The engine re-renders the template with the parameters the INSTALL
	 * persisted — never the template's current defaults — so the app's host
	 * ports and bind paths are reproduced. Every refusal (no stored link, a link
	 * without parameters, a template that is gone, a stored parameter the
	 * template no longer accepts) comes back as a message that names the app and,
	 * when there is one, the parameter; it is shown on the card as-is.
	 */
	async function updateFromTemplate(appName: string) {
		if (templateUpdating) return;
		templateUpdating = appName;
		templateUpdateErrors = { ...templateUpdateErrors, [appName]: '' };
		try {
			await client.call<unknown>('apps.template.update', { name: appName });
			// The app list carries the persisted parameters and version, so a
			// refresh is what makes the card show the record the update just
			// wrote (and the new template version).
			await refresh();
			success(i18n.t('apps.templates.toastUpdated', { name: appName }));
		} catch (error) {
			templateUpdateErrors = {
				...templateUpdateErrors,
				[appName]: errorMessage(error),
			};
		} finally {
			templateUpdating = null;
		}
	}
</script>

{#if loading}
	<p class="text-muted-foreground">{i18n.t('apps.loading')}</p>
{:else if status?.enabled && status.storage_path && !status.storage_ok}
	<Card class="max-w-2xl border-destructive/40">
		<CardContent class="py-8">
			<h3 class="font-semibold text-destructive">{i18n.t('apps.storageUnavailableTitle')}</h3>
			<p class="mt-2 text-sm text-muted-foreground">
				{i18n.t('apps.storageUnavailableBody', { path: status.storage_path ?? '' })}
			</p>
			<p class="mt-2 text-sm text-muted-foreground">
				{i18n.t('apps.storageUnavailableHint')}
			</p>
			<div class="mt-4 flex flex-wrap gap-2">
				<Button size="sm" onclick={() => goto('/filesystems')}>{i18n.t('apps.reviewFilesystems')}</Button>
				<Button size="sm" variant="secondary" onclick={disableAppsForMissingStorage} disabled={disabling}>
					{disabling ? i18n.t('apps.disabling') : i18n.t('apps.disableRuntime')}
				</Button>
			</div>
		</CardContent>
	</Card>
{:else if filesystems.length === 0}
	<div class="flex flex-col items-center justify-center py-12 text-center">
		<p class="text-muted-foreground">{i18n.t('apps.needsFilesystem')}</p>
		<Button size="sm" class="mt-2" onclick={() => goto('/filesystems?create')}>{i18n.t('apps.createFilesystem')}</Button>
	</div>
{:else if status?.enabled && !status.running && startupTimedOut}
	<Card class="max-w-2xl border-destructive/40">
		<CardContent class="py-8 text-center">
			<p class="font-medium text-destructive">{i18n.t('apps.runtimeDidNotStart')}</p>
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('apps.runtimeDidNotStartBody')}</p>
			<div class="mt-4 flex justify-center gap-2">
				<Button size="sm" onclick={startStartupPolling}>{i18n.t('apps.retryStatusCheck')}</Button>
				<Button size="sm" variant="secondary" onclick={() => goto('/services?configure=docker')}>{i18n.t('apps.reviewDockerService')}</Button>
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
	<!-- Docker status bar -->
	{#if status}
		<div class="mb-4 flex items-center gap-4 rounded-lg border border-border px-4 py-2.5 text-sm">
			<div class="flex items-center gap-2">
				<span class="h-2 w-2 rounded-full {status.running ? 'bg-green-400' : 'bg-red-400'}"></span>
				<span class="text-muted-foreground">Docker {status.docker_version ?? ''}</span>
			</div>
			{#if status.app_count > 0}
				<span class="text-muted-foreground">{i18n.t(status.app_count === 1 ? 'apps.appCountOne' : 'apps.appCountMany', { count: status.app_count })}</span>
			{/if}
			{#if status.memory_bytes}
				<span class="text-muted-foreground">{i18n.t('apps.ramUsed', { size: formatBytes(status.memory_bytes) })}</span>
			{/if}
			{#if status.disk_usage_bytes != null && status.disk_usage_bytes > 0}
				<span class="text-muted-foreground">{i18n.t('apps.diskUsed', { size: formatBytes(status.disk_usage_bytes) })}</span>
			{/if}
			{#if !status.storage_ok && status.storage_path}
				<span class="text-destructive">{i18n.t('apps.storageMissing')}</span>
			{/if}
			<button onclick={() => showRuntimeDetails = !showRuntimeDetails} class="ml-auto text-xs text-muted-foreground hover:text-foreground">
				{showRuntimeDetails ? i18n.t('apps.hideDetails') : i18n.t('common.details')}
			</button>
		</div>

		{#if showRuntimeDetails}
			<div class="mb-4 grid grid-cols-1 gap-3 max-w-2xl sm:grid-cols-2">
				<Card>
					<CardContent class="py-4">
						<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('apps.storage')}</h4>
						<div class="text-sm space-y-1">
							<div class="flex justify-between"><span class="text-muted-foreground">{i18n.t('apps.path')}</span> <code class="text-xs">{status.storage_path ?? i18n.t('apps.notConfigured')}</code></div>
							<div class="flex justify-between"><span class="text-muted-foreground">{i18n.t('apps.colStatus')}</span> <span>{i18n.t(status.storage_ok ? 'apps.ok' : 'apps.notAvailable')}</span></div>
						</div>
					</CardContent>
				</Card>
				<Card>
					<CardContent class="py-4">
						<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('apps.maintenance')}</h4>
						<div class="flex flex-col gap-2">
							<Button size="sm" variant="outline" onclick={pruneDocker}>{i18n.t('apps.cleanupUnusedImages')}</Button>
							<div class="flex items-center gap-2 text-sm text-muted-foreground">
								<span>{i18n.t('apps.manageIn')}</span>
								<Button size="sm" onclick={() => goto('/services')}>{i18n.t('apps.services')}</Button>
							</div>
						</div>
					</CardContent>
				</Card>
				<Card>
					<CardContent class="py-4">
						<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('apps.appdata')}</h4>
						<div class="text-sm space-y-1">
							<div class="flex justify-between"><span class="text-muted-foreground">{i18n.t('apps.stablePath')}</span> <code class="text-xs">/appdata</code></div>
							<div class="flex justify-between"><span class="text-muted-foreground">{i18n.t('apps.livesOn')}</span> <code class="text-xs">{status.appdata_path ?? i18n.t('apps.appdataNotSetUp')}</code></div>
							{#if status.appdata_path && !status.appdata_ok}
								<p class="text-xs text-destructive">{i18n.t('apps.appdataUnresolved')}</p>
							{/if}
						</div>
						{#if appdataRelocate?.running}
							<div class="mt-2 rounded-md bg-secondary/50 px-2 py-1.5 text-xs">
								<span class="mr-1 inline-block h-2 w-2 animate-pulse rounded-full bg-yellow-500"></span>
								{i18n.t('apps.relocatingTo', { fs: appdataRelocate.target_fs, phase: appdataRelocate.phase.replace('_', ' ') })}
								{#if appdataRelocate.affected_apps.length}
									<div class="mt-0.5 text-muted-foreground">{i18n.t('apps.appsPaused', { names: appdataRelocate.affected_apps.join(', ') })}</div>
								{/if}
							</div>
						{:else}
							{#if appdataRelocate?.phase === 'failed'}
								<p class="mt-2 text-xs text-destructive">{i18n.t('apps.relocationFailed', { error: appdataRelocate.error ?? '' })}</p>
							{:else if appdataRelocate?.phase === 'done'}
								<p class="mt-2 text-xs text-green-600">{i18n.t('apps.movedOldCopyLeft', { path: appdataRelocate.old_path ?? '' })}{#if appdataRelocate.error} {appdataRelocate.error}{/if}</p>
							{/if}
							{#if status.appdata_path}
								{@const currentFs = status.appdata_path.match(/^\/fs\/([^/]+)\//)?.[1]}
								{@const targets = filesystems.filter(f => f.name !== currentFs)}
								{#if targets.length > 0}
									<div class="mt-2 flex items-center gap-2">
										<select bind:value={appdataTargetFs} class="h-8 flex-1 rounded-md border border-input bg-transparent px-2 text-xs">
											<option value="">{i18n.t('apps.moveToFilesystem')}</option>
											{#each targets as f}<option value={f.name}>{f.name}</option>{/each}
										</select>
										<Button size="sm" variant="outline" disabled={!appdataTargetFs} onclick={relocateAppdata}>{i18n.t('apps.relocate')}</Button>
									</div>
								{/if}
							{/if}
							<p class="mt-2 text-[0.65rem] text-muted-foreground">{i18n.t('apps.appdataBindHint')}</p>
						{/if}
					</CardContent>
				</Card>
			</div>
		{/if}
	{/if}

	<!-- Action bar -->
	<div class="mb-4 flex flex-wrap items-center gap-3">
		<Button size="sm" onclick={() => {
			if (showInstall || showCompose) { cancelEdit(); cancelCompose(); }
			else if (showEnablePrompt) { showEnablePrompt = false; }
			else if (!status?.enabled) { showEnablePrompt = true; }
			else { editingApp = null; newPorts = [{ name: 'http', container_port: 80, host_port: '', protocol: 'TCP' }]; showInstall = true; installMode = 'simple'; }
		}}>
			{showInstall || showCompose || showEnablePrompt ? i18n.t('common.cancel') : i18n.t('apps.installApp')}
		</Button>
		<!-- Second entry point: one-click apps from the official template library.
		     Deliberately next to "Install App" — the store's first step, not a
		     separate destination. -->
		<Button size="sm" variant="outline" aria-expanded={showTemplates} onclick={toggleTemplates}>
			{showTemplates ? i18n.t('apps.templates.hide') : i18n.t('apps.templates.entry')}
		</Button>
		{#if apps.length > 3}
			<Input bind:value={search} placeholder={i18n.t('apps.filterPlaceholder')} class="h-9 w-40" />
		{/if}
	</div>

	{#if showTemplates}
		<div class="mb-6">
			<TemplateGallery
				templates={templateList}
				library={templateState}
				reason={templateUnavailableReason}
				onPick={openTemplateCreate}
				disabled={!status?.running}
				installedApps={apps.map((app) => ({
					name: app.name,
					template_id: app.template_id ?? null,
					// The update predicate reads these two: an app is only
					// updatable when the install recorded the parameters it used.
					template_version: app.template_version ?? null,
					template_params: app.template_params ?? null,
				}))}
				installRecords={templateInstallRecords}
				onRevealApp={revealInstalledApp}
				onUpdate={updateFromTemplate}
				updating={templateUpdating}
				updateErrors={templateUpdateErrors}
			/>
		</div>
	{/if}

	{#if showEnablePrompt}
		<Card class="mb-4 max-w-xl">
			<CardContent class="py-6">
				<p class="mb-1 font-medium">{i18n.t('apps.needsDockerRuntime')}</p>
				<p class="mb-4 text-sm text-muted-foreground">
					{i18n.t('apps.enableBody')}
				</p>
				{#if filesystems.length === 0}
					<p class="mb-4 text-sm text-amber-400">{i18n.t('apps.needFilesystemBeforeEnabling')}</p>
					<Button variant="secondary" onclick={() => goto('/filesystems')}>{i18n.t('apps.goToFilesystems')}</Button>
				{:else}
					<div class="mb-4 flex items-center gap-2 text-sm">
						{#if filesystems.length > 1}
							<label for="apps-fs" class="text-muted-foreground">{i18n.t('apps.storageFilesystem')}</label>
							<select id="apps-fs" bind:value={selectedFs} class="h-8 rounded-md border border-input bg-transparent px-2 text-sm">
								{#each filesystems as fs}
									<option value={fs.name}>{fs.name}</option>
								{/each}
							</select>
						{:else}
							<span class="text-muted-foreground">{i18n.t('apps.storageFilesystem')} <code class="font-mono">{selectedFs}</code></span>
						{/if}
					</div>
					<div class="flex gap-2">
						<Button onclick={async () => { await enableApps(); showEnablePrompt = false; }} disabled={enabling || !selectedFs}>
							{enabling ? i18n.t('apps.enabling') : i18n.t('apps.enableApps')}
						</Button>
						<Button variant="ghost" onclick={() => { showEnablePrompt = false; }}>{i18n.t('common.cancel')}</Button>
					</div>
				{/if}
			</CardContent>
		</Card>
	{/if}

	{#if showInstall || showCompose}
		<Card class="mb-6 {(showCompose || editingCompose) ? 'max-w-6xl' : 'max-w-4xl'}">
			<CardContent class="pt-6">
				<h3 class="mb-4 text-lg font-semibold">{editingApp ? i18n.t('apps.editApp', { name: editingApp }) : editingCompose ? i18n.t('apps.editApp', { name: editingCompose }) : i18n.t('apps.installApp')}</h3>

				<!-- Mode toggle (only for new installs, not edits) -->
				{#if !editingApp && !editingCompose}
					<div class="mb-4 flex rounded-md border border-border w-fit">
						<button
							onclick={() => { installMode = 'simple'; showCompose = false; showInstall = true; }}
							class="px-4 py-1.5 text-xs font-medium transition-colors rounded-l-md {installMode === 'simple' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
						>{i18n.t('apps.modeContainer')}</button>
						<button
							onclick={() => { installMode = 'compose'; showInstall = false; showCompose = true; }}
							class="px-4 py-1.5 text-xs font-medium transition-colors rounded-r-md {installMode === 'compose' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
						>{i18n.t('apps.modeCompose')}</button>
					</div>
				{/if}

				{#if installMode === 'simple' && (showInstall || editingApp)}

				<!-- Paste docker run -->
				{#if !editingApp}
					{#if showPasteDocker}
						<div class="mb-4 rounded-lg border border-border bg-secondary/20 p-3 space-y-2">
							<div class="text-xs font-medium">{i18n.t('apps.pasteDockerTitle')}</div>
							<p class="text-xs text-muted-foreground">{i18n.t('apps.pasteDockerHelp')}</p>
							<textarea
								bind:value={pasteDockerCmd}
								placeholder={"docker run -d --name signal-api -p 8080:8080 \\\n  -v /data:/home/.local/share/signal-cli \\\n  -e 'MODE=native' bbernhard/signal-cli-rest-api"}
								rows="4"
								class="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"
							></textarea>
							<div class="flex gap-2">
								<Button size="xs" onclick={() => parseDockerRun(pasteDockerCmd)} disabled={!pasteDockerCmd.trim()}>{i18n.t('common.apply')}</Button>
								<Button size="xs" variant="secondary" onclick={() => { showPasteDocker = false; pasteDockerCmd = ''; }}>{i18n.t('common.cancel')}</Button>
							</div>
						</div>
					{:else}
						<!-- Discoverable button instead of a quiet link: pre-#232 it
						     was a small underlined text line that operators routinely
						     missed (rendered like a paragraph, not a button) and
						     filled the form by hand. Outline + clipboard glyph make
						     it scan as an action affordance at a glance. -->
						<Button
							variant="outline"
							size="sm"
							class="mb-4 gap-2"
							onclick={() => showPasteDocker = true}
						>
							<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/>
								<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>
							</svg>
							{i18n.t('apps.pasteDockerTitle')}
						</Button>
					{/if}
				{/if}

				<!-- "Missing required" decoration is gated on installTried so the
				     form opens clean and only goes amber after the operator
				     hits Install with an empty field. The invalid-format
				     check stays always-on (user just typed something wrong,
				     they want to know immediately). -->
				{@const appNameMissing = !editingApp && !newName && installTried}
				{@const appNameInvalid = !!newName && !(editingApp ? isValidExistingAppName(newName) : isValidAppName(newName))}
				{@const imageMissing = !editingApp && !newImage && installTried}
				<div class="mb-4">
					<Label for="app-name">{i18n.t('apps.appName')} {#if appNameMissing}<span class="text-xs font-normal text-amber-500">{i18n.t('apps.required')}</span>{/if}</Label>
					<Input id="app-name" value={newName} oninput={(e) => { newName = (e.currentTarget as HTMLInputElement).value.toLowerCase(); }} placeholder="whoami" class="mt-1 {requiredFieldCls(appNameMissing || appNameInvalid)}" disabled={!!editingApp} />
					{#if appNameInvalid}
						<span class="mt-1 block text-xs text-red-500">{i18n.t('apps.nameInvalid')}</span>
					{:else}
						<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('apps.nameHint')}</span>
					{/if}
				</div>
				<div class="mb-4">
					<Label for="app-image">{i18n.t('apps.containerImage')} {#if imageMissing}<span class="text-xs font-normal text-amber-500">{i18n.t('apps.required')}</span>{/if}</Label>
					<Input id="app-image" bind:value={newImage} placeholder="traefik/whoami:latest" class="mt-1 {requiredFieldCls(imageMissing)}" onblur={inspectImage} />
					{#if inspecting}
						<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('apps.detectingPorts')}</span>
					{:else if inspectMsg}
						<span class="mt-1 block text-xs text-amber-500">{inspectMsg}</span>
					{/if}
				</div>
				{#if canManageRegistryCredentials && registryCredentials.length > 0}
					<div class="mb-4">
						<Label for="app-registry-credential">{i18n.t('apps.registryLogin')} <span class="font-normal text-muted-foreground">{i18n.t('apps.optional')}</span></Label>
						<select id="app-registry-credential" bind:value={newRegistryCredentialId} onchange={inspectImage} class="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
						<option value="">{i18n.t('apps.registryAutomatic')}</option>
							{#each registryCredentials.filter((credential) => credentialMatchesImage(credential, newImage)) as credential}
								<option value={credential.id}>{credential.label} — {credential.registry} ({credential.username})</option>
							{/each}
						</select>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.registryHelp')}</p>
					{#if registryCredentialRequired}<p class="mt-1 text-xs text-amber-500">{i18n.t('apps.registryRequired')}</p>{/if}
					</div>
				{/if}

				<!-- Network attachment (#435 / #438) -->
				<div class="mb-4">
					<div class="flex items-center justify-between mb-1">
						<Label for="app-network">{i18n.t('apps.network')}</Label>
						<Button size="xs" variant="outline" onclick={() => openNetCreate()}>{i18n.t('apps.newNetwork')}</Button>
					</div>
					<select id="app-network" bind:value={newNetwork} class="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
						<option value="">{i18n.t('apps.defaultBridge')}</option>
						{#each appNetworks as n}
							<option value={n.name}>{n.parent ? i18n.t('apps.networkOptionOn', { name: n.name, driver: n.driver, parent: n.parent }) : i18n.t('apps.networkOption', { name: n.name, driver: n.driver })}</option>
						{/each}
						<option value="host">{i18n.t('apps.hostNetworkOption')}</option>
					</select>
					{#if installLanIp}
						<p class="mt-1 text-xs text-amber-500">{i18n.t('apps.lanIpNote')}</p>
						<div class="mt-2">
							<Label for="app-static-ip">{i18n.t('apps.staticIp')}</Label>
							<Input id="app-static-ip" bind:value={newStaticIp} placeholder={i18n.t('apps.staticIpPlaceholder')} class="mt-1" />
						</div>
					{/if}
					{#if installHostNet}
						<p class="mt-1 text-xs text-amber-500">{i18n.t('apps.hostNetNote')}</p>
					{/if}
				</div>

				{#if !installLanIp && !installHostNet}
				<!-- Ports -->
				<div class="mb-4">
					<div class="flex items-center justify-between mb-1">
						<Label>{i18n.t('apps.ports')}</Label>
						<Button size="xs" variant="outline" onclick={addPort}>{i18n.t('apps.addPort')}</Button>
					</div>
					{#if newPorts.length > 0}
						<!-- Column order matches `docker run -p HOST:CONTAINER` — exposed
						     (host) first, internal (container) second. The listing and the
						     dropdown elsewhere on this page also read host:container, so
						     all three surfaces line up. See issue #271. -->
						<div class="grid grid-cols-[1fr_90px_176px_64px_auto] gap-2 mb-1">
							<span class="text-[0.65rem] text-muted-foreground">{i18n.t('apps.colName')}</span>
							<span class="text-[0.65rem] text-muted-foreground">{i18n.t('apps.colExposed')}</span>
							<span class="text-[0.65rem] text-muted-foreground">{i18n.t('apps.colInternal')}</span>
							<span class="text-[0.65rem] text-muted-foreground"></span>
							<span></span>
						</div>
					{/if}
					{#each newPorts as port, i}
						{@const hasConflict = portConflicts.some(c => c.port === (parseInt(port.host_port) || port.container_port))}
						<div class="grid grid-cols-[1fr_90px_176px_64px_auto] gap-2 mt-1 items-center">
							<Input bind:value={port.name} placeholder={i18n.t('apps.portNamePlaceholder')} class="h-8 text-xs" />
							<Input bind:value={port.host_port} placeholder={String(port.container_port)} class="h-8 text-xs {hasConflict ? 'border-amber-500 ring-1 ring-amber-500/50' : ''}" oninput={() => checkPortConflicts(editingApp ?? undefined)} />
							<div class="flex items-center gap-1">
								<Input type="number" bind:value={port.container_port} placeholder={i18n.t('apps.portPlaceholder')} class="h-8 min-w-0 w-full text-xs" oninput={() => checkPortConflicts(editingApp ?? undefined)} />
								<span class="text-muted-foreground text-xs">–</span>
								<Input type="number" bind:value={port.container_port_end} placeholder={i18n.t('apps.portEndPlaceholder')} class="h-8 min-w-0 w-full text-xs" />
							</div>
							<select bind:value={port.protocol} class="h-8 rounded-md border border-input bg-transparent px-1 text-xs">
								<option>TCP</option>
								<option>UDP</option>
							</select>
							<Button size="xs" variant="ghost" onclick={() => removePort(i)}>x</Button>
						</div>
					{/each}
					{#if portConflicts.length > 0}
						<div class="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
							{#each portConflicts as c}
								{@const isAuto = newPorts.some(p => !p.host_port && p.container_port === c.port)}
								<div>{i18n.t('apps.portInUse', { port: c.port })} <span class="font-semibold">{c.used_by}</span>{#if isAuto} {i18n.t('apps.portInUseHint')}{/if}</div>
							{/each}
						</div>
					{/if}
					<p class="mt-1 text-[0.6rem] text-muted-foreground">{i18n.t('apps.portHelp')}</p>
				</div>
				{/if}

				<!-- Environment Variables -->
				<div class="mb-4">
					<div class="flex items-center justify-between mb-1">
						<Label>{i18n.t('apps.envVars')}</Label>
						<Button size="xs" variant="outline" onclick={addEnv}>{i18n.t('apps.add')}</Button>
					</div>
					{#if subpathRecipe}
						<!-- Engine recognised this image as one with a known sub-path recipe
						     (Grafana, Vaultwarden, ...). Show the recipe behind an opt-in
						     button so the user confirms before any env vars are added —
						     the values are templated against window.location at click time
						     so they match the origin the browser actually uses. -->
						<div class="mt-1 flex items-center gap-2 rounded-md border border-blue-500/30 bg-blue-500/10 px-2 py-1.5 text-xs">
							<span class="text-blue-400">{i18n.t('apps.subpathSupported', { path: newName || '<name>' })}</span>
							<Button size="xs" variant="outline" onclick={applySubpathRecipe}>{i18n.t('apps.applyRecipe', { name: subpathRecipe.display_name })}</Button>
						</div>
					{/if}
					{#each newEnvs as env, i}
						{@const greyed = env.is_image_default && !env.overriding}
						<div class="grid grid-cols-[1fr_1fr_auto] gap-2 mt-1 items-center" title={greyed ? i18n.t('apps.imageDefaultTooltip') : ''}>
							<Input bind:value={env.name} placeholder={i18n.t('apps.colName')} class="h-8 text-xs {greyed ? 'opacity-60' : ''}" disabled={greyed} />
							<Input bind:value={env.value} placeholder={i18n.t('apps.valuePlaceholder')} class="h-8 text-xs {greyed ? 'opacity-60' : ''}" disabled={greyed} />
							{#if env.is_image_default && !env.overriding}
								<!-- Image-default rows show Override (not "x") — removing an image-default
								     would be a no-op since Docker still injects it from the image. Override
								     flips the row to user-owned so updateApp pins this exact value. -->
								<Button size="xs" variant="outline" onclick={() => { env.overriding = true; }}>{i18n.t('apps.override')}</Button>
							{:else if env.is_image_default && env.overriding}
								<!-- Reverting drops the explicit override; Docker falls back to
								     whatever the image declares (including any future upstream
								     change). The typed value stays in the input but is ignored
								     on save — the greyed appearance signals "won't be saved". -->
								<Button size="xs" variant="ghost" onclick={() => { env.overriding = false; }} title={i18n.t('apps.revertTooltip')}>↺</Button>
							{:else}
								<Button size="xs" variant="ghost" onclick={() => removeEnv(i)}>x</Button>
							{/if}
						</div>
					{/each}
				</div>

				<!-- Volumes -->
				<div class="mb-4">
					<div class="flex items-center justify-between mb-1">
						<Label>{i18n.t('apps.volumes')}</Label>
						<Button size="xs" variant="outline" onclick={addVolume}>{i18n.t('apps.addVolume')}</Button>
					</div>
					{#each newVolumes as vol, i}
						<div class="grid grid-cols-[1fr_1fr_auto_auto] gap-2 mt-1 items-center">
							<Input bind:value={vol.mount_path} placeholder="/config" class="h-8 text-xs" />
							<Input bind:value={vol.host_path} placeholder={i18n.t('apps.hostPathPlaceholder')} class="h-8 text-xs font-mono" />
							<Button size="xs" variant="outline" onclick={() => { volumePickerIndex = i; }} title={i18n.t('apps.browseTitle')}>
								<FolderOpen size={12} />
							</Button>
							<Button size="xs" variant="ghost" onclick={() => removeVolume(i)}>x</Button>
						</div>
					{/each}
					{#if newVolumes.length > 0}
						<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('apps.volumeHint')}</span>
					{/if}
				</div>

				<!-- Resource Limits -->
				<div class="mb-4">
					<Label>{i18n.t('apps.resourceLimits')}</Label>
					<div class="grid grid-cols-2 gap-3 mt-1">
						<div>
							<Label class="text-xs">CPU</Label>
							<Input bind:value={newCpuLimit} placeholder={i18n.t('apps.cpuLimitPlaceholder')} class="mt-1 h-8 text-xs" />
						</div>
						<div>
							<Label class="text-xs">{i18n.t('apps.memory')}</Label>
							<Input bind:value={newMemoryLimit} placeholder={i18n.t('apps.memoryLimitPlaceholder')} class="mt-1 h-8 text-xs" />
						</div>
					</div>
				</div>

				{#if !installLanIp && !installHostNet}
				<!-- Subdomain (optional) — opt into subdomain-mode ingress from
				     day one. Empty = path-prefix mode + post-install probe (the
				     historical default). Non-empty = host-match Caddy route +
				     probe skipped. Live conflict check below. -->
				<div class="mb-4">
					<Label>{i18n.t('apps.subdomainLabel')} <span class="text-muted-foreground font-normal">{i18n.t('apps.optional')}</span></Label>
					<Input
						bind:value={newSubdomain}
						oninput={scheduleNewSubdomainConflictCheck}
						placeholder="jellyfin.example.com"
						class="mt-1 h-8 text-xs {newSubdomainConflict ? 'border-amber-500 ring-1 ring-amber-500/50' : ''}"
					/>
					{#if newSubdomainConflict}
						<p class="mt-1 text-xs text-amber-500">⚠ {newSubdomainConflict}</p>
					{:else}
						<p class="mt-1 text-[0.65rem] text-muted-foreground">
							{i18n.t('apps.subdomainHint')}
						</p>
					{/if}
				</div>
				{/if}

				<!-- Allow unsafe — opt out of strict bind-mount sandbox -->
				<div class="mb-4 rounded-md border border-border p-3">
					<label class="flex items-start gap-2 cursor-pointer">
						<input type="checkbox" bind:checked={newAllowUnsafe} class="mt-0.5" />
						<span class="flex-1">
							<span class="block text-sm font-medium">{i18n.t('apps.allowUnsafe')}</span>
							<span class="block text-xs text-muted-foreground">
								{i18n.t('apps.allowUnsafeBody')}
							</span>
						</span>
					</label>
					{#if newAllowUnsafe}
						<p class="mt-2 text-xs text-amber-500">
							{i18n.t('apps.allowUnsafeWarn')}
						</p>
					{/if}
				</div>

				<div class="flex gap-2">
					{#if editingApp}
						<Button onclick={updateApp} disabled={!newImage || registryCredentialRequired}>{i18n.t('common.save')}</Button>
					{:else}
						<!-- Install stays enabled even when required fields are empty
						     so clicking it triggers the amber decoration. Real
						     blockers (invalid name format, subdomain conflict) keep
						     it disabled — those are user-correctable but should never
						     reach the server. -->
						<Button onclick={install} disabled={(!!newName && !isValidAppName(newName)) || !!newSubdomainConflict || registryCredentialRequired}>{i18n.t('apps.install')}</Button>
					{/if}
					<Button variant="secondary" onclick={cancelEdit}>{i18n.t('common.cancel')}</Button>
				</div>
				{:else if installMode === 'compose' && (showCompose || editingCompose)}
				<!-- composeTried gates the amber treatment so the form opens
				     clean. composeNameInvalid stays always-on because that's
				     "you typed something invalid", not "you forgot a field". -->
				{@const composeNameMissing = !editingCompose && !composeName && composeTried}
				{@const composeNameInvalid = !!composeName && !(editingCompose ? isValidExistingAppName(composeName) : isValidAppName(composeName))}
				{@const composeContentMissing = !composeContent.trim() && composeTried}
				<!-- Compose form: two columns at lg+ — form on the left, warnings + ingress picker on the right. -->
				<div class="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
					<div>
						<div class="mb-4">
							<Label for="compose-name">{i18n.t('apps.appName')} {#if composeNameMissing}<span class="text-xs font-normal text-amber-500">{i18n.t('apps.required')}</span>{/if}</Label>
							<Input id="compose-name" value={composeName} oninput={(e) => { composeName = (e.currentTarget as HTMLInputElement).value.toLowerCase(); }} placeholder="my-stack" class="mt-1 {requiredFieldCls(composeNameMissing || composeNameInvalid)}" disabled={!!editingCompose} />
							{#if composeNameInvalid}
								<span class="mt-1 block text-xs text-red-500">{i18n.t('apps.nameInvalid')}</span>
							{/if}
						</div>
						<div class="mb-4">
							<Label for="compose-file">docker-compose.yml {#if composeContentMissing}<span class="text-xs font-normal text-amber-500">{i18n.t('apps.required')}</span>{/if}</Label>
							<CodeEditor
								bind:value={composeContent}
								lang="yaml"
								errorLines={composeErrorLines}
								oninput={checkComposeConflicts}
								class="mt-1 h-96 {composeContentMissing ? 'ring-1 ring-amber-500/50 rounded-md' : ''}"
							/>
							{#if composeLint && !composeLint.valid}
								<div class="mt-2 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400">
									<p class="mb-1 font-medium">{i18n.t('apps.composeInvalid')}</p>
									{#each composeLint.diagnostics as d}
										<div class="font-mono">
											{#if d.line != null}<span class="font-semibold">{i18n.t('apps.lineNumber', { line: d.line })}</span>{/if}
											{d.message}
										</div>
									{/each}
								</div>
							{:else if composeLint?.valid && composeLint.schema_checked && composeContent.trim()}
								<p class="mt-1 text-xs text-green-600">{i18n.t('apps.composeValid')}</p>
							{/if}
						</div>
						<!-- Optional .env — Compose reads it for ${VAR} substitution -->
						<div class="mb-4">
							<Label for="compose-env">.env file <span class="text-xs font-normal text-muted-foreground">{i18n.t('apps.optional')}</span></Label>
							<textarea
								id="compose-env"
								bind:value={composeEnv}
								spellcheck="false"
								autocomplete="off"
								placeholder="DB_PASSWORD=changeme&#10;UPLOAD_LOCATION=/fs/tank/immich"
								class="mt-1 h-40 w-full resize-y rounded-md border border-input bg-background px-3 py-2 font-mono text-sm"
							></textarea>
							<p class="mt-1 text-xs text-muted-foreground">
								{i18n.t('apps.envFileHelp')}
							</p>
						</div>
						<!-- Allow unsafe — opt out of strict compose sandbox -->
						{#if canManageRegistryCredentials && registryCredentials.length > 0}
							<div class="mb-4 rounded-md border border-border p-3">
								<p class="mb-2 text-sm font-medium">{i18n.t('apps.registryLogins')}</p>
								<div class="space-y-2">
									{#each registryCredentials as credential}
										<label class="flex min-w-0 items-center gap-2 text-xs">
											<input type="checkbox" checked={composeRegistryCredentialIds.includes(credential.id)} onchange={(event) => toggleComposeRegistryCredential(credential.id, (event.currentTarget as HTMLInputElement).checked)} />
											<span class="min-w-0 break-all"><strong>{credential.label}</strong> · <code>{credential.registry}</code> · {credential.username}</span>
										</label>
									{/each}
								</div>
								<p class="mt-2 text-xs text-muted-foreground">{i18n.t('apps.registryPickOne')}</p>
							</div>
						{/if}
						<div class="mb-4 rounded-md border border-border p-3">
							<label class="flex items-start gap-2 cursor-pointer">
								<input type="checkbox" bind:checked={composeAllowUnsafe} class="mt-0.5" />
								<span class="flex-1">
									<span class="block text-sm font-medium">{i18n.t('apps.allowUnsafe')}</span>
									<span class="block text-xs text-muted-foreground">
										{i18n.t('apps.composeAllowUnsafeBody')}
									</span>
								</span>
							</label>
							{#if composeAllowUnsafe}
								<p class="mt-2 text-xs text-amber-500">
									{i18n.t('apps.allowUnsafeWarnStack')}
								</p>
							{/if}
						</div>
						<div class="flex gap-2">
							<Button onclick={installCompose} disabled={!editingCompose && !!composeName && !isValidAppName(composeName)}>
								{editingCompose ? i18n.t('apps.update') : i18n.t('apps.deploy')}
							</Button>
							<Button variant="secondary" onclick={cancelCompose}>{i18n.t('common.cancel')}</Button>
						</div>
					</div>
					<!-- Right column: ingress picker + warnings. Hidden when empty so the editor breathes. -->
					<div class="space-y-3">
						{#if composeTcpPorts.length > 0}
							<div class="rounded-md border border-border bg-secondary/20 px-3 py-2 text-xs">
								<p class="mb-1 font-medium"><label for="ingress-port">{i18n.t('apps.ingressTarget')}</label></p>
								<select id="ingress-port" bind:value={newIngressPort} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs">
									{#each composeTcpPorts as p}
										<option value={p.host_port}>{i18n.t('apps.ingressOption', { host: p.host_port, container: p.container_port })}</option>
									{/each}
								</select>
								<p class="mt-1.5 text-muted-foreground">
									{i18n.t('apps.ingressTargetHelp')}
								</p>
							</div>
						{/if}
						{#if portConflicts.length > 0}
							<div class="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
								<p class="mb-1 font-medium">{i18n.t('apps.portConflicts')}</p>
								{#each portConflicts as c}
									{@const alt = c.port < 1000 ? c.port + 8000 : c.port + 1}
									{@const lineNo = composePortLineMap.get(c.port)}
								<div>{i18n.t('apps.composePortConflict', { line: lineNo ?? '?', port: c.port, usedBy: c.used_by, alt })}</div>
								{/each}
							</div>
						{/if}
						{#if deviceMissing.length > 0}
							<div class="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400">
								<p class="mb-1 font-medium">{i18n.t('apps.missingDevices')}</p>
								{#each deviceMissing as d}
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
							{@const fsMissing = volumeMismatches.filter(m => m.filesystem_missing)}
							{@const ownerMismatches = volumeMismatches.filter(m => !m.filesystem_missing)}
							{#if fsMissing.length > 0}
								<div class="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400">
									<p class="mb-2 font-medium">
										{i18n.t('apps.bindFsMissing')}
									</p>
									{#each fsMissing as m}
										{@const fsName = m.host_path.replace(/^\/fs\//, '').split('/')[0]}
										<div class="mb-1 last:mb-0">
											{i18n.t('apps.bindFsMissingLine', { line: m.line ?? '?', path: m.host_path, fs: fsName })}
										</div>
									{/each}
								</div>
							{/if}
							{#if ownerMismatches.length > 0}
								<div class="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
									<p class="mb-2 font-medium">
										{i18n.t('apps.bindPermMismatch')}
									</p>
									{#each aggregateOwnerMismatches(ownerMismatches) as group}
										{@const m = group.parent}
										{@const expectedLabel = `${m.expected_uid}:${m.expected_gid ?? m.expected_uid}`}
										{@const nested = group.descendants.length}
										<div class="mb-2 last:mb-0">
											<div>
												{i18n.t(m.exists ? 'apps.ownerMismatchLine' : 'apps.ownerMissingLine',
													m.exists
														? { line: m.line ?? '?', path: m.host_path, current: `${m.current_uid}:${m.current_gid}`, service: m.service, expected: expectedLabel }
														: { line: m.line ?? '?', path: m.host_path, service: m.service, expected: expectedLabel })}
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
														{fixingVolume === m.host_path ? i18n.t('apps.chowning') : i18n.t('apps.chownTo', { owner: expectedLabel })}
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
					</div>
				</div>
				{/if}
			</CardContent>
		</Card>
	{/if}

	{#if apps.length === 0 && !showInstall && !showCompose}
		<p class="text-muted-foreground">{i18n.t('apps.noAppsInstalled')}</p>
	{:else if apps.length > 0 && !(status?.enabled && status?.running)}
		<div class="mb-3 flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm text-amber-400">
			<span class="flex-1">{i18n.t('apps.dockerNotRunning')}</span>
			<a href="/services" class="text-xs text-amber-400 no-underline hover:text-amber-300 shrink-0">{i18n.t('apps.enableInServices')}</a>
		</div>
	{/if}

	<!-- Networks — defined as a snippet here, rendered below the apps table
	     (see {@render networksSection()}) so the apps stay the primary section. -->
	{#snippet networksSection()}
	{#if status?.running}
		<div class="mt-6 flex items-center justify-between">
			<h3 class="text-lg font-semibold">{i18n.t('apps.networks')}</h3>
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
					{#each appNetworks as n}
						<tr class="border-t border-border/40">
							<td class="p-2 font-mono">{n.name}{#if !n.exists} <span class="text-amber-500" title={i18n.t('apps.missingFromDockerTitle')}>{i18n.t('apps.missingFromDocker')}</span>{/if}</td>
							<td class="p-2">{n.driver}</td>
							<td class="p-2 font-mono">{n.parent ?? '—'}{#if n.vlan}.{n.vlan}{/if}</td>
							<td class="p-2 font-mono">{n.subnet ?? '—'}</td>
							<td class="p-2">{n.attached_apps.length > 0 ? n.attached_apps.join(', ') : '—'}</td>
							<td class="p-2 text-right">
								<div class="flex items-center justify-end gap-2">
									{#if !n.managed}
										<span class="text-xs text-muted-foreground" title={i18n.t('apps.externalTitle')}>{i18n.t('apps.external')}</span>
									{/if}
									{#if n.name !== 'bridge'}
										<Button size="xs" variant="ghost" disabled={n.attached_apps.length > 0} title={n.attached_apps.length > 0 ? i18n.t('apps.detachAllFirst') : i18n.t('apps.removeNetwork')} onclick={() => removeNetwork(n)}>{i18n.t('common.remove')}</Button>
									{/if}
								</div>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	{/if}
	{/snippet}

	<!-- Named registry credentials are Admin-only; non-admins never see this section. -->
	{#if canManageRegistryCredentials}
		<div class="mt-6 mb-2 flex items-center justify-between">
			<div>
				<h3 class="text-lg font-semibold">{i18n.t('apps.registryLoginsTitle')}</h3>
				<p class="text-xs text-muted-foreground">{i18n.t('apps.registryLoginsHelp')}</p>
			</div>
			<Button size="sm" variant="outline" onclick={() => openRegistryCredentialForm()}>{i18n.t('apps.addLogin')}</Button>
		</div>
		{#if registryCredentials.length === 0}
			<p class="mb-4 text-sm text-muted-foreground">{i18n.t('apps.noRegistries')}</p>
		{:else}
			<div class="mb-6 max-w-3xl overflow-x-auto">
			<table class="w-full min-w-[560px] text-sm">
				<thead><tr class="text-left text-xs uppercase text-muted-foreground"><th class="p-2">{i18n.t('apps.colLabel')}</th><th class="p-2">{i18n.t('apps.colRegistry')}</th><th class="p-2">{i18n.t('apps.colUsername')}</th><th class="p-2"></th></tr></thead>
				<tbody>
					{#each registryCredentials as credential}
						<tr class="border-t border-border/40">
							<td class="p-2 font-medium">{credential.label}</td>
							<td class="p-2 font-mono">{credential.registry}</td>
							<td class="p-2">{credential.username}</td>
							<td class="p-2 text-right"><Button size="xs" variant="ghost" onclick={() => openRegistryCredentialForm(credential)}>{i18n.t('apps.edit')}</Button><Button size="xs" variant="ghost" onclick={() => removeRegistryCredential(credential)}>{i18n.t('common.remove')}</Button></td>
						</tr>
					{/each}
				</tbody>
			</table>
			</div>
		{/if}
	{/if}

	{#if composeStacks.length > 0}
		<h3 class="text-lg font-semibold mt-6 mb-1">{i18n.t('apps.composeStartupOrder')}</h3>
		<p class="mb-3 max-w-3xl text-xs text-muted-foreground">
			{i18n.t('apps.composeStartupHelp')}
		</p>
		<table class="w-full max-w-3xl text-sm">
			<thead>
				<tr>
					<th class="border-b-2 border-border p-2 text-left text-xs uppercase text-muted-foreground">{i18n.t('apps.colManaged')}</th>
					<th class="border-b-2 border-border p-2 text-left text-xs uppercase text-muted-foreground">{i18n.t('apps.colStack')}</th>
					<th class="border-b-2 border-border p-2 text-right text-xs uppercase text-muted-foreground">{i18n.t('apps.colOrder')}</th>
					<th class="border-b-2 border-border p-2 text-right text-xs uppercase text-muted-foreground">{i18n.t('apps.colDelay')}</th>
				</tr>
			</thead>
			<tbody>
				{#each composeStacks.map((a) => startupOf(a.name)).sort((x, y) => x.managed === y.managed ? (x.order - y.order || x.name.localeCompare(y.name)) : (x.managed ? -1 : 1)) as e (e.name)}
					<tr class="border-b border-border {e.managed ? '' : 'opacity-60'}">
						<td class="p-2">
							<input
								type="checkbox"
								class="h-4 w-4"
								checked={e.managed}
								disabled={startupBusy === e.name}
								onchange={(ev) => setComposeStartup(e.name, (ev.target as HTMLInputElement).checked, e.order, e.delay_secs)} />
						</td>
						<td class="p-2 font-medium">{e.name}</td>
						<td class="p-2 text-right">
							<input
								type="number" min="0"
								class="h-8 w-20 rounded-md border border-input bg-transparent px-2 text-right text-sm disabled:opacity-50"
								value={e.order}
								disabled={!e.managed || startupBusy === e.name}
								onchange={(ev) => setComposeStartup(e.name, true, Number((ev.target as HTMLInputElement).value), e.delay_secs)} />
						</td>
						<td class="p-2 text-right">
							<input
								type="number" min="0" max="300"
								class="h-8 w-20 rounded-md border border-input bg-transparent px-2 text-right text-sm disabled:opacity-50"
								value={e.delay_secs}
								disabled={!e.managed || startupBusy === e.name}
								onchange={(ev) => setComposeStartup(e.name, true, e.order, Number((ev.target as HTMLInputElement).value))} />
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}

	<!-- Installed apps table -->
	{#if apps.length > 0}
		<h3 id="installed-apps" class="text-lg font-semibold mt-6 mb-3 scroll-mt-4">{i18n.t('apps.installedApps')}</h3>
		<table class="w-full text-sm">
			<thead>
				<tr>
					<SortTh label={i18n.t('apps.colName')} active={true} dir={sortDir} onclick={toggleSort} />
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('apps.colImage')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground whitespace-nowrap">CPU</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground whitespace-nowrap">{i18n.t('apps.memory')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground whitespace-nowrap" title={i18n.t('apps.netIoTooltip')}>{i18n.t('apps.colNetIo')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground whitespace-nowrap" title={i18n.t('apps.diskIoTooltip')}>{i18n.t('apps.colDiskIo')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground" title={i18n.t('apps.portsTooltip')}>{i18n.t('apps.ports')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('apps.colStatus')}</th>
					<th class="w-px border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground whitespace-nowrap">{i18n.t('apps.colActions')}</th>
				</tr>
			</thead>
			<tbody>
				{#each sorted as app}
					{@const s = appStats[app.name]}
					<tr class="border-b border-border hover:bg-muted/30 transition-colors">
						<td class="p-3">
							<div class="flex items-center gap-2">
								<AppIcon {app} />
								<span class="font-semibold">{app.name}</span>
								<Badge variant="outline" class="text-[0.6rem]">{app.kind}</Badge>
								{#if app.unsafe_mode}
									<Badge
										class="bg-amber-500/15 text-amber-400 border-amber-500/40 text-[0.6rem]"
										variant="outline"
										title={i18n.t('apps.unsafeBadgeTitle')}
									>
										{i18n.t('apps.unsafeBadge')}
									</Badge>
								{/if}
								{#each appRegistryCredentials(app) as credential}
									{@const pinned = (app.registry_credential_ids ?? []).includes(credential.id)}
									<Badge variant="outline" class="max-w-48 truncate border-cyan-500/40 bg-cyan-500/10 text-[0.6rem] text-cyan-300" title={`${pinned ? i18n.t('apps.credentialPinned') : i18n.t('apps.credentialAutomatic')}: ${credential.label} · ${credential.registry}`}>
										{pinned ? '' : i18n.t('apps.autoPrefix')}{credential.label} · {credential.registry}
									</Badge>
								{/each}
								{#if lockedFsByApp.get(app.name)}
									{@const blockingFs = lockedFsByApp.get(app.name)!}
									<button
										type="button"
										onclick={() => unlockBlockingFs(blockingFs)}
										class="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[0.6rem] font-medium text-amber-400 hover:bg-amber-500/25"
										title={i18n.t('apps.lockedFsTitle')}
									>
										<Lock size={10} />
										{i18n.t('apps.onFs', { fs: blockingFs })}
									</button>
								{/if}
								{#if app.containers && app.containers.length > 1}
									<button class="text-xs text-muted-foreground hover:text-foreground" onclick={() => expanded[app.name] = !expanded[app.name]}>
										{i18n.t('apps.containersCount', { count: app.containers.length })} {expanded[app.name] ? '▾' : '▸'}
									</button>
								{/if}
							</div>
						</td>
						<td class="p-3 text-xs text-muted-foreground font-mono max-w-[200px] truncate">{app.kind === 'compose' && (app.containers?.length ?? 0) > 1 ? i18n.t('apps.imagesCount', { count: app.containers?.length ?? 0 }) : app.image}</td>
						<td class="p-3 text-xs font-mono whitespace-nowrap">
							{#if s}{formatFixed(s.cpu_percent, 1)}%{:else}<span class="text-muted-foreground">—</span>{/if}
						</td>
						<td class="p-3 text-xs font-mono whitespace-nowrap" title={s ? i18n.t('apps.cgroupLimit', { limit: formatBytes(s.memory_limit_bytes) }) : ''}>
							{#if s}{formatBytes(s.memory_bytes)}{:else}<span class="text-muted-foreground">—</span>{/if}
						</td>
						<td class="p-3 text-xs font-mono whitespace-nowrap" title={i18n.t('apps.netRxTxTitle')}>
							{#if s}<span class="text-muted-foreground">↓</span>&nbsp;{formatBytes(s.net_rx_bytes)}&nbsp;&nbsp;<span class="text-muted-foreground">↑</span>&nbsp;{formatBytes(s.net_tx_bytes)}{:else}<span class="text-muted-foreground">—</span>{/if}
						</td>
						<td class="p-3 text-xs font-mono whitespace-nowrap" title={i18n.t('apps.blockRwTitle')}>
							{#if s}<span class="text-muted-foreground">R</span>&nbsp;{formatBytes(s.block_read_bytes)}&nbsp;&nbsp;<span class="text-muted-foreground">W</span>&nbsp;{formatBytes(s.block_write_bytes)}{:else}<span class="text-muted-foreground">—</span>{/if}
						</td>
						<td class="p-3 text-xs font-mono">
							{#if app.ports && app.ports.length > 0}
								{@const currentIngress = getIngress(app.name)?.host_port}
								<div class="flex flex-wrap items-center gap-1">
									{#each app.ports as p}
										{@const isTcp = (p.protocol ?? 'tcp').toLowerCase() === 'tcp'}
										{@const isIngress = isTcp && currentIngress === p.host_port}
										{#if isTcp}
											<button
												type="button"
												disabled={isIngress || switchingIngressFor === app.name}
												onclick={() => setIngressPort(app.name, p.host_port)}
												class="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 transition-colors {isIngress ? 'border-blue-500/40 bg-blue-500/15 text-blue-400 cursor-default' : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground'}"
												title={isIngress ? i18n.t('apps.ingressCurrent') : i18n.t('apps.ingressClickToSet', { port: p.host_port })}
											>
												{#if isIngress}<span aria-hidden="true">★</span>{/if}
												{p.host_port}:{p.container_port}
											</button>
										{:else}
											<span
												class="inline-flex items-center gap-1 rounded-md border border-border/60 px-1.5 py-0.5 text-muted-foreground/70"
												title={i18n.t('apps.udpNoProxy')}
											>
												{p.host_port}:{p.container_port}/udp
											</span>
										{/if}
									{/each}
								</div>
							{/if}
						</td>
						<td class="p-3">
							<Badge variant={app.status === 'running' ? 'default' : 'secondary'}>
								{app.status}
							</Badge>
						</td>
						<td class="p-3">
							<div class="flex items-center gap-1.5">
								{#if primaryPort(app)}
									{@const pp = primaryPort(app)!}
									{@const ing = getIngress(app.name)}
									{#if ing}
										{@const openHref = ing.subdomain
											? `${window.location.protocol}//${ing.subdomain}/`
											: `/apps/${app.name}/`}
										{@const openTitle = ing.subdomain
											? i18n.t('apps.reverseProxyOpen', { subdomain: ing.subdomain, port: pp.host_port })
											: i18n.t('apps.reverseProxyTarget', { port: pp.host_port })}
										<a href={openHref} target="_blank" class="inline-flex items-center whitespace-nowrap rounded-md border border-blue-500/30 bg-blue-500/10 px-2 py-0.5 text-xs text-blue-400 hover:bg-blue-500/20" title={openTitle}>
											{i18n.t('apps.open')}
										</a>
									{:else if app.proxy_disabled_reason}
										<!-- Engine probe disabled the reverse-proxy ingress because the app emits
										     absolute root-path assets (haze-class apps). Tooltip carries the reason so
										     the user understands why only the direct-port link is offered. -->
										<span class="inline-flex items-center whitespace-nowrap rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs text-amber-500 cursor-help" title={app.proxy_disabled_reason}>
											{i18n.t('apps.directPortOnly')}
										</span>
									{/if}
									<a href="http://{window.location.hostname}:{pp.host_port}" target="_blank" class="inline-flex items-center whitespace-nowrap rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:bg-muted" title={i18n.t('apps.directPortTitle')}>
										:{pp.host_port}
									</a>
								{/if}
								{#if app.network}
									<!-- App on a managed Docker network — show the network (and
									     its own LAN IP for macvlan/ipvlan). No reverse-proxy
									     "Open" link: it's reached directly on its IP. -->
									<span class="inline-flex items-center whitespace-nowrap rounded-md border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 text-xs text-purple-300" title={i18n.t('apps.networkTooltip', { name: app.network })}>
										{app.network}{app.network_ip ? ` @ ${app.network_ip}` : ''}
									</span>
								{/if}
								{#if status?.running}
									<!-- Stop also for "restarting" — that is the crash-loop state, and Start would be a no-op. -->
									{#if app.status === 'running' || app.status === 'restarting'}
										<Button variant="outline" size="xs" onclick={() => stopApp(app.name)}>{i18n.t('apps.stop')}</Button>
									{:else}
										<Button variant="outline" size="xs" onclick={() => startApp(app.name)}>{i18n.t('apps.start')}</Button>
									{/if}
									<Button variant="outline" size="xs" onclick={() => showLogs(app.name, app.kind)}>{i18n.t('apps.logs')}</Button>
									<div class="relative">
										<Button variant="outline" size="xs" onclick={() => expanded[`menu-${app.name}`] = !expanded[`menu-${app.name}`]}>···</Button>
										{#if expanded[`menu-${app.name}`]}
											<div class="absolute right-0 top-full z-10 mt-1 min-w-[120px] rounded-md border border-border bg-popover py-1 shadow-md">
												{#if app.status === 'running'}
													<button class="w-full px-3 py-1.5 text-left text-xs hover:bg-muted" onclick={() => { expanded[`menu-${app.name}`] = false; restartApp(app.name); }}>{i18n.t('apps.restart')}</button>
													<button class="w-full px-3 py-1.5 text-left text-xs hover:bg-muted" onclick={() => { expanded[`menu-${app.name}`] = false; openShell(app.name); }}>{i18n.t('apps.shell')}</button>
												{/if}
												<button class="w-full px-3 py-1.5 text-left text-xs hover:bg-muted" onclick={() => { expanded[`menu-${app.name}`] = false; pullApp(app.name); }}>{i18n.t('apps.pullImage')}</button>
												{#if app.ports?.some(p => p.protocol?.toLowerCase() === 'tcp')}
													<!-- Always shown for apps with a TCP port. Lets the operator
													     opt into / out of subdomain mode regardless of whether the
													     current ingress is path-prefix, subdomain, or absent (the
													     post-install probe disabled it for a haze-class app). -->
													<button class="w-full px-3 py-1.5 text-left text-xs hover:bg-muted" onclick={() => { expanded[`menu-${app.name}`] = false; openSubdomainDialog(app.name); }}>{i18n.t('apps.subdomainMenuItem')}</button>
												{/if}
												{#if app.kind === 'simple'}
													<button class="w-full px-3 py-1.5 text-left text-xs hover:bg-muted" onclick={() => { expanded[`menu-${app.name}`] = false; inspectApp(app.name); }}>{i18n.t('apps.inspect')}</button>
												{/if}
												{#if app.kind === 'simple'}
													<button class="w-full px-3 py-1.5 text-left text-xs hover:bg-muted" onclick={() => { expanded[`menu-${app.name}`] = false; editApp(app.name); }}>{i18n.t('apps.edit')}</button>
												{:else}
													<button class="w-full px-3 py-1.5 text-left text-xs hover:bg-muted" onclick={() => { expanded[`menu-${app.name}`] = false; editCompose(app.name); }}>{i18n.t('apps.edit')}</button>
												{/if}
												<button class="w-full px-3 py-1.5 text-left text-xs text-destructive hover:bg-muted" onclick={() => { expanded[`menu-${app.name}`] = false; removeApp(app.name); }}>{i18n.t('common.remove')}</button>
											</div>
										{/if}
									</div>
								{:else}
									<span class="text-xs text-muted-foreground">{i18n.t('apps.dockerStopped')}</span>
								{/if}
							</div>
						</td>
					</tr>
					{#if expanded[app.name] && app.containers && app.containers.length > 1}
						{#each app.containers as ct}
							<tr class="bg-muted/20">
								<td class="pl-8 pr-3 py-1.5 text-xs text-muted-foreground">{ct.name}</td>
								<td class="p-1.5 text-xs text-muted-foreground font-mono">{ct.image}</td>
								<td class="p-1.5"></td>
								<td class="p-1.5">
									<Badge variant={ct.status === 'running' ? 'default' : 'secondary'} class="text-[0.6rem]">{ct.status}</Badge>
								</td>
								<td class="p-1.5">
									{#if ct.status === 'running' && ct.container_id}
										<div class="flex items-center gap-1.5">
											<button class="rounded border border-border px-1.5 py-0.5 text-[0.65rem] text-muted-foreground hover:bg-muted hover:text-foreground" onclick={() => goto(`/terminal?cmd=${encodeURIComponent(`docker exec -it ${ct.container_id} /bin/sh`)}`)}>{i18n.t('apps.shell')}</button>
											<button class="rounded border border-border px-1.5 py-0.5 text-[0.65rem] text-muted-foreground hover:bg-muted hover:text-foreground" onclick={() => showLogs(ct.container_id, 'container')}>{i18n.t('apps.logs')}</button>
											<button class="rounded border border-border px-1.5 py-0.5 text-[0.65rem] text-muted-foreground hover:bg-muted hover:text-foreground" onclick={() => inspectApp(ct.name)}>{i18n.t('apps.inspect')}</button>
										</div>
									{/if}
								</td>
							</tr>
						{/each}
					{/if}
				{/each}
			</tbody>
		</table>
	{/if}

	<!-- Networks render below the apps table — apps are the primary actors. -->
	{@render networksSection()}
{/if}

<Dialog.Root open={showRegistryCredentialForm} onOpenChange={(open) => { if (!open && !registrySaving) closeRegistryCredentialForm(); }}>
	<Dialog.Content class="max-h-[90dvh] max-w-md overflow-y-auto" showCloseButton={!registrySaving}>
		<form onsubmit={(event) => { event.preventDefault(); void saveRegistryCredential(); }}>
			<Dialog.Header>
				<Dialog.Title>{editingRegistryCredentialId ? i18n.t('apps.editRegistryLogin') : i18n.t('apps.addRegistryLogin')}</Dialog.Title>
				<Dialog.Description>{i18n.t('apps.registrySecretHelp')}</Dialog.Description>
			</Dialog.Header>
			<div class="space-y-3">
				<div><Label for="registry-label">{i18n.t('apps.colLabel')}</Label><Input id="registry-label" bind:value={registryLabel} placeholder={i18n.t('apps.labelPlaceholder')} class="mt-1" /></div>
				<div>
					<Label for="registry-host">{i18n.t('apps.registryHost')}</Label>
					<Input id="registry-host" bind:value={registryHost} placeholder={i18n.t('apps.registryHostPlaceholder')} disabled={!!editingRegistryCredentialId} class="mt-1 font-mono" />
					{#if editingRegistryCredentialId}<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.registryImmutable')}</p>{/if}
				</div>
				<div><Label for="registry-username">{i18n.t('apps.colUsername')}</Label><Input id="registry-username" bind:value={registryUsername} autocomplete="username" class="mt-1" /></div>
				<div>
					<Label for="registry-secret">{i18n.t('apps.passwordOrToken')} {#if editingRegistryCredentialId}<span class="font-normal text-muted-foreground">{i18n.t('apps.leaveBlankRetain')}</span>{/if}</Label>
					<Input id="registry-secret" type="password" bind:value={registrySecret} autocomplete="new-password" class="mt-1" />
				</div>
			</div>
			{#if registryError}<p class="mt-3 text-xs text-destructive" aria-live="polite">{registryError}</p>{/if}
			<Dialog.Footer class="mt-5">
				<Button type="button" variant="secondary" onclick={closeRegistryCredentialForm} disabled={registrySaving}>{i18n.t('common.cancel')}</Button>
				<Button type="submit" disabled={registrySaving || !registryLabel.trim() || !registryUsername.trim() || (!editingRegistryCredentialId && (!registryHost.trim() || !registrySecret))}>{registrySaving ? i18n.t('apps.saving') : i18n.t('common.save')}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<!-- Subdomain ingress dialog (per-app "···" → "Subdomain…") -->
{#if subdomainDialog}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
		<div class="w-[90vw] max-w-md rounded-lg border border-border bg-[#0f1117] p-5 shadow-2xl">
			<h3 class="mb-1 text-base font-semibold">{i18n.t('apps.subdomainDialogTitle', { name: subdomainDialog.appName })}</h3>
			<p class="mb-3 text-xs text-muted-foreground">
				{i18n.t('apps.subdomainDialogHelp', { name: subdomainDialog.appName })}
			</p>
			<Label class="text-xs">{i18n.t('apps.subdomainLabel')}</Label>
			<Input
				bind:value={subdomainDialog.value}
				oninput={scheduleSubdomainConflictCheck}
				placeholder="jellyfin.example.com"
				class="mt-1 {subdomainConflict ? 'border-amber-500 ring-1 ring-amber-500/50' : ''}"
			/>
			{#if subdomainConflict}
				<!-- Engine-side check: another engine app already claims this
				     hostname, or it matches ATNAS's own WebUI hostname (would
				     shadow the management interface). Save stays gated server-
				     side too — this is just fast feedback so the operator
				     doesn't get a surprise toast after clicking. -->
				<p class="mt-1 text-xs text-amber-500">⚠ {subdomainConflict}</p>
			{/if}
			{#if dialogTcpPorts.length > 1}
				<!-- Multi-port app (e.g. a game server with match ports + an
				     HTTP port): let the operator pick which published port the
				     proxy forwards to, and persist it so a redeploy/restart
				     doesn't re-derive the lowest port. -->
				<Label class="mt-3 block text-xs">{i18n.t('apps.upstreamPort')}</Label>
				<select bind:value={subdomainDialog.host_port} class="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
					{#each dialogTcpPorts as p}
						<option value={p.host_port}>{p.host_port}{p.host_port !== p.container_port ? i18n.t('apps.upstreamToContainer', { port: p.container_port }) : ''}</option>
					{/each}
				</select>
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.upstreamPortHelp')}</p>
			{/if}
			<div class="mt-4 flex justify-end gap-2">
				<Button variant="outline" size="sm" onclick={() => { subdomainDialog = null; }}>{i18n.t('common.cancel')}</Button>
				<Button size="sm" onclick={saveSubdomain} disabled={switchingIngressFor === subdomainDialog.appName || !!subdomainConflict}>{i18n.t('common.save')}</Button>
			</div>
		</div>
	</div>
{/if}

<!-- Create from an official template (the app-store step) -->
<Dialog.Root open={templateDraft !== null} onOpenChange={(open) => { if (!open && !templateInstalling) closeTemplateCreate(); }}>
	<Dialog.Content class="max-h-[90dvh] max-w-2xl overflow-y-auto" showCloseButton={!templateInstalling}>
		<Dialog.Header>
			<Dialog.Title>{i18n.t('apps.templates.dialogTitle')}</Dialog.Title>
			<Dialog.Description>
				{#if templateDraft}
					{i18n.t('apps.templates.dialogSubtitle', {
						name: localized(templateDraft.name, i18n.locale) || templateDraft.id,
						version: templateDraft.version,
					})}
				{/if}
			</Dialog.Description>
		</Dialog.Header>

		{#if templateDraft}
			<div class="space-y-4">
				{#if localized(templateDraft.notes, i18n.locale)}
					<p class="rounded-md border border-border p-2 text-xs text-muted-foreground">
						{localized(templateDraft.notes, i18n.locale)}
					</p>
				{/if}

				<div class="flex flex-wrap items-center gap-1.5">
					{#each templateDraft.hardware_accel ?? [] as accel (accel)}
						{#if hardwareAccelKey(accel)}
							<Badge variant="outline">{i18n.t(hardwareAccelKey(accel) ?? '')}</Badge>
						{/if}
					{/each}
					{#if templateDraft.upstream}
						<span class="text-xs text-muted-foreground">
							{i18n.t('apps.templates.upstream', { upstream: templateDraft.upstream })}
						</span>
					{/if}
				</div>

				{#if templateDetailLoading}
					<p class="text-xs text-muted-foreground" aria-busy="true">{i18n.t('apps.templates.loadingCompose')}</p>
				{:else if templateDetailError}
					<div class="rounded-md border border-destructive/40 p-2">
						<p class="text-xs text-destructive">{i18n.t('apps.templates.loadError', { error: templateDetailError })}</p>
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
						oninput={(e) => { templateName = (e.currentTarget as HTMLInputElement).value.toLowerCase(); }}
						placeholder="my-app"
						class="mt-1 font-mono {requiredFieldCls(templateNameInvalid)}"
					/>
					{#if templateNameInvalid}
						<p class="mt-1 text-xs text-destructive">{i18n.t('apps.nameInvalid')}</p>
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
										<Button variant="outline" size="sm" onclick={() => { templatePickerParam = param.id; }}>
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
									<p class="mt-1 text-xs text-destructive">
										{i18n.t(PARAM_ERROR_KEYS[paramError(param.id).code], { pattern: paramError(param.id).pattern ?? '' })}
									</p>
								{/if}
							</div>
						{/each}
					</div>
				</div>

				<!-- Optional storage provisioning: the appliance's differentiation over
				     a plain host folder — the app's data gets its own subvolume, quota,
				     snapshot lineage and retention rule. Additive: with the switch off
				     nothing here reaches the request. -->
				<div class="rounded-md border border-border p-3">
					<div class="flex items-start justify-between gap-3">
						<div>
							<p class="text-sm font-medium">{i18n.t('apps.templates.provisioning.title')}</p>
							<p class="mt-1 text-xs text-muted-foreground">
								{i18n.t('apps.templates.provisioning.help')}
							</p>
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
								<Label for="template-subvolume-name">
									{i18n.t('apps.templates.provisioning.nameLabel')}
								</Label>
								<Input
									id="template-subvolume-name"
									value={provisioning.subvolume.name}
									oninput={(e) =>
										setProvisioningSubvolume({
											name: (e.currentTarget as HTMLInputElement).value,
										})}
									placeholder={derivedSubvolumeName}
									class="mt-1 font-mono {requiredFieldCls(!!provisioningIssues.name)}"
								/>
								<p class="mt-1 text-xs text-muted-foreground">
									{i18n.t('apps.templates.provisioning.nameHint')}
								</p>
								{#if provisioningIssues.name}
									<p class="mt-1 text-xs text-destructive">{i18n.t(provisioningIssues.name)}</p>
								{/if}
							</div>
							<div>
								<Label for="template-subvolume-quota">
									{i18n.t('apps.templates.provisioning.quotaLabel')}
								</Label>
								<Input
									id="template-subvolume-quota"
									type="number"
									min="1"
									value={provisioning.subvolume.quotaGib}
									oninput={(e) =>
										setProvisioningSubvolume({
											quotaGib: (e.currentTarget as HTMLInputElement).value,
										})}
									class="mt-1 w-40 {requiredFieldCls(!!provisioningIssues.quota)}"
								/>
								<p class="mt-1 text-xs text-muted-foreground">
									{i18n.t('apps.templates.provisioning.quotaHint')}
								</p>
								{#if provisioningIssues.quota}
									<p class="mt-1 text-xs text-destructive">
										{i18n.t(provisioningIssues.quota, { max: MAX_QUOTA_GIB })}
									</p>
								{/if}
							</div>
						</div>

						<div class="mt-4 flex items-start justify-between gap-3">
							<div>
								<p class="text-sm font-medium">
									{i18n.t('apps.templates.provisioning.retentionTitle')}
								</p>
								<p class="mt-1 text-xs text-muted-foreground">
									{i18n.t('apps.templates.provisioning.retentionHelp')}
								</p>
							</div>
							<Button
								size="sm"
								role="switch"
								aria-checked={provisioning.retention.enabled}
								variant={provisioning.retention.enabled ? 'default' : 'outline'}
								onclick={() =>
									setProvisioningRetention({ enabled: !provisioning.retention.enabled })}
							>
								{provisioning.retention.enabled
									? i18n.t('apps.templates.on')
									: i18n.t('apps.templates.off')}
							</Button>
						</div>
						{#if provisioning.retention.enabled}
							<div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
								<div>
									<Label for="template-retention-last">
										{i18n.t('apps.templates.provisioning.keepLast')}
									</Label>
									<Input
										id="template-retention-last"
										type="number"
										min="0"
										value={provisioning.retention.keepLast}
										oninput={(e) =>
											setProvisioningRetention({
												keepLast: (e.currentTarget as HTMLInputElement).value,
											})}
										class="mt-1"
									/>
								</div>
								<div>
									<Label for="template-retention-daily">
										{i18n.t('apps.templates.provisioning.keepDaily')}
									</Label>
									<Input
										id="template-retention-daily"
										type="number"
										min="0"
										value={provisioning.retention.keepDaily}
										oninput={(e) =>
											setProvisioningRetention({
												keepDaily: (e.currentTarget as HTMLInputElement).value,
											})}
										class="mt-1"
									/>
								</div>
								<div>
									<Label for="template-retention-weekly">
										{i18n.t('apps.templates.provisioning.keepWeekly')}
									</Label>
									<Input
										id="template-retention-weekly"
										type="number"
										min="0"
										value={provisioning.retention.keepWeekly}
										oninput={(e) =>
											setProvisioningRetention({
												keepWeekly: (e.currentTarget as HTMLInputElement).value,
											})}
										class="mt-1"
									/>
								</div>
								<div>
									<Label for="template-retention-monthly">
										{i18n.t('apps.templates.provisioning.keepMonthly')}
									</Label>
									<Input
										id="template-retention-monthly"
										type="number"
										min="0"
										value={provisioning.retention.keepMonthly}
										oninput={(e) =>
											setProvisioningRetention({
												keepMonthly: (e.currentTarget as HTMLInputElement).value,
											})}
										class="mt-1"
									/>
								</div>
							</div>
							{#if provisioningIssues.retention}
								<p class="mt-1 text-xs text-destructive">
									{i18n.t(provisioningIssues.retention)}
								</p>
							{/if}
						{/if}

						<div class="mt-4 flex items-start justify-between gap-3">
							<div>
								<p class="text-sm font-medium">
									{i18n.t('apps.templates.provisioning.scheduleTitle')}
								</p>
								<p class="mt-1 text-xs text-muted-foreground">
									{i18n.t('apps.templates.provisioning.scheduleHelp')}
								</p>
							</div>
							<Button
								size="sm"
								role="switch"
								aria-checked={provisioning.schedule.enabled}
								variant={provisioning.schedule.enabled ? 'default' : 'outline'}
								onclick={() =>
									setProvisioningSchedule({ enabled: !provisioning.schedule.enabled })}
							>
								{provisioning.schedule.enabled
									? i18n.t('apps.templates.on')
									: i18n.t('apps.templates.off')}
							</Button>
						</div>
						{#if provisioning.schedule.enabled}
							<Input
								id="template-snapshot-schedule"
								value={provisioning.schedule.schedule}
								oninput={(e) =>
									setProvisioningSchedule({
										schedule: (e.currentTarget as HTMLInputElement).value,
									})}
								aria-label={i18n.t('apps.templates.provisioning.scheduleTitle')}
								placeholder={i18n.t('scheduler.schedulePlaceholder')}
								class="mt-2 max-w-md font-mono {requiredFieldCls(!!provisioningIssues.schedule)}"
							/>
							{#if provisioningIssues.schedule}
								<p class="mt-1 text-xs text-destructive">{i18n.t(provisioningIssues.schedule)}</p>
							{/if}
						{/if}
					{/if}
				</div>

				<!-- Trust before create: what is exposed, and where data lives. -->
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

				<!-- Display-only compose disclosure. The engine renders the real file;
				     this preview exists so the operator can read what will be created. -->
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
							<p class="mt-1 text-xs text-destructive">
								{i18n.t('apps.templates.previewUnresolved', {
									placeholders: templatePreviewUnresolved.map((id) => '{{' + id + '}}').join(', '),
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
					<p class="text-xs text-destructive">{templateInstallError}</p>
				{/if}
			</div>

			<Dialog.Footer class="mt-5">
				<Button variant="secondary" onclick={closeTemplateCreate} disabled={templateInstalling}>
					{i18n.t('common.cancel')}
				</Button>
				<Button onclick={installTemplate} disabled={templateInstalling || !templateFormValid}>
					{templateInstalling ? i18n.t('apps.templates.creating') : i18n.t('apps.templates.createButton')}
				</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>

<!-- Template parameter path picker -->
<PathPicker
	open={templatePickerParam !== null}
	initialPath={templatePickerParam ? String(templateValues[templatePickerParam] ?? '') : ''}
	title={i18n.t('apps.templates.pathPickerTitle')}
	onPick={pickTemplatePath}
	onClose={() => { templatePickerParam = null; }}
/>

<!-- Volume host-path picker (simple installer Volume rows) -->
<PathPicker
	open={volumePickerIndex !== null}
	initialPath={volumePickerIndex !== null ? newVolumes[volumePickerIndex]?.host_path ?? '' : ''}
	title={i18n.t('apps.volumePickerTitle')}
	onPick={(path) => {
		if (volumePickerIndex !== null) {
			newVolumes[volumePickerIndex].host_path = path;
		}
		volumePickerIndex = null;
	}}
	onClose={() => { volumePickerIndex = null; }}
/>

<!-- Deploy Output Modal -->
{#if deployLog.length > 0 || deploying}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
		<div class="flex flex-col w-[90vw] max-w-4xl h-[70vh] rounded-lg border border-border bg-[#0f1117] shadow-2xl">
			<div class="flex items-center justify-between px-4 py-2 border-b border-border">
				<div class="flex items-center gap-2">
					{#if deploying}
						<div class="h-3 w-3 animate-spin rounded-full border-2 border-muted border-t-green-400"></div>
					{:else if deployError}
						<div class="h-3 w-3 rounded-full bg-red-500"></div>
					{:else}
						<div class="h-3 w-3 rounded-full bg-green-500"></div>
					{/if}
					<span class="text-sm font-semibold text-white">
						{deploying ? i18n.t('apps.deploying') : deployError ? i18n.t('apps.deployFailed') : i18n.t('apps.deployComplete')}
					</span>
				</div>
				{#if !deploying}
					<Button variant="ghost" size="xs" onclick={closeDeployLog} class="text-white hover:text-white/80">
						{i18n.t('common.close')}
					</Button>
				{/if}
			</div>
			<pre
				class="flex-1 p-4 overflow-auto text-xs font-mono whitespace-pre-wrap {deployError ? 'text-red-400' : 'text-green-400'}"
				id="deploy-output"
			>{deployLog.join('\n')}</pre>
			{#if deployAction && deployAction.action === 'create_macvlan'}
				<div class="flex items-center justify-between gap-2 border-t border-border px-4 py-2">
					<span class="text-xs text-amber-300">{i18n.t('apps.macvlanHint', { bridge: deployAction.bridge })}</span>
					<Button size="xs" onclick={() => { const b = deployAction!.bridge; closeDeployLog(); openNetCreate(b); }}>
						{i18n.t('apps.createMacvlanOn', { bridge: deployAction.bridge })}
					</Button>
				</div>
			{/if}
		</div>
	</div>
{/if}

<!-- Create Docker network dialog (#435 / #438) -->
{#if showNetCreate}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) showNetCreate = false; }}>
		<div class="w-[90vw] max-w-md rounded-lg border border-border bg-card p-5 shadow-2xl">
			<h3 class="mb-3 text-lg font-semibold">{i18n.t('apps.createDockerNetwork')}</h3>
			<div class="space-y-3">
				<div>
					<Label for="nc-name">{i18n.t('apps.colName')}</Label>
					<Input id="nc-name" bind:value={ncName} placeholder="lan" class="mt-1" />
				</div>
				<div>
					<Label for="nc-driver">{i18n.t('apps.colDriverShort')}</Label>
					<select id="nc-driver" bind:value={ncDriver} class="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
						<option value="macvlan">{i18n.t('apps.driverMacvlan')}</option>
						<option value="ipvlan">{i18n.t('apps.driverIpvlan')}</option>
						<option value="bridge">{i18n.t('apps.driverBridge')}</option>
					</select>
				</div>
				{#if ncDriver !== 'bridge'}
					<div>
						<Label for="nc-parent">{i18n.t('apps.parentInterface')}</Label>
						<select id="nc-parent" bind:value={ncParent} class="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
							<option value="" disabled>{i18n.t('apps.selectBridgeOrNic')}</option>
							{#each parentChoices as p}
								<option value={p.name}>{p.label}</option>
							{/each}
						</select>
						<p class="mt-1 text-[0.65rem] text-muted-foreground">{i18n.t('apps.parentHelp')}</p>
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
						<label class="flex items-start gap-2 text-xs {ncParentIsMgmt ? 'opacity-50' : 'cursor-pointer'}">
							<input type="checkbox" class="mt-0.5" bind:checked={ncHostShim} disabled={ncParentIsMgmt} />
							<span>
								<span class="font-medium">{i18n.t('apps.hostShim')}</span> {i18n.t('apps.hostShimBody')}
								<span class="block text-[0.65rem] text-amber-300">{i18n.t('apps.hostShimAdvanced')}{#if ncParentIsMgmt} {i18n.t('apps.hostShimDisabledMgmt')}{/if}</span>
							</span>
						</label>
						{#if ncHostShim && !ncParentIsMgmt}
							<div class="mt-2">
								<Label for="nc-shim-ip">{i18n.t('apps.hostShimIp')}</Label>
								<Input id="nc-shim-ip" bind:value={ncShimIp} placeholder="192.168.1.2/24" class="mt-1" />
								<p class="mt-1 text-[0.65rem] text-muted-foreground">{i18n.t('apps.hostShimIpHint')}</p>
							</div>
						{/if}
					</div>
				{/if}
				{#if ncError}<p class="text-xs text-red-500">{ncError}</p>{/if}
			</div>
			<div class="mt-4 flex justify-end gap-2">
				<Button variant="secondary" size="sm" onclick={() => showNetCreate = false}>{i18n.t('common.cancel')}</Button>
				<Button size="sm" onclick={createNetwork} disabled={ncSaving || !ncName.trim() || (ncDriver !== 'bridge' && !ncParent) || (ncHostShim && !ncParentIsMgmt && !ncShimIp.trim())}>
					{ncSaving ? i18n.t('apps.creating') : i18n.t('common.create')}
				</Button>
			</div>
		</div>
	</div>
{/if}

<!-- Logs Modal -->
{#if inspectName}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
		<div class="flex flex-col w-[90vw] max-w-4xl h-[70vh] rounded-lg border border-border bg-[#0f1117] shadow-2xl">
			<div class="flex items-center justify-between px-4 py-2 border-b border-border">
				<span class="text-sm font-semibold text-white">{i18n.t('apps.inspectTitle', { name: inspectName })}</span>
				<Button variant="ghost" size="xs" onclick={() => inspectName = null} class="text-white hover:text-white/80">
					{i18n.t('common.close')}
				</Button>
			</div>
			<pre class="flex-1 p-4 overflow-auto text-xs font-mono whitespace-pre-wrap">{@html highlightJson(inspectData ?? '')}</pre>
		</div>
	</div>
{/if}

{#if logsApp}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
		<div class="flex flex-col w-[90vw] max-w-4xl h-[70vh] rounded-lg border border-border bg-[#0f1117] shadow-2xl">
			<div class="flex items-center justify-between px-4 py-2 border-b border-border">
				<span class="text-sm font-semibold text-white">{i18n.t('apps.logsTitle', { name: logsApp })}</span>
				<Button variant="ghost" size="xs" onclick={() => logsApp = null} class="text-white hover:text-white/80">
					{i18n.t('common.close')}
				</Button>
			</div>
			<pre class="flex-1 p-4 overflow-auto text-xs text-green-400 font-mono whitespace-pre-wrap">{logsContent}</pre>
		</div>
	</div>
{/if}
