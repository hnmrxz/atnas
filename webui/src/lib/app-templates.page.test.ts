import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import TemplateGallery from './components/apps/TemplateGallery.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import type { AppTemplate, InstalledAppRef, TemplateInstallRecord } from './app-templates';

// Server-side rendering of the official-template gallery, in both locales.
//
// What this CAN prove: the gallery's data states (templates, empty,
// unavailable), the broken-template state, the search filter and its no-match
// state, the category counts, the installed marker, which apps are offered an
// "update from template" action (and which are only explained), the recorded
// parameters and version warning a card shows, and that every visible sentence
// resolves through the catalog.
//
// What this CANNOT prove, and a real browser plus an engine with the template
// library is still needed for: that the entry button opens the gallery, that
// picking a card calls `apps.template.get`, that the generated form's controls
// accept input, the PathPicker overlay, that Create is disabled by the live
// validation, that a successful install closes the dialog and refreshes the app
// list, the toast naming the created app, that the 150 ms search debounce feels
// right, that Escape clears the field, that "Show in apps" actually scrolls the
// installed table into view, that clicking "Update from template" reaches
// `apps.template.update` and refreshes, and that the engine's refusal renders on
// the card after a real refusal. The apps page itself also cannot be imported
// here (`$app/navigation` is not aliased in vitest), so its SSR first paint is
// covered by `npm run check` and a browser session instead.
//
// The structural guards at the end are supplements, not behaviour proof: they
// pin which RPC methods and components the VIEW is wired to, that the installed
// marker is fed only by a proven install result, that the update action is
// offered only from a record that carries the install parameters, that every key
// it names exists in both catalogs, and — after the R2 split (DESKTOP.md C4) —
// that the `/apps` route adapter carries no business logic at all.
//
// R2 moved the implementation out of `src/routes/apps/+page.svelte` into
// `src/lib/components/apps/` so the SAME view can be mounted as a route and as a
// desktop window. `PAGE` therefore points at the view (where the RPC now lives)
// and `ADAPTER` pins the thin route file.

const PAGE = join(process.cwd(), 'src', 'lib', 'components', 'apps', 'AppsView.svelte');
const CATALOGUE = join(process.cwd(), 'src', 'lib', 'components', 'apps', 'AppsCataloguePanel.svelte');
const GALLERY = join(process.cwd(), 'src', 'lib', 'components', 'apps', 'TemplateGallery.svelte');
const ADAPTER = join(process.cwd(), 'src', 'routes', 'apps', '+page.svelte');

function text(en: string, zh: string) {
	return { en, zh };
}

