/**
 * Install-affordance state: the parts that decide whether the shell offers
 * "Install app", tested as pure functions (already installed, dismissed,
 * available) plus the persistence that makes a dismissal stick.
 */

import { describe, expect, it, vi } from 'vitest';
import {
	INSTALL_DISMISSED_KEY,
	canInstallFromMenu,
	installState,
	isStandaloneDisplayMode,
	persistInstallDismissed,
	readInstallDismissed,
	showInstallBanner
} from './install-prompt';

const fresh = { standalone: false, promptAvailable: false, dismissed: false };

describe('installState', () => {
	it('is installed when the shell already runs standalone', () => {
		expect(installState({ ...fresh, standalone: true })).toBe('installed');
	});

	it('stays installed even if a stale deferred prompt is still in memory', () => {
		expect(installState({ standalone: true, promptAvailable: true, dismissed: false })).toBe(
			'installed'
		);
	});

	it('is dismissed once the operator said "not now"', () => {
		expect(installState({ ...fresh, dismissed: true })).toBe('dismissed');
	});

	it('does not let a re-fired prompt undo a dismissal', () => {
		// Chromium can fire beforeinstallprompt again on a later visit; the
		// persisted dismissal must win, or the banner becomes a nag.
		expect(installState({ standalone: false, promptAvailable: true, dismissed: true })).toBe(
			'dismissed'
		);
	});

	it('is available while we hold the deferred prompt', () => {
		expect(installState({ ...fresh, promptAvailable: true })).toBe('available');
	});

	it('is unavailable with no prompt and no installation', () => {
		expect(installState(fresh)).toBe('unavailable');
	});
});

describe('affordance surfaces', () => {
	it('only offers the banner when installation is actually possible now', () => {
		expect(showInstallBanner('available')).toBe(true);
		for (const state of ['installed', 'dismissed', 'unavailable'] as const) {
			expect(showInstallBanner(state)).toBe(false);
		}
	});

	it('keeps the Help entry reachable after a dismissal, but not when installed', () => {
		// A dismissal silences the banner (the nag); it must not strand someone
		// who later wants the app, so the passive Help entry stays.
		expect(canInstallFromMenu('available')).toBe(true);
		expect(canInstallFromMenu('dismissed')).toBe(true);
		expect(canInstallFromMenu('installed')).toBe(false);
		expect(canInstallFromMenu('unavailable')).toBe(false);
	});
});

describe('dismissal persistence', () => {
	it('uses a per-browser key that cannot collide with the locale choice', () => {
		expect(INSTALL_DISMISSED_KEY).toBe('atnas:install_prompt_dismissed');
	});

	it('reads back only an explicit dismissal', () => {
		expect(readInstallDismissed(null)).toBe(false);
		expect(readInstallDismissed(undefined)).toBe(false);
		expect(readInstallDismissed({ getItem: () => '1', setItem: () => {} })).toBe(true);
		expect(readInstallDismissed({ getItem: () => '0', setItem: () => {} })).toBe(false);
		expect(readInstallDismissed({ getItem: () => null, setItem: () => {} })).toBe(false);
	});

	it('writes the dismissal under the documented key', () => {
		const setItem = vi.fn();
		persistInstallDismissed({ getItem: () => null, setItem });
		expect(setItem).toHaveBeenCalledWith(INSTALL_DISMISSED_KEY, '1');
	});

	it('survives storage that throws (private mode, blocked cookies)', () => {
		// A UI must still render, and a click must not throw, when localStorage is
		// unavailable. Both directions degrade to "not dismissed".
		const hostile = {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('blocked');
			}
		};
		expect(readInstallDismissed(hostile)).toBe(false);
		expect(() => persistInstallDismissed(hostile)).not.toThrow();
	});
});

describe('isStandaloneDisplayMode', () => {
	it('trusts the Chromium display-mode media query', () => {
		expect(isStandaloneDisplayMode(true, undefined)).toBe(true);
	});

	it("trusts iOS's navigator.standalone, which the media query does not cover", () => {
		expect(isStandaloneDisplayMode(false, true)).toBe(true);
		expect(isStandaloneDisplayMode(false, 'true')).toBe(false);
		expect(isStandaloneDisplayMode(false, undefined)).toBe(false);
	});
});
