<script lang="ts">
	/**
	 * ATNAS UI v3 — DSM-style Control Panel home.
	 *
	 * A category landing page over EXISTING routes: it adds no RPC, no data and no
	 * authority of its own. Every chip is a real link to a page that owns its own
	 * permission gate, and a chip is only rendered when that href exists in the
	 * role-filtered navigation (resolveNavigation already applied the gate).
	 * Eight domains: files & media, storage, protection, apps & containers,
	 * network & connection, compute & virtualisation, monitoring & logs, system.
	 */
	import { getContext } from 'svelte';
	import {
		FolderOpen,
		Database,
		Shield,
		Box,
		Network,
		Cpu,
		ScrollText,
		Wrench,
		ChevronRight
	} from '@lucide/svelte';

	type LucideIcon = typeof FolderOpen;
	import {
		flattenNavigation,
		NAVIGATION_CONTEXT,
		navLabel,
		resolveNavigation,
		type NavigationContext
	} from '$lib/navigation';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Input } from '$lib/components/ui/input';
	import DomainGlyph from '$lib/components/DomainGlyph.svelte';

	interface Domain {
		id: string;
		icon: LucideIcon;
		gradient: string;
		title: [string, string];
		description: [string, string];
		hrefs: string[];
	}

	const DOMAINS: Domain[] = [
		{
			id: 'files-media',
			icon: FolderOpen,
			gradient: 'linear-gradient(135deg, #FFD60A, #FF9F0A)',
			title: ['Files & Media', '文件与媒体'],
			description: ['Browse, photos, downloads, sharing', '浏览、照片、下载、共享'],
			hrefs: ['/files', '/photos', '/downloads', '/sharing']
		},
		{
			id: 'storage',
			icon: Database,
			gradient: 'linear-gradient(135deg, #30D158, #0A8F5A)',
			title: ['Storage', '存储管理'],
			description: ['Filesystems, subvolumes, disks, usage', '文件系统、子卷、磁盘、空间分析'],
			hrefs: ['/filesystems', '/subvolumes', '/disks', '/storage', '/operations']
		},
		{
			id: 'protection',
			icon: Shield,
			gradient: 'linear-gradient(135deg, #5AC8FA, #32ADE6)',
			title: ['Protection', '数据保护'],
			description: ['Backups, snapshots, alerts', '备份、快照、告警'],
			hrefs: ['/backups', '/snapshots', '/alerts']
		},
		{
			id: 'apps',
			icon: Box,
			gradient: 'linear-gradient(135deg, #BF5AF2, #7B3FE4)',
			title: ['Apps & Containers', '应用与容器'],
			description: ['Applications and services', '应用与服务'],
			hrefs: ['/apps', '/services']
		},
		{
			id: 'network',
			icon: Network,
			gradient: 'linear-gradient(135deg, #64D2FF, #0A84FF)',
			title: ['Network & Connection', '网络与连接'],
			description: ['Firewall, TLS, ingress, VPN', '防火墙、TLS、入口、VPN'],
			hrefs: ['/firewall', '/tls', '/ingress', '/vpn']
		},
		{
			id: 'compute',
			icon: Cpu,
			gradient: 'linear-gradient(135deg, #5E5CE6, #3634D8)',
			title: ['Compute & Virtualisation', '计算与虚拟化'],
			description: ['Virtual machines and terminal', '虚拟机与终端'],
			hrefs: ['/vms', '/terminal']
		},
		{
			id: 'monitor',
			icon: ScrollText,
			gradient: 'linear-gradient(135deg, #8E8E93, #48484A)',
			title: ['Monitoring & Logs', '监控与日志'],
			description: ['Logs and scheduled tasks', '日志与计划任务'],
			hrefs: ['/logs', '/scheduler']
		},
		{
			id: 'system',
			icon: Wrench,
			gradient: 'linear-gradient(135deg, #FF6961, #FF3B30)',
			title: ['System', '系统工具'],
			description: ['Update, access, hardware, power', '更新、访问控制、硬件、电源'],
			hrefs: ['/update', '/users', '/hardware', '/ups', '/settings', '/licenses', '/help']
		}
	];

	const navigationContext = getContext<NavigationContext>(NAVIGATION_CONTEXT);
	const entries = $derived(resolveNavigation(navigationContext));
	const byHref = $derived(new Map(flattenNavigation(entries).map((item) => [item.href, item])));
	const zh = $derived(i18n.locale.startsWith('zh'));

	// v3.1 (R87): the Control Panel is a small workspace, not only a grid:
	// • search narrows the eight domains and their links,
	// • a domain can be opened into a two-pane view (grouped left nav + content).
	// Records still come only from the role/KVM-filtered navigation.
	let query = $state('');
	let selected = $state<string | null>(null);

	interface DomainView {
		domain: Domain;
		links: { href: string; label: string }[];
	}

	const view = $derived.by((): DomainView[] => {
		const q = query.trim().toLowerCase();
		const out: DomainView[] = [];
		for (const domain of DOMAINS) {
			const links = domain.hrefs
				.map((href) => byHref.get(href))
				.filter((item) => item !== undefined)
				.map((item) => ({ href: item.href, label: navLabel(item) }));
			if (links.length === 0) continue;
			if (!q) {
				out.push({ domain, links });
				continue;
			}
			const haystack = (zh
				? `${domain.title[1]} ${domain.description[1]}`
				: `${domain.title[0]} ${domain.description[0]}`
			).toLowerCase();
			const hitDomain = haystack.includes(q);
			const hitLinks = links.filter(
				(link) => link.label.toLowerCase().includes(q) || link.href.toLowerCase().includes(q)
			);
			if (!hitDomain && hitLinks.length === 0) continue;
			out.push({ domain, links: hitDomain ? links : hitLinks });
		}
		return out;
	});

	const selectedView = $derived(view.find((entry) => entry.domain.id === selected) ?? null);

	// R91: stay in the workspace while searching. If the query filters the selected
	// domain out, move the selection to the first matching domain instead of dropping
	// back to the overview (found on the real device: typing '存储' in the workspace
	// bounced to a one-card overview).
	$effect(() => {
		if (selected !== null && view.length > 0 && !view.some((entry) => entry.domain.id === selected)) {
			selected = view[0].domain.id;
		}
	});

	function domainTitle(domain: Domain): string {
		return zh ? domain.title[1] : domain.title[0];
	}
	function domainDescription(domain: Domain): string {
		return zh ? domain.description[1] : domain.description[0];
	}
