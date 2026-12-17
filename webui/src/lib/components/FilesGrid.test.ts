import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import FilesGrid from './FilesGrid.svelte';
import { i18n } from '$lib/i18n/i18n.svelte';
import type { FileEntry } from '$lib/files-view';

// The grid is rendered server-side here, so these assertions are about what
// ends up in the accessibility tree (labels, pressed state) and in the markup
// (one real button per tile, the thumbnail URL derived from the page's content
// URL, no invented endpoint) — not about pixels. The node environment has no
// layout engine; a browser is still required to prove the grid looks right, that
// the engine's thumbnail really decodes, and that lazy loading is deferred.

interface GridProps {
	entries: FileEntry[];
	selected: ReadonlySet<string>;
	selectable: boolean;
	allSelected: boolean;
	onToggleSelectAll: () => void;
	canMove: boolean;
	folderDropTarget: string | null;
	contentUrl: (entry: FileEntry) => string;
	onOpen: (entry: FileEntry) => void;
	onToggleSelected: (name: string) => void;
	onDragStart: (event: DragEvent, entry: FileEntry) => void;
	onDragEnd: () => void;
	onDragOver: (event: DragEvent, entry: FileEntry) => void;
	onDragLeave: (event: DragEvent, entry: FileEntry) => void;
	onDrop: (event: DragEvent, entry: FileEntry) => void;
}

const noop = () => {};

function entry(name: string, over: Partial<FileEntry> = {}): FileEntry {
	return { name, is_dir: false, size: 1024 * 1024, modified: 0, ...over };
}

function props(over: Partial<GridProps> = {}): GridProps {
	return {
		entries: [],
		selected: new Set<string>(),
		selectable: true,
		allSelected: false,
		onToggleSelectAll: noop,
		canMove: true,
		folderDropTarget: null,
		contentUrl: (item) => `/api/files/content?path=${encodeURIComponent(item.name)}`,
		onOpen: noop,
		onToggleSelected: noop,
		onDragStart: noop,
		onDragEnd: noop,
		onDragOver: noop,
		onDragLeave: noop,
		onDrop: noop,
		...over
	};
}

function grid(over: Partial<GridProps> = {}): string {
	return render(FilesGrid, { props: props(over) }).body;
}

/**
 * Split rendered `<button …>` tags out of the SSR body. Quoted attribute values
 * are matched as units because design-system classes legitimately contain `>`
 * (`has-[>svg]:px-2.5`), which a naive `[^>]*` would mistake for the tag end.
 */
