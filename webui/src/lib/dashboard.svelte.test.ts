import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { i18n } from './i18n/i18n.svelte';
import {
	DASHBOARD_LAYOUT_MAX_BYTES,
	DASHBOARD_PREFERENCES_KEY,
	DASHBOARD_SAVE_DEBOUNCE_MS,
	LEGACY_DASHBOARD_PREFERENCES_KEY,
	LEGACY_DASHBOARD_V2_PREFERENCES_KEY,
	LEGACY_DASHBOARD_V3_PREFERENCES_KEY,
	LEGACY_DASHBOARD_V4_PREFERENCES_KEY,
	LEGACY_DASHBOARD_V5_PREFERENCES_KEY,
	LEGACY_DASHBOARD_V6_PREFERENCES_KEY,
	createDashboardView,
	dashboardLayoutByteLength,
	dashboardLayoutTransport,
	dashboardPrefs,
	dashboardPreferencesFromServer,
	dashboardPresetTabVisible,
	dashboardViewNameAvailable,
	dashboardWidgetIds,
	dashboardWidgetSnapColumn,
	dashboardWidgetSupportsTiny,
	dashboardWidgetSupportsNarrowWidth,
	dashboardWidgetValidColumns,
	dashboardWidgetWidthClass,
	defaultDashboardPreferences,
	deleteDashboardView,
	getActiveDashboardView,
	initializeDashboardPreferences,
	layoutDashboardWidgets,
	loadDashboardPreferences,
	parseDashboardPreferences,
	placeDashboardWidget,
	readStoredDashboardPreferences,
	renameDashboardView,
	resolveDashboardDensity,
	resolveDashboardWidgets,
	selectDashboardView,
	setDashboardWidgetVisibility,
	setDashboardPresetTabVisible,
	updateActiveDashboardView,
	updateDashboardWidgetAppearance,
	type DashboardPreferences,
	type DashboardWidgetConfig,
} from './dashboard.svelte';

beforeEach(() => {
	localStorage.clear();
	dashboardPrefs.reset();
	// Default view names and widget labels are translated, so the expectations
	// below ("Custom") only hold in English. Pin it instead of relying on the
	// host's navigator language.
	i18n.set('en');
});

afterEach(() => {
	// The sync tests drive the debounce with fake timers; leaving them installed
	// would silently freeze the next test's timers.
	vi.useRealTimers();
});

