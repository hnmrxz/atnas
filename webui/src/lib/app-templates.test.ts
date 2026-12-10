import { describe, expect, it } from 'vitest';
import {
	PARAM_ERROR_KEYS,
	categoriesOf,
	coerceParamValue,
	filterTemplatesByCategory,
	groupTemplatesByCategory,
	hardwareAccelKey,
	humanizeCategory,
	isMissingTemplateMethod,
	knownCategoryKey,
	loadTemplateLibrary,
	localized,
	normalizeTemplate,
	normalizeTemplateDetail,
	renderComposePreview,
	seedParamValues,
	serializeTemplateParams,
	suggestInstanceName,
	summarizeTemplatePorts,
	summarizeTemplateVolumes,
	unresolvedComposePlaceholders,
	validateParam,
	validateTemplateParams,
	type AppTemplate,
	type TemplateParam,
} from './app-templates';
import { catalogs } from './i18n/catalogs';

// The WebUI half of the app store, tested as logic: grouping/filtering, the
// seeded form, per-kind local validation, the display-only compose preview, and
// the "older appliance" degradation. Behaviour in a browser (dialog opening, a
// click actually reaching `apps.template.install`, the PathPicker overlay) is
// NOT proven here — see app-templates.page.test.ts for what SSR can prove and
// what still needs a real browser plus an engine with the template library.

function text(en: string, zh: string) {
	return { en, zh };
}

function param(overrides: Partial<TemplateParam> & Pick<TemplateParam, 'id' | 'kind'>): TemplateParam {
	return {
		required: false,
		label: text(overrides.id, overrides.id),
		hint: text('', ''),
		...overrides,
	};
}

function template(overrides: Partial<AppTemplate> & Pick<AppTemplate, 'id'>): AppTemplate {
	return {
		version: '1.0.0',
		name: text(overrides.id, overrides.id),
		description: text('', ''),
		category: 'media',
		icon: '',
		upstream: 'https://example.invalid/app',
		hardware_accel: [],
		params: [],
		ports: [],
		volumes: [],
		notes: text('', ''),
		valid: true,
		problems: [],
		...overrides,
	};
}

describe('localization of engine text', () => {
	it('returns the requested locale', () => {
		const value = text('Media server', '媒体服务器');
		expect(localized(value, 'en')).toBe('Media server');
		expect(localized(value, 'zh-CN')).toBe('媒体服务器');
	});

	it('falls back to English when the requested translation is empty', () => {
		expect(localized(text('Only English', ''), 'zh-CN')).toBe('Only English');
		expect(localized(text('', '只有中文'), 'en')).toBe('只有中文');
	});

	it('returns an empty string rather than "undefined" for missing text', () => {
		expect(localized(null, 'en')).toBe('');
		expect(localized(undefined, 'zh-CN')).toBe('');
		expect(localized({}, 'en')).toBe('');
	});

	it('selects Chinese for any zh-* locale tag', () => {
		expect(localized(text('a', 'b'), 'zh-TW')).toBe('b');
	});
});

