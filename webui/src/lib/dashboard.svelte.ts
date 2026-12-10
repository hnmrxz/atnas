import { i18n } from './i18n/i18n.svelte';

export const DASHBOARD_PREFERENCES_KEY = 'nasty:dashboard:v7';
export const LEGACY_DASHBOARD_V6_PREFERENCES_KEY = 'nasty:dashboard:v6';
export const LEGACY_DASHBOARD_V5_PREFERENCES_KEY = 'nasty:dashboard:v5';
export const LEGACY_DASHBOARD_V4_PREFERENCES_KEY = 'nasty:dashboard:v4';
export const LEGACY_DASHBOARD_V3_PREFERENCES_KEY = 'nasty:dashboard:v3';
export const LEGACY_DASHBOARD_V2_PREFERENCES_KEY = 'nasty:dashboard:v2';
export const LEGACY_DASHBOARD_PREFERENCES_KEY = 'nasty:dashboard:v1';
export const DASHBOARD_PREFERENCES_VERSION = 7;
export const DASHBOARD_VIEW_NAME_MAX_LENGTH = 40;
export const DASHBOARD_GRID_COLUMNS = 12;

/**
 * RPC pair that keeps this user's layout on the appliance.
 *
 * The engine stores the document per username, keyed on the authenticated
 * session, so the layout follows the account across browsers and survives
 * cleared site data. `dashboard.layout.get` is a plain read; `.set` is a
 * self-scoped write (it can only ever rewrite the caller's own document).
 */
export const DASHBOARD_LAYOUT_GET_METHOD = 'dashboard.layout.get';
export const DASHBOARD_LAYOUT_SET_METHOD = 'dashboard.layout.set';

/**
 * Must match the engine's `DASHBOARD_LAYOUT_MAX_BYTES`. Checked here so an
 * oversized document is never sent — the engine would reject it without
 * storing anything, and the user needs to know the layout stayed local.
 */
export const DASHBOARD_LAYOUT_MAX_BYTES = 16 * 1024;

/**
 * Quiet period after the last layout change before it is sent. Every drag
 * tick, width toggle and view switch mutates the store; saving each of them
 * would turn one gesture into dozens of writes on an append-only audit log.
 */
export const DASHBOARD_SAVE_DEBOUNCE_MS = 800;

/** One retry after a failed save, then wait for the next change. */
export const DASHBOARD_SAVE_RETRY_MS = 5_000;
export const DASHBOARD_SAVE_MAX_RETRIES = 2;

export const dashboardWidgetIds = [
	'alerts',
	'system',
	'service_health',
	'container_health',
	'compute',
	'clock',
	'schedule',
	'cpu_load',
	'memory_usage',
	'cpu_status',
	'storage_summary',
	'operations',
	'storage',
	'history',
	'network',
	'disk_io',
] as const;

export type DashboardWidgetId = (typeof dashboardWidgetIds)[number];
export type DashboardPreset = 'overview' | 'storage' | 'monitoring' | 'custom';
export type DashboardFixedPreset = Exclude<DashboardPreset, 'custom'>;
export type DashboardOptionalPreset = DashboardFixedPreset;
export type DashboardDensity = 'comfortable' | 'compact';
export type DashboardWidgetWidth = 'quarter' | 'third' | 'half' | 'full';
export type DashboardWidgetPresentation = 'standard' | 'tiny';

export const dashboardOptionalPresets: DashboardOptionalPreset[] = ['overview', 'storage', 'monitoring'];

export interface DashboardWidgetConfig {
	id: DashboardWidgetId;
	visible: boolean;
	width: DashboardWidgetWidth;
	presentation: DashboardWidgetPresentation;
	column: number;
	row: number;
	priority: number;
}

export interface DashboardGridPosition {
	column: number;
	row: number;
	columnSpan: number;
	rowSpan: number;
}

export type DashboardGridLayout = Partial<Record<DashboardWidgetId, DashboardGridPosition>>;
export type DashboardWidgetRowSpans = Partial<Record<DashboardWidgetId, number>>;

export interface DashboardCustomView {
	id: string;
	name: string;
	density: DashboardDensity;
	widgets: DashboardWidgetConfig[];
}

export interface DashboardPreferences {
	version: typeof DASHBOARD_PREFERENCES_VERSION;
	preset: DashboardPreset;
	hiddenPresetTabs: DashboardOptionalPreset[];
	activeViewId: string;
	customViews: DashboardCustomView[];
}

