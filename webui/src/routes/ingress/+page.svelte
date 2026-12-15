<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { getClient } from '$lib/client';
	import { goto } from '$app/navigation';
	import type { CaddyRouteSummary } from '$lib/types';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';

	const client = getClient();

	let routes: CaddyRouteSummary[] = $state([]);
	let loading = $state(true);
	let error: string | null = $state(null);
	let poll: ReturnType<typeof setInterval> | null = null;

	async function refresh() {
		try {
			routes = await client.call<CaddyRouteSummary[]>('apps.caddy.routes');
			error = null;
		} catch (e) {
			error = e instanceof Error ? e.message :
				(typeof e === 'object' && e !== null && 'message' in e) ?
				String((e as { message: unknown }).message) : String(e);
		}
	}

	onMount(async () => {
		await refresh();
		loading = false;
		// 5s mirrors the Apps page's idle poll cadence. Caddy config
		// changes whenever someone installs/removes an app or flips a
		// subdomain; a static cached view would silently rot.
		poll = setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
	});

	onDestroy(() => {
		if (poll) { clearInterval(poll); poll = null; }
	});

	/** Group rows by Caddy server name so the HTTPS server's routes
	 * stay separate from the HTTP→HTTPS redirect on srv1. Sorted by
	 * server name (srv0 first) and then by match-kind so host routes
	 * cluster together. */
	const grouped = $derived.by(() => {
		const by_server = new Map<string, CaddyRouteSummary[]>();
		for (const r of routes) {
			if (!by_server.has(r.server)) by_server.set(r.server, []);
			by_server.get(r.server)!.push(r);
		}
		// Stable order within a group: host before path before catch_all,
		// then alphabetical by match_value within each kind. Keeps the
		// table predictable as Caddy reorders things underneath.
		const kindOrder: Record<string, number> = { host: 0, path: 1, catch_all: 2, other: 3 };
		for (const list of by_server.values()) {
			list.sort((a, b) => {
				const ko = (kindOrder[a.match_kind] ?? 9) - (kindOrder[b.match_kind] ?? 9);
				if (ko !== 0) return ko;
				return a.match_value.localeCompare(b.match_value);
			});
		}
		return [...by_server.entries()].sort(([a], [b]) => a.localeCompare(b));
	});

	function sourceBadge(source: string): { class: string; label: string } {
		if (source === 'engine-app') return { class: 'bg-[var(--tone-indigo-soft)] text-[var(--tone-indigo-ink)] border-transparent', label: i18n.t('ingress.sourceEngine') };
		return { class: 'bg-muted text-muted-foreground border-border', label: i18n.t('ingress.sourceStatic') };
	}

	function matchKindBadge(kind: string): { class: string; label: string } {
		switch (kind) {
			case 'host':      return { class: 'bg-[var(--tone-patina-soft)] text-[var(--tone-patina-ink)] border-transparent', label: i18n.t('ingress.matchHost') };
			case 'path':      return { class: 'bg-[var(--tone-ochre-soft)] text-[var(--tone-ochre-ink)] border-transparent', label: i18n.t('ingress.matchPath') };
			case 'catch_all': return { class: 'bg-[var(--tone-plum-soft)] text-[var(--tone-plum-ink)] border-transparent', label: i18n.t('ingress.matchCatchAll') };
			default:          return { class: 'bg-muted text-muted-foreground border-border', label: kind };
		}
	}

	/** Visual styling for the per-row Cert badge. Colour follows
	 * expires_in_days: red when ≤ 7 (or already expired), amber when ≤ 30,
	 * green otherwise. The badge tooltip carries the full issuer +
	 * expires-on string so the operator doesn't have to guess from the
	 * colour alone. */
	function certBadge(c: import('$lib/types').HostCert): { class: string; label: string; title: string } {
		const d = c.expires_in_days;
		let cls = 'bg-success/15 text-success-foreground border-success/30';
		let label = i18n.t('ingress.certValid');
		if (d === null || d === undefined) {
			cls = 'bg-muted text-muted-foreground border-border';
			label = i18n.t('ingress.certLabel');
		} else if (d < 0) {
			cls = 'bg-destructive/15 text-destructive-foreground border-destructive/30';
			label = i18n.t('ingress.certExpired');
		} else if (d <= 7) {
			cls = 'bg-destructive/15 text-destructive-foreground border-destructive/30';
			label = i18n.t('ingress.certDays', { days: d });
		} else if (d <= 30) {
			cls = 'bg-warning/15 text-warning-foreground border-warning/30';
			label = i18n.t('ingress.certDays', { days: d });
		} else {
			label = i18n.t('ingress.certDays', { days: d });
		}
		const parts: string[] = [];
		if (c.issuer) parts.push(i18n.t('ingress.certIssuer', { value: c.issuer }));
		if (c.expires) parts.push(i18n.t('ingress.certExpires', { value: c.expires }));
		if (c.path) parts.push(i18n.t('ingress.certFile', { value: c.path }));
		return { class: cls, label, title: parts.join('\n') };
	}
</script>
<!-- Heading level 1 for this route: the shell repeats the same text in the top
     bar, but a screen-reader user needs a heading landmark on the page itself. -->
	<h1 class="sr-only">{i18n.t('nav.ingress')}</h1>


<svelte:head><title>{i18n.t('nav.ingress')} · ATNAS</title></svelte:head>

