/**
 * The task-centre panel, rendered in both locales.
 *
 * `svelte/server` can render the component without a DOM, which is exactly
 * enough to prove the two things that would otherwise fail silently:
 *
 *  1. Every string comes from the catalog, and switching language actually
 *     switches it (nothing was captured at import time).
 *  2. A source that failed does not take the other rows down with it — the
 *     panel-level twin of the model test in `$lib/task-center.test.ts`.
 *
 * What this file CANNOT prove: the popover's focus handoff, Escape, outside
 * press dismissal, and where the panel lands on a phone. Those need a browser.
 * The `source guard` block at the bottom is a structural supplement — it fails
 * loudly when the wiring is deleted, and it is not behaviour proof.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import { i18n } from '$lib/i18n/i18n.svelte';
import { buildTaskCenter, type TaskCenterModel, type TaskCenterSources } from '$lib/task-center';
import type { DownloadJob } from '$lib/downloads';
import type { Operation } from '$lib/types';
import TaskCenter from './TaskCenter.svelte';

afterEach(() => {
	i18n.set('en');
});

const SCRUB: Operation = {
	kind: 'scrub',
	fs: 'tank',
	state: 'running',
	progress_percent: 42,
	detail: '42% — 1.2 GB scanned',
	control: 'cancel'
};

const DOWNLOAD_FAILED: DownloadJob = {
	id: 'd-1',
	url: 'https://example.org/gone.iso',
	directory: '/fs/tank/iso',
	filename: 'gone.iso',
	path: '/fs/tank/iso/gone.iso',
	filesystem: 'tank',
	state: 'failed',
	bytes_done: 0,
	bytes_total: null,
	error: 'origin returned 404',
	started_at: 1_800_000_000 - 900,
	finished_at: 1_800_000_000 - 800,
	cancel_requested: false
};

const DOWNLOAD_DONE: DownloadJob = {
	...DOWNLOAD_FAILED,
	id: 'd-2',
	filename: 'ok.iso',
	path: '/fs/tank/iso/ok.iso',
	state: 'done',
	error: null,
	finished_at: 1_800_000_000 - 100
};

function body(props: {
	model: TaskCenterModel;
	open?: boolean;
	loading?: boolean;
	onRefresh?: () => void;
}): string {
	return render(TaskCenter, { props }).body;
}

/**
 * Text of the trigger's count badge. Svelte's SSR output interleaves empty
 * `<!---->` markers around dynamic content, and the badge's own class list
 * contains `>` characters (`[&>svg]`), so the element is located by index
 * rather than by an attribute regex: the trigger badge is the first badge in the
 * document and the only one that is aria-hidden.
 */
function triggerBadge(html: string): string | null {
	const at = html.indexOf('data-slot="badge"');
	if (at < 0) return null;
	const marker = 'aria-hidden="true">';
	const open = html.indexOf(marker, at);
	if (open < 0) return null;
	const close = html.indexOf('</span>', open);
	if (close < 0) return null;
	return html.slice(open + marker.length, close).replace(/<!---->/g, '').trim();
}

function modelFrom(sources: TaskCenterSources) {
	return buildTaskCenter(sources);
}

const BUSY = modelFrom({
	operations: { data: [SCRUB] },
	downloads: { data: [DOWNLOAD_FAILED, DOWNLOAD_DONE] }
});

