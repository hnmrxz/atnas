/**
 * Official app templates — the pure logic behind the WebUI half of the app
 * store's first step.
 *
 * The engine owns the template library, the rendering of the compose file and
 * every refusal. This module owns only what the browser can honestly compute
 * ahead of time:
 *
 *   - the shape of what `apps.template.list` / `apps.template.get` return,
 *   - grouping and filtering the gallery by category,
 *   - seeding the form from the template's own defaults,
 *   - validating a parameter locally, per `kind`, so Create is never enabled
 *     for a value the engine is guaranteed to refuse,
 *   - turning the rendered ports/volumes into the "what will be exposed, where
 *     will data live" summary,
 *   - deciding which installed apps may be UPDATED from their template, and
 *     shaping the parameters the install recorded plus any version drift for the
 *     card. The update action itself is an engine mutation
 *     (`apps.template.update`); this module only computes the predicate and the
 *     preview, and it requires the recorded parameter map because an update that
 *     had to fall back to the template's defaults would silently move an app's
 *     ports and data,
 *   - substituting `{{paramId}}` in the raw compose for a DISPLAY-ONLY preview,
 *     including the engine's `{{#if param}}…{{/if}}` blocks and the builtin
 *     `{{appdata}}` placeholder. The engine's own render is the source of truth;
 *     the preview exists so the operator can look at what they are about to
 *     create, and it says so.
 *
 * Degrading to an older appliance: `loadTemplateLibrary` never throws. A
 * missing method (JSON-RPC -32601, or the engine's own "not implemented"
 * wording) and any other failure both produce the `unavailable` state, so the
 * page can render "the template library is not installed on this system"
 * instead of a toast on every load.
 *
 * Wire shape: `apps.template.list` / `apps.template.get` nest the metadata under
 * a `template` field (`{ id, valid, problems, template: { name, params, … } }`),
 * while a simpler engine may flatten the same fields onto the row. The
 * normalizers below accept both, so the page only ever sees one flat
 * `AppTemplate` / `AppTemplateDetail`.
 *
 * Placeholder syntax is fixed by the engine side: `{{paramId}}`, two ASCII
 * braces, the raw parameter id, no spaces. Values are inserted verbatim and are
 * never re-scanned; `${VAR}` is compose's own interpolation and is passed
 * through untouched. A `{{#if param}}` line includes the block below it only
 * when that bool parameter is true. Anything still matching `{{id}}` after
 * substitution is a placeholder the engine would refuse, so the preview
 * surfaces it instead of hiding it.
 */

import { catalogs } from './i18n/catalogs';

/** A string that the engine ships in both supported UI locales. */
export interface LocalizedText {
	en: string;
	zh: string;
}

export type TemplateParamKind = 'filesystem_path' | 'port' | 'text' | 'bool' | 'enum';

/**
 * One user-fillable hole in the template.
 *
 * `default` is typed `unknown` on purpose: the engine may hand back a number for
 * a port or a string for a boolean, and `coerceParamValue` is the single place
 * that normalizes it to what the form binds to.
 */
export interface TemplateParam {
	id: string;
	kind: TemplateParamKind;
	required: boolean;
	label: LocalizedText;
	hint: LocalizedText;
	default?: unknown;
	pattern?: string | null;
	values?: string[] | null;
}

/** A published host port, resolved from `param`. */
export interface TemplatePort {
	param: string;
	container: number;
	protocol: string;
	label: LocalizedText;
}

/** A bind mount, resolved from `param` (host path -> container path). */
export interface TemplateVolume {
	param: string;
	container: string;
}

export type HardwareAccel = 'intel' | 'nvidia';

/** One template as `apps.template.list` returns it. */
export interface AppTemplate {
	id: string;
	version: string;
	name: LocalizedText;
	description: LocalizedText;
	category: string;
	icon: string;
	upstream: string;
	hardware_accel: string[];
	params: TemplateParam[];
	ports: TemplatePort[];
	volumes: TemplateVolume[];
	notes: LocalizedText;
	valid: boolean;
	problems: string[];
}

/** One template as `apps.template.get` returns it: metadata + raw text. */
export interface AppTemplateDetail extends AppTemplate {
	compose: string;
	defaults: Record<string, unknown>;
}

/**
 * What the form binds to. Everything is a string because that is what a text
 * field produces; booleans stay booleans so the switch is unambiguous.
 * `serializeTemplateParams` converts to the typed RPC payload at submit time.
 */
export type ParamValue = string | boolean;
export type ParamValues = Record<string, ParamValue>;

/** The gallery's data state, including the older-appliance case. */
export type TemplateLibraryState = 'loading' | 'ready' | 'unavailable';

/** Why the library is unavailable, so the page can explain the degradation. */
export type TemplateLibraryUnavailableReason = 'missing_method' | 'error' | 'malformed';

/** The engine's builtin `{{appdata}}` placeholder (atnas_apps::APPDATA_LINK). */
const ENGINE_APPDATA = '/appdata';

/** Expand the engine-builtin placeholders a default may carry. The engine does
 *  the same to `defaults`, but a list entry's per-param `default` is raw. */
function resolveBuiltins(text: string): string {
	return text.split('{{appdata}}').join(ENGINE_APPDATA);
}

