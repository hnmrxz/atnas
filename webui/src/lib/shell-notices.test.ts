/**
 * The shell notice inventory, and the two renderings that must agree with it.
 *
 * The desktop renders the notices as one compact indicator, the classic shell
 * renders them as inline rows. Those are two markups for one list of facts, so
 * the risk is drift: a notice added to one rendering and not the other. The
 * inventory is pure and tested here; the source guard at the bottom reads
 * `+layout.svelte` (the classic rows) and the desktop indicator, and fails when an
 * id exists in one place only.
 *
 * What this file CANNOT prove: that the chip opens the panel, that a dismissal is
 * persisted (the layout owns the flags), or that the panel paints above the top
 * bar. Those are browser claims; the desktop gate and the screenshots cover them.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	SHELL_NOTICES_CONTEXT,
	shellNoticeTone,
	shellNoticeViews,
	type ShellNoticeId,
	type ShellNoticeInput
} from './shell-notices';
import { catalogs } from './i18n/catalogs';

/** A quiet install: none of the facts that raise a notice is true. */
const QUIET: ShellNoticeInput = {
	install: false,
	update: false,
	sshPasswordAuth: false,
	recoveryBackupMissing: false,
	bootFailures: 0
};

const EVERY: ShellNoticeInput = {
	install: true,
	update: true,
	sshPasswordAuth: true,
	recoveryBackupMissing: true,
	bootFailures: 3
};

/** The ids in the order the shell has always shown them. */
const ORDER: ShellNoticeId[] = [
	'install',
	'update',
	'ssh-password-auth',
	'recovery-backup',
	'boot-errors'
];

describe('the notice inventory', () => {
	it('raises nothing on a healthy install', () => {
		expect(shellNoticeViews(QUIET)).toEqual([]);
	});

	it('raises every notice in the shell order when every fact is set', () => {
		expect(shellNoticeViews(EVERY).map((view) => view.id)).toEqual(ORDER);
	});

	it('keeps the security and data-safety notices in the warning tone, and PWA chrome in info', () => {
		const views = shellNoticeViews(EVERY);
		const toneOf = (id: ShellNoticeId) => views.find((view) => view.id === id)?.tone;
		expect(toneOf('ssh-password-auth')).toBe('warning');
		expect(toneOf('recovery-backup')).toBe('warning');
		expect(toneOf('boot-errors')).toBe('warning');
		expect(toneOf('install')).toBe('info');
		expect(toneOf('update')).toBe('info');
	});

	it('carries the count of failed boot phases, not a pre-formatted sentence', () => {
		const boot = shellNoticeViews({ ...QUIET, bootFailures: 3 }).find(
			(view) => view.id === 'boot-errors'
		);
		expect(boot?.textKey).toBe('banner.bootPhasesFailed');
		expect(boot?.textParams).toEqual({ count: 3 });
	});

	it('offers an action only where the notice has a way to fix itself', () => {
		const views = shellNoticeViews(EVERY);
		// A failed boot phase can only be dismissed (the fix is in Logs, which the
		// operator opens deliberately); SSL/backup/PWA notices have their own action.
		expect(views.find((view) => view.id === 'boot-errors')?.actionKey).toBeUndefined();
		expect(views.find((view) => view.id === 'ssh-password-auth')?.actionKey).toBe(
			'banner.configureSsh'
		);
	});

	it('is dismissible except for the waiting-build notice', () => {
		const views = shellNoticeViews(EVERY);
		// A stale service worker keeps serving this tab until it reloads, so "not
		// now" would be a dead control there. Everything else can be silenced.
		expect(views.filter((view) => !view.dismissible).map((view) => view.id)).toEqual(['update']);
		for (const view of views.filter((candidate) => candidate.dismissible)) {
			expect(view.dismissKey.length).toBeGreaterThan(0);
		}
	});

	it('summarises the group as a warning when any member is one', () => {
		expect(shellNoticeTone(shellNoticeViews({ ...QUIET, install: true }))).toBe('info');
		expect(
			shellNoticeTone(shellNoticeViews({ ...QUIET, install: true, sshPasswordAuth: true }))
		).toBe('warning');
		expect(shellNoticeTone([])).toBe('info');
	});

	it('names only catalog keys that exist in both locales', () => {
		for (const view of shellNoticeViews(EVERY)) {
			for (const key of [view.textKey, view.actionKey, view.dismissKey]) {
				if (!key) continue;
				expect(catalogs.en[key], `en is missing ${key}`).toBeTruthy();
				expect(catalogs['zh-CN'][key], `zh-CN is missing ${key}`).toBeTruthy();
			}
		}
	});

	it('publishes one context key for the shell to provide and the desktop to read', () => {
		expect(SHELL_NOTICES_CONTEXT).toBe('atnas:shell-notices');
	});
});

describe('the two renderings of the inventory cannot drift (source guard)', () => {
	const LAYOUT = join(process.cwd(), 'src', 'routes', '+layout.svelte');
	/** The ids `+layout.svelte` renders as inline rows (comments stripped: the
	 * docblock prints `data-shell-notice="<id>"` as prose). */
	const classicIds = (): string[] => {
		const source = readFileSync(LAYOUT, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
		return [...source.matchAll(/data-shell-notice="([^"]+)"/g)].map((match) => match[1]);
	};

	it('every inventory id has an inline row in the classic shell', () => {
		const rendered = classicIds();
		expect(new Set(rendered)).toEqual(new Set(ORDER));
		expect(rendered).toHaveLength(ORDER.length);
	});

	it('the layout is the one place that provides the context', () => {
		const source = readFileSync(LAYOUT, 'utf8');
		expect(source).toContain('setContext(SHELL_NOTICES_CONTEXT');
		// The desktop used to be handed the floating column; it is not any more.
		expect(source).not.toContain('shellNotices(true)');
		// And the classic rows still render (the desktop treatment must not regress
		// them): the snippet still exists and is still called for non-desktop pages.
		expect(source).toContain('{@render shellNotices()}');
	});

	it('the desktop mounts the compact indicator instead of the rows', () => {
		// The top bar moved into DesktopWorkspace (P0 of the consolidation plan);
		// the phone branch keeps its own indicator, so both files are checked.
		const page = readFileSync(join(process.cwd(), 'src', 'routes', 'desktop', '+page.svelte'), 'utf8');
		const workspace = readFileSync(
			join(process.cwd(), 'src', 'lib', 'components', 'desktop', 'DesktopWorkspace.svelte'),
			'utf8'
		);
		expect(workspace).toContain('<DesktopNoticeCenter');
		expect(workspace).toContain('data-desktop-topbar');
		// The phone branch's indicator is the same inventory, from the page.
		expect(page).toContain('<DesktopNoticeCenter');
	});
});
