<script lang="ts">
	import { onMount } from 'svelte';
	import { getClient } from '$lib/client';
	import { error as toastError, success as toastSuccess, withToast } from '$lib/toast.svelte';
	import { applyNetworkUpdate } from '$lib/rollbackState.svelte';
	import DhcpRelayEditor from '$lib/components/DhcpRelayEditor.svelte';
	import WebuiListeners from '$lib/components/WebuiListeners.svelte';
	import PerformanceDiagnostics from '$lib/components/PerformanceDiagnostics.svelte';
	import { resumeDiagnosticCapture } from '$lib/performance-diagnostics';
	import type { DhcpRelayConfig } from '$lib/types';
	let netDhcpRelay = $state<DhcpRelayConfig | null>(null);
	import { tempUnit } from '$lib/temperature.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { hasRootEquivalentAccess } from '$lib/access';
	import { i18n, LOCALES } from '$lib/i18n/i18n.svelte';
	import {
		promoteOrphanedMembers,
		validateDnsServer,
		validateIpv4Address,
		validateIpv4Cidr,
		validateIpv6Address,
		validateIpv6Cidr,
	} from '$lib/network';
	import { confirm } from '$lib/confirm.svelte';
	import { sysInfoRefresh } from '$lib/sysInfoRefresh.svelte';
	import { uiPrefs } from '$lib/uiPrefs.svelte';
	import { domain, domainRefresh, domainJoin, domainLeave } from '$lib/domain.svelte';
	import { dc, dcRefresh, dcProvision } from '$lib/dc.svelte';
	import DcPanel from '$lib/directory/DcPanel.svelte';
	import type { Settings, SystemInfo, CustomConfig, NetworkState, NetworkConfig, LiveInterface, TuningConfig, NetIfStats, IpConfig, InterfaceConfig, VfConfig, AuthMe } from '$lib/types';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import BridgeCreator from '$lib/components/BridgeCreator.svelte';
	// The save model of this page is a decision, not an accident: see
	// lib/components/settingsSaveModel.ts for the rules and the section table.
	import SaveIndicator from '$lib/components/SaveIndicator.svelte';
	import {
		SAVE_CONFIRMATION_MS,
		finishAttempt,
		initialSaveState,
		resetAttempt,
		startAttempt,
		type SaveTrackerState
	} from '$lib/components/settingsSaveModel';
	import { Copy, Check, ChevronDown, ChevronRight } from '@lucide/svelte';

	let activeTab: 'general' | 'directory' | 'network' | 'notifications' | 'metrics' | 'tuning' = $state('general');

	// Notifications tab
	import type { NotificationConfig, NotificationChannel } from '$lib/types';
	import { formatDateTime } from '$lib/format';
	import {
		channelFilterOptions,
		channelKindLabel,
		filterDeliveries,
		outcomeBadgeVariant,
		outcomeLabelKey,
		type DeliveryOutcome,
		type NotificationHistory,
		type TestSendResult
	} from '$lib/notification-history';
	let notifConfig: NotificationConfig = $state({ channels: [] });
	let notifLoaded = $state(false);
	let canManageNotifications = $state(false);
	let notifSaving = $state(false);
	let notifTesting = $state<string | null>(null);
	let notifAddType: 'smtp' | 'telegram' | 'webhook' | 'ntfy' | 'signal' | null = $state(null);
	let notifEditId: string | null = $state(null);
	// Delivery history: what the engine actually sent, and whether the channel
	// took it. Separate from the channel list above — the list is configuration,
	// this is evidence.
	let notifHistory = $state<NotificationHistory | null>(null);
	let notifHistoryLoading = $state(false);
	let notifHistoryError = $state<string | null>(null);
	let notifHistoryChannel = $state('');
	let notifHistoryFailures = $state(false);
	// The last recorded test send for one channel, shown inline so a failing
	// channel reports its own error text instead of a generic toast.
	let notifTestResult = $state<TestSendResult | null>(null);
	const notifVisible = $derived(
		notifHistory
			? filterDeliveries(notifHistory.records, {
					channel: notifHistoryChannel,
					failuresOnly: notifHistoryFailures
				})
			: []
	);
	/** Bound translator for helpers that take the translator in. */
	const tNotificationKey = (key: string) => i18n.t(key);
	// Form fields
	let nfName = $state('');
	let nfHost = $state(''); let nfPort = $state(587); let nfUser = $state(''); let nfPass = $state('');
	let nfFrom = $state(''); let nfTo = $state('');
	let nfBotToken = $state(''); let nfChatId = $state('');
	let nfUrl = $state('');
	let nfSecret = $state('');
	let nfNtfyServer = $state('https://ntfy.sh'); let nfNtfyTopic = $state(''); let nfNtfyToken = $state('');
	let nfSignalUrl = $state('http://localhost:8080'); let nfSignalFrom = $state(''); let nfSignalTo = $state('');

	// Network tab
	let netInterfaces: NetIfStats[] = $state([]);
	let netIfLoaded = $state(false);
	let selectedIface: string | null = $state(null);
	// Multiple IPv4/IPv6 addresses
	let netIpv4Addrs: string[] = $state(['']);
	let netIpv6Addrs: string[] = $state(['']);
	// IPv6 form
	let netIpv6Method = $state<'slaac' | 'static' | 'dhcp' | 'disabled'>('slaac');
	let netIpv6Gateway = $state('');
	// MTU on inline interface form (string so an empty value means "unset")
	let netMtu = $state('');
	let netSriovVfs = $state('');
	// Per-VF property rows (VLAN/MAC as strings so empty means "unset";
	// trust/spoof-check tri-state: '' = driver default, 'true'/'false' explicit)
	type VfRow = { index: number; vlan: string; mac: string; trust: '' | 'true' | 'false'; spoofCheck: '' | 'true' | 'false' };
	let netVfRows: VfRow[] = $state([]);
	// Bond form
	let showBondForm = $state(false);
	let bondName = $state('bond0');
	let bondMembers: string[] = $state([]);
	let bondMode: 'lacp' | 'active_backup' | 'balance_rr' | 'balance_xor' = $state('active_backup');
	let bondMtu = $state('');
	// Inverted in the UI ("Don't inherit member MAC"). Default OFF
	// (i.e. inherit_member_mac=true) so bonds get DHCP-stable
	// identity by default — same logic as bridges below.
	let bondNoInheritMac = $state(false);
	// VLAN form
	let showVlanForm = $state(false);
	let vlanParent = $state('');
	let vlanTried = $state(false);
	let vlanId = $state(100);
	let vlanMtu = $state('');
	// Bridge form
	let showBridgeForm = $state(false);
	// ── General tab state ───────────────────────────────────
	let settings: Settings | null = $state(null);
	let info: SystemInfo | null = $state(null);
	let timezones: string[] = $state([]);
	// Per-control confirmation for the sections that save on change. Keyed by
	// control so a slow answer for one toggle cannot put "Saved" next to
	// another one; see settingsSaveModel.ts for the reset rules. This replaces
	// the single `saving` flag the timezone Apply button used to own.
	let saveStates = $state<Record<string, SaveTrackerState>>({});
	let savingHostname = $state(false);
	let savingDashboardMotd = $state(false);
	let hostnameInput = $state('');

	function unicodeLength(value: string): number {
		return [...value].length;
	}

	// Network
	let networkState: NetworkState | null = $state(null);
	// Read-only view of /etc/nixos/custom.nix (advanced operator overlay).
	let customConfig: CustomConfig | null = $state(null);
	let customConfigLoaded = $state(false);
	let customConfigError = $state(false);
	const network = $derived.by((): NetworkConfig | null => {
		return networkState?.config ?? null;
	});
	// Config entries whose device is gone right now (kernel rename,
	// SR-IOV VF not created yet, card reseated). The engine keeps them
	// on purpose — surface them so the operator can see the saved
	// config and remove genuinely stale entries, instead of them
	// lingering invisibly.
	const absentConfigured = $derived.by((): InterfaceConfig[] => {
		if (!networkState || !network) return [];
		const liveNames = new Set(networkState.interfaces.map(i => i.name));
		const virtualNames = new Set([
			...(network.bonds || []).map(b => b.name),
			...(network.bridges || []).map(b => b.name),
			...(network.vlans || []).map(v => `${v.parent}.${v.vlan_id}`),
		]);
		return (network.interfaces || []).filter(
			c => !liveNames.has(c.name) && !virtualNames.has(c.name),
		);
	});

	async function removeAbsentEntry(name: string) {
		if (!network) return;
		const payload: NetworkConfig = {
			interfaces: (network.interfaces || []).filter(i => i.name !== name),
			dns: network.dns || [],
			bonds: network.bonds || [],
			vlans: network.vlans || [],
			bridges: network.bridges || [],
		};
		if (!await applyNetworkUpdate(payload, i18n.t('settings.toast.removedAbsent', { name: name }))) return;
		networkState = await client.call<NetworkState>('system.network.get');
	}
	let savingNetwork = $state(false);
	let netDhcp = $state(true);
	let netGateway = $state('');
	let netNameservers = $state('');
	let netChanged = $state(false);

	// Per-input validation. Each entry is null when the field is OK
	// (empty or correctly formed) or a short, fixable error message
	// when not. Computed reactively so the inline hints update as the
	// user types. The Save button stays disabled while any field is in
	// error — mirrors the engine-side validation NM does, but locally
	// so the user gets a hint *before* submit (discussion #159).
	const netIpv4AddrErrors = $derived(netIpv4Addrs.map(validateIpv4Cidr));
	const netGatewayError = $derived(netDhcp ? null : validateIpv4Address(netGateway));
	const netIpv6AddrErrors = $derived(netIpv6Addrs.map(validateIpv6Cidr));
	const netIpv6GatewayError = $derived(
		netIpv6Method === 'static' ? validateIpv6Address(netIpv6Gateway) : null,
	);
	const netNameserversErrors = $derived(
		netNameservers
			.split(/[,\s]+/)
			.map((s) => s.trim())
			.filter(Boolean)
			.map((s) => ({ value: s, err: validateDnsServer(s) }))
			.filter((entry) => entry.err !== null),
	);
	const netHasErrors = $derived(
		netIpv4AddrErrors.some((e) => e !== null) ||
			netGatewayError !== null ||
			netIpv6AddrErrors.some((e) => e !== null) ||
			netIpv6GatewayError !== null ||
			netNameserversErrors.length > 0,
	);

	// Log level
	let logFilter = $state('');
	let savingLog = $state(false);
	const logPresets = [
		{ label: 'settings.log.presetNormal', value: 'atnas_engine=info,atnas_storage=info,atnas_sharing=info,atnas_snapshot=info,atnas_system=info,tower_http=info' },
		{ label: 'settings.log.presetDebug', value: 'atnas_engine=debug,atnas_storage=debug,atnas_sharing=debug,atnas_snapshot=debug,atnas_system=debug,tower_http=debug' },
		{ label: 'settings.log.presetTrace', value: 'atnas_engine=trace,atnas_storage=trace,atnas_sharing=trace,atnas_snapshot=trace,atnas_system=trace,tower_http=trace' },
	];

	// Tuning
	let tuning: TuningConfig | null = $state(null);
	let savingTuning = $state(false);
	let tNfsThreads = $state('');
	let tNfsLeaseTime = $state('');
	let tNfsGraceTime = $state('');
	let tSmbMaxConnections = $state('');
	let tSmbDeadtime = $state('');
	let tSmbSocketOptions = $state('');
	let tIscsiCmdsnDepth = $state('');
	let tIscsiLoginTimeout = $state('');
	let tVmDirtyRatio = $state('');
	let tVmDirtyBgRatio = $state('');
	let tVmDirtyExpire = $state('');
	let tVmDirtyWriteback = $state('');


	// Telemetry
	let sendingTelemetry = $state(false);

	// Directory (Active Directory)
	let domainJoinTried = $state(false);
	let domainAdvanced = $state(false);
	let domainLeaveOpen = $state(false);
	let domainLeaveForce = $state(false);
	let domainLeaveUsername = $state('');
	let domainLeavePassword = $state('');

	async function domainJoinGuarded() {
		if (!domain.realm || !domain.username || !domain.password) { domainJoinTried = true; return; }
		domainJoinTried = false;
		await domainJoin();
	}

	// Directory (Active Directory) — host-a-new-domain form
	let dcProvisionTried = $state(false);

	async function dcProvisionGuarded() {
		if (!dc.realm || !dc.adminPassword) { dcProvisionTried = true; return; }
		dcProvisionTried = false;
		await dcProvision();
	}

	async function domainLeaveConfirmed() {
		await domainLeave(domainLeaveForce, domainLeaveUsername, domainLeavePassword);
		domainLeaveOpen = false;
		domainLeaveForce = false;
		domainLeaveUsername = '';
		domainLeavePassword = '';
	}

	// ── Metrics tab state ───────────────────────────────────
	let metricsText = $state('');
	let metricsLoading = $state(false);
	let metricsCopied = $state(false);
	let collapsedSections: Record<string, boolean> = $state({});

	interface MetricsSection {
		title: string;
		lines: string[];
	}

	const metricsSections = $derived.by((): MetricsSection[] => {
		if (!metricsText) return [];

		const sections: MetricsSection[] = [];
		let currentTitle = i18n.t('settings.metrics.sectionGeneral');
		let currentLines: string[] = [];

		for (const line of metricsText.split('\n')) {
			if (line.startsWith('# HELP ')) {
				const metricName = line.slice(7).split(' ')[0];
				let title: string;
				if (metricName.startsWith('atnas_bcachefs_device_')) {
					title = i18n.t('settings.metrics.sectionBcachefsDevices');
				} else if (metricName.startsWith('atnas_bcachefs_time_stat_')) {
					title = i18n.t('settings.metrics.sectionBcachefsTimeStats');
				} else if (metricName.startsWith('atnas_bcachefs_counter')) {
					title = i18n.t('settings.metrics.sectionBcachefsCounters');
				} else if (metricName.startsWith('atnas_bcachefs_')) {
					title = i18n.t('settings.metrics.sectionBcachefsFilesystem');
				} else if (metricName.startsWith('atnas_disk_smart_') || metricName.startsWith('atnas_disk_temperature') || metricName.startsWith('atnas_disk_power_on')) {
					title = i18n.t('settings.metrics.sectionDiskHealth');
				} else if (metricName.startsWith('atnas_disk_')) {
					title = i18n.t('settings.metrics.sectionDiskIo');
				} else if (metricName.startsWith('atnas_net_')) {
					title = i18n.t('settings.metrics.sectionNetwork');
				} else if (metricName.startsWith('atnas_cpu_') || metricName.startsWith('atnas_memory_') || metricName.startsWith('atnas_swap_')) {
					title = i18n.t('settings.metrics.sectionSystem');
				} else {
					title = i18n.t('settings.metrics.sectionOther');
				}

				if (title !== currentTitle && currentLines.length > 0) {
					sections.push({ title: currentTitle, lines: currentLines });
					currentLines = [];
				}
				currentTitle = title;
			}
			if (line.trim()) {
				currentLines.push(line);
			}
		}
		if (currentLines.length > 0) {
			sections.push({ title: currentTitle, lines: currentLines });
		}

		return sections;
	});

	const client = getClient();

	onMount(async () => {
		try {
			const identity = await client.call<AuthMe>('auth.me');
			canManageNotifications = hasRootEquivalentAccess(identity.role, identity.scoped);
			const activeCapture = await resumeDiagnosticCapture(client, identity);
			if (activeCapture && activeTab === 'general') switchTab('tuning');
		} catch { /* Fail closed if session details are unavailable. */ }
		await withToast(async () => {
			let liveLogFilter: string;
			[settings, info, timezones, networkState, liveLogFilter] = await Promise.all([
				client.call<Settings>('system.settings.get'),
				client.call<SystemInfo>('system.info'),
				client.call<string[]>('system.settings.timezones'),
				client.call<NetworkState>('system.network.get'),
				// Engine returns the live tracing EnvFilter as a string,
				// so the Log Level input pre-populates with what's actually
				// running — the placeholder is now a real suggestion shown
				// only when the operator clears the field.
				client.call<string>('system.log.level').catch(() => ''),
			]);
			settings = { ...settings, dashboard_motd: settings.dashboard_motd ?? '' };
			hostnameInput = settings.hostname ?? info.hostname;
			logFilter = liveLogFilter;
			try {
				customConfig = await client.call<CustomConfig>('system.custom_config.get');
			} catch {
				customConfigError = true;
			} finally {
				customConfigLoaded = true;
			}
			syncNetworkForm();
		});
		await Promise.all([domainRefresh(), dcRefresh()]);
	});

	function syncNetworkForm() {
		if (!network || !network.interfaces.length) return;
		const iface = network.interfaces[0];
		netDhcp = iface.ipv4.method === 'dhcp';
		netGateway = iface.ipv4.gateway ?? '';
		netNameservers = network.dns.join(', ');
		netChanged = false;
	}

	function saveStateOf(key: string): SaveTrackerState {
		return saveStates[key] ?? initialSaveState;
	}

	/**
	 * Run an immediate-save RPC and report the outcome next to the control.
	 *
	 * The call is exactly the same one the page made before the save model was
	 * unified — same method, same single-field payload, same success toast, same
	 * `withToast` error handling. What is new is that the outcome is *visible
	 * where the operator is looking*: an instant section has no Save button, so
	 * without this the change would be silent apart from a transient toast.
	 */
	async function saveImmediately<T>(
		key: string,
		call: () => Promise<T>,
		successMsg: string
	): Promise<T | undefined> {
		const attempt = startAttempt(saveStateOf(key));
		saveStates[key] = attempt;
		let stored = false;
		const result = await withToast(async () => {
			const value = await call();
			stored = true;
			return value;
		}, successMsg);
		saveStates[key] = finishAttempt(saveStateOf(key), attempt.attempt, stored);
		if (stored) {
			// The attempt guard is inside resetAttempt: a timer from an older save
			// cannot clear the confirmation of a newer one.
			setTimeout(() => {
				saveStates[key] = resetAttempt(saveStateOf(key), attempt.attempt);
			}, SAVE_CONFIRMATION_MS);
		}
		return result;
	}

	async function saveHostname() {
		savingHostname = true;
		await withToast(
			() => client.call('system.settings.update', { hostname: hostnameInput }),
			i18n.t('settings.toast.hostname')
		);
		info = await client.call<SystemInfo>('system.info');
		sysInfoRefresh.trigger();
		savingHostname = false;
	}

	async function saveTimezone(next: string) {
		if (!settings) return;
		// Same optimistic local reflection the other instant controls use.
		settings.timezone = next;
		await saveImmediately(
			'timezone',
			() => client.call('system.settings.update', { timezone: next }),
			i18n.t('settings.toast.timezone')
		);
		// The active-timezone row above the select is engine truth, so re-read it.
		info = await client.call<SystemInfo>('system.info');
	}

	async function saveClock24h(val: boolean) {
		if (!settings) return;
		settings.clock_24h = val;
		await saveImmediately(
			'clock24',
			() => client.call('system.settings.update', { clock_24h: val }),
			val ? i18n.t('settings.toast.clock24') : i18n.t('settings.toast.clock12')
		);
	}

	async function saveDashboardMotd() {
		if (!settings) return;
		savingDashboardMotd = true;
		try {
			const updated = await withToast(
				() => client.call<Settings>('system.settings.update', { dashboard_motd: settings!.dashboard_motd })
			);
			if (!updated) return;
			if (typeof updated.dashboard_motd !== 'string') {
				toastError(i18n.t('settings.toast.motdNeedsEngine'));
				return;
			}
			settings = updated;
			toastSuccess(i18n.t('settings.toast.motd'));
		} finally {
			savingDashboardMotd = false;
		}
	}

	async function saveTempUnit(val: 'celsius' | 'fahrenheit') {
		if (!settings) return;
		settings.temp_unit = val;
		tempUnit.set(val);
		await saveImmediately(
			'tempUnit',
			() => client.call('system.settings.update', { temp_unit: val }),
			val === 'fahrenheit' ? i18n.t('settings.toast.tempF') : i18n.t('settings.toast.tempC')
		);
	}

	async function saveSmartPoll(minutes: number) {
		if (!settings) return;
		settings.smart_poll_minutes = minutes;
		await saveImmediately(
			'smartPoll',
			() => client.call('system.settings.update', { smart_poll_minutes: minutes }),
			i18n.t('settings.toast.smartPoll', { minutes: minutes })
		);
	}

	async function saveTelemetry(enabled: boolean) {
		if (!settings) return;
		settings.telemetry_enabled = enabled;
		await saveImmediately(
			'telemetry',
			() => client.call('system.settings.update', { telemetry_enabled: enabled }),
			enabled ? i18n.t('settings.toast.telemetryOn') : i18n.t('settings.toast.telemetryOff')
		);
	}

	async function sendTelemetry() {
		sendingTelemetry = true;
		await withToast(
			() => client.call<{ sent: boolean }>('telemetry.send'),
			i18n.t('settings.toast.telemetrySent')
		);
		sendingTelemetry = false;
	}

	async function applyLogLevel() {
		if (!logFilter.trim()) return;
		savingLog = true;
		await withToast(
			() => client.call('system.log.set_level', { filter: logFilter }),
			i18n.t('settings.toast.logLevel')
		);
		savingLog = false;
	}

	async function loadMetrics() {
		metricsLoading = true;
		try {
			metricsText = await client.call<string>('system.metrics.prometheus');
		} catch {
			metricsText = '';
		}
		metricsLoading = false;
	}

	async function copyMetrics() {
		await navigator.clipboard.writeText(metricsText);
		metricsCopied = true;
		setTimeout(() => { metricsCopied = false; }, 2000);
	}

	function toggleSection(title: string) {
		collapsedSections[title] = !collapsedSections[title];
	}

	async function loadNetInterfaces() {
		try {
			const stats = await client.call<{ network: NetIfStats[] }>('system.stats');
			netInterfaces = stats.network.filter(iface => iface.name !== 'lo');
			netIfLoaded = true;
		} catch { /* ignore */ }
	}

	function switchTab(tab: typeof activeTab) {
		activeTab = tab;
		if (tab === 'network') {
			if (!netIfLoaded) loadNetInterfaces();
		}
		if (tab === 'notifications' && !notifLoaded) {
			loadNotifications();
		}
		if (tab === 'notifications') {
			// History is refreshed on every open: this is the tab an operator
			// visits *because* an alert did not arrive, so a cached list would
			// answer the wrong question.
			loadHistory();
		}
		if (tab === 'metrics' && !metricsText) {
			loadMetrics();
		}
		if (tab === 'tuning' && !tuning) {
			loadTuning();
		}
	}

	function liveKind(name: string): string {
		return networkState?.interfaces.find(i => i.name === name)?.kind ?? 'physical';
	}

	function selectInterface(name: string) {
		selectedIface = selectedIface === name ? null : name;
		if (!selectedIface || !network) return;

		const kind = liveKind(name);
		const relay = network.bridges?.find(b => b.name === name)?.dhcp_relay;
		netDhcpRelay = relay ? { ...relay } : null;
		let cfg: { ipv4: IpConfig; ipv6: IpConfig; mtu: number | null } | undefined;
		if (kind === 'bond') {
			cfg = network.bonds?.find(b => b.name === name);
		} else if (kind === 'bridge') {
			cfg = network.bridges?.find(b => b.name === name);
		} else if (kind === 'vlan') {
			cfg = network.vlans?.find(v => `${v.parent}.${v.vlan_id}` === name);
		} else {
			cfg = network.interfaces?.find(i => i.name === name);
		}

		if (cfg) {
			netDhcp = cfg.ipv4.method === 'dhcp';
			netIpv4Addrs = cfg.ipv4.addresses.length > 0 ? [...cfg.ipv4.addresses] : [''];
			netGateway = cfg.ipv4.gateway ?? '';
			netIpv6Method = cfg.ipv6.method as typeof netIpv6Method;
			netIpv6Addrs = cfg.ipv6.addresses.length > 0 ? [...cfg.ipv6.addresses] : [''];
			netIpv6Gateway = cfg.ipv6.gateway ?? '';
			netMtu = cfg.mtu != null ? String(cfg.mtu) : '';
			netSriovVfs = (cfg as InterfaceConfig).sriov_num_vfs != null ? String((cfg as InterfaceConfig).sriov_num_vfs) : '';
			netVfRows = ((cfg as InterfaceConfig).vfs ?? []).map(v => ({
				index: v.index,
				vlan: v.vlan != null ? String(v.vlan) : '',
				mac: v.mac ?? '',
				trust: v.trust == null ? '' as const : v.trust ? 'true' as const : 'false' as const,
				spoofCheck: v.spoof_check == null ? '' as const : v.spoof_check ? 'true' as const : 'false' as const,
			}));
		} else {
			netDhcp = true; netIpv4Addrs = ['']; netGateway = '';
			netIpv6Method = 'slaac'; netIpv6Addrs = ['']; netIpv6Gateway = '';
			netMtu = '';
			netSriovVfs = '';
			netVfRows = [];
		}
		netChanged = false;
	}

	// Svelte coerces bind:value on <input type="number"> to a number (or '' / null
	// when the field is empty), so accept anything and normalise.
	function parseMtu(v: unknown): number | null {
		if (v === null || v === undefined || v === '') return null;
		const n = typeof v === 'number' ? v : parseInt(String(v), 10);
		return Number.isFinite(n) && n > 0 ? n : null;
	}

	async function saveInterfaceConfig() {
		if (!selectedIface || !network) return;
		savingNetwork = true;
		const nameservers = netNameservers.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
		const ipv4: IpConfig = {
			method: netDhcp ? 'dhcp' : 'static',
			addresses: netDhcp ? [] : netIpv4Addrs.filter(a => a.trim()),
			gateway: netDhcp ? null : (netGateway.trim() || null),
		};
		const ipv6: IpConfig = {
			method: netIpv6Method,
			addresses: netIpv6Method === 'static' ? netIpv6Addrs.filter(a => a.trim()) : [],
			gateway: netIpv6Method === 'static' ? (netIpv6Gateway || null) : null,
		};
		const mtu = parseMtu(netMtu);
		const kind = liveKind(selectedIface);

		const payload: NetworkConfig = {
			interfaces: [...(network.interfaces || [])],
			dns: nameservers,
			bonds: [...(network.bonds || [])],
			vlans: [...(network.vlans || [])],
			bridges: [...(network.bridges || [])],
		};

		if (kind === 'bond') {
			const idx = payload.bonds.findIndex(b => b.name === selectedIface);
			if (idx >= 0) payload.bonds[idx] = { ...payload.bonds[idx], ipv4, ipv6, mtu };
		} else if (kind === 'bridge') {
			const idx = payload.bridges.findIndex(b => b.name === selectedIface);
			if (idx >= 0) payload.bridges[idx] = { ...payload.bridges[idx], ipv4, ipv6, mtu, dhcp_relay: netDhcpRelay };
		} else if (kind === 'vlan') {
			const idx = payload.vlans.findIndex(v => `${v.parent}.${v.vlan_id}` === selectedIface);
			if (idx >= 0) payload.vlans[idx] = { ...payload.vlans[idx], ipv4, ipv6, mtu };
		} else {
			const idx = payload.interfaces.findIndex(i => i.name === selectedIface);
			const sriovNum = parseMtu(netSriovVfs); // same "number or null" coercion
			const entry: InterfaceConfig = { name: selectedIface, enabled: true, ipv4, ipv6, mtu };
			// Distinguish "leave alone" (absent) from explicit 0 (remove VFs):
			// parseMtu treats 0 as null, so read the raw field for zero.
			if (netSriovVfs !== '' && netSriovVfs != null) {
				entry.sriov_num_vfs = sriovNum ?? 0;
			}
			// Per-VF properties ride along only when VFs are managed;
			// rows with nothing set are dropped rather than sent empty.
			if (entry.sriov_num_vfs != null && entry.sriov_num_vfs > 0 && netVfRows.length > 0) {
				const vfs: VfConfig[] = [];
				for (const r of netVfRows) {
					const vf: VfConfig = { index: r.index };
					const vlan = parseMtu(r.vlan);
					if (vlan != null) vf.vlan = vlan;
					if (r.mac.trim()) vf.mac = r.mac.trim();
					if (r.trust !== '') vf.trust = r.trust === 'true';
					if (r.spoofCheck !== '') vf.spoof_check = r.spoofCheck === 'true';
					if (vf.vlan != null || vf.mac != null || vf.trust != null || vf.spoof_check != null) vfs.push(vf);
				}
				if (vfs.length > 0) entry.vfs = vfs;
			}
			if (idx >= 0) payload.interfaces[idx] = entry; else payload.interfaces.push(entry);
		}

		if (!await applyNetworkUpdate(payload, i18n.t('settings.toast.networkApplied'))) {
			savingNetwork = false;
			return;
		}
		networkState = await client.call<NetworkState>('system.network.get');
		netChanged = false;
		savingNetwork = false;
	}

	async function createBond() {
		if (!bondName || bondMembers.length < 2 || !network) return;
		const mtu = parseMtu(bondMtu);
		const payload: NetworkConfig = {
			interfaces: network.interfaces || [],
			dns: network.dns || [],
			bonds: [...(network.bonds || []), {
				name: bondName,
				members: bondMembers,
				mode: bondMode,
				ipv4: { method: 'dhcp', addresses: [], gateway: null },
				ipv6: { method: 'slaac', addresses: [], gateway: null },
				mtu,
				// Checkbox is "Don't inherit member MAC" → invert.
				inherit_member_mac: !bondNoInheritMac,
			}],
			vlans: network.vlans || [],
			bridges: network.bridges || [],
		};
		if (!await applyNetworkUpdate(payload, i18n.t('settings.toast.bondCreated', { name: bondName }))) return;
		networkState = await client.call<NetworkState>('system.network.get');
		showBondForm = false; bondName = 'bond0'; bondMembers = []; bondMtu = ''; bondNoInheritMac = false;
	}

	async function createVlan() {
		if (!vlanParent) { vlanTried = true; return; }
		if (vlanId < 1 || vlanId > 4094 || !network) return;
		vlanTried = false;
		const mtu = parseMtu(vlanMtu);
		const payload: NetworkConfig = {
			interfaces: network.interfaces || [],
			dns: network.dns || [],
			bonds: network.bonds || [],
			vlans: [...(network.vlans || []), { parent: vlanParent, vlan_id: vlanId, ipv4: { method: 'dhcp', addresses: [], gateway: null }, ipv6: { method: 'slaac', addresses: [], gateway: null }, mtu }],
			bridges: network.bridges || [],
		};
		if (!await applyNetworkUpdate(payload, i18n.t('settings.toast.vlanCreated', { name: `${vlanParent}.${vlanId}` }))) return;
		networkState = await client.call<NetworkState>('system.network.get');
		showVlanForm = false; vlanParent = ''; vlanId = 100; vlanMtu = ''; vlanTried = false;
	}

	async function refreshNetworkState() {
		networkState = await client.call<NetworkState>('system.network.get');
	}

	async function deleteBond(name: string) {
		if (!network) return;
		if (!await confirm(i18n.t('settings.confirm.removeBond', { name: name }), i18n.t('settings.confirm.membersStandalone'), { confirmLabel: i18n.t('common.remove') })) return;
		const removed = (network.bonds || []).find(b => b.name === name);
		const payload: NetworkConfig = {
			interfaces: removed
				? promoteOrphanedMembers(network, { kind: 'bond', name }, removed.members)
				: network.interfaces || [],
			dns: network.dns || [],
			bonds: (network.bonds || []).filter(b => b.name !== name),
			vlans: network.vlans || [],
			bridges: network.bridges || [],
		};
		if (!await applyNetworkUpdate(payload, i18n.t('settings.toast.bondRemoved', { name: name }))) return;
		networkState = await client.call<NetworkState>('system.network.get');
	}

	async function deleteBridge(name: string) {
		if (!network) return;
		if (!await confirm(i18n.t('settings.confirm.removeBridge', { name: name }), i18n.t('settings.confirm.membersStandalone'), { confirmLabel: i18n.t('common.remove') })) return;
		const removed = (network.bridges || []).find(b => b.name === name);
		const payload: NetworkConfig = {
			interfaces: removed
				? promoteOrphanedMembers(network, { kind: 'bridge', name }, removed.members)
				: network.interfaces || [],
			dns: network.dns || [],
			bonds: network.bonds || [],
			vlans: network.vlans || [],
			bridges: (network.bridges || []).filter(b => b.name !== name),
		};
		if (!await applyNetworkUpdate(payload, i18n.t('settings.toast.bridgeRemoved', { name: name }))) return;
		networkState = await client.call<NetworkState>('system.network.get');
	}

	async function deleteVlan(parent: string, vlan_id: number) {
		if (!network) return;
		if (!await confirm(i18n.t('settings.confirm.removeVlan', { name: `${parent}.${vlan_id}` }), undefined, { confirmLabel: i18n.t('common.remove') })) return;
		const payload: NetworkConfig = {
			interfaces: network.interfaces || [],
			dns: network.dns || [],
			bonds: network.bonds || [],
			vlans: (network.vlans || []).filter(v => !(v.parent === parent && v.vlan_id === vlan_id)),
			bridges: network.bridges || [],
		};
		if (!await applyNetworkUpdate(payload, i18n.t('settings.toast.vlanRemoved', { name: `${parent}.${vlan_id}` }))) return;
		networkState = await client.call<NetworkState>('system.network.get');
	}

	async function loadNotifications() {
		try {
			notifConfig = await client.call<NotificationConfig>('notifications.config.get');
			notifLoaded = true;
		} catch { /* ignore */ }
	}

	async function saveNotifications() {
		notifSaving = true;
		await withToast(
			() => client.call('notifications.config.update', notifConfig),
			i18n.t('settings.toast.notifSaved')
		);
		notifSaving = false;
	}

	async function loadHistory() {
		notifHistoryLoading = true;
		notifHistoryError = null;
		try {
			notifHistory = await client.call<NotificationHistory>('system.notifications.history', {
				limit: 100
			});
		} catch (error) {
			// Keep the last good rows on a transient failure, but say so.
			notifHistoryError = error instanceof Error ? error.message : String(error);
		} finally {
			notifHistoryLoading = false;
		}
	}

	async function testChannel(ch: NotificationChannel) {
		// Test the saved channel by id — the engine resolves its (possibly
		// encrypted) secrets server-side, so we never send the secret back
		// (and a redacted "***" can't leak into the test).
		//
		// The attempt is recorded in the same history an alert would land in,
		// and the outcome/error is rendered inline next to this channel: a
		// generic "test failed" toast is exactly what leaves an operator
		// refreshing the history wondering whether anything was even tried.
		notifTesting = ch.id;
		notifTestResult = null;
		try {
			notifTestResult = await client.call<TestSendResult>('system.notifications.test', {
				channel_id: ch.id
			});
		} catch (error) {
			notifTestResult = {
				channel_id: ch.id,
				channel_kind: ch.type,
				target: '',
				outcome: 'failed' as DeliveryOutcome,
				error: error instanceof Error ? error.message : String(error),
				retries: 0
			};
		} finally {
			notifTesting = null;
			await loadHistory();
		}
	}

	async function testNewChannel() {
		if (!notifAddType) return;
		notifTesting = '_new';
		const payload: Record<string, unknown> = { type: notifAddType };
		if (notifAddType === 'smtp') Object.assign(payload, { host: nfHost, port: nfPort, username: nfUser, password: nfPass, from: nfFrom, to: nfTo });
		else if (notifAddType === 'telegram') Object.assign(payload, { bot_token: nfBotToken, chat_id: nfChatId });
		else if (notifAddType === 'webhook') Object.assign(payload, { url: nfUrl, headers: {}, secret: nfSecret || undefined });
		else if (notifAddType === 'ntfy') Object.assign(payload, { server_url: nfNtfyServer, topic: nfNtfyTopic, token: nfNtfyToken || undefined });
		else if (notifAddType === 'signal') Object.assign(payload, { api_url: nfSignalUrl, from_number: nfSignalFrom, to_number: nfSignalTo });
		await withToast(
			() => client.call('notifications.test', payload),
			i18n.t('settings.toast.testSent')
		);
		notifTesting = null;
	}

	function addChannel() {
		if (!notifAddType || !nfName) return;
		const id = crypto.randomUUID().slice(0, 8);
		const ch: NotificationChannel = { id, name: nfName, enabled: true, type: notifAddType };
		if (notifAddType === 'smtp') Object.assign(ch, { host: nfHost, port: nfPort, username: nfUser, password: nfPass, from: nfFrom, to: nfTo });
		else if (notifAddType === 'telegram') Object.assign(ch, { bot_token: nfBotToken, chat_id: nfChatId });
		else if (notifAddType === 'webhook') Object.assign(ch, { url: nfUrl, headers: {}, secret: nfSecret || undefined });
		else if (notifAddType === 'ntfy') Object.assign(ch, { server_url: nfNtfyServer, topic: nfNtfyTopic, token: nfNtfyToken || undefined });
		else if (notifAddType === 'signal') Object.assign(ch, { api_url: nfSignalUrl, from_number: nfSignalFrom, to_number: nfSignalTo });
		notifConfig.channels = [...notifConfig.channels, ch];
		resetNotifForm();
		saveNotifications();
	}

	function removeChannel(id: string) {
		notifConfig.channels = notifConfig.channels.filter(c => c.id !== id);
		saveNotifications();
	}

	function toggleChannel(id: string) {
		notifConfig.channels = notifConfig.channels.map(c => c.id === id ? { ...c, enabled: !c.enabled } : c);
		saveNotifications();
	}

	function resetNotifForm() {
		notifAddType = null; nfName = '';
		nfHost = ''; nfPort = 587; nfUser = ''; nfPass = ''; nfFrom = ''; nfTo = '';
		nfBotToken = ''; nfChatId = '';
		nfUrl = ''; nfSecret = '';
		nfNtfyServer = 'https://ntfy.sh'; nfNtfyTopic = ''; nfNtfyToken = '';
		nfSignalUrl = 'http://localhost:8080'; nfSignalFrom = ''; nfSignalTo = '';
	}

	async function loadTuning() {
		tuning = await client.call<TuningConfig>('system.tuning.get');
		if (tuning) {
			tNfsThreads = tuning.nfs_threads.toString();
			tNfsLeaseTime = tuning.nfs_lease_time.toString();
			tNfsGraceTime = tuning.nfs_grace_time.toString();
			tSmbMaxConnections = tuning.smb_max_connections.toString();
			tSmbDeadtime = tuning.smb_deadtime.toString();
			tSmbSocketOptions = tuning.smb_socket_options;
			tIscsiCmdsnDepth = tuning.iscsi_default_cmdsn_depth.toString();
			tIscsiLoginTimeout = tuning.iscsi_login_timeout.toString();
			tVmDirtyRatio = tuning.vm_dirty_ratio.toString();
			tVmDirtyBgRatio = tuning.vm_dirty_background_ratio.toString();
			tVmDirtyExpire = tuning.vm_dirty_expire_centisecs.toString();
			tVmDirtyWriteback = tuning.vm_dirty_writeback_centisecs.toString();
		}
	}

	async function saveTuning() {
		savingTuning = true;
		await withToast(
			() => client.call('system.tuning.update', {
				nfs_threads: parseInt(tNfsThreads) || undefined,
				nfs_lease_time: parseInt(tNfsLeaseTime) || undefined,
				nfs_grace_time: parseInt(tNfsGraceTime) || undefined,
				smb_max_connections: parseInt(tSmbMaxConnections) ?? undefined,
				smb_deadtime: parseInt(tSmbDeadtime) ?? undefined,
				smb_socket_options: tSmbSocketOptions || undefined,
				iscsi_default_cmdsn_depth: parseInt(tIscsiCmdsnDepth) || undefined,
				iscsi_login_timeout: parseInt(tIscsiLoginTimeout) || undefined,
				vm_dirty_ratio: parseInt(tVmDirtyRatio) ?? undefined,
				vm_dirty_background_ratio: parseInt(tVmDirtyBgRatio) ?? undefined,
				vm_dirty_expire_centisecs: parseInt(tVmDirtyExpire) || undefined,
				vm_dirty_writeback_centisecs: parseInt(tVmDirtyWriteback) || undefined,
			}),
			i18n.t('settings.toast.tuningApplied')
		);
		savingTuning = false;
		await loadTuning();
	}

	import PageHeader from '$lib/components/ui/page-header.svelte';