export interface TemplateLibraryResult {
	state: Exclude<TemplateLibraryState, 'loading'>;
	templates: AppTemplate[];
	/** Only set when `state` is `unavailable`. */
	reason?: TemplateLibraryUnavailableReason;
}

// ── Wire shape normalization ─────────────────────────────────────────────
//
// The engine's list/get rows look like
//   { id, slug, valid, problems, template?: { id, version, name, params, … } }
// and a row that failed to parse may carry no `template` at all. The flat
// shape — the same fields on the row — is accepted too, because that is how the
// contract was written down and a future engine (or a fixture) may use it.

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function stringOf(value: unknown, fallback = ''): string {
	return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : fallback;
}

function localizedOf(value: unknown): LocalizedText {
	const source = record(value);
	return { en: stringOf(source?.en), zh: stringOf(source?.zh) };
}

function normalizeParam(value: unknown): TemplateParam | null {
	const source = record(value);
	if (!source) return null;
	const id = stringOf(source.id);
	const kind = stringOf(source.kind);
	if (!id || !kind) return null;
	const values = Array.isArray(source.values)
		? source.values.filter((entry): entry is string => typeof entry === 'string')
		: [];
	const pattern = typeof source.pattern === 'string' && source.pattern ? source.pattern : null;
	return {
		id,
		kind: kind as TemplateParamKind,
		required: source.required === true,
		label: localizedOf(source.label),
		hint: localizedOf(source.hint),
		default: source.default,
		pattern,
		values,
	};
}

function normalizePort(value: unknown): TemplatePort | null {
	const source = record(value);
	if (!source) return null;
	const param = stringOf(source.param);
	if (!param) return null;
	return {
		param,
		container: typeof source.container === 'number' ? source.container : Number(source.container) || 0,
		protocol: stringOf(source.protocol, 'tcp'),
		label: localizedOf(source.label),
	};
}

function normalizeVolume(value: unknown): TemplateVolume | null {
	const source = record(value);
	if (!source) return null;
	const param = stringOf(source.param);
	if (!param) return null;
	return { param, container: stringOf(source.container) };
}

function arrayOf<T>(value: unknown, mapper: (entry: unknown) => T | null): T[] {
	if (!Array.isArray(value)) return [];
	const mapped: T[] = [];
	for (const entry of value) {
		const item = mapper(entry);
		if (item) mapped.push(item);
	}
	return mapped;
}

/**
 * Flatten one engine row into the single shape the rest of this module and the
 * page use. Returns null for a row with no usable id — an entry the gallery
 * could not name or install anyway.
 *
 * `valid`/`problems` live on the row in both wire shapes; everything else may
 * be on the row or under `template`. A row whose metadata failed to parse keeps
 * its id (engine uses the directory name) and shows as broken, which is exactly
 * the contract: a broken template must stay visible.
 */
export function normalizeTemplate(value: unknown): AppTemplate | null {
	const row = record(value);
	if (!row) return null;
	const metadata = record(row.template) ?? row;
	const id = stringOf(row.id) || stringOf(metadata.id);
	if (!id) return null;
	return {
		id,
		version: stringOf(metadata.version),
		name: localizedOf(metadata.name),
		description: localizedOf(metadata.description),
		category: stringOf(metadata.category),
		icon: stringOf(metadata.icon),
		upstream: stringOf(metadata.upstream),
		hardware_accel: Array.isArray(metadata.hardware_accel)
			? metadata.hardware_accel.filter((entry): entry is string => typeof entry === 'string')
			: [],
		params: arrayOf(metadata.params, normalizeParam),
		ports: arrayOf(metadata.ports, normalizePort),
		volumes: arrayOf(metadata.volumes, normalizeVolume),
		notes: localizedOf(metadata.notes),
		valid: row.valid !== false && metadata.valid !== false,
		problems: Array.isArray(row.problems)
			? row.problems.filter((entry): entry is string => typeof entry === 'string')
			: Array.isArray(metadata.problems)
				? metadata.problems.filter((entry): entry is string => typeof entry === 'string')
				: [],
	};
}

/** Flatten `apps.template.get`, keeping the raw compose and the defaults map. */
export function normalizeTemplateDetail(value: unknown): AppTemplateDetail | null {
	const base = normalizeTemplate(value);
	if (!base) return null;
	const row = record(value) ?? {};
	const defaults = record(row.defaults) ?? {};
	return {
		...base,
		compose: stringOf(row.compose),
		defaults,
	};
}

// ── Localization ─────────────────────────────────────────────────────────

/**
 * Resolve a template's bilingual string for the active locale.
 *
 * Falls back English -> other, and finally to '' so a template that ships an
 * empty translation renders as a blank field rather than the literal text
 * "undefined" (engine data is not trusted to be complete).
 */
export function localized(
	text: Partial<LocalizedText> | null | undefined,
	locale: string,
): string {
	if (!text) return '';
	const zh = /^zh/i.test(locale);
	const primary = zh ? text.zh : text.en;
	const fallback = zh ? text.en : text.zh;
	return (primary?.trim() ? primary : fallback) ?? '';
}

// ── Categories ───────────────────────────────────────────────────────────

/**
 * Catalog keys for the categories the template library is expected to publish.
 * A category the engine invents that is not listed here is displayed through
 * `humanizeCategory`, so an unknown taxonomy degrades to its own id rather than
 * to a missing-key string.
 */
