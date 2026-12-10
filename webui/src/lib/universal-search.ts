/**
 * Universal search: the pure logic behind the command palette's cross-system
 * results, i.e. everything that can be decided without a DOM.
 *
 * What the engine answers
 * -----------------------
 * `search.universal {query, limit?}` returns the same four groups this module
 * knows about — `files`, `content`, `apps`, `templates` — plus the bounds it ran
 * under (`bounds`), the groups that hit a bound (`truncated_groups`) and the
 * reason each file pass stopped (`files_stopped` for names, `content_stopped`
 * for content). Pages are NOT in that answer: the engine has no page table, and
 * route visibility lives in `permissions.ts` + `resolveNavigation()`. The palette
 * already has the viewer's filtered page list, so it adds page results locally
 * (instantly, and unable to surface a page the viewer cannot open).
 *
 * Why the logic lives here rather than in `CommandPalette.svelte`
 * ------------------------------
 * Four decisions are worth testing for real, and a `.svelte` file cannot be
 * tested in this node environment beyond its SSR output:
 *
 *  1. **One navigable order.** The dialog keeps the ARIA combobox contract from
 *     `$lib/command-palette.ts`: a single `role="listbox"` and
 *     `aria-activedescendant` on the input. Grouped results therefore have to be
 *     *flattened* into one order where section headings and status lines are
 *     rows that the arrow keys skip. `buildPaletteView` produces that order and
 *     the selectable subset as two views of the same list, so the DOM and the
 *     keyboard cannot disagree.
 *  2. **Stale responses.** Typing is debounced, so two requests can be in flight
 *     at once and the older one can land last. `applyUniversalOutcome` compares
 *     sequence numbers and returns the previous state untouched for anything but
 *     the newest request — "type fast" must never show the answer to an older
 *     query.
 *  3. **Destinations.** Every hit carries a real route: a file opens the Files
 *     page at its directory, a content hit opens the Files page for the file that
 *     contains the match, an app and a template open the Apps page. Those URLs
 *     are built here, so a wrong one is a test failure rather than a dead click.
 *  4. **Highlighting.** A content hit carries a plain-text excerpt and the match
 *     is highlighted by splitting that text into segments here. The engine never
 *     returns HTML (an engine that renders markup into a page is how an XSS
 *     reaches a browser), so the only thing that decides "this part is a match"
 *     is this pure function, and the component renders every segment as text.
 *
 * Degrading
 * ---------
 * An older appliance answers `search.universal` with JSON-RPC `MethodNotFound`;
 * that is the `missing` flag on the state, and it means "behave exactly as
 * before" — page results only, with today's "no pages match" message and no
 * extra section. Any other failure keeps the page results working too, and adds
 * one honest line saying the cross-system search is unavailable.
 */

import type { PaletteItem } from './command-palette';

// ── Wire types ─────────────────────────────────────────────────────

/** The kinds the engine groups results into. Order is the render order. */
export type UniversalGroup = 'files' | 'content' | 'apps' | 'templates';

/** Fixed group order; the palette renders sections in exactly this sequence. */
export const UNIVERSAL_GROUPS: readonly UniversalGroup[] = ['files', 'content', 'apps', 'templates'];

/** Total budget asked of the engine; matches `search.universal`'s default. */
export const UNIVERSAL_SEARCH_LIMIT = 30;

/**
 * Delay between the last keystroke and the RPC. Pages filter instantly and
 * locally; this only paces the engine round-trip, so a burst of typing costs one
 * request instead of one per character.
 */
export const UNIVERSAL_SEARCH_DEBOUNCE_MS = 300;

/** A string in both locales, as `apps.template.list` publishes it. */
export interface UniversalLocalizedText {
	en: string;
	zh: string;
}

export interface UniversalFileHit {
	filesystem: string;
	/** `/fs`-relative path, e.g. `tank/docs/report.pdf`. */
	path: string;
	name: string;
	is_dir: boolean;
	size: number;
	modified: number;
}

export interface UniversalAppHit {
	name: string;
	image: string;
	status: string;
	kind: string;
}

/**
 * One file whose *content* matches. The excerpt is plain text: the engine never
 * sends markup, so it is rendered (and highlighted) as text here.
 */