describe('category grouping and filtering', () => {
	const templates = [
		template({ id: 'jellyfin', category: 'media', name: text('Jellyfin', 'Jellyfin') }),
		template({ id: 'nextcloud', category: 'productivity', name: text('Nextcloud', 'Nextcloud') }),
		template({ id: 'plex', category: 'media', name: text('Plex', 'Plex') }),
		template({ id: 'uncategorized', category: '' }),
	];

	it('lists distinct non-empty categories, sorted', () => {
		expect(categoriesOf(templates)).toEqual(['media', 'productivity']);
	});

	it('filters to one category and keeps every template in it', () => {
		expect(filterTemplatesByCategory(templates, 'media').map((t) => t.id)).toEqual([
			'jellyfin',
			'plex',
		]);
	});

	it("'all' and '' mean no filter", () => {
		expect(filterTemplatesByCategory(templates, 'all')).toHaveLength(4);
		expect(filterTemplatesByCategory(templates, '')).toHaveLength(4);
	});

	it('groups by category and keeps the uncategorized template reachable', () => {
		const groups = groupTemplatesByCategory(templates, 'en');
		expect(groups.map((g) => g.category)).toEqual(['', 'media', 'productivity']);
		expect(groups.find((g) => g.category === 'media')?.templates.map((t) => t.id)).toEqual([
			'jellyfin',
			'plex',
		]);
	});

	it('sorts templates inside a group by the localized name', () => {
		const localizedNames = [
			template({ id: 'b', category: 'media', name: text('Zulu', 'Beta') }),
			template({ id: 'a', category: 'media', name: text('Alpha', 'Beta') }),
		];
		expect(groupTemplatesByCategory(localizedNames, 'en')[0].templates.map((t) => t.id)).toEqual(['a', 'b']);
		// Same two templates, with the two locales disagreeing: the sort must read
		// the zh field, not always the English one.
		const split = [
			template({ id: 'x', category: 'media', name: text('Alpha', 'Zulu') }),
			template({ id: 'y', category: 'media', name: text('Zulu', 'Alpha') }),
		];
		expect(groupTemplatesByCategory(split, 'en')[0].templates.map((t) => t.id)).toEqual(['x', 'y']);
		expect(groupTemplatesByCategory(split, 'zh-CN')[0].templates.map((t) => t.id)).toEqual(['y', 'x']);
	});

	it('maps known categories to catalog keys and humanizes unknown ids', () => {
		expect(knownCategoryKey('media')).toBe('apps.templates.categoryMedia');
		expect(knownCategoryKey('invented-by-a-new-engine')).toBeNull();
		expect(humanizeCategory('home_automation')).toBe('Home automation');
		expect(humanizeCategory('')).toBe('');
	});

	it('maps hardware acceleration tokens to catalog keys', () => {
		expect(hardwareAccelKey('intel')).toBe('apps.templates.accelIntel');
		expect(hardwareAccelKey('nvidia')).toBe('apps.templates.accelNvidia');
		expect(hardwareAccelKey('amd')).toBeNull();
	});
});

describe('defaults seeded from the template', () => {
	const params = [
		param({ id: 'data_dir', kind: 'filesystem_path', required: true, default: '/fs/tank/appdata' }),
		param({ id: 'http_port', kind: 'port', required: true, default: 8096 }),
		param({ id: 'gpu', kind: 'bool', required: false, default: 'true' }),
		param({ id: 'quality', kind: 'enum', required: false, values: ['high', 'low'] }),
	];

	it('seeds string form values from per-param defaults', () => {
		expect(seedParamValues({ params })).toEqual({
			data_dir: '/fs/tank/appdata',
			http_port: '8096',
			gpu: true,
			quality: 'high',
		});
	});

	it("lets the detail's defaults map win over the list's per-param default", () => {
		expect(
			seedParamValues({ params, defaults: { http_port: 9090, data_dir: '/fs/vault/appdata' } }),
		).toMatchObject({ http_port: '9090', data_dir: '/fs/vault/appdata' });
	});

	it('coerces the boolean spellings a JSON library may produce', () => {
		const bool = param({ id: 'on', kind: 'bool' });
		for (const raw of [true, 1, '1', 'true', 'yes']) {
			expect(coerceParamValue(bool, raw), String(raw)).toBe(true);
		}
		for (const raw of [false, 0, '0', 'false', 'no', '', null, undefined]) {
			expect(coerceParamValue(bool, raw), String(raw)).toBe(false);
		}
	});

	it('expands the engine {{appdata}} builtin in a raw list default', () => {
		const path = param({ id: 'data', kind: 'filesystem_path', required: true });
		expect(coerceParamValue(path, '{{appdata}}/jellyfin')).toBe('/appdata/jellyfin');
		expect(
			seedParamValues({
				params: [param({ id: 'd', kind: 'filesystem_path', default: '{{appdata}}/x' })],
			}),
		).toEqual({ d: '/appdata/x' });
	});

	it('is empty-safe when a template declares no params', () => {
		expect(seedParamValues({ params: [] })).toEqual({});
		expect(seedParamValues({})).toEqual({});
	});
});