describe('the panel in English', () => {
	it('shows both sections, the row’s own data and its deep link', () => {
		const html = body({ model: BUSY, open: true, onRefresh: () => {} });
		expect(html).toContain('task-center-title');
		expect(html).toContain('Running');
		expect(html).toContain('Recently finished');
		// What the row concerns: the engine's kind label, the filesystem, the
		// percentage, and the link back to the page that owns it.
		expect(html).toContain('Scrub');
		expect(html).toContain('tank');
		expect(html).toContain('42%');
		expect(html).toContain('href="/operations"');
		// The finished rows carry an outcome and, for the failure, the reason.
		expect(html).toContain('Failed');
		expect(html).toContain('Done');
		expect(html).toContain('origin returned 404');
		expect(html).toContain('href="/downloads"');
	});

	it('is a dialog popover, not a fourth top-bar menu', () => {
		const html = body({ model: BUSY, open: true });
		expect(html).toContain('aria-haspopup="dialog"');
		expect(html).toContain('role="dialog"');
		expect(html).toContain('aria-expanded="true"');
		// Opening a menu would break `topbar-menu.test.ts`, which asserts the shell
		// has exactly three menus: this panel lists work, it does not command.
		expect(html).not.toContain('role="menu"');
		expect(html).not.toContain('aria-haspopup="menu"');
	});

	it('counts running work in the badge and flags a recent failure', () => {
		const html = body({ model: BUSY, open: true });
		// The count badge on the trigger shows the running total ...
		expect(triggerBadge(html)).toBe('1');
		// ... and the accessible name states both numbers, because the badge itself
		// is decorative.
		expect(html).toContain('aria-label="Task centre — 1 running, 1 failed"');
	});

	it('renders a "!" badge when nothing runs but something failed', () => {
		const html = body({ model: modelFrom({ downloads: { data: [DOWNLOAD_FAILED] } }), open: false });
		expect(triggerBadge(html)).toBe('!');
		expect(html).toContain('0 running, 1 failed');
	});

	it('says "nothing running" as information, not as an error', () => {
		const html = body({ model: modelFrom({}), open: true });
		expect(html).toContain('Nothing is running right now.');
		expect(html).toContain('No work has finished recently.');
		expect(html).not.toContain('href="/operations"');
	});

	it('explains a totally unreachable engine without looking broken', () => {
		const html = body({
			model: modelFrom({
				operations: { data: null, error: 'down' },
				backups: { data: null, error: 'down' },
				downloads: { data: null, error: 'down' },
				snapshots: { data: null, error: 'down' }
			}),
			open: true
		});
		expect(html).toContain('This panel is not broken');
		expect(html).toContain('Nothing is running right now.');
	});

	it('names the sources that did not answer, and still lists the live rows', () => {
		// The panel-level proof of source isolation: `downloads` failing must not
		// hide the scrub row that came from `operations`.
		const html = body({
			model: modelFrom({
				operations: { data: [SCRUB] },
				downloads: { data: null, error: 'unknown method downloads.list' }
			}),
			open: true
		});
		expect(html).toContain('No answer this round from Downloads.');
		expect(html).toContain('Scrub');
		expect(html).toContain('href="/operations"');
		expect(html).not.toContain('This panel is not broken');
	});

	it('folds the rows past the limit into "and N more"', () => {
		const operations = Array.from({ length: 6 }, (_, index) => ({
			...SCRUB,
			fs: `pool${index}`
		}));
		const html = body({ model: modelFrom({ operations: { data: operations } }), open: true });
		expect(html).toContain('and 2 more running');
		// The rows that are folded away are not rendered at all ...
		expect(html).not.toContain('pool4');
		expect(html).not.toContain('pool5');
		// ... but the badge still counts them, so the number never lies.
		expect(triggerBadge(html)).toBe('6');
	});

	it('renders no panel body while closed, but keeps the trigger and its count', () => {
		const html = body({ model: BUSY, open: false });
		expect(html).not.toContain('role="dialog"');
		expect(html).not.toContain('href="/operations"');
		expect(html).toContain('aria-expanded="false"');
		expect(triggerBadge(html)).toBe('1');
	});
});

describe('the panel in Simplified Chinese', () => {
	it('shows the Chinese shell strings, with the same row data', () => {
		i18n.set('zh-CN');
		const html = body({ model: BUSY, open: true, onRefresh: () => {} });
		expect(html).toContain('任务中心');
		expect(html).toContain('进行中');
		expect(html).toContain('最近完成');
		expect(html).toContain('失败');
		expect(html).toContain('42%');
		expect(html).toContain('href="/operations"');
		// Nothing English survives the switch.
		expect(html).not.toContain('Recently finished');
		expect(html).not.toContain('Nothing is running right now.');
		expect(html).toContain('aria-label="任务中心 —— 1 项进行中，1 项失败"');
	});

	it('translates the empty, partial and failure states too', () => {
		i18n.set('zh-CN');
		const empty = body({ model: modelFrom({}), open: true });
		expect(empty).toContain('当前没有正在进行的任务。');
		expect(empty).toContain('最近没有已完成的任务。');

		const partial = body({
			model: modelFrom({ operations: { data: [SCRUB] }, backups: { data: null, error: 'nope' } }),
			open: true
		});
		expect(partial).toContain('本轮未收到 备份 的响应');

		const down = body({
			model: modelFrom({ operations: { data: null, error: 'down' } }),
			open: true
		});
		expect(down).toContain('面板本身没有故障');
	});

	it('uses the Chinese list separator between unavailable source names', () => {
		i18n.set('zh-CN');
		const html = body({
			model: modelFrom({
				operations: { data: [SCRUB] },
				backups: { data: null, error: 'nope' },
				downloads: { data: null, error: 'nope' }
			}),
			open: true
		});
		expect(html).toContain('备份、下载');
	});
});

// ── structural guard ──────────────────────────────────────────────────────
//
// STRUCTURAL GUARD — not behaviour proof. Nothing below presses a key, moves
// focus, or measures a pixel; the node test environment has no DOM. These fail
// loudly when the panel's wiring is deleted or when it re-introduces debt the
// design-system ratchet exists to catch (a native control, a palette colour, a
// sub-12px size). The focus/Escape/outside-press behaviour and the mobile
// layout are verified in a real browser, not here.

