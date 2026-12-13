/**
 * The desktop entry (R2-08) — the part of "the desktop is the default home" that
 * can be PROVEN without a browser.
 *
 * What this file proves:
 *
 *   - the destination helper's truth table (role × reason × URL), including the
 *     owner-limited / standard-user fallback and the KVM-free management roles;
 *   - loop freedom as a PROPERTY: from every route the app has, the chain of
 *     destinations is empty or one step long, no route maps to itself, and the
 *     composed shell transition (`landing` + `access.ts` confinement) cannot
 *     revisit a route either. That is the "no A→B→A" claim, executed;
 *   - the launcher catalogue is the FULL navigation — same entries, same labels,
 *     same icon objects, same categories — and it is filtered through
 *     `canOpenPage`, so the desktop's own list cannot show what the sidebar
 *     hides (and an unknown role gets nothing at all);
 *   - the session reset the store registered still fires through the REAL
 *     `resetClient()`, and a persisted window whose page the current role may no
 *     longer open does not survive a reload.
 *
 * What it CANNOT prove (and does not claim): that a browser follows these
 * destinations, that the launcher is rendered, or that a click lands. Those are
 * `atnas/scripts/smoke-desktop.mjs`'s job — no DOM here.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// `$lib/appRegistry` imports the REAL route components (windows host the pages,
// not copies), so SvelteKit's virtual modules must exist for the graph to load.
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', () => ({
	page: { url: new URL('http://atnas.test/desktop'), params: {}, data: {} }
}));

import {
	CLASSIC_HOME,
	DESKTOP_HOME,
	SETUP_PATH,
	canEnterDesktop,
	desktopCatalogue,
	flattenCatalogue,
	homeForRole,
	landingDecision,
	landingDestination,
	shellDestination,
	type LandingInput
} from './desktop-entry';
import { DESKTOP_PAGE_IDS, canOpenDesktopPage, isDesktopPageId } from './appRegistry';
import { PAGE_POLICY, canOpenPage, pageIdForPath } from './permissions';
import {
	flattenNavigation,
	isNavGroup,
	resolveNavigation,
	type NavigationContext
} from './navigation';
import { DESKTOP_STORAGE_PREFIX, desktop } from './desktop.svelte';
import { getSessionGeneration, resetClient } from './client';
import { i18n } from './i18n/i18n.svelte';

const ADMIN: NavigationContext = { kvmAvailable: true, role: 'admin' };
const READONLY: NavigationContext = { kvmAvailable: true, role: 'readonly' };
const OPERATOR: NavigationContext = { kvmAvailable: true, role: 'operator' };
const STANDARD_USER: NavigationContext = { kvmAvailable: true, role: 'user' };

/** Every route this build has, from the richest role's own navigation. */
const ADMIN_ROUTES = flattenNavigation(resolveNavigation(ADMIN)).map((entry) => entry.href);
const ALL_ROUTES = [
	...new Set([
		...ADMIN_ROUTES,
		'/',
		'/desktop',
		SETUP_PATH,
		'/portal',
		'/share/example',
		'/files/',
		'/nonsense'
	])
];

const ROLES = ['admin', 'operator', 'readonly', 'user', null] as const;

beforeEach(() => {
	i18n.set('en');
	localStorage.clear();
});