describe('suggested instance name', () => {
	it('lowercases and sanitizes a template id', () => {
		expect(suggestInstanceName('Jellyfin')).toBe('jellyfin');
		expect(suggestInstanceName('immich_ml')).toBe('immich_ml');
		expect(suggestInstanceName('home assistant')).toBe('home-assistant');
	});
	it('never starts with a separator and never returns an empty name', () => {
		expect(suggestInstanceName('---weird')).toBe('weird');
		expect(suggestInstanceName('???')).toBe('app');
	});
	it('truncates to the engine app-name limit', () => {
		expect(suggestInstanceName('a'.repeat(100))).toHaveLength(63);
	});
});

describe('local validation per parameter kind', () => {
	it('requires a value when the template says required', () => {
		const p = param({ id: 'url', kind: 'text', required: true });
		expect(validateParam(p, '')).toEqual({ paramId: 'url', code: 'required' });
		expect(validateParam(p, '   ')).toEqual({ paramId: 'url', code: 'required' });
		expect(validateParam(p, undefined)).toEqual({ paramId: 'url', code: 'required' });
		expect(validateParam(p, 'https://example.test')).toBeNull();
	});

	it('allows an optional parameter to stay empty', () => {
		expect(validateParam(param({ id: 'opt', kind: 'text' }), '')).toBeNull();
		expect(validateParam(param({ id: 'opt', kind: 'port' }), '')).toBeNull();
		expect(validateParam(param({ id: 'opt', kind: 'enum', values: ['a'] }), '')).toBeNull();
	});

	it('treats a required boolean as a required opt-in', () => {
		const p = param({ id: 'accept', kind: 'bool', required: true });
		expect(validateParam(p, false)).toEqual({ paramId: 'accept', code: 'required' });
		expect(validateParam(p, true)).toBeNull();
		expect(validateParam(param({ id: 'opt', kind: 'bool' }), false)).toBeNull();
	});

	it('rejects ports outside 1..65535 and non-integers', () => {
		const p = param({ id: 'port', kind: 'port', required: true });
		for (const bad of ['0', '65536', '99999', 'abc', '80.5', '-1', '8o80']) {
			expect(validateParam(p, bad), bad).toEqual({ paramId: 'port', code: 'port_range' });
		}
		for (const good of ['1', '80', '65535', ' 8080 ']) {
			expect(validateParam(p, good), good).toBeNull();
		}
	});

	it('rejects an enum value outside the offered values', () => {
		const p = param({ id: 'quality', kind: 'enum', values: ['high', 'low'] });
		expect(validateParam(p, 'high')).toBeNull();
		expect(validateParam(p, 'ultra')).toEqual({ paramId: 'quality', code: 'enum' });
		// An engine bug that ships an enum with no values must not lock the form.
		expect(validateParam(param({ id: 'e', kind: 'enum', values: [] }), 'anything')).toBeNull();
	});

	it('rejects a filesystem path that is not absolute', () => {
		const p = param({ id: 'data', kind: 'filesystem_path', required: true });
		expect(validateParam(p, 'data/media')).toEqual({ paramId: 'data', code: 'absolute_path' });
		expect(validateParam(p, './media')).toEqual({ paramId: 'data', code: 'absolute_path' });
		expect(validateParam(p, '/fs/tank/media')).toBeNull();
		expect(validateParam(p, '/appdata/jellyfin')).toBeNull();
	});

	it('rejects a path outside the engine boundary, matching the engine rules', () => {
		// The engine only lets an app bind under /fs or /appdata; a locally
		// "valid" absolute path it will refuse is a wasted submit.
		const p = param({ id: 'data', kind: 'filesystem_path', required: true });
		for (const bad of [
			'/mnt/media',
			'/',
			'/fs',
			'/fs/',
			'/appdata',
			'/fs/tank/../etc',
			'/fs/tank\\media',
			'/var/lib/nasty/apps/appdata',
		]) {
			expect(validateParam(p, bad), bad).toEqual({ paramId: 'data', code: 'path_outside' });
		}
		expect(validateParam(p, '/fs/tank/media/')).toBeNull();
	});

	it('applies the template pattern to textual values', () => {
		const p = param({ id: 'token', kind: 'text', required: true, pattern: '^[a-z]{4}$' });
		expect(validateParam(p, 'abcd')).toBeNull();
		expect(validateParam(p, 'ABCDE')).toEqual({ paramId: 'token', code: 'pattern', pattern: '^[a-z]{4}$' });
	});

	it('applies the pattern to a filesystem path after the boundary check', () => {
		const p = param({ id: 'data', kind: 'filesystem_path', pattern: '^/fs/tank/' });
		expect(validateParam(p, 'relative')).toEqual({ paramId: 'data', code: 'absolute_path' });
		expect(validateParam(p, '/mnt/x')).toEqual({ paramId: 'data', code: 'path_outside' });
		expect(validateParam(p, '/fs/other/x')).toEqual({ paramId: 'data', code: 'pattern', pattern: '^/fs/tank/' });
		expect(validateParam(p, '/fs/tank/x')).toBeNull();
	});

	it('does not lock the form when the template ships an uncompilable pattern', () => {
		// The template's own `valid`/`problems` is what exposes that bug; local
		// validation must not turn it into an unfillable field.
		const p = param({ id: 'x', kind: 'text', required: true, pattern: '([' });
		expect(validateParam(p, 'anything')).toBeNull();
	});

	it('reports every invalid parameter keyed by id', () => {
		const t = {
			params: [
				param({ id: 'data', kind: 'filesystem_path', required: true }),
				param({ id: 'port', kind: 'port', required: true }),
				param({ id: 'name', kind: 'text', required: true }),
			],
		};
		const errors = validateTemplateParams(t, { data: 'relative', port: '70000' });
		expect(Object.keys(errors).sort()).toEqual(['data', 'name', 'port']);
		expect(errors.name.code).toBe('required');
		expect(validateTemplateParams(t, { data: '/fs/a', port: '8080', name: 'ok' })).toEqual({});
	});

	it('every validation code has a message key present in both locales', () => {
		for (const [code, key] of Object.entries(PARAM_ERROR_KEYS)) {
			expect(catalogs.en[key], `${code}/en`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `${code}/zh`).toBeTruthy();
		}
	});
});