const CATEGORY_KEYS: Record<string, string> = {
	media: 'apps.templates.categoryMedia',
	productivity: 'apps.templates.categoryProductivity',
	networking: 'apps.templates.categoryNetworking',
	storage: 'apps.templates.categoryStorage',
	monitoring: 'apps.templates.categoryMonitoring',
	security: 'apps.templates.categorySecurity',
	development: 'apps.templates.categoryDevelopment',
	utilities: 'apps.templates.categoryUtilities',
	ai: 'apps.templates.categoryAi',
	gaming: 'apps.templates.categoryGaming',
	backup: 'apps.templates.categoryBackup',
	home: 'apps.templates.categoryHome',
	photos: 'apps.templates.categoryPhotos',
	downloads: 'apps.templates.categoryDownloads',
};

/** Catalog key for a known category id, or null when it must be humanized. */
export function knownCategoryKey(category: string): string | null {
	return CATEGORY_KEYS[category] ?? null;
}

/** "home_automation" -> "Home automation" — a last resort for an unknown id. */
export function humanizeCategory(category: string): string {
	const words = category.replace(/[_-]+/g, ' ').trim();
	if (!words) return '';
	return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Distinct non-empty category ids, sorted for a stable chip row. */
export function categoriesOf(templates: AppTemplate[]): string[] {
	const seen = new Set<string>();
	for (const template of templates ?? []) {
		const category = template.category?.trim();
		if (category) seen.add(category);
	}
	return [...seen].sort();
}

/**
 * Filter by category ('all' or '' = no filter). Filtering, not hiding: the
 * gallery always keeps the invalid templates of a category visible, because a
 * broken template that disappears makes the store silently shrink.
 */
export function filterTemplatesByCategory(
	templates: AppTemplate[],
	category: string,
): AppTemplate[] {
	if (!category || category === 'all') return [...(templates ?? [])];
	return (templates ?? []).filter((template) => template.category === category);
}

export interface TemplateCategoryGroup {
	category: string;
	templates: AppTemplate[];
}

export interface TemplateGroupOptions {
	/**
	 * True for a template whose installed app is PROVEN (see
	 * `matchInstalledApps`). Those templates sort before the rest of their
	 * category — the one ordering rule in this gallery, stated in one place:
	 *
	 *   1. proven-installed first, then everything else;
	 *   2. alphabetically by the localized name inside each half;
	 *   3. the template id breaks a same-name tie, so the order is total.
	 *
	 * Category groups themselves sort by their raw id (unchanged), which keeps
	 * the chip row and the sections in the same order and independent of the
	 * active locale.
	 */
	isInstalled?: (template: AppTemplate) => boolean;
}

/**
 * Group templates by category for the gallery, ordered by the rule documented
 * on `TemplateGroupOptions`. An empty category is kept as its own group so a
 * template the library forgot to categorize is still reachable.
 */
export function groupTemplatesByCategory(
	templates: AppTemplate[],
	locale: string = 'en',
	options: TemplateGroupOptions = {},
): TemplateCategoryGroup[] {
	const groups = new Map<string, AppTemplate[]>();
	for (const template of templates ?? []) {
		const category = template.category?.trim() ?? '';
		const bucket = groups.get(category);
		if (bucket) bucket.push(template);
		else groups.set(category, [template]);
	}
	const installed = (template: AppTemplate) => (options.isInstalled?.(template) ? 1 : 0);
	return [...groups.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([category, entries]) => ({
			category,
			templates: [...entries].sort((a, b) => {
				const byInstalled = installed(b) - installed(a);
				if (byInstalled !== 0) return byInstalled;
				const byName = localized(a.name, locale).localeCompare(localized(b.name, locale));
				return byName !== 0 ? byName : a.id.localeCompare(b.id);
			}),
		}));
}

/** Catalog key for a hardware-acceleration token, or null when unknown. */
export function hardwareAccelKey(accel: string): string | null {
	if (accel === 'intel') return 'apps.templates.accelIntel';
	if (accel === 'nvidia') return 'apps.templates.accelNvidia';
	return null;
}

// ── Search (a store without a search box is a list) ──────────────────────
//
// The library is bilingual and the operator may be reading either locale, so a
// match is decided over BOTH locales at once: typing "photo" or "相册" finds the
// same template whichever language the UI is in. The category is part of the
// haystack twice — the raw id the engine publishes ("photos") and the catalog
// label the chip shows in each locale ("Photos" / "相册") — because a user
// searches for the word they can see, and for Chinese that word only exists in
// the catalog.
//
// The template id is in the haystack as well: a template with no name renders
// as its id on the card, and what the card shows must be findable.

/** One searchable string, folded so matching is case-insensitive. */
function foldForSearch(value: string): string {
	return value.toLowerCase();
}

/** Every string a template can be found by, both locales, un-folded. */
export function templateSearchHaystack(template: AppTemplate): string[] {
	const fields: (string | undefined)[] = [
		template.id,
		template.name?.en,
		template.name?.zh,
		template.description?.en,
		template.description?.zh,
		template.category,
		humanizeCategory(template.category ?? ''),
	];
	const categoryKey = knownCategoryKey(template.category ?? '');
	if (categoryKey) {
		fields.push(catalogs.en[categoryKey], catalogs['zh-CN'][categoryKey]);
	}
	return fields.filter((field): field is string => typeof field === 'string' && field.trim() !== '');
}

/**
 * Does this template match the query?
 *
 * - an empty (or whitespace-only) query matches everything — the gallery then
 *   shows the whole library, not an empty result;
 * - the query is matched case-insensitively;
 * - a multi-word query is AND-ed: every word must appear somewhere in the
 *   haystack, but not necessarily in the same field, so "media server" finds a
 *   template whose category is "media" and whose description says "server".
 */
export function templateMatchesQuery(template: AppTemplate, query: string): boolean {
	const tokens = foldForSearch((query ?? '').trim())
		.split(/\s+/)
		.filter(Boolean);
	if (tokens.length === 0) return true;
	const haystack = templateSearchHaystack(template).map(foldForSearch);
	return tokens.every((token) => haystack.some((field) => field.includes(token)));
}

/** Every template matching the query, in library order. */
export function filterTemplatesByQuery(templates: AppTemplate[], query: string): AppTemplate[] {
	if (!(query ?? '').trim()) return [...(templates ?? [])];
	return (templates ?? []).filter((template) => templateMatchesQuery(template, query));
}

// ── Category counts (what is behind a filter, before clicking it) ────────

export interface TemplateCategoryCounts {
	/** Every category in the library, in chip order (stable while typing). */
	categories: string[];
	/** Matching templates across all categories — the "All" chip. */
	all: number;
	/**
	 * Matching templates per category id. A category with no match after
	 * filtering stays present with 0, so its chip cannot silently disappear.
	 */
	byCategory: Record<string, number>;
}

/**
 * Count the matches per category for the current query.
 *
 * The category LIST is always the full library — a chip row that reshuffles on
 * every keystroke is unusable — while the counts follow the query, which is the
 * whole point: the operator sees that "Storage" has 0 hits before clicking it.
 */
export function countTemplatesByCategory(
	templates: AppTemplate[],
	query: string = '',
): TemplateCategoryCounts {
	const categories = categoriesOf(templates);
	const byCategory: Record<string, number> = {};
	for (const id of categories) byCategory[id] = 0;
	let all = 0;
	for (const template of templates ?? []) {
		if (!templateMatchesQuery(template, query)) continue;
		all++;
		const category = template.category?.trim() ?? '';
		// A template the library forgot to categorize counts towards "All" only.
		if (category && category in byCategory) byCategory[category]++;
	}
	return { categories, all, byCategory };
}

// ── Installed linkage (what the engine can and cannot prove) ─────────────
//
// The engine persists the link: `apps.template.install` hands the template id to
// `atnas_apps::compose_install`, which stores it in the compose project's sidecar
// record, and `apps.list` returns it as `App.template_id`. A reload re-reads that
// record, so the link outlives the WebUI visit — that is the source of truth
// this module compares against.
//
//   - An app whose `template_id` equals a template's id is PROVEN to have come
//     from it (`installed`), no matter what it is called.
//   - An app with `template_id` null/absent proves nothing: a hand-written
//     compose stack, a simple app, or one installed before the engine recorded
//     the field. It is never promoted by a name that happens to match the
//     template — the instance name is operator-editable, and a hand-written
//     compose stack can reuse it.
//   - A template id no longer present on any installed app is `unknown`, not
//     "not installed": the app may have been deleted, or the field may simply be
//     missing on this engine.
//
// `TemplateInstallRecord` remains as a compatibility fallback for an engine that
// reports `template_id` from the install RESULT but not on `App` (the shape this
// module had to live with before the field was persisted). It only ever adds a
// live app the list already contains, so it can never invent an install that is
// gone.

/** One installed app, reduced to the fields the linkage predicate reads.
 *
 *  Structurally satisfied by the engine's `App` (see `$lib/types`), so the page
 *  passes `apps` straight through. `template_id` is optional because an older
 *  engine's answer has no such field at all. */
export interface InstalledAppRef {
	name: string;
	template_id?: string | null;
	/** Template revision recorded at install; absent when it was not recorded. */
	template_version?: number | null;
	/** Parameter map recorded at install; absent means "not updatable". */
	template_params?: Record<string, unknown> | null;
}

/** One app the WebUI watched being created from a template. */
export interface TemplateInstallRecord {
	/** The install result's `template_id`. */
	template_id: string;
	/** The install result's `name` — the app that was created. */
	name: string;
}

/**
 * What the gallery may say about a template's installed apps.
 *
 * `installed` means proven: at least one live app carries this template id (or,
 * on an engine that does not report it on the app record, was recorded against
 * this template by an install this visit saw). `unknown` means the store cannot
 * prove anything — never that the template is uninstalled.
 */
export type TemplateInstallState =
	| { kind: 'installed'; apps: string[] }
	| { kind: 'unknown'; apps: [] };

/**
 * Proven installed apps for one template.
 *
 * The primary evidence is `installedApps` — the engine's app records, whose
 * `template_id` survives a restart. `records` is the pre-persistence fallback
 * described above: it may only add an app that is still in the list, so a
 * recorded app that has since been deleted degrades to `unknown` as before.
 *
 * Both inputs are treated as untrusted: blank names, duplicates and ids that do
 * not match contribute nothing.
 */
export function matchInstalledApps(
	templateId: string,
	installedApps: readonly InstalledAppRef[],
	records: readonly TemplateInstallRecord[] = [],
): TemplateInstallState {
	const wanted = (templateId ?? '').trim();
	if (!wanted) return { kind: 'unknown', apps: [] };
	const apps: string[] = [];
	const live = new Set<string>();
	for (const app of installedApps ?? []) {
		const name = (app?.name ?? '').trim();
		if (!name) continue;
		live.add(name);
		// The persisted link — this is what makes the marker survive a reload.
		if ((app.template_id ?? '').trim() !== wanted) continue;
		if (!apps.includes(name)) apps.push(name);
	}
	// Compatibility fallback: an install result this visit saw, for an engine
	// that does not expose `template_id` on the app record. A record for an app
	// that is no longer installed proves nothing about now.
	for (const record of records ?? []) {
		if (record?.template_id !== wanted) continue;
		const name = (record.name ?? '').trim();
		if (!name || !live.has(name) || apps.includes(name)) continue;
		apps.push(name);
	}
	return apps.length > 0 ? { kind: 'installed', apps } : { kind: 'unknown', apps: [] };
}

// ── Update from template (what can be updated, and what it will use) ─────
//
// Last round deliberately shipped NO update action. The reason was precise: the
// engine re-deploys a compose document verbatim, and nothing recorded the
// parameters an install used, so re-rendering a template for "update" would
// silently reset host ports and bind paths to the template's defaults. That is
// now fixed at the engine: an install persists `template_id`,
// `template_version` and `template_params`, and `apps.template.update`
// re-renders from the STORED map. This module only decides whether the evidence
// is there and how to show it. A button that quietly reconfigures an app wrong
// is still worse than no button, so the gate below requires BOTH facts.

/**
 * Can this app be updated from its template?
 *
 * Two pieces of persisted evidence, never a guess:
 *   - a non-blank `template_id` (it was installed from a template), and
 *   - a `template_params` object (the install recorded the values the deployed
 *     compose document was rendered from).
 *
 * An app that carries the id but not the parameters was installed by a build
 * that only recorded the link. It is NOT updatable: re-rendering it would
 * substitute the template's current defaults, which is exactly the silent
 * reconfiguration this action exists to avoid. The gallery says so instead of
 * offering the button.
 *
 * An empty object counts — a template with no parameters legitimately records
 * `{}`. Only an absent map means "not recorded".
 */
export function isUpdatableFromTemplate(app: InstalledAppRef | null | undefined): boolean {
	if (!app) return false;
	if (!(app.name ?? '').trim()) return false;
	if (!(app.template_id ?? '').trim()) return false;
	const params = app.template_params;
	return typeof params === 'object' && params !== null && !Array.isArray(params);
}

/**
 * The apps installed from `templateId` that can be updated from it, in the order
 * the engine listed them. Blank ids, blank names and mismatched links contribute
 * nothing.
 */
export function matchUpdatableApps(
	templateId: string,
	installedApps: readonly InstalledAppRef[],
): string[] {
	const wanted = (templateId ?? '').trim();
	if (!wanted) return [];
	const names: string[] = [];
	for (const app of installedApps ?? []) {
		if ((app?.template_id ?? '').trim() !== wanted) continue;
		if (!isUpdatableFromTemplate(app)) continue;
		const name = (app.name ?? '').trim();
		if (name && !names.includes(name)) names.push(name);
	}
	return names;
}

/** One row of the "parameters recorded at install" disclosure. */
export interface StoredTemplateParam {
	/** Parameter id — always shown, even when the template dropped it. */
	id: string;
	/** The template's localized label when it still declares the id, else the id. */
	label: LocalizedText;
	/** The recorded value as it was deployed, formatted for display. */
	value: string;
	/** False when the current template no longer declares this parameter. The
	 *  engine refuses that update and names the parameter; the row is shown in
	 *  the warning style so the operator sees it before clicking. */
	known: boolean;
}

/** Format one stored JSON value the way the compose document received it. */
function formatStoredParamValue(value: unknown): string {
	if (value === true) return 'true';
	if (value === false) return 'false';
	if (value === null || value === undefined) return '';
	if (typeof value === 'string') return value;
	if (typeof value === 'number') return String(value);
	return JSON.stringify(value);
}

/**
 * The parameters an install recorded, resolved to display rows.
 *
 * Sorted by id so the list is stable across loads (the engine's map order is a
 * JSON object's, which is not something a card should depend on). A recorded
 * parameter the template no longer declares is kept and flagged — dropping it
 * would hide the exact reason the engine will refuse.
 */
export function storedTemplateParams(
	template: { params?: TemplateParam[] | null },
	stored: Record<string, unknown> | null | undefined,
): StoredTemplateParam[] {
	const declared = new Map((template.params ?? []).map((param) => [param.id, param]));
	if (!stored || typeof stored !== 'object') return [];
	const rows: StoredTemplateParam[] = [];
	for (const [id, value] of Object.entries(stored)) {
		const param = declared.get(id);
		rows.push({
			id,
			label: param?.label ?? { en: id, zh: id },
			value: formatStoredParamValue(value),
			known: !!param,
		});
	}
	return rows.sort((a, b) => a.id.localeCompare(b.id));
}

/** Positive integer from an engine version field, or null when unreadable. */
function versionNumber(raw: unknown): number | null {
	const value = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? '').trim(), 10);
	return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * How the recorded install compares with the template as it is now.
 *
 * `changed` is a warning, never a block: the stored parameters still describe
 * the running app, so the engine deploys them and reports the drift.
 * `unknown` means the install did not record a version (older record) — the
 * engine reports that too. `unreadable` covers a template whose version field
 * cannot be parsed; the card then says nothing rather than inventing a number.
 */
