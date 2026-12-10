import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import TemplateGallery from '../routes/apps/TemplateGallery.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import type { AppTemplate } from './app-templates';

// Server-side rendering of the official-template gallery, in both locales.
//
// What this CAN prove: the gallery's three data states (templates, empty,
// unavailable) and the broken-template state are rendered from props, and every
// visible sentence resolves through the catalog.
//
// What this CANNOT prove, and a real browser plus an engine with the template
// library is still needed for: that the entry button opens the gallery, that
// picking a card calls `apps.template.get`, that the generated form's controls
// accept input, the PathPicker overlay, that Create is disabled by the live
// validation, that a successful install closes the dialog and refreshes the app
// list, and the toast naming the created app. The apps page itself also cannot
// be imported here (`$app/navigation` is not aliased in vitest), so its SSR
// first paint is covered by `npm run check` and a browser session instead.
//
// The structural guards at the end are supplements, not behaviour proof: they
// pin which RPC methods and components the page is wired to, and that every key
// it names exists in both catalogs.

const PAGE = join(process.cwd(), 'src', 'routes', 'apps', '+page.svelte');
const GALLERY = join(process.cwd(), 'src', 'routes', 'apps', 'TemplateGallery.svelte');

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
}): string {
	return render(TemplateGallery, {
		props: {
			templates: props.templates,
			library: props.library,
			reason: props.reason,
			onPick: () => {},
			disabled: props.disabled,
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

// ── Structural guards (supplements, not behaviour proof) ─────────────────
//
// These pin the wiring that SSR cannot execute: which RPC methods the page
// calls, that the degradation goes through the pure loader rather than a toast,
// and that every catalog key the page/gallery names exists in both locales.
describe('apps page: template wiring (structural guard, not behaviour proof)', () => {
	const page = readFileSync(PAGE, 'utf8');
	const gallerySource = readFileSync(GALLERY, 'utf8');

	it('calls exactly the three template methods in the contract', () => {
		// `list` lives in the pure loader (that is where the never-throwing
		// degradation is implemented); the page calls `get` and `install`, and
		// flattens `get` through the same normalizer the loader uses for the list.
		const loader = readFileSync(join(process.cwd(), 'src', 'lib', 'app-templates.ts'), 'utf8');
		expect(loader).toContain("call('apps.template.list')");
		for (const method of ['apps.template.get', 'apps.template.install']) {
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

	it('renders the gallery component next to the existing install affordance', () => {
		expect(page).toContain('<TemplateGallery');
		expect(page).toContain("i18n.t('apps.templates.entry')");
		// The install + template entry buttons share the same action bar.
		const actionBar = page.slice(page.indexOf('<!-- Action bar -->'));
		expect(actionBar.indexOf("i18n.t('apps.installApp')")).toBeLessThan(
			actionBar.indexOf('<TemplateGallery'),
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