export interface UniversalContentHit {
	filesystem: string;
	/** `/fs`-relative path, e.g. `tank/etc/hosts.conf`. */
	path: string;
	name: string;
	/** 1-based line number of the first match inside the read prefix. */
	line: number;
	/** The matching line, trimmed and bounded (200 characters by default). */
	excerpt: string;
	/**
	 * True when the file continues past the bytes the engine read: the match is
	 * real, and more matches may exist beyond the 64 KiB prefix.
	 */
	prefix_only: boolean;
}

export interface UniversalTemplateHit {
	id: string;
	slug: string;
	name: UniversalLocalizedText;
	description: UniversalLocalizedText;
	valid: boolean;
}

export interface UniversalSearchBounds {
	limit: number;
	files: number;
	content: number;
	apps: number;
	templates: number;
	max_duration_ms: number;
	max_scanned: number;
	max_depth: number;
	/** Bytes the content pass may read in total. */
	max_content_bytes: number;
	/** Largest file the content pass may inspect. */
	max_content_file_bytes: number;
	/** How much of each file the content pass reads. */
	content_prefix_bytes: number;
}

/** The `search.universal` result, after `normaliseUniversalResponse`. */
export interface UniversalSearchResponse {
	query: string;
	files: UniversalFileHit[];
	content: UniversalContentHit[];
	apps: UniversalAppHit[];
	templates: UniversalTemplateHit[];
	truncated: boolean;
	truncated_groups: UniversalGroup[];
	files_stopped: string;
	/** Why content inspection stopped (`results`, `bytes`, `time`, or empty). */
	content_stopped: string;
	scanned: number;
	content_bytes_read: number;
	/** Files that could not be read and were skipped. */
	content_unreadable: number;
	/** Files not inspected as text (too large, binary sniff, invalid UTF-8). */
	content_skipped: number;
	elapsed_ms: number;
	bounds: UniversalSearchBounds;
}

// ── Wire normalisation ─────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
	return typeof value === 'string' ? value : '';
}