describe('dashboard preferences', () => {
	test('defaults missing, malformed, and unknown versions to overview', () => {
		expect(parseDashboardPreferences(null).preset).toBe('overview');
		expect(parseDashboardPreferences('{')).toEqual(defaultDashboardPreferences());
		expect(parseDashboardPreferences('{"version":8,"preset":"storage"}')).toEqual(defaultDashboardPreferences());
	});

	test('migrates the v1 custom layout without losing its configuration', () => {
		const parsed = parseDashboardPreferences(JSON.stringify({
			version: 1,
			preset: 'custom',
			density: 'compact',
			widgets: [
				{ id: 'storage', visible: false, width: 'half' },
				{ id: 'alerts', visible: true, width: 'full' },
			],
		}));

		expect(parsed.version).toBe(7);
		expect(parsed.preset).toBe('custom');
		expect(parsed.customViews).toHaveLength(1);
		expect(getActiveDashboardView(parsed)).toMatchObject({
			name: 'Custom',
			density: 'compact',
		});
		expect(getActiveDashboardView(parsed).widgets[0]).toEqual({ id: 'storage', visible: false, width: 'half', presentation: 'standard', column: 0, row: 0, priority: 0 });
		expect(new Set(getActiveDashboardView(parsed).widgets.map((widget) => widget.id)).size).toBe(16);
		expect(getActiveDashboardView(parsed).widgets.find((widget) => widget.id === 'compute')).toMatchObject({ visible: false, width: 'half' });
	});

	test('migrates v2 named views to standard widget presentations', () => {
		const parsed = parseDashboardPreferences(JSON.stringify({
			version: 2,
			preset: 'custom',
			activeViewId: 'daily',
			customViews: [{
				id: 'daily',
				name: 'Daily',
				density: 'compact',
				widgets: [
					{ id: 'alerts', visible: true, width: 'half' },
					{ id: 'history', visible: true, width: 'full' },
				],
			}],
		}));

		expect(parsed.version).toBe(7);
		expect(parsed.activeViewId).toBe('daily');
		expect(getActiveDashboardView(parsed)).toMatchObject({ name: 'Daily', density: 'compact' });
		expect(getActiveDashboardView(parsed).widgets.every((widget) => widget.presentation === 'standard')).toBe(true);
	});

	test('initializes v7 storage from the newest available legacy key without overwriting v7 preferences', () => {
		localStorage.clear();
		localStorage.setItem(LEGACY_DASHBOARD_PREFERENCES_KEY, JSON.stringify({
			version: 1,
			preset: 'overview',
			density: 'compact',
			widgets: [],
		}));
		localStorage.setItem(LEGACY_DASHBOARD_V2_PREFERENCES_KEY, JSON.stringify({
			version: 2,
			preset: 'storage',
			activeViewId: 'custom-1',
			customViews: defaultDashboardPreferences().customViews,
		}));
		const { hiddenPresetTabs: _, ...shippedV3 } = defaultDashboardPreferences();
		localStorage.setItem(LEGACY_DASHBOARD_V3_PREFERENCES_KEY, JSON.stringify({
			...shippedV3,
			version: 3,
			preset: 'monitoring',
		}));
		localStorage.setItem(LEGACY_DASHBOARD_V4_PREFERENCES_KEY, JSON.stringify({
			version: 4,
			preset: 'custom',
			hiddenPresetTabs: [],
			activeViewId: 'legacy',
			customViews: [{
				id: 'legacy',
				name: 'Legacy',
				density: 'comfortable',
				widgets: [{ id: 'health', visible: true, width: 'full', presentation: 'standard' }],
			}],
		}));
		localStorage.setItem(LEGACY_DASHBOARD_V5_PREFERENCES_KEY, JSON.stringify({
			...defaultDashboardPreferences(),
			version: 5,
			preset: 'monitoring',
		}));
		localStorage.setItem(LEGACY_DASHBOARD_V6_PREFERENCES_KEY, JSON.stringify({
			...defaultDashboardPreferences(),
			version: 6,
			preset: 'custom',
		}));
		expect(initializeDashboardPreferences(localStorage).preset).toBe('custom');
		expect(JSON.parse(localStorage.getItem(DASHBOARD_PREFERENCES_KEY) ?? '{}')).toMatchObject({
			version: 7,
			preset: 'custom',
		});

		const stored = defaultDashboardPreferences();
		stored.preset = 'storage';
		localStorage.setItem(DASHBOARD_PREFERENCES_KEY, JSON.stringify(stored));
		expect(initializeDashboardPreferences(localStorage).preset).toBe('storage');
		expect(loadDashboardPreferences(localStorage).preset).toBe('storage');
	});

	test('expands v4 health and resource groups in place without losing configuration', () => {
		const parsed = parseDashboardPreferences(JSON.stringify({
			version: 4,
			preset: 'custom',
			hiddenPresetTabs: ['overview'],
			activeViewId: 'legacy',
			customViews: [{
				id: 'legacy',
				name: 'Legacy',
				density: 'compact',
				widgets: [
					{ id: 'alerts', visible: true, width: 'full', presentation: 'tiny' },
					{ id: 'health', visible: false, width: 'half', presentation: 'standard' },
					{ id: 'network', visible: true, width: 'half', presentation: 'standard' },
					{ id: 'summary', visible: true, width: 'half', presentation: 'standard' },
				],
			}],
		}));
		const widgets = getActiveDashboardView(parsed).widgets;

		expect(widgets.slice(0, 9).map((widget) => widget.id)).toEqual([
			'alerts', 'service_health', 'container_health', 'network',
			'cpu_load', 'memory_usage', 'cpu_status', 'storage_summary', 'system',
		]);
		expect(widgets.filter((widget) => widget.id === 'service_health' || widget.id === 'container_health'))
			.toEqual([
				{ id: 'service_health', visible: false, width: 'quarter', presentation: 'standard', column: 0, row: 1, priority: 0 },
				{ id: 'container_health', visible: false, width: 'quarter', presentation: 'standard', column: 0, row: 1, priority: 0 },
			]);
		expect(widgets.filter((widget) => ['cpu_load', 'memory_usage', 'cpu_status', 'storage_summary'].includes(widget.id)).map((widget) => widget.width))
			.toEqual(['quarter', 'quarter', 'quarter', 'quarter']);
		expect(parsed.hiddenPresetTabs).toEqual(['overview']);
	});

	test('migrates v5 visible widgets without reserving space for hidden widgets', () => {
		const parsed = parseDashboardPreferences(JSON.stringify({
			version: 5,
			preset: 'custom',
			hiddenPresetTabs: [],
			activeViewId: 'legacy',
			customViews: [{
				id: 'legacy',
				name: 'Legacy',
				density: 'comfortable',
				widgets: [
					{ id: 'alerts', visible: false, width: 'full', presentation: 'standard' },
					{ id: 'service_health', visible: true, width: 'half', presentation: 'standard' },
					{ id: 'container_health', visible: true, width: 'half', presentation: 'standard' },
				],
			}],
		}));
		const widgets = getActiveDashboardView(parsed).widgets;

		expect(widgets.find((widget) => widget.id === 'service_health')).toMatchObject({ column: 0, row: 0, priority: 0 });
		expect(widgets.find((widget) => widget.id === 'container_health')).toMatchObject({ column: 6, row: 0, priority: 0 });
	});

	test('adds new widgets disabled without disturbing deployed v6 widget placement', () => {
		const existingWidgets: DashboardWidgetConfig[] = [
			{ id: 'alerts', visible: false, width: 'full', presentation: 'tiny', column: 0, row: 7, priority: 4 },
			{ id: 'storage', visible: true, width: 'half', presentation: 'standard', column: 6, row: 3, priority: 2 },
		];
		const parsed = parseDashboardPreferences(JSON.stringify({
			version: 6,
			preset: 'custom',
			hiddenPresetTabs: [],
			activeViewId: 'deployed',
			customViews: [{ id: 'deployed', name: 'Deployed', density: 'compact', widgets: existingWidgets }],
		}));
		const widgets = getActiveDashboardView(parsed).widgets;

		expect(widgets.slice(0, existingWidgets.length)).toEqual(existingWidgets);
		expect(widgets.find((widget) => widget.id === 'compute')).toMatchObject({
			visible: false,
			width: 'half',
			presentation: 'standard',
		});
		expect(widgets.find((widget) => widget.id === 'clock')).toMatchObject({ visible: false, width: 'quarter' });
		expect(widgets.find((widget) => widget.id === 'schedule')).toMatchObject({ visible: false, width: 'half' });
	});

	test('normalizes named views, active selection, and newly added widget ids', () => {
		const parsed = parseDashboardPreferences(JSON.stringify({
			version: 3,
			preset: 'custom',
			hiddenPresetTabs: ['storage', 'overview', 'storage', 'monitoring', 'unknown'],
			activeViewId: ' ops ',
			customViews: [
				{
					id: 'ops',
					name: 'Operations',
					density: 'compact',
					widgets: [
						{ id: 'storage', visible: false, width: 'half', presentation: 'tiny' },
						{ id: 'alerts', visible: true, width: 'quarter', presentation: 'tiny' },
						{ id: 'system', visible: true, width: 'third', presentation: 'tiny' },
						{ id: 'network', visible: true, width: 'quarter', presentation: 'standard' },
					],
				},
				{ id: 'ops', name: 'operations', widgets: [] },
			],
		}));

		expect(parsed.activeViewId).toBe('ops');
		expect(parsed.customViews.map((view) => view.id)).toEqual(['ops', 'custom-1']);
		expect(parsed.customViews.map((view) => view.name)).toEqual(['Operations', 'operations 2']);
		expect(new Set(parsed.customViews[0].widgets.map((widget) => widget.id)).size).toBe(16);
		expect(resolveDashboardWidgets(parsed)).not.toContainEqual(expect.objectContaining({ id: 'storage' }));
		expect(parsed.customViews[0].widgets.find((widget) => widget.id === 'storage')?.presentation).toBe('standard');
		expect(parsed.customViews[0].widgets.find((widget) => widget.id === 'alerts')?.presentation).toBe('tiny');
		expect(parsed.customViews[0].widgets.find((widget) => widget.id === 'alerts')?.width).toBe('quarter');
		expect(parsed.customViews[0].widgets.find((widget) => widget.id === 'system')?.width).toBe('third');
		expect(parsed.customViews[0].widgets.find((widget) => widget.id === 'network')?.width).toBe('half');
		expect(parsed.hiddenPresetTabs).toEqual(['overview', 'storage', 'monitoring']);
		expect(dashboardPresetTabVisible(parsed, 'overview')).toBe(false);
		expect(dashboardPresetTabVisible(parsed, 'storage')).toBe(false);
		expect(dashboardPresetTabVisible(parsed, 'monitoring')).toBe(false);
		expect(resolveDashboardDensity(parsed)).toBe('compact');
	});

	test('limits tiny presentation to widgets with a useful reduced form', () => {
		expect(dashboardWidgetIds.filter(dashboardWidgetSupportsTiny)).toEqual([
			'alerts', 'system', 'operations', 'history',
		]);
	});

	test('limits narrow widths to compact-safe presentations', () => {
		expect(dashboardWidgetSupportsNarrowWidth('alerts', 'standard')).toBe(false);
		expect(dashboardWidgetSupportsNarrowWidth('alerts', 'tiny')).toBe(true);
		for (const id of ['service_health', 'container_health', 'compute', 'clock', 'cpu_load', 'memory_usage', 'cpu_status', 'storage_summary'] as const) {
			expect(dashboardWidgetSupportsNarrowWidth(id, 'standard')).toBe(true);
		}
		expect(dashboardWidgetSupportsNarrowWidth('storage', 'standard')).toBe(false);
		expect(dashboardWidgetSupportsNarrowWidth('network', 'standard')).toBe(false);
		expect(dashboardWidgetSupportsNarrowWidth('disk_io', 'standard')).toBe(false);
		expect(dashboardWidgetSupportsNarrowWidth('operations', 'tiny')).toBe(true);
		expect(dashboardWidgetSupportsNarrowWidth('history', 'tiny')).toBe(true);
	});

	test('maps custom widths onto the 12-column dashboard grid', () => {
		expect(dashboardWidgetWidthClass('alerts', 'full')).toContain('xl:col-span-12');
		expect(dashboardWidgetWidthClass('alerts', 'half')).toContain('xl:col-span-6');
		expect(dashboardWidgetWidthClass('alerts', 'third')).toContain('xl:col-span-4');
		expect(dashboardWidgetWidthClass('alerts', 'quarter')).toContain('xl:col-span-3');
		expect(dashboardWidgetWidthClass('service_health', 'half')).toContain('md:col-span-6');
		expect(dashboardWidgetWidthClass('compute', 'quarter')).toContain('xl:col-span-3');
		expect(dashboardWidgetWidthClass('clock', 'quarter')).toContain('xl:col-span-3');
		expect(dashboardWidgetWidthClass('cpu_load', 'quarter')).toContain('lg:col-span-3');
	});

	test('updates widget appearance while enforcing presentation width constraints', () => {
		const widgets: DashboardWidgetConfig[] = [
			{ id: 'alerts', visible: true, width: 'quarter', presentation: 'tiny', column: 9, row: 0, priority: 0 },
			{ id: 'storage', visible: true, width: 'full', presentation: 'standard', column: 0, row: 1, priority: 0 },
		];

		const standard = updateDashboardWidgetAppearance(widgets, 'alerts', { presentation: 'standard' });
		expect(standard[0]).toMatchObject({ width: 'half', presentation: 'standard', column: 6 });
		const unsupportedNarrow = updateDashboardWidgetAppearance(widgets, 'storage', { width: 'quarter' });
		expect(unsupportedNarrow[1]).toMatchObject({ width: 'half', presentation: 'standard', column: 0 });
		expect(widgets[0]).toMatchObject({ width: 'quarter', presentation: 'tiny', column: 9 });
	});

	test('hides a widget without discarding its configuration or hiding the last widget', () => {
		const widgets: DashboardWidgetConfig[] = [
			{ id: 'alerts', visible: true, width: 'quarter', presentation: 'tiny', column: 9, row: 2, priority: 4 },
			{ id: 'storage', visible: true, width: 'full', presentation: 'standard', column: 0, row: 0, priority: 0 },
		];

		const hidden = setDashboardWidgetVisibility(widgets, 'alerts', false);
		expect(hidden[0]).toEqual({ ...widgets[0], visible: false });
		expect(widgets[0].visible).toBe(true);
		expect(setDashboardWidgetVisibility(hidden, 'storage', false)[1].visible).toBe(true);
		expect(setDashboardWidgetVisibility(hidden, 'alerts', true)[0]).toEqual(widgets[0]);
	});

	test('hides any built-in preset tab and falls back to a custom view', () => {
		let preferences = createDashboardView(defaultDashboardPreferences(), 'Mine');
		const activeViewId = preferences.activeViewId;
		preferences.preset = 'overview';
		preferences = setDashboardPresetTabVisible(preferences, 'overview', false);

		expect(preferences.preset).toBe('custom');
		expect(preferences.activeViewId).toBe(activeViewId);
		expect(getActiveDashboardView(preferences).name).toBe('Mine');
		expect(dashboardPresetTabVisible(preferences, 'overview')).toBe(false);
		preferences = setDashboardPresetTabVisible(preferences, 'storage', false);
		preferences = setDashboardPresetTabVisible(preferences, 'monitoring', false);
		expect(dashboardPresetTabVisible(preferences, 'storage')).toBe(false);
		expect(dashboardPresetTabVisible(preferences, 'monitoring')).toBe(false);
		preferences = setDashboardPresetTabVisible(preferences, 'overview', true);
		expect(dashboardPresetTabVisible(preferences, 'overview')).toBe(true);
	});

	test('repairs a persisted active preset whose tab is hidden', () => {
		const parsed = parseDashboardPreferences(JSON.stringify({
			...defaultDashboardPreferences(),
			preset: 'storage',
			hiddenPresetTabs: ['storage'],
		}));

		expect(parsed.preset).toBe('custom');
		expect(parsed.hiddenPresetTabs).toEqual(['storage']);
	});

	test('repairs a custom view with no visible widgets', () => {
		const parsed = parseDashboardPreferences(JSON.stringify({
			version: 3,
			preset: 'custom',
			activeViewId: 'empty',
			customViews: [{
				id: 'empty',
				name: 'Empty',
				widgets: defaultDashboardPreferences().customViews[0].widgets.map((widget) => ({ ...widget, visible: false })),
			}],
		}));

		expect(getActiveDashboardView(parsed).widgets.filter((widget) => widget.visible)).toHaveLength(1);
	});

	test('resolves fixed presets independently from named custom views', () => {
		const preferences = defaultDashboardPreferences();
		const independentTiles = ['service_health', 'container_health', 'cpu_load', 'memory_usage', 'cpu_status', 'storage_summary'];
		expect(resolveDashboardWidgets(preferences).map((widget) => widget.id)).toEqual(expect.arrayContaining(independentTiles));

		preferences.preset = 'storage';
		preferences.customViews[0].widgets = preferences.customViews[0].widgets.map((widget) => ({ ...widget, visible: false }));

		expect(resolveDashboardWidgets(preferences).map((widget) => widget.id)).toEqual([
			'alerts', 'system', 'operations', 'storage',
		]);
		expect(resolveDashboardDensity(preferences)).toBe('compact');
		preferences.preset = 'monitoring';
		expect(resolveDashboardWidgets(preferences).map((widget) => widget.id)).toEqual(expect.arrayContaining(independentTiles));
	});

	test('creates, duplicates, renames, selects, and deletes named views', () => {
		let preferences = createDashboardView(defaultDashboardPreferences(), 'Storage ops');
		preferences = updateActiveDashboardView(preferences, {
			density: 'compact',
			widgets: getActiveDashboardView(preferences).widgets.map((widget) =>
				widget.id === 'history' ? { ...widget, presentation: 'tiny' } : widget
			),
		});
		const storageView = getActiveDashboardView(preferences);
		preferences = createDashboardView(preferences, 'Storage ops copy', storageView);
		const copyId = preferences.activeViewId;

		expect(getActiveDashboardView(preferences).density).toBe('compact');
		expect(getActiveDashboardView(preferences).widgets.find((widget) => widget.id === 'history')?.presentation).toBe('tiny');
		expect(dashboardViewNameAvailable(preferences, 'storage OPS')).toBe(false);
		preferences = renameDashboardView(preferences, copyId, 'Daily');
		expect(getActiveDashboardView(preferences).name).toBe('Daily');

		preferences = selectDashboardView(preferences, storageView.id);
		expect(getActiveDashboardView(preferences).name).toBe('Storage ops');
		preferences = deleteDashboardView(preferences, storageView.id);
		expect(preferences.customViews.some((view) => view.id === storageView.id)).toBe(false);
		expect(preferences.customViews.some((view) => view.id === preferences.activeViewId)).toBe(true);
	});

	test('does not delete the final custom view', () => {
		const preferences = defaultDashboardPreferences();
		expect(deleteDashboardView(preferences, preferences.activeViewId)).toBe(preferences);
	});

	test('updates only the active named view', () => {
		let preferences = createDashboardView(defaultDashboardPreferences(), 'Second');
		const first = preferences.customViews[0];
		preferences = updateActiveDashboardView(preferences, { density: 'compact' });

		expect(preferences.customViews.find((view) => view.id === first.id)?.density).toBe('comfortable');
		expect(getActiveDashboardView(preferences).density).toBe('compact');
	});

	test('persists the active named view in v7 storage', () => {
		const preferences = createDashboardView(defaultDashboardPreferences(), 'Monitoring desk');
		dashboardPrefs.set(preferences);

		expect(dashboardPrefs.value.preset).toBe('custom');
		expect(JSON.parse(localStorage.getItem(DASHBOARD_PREFERENCES_KEY) ?? '{}')).toMatchObject({
			version: 7,
			preset: 'custom',
			activeViewId: preferences.activeViewId,
		});
	});

	test('snaps widgets to starts that match their width', () => {
		expect(dashboardWidgetValidColumns('quarter')).toEqual([0, 3, 6, 9]);
		expect(dashboardWidgetValidColumns('third')).toEqual([0, 4, 8]);
		expect(dashboardWidgetValidColumns('half')).toEqual([0, 6]);
		expect(dashboardWidgetValidColumns('full')).toEqual([0]);
		expect(dashboardWidgetSnapColumn('quarter', 8)).toBe(9);
		expect(dashboardWidgetSnapColumn('half', 4)).toBe(6);
	});

	test('packs dynamic widget heights without overlapping neighboring columns', () => {
		const widgets: DashboardWidgetConfig[] = [
			{ id: 'storage', visible: true, width: 'half', presentation: 'standard', column: 0, row: 0, priority: 0 },
			{ id: 'cpu_load', visible: true, width: 'quarter', presentation: 'standard', column: 6, row: 0, priority: 0 },
			{ id: 'memory_usage', visible: true, width: 'quarter', presentation: 'standard', column: 9, row: 0, priority: 0 },
			{ id: 'cpu_status', visible: true, width: 'quarter', presentation: 'standard', column: 6, row: 1, priority: 0 },
		];
		const layout = layoutDashboardWidgets(widgets, { storage: 8, cpu_load: 2, memory_usage: 2, cpu_status: 2 });

		expect(layout.storage).toMatchObject({ column: 0, row: 0, columnSpan: 6, rowSpan: 8 });
		expect(layout.cpu_load).toMatchObject({ column: 6, row: 0, rowSpan: 2 });
		expect(layout.memory_usage).toMatchObject({ column: 9, row: 0, rowSpan: 2 });
		expect(layout.cpu_status).toMatchObject({ column: 6, row: 2, rowSpan: 2 });
	});

	test('places a moved widget first and pushes collisions down without mutating the view', () => {
		const widgets: DashboardWidgetConfig[] = [
			{ id: 'storage', visible: true, width: 'half', presentation: 'standard', column: 0, row: 0, priority: 0 },
			{ id: 'cpu_load', visible: true, width: 'quarter', presentation: 'standard', column: 6, row: 0, priority: 0 },
			{ id: 'cpu_status', visible: true, width: 'quarter', presentation: 'standard', column: 6, row: 2, priority: 0 },
		];
		const placed = placeDashboardWidget(widgets, 'cpu_status', 0, 0);

		expect(placed.find((widget) => widget.id === 'cpu_status')).toMatchObject({ column: 0, row: 0 });
		expect(placed.find((widget) => widget.id === 'cpu_status')?.priority).toBe(1);
		expect(placed.find((widget) => widget.id === 'storage')).toMatchObject({ column: 0, row: 0, priority: 0 });
		expect(placed.find((widget) => widget.id === 'cpu_load')).toMatchObject({ column: 6, row: 0 });
		expect(widgets.find((widget) => widget.id === 'storage')).toMatchObject({ column: 0, row: 0 });

		const layout = layoutDashboardWidgets(placed, { storage: 8, cpu_load: 2, cpu_status: 2 });
		expect(layout.cpu_status).toMatchObject({ column: 0, row: 0 });
		expect(layout.storage).toMatchObject({ column: 0, row: 2 });

		const shorterLayout = layoutDashboardWidgets(placed, { storage: 8, cpu_load: 2, cpu_status: 1 });
		expect(shorterLayout.storage).toMatchObject({ column: 0, row: 1 });
	});
});