function buttonTags(body: string): string[] {
	return body.match(/<button\b(?:[^>"']|"[^"]*"|'[^']*')*>/g) ?? [];
}

function findButton(body: string, ariaLabel: string): string | undefined {
	return buttonTags(body).find((tag) => tag.includes(`aria-label="${ariaLabel}"`));
}

beforeEach(() => {
	i18n.set('en');
});

describe('FilesGrid rendering', () => {
	it('renders one labelled, focusable open control per entry', () => {
		const body = grid({
			entries: [entry('photos', { is_dir: true }), entry('holiday.jpg')]
		});
		// Both tiles are real buttons with an accessible name ...
		expect(findButton(body, 'Open photos'), 'folder tile is not a button').toBeTruthy();
		expect(findButton(body, 'Open holiday.jpg'), 'file tile is not a button').toBeTruthy();
		// ... and the folder/file meta line differentiates them.
		expect(body).toContain('Folder');
		expect(body).toContain('1.0 MiB');
	});

	it('asks the thumbnail endpoint for images, derived from the content URL', () => {
		const body = grid({ entries: [entry('photo one.jpg')] });
		expect(body).toContain('<img');
		// Same path, thumbnail route: the page's content URL is rewritten by the
		// tested `thumbnailFromContentUrl`, not by string splicing here.
		expect(body).toContain('src="/api/files/thumbnail?path=photo%20one.jpg');
		expect(body).toContain('size=256');
		expect(body).toContain('loading="lazy"');
		expect(body).toContain('decoding="async"');
		// Decorative: the filename is right next to it.
		expect(body).toContain('alt=""');
	});

	it('carries the listing mtime as the cache-busting version hint', () => {
		const body = grid({ entries: [entry('photo.jpg', { modified: 1_700_000_000 })] });
		expect(body).toContain('&amp;v=1700000000');
	});

	it('uses the generic type icon for entries without a cheap thumbnail', () => {
		const body = grid({
			entries: [entry('manual.pdf'), entry('clip.mp4'), entry('voice.mp3'), entry('blob.bin')]
		});
		expect(body).not.toContain('<img');
	});

	it('makes selection a pressed toggle named after the entry', () => {
		const body = grid({ entries: [entry('photo.jpg')], selected: new Set(['photo.jpg']) });
		const toggle = findButton(body, 'Select photo.jpg');
		expect(toggle, 'no selection toggle rendered').toBeTruthy();
		expect(toggle).toContain('aria-pressed="true"');
	});

	it('reports an unselected tile as not pressed', () => {
		const body = grid({ entries: [entry('photo.jpg')] });
		const toggle = findButton(body, 'Select photo.jpg');
		expect(toggle, 'no selection toggle rendered').toBeTruthy();
		expect(toggle).toContain('aria-pressed="false"');
	});

	it('offers select-all above the tiles, mirroring the list header', () => {
		const some = grid({ entries: [entry('a.jpg')] });
		expect(findButton(some, 'Select all'), 'no select-all control').toBeTruthy();
		expect(findButton(some, 'Select all')).toContain('aria-pressed="false"');
		const all = grid({ entries: [entry('a.jpg')], allSelected: true });
		expect(findButton(all, 'Select all')).toContain('aria-pressed="true"');
	});

	it('omits the selection toggle at /fs root, matching the list checkbox column', () => {
		const body = grid({ entries: [entry('tank', { is_dir: true })], selectable: false });
		expect(body).not.toContain('aria-pressed');
		expect(body).not.toContain('Select tank');
		expect(body).not.toContain('Select all');
	});

	it('marks draggable tiles only where the page allows a move', () => {
		const movable = grid({ entries: [entry('tank', { is_dir: true })], canMove: true });
		expect(movable).toContain('draggable="true"');
		const locked = grid({ entries: [entry('tank', { is_dir: true })], canMove: false });
		expect(locked).not.toContain('draggable="true"');
	});

	it('is a labelled list of tiles for assistive tech', () => {
		const body = grid({ entries: [entry('photo.jpg')] });
		expect(body).toContain('<ul');
		expect(body).toContain('aria-label="File grid"');
		expect(body).toContain('<li');
	});

	it('translates the grid into Simplified Chinese', () => {
		i18n.set('zh-CN');
		const body = grid({ entries: [entry('文件夹', { is_dir: true })] });
		expect(body).toContain('文件网格');
		expect(body).toContain('打开 文件夹');
		expect(body).toContain('文件夹');
		expect(body).toContain('选择 文件夹');
	});
});

// ── Source guards ────────────────────────────────────────────────────────────
//
// NOT behaviour proof. These assert that the structural decisions that keep the
// grid safe are still in the source: thumbnails are derived from the page's
// content URL through the tested module (no endpoint literal in the component),
// images are lazy and degrade once, every tile is a focusable primitive control,
// and the page keeps the list view behind the remembered preference while the
// toolbar uses the tested rule. Only a browser can prove the rendered pixels,
// that the engine's thumbnail really decodes, and that the toolbar no longer
// clips at 375px.

const GRID = readFileSync(
	join(process.cwd(), 'src', 'lib', 'components', 'FilesGrid.svelte'),
	'utf8'
);

// The renderer that mounts this grid is the Files VIEW now (DESKTOP.md R2 puts
// it in a component so a desktop window can host it); the route is a thin
// adapter, so the guards read the view's source.
const FILES_PAGE = readFileSync(
	join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesView.svelte'),
	'utf8'
);
// v3.4 (R164): the toolbar/search row lives in FilesToolbar.svelte; the view mounts it.
const FILES_TOOLBAR = readFileSync(join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesToolbar.svelte'), 'utf8');
const FILES_LISTING = readFileSync(join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesListing.svelte'), 'utf8');
const FILES_SURFACE = `${FILES_PAGE}\n${FILES_TOOLBAR}\n${FILES_LISTING}`;

describe('FilesGrid source guards (not behaviour proof)', () => {
	it('uses the design-system Button, not native controls', () => {
		expect(GRID).toContain('<Button');
		expect(GRID).not.toMatch(/<button|<input|<table|<select/);
	});

	it('builds thumbnails from the page-provided content URL and invents no endpoint', () => {
		expect(GRID).toContain('thumbnailFromContentUrl(contentUrl(entry)');
		expect(GRID).toContain('tileImageSource(');
		expect(GRID).not.toMatch(/\/api\/files\/(?:thumb|thumbnail)/);
	});

	it('lazy-loads thumbnails and falls back when one fails', () => {
		expect(GRID).toContain('loading="lazy"');
		expect(GRID).toContain('onerror');
		expect(GRID).toContain('nextImageStage(');
	});

	it('uses theme tokens rather than palette classes', () => {
		expect(GRID).not.toMatch(
			/-(?:red|green|blue|yellow|amber|orange|purple|pink|indigo|teal|cyan|lime|emerald|rose|fuchsia|violet|sky|slate|gray|zinc|neutral|stone)-\d{2,3}/
		);
	});

	it('wires the grid to the page preference and the tested toolbar rule', () => {
		expect(FILES_PAGE).toContain('filesToolbarVisibility(');
		expect(FILES_TOOLBAR).toContain('{#if toolbar.upload}');
		expect(FILES_PAGE).toContain('<FilesToolbar');
		expect(FILES_TOOLBAR).toContain('{#if toolbar.newFolder}');
		expect(FILES_TOOLBAR).toContain('{#if toolbar.up}');
		expect(FILES_PAGE).toContain('breadcrumbPlan(breadcrumbs, compact)');
		// The mode is per instance now (`view.viewMode`, see DESKTOP.md R2 C4),
		// seeded from the persisted preference rather than read from the store on
		// every render.
		expect(FILES_LISTING).toContain("view.viewMode === 'list'");
		expect(FILES_LISTING).toContain('<FilesGrid');
		expect(FILES_PAGE).toContain('<FilesListing');
		// The list view itself is still the table, unchanged, behind that gate.
		expect(FILES_LISTING).toContain('<table');
	});
});