</script>

<div
	class="mx-auto w-full max-w-[1280px] space-y-5 p-4 md:p-6"
	data-control-panel
	lang={zh ? 'zh-CN' : 'en'}
>
	<header class="flex flex-wrap items-end justify-between gap-3">
		<div>
			<h1 class="text-2xl font-semibold tracking-tight">{zh ? '控制面板' : 'Control Panel'}</h1>
			<p class="mt-1 max-w-[70ch] text-sm text-muted-foreground">
				{zh
					? '按 DSM 风格归类的八个入口。每一项都打开已有的管理页面，权限与功能沿用原页面。'
					: 'Eight domains in DSM style. Every entry opens an existing management page with its own permissions and behaviour.'}
			</p>
		</div>
		<Input
			type="search"
			class="h-8 w-56"
			aria-label={zh ? '搜索控制面板' : 'Search the Control Panel'}
			placeholder={zh ? '搜索设置…' : 'Search settings…'}
			bind:value={query}
		/>
	</header>

	{#if selectedView}
		{@const current = selectedView}
		<nav class="text-xs text-muted-foreground" aria-label={zh ? '当前位置' : 'Current location'}>
			<button
				type="button"
				class="rounded hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				onclick={() => (selected = null)}
			>
				{zh ? '控制面板' : 'Control Panel'}
			</button>
			<span aria-hidden="true" class="px-1">/</span>
			<span class="text-foreground">{domainTitle(current.domain)}</span>
		</nav>
		<div class="grid gap-4 md:grid-cols-[230px_1fr]" data-control-panel-workspace>
			<nav
				aria-label={zh ? '控制面板分类' : 'Control Panel categories'}
				class="h-fit rounded-xl border border-border/70 bg-card p-2 shadow-[var(--raised-shadow)]"
			>
				<ul class="space-y-0.5">
					{#each view as { domain, links } (domain.id)}
						<li>
							<button
								type="button"
								aria-current={domain.id === selected ? 'page' : undefined}
								onclick={() => (selected = domain.id)}
								class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm {domain.id === selected
									? 'bg-accent font-medium text-accent-foreground'
									: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}"
							>
								<span
									class="grid h-6 w-6 shrink-0 place-items-center rounded-[6px] text-white"
									style={`background-image: ${domain.gradient}`}
									aria-hidden="true"
								>
									<DomainGlyph id={domain.id} size={13} />
								</span>
								<span class="min-w-0 flex-1 truncate">{domainTitle(domain)}</span>
								<span class="text-xs text-muted-foreground">{links.length}</span>
							</button>
						</li>
					{/each}
				</ul>
			</nav>
			<section
				class="rounded-xl border border-border/70 bg-card p-4 shadow-[var(--raised-shadow)]"
				aria-labelledby="control-panel-section-title"
			>
				<h2 id="control-panel-section-title" class="text-base font-semibold">
					{domainTitle(current.domain)}
				</h2>
				<p class="mt-0.5 text-xs text-muted-foreground">{domainDescription(current.domain)}</p>
				<ul class="mt-3 divide-y divide-border/70">
					{#each current.links as link (link.href)}
						<li>
							<a
								href={link.href}
								class="flex items-center justify-between gap-3 rounded-md px-2 py-2.5 text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>
								<span>{link.label}</span>
								<ChevronRight size={14} aria-hidden="true" class="text-muted-foreground" />
							</a>
						</li>
					{/each}
				</ul>
			</section>
		</div>
	{:else if query.trim() && view.length === 0}
		<div
			class="rounded-xl border border-dashed border-border px-6 py-12 text-center text-sm text-muted-foreground"
			data-control-panel-empty
		>
			{i18n.t('controlPanel.noMatch', { query: query.trim() })}
		</div>
	{:else}
		{#if query.trim()}
			<p class="mb-2 text-xs text-muted-foreground" data-control-panel-match-count aria-live="polite">{i18n.t('controlPanel.matchCount', { query: query.trim(), domains: view.length })}</p>
		{/if}
		<div class="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
			{#each view as { domain, links } (domain.id)}
				<section
					class="flex flex-col rounded-xl border border-border/70 bg-card p-4 shadow-[var(--raised-shadow)]"
					aria-labelledby={`control-panel-${domain.id}`}
				>
					<div class="flex items-start gap-3">
						<span
							class="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
							style={`background-image: ${domain.gradient}`}
							aria-hidden="true"
						>
							<DomainGlyph id={domain.id} size={18} />
						</span>
						<div class="min-w-0">
							<h2 id={`control-panel-${domain.id}`} class="text-sm font-semibold">
								{domainTitle(domain)}
							</h2>
							<p class="mt-0.5 text-xs text-muted-foreground">
								{domainDescription(domain)}
							</p>
						</div>
					</div>
					<ul class="mt-3 flex flex-wrap gap-1.5">
						{#each links as item (item.href)}
							<li>
								<a
									href={item.href}
									class="inline-flex rounded-md border border-border/70 bg-background/60 px-2 py-1 text-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									>{item.label}</a
								>
							</li>
						{/each}
					</ul>
					<button
						type="button"
						class="mt-3 self-start rounded text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						onclick={() => (selected = domain.id)}
					>
						{zh ? '打开工作区' : 'Open workspace'} →
					</button>
				</section>
			{/each}
		</div>
	{/if}
</div>