export type TemplateVersionDrift =
	| { kind: 'same'; stored: number; current: number }
	| { kind: 'changed'; stored: number; current: number }
	| { kind: 'unknown'; stored: null; current: number | null }
	| { kind: 'unreadable'; stored: number | null; current: null };

export function templateVersionDrift(
	template: { version?: string | number | null },
	app: InstalledAppRef,
): TemplateVersionDrift {
	const current = versionNumber(template?.version);
	const raw = app?.template_version;
	const stored =
		typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
	if (stored === null) return { kind: 'unknown', stored: null, current };
	if (current === null) return { kind: 'unreadable', stored, current: null };
	return stored === current
		? { kind: 'same', stored, current }
		: { kind: 'changed', stored, current };
}

/** Everything one updatable app's card shows before the operator clicks. */
export interface TemplateUpdatePreview {
	app: string;
	/** The parameters the update will use — the recorded ones, not defaults. */
	params: StoredTemplateParam[];
	drift: TemplateVersionDrift;
}

/**
 * The preview for one app, or null when the app is not updatable (see
 * `isUpdatableFromTemplate`). The page passes this through to the card without
 * re-deriving anything.
 */
export function templateUpdatePreview(
	template: AppTemplate,
	app: InstalledAppRef,
): TemplateUpdatePreview | null {
	if (!isUpdatableFromTemplate(app)) return null;
	return {
		app: (app.name ?? '').trim(),
		params: storedTemplateParams(template, app.template_params),
		drift: templateVersionDrift(template, app),
	};
}