// Labels and descriptions are getters rather than plain strings: a module-level
// `const` built from i18n.t() freezes at import time and never re-renders, while
// a getter re-reads the (reactive) locale on every template access. Call sites
// keep using `dashboardWidgetMeta[id].label`.
export const dashboardWidgetMeta: Record<DashboardWidgetId, { label: string; description: string; supportsTiny: boolean }> = {
	alerts: {
		get label() { return i18n.t('dashboard.widget.alerts'); },
		get description() { return i18n.t('dashboard.widget.alertsDesc'); },
		supportsTiny: true,
	},
	system: {
		get label() { return i18n.t('dashboard.widget.system'); },
		get description() { return i18n.t('dashboard.widget.systemDesc'); },
		supportsTiny: true,
	},
	service_health: {
		get label() { return i18n.t('dashboard.widget.serviceHealth'); },
		get description() { return i18n.t('dashboard.widget.serviceHealthDesc'); },
		supportsTiny: false,
	},
	container_health: {
		get label() { return i18n.t('dashboard.widget.containerHealth'); },
		get description() { return i18n.t('dashboard.widget.containerHealthDesc'); },
		supportsTiny: false,
	},
	compute: {
		get label() { return i18n.t('dashboard.widget.compute'); },
		get description() { return i18n.t('dashboard.widget.computeDesc'); },
		supportsTiny: false,
	},
	clock: {
		get label() { return i18n.t('dashboard.widget.clock'); },
		get description() { return i18n.t('dashboard.widget.clockDesc'); },
		supportsTiny: false,
	},
	schedule: {
		get label() { return i18n.t('dashboard.widget.schedule'); },
		get description() { return i18n.t('dashboard.widget.scheduleDesc'); },
		supportsTiny: false,
	},
	cpu_load: {
		get label() { return i18n.t('dashboard.widget.cpuLoad'); },
		get description() { return i18n.t('dashboard.widget.cpuLoadDesc'); },
		supportsTiny: false,
	},
	memory_usage: {
		get label() { return i18n.t('dashboard.widget.memory'); },
		get description() { return i18n.t('dashboard.widget.memoryDesc'); },
		supportsTiny: false,
	},
	cpu_status: {
		get label() { return i18n.t('dashboard.widget.cpuStatus'); },
		get description() { return i18n.t('dashboard.widget.cpuStatusDesc'); },
		supportsTiny: false,
	},
	storage_summary: {
		get label() { return i18n.t('dashboard.widget.storageSummary'); },
		get description() { return i18n.t('dashboard.widget.storageSummaryDesc'); },
		supportsTiny: false,
	},
	operations: {
		get label() { return i18n.t('dashboard.widget.operations'); },
		get description() { return i18n.t('dashboard.widget.operationsDesc'); },
		supportsTiny: true,
	},
	storage: {
		get label() { return i18n.t('dashboard.widget.storage'); },
		get description() { return i18n.t('dashboard.widget.storageDesc'); },
		supportsTiny: false,
	},
	history: {
		get label() { return i18n.t('dashboard.widget.history'); },
		get description() { return i18n.t('dashboard.widget.historyDesc'); },
		supportsTiny: true,
	},
	network: {
		get label() { return i18n.t('dashboard.widget.network'); },
		get description() { return i18n.t('dashboard.widget.networkDesc'); },
		supportsTiny: false,
	},
	disk_io: {
		get label() { return i18n.t('dashboard.widget.diskIo'); },
		get description() { return i18n.t('dashboard.widget.diskIoDesc'); },
		supportsTiny: false,
	},
};

export function dashboardWidgetSupportsTiny(id: DashboardWidgetId): boolean {
	return dashboardWidgetMeta[id].supportsTiny;
}

export function dashboardWidgetSupportsNarrowWidth(
	id: DashboardWidgetId,
	presentation: DashboardWidgetPresentation,
): boolean {
	return ['service_health', 'container_health', 'compute', 'clock', 'cpu_load', 'memory_usage', 'cpu_status', 'storage_summary'].includes(id)
		|| (dashboardWidgetSupportsTiny(id) && presentation === 'tiny');
}

export function dashboardWidgetColumnSpan(width: DashboardWidgetWidth): number {
	if (width === 'quarter') return 3;
	if (width === 'third') return 4;
	if (width === 'half') return 6;
	return DASHBOARD_GRID_COLUMNS;
}

export function dashboardWidgetValidColumns(width: DashboardWidgetWidth): number[] {
	const span = dashboardWidgetColumnSpan(width);
	return Array.from({ length: DASHBOARD_GRID_COLUMNS / span }, (_, index) => index * span);
}

export function dashboardWidgetSnapColumn(width: DashboardWidgetWidth, requested: number): number {
	const columns = dashboardWidgetValidColumns(width);
	if (!Number.isFinite(requested)) return columns[0];
	return columns.reduce((nearest, candidate) =>
		Math.abs(candidate - requested) < Math.abs(nearest - requested) ? candidate : nearest
	);
}

export function dashboardWidgetWidthClass(id: DashboardWidgetId, width: DashboardWidgetWidth): string {
	const responsive = id === 'service_health' || id === 'container_health' || id === 'compute' || id === 'schedule'
		? 'col-span-12 md:col-span-6'
		: id === 'clock'
			? 'col-span-12 md:col-span-6'
			: ['cpu_load', 'memory_usage', 'cpu_status', 'storage_summary'].includes(id)
			? 'col-span-6 lg:col-span-3'
			: 'col-span-12';
	if (width === 'quarter') return `min-w-0 ${responsive} xl:col-span-3`;
	if (width === 'third') return `min-w-0 ${responsive} xl:col-span-4`;
	if (width === 'half') return `min-w-0 ${responsive} xl:col-span-6`;
	return `min-w-0 ${responsive} xl:col-span-12`;
}