describe('the pre-create summary', () => {
	const ports = [
		{ param: 'http_port', container: 8096, protocol: 'TCP', label: text('Web UI', '网页界面') },
		{ param: 'discovery_port', container: 7359, protocol: 'UDP', label: text('Discovery', '发现') },
	];
	const volumes = [
		{ param: 'config_dir', container: '/config' },
		{ param: 'media_dir', container: '/media' },
	];

	it('resolves host ports from the current parameters', () => {
		const summary = summarizeTemplatePorts({ ports }, { http_port: '8097' });
		expect(summary).toEqual([
			{ host: '8097', container: 8096, protocol: 'TCP', label: text('Web UI', '网页界面') },
			{ host: '', container: 7359, protocol: 'UDP', label: text('Discovery', '发现') },
		]);
	});

	it('resolves host paths from the current parameters', () => {
		expect(
			summarizeTemplateVolumes({ volumes }, { config_dir: '/fs/tank/appdata/jellyfin' }),
		).toEqual([
			{ host: '/fs/tank/appdata/jellyfin', container: '/config' },
			{ host: '', container: '/media' },
		]);
	});

	it('is empty when the template publishes nothing', () => {
		expect(summarizeTemplatePorts({}, {})).toEqual([]);
		expect(summarizeTemplateVolumes({}, {})).toEqual([]);
	});
});