// ── Defaults and form values ─────────────────────────────────────────────

/**
 * Normalize one engine-provided default into the value the form binds to.
 * Booleans accept the string forms a JSON library may produce; an enum with no
 * default falls back to its first offered value so the select-like control is
 * never in an unrepresentable state; `{{appdata}}` in a raw list default is
 * expanded here so the path validates before `apps.template.get` answers.
 */
export function coerceParamValue(param: TemplateParam, raw: unknown): ParamValue {
	if (param.kind === 'bool') {
		return raw === true || raw === 1 || raw === '1' || raw === 'true' || raw === 'yes';
	}
	const text = raw === null || raw === undefined ? '' : resolveBuiltins(String(raw).trim());
	if (param.kind === 'enum' && !text) return param.values?.[0] ?? '';
	return text;
}

/**
 * Seed the create form from the template.
 *
 * `apps.template.get` returns a `defaults` map that already resolved the
 * library's own defaults; the list response only carries per-param `default`.
 * Both paths end up here, with the explicit `defaults` map winning when present
 * so the dialog shows the same values the engine would use.
 */
export function seedParamValues(template: {
	params?: TemplateParam[] | null;
	defaults?: Record<string, unknown> | null;
}): ParamValues {
	const values: ParamValues = {};
	for (const param of template.params ?? []) {
		const explicit = template.defaults ? template.defaults[param.id] : undefined;
		const raw = explicit === undefined || explicit === null ? param.default : explicit;
		values[param.id] = coerceParamValue(param, raw);
	}
	return values;
}