</script>
<PageHeader title={i18n.t('nav.settings')} />

<!-- v3.3 (R149): DSM-style settings workspace — a secondary rail on the left,
	     the active configuration area on the right; the six existing tabs and their
	     data-settings-section ids are unchanged, only their layout is. -->
<div class="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)] md:items-start" data-settings-workspace>
	<nav aria-label={i18n.t('nav.settings')} class="h-fit rounded-xl border border-border/70 bg-card p-2 shadow-[var(--raised-shadow)] max-md:overflow-x-auto">
		<ul class="flex flex-wrap gap-1 md:flex-col md:flex-nowrap md:gap-0.5">
				<li>
					<button
						type="button"
						aria-current={activeTab === 'general' ? 'page' : undefined}
						onclick={() => switchTab('general')}
						class="flex w-auto shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors md:w-full {activeTab === 'general'
							? 'bg-accent font-medium text-foreground'
							: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}">
						{i18n.t('settings.tab.general')}
					</button>
				</li>
				<li>
					<button
						type="button"
						aria-current={activeTab === 'directory' ? 'page' : undefined}
						onclick={() => switchTab('directory')}
						class="flex w-auto shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors md:w-full {activeTab === 'directory'
							? 'bg-accent font-medium text-foreground'
							: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}">
						{i18n.t('settings.tab.directory')}
					</button>
				</li>
				<li>
					<button
						type="button"
						aria-current={activeTab === 'network' ? 'page' : undefined}
						onclick={() => switchTab('network')}
						class="flex w-auto shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors md:w-full {activeTab === 'network'
							? 'bg-accent font-medium text-foreground'
							: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}">
						{i18n.t('settings.tab.network')}
					</button>
				</li>
				{#if canManageNotifications}
				<li>
					<button
						type="button"
						aria-current={activeTab === 'notifications' ? 'page' : undefined}
						onclick={() => switchTab('notifications')}
						class="flex w-auto shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors md:w-full {activeTab === 'notifications'
							? 'bg-accent font-medium text-foreground'
							: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}">
						{i18n.t('settings.tab.notifications')}
					</button>
				</li>
				{/if}
				<li>
					<button
						type="button"
						aria-current={activeTab === 'tuning' ? 'page' : undefined}
						onclick={() => switchTab('tuning')}
						class="flex w-auto shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors md:w-full {activeTab === 'tuning'
							? 'bg-accent font-medium text-foreground'
							: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}">
						{i18n.t('settings.tab.tuning')}
					</button>
				</li>
				<li>
					<button
						type="button"
						aria-current={activeTab === 'metrics' ? 'page' : undefined}
						onclick={() => switchTab('metrics')}
						class="flex w-auto shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors md:w-full {activeTab === 'metrics'
							? 'bg-accent font-medium text-foreground'
							: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}">
						{i18n.t('settings.tab.metrics')}
					</button>
				</li>
		</ul>
	</nav>
	<div class="min-w-0">
{#if activeTab === 'general'}
	<div data-settings-section="webui-listeners">
		<WebuiListeners />
	</div>

	{#if !settings}
		<p class="text-muted-foreground">{i18n.t('settings.loading')}</p>
	{:else}
		<div class="grid grid-cols-1 gap-6 xl:grid-cols-2">

			<!-- Left column -->
			<div class="flex flex-col gap-6">

				<!-- System -->
				<section class="rounded-lg border border-border p-5" data-settings-section="general.system">
					<h2 class="mb-4 text-base font-semibold">{i18n.t('settings.system.title')}</h2>

					<div data-visual-volatile class="mb-4 flex items-center justify-between">
						<span class="text-sm text-muted-foreground">{i18n.t('settings.hostname')}</span>
						<span class="text-sm font-medium font-mono">{info?.hostname ?? '—'}</span>
					</div>

					<div data-visual-volatile class="flex gap-2">
						<input
							id="hostname"
							type="text"
							bind:value={hostnameInput}
							class="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
							placeholder="atnas"
						/>
						<Button size="sm" onclick={saveHostname} disabled={savingHostname}>
							{savingHostname ? i18n.t('settings.saving') : i18n.t('common.apply')}
						</Button>
					</div>
				</section>

				<!-- Date & Time -->
				<!-- One model: every control here saves itself. There is no Save
				     button, and the hint says so, because this section used to be
				     the page's worst offender (three instant controls beside an
				     Apply-only timezone select). -->
				<section class="rounded-lg border border-border p-5" data-settings-section="general.datetime">
					<h2 class="mb-1 text-base font-semibold">{i18n.t('settings.dateTime')}</h2>
					<p class="mb-4 text-xs text-muted-foreground">{i18n.t('settings.save.instantHint')}</p>

					<div class="mb-3 flex items-center justify-between">
						<span class="text-sm text-muted-foreground">{i18n.t('settings.ntpSync')}</span>
						<div class="flex items-center gap-1.5">
							<span class="inline-block h-2 w-2 rounded-full {info?.ntp_synced ? 'bg-success' : 'bg-warning'}"></span>
							<span class="text-sm">{info?.ntp_synced ? i18n.t('settings.synchronized') : i18n.t('settings.notSynchronized')}</span>
						</div>
					</div>

					<div class="mb-3 flex items-center justify-between">
						<span class="text-sm text-muted-foreground">{i18n.t('settings.activeTimezone')}</span>
						<span class="text-sm font-medium font-mono">{info?.timezone ?? '—'}</span>
					</div>

					<div class="mb-4 flex items-center justify-between gap-3">
						<span class="text-sm text-muted-foreground">{i18n.t('settings.clockFormat')}</span>
						<div class="flex items-center gap-2">
							<div class="flex rounded-md border border-border text-xs">
								<button
									onclick={() => saveClock24h(true)}
									class="rounded-l-md px-3 py-1 font-medium transition-colors {settings.clock_24h ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
								>24h</button>
								<button
									onclick={() => saveClock24h(false)}
									class="rounded-r-md px-3 py-1 font-medium transition-colors {!settings.clock_24h ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
								>AM/PM</button>
							</div>
							<SaveIndicator class="min-w-20" status={saveStateOf('clock24').status} />
						</div>
					</div>

					<div class="mb-4 flex items-center justify-between gap-3">
						<span class="text-sm text-muted-foreground">{i18n.t('settings.tempUnit')}</span>
						<div class="flex items-center gap-2">
							<div class="flex rounded-md border border-border text-xs">
								<button
									onclick={() => saveTempUnit('celsius')}
									class="rounded-l-md px-3 py-1 font-medium transition-colors {settings.temp_unit !== 'fahrenheit' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
								>°C</button>
								<button
									onclick={() => saveTempUnit('fahrenheit')}
									class="rounded-r-md px-3 py-1 font-medium transition-colors {settings.temp_unit === 'fahrenheit' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
								>°F</button>
							</div>
							<SaveIndicator class="min-w-20" status={saveStateOf('tempUnit').status} />
						</div>
					</div>

					<div class="mb-4 flex items-center justify-between gap-3">
						<label for="smart-poll" class="text-sm text-muted-foreground" title={i18n.t('settings.smartPoll.help')}>{i18n.t('settings.smartPoll.label')}</label>
						<div class="flex items-center gap-2">
							<select
								id="smart-poll"
								value={settings.smart_poll_minutes ?? 5}
								onchange={(e) => saveSmartPoll(Number(e.currentTarget.value))}
								class="rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
							>
								{#each [...new Set([1, 5, 15, 30, 60, settings.smart_poll_minutes ?? 5])].sort((a, b) => a - b) as m (m)}
									<option value={m}>{i18n.t('settings.smartPoll.minutes', { count: m })}</option>
								{/each}
							</select>
							<SaveIndicator class="min-w-20" status={saveStateOf('smartPoll').status} />
						</div>
					</div>

					<div class="flex items-center gap-2">
						<!-- #timezone had no accessible name at all (axe: critical unnamed
						     select). Named here rather than with a new visible label: adding
						     visible text to /settings would re-baseline the visual gate for a
						     wording change, and the surrounding "Time zone" context is the
						     next thing to design properly. -->
						<select
							id="timezone"
							aria-label={i18n.t('settings.timezone')}
							value={settings.timezone}
							onchange={(e) => saveTimezone(e.currentTarget.value)}
							class="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
						>
							{#each timezones as tz}
								<option value={tz}>{tz}</option>
							{/each}
						</select>
						<SaveIndicator class="min-w-20" status={saveStateOf('timezone').status} />
					</div>
				</section>

				<section class="rounded-lg border border-border p-5" data-settings-section="general.motd">
					<h2 class="mb-2 text-base font-semibold">{i18n.t('settings.motd.title')}</h2>
					<label for="dashboard-motd" class="text-sm font-medium">{i18n.t('settings.motd.label')}</label>
					<p id="dashboard-motd-help" class="mb-4 mt-1 text-sm text-muted-foreground">{i18n.t('settings.motd.help')}</p>
					<textarea
						id="dashboard-motd"
						bind:value={settings.dashboard_motd}
						aria-describedby="dashboard-motd-help dashboard-motd-count"
						aria-invalid={unicodeLength(settings.dashboard_motd) > 500}
						rows="3"
						placeholder={i18n.t('settings.motd.placeholder')}
						class="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
					></textarea>
					<div class="mt-3 flex items-center justify-between gap-3">
						<span id="dashboard-motd-count" class="text-xs {unicodeLength(settings.dashboard_motd) > 500 ? 'text-destructive-foreground' : 'text-muted-foreground'}">{i18n.t('settings.motd.count', { count: unicodeLength(settings.dashboard_motd) })}</span>
						<Button size="sm" onclick={saveDashboardMotd} disabled={savingDashboardMotd || unicodeLength(settings.dashboard_motd) > 500}>
							{savingDashboardMotd ? i18n.t('settings.motd.saving') : i18n.t('settings.motd.save')}
						</Button>
					</div>
				</section>

				<!-- Custom configuration -->
				<section class="rounded-lg border border-border p-5" data-settings-section="general.custom">
					<h2 class="mb-2 text-base font-semibold">{i18n.t('settings.custom.title')} <span class="ml-1 align-middle text-xs font-normal text-muted-foreground">{i18n.t('settings.custom.advanced')}</span></h2>
					<p class="mb-4 text-sm text-muted-foreground">
						{i18n.t('settings.custom.help1')} <code class="rounded bg-muted px-1 py-0.5 text-xs">/etc/nixos/custom.nix</code> {i18n.t('settings.custom.help2')} <code class="break-all rounded bg-muted px-1 py-0.5 text-xs">nixos-rebuild switch --flake /etc/nixos#atnas</code>{i18n.t('settings.custom.help3')} <code class="rounded bg-muted px-1 py-0.5 text-xs">lib.mkForce</code> {i18n.t('settings.custom.help4')}
					</p>
					{#if !customConfigLoaded}
						<p class="text-xs text-muted-foreground">{i18n.t('settings.custom.loading')}</p>
					{:else if customConfigError}
						<p class="text-xs text-muted-foreground italic">
							{i18n.t('settings.custom.error')}
						</p>
					{:else if customConfig?.exists}
						<pre class="max-h-80 overflow-auto rounded-md border border-border bg-secondary/20 p-3 font-mono text-xs whitespace-pre">{customConfig.content}</pre>
					{:else}
						<p class="text-xs text-muted-foreground italic">
							{i18n.t('settings.custom.missingNotCreated')} <code class="rounded bg-muted px-1 py-0.5">custom.nix</code> {i18n.t('settings.custom.missingCreate')} <code class="rounded bg-muted px-1 py-0.5">cp custom.nix.example custom.nix</code>{i18n.t('settings.custom.missingAfter')}
						</p>
					{/if}
					<div class="mt-3">
						<a
							href={`/terminal?cmd=${encodeURIComponent('cd /etc/nixos')}`}
							class="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted"
						>
							{i18n.t('settings.custom.openTerminal', { path: '/etc/nixos' })}
						</a>
					</div>
				</section>


			</div>

			<!-- Right column -->
			<div class="flex flex-col gap-6">

			<!-- Log Level -->
			<section class="rounded-lg border border-border p-5" data-settings-section="general.log">
				<h2 class="mb-4 text-base font-semibold">{i18n.t('settings.log.title')}</h2>

				<div class="mb-3 flex flex-wrap gap-2">
					{#each logPresets as preset}
						<button
							onclick={() => logFilter = preset.value}
							class="rounded-md border px-3 py-1 text-xs transition-colors
								{logFilter === preset.value
									? 'border-primary bg-primary text-primary-foreground'
									: 'border-border text-muted-foreground hover:bg-accent'}"
						>{i18n.t(preset.label)}</button>
					{/each}
				</div>

				<div class="mb-3">
					<input
						type="text"
						bind:value={logFilter}
						class="w-full rounded-md border border-input bg-background px-3 py-1.5 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-ring"
						placeholder="atnas_engine=debug,atnas_system=trace"
					/>
					<span class="mt-1 block text-xs text-muted-foreground">
						{i18n.t('settings.log.helpBefore')} <a href="https://docs.rs/tracing-subscriber/latest/tracing_subscriber/filter/struct.EnvFilter.html" target="_blank" class="text-info-foreground underline decoration-1 underline-offset-2">tracing EnvFilter</a> {i18n.t('settings.log.helpAfter')}
					</span>
				</div>

				<Button size="sm" onclick={applyLogLevel} disabled={savingLog || !logFilter.trim()}>
					{savingLog ? i18n.t('settings.applying') : i18n.t('common.apply')}
				</Button>
			</section>

			<!-- Usage telemetry -->
			<section class="rounded-lg border border-border p-5" data-settings-section="general.telemetry">
				<h2 class="mb-2 text-base font-semibold">{i18n.t('settings.telemetry.title')}</h2>
				<p class="mb-2 text-sm text-muted-foreground">
					{i18n.t('settings.telemetry.help1')} <strong>{i18n.t('settings.telemetry.off')}</strong> {i18n.t('settings.telemetry.help2')}
				</p>
				<p class="mb-4 text-xs text-muted-foreground">{i18n.t('settings.save.instantHint')}</p>

				<div class="mb-4 flex items-center gap-2">
					<label class="flex items-center gap-2 text-sm cursor-pointer">
						<input
							type="checkbox"
							checked={settings.telemetry_enabled}
							onchange={(e) => saveTelemetry(e.currentTarget.checked)}
							class="rounded border-input"
						/>
						<span class="font-medium">{i18n.t('settings.telemetry.enable')}</span>
					</label>
					<SaveIndicator class="min-w-20" status={saveStateOf('telemetry').status} />
				</div>

				<Button size="sm" onclick={sendTelemetry} disabled={sendingTelemetry || !settings.telemetry_enabled}>
					{sendingTelemetry ? i18n.t('settings.telemetry.sending') : i18n.t('settings.telemetry.sendNow')}
				</Button>
			</section>

			<!-- Appearance -->
			<section class="rounded-lg border border-border p-5" data-settings-section="general.appearance">
				<h2 class="mb-2 text-base font-semibold">{i18n.t('settings.appearance')}</h2>
				<p class="mb-4 text-xs text-muted-foreground">{i18n.t('settings.save.instantHint')}</p>

				<div class="mb-5">
					<span class="block text-sm font-medium">{i18n.t('settings.language')}</span>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('settings.languageHelp')}</p>
					<div class="mt-3 flex flex-wrap gap-2">
						{#each LOCALES as l (l.id)}
							<Button
								size="sm"
								variant={i18n.locale === l.id ? 'default' : 'secondary'}
								aria-pressed={i18n.locale === l.id}
								onclick={() => i18n.set(l.id)}
							>
								{l.native}
							</Button>
						{/each}
					</div>
				</div>
				<label class="flex items-center gap-2 text-sm">
					<input
						type="checkbox"
						checked={!uiPrefs.logoHidden}
						onchange={(e) => uiPrefs.setLogoHidden(!(e.currentTarget as HTMLInputElement).checked)}
					/>
					{i18n.t('settings.showLogo')}
				</label>
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('settings.logoHelp')}</p>

				<fieldset class="mt-5">
					<legend class="text-sm font-medium">{i18n.t('settings.navStyle.title')}</legend>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('settings.navStyle.help')}</p>
					<div class="mt-3 grid max-w-2xl grid-cols-1 gap-3 sm:grid-cols-3">
						<label class="cursor-pointer rounded-lg border p-3 transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background {uiPrefs.menuStyle === 'classic' ? 'border-ring/60 bg-ring/10' : 'border-border hover:bg-accent/40'}">
							<input
								type="radio"
								name="navigation-style"
								value="classic"
								checked={uiPrefs.menuStyle === 'classic'}
								onchange={() => uiPrefs.setMenuStyle('classic')}
								class="sr-only"
							/>
							<span class="block text-sm font-medium">{i18n.t('settings.navStyle.classic')}</span>
							<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('settings.navStyle.classicHelp')}</span>
						</label>
						<label class="cursor-pointer rounded-lg border p-3 transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background {uiPrefs.menuStyle === 'icons' ? 'border-ring/60 bg-ring/10' : 'border-border hover:bg-accent/40'}">
							<input
								type="radio"
								name="navigation-style"
								value="icons"
								checked={uiPrefs.menuStyle === 'icons'}
								onchange={() => uiPrefs.setMenuStyle('icons')}
								class="sr-only"
							/>
							<span class="block text-sm font-medium">{i18n.t('settings.navStyle.icons')}</span>
							<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('settings.navStyle.iconsHelp')}</span>
						</label>
						<label class="cursor-pointer rounded-lg border p-3 transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background {uiPrefs.menuStyle === 'launcher' ? 'border-ring/60 bg-ring/10' : 'border-border hover:bg-accent/40'}">
							<input
								type="radio"
								name="navigation-style"
								value="launcher"
								checked={uiPrefs.menuStyle === 'launcher'}
								onchange={() => uiPrefs.setMenuStyle('launcher')}
								class="sr-only"
							/>
							<span class="block text-sm font-medium">{i18n.t('settings.navStyle.launcher')}</span>
							<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('settings.navStyle.launcherHelp')}</span>
						</label>
					</div>
				</fieldset>
			</section>


			</div>
		</div>
	{/if}