describe('compose preview substitution (display only)', () => {
	const params = [
		param({ id: 'http_port', kind: 'port' }),
		param({ id: 'data_dir', kind: 'filesystem_path' }),
		param({ id: 'gpu', kind: 'bool' }),
	];
	const compose = [
		'services:',
		'  app:',
		'    ports:',
		'      - "{{http_port}}:8096"',
		'    volumes:',
		'      - "{{data_dir}}/config:/config"',
		'    environment:',
		'      ENABLE_GPU: "{{gpu}}"',
		'      HOME: "${HOME}"',
		'      REPEATED: "{{http_port}}"',
	].join('\n');

	it('replaces `{{paramId}}` everywhere it appears', () => {
		const rendered = renderComposePreview(compose, { params }, {
			http_port: '8097',
			data_dir: '/fs/tank/appdata',
			gpu: true,
		});
		expect(rendered).toContain('"8097:8096"');
		expect(rendered).toContain('"/fs/tank/appdata/config:/config"');
		expect(rendered).toContain('ENABLE_GPU: "true"');
		expect(rendered).toContain('REPEATED: "8097"');
		expect(rendered).not.toContain('{{http_port}}');
	});

	it("leaves compose's own `${VAR}` interpolation untouched", () => {
		const rendered = renderComposePreview(compose, { params }, { http_port: '9000' });
		expect(rendered).toContain('HOME: "${HOME}"');
	});

	it('does not treat a `$` in an operator value as replacement syntax', () => {
		// `String.replace` with a string replacement would expand `$&`; a path a
		// user can type must survive byte for byte.
		const rendered = renderComposePreview('x={{data_dir}}', { params }, { data_dir: '/fs/A$&B$1' });
		expect(rendered).toBe('x=/fs/A$&B$1');
	});

	it('leaves the token in place for an unfilled parameter and names it', () => {
		const rendered = renderComposePreview('x={{data_dir}}', { params }, {});
		expect(rendered).toBe('x={{data_dir}}');
		expect(unresolvedComposePlaceholders(rendered)).toEqual(['data_dir']);
	});

	it('reports placeholder tokens the template itself got wrong', () => {
		const rendered = renderComposePreview('a={{http_port}} b={{not_a_param}}', { params }, {
			http_port: '8080',
		});
		expect(rendered).toBe('a=8080 b={{not_a_param}}');
		expect(unresolvedComposePlaceholders(rendered)).toEqual(['not_a_param']);
	});

	it('de-duplicates repeated unresolved placeholders', () => {
		expect(unresolvedComposePlaceholders('{{a}} {{a}} {{b}}')).toEqual(['a', 'b']);
	});

	it('renders a boolean false as "false", not as an empty string', () => {
		expect(renderComposePreview('g={{gpu}}', { params }, { gpu: false })).toBe('g=false');
	});

	it('includes a `{{#if}}` block only when the bool parameter is true', () => {
		const conditional = [
			'services:',
			'  app:',
			'    image: example',
			'{{#if gpu}}',
			'    devices:',
			'      - /dev/dri:/dev/dri',
			'{{/if}}',
			'    restart: unless-stopped',
		].join('\n');
		const enabled = renderComposePreview(conditional, { params }, { gpu: true });
		expect(enabled).toContain('devices:');
		expect(enabled).toContain('/dev/dri:/dev/dri');
		expect(enabled).not.toContain('{{#if');
		const disabled = renderComposePreview(conditional, { params }, { gpu: false });
		expect(disabled).not.toContain('devices:');
		expect(disabled).not.toContain('/dev/dri');
		expect(disabled).not.toContain('{{/if}}');
		// Unrelated lines survive either way.
		expect(disabled).toContain('restart: unless-stopped');
	});

	it('AND-s nested `{{#if}}` blocks like the engine does', () => {
		const nested = [
			'{{#if gpu}}',
			'outer',
			'{{#if plain}}',
			'inner',
			'{{/if}}',
			'{{/if}}',
		].join('\n');
		expect(renderComposePreview(nested, { params }, { gpu: true, plain: false })).not.toContain('inner');
		expect(renderComposePreview(nested, { params }, { gpu: true, plain: false })).toContain('outer');
		expect(renderComposePreview(nested, { params }, { gpu: false, plain: true })).not.toContain('outer');
	});

	it("expands the engine's builtin {{appdata}} placeholder", () => {
		const rendered = renderComposePreview('volumes:\n  - "{{appdata}}/jellyfin:/config"', { params }, {});
		expect(rendered).toContain('/appdata/jellyfin:/config');
		expect(unresolvedComposePlaceholders(rendered)).toEqual([]);
	});

	it('never re-scans a substituted value', () => {
		// The engine inserts values verbatim and does not expand placeholders that
		// appear inside an operator's value; neither does the preview.
		const rendered = renderComposePreview('a={{data_dir}} b={{http_port}}', { params }, {
			data_dir: '/fs/{{http_port}}',
			http_port: '8096',
		});
		expect(rendered).toBe('a=/fs/{{http_port}} b=8096');
	});

	it('is a no-op for templates without params', () => {
		expect(renderComposePreview('a: 1', {}, {})).toBe('a: 1');
		expect(renderComposePreview('', {}, {})).toBe('');
	});
});