/**
 * Turn the instance id into a default app name the operator can accept as-is.
 * Same alphabet the engine accepts for app names; a template id that begins with
 * a digit is legal, so only a leading separator is stripped.
 */
export function suggestInstanceName(templateId: string): string {
	const name = templateId
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, '-')
		.replace(/^[^a-z0-9]+/, '')
		.replace(/-+$/, '')
		.slice(0, 63);
	return name || 'app';
}

// ── Local validation ─────────────────────────────────────────────────────

export type ParamErrorCode =
	| 'required'
	| 'port_range'
	| 'pattern'
	| 'enum'
	| 'absolute_path'
	| 'path_outside';

/** Catalog key for each validation failure. Both locales are enforced by the
 *  catalog test, so this table is the only place a message key can be missed. */
export const PARAM_ERROR_KEYS: Record<ParamErrorCode, string> = {
	required: 'apps.templates.errRequired',
	port_range: 'apps.templates.errPort',
	pattern: 'apps.templates.errPattern',
	enum: 'apps.templates.errEnum',
	absolute_path: 'apps.templates.errPath',
	path_outside: 'apps.templates.errPathOutside',
};

export interface ParamError {
	paramId: string;
	code: ParamErrorCode;
	/** The template's own regex, echoed into the message. */
	pattern?: string;
}

/**
 * Validate one parameter against the template's declaration.
 *
 * Rules, by `kind`:
 *   - required: a trimmed empty string is missing; for a `bool` the switch must
 *     be on (a required boolean opt-in is the only reading that can fail here);
 *   - port: an integer in 1..65535 — the engine would reject the deploy
 *     otherwise, and finding that out only at submit wastes the upload;
 *   - enum: the value must be one of `values` (an out-of-vocabulary value means
 *     the UI offered something the template does not accept);
 *   - filesystem_path: must be an absolute path under `/fs/` or `/appdata/`
 *     (the only host locations an app may bind), with no `..`, backslash, host
 *     root, filesystem root or engine state. This is the engine's own boundary,
 *     mirrored locally so Create is not enabled for a value it will refuse;
 *   - pattern: `param.pattern` applied as-is to the textual value. A pattern
 *     that does not compile is skipped rather than turning a typo in the
 *     template into an unfillable form; the engine's `valid`/`problems` is what
 *     makes a broken template visible.
 */
