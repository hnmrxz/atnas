/**
 * SSR assertions over the "needs attention" panel's markup.
 *
 * They prove that the right words, severities and links come out in both
 * locales, that a healthy machine reads as one calm sentence, and that a long
 * list folds. They cannot prove hover/focus or the poll — the ranking itself is
 * tested in `lib/attention.test.ts`, and the wiring is guarded structurally
 * below (it is read from the dashboard source, not executed).
 */

import { beforeEach, describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import { buildAttention, type AttentionSources } from '$lib/attention';
import { i18n } from '$lib/i18n/i18n.svelte';
import type { ActiveAlert, BackupScheduleEntry, DiskHealth, Filesystem } from '$lib/types';
import AttentionPanel from './attention-panel.svelte';

const NOW = Date.UTC(2026, 11, 11, 0, 0, 0) / 1000;

function daysAgo(days: number): string {
	return new Date((NOW - days * 86_400) * 1000).toISOString();
}

function disk(overrides: Partial<DiskHealth> = {}): DiskHealth {
	return {
		device: '/dev/sdb',
		model: 'WD40EFRX',
		serial: 'SN0001',
		firmware: '82.00A82',
		capacity_bytes: 4_000_787_030_016,
		temperature_c: 40,
		power_on_hours: 12_000,
		health_passed: true,
		smart_status: 'PASSED',
		rotational: true,
		attributes: [],
		...overrides
	};
}

function filesystem(overrides: Partial<Filesystem> = {}): Filesystem {
	return {
		name: 'pool1',
		uuid: 'uuid-pool1',
		devices: [],
		mount_point: '/fs/pool1',
		mounted: true,
		total_bytes: 1_000,
		used_bytes: 400,
		available_bytes: 600,
		options: {},
		...overrides
	} as Filesystem;
}

function scheduleEntry(verificationState: 'verified' | 'failed' | null): BackupScheduleEntry {
	return {
		profile_id: 'profile-1',
		profile_name: 'Nightly',
		schedule: '*-*-* 03:00:00',
		next_run_at: null,
		schedule_error: null,
		last_run: {
			timestamp: daysAgo(1),
			success: true,
			message: 'ok',
			duration_secs: 120,
			bytes_added: 1_000,
			files_new: 10,
			files_changed: 2,
			snapshot_id: 'snap-1',
			verification:
				verificationState === null
					? null
					: {
							verified_at: daysAgo(2),
							state: verificationState,
							sample: false,
							snapshot_id: 'snap-1',
							files_in_snapshot: 100,
							files_sampled: 100,
							files_compared: 100,
							files_matched: 96,
							files_mismatched: 4,
							bytes_verified: 1_000,
							summary: 'Compared 100 of 100 files; 4 did not match.'
						}
		}
	};
}

function alert(instance: string): ActiveAlert {
	return {
		rule_id: 'fs-usage-warn',
		rule_name: 'Filesystem usage warning',
		severity: 'warning',
		metric: 'fs_usage_percent',
		message: `pool1 usage at ${80 + instance.length}% (threshold: 80%)`,
		current_value: 83,
		threshold: 80,
		source: 'pool1',
		instance_id: instance,
		acknowledged: false,
		acknowledged_at: null,
		acknowledged_by: null
	};
}

function healthySources(): AttentionSources {
	return {
		backupVerification: { data: [scheduleEntry('verified')], error: null },
		operations: { data: [], error: null },
		disks: { data: [disk()], error: null },
		filesystems: { data: [filesystem()], error: null },
		certificates: { data: [], error: null },
		update: { data: [], error: null },
		alerts: { data: [], error: null }
	};
}

function panel(sources: AttentionSources): string {
	return render(AttentionPanel, {
		props: { model: buildAttention(sources, { now: NOW }) }
	}).body;
}

beforeEach(() => {
	i18n.set('en');
});

describe('a healthy machine', () => {
	test('reads as one calm sentence, not an empty box', () => {
		const body = panel(healthySources());

		expect(body).toContain('Needs attention');
		expect(body).toContain('Nothing needs your attention');
		// The claim is qualified by what was actually read.
		expect(body).toContain(
			'Checked: backups, scrubs, disks, filesystems, certificates, updates, alerts'
		);
		expect(body).not.toContain('Did not answer');
		expect(body).not.toContain('Critical:');
	});

	test('renders in Chinese once zh-CN is selected', () => {
		i18n.set('zh-CN');
		const body = panel(healthySources());

		expect(body).toContain('需要注意');
		expect(body).toContain('现在没有需要你处理的事情');
		expect(body).toContain('已检查：备份、巡检、磁盘、文件系统、证书、更新、告警');
		expect(body).not.toContain('Nothing needs your attention');
	});
});

describe('nothing has answered yet', () => {
	test('says it is still checking instead of claiming the machine is calm', () => {
		const body = panel({});

		expect(body).toContain('Checking the machine…');
		expect(body).not.toContain('Nothing needs your attention');
	});

	test('a source that did not answer is named, and the calm line is qualified', () => {
		const body = panel({ ...healthySources(), disks: { data: null, error: 'Permission denied' } });

		expect(body).toContain('No problems in the checks that answered');
		expect(body).toContain('Did not answer: disks');
		expect(body).not.toContain('Nothing needs your attention');
	});
});

describe('one critical item', () => {
	test('spells the severity out in text, not only in colour', () => {
		const body = panel({
			...healthySources(),
			backupVerification: { data: [scheduleEntry('failed')], error: null }
		});

		expect(body).toContain('Critical');
		expect(body).toContain('Critical: 1');
		expect(body).toContain('Backup verification failed: Nightly');
		// The engine's own verdict sentence, verbatim.
		expect(body).toContain('Compared 100 of 100 files; 4 did not match.');
	});

	test('links to the page that owns the problem, labelled with its sidebar name', () => {
		const body = panel({
			...healthySources(),
			filesystems: { data: [filesystem({ used_bytes: 900, available_bytes: 100 })], error: null }
		});

		expect(body).toContain('href="/filesystems"');
		expect(body).toContain('Filesystem pool1 is 90% full');
		expect(body).toContain('Warning');
		expect(body).toContain('Warning: 1');
		// The row's link text is the page name from the sidebar's own catalog key.
		expect(body).toContain('Filesystems');
	});

	test('renders in Chinese once zh-CN is selected', () => {
		i18n.set('zh-CN');
		const body = panel({
			...healthySources(),
			backupVerification: { data: [scheduleEntry('failed')], error: null }
		});

		expect(body).toContain('严重');
		expect(body).toContain('严重：1');
		expect(body).toContain('备份校验失败：Nightly');
		expect(body).toContain('备份');
		expect(body).not.toContain('Backup verification failed');
	});
});

describe('many items', () => {
	test('shows five rows and folds the rest into "and N more"', () => {
		const body = panel({
			...healthySources(),
			alerts: { data: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(alert), error: null }
		});

		expect(body.match(/<li>/g)).toHaveLength(5);
		expect(body).toContain('and 3 more');
		// The counts describe the whole list, not the visible page of it.
		expect(body).toContain('Warning: 8');
	});

	test('the folded count is translated', () => {
		i18n.set('zh-CN');
		const body = panel({
			...healthySources(),
			alerts: { data: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(alert), error: null }
		});

		expect(body.match(/<li>/g)).toHaveLength(5);
		expect(body).toContain('还有 2 项');
	});

	test('each severity reads differently in text', () => {
		const body = panel({
			...healthySources(),
			backupVerification: { data: [scheduleEntry('failed')], error: null },
			filesystems: { data: [filesystem({ used_bytes: 900, available_bytes: 100 })], error: null },
			alerts: { data: [], error: null },
			update: { data: [], error: null }
		});
		// A critical and a warning are on screen, and both words are present.
		expect(body).toContain('>Critical<');
		expect(body).toContain('>Warning<');
	});
});

// ── structural guards ──────────────────────────────────────────────────────
//
// These read sources rather than run them: they keep the wiring from regressing
// (a panel moved inside the grid, or one fed by a second poller) without
// pretending to prove pointer behaviour in a DOM-less test environment.

describe('dashboard wiring', () => {
	const page = readFileSync(join(process.cwd(), 'src', 'routes', '+page.svelte'), 'utf8');
	const panelSource = readFileSync(join(process.cwd(), 'src', 'lib', 'components', 'dashboard', 'attention-panel.svelte'), 'utf8');

	test('the panel is mounted above the widget grid, not inside it', () => {
		const attentionPanel = page.indexOf('<AttentionPanel');
		const grid = page.indexOf('role="group" aria-label={i18n.t(\'dashboard.grid\')}');

		expect(attentionPanel).toBeGreaterThan(-1);
		expect(grid).toBeGreaterThan(-1);
		// Above the grid and never a grid child: drag/reorder, keyboard moves,
		// density and per-view widget preferences cannot touch it.
		expect(attentionPanel).toBeLessThan(grid);
		expect(page.slice(attentionPanel, grid)).not.toContain('data-dashboard-widget');
	});

	test('it outranks the first-run checklist', () => {
		expect(page.indexOf('<AttentionPanel')).toBeLessThan(page.indexOf('<FirstRunChecklist'));
	});

	test('it is fed by the dashboard\'s own poll rather than a poller of its own', () => {
		expect(page).toContain('buildAttention(');
		expect(page).toContain('loadAttentionSources()');
		// The sources ride the existing 15 s / 60 s refresh, not a new interval.
		expect(page).not.toContain('setInterval(refreshAttention');
		expect(page).toContain('setInterval(refreshVisibleData, 15_000)');
	});

	test('the release check is the shell\'s snapshot, not a second RPC', () => {
		expect(page).toContain('getReleaseUpdateSnapshot()');
		expect(page).toContain('RELEASE_UPDATE_CHANGED_EVENT');
		expect(page).not.toContain('system.update.check');
	});

	test('the panel uses no native table, select or button', () => {
		expect(panelSource).not.toContain('<table');
		expect(panelSource).not.toContain('<select');
		expect(panelSource).not.toContain('<button');
		expect(panelSource).toContain('Badge');
		expect(panelSource).toContain('Card');
	});

	test('the CSS class names the panel uses are hard-coded only through theme tokens', () => {
		// A palette class here would move the design-system ratchet; the severity
		// colours must come from `destructive` / `chart-4` / `muted-foreground`.
		// Comments are stripped first: the file's own note about *not* using an
		// amber palette class would otherwise match this guard.
		const code = panelSource
			.replace(/<!--[\s\S]*?-->/g, '')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, '');
		expect(code).not.toMatch(
			/(?:bg|text|border|ring)-(?:red|green|blue|yellow|amber|orange|purple|pink|indigo|teal|cyan|lime|emerald|rose|fuchsia|violet|sky|slate|gray|zinc|neutral|stone)-\d{2,3}/
		);
		expect(code).toContain('text-chart-4');
		expect(code).toContain('text-destructive-foreground');
	});
});
