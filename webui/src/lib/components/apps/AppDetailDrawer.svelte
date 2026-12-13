<script lang="ts">
	/**
	 * The app detail DRAWER — the application centre's "navigate away" replacement.
	 *
	 * Before R2, every per-app fact lived in a row of a wide table and every action
	 * navigated somewhere else (logs modal, terminal, edit form, remove confirm).
	 * A desktop app does not do that: you click an app and it opens a panel next to
	 * the grid, the grid stays where it was, and closing the panel returns you to
	 * the same place in the list.
	 *
	 * It renders through `$lib/components/ui/drawer` (R2-06's unified surface)
	 * rather than a hand-rolled overlay, so it inherits — instead of re-inventing —
	 * the focus trap and focus restore, the body scroll lock, `role="dialog"` with
	 * a real accessible name, and Escape routed through the project's single
	 * dismiss stack (DESKTOP.md C7: Escape closes the topmost drawer, never the
	 * window). `showHeader={false}` is used because this panel draws its own
	 * identity row (icon + name + status badges); the primitive still renders the
	 * title screen-reader-only, so the dialog is never nameless.
	 *
	 * Presentational on purpose. It owns no RPC and no business rule:
	 *   - what "the app's data" is comes from `dataLocations()` in
	 *     `$lib/apps-view-state` (a pure function, unit-tested);
	 *   - the template link is resolved by the view from `App.template_id` against
	 *     the template library, and "updatable" is decided by
	 *     `isUpdatableFromTemplate()` — this component only renders the verdict;
	 *   - every action is a callback, so the view stays the only place that talks
	 *     to the engine (no second deploy path, no hidden RPC).
	 */
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Drawer } from '$lib/components/ui/drawer';
	import AppIcon from '$lib/components/AppIcon.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes, formatFixed } from '$lib/format';
	import { appdataLocation, dataLocations } from '$lib/apps-view-state';
	import { X } from '@lucide/svelte';
	import type {
		App,
		AppConfig,
		AppContainer,
		AppIngress,
		AppStats,
		RegistryCredential
	} from '$lib/types';

	interface Props {
		/** The selected app; null closes the drawer. */
		app: App | null;
		stats?: AppStats | null;
		ingress?: AppIngress | null;
		/** `apps.config` for a simple app (bind sources live here); null otherwise. */
		config?: AppConfig | null;
		/** `apps.status.appdata_path` — the real path behind the stable `/appdata`. */
		appdataPath?: string | null;
		templateName?: string | null;
		templateVersion?: number | null;
		templateUpdatable?: boolean;
		templateUpdating?: boolean;
		templateError?: string;
		lockedFs?: string | null;
		credentials?: RegistryCredential[];
		/** Docker runtime state: actions are offered but explained when it is down. */
		runtimeRunning?: boolean;
		/** Reverse-proxy URL, or null when the app has no ingress route. */
		proxyHref?: string | null;
		/** `http://host:port` direct link, or null when the app publishes no TCP port. */
		directHref?: string | null;
		switchingIngress?: boolean;
		onclose: () => void;
		onstart: () => void;
		onstop: () => void;
		onrestart: () => void;
		onlogs: () => void;
		oninspect: () => void;
		onshell: () => void;
		/** Re-pull the image (streams through the same deploy channel). */
		onpull: () => void;
		onsubdomain: () => void;
		onedit: () => void;
		onremove: () => void;
		onupdate: () => void;
		/** Unlock the filesystem this app's data lives on (encrypted volumes). */
		onunlock: () => void;
		/** Re-point the reverse proxy at another published TCP port. */
		onsetingress: (port: number) => void;
		oncontaineraction: (container: AppContainer, action: 'shell' | 'logs' | 'inspect') => void;
	}

	let {
		app = null,
		stats = null,
		ingress = null,
		config = null,
		appdataPath = null,
		templateName = null,
		templateVersion = null,
		templateUpdatable = false,
		templateUpdating = false,
		templateError = '',
		lockedFs = null,
		credentials = [],
		runtimeRunning = false,
		proxyHref = null,
		directHref = null,
		switchingIngress = false,
		onclose,
		onstart,
		onstop,
		onrestart,
		onlogs,
		oninspect,
		onshell,
		onpull,
		onsubdomain,
		onedit,
		onremove,
		onupdate,
		onunlock,
		onsetingress,
		oncontaineraction
	}: Props = $props();

	/** Bind sources the deploy actually mapped — the honest "where data lives". */
	const locations = $derived(dataLocations(config?.volumes ?? null));
	const appdataRoot = $derived(appdataLocation(appdataPath));
	/** Published ports, in the order the engine reported them. */
	const ports = $derived(app?.ports ?? []);
	const primaryHostPort = $derived(ingress?.host_port ?? null);
	const containers = $derived(app?.containers ?? []);
