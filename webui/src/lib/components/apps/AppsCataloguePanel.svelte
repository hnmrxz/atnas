<script lang="ts">
	/**
	 * AppsCataloguePanel (v3.4 R188-work) — the catalogue tab content wrapper
	 * of AppsView: installed strip, deploy activity and the template gallery.
	 * Presentational split only: app state, filtering, install/update/drawer
	 * flows and every RPC remain owned by AppsView.
	 */
	import InstalledAppsPanel from './InstalledAppsPanel.svelte';
	import DeployActivity from './DeployActivity.svelte';
	import TemplateGallery from './TemplateGallery.svelte';

	let {
		strip,
		stripRows,
		stripRowsAllCount,
		stripRunning,
		installedState = $bindable('all'),
		search,
		appStats,
		lockedFsByApp,
		appCardId,
		onSearch,
		onOpenApp,
		deployJobs,
		templateList,
		templateState,
		templateUnavailableReason,
		apps,
		templateInstallRecords,
		templateUpdating,
		templateUpdateErrors,
		onPickTemplate,
		onRevealApp,
		onUpdateFromTemplate,
		statusRunning
	}: {
		strip: any;
		stripRows: any[];
		stripRowsAllCount: number;
		stripRunning: number;
		installedState?: 'all' | 'running' | 'stopped';
		search: string;
		appStats: Record<string, any>;
		lockedFsByApp: Map<string, string>;
		appCardId: (name: string) => string;
		onSearch: (value: string) => void;
		onOpenApp: (name: string) => void;
		deployJobs: any[];
		templateList: any[];
		templateState: any;
		templateUnavailableReason: any;
		apps: any[];
		templateInstallRecords: any[];
		templateUpdating: string | null;
		templateUpdateErrors: Record<string, string>;
		onPickTemplate: (template: any) => void;
		onRevealApp: (name: string) => void;
		onUpdateFromTemplate: (name: string) => void;
		statusRunning: boolean;
	} = $props();
</script>

<!-- v3.4 (R163/R188): the installed strip is its own presentational component;
     AppsView keeps ownership of the apps list, filters and drawer/RPC side effects. -->
<InstalledAppsPanel
	{strip}
	{stripRows}
	countsAll={stripRowsAllCount}
	countsRunning={stripRunning}
	countsStopped={stripRowsAllCount - stripRunning}
	{installedState}
	{search}
	{appStats}
	{lockedFsByApp}
	cardId={appCardId}
	onstate={(state) => (installedState = state)}
	onsearch={onSearch}
	onopen={onOpenApp}
/>

<!-- Deploy activity: the engine's job registry, not a local spinner, so a
     deploy that failed after the tab closed is still one row away. -->
<DeployActivity jobs={deployJobs} onOpenApp={onOpenApp} />

<!-- The catalogue itself: the official template gallery, grouped by category.
     The SEARCH is the toolbar's (one box for the whole catalogue), so the
     gallery is a controlled filter here and does not draw a second field. -->
<TemplateGallery
	templates={templateList}
	library={templateState}
	reason={templateUnavailableReason}
	query={search}
	showSearch={false}
	onPick={onPickTemplate}
	disabled={!statusRunning}
	installedApps={apps.map((app) => ({
		name: app.name,
		template_id: app.template_id ?? null,
		template_version: app.template_version ?? null,
		template_params: app.template_params ?? null
	}))}
	installRecords={templateInstallRecords}
	onRevealApp={onRevealApp}
	onUpdate={onUpdateFromTemplate}
	updating={templateUpdating}
	updateErrors={templateUpdateErrors}
/>