{:else if activeTab === 'directory'}

	<div class="max-w-5xl">
		<!-- Directory (Active Directory) -->
		<section class="rounded-lg border border-border p-5" data-settings-section="directory">
			<h2 class="mb-4 text-base font-semibold">{i18n.t('settings.directory.title')} <span class="ml-1 align-middle text-xs font-normal text-warning-foreground">{i18n.t('settings.directory.experimental')}</span></h2>

			{#if domain.loading || dc.loading}
				<p class="text-sm text-muted-foreground">{i18n.t('settings.loading')}</p>
			{:else if dc.status?.hosting}
				<DcPanel />
			{:else if domain.status?.joined}
				<div class="mb-3 flex items-center justify-between">
					<span class="text-sm text-muted-foreground">{i18n.t('settings.directory.realm')}</span>
					<span class="text-sm font-medium font-mono">{domain.status.realm ?? '—'}</span>
				</div>
				<div class="mb-4 flex items-center justify-between">
					<span class="text-sm text-muted-foreground">{i18n.t('settings.directory.workgroup')}</span>
					<span class="text-sm font-medium font-mono">{domain.status.workgroup ?? '—'}</span>
				</div>

				<div class="mb-4 flex flex-wrap gap-1.5">
					<Badge
						variant={domain.status.trust_ok ? 'default' : domain.status.trust_ok === false ? 'destructive' : 'secondary'}
						class="text-xs"
					>{i18n.t('settings.directory.trust', { state: domain.status.trust_ok ? i18n.t('settings.directory.ok') : domain.status.trust_ok === false ? i18n.t('settings.directory.broken') : i18n.t('settings.directory.unknown') })}</Badge>
					<Badge
						variant={domain.status.dc_reachable ? 'default' : domain.status.dc_reachable === false ? 'destructive' : 'secondary'}
						class="text-xs"
					>{i18n.t('settings.directory.dc', { state: domain.status.dc_reachable ? i18n.t('settings.directory.reachable') : domain.status.dc_reachable === false ? i18n.t('settings.directory.unreachable') : i18n.t('settings.directory.unknown') })}</Badge>
					<Badge
						variant="outline"
						class="text-xs {Math.abs(domain.status.clock_skew_seconds ?? 0) > 120 ? 'border-warning/40 bg-warning/10 text-warning-foreground' : ''}"
					>{i18n.t('settings.directory.clockSkew', { seconds: domain.status.clock_skew_seconds ?? 0 })}</Badge>
				</div>

				{#if !domainLeaveOpen}
					<Button size="sm" variant="destructive" onclick={() => domainLeaveOpen = true}>{i18n.t('settings.directory.leaveDomain')}</Button>
				{:else}
					<div class="space-y-3 rounded-md border border-border p-3">
						<div class="flex w-fit rounded-md border border-border text-xs">
							<button
								onclick={() => domainLeaveForce = false}
								class="rounded-l-md px-3 py-1 font-medium transition-colors {!domainLeaveForce ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
							>{i18n.t('settings.directory.withCredentials')}</button>
							<button
								onclick={() => domainLeaveForce = true}
								class="rounded-r-md px-3 py-1 font-medium transition-colors {domainLeaveForce ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
							>{i18n.t('settings.directory.forceLocal')}</button>
						</div>
						{#if !domainLeaveForce}
							<div>
								<label for="domain-leave-user" class="text-xs text-muted-foreground">{i18n.t('login.username')}</label>
								<input
									id="domain-leave-user"
									type="text"
									bind:value={domainLeaveUsername}
									placeholder="Administrator"
									class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
								/>
							</div>
							<div>
								<label for="domain-leave-pass" class="text-xs text-muted-foreground">{i18n.t('login.password')}</label>
								<input
									id="domain-leave-pass"
									type="password"
									bind:value={domainLeavePassword}
									class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
								/>
							</div>
						{:else}
							<p class="text-xs text-warning-foreground">{i18n.t('settings.directory.localOnlyLeave')}</p>
						{/if}
						<div class="flex gap-2">
							<Button size="sm" variant="destructive" onclick={domainLeaveConfirmed}>{i18n.t('settings.directory.confirmLeave')}</Button>
							<Button size="sm" variant="secondary" onclick={() => { domainLeaveOpen = false; domainLeaveForce = false; domainLeaveUsername = ''; domainLeavePassword = ''; }}>{i18n.t('common.cancel')}</Button>
						</div>
					</div>
				{/if}
			{:else}
				<div class="grid grid-cols-1 gap-8 lg:grid-cols-2">
				<div>
				<h3 class="mb-3 text-sm font-semibold">{i18n.t('settings.directory.joinTitle')}</h3>
				<div class="mb-3">
					<label for="domain-realm" class="text-sm text-muted-foreground">{i18n.t('settings.directory.realm')} {#if !domain.realm && domainJoinTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('settings.required')}</span>{/if}</label>
					<input
						id="domain-realm"
						type="text"
						bind:value={domain.realm}
						placeholder="corp.example.com"
						class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring {requiredFieldCls(!domain.realm, domainJoinTried)}"
					/>
				</div>
				<div class="mb-3">
					<label for="domain-username" class="text-sm text-muted-foreground">{i18n.t('login.username')} {#if !domain.username && domainJoinTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('settings.required')}</span>{/if}</label>
					<input
						id="domain-username"
						type="text"
						bind:value={domain.username}
						placeholder="Administrator"
						class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring {requiredFieldCls(!domain.username, domainJoinTried)}"
					/>
				</div>
				<div class="mb-3">
					<label for="domain-password" class="text-sm text-muted-foreground">{i18n.t('login.password')} {#if !domain.password && domainJoinTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('settings.required')}</span>{/if}</label>
					<input
						id="domain-password"
						type="password"
						bind:value={domain.password}
						class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring {requiredFieldCls(!domain.password, domainJoinTried)}"
					/>
				</div>

				<button
					type="button"
					onclick={() => domainAdvanced = !domainAdvanced}
					class="mb-3 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
				>
					{#if domainAdvanced}<ChevronDown class="h-3 w-3" />{:else}<ChevronRight class="h-3 w-3" />{/if}
					{i18n.t('settings.directory.advanced')}
				</button>
				{#if domainAdvanced}
					<div class="mb-3">
						<label for="domain-ou" class="text-sm text-muted-foreground">{i18n.t('settings.directory.ou')}</label>
						<input
							id="domain-ou"
							type="text"
							bind:value={domain.ou}
							placeholder="OU=Servers,DC=corp,DC=example,DC=com"
							class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-ring"
						/>
					</div>
				{/if}

				<Button size="sm" onclick={domainJoinGuarded} disabled={domain.joining}>
					{domain.joining ? i18n.t('settings.directory.joining') : i18n.t('settings.directory.join')}
				</Button>

				</div>
				<div class="lg:border-l lg:border-border lg:pl-8">
				<h3 class="mb-3 text-sm font-semibold">{i18n.t('settings.directory.hostTitle')}</h3>
				<p class="mb-3 text-sm text-muted-foreground">
					{i18n.t('settings.directory.hostHelp')}
				</p>
				<div class="mb-4 rounded border border-warning/50 bg-warning/15 px-3 py-2 text-xs text-warning-foreground">
					{i18n.t('settings.directory.provisionWarning')}
				</div>
				<div class="mb-3">
					<label for="dc-realm" class="text-sm text-muted-foreground">{i18n.t('settings.directory.realm')} {#if !dc.realm && dcProvisionTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('settings.required')}</span>{/if}</label>
					<input
						id="dc-realm"
						type="text"
						bind:value={dc.realm}
						placeholder="ad.example.lan"
						class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring {requiredFieldCls(!dc.realm, dcProvisionTried)}"
					/>
				</div>
				<div class="mb-3">
					<label for="dc-admin-password" class="text-sm text-muted-foreground">{i18n.t('settings.directory.adminPassword')} {#if !dc.adminPassword && dcProvisionTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('settings.required')}</span>{/if}</label>
					<input
						id="dc-admin-password"
						type="password"
						bind:value={dc.adminPassword}
						class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring {requiredFieldCls(!dc.adminPassword, dcProvisionTried)}"
					/>
				</div>
				<div class="mb-3">
					<label for="dc-dns-forwarder" class="text-sm text-muted-foreground">{i18n.t('settings.directory.dnsForwarder')}</label>
					<input
						id="dc-dns-forwarder"
						type="text"
						bind:value={dc.dnsForwarder}
						placeholder={i18n.t('settings.directory.dnsForwarderPlaceholder')}
						class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
					/>
				</div>
				<Button size="sm" onclick={dcProvisionGuarded} disabled={dc.provisioning}>
					{dc.provisioning ? i18n.t('settings.directory.provisioning') : i18n.t('settings.directory.host')}
				</Button>
				</div>
				</div>
			{/if}
		</section>
	</div>

{:else if activeTab === 'network'}

	<div class="grid grid-cols-1 gap-6 xl:grid-cols-2">
		<!-- Left column: Interfaces + Advanced -->
		<div class="space-y-6">
		<!-- Interface list — click to configure -->
		<section class="rounded-lg border border-border p-5" data-settings-section="network.interfaces">
			<h2 class="mb-4 text-base font-semibold">{i18n.t('settings.network.interfaces')}</h2>
			{#if !networkState}
				<p class="text-sm text-muted-foreground">{i18n.t('settings.loading')}</p>
			{:else if networkState.interfaces.length === 0}
				<p class="text-sm text-muted-foreground">{i18n.t('settings.network.noInterfaces')}</p>
			{:else}
				<div class="space-y-2">
					{#each networkState.interfaces as iface}
						{@const isConfigured = network?.interfaces?.some((i: {name: string}) => i.name === iface.name)}
						{@const isSelected = selectedIface === iface.name}
						<div>
							<button
								class="w-full text-left flex items-center gap-4 rounded-lg border px-4 py-3 transition-colors
									{isSelected ? 'border-primary bg-primary/10' : isConfigured ? 'border-primary/50 bg-primary/5' : 'border-border hover:bg-muted/30'}"
								onclick={() => selectInterface(iface.name)}
							>
								<div class="flex-1 min-w-0">
									<div class="flex items-center gap-2">
										<span class="font-mono text-sm font-medium">{iface.name}</span>
										<Badge variant={iface.up ? 'default' : 'secondary'} class="text-xs">{iface.up ? i18n.t('settings.network.up') : i18n.t('settings.network.down')}</Badge>
										<Badge variant="outline" class="text-xs">{iface.kind}</Badge>
										{#if iface.vf_of != null}<Badge variant="secondary" class="text-xs">{i18n.t('settings.network.vfOf', { index: iface.vf_index ?? 0, total: iface.vf_of ?? 0 })}</Badge>{/if}
										{#if (iface.sriov_num_vfs ?? 0) > 0}<Badge variant="secondary" class="text-xs">{i18n.t('settings.network.vfCount', { count: iface.sriov_num_vfs ?? 0 })}</Badge>{/if}
										{#if isConfigured}<Badge variant="outline" class="text-xs">{i18n.t('settings.network.configured')}</Badge>{/if}
									</div>
									{#if iface.ipv4_addresses.length > 0 || iface.ipv6_addresses.length > 0}
										<div class="mt-0.5 font-mono text-xs text-muted-foreground">{[...iface.ipv4_addresses, ...iface.ipv6_addresses].join(', ')}</div>
									{/if}
									<div class="mt-0.5 text-xs text-muted-foreground">{iface.mac} · MTU {iface.mtu}</div>
								</div>
								{#if iface.speed_mbps}
									<span class="text-xs text-muted-foreground">{iface.speed_mbps >= 1000 ? `${iface.speed_mbps / 1000}G` : `${iface.speed_mbps}M`}</span>
								{/if}
							</button>

							<!-- Inline config when selected -->
							{#if isSelected}
								<div class="mt-2 rounded-lg border border-border bg-secondary/20 p-4 space-y-4">
									{#if iface.kind === 'infiniband'}
										<p class="text-xs text-muted-foreground">
											{i18n.t('settings.network.infiniband')}
										</p>
									{/if}
									<!-- IPv4 -->
									<div>
										<div class="mb-2 text-sm font-medium">IPv4</div>
										<div class="flex w-fit rounded-md border border-border text-sm mb-3">
											<button onclick={() => { netDhcp = true; netChanged = true; }} class="rounded-l-md px-3 py-1 font-medium transition-colors {netDhcp ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}">DHCP</button>
											<button onclick={() => { netDhcp = false; netChanged = true; }} class="rounded-r-md px-3 py-1 font-medium transition-colors {!netDhcp ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}">{i18n.t('settings.network.static')}</button>
										</div>
										{#if !netDhcp}
											<div class="space-y-1">
												{#each netIpv4Addrs as addr, i}
													<div>
														<div class="flex items-center gap-2">
															<input
																bind:value={netIpv4Addrs[i]}
																placeholder="192.168.1.100/24"
																oninput={() => netChanged = true}
																class="flex-1 rounded-md border bg-background px-2 py-1 font-mono text-sm {netIpv4AddrErrors[i] ? 'border-destructive' : 'border-input'}"
															/>
															{#if netIpv4Addrs.length > 1}
																<button onclick={() => { netIpv4Addrs = netIpv4Addrs.filter((_, j) => j !== i); netChanged = true; }} class="text-xs text-muted-foreground hover:text-foreground">x</button>
															{/if}
														</div>
														{#if netIpv4AddrErrors[i]}
															<p class="mt-0.5 text-xs text-destructive-foreground">{netIpv4AddrErrors[i]}</p>
														{/if}
													</div>
												{/each}
												<button onclick={() => { netIpv4Addrs = [...netIpv4Addrs, '']; }} class="text-xs text-primary hover:underline">{i18n.t('settings.network.addAddress')}</button>
											</div>
											<div class="mt-2">
												<label for="net-gateway" class="text-xs text-muted-foreground">{i18n.t('settings.network.gateway')}</label>
												<input
													id="net-gateway"
													bind:value={netGateway}
													placeholder="192.168.1.1"
													oninput={() => netChanged = true}
													class="mt-1 w-full rounded-md border bg-background px-2 py-1 font-mono text-sm {netGatewayError ? 'border-destructive' : 'border-input'}"
												/>
												{#if netGatewayError}
													<p class="mt-0.5 text-xs text-destructive-foreground">{netGatewayError}</p>
												{/if}
											</div>
										{/if}
									</div>

									<!-- IPv6 -->
									<div>
										<div class="mb-2 text-sm font-medium">IPv6</div>
										<div class="flex w-fit rounded-md border border-border text-xs mb-3">
											{#each ['slaac', 'dhcp', 'static', 'disabled'] as m}
												<button onclick={() => { netIpv6Method = m as typeof netIpv6Method; netChanged = true; }}
													class="px-3 py-1 font-medium transition-colors first:rounded-l-md last:rounded-r-md {netIpv6Method === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
												>{m === 'slaac' ? 'SLAAC' : m === 'dhcp' ? 'DHCPv6' : m === 'static' ? i18n.t('settings.network.static') : i18n.t('settings.network.off')}</button>
											{/each}
										</div>
										{#if netIpv6Method === 'static'}
											<div class="space-y-1">
												{#each netIpv6Addrs as addr, i}
													<div>
														<div class="flex items-center gap-2">
															<input
																bind:value={netIpv6Addrs[i]}
																placeholder="fd00::1/64"
																oninput={() => netChanged = true}
																class="flex-1 rounded-md border bg-background px-2 py-1 font-mono text-sm {netIpv6AddrErrors[i] ? 'border-destructive' : 'border-input'}"
															/>
															{#if netIpv6Addrs.length > 1}
																<button onclick={() => { netIpv6Addrs = netIpv6Addrs.filter((_, j) => j !== i); netChanged = true; }} class="text-xs text-muted-foreground hover:text-foreground">x</button>
															{/if}
														</div>
														{#if netIpv6AddrErrors[i]}
															<p class="mt-0.5 text-xs text-destructive-foreground">{netIpv6AddrErrors[i]}</p>
														{/if}
													</div>
												{/each}
												<button onclick={() => { netIpv6Addrs = [...netIpv6Addrs, '']; }} class="text-xs text-primary hover:underline">{i18n.t('settings.network.addAddress')}</button>
											</div>
											<div class="mt-2">
												<label for="net-ipv6-gw" class="text-xs text-muted-foreground">{i18n.t('settings.network.gateway')}</label>
												<input
													id="net-ipv6-gw"
													bind:value={netIpv6Gateway}
													placeholder="fd00::1"
													oninput={() => netChanged = true}
													class="mt-1 w-full rounded-md border bg-background px-2 py-1 font-mono text-sm {netIpv6GatewayError ? 'border-destructive' : 'border-input'}"
												/>
												{#if netIpv6GatewayError}
													<p class="mt-0.5 text-xs text-destructive-foreground">{netIpv6GatewayError}</p>
												{/if}
											</div>
										{/if}
									</div>

									<!-- MTU -->
									{#if selectedIface && liveKind(selectedIface) === 'bridge'}
										<DhcpRelayEditor bind:value={netDhcpRelay} {networkState} bridgeName={selectedIface} onchange={() => netChanged = true} />
									{/if}

									<div>
										<label for="net-mtu" class="text-xs text-muted-foreground">MTU</label>
										<input id="net-mtu" type="number" min="68" max="65535" bind:value={netMtu} placeholder={i18n.t('settings.network.mtuPlaceholder')} oninput={() => netChanged = true} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 font-mono text-sm" />
										<p class="mt-1 text-xs text-muted-foreground">{i18n.t('settings.network.mtuHelp')}</p>
									</div>

									<!-- SR-IOV (shown only on capable PFs) -->
									{#if (networkState?.interfaces.find(i => i.name === selectedIface)?.sriov_total_vfs ?? 0) > 0}
										{@const sriovMax = networkState?.interfaces.find(i => i.name === selectedIface)?.sriov_total_vfs}
										<div>
											<label for="net-sriov" class="text-xs text-muted-foreground">{i18n.t('settings.network.sriov', { max: sriovMax ?? 0 })}</label>
											<input id="net-sriov" type="number" min="0" max={sriovMax} bind:value={netSriovVfs} placeholder={i18n.t('settings.network.sriovPlaceholder')} oninput={() => netChanged = true} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 font-mono text-sm" />
											<p class="mt-1 text-xs text-muted-foreground">
												{i18n.t('settings.network.sriovHelp')}
											</p>

											<!-- Per-VF properties (#614 follow-up): VLAN / MAC / trust / spoof checking -->
											{#if parseMtu(netSriovVfs) != null && parseMtu(netSriovVfs)! > 0}
												{@const vfCount = parseMtu(netSriovVfs)!}
												<div class="mt-3">
													<span class="text-xs text-muted-foreground">{i18n.t('settings.network.perVf')}</span>
													{#each netVfRows as row, ri}
														<div class="mt-1 flex flex-wrap items-center gap-2 rounded bg-secondary/40 px-2 py-1.5 text-xs">
															<span class="font-mono">VF</span>
															<input type="number" min="0" max={vfCount - 1} bind:value={row.index} oninput={() => netChanged = true} class="w-14 rounded-md border border-input bg-background px-1 py-0.5 font-mono" />
															<input type="number" min="1" max="4094" bind:value={row.vlan} placeholder="VLAN" oninput={() => netChanged = true} class="w-20 rounded-md border border-input bg-background px-1 py-0.5 font-mono" />
															<input bind:value={row.mac} placeholder={i18n.t('settings.network.macOptional')} oninput={() => netChanged = true} class="w-40 rounded-md border border-input bg-background px-1 py-0.5 font-mono" />
															<label class="flex items-center gap-1">{i18n.t('settings.network.trust')}
																<select bind:value={row.trust} onchange={() => netChanged = true} class="rounded-md border border-input bg-background px-1 py-0.5">
																	<option value="">{i18n.t('settings.network.optDefault')}</option>
																	<option value="true">{i18n.t('settings.network.optOn')}</option>
																	<option value="false">{i18n.t('settings.network.optOff')}</option>
																</select>
															</label>
															<label class="flex items-center gap-1">{i18n.t('settings.network.spoofCheck')}
																<select bind:value={row.spoofCheck} onchange={() => netChanged = true} class="rounded-md border border-input bg-background px-1 py-0.5">
																	<option value="">{i18n.t('settings.network.optDefault')}</option>
																	<option value="true">{i18n.t('settings.network.optOn')}</option>
																	<option value="false">{i18n.t('settings.network.optOff')}</option>
																</select>
															</label>
															<Button variant="ghost" size="xs" onclick={() => { netVfRows.splice(ri, 1); netChanged = true; }}>✕</Button>
														</div>
													{/each}
													<Button variant="outline" size="xs" class="mt-2" onclick={() => {
														const used = new Set(netVfRows.map(r => r.index));
														let next = 0;
														while (used.has(next) && next < vfCount) next++;
														netVfRows.push({ index: next, vlan: '', mac: '', trust: '', spoofCheck: '' });
														netChanged = true;
													}} disabled={netVfRows.length >= vfCount}>{i18n.t('settings.network.addVf')}</Button>
													<p class="mt-1 text-xs text-muted-foreground">
														{i18n.t('settings.network.vfHelpBefore')} <code>ip link set {selectedIface} vf N vlan/mac/trust/spoofchk</code>{i18n.t('settings.network.vfHelpAfter')}
													</p>
												</div>
											{/if}
										</div>
									{/if}

									<!-- DNS -->
									<div>
										<label for="net-dns" class="text-xs text-muted-foreground">{i18n.t('settings.network.dnsServers')}</label>
										<input
											id="net-dns"
											bind:value={netNameservers}
											placeholder="1.1.1.1, 8.8.8.8"
											oninput={() => netChanged = true}
											class="mt-1 w-full rounded-md border bg-background px-2 py-1 font-mono text-sm {netNameserversErrors.length > 0 ? 'border-destructive' : 'border-input'}"
										/>
										{#if netNameserversErrors.length > 0}
											<p class="mt-0.5 text-xs text-destructive-foreground">
												{netNameserversErrors[0].err} ({netNameserversErrors[0].value})
											</p>
										{/if}
									</div>

									{#if netChanged && !netDhcp}
										<p class="text-xs text-warning-foreground">{i18n.t('settings.network.ipWarning')}</p>
									{/if}

									<Button size="sm" onclick={saveInterfaceConfig} disabled={savingNetwork || !netChanged || netHasErrors}>
										{savingNetwork ? i18n.t('settings.network.applying') : i18n.t('common.apply')}
									</Button>
									{#if netChanged && netHasErrors}
										<p class="text-xs text-destructive-foreground">{i18n.t('settings.network.fixErrors')}</p>
									{/if}
								</div>
							{/if}
						</div>
					{/each}
					{#each absentConfigured as entry (entry.name)}
						<div class="flex items-center gap-4 rounded-lg border border-dashed border-border px-4 py-3 opacity-70">
							<div class="flex-1 min-w-0">
								<div class="flex items-center gap-2">
									<span class="font-mono text-sm font-medium">{entry.name}</span>
									<Badge variant="secondary" class="text-xs">{i18n.t('settings.network.deviceAbsent')}</Badge>
									<Badge variant="outline" class="text-xs">{i18n.t('settings.network.configured')}</Badge>
								</div>
								<div class="mt-0.5 text-xs text-muted-foreground">
									{i18n.t('settings.network.absentHelp')}
								</div>
							</div>
							<Button size="xs" variant="ghost" onclick={() => removeAbsentEntry(entry.name)}>{i18n.t('common.remove')}</Button>
						</div>
					{/each}
				</div>
			{/if}
		</section>

		<!-- Bond / Bridge / VLAN creation -->
		<section class="rounded-lg border border-border p-5" data-settings-section="network.advanced">
			<div class="flex items-center gap-3 mb-4">
				<h2 class="text-base font-semibold">{i18n.t('settings.network.advanced')}</h2>
				<Button size="xs" variant="secondary" onclick={() => { showBondForm = !showBondForm; showVlanForm = false; showBridgeForm = false; }}>{showBondForm ? i18n.t('common.cancel') : '+ Bond'}</Button>
				<Button size="xs" variant="secondary" onclick={() => { showBridgeForm = !showBridgeForm; showBondForm = false; showVlanForm = false; }}>{showBridgeForm ? i18n.t('common.cancel') : '+ Bridge'}</Button>
				<Button size="xs" variant="secondary" onclick={() => { showVlanForm = !showVlanForm; showBondForm = false; showBridgeForm = false; }}>{showVlanForm ? i18n.t('common.cancel') : '+ VLAN'}</Button>
			</div>

			{#if showBondForm}
				<div class="rounded-lg border border-border bg-secondary/20 p-4 space-y-3">
					<div class="text-sm font-medium">{i18n.t('settings.bond.title')}</div>
					<p class="text-xs text-muted-foreground">{i18n.t('settings.bond.help')}</p>
					<div class="grid grid-cols-2 gap-3">
						<div>
							<label for="bond-name" class="text-xs text-muted-foreground">{i18n.t('settings.bond.name')}</label>
							<input id="bond-name" bind:value={bondName} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm font-mono" />
						</div>
						<div>
							<label for="bond-mode" class="text-xs text-muted-foreground">{i18n.t('settings.bond.mode')}</label>
							<select id="bond-mode" bind:value={bondMode} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm">
								<option value="active_backup">{i18n.t('settings.bond.modeActiveBackup')}</option>
								<option value="lacp">LACP (802.3ad)</option>
								<option value="balance_rr">{i18n.t('settings.bond.modeBalanceRr')}</option>
								<option value="balance_xor">{i18n.t('settings.bond.modeBalanceXor')}</option>
							</select>
						</div>
					</div>
					<div>
						<div class="text-xs text-muted-foreground mb-1">{i18n.t('settings.bond.members')}</div>
						{#if networkState}
							<div class="flex flex-wrap gap-2">
								{#each networkState.interfaces.filter(i => i.kind === 'physical') as iface}
									<label class="flex items-center gap-1.5 text-sm">
										<input type="checkbox" checked={bondMembers.includes(iface.name)}
											onchange={() => { bondMembers = bondMembers.includes(iface.name) ? bondMembers.filter(m => m !== iface.name) : [...bondMembers, iface.name]; }} />
										{iface.name}
									</label>
								{/each}
							</div>
						{/if}
					</div>
					<div>
						<label for="bond-mtu" class="text-xs text-muted-foreground">{i18n.t('settings.bond.mtu')}</label>
						<input id="bond-mtu" type="number" min="68" max="65535" bind:value={bondMtu} placeholder={i18n.t('settings.network.mtuPlaceholderLong')} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm font-mono" />
					</div>
					<div>
						<label class="flex items-start gap-2 text-xs">
							<input type="checkbox" bind:checked={bondNoInheritMac} class="mt-0.5" />
							<span>
								<span class="text-foreground">{i18n.t('settings.bond.noInheritMac')}</span>
								<span class="block text-muted-foreground mt-0.5">{i18n.t('settings.bond.noInheritMacHelp')}</span>
							</span>
						</label>
					</div>
					{#if networkState?.mgmt_iface && bondMembers.includes(networkState.mgmt_iface)}
						<div class="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-warning-foreground space-y-1">
							<div class="font-medium">{i18n.t('settings.bond.mgmtWarningTitle')}</div>
							<p>{i18n.t('settings.bond.mgmtWarningBody', { iface: networkState.mgmt_iface })}</p>
							{#if bondMembers.length > 1}
								<p>{i18n.t('settings.bond.mgmtMacBody', { iface: networkState.mgmt_iface })}</p>
							{/if}
							{#if bondNoInheritMac}
								<p class="font-medium">{i18n.t('settings.bond.mgmtNoInheritWarning')}</p>
							{/if}
						</div>
					{/if}
					<Button size="sm" onclick={createBond} disabled={bondMembers.length < 2}>{i18n.t('settings.bond.create')}</Button>
				</div>
			{/if}

			{#if showBridgeForm}
				<BridgeCreator
					{networkState}
					onCreated={async () => { await refreshNetworkState(); showBridgeForm = false; }}
					onCancel={() => { showBridgeForm = false; }}
				/>
			{/if}

			{#if showVlanForm}
				<div class="rounded-lg border border-border bg-secondary/20 p-4 space-y-3">
					<div class="text-sm font-medium">{i18n.t('settings.vlan.title')}</div>
					<p class="text-xs text-muted-foreground">{i18n.t('settings.vlan.help')}</p>
					<div class="grid grid-cols-2 gap-3">
						<div>
							<label for="vlan-parent" class="text-xs text-muted-foreground">{i18n.t('settings.vlan.parent')} {#if !vlanParent && vlanTried}<span class="text-warning-foreground">{i18n.t('settings.required')}</span>{/if}</label>
							<select id="vlan-parent" bind:value={vlanParent} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm {requiredFieldCls(!vlanParent, vlanTried)}">
								<option value="">{i18n.t('settings.network.select')}</option>
								{#if networkState}
									{#each networkState.interfaces.filter(i => i.kind === 'physical' || i.kind === 'bond') as iface}
										<option value={iface.name}>{iface.name}</option>
									{/each}
								{/if}
							</select>
						</div>
						<div>
							<label for="vlan-id" class="text-xs text-muted-foreground">{i18n.t('settings.vlan.id')}</label>
							<input id="vlan-id" type="number" min="1" max="4094" bind:value={vlanId} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm font-mono" />
						</div>
					</div>
					<div>
						<label for="vlan-mtu" class="text-xs text-muted-foreground">{i18n.t('settings.bond.mtu')}</label>
						<input id="vlan-mtu" type="number" min="68" max="65535" bind:value={vlanMtu} placeholder={i18n.t('settings.network.mtuPlaceholderLong')} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm font-mono" />
					</div>
					<Button size="sm" onclick={createVlan}>{i18n.t('settings.vlan.create')}</Button>
				</div>
			{/if}

			{#if !showBondForm && !showBridgeForm && !showVlanForm}
				{#if network && (network.bonds?.length > 0 || network.bridges?.length > 0 || network.vlans?.length > 0)}
					<div class="space-y-1 text-sm">
						{#each network.bonds as bond}
							<div class="flex items-center gap-2 rounded px-2 py-1">
								<Badge variant="outline" class="text-xs">bond</Badge>
								<span class="font-mono">{bond.name}</span>
								<span class="text-xs text-muted-foreground">{bond.mode} · {bond.members.join(', ')}{bond.mtu ? ` · MTU ${bond.mtu}` : ''}</span>
								<Button size="xs" variant="ghost" class="ml-auto text-destructive-foreground hover:text-destructive-foreground" onclick={() => deleteBond(bond.name)}>{i18n.t('common.remove')}</Button>
							</div>
						{/each}
						{#each network.bridges ?? [] as bridge}
							<div class="flex items-center gap-2 rounded px-2 py-1">
								<Badge variant="outline" class="text-xs">bridge</Badge>
								<span class="font-mono">{bridge.name}</span>
								<span class="text-xs text-muted-foreground">{bridge.members.length === 0 ? i18n.t('settings.bridge.noMembers') : bridge.members.join(', ')}{bridge.mtu ? ` · MTU ${bridge.mtu}` : ''}</span>
								<Button size="xs" variant="ghost" class="ml-auto text-destructive-foreground hover:text-destructive-foreground" onclick={() => deleteBridge(bridge.name)}>{i18n.t('common.remove')}</Button>
							</div>
						{/each}
						{#each network.vlans as vlan}
							<div class="flex items-center gap-2 rounded px-2 py-1">
								<Badge variant="outline" class="text-xs">vlan</Badge>
								<span class="font-mono">{vlan.parent}.{vlan.vlan_id}</span>
								{#if vlan.mtu}<span class="text-xs text-muted-foreground">MTU {vlan.mtu}</span>{/if}
								<Button size="xs" variant="ghost" class="ml-auto text-destructive-foreground hover:text-destructive-foreground" onclick={() => deleteVlan(vlan.parent, vlan.vlan_id)}>{i18n.t('common.remove')}</Button>
							</div>
						{/each}
					</div>
				{:else}
					<p class="text-xs text-muted-foreground">{i18n.t('settings.network.none')}</p>
				{/if}
			{/if}
		</section>

		</div>
	</div>

{:else if activeTab === 'notifications'}

	<div class="space-y-4">
		<section class="max-w-2xl rounded-lg border border-border p-5" data-settings-section="notifications">
			<h2 class="mb-1 text-base font-semibold">{i18n.t('settings.notif.title')}</h2>
			<p class="mb-2 text-sm text-muted-foreground">
				{i18n.t('settings.notif.help')}
			</p>
			<p class="mb-4 text-xs text-muted-foreground">{i18n.t('settings.save.instantHint')}</p>

			{#if notifConfig.channels.length === 0}
				<p class="text-sm text-muted-foreground">{i18n.t('settings.notif.empty')}</p>
			{:else}
				<div class="space-y-2 mb-4">
					{#each notifConfig.channels as ch}
						<div class="rounded-lg border border-border px-4 py-3">
							<div class="flex items-center gap-3">
								<button onclick={() => toggleChannel(ch.id)} class="shrink-0" title="{(ch.enabled ? i18n.t('settings.notif.disable') : i18n.t('settings.notif.enable'))} {ch.name}">
									<span class="h-2 w-2 rounded-full inline-block {ch.enabled ? 'bg-success' : 'bg-muted-foreground'}"></span>
								</button>
								<div class="flex-1 min-w-0">
									<div class="text-sm font-medium">{ch.name}</div>
									<div class="text-xs text-muted-foreground">
										{ch.type === 'smtp' ? i18n.t('settings.notif.via', { a: ch.to ?? '', b: ch.host ?? '' }) : ch.type === 'telegram' ? i18n.t('settings.notif.chat', { id: ch.chat_id ?? '' }) : ch.type === 'webhook' ? ch.url : ch.type === 'ntfy' ? `${ch.server_url}/${ch.topic}` : ch.type === 'signal' ? i18n.t('settings.notif.via', { a: ch.to_number ?? '', b: ch.api_url ?? '' }) : ch.type}
									</div>
								</div>
								<div class="flex gap-2">
									<Button size="xs" variant="secondary" onclick={() => testChannel(ch)} disabled={notifTesting === ch.id}>
										{notifTesting === ch.id ? i18n.t('settings.notif.sending') : i18n.t('settings.notif.test')}
									</Button>
									<Button size="xs" variant="destructive" onclick={() => removeChannel(ch.id)}>{i18n.t('common.remove')}</Button>
								</div>
							</div>
							{#if notifTestResult && notifTestResult.channel_id === ch.id}
								<div class="mt-2 flex flex-wrap items-center gap-2 border-t border-border pt-2 text-xs">
									<span class="text-muted-foreground">{i18n.t('settings.notif.lastTest')}</span>
									<Badge variant={outcomeBadgeVariant(notifTestResult.outcome)}>
										{i18n.t(outcomeLabelKey(notifTestResult.outcome))}
									</Badge>
									{#if notifTestResult.target}
										<span class="font-mono text-muted-foreground">{notifTestResult.target}</span>
									{/if}
									{#if notifTestResult.retries > 0}
										<span class="text-muted-foreground">{i18n.t('settings.notif.history.retries', { count: notifTestResult.retries })}</span>
									{/if}
									{#if notifTestResult.error}
										<span class="font-mono break-all text-destructive-foreground">{notifTestResult.error}</span>
									{/if}
								</div>
							{/if}
						</div>
					{/each}
				</div>
			{/if}

			{#if notifAddType === null}
				<div class="flex gap-2">
					<Button size="sm" variant="secondary" onclick={() => { notifAddType = 'smtp'; nfName = 'Email'; }}>{i18n.t('settings.notif.addEmail')}</Button>
					<Button size="sm" variant="secondary" onclick={() => { notifAddType = 'telegram'; nfName = 'Telegram'; }}>{i18n.t('settings.notif.addTelegram')}</Button>
					<Button size="sm" variant="secondary" onclick={() => { notifAddType = 'webhook'; nfName = 'Webhook'; }}>{i18n.t('settings.notif.addWebhook')}</Button>
					<Button size="sm" variant="secondary" onclick={() => { notifAddType = 'ntfy'; nfName = 'ntfy'; }}>{i18n.t('settings.notif.addNtfy')}</Button>
					<Button size="sm" variant="secondary" onclick={() => { notifAddType = 'signal'; nfName = 'Signal'; }}>{i18n.t('settings.notif.addSignal')}</Button>
				</div>
			{:else}
				<div class="rounded-lg border border-border bg-secondary/20 p-4 space-y-3">
					<div class="text-sm font-medium">{i18n.t('settings.notif.addTitle', { type: notifAddType.toUpperCase() })}</div>
					{#if notifAddType === 'smtp'}
						<p class="text-xs text-muted-foreground">{i18n.t('settings.notif.smtpHelpBefore')} <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener" class="text-primary hover:underline">{i18n.t('settings.notif.smtpAppPassword')}</a>{i18n.t('settings.notif.smtpHelpAfter')}</p>
					{:else if notifAddType === 'telegram'}
						<p class="text-xs text-muted-foreground">{i18n.t('settings.notif.telegramHelpBefore')} <a href="https://t.me/BotFather" target="_blank" rel="noopener" class="text-primary hover:underline">@BotFather</a>{i18n.t('settings.notif.telegramHelpMid')} <code class="font-mono">https://api.telegram.org/bot&lt;TOKEN&gt;/getUpdates</code>{i18n.t('settings.notif.telegramHelpAfter')}</p>
					{:else if notifAddType === 'webhook'}
						<p class="text-xs text-muted-foreground">{i18n.t('settings.notif.webhookHelp')}</p>
					{:else if notifAddType === 'ntfy'}
						<p class="text-xs text-muted-foreground">{i18n.t('settings.notif.ntfyHelpBefore')} <a href="https://ntfy.sh" target="_blank" rel="noopener" class="text-primary hover:underline">ntfy</a> {i18n.t('settings.notif.ntfyHelpAfter')}</p>
					{:else if notifAddType === 'signal'}
						<p class="text-xs text-muted-foreground">{i18n.t('settings.notif.signalHelpBefore')} <a href="https://github.com/bbernhard/signal-cli-rest-api" target="_blank" rel="noopener" class="text-primary hover:underline">signal-cli-rest-api</a> {i18n.t('settings.notif.signalHelpAfter')}</p>
					{/if}
					<div>
						<label for="nf-name" class="text-xs text-muted-foreground">{i18n.t('settings.notif.name')}</label>
						<input id="nf-name" bind:value={nfName} class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm" />
					</div>

					{#if notifAddType === 'smtp'}
						<div class="grid grid-cols-2 gap-3">
							<div>
								<label for="nf-host" class="text-xs text-muted-foreground">{i18n.t('settings.notif.smtpHost')}</label>
								<input id="nf-host" bind:value={nfHost} placeholder="smtp.gmail.com" class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm" />
							</div>
							<div>
								<label for="nf-port" class="text-xs text-muted-foreground">{i18n.t('settings.notif.port')}</label>
								<input id="nf-port" type="number" bind:value={nfPort} class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm" />
							</div>
							<div>
								<label for="nf-user" class="text-xs text-muted-foreground">{i18n.t('login.username')}</label>
								<input id="nf-user" bind:value={nfUser} class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm" />
							</div>
							<div>
								<label for="nf-pass" class="text-xs text-muted-foreground">{i18n.t('login.password')}</label>
								<input id="nf-pass" type="password" bind:value={nfPass} class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm" />
							</div>
							<div>
								<label for="nf-from" class="text-xs text-muted-foreground">{i18n.t('settings.notif.from')}</label>
								<input id="nf-from" bind:value={nfFrom} placeholder="atnas@example.com" class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm" />
							</div>
							<div>
								<label for="nf-to" class="text-xs text-muted-foreground">{i18n.t('settings.notif.to')}</label>
								<input id="nf-to" bind:value={nfTo} placeholder="admin@example.com" class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm" />
							</div>
						</div>
					{:else if notifAddType === 'telegram'}
						<div>
							<label for="nf-bot-token" class="text-xs text-muted-foreground">{i18n.t('settings.notif.botToken')}</label>
							<input id="nf-bot-token" bind:value={nfBotToken} placeholder="123456:ABC-DEF..." class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm font-mono" />
						</div>
						<div>
							<label for="nf-chat-id" class="text-xs text-muted-foreground">{i18n.t('settings.notif.chatId')}</label>
							<input id="nf-chat-id" bind:value={nfChatId} placeholder="-1001234567890" class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm font-mono" />
						</div>
					{:else if notifAddType === 'webhook'}
						<div>
							<label for="nf-url" class="text-xs text-muted-foreground">{i18n.t('settings.notif.url')}</label>
							<input id="nf-url" bind:value={nfUrl} placeholder="https://discord.com/api/webhooks/..." class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm font-mono" />
							<p class="mt-1 text-xs text-muted-foreground">{i18n.t('settings.notif.urlHelp')}</p>
						</div>
						<div>
							<label for="nf-secret" class="text-xs text-muted-foreground">{i18n.t('settings.notif.signingSecret')}</label>
							<input id="nf-secret" bind:value={nfSecret} type="password" placeholder={i18n.t('settings.notif.signingSecretPlaceholder')} class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm font-mono" />
							<p class="mt-1 text-xs text-muted-foreground">{i18n.t('settings.notif.signHelpBefore')} <code class="font-mono">X-Atnas-Signature</code>{i18n.t('settings.notif.signHelpMid')} <code class="font-mono">hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()</code> {i18n.t('settings.notif.signHelpAfter')}</p>
						</div>
					{:else if notifAddType === 'ntfy'}
						<div>
							<label for="nf-ntfy-server" class="text-xs text-muted-foreground">{i18n.t('settings.notif.serverUrl')}</label>
							<input id="nf-ntfy-server" bind:value={nfNtfyServer} class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm font-mono" />
						</div>
						<div>
							<label for="nf-ntfy-topic" class="text-xs text-muted-foreground">{i18n.t('settings.notif.topic')}</label>
							<input id="nf-ntfy-topic" bind:value={nfNtfyTopic} placeholder="my-atnas-alerts" class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm font-mono" />
						</div>
						<div>
							<label for="nf-ntfy-token" class="text-xs text-muted-foreground">{i18n.t('settings.notif.token')}</label>
							<input id="nf-ntfy-token" bind:value={nfNtfyToken} class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm font-mono" />
						</div>
					{:else if notifAddType === 'signal'}
						<div>
							<label for="nf-signal-url" class="text-xs text-muted-foreground">{i18n.t('settings.notif.apiUrl')}</label>
							<input id="nf-signal-url" bind:value={nfSignalUrl} placeholder="http://localhost:8080" class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm font-mono" />
						</div>
						<div>
							<label for="nf-signal-from" class="text-xs text-muted-foreground">{i18n.t('settings.notif.fromNumber')}</label>
							<input id="nf-signal-from" bind:value={nfSignalFrom} placeholder="+1234567890" class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm font-mono" />
						</div>
						<div>
							<label for="nf-signal-to" class="text-xs text-muted-foreground">{i18n.t('settings.notif.toNumber')}</label>
							<input id="nf-signal-to" bind:value={nfSignalTo} placeholder="+0987654321" class="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm font-mono" />
						</div>
					{/if}

					<div class="flex gap-2">
						<Button size="sm" onclick={addChannel}>{i18n.t('settings.notif.add')}</Button>
						<Button size="sm" variant="secondary" onclick={testNewChannel} disabled={notifTesting === '_new'}>
							{notifTesting === '_new' ? i18n.t('settings.notif.sending') : i18n.t('settings.notif.test')}
						</Button>
						<Button size="sm" variant="secondary" onclick={resetNotifForm}>{i18n.t('common.cancel')}</Button>
					</div>
				</div>
			{/if}
		</section>

		<section class="max-w-4xl rounded-lg border border-border p-5" data-settings-section="notifications.history">
			<div class="mb-1 flex items-start justify-between gap-3">
				<div>
					<h2 class="text-base font-semibold">{i18n.t('settings.notif.history.title')}</h2>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('settings.notif.history.help')}</p>
				</div>
				<Button size="xs" variant="secondary" onclick={loadHistory} disabled={notifHistoryLoading}>
					{notifHistoryLoading ? i18n.t('settings.notif.history.loading') : i18n.t('settings.notif.history.refresh')}
				</Button>
			</div>

			<div class="mt-3 flex flex-wrap items-center gap-2">
				<Button
					size="xs"
					variant={notifHistoryChannel === '' ? 'secondary' : 'ghost-border'}
					onclick={() => (notifHistoryChannel = '')}
				>{i18n.t('settings.notif.history.allChannels')}</Button>
				{#each channelFilterOptions(notifConfig.channels, notifHistory?.records ?? []) as option (option.value)}
					<Button
						size="xs"
						variant={notifHistoryChannel === option.value ? 'secondary' : 'ghost-border'}
						onclick={() => (notifHistoryChannel = option.value)}
					>{option.label}</Button>
				{/each}
				<Button
					size="xs"
					variant={notifHistoryFailures ? 'secondary' : 'ghost-border'}
					onclick={() => (notifHistoryFailures = !notifHistoryFailures)}
				>{i18n.t('settings.notif.history.failuresOnly')}</Button>
			</div>

			{#if notifHistoryError}
				<p class="mt-3 text-sm text-destructive-foreground">{notifHistoryError}</p>
			{/if}
			{#if notifHistoryLoading && !notifHistory}
				<p class="mt-3 text-sm text-muted-foreground">{i18n.t('settings.notif.history.loading')}</p>
			{:else if !notifHistory || notifHistory.records.length === 0}
				<p class="mt-3 text-sm">{i18n.t('settings.notif.history.empty')}</p>
				{#if notifHistory?.since_version}
					<p class="mt-1 text-xs text-muted-foreground">
						{i18n.t('settings.notif.history.beginNote', { version: notifHistory.since_version })}
					</p>
				{/if}
			{:else}
				<div class="mt-3 grid grid-cols-[9rem_1fr_auto] gap-3 border-b border-border px-1 pb-1 text-xs uppercase text-muted-foreground">
					<span>{i18n.t('settings.notif.history.colTime')}</span>
					<span>{i18n.t('settings.notif.history.colChannel')}</span>
					<span>{i18n.t('settings.notif.history.colOutcome')}</span>
				</div>
				{#if notifVisible.length === 0}
					<p class="mt-3 text-sm text-muted-foreground">{i18n.t('settings.notif.history.noMatches')}</p>
				{:else}
					<div class="mt-1 space-y-1">
						{#each notifVisible as record}
							<div class="grid grid-cols-[9rem_1fr_auto] items-start gap-3 rounded-md border border-border px-3 py-2 text-sm">
								<span class="text-xs text-muted-foreground">
									{formatDateTime(record.ts * 1000, { dateStyle: 'medium', timeStyle: 'medium' })}
								</span>
								<div class="min-w-0">
									<div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
										<span class="font-medium">{record.channel_name}</span>
										<span class="text-xs text-muted-foreground">{channelKindLabel(record.channel_kind, tNotificationKey)}</span>
										<span class="font-mono text-xs">{record.target}</span>
										{#if record.alert_rule}
											<span class="text-xs">{record.alert_rule}</span>
										{:else if record.event_type === 'test'}
											<span class="text-xs text-muted-foreground">{i18n.t('settings.notif.history.testSend')}</span>
										{/if}
										{#if record.retries > 0}
											<span class="text-xs text-muted-foreground">{i18n.t('settings.notif.history.retries', { count: record.retries })}</span>
										{/if}
									</div>
									{#if record.error}
										<p class="mt-1 break-all font-mono text-xs text-muted-foreground">{record.error}</p>
									{/if}
								</div>
								<Badge variant={outcomeBadgeVariant(record.outcome)}>
									{i18n.t(outcomeLabelKey(record.outcome))}
								</Badge>
							</div>
						{/each}
					</div>
				{/if}
				<p class="mt-2 text-xs text-muted-foreground">
					{i18n.t('settings.notif.history.capacity', { capacity: notifHistory.capacity, version: notifHistory.since_version })}
				</p>
			{/if}
		</section>
	</div>

{:else if activeTab === 'tuning'}

	<div data-settings-section="tuning.diagnostics">
		<PerformanceDiagnostics />
	</div>

	{#if !tuning}
		<p class="text-muted-foreground">{i18n.t('settings.loading')}</p>
	{:else}
		<div class="grid grid-cols-1 gap-6 xl:grid-cols-2" data-settings-section="tuning">
			<p class="text-sm text-muted-foreground col-span-full">
				{i18n.t('settings.tuning.redirectBefore')} <a href="/services" class="text-info-foreground underline decoration-1 underline-offset-2">{i18n.t('settings.tuning.servicesLink')}</a> {i18n.t('settings.tuning.redirectAfter')}
			</p>

			<!-- VM Writeback -->
			<section class="rounded-lg border border-border p-5">
				<h3 class="mb-4 text-sm font-semibold">{i18n.t('settings.tuning.vmWriteback')}</h3>
				<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
					<div>
						<label for="vm-dirty" class="mb-1 block text-xs text-muted-foreground">dirty_ratio (%)</label>
						<input id="vm-dirty" type="number" min="0" max="100" bind:value={tVmDirtyRatio}
							class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
						<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('settings.tuning.dirtyRatioHelp')}</p>
					</div>
					<div>
						<label for="vm-dirty-bg" class="mb-1 block text-xs text-muted-foreground">dirty_background_ratio (%)</label>
						<input id="vm-dirty-bg" type="number" min="0" max="100" bind:value={tVmDirtyBgRatio}
							class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
						<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('settings.tuning.dirtyBgRatioHelp')}</p>
					</div>
					<div>
						<label for="vm-expire" class="mb-1 block text-xs text-muted-foreground">dirty_expire (cs)</label>
						<input id="vm-expire" type="number" min="0" bind:value={tVmDirtyExpire}
							class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
						<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('settings.tuning.dirtyExpireHelp')}</p>
					</div>
					<div>
						<label for="vm-writeback" class="mb-1 block text-xs text-muted-foreground">dirty_writeback (cs)</label>
						<input id="vm-writeback" type="number" min="0" bind:value={tVmDirtyWriteback}
							class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm" />
						<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t('settings.tuning.dirtyWritebackHelp')}</p>
					</div>
				</div>
			</section>

		</div>

		<div class="mt-6">
			<Button onclick={saveTuning} disabled={savingTuning}>
				{savingTuning ? i18n.t('settings.tuning.applying') : i18n.t('settings.tuning.apply')}
			</Button>
			<p class="mt-1 text-xs text-muted-foreground">{i18n.t('settings.tuning.applyHelp')}</p>
		</div>
	{/if}

{:else if activeTab === 'metrics'}

	<!-- Metrics tab -->
	<div class="rounded-lg border border-border p-5" data-settings-section="metrics">
		<div class="mb-4 flex items-center justify-between">
			<div>
				<h2 class="text-base font-semibold">{i18n.t('settings.metrics.title')}</h2>
				<p class="text-xs text-muted-foreground">{i18n.t('settings.metrics.help')}</p>
			</div>
			<div class="flex gap-2">
				<Button size="sm" variant="outline" onclick={loadMetrics} disabled={metricsLoading}>
					{metricsLoading ? i18n.t('settings.metrics.loading') : i18n.t('settings.metrics.refresh')}
				</Button>
				{#if metricsText}
					<Button size="sm" variant="outline" onclick={copyMetrics}>
						{#if metricsCopied}
							<Check class="mr-1.5 h-3.5 w-3.5" />{i18n.t('settings.metrics.copied')}
						{:else}
							<Copy class="mr-1.5 h-3.5 w-3.5" />{i18n.t('settings.metrics.copyAll')}
						{/if}
					</Button>
				{/if}
			</div>
		</div>

		{#if metricsLoading && !metricsText}
			<p class="text-sm text-muted-foreground">{i18n.t('settings.metrics.loadingMetrics')}</p>
		{:else if !metricsText}
			<p class="text-sm text-muted-foreground">{i18n.t('settings.metrics.none')}</p>
		{:else}
			<div class="space-y-2">
				{#each metricsSections as section}
					<div class="rounded-md border border-border">
						<button
							onclick={() => toggleSection(section.title)}
							class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium hover:bg-accent/50 transition-colors"
						>
							{#if collapsedSections[section.title]}
								<ChevronRight class="h-4 w-4 shrink-0 text-muted-foreground" />
							{:else}
								<ChevronDown class="h-4 w-4 shrink-0 text-muted-foreground" />
							{/if}
							{section.title}
							<span class="ml-auto text-xs text-muted-foreground">
								{i18n.t('settings.metrics.count', { count: section.lines.filter(l => !l.startsWith('#')).length })}
							</span>
						</button>
						{#if !collapsedSections[section.title]}
							<pre class="max-h-[400px] overflow-auto border-t border-border bg-muted/30 px-3 py-2 text-xs leading-relaxed font-mono">{section.lines.join('\n')}</pre>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
	</div>

{/if}
	</div>
</div>
