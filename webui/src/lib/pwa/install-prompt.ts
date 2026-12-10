/**
 * Install-affordance state for the ATNAS PWA.
 *
 * The browser only hands out an install prompt once (`beforeinstallprompt`), on
 * its own schedule, and only when the app is installable. Whether the shell
 * shows an "Install" affordance is therefore a decision over three facts that
 * arrive independently: the display mode, the deferred event, and the
 * operator's earlier dismissal. That decision is a pure function so it can be
 * tested without a browser — the alternative is a UI nobody can exercise in CI.
 */

/** Everything the install affordance cares about. */
export type InstallState =
	/** Already running in its own window (installed, or launched standalone). */
	| 'installed'
	/** The operator said "not now"; the banner stays away for this browser. */
	| 'dismissed'
	/** Installable right now: the browser fired `beforeinstallprompt` and we hold it. */
	| 'available'
	/** No prompt (Firefox/Safari desktop, insecure context, or already handled). */
	| 'unavailable';

/** The raw signals, one per fact, in the order that decides the outcome. */
export interface InstallSignals {
	/** `(display-mode: standalone)` matches, or iOS's `navigator.standalone`. */
	standalone: boolean;
	/** We still hold a deferred `beforeinstallprompt` event. */
	promptAvailable: boolean;
	/** A previous offer was dismissed on this browser (persisted). */
	dismissed: boolean;
}

/**
 * Resolve the affordance state.
 *
 * Precedence matters: an installed app must never be offered installation again
 * (even if a stale deferred prompt is still in memory), and a dismissal must not
 * be undone by the browser re-firing the prompt on a later visit.
 */
export function installState(signals: InstallSignals): InstallState {
	if (signals.standalone) return 'installed';
	if (signals.dismissed) return 'dismissed';
	if (signals.promptAvailable) return 'available';
	return 'unavailable';
}

/**
 * Whether a deferred prompt is worth keeping an eye on for the Help menu: the
 * banner is suppressed after a dismissal, but a manual "Install app" entry in
 * Help stays reachable, so a dismissal never strands the operator.
 */
export function canInstallFromMenu(state: InstallState): boolean {
	return state === 'available' || state === 'dismissed';
}

/** Whether the dismissible banner should be on screen. */
export function showInstallBanner(state: InstallState): boolean {
	return state === 'available';
}

/** `localStorage` key for the dismissal. Per browser, like the locale choice. */
export const INSTALL_DISMISSED_KEY = 'atnas:install_prompt_dismissed';

/** The part of `Storage` this module uses, so tests can pass a stub. */
interface KeyValueStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

/**
 * Read the persisted dismissal. Storage can throw (private mode, blocked
 * cookies), and a UI must still render, so any failure reads as "not dismissed".
 */
export function readInstallDismissed(storage: KeyValueStore | null | undefined): boolean {
	if (!storage) return false;
	try {
		return storage.getItem(INSTALL_DISMISSED_KEY) === '1';
	} catch {
		return false;
	}
}

/** Persist a dismissal. A storage failure must not throw into the click handler. */
export function persistInstallDismissed(storage: KeyValueStore | null | undefined): void {
	if (!storage) return;
	try {
		storage.setItem(INSTALL_DISMISSED_KEY, '1');
	} catch {
		/* non-fatal: the banner reappears on the next visit */
	}
}

/**
 * Chrome's `BeforeInstallPromptEvent`, which is not in the DOM lib.
 * `prompt()` may only be called once per event.
 */
export interface InstallPromptEvent extends Event {
	prompt(): Promise<void>;
	userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

/**
 * Standalone detection. Two signals because iOS Safari exposes none of the
 * media query's Chromium behaviour reliably: `navigator.standalone` is its own.
 */
export function isStandaloneDisplayMode(mediaMatches: boolean, navigatorStandalone: unknown): boolean {
	return mediaMatches || navigatorStandalone === true;
}