export function validateParam(param: TemplateParam, value: ParamValue | undefined): ParamError | null {
	if (param.kind === 'bool') {
		if (param.required && value !== true) return { paramId: param.id, code: 'required' };
		return null;
	}
	const text = typeof value === 'string' ? value.trim() : value === undefined ? '' : String(value);
	if (!text) {
		return param.required ? { paramId: param.id, code: 'required' } : null;
	}
	switch (param.kind) {
		case 'port': {
			if (!/^\d+$/.test(text)) return { paramId: param.id, code: 'port_range' };
			const port = Number(text);
			if (!Number.isInteger(port) || port < 1 || port > 65535) {
				return { paramId: param.id, code: 'port_range' };
			}
			return null;
		}
		case 'enum': {
			const values = param.values ?? [];
			if (values.length > 0 && !values.includes(text)) {
				return { paramId: param.id, code: 'enum' };
			}
			return null;
		}
		case 'filesystem_path': {
			// Mirror the engine's boundary (app_templates.rs::validate_filesystem_path)
			// so a value the engine will refuse never enables Create.
			if (!text.startsWith('/')) return { paramId: param.id, code: 'absolute_path' };
			if (text.includes('\\')) return { paramId: param.id, code: 'path_outside' };
			const segments = text.split('/');
			if (segments.includes('..')) return { paramId: param.id, code: 'path_outside' };
			const normalized = text.replace(/\/+$/, '');
			if (normalized === '' || normalized === '/fs' || normalized === '/appdata') {
				return { paramId: param.id, code: 'path_outside' };
			}
			if (normalized.startsWith('/var/lib/atnas')) {
				return { paramId: param.id, code: 'path_outside' };
			}
			if (!normalized.startsWith('/fs/') && !normalized.startsWith('/appdata/')) {
				return { paramId: param.id, code: 'path_outside' };
			}
			break;
		}
		default:
			break;
	}
	if (param.pattern) {
		try {
			if (!new RegExp(param.pattern).test(text)) {
				return { paramId: param.id, code: 'pattern', pattern: param.pattern };
			}
		} catch {
			/* a template bug, not an operator error — see doc comment */
		}
	}
	return null;
}

/** Every invalid parameter, keyed by param id. Empty means the form is valid. */
export function validateTemplateParams(
	template: { params?: TemplateParam[] | null },
	values: ParamValues,
): Record<string, ParamError> {
	const errors: Record<string, ParamError> = {};
	for (const param of template.params ?? []) {
		const error = validateParam(param, values[param.id]);
		if (error) errors[param.id] = error;
	}
	return errors;
}

// ── Instance-level summaries (trust before create) ───────────────────────

export interface TemplatePortSummary {
	/** Host side; blank until the operator fills the parameter. */
	host: string;
	container: number;
	protocol: string;
	label: LocalizedText;
}

export interface TemplateVolumeSummary {
	/** Host path; blank until the operator fills the parameter. */
	host: string;
	container: string;
}

function displayValue(value: ParamValue | undefined): string {
	if (value === true) return 'true';
	if (value === false) return 'false';
	return (value ?? '').trim();
}

/** "What will be exposed": one row per published port, host side resolved. */
export function summarizeTemplatePorts(
	template: { ports?: TemplatePort[] | null },
	values: ParamValues,
): TemplatePortSummary[] {
	return (template.ports ?? []).map((port) => ({
		host: displayValue(values[port.param]),
		container: port.container,
		protocol: port.protocol,
		label: port.label,
	}));
}

/** "Where data will live": one row per bind mount, host side resolved. */
export function summarizeTemplateVolumes(
	template: { volumes?: TemplateVolume[] | null },
	values: ParamValues,
): TemplateVolumeSummary[] {
	return (template.volumes ?? []).map((volume) => ({
		host: displayValue(values[volume.param]),
		container: volume.container,
	}));
}

// ── Compose preview (display only) ───────────────────────────────────────

/** One physical line, keeping its newline, so a filtered conditional block does
 *  not collapse the document's line structure. */