describe('normalizing the engine wire shape', () => {
	// `apps.template.list` nests the metadata under `template`; a row whose
	// template.json failed to parse carries only the directory-derived id and its
	// problems. Both must land in the same flat shape the gallery renders.
	const engineRow = {
		id: 'jellyfin',
		slug: 'jellyfin',
		valid: true,
		problems: [],
		template: {
			id: 'jellyfin',
			version: 3,
			name: { en: 'Jellyfin', zh: 'Jellyfin 媒体服务器' },
			description: { en: 'Media server', zh: '媒体服务器' },
			category: 'media',
			icon: 'jellyfin',
			upstream: 'https://jellyfin.org',
			hardware_accel: ['intel'],
			params: [
				{
					id: 'http_port',
					kind: 'port',
					required: true,
					label: { en: 'HTTP port', zh: 'HTTP 端口' },
					hint: { en: 'Web UI', zh: '网页界面' },
					default: 8096,
				},
			],
			ports: [{ param: 'http_port', container: 8096, protocol: 'tcp', label: { en: 'Web', zh: '网页' } }],
			volumes: [{ param: 'config_dir', container: '/config' }],
			notes: { en: 'Needs a media folder', zh: '需要一个媒体目录' },
		},
	};

	it('flattens a nested engine listing', () => {
		const flat = normalizeTemplate(engineRow);
		expect(flat).toMatchObject({
			id: 'jellyfin',
			version: '3',
			category: 'media',
			hardware_accel: ['intel'],
			valid: true,
			problems: [],
		});
		expect(flat?.name).toEqual({ en: 'Jellyfin', zh: 'Jellyfin 媒体服务器' });
		expect(flat?.params[0]).toMatchObject({ id: 'http_port', kind: 'port', required: true, default: 8096 });
		expect(flat?.volumes).toEqual([{ param: 'config_dir', container: '/config' }]);
		// Missing hint is normalized to an empty pair, never undefined text.
		expect(flat?.notes).toEqual({ en: 'Needs a media folder', zh: '需要一个媒体目录' });
	});

	it('accepts the flat contract shape too', () => {
		const flat = normalizeTemplate({
			id: 'flat',
			version: '1.0.0',
			name: { en: 'Flat', zh: '扁平' },
			description: { en: '', zh: '' },
			category: 'utilities',
			icon: '',
			upstream: '',
			hardware_accel: [],
			params: [],
			ports: [],
			volumes: [],
			notes: { en: '', zh: '' },
			valid: false,
			problems: ['compose.yaml is missing'],
		});
		expect(flat).toMatchObject({ id: 'flat', version: '1.0.0', valid: false });
		expect(flat?.problems).toEqual(['compose.yaml is missing']);
	});

	it('keeps a row whose metadata failed to parse as a broken template', () => {
		const broken = normalizeTemplate({
			id: 'half-broken',
			slug: 'half-broken',
			valid: false,
			problems: ['template.json: expected value at line 1'],
		});
		expect(broken).toMatchObject({ id: 'half-broken', valid: false });
		expect(broken?.name).toEqual({ en: '', zh: '' });
		expect(broken?.params).toEqual([]);
		expect(broken?.problems).toEqual(['template.json: expected value at line 1']);
	});

	it('drops rows with no usable id and malformed params', () => {
		expect(normalizeTemplate({ slug: 'no-id' })).toBeNull();
		expect(normalizeTemplate(null)).toBeNull();
		const partial = normalizeTemplate({
			id: 'x',
			valid: true,
			template: {
				name: 'not-an-object',
				params: [{ id: 'ok', kind: 'text' }, { kind: 'text' }, 'junk'],
				ports: [{ param: 'ok', container: '80' }],
			},
		});
		expect(partial?.name).toEqual({ en: '', zh: '' });
		expect(partial?.params.map((p) => p.id)).toEqual(['ok']);
		expect(partial?.ports[0]).toMatchObject({ param: 'ok', container: 80, protocol: 'tcp' });
	});

	it('keeps the compose body and the resolved defaults from `get`', () => {
		const detail = normalizeTemplateDetail({
			...engineRow,
			compose: 'services:\n  app:\n    image: jellyfin:{{version}}',
			defaults: { http_port: 8096, config_dir: '/appdata/jellyfin' },
		});
		expect(detail?.compose).toContain('image: jellyfin:');
		expect(detail?.defaults).toEqual({ http_port: 8096, config_dir: '/appdata/jellyfin' });
	});

	it('gives a flat detail without compose text an empty string, never undefined', () => {
		const detail = normalizeTemplateDetail({ id: 'x', valid: true });
		expect(detail?.compose).toBe('');
		expect(detail?.defaults).toEqual({});
	});
});

