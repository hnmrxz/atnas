import { beforeEach, describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import { i18n } from '$lib/i18n/i18n.svelte';
import FirstRunChecklist from './first-run-checklist.svelte';

// SSR assertions over the card's markup. They prove that the right rows, labels
// and links are emitted in both locales, and that the card renders nothing when
// it has no observed work to show. They cannot prove the probe, the dismissal
// click or the drag/keyboard neutrality — those live in `lib/first-run.test.ts`
// (the step model) and in a browser.

beforeEach(() => {
	i18n.set('en');
});

function card(props: { hasFilesystem: boolean | null; hasBackupSchedule?: boolean | null; dismissed?: boolean }): string {
	return render(FirstRunChecklist, { props: { ...props, onDismiss: () => {} } }).body;
}

describe('FirstRunChecklist on a new install', () => {
	test('lists all three steps with a link to the page that performs each', () => {
		const body = card({ hasFilesystem: false });

		expect(body).toContain('Get started with ATNAS');
		expect(body).toContain('0 of 3 steps done');
		expect(body).toContain('Create a filesystem');
		expect(body).toContain('Create a share');
		expect(body).toContain('Schedule your first backup');

		expect(body).toContain('href="/filesystems?create"');
		expect(body).toContain('href="/sharing#smb"');
		expect(body).toContain('href="/backups"');
	});

	test('every row states its own done/not-done status in text, not only in colour', () => {
		const body = card({ hasFilesystem: false });

		expect(body.match(/Not done yet/g)?.length).toBe(3);
		expect(body).toContain('aria-label="Dismiss checklist"');
	});

	test('a done step loses its action link and says so', () => {
		const body = card({ hasFilesystem: false, hasBackupSchedule: true });

		// Exactly one row is marked done, in text (not only by the tick icon).
		expect(body.match(/>Done</g)?.length).toBe(1);
		expect(body).toContain('1 of 3 steps done');
		// Only the two unfinished steps keep an action.
		expect(body.match(/<a href=/g)?.length).toBe(2);
	});

	test('renders Chinese copy once zh-CN is selected', () => {
		i18n.set('zh-CN');
		const body = card({ hasFilesystem: false });

		expect(body).toContain('开始使用 ATNAS');
		expect(body).toContain('已完成 0/3 步');
		expect(body).toContain('创建文件系统');
		expect(body).toContain('创建共享');
		expect(body).toContain('安排第一次备份');
		expect(body).toContain('尚未完成');
		expect(body).not.toContain('Get started with ATNAS');
	});
});

describe('FirstRunChecklist hides itself', () => {
	test('renders nothing when dismissed', () => {
		const body = card({ hasFilesystem: false, dismissed: true });

		expect(body).not.toContain('Get started with ATNAS');
		expect(body).not.toContain('Create a filesystem');
	});

	test('renders nothing when the only missing fact is unobserved', () => {
		// Filesystem and backup are observed; the share probe has not answered.
		// Without an observed gap the card must stay away rather than guess.
		const body = card({ hasFilesystem: true, hasBackupSchedule: true });

		expect(body).not.toContain('Get started with ATNAS');
	});

	test('renders nothing before fs.list has answered', () => {
		const body = card({ hasFilesystem: null });

		expect(body).not.toContain('Get started with ATNAS');
	});
});

// Structural guards, NOT behaviour proof: they read the dashboard source to keep
// the wiring from regressing. That the card actually resists drag/reorder, keeps
// focus after dismissal and hides once the probe says "done" needs a browser.
describe('dashboard wiring', () => {
	const page = readFileSync(join(process.cwd(), 'src', 'routes', '+page.svelte'), 'utf8');

	test('the card is mounted above the widget grid, not inside it', () => {
		const checklist = page.indexOf('<FirstRunChecklist');
		const grid = page.indexOf('role="group" aria-label={i18n.t(\'dashboard.grid\')}');

		expect(checklist).toBeGreaterThan(-1);
		expect(grid).toBeGreaterThan(-1);
		// Above the grid and never a grid child, so drag/reorder, keyboard moves,
		// density and per-view widget preferences cannot touch it.
		expect(checklist).toBeLessThan(grid);
		expect(page.slice(checklist, grid)).not.toContain('data-dashboard-widget');
	});

	test('it is fed the dashboard\'s own data rather than a new poll', () => {
		expect(page).toContain('hasFilesystem={filesystemsLoaded ? filesystems.length > 0 : null}');
		expect(page).toContain('hasBackupSchedule={scheduleEntries === null ? null : scheduleEntries.length > 0}');
	});

	test('dismissal is persisted through the shared nasty: key helper', () => {
		expect(page).toContain('writeFirstRunDismissed(firstRunStorage)');
		expect(page).toContain('readFirstRunDismissed(firstRunStorage)');
	});
});
