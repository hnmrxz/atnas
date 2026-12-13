<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { getClient } from '$lib/client';
	import { uniqueKeys } from '$lib/list-keys';
	import { withToast, error as toastError } from '$lib/toast.svelte';
	import { canMutatePage, mutationDeniedReason } from '$lib/permissions';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Card, CardContent } from '$lib/components/ui/card';
	import type {
		GuestToolsStatus,
		HardwareSummary,
		IommuGroup,
		PassthroughConfig,
		PciDevice,
		SecureBootReadinessReport,
	} from '$lib/types';
	import { formatBytes, formatFixed } from '$lib/format';
	import { rebootState } from '$lib/reboot.svelte';
	import { ChevronDown, ChevronRight, RefreshCw } from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import SecureBootEnrollmentWizard from '$lib/components/SecureBootEnrollmentWizard.svelte';
	import SensorsCard from '$lib/components/SensorsCard.svelte';
	import type { SensorsReport } from '$lib/sensors';

	let summary: HardwareSummary | null = $state(null);
	let groups: IommuGroup[] = $state([]);
	let loading = $state(true);
	let refreshing = $state(false);
	let expanded = $state(new Set<number>());
	let filter = $state('');
	let showAllDimms = $state(false);
	// Readiness probe for the lanzaboote opt-in. Fetched lazily — only
	// when the SB card resolves to a state where opting in could be
	// possible (UEFI + SB currently off + supported). Boxes that
	// can't do SB never trigger this call.
	let sbReadiness: SecureBootReadinessReport | null = $state(null);
	let sbReadinessLoading = $state(false);

	// TPM2_PT_MANUFACTURER 4-char ASCII codes → human-readable vendor names.
	// Source: TCG Vendor ID Registry (the assigned-numbers table that the
	// chips burn into firmware). Trailing-space codes ("IBM ", "ATML")
	// are preserved exactly because that's what the chip publishes.
	const TPM_MANUFACTURERS: Record<string, string> = {
		IFX: 'Infineon',
		STM: 'STMicroelectronics',
		NTC: 'Nuvoton',
		'IBM ': 'swtpm (IBM software TPM)',
		AMD: 'AMD fTPM',
		INTC: 'Intel PTT',
		MSFT: 'Microsoft',
		ATML: 'Atmel',
		BRCM: 'Broadcom',
		HPI: 'HPI',
		HPE: 'HPE',
		LEN: 'Lenovo',
		FLYS: 'Flyslice',
		SMSN: 'Samsung',
		QCOM: 'Qualcomm',
		SNS: 'Sinosun',
		TXN: 'Texas Instruments',
		WEC: 'Winbond',
		ROCC: 'Fuzhou Rockchip',
		GOOG: 'Google',
	};

	// Persisted passthrough config from the engine. `pending` is the
	// local edit set (before Apply); each entry is "vendor:device" so
	// Set membership tests work without a custom equality predicate.
	let passthroughConfig: PassthroughConfig = $state({ devices: [], ids: [] });
	let pending = $state(new Set<string>());
	let saving = $state(false);

	// VM guest-tools opt-in (VMware open-vm-tools / Hyper-V). The QEMU
	// guest agent is always-on, so this card only appears as actionable
	// when a non-KVM hypervisor is detected (or the operator wants it
	// anyway). `guestBusy` covers the set RPC; the rebuild itself is
	// tracked via `guestTools.rebuild_state`, polled while running.
	let guestTools: GuestToolsStatus | null = $state(null);
	let guestBusy = $state(false);
	let guestPoll: ReturnType<typeof setInterval> | null = null;

	// Kernel hwmon inventory (`system.sensors`). `null` means "not available"
	// (older engine, RPC failed) and hides the card; an empty report is a real
	// answer — a VM — and shows the explanatory line instead.
	let sensors: SensorsReport | null = $state(null);

	const client = getClient();

	// IOMMU / vfio-pci / guest-tools writes are admin-only server-side and
	// several are root-equivalent. ReadOnly may inspect the topology only.
	let hwRole = $state<string | null>(null);
	let hwScoped = $state(false);
	const canMutate = $derived(canMutatePage(hwRole, 'hardware', hwScoped));
	const mutateReason = $derived(
		mutationDeniedReason(hwRole, 'hardware', hwScoped) ?? undefined
	);

	function deniedByRole(): boolean {
		if (canMutate) return false;
		toastError(mutateReason ?? i18n.t('hardware.denied'));
		return true;
	}

	function stopGuestPoll() {
		if (guestPoll !== null) {
			clearInterval(guestPoll);
			guestPoll = null;
		}
	}

	// Poll guest-tools status every 3s while a rebuild is in flight, so
	// the card reflects progress and stops once it lands (or fails).
	function startGuestPoll() {
		stopGuestPoll();
		guestPoll = setInterval(async () => {
			try {
				guestTools = await client.call<GuestToolsStatus>('system.guest_tools.status');
			} catch {
				/* transient — keep the last snapshot */
			}
			if (guestTools?.rebuild_state !== 'running') stopGuestPoll();
		}, 3000);
	}

	async function setGuestTools(enabled: boolean) {
		if (deniedByRole()) return;
		guestBusy = true;
		const result = await withToast(
			() => client.call<GuestToolsStatus>('system.guest_tools.set', { enabled }),
			enabled
				? i18n.t('hardware.guestEnabling')
				: i18n.t('hardware.guestDisabling'),
		);
		if (result) {
			guestTools = result;
			startGuestPoll();
		}
		guestBusy = false;
	}

	async function load() {
		try {
			const [s, g, p] = await Promise.all([
				client.call<HardwareSummary>('system.hardware.summary'),
				client.call<IommuGroup[]>('system.hardware.iommu'),
				client.call<PassthroughConfig>('system.passthrough.get'),
			]);
			summary = s;
			groups = g;
			passthroughConfig = p;
			pending = new Set((p.devices || []).map((d) => d.address));
		} catch {
			summary = null;
			groups = [];
			passthroughConfig = { devices: [], ids: [] };
			pending = new Set();
		}
		// Only probe SB readiness when the firmware-state read suggests
		// it's worth showing the checklist — i.e. SB is currently off
		// and the firmware can do SB at all. Boxes in `Enabled`,
		// `Unsupported`, or `Unknown` states skip the call entirely,
		// keeping the Hardware page cheap on hardware that can never
		// opt in.
		const sb = summary?.secure_boot;
		const shouldProbe =
			sb?.enabled === false && sb?.unsupported !== true;
		if (shouldProbe) {
			sbReadinessLoading = true;
			try {
				sbReadiness = await client.call<SecureBootReadinessReport>(
					'system.secure_boot.readiness',
				);
			} catch {
				sbReadiness = null;
			}
			sbReadinessLoading = false;
		} else {
			sbReadiness = null;
		}
		// Guest-tools status — separately guarded so an older engine
		// without the RPC just hides the card rather than failing the
		// whole page load.
		try {
			guestTools = await client.call<GuestToolsStatus>('system.guest_tools.status');
			if (guestTools.rebuild_state === 'running') startGuestPoll();
		} catch {
			guestTools = null;
		}
		// Hardware sensors — same treatment: an engine without `system.sensors`
		// hides the card instead of failing the page. An empty report is a
		// successful read and the card explains it.
		try {
			sensors = await client.call<SensorsReport>('system.sensors');
		} catch {
			sensors = null;
		}
		loading = false;
	}

	// Claims are per-device (BDF): identical siblings — e.g. SR-IOV
	// VFs sharing one vendor:device pair — toggle independently.
	function devKey(d: PciDevice): string {
		return d.bdf;
	}

	function togglePassthrough(d: PciDevice) {
		const key = devKey(d);
		if (pending.has(key)) pending.delete(key);
		else pending.add(key);
		pending = new Set(pending);
	}

	function discardPending() {
		pending = new Set((passthroughConfig.devices || []).map((d) => d.address));
	}

	let dirty = $derived.by(() => {
		const saved = new Set((passthroughConfig.devices || []).map((d) => d.address));
		if (saved.size !== pending.size) return true;
		for (const k of pending) if (!saved.has(k)) return true;
		return false;
	});

	/** Signed difference between the local edit set and what the engine has,
	 * shown in the pending-changes bar. */
	const pendingDelta = $derived(
		pending.size - (passthroughConfig.devices || []).length,
	);

	async function applyPassthrough() {
		if (deniedByRole()) return;
		saving = true;
		const addresses = [...pending];
		const result = await withToast(
			() => client.call<PassthroughConfig>('system.passthrough.update', { addresses }),
			i18n.t('hardware.passthroughSaved'),
		);
		if (result) {
			passthroughConfig = result;
			pending = new Set((result.devices || []).map((d) => d.address));
			rebootState.set();
		}
		saving = false;
	}

	async function refresh() {
		refreshing = true;
		await load();
		refreshing = false;
	}

	function toggle(id: number) {
		if (expanded.has(id)) expanded.delete(id);
		else expanded.add(id);
		expanded = new Set(expanded);
	}

	function expandAll() {
		expanded = new Set(filteredGroups.map((g) => g.id));
	}

	function collapseAll() {
		expanded = new Set();
	}

	/** Single-line description for a device. Falls back through human
	 * names → numeric IDs so the user always sees something useful even
	 * on bleeding-edge hardware where pci.ids has no entry. */
	function describe(d: PciDevice): string {
		const vendor = d.vendor_name ?? d.vendor_id;
		const device = d.device_name ?? d.device_id;
		return `${vendor} ${device}`;
	}

	/** Group is "active for passthrough" if any device in it is bound to
	 * vfio-pci. We highlight these so users can see at a glance which
	 * groups are currently claimed for VMs. */
	function isPassthroughGroup(g: IommuGroup): boolean {
		return g.devices.some((d) => d.driver === 'vfio-pci');
	}

	function driverBadgeVariant(driver: string | null): 'default' | 'secondary' | 'outline' {
		if (!driver) return 'outline';
		if (driver === 'vfio-pci') return 'default';
		return 'secondary';
	}

	let filteredGroups = $derived.by(() => {
		const q = filter.trim().toLowerCase();
		if (!q) return groups;
		return groups.filter((g) =>
			g.devices.some((d) => {
				const haystack = [
					d.bdf,
					d.vendor_id,
					d.device_id,
					d.vendor_name,
					d.device_name,
					d.class_name,
					d.driver,
				]
					.filter(Boolean)
					.join(' ')
					.toLowerCase();
				return haystack.includes(q);
			}),
		);
	});

	onMount(load);
	onDestroy(stopGuestPoll);
