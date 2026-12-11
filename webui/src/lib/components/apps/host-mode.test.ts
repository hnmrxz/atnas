/**
 * The host-precedence table (DESKTOP.md R2 C4).
 *
 * The defect these pin: the desktop registry hosts the `/apps` ROUTE ADAPTER
 * inside a window frame, so in window mode BOTH channels are present — the
 * adapter's route host as a prop, and the frame's `AppHostContext` as context.
 * Taking the prop first made every window report `windowId: null` and
 * `active: true` forever, which silently disabled the C8 polling gate and every
 * window action. vitest has no DOM, so the decision is a pure function and this
 * is where the precedence is nailed down.
 */
import { describe, expect, it } from 'vitest';
import type { AppHostContext } from '$lib/components/desktop/context';
import { routeHost } from '$lib/components/desktop/context';
import { isWindowHost, pickAppHost } from './host-mode';

function windowHost(windowId = 'dw:apps:1', active = false): AppHostContext {
	return {
		windowId,
		initial: {},
		active,
		minimized: false,
		openWindow: () => null,
		closeWindow: () => {},
		setTitle: () => {},
		refresh: () => {}
	};
}

describe('isWindowHost', () => {
	it('treats a null context as route mode', () => {
		expect(isWindowHost(null)).toBe(false);
		expect(isWindowHost(undefined)).toBe(false);
	});

	it('uses windowId !== null as the only flag', () => {
		expect(isWindowHost(routeHost({ initial: {} }))).toBe(false);
		expect(isWindowHost(windowHost())).toBe(true);
	});
});

describe('pickAppHost', () => {
	it('keeps a window host that arrives as a prop', () => {
		const prop = windowHost('dw:apps:7');
		expect(pickAppHost({ prop, context: null, fallback: routeHost({ initial: {} }) })).toBe(prop);
	});

	it('lets the window CONTEXT win over the adapter prop (the R2 regression)', () => {
		const prop = routeHost({ initial: { app: 'from-the-tab-url' } });
		const context = windowHost();
		expect(pickAppHost({ prop, context, fallback: routeHost({ initial: {} }) })).toBe(context);
	});

	it('lets a window prop win over a route context', () => {
		const prop = windowHost('dw:apps:9');
		const context = routeHost({ initial: {} });
		expect(pickAppHost({ prop, context, fallback: routeHost({ initial: {} }) })).toBe(prop);
	});

	it('uses the adapter prop in route mode', () => {
		const prop = routeHost({ initial: { template: 'adguard_home' } });
		expect(pickAppHost({ prop, context: null, fallback: routeHost({ initial: {} }) })).toBe(prop);
		expect(pickAppHost({ prop, context: undefined, fallback: routeHost({ initial: {} }) })).toBe(prop);
	});

	it('falls back when neither channel provides a host', () => {
		const fallback = routeHost({ initial: {} });
		expect(pickAppHost({ prop: null, context: null, fallback })).toBe(fallback);
	});

	it('never returns a falsy host, even with empty objects', () => {
		const fallback = routeHost({ initial: {} });
		const chosen = pickAppHost({ fallback });
		expect(chosen).toBe(fallback);
		expect(chosen.windowId).toBeNull();
		expect(chosen.active).toBe(true);
	});
});
