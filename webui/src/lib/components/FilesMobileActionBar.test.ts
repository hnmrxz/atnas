import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import FilesMobileActionBar from './FilesMobileActionBar.svelte';
import { i18n } from '$lib/i18n/i18n.svelte';
import type { FilesBarAction, FilesBarActionId } from '$lib/files-mobile-actions';

// The bar is rendered server-side here (no layout engine, no pointer), so these
// assertions are about what a user gets in the accessibility tree and in the
// class list — not about pixels. Which actions exist, and whether they are
// enabled, is covered by files-mobile-actions.test.ts.

interface BarProps {
	actions: FilesBarAction[];
	selectedCount?: number;
	onAction: (id: FilesBarActionId) => void;
}

beforeEach(() => {
	i18n.set('en');
});

function bar(props: BarProps): string {
	return render(FilesMobileActionBar, { props }).body;
}

describe('FilesMobileActionBar rendering', () => {
	it('renders the create actions with their labels', () => {
		const body = bar({
			actions: [
				{ id: 'selectAll', disabled: false },
				{ id: 'newFolder', disabled: false },
				{ id: 'upload', disabled: false }
			],
			selectedCount: 0,
			onAction: () => {}
		});
		expect(body).toContain('Select all');
		expect(body).toContain('New Folder');
		expect(body).toContain('Upload');
	});

	it('is a labelled navigation landmark, so it is reachable and announced', () => {
		const body = bar({ actions: [{ id: 'upload', disabled: false }], onAction: () => {} });
		expect(body).toContain('<nav');
		expect(body).toContain('aria-label="File actions"');
	});

	it('renders nothing when the page has no action to offer', () => {
		const body = bar({ actions: [], onAction: () => {} });
		// Svelte's SSR leaves block anchors behind, so assert on elements, not on
		// an exact empty string.
		expect(body).not.toContain('<nav');
		expect(body).not.toContain('<button');
	});

	it('shows the selection count to sighted users and spells it out for screen readers', () => {
		const body = bar({
			actions: [
				{ id: 'copy', disabled: false },
				{ id: 'move', disabled: false },
				{ id: 'delete', disabled: false },
				{ id: 'clearSelection', disabled: false }
			],
			selectedCount: 3,
			onAction: () => {}
		});
		expect(body).toContain('Copy');
		expect(body).toContain('Move');
		expect(body).toContain('Delete');
		expect(body).toContain('Clear');
		// Visible number ...
		expect(body).toMatch(/>\s*3\s*</);
		// ... and the full sentence, visually hidden.
		expect(body).toContain('sr-only');
		expect(body).toContain('3 selected');
	});

	it('carries the disabled state through to the button', () => {
		const body = bar({ actions: [{ id: 'upload', disabled: true }], onAction: () => {} });
		expect(body).toMatch(/<button[^>]*disabled/);
	});

	it('translates every label into Simplified Chinese', () => {
		i18n.set('zh-CN');
		const body = bar({
			actions: [
				{ id: 'selectAll', disabled: false },
				{ id: 'newFolder', disabled: false },
				{ id: 'upload', disabled: false },
				{ id: 'copy', disabled: false },
				{ id: 'move', disabled: false },
				{ id: 'delete', disabled: false },
				{ id: 'restore', disabled: false },
				{ id: 'clearSelection', disabled: false }
			],
			selectedCount: 2,
			onAction: () => {}
		});
		expect(body).toContain('全选');
		expect(body).toContain('新建文件夹');
		expect(body).toContain('上传');
		expect(body).toContain('复制');
		expect(body).toContain('移动');
		expect(body).toContain('恢复');
		expect(body).toContain('清除');
		expect(body).toContain('文件操作');
		expect(body).toContain('已选择 2 项');
		expect(body).not.toContain('Upload');
	});
});