</script>

<Drawer
	open={app !== null}
	title={app?.name ?? ''}
	description={app ? `${app.kind} · ${app.status}` : ''}
	showHeader={false}
	onOpenChange={(open) => {
		if (!open) onclose();
	}}
>
	{#if app}
		<div class="mb-4 flex items-center gap-3 border-b border-border pb-3">
			<AppIcon {app} size={36} />
			<div class="min-w-0 flex-1">
				<p class="truncate text-base font-semibold">{app.name}</p>
				<div class="flex flex-wrap items-center gap-1.5 pt-1">
					<Badge variant="outline">{app.kind}</Badge>
					<Badge variant={app.status === 'running' ? 'default' : 'secondary'}>{app.status}</Badge>
					{#if app.unsafe_mode}
						<Badge
							class="border-amber-500/40 bg-amber-500/15 text-warning-foreground"
							variant="outline"
							title={i18n.t('apps.unsafeBadgeTitle')}
						>
							{i18n.t('apps.unsafeBadge')}
						</Badge>
					{/if}
					{#if lockedFs}
						<Badge
							class="border-amber-500/40 bg-amber-500/15 text-warning-foreground"
							variant="outline"
							title={i18n.t('apps.lockedFsTitle')}
						>
							{i18n.t('apps.onFs', { fs: lockedFs })}
						</Badge>
					{/if}
				</div>
			</div>
			<Button variant="ghost" size="icon-sm" aria-label={i18n.t('common.close')} onclick={onclose}>
				<X size={16} aria-hidden="true" />
			</Button>
		</div>

		<div class="space-y-5">
			<!-- Reach the app: the one thing an operator opens this panel to do. -->
			<div class="flex flex-wrap gap-2">
				{#if proxyHref}
					<Button size="sm" href={proxyHref} target="_blank">{i18n.t('apps.open')}</Button>
				{/if}
				{#if directHref}
					<Button size="sm" variant="outline" href={directHref} target="_blank">
						{i18n.t('apps.drawerDirect')}
					</Button>
				{/if}
				{#if !proxyHref && !directHref}
					<span class="text-xs text-muted-foreground">{i18n.t('apps.drawerNoUrl')}</span>
				{/if}
			</div>

			<!-- Lifecycle -->
			<div class="flex flex-wrap gap-2">
				{#if runtimeRunning}
					{#if app.status === 'running' || app.status === 'restarting'}
						<Button size="sm" variant="outline" onclick={onstop}>{i18n.t('apps.stop')}</Button>
						<Button size="sm" variant="outline" onclick={onrestart}>{i18n.t('apps.restart')}</Button>
						<Button size="sm" variant="outline" onclick={onshell}>{i18n.t('apps.shell')}</Button>
					{:else}
						<Button size="sm" variant="outline" onclick={onstart}>{i18n.t('apps.start')}</Button>
					{/if}
					<Button size="sm" variant="outline" onclick={onlogs}>{i18n.t('apps.logs')}</Button>
					<Button size="sm" variant="outline" onclick={onpull}>{i18n.t('apps.pullImage')}</Button>
					{#if app.kind === 'simple'}
						<Button size="sm" variant="outline" onclick={oninspect}>{i18n.t('apps.inspect')}</Button>
					{/if}
					{#if ports.some((p) => (p.protocol ?? 'tcp').toLowerCase() === 'tcp')}
						<Button size="sm" variant="outline" onclick={onsubdomain}>
							{i18n.t('apps.subdomainMenuItem')}
						</Button>
					{/if}
					<Button size="sm" variant="outline" onclick={onedit}>{i18n.t('apps.edit')}</Button>
					{#if lockedFs}
						<Button size="sm" variant="outline" onclick={onunlock}>
							{i18n.t('apps.unlockFilesystem', { fs: lockedFs })}
						</Button>
					{/if}
					<Button size="sm" variant="destructive" onclick={onremove}>
						{i18n.t('common.remove')}
					</Button>
				{:else}
					<span class="text-xs text-muted-foreground">{i18n.t('apps.dockerStopped')}</span>
				{/if}
			</div>

			<!-- Live usage -->
			<section>
				<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					{i18n.t('apps.drawer.usage')}
				</h3>
				<dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
					<dt class="text-muted-foreground">CPU</dt>
					<dd class="text-right font-mono text-xs">
						{#if stats}{formatFixed(stats.cpu_percent, 1)}%{:else}—{/if}
					</dd>
					<dt class="text-muted-foreground">{i18n.t('apps.memory')}</dt>
					<dd
						class="text-right font-mono text-xs"
						title={stats ? i18n.t('apps.cgroupLimit', { limit: formatBytes(stats.memory_limit_bytes) }) : ''}
					>
						{#if stats}{formatBytes(stats.memory_bytes)}{:else}—{/if}
					</dd>
					<dt class="text-muted-foreground">{i18n.t('apps.colNetIo')}</dt>
					<dd class="text-right font-mono text-xs">
						{#if stats}↓ {formatBytes(stats.net_rx_bytes)} ↑ {formatBytes(stats.net_tx_bytes)}{:else}—{/if}
					</dd>
					<dt class="text-muted-foreground">{i18n.t('apps.colDiskIo')}</dt>
					<dd class="text-right font-mono text-xs">
						{#if stats}R {formatBytes(stats.block_read_bytes)} W {formatBytes(stats.block_write_bytes)}{:else}—{/if}
					</dd>
				</dl>
			</section>

			<!-- Ports + ingress -->
			<section>
				<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					{i18n.t('apps.ports')}
				</h3>
				{#if ports.length === 0}
					<p class="text-xs text-muted-foreground">{i18n.t('apps.drawer.noPorts')}</p>
				{:else}
					<div class="flex flex-wrap gap-1.5">
						{#each ports as port (port.host_port + '/' + (port.protocol ?? 'tcp'))}
							{@const isTcp = (port.protocol ?? 'tcp').toLowerCase() === 'tcp'}
							{#if isTcp}
								<Button
									size="xs"
									variant={primaryHostPort === port.host_port ? 'default' : 'outline'}
									disabled={primaryHostPort === port.host_port || switchingIngress}
									title={primaryHostPort === port.host_port
										? i18n.t('apps.ingressCurrent')
										: i18n.t('apps.ingressClickToSet', { port: port.host_port })}
									onclick={() => onsetingress(port.host_port)}
								>
									{port.host_port}:{port.container_port}
								</Button>
							{:else}
								<Badge variant="outline" class="text-muted-foreground" title={i18n.t('apps.udpNoProxy')}>
									{port.host_port}:{port.container_port}/udp
								</Badge>
							{/if}
						{/each}
					</div>
				{/if}
			</section>

			<!-- Network -->
			{#if app.network}
				<section>
					<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
						{i18n.t('apps.network')}
					</h3>
					<p class="text-xs" title={i18n.t('apps.networkTooltip', { name: app.network })}>
						<span class="font-mono">{app.network}</span>
						{#if app.network_ip}
							<span class="text-muted-foreground"> @ {app.network_ip}</span>
						{/if}
					</p>
				</section>
			{/if}

			<!-- Storage: where the data actually is -->
			<section>
				<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					{i18n.t('apps.drawer.dataLocation')}
				</h3>
				{#if locations.length > 0}
					<ul class="space-y-1 text-xs">
						{#each locations as location (location)}
							<li class="break-all">
								<code class="font-mono">{location}</code>
								{#if config}
									{#each config.volumes.filter((v) => v.host_path === location) as volume (volume.name)}
										<span class="text-muted-foreground"> → {volume.mount_path}</span>
									{/each}
								{/if}
							</li>
						{/each}
					</ul>
				{:else}
					<p class="text-xs text-muted-foreground">{i18n.t('apps.drawer.noDataLocation')}</p>
				{/if}
				{#if appdataRoot}
					<p class="mt-2 text-xs text-muted-foreground">
						{i18n.t('apps.drawer.appdataRoot')} <code class="font-mono">{appdataRoot}</code>
					</p>
				{/if}
			</section>

			<!-- Template link: prove where this app came from, or say it cannot be proven -->
			<section>
				<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					{i18n.t('apps.drawer.template')}
				</h3>
				{#if templateName}
					<p class="text-xs">
						<span class="font-medium">{templateName}</span>
						{#if templateVersion !== null}
							<span class="text-muted-foreground">
								· {i18n.t('apps.drawer.templateVersion', { version: templateVersion })}
							</span>
						{/if}
					</p>
					<div class="mt-2">
						{#if templateUpdatable}
							<Button size="xs" variant="outline" disabled={templateUpdating} onclick={onupdate}>
								{templateUpdating ? i18n.t('apps.templates.updating') : i18n.t('apps.templates.update')}
							</Button>
						{:else}
							<p class="text-xs text-muted-foreground">{i18n.t('apps.templates.updateUnavailable')}</p>
						{/if}
					</div>
					{#if templateError}
						<p class="mt-1 text-xs text-destructive-foreground">
							{i18n.t('apps.templates.updateRefused', { error: templateError })}
						</p>
					{/if}
				{:else}
					<p class="text-xs text-muted-foreground">{i18n.t('apps.drawer.noTemplate')}</p>
				{/if}
			</section>

			<!-- Compose containers -->
			{#if containers.length > 0}
				<section>
					<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
						{i18n.t('apps.containersCount', { count: containers.length })}
					</h3>
					<ul class="space-y-2">
						{#each containers as container (container.name)}
							<li class="rounded-md border border-border/70 p-2">
								<div class="flex items-center gap-2">
									<span class="min-w-0 flex-1 truncate text-xs font-medium">{container.name}</span>
									<Badge variant={container.status === 'running' ? 'default' : 'secondary'}>
										{container.status}
									</Badge>
								</div>
								<p class="mt-1 break-all font-mono text-xs text-muted-foreground">{container.image}</p>
								{#if container.status === 'running' && container.container_id}
									<div class="mt-2 flex flex-wrap gap-1.5">
										<Button size="xs" variant="outline" onclick={() => oncontaineraction(container, 'shell')}>
											{i18n.t('apps.shell')}
										</Button>
										<Button size="xs" variant="outline" onclick={() => oncontaineraction(container, 'logs')}>
											{i18n.t('apps.logs')}
										</Button>
										<Button size="xs" variant="outline" onclick={() => oncontaineraction(container, 'inspect')}>
											{i18n.t('apps.inspect')}
										</Button>
									</div>
								{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/if}

			<!-- Properties -->
			<section>
				<h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					{i18n.t('apps.drawer.properties')}
				</h3>
				<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
					<dt class="text-muted-foreground">{i18n.t('apps.colImage')}</dt>
					<dd class="break-all text-right font-mono">{app.image}</dd>
					{#if app.created}
						<dt class="text-muted-foreground">{i18n.t('apps.drawer.created')}</dt>
						<dd class="text-right font-mono">{app.created}</dd>
					{/if}
					{#each credentials as credential (credential.id)}
						<dt class="text-muted-foreground">{i18n.t('apps.colRegistry')}</dt>
						<dd class="break-all text-right font-mono">{credential.label} · {credential.registry}</dd>
					{/each}
				</dl>
			</section>
		</div>
	{/if}
</Drawer>