function splitLinesKeepingNewlines(text: string): string[] {
	return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/**
 * Apply the engine's `{{#if param}} … {{/if}}` blocks for the preview.
 *
 * Same rule as the engine (`app_templates.rs::render`): the directive must be on
 * a line of its own, the block is included only when the parameter is exactly
 * `true`, and nesting is AND-ed with the enclosing frame. A malformed body is
 * left as written — the engine names the problem when the operator submits, and
 * a preview must not pretend to be the validator.
 */
function applyTemplateConditionals(compose: string, values: ParamValues): string {
	const out: string[] = [];
	const include: boolean[] = [];
	for (const line of splitLinesKeepingNewlines(compose)) {
		const trimmed = line.trim();
		const open = trimmed.match(/^\{\{#if\s+([A-Za-z0-9_.-]+)\s*\}\}$/);
		if (open) {
			const enclosing = include[include.length - 1] ?? true;
			include.push(enclosing && values[open[1]] === true);
			continue;
		}
		if (trimmed === '{{/if}}') {
			include.pop();
			continue;
		}
		if (!(include[include.length - 1] ?? true)) continue;
		out.push(line);
	}
	return out.join('');
}

/**
 * Render the compose body for the preview disclosure. This is NOT the engine's
 * renderer: the engine re-renders the file at create time and refuses anything
 * this preview leaves behind. We only make the operator able to read what the
 * template will become.
 *
 * One pass over `{{…}}` tokens rather than per-parameter `replace`, because the
 * engine never re-scans a substituted value: an operator value that happens to
 * contain `{{other}}` must be inserted verbatim, not expanded twice. A single
 * pass also keeps `$&` / `$1` in a value literal (a string replacement would
 * expand those). An empty value leaves the token in place so the preview shows
 * a hole instead of silently producing invalid YAML.
 */
export function renderComposePreview(
	compose: string,
	template: { params?: TemplateParam[] | null },
	values: ParamValues,
): string {
	const params = new Map((template.params ?? []).map((param) => [param.id, param]));
	const withConditionals = applyTemplateConditionals(compose ?? '', values);
	return withConditionals.replace(/\{\{([^{}]*)\}\}/g, (whole, inner: string) => {
		const id = inner.trim();
		if (id === 'appdata') return ENGINE_APPDATA;
		const param = params.get(id);
		if (!param) return whole;
		const rendered = displayValue(values[id]);
		return rendered === '' ? whole : rendered;
	});
}

/**
 * Placeholders still present after the preview substitution. The engine refuses
 * these, so the disclosure names them rather than pretending the preview is
 * complete.
 */
export function unresolvedComposePlaceholders(compose: string): string[] {
	const found = new Set<string>();
	for (const match of (compose ?? '').matchAll(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g)) {
		found.add(match[1]);
	}
	return [...found];
}

// ── RPC payload ──────────────────────────────────────────────────────────

/**
 * Convert the form's strings/booleans into the typed params map the engine
 * expects: numbers for `port`, booleans for `bool`, strings otherwise.
 *
 * An empty optional value is omitted, not sent as `""`: the engine falls back to
 * the parameter's default (or skips it) for an omitted value, while an explicit
 * empty string would be validated as a value — an empty optional `port` would be
 * refused as "not a port". A required parameter can never be submitted empty
 * (Create stays disabled), so omission only ever means "use the template's own
 * default".
 */
export function serializeTemplateParams(
	template: { params?: TemplateParam[] | null },
	values: ParamValues,
): Record<string, string | number | boolean> {
	const params: Record<string, string | number | boolean> = {};
	for (const param of template.params ?? []) {
		const value = values[param.id];
		if (param.kind === 'bool') {
			params[param.id] = value === true;
			continue;
		}
		const text = displayValue(value);
		if (!text) continue;
		if (param.kind === 'port') {
			const port = Number(text);
			params[param.id] = Number.isInteger(port) ? port : text;
		} else {
			params[param.id] = text;
		}
	}
	return params;
}

// ── Loading, including the older appliance ───────────────────────────────

/**
 * Is this rejection "the engine does not know this method" rather than a real
 * failure? JSON-RPC reserves -32601 (method not found); engines in this tree
 * also use their own wording, so the message is checked as well. Kept exported
 * because the page uses it to explain the degradation precisely.
 */
export function isMissingTemplateMethod(error: unknown): boolean {
	if (typeof error !== 'object' || error === null) return false;
	const code = (error as { code?: unknown }).code;
	if (code === -32601) return true;
	const message = (error as { message?: unknown }).message;
	if (typeof message !== 'string') return false;
	return /method (?:not found|is not implemented|does not exist)|unknown method|not implemented|unsupported method/i.test(
		message,
	);
}

/**
 * Whether a value from `apps.template.list` is an array of usable template
 * objects. The engine is trusted for the request, not for the shape: a partial
 * or malformed answer must not crash the page.
 */
function isTemplateArray(value: unknown): value is unknown[] {
	return Array.isArray(value);
}

/**
 * Load the template library without ever throwing.
 *
 * - success -> `{ state: 'ready', templates }` (possibly an empty array; the
 *   page then says the library is not installed, per the store contract),
 * - missing/unsupported method, transport error, or a non-array answer ->
 *   `{ state: 'unavailable', templates: [], reason }`.
 *
 * Rows are flattened through `normalizeTemplate`, so both the engine's nested
 * `{ template: … }` shape and the flat contract shape work. A row that cannot
 * be flattened is dropped; one with a usable id but broken metadata survives as
 * an invalid template so the gallery can show it as broken.
 *
 * The caller therefore has no error branch to get wrong: an older appliance
 * renders the same unavailable explanation on every load, with no toast.
 */
export async function loadTemplateLibrary(
	call: (method: string) => Promise<unknown>,
): Promise<TemplateLibraryResult> {
	try {
		const raw = await call('apps.template.list');
		if (!isTemplateArray(raw)) {
			return { state: 'unavailable', templates: [], reason: 'malformed' };
		}
		const templates: AppTemplate[] = [];
		for (const row of raw) {
			const template = normalizeTemplate(row);
			if (template) templates.push(template);
		}
		return { state: 'ready', templates };
	} catch (error) {
		return {
			state: 'unavailable',
			templates: [],
			reason: isMissingTemplateMethod(error) ? 'missing_method' : 'error',
		};
	}
}