function template(overrides: Partial<AppTemplate> & Pick<AppTemplate, 'id'>): AppTemplate {
	return {
		version: '1.2.3',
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

const VALID = [
	template({
		id: 'jellyfin',
		name: text('Jellyfin', 'Jellyfin 媒体服务器'),
		description: text('Stream your movies to every screen', '把电影串流到每一块屏幕'),
		category: 'media',
		hardware_accel: ['intel', 'nvidia'],
	}),
	template({
		id: 'nextcloud',
		name: text('Nextcloud', 'Nextcloud 私有云'),
		description: text('Files, calendar and contacts you host', '自托管的文件、日历与通讯录'),
		category: 'productivity',
	}),
];

const BROKEN = template({
	id: 'plex',
	name: text('Plex', 'Plex 媒体服务器'),
	description: text('Media server with hardware transcoding', '支持硬件转码的媒体服务器'),
	category: 'media',
	valid: false,
	problems: ['parameter "media_dir" has no default', 'port 32400 is already used by another app'],
});

function gallery(props: {
	templates: AppTemplate[];
	library: 'loading' | 'ready' | 'unavailable';
	reason?: 'missing_method' | 'error' | 'malformed';
	disabled?: boolean;
	installedApps?: InstalledAppRef[];
	installRecords?: TemplateInstallRecord[];
	initialQuery?: string;
	/** The page always passes a real handler; a no-op keeps SSR honest. */
	onRevealApp?: (name: string) => void;
	/** The page owns the update RPC; SSR only proves the wiring the card shows. */
	onUpdate?: (name: string) => void;
	updating?: string | null;
	updateErrors?: Record<string, string>;
}): string {
	return render(TemplateGallery, {
		props: {
			templates: props.templates,
			library: props.library,
			reason: props.reason,
			onPick: () => {},
			disabled: props.disabled,
			installedApps: props.installedApps,
			installRecords: props.installRecords,
			initialQuery: props.initialQuery,
			onRevealApp: props.onRevealApp ?? (() => {}),
			onUpdate: props.onUpdate,
			updating: props.updating,
			updateErrors: props.updateErrors,
		},
	}).body;
}

beforeEach(() => {
	i18n.set('en');
});

afterEach(() => {
	i18n.set('en');
});

describe('gallery with templates, both locales', () => {
	it('renders the localized gallery in English', () => {
		const body = gallery({ templates: VALID, library: 'ready' });
		expect(body).toContain('Official templates');
		expect(body).toContain('Jellyfin');
		expect(body).toContain('Stream your movies to every screen');
		expect(body).toContain('Nextcloud');
		expect(body).toContain('v1.2.3');
		// Category grouping turns the raw ids into readable headings.
		expect(body).toContain('Media');
		expect(body).toContain('Productivity');
		// Hardware-acceleration hint, per published token.
		expect(body).toContain('Intel GPU');
		expect(body).toContain('NVIDIA GPU');
		expect(body).toContain('Create');
		expect(body).not.toContain('Broken template');
	});

	it('renders the same gallery in Chinese without leaving English copy behind', () => {
		i18n.set('zh-CN');
		const body = gallery({ templates: VALID, library: 'ready' });
		expect(body).toContain('官方模板');
		expect(body).toContain('Jellyfin 媒体服务器');
		expect(body).toContain('把电影串流到每一块屏幕');
		expect(body).toContain('媒体');
		expect(body).toContain('生产力');
		expect(body).toContain('Intel 显卡加速');
		expect(body).toContain('创建');
		for (const english of [
			'Official templates',
			'Stream your movies to every screen',
			'Intel GPU',
			'Productivity',
			'>Create<',
		]) {
			expect(body, `zh-CN still renders "${english}"`).not.toContain(english);
		}
	});

	it('offers a category filter once more than one category exists', () => {
		const body = gallery({ templates: VALID, library: 'ready' });
		expect(body).toContain('Filter templates by category');
		expect(body).toContain('aria-pressed');
		// All templates are visible under the default "All" filter.
		expect(body).toContain('Jellyfin');
		expect(body).toContain('Nextcloud');
	});
});

describe('gallery empty state', () => {
	it('says the template library is not installed instead of showing an empty grid', () => {
		const body = gallery({ templates: [], library: 'ready' });
		expect(body).toContain('The template library is not installed on this system');
		expect(body).toContain('lists no official templates');
		expect(body).not.toContain('Filter templates by category');
		expect(body).not.toContain('>Create<');
	});

	it('says it in Chinese too', () => {
		i18n.set('zh-CN');
		const body = gallery({ templates: [], library: 'ready' });
		expect(body).toContain('本机未安装模板库');
		expect(body).not.toContain('not installed on this system');
	});

	it('distinguishes "not installed" from "not available on this engine"', () => {
		const body = gallery({ templates: [], library: 'unavailable', reason: 'missing_method' });
		expect(body).toContain('The template library is not available on this system');
		expect(body).toContain('does not implement app templates yet');
		expect(body).not.toContain('>Create<');
	});
});

describe('gallery with one invalid template', () => {
	it('keeps the broken template visible and names its problems', () => {
		const body = gallery({ templates: [...VALID, BROKEN], library: 'ready' });
		expect(body).toContain('Broken template');
		expect(body).toContain('parameter "media_dir" has no default');
		expect(body).toContain('port 32400 is already used by another app');
		expect(body).toContain('Plex');
		// Broken template's Create is disabled; the valid ones still work.
		expect(body).toContain('disabled');
	});

	it('renders the problem list in Chinese too (the engine text stays verbatim)', () => {
		i18n.set('zh-CN');
		const body = gallery({ templates: [BROKEN], library: 'ready' });
		expect(body).toContain('模板不可用');
		expect(body).toContain('该模板存在问题，修复前无法创建：');
		// Problems are engine data, not catalog copy: shown as-is in both locales.
		expect(body).toContain('parameter "media_dir" has no default');
	});

	it('disables Create while the Docker runtime is down but keeps the cards readable', () => {
		const body = gallery({ templates: VALID, library: 'ready', disabled: true });
		expect(body).toContain('Start the Docker runtime before creating an app.');
		expect(body).toContain('Jellyfin');
	});
});

describe('gallery while loading', () => {
	it('claims nothing before the list answers', () => {
		const body = gallery({ templates: [], library: 'loading' });
		expect(body).toContain('Loading templates');
		expect(body).toContain('aria-busy');
		expect(body).not.toContain('The template library is not installed');
	});
});

// A third template so a Chinese category label ("相册") has something to find:
// the fixture above only has media and productivity.
const SEARCHABLE = [
	...VALID,
	template({
		id: 'immich',
		name: text('Immich', 'Immich 相册'),
		description: text('Back up photos and videos', '备份照片与视频'),
		category: 'photos',
	}),
];

describe('search, rendered from the initial query (both locales)', () => {
	it('filters the cards by an English query in the English UI', () => {
		const body = gallery({ templates: SEARCHABLE, library: 'ready', initialQuery: 'jelly' });
		expect(body).toContain('Jellyfin');
		expect(body).not.toContain('Nextcloud');
		expect(body).not.toContain('Immich');
	});

	it('filters by a Chinese query while the UI is in English', () => {
		// The matcher reads both locales at once, so a Chinese word finds the
		// template even though the card renders its English name.
		const body = gallery({ templates: SEARCHABLE, library: 'ready', initialQuery: '相册' });
		expect(body).toContain('Immich');
		expect(body).not.toContain('Jellyfin');
	});

	it('filters the Chinese UI by the same Chinese query', () => {
		i18n.set('zh-CN');
		const body = gallery({ templates: SEARCHABLE, library: 'ready', initialQuery: '相册' });
		expect(body).toContain('Immich 相册');
		expect(body).not.toContain('Jellyfin 媒体服务器');
	});

	it('carries the query into the rendered input so it can be edited', () => {
		const body = gallery({ templates: SEARCHABLE, library: 'ready', initialQuery: 'jelly' });
		expect(body).toContain('value="jelly"');
		expect(body).toContain('Search name, description or category');
	});

	it('shows a no-match state that offers to clear the query', () => {
		const body = gallery({ templates: SEARCHABLE, library: 'ready', initialQuery: 'zzzzzz' });
		expect(body).toContain('No template matches');
		expect(body).toContain('zzzzzz');
		expect(body).toContain('Clear search');
		// No card survives the filter — the state replaces the grid, it does not
		// sit next to a stale list.
		expect(body).not.toContain('>Jellyfin<');
	});

	it('says it in Chinese too', () => {
		i18n.set('zh-CN');
		const body = gallery({ templates: SEARCHABLE, library: 'ready', initialQuery: 'zzzzzz' });
		expect(body).toContain('没有匹配“zzzzzz”的模板');
		expect(body).toContain('清除搜索');
		expect(body).not.toContain('No template matches');
	});

	it('renders the query and its zero-coverage counts after a category filter', () => {
		// The chip row keeps every category, so a category with no hit after
		// filtering is visible as 0 instead of vanishing.
		const body = gallery({ templates: SEARCHABLE, library: 'ready', initialQuery: 'immich' });
		expect(body).toContain('Photos 1');
		expect(body).toContain('Media 0');
		expect(body).toContain('Productivity 0');
	});
});

describe('category counts on the chips', () => {
	it('labels every chip with what is behind it, "All" first', () => {
		const body = gallery({ templates: SEARCHABLE, library: 'ready' });
		expect(body).toContain('All 3');
		expect(body).toContain('Media 1');
		expect(body).toContain('Productivity 1');
		expect(body).toContain('Photos 1');
		// "All" stays first in the chip group.
		expect(body.indexOf('All 3')).toBeLessThan(body.indexOf('Media 1'));
	});

	it('translates the counts in Chinese', () => {
		i18n.set('zh-CN');
		const body = gallery({ templates: SEARCHABLE, library: 'ready' });
		expect(body).toContain('全部 3');
		expect(body).toContain('媒体 1');
		expect(body).toContain('相册 1');
	});
});

describe('installed state on a card', () => {
	const linked = [
		{ name: 'jellyfin', template_id: 'jellyfin' },
		{ name: 'nextcloud', template_id: null },
	];
	const record: TemplateInstallRecord = { template_id: 'jellyfin', name: 'jellyfin' };

	it('marks the card whose persisted template_id matches — after a reload', () => {
		// No install record: the link comes from the app record the engine stored
		// with the compose project, which is exactly what a reload sees.
		const body = gallery({
			templates: VALID,
			library: 'ready',
			installedApps: linked,
			installRecords: [],
		});
		expect(body).toContain('Installed: 1');
		expect(body).toContain('Show in apps');
		expect(body).toContain('Apps created from this template: jellyfin');
		// The template without a matching app keeps the neutral state.
		expect(body).toContain('Link unknown');
	});

	it('says it in Chinese too', () => {
		i18n.set('zh-CN');
		const body = gallery({
			templates: VALID,
			library: 'ready',
			installedApps: linked,
		});
		expect(body).toContain('已安装：1');
		expect(body).toContain('在应用列表中显示');
		expect(body).toContain('关联未知');
		expect(body).not.toContain('Link unknown');
	});

	it('never promotes a card on a name coincidence — no proof, no count', () => {
		// An installed app literally named after the template is NOT a link: its
		// template_id is null. The card must stay neutral, and "Show in apps"
		// must not appear.
		const body = gallery({
			templates: VALID,
			library: 'ready',
			installedApps: [
				{ name: 'jellyfin', template_id: null },
				{ name: 'nextcloud', template_id: null },
			],
			installRecords: [],
		});
		expect(body).not.toContain('Installed:');
		expect(body).not.toContain('Show in apps');
		expect(body).toContain('Link unknown');
	});

	it('never claims an install when no live app carries the template id', () => {
		// The app that used to come from this template is gone from the list: the
		// in-memory record alone proves nothing now, and a template id that no
		// longer exists on any app is not installed.
		const body = gallery({
			templates: VALID,
			library: 'ready',
			installedApps: [{ name: 'immich', template_id: 'immich' }],
			installRecords: [record],
		});
		expect(body).not.toContain('Installed:');
		expect(body).toContain('Link unknown');
	});

	it('sorts the proven-installed card first inside its category', () => {
		const pair = [
			template({ id: 'aaa', name: text('Aardvark', 'Aardvark'), category: 'media' }),
			template({ id: 'zzz', name: text('Zebra', 'Zebra'), category: 'media' }),
		];
		const body = gallery({
			templates: pair,
			library: 'ready',
			installedApps: [{ name: 'zzz', template_id: 'zzz' }],
			installRecords: [],
		});
		expect(body.indexOf('Zebra')).toBeLessThan(body.indexOf('Aardvark'));
	});
});

describe('update from template on a card', () => {
	/** A template whose published revision is 2. */
	const jellyfin = template({
		id: 'jellyfin',
		name: text('Jellyfin', 'Jellyfin'),
		version: '2',
		params: [
			{
				id: 'http_port',
				kind: 'port',
				required: false,
				label: text('Web UI port', '网页端口'),
				hint: text('', ''),
				default: 8096,
			},
			{
				id: 'data_dir',
				kind: 'filesystem_path',
				required: false,
				label: text('Data folder', '数据目录'),
				hint: text('', ''),
			},
		],
	});

	it('offers the action only for an app whose install recorded its parameters', () => {
		const body = gallery({
			templates: [jellyfin],
			library: 'ready',
			installedApps: [
				{
					name: 'jellyfin',
					template_id: 'jellyfin',
					template_version: 1,
					template_params: { http_port: 18096, data_dir: '/fs/tank/jellyfin' },
				},
			],
			onUpdate: () => {},
		});
		expect(body).toContain('Update from template');
		// The card shows the RECORDED parameters, not the template defaults.
		expect(body).toContain('Parameters recorded at install');
		expect(body).toContain('18096');
		expect(body).toContain('/fs/tank/jellyfin');
		expect(body).toContain('Web UI port');
		// Version 2 now, version 1 recorded: warned, not hidden.
		expect(body).toContain('The template is now v2; this app was installed from v1');
	});

	it('does not offer the action — and explains why — when only the id was recorded', () => {
		// The previous build's record: linked (the card still says installed) but
		// no parameters. Re-rendering it would reset ports and paths, so there is
		// no button and the card says what to do instead.
		const body = gallery({
			templates: [jellyfin],
			library: 'ready',
			installedApps: [{ name: 'jellyfin', template_id: 'jellyfin' }],
			onUpdate: () => {},
		});
		expect(body).toContain('Installed: 1');
		expect(body).not.toContain('Update from template');
		expect(body).toContain('Installed before its parameters were recorded');
	});

	it('shows the stored map even when a parameter is gone from the template', () => {
		// The row is flagged, because dropping it would hide the exact reason the
		// engine refuses; the refusal itself is shown verbatim when it happens.
		const body = gallery({
			templates: [jellyfin],
			library: 'ready',
			installedApps: [
				{
					name: 'jellyfin',
					template_id: 'jellyfin',
					template_version: 2,
					template_params: { http_port: 18096, old_knob: 'legacy' },
				},
			],
			onUpdate: () => {},
		});
		expect(body).toContain('old_knob');
		expect(body).toContain('no longer in the template');
		// Same version on both sides: no version warning.
		expect(body).not.toContain('was installed from v');
	});

	it('renders the engine’s refusal message on the card', () => {
		const body = gallery({
			templates: [jellyfin],
			library: 'ready',
			installedApps: [
				{
					name: 'jellyfin',
					template_id: 'jellyfin',
					template_version: 2,
					template_params: { http_port: 18096 },
				},
			],
			onUpdate: () => {},
			updateErrors: {
				jellyfin:
					"stored parameter 'old_knob' no longer exists in template 'jellyfin'; refusing to drop it silently",
			},
		});
		expect(body).toContain('Update refused:');
		expect(body).toContain('old_knob');
		expect(body).toContain('no longer exists');
	});

	it('says it in Chinese too', () => {
		i18n.set('zh-CN');
		const body = gallery({
			templates: [jellyfin],
			library: 'ready',
			installedApps: [
				{
					name: 'jellyfin',
					template_id: 'jellyfin',
					template_version: 1,
					template_params: { http_port: 18096 },
				},
			],
			onUpdate: () => {},
		});
		expect(body).toContain('从模板更新');
		expect(body).toContain('安装时记录的参数');
		expect(body).toContain('模板已是 v2');
		expect(body).not.toContain('Update from template');
	});
});

describe('search over a library that is not there', () => {
	it('shows the unavailable explanation, not a filter over nothing', () => {
		const body = gallery({
			templates: [],
			library: 'unavailable',
			reason: 'missing_method',
			initialQuery: 'jelly',
		});
		expect(body).toContain('The template library is not available on this system');
		expect(body).not.toContain('Search name, description or category');
		expect(body).not.toContain('<input');
	});

	it('shows the "not installed" explanation on an engine with no templates', () => {
		const body = gallery({ templates: [], library: 'ready', initialQuery: 'jelly' });
		expect(body).toContain('The template library is not installed on this system');
		expect(body).not.toContain('Search name, description or category');
	});
});

// ── Structural guards (supplements, not behaviour proof) ─────────────────
//
// These pin the wiring that SSR cannot execute: which RPC methods the page
// calls, that the degradation goes through the pure loader rather than a toast,
// and that every catalog key the page/gallery names exists in both locales.
describe('apps page: template wiring (structural guard, not behaviour proof)', () => {
	const page = readFileSync(PAGE, 'utf8');
	const gallerySource = readFileSync(GALLERY, 'utf8');
	// v3.4 (R167): the App Center toolbar (Install App + Catalogue/Runtime switch +
	// catalogue search) lives in its own presentational component, mounted by the page.
	const toolbarSource = readFileSync(
		join(process.cwd(), 'src', 'lib', 'components', 'apps', 'AppsCatalogToolbar.svelte'),
		'utf8',
	);

	it('calls exactly the template methods in the contract', () => {
		// `list` lives in the pure loader (that is where the never-throwing
		// degradation is implemented); the page calls `get`, `install` and the
		// `update` that re-renders the stored install parameters, and flattens
		// `get` through the same normalizer the loader uses for the list.
		const loader = readFileSync(join(process.cwd(), 'src', 'lib', 'app-templates.ts'), 'utf8');
		expect(loader).toContain("call('apps.template.list')");
		for (const method of [
			'apps.template.get',
			'apps.template.install',
			'apps.template.update',
		]) {
			expect(page, method).toContain(`'${method}'`);
		}
		expect(page).toContain('normalizeTemplateDetail(');
	});

	it('loads the library through the never-throwing loader, not through withToast', () => {
		expect(page).toContain('loadTemplateLibrary');
		// The exact call shape: the loader owns the catch, so an older engine
		// cannot produce an error toast on every gallery open.
		expect(page).toContain('loadTemplateLibrary((method) => client.call(method))');
	});

	it('renders the gallery as the catalogue, with Install as the only entry point', () => {
		// R2: the catalogue is no longer behind a toggle. The app centre OPENS on
		// the gallery (installed apps pinned above it), and installing is the
		// toolbar's single action, which opens the wizard.
		expect(page).toContain('<TemplateGallery');
		expect(toolbarSource).toContain("i18n.t('apps.installApp')");
		expect(page).toContain('<AppsCatalogToolbar');
		expect(page).toContain('oninstall={() => openInstallWizard()}');
		expect(page).toContain('openInstallWizard');
		// The gallery is rendered before the wizard's configure step in the file,
		// i.e. the view leads with what can be installed, not with a form.
		expect(page.indexOf('<TemplateGallery')).toBeLessThan(
			page.indexOf("wizard.step === 'configure'"),
		);
	});

	it('generates a control per parameter kind, reusing the design-system primitives', () => {
		for (const marker of [
			"param.kind === 'filesystem_path'",
			"param.kind === 'port'",
			"param.kind === 'bool'",
			"param.kind === 'enum'",
		]) {
			expect(page, marker).toContain(marker);
		}
		expect(page).toContain('<PathPicker');
		expect(page).toContain('templatePickerParam');
		expect(page).toContain('role="switch"');
	});

	it('shows the ports/volumes summary and the compose disclosure before Create', () => {
		expect(page).toContain('summarizeTemplatePorts');
		expect(page).toContain('summarizeTemplateVolumes');
		expect(page).toContain("i18n.t('apps.templates.summaryTitle')");
		expect(page).toContain('renderComposePreview');
		expect(page).toContain("i18n.t('apps.templates.previewNote')");
		// The disclosure is a preview and says so, in the required wording.
		expect(catalogs.en['apps.templates.previewNote']).toContain('Preview only');
	});

	it('refreshes the app list and names the created app in a toast', () => {
		expect(page).toContain('apps.template.install');
		expect(page).toContain("i18n.t('apps.templates.toastInstalled'");
		expect(page).toContain('await refresh();');
	});

	it('does not add a native control in the gallery', () => {
		// Supplement only: the design-system ratchet is the real gate. The page
		// already contains native controls from the existing installer; the new
		// template dialog uses Button/Input/Badge/Card/PathPicker only.
		for (const native of ['<button', '<select', '<table', '<input']) {
			expect(gallerySource, native).not.toContain(native);
		}
	});

	it('every apps.templates key the page or gallery names exists in both locales', () => {
		const named = new Set<string>();
		for (const source of [page, gallerySource]) {
			for (const match of source.matchAll(/'(apps\.templates\.[A-Za-z0-9.]+)'/g)) {
				named.add(match[1]);
			}
		}
		expect(named.size).toBeGreaterThan(30);
		for (const key of named) {
			expect(catalogs.en[key], `missing English ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `missing Chinese ${key}`).toBeTruthy();
		}
	});

	it('keeps every category and validation key reachable through the pure module', () => {
		// `PARAM_ERROR_KEYS` and `knownCategoryKey` hold keys the templates name at
		// runtime, so the page-level grep above cannot see them.
		expect(catalogs.en['apps.templates.errRequired']).toBeTruthy();
		expect(catalogs['zh-CN']['apps.templates.errRequired']).toBeTruthy();
		for (const key of [
			'apps.templates.categoryMedia',
			'apps.templates.categoryProductivity',
			'apps.templates.categoryNetworking',
			'apps.templates.categoryStorage',
			'apps.templates.categoryMonitoring',
			'apps.templates.categorySecurity',
			'apps.templates.categoryDevelopment',
			'apps.templates.categoryUtilities',
			'apps.templates.categoryAi',
			'apps.templates.categoryGaming',
			'apps.templates.categoryBackup',
			'apps.templates.categoryHome',
			'apps.templates.categoryPhotos',
			'apps.templates.categoryDownloads',
		]) {
			expect(catalogs.en[key], key).toBeTruthy();
			expect(catalogs['zh-CN'][key], key).toMatch(/[\u4e00-\u9fff]/);
		}
	});
});

// ── Store wiring (structural guards, supplements only) ───────────────────
//
// These pin wiring SSR cannot execute. None of them proves behaviour; the pure
// tests in app-templates.test.ts prove the matcher/sort/predicate, and a browser
// session is still needed for the debounce, Escape and the scroll.
describe('store wiring: search and lifecycle (structural guard, not behaviour proof)', () => {
	const page = readFileSync(PAGE, 'utf8');
	const gallerySource = readFileSync(GALLERY, 'utf8');

	it('debounces the search and clears it on Escape', () => {
		expect(gallerySource).toContain('SEARCH_DEBOUNCE_MS');
		expect(gallerySource).toContain('clearTimeout');
		expect(gallerySource).toContain("event.key !== 'Escape'");
		expect(gallerySource).toContain('onSearchKeydown');
		// The pure matcher is the only filtering logic; no ad-hoc name compare.
		expect(gallerySource).toContain('filterTemplatesByQuery');
		expect(gallerySource).not.toContain('.includes(query');
	});

	it('feeds the installed marker from the app records, with the install result as fallback', () => {
		// The durable evidence chain: `apps.list` returns `App.template_id`
		// (persisted by the engine with the compose project); the page passes the
		// app records to the gallery; the gallery resolves them through
		// matchInstalledApps. The install result's `template_id` is only an
		// in-visit fallback for an engine that does not expose it on the app.
		expect(page).toContain('template_id: app.template_id');
		expect(page).toContain('installedApps={apps.map');
		expect(page).toContain('result?.template_id');
		expect(page).toContain('templateInstallRecords = [');
		expect(page).toContain('installRecords={templateInstallRecords}');
		expect(gallerySource).toContain('matchInstalledApps');
		// The id comparison itself lives in the pure module.
		const matcher = readFileSync(join(process.cwd(), 'src', 'lib', 'app-templates.ts'), 'utf8');
		expect(matcher).toContain('app.template_id');
		// Name convention is never used as a link: the predicate compares ids.
		expect(gallerySource).not.toContain('template.id === app');
	});

	it('wires the reveal action to the installed card anchor', () => {
		// R2 replaced the "scroll the table" reveal with "open the app's drawer",
		// because a desktop app centre shows one app's facts in a panel instead of
		// navigating to a row. The scroll helper survives for the deep link.
		expect(page).toContain('onRevealApp={openAppDrawer}');
		expect(page).toContain('appCardId(');
		expect(page).toContain('getElementById(appCardId(name))');
		expect(gallerySource).toContain("i18n.t('apps.templates.showInApps')");
	});

	it('keeps the route adapter free of business logic (DESKTOP.md C4)', () => {
		// The whole point of the split: `/apps` and an `/apps` window must not be
		// able to drift, so the route file only translates the URL into `initial`
		// and mounts the shared view. No RPC, no engine method names, no form.
		const adapter = readFileSync(ADAPTER, 'utf8');
		expect(adapter).toContain('routeHost');
		expect(adapter).toContain("searchParams.get('app')");
		expect(adapter).toContain("searchParams.get('template')");
		expect(adapter).toContain('<AppsView');
		// Comments are excluded: this guard is about code, and the adapter's
		// docblock is allowed to explain what the old page used to do.
		const adapterCode = adapter
			.replace(/<!--[\s\S]*?-->/g, '')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, '');
		for (const forbidden of ['client.call', 'getClient', "'apps.", 'i18n.t(', 'goto(', 'onMount']) {
			expect(adapterCode.includes(forbidden), `adapter contains ${forbidden}`).toBe(false);
		}
		// The view must never read the URL: the adapter hands it over. A
		// `window.location.search` in the view would cross two windows (C4). The
		// view's comments are allowed to SAY that, so only code is scanned.
		const viewCode = page
			.replace(/<!--[\s\S]*?-->/g, '')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, '');
		expect(viewCode).not.toContain('window.location.search');
		expect(viewCode).not.toContain('page.url.searchParams');
	});

	it('wires the update action to the engine method that uses the stored parameters', () => {
		// The button exists only because `apps.template.install` now persists the
		// parameters an install used: the engine's `apps.template.update`
		// re-renders THOSE, so it cannot reset host ports and bind paths to the
		// template's defaults. The page owns the RPC (the gallery stays
		// presentational and calls no transport), and the updatability decision
		// lives in the pure module.
		expect(page).toContain("'apps.template.update'");
		expect(page).toContain('updateFromTemplate');
		const catalogue = readFileSync(CATALOGUE, 'utf8');
		expect(page).toContain('onUpdateFromTemplate={updateFromTemplate}');
		expect(catalogue).toContain('onUpdate={onUpdateFromTemplate}');
		// The persisted record is what the predicate reads, passed straight through.
		expect(catalogue).toContain('template_params: app.template_params');
		expect(catalogue).toContain('template_version: app.template_version');
		expect(gallerySource).not.toContain('client.call');
		expect(gallerySource).toContain('matchUpdatableApps');
		expect(gallerySource).toContain('templateUpdatePreview');
		// The card explains the absence of the button for a linked app whose
		// parameters were never recorded, so it is never a mystery.
		expect(gallerySource).toContain("i18n.t('apps.templates.updateUnavailable')");
		// The library never re-renders with `apps.compose.update` directly: the
		// engine's typed method is the only path that knows the stored parameters.
		expect(page).not.toContain('apps.compose.update');
	});

	it('keeps the new copy in both locales with matching placeholders', () => {
		for (const key of [
			'apps.templates.searchLabel',
			'apps.templates.searchPlaceholder',
			'apps.templates.searchClear',
			'apps.templates.noMatchTitle',
			'apps.templates.noMatchBody',
			'apps.templates.emptyCategoryTitle',
			'apps.templates.installedCount',
			'apps.templates.installedAppsTitle',
			'apps.templates.showInApps',
			'apps.templates.linkUnknown',
			'apps.templates.linkUnknownTitle',
		]) {
			expect(catalogs.en[key], `missing English ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `missing Chinese ${key}`).toMatch(/[\u4e00-\u9fff]/);
		}
		// The chip label is a format string, not copy: it must keep both
		// placeholders in both locales or a chip would read "2".
		for (const locale of ['en', 'zh-CN'] as const) {
			expect(catalogs[locale]['apps.templates.chipCount'], locale).toContain('{label}');
			expect(catalogs[locale]['apps.templates.chipCount'], locale).toContain('{count}');
		}
	});
});
