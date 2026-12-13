<script lang="ts">
	import { onMount } from 'svelte';
	import { getClient, resetClient } from '$lib/client';
	import { uniqueKeys } from '$lib/list-keys';
	import { logout } from '$lib/auth';
	import { formatBytes, formatDateTime } from '$lib/format';
	import { translateRestError } from '$lib/i18n/restMessages';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		joinPortalPath,
		parentPortalPath,
		portalBreadcrumbs,
		portalFilesUrl,
	} from '$lib/portal';
	import type {
		AuthMe,
		MyActivityEntry,
		PortalBrowseResult,
		PortalFileEntry,
		PortalFileRoot,
	} from '$lib/types';
	import logoLight from '$lib/assets/atnas.svg';
	import logoDark from '$lib/assets/atnas-white.svg';
	import { theme } from '$lib/theme.svelte';
	import {
		Activity,
		ArrowLeft,
		ChevronRight,
		Download,
		File,
		Folder,
		FolderOpen,
		KeyRound,
		LogOut,
		RefreshCw,
		UserRound,
	} from '@lucide/svelte';

	type PortalTab = 'files' | 'activity' | 'account';

	const client = getClient();
	let activeTab: PortalTab = $state('files');
	let identity: AuthMe | null = $state(null);
	let identityError = $state('');

	let roots: PortalFileRoot[] = $state([]);
	let rootsLoading = $state(true);
	let rootsError = $state('');
	let rootsRequest = 0;

	let activeShare: PortalFileRoot | null = $state(null);
	let currentPath = $state('');
	let entries: PortalFileEntry[] = $state([]);
	let browseLoading = $state(false);
	let browseError = $state('');
	let browseRequest = 0;

	let activityEntries: MyActivityEntry[] = $state([]);
	let activityLoading = $state(false);
	let activityLoaded = $state(false);
	let activityError = $state('');
	let activityRequest = 0;

	let newPassword = $state('');
	let confirmPassword = $state('');
	let passwordPending = $state(false);
	let passwordError = $state('');
	let passwordSuccess = $state('');

	const breadcrumbs = $derived(portalBreadcrumbs(currentPath));
	const sortedEntries = $derived.by(() => [...entries].sort((a, b) => {
		if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
		return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
	}));

	function errorMessage(error: unknown, fallback: string): string {
		if (error instanceof Error) return error.message;
		if (error && typeof error === 'object' && 'message' in error) {
			return String((error as { message: unknown }).message);
		}
		return fallback;
	}

	async function fetchJson<T>(url: string): Promise<T> {
		const response = await fetch(url);
		if (!response.ok) {
			const body = await response.json().catch(() => ({}));
			const detail = translateRestError(body);
			// Deliberately not translated: restSites.test.ts pins this exact
			// HTTP-status fallback (it proves an unparseable error body still
			// surfaces the status instead of being swallowed), and it is a
			// developer-facing string, not product copy.
			throw new Error(detail ?? `Request failed (HTTP ${response.status})`);
		}
		return response.json() as Promise<T>;
	}

	async function loadIdentity() {
		identityError = '';
		try {
			identity = await client.call<AuthMe>('auth.me');
		} catch (error) {
			identityError = errorMessage(error, i18n.t('portal.identityError'));
		}
	}

	async function loadRoots() {
		const request = ++rootsRequest;
		rootsLoading = true;
		rootsError = '';
		try {
			const result = await fetchJson<PortalFileRoot[]>('/api/user/files/roots');
			if (request !== rootsRequest) return;
			roots = result;
		} catch (error) {
			if (request !== rootsRequest) return;
			rootsError = errorMessage(error, i18n.t('portal.files.errorRoots'));
		} finally {
			if (request === rootsRequest) rootsLoading = false;
		}
	}

	async function browse(share: PortalFileRoot, path: string) {
		const request = ++browseRequest;
		activeShare = share;
		currentPath = path;
		browseLoading = true;
		browseError = '';
		try {
			const result = await fetchJson<PortalBrowseResult>(portalFilesUrl('browse', share.id, path));
			if (request !== browseRequest) return;
			currentPath = result.path;
			entries = result.entries;
		} catch (error) {
			if (request !== browseRequest) return;
			entries = [];
			browseError = errorMessage(error, i18n.t('portal.files.errorBrowse'));
		} finally {
			if (request === browseRequest) browseLoading = false;
		}
	}

	function openFolder(entry: PortalFileEntry) {
		if (activeShare && entry.is_dir) void browse(activeShare, joinPortalPath(currentPath, entry.name));
	}

	function goBack() {
		if (!activeShare) return;
		if (currentPath) {
			void browse(activeShare, parentPortalPath(currentPath));
		} else {
			browseRequest++;
			activeShare = null;
			entries = [];
			browseError = '';
		}
	}

	async function loadActivity() {
		const request = ++activityRequest;
		activityLoading = true;
		activityError = '';
		try {
			const result = await client.call<MyActivityEntry[]>('audit.mine', { limit: 200 });
			if (request !== activityRequest) return;
			activityEntries = result;
			activityLoaded = true;
		} catch (error) {
			if (request !== activityRequest) return;
			activityError = errorMessage(error, i18n.t('portal.activity.error'));
		} finally {
			if (request === activityRequest) activityLoading = false;
		}
	}

	function selectTab(tab: PortalTab) {
		activeTab = tab;
		if (tab === 'activity' && !activityLoaded && !activityLoading) void loadActivity();
	}

	function formatDate(unixSeconds: number): string {
		const date = new Date(unixSeconds * 1000);
		return Number.isNaN(date.getTime()) ? i18n.t('portal.unknownDate') : formatDateTime(date);
	}

	function readableEvent(event: string): string {
		return event.replace(/[._-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
	}

	async function changePassword() {
		passwordError = '';
		passwordSuccess = '';
		if (newPassword.length < 8) {
			passwordError = i18n.t('portal.account.errTooShort');
			return;
		}
		if (newPassword !== confirmPassword) {
			passwordError = i18n.t('portal.account.errMismatch');
			return;
		}
		if (!identity) {
			passwordError = i18n.t('portal.account.errNoIdentity');
			return;
		}
		passwordPending = true;
		try {
			await client.call('auth.change_password', {
				username: identity.username,
				new_password: newPassword,
			});
			newPassword = '';
			confirmPassword = '';
			activityLoaded = false;
			passwordSuccess = i18n.t('portal.account.passwordChanged');
		} catch (error) {
			passwordError = errorMessage(error, i18n.t('portal.account.errChangeFailed'));
		} finally {
			passwordPending = false;
		}
	}

	async function signOut() {
		await logout();
		resetClient();
		window.location.assign('/');
	}

	onMount(() => {
		void Promise.all([loadIdentity(), loadRoots()]);
	});
</script>

<svelte:head>
	<title>{i18n.t('portal.title')}</title>
</svelte:head>

<div class="min-h-screen bg-background">
	<header class="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur">
		<div class="mx-auto flex h-16 max-w-6xl items-center gap-3 px-4 sm:px-6">
			<img src={theme.isDark ? logoDark : logoLight} alt="ATNAS" class="h-10 w-auto shrink-0" />
			<div class="hidden h-6 w-px bg-border sm:block"></div>
			<p class="hidden text-xs font-medium uppercase tracking-[0.2em] text-muted-foreground sm:block">{i18n.t('portal.filePortal')}</p>
			<div class="ml-auto min-w-0 text-right">
				<p class="truncate text-sm font-medium">{identity?.username ?? i18n.t('portal.signedIn')}</p>
				{#if identity?.file_principal}<p class="hidden truncate text-xs text-muted-foreground sm:block">{identity.file_principal}</p>{/if}
			</div>
			<button
				type="button"
				onclick={signOut}
				class="flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm text-muted-foreground transition-colors hover:border-blue-500/50 hover:text-foreground"
				aria-label={i18n.t('portal.signOut')}
			>
				<LogOut size={16} />
				<span class="hidden sm:inline">{i18n.t('portal.signOut')}</span>
			</button>
		</div>
	</header>

	<div class="mx-auto max-w-6xl px-4 py-5 sm:px-6 sm:py-8">
		<div class="mb-6 flex gap-1 overflow-x-auto rounded-xl border border-border bg-card p-1.5 sm:w-fit" aria-label={i18n.t('portal.navAria')}>
			<button type="button" onclick={() => selectTab('files')} aria-current={activeTab === 'files' ? 'page' : undefined} class="flex min-w-fit flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors sm:flex-none {activeTab === 'files' ? 'bg-blue-500/15 text-info-foreground dark:text-info-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground'}">
				<FolderOpen size={16} /> {i18n.t('portal.tab.files')}
			</button>
			<button type="button" onclick={() => selectTab('activity')} aria-current={activeTab === 'activity' ? 'page' : undefined} class="flex min-w-fit flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors sm:flex-none {activeTab === 'activity' ? 'bg-blue-500/15 text-info-foreground dark:text-info-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground'}">
				<Activity size={16} /> {i18n.t('portal.tab.activity')}
			</button>
			<button type="button" onclick={() => selectTab('account')} aria-current={activeTab === 'account' ? 'page' : undefined} class="flex min-w-fit flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors sm:flex-none {activeTab === 'account' ? 'bg-blue-500/15 text-info-foreground dark:text-info-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground'}">
				<UserRound size={16} /> {i18n.t('portal.tab.account')}
			</button>
		</div>

		{#if activeTab === 'files'}
			<section aria-labelledby="files-title">
				<div class="mb-5">
					<p class="mb-1 font-mono text-[0.65rem] uppercase tracking-[0.24em] text-info-foreground dark:text-info-foreground">{i18n.t('portal.files.kicker')}</p>
					<h1 id="files-title" class="text-2xl font-semibold tracking-tight sm:text-3xl">{activeShare?.name ?? i18n.t('portal.files.title')}</h1>
					<p class="mt-1 text-sm text-muted-foreground">{activeShare ? i18n.t('portal.files.subtitleBrowse') : i18n.t('portal.files.subtitleChoose')}</p>
				</div>

				{#if !activeShare}
					{#if rootsLoading}
						<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-live="polite" aria-label={i18n.t('portal.files.loadingAria')}>
							{#each [1, 2, 3] as item}
								<div class="h-28 animate-pulse rounded-xl border border-border bg-card" aria-hidden="true"></div>
							{/each}
						</div>
					{:else if rootsError}
						<div class="rounded-xl border border-destructive/30 bg-destructive/5 p-5" role="alert">
							<p class="text-sm text-destructive-foreground">{rootsError}</p>
							<button type="button" onclick={loadRoots} class="mt-3 flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-accent"><RefreshCw size={15} /> {i18n.t('common.retry')}</button>
						</div>
					{:else if roots.length === 0}
						<div class="rounded-xl border border-dashed border-border bg-card/40 px-6 py-14 text-center">
							<FolderOpen size={32} class="mx-auto mb-3 text-muted-foreground" />
							<h2 class="font-medium">{i18n.t('portal.files.noFoldersTitle')}</h2>
							<p class="mt-1 text-sm text-muted-foreground">{i18n.t('portal.files.noFoldersBody')}</p>
						</div>
					{:else}
						<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
							{#each uniqueKeys(roots, (root) => root.id, 'portal.roots') as { key: listKey, item: root } (listKey)}
								<button type="button" onclick={() => browse(root, '')} class="group flex min-h-28 items-center gap-4 rounded-xl border border-border bg-card p-5 text-left transition-all hover:-translate-y-0.5 hover:border-blue-500/50 hover:shadow-lg">
									<span class="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-blue-500/10 text-info-foreground dark:text-info-foreground"><Folder size={25} /></span>
									<span class="min-w-0 flex-1">
										<span class="block truncate font-semibold">{root.name}</span>
										<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('portal.files.openFolder')}</span>
									</span>
									<ChevronRight size={18} class="shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-info-foreground" />
								</button>
							{/each}
						</div>
					{/if}
				{:else}
					<div class="overflow-hidden rounded-xl border border-border bg-card">
						<div class="flex min-h-14 items-center gap-2 border-b border-border px-3 sm:px-4">
							<button type="button" onclick={goBack} class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground" aria-label={currentPath ? i18n.t('portal.files.goParentAria') : i18n.t('portal.files.backToFoldersAria')}><ArrowLeft size={18} /></button>
							<nav class="flex min-w-0 items-center gap-1 overflow-x-auto whitespace-nowrap text-sm" aria-label={i18n.t('portal.files.breadcrumbsAria')}>
								<button type="button" onclick={() => activeShare && browse(activeShare, '')} class="max-w-44 truncate rounded-md px-2 py-1 font-medium hover:bg-accent">{activeShare.name}</button>
								{#each breadcrumbs as crumb (crumb.path)}
									<ChevronRight size={14} class="shrink-0 text-muted-foreground" />
									<button type="button" onclick={() => activeShare && browse(activeShare, crumb.path)} class="max-w-44 truncate rounded-md px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground" aria-current={crumb.path === currentPath ? 'location' : undefined}>{crumb.label}</button>
								{/each}
							</nav>
						</div>

						{#if browseLoading}
							<div class="space-y-1 p-3" aria-live="polite" aria-label={i18n.t('portal.files.loadingFolderAria')}>
								{#each [1, 2, 3, 4] as item}
									<div class="h-12 animate-pulse rounded-lg bg-muted/60" aria-hidden="true"></div>
								{/each}
							</div>
						{:else if browseError}
							<div class="px-5 py-12 text-center" role="alert">
								<p class="text-sm text-destructive-foreground">{browseError}</p>
								<button type="button" onclick={() => activeShare && browse(activeShare, currentPath)} class="mx-auto mt-3 flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-accent"><RefreshCw size={15} /> {i18n.t('common.retry')}</button>
							</div>
						{:else if entries.length === 0}
							<div class="px-5 py-14 text-center">
								<FolderOpen size={30} class="mx-auto mb-3 text-muted-foreground" />
								<p class="font-medium">{i18n.t('portal.files.emptyTitle')}</p>
								<p class="mt-1 text-sm text-muted-foreground">{i18n.t('portal.files.emptyBody')}</p>
							</div>
						{:else}
							<div class="grid grid-cols-[minmax(0,1fr)_auto] border-b border-border bg-muted/30 px-4 py-2 text-[0.65rem] font-medium uppercase tracking-wider text-muted-foreground sm:grid-cols-[minmax(0,1fr)_7rem_12rem_3rem]">
								<span>{i18n.t('portal.files.colName')}</span><span class="hidden sm:block">{i18n.t('portal.files.colSize')}</span><span class="hidden sm:block">{i18n.t('portal.files.colModified')}</span><span class="sr-only">{i18n.t('portal.files.colAction')}</span>
							</div>
							<div class="divide-y divide-border/70">
								{#each uniqueKeys(sortedEntries, (entry) => entry.name, 'portal.entries') as { key: listKey, item: entry } (listKey)}
									<div class="grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 transition-colors hover:bg-accent/40 sm:grid-cols-[minmax(0,1fr)_7rem_12rem_3rem] sm:px-4">
										{#if entry.is_dir}
											<button type="button" onclick={() => openFolder(entry)} class="flex min-w-0 items-center gap-3 rounded-md py-2 text-left font-medium hover:text-info-foreground">
												<Folder size={19} class="shrink-0 text-info-foreground dark:text-info-foreground" />
												<span class="min-w-0">
													<span class="block truncate">{entry.name}</span>
													<span class="mt-0.5 block text-xs font-normal text-muted-foreground sm:hidden">{formatDate(entry.modified)}</span>
												</span>
											</button>
										{:else}
											<div class="flex min-w-0 items-center gap-3 py-2">
												<File size={19} class="shrink-0 text-muted-foreground" />
												<span class="min-w-0">
													<span class="block truncate">{entry.name}</span>
													<span class="mt-0.5 block text-xs text-muted-foreground sm:hidden">{formatBytes(entry.size)} | {formatDate(entry.modified)}</span>
												</span>
											</div>
										{/if}
										<span class="hidden text-xs tabular-nums text-muted-foreground sm:block">{entry.is_dir ? '-' : formatBytes(entry.size)}</span>
										<time class="hidden text-xs text-muted-foreground sm:block" datetime={new Date(entry.modified * 1000).toISOString()}>{formatDate(entry.modified)}</time>
										{#if entry.is_dir}
											<ChevronRight size={16} class="justify-self-center text-muted-foreground" />
										{:else}
											<a href={portalFilesUrl('content', activeShare.id, joinPortalPath(currentPath, entry.name))} download={entry.name} class="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground" aria-label={i18n.t('portal.files.downloadAria', { name: entry.name })} title={i18n.t('portal.files.downloadAria', { name: entry.name })}><Download size={17} /></a>
										{/if}
									</div>
								{/each}
							</div>
						{/if}
					</div>
				{/if}
			</section>
		{:else if activeTab === 'activity'}
			<section aria-labelledby="activity-title">
				<div class="mb-5 flex items-end justify-between gap-4">
					<div>
						<p class="mb-1 font-mono text-[0.65rem] uppercase tracking-[0.24em] text-info-foreground dark:text-info-foreground">{i18n.t('portal.activity.kicker')}</p>
						<h1 id="activity-title" class="text-2xl font-semibold tracking-tight sm:text-3xl">{i18n.t('portal.activity.title')}</h1>
						<p class="mt-1 text-sm text-muted-foreground">{i18n.t('portal.activity.subtitle')}</p>
					</div>
					<button type="button" onclick={loadActivity} disabled={activityLoading} class="flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50" aria-label={i18n.t('portal.activity.refreshAria')}><RefreshCw size={15} class={activityLoading ? 'animate-spin' : ''} /><span class="hidden sm:inline">{i18n.t('portal.activity.refresh')}</span></button>
				</div>
				<div class="overflow-hidden rounded-xl border border-border bg-card">
					{#if activityLoading && !activityLoaded}
						<div class="space-y-2 p-4" aria-live="polite" aria-label={i18n.t('portal.activity.loadingAria')}>{#each [1, 2, 3, 4] as item}<div class="h-16 animate-pulse rounded-lg bg-muted/60" aria-hidden="true"></div>{/each}</div>
					{:else if activityError}
						<div class="px-5 py-12 text-center" role="alert"><p class="text-sm text-destructive-foreground">{activityError}</p><button type="button" onclick={loadActivity} class="mt-3 rounded-lg border border-border px-3 py-2 text-sm hover:bg-accent">{i18n.t('common.retry')}</button></div>
					{:else if activityEntries.length === 0}
						<div class="px-5 py-14 text-center"><Activity size={30} class="mx-auto mb-3 text-muted-foreground" /><p class="font-medium">{i18n.t('portal.activity.emptyTitle')}</p><p class="mt-1 text-sm text-muted-foreground">{i18n.t('portal.activity.emptyBody')}</p></div>
					{:else}
						<ul class="divide-y divide-border">
							{#each activityEntries as entry, index (`${entry.ts}-${entry.event}-${index}`)}
								<li class="grid gap-2 px-4 py-4 sm:grid-cols-[10rem_minmax(0,1fr)] sm:px-5">
									<time class="text-xs tabular-nums text-muted-foreground" datetime={new Date(entry.ts * 1000).toISOString()}>{formatDate(entry.ts)}</time>
									<div class="min-w-0"><p class="text-sm font-medium">{readableEvent(entry.event)}</p>{#if entry.detail}<p class="mt-1 break-words font-mono text-xs leading-relaxed text-muted-foreground">{entry.detail}</p>{/if}{#if entry.ip}<p class="mt-1 text-[0.68rem] text-muted-foreground">{i18n.t('portal.activity.from', { ip: entry.ip })}</p>{/if}</div>
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			</section>
		{:else}
			<section aria-labelledby="account-title">
				<div class="mb-5">
					<p class="mb-1 font-mono text-[0.65rem] uppercase tracking-[0.24em] text-info-foreground dark:text-info-foreground">{i18n.t('portal.account.kicker')}</p>
					<h1 id="account-title" class="text-2xl font-semibold tracking-tight sm:text-3xl">{i18n.t('portal.account.title')}</h1>
					<p class="mt-1 text-sm text-muted-foreground">{i18n.t('portal.account.subtitle')}</p>
				</div>
				{#if identityError}<div class="mb-4 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive-foreground" role="alert">{identityError}</div>{/if}
				<div class="grid gap-4 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
					<div class="rounded-xl border border-border bg-card p-5 sm:p-6">
						<div class="mb-5 flex h-12 w-12 items-center justify-center rounded-xl bg-blue-500/10 text-info-foreground dark:text-info-foreground"><UserRound size={24} /></div>
						<h2 class="font-semibold">{i18n.t('portal.account.identityHeading')}</h2>
						<dl class="mt-5 space-y-4 text-sm">
							<div><dt class="text-xs uppercase tracking-wider text-muted-foreground">{i18n.t('portal.account.username')}</dt><dd class="mt-1 font-medium">{identity?.username ?? i18n.t('portal.account.loading')}</dd></div>
							<div><dt class="text-xs uppercase tracking-wider text-muted-foreground">{i18n.t('portal.account.filePrincipal')}</dt><dd class="mt-1 break-all font-mono text-xs">{identity?.file_principal ?? i18n.t('portal.account.notAvailable')}</dd></div>
						</dl>
					</div>
					<div class="rounded-xl border border-border bg-card p-5 sm:p-6">
						<div class="mb-4 flex items-center gap-3"><span class="flex h-10 w-10 items-center justify-center rounded-xl bg-muted text-muted-foreground"><KeyRound size={20} /></span><div><h2 class="font-semibold">{i18n.t('portal.account.changePassword')}</h2><p class="text-xs text-muted-foreground">{i18n.t('portal.account.passwordHelp')}</p></div></div>
						<form onsubmit={(event) => { event.preventDefault(); void changePassword(); }} class="space-y-4">
							<label class="block"><span class="text-sm font-medium">{i18n.t('portal.account.newPassword')}</span><input type="password" bind:value={newPassword} autocomplete="new-password" class="mt-1.5 h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-blue-500/30" /></label>
							<label class="block"><span class="text-sm font-medium">{i18n.t('portal.account.confirmPassword')}</span><input type="password" bind:value={confirmPassword} autocomplete="new-password" class="mt-1.5 h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-blue-500/30" /></label>
							{#if passwordError}<p class="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{passwordError}</p>{/if}
							{#if passwordSuccess}<p class="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-600 dark:text-success-foreground" role="status">{passwordSuccess}</p>{/if}
							<button type="submit" disabled={passwordPending} class="h-10 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50">{passwordPending ? i18n.t('portal.account.changing') : i18n.t('portal.account.changePassword')}</button>
						</form>
					</div>
				</div>
			</section>
		{/if}
	</div>
</div>