</script>
<!-- Heading level 1 for this route: the shell repeats the same text in the top
     bar, but a screen-reader user needs a heading landmark on the page itself. -->
	<h1 class="sr-only">{i18n.t('nav.hardware')}</h1>


<div class="mb-4 flex items-center justify-between">
	<div>
		<p class="text-sm text-muted-foreground">{i18n.t('hardware.subtitle')}</p>
	</div>
	<Button size="sm" variant="secondary" onclick={refresh} disabled={refreshing}>
		<RefreshCw class={refreshing ? 'animate-spin' : ''} size={14} />
		{i18n.t('common.reload')}
	</Button>
</div>

{#if loading}
	<Card>
		<CardContent class="py-12 text-center text-sm text-muted-foreground"
			>{i18n.t('hardware.loading')}</CardContent
		>
	</Card>
{:else}
	<!-- ── Hardware overview cards ─────────────────────────────────── -->
	<div class="mb-6 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
		<Card>
			<CardContent class="pt-4 pb-3">
				<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					{i18n.t('hardware.cardSystem')}
				</h3>
				{#if summary?.system}
					<div class="text-sm font-medium">
						{summary.system.manufacturer ?? i18n.t('hardware.unknown')}
						{summary.system.product ?? ''}
					</div>
					{#if summary.system.version}
						<div class="text-xs text-muted-foreground">v{summary.system.version}</div>
					{/if}
				{:else}
					<div class="text-sm text-muted-foreground">—</div>
				{/if}
				{#if summary?.bios}
					<div class="mt-3 border-t border-border/40 pt-2 text-xs text-muted-foreground">
						BIOS: {summary.bios.vendor ?? '—'}
						{#if summary.bios.version} · {summary.bios.version}{/if}
						{#if summary.bios.release_date} · {summary.bios.release_date}{/if}
					</div>
				{/if}
			</CardContent>
		</Card>

		<Card>
			<CardContent class="pt-4 pb-3">
				<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					CPU
				</h3>
				{#if summary?.cpu}
					<div class="text-sm font-medium">{summary.cpu.model ?? i18n.t('hardware.unknown')}</div>
					<div class="mt-1 text-xs text-muted-foreground">
						{summary.cpu.physical_cores > 0
							? `${i18n.t(summary.cpu.physical_cores === 1 ? 'hardware.coreOne' : 'hardware.coreMany', { count: summary.cpu.physical_cores })} · `
							: ''}{i18n.t(summary.cpu.logical_cores === 1 ? 'hardware.threadOne' : 'hardware.threadMany', { count: summary.cpu.logical_cores })}
						{#if summary.cpu.max_mhz} · {formatFixed(summary.cpu.max_mhz / 1000, 2)} GHz{/if}
					</div>
				{:else}
					<div class="text-sm text-muted-foreground">—</div>
				{/if}
			</CardContent>
		</Card>

		<Card>
			<CardContent class="pt-4 pb-3">
				<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					{i18n.t('hardware.cardMemory')}
				</h3>
				{#if summary && summary.memory.slots_total > 0}
					<div class="text-sm font-medium">{formatBytes(summary.memory.total_bytes)}</div>
					<div class="mt-1 text-xs text-muted-foreground">
						{i18n.t('hardware.slotsPopulated', {
							used: summary.memory.slots_used,
							total: summary.memory.slots_total
						})}
						{#if summary.memory.ecc} · ECC{/if}
					</div>
				{:else}
					<div class="text-sm text-muted-foreground">—</div>
				{/if}
			</CardContent>
		</Card>

		<Card>
			<CardContent class="pt-4 pb-3">
				<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					USB
				</h3>
				<div class="text-sm font-medium">
					{i18n.t(
						(summary?.usb.length ?? 0) === 1 ? 'hardware.deviceOne' : 'hardware.deviceMany',
						{ count: summary?.usb.length ?? 0 }
					)}
				</div>
				{#if summary?.usb.length}
					<div class="mt-1 text-xs text-muted-foreground">
						{summary.usb
							.slice(0, 3)
							.map((d) => d.description.split(' ').slice(0, 3).join(' '))
							.join(' · ')}{summary.usb.length > 3 ? ' · …' : ''}
					</div>
				{/if}
			</CardContent>
		</Card>

		<Card>
			<CardContent class="pt-4 pb-3">
				<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					TPM
				</h3>
				{#if !summary?.tpm}
					<div class="text-sm font-medium">{i18n.t('hardware.tpmNotPresent')}</div>
					<div class="mt-1 text-xs text-muted-foreground">
						{i18n.t('hardware.tpmAbsentHelp')}
					</div>
				{:else}
					{@const tpm = summary.tpm}
					{@const isTpm2 = tpm.version_major === 2}
					{@const usable = isTpm2 && tpm.rm_available}
					<div class="text-sm font-medium">
						{#if tpm.version_major}
							TPM {tpm.version_major}.0
						{:else}
							{i18n.t('hardware.tpmVersionUnknown')}
						{/if}
						{#if usable}
							<span class="ml-1 text-xs text-success-foreground">· {i18n.t('hardware.tpmReady')}</span>
						{:else if isTpm2}
							<span class="ml-1 text-xs text-warning-foreground">· {i18n.t('hardware.tpmNoRm')}</span>
						{:else}
							<span class="ml-1 text-xs text-warning-foreground"
								>· {i18n.t('hardware.tpmIncompatible')}</span
							>
						{/if}
					</div>
					{@const mfrCode = tpm.manufacturer?.trim()}
					{@const mfrFull = (mfrCode && TPM_MANUFACTURERS[mfrCode]) || mfrCode}
					{@const vendorLine = [mfrFull, tpm.vendor_string?.trim()].filter(Boolean).join(' ')}
					{#if vendorLine}
						<div class="mt-1 text-xs text-muted-foreground">{vendorLine}</div>
					{/if}
				{/if}
			</CardContent>
		</Card>

		<Card>
			<CardContent class="pt-4 pb-3">
				<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					Secure Boot
				</h3>
				{#if summary?.secure_boot.enabled === true}
					<div class="text-sm font-medium">
						{i18n.t('hardware.sbEnabled')}
						<span class="ml-1 text-xs text-success-foreground">· {i18n.t('hardware.sbEnforcing')}</span>
					</div>
					{#if summary.secure_boot.setup_mode === true}
						<div class="mt-1 text-xs text-warning-foreground">
							{i18n.t('hardware.sbSetupMode')}
						</div>
					{/if}
					{#if summary.secure_boot.measured_uki === true}
						<div class="mt-1 text-xs text-success-foreground">
							{i18n.t('hardware.sbMeasuredUki')}
						</div>
					{/if}
				{:else if summary?.secure_boot.unsupported === true}
					<div class="text-sm font-medium">
						{i18n.t('hardware.sbUnsupported')}
						<span class="ml-1 text-xs text-muted-foreground">· {i18n.t('hardware.sbLacksSb')}</span>
					</div>
					<div class="mt-1 text-xs text-muted-foreground">
						{i18n.t('hardware.sbUnsupportedHelp')}
					</div>
				{:else if summary?.secure_boot.enabled === false}
					<div class="text-sm font-medium">
						{i18n.t('hardware.sbDisabled')}
						<span class="ml-1 text-xs text-warning-foreground">· {i18n.t('hardware.sbNotEnforcing')}</span>
					</div>
					<div class="mt-1 text-xs text-muted-foreground">
						{i18n.t('hardware.sbDisabledHelp')}
					</div>
					{#if sbReadinessLoading}
						<div class="mt-2 text-xs text-muted-foreground">{i18n.t('hardware.sbChecking')}</div>
					{:else if sbReadiness?.ready}
						<div class="mt-2 text-xs text-success-foreground">
							✓ {i18n.t('hardware.sbReadyShort')}
						</div>
					{:else if sbReadiness}
						<div class="mt-2 text-xs text-warning-foreground">
							{i18n.t('hardware.sbNotReadyShort')}
						</div>
					{/if}
				{:else}
					<div class="text-sm font-medium">{i18n.t('hardware.unknownState')}</div>
					<div class="mt-1 text-xs text-muted-foreground">
						{summary?.secure_boot.note ?? i18n.t('hardware.sbNoStatus')}
					</div>
				{/if}
			</CardContent>
		</Card>
	</div>

	<!-- ── Hardware sensors (kernel hwmon): temperatures, fans, voltages ─── -->
	{#if sensors !== null}
		<div class="mb-6">
			<SensorsCard report={sensors} showEmpty />
		</div>
	{/if}

	<!-- ── VM guest tools (only when running under a hypervisor, or already opted in) ─── -->
	{#if guestTools && (guestTools.is_vm || guestTools.enabled)}
		{@const hv = guestTools.hypervisor}
		{@const hvLabel =
			hv === 'vmware'
				? 'VMware / ESXi'
				: hv === 'microsoft'
					? 'Hyper-V'
					: hv === 'kvm' || hv === 'qemu'
						? 'KVM / QEMU'
						: hv}
		{@const building = guestTools.rebuild_state === 'running'}
		{@const failed = guestTools.rebuild_state === 'failed'}
		<Card class="mb-6">
			<CardContent class="pt-4 pb-3">
				<div class="mb-2 flex items-baseline justify-between">
					<h3 class="text-sm font-semibold">{i18n.t('hardware.guestTitle')}</h3>
					<span class="text-xs text-muted-foreground">
						{i18n.t('hardware.guestDetected')} <span class="font-mono">{hvLabel}</span>
					</span>
				</div>

				{#if hv === 'kvm' || hv === 'qemu'}
					<!-- KVM/QEMU is covered by the always-on QEMU guest agent;
						 nothing to enable here. -->
					<div class="text-sm">
						<span class="text-success-foreground">{i18n.t('hardware.guestActive')}</span> ·
						{i18n.t('hardware.guestKvmActive')}
					</div>
					<p class="mt-2 text-xs text-muted-foreground">
						{i18n.t('hardware.guestNoIp1')}
						<span class="font-mono">Options → QEMU Guest Agent</span>{i18n.t('hardware.guestNoIp2')}
					</p>
				{:else}
					<p class="mb-3 text-xs text-muted-foreground">
						{#if hv === 'vmware'}
							{i18n.t('hardware.guestVmware1')}
							<code class="font-mono">open-vm-tools</code>{i18n.t('hardware.guestVmware2')}
						{:else if hv === 'microsoft'}
							{i18n.t('hardware.guestHyperv')}
						{:else}
							{i18n.t('hardware.guestGeneric')}
						{/if}
					</p>

					<div class="flex items-center gap-3">
						{#if guestTools.enabled}
							<Button
								variant="outline"
								size="sm"
								disabled={guestBusy || building}
								onclick={() => setGuestTools(false)}
							>
								{i18n.t('hardware.disable')}
							</Button>
							{#if building}
								<span class="flex items-center gap-2 text-xs text-warning-foreground">
									<RefreshCw class="h-3 w-3 animate-spin" /> {i18n.t('hardware.rebuilding')}
								</span>
							{:else if failed}
								<span class="text-xs text-destructive-foreground">{i18n.t('hardware.rebuildFailed')}</span>
							{:else}
								<Badge variant="outline" class="text-success-foreground">{i18n.t('hardware.enabledBadge')}</Badge>
							{/if}
						{:else}
							<Button
								size="sm"
								disabled={guestBusy || building}
								onclick={() => setGuestTools(true)}
							>
								{building ? i18n.t('hardware.building') : i18n.t('hardware.enable')}
							</Button>
							{#if building}
								<span class="flex items-center gap-2 text-xs text-warning-foreground">
									<RefreshCw class="h-3 w-3 animate-spin" /> {i18n.t('hardware.rebuilding')}
								</span>
							{:else if failed}
								<span class="text-xs text-destructive-foreground">{i18n.t('hardware.rebuildFailed')}</span>
							{/if}
						{/if}
					</div>

					{#if (building || failed) && guestTools.log_tail}
						<pre class="mt-3 max-h-48 overflow-auto rounded border border-border bg-muted/30 p-2 text-[11px] leading-snug text-muted-foreground whitespace-pre-wrap">{guestTools.log_tail}</pre>
					{/if}
				{/if}
			</CardContent>
		</Card>
	{/if}

	<!-- ── Secure Boot readiness checklist (only when SB is currently off + capable) ─── -->
	{#if sbReadiness}
		<Card class="mb-6">
			<CardContent class="pt-4 pb-3">
				<div class="mb-3 flex items-baseline justify-between">
					<h3 class="text-sm font-semibold">{i18n.t('hardware.sbReadinessTitle')}</h3>
					{#if sbReadiness.ready}
						<span class="text-xs text-success-foreground">{i18n.t('hardware.sbAllChecksPass')}</span>
					{:else}
						<span class="text-xs text-warning-foreground">{i18n.t('hardware.sbNotReady')}</span>
					{/if}
				</div>

				{#if !sbReadiness.ready && sbReadiness.blocker}
					<div class="mb-3 rounded border border-amber-700/40 bg-warning/40 px-3 py-2 text-xs text-warning-foreground">
						<strong>{i18n.t('hardware.sbBlocker')}</strong> {sbReadiness.blocker}
					</div>
				{/if}

				<!-- Per-check rows. Each row is one of ✓ (pass), ✗ (fail),
					 or — (not applicable / unknown). Inlined rather than
					 abstracted into a snippet because each row's params
					 are short and the local repetition is more readable
					 than a typed snippet helper. -->
				<div class="flex items-start gap-3 py-1 text-xs">
					<span class="w-4 shrink-0 font-mono">
						{#if sbReadiness.uefi_boot}<span class="text-success-foreground">✓</span>
						{:else}<span class="text-warning-foreground">✗</span>{/if}
					</span>
					<span class="flex-1">{i18n.t('hardware.sbCheckUefi')}</span>
				</div>

				<div class="flex items-start gap-3 py-1 text-xs">
					<span class="w-4 shrink-0 font-mono">
						{#if sbReadiness.sb_supported_by_firmware === true}<span class="text-success-foreground">✓</span>
						{:else if sbReadiness.sb_supported_by_firmware === false}<span class="text-warning-foreground">✗</span>
						{:else}<span class="text-muted-foreground">—</span>{/if}
					</span>
					<span class="flex-1">{i18n.t('hardware.sbCheckFirmware')}</span>
				</div>

				<div class="flex items-start gap-3 py-1 text-xs">
					<span class="w-4 shrink-0 font-mono">
						{#if sbReadiness.sb_currently_off === true}<span class="text-success-foreground">✓</span>
						{:else if sbReadiness.sb_currently_off === false}<span class="text-warning-foreground">✗</span>
						{:else}<span class="text-muted-foreground">—</span>{/if}
					</span>
					<span class="flex-1">{i18n.t('hardware.sbCheckOff')}</span>
				</div>

				<div class="flex items-start gap-3 py-1 text-xs">
					<span class="w-4 shrink-0 font-mono">
						{#if sbReadiness.tpm2_available}<span class="text-success-foreground">✓</span>
						{:else}<span class="text-warning-foreground">✗</span>{/if}
					</span>
					<span class="flex-1">{i18n.t('hardware.sbCheckTpm2')}</span>
				</div>

				<div class="flex items-start gap-3 py-1 text-xs">
					<span class="w-4 shrink-0 font-mono">
						{#if sbReadiness.esp_free_bytes === null}<span class="text-muted-foreground">—</span>
						{:else if sbReadiness.esp_free_bytes >= sbReadiness.esp_required_bytes}<span class="text-success-foreground">✓</span>
						{:else}<span class="text-warning-foreground">✗</span>{/if}
					</span>
					<span class="flex-1">
						{i18n.t('hardware.sbCheckEsp')}
						{#if sbReadiness.esp_free_bytes !== null}
							<span class="ml-1 text-muted-foreground">
								· {i18n.t('hardware.sbEspDetail', {
									free: formatBytes(sbReadiness.esp_free_bytes),
									required: formatBytes(sbReadiness.esp_required_bytes)
								})}
							</span>
						{:else}
							<span class="ml-1 text-muted-foreground">· {i18n.t('hardware.sbEspNoMount')}</span>
						{/if}
					</span>
				</div>

				<div class="flex items-start gap-3 py-1 text-xs">
					<span class="w-4 shrink-0 font-mono">
						{#if sbReadiness.wrapper_has_lanzaboote_input === true}<span class="text-success-foreground">✓</span>
						{:else}<span class="text-muted-foreground">—</span>{/if}
					</span>
					<span class="flex-1">
						{i18n.t('hardware.sbCheckWrapper')}
						{#if sbReadiness.wrapper_has_lanzaboote_input === false}
							<span class="ml-1 text-muted-foreground">
								· {i18n.t('hardware.sbWrapperAuto')}
							</span>
						{:else if sbReadiness.wrapper_has_lanzaboote_input === null}
							<span class="ml-1 text-muted-foreground">
								· {i18n.t('hardware.sbWrapperUnreadable')}
							</span>
						{/if}
					</span>
				</div>

				<div class="flex items-start gap-3 py-1 text-xs">
					<span class="w-4 shrink-0 font-mono">
						{#if sbReadiness.sbctl_keys_already_generated}<span class="text-success-foreground">✓</span>
						{:else}<span class="text-muted-foreground">—</span>{/if}
					</span>
					<span class="flex-1">
						{i18n.t('hardware.sbCheckSbctl')}
						{#if !sbReadiness.sbctl_keys_already_generated}
							<span class="ml-1 text-muted-foreground">
								· {i18n.t('hardware.sbSbctlLater')}
							</span>
						{/if}
					</span>
				</div>

				<div class="mt-3 border-t border-border/40 pt-3 text-xs text-muted-foreground">
					{#if sbReadiness.ready}
						{i18n.t('hardware.sbReadyNote')}
					{:else}
						{i18n.t('hardware.sbBlockedNote')}
					{/if}
				</div>
			</CardContent>
		</Card>
	{/if}

	<!-- ── Secure Boot enrollment ceremony (experimental) ─────────────
		 Renders when readiness is all-green (the SB-capable box can
		 take the next step) OR when an enrollment is already in flight
		 (so the wizard remains visible after the operator's reboot
		 dance even if readiness now reports SB-already-on, which would
		 hide the readiness card). The component itself decides what
		 to show per phase. -->
	<SecureBootEnrollmentWizard
		visible={sbReadiness?.ready === true
			|| (summary?.secure_boot.enabled === true)}
		manufacturer={summary?.system?.manufacturer}
	/>

	<!-- ── DIMM detail (collapsed by default) ──────────────────────── -->
	{#if summary && summary.memory.dimms.length > 0}
		<Card class="mb-6">
			<CardContent class="p-0">
				<button
					onclick={() => (showAllDimms = !showAllDimms)}
					class="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-accent/50"
				>
					{#if showAllDimms}
						<ChevronDown size={16} class="text-muted-foreground" />
					{:else}
						<ChevronRight size={16} class="text-muted-foreground" />
					{/if}
					<span class="text-sm font-medium">{i18n.t('hardware.memorySlots')}</span>
					<span class="text-xs text-muted-foreground">
						{i18n.t('hardware.dimmsPopulated', {
							used: summary.memory.slots_used,
							total: summary.memory.dimms.length
						})}
					</span>
				</button>
				{#if showAllDimms}
					<div class="border-t border-border bg-muted/20 px-4 py-3">
						<table class="w-full text-sm">
							<thead>
								<tr
									class="text-left text-[0.7rem] uppercase tracking-wide text-muted-foreground"
								>
									<th class="pb-2 font-medium">{i18n.t('hardware.colSlot')}</th>
									<th class="pb-2 font-medium">{i18n.t('hardware.colSize')}</th>
									<th class="pb-2 font-medium">{i18n.t('hardware.colType')}</th>
									<th class="pb-2 font-medium">{i18n.t('hardware.colSpeed')}</th>
									<th class="pb-2 font-medium">{i18n.t('hardware.colManufacturer')}</th>
									<th class="pb-2 font-medium">{i18n.t('hardware.colPartNumber')}</th>
								</tr>
							</thead>
							<tbody>
								<!-- Unkeyed: firmware can repeat Locator across banks (#1071). -->
								{#each summary.memory.dimms as dimm}
									<tr class="border-t border-border/40 {dimm.size_bytes === 0 ? 'opacity-50' : ''}">
										<td class="py-2 pr-3 font-mono text-xs">{dimm.locator}</td>
										<td class="py-2 pr-3"
											>{dimm.size_bytes === 0 ? '—' : formatBytes(dimm.size_bytes)}</td
										>
										<td class="py-2 pr-3 text-xs">{dimm.mem_type ?? '—'}</td>
										<td class="py-2 pr-3 text-xs"
											>{dimm.speed_mts ? `${dimm.speed_mts} MT/s` : '—'}</td
										>
										<td class="py-2 pr-3 text-xs">{dimm.manufacturer ?? '—'}</td>
										<td class="py-2 font-mono text-xs">{dimm.part_number ?? '—'}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{/if}
			</CardContent>
		</Card>
	{/if}

	<!-- ── IOMMU group tree ───────────────────────────────────────── -->
	{#if groups.length === 0}
		<Card>
			<CardContent class="py-8 text-center">
				<p class="mb-1 font-medium">{i18n.t('hardware.noIommuGroups')}</p>
				<p class="text-sm text-muted-foreground">
					{i18n.t('hardware.noIommuBody1')}
					<code class="font-mono">intel_iommu=on amd_iommu=on iommu=pt</code>{i18n.t(
						'hardware.sentenceEnd'
					)}
				</p>
			</CardContent>
		</Card>
	{:else}
	<h2 class="mb-3 text-base font-semibold">{i18n.t('hardware.iommuGroups')}</h2>
	<p class="mb-3 max-w-3xl text-xs text-muted-foreground">
		{i18n.t('hardware.iommuLead1')}
		<code class="font-mono">vfio-pci</code> {i18n.t('hardware.iommuLead2')}
		<strong>{i18n.t('hardware.iommuAll')}</strong> {i18n.t('hardware.iommuLead3')}
	</p>

	{#if dirty}
		<div
			class="mb-3 flex items-center gap-3 rounded-lg border border-amber-700 bg-warning/40 px-4 py-2.5 text-sm"
		>
			<span class="font-medium text-warning-foreground">{pendingDelta >= 0 ? '+' : ''}{i18n.t(pendingDelta === 1 ? 'hardware.changeOne' : 'hardware.changeMany', { count: pendingDelta })}</span>
			<span class="text-xs text-warning-foreground/80">
				{i18n.t('hardware.applyWarn1')}
				<code class="font-mono">/etc/nixos/passthrough.nix</code> {i18n.t('hardware.applyWarn2')}
			</span>
			<div class="ml-auto flex gap-2">
				<Button size="xs" variant="ghost" onclick={discardPending} disabled={saving}
					>{i18n.t('hardware.discard')}</Button
				>
				<Button size="xs" onclick={applyPassthrough} disabled={saving}>
					{saving ? i18n.t('hardware.saving') : i18n.t('common.apply')}
				</Button>
			</div>
		</div>
	{/if}

	<div class="mb-3 flex items-center gap-3">
		<input
			bind:value={filter}
			placeholder={i18n.t('hardware.filterPlaceholder')}
			class="h-9 flex-1 max-w-md rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
		/>
		<Button size="xs" variant="ghost" onclick={expandAll}>{i18n.t('hardware.expandAll')}</Button>
		<Button size="xs" variant="ghost" onclick={collapseAll}>{i18n.t('hardware.collapseAll')}</Button>
		<span class="ml-auto text-xs text-muted-foreground">
			{i18n.t('hardware.groupsShown', {
				shown: filteredGroups.length,
				total: groups.length
			})}
		</span>
	</div>

	<div class="space-y-2">
		{#each uniqueKeys(filteredGroups, (group) => group.id, 'hardware.iommuGroups') as { key: listKey, item: group } (listKey)}
			{@const passthrough = isPassthroughGroup(group)}
			<Card>
				<CardContent class="p-0">
					<button
						onclick={() => toggle(group.id)}
						class="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-accent/50"
					>
						{#if expanded.has(group.id)}
							<ChevronDown size={16} class="text-muted-foreground" />
						{:else}
							<ChevronRight size={16} class="text-muted-foreground" />
						{/if}
						<span class="font-mono text-sm">{i18n.t('hardware.groupLabel', { id: group.id })}</span>
						<span class="text-xs text-muted-foreground"
							>{i18n.t(
								group.devices.length === 1 ? 'hardware.deviceOne' : 'hardware.deviceMany',
								{ count: group.devices.length }
							)}</span
						>
						{#if passthrough}
							<Badge variant="default" class="ml-1 text-[0.6rem]"
								>{i18n.t('hardware.passthrough')}</Badge
							>
						{/if}
						<span class="ml-auto truncate text-xs text-muted-foreground">
							{group.devices
								.map((d) => d.device_name ?? d.device_id)
								.slice(0, 2)
								.join(' · ')}{group.devices.length > 2 ? ' · …' : ''}
						</span>
					</button>

					{#if expanded.has(group.id)}
						<div class="border-t border-border bg-muted/20 px-4 py-3">
							<table class="w-full text-sm">
								<thead>
									<tr class="text-left text-[0.7rem] uppercase tracking-wide text-muted-foreground">
										<th class="pb-2 font-medium">BDF</th>
										<th class="pb-2 font-medium">{i18n.t('hardware.colClass')}</th>
										<th class="pb-2 font-medium">{i18n.t('hardware.colDevice')}</th>
										<th class="pb-2 font-medium">{i18n.t('hardware.colIds')}</th>
										<th class="pb-2 font-medium">{i18n.t('hardware.colDriver')}</th>
										<th class="pb-2 font-medium">{i18n.t('hardware.passthrough')}</th>
									</tr>
								</thead>
								<tbody>
									{#each uniqueKeys(group.devices, (device) => device.bdf, 'hardware.iommuDevices') as { key: listKey, item: device } (listKey)}
										{@const key = devKey(device)}
										{@const marked = pending.has(key)}
										<tr class="border-t border-border/40">
											<td class="py-2 pr-3 font-mono text-xs">{device.bdf}</td>
											<td class="py-2 pr-3 text-xs text-muted-foreground"
												>{device.class_name ?? device.class_id}</td
											>
											<td class="py-2 pr-3">{describe(device)}</td>
											<td class="py-2 pr-3 font-mono text-xs text-muted-foreground"
												>{device.vendor_id}:{device.device_id}</td
											>
											<td class="py-2 pr-3">
												<Badge variant={driverBadgeVariant(device.driver)} class="text-[0.65rem]">
													{device.driver ?? i18n.t('hardware.unbound')}
												</Badge>
											</td>
											<td class="py-2">
												<label class="inline-flex cursor-pointer items-center gap-2 text-xs">
													<input
														type="checkbox"
														checked={marked}
														onchange={() => togglePassthrough(device)}
														class="h-3.5 w-3.5 cursor-pointer"
													/>
													<span class="text-muted-foreground">
														{marked ? i18n.t('hardware.markVfio') : ''}
													</span>
												</label>
											</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{/if}
				</CardContent>
			</Card>
		{/each}
	</div>
	{/if}
{/if}
