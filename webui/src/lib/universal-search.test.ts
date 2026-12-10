import { describe, expect, it } from 'vitest';
import type { PaletteItem } from './command-palette';
import { catalogs } from './i18n/catalogs';
import {
	UNIVERSAL_GROUPS,
	UNIVERSAL_SEARCH_DEBOUNCE_MS,
	UNIVERSAL_SEARCH_LIMIT,
	appHref,
	applyUniversalOutcome,
	beginUniversalSearch,
	buildPaletteView,
	contentFileHref,
	fileDirectory,
	fileHref,
	highlightSegments,
	idleSearch,
	isMissingSearchMethod,
	normaliseUniversalResponse,
	pickLocalized,
	templateHref,
	universalHits,
	type UniversalSearchResponse,
	type UniversalSearchState
} from './universal-search';

// Everything asserted here is behaviour of a pure function: grouping, the single
// navigable order, the stale-response rule, destinations and the degrade path.
// The dialog's DOM wiring (focus, listeners, arrow keys on real elements) cannot
// be exercised in this node environment; the SSR render in
// `components/CommandPalette.test.ts` covers the markup the wiring drives.

/**
 * The subset of the catalogs the palette copy assertions need, resolved exactly
 * like `i18n.t`. Kept local so a copy change fails here on purpose rather than
 * silently passing through a fake dictionary.
 */
const COPY: Record<string, string> = {
	'palette.pagesSection': 'Pages',
	'palette.noResults': 'No pages match “{query}”',
	'palette.universal.group.files': 'Files',
	'palette.universal.group.content': 'Content',
	'palette.universal.group.apps': 'Apps',
	'palette.universal.group.templates': 'Templates',
	'palette.universal.loading': 'Searching…',
	'palette.universal.groupEmpty': 'Nothing matched',
	'palette.universal.noResults': 'Nothing matches “{query}” in pages, files, content, apps or templates',
	'palette.universal.contentLine': 'line {line}',
	'palette.universal.contentPrefixOnly': '· prefix only',
	'palette.universal.truncated': 'Showing the first matches for {groups}',
	'palette.universal.unavailable': 'File, app and template search is unavailable right now',
	'palette.universal.groupSeparator': ', '
};