describe('dashboard layout persistence', () => {
	/** Snapshot a layout exactly as it would go over the wire. */
	function wire(layout: DashboardPreferences): DashboardPreferences {
		return JSON.parse(JSON.stringify(layout)) as DashboardPreferences;
	}

	function storedPreset(): string | undefined {
		const raw = localStorage.getItem(DASHBOARD_PREFERENCES_KEY);
		return raw ? (JSON.parse(raw) as DashboardPreferences).preset : undefined;
	}

	test('adopts the account layout and leaves the server copy alone', async () => {
		const account = { ...defaultDashboardPreferences(), preset: 'storage' as const };
		const saves: DashboardPreferences[] = [];
		await dashboardPrefs.syncFromServer({
			load: async () => ({ layout: account, updated_at: 123 }),
			save: async (layout) => {
				saves.push(wire(layout));
			},
		});

		expect(dashboardPrefs.syncMode).toBe('server');
		expect(dashboardPrefs.value.preset).toBe('storage');
		expect(saves).toEqual([]);
		// localStorage is now a mirror of the account copy, not a stale rival.
		expect(storedPreset()).toBe('storage');
	});

	test('migrates the browser-local layout up when the account has none', async () => {
		// What a returning user looks like: a named view already in localStorage.
		dashboardPrefs.set(createDashboardView(defaultDashboardPreferences(), 'Desk'));
		const saves: DashboardPreferences[] = [];

		await dashboardPrefs.syncFromServer({
			load: async () => ({ layout: null, updated_at: null }),
			save: async (layout) => {
				saves.push(wire(layout));
			},
		});

		expect(saves).toHaveLength(1);
		expect(saves[0].preset).toBe('custom');
		expect(getActiveDashboardView(saves[0]).name).toBe('Desk');
		// Nothing was reset on the way out.
		expect(getActiveDashboardView(dashboardPrefs.value).name).toBe('Desk');
		expect(dashboardPrefs.syncMode).toBe('server');
	});

	test('pushes a later change to the server, debounced to one write', async () => {
		vi.useFakeTimers();
		const saves: DashboardPreferences[] = [];
		await dashboardPrefs.syncFromServer({
			load: async () => ({ layout: defaultDashboardPreferences(), updated_at: 1 }),
			save: async (layout) => {
				saves.push(wire(layout));
			},
		});

		// Three changes in quick succession, as a drag/reorder gesture produces.
		dashboardPrefs.set({ ...dashboardPrefs.value, preset: 'storage' });
		dashboardPrefs.set({ ...dashboardPrefs.value, preset: 'monitoring' });
		dashboardPrefs.set({ ...dashboardPrefs.value, preset: 'custom' });
		expect(saves).toHaveLength(0);

		await vi.advanceTimersByTimeAsync(DASHBOARD_SAVE_DEBOUNCE_MS - 1);
		expect(saves).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		expect(saves).toHaveLength(1);
		expect(saves[0].preset).toBe('custom');
	});

	test('keeps working from the browser copy when the fetch fails', async () => {
		const saves: DashboardPreferences[] = [];
		await dashboardPrefs.syncFromServer({
			load: async () => {
				throw new Error('offline');
			},
			save: async (layout) => {
				saves.push(wire(layout));
			},
		});

		expect(dashboardPrefs.syncMode).toBe('local');
		dashboardPrefs.set({ ...dashboardPrefs.value, preset: 'storage' });
		expect(dashboardPrefs.value.preset).toBe('storage');
		expect(storedPreset()).toBe('storage');
		// No doomed writes while the account copy is unreachable.
		expect(saves).toEqual([]);
	});

	test('keeps the local change when the save fails', async () => {
		vi.useFakeTimers();
		await dashboardPrefs.syncFromServer({
			load: async () => ({ layout: defaultDashboardPreferences(), updated_at: 1 }),
			save: async () => {
				throw new Error('offline');
			},
		});

		dashboardPrefs.set({ ...dashboardPrefs.value, preset: 'storage' });
		await vi.advanceTimersByTimeAsync(DASHBOARD_SAVE_DEBOUNCE_MS);

		expect(dashboardPrefs.saveState).toBe('error');
		expect(dashboardPrefs.value.preset).toBe('storage');
		expect(storedPreset()).toBe('storage');
	});

	test('flushes a pending change when the dashboard unmounts', async () => {
		vi.useFakeTimers();
		const saves: DashboardPreferences[] = [];
		await dashboardPrefs.syncFromServer({
			load: async () => ({ layout: defaultDashboardPreferences(), updated_at: 1 }),
			save: async (layout) => {
				saves.push(wire(layout));
			},
		});

		dashboardPrefs.set({ ...dashboardPrefs.value, preset: 'storage' });
		// Unmount before the debounce fires.
		dashboardPrefs.stopServerSync();
		await vi.advanceTimersByTimeAsync(0);

		expect(saves).toHaveLength(1);
		expect(saves[0].preset).toBe('storage');
	});

	test('flushes a pending change before re-reading the account copy', async () => {
		const saves: DashboardPreferences[] = [];
		const transport = {
			load: async () => ({ layout: defaultDashboardPreferences(), updated_at: 1 }),
			save: async (layout: DashboardPreferences) => {
				saves.push(wire(layout));
			},
		};
		await dashboardPrefs.syncFromServer(transport);

		// A change the debounce has not sent yet, followed immediately by a
		// remount (route away and back) that re-reads the account copy.
		dashboardPrefs.set({ ...dashboardPrefs.value, preset: 'storage' });
		await dashboardPrefs.syncFromServer(transport);

		// The edit reached the appliance before the read, so the server copy is
		// never behind the one we had locally.
		expect(saves).toHaveLength(1);
		expect(saves[0].preset).toBe('storage');
	});

	test('does not send a layout the engine would reject', async () => {
		vi.useFakeTimers();
		const saves: DashboardPreferences[] = [];
		await dashboardPrefs.syncFromServer({
			load: async () => ({ layout: defaultDashboardPreferences(), updated_at: 1 }),
			save: async (layout) => {
				saves.push(wire(layout));
			},
		});

		let bulky = defaultDashboardPreferences();
		for (let index = 0; index < 40; index += 1) bulky = createDashboardView(bulky, `Desk ${index}`);
		expect(dashboardLayoutByteLength(JSON.stringify(bulky))).toBeGreaterThan(DASHBOARD_LAYOUT_MAX_BYTES);

		dashboardPrefs.set(bulky);
		await vi.advanceTimersByTimeAsync(DASHBOARD_SAVE_DEBOUNCE_MS);

		expect(saves).toEqual([]);
		expect(dashboardPrefs.saveState).toBe('error');
		// The views the operator built are still there locally.
		expect(dashboardPrefs.value.customViews.length).toBeGreaterThan(1);
	});

	test('a realistic multi-view layout fits well inside the engine cap', () => {
		let layout = defaultDashboardPreferences();
		for (let index = 0; index < 4; index += 1) layout = createDashboardView(layout, `Desk ${index}`);
		expect(dashboardLayoutByteLength(JSON.stringify(layout))).toBeLessThan(DASHBOARD_LAYOUT_MAX_BYTES);
	});

	test('only adopts layout documents this build understands', () => {
		expect(dashboardPreferencesFromServer({ layout: null, updated_at: null })).toEqual({ status: 'missing' });
		expect(dashboardPreferencesFromServer({ layout: { version: 99 }, updated_at: 1 })).toEqual({ status: 'unreadable' });
		// A response we do not recognise must never be read as "no server copy":
		// that would push local state over a document we did not understand.
		expect(dashboardPreferencesFromServer({})).toEqual({ status: 'unreadable' });
		expect(dashboardPreferencesFromServer(null)).toEqual({ status: 'unreadable' });

		const parsed = dashboardPreferencesFromServer({ layout: { version: 7, preset: 'storage' }, updated_at: 1 });
		expect(parsed.status).toBe('layout');
		if (parsed.status === 'layout') expect(parsed.preferences.preset).toBe('storage');
	});

	test('the transport calls the documented method pair', async () => {
		const calls: { method: string; params?: unknown }[] = [];
		const transport = dashboardLayoutTransport(async (method, params) => {
			calls.push({ method, params });
			return { layout: null, updated_at: null };
		});

		await transport.load();
		await transport.save(defaultDashboardPreferences());

		expect(calls[0]).toEqual({ method: 'dashboard.layout.get', params: undefined });
		expect(calls[1].method).toBe('dashboard.layout.set');
		expect((calls[1].params as { layout: DashboardPreferences }).layout.preset).toBe('overview');
	});

	test('reports whether this browser ever stored a layout', () => {
		localStorage.clear();
		expect(readStoredDashboardPreferences(localStorage)).toBeNull();
		localStorage.setItem(LEGACY_DASHBOARD_PREFERENCES_KEY, JSON.stringify({ version: 1, widgets: [] }));
		expect(readStoredDashboardPreferences(localStorage)).not.toBeNull();
	});
});