describe('RPC params payload', () => {
	it('sends numbers for ports, booleans for bools and strings otherwise', () => {
		const params = [
			param({ id: 'http_port', kind: 'port' }),
			param({ id: 'gpu', kind: 'bool' }),
			param({ id: 'data_dir', kind: 'filesystem_path' }),
			param({ id: 'quality', kind: 'enum', values: ['high'] }),
		];
		expect(
			serializeTemplateParams({ params }, {
				http_port: '8096',
				gpu: true,
				data_dir: '/fs/a',
				quality: 'high',
			}),
		).toEqual({ http_port: 8096, gpu: true, data_dir: '/fs/a', quality: 'high' });
	});

	it('omits an empty optional value so the engine applies its own default', () => {
		// Sending "" would be validated as a value (an empty optional port would
		// be refused), while omission means "fall back to the template default".
		const params = [
			param({ id: 'a', kind: 'text' }),
			param({ id: 'b', kind: 'bool' }),
			param({ id: 'p', kind: 'port' }),
		];
		expect(serializeTemplateParams({ params }, { a: '', p: '  ' })).toEqual({ b: false });
	});

	it('passes a malformed port through as text rather than NaN', () => {
		expect(serializeTemplateParams({ params: [param({ id: 'p', kind: 'port' })] }, { p: 'oops' })).toEqual({
			p: 'oops',
		});
	});
});

describe('loading the library without an error branch', () => {
	it('returns the templates when the engine answers an array', async () => {
		const result = await loadTemplateLibrary(async () => [template({ id: 'a' }), template({ id: 'b' })]);
		expect(result.state).toBe('ready');
		expect(result.templates.map((t) => t.id)).toEqual(['a', 'b']);
	});

	it('is `ready` with an empty list when the engine has no templates', async () => {
		expect(await loadTemplateLibrary(async () => [])).toEqual({ state: 'ready', templates: [] });
	});

	it('degrades a missing method (-32601) to unavailable instead of throwing', async () => {
		const result = await loadTemplateLibrary(async () => {
			throw { code: -32601, message: 'Method not found' };
		});
		expect(result).toEqual({ state: 'unavailable', templates: [], reason: 'missing_method' });
	});

	it('degrades an "unsupported" wording to missing_method too', () => {
		expect(isMissingTemplateMethod({ code: -32000, message: 'unsupported method: apps.template.list' })).toBe(true);
		expect(isMissingTemplateMethod({ code: -32000, message: 'not implemented' })).toBe(true);
		// The client's translation layer can hand back an Error; the wording is
		// still the engine's "method missing" evidence.
		expect(isMissingTemplateMethod(new Error('Method not found'))).toBe(true);
		expect(isMissingTemplateMethod(new Error('WebSocket disconnected'))).toBe(false);
		expect(isMissingTemplateMethod(undefined)).toBe(false);
	});

	it('degrades every other failure to unavailable, with no rejection', async () => {
		const result = await loadTemplateLibrary(async () => {
			throw new Error('WebSocket disconnected');
		});
		expect(result).toEqual({ state: 'unavailable', templates: [], reason: 'error' });
	});

	it('treats a non-array answer as malformed rather than crashing the gallery', async () => {
		const result = await loadTemplateLibrary(async () => ({ templates: [] }));
		expect(result).toEqual({ state: 'unavailable', templates: [], reason: 'malformed' });
	});

	it('drops entries that are not template objects', async () => {
		const result = await loadTemplateLibrary(async () => [template({ id: 'real' }), null, 42, { name: 'no id' }]);
		expect(result.state).toBe('ready');
		expect(result.templates.map((t) => t.id)).toEqual(['real']);
	});
});