export function updateDashboardWidgetAppearance(
	widgets: DashboardWidgetConfig[],
	id: DashboardWidgetId,
	patch: Partial<Pick<DashboardWidgetConfig, 'width' | 'presentation'>>,
): DashboardWidgetConfig[] {
	return widgets.map((widget) => {
		if (widget.id !== id) return widget;
		const presentation = patch.presentation === 'tiny' && dashboardWidgetSupportsTiny(id)
			? 'tiny'
			: patch.presentation === 'standard' ? 'standard' : widget.presentation;
		const requestedWidth = patch.width ?? widget.width;
		const width = (requestedWidth === 'quarter' || requestedWidth === 'third')
			&& !dashboardWidgetSupportsNarrowWidth(id, presentation)
			? 'half'
			: requestedWidth;
		return {
			...widget,
			width,
			presentation,
			column: dashboardWidgetSnapColumn(width, widget.column),
		};
	});
}

export function setDashboardWidgetVisibility(
	widgets: DashboardWidgetConfig[],
	id: DashboardWidgetId,
	visible: boolean,
): DashboardWidgetConfig[] {
	if (!widgets.some((widget) => widget.id === id)) return cloneWidgets(widgets);
	if (!visible && widgets.filter((widget) => widget.visible).length <= 1) return cloneWidgets(widgets);
	return widgets.map((widget) => widget.id === id ? { ...widget, visible } : { ...widget });
}

type DashboardWidgetDefinition = Omit<DashboardWidgetConfig, 'column' | 'row' | 'priority'>;

function positionWidgets(widgets: DashboardWidgetDefinition[]): DashboardWidgetConfig[] {
	let column = 0;
	let row = 0;
	return widgets.map((widget) => {
		const columnSpan = dashboardWidgetColumnSpan(widget.width);
		if (column + columnSpan > DASHBOARD_GRID_COLUMNS) {
			column = 0;
			row += 1;
		}
		const positioned = { ...widget, column, row, priority: 0 };
		column += columnSpan;
		if (column === DASHBOARD_GRID_COLUMNS) {
			column = 0;
			row += 1;
		}
		return positioned;
	});
}

const defaultCustomWidgets: DashboardWidgetConfig[] = positionWidgets([
	{ id: 'alerts', visible: true, width: 'full', presentation: 'standard' },
	{ id: 'system', visible: true, width: 'full', presentation: 'standard' },
	{ id: 'service_health', visible: true, width: 'half', presentation: 'standard' },
	{ id: 'container_health', visible: true, width: 'half', presentation: 'standard' },
	{ id: 'cpu_load', visible: true, width: 'quarter', presentation: 'standard' },
	{ id: 'memory_usage', visible: true, width: 'quarter', presentation: 'standard' },
	{ id: 'cpu_status', visible: true, width: 'quarter', presentation: 'standard' },
	{ id: 'storage_summary', visible: true, width: 'quarter', presentation: 'standard' },
	{ id: 'operations', visible: true, width: 'full', presentation: 'standard' },
	{ id: 'storage', visible: true, width: 'full', presentation: 'standard' },
	{ id: 'history', visible: true, width: 'full', presentation: 'standard' },
	{ id: 'network', visible: true, width: 'half', presentation: 'standard' },
	{ id: 'disk_io', visible: true, width: 'half', presentation: 'standard' },
	{ id: 'compute', visible: false, width: 'half', presentation: 'standard' },
	{ id: 'clock', visible: false, width: 'quarter', presentation: 'standard' },
	{ id: 'schedule', visible: false, width: 'half', presentation: 'standard' },
]);

export const dashboardPresets: Record<DashboardFixedPreset, {
	label: string;
	description: string;
	density: DashboardDensity;
	widgets: DashboardWidgetConfig[];
}> = {
	overview: {
		get label() { return i18n.t('dashboard.preset.overview'); },
		get description() { return i18n.t('dashboard.preset.overviewDesc'); },
		density: 'comfortable',
		widgets: defaultCustomWidgets.filter((widget) => widget.id !== 'storage' && widget.id !== 'operations'),
	},
	storage: {
		get label() { return i18n.t('dashboard.preset.storage'); },
		get description() { return i18n.t('dashboard.preset.storageDesc'); },
		density: 'compact',
		widgets: defaultCustomWidgets.filter((widget) =>
			['alerts', 'system', 'operations', 'storage'].includes(widget.id)
		),
	},
	monitoring: {
		get label() { return i18n.t('dashboard.preset.monitoring'); },
		get description() { return i18n.t('dashboard.preset.monitoringDesc'); },
		density: 'comfortable',
		widgets: defaultCustomWidgets.filter((widget) => widget.id !== 'storage' && widget.id !== 'system'),
	},
};

function cloneWidgets(widgets: DashboardWidgetConfig[]): DashboardWidgetConfig[] {
	return widgets.map((widget) => ({ ...widget }));
}

function defaultCustomView(id = 'custom-1', name = i18n.t('dashboard.customize.custom')): DashboardCustomView {
	return {
		id,
		name,
		density: 'comfortable',
		widgets: cloneWidgets(defaultCustomWidgets),
	};
}