function count(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function localizedText(value: unknown): UniversalLocalizedText {
	if (!isRecord(value)) return { en: '', zh: '' };
	return { en: text(value.en), zh: text(value.zh) };
}

function emptyBounds(): UniversalSearchBounds {
	return {
		limit: 0,
		files: 0,
		content: 0,
		apps: 0,
		templates: 0,
		max_duration_ms: 0,
		max_scanned: 0,
		max_depth: 0,
		max_content_bytes: 0,
		max_content_file_bytes: 0,
		content_prefix_bytes: 0
	};
}

/**
 * Accept an RPC payload as a `search.universal` answer, or return null.
 *
 * This is not a security boundary — the engine is the same codebase — it is the
 * degrade path. A malformed or truncated payload must not take the *page*
 * results down with it; the palette falls back to what it can render and the
 * caller is told there is nothing to add. Unknown group names in
 * `truncated_groups` are dropped rather than rendered. An engine that predates
 * the content group simply has no `content` array, which normalises to `[]`.
 */
export function normaliseUniversalResponse(value: unknown): UniversalSearchResponse | null {
	if (!isRecord(value)) return null;
	if (!Array.isArray(value.files) || !Array.isArray(value.apps) || !Array.isArray(value.templates)) {
		return null;
	}
	const known = new Set<string>(UNIVERSAL_GROUPS);
	return {
		query: text(value.query),
		files: value.files.filter(isRecord).map((hit) => ({
			filesystem: text(hit.filesystem),
			path: text(hit.path),
			name: text(hit.name),
			is_dir: hit.is_dir === true,
			size: count(hit.size),
			modified: count(hit.modified)
		})),
		content: Array.isArray(value.content)
			? value.content.filter(isRecord).map((hit) => ({
					filesystem: text(hit.filesystem),
					path: text(hit.path),
					name: text(hit.name),
					line: count(hit.line),
					excerpt: text(hit.excerpt),
					prefix_only: hit.prefix_only === true
				}))
			: [],
		apps: value.apps.filter(isRecord).map((hit) => ({
			name: text(hit.name),
			image: text(hit.image),
			status: text(hit.status),
			kind: text(hit.kind)
		})),
		templates: value.templates.filter(isRecord).map((hit) => ({
			id: text(hit.id),
			slug: text(hit.slug),
			name: localizedText(hit.name),
			description: localizedText(hit.description),
			valid: hit.valid !== false
		})),
		truncated: value.truncated === true,
		truncated_groups: Array.isArray(value.truncated_groups)
			? value.truncated_groups.filter((group): group is UniversalGroup => typeof group === 'string' && known.has(group))
			: [],
		files_stopped: text(value.files_stopped),
		content_stopped: text(value.content_stopped),
		scanned: count(value.scanned),
		content_bytes_read: count(value.content_bytes_read),
		content_unreadable: count(value.content_unreadable),
		content_skipped: count(value.content_skipped),
		elapsed_ms: count(value.elapsed_ms),
		bounds: isRecord(value.bounds) ? { ...emptyBounds(), ...readBounds(value.bounds) } : emptyBounds()
	};
}

function readBounds(bounds: Record<string, unknown>): UniversalSearchBounds {
	return {
		limit: count(bounds.limit),
		files: count(bounds.files),
		content: count(bounds.content),
		apps: count(bounds.apps),
		templates: count(bounds.templates),
		max_duration_ms: count(bounds.max_duration_ms),
		max_scanned: count(bounds.max_scanned),
		max_depth: count(bounds.max_depth),
		max_content_bytes: count(bounds.max_content_bytes),
		max_content_file_bytes: count(bounds.max_content_file_bytes),
		content_prefix_bytes: count(bounds.content_prefix_bytes)
	};
}

// ── Destinations ───────────────────────────────────────────────────

/**
 * The directory a file hit should open: the hit's own directory for a folder,
 * its parent for a file. Paths are `/fs`-relative, so the top of a filesystem
 * (`tank/a.pdf`) has `tank` as its directory and a hit directly at the root has
 * none.
 */
export function fileDirectory(path: string, isDir: boolean): string {
	const trimmed = path.replace(/\/+$/, '');
	if (isDir) return trimmed;
	const cut = trimmed.lastIndexOf('/');
	return cut <= 0 ? '' : trimmed.slice(0, cut);
}

/**
 * `/files?path=<directory>` — the deep link the Files page already reads on
 * mount (`new URLSearchParams(window.location.search).get('path')`, which also
 * strips a leading `/fs/`). Selecting a file lands the operator in the folder
 * that holds it; selecting a folder opens the folder.
 */
export function fileHref(hit: Pick<UniversalFileHit, 'path' | 'is_dir'>): string {
	const directory = fileDirectory(hit.path, hit.is_dir);
	return directory === '' ? '/files' : `/files?path=${encodeURIComponent(directory)}`;
}

/**
 * The destination for a *content* hit: the Files page, at the file that
 * contains the match.
 *
 * Two parameters, on purpose:
 *
 * - `path` is the directory the Files page reads today (`browse()`), so the
 *   click always lands somewhere real — the folder holding the file — even on a
 *   client that does not know about the second parameter.
 * - `file` is the full `/fs`-relative path of the matching file. A Files page
 *   that wants to open the preview on arrival reads it; until then it is an
 *   ignored parameter, never a broken link. (`routes/files/+page.svelte` is
 *   owned elsewhere in this change; the palette emits the complete destination
 *   and the page needs one line to consume it.)
 */
export function contentFileHref(hit: Pick<UniversalContentHit, 'path'>): string {
	const directory = fileDirectory(hit.path, false);
	const file = encodeURIComponent(hit.path);
	return directory === '' ? `/files?file=${file}` : `/files?path=${encodeURIComponent(directory)}&file=${file}`;
}

/** `/apps?app=<name>` — the Apps page, naming the app the operator picked. */
export function appHref(name: string): string {
	return `/apps?app=${encodeURIComponent(name)}`;
}

/** `/apps?template=<id>` — the Apps page, naming the template to filter to. */
export function templateHref(id: string): string {
	return `/apps?template=${encodeURIComponent(id)}`;
}

/** Pick the locale's string, falling back to the other one before the id. */
export function pickLocalized(value: UniversalLocalizedText, locale: string): string {
	return locale === 'zh-CN' ? value.zh || value.en : value.en || value.zh;
}

// ── Highlighting ───────────────────────────────────────────────────

/**
 * One run of an excerpt: plain text, or a run that matched the query.
 *
 * Highlighting is data, not markup. The engine sends the excerpt as text; this
 * type is what the component's `{#each}` turns into `<mark>` / plain spans, and
 * Svelte escapes every segment's `text` on the way out. There is therefore no
 * path from a file's bytes to the DOM's HTML parser — a file containing
 * `<img src=x onerror=alert(1)>` is highlighted as exactly that string.
 */
export interface HighlightSegment {
	text: string;
	match: boolean;
}

/**
 * Split `text` into plain/matching segments for `query`, case-insensitively and
 * at *every* occurrence (a line that mentions the term twice shows two marks).
 *
 * - An empty excerpt yields no segments and an empty query yields one plain
 *   segment, so "nothing to highlight" never renders as an empty match.
 * - Locale-aware lower-casing can change string length in a few scripts (for
 *   example `İ` becomes two code points). Indices taken from the lower-cased
 *   copy would then slice the original text at the wrong place, so those inputs
 *   are returned unhighlighted rather than highlighted incorrectly.
 */
export function highlightSegments(text: string, query: string): HighlightSegment[] {
	if (text === '') return [];
	const needle = query.trim();
	if (needle === '') return [{ text, match: false }];
	const lowered = text.toLowerCase();
	const loweredNeedle = needle.toLowerCase();
	if (lowered.length !== text.length || loweredNeedle.length !== needle.length) {
		return [{ text, match: false }];
	}
	const segments: HighlightSegment[] = [];
	let from = 0;
	let at = lowered.indexOf(loweredNeedle);
	while (at !== -1) {
		if (at > from) segments.push({ text: text.slice(from, at), match: false });
		segments.push({ text: text.slice(at, at + needle.length), match: true });
		from = at + needle.length;
		at = lowered.indexOf(loweredNeedle, from);
	}
	if (from < text.length) segments.push({ text: text.slice(from), match: false });
	return segments;
}

// ── Flattened hits ─────────────────────────────────────────────────

/** One addressable result: what the row shows and where Enter goes. */
export interface UniversalHit {
	/** Stable within one response; the component builds the option's DOM id from it. */
	id: string;
	group: UniversalGroup;
	title: string;
	/** Secondary text (directory, image, description, excerpt). */
	detail: string;
	href: string;
	/** Content rows only: the line number of the match. */
	line?: number;
	/** Content rows only: true when the file continues past the read prefix. */
	prefixOnly?: boolean;
	/**
	 * Content rows only: the excerpt split into plain/matching runs, so the
	 * component can mark the match without any HTML coming from the engine.
	 */
	segments?: HighlightSegment[];
}

/**
 * Flatten a response into rows in group order (files, content, apps,
 * templates).
 *
 * `query` is what the operator typed; it is used only to split a content
 * excerpt into highlight segments. It defaults to the response's own query so a
 * caller that renders a stored answer still highlights something sensible.
 */
export function universalHits(
	response: UniversalSearchResponse | null,
	locale: string,
	query: string = response?.query ?? ''
): UniversalHit[] {
	if (!response) return [];
	const hits: UniversalHit[] = [];
	response.files.forEach((file, index) => {
		const directory = fileDirectory(file.path, file.is_dir);
		hits.push({
			id: `file-${index}`,
			group: 'files',
			title: file.name,
			detail: directory === '' ? file.filesystem : directory,
			href: fileHref(file)
		});
	});
	response.content.forEach((hit, index) => {
		hits.push({
			id: `content-${index}`,
			group: 'content',
			title: hit.name,
			detail: hit.excerpt,
			href: contentFileHref(hit),
			line: hit.line,
			prefixOnly: hit.prefix_only,
			segments: highlightSegments(hit.excerpt, query)
		});
	});
	response.apps.forEach((app, index) => {
		hits.push({ id: `app-${index}`, group: 'apps', title: app.name, detail: app.image, href: appHref(app.name) });
	});
	response.templates.forEach((template, index) => {
		hits.push({
			id: `template-${index}`,
			group: 'templates',
			title: pickLocalized(template.name, locale) || template.id,
			detail: pickLocalized(template.description, locale),
			href: templateHref(template.id)
		});
	});
	return hits;
}

// ── Request state ──────────────────────────────────────────────────

/** What the debounced RPC currently knows. */
export interface UniversalSearchState {
	status: 'idle' | 'loading' | 'ready' | 'failed';
	/** The query this state belongs to (trimmed). */
	query: string;
	/** Sequence of the request whose outcome this state describes; 0 when idle. */
	seq: number;
	response: UniversalSearchResponse | null;
	/**
	 * The failure was JSON-RPC `MethodNotFound`: this engine predates
	 * `search.universal`. The palette must then behave exactly as it did before
	 * the feature existed.
	 */
	missing: boolean;
}

/** Nothing asked, nothing known: an empty palette query. */
export function idleSearch(): UniversalSearchState {
	return { status: 'idle', query: '', seq: 0, response: null, missing: false };
}

/** The request for `seq` is on its way. */
export function beginUniversalSearch(seq: number, query: string): UniversalSearchState {
	return { status: 'loading', query, seq, response: null, missing: false };
}

/** Either the answer or the failure. */
export type UniversalOutcome =
	| { ok: true; response: UniversalSearchResponse }
	| { ok: false; error: unknown };

/**
 * Fold an outcome into the state — but only if it belongs to the newest request.
 *
 * The palette bumps the sequence number on every keystroke, so an answer for an
 * older query arriving after a newer request started is *discarded* (the
 * previous state is returned unchanged, by identity). Without this, typing
 * "rep" then "report" quickly could leave the shorter query's answer on screen
 * under the longer query's text.
 */
export function applyUniversalOutcome(
	state: UniversalSearchState,
	latestSeq: number,
	seq: number,
	outcome: UniversalOutcome
): UniversalSearchState {
	if (seq !== latestSeq) return state;
	if (outcome.ok) {
		return { status: 'ready', query: state.query, seq, response: outcome.response, missing: false };
	}
	return { status: 'failed', query: state.query, seq, response: null, missing: isMissingSearchMethod(outcome.error) };
}

/**
 * Is this the engine saying the method does not exist?
 *
 * `-32601` is JSON-RPC `MethodNotFound` and is what the dispatcher returns for
 * an unknown method, so it is the authority. The message match is a fallback for
 * a transport that keeps only text; it is anchored to the engine's own two
 * spellings (`Unknown method: …`, `Method not found`) so ordinary operator data
 * in an error message cannot be mistaken for it.
 */
export function isMissingSearchMethod(error: unknown): boolean {
	if (!isRecord(error)) return false;
	if (error.code === -32601) return true;
	const message = typeof error.message === 'string' ? error.message : '';
	return /unknown method|method not found/i.test(message);
}

// ── One navigable order ────────────────────────────────────────────

/** A group heading. Not selectable: the arrow keys step over it. */
export interface PaletteSectionRow {
	kind: 'section';
	key: string;
	group: 'pages' | UniversalGroup;
	text: string;
}

/** A selectable row: a page, or one universal-search hit. */
export interface PaletteEntryRow {
	kind: 'entry';
	key: string;
	/** DOM id fragment; `command-palette-option-<id>`. Page rows keep the nav id. */
	id: string;
	group: 'pages' | UniversalGroup;
	title: string;
	detail: string;
	href: string;
	/** Right-hand hint on a page row (its navigation group). */
	hint?: string;
	/**
	 * Position in the selectable order — `0..selectable.length-1`, contiguous
	 * across sections. The dialog renders `aria-selected` and handles Enter by
	 * this number, so the DOM order and the keyboard order are the same list by
	 * construction.
	 */
	optionIndex: number;
	/**
	 * Content rows: the excerpt split into plain/matching runs. Rendered as
	 * `<mark>`s around text, never as HTML from the engine.
	 */
	segments?: HighlightSegment[];
	/** Content rows: line number of the match, already formatted with the i18n key. */
	lineText?: string;
}

/** A loading / empty / truncated / unavailable line. Not selectable. */
export interface PaletteNoteRow {
	kind: 'note';
	key: string;
	group: 'pages' | UniversalGroup | 'all';
	text: string;
}

export type PaletteRow = PaletteSectionRow | PaletteEntryRow | PaletteNoteRow;

export interface PaletteViewInput {
	/** Already-filtered page matches (`filterPaletteItems`). */
	pages: PaletteItem[];
	state: UniversalSearchState;
	/** The palette's current query, for the "nothing matches" message. */
	query: string;
	locale: string;
	/** Resolves palette copy; injected so this module never reads i18n state. */
	translate: (key: string, params?: Record<string, string | number>) => string;
}

export interface PaletteView {
	/** Every row in render order. */
	rows: PaletteRow[];
	/** The selectable rows, in the same order — this is what the arrow keys walk. */
	selectable: PaletteEntryRow[];
	/**
	 * Text for the "nothing matched anywhere" state, or null when there is
	 * something to select (or a search is still running, whose own lines say so).
	 */
	emptyText: string | null;
}

function sectionLabel(group: 'pages' | UniversalGroup, translate: PaletteViewInput['translate']): string {
	return group === 'pages'
		? translate('palette.pagesSection')
		: translate(`palette.universal.group.${group}`);
}

/**
 * Build the single ordered list the dialog renders and the keyboard walks.
 *
 * Order: page matches first (they are instant and local), then one section per
 * group in `UNIVERSAL_GROUPS` order, each with its hits or a loading/empty line,
 * then optional status lines (truncation, unavailable search). Section headings
 * and status lines are rows too — they render in place — but only `kind:
 * 'entry'` rows are options, so `aria-activedescendant` and ArrowUp/Down skip
 * them without a second parallel list to keep in sync.
 *
 * When the engine has no universal search (or the query is empty) the view is
 * exactly today's page list: no section rows, no notes, no extra ARIA.
 */
export function buildPaletteView(input: PaletteViewInput): PaletteView {
	const { pages, state, query, locale, translate } = input;
	const trimmedQuery = query.trim();
	const hits = universalHits(state.response, locale, trimmedQuery);
	const byGroup = new Map<UniversalGroup, UniversalHit[]>();
	for (const group of UNIVERSAL_GROUPS) byGroup.set(group, []);
	for (const hit of hits) byGroup.get(hit.group)?.push(hit);

	// Sections only exist once the search has something to say: while it is in
	// flight, or when it returned at least one hit. An empty query, a failed
	// search or a zero-hit answer leaves the page list exactly as it was.
	const grouped = state.status === 'loading' || hits.length > 0;

	const rows: PaletteRow[] = [];
	const pageRows: PaletteEntryRow[] = pages.map((item) => ({
		kind: 'entry',
		key: `page-${item.id}`,
		id: item.id,
		group: 'pages',
		title: item.label,
		detail: '',
		href: item.href,
		hint: item.groupLabel,
		// Overwritten by the flattening pass below.
		optionIndex: 0
	}));
	if (grouped && pageRows.length > 0) {
		rows.push({ kind: 'section', key: 'section-pages', group: 'pages', text: sectionLabel('pages', translate) });
	}
	rows.push(...pageRows);

	if (grouped) {
		for (const group of UNIVERSAL_GROUPS) {
			rows.push({ kind: 'section', key: `section-${group}`, group, text: sectionLabel(group, translate) });
			const groupHits = byGroup.get(group) ?? [];
			if (state.status === 'loading') {
				rows.push({ kind: 'note', key: `note-${group}-loading`, group, text: translate('palette.universal.loading') });
			} else if (groupHits.length === 0) {
				rows.push({ kind: 'note', key: `note-${group}-empty`, group, text: translate('palette.universal.groupEmpty') });
			} else {
				rows.push(
					...groupHits.map((hit): PaletteEntryRow => {
						const entry: PaletteEntryRow = {
							kind: 'entry',
							key: `hit-${group}-${hit.id}`,
							id: `hit-${hit.id}`,
							group,
							title: hit.title,
							detail: hit.detail,
							href: hit.href,
							// Overwritten by the flattening pass below.
							optionIndex: 0
						};
						if (hit.segments) entry.segments = hit.segments;
						if (hit.line !== undefined) {
							// The line number and the prefix caveat are copy, so they go
							// through the injected translator like every other row string.
							const line = translate('palette.universal.contentLine', { line: hit.line });
							entry.lineText = hit.prefixOnly
								? `${line} ${translate('palette.universal.contentPrefixOnly')}`
								: line;
						}
						return entry;
					})
				);
			}
		}
	}

	if (state.status === 'ready' && state.response?.truncated) {
		const separator = translate('palette.universal.groupSeparator');
		const names = state.response.truncated_groups.map((group) => sectionLabel(group, translate)).join(separator);
		rows.push({
			kind: 'note',
			key: 'note-truncated',
			group: 'all',
			text: translate('palette.universal.truncated', { groups: names })
		});
	}
	if (state.status === 'failed' && !state.missing) {
		rows.push({ kind: 'note', key: 'note-unavailable', group: 'all', text: translate('palette.universal.unavailable') });
	}

	const selectable = rows.filter((row): row is PaletteEntryRow => row.kind === 'entry');
	// The flattening pass: one contiguous 0..n-1 numbering over everything the
	// arrow keys can reach, so sections and status lines are skipped without a
	// second list to keep in sync.
	selectable.forEach((row, index) => {
		row.optionIndex = index;
	});

	let emptyText: string | null = null;
	if (selectable.length === 0 && state.status !== 'loading') {
		// An engine without `search.universal` keeps the pre-feature message: its
		// palette only ever knew about pages, so that is what "nothing" means.
		const key = state.missing || state.status === 'idle' ? 'palette.noResults' : 'palette.universal.noResults';
		emptyText = translate(key, { query: query.trim() });
	}

	return { rows, selectable, emptyText };
}
