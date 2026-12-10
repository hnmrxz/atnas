import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import SchedulerPage from '../routes/scheduler/+page.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import { canMutatePage, PAGE_POLICY } from './permissions';

// Server-side rendering of `/scheduler`.
//
// What this CAN prove: the page mounts in both locales with only translated copy,
// it exposes exactly the RPC methods the engine registers, the schedule grammar
// is explained on the page, and the role gate is the policy the navigation uses.
//
// What this CANNOT prove, and a browser is still needed for: that the create
// dialog opens, that "Run now" moves the outcome badge, that the typed-name delete
// confirmation actually gates the delete call, and that the 15 s refresh stops on
// unmount.

const PAGE = join(process.cwd(), 'src', 'routes', 'scheduler', '+page.svelte');

beforeEach(() => {
	i18n.set('en');
});

function page(): string {
	return render(SchedulerPage).body;
}

describe('scheduler page: first paint, both locales', () => {
	it('renders its heading, the grammar hint and a loading state in English', () => {
		const body = page();
		expect(body).toContain('<h1');
		expect(body).toContain('Scheduler');
		expect(body).toContain('Scheduled maintenance');
		expect(body).toContain('UTC schedules only');
		expect(body).toContain('New task');
		expect(body).toContain('Refresh');
		// The list is a claim about engine state: at first paint we only know that
		// `scheduler.list` has not answered yet.
		expect(body).toContain('Loading scheduled tasks');
		expect(body).toContain('aria-busy');
	});

	it('renders the same page in Chinese without leaving English copy behind', () => {
		i18n.set('zh-CN');
		const body = page();
		expect(body).toContain('计划任务');
		expect(body).toContain('定期维护');
		expect(body).toContain('新建任务');
		expect(body).toContain('正在加载计划任务');
		for (const english of [
			'New task',
			'Loading scheduled tasks',
			'Scheduled maintenance',
			'UTC schedules only'
		]) {
			expect(body, `zh-CN still renders "${english}"`).not.toContain(english);
		}
	});

	it('never invents a task row before the first RPC answer', () => {
		const body = page();
		for (const label of ['Run now', 'History', 'Delete', 'Pause']) {
			expect(body, `no task row should render "${label}"`).not.toContain(`>${label}<`);
		}
	});
});

describe('scheduler page: wiring', () => {
	const source = readFileSync(PAGE, 'utf8');

	it('calls exactly the methods the engine registers', () => {
		for (const method of [
			'scheduler.list',
			'scheduler.create',
			'scheduler.update',
			'scheduler.delete',
			'scheduler.run',
			'scheduler.runs'
		]) {
			expect(source, method).toContain(`'${method}'`);
		}
	});

	it('explains the schedule grammar in the create/edit dialog', () => {
		// The dialog must state the grammar, not just show a free-text field an
		// operator has to guess at.
		expect(source).toContain("i18n.t('scheduler.scheduleHint')");
		expect(source).toContain("i18n.t('scheduler.grammarShort')");
		expect(catalogs.en['scheduler.scheduleHint']).toContain('every <N>m');
		expect(catalogs.en['scheduler.scheduleHint']).toContain('daily HH:MM');
		expect(catalogs.en['scheduler.scheduleHint']).toContain('weekly');
	});

	it('gates every mutation on the same policy the navigation uses', () => {
		expect(source).toContain('canMutatePage(');
		expect(source).toContain('mutationDeniedReason(');
		expect(PAGE_POLICY.scheduler).toEqual({
			minRole: 'readonly',
			mutateRole: 'operator',
			unscopedMutation: true
		});
		// A read-only account opens the page and reads the task list...
		expect(canMutatePage('readonly', 'scheduler')).toBe(false);
		expect(canMutatePage('operator', 'scheduler')).toBe(true);
		expect(canMutatePage('admin', 'scheduler')).toBe(true);
		// ...but a filesystem-scoped session may not mutate: the engine refuses
		// every scheduler method to a scoped session.
		expect(canMutatePage('admin', 'scheduler', true)).toBe(false);
		expect(canMutatePage('operator', 'scheduler', true)).toBe(false);
	});

	it('confirms a delete with a typed task name', () => {
		expect(source).toContain('confirmDangerous(');
		expect(source).toContain("i18n.t('scheduler.deleteConfirmTitle')");
	});

	it('routes all copy through the catalog', () => {
		expect(source).toContain("i18n.t('scheduler.");
		for (const key of Object.keys(catalogs.en).filter((key) => key.startsWith('scheduler.'))) {
			expect(catalogs['zh-CN'][key], key).toBeTruthy();
		}
	});
});