describe('task centre source guards (structural, not behaviour)', () => {
	const COMPONENT = join(process.cwd(), 'src', 'lib', 'components', 'TaskCenter.svelte');
	const LAYOUT = join(process.cwd(), 'src', 'routes', '+layout.svelte');
	const source = readFileSync(COMPONENT, 'utf8');
	const layout = readFileSync(LAYOUT, 'utf8');

	it('uses the design-system primitives and no native control', () => {
		expect(source).toContain("from '$lib/components/ui/button'");
		expect(source).toContain("from '$lib/components/ui/badge'");
		expect(source).toContain("from '$lib/components/ui/card'");
		for (const native of ['<button', '<input', '<select', '<table']) {
			expect(source, `native ${native} was added`).not.toContain(native);
		}
	});

	it('adds no hard-coded palette class and no sub-12px font size', () => {
		// The same two expressions the design-system ratchet counts, applied to
		// this file alone so a regression here is attributed to this feature.
		expect(
			source.match(
				/(?:bg|text|border|ring|from|to|via)-(?:red|green|blue|yellow|amber|orange|purple|pink|indigo|teal|cyan|lime|emerald|rose|fuchsia|violet|sky|slate|gray|zinc|neutral|stone)-\d{2,3}/g
			) ?? []
		).toEqual([]);
		expect(
			source.match(/text-\[0\.(?:5|6|7)\d*rem\]|text-\[(?:9|10|11)px\]/g) ?? []
		).toEqual([]);
	});

	it('routes every user-visible string through the catalog', () => {
		const body = source
			.replace(/<script[\s\S]*?<\/script>/g, '')
			.replace(/<!--[\s\S]*?-->/g, '')
			.replace(/\/\*[\s\S]*?\*\//g, '');
		// No English sentence text node (the components.i18n guard's rule).
		expect([...body.matchAll(/>\s*([A-Z][a-z]+(?: [^\s<>{}]+){2,})\s*</g)].map((m) => m[1])).toEqual(
			[]
		);
		// No literal English attribute copy.
		const attributes = [
			...source.matchAll(/(?:aria-label|title|placeholder)="([A-Za-z][A-Za-z0-9 ,.'?!/()-]{3,})"/g)
		].map((match) => match[1]);
		expect(attributes).toEqual([]);
		expect(source).toContain('aria-label={triggerLabel}');
	});

	it('keeps the dismissal contract: Escape via the stack, outside press, focus back on the trigger', () => {
		// Escape is no longer this component's listener: it registers with the
		// shell's arbitrated stack, and the shell's one document-level listener
		// closes the topmost surface. dismiss-stack.test.ts guards the absence of
		// the peer listener; here we guard the registration and the focus-return
		// path the old Escape handler used to own.
		expect(source).toContain("pushSurface('task-center'");
		expect(source).toContain("popSurface('task-center')");
		expect(source).not.toContain("document.addEventListener('keydown'");
		expect(source).toContain('document.addEventListener(\'pointerdown\', onDocumentPointerDown, true)');
		expect(source).toContain('document.removeEventListener(\'pointerdown\', onDocumentPointerDown, true)');
		expect(source).toContain('trigger?.focus()');
		expect(source).toMatch(/\$effect\(\(\) => \{\s*if \(open\) \{/);
	});

	it('is mounted in the top bar beside the existing triggers, and nowhere else', () => {
		expect(layout).toContain("import TaskCenter from '$lib/components/TaskCenter.svelte';");
		// `$state<TaskCenterSources>` in the script also starts with `<TaskCenter`,
		// so match the element, not the generic.
		const mounted = layout.search(/<TaskCenter\s/);
		expect(mounted).toBeGreaterThan(-1);
		// The palette trigger is immediately above it in the right-hand cluster.
		const palette = layout.indexOf("i18n.t('palette.trigger')");
		expect(palette).toBeGreaterThan(-1);
		expect(mounted).toBeGreaterThan(palette);
	});

	it('rides the existing 20 s status poll instead of adding a poller', () => {
		// One interval drives both; a `setInterval(refreshTaskCenter…` would be the
		// second fast poller this feature must not add.
		expect(layout).not.toMatch(/setInterval\(\s*refreshTaskCenter/);
		const poll = layout.match(/const statusPoll = setInterval\(\(\) => \{([\s\S]*?)\}, 20_000\);/);
		expect(poll, 'the 20 s system.status poll is gone').toBeTruthy();
		expect(poll?.[1], 'the poll no longer refreshes the task centre').toContain(
			'refreshTaskCenter()'
		);
		expect(poll?.[1]).toContain('refreshSystemStatus()');
	});

	it('each source has its own slot, so one rejection cannot blank the panel', () => {
		// `Promise.all` would reject on the first failure; every source is fetched
		// through `fetchTaskSource`, which converts a rejection into that slot's
		// error.
		expect(layout).toContain('async function fetchTaskSource');
		expect(layout.match(/fetchTaskSource<Operation>/g) ?? []).toHaveLength(1);
		expect(layout.match(/fetchTaskSource<BackupJob>/g) ?? []).toHaveLength(1);
		expect(layout.match(/fetchTaskSource<DownloadJob>/g) ?? []).toHaveLength(1);
		expect(layout).toContain('fetchTaskRestores()');
	});
});