// ── Source guards ────────────────────────────────────────────────────────────
//
// NOT behaviour proof. These assert that the structural decisions that make the
// bar safe are still in the source: fixed to the bottom, safe-area aware, hidden
// from `lg` up, and reserving exactly its own height in the page. A browser or
// device is still required to prove the bar does not cover the last row, that
// it clears an iPhone home indicator, and that the desktop layout is unchanged
// (the node environment has no layout engine, so none of that can be measured
// here). If someone "tidies" these classes/rules away, this fails loudly.

const COMPONENT = readFileSync(
	join(process.cwd(), 'src', 'lib', 'components', 'FilesMobileActionBar.svelte'),
	'utf8'
);

// The page that hosts the bar is the Files VIEW now (DESKTOP.md R2); the route
// is a thin adapter, so the guards read the view's source.
const FILES_PAGE = readFileSync(
	join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesView.svelte'),
	'utf8'
);
// v3.4 (R164): the toolbar/search row lives in FilesToolbar.svelte; the view mounts it.
const FILES_TOOLBAR = readFileSync(join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesToolbar.svelte'), 'utf8');
const FILES_ENTRY_DIALOGS = readFileSync(join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesEntryDialogs.svelte'), 'utf8');
const FILES_SURFACE = `${FILES_PAGE}\n${FILES_TOOLBAR}\n${FILES_ENTRY_DIALOGS}`;

describe('FilesMobileActionBar source guards (not behaviour proof)', () => {
	it('is fixed to the bottom edge, above the page content', () => {
		expect(COMPONENT).toContain('fixed inset-x-0 bottom-0');
		expect(COMPONENT).toContain('z-20');
	});

	it('is hidden from `lg` (1024px) up, so the desktop layout is untouched', () => {
		expect(COMPONENT).toContain('lg:hidden');
	});

	it('is safe-area aware', () => {
		expect(COMPONENT).toContain('env(safe-area-inset-bottom)');
	});

	it('uses the design-system Button primitive rather than a native button', () => {
		expect(COMPONENT).toContain('<Button');
		expect(COMPONENT).not.toMatch(/<button/);
		// Themed tokens, not palette classes.
		expect(COMPONENT).toContain('bg-card');
		expect(COMPONENT).not.toMatch(/-(?:red|green|blue|amber|sky|gray|zinc)-\d{2,3}/);
	});

	it('reads its height from the same variable the page reserves', () => {
		expect(COMPONENT).toMatch(/var\(--files-mobile-bar-height,\s*3\.5rem\)/);
		expect(FILES_PAGE).toMatch(/--files-mobile-bar-height:\s*3\.5rem;/);
	});

	it('reserves its own height at the end of the page below `lg` only', () => {
		expect(FILES_PAGE).toMatch(/@media \(max-width: 1023\.98px\)/);
		expect(FILES_PAGE).toMatch(
			/padding-bottom:\s*calc\(var\(--files-mobile-bar-height\) \+ env\(safe-area-inset-bottom\)\)/
		);
		// The padding is conditional on the tested visibility decision, so a
		// hidden bar never leaves a gap. `class:` keeps the class name static, so
		// Svelte's CSS scoping can match the rule to the element.
		expect(FILES_PAGE).toMatch(/class:files-mobile-shell-raised=\{mobileBar\.visible\}/);
	});

	it('takes its action list from the unit-tested decision function', () => {
		expect(FILES_PAGE).toContain('filesBarState({');
		expect(FILES_PAGE).toContain('<FilesMobileActionBar');
		expect(FILES_PAGE).toContain('onAction={runMobileBarAction}');
	});

	it('keeps every desktop control: the bar is additive, never a replacement', () => {
		// The toolbar and bulk bar still render their own buttons.
		expect(FILES_TOOLBAR).toContain("i18n.t('files.upload')");
		expect(FILES_PAGE).toContain('<FilesToolbar');
		expect(FILES_SURFACE).toContain("i18n.t('files.newFolder')");
		expect(FILES_PAGE).toContain('<FilesEntryDialogs');
		expect(FILES_PAGE).toContain("i18n.t('files.restore')");
	});
});
