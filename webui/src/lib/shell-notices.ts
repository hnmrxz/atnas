/**
 * The shell's persistent notices, as DATA.
 *
 * `+layout.svelte` owns the notice state (it is the component that polls
 * `system.ssh.status`, `backup.profile.list`, the boot status and the PWA
 * lifecycle), and it renders the notice ROWS inline on every classic page. The
 * desktop surface must not paint those rows over the workspace (they floated
 * above the wallpaper as two amber cards, competing with the dock), so the
 * desktop renders the same notices as one compact indicator that opens a panel.
 *
 * This module is the single description of "which notices exist", so the two
 * renderings cannot drift: the inventory is unit-tested here, and the layout's
 * inline rows carry `data-shell-notice="<id>"` so a source guard can prove every
 * id in this list still has a row and vice versa.
 *
 * Pure, DOM-free and rune-free: no i18n import, no Svelte. It returns catalog
 * KEYS, not sentences, because a notice is copy that must exist in both locales
 * (the catalogs test would otherwise not see these strings at all).
 */

/** Everything the shell can raise as a persistent notice. */
export type ShellNoticeId =
	| 'install'
	| 'update'
	| 'ssh-password-auth'
	| 'recovery-backup'
	| 'boot-errors';

/** The facts the notices are derived from (all of them live in `+layout.svelte`). */
export interface ShellNoticeInput {
	/** A PWA install prompt is available and the operator has not dismissed it. */
	install: boolean;
	/** A service-worker update is waiting. */
	update: boolean;
	/** `system.ssh.status` reports password authentication enabled (security notice). */
	sshPasswordAuth: boolean;
	/** No enabled, initialised backup covers the recovery sources (data-safety notice). */
	recoveryBackupMissing: boolean;
	/** Boot phases that did not complete cleanly (0 when the boot was clean). */
	bootFailures: number;
}

/** One notice, as both renderings consume it. */
export interface ShellNoticeView {
	id: ShellNoticeId;
	/** `warning` notices are the persistent ones; `info` is shell chrome (PWA). */
	tone: 'info' | 'warning';
	/** Catalog key of the sentence. */
	textKey: string;
	/** Interpolation values for `textKey`, if it has placeholders. */
	textParams?: Record<string, string | number>;
	/** Catalog key of the action's label, when the notice has a way to fix itself. */
	actionKey?: string;
	/**
	 * Can this notice be dismissed?
	 *
	 * False only for `update`: the stale build keeps serving this tab until it
	 * reloads, so "not now" would be a lie — the panel offers the reload and
	 * nothing else. Every other notice is dismissible, and the dismissal is
	 * persisted per id by the layout.
	 */
	dismissible: boolean;
	/** Catalog key of the dismiss label. */
	dismissKey: string;
}

/**
 * The notices, in the order the shell has always shown them:
 * install → update → SSH password auth → recovery backup → boot errors.
 *
 * An absent fact contributes nothing, so the list is empty on a healthy,
 * fully-configured, non-PWA install — the common case.
 */
export function shellNoticeViews(input: ShellNoticeInput): ShellNoticeView[] {
	const views: ShellNoticeView[] = [];
	if (input.install) {
		views.push({
			id: 'install',
			tone: 'info',
			textKey: 'pwa.installBanner',
			actionKey: 'pwa.install',
			dismissible: true,
			dismissKey: 'pwa.notNow'
		});
	}
	if (input.update) {
		views.push({
			id: 'update',
			tone: 'info',
			textKey: 'pwa.updateReady',
			actionKey: 'common.reload',
			dismissible: false,
			dismissKey: 'common.close'
		});
	}
	if (input.sshPasswordAuth) {
		views.push({
			id: 'ssh-password-auth',
			tone: 'warning',
			textKey: 'banner.sshPasswordAuth',
			actionKey: 'banner.configureSsh',
			dismissible: true,
			dismissKey: 'banner.dismiss'
		});
	}
	if (input.recoveryBackupMissing) {
		views.push({
			id: 'recovery-backup',
			tone: 'warning',
			textKey: 'banner.noRecoveryBackup',
			actionKey: 'banner.createRecoveryBackup',
			dismissible: true,
			dismissKey: 'banner.dismiss'
		});
	}
	if (input.bootFailures > 0) {
		views.push({
			id: 'boot-errors',
			tone: 'warning',
			textKey: 'banner.bootPhasesFailed',
			textParams: { count: input.bootFailures },
			dismissible: true,
			dismissKey: 'banner.dismiss'
		});
	}
	return views;
}

/** The tone a group of notices is shown as: one warning is enough to warn. */
export function shellNoticeTone(views: readonly ShellNoticeView[]): 'info' | 'warning' {
	return views.some((view) => view.tone === 'warning') ? 'warning' : 'info';
}

/**
 * What the desktop's compact indicator consumes: the live list plus the two
 * actions a notice can offer. Provided by `+layout.svelte` through
 * `SHELL_NOTICES_CONTEXT`, so the desktop never re-fetches a notice's source.
 */
export interface ShellNoticesContext {
	/** Live: re-read on every render (the layout's getters stay reactive). */
	readonly views: ShellNoticeView[];
	/** Run the notice's own fix (goto, install prompt, reload). */
	act: (id: ShellNoticeId) => void;
	/** Dismiss ONE notice (persisted per id by the layout, as before). */
	dismiss: (id: ShellNoticeId) => void;
}

/** Context key. A string, so the type lives in one place. */
export const SHELL_NOTICES_CONTEXT = 'atnas:shell-notices';