describe('who may use the desktop (fail closed, through permissions.ts)', () => {
	it('every management role may, and nobody else may', () => {
		for (const role of ['admin', 'operator', 'readonly']) {
			expect(canEnterDesktop(role), role).toBe(true);
		}
		for (const role of ['user', '', null, undefined, 'owner', 'root', 'Admin']) {
			expect(canEnterDesktop(role), String(role)).toBe(false);
		}
	});

	it('is not a second role table: it is canOpenPage on the lowest-policy page', () => {
		// The predicate the desktop uses IS the page gate. If `dashboard` ever
		// stopped being the lowest page, this assertion fails instead of the
		// desktop silently drifting.
		expect(PAGE_POLICY.dashboard.minRole).toBe('readonly');
		for (const role of ROLES) {
			expect(canEnterDesktop(role), String(role)).toBe(canOpenDesktopPage(role, 'dashboard'));
		}
	});

	it('homeForRole sends a standard user to the portal and a management role to the desktop', () => {
		expect(homeForRole('admin')).toBe(DESKTOP_HOME);
		expect(homeForRole('operator')).toBe(DESKTOP_HOME);
		expect(homeForRole('readonly')).toBe(DESKTOP_HOME);
		expect(homeForRole('user')).toBe('/portal');
		// An unknown role has no home on the desktop and no portal either: the
		// classic entry is the only honest answer.
		expect(homeForRole(null)).toBe(CLASSIC_HOME);
		expect(homeForRole(undefined)).toBe(CLASSIC_HOME);
	});
});

describe('the post-login destination', () => {
	const login = (role: string | null | undefined, path: string, hasQuery = false) =>
		landingDestination({ role, path, reason: 'login', hasQuery, kvmAvailable: true });
	const session = (role: string | null | undefined, path: string) =>
		landingDestination({ role, path, reason: 'session', kvmAvailable: true });

	it('a management login lands on the desktop', () => {
		for (const role of ['admin', 'operator', 'readonly']) {
			expect(login(role, '/'), role).toBe(DESKTOP_HOME);
			// A bare URL is not an intent: a fresh login from any non-deep-link
			// route goes home.
			expect(login(role, '/files'), role).toBe(DESKTOP_HOME);
			// Already there: stay (and never redirect a route to itself).
			expect(login(role, DESKTOP_HOME), role).toBeNull();
		}
	});

	it('a deep link survives the login it interrupted', () => {
		for (const path of ['/files?path=tank', '/apps?app=files', '/desktop?app=files']) {
			expect(login('admin', path.split('?')[0], true), path).toBeNull();
		}
	});

	it('a standard user lands on the portal, and the desktop falls back to the classic shell', () => {
		expect(login('user', '/')).toBe('/portal');
		expect(login('user', '/files')).toBe('/portal');
		expect(login('user', '/desktop')).toBe('/portal');
		// The portal itself is home: no self-redirect.
		expect(login('user', '/portal')).toBeNull();
		expect(session('user', '/desktop')).toBe('/portal');
	});

	it('an existing session is never moved: refresh and bookmarks are honoured', () => {
		for (const role of ['admin', 'operator', 'readonly']) {
			for (const path of ['/', DESKTOP_HOME, '/files', '/filesystems', SETUP_PATH]) {
				expect(session(role, path), `${role} ${path}`).toBeNull();
			}
		}
	});

	it('an unknown role decides nothing', () => {
		// A missing role is "not decided yet": no destination and no consumption.
		for (const role of [null, undefined, '']) {
			expect(login(role, '/'), String(role)).toBeNull();
			expect(landingDecision({ role, path: '/', reason: 'login' })).toEqual({
				to: null,
				consume: false
			});
		}
		// A role string the policy does not know is a DENIAL, not a reason to
		// skip the decision: the session is real, it has no desktop, and there is
		// nothing left to land on (so the one-shot flag is spent, not kept).
		for (const role of ['owner', 'root', 'Admin', 'user ']) {
			expect(login(role, '/'), role).toBeNull();
			expect(landingDecision({ role, path: '/', reason: 'login' }), role).toEqual({
				to: null,
				consume: true
			});
		}
	});

	it('the setup wizard postpones the landing instead of consuming it', () => {
		const whileSetup: LandingInput = { role: 'admin', path: SETUP_PATH, reason: 'login' };
		expect(landingDecision(whileSetup)).toEqual({ to: null, consume: false });
		// Leaving the wizard with the debt still armed lands on the desktop.
		expect(landingDestination({ ...whileSetup, path: '/' })).toBe(DESKTOP_HOME);
	});

	it('the one-shot flag is consumed only once the session is where it belongs', () => {
		// Owed: the caller must navigate and must NOT forget.
		expect(landingDecision({ role: 'admin', path: '/', reason: 'login' })).toEqual({
			to: DESKTOP_HOME,
			consume: false
		});
		// Landed: nothing left to do, so the flag may be cleared.
		expect(landingDecision({ role: 'admin', path: DESKTOP_HOME, reason: 'login' })).toEqual({
			to: null,
			consume: true
		});
		// A deep link is an interruption, not a destination: do not consume it.
		expect(
			landingDecision({ role: 'admin', path: '/files', reason: 'login', hasQuery: true })
		).toEqual({ to: null, consume: true });
	});
});