export function defaultDashboardPreferences(): DashboardPreferences {
	const customView = defaultCustomView();
	return {
		version: DASHBOARD_PREFERENCES_VERSION,
		preset: 'overview',
		hiddenPresetTabs: [],
		activeViewId: customView.id,
		customViews: [customView],
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expandLegacyWidgets(configured: unknown[]): unknown[] {
	return configured.flatMap((candidate) => {
		if (!isRecord(candidate) || (candidate.id !== 'health' && candidate.id !== 'summary')) return [candidate];
		const requestedWidth: DashboardWidgetWidth = candidate.width === 'quarter' || candidate.width === 'third' || candidate.width === 'half'
			? candidate.width
			: 'full';
		const width: DashboardWidgetWidth = candidate.id === 'health'
			? requestedWidth === 'full' ? 'half' : requestedWidth === 'half' ? 'quarter' : requestedWidth
			: requestedWidth === 'full' || requestedWidth === 'half' ? 'quarter' : requestedWidth;
		const ids: DashboardWidgetId[] = candidate.id === 'health'
			? ['service_health', 'container_health']
			: ['cpu_load', 'memory_usage', 'cpu_status', 'storage_summary'];
		return ids.map((id) => ({ ...candidate, id, width, presentation: 'standard' }));
	});
}

function normalizeWidgets(value: unknown): DashboardWidgetConfig[] {
	const configured = expandLegacyWidgets(Array.isArray(value) ? value : []);
	const byId = new Map<DashboardWidgetId, DashboardWidgetConfig>();
	let fallbackColumn = 0;
	let fallbackRow = 0;
	const nextFallbackPosition = (width: DashboardWidgetWidth) => {
		const columnSpan = dashboardWidgetColumnSpan(width);
		if (fallbackColumn + columnSpan > DASHBOARD_GRID_COLUMNS) {
			fallbackColumn = 0;
			fallbackRow += 1;
		}
		const position = { column: fallbackColumn, row: fallbackRow };
		fallbackColumn += columnSpan;
		if (fallbackColumn === DASHBOARD_GRID_COLUMNS) {
			fallbackColumn = 0;
			fallbackRow += 1;
		}
		return position;
	};
	for (const candidate of configured) {
		if (!isRecord(candidate) || !dashboardWidgetIds.includes(candidate.id as DashboardWidgetId)) continue;
		const id = candidate.id as DashboardWidgetId;
		if (byId.has(id)) continue;
		const presentation = candidate.presentation === 'tiny' && dashboardWidgetSupportsTiny(id) ? 'tiny' : 'standard';
		const requestedWidth = candidate.width === 'quarter' || candidate.width === 'third' || candidate.width === 'half'
			? candidate.width
			: 'full';
		const width = (requestedWidth === 'quarter' || requestedWidth === 'third') && !dashboardWidgetSupportsNarrowWidth(id, presentation)
			? 'half'
			: requestedWidth;
		const visible = candidate.visible !== false;
		const fallback = visible ? nextFallbackPosition(width) : { column: fallbackColumn, row: fallbackRow };
		byId.set(id, {
			id,
			visible,
			width,
			presentation,
			column: typeof candidate.column === 'number' && Number.isInteger(candidate.column)
				? dashboardWidgetSnapColumn(width, candidate.column)
				: fallback.column,
			row: typeof candidate.row === 'number' && Number.isInteger(candidate.row)
				? Math.max(0, Math.min(10_000, candidate.row))
				: fallback.row,
			priority: typeof candidate.priority === 'number' && Number.isInteger(candidate.priority)
				? Math.max(0, Math.min(1_000_000_000, candidate.priority))
				: 0,
		});
	}

	const widgets = [...byId.values()];
	for (const widget of defaultCustomWidgets) {
		if (!byId.has(widget.id)) widgets.push({ ...widget, ...nextFallbackPosition(widget.width), priority: 0 });
	}
	if (!widgets.some((widget) => widget.visible)) widgets[0] = { ...widgets[0], visible: true };
	return widgets;
}

function normalizePreset(value: unknown): DashboardPreset {
	return value === 'storage' || value === 'monitoring' || value === 'custom' ? value : 'overview';
}

function normalizeHiddenPresetTabs(value: unknown): DashboardOptionalPreset[] {
	if (!Array.isArray(value)) return [];
	return dashboardOptionalPresets.filter((preset) => value.includes(preset));
}

function normalizeViewName(value: unknown, fallback: string): string {
	if (typeof value !== 'string') return fallback;
	return value.trim().slice(0, DASHBOARD_VIEW_NAME_MAX_LENGTH) || fallback;
}

function nextViewId(ids: Iterable<string>): string {
	const used = new Set(ids);
	let index = 1;
	while (used.has(`custom-${index}`)) index += 1;
	return `custom-${index}`;
}

function uniqueViewName(name: string, names: Iterable<string>): string {
	const used = new Set([...names].map((candidate) => candidate.toLocaleLowerCase()));
	const base = normalizeViewName(name, 'Custom');
	if (!used.has(base.toLocaleLowerCase())) return base;
	let index = 2;
	let candidate = '';
	do {
		const suffix = ` ${index}`;
		candidate = `${base.slice(0, DASHBOARD_VIEW_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
		index += 1;
	} while (used.has(candidate.toLocaleLowerCase()));
	return candidate;
}

function normalizeCustomViews(value: unknown): DashboardCustomView[] {
	const configured = Array.isArray(value) ? value : [];
	const views: DashboardCustomView[] = [];
	for (const candidate of configured) {
		if (!isRecord(candidate)) continue;
		const requestedId = typeof candidate.id === 'string' ? candidate.id.trim() : '';
		const id = requestedId && !views.some((view) => view.id === requestedId)
			? requestedId
			: nextViewId(views.map((view) => view.id));
		const fallbackName = views.length === 0 ? 'Custom' : `Custom ${views.length + 1}`;
		const name = uniqueViewName(
			normalizeViewName(candidate.name, fallbackName),
			views.map((view) => view.name),
		);
		views.push({
			id,
			name,
			density: candidate.density === 'compact' ? 'compact' : 'comfortable',
			widgets: normalizeWidgets(candidate.widgets),
		});
	}
	return views.length > 0 ? views : [defaultCustomView()];
}

function migrateLegacyPreferences(value: Record<string, unknown>): DashboardPreferences {
	const customView: DashboardCustomView = {
		...defaultCustomView(),
		density: value.density === 'compact' ? 'compact' : 'comfortable',
		widgets: normalizeWidgets(value.widgets),
	};
	return {
		version: DASHBOARD_PREFERENCES_VERSION,
		preset: normalizePreset(value.preset),
		hiddenPresetTabs: [],
		activeViewId: customView.id,
		customViews: [customView],
	};
}

function normalizeDashboardPreferences(value: unknown): DashboardPreferences {
	if (!isRecord(value)) return defaultDashboardPreferences();
	if (value.version === 1) return migrateLegacyPreferences(value);
	if (value.version !== 2 && value.version !== 3 && value.version !== 4 && value.version !== 5 && value.version !== 6 && value.version !== DASHBOARD_PREFERENCES_VERSION) return defaultDashboardPreferences();

	const customViews = normalizeCustomViews(value.customViews);
	const requestedActiveViewId = typeof value.activeViewId === 'string' ? value.activeViewId.trim() : '';
	const activeViewId = customViews.some((view) => view.id === requestedActiveViewId)
		? requestedActiveViewId
		: customViews[0].id;

	const hiddenPresetTabs = normalizeHiddenPresetTabs(value.hiddenPresetTabs);
	const requestedPreset = normalizePreset(value.preset);
	return {
		version: DASHBOARD_PREFERENCES_VERSION,
		preset: requestedPreset !== 'custom' && hiddenPresetTabs.includes(requestedPreset)
			? 'custom'
			: requestedPreset,
		hiddenPresetTabs,
		activeViewId,
		customViews,
	};
}

export function parseDashboardPreferences(raw: string | null): DashboardPreferences {
	if (!raw) return defaultDashboardPreferences();
	try {
		return normalizeDashboardPreferences(JSON.parse(raw));
	} catch {
		return defaultDashboardPreferences();
	}
}

/**
 * Raw persisted layout from this browser, newest storage version first.
 *
 * Kept separate from parsing so callers can tell "there is no stored layout"
 * (a fresh browser) from "the stored layout is unusable" — the migration path
 * only adopts what is actually there.
 */
export function readStoredDashboardPreferences(storage: Pick<Storage, 'getItem'>): string | null {
	return storage.getItem(DASHBOARD_PREFERENCES_KEY)
		?? storage.getItem(LEGACY_DASHBOARD_V6_PREFERENCES_KEY)
		?? storage.getItem(LEGACY_DASHBOARD_V5_PREFERENCES_KEY)
		?? storage.getItem(LEGACY_DASHBOARD_V4_PREFERENCES_KEY)
		?? storage.getItem(LEGACY_DASHBOARD_V3_PREFERENCES_KEY)
		?? storage.getItem(LEGACY_DASHBOARD_V2_PREFERENCES_KEY)
		?? storage.getItem(LEGACY_DASHBOARD_PREFERENCES_KEY);
}

export function loadDashboardPreferences(storage: Pick<Storage, 'getItem'>): DashboardPreferences {
	return parseDashboardPreferences(readStoredDashboardPreferences(storage));
}

export function initializeDashboardPreferences(storage: Pick<Storage, 'getItem' | 'setItem'>): DashboardPreferences {
	const preferences = loadDashboardPreferences(storage);
	if (!storage.getItem(DASHBOARD_PREFERENCES_KEY)) {
		storage.setItem(DASHBOARD_PREFERENCES_KEY, JSON.stringify(preferences));
	}
	return preferences;
}

export function getActiveDashboardView(preferences: DashboardPreferences): DashboardCustomView {
	return preferences.customViews.find((view) => view.id === preferences.activeViewId)
		?? preferences.customViews[0]
		?? defaultCustomView();
}

export function resolveDashboardWidgets(preferences: DashboardPreferences): DashboardWidgetConfig[] {
	const widgets = preferences.preset === 'custom'
		? getActiveDashboardView(preferences).widgets
		: dashboardPresets[preferences.preset].widgets;
	return cloneWidgets(widgets).filter((widget) => widget.visible);
}

export function resolveDashboardDensity(preferences: DashboardPreferences): DashboardDensity {
	return preferences.preset === 'custom'
		? getActiveDashboardView(preferences).density
		: dashboardPresets[preferences.preset].density;
}

export function dashboardPresetTabVisible(
	preferences: DashboardPreferences,
	preset: DashboardFixedPreset,
): boolean {
	return !preferences.hiddenPresetTabs.includes(preset);
}

export function setDashboardPresetTabVisible(
	preferences: DashboardPreferences,
	preset: DashboardOptionalPreset,
	visible: boolean,
): DashboardPreferences {
	const hiddenPresetTabs = visible
		? preferences.hiddenPresetTabs.filter((candidate) => candidate !== preset)
		: [...new Set([...preferences.hiddenPresetTabs, preset])];
	return {
		...preferences,
		hiddenPresetTabs,
		preset: !visible && preferences.preset === preset ? 'custom' : preferences.preset,
	};
}

export function dashboardViewNameAvailable(
	preferences: DashboardPreferences,
	name: string,
	excludeId?: string,
): boolean {
	const normalized = name.trim().slice(0, DASHBOARD_VIEW_NAME_MAX_LENGTH).toLocaleLowerCase();
	return normalized.length > 0 && !preferences.customViews.some((view) =>
		view.id !== excludeId && view.name.toLocaleLowerCase() === normalized
	);
}

export function createDashboardView(
	preferences: DashboardPreferences,
	name: string,
	source?: DashboardCustomView,
): DashboardPreferences {
	const id = nextViewId(preferences.customViews.map((view) => view.id));
	const base = source ?? defaultCustomView(id);
	const view: DashboardCustomView = {
		id,
		name: uniqueViewName(name, preferences.customViews.map((candidate) => candidate.name)),
		density: base.density,
		widgets: cloneWidgets(base.widgets),
	};
	return {
		...preferences,
		preset: 'custom',
		activeViewId: id,
		customViews: [...preferences.customViews, view],
	};
}

export function renameDashboardView(
	preferences: DashboardPreferences,
	id: string,
	name: string,
): DashboardPreferences {
	if (!dashboardViewNameAvailable(preferences, name, id)) return preferences;
	return {
		...preferences,
		customViews: preferences.customViews.map((view) =>
			view.id === id ? { ...view, name: normalizeViewName(name, view.name) } : view
		),
	};
}

export function deleteDashboardView(preferences: DashboardPreferences, id: string): DashboardPreferences {
	if (preferences.customViews.length <= 1) return preferences;
	const index = preferences.customViews.findIndex((view) => view.id === id);
	if (index < 0) return preferences;
	const customViews = preferences.customViews.filter((view) => view.id !== id);
	const activeViewId = preferences.activeViewId === id
		? customViews[Math.min(index, customViews.length - 1)].id
		: preferences.activeViewId;
	return { ...preferences, activeViewId, customViews };
}

export function selectDashboardView(preferences: DashboardPreferences, id: string): DashboardPreferences {
	if (!preferences.customViews.some((view) => view.id === id)) return preferences;
	return { ...preferences, preset: 'custom', activeViewId: id };
}

export function updateActiveDashboardView(
	preferences: DashboardPreferences,
	patch: Partial<Pick<DashboardCustomView, 'density' | 'widgets'>>,
): DashboardPreferences {
	return {
		...preferences,
		customViews: preferences.customViews.map((view) =>
			view.id === preferences.activeViewId
				? { ...view, ...patch, widgets: patch.widgets ? cloneWidgets(patch.widgets) : view.widgets }
				: view
		),
	};
}

function rectanglesOverlap(a: DashboardGridPosition, b: DashboardGridPosition): boolean {
	return a.column < b.column + b.columnSpan
		&& a.column + a.columnSpan > b.column
		&& a.row < b.row + b.rowSpan
		&& a.row + a.rowSpan > b.row;
}

export function layoutDashboardWidgets(
	widgets: DashboardWidgetConfig[],
	rowSpans: DashboardWidgetRowSpans,
	moving?: { id: DashboardWidgetId; column: number; row: number },
): DashboardGridLayout {
	const movingPriority = Math.max(0, ...widgets.map((widget) => widget.priority)) + 1;
	const candidates = widgets
		.filter((widget) => widget.visible)
		.map((widget, index) => ({
			id: widget.id,
			column: moving?.id === widget.id
				? dashboardWidgetSnapColumn(widget.width, moving.column)
				: dashboardWidgetSnapColumn(widget.width, widget.column),
			row: moving?.id === widget.id ? Math.max(0, Math.round(moving.row)) : widget.row,
			columnSpan: dashboardWidgetColumnSpan(widget.width),
			rowSpan: Math.max(1, Math.round(rowSpans[widget.id] ?? 1)),
			priority: moving?.id === widget.id ? movingPriority : widget.priority,
			index,
		}));
	candidates.sort((a, b) => a.row - b.row || b.priority - a.priority || a.column - b.column || a.index - b.index);

	const placed: DashboardGridPosition[] = [];
	const layout: DashboardGridLayout = {};
	for (const candidate of candidates) {
		const position: DashboardGridPosition = { ...candidate };
		let collisions = placed.filter((existing) => rectanglesOverlap(position, existing));
		while (collisions.length > 0) {
			position.row = Math.max(...collisions.map((existing) => existing.row + existing.rowSpan));
			collisions = placed.filter((existing) => rectanglesOverlap(position, existing));
		}
		placed.push(position);
		layout[candidate.id] = position;
	}
	return layout;
}

export function placeDashboardWidget(
	widgets: DashboardWidgetConfig[],
	id: DashboardWidgetId,
	column: number,
	row: number,
): DashboardWidgetConfig[] {
	if (!widgets.some((widget) => widget.id === id && widget.visible)) return cloneWidgets(widgets);
	const widget = widgets.find((candidate) => candidate.id === id)!;
	const nextPriority = Math.max(0, ...widgets.map((candidate) => candidate.priority)) + 1;
	return cloneWidgets(widgets)
		.map((candidate) => candidate.id === id
			? {
				...candidate,
				column: dashboardWidgetSnapColumn(widget.width, column),
				row: Math.max(0, Math.round(row)),
				priority: nextPriority,
			}
			: candidate
		)
		.sort((a, b) => a.row - b.row || a.column - b.column || dashboardWidgetIds.indexOf(a.id) - dashboardWidgetIds.indexOf(b.id));
}

/** One server round trip for the layout pair. Injected so this module stays
 * free of the RPC client and can be driven by a fake in tests. */
export interface DashboardLayoutTransport {
	load(): Promise<unknown>;
	save(layout: DashboardPreferences): Promise<unknown>;
}

export type DashboardLayoutCall = (method: string, params?: unknown) => Promise<unknown>;

/** Build the transport the dashboard page hands to `syncFromServer`. */
export function dashboardLayoutTransport(call: DashboardLayoutCall): DashboardLayoutTransport {
	return {
		load: () => call(DASHBOARD_LAYOUT_GET_METHOD),
		save: (layout) => call(DASHBOARD_LAYOUT_SET_METHOD, { layout }),
	};
}

/**
 * UTF-8 byte length of a serialized layout — the unit the engine's cap is
 * measured in. `String.length` counts UTF-16 code units, and a view named in
 * Chinese costs three bytes per character.
 */
export function dashboardLayoutByteLength(serialized: string): number {
	return new TextEncoder().encode(serialized).length;
}

/** Layout document versions this build can normalize (v1 is migrated). */
const dashboardLayoutVersions: readonly number[] = [1, 2, 3, 4, 5, 6, DASHBOARD_PREFERENCES_VERSION];

export type DashboardServerLayout =
	/** The user has never saved a layout on this appliance. */
	| { status: 'missing' }
	/** Something is stored, but this build cannot read it — do not overwrite. */
	| { status: 'unreadable' }
	| { status: 'layout'; preferences: DashboardPreferences };

/**
 * Interpret the `dashboard.layout.get` result.
 *
 * A document this build cannot normalize is reported as `unreadable` rather
 * than normalized into defaults: adopting defaults and pushing them back would
 * silently reset a dashboard that a newer WebUI wrote (e.g. after a rollback).
 */
export function dashboardPreferencesFromServer(raw: unknown): DashboardServerLayout {
	if (!isRecord(raw) || !('layout' in raw)) return { status: 'unreadable' };
	if (raw.layout === null || raw.layout === undefined) return { status: 'missing' };
	const layout = raw.layout;
	if (
		!isRecord(layout)
		|| typeof layout.version !== 'number'
		|| !dashboardLayoutVersions.includes(layout.version)
	) {
		return { status: 'unreadable' };
	}
	return { status: 'layout', preferences: normalizeDashboardPreferences(layout) };
}

/** Where the layout is authoritative right now. */
export type DashboardSyncMode =
	/** Mount has not attached a transport yet: localStorage only. */
	| 'pending'
	/** The appliance holds (or is about to hold) this user's layout. */
	| 'server'
	/** Server unreachable or unreadable: localStorage is the source of truth. */
	| 'local';

export type DashboardSaveState = 'idle' | 'saving' | 'error';

function createDashboardPrefs() {
	const storage = typeof localStorage !== 'undefined' ? localStorage : null;
	const initialValue = storage ? initializeDashboardPreferences(storage) : defaultDashboardPreferences();
	// The stored layout is the first paint: the server copy arrives one round
	// trip later, so a returning browser never flashes an empty dashboard.
	let value = $state<DashboardPreferences>(initialValue);
	let syncMode = $state<DashboardSyncMode>('pending');
	/** Surfaced in the dashboard header when a save could not be delivered. */
	let saveState = $state<DashboardSaveState>('idle');

	let transport: DashboardLayoutTransport | null = null;
	let saveTimer: ReturnType<typeof setTimeout> | null = null;
	let retryTimer: ReturnType<typeof setTimeout> | null = null;
	let retries = 0;
	let saveInFlight = false;
	/** JSON the appliance is known to hold; '' means "nothing saved yet". */
	let savedJson = '';

	function writeStorage(next: DashboardPreferences) {
		storage?.setItem(DASHBOARD_PREFERENCES_KEY, JSON.stringify(next));
	}

	function clearTimers() {
		if (saveTimer) clearTimeout(saveTimer);
		if (retryTimer) clearTimeout(retryTimer);
		saveTimer = null;
		retryTimer = null;
	}

	function scheduleServerSave() {
		if (syncMode !== 'server') return;
		if (saveTimer) clearTimeout(saveTimer);
		saveTimer = setTimeout(() => {
			saveTimer = null;
			void flushServerSave();
		}, DASHBOARD_SAVE_DEBOUNCE_MS);
	}

	function scheduleSaveRetry() {
		if (retryTimer || retries >= DASHBOARD_SAVE_MAX_RETRIES) return;
		retries += 1;
		retryTimer = setTimeout(() => {
			retryTimer = null;
			void flushServerSave();
		}, DASHBOARD_SAVE_RETRY_MS);
	}

	/** Send the current layout now. Debounced timers call this; tests call it
	 * directly to drain a pending save. */
	async function flushServerSave(): Promise<void> {
		if (!transport || syncMode !== 'server' || saveInFlight) return;
		const attempted = JSON.stringify(value);
		if (attempted === savedJson) return;
		if (dashboardLayoutByteLength(attempted) > DASHBOARD_LAYOUT_MAX_BYTES) {
			// The engine rejects this without storing anything, so do not send
			// it. The change stays in memory and in localStorage; the header
			// explains why it is not on the server.
			saveState = 'error';
			return;
		}
		saveInFlight = true;
		saveState = 'saving';
		let delivered = false;
		try {
			await transport.save(value);
			savedJson = attempted;
			retries = 0;
			saveState = 'idle';
			delivered = true;
		} catch {
			// Never revert: `value` and its localStorage mirror keep the local
			// change, and the retry (or the next edit) sends it again.
			saveState = 'error';
			scheduleSaveRetry();
		} finally {
			saveInFlight = false;
		}
		// A change made while the request was in flight still needs a save.
		if (delivered && JSON.stringify(value) !== savedJson) scheduleServerSave();
	}

	function set(next: DashboardPreferences) {
		value = normalizeDashboardPreferences(next);
		// Always mirrored: it is the fallback when the server cannot be read,
		// and the copy that survives a failed save.
		writeStorage(value);
		retries = 0;
		scheduleServerSave();
	}

	/** A change exists that the appliance has not been told about yet. */
	function hasPendingSave(): boolean {
		return transport !== null
			&& syncMode === 'server'
			&& JSON.stringify(value) !== savedJson;
	}

	return {
		get value() {
			return value;
		},
		/** 'server' once the appliance is authoritative; 'local' after a failed fetch. */
		get syncMode() {
			return syncMode;
		},
		get saveState() {
			return saveState;
		},
		set,
		/**
		 * Adopt the signed-in user's layout from the appliance. Called once on
		 * mount, before the dashboard loads data for the visible widgets.
		 *
		 * - server has a readable layout → it wins; localStorage becomes a
		 *   mirror that is written but no longer read (except as the offline
		 *   fallback on a later load).
		 * - server has none → the layout this browser already has is adopted
		 *   and pushed up. That is the migration for every user whose layout
		 *   lives in localStorage; nothing is reset.
		 * - fetch fails, or the stored document is unreadable → localStorage
		 *   stays authoritative and the dashboard keeps working.
		 */
		async syncFromServer(next: DashboardLayoutTransport): Promise<void> {
			// A change the debounce has not sent yet must reach the appliance
			// before we read the account copy back, or a remount would adopt the
			// older copy and drop the local edit.
			if (hasPendingSave()) await flushServerSave();
			transport = next;
			let snapshot: unknown;
			try {
				snapshot = await next.load();
			} catch {
				syncMode = 'local';
				saveState = 'idle';
				return;
			}
			// Unmounted (or reset) while the request was in flight.
			if (transport !== next) return;
			const parsed = dashboardPreferencesFromServer(snapshot);
			if (parsed.status === 'layout') {
				value = parsed.preferences;
				writeStorage(value);
				savedJson = JSON.stringify(value);
				syncMode = 'server';
				saveState = 'idle';
				return;
			}
			if (parsed.status === 'unreadable') {
				syncMode = 'local';
				return;
			}
			savedJson = '';
			syncMode = 'server';
			await flushServerSave();
		},
		flush: flushServerSave,
		/**
		 * Stop the debounce when the dashboard unmounts, sending anything it
		 * has not sent yet. Route changes are client-side, so the transport
		 * stays valid; the next mount replaces it through `syncFromServer`.
		 */
		stopServerSync() {
			clearTimers();
			if (hasPendingSave()) void flushServerSave();
		},
		reset() {
			clearTimers();
			transport = null;
			savedJson = '';
			retries = 0;
			value = defaultDashboardPreferences();
			writeStorage(value);
			syncMode = 'pending';
			saveState = 'idle';
		},
	};
}

export const dashboardPrefs = createDashboardPrefs();