function translate(key: string, params?: Record<string, string | number>): string {
	const raw = COPY[key] ?? key;
	if (!params) return raw;
	return raw.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

const pages: PaletteItem[] = [
	{ id: 'files', href: '/files', label: 'Files', groupLabel: 'Storage', labels: ['Files', '文件'], keywords: ['file', 'folder'] },
	{ id: 'photos', href: '/photos', label: 'Photos', groupLabel: 'Storage', labels: ['Photos', '照片'], keywords: ['photo'] }
];

function response(overrides: Partial<UniversalSearchResponse> = {}): UniversalSearchResponse {
	return {
		query: 'immich',
		files: [
			{
				filesystem: 'tank',
				path: 'tank/photos/immich-backup.zip',
				name: 'immich-backup.zip',
				is_dir: false,
				size: 1024,
				modified: 1_700_000_000
			}
		],
		content: [
			{
				filesystem: 'tank',
				path: 'tank/etc/hosts.conf',
				name: 'hosts.conf',
				line: 3,
				excerpt: '10.0.0.5 immich-server',
				prefix_only: false
			}
		],
		apps: [{ name: 'immich', image: 'ghcr.io/immich-app/immich-server', status: 'running', kind: 'simple' }],
		templates: [
			{
				id: 'immich',
				slug: 'immich',
				name: { en: 'Immich Photos', zh: 'Immich 相册' },
				description: { en: 'Photo backup', zh: '照片备份' },
				valid: true
			}
		],
		truncated: false,
		truncated_groups: [],
		files_stopped: '',
		content_stopped: '',
		scanned: 42,
		content_bytes_read: 2048,
		content_unreadable: 0,
		content_skipped: 1,
		elapsed_ms: 3,
		bounds: {
			limit: 30,
			files: 12,
			content: 6,
			apps: 6,
			templates: 6,
			max_duration_ms: 5_000,
			max_scanned: 50_000,
			max_depth: 32,
			max_content_bytes: 268_435_456,
			max_content_file_bytes: 524_288,
			content_prefix_bytes: 65_536
		},
		...overrides
	};
}

function ready(overrides: Partial<UniversalSearchResponse> = {}): UniversalSearchState {
	return { status: 'ready', query: 'immich', seq: 1, response: response(overrides), missing: false };
}

function view(state: UniversalSearchState, options: { pages?: PaletteItem[]; query?: string; locale?: string } = {}) {
	return buildPaletteView({
		pages: options.pages ?? [],
		state,
		query: options.query ?? state.query,
		locale: options.locale ?? 'en',
		translate
	});
}

describe('universal search constants', () => {
	it('paces the RPC and asks for the documented total budget', () => {
		expect(UNIVERSAL_SEARCH_DEBOUNCE_MS).toBe(300);
		expect(UNIVERSAL_SEARCH_LIMIT).toBe(30);
		expect(UNIVERSAL_GROUPS).toEqual(['files', 'content', 'apps', 'templates']);
	});
});

describe('destinations — every result goes somewhere real', () => {
	it('a file opens the Files page at the directory that holds it', () => {
		expect(fileDirectory('tank/docs/report.pdf', false)).toBe('tank/docs');
		expect(fileDirectory('tank/report.pdf', false)).toBe('tank');
		expect(fileDirectory('report.pdf', false)).toBe('');
		// A folder result opens the folder itself.
		expect(fileDirectory('tank/docs', true)).toBe('tank/docs');

		expect(fileHref({ path: 'tank/docs/report.pdf', is_dir: false })).toBe('/files?path=tank%2Fdocs');
		expect(fileHref({ path: 'tank/docs', is_dir: true })).toBe('/files?path=tank%2Fdocs');
		expect(fileHref({ path: 'a.pdf', is_dir: false })).toBe('/files');
	});

	it('a content hit opens the Files page at the file that contains the match', () => {
		// `path` is the directory the page reads today (so the click always lands
		// somewhere real); `file` is the full path a page can use to open the
		// preview on arrival.
		expect(contentFileHref({ path: 'tank/etc/hosts.conf' })).toBe(
			'/files?path=tank%2Fetc&file=tank%2Fetc%2Fhosts.conf'
		);
		// A file at the top of a filesystem has no directory of its own.
		expect(contentFileHref({ path: 'a.conf' })).toBe('/files?file=a.conf');
	});

	it('an app and a template open the Apps page naming what was picked', () => {
		expect(appHref('immich')).toBe('/apps?app=immich');
		expect(appHref('my app')).toBe('/apps?app=my%20app');
		expect(templateHref('immich')).toBe('/apps?template=immich');
	});

	it('every flattened hit carries a route a browser can open', () => {
		const hits = universalHits(response(), 'en');
		expect(hits).toHaveLength(4);
		expect(hits.map((hit) => hit.group)).toEqual(['files', 'content', 'apps', 'templates']);
		for (const hit of hits) {
			expect(hit.href.startsWith('/files') || hit.href.startsWith('/apps'), hit.href).toBe(true);
		}
		expect(hits[0].href).toBe('/files?path=tank%2Fphotos');
		expect(hits[1].href).toBe('/files?path=tank%2Fetc&file=tank%2Fetc%2Fhosts.conf');
		expect(hits[2].href).toBe('/apps?app=immich');
		expect(hits[3].href).toBe('/apps?template=immich');
		// The detail line is the directory / excerpt / image / description, never the href.
		expect(hits[0].detail).toBe('tank/photos');
		expect(hits[1].detail).toBe('10.0.0.5 immich-server');
		expect(hits[1].line).toBe(3);
		expect(hits[1].prefixOnly).toBe(false);
		expect(hits[2].detail).toBe('ghcr.io/immich-app/immich-server');
		expect(hits[3].detail).toBe('Photo backup');
	});

	it('picks the localised template text, falling back to the other locale', () => {
		expect(pickLocalized({ en: 'Immich Photos', zh: 'Immich 相册' }, 'zh-CN')).toBe('Immich 相册');
		expect(pickLocalized({ en: 'Immich Photos', zh: 'Immich 相册' }, 'en')).toBe('Immich Photos');
		expect(pickLocalized({ en: 'Only English', zh: '' }, 'zh-CN')).toBe('Only English');
	});
});

describe('buildPaletteView — one navigable order with section headings', () => {
	it('flattens pages then the four groups into one order with contiguous option indexes', () => {
		const built = view(ready(), { pages: [], query: 'immich' });

		expect(built.rows.map((row) => row.kind)).toEqual([
			'section',
			'entry',
			'section',
			'entry',
			'section',
			'entry',
			'section',
			'entry'
		]);
		expect(built.rows.filter((row) => row.kind === 'section').map((row) => row.text)).toEqual([
			'Files',
			'Content',
			'Apps',
			'Templates'
		]);

		// The selectable subset is the same rows, renumbered 0..n-1: nothing the
		// keyboard can reach is missing, and no heading is reachable.
		expect(built.selectable.map((row) => row.optionIndex)).toEqual([0, 1, 2, 3]);
		expect(built.selectable.map((row) => row.group)).toEqual(['files', 'content', 'apps', 'templates']);
		expect(built.selectable.map((row) => row.id)).toEqual([
			'hit-file-0',
			'hit-content-0',
			'hit-app-0',
			'hit-template-0'
		]);
		expect(built.selectable.map((row) => row.href)).toEqual([
			'/files?path=tank%2Fphotos',
			'/files?path=tank%2Fetc&file=tank%2Fetc%2Fhosts.conf',
			'/apps?app=immich',
			'/apps?template=immich'
		]);
		// The entries are exactly the non-heading/non-note rows.
		expect(built.rows.filter((row) => row.kind === 'entry')).toHaveLength(built.selectable.length);
	});

	it('puts page matches first under their own heading, and keeps page ids as option ids', () => {
		const built = view(ready({ files: [], content: [], apps: [], templates: [] }), {
			pages: [pages[0]],
			query: 'anything'
		});
		// Nothing matched across the system, so there are no sections at all —
		// exactly today's page list.
		expect(built.rows).toHaveLength(1);
		expect(built.rows[0]).toMatchObject({ kind: 'entry', id: 'files', href: '/files' });
		expect(built.selectable[0].optionIndex).toBe(0);

		// Once a group has a hit, the page rows get a heading and keep coming first.
		const grouped = view(ready(), { pages, query: 'immich' });
		expect(grouped.rows[0]).toMatchObject({ kind: 'section', group: 'pages', text: 'Pages' });
		const pageIdx = grouped.rows.findIndex((row) => row.kind === 'entry' && row.id === 'files');
		const filesIdx = grouped.rows.findIndex((row) => row.kind === 'section' && row.text === 'Files');
		expect(pageIdx).toBeGreaterThan(0);
		expect(filesIdx).toBeGreaterThan(pageIdx);
	});

	it('shows a loading line per group while the RPC is in flight', () => {
		const built = view(beginUniversalSearch(1, 'immich'), { pages: [], query: 'immich' });
		expect(built.rows.map((row) => row.kind)).toEqual([
			'section',
			'note',
			'section',
			'note',
			'section',
			'note',
			'section',
			'note'
		]);
		expect(built.selectable).toEqual([]);
		for (const row of built.rows) {
			if (row.kind === 'note') expect(row.text).toBe('Searching…');
		}
		// A search in progress is not "nothing matched".
		expect(built.emptyText).toBeNull();
	});

	it('reports a per-group empty state once the answer arrives', () => {
		const built = view(
			ready({ files: response().files, apps: [], templates: response().templates }),
			{ pages: [], query: 'immich' }
		);
		const notes = built.rows.filter((row) => row.kind === 'note');
		expect(notes).toHaveLength(1);
		expect(notes[0]).toMatchObject({ group: 'apps', text: 'Nothing matched' });
	});

	it('says which groups hit a bound, in the localised group names', () => {
		const built = view(
			ready({ truncated: true, truncated_groups: ['files', 'content', 'apps'] }),
			{ pages: [], query: 'immich' }
		);
		const last = built.rows.at(-1);
		expect(last).toMatchObject({ kind: 'note', group: 'all' });
		expect(last && 'text' in last ? last.text : '').toBe(
			'Showing the first matches for Files, Content, Apps'
		);
	});
});

describe('buildPaletteView — the "nothing anywhere" state and the degrade path', () => {
	it('an answer whose groups are all empty is a single message, not four headings', () => {
		const built = view(ready({ files: [], content: [], apps: [], templates: [] }), {
			pages: [],
			query: 'zzz'
		});
		expect(built.rows).toEqual([]);
		expect(built.selectable).toEqual([]);
		expect(built.emptyText).toBe('Nothing matches “zzz” in pages, files, content, apps or templates');
	});

	it('page matches alone keep the palette working when the answer is empty', () => {
		const built = view(ready({ files: [], content: [], apps: [], templates: [] }), {
			pages: [pages[1]],
			query: 'photo'
		});
		expect(built.selectable.map((row) => row.href)).toEqual(['/photos']);
		expect(built.emptyText).toBeNull();
	});

	it('an engine without search.universal behaves exactly as before', () => {
		// JSON-RPC MethodNotFound: the appliance predates the method. No sections,
		// no notes, and the pre-feature "no pages match" message.
		const missing: UniversalSearchState = {
			status: 'failed',
			query: 'zzz',
			seq: 1,
			response: null,
			missing: true
		};
		const built = view(missing, { pages: [], query: 'zzz' });
		expect(built.rows).toEqual([]);
		expect(built.selectable).toEqual([]);
		expect(built.emptyText).toBe('No pages match “zzz”');

		// Existing page matches are untouched.
		const withPages = view(missing, { pages: [pages[0]], query: 'files' });
		expect(withPages.rows).toHaveLength(1);
		expect(withPages.selectable[0].href).toBe('/files');
		expect(withPages.emptyText).toBeNull();
	});

	it('any other failure keeps the page results and says the search is unavailable', () => {
		const failed: UniversalSearchState = {
			status: 'failed',
			query: 'zzz',
			seq: 1,
			response: null,
			missing: false
		};
		const built = view(failed, { pages: [pages[0]], query: 'files' });
		expect(built.selectable.map((row) => row.href)).toEqual(['/files']);
		const note = built.rows.at(-1);
		expect(note).toMatchObject({ kind: 'note', group: 'all' });
		expect(note && 'text' in note ? note.text : '').toBe(
			'File, app and template search is unavailable right now'
		);
	});

	it('an idle palette (no query yet) renders the page list and no sections', () => {
		const built = view(idleSearch(), { pages, query: '' });
		expect(built.rows).toEqual([
			expect.objectContaining({ kind: 'entry', id: 'files' }),
			expect.objectContaining({ kind: 'entry', id: 'photos' })
		]);
		expect(built.emptyText).toBeNull();
	});
});

describe('stale responses — a newer query owns the palette', () => {
	it('discards an answer whose sequence is not the newest one', () => {
		const loading = beginUniversalSearch(2, 'rep');
		const staleAnswer = applyUniversalOutcome(loading, 2, 1, { ok: true, response: response() });
		// Identity, not equality: the old state is returned untouched.
		expect(staleAnswer).toBe(loading);
	});

	it('accepts the newest answer and keeps the query it was asked for', () => {
		const loading = beginUniversalSearch(2, 'rep');
		const answer = applyUniversalOutcome(loading, 2, 2, { ok: true, response: response() });
		expect(answer.status).toBe('ready');
		expect(answer.seq).toBe(2);
		expect(answer.query).toBe('rep');
		expect(answer.response).not.toBeNull();
		expect(answer.missing).toBe(false);
	});

	it('discards a stale failure too, so an old error cannot blank a newer result', () => {
		const loading = beginUniversalSearch(7, 'immich');
		const staleFailure = applyUniversalOutcome(loading, 7, 6, {
			ok: false,
			error: { code: -32601, message: 'Unknown method: search.universal' }
		});
		expect(staleFailure).toBe(loading);
	});

	it('a failure for the newest request is recorded with its reason', () => {
		const loading = beginUniversalSearch(1, 'immich');
		const missing = applyUniversalOutcome(loading, 1, 1, {
			ok: false,
			error: { code: -32601, message: 'Unknown method: search.universal' }
		});
		expect(missing.status).toBe('failed');
		expect(missing.missing).toBe(true);

		const broken = applyUniversalOutcome(loading, 1, 1, { ok: false, error: { message: 'Not connected' } });
		expect(broken.status).toBe('failed');
		expect(broken.missing).toBe(false);
	});

	it('recognises only an actual missing method as "older appliance"', () => {
		expect(isMissingSearchMethod({ code: -32601 })).toBe(true);
		expect(isMissingSearchMethod({ message: 'Unknown method: search.universal' })).toBe(true);
		expect(isMissingSearchMethod({ message: 'Method not found' })).toBe(true);
		expect(isMissingSearchMethod({ code: -32603, message: 'Permission denied' })).toBe(false);
		expect(isMissingSearchMethod({ message: 'Request timed out' })).toBe(false);
		expect(isMissingSearchMethod(null)).toBe(false);
		expect(isMissingSearchMethod('Unknown method')).toBe(false);
	});
});

describe('normaliseUniversalResponse — the degrade path for an unexpected payload', () => {
	it('rejects anything that is not the documented grouped shape', () => {
		expect(normaliseUniversalResponse(null)).toBeNull();
		expect(normaliseUniversalResponse('ok')).toBeNull();
		expect(normaliseUniversalResponse([])).toBeNull();
		expect(normaliseUniversalResponse({ files: [], apps: [] })).toBeNull();
		expect(normaliseUniversalResponse({ files: [], apps: [], templates: {} })).toBeNull();
	});

	it('ignores unknown groups and missing bounds instead of failing', () => {
		const parsed = normaliseUniversalResponse({
			query: 'immich',
			files: [{ filesystem: 'tank', path: 'tank/a.txt', name: 'a.txt', is_dir: false, size: '12' }],
			apps: [],
			templates: [],
			truncated: true,
			truncated_groups: ['files', 'bogus'],
			bounds: { limit: 30 }
		});
		expect(parsed).not.toBeNull();
		expect(parsed!.files).toHaveLength(1);
		// A non-numeric number is 0, never NaN in the rendered row.
		expect(parsed!.files[0].size).toBe(0);
		expect(parsed!.truncated_groups).toEqual(['files']);
		expect(parsed!.bounds.limit).toBe(30);
		expect(parsed!.bounds.max_depth).toBe(0);
	});

	it('accepts the engine payload the Rust arm produces', () => {
		const parsed = normaliseUniversalResponse(JSON.parse(JSON.stringify(response())));
		expect(parsed).toEqual(response());
	});

	it('accepts an older engine that has no content group at all', () => {
		// The group is additive: a payload without `content` must still parse, so
		// a new WebUI keeps working against an appliance that only knows names.
		const parsed = normaliseUniversalResponse({
			query: 'immich',
			files: [],
			apps: [],
			templates: []
		});
		expect(parsed).not.toBeNull();
		expect(parsed!.content).toEqual([]);
		expect(parsed!.content_stopped).toBe('');
		expect(parsed!.content_bytes_read).toBe(0);
		expect(parsed!.bounds.content).toBe(0);
	});
});

describe('highlightSegments — the excerpt is highlighted as text, never as HTML', () => {
	it('splits at every occurrence, case-insensitively, and loses no characters', () => {
		const segments = highlightSegments('host = atnas-home, backup = ATNAS-HOME', 'atnas-home');
		expect(segments).toEqual([
			{ text: 'host = ', match: false },
			{ text: 'atnas-home', match: true },
			{ text: ', backup = ', match: false },
			{ text: 'ATNAS-HOME', match: true }
		]);
		// Concatenating the segments reproduces the excerpt exactly.
		expect(segments.map((segment) => segment.text).join('')).toBe(
			'host = atnas-home, backup = ATNAS-HOME'
		);
	});

	it('highlights a query that appears twice in one line', () => {
		// The engine returns one hit per file, so this is the case a single
		// "replace the first match" implementation gets wrong.
		const segments = highlightSegments('immich mirrors immich nightly', 'immich');
		expect(segments.filter((segment) => segment.match)).toHaveLength(2);
		expect(segments.map((segment) => segment.text).join('')).toBe(
			'immich mirrors immich nightly'
		);
	});

	it('treats HTML-looking file content as text', () => {
		const evil = '<img src=x onerror="alert(1)"> onerror here';
		const segments = highlightSegments(evil, 'onerror');
		// No markup is produced anywhere: the segments are strings and a boolean.
		expect(segments.map((segment) => segment.text).join('')).toBe(evil);
		for (const segment of segments) {
			expect(typeof segment.text).toBe('string');
			expect(typeof segment.match).toBe('boolean');
		}
		expect(segments.filter((segment) => segment.match)).toHaveLength(2);
		expect(segments.some((segment) => segment.text.includes('<img'))).toBe(true);
	});

	it('never invents a match for an empty query, an empty excerpt or a bad lower-case', () => {
		expect(highlightSegments('', 'term')).toEqual([]);
		expect(highlightSegments('text', '   ')).toEqual([{ text: 'text', match: false }]);
		expect(highlightSegments('text', 'missing')).toEqual([{ text: 'text', match: false }]);
		// 'İ' lower-cases to two code points, which would shift every index: the
		// text is returned unhighlighted rather than highlighted incorrectly.
		expect(highlightSegments('İstanbul', 'stanbul')).toEqual([
			{ text: 'İstanbul', match: false }
		]);
	});

	it('is carried on the content row the palette renders', () => {
		const hit = universalHits(response(), 'en', 'immich')[1];
		expect(hit.group).toBe('content');
		expect(hit.title).toBe('hosts.conf');
		expect(hit.segments).toEqual([
			{ text: '10.0.0.5 ', match: false },
			{ text: 'immich', match: true },
			{ text: '-server', match: false }
		]);
	});
});

describe('palette copy — both locales carry every key the grouped view names', () => {
	it('has an English and a Chinese string for each key, including the dynamic group keys', () => {
		const keys = [
			'palette.pagesSection',
			'palette.universal.listLabel',
			...UNIVERSAL_GROUPS.map((group) => `palette.universal.group.${group}`),
			'palette.universal.loading',
			'palette.universal.groupEmpty',
			'palette.universal.noResults',
			'palette.universal.contentLine',
			'palette.universal.contentPrefixOnly',
			'palette.universal.truncated',
			'palette.universal.unavailable',
			'palette.universal.groupSeparator'
		];
		for (const key of keys) {
			expect(catalogs.en[key], `en is missing ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN is missing ${key}`).toBeTruthy();
		}
	});

	it('renders the Chinese headings from the same dynamic keys', () => {
		const built = buildPaletteView({
			pages: [],
			state: ready(),
			query: 'immich',
			locale: 'zh-CN',
			translate: () => 'x'
		});
		expect(built.rows.filter((row) => row.kind === 'section')).toHaveLength(4);
		expect(catalogs['zh-CN']['palette.universal.group.files']).toBe('文件');
		expect(catalogs['zh-CN']['palette.universal.group.content']).toBe('内容');
		expect(catalogs['zh-CN']['palette.universal.group.apps']).toBe('应用');
		expect(catalogs['zh-CN']['palette.universal.group.templates']).toBe('模板');
	});

	it('formats a content hit line number with the translated copy', () => {
		const built = view(ready(), { pages: [], query: 'immich' });
		const contentRow = built.selectable.find((row) => row.group === 'content');
		expect(contentRow?.lineText).toBe('line 3');
		// A hit that may continue past the read prefix says so on the same line.
		const prefixed = view(
			ready({ content: [{ ...response().content[0], prefix_only: true }] }),
			{ pages: [], query: 'immich' }
		);
		expect(prefixed.selectable.find((row) => row.group === 'content')?.lineText).toBe(
			'line 3 · prefix only'
		);
	});
});