describe('loop freedom (no A→B→A chain)', () => {
	/** Walk the landing transition until it stops, checking every step. */
	function walk(start: string, input: Omit<LandingInput, 'path'>): string[] {
		const chain: string[] = [];
		let path = start;
		for (let step = 0; step < 8; step += 1) {
			const next = landingDestination({ ...input, path });
			if (next === null) return chain;
			expect(next, `${input.role}/${input.reason} ${start}: ${path} maps to itself`).not.toBe(
				path
			);
			expect(chain, `${input.role}/${input.reason} from ${start}: revisits ${next}`).not.toContain(
				next
			);
			chain.push(next);
			path = next;
		}
		throw new Error(`landing did not terminate from ${start} (${JSON.stringify(chain)})`);
	}

	it('terminates from every route, for every role, reason and deep-link state', () => {
		for (const role of ROLES) {
			for (const reason of ['login', 'session'] as const) {
				for (const hasQuery of [false, true]) {
					for (const start of ALL_ROUTES) {
						const chain = walk(start, { role, reason, hasQuery, kvmAvailable: true });
						// One hop at most: the only destinations are the two homes, and
						// neither maps anywhere.
						expect(chain.length, `${role}/${reason}/${start}: ${chain.join(' → ')}`).toBeLessThanOrEqual(1);
					}
				}
			}
		}
	});

	it('each role’s own home is a sink', () => {
		// The destination of a login is the role's home, and a home never maps
		// anywhere: that is the structural reason no chain can be longer than one
		// step. (`/desktop` is NOT a sink for a standard user — it maps to the
		// portal, which is the documented fallback, and `/portal` is a sink there.)
		for (const role of ['admin', 'operator', 'readonly', 'user'] as const) {
			const home = homeForRole(role);
			for (const reason of ['login', 'session'] as const) {
				expect(
					landingDestination({ role, path: home, reason, kvmAvailable: true }),
					`${role} ${home}`
				).toBeNull();
			}
		}
		// And the one intentional non-sink: a standard user asking for the desktop.
		expect(
			landingDestination({ role: 'user', path: DESKTOP_HOME, reason: 'login', kvmAvailable: true })
		).toBe('/portal');
	});

	it('the composed shell transition (landing then access.ts) terminates too', () => {
		// The shell decides `landing.to ?? redirectForRole(role, path)`. Composition
		// is where a loop would hide: `/portal` → `/` (confinement) → `/desktop`
		// (landing) → stop. Walk it.
		for (const role of ROLES) {
			for (const reason of ['login', 'session'] as const) {
				for (const start of ALL_ROUTES) {
					const seen = new Set<string>([start]);
					let path = start;
					for (let step = 0; step < 8; step += 1) {
						const next = shellDestination({ role, path, reason, kvmAvailable: true });
						if (next === null) break;
						expect(next, `${role}/${reason} ${start}: ${path} maps to itself`).not.toBe(path);
						expect(seen.has(next), `${role}/${reason} from ${start}: cycle at ${next}`).toBe(false);
						seen.add(next);
						path = next;
					}
				}
			}
		}
	});
});