<div class="mb-4">
	<p class="mt-1 text-sm text-muted-foreground">
		{i18n.t('ingress.subtitleLead')}<a href="/apps" class="text-info-foreground underline decoration-1 underline-offset-2 hover:text-info-foreground">{i18n.t('ingress.subtitleLink')}</a>{i18n.t('ingress.subtitleTail')}
	</p>
</div>

{#if loading}
	<p class="text-sm text-muted-foreground">{i18n.t('ingress.loading')}</p>
{:else if error}
	<div class="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm">
		<div class="font-medium text-destructive-foreground">{i18n.t('ingress.loadError')}</div>
		<div class="mt-1 text-xs text-destructive-foreground font-mono">{error}</div>
		<Button class="mt-3" size="sm" onclick={refresh}>{i18n.t('common.retry')}</Button>
	</div>
{:else if routes.length === 0}
	<p class="text-sm text-muted-foreground">{i18n.t('ingress.noRoutes')}</p>
{:else}
	{#each grouped as [server, list]}
		<div class="mb-6">
			<h2 class="mb-2 text-xs uppercase tracking-wide text-muted-foreground">
				{server === 'srv0' ? i18n.t('ingress.serverHttps') : server === 'srv1' ? i18n.t('ingress.serverHttpRedirect') : server}
				<span class="ml-2 text-muted-foreground">{list.length === 1 ? i18n.t('ingress.routeOne') : i18n.t('ingress.routesMany', { count: list.length })}</span>
			</h2>
			<div class="overflow-x-auto rounded-md border border-border">
				<table class="w-full text-sm">
					<thead class="bg-muted/40">
						<tr>
							<th class="p-2 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('ingress.match')}</th>
							<th class="p-2 text-left text-xs uppercase text-muted-foreground">{i18n.t('ingress.value')}</th>
							<th class="p-2 text-left text-xs uppercase text-muted-foreground">{i18n.t('ingress.handler')}</th>
							<th class="p-2 text-left text-xs uppercase text-muted-foreground">{i18n.t('ingress.upstream')}</th>
							<th class="p-2 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('ingress.cert')}</th>
							<th class="p-2 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('ingress.source')}</th>
							<th class="p-2 text-left text-xs uppercase text-muted-foreground">{i18n.t('ingress.app')}</th>
						</tr>
					</thead>
					<tbody>
						{#each list as r}
							{@const sb = sourceBadge(r.source)}
							{@const mb = matchKindBadge(r.match_kind)}
							<tr class="border-t border-border">
								<td class="p-2">
									<span class="inline-flex items-center whitespace-nowrap rounded-md border px-2 py-0.5 text-xs {mb.class}">{mb.label}</span>
								</td>
								<td class="p-2 font-mono text-xs break-all">
									<!-- Make the value clickable when it resolves to a real URL.
									     `host`-match: full https://<host>/ (the cert serves it; new
									     tab keeps the operator on the WebUI). `path`-match: relative
									     path on the current origin with the trailing `*` glob
									     stripped (so /apps/haze/* becomes /apps/haze/ which Caddy
									     proxies to the container). Catch-all stays plain text — no
									     meaningful destination. -->
									{#if r.match_kind === 'host'}
										<a class="text-info-foreground hover:text-info-foreground" href={`https://${r.match_value}/`} target="_blank" rel="noopener noreferrer">{r.match_value}</a>
									{:else if r.match_kind === 'path'}
										{@const pathHref = r.match_value.replace(/\/\*+$/, '/').replace(/\*+$/, '')}
										<a class="text-info-foreground hover:text-info-foreground" href={pathHref} target="_blank" rel="noopener noreferrer">{r.match_value}</a>
									{:else}
										{r.match_value}
									{/if}
								</td>
								<td class="p-2 text-xs text-muted-foreground">{r.handler_kind}</td>
								<td class="p-2 font-mono text-xs">
									{#if r.upstream}{r.upstream}{:else}<span class="text-muted-foreground">—</span>{/if}
								</td>
								<td class="p-2 whitespace-nowrap">
									{#if r.cert}
										{@const cb = certBadge(r.cert)}
										<span class="inline-flex items-center rounded-md border px-2 py-0.5 text-xs cursor-help {cb.class}" title={cb.title}>{cb.label}</span>
									{:else if r.match_kind === "host"}
										<!-- Host route with no cert on disk yet — issuance is
										     eager (engine pushes automation on ingress set) but
										     DNS-01 + propagation_delay can take 30-90s. The /tls
										     page's "Managed certificates" section surfaces the
										     live state per host (issuing / failed / active) with
										     the last log message; we just point there from the
										     tooltip rather than duplicating the polling logic. -->
										<span class="inline-flex items-center rounded-md border px-2 py-0.5 text-xs bg-muted text-muted-foreground border-border" title={i18n.t('ingress.pendingCertTitle')}>{i18n.t('ingress.pending')}</span>
									{:else}
										<span class="text-muted-foreground">—</span>
									{/if}
								</td>
								<td class="p-2">
									<span class="inline-flex items-center whitespace-nowrap rounded-md border px-2 py-0.5 text-xs {sb.class}">{sb.label}</span>
								</td>
								<td class="p-2 text-xs">
									{#if r.app_name}
										<!-- Engine-app rows link to the Apps page so the operator
										     can jump straight to editing the ingress (subdomain,
										     port, etc.) — static rows have no editor target. -->
										<button class="text-info-foreground hover:text-info-foreground" onclick={() => goto('/apps')}>{r.app_name}</button>
									{:else}
										<span class="text-muted-foreground">—</span>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
	{/each}
{/if}