describe('the application catalogue (full, grouped, one derivation)', () => {
	const canWindowFor = (role: string | null) => (pageId: string) =>
		isDesktopPageId(pageId) && canOpenDesktopPage(role, pageId, { kvmAvailable: true });
	const catalogueFor = (context: NavigationContext) =>
		desktopCatalogue(context, { canWindow: canWindowFor(context.role ?? null) });

	it('is the navigation itself: same entries, same order, same labels, same icons', () => {
		const sections = catalogueFor(ADMIN);
		const items = flattenCatalogue(sections);
		const navigation = flattenNavigation(resolveNavigation(ADMIN));

		expect(items.map((item) => item.id)).toEqual(navigation.map((entry) => entry.id));
		expect(items.map((item) => item.href)).toEqual(navigation.map((entry) => entry.href));
		expect(items.map((item) => item.label)).toEqual(navigation.map((entry) => entry.label));
		// Not "equal-looking" icons: the SAME objects. A second table would fail.
		expect(items.map((item) => item.icon)).toEqual(navigation.map((entry) => entry.icon));
		for (let index = 0; index < items.length; index += 1) {
			expect(items[index].icon, items[index].id).toBe(navigation[index].icon);
		}
	});

	it('groups by the navigation categories and repeats no entry', () => {
		const sections = catalogueFor(ADMIN);
		const navigation = resolveNavigation(ADMIN);
		expect(sections.map((section) => section.id)).toEqual(navigation.map((entry) => entry.id));
		for (const section of sections) {
			const source = navigation.find((entry) => entry.id === section.id);
			expect(source, section.id).toBeTruthy();
			if (source && isNavGroup(source)) expect(section.label).toBe(source.label);
			else expect(section.label).toBeNull();
		}
		const ids = flattenCatalogue(sections).map((item) => item.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('is the full catalogue, not the windowable subset', () => {
		const items = flattenCatalogue(catalogueFor(ADMIN));
		// The R2 launcher showed only the six windowable apps. Every page the
		// navigation has must be here.
		expect(items.length).toBe(flattenNavigation(resolveNavigation(ADMIN)).length);
		expect(items.length).toBeGreaterThan(DESKTOP_PAGE_IDS.length);
		for (const pageId of ['settings', 'terminal', 'users', 'photos', 'scheduler'] as const) {
			const page = pageIdForPath(`/${pageId}`);
			expect(page, pageId).toBe(pageId);
			expect(items.some((item) => item.id === pageId), pageId).toBe(true);
		}
	});

	it('does not invent entries for pages the navigation does not carry', () => {
		// `/help`, `/licenses`, `/shares` and `/welcome` are shell chrome and the
		// setup wizard: they have no navigation row (that is why
		// `navIconForPageId()` returns null for them), so the launcher — which IS
		// the navigation — must not grow a second taxonomy to include them. They
		// stay reachable from the top bar and from `/menu`.
		const items = flattenCatalogue(catalogueFor(ADMIN));
		for (const pageId of ['help', 'licenses', 'shares', 'welcome'] as const) {
			expect(items.some((item) => item.id === pageId), pageId).toBe(false);
		}
	});

	it('marks as windowed exactly the registry pages this role may open', () => {
		for (const context of [ADMIN, OPERATOR, READONLY]) {
			const expected = DESKTOP_PAGE_IDS.filter((pageId) =>
				canOpenDesktopPage(context.role, pageId, { kvmAvailable: true })
			).sort();
			const actual = flattenCatalogue(catalogueFor(context))
				.filter((item) => item.windowed)
				.map((item) => item.id)
				.sort();
			expect(actual, String(context.role)).toEqual([...expected]);
		}
	});

	it('shows a read-only session nothing it may not open (canOpenPage is the gate)', () => {
		const items = flattenCatalogue(catalogueFor(READONLY));
		const adminOnly = Object.entries(PAGE_POLICY).filter(
			([, policy]) => policy.minRole === 'admin'
		).map(([pageId]) => pageId);
		expect(adminOnly.length).toBeGreaterThan(0);
		expect(items.filter((item) => adminOnly.includes(item.id))).toEqual([]);
		// Still useful: a read-only launcher is not empty.
		expect(items.length).toBeGreaterThan(6);
		expect(items.some((item) => item.id === 'filesystems')).toBe(true);
		// Every row it does show is a row the page policy allows.
		for (const item of items) {
			if (!item.pageId) continue;
			expect(canOpenPage(READONLY.role, item.pageId, { kvm: true }), item.id).toBe(true);
		}
	});

	it('gives the standard user and an unknown role an empty catalogue (fail closed)', () => {
		// `resolveNavigation()` fails OPEN when the role is missing, which is fine
		// behind a login screen and wrong for a desktop; the catalogue re-asks the
		// page policy per row, so neither of these can enumerate the product.
		expect(flattenCatalogue(catalogueFor(STANDARD_USER))).toEqual([]);
		expect(flattenCatalogue(catalogueFor({ kvmAvailable: true, role: null }))).toEqual([]);
		expect(flattenCatalogue(catalogueFor({ kvmAvailable: true }))).toEqual([]);
	});

	it('lists a KVM page only when the host proves the capability', () => {
		const withKvm = flattenCatalogue(catalogueFor({ kvmAvailable: true, role: 'admin' }));
		const without = flattenCatalogue(catalogueFor({ kvmAvailable: false, role: 'admin' }));
		expect(withKvm.some((item) => item.id === 'vms')).toBe(true);
		expect(without.some((item) => item.id === 'vms')).toBe(false);
	});
});

describe('the wiring (structural guards, not behaviour)', () => {
	const read = (path: string) => readFileSync(join(process.cwd(), 'src', path), 'utf8');
	const layout = read('routes/+layout.svelte');
	const page = read('routes/desktop/+page.svelte');
	// The top bar (and with it the "classic console" link) moved into the
	// workspace component in P0 of the consolidation plan.
	const workspace = read('lib/components/desktop/DesktopWorkspace.svelte');

	it('the shell has ONE destination decision, not scattered literals', () => {
		expect(layout).toContain('landingDecision(');
		// The old copies: a `goto('/')` in the guard/denied/dashboard path.
		expect(layout).not.toContain("goto('/')");
		// The account's home is asked for, not hard-coded.
		expect(layout).toContain('homeForRole(');
	});

	it('every credential ceremony arms the landing (and the wizard resumes it)', () => {
		// handleLogin, handleWebauthnLogin, handlePasswordChange, and the wizard's
		// re-arm when it opens over a landing.
		const arms = layout.match(/landingReason = 'login'/g) ?? [];
		expect(arms.length).toBeGreaterThanOrEqual(4);
		// The logout path must clear it, or the next login in the same tab would
		// inherit a stale debt.
		expect(layout).toContain('landingReason = null');
	});

	it('the desk is the only destination now: no mode switch survives', () => {
		// P1 deleted the classic shell, so both the account-menu switch and the
		// desktop's own "classic console" entry are gone. What remains is one link
		// back to the desk from any classic route reached by a deep link.
		expect(layout).toContain('href={DESKTOP_HOME}');
		expect(layout).toContain('data-desktop-home-link');
		expect(layout).not.toContain('href={CLASSIC_HOME}');
		expect(layout).not.toContain('data-shell-mode="classic"');
		expect(workspace).not.toContain('data-desktop-classic-mode');
	});

	it('the shell publishes one mode and renders no rail', () => {
		// `data-shell-mode` stays for the transition (P3 removes it) but can only
		// ever say `desktop`: there is no classic shell left to name.
		expect(layout).toContain('data-shell-mode="desktop"');
		expect(layout).not.toContain('data-shell-mode={desktopMode');
		// One `{#if !desktopMode}` remains and it is the classic ROUTE's notice
		// rows (`shellNotices`), not a rail: the desktop renders its own indicator.
		const guards = layout.match(/\{#if !desktopMode\}/g) ?? [];
		expect(guards.length, 'an extra desktopMode guard survived the deletion').toBe(1);
		expect(layout).toContain('{#if !desktopMode}{@render shellNotices()}{/if}');
		expect(layout).not.toContain('{#if !desktopMode && mobileSidebarOpen}');
	});

	it('no classic-console entry exists at any width', () => {
		// The phone used to carry the same frozen marker as the desktop status bar.
		// Both are gone: a link to a shell that no longer exists is a control that
		// cannot do its job.
		const switcher = read('lib/components/desktop/PhoneSwitcher.svelte');
		expect(switcher).not.toContain('data-desktop-classic-mode');
		expect(switcher).not.toContain('CLASSIC_HOME');
	});

	it('the desktop polls nothing: the status bar reads the shell’s snapshot', () => {
		// A second `system.status` timer here would double the shell's polling and
		// make the desktop's A15/A16 measurements attribute shell traffic to a
		// window. One poller (the layout), two renderings.
		expect(page).not.toContain("'system.status'");
		expect(page).toContain('SHELL_STATUS_CONTEXT');
	});

	it('the launcher is the catalogue derivation, not a second icon list', () => {
		expect(page).toContain('desktopCatalogue(');
		// R2.1-07 moved the launcher MARKUP into `DesktopAppList` so the desktop
		// surface and the phone's "Apps" button render one list instead of two
		// copies: the page still owns the derivation, the component owns the DOM.
		// Both halves are asserted, so the guard is stricter than before, not
		// looser.
		expect(page).toContain('DesktopAppList');
		expect(read('lib/components/desktop/DesktopAppList.svelte')).toContain('data-desktop-launcher');
		// The curated-subset component is no longer what the page renders.
		expect(page).not.toContain('DesktopLauncher');
	});
});

describe('the session reset still fires (DESKTOP.md §4.2)', () => {
	const persisted = JSON.stringify([
		{
			windowId: 'dw:logs:1',
			appId: 'logs',
			pageId: 'logs',
			initial: {},
			bounds: { x: 10, y: 10, w: 400, h: 300 },
			state: 'open',
			order: 0
		}
	]);

	beforeEach(() => {
		// Start from a signed-out desktop: running the registered handlers is what
		// `resetClient()` does, and it is what re-enables `hydrate()`.
		resetClient();
		localStorage.clear();
	});

	it('resetClient() empties the desktop and deletes the persisted set', () => {
		desktop.hydrate({ allowed: () => true });
		const windowId = desktop.openWindow('logs');
		expect(windowId).toBeTruthy();
		expect(localStorage.getItem(DESKTOP_STORAGE_PREFIX)).toBeTruthy();

		const before = getSessionGeneration();
		resetClient();

		expect(getSessionGeneration()).toBe(before + 1);
		expect(desktop.windows).toEqual([]);
		expect(localStorage.getItem(DESKTOP_STORAGE_PREFIX)).toBeNull();
		// Persistence stays off until the next hydrate: a stray write after the
		// reset must not resurrect the previous session's windows.
		expect(desktop.hydrated).toBe(false);
	});

	it('a window whose page the role may no longer open does not survive a reload', () => {
		// Reload with the window persisted and an admin role: restored.
		localStorage.setItem(DESKTOP_STORAGE_PREFIX, persisted);
		desktop.hydrate({ allowed: (pageId) => canOpenDesktopPage('admin', pageId, { kvmAvailable: true }) });
		expect(desktop.windows.map((win) => win.pageId)).toEqual(['logs']);

		// Simulate the role change in another tab: sign out (which also invalidates
		// the persisted set), then write the stale set back as if a second tab had
		// saved it, and reload as read-only.
		resetClient();
		localStorage.setItem(DESKTOP_STORAGE_PREFIX, persisted);
		desktop.hydrate({ allowed: (pageId) => canOpenDesktopPage('readonly', pageId, { kvmAvailable: true }) });
		expect(desktop.windows).toEqual([]);
	});
});
