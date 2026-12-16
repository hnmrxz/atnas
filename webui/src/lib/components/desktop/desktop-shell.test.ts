/**
 * The desktop shell, rendered with `svelte/server` — both locales, several roles.
 *
 * What this CAN prove (real behaviour, not structure):
 *   - the dock / icon grid show ONLY the pages the signed-in role may open, so a
 *     read-only session's markup contains no `logs` launch control at all;
 *   - with an unknown role the desktop shows no launcher at all (fail-closed, the
 *     opposite of the shell's fail-open route gate);
 *   - window chrome renders the right role/labels in each locale, hosts the real
 *     page component, carries the descriptor's state/bounds, and refuses to mount
 *     the page if the session changed underneath;
 *   - every desktop string comes from the catalog (switching locale switches it).
 *
 * What this CANNOT prove, and a browser is still needed for: that a pointer drag
 * moves the window and does not scroll the page, that the title bar's
 * `pointerdown` captures the pointer, that a title-bar double click maximizes,
 * that the eight resize handles are hit-testable, that the rAF throttle works,
 * and that persistence is written only on `pointerup` (DESKTOP.md §5: those
 * conclusions belong to `smoke-desktop.mjs`, because there is no DOM here).
 *
 * The structural guard at the bottom is not behaviour proof either — it fails
 * loudly when the wiring or the design-system rules are deleted.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';

// The registry hosts the REAL route components, so SvelteKit's virtual modules
// have to exist for the graph to import. `$app/state` is read by the `/files`
// adapter and by this page's `onMount` deep-link handling, which never runs
// during a server render.
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', () => ({
	page: { url: new URL('http://atnas.test/desktop'), params: {}, data: {} }
}));

import DesktopPage from '../../../routes/desktop/+page.svelte';
import WindowFrame from './WindowFrame.svelte';
import { desktopPageEntry } from '$lib/appRegistry';
import { desktop, zIndexOf, type WindowDescriptor } from '$lib/desktop.svelte';
import { catalogs } from '$lib/i18n/catalogs';
import { i18n } from '$lib/i18n/i18n.svelte';
import { NAVIGATION_CONTEXT, type NavigationContext } from '$lib/navigation';

const COMPONENT_DIR = join(process.cwd(), 'src', 'lib', 'components', 'desktop');
const PAGE = join(process.cwd(), 'src', 'routes', 'desktop', '+page.svelte');

const COMPONENTS = [
	'DesktopShell.svelte',
	'DesktopWorkspace.svelte',
	'DesktopIcon.svelte',
	'DesktopDock.svelte',
	'DesktopTaskbar.svelte',
	'WindowFrame.svelte',
	'DesktopLauncher.svelte',
	// R2.1-03 personalization surfaces. They join this list so the structural
	// guards below (no native control, no palette class, no raw z, no leaked
	// document listener, catalog-only copy) cover them too — a new component that
	// is not covered here would be exactly the blind spot the guard exists for.
	'DesktopItems.svelte',
	'DesktopWallpaperPicker.svelte',
	'DesktopFolderPanel.svelte',
	'DesktopFolderDialog.svelte',
	// The desktop's notice indicator (compact replacement for the floating cards).
	'DesktopNoticeCenter.svelte'
];

/** Render the route with a navigation context, the way the shell provides it. */
function renderDesktop(context: NavigationContext | null): string {
	const options =
		context === null
			? { props: {} }
			: { props: {}, context: new Map([[NAVIGATION_CONTEXT, context]]) };
	return render(DesktopPage, options).body;
}

function renderFrame(win: WindowDescriptor, canOpen = true): string {
	return render(WindowFrame, {
		props: {
			win,
			active: true,
			z: 0,
			canOpen,
			workspace: { left: 0, top: 0, width: 1024, height: 640 },
			onfocus: () => {},
			onminimize: () => {},
			onclose: () => {},
			onmaximize: () => {},
			onrestore: () => {},
			onbounds: () => {},
			onopen: () => null,
			ontitle: () => {}
		}
	}).body;
}

function logsWindow(overrides: Partial<WindowDescriptor> = {}): WindowDescriptor {
	return {
		windowId: 'dw:logs:1',
		appId: 'logs',
		pageId: 'logs',
		initial: {},
		bounds: { x: 10, y: 10, w: 480, h: 360 },
		state: 'open',
		order: 0,
		sessionGeneration: 0,
		...overrides
	};
}

/** The window ids the store currently holds, bottom → top. */
function openIds(): string[] {
	return desktop.windows.map((win) => win.windowId);
}

beforeEach(() => {
	i18n.set('en');
	desktop.closeAllWindows();
});

afterEach(() => {
	desktop.closeAllWindows();
	i18n.set('en');
});

describe('the desktop in English, as an administrator', () => {
	it('renders the surface, its heading and one launch control per registered app', () => {
		const body = renderDesktop({ kvmAvailable: true, role: 'admin' });
		expect(body).toContain('data-desktop-root');
		expect(body).toContain('<h1 class="sr-only">Desktop</h1>');
		for (const pageId of ['dashboard', 'filesystems', 'files', 'alerts', 'apps', 'logs']) {
			expect(body, pageId).toContain(`data-desktop-app="${pageId}"`);
		}
		// The labels are the shell's own navigation labels.
		expect(body).toContain('Filesystems');
		expect(body).toContain('Alerts');
		// Dock and taskbar exist even with nothing open; the taskbar says so.
		expect(body).toContain('data-desktop-dock');
		expect(body).toContain('data-desktop-taskbar');
		expect(body).toContain('Open an application from the dock to start.');
		// Nothing is open on a fresh desktop, but the window layer exists (it is
		// what the workspace is measured from).
		expect(body).toContain('data-desktop-windows');
		expect(body).not.toContain('data-window-id');
	});

	it('names the landmarks, so the dock is a list of buttons with labels', () => {
		const body = renderDesktop({ kvmAvailable: true, role: 'admin' });
		expect(body).toContain('aria-label="Dock"');
		expect(body).toContain('aria-label="Open windows"');
		// Every control is the design-system primitive (it renders the native
		// element itself; what matters here is that the desktop's SOURCE does not
		// add one, which the structural guard below checks).
		expect(body).toContain('data-slot="button"');
	});
});

describe('the desktop in Simplified Chinese', () => {
	it('translates every shell string it renders', () => {
		i18n.set('zh-CN');
		const body = renderDesktop({ kvmAvailable: true, role: 'admin' });
		expect(body).toContain('>桌面<');
		expect(body).toContain('文件系统');
		expect(body).toContain('告警');
		expect(body).toContain('日志');
		expect(body).toContain('aria-label="程序坞"');
		expect(body).toContain('aria-label="已打开的窗口"');
		expect(body).not.toContain('Open an application from the dock to start.');
		expect(body).not.toContain('>Dashboard<');
	});
});

describe('the dock follows the role (DESKTOP.md §4.1 / §4.3)', () => {
	it('a read-only session gets no admin-only page anywhere on the surface', () => {
		const body = renderDesktop({ kvmAvailable: true, role: 'readonly' });
		expect(body).toContain('data-desktop-app="dashboard"');
		expect(body).toContain('data-desktop-app="filesystems"');
		expect(body).toContain('data-desktop-app="files"');
		expect(body).toContain('data-desktop-app="alerts"');
		// /logs is admin-only: no launcher, no icon, no taskbar entry for it.
		expect(body).not.toContain('data-desktop-app="logs"');
		expect(body).not.toContain('>Logs<');
	});

	it('an operator is treated exactly like read-only for the desktop set', () => {
		const body = renderDesktop({ kvmAvailable: true, role: 'operator' });
		expect(body).not.toContain('data-desktop-app="logs"');
		expect(body).toContain('data-desktop-app="filesystems"');
	});

	it('an unknown role (no context at all) can open nothing and is told so', () => {
		// The shell's route gate fails OPEN when the role has not resolved; the
		// desktop must not, so it renders the empty state instead of a launcher.
		const body = renderDesktop(null);
		expect(body).not.toContain('data-desktop-app=');
		expect(body).toContain('data-desktop-empty');
		expect(body).toContain('No page is available to this account on the desktop yet.');
	});

	it('the standard-user role is not a management role and opens nothing', () => {
		const body = renderDesktop({ kvmAvailable: true, role: 'user' });
		expect(body).not.toContain('data-desktop-app=');
	});
});

describe('a window frame hosts the real page (DESKTOP.md §4.1)', () => {
	it('renders title, chrome and the page content inside, with its C1 state', () => {
		const windowId = desktop.openWindow('logs') as string;
		const body = renderDesktop({ kvmAvailable: true, role: 'admin' });
		expect(body).toContain(`data-window-id="${windowId}"`);
		expect(body).toContain('data-window-app="logs"');
		expect(body).toContain('data-window-page="logs"');
		expect(body).toContain('data-window-state="open"');
		expect(body).toContain('data-window-active="true"');
		expect(body).toContain('data-window-z="0"');
		// Geometry is data, published for the browser gate.
		expect(body).toMatch(/data-window-bounds="-?\d+,-?\d+,\d+,\d+"/);
		// Non-modal by construction: a labelled region, never a dialog.
		expect(body).toContain('role="region"');
		expect(body).toContain('aria-label="Logs"');
		expect(body).not.toContain('aria-modal');
		expect(body).not.toContain('role="dialog"');
		// Title bar + its named controls, including the R2 maximize control.
		expect(body).toContain('data-window-titlebar');
		expect(body).toContain('data-window-title');
		expect(body).toContain('data-window-action="maximize"');
		expect(body).toContain('data-window-action="minimize"');
		expect(body).toContain('data-window-action="close"');
		expect(body).toContain('aria-label="Maximize Logs"');
		expect(body).toContain('aria-label="Minimize Logs"');
		expect(body).toContain('aria-label="Close Logs"');
		// Eight resize handles, four corners and four edges, all present.
		for (const handle of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
			expect(body, handle).toContain(`data-window-resize="${handle}"`);
		}
		// The hosted /logs page, mounted directly: its own copy is in the body.
		expect(body).toContain('data-window-body');
		// v3.3 (R140): the hosted page uses <PageHeader>; inside a window the header
		// shows only its actions (the frame title names the app), so the page is
		// proven by its own unit selector instead of the page subtitle.
		expect(body).toContain('aria-label="Unit to show logs for"');
		// A window is not a document body: no nested main element.
		expect(body).not.toContain('<main');
	});

	it('renders the same window in Chinese, chrome and hosted page together', () => {
		i18n.set('zh-CN');
		desktop.openWindow('logs');
		const body = renderDesktop({ kvmAvailable: true, role: 'admin' });
		expect(body).toContain('aria-label="日志"');
		expect(body).toContain('aria-label="最大化日志"');
		expect(body).toContain('aria-label="最小化日志"');
		expect(body).toContain('aria-label="关闭日志"');
		expect(body).toContain('aria-label="要查看日志的服务单元"');
	});

	it('a maximized window renders workspace-sized geometry and a restore control', () => {
		const windowId = desktop.openWindow('logs') as string;
		desktop.maximizeWindow(windowId);
		const body = renderDesktop({ kvmAvailable: true, role: 'admin' });
		expect(body).toContain('data-window-state="maximized"');
		expect(body).toContain('data-window-action="restore"');
		expect(body).toContain('aria-label="Restore Logs to its previous size"');
		// Maximized = the workspace (the default 1024x640 before the page measures).
		expect(body).toContain('data-window-bounds="0,0,1024,640"');
		// Resize handles are gone: a maximized window has nothing to resize into.
		expect(body).not.toContain('data-window-resize');
	});

	it('a multi-instance window is labelled with its directory', () => {
		desktop.openWindow('files', { path: 'first/appdata' });
		const body = renderDesktop({ kvmAvailable: true, role: 'admin' });
		expect(body).toContain('data-window-app="files"');
		expect(body).toContain('aria-label="Files — first/appdata"');
	});

	it('refuses to mount the page when the session cannot open it (defense in depth)', () => {
		// The page gate already stops the window from opening, and the restored set
		// is re-validated — this is the third layer, for a session that changed
		// under a mounted window.
		const body = renderFrame(logsWindow(), false);
		expect(body).toContain('data-window-denied');
		expect(body).toContain('Logs cannot be opened in a window by this account.');
		expect(body).not.toContain('aria-label="Unit to show logs for"');
	});

	it('the frame alone renders the hosted component, with no desktop around it', () => {
		const body = renderFrame(logsWindow());
		expect(body).toContain('data-window-body');
		expect(body).toContain('aria-label="Unit to show logs for"');
		expect(body).not.toContain('data-desktop-dock');
	});
});

describe('window order is the store order', () => {
	it('the last opened window is the active one and the last frame in the DOM', () => {
		desktop.openWindow('dashboard');
		desktop.openWindow('alerts');
		desktop.openWindow('logs');
		const ids = openIds();
		expect(ids).toHaveLength(3);
		const body = renderDesktop({ kvmAvailable: true, role: 'admin' });
		const order = [...body.matchAll(/data-window-id="([^"]+)"/g)].map((match) => match[1]);
		expect(order).toEqual(ids);
		// Exactly one window is the active one, and it is the last.
		expect([...body.matchAll(/data-window-active="true"/g)]).toHaveLength(1);
		const activeAt = body.indexOf('data-window-active="true"');
		expect(activeAt).toBeGreaterThan(body.indexOf(ids[1]));
		// Raising re-orders the DOM, which is what puts it on screen.
		desktop.focusWindow(ids[0]);
		const raised = renderDesktop({ kvmAvailable: true, role: 'admin' });
		expect([...raised.matchAll(/data-window-id="([^"]+)"/g)].map((match) => match[1])).toEqual([
			ids[1],
			ids[2],
			ids[0]
		]);
		expect(zIndexOf(desktop.windows, ids[0])).toBe(2);
	});

	it('a minimized window is unmounted, not hidden (DESKTOP.md §4.7)', () => {
		const windowId = desktop.openWindow('logs') as string;
		expect(renderDesktop({ kvmAvailable: true, role: 'admin' })).toContain(
			`data-window-id="${windowId}"`
		);
		desktop.minimizeWindow(windowId);
		const body = renderDesktop({ kvmAvailable: true, role: 'admin' });
		// Gone from the screen (so its page unmounts and its timers stop) ...
		expect(body).not.toContain('data-window-id');
		expect(body).not.toContain('data-window-body');
		expect(body).not.toContain('aria-label="Unit to show logs for"');
		// ... but still listed, as suspended, so it can be restored.
		expect(body).toContain(`data-taskbar-window="${windowId}"`);
		expect(body).toContain('data-window-state="minimized"');
	});
});

describe('every string goes through the catalog', () => {
	it('every desktop.* key referenced by the feature exists in both locales', () => {
		const files = [
			...COMPONENTS.map((name) => join(COMPONENT_DIR, name)),
			PAGE,
			join(process.cwd(), 'src', 'lib', 'appRegistry.ts')
		];
		const used = new Set<string>();
		for (const file of files) {
			const source = readFileSync(file, 'utf8');
			for (const match of source.matchAll(/i18n\.t\('([\w.]+)'/g)) used.add(match[1]);
			for (const match of source.matchAll(/titleKey: '([\w.]+)'/g)) used.add(match[1]);
		}
		const desktopKeys = [...used].filter((key) => key.startsWith('desktop.'));
		expect(desktopKeys.length, 'no desktop.* key found — the scan broke').toBeGreaterThan(10);
		for (const key of used) {
			expect(catalogs.en[key], `en is missing ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN is missing ${key}`).toBeTruthy();
		}
		// The window titles reuse the navigation's own keys (no second copy).
		for (const pageId of ['dashboard', 'filesystems', 'files', 'alerts', 'apps', 'logs'] as const) {
			expect(desktopPageEntry(pageId).titleKey).toBe(`nav.${pageId}`);
		}
	});
});

// ── structural guard ──────────────────────────────────────────────────────
//
// STRUCTURAL GUARD — not behaviour proof. Nothing below presses a key, moves
// focus or measures a pixel: the node test environment has no DOM. These fail
// loudly when the wiring is deleted or when the desktop re-introduces debt the
// design-system ratchet exists to catch.

describe('desktop source guards (structural, not behaviour)', () => {
	const sources = new Map(
		[...COMPONENTS.map((name) => [name, join(COMPONENT_DIR, name)] as const), ['+page.svelte', PAGE] as const].map(
			([name, path]) => [name, readFileSync(path, 'utf8')] as const
		)
	);
	const page = sources.get('+page.svelte') as string;
	const frame = sources.get('WindowFrame.svelte') as string;
	const paletteRe =
		/(?:bg|text|border|ring|from|to|via)-(?:red|green|blue|yellow|amber|orange|purple|pink|indigo|teal|cyan|lime|emerald|rose|fuchsia|violet|sky|slate|gray|zinc|neutral|stone)-\d{2,3}/g;
	const smallFontRe = /text-\[0\.(?:5|6|7)\d*rem\]|text-\[(?:9|10|11)px\]/g;

	it('uses the Button primitive and adds no native control', () => {
		for (const [name, source] of sources) {
			for (const native of ['<button', '<input', '<select', '<table']) {
				expect(source, `${name} adds a native ${native}`).not.toContain(native);
			}
		}
		// Every component with a control imports the primitive.
		for (const name of ['DesktopIcon.svelte', 'DesktopDock.svelte', 'DesktopTaskbar.svelte', 'WindowFrame.svelte', 'DesktopLauncher.svelte']) {
			expect(sources.get(name), name).toContain("from '$lib/components/ui/button'");
		}
	});

	it('adds no hard-coded palette class and no sub-12px font size', () => {
		for (const [name, source] of sources) {
			expect(source.match(paletteRe) ?? [], `${name} palette class`).toEqual([]);
			expect(source.match(smallFontRe) ?? [], `${name} small font`).toEqual([]);
		}
	});

	it('spells no raw z-index: the scale comes from $lib/z', () => {
		for (const [name, source] of sources) {
			expect(source.match(/\bz-(?:\d+|\[)/g) ?? [], `${name} raw z class`).toEqual([]);
		}
	});

	it('never uses an iframe (DESKTOP.md §1.5)', () => {
		for (const [name, source] of sources) {
			// The element, not the word: the docblocks explain that windows are not
			// iframes, which is the point of the rule and should stay writable.
			expect(source.toLowerCase(), name).not.toContain('<iframe');
		}
	});

	// P0 of docs/desktop-consolidation-plan.md: the desktop workspace is ONE
	// component. These guards are the whole acceptance for that extraction —
	// without them the page could quietly grow a second copy of the window layer.
	// The phone branch is a different presentation and keeps its own
	// `data-desktop-windows` (full-bleed, one app), so the assertions are about
	// the desktop-only pieces.
	it('the route page no longer owns the desktop workspace markup', () => {
		expect(page).not.toContain('data-desktop-topbar');
		expect(page).not.toContain('DesktopTaskbar');
		expect(page).not.toContain('DesktopDock');
		// Exactly one window layer remains in the page: the phone's.
		expect((page.match(/data-desktop-windows/g) ?? []).length).toBe(1);
	});

	it('the workspace owns the top bar and the desktop window layer', () => {
		const workspace = sources.get('DesktopWorkspace.svelte') as string;
		expect(workspace).toContain('data-desktop-topbar');
		expect(workspace).toContain('data-desktop-windows');
		expect(workspace).toContain('<DesktopTaskbar');
		expect(workspace).toContain('<DesktopDock');
	});

	it('opens windows only through the registry gate and the store', () => {
		expect(page).toContain("from '$lib/appRegistry'");
		expect(page).toContain('canOpenDesktopPage(');
		expect(page).toContain('desktop.openWindow(');
		// The id comes from the registry, never from a component path or the URL
		// alone: the deep link is validated with the same predicate.
		expect(page).toContain('isDesktopPageId(requested)');
		// The windows layer renders the host, it does not construct a component.
		expect(page).toContain('<WindowFrame');
		// The workspace is measured, then re-clamped by the store (C5).
		expect(page).toContain('workspaceFromRect');
		expect(page).toContain('setWorkspace');
	});

	it('suspends a minimized window by unmounting it', () => {
		// The whole of §4.7 in one line: not `hidden`, not `display:none`.
		// The window layer lives in DesktopWorkspace since the P0 extraction.
		const workspace = sources.get('DesktopWorkspace.svelte') as string;
		expect(workspace).toContain("{#if win.state !== 'minimized'}");
		expect(workspace).not.toContain('display: none');
		expect(page).not.toContain('display: none');
	});

	it('owns no document-level listener except Ctrl/Cmd+W', () => {
		// R0 owns document keyboard arbitration; a component that adds its own
		// listener is how "Escape closes the wrong thing" happens.
		for (const [name, source] of sources) {
			expect(source, name).not.toContain('addEventListener');
		}
		// The page owns exactly one window-level handler: the C7 key map.
		expect(page).toContain('<svelte:window onkeydown={handleKeydown} />');
		expect(page).toContain("event.key.toLowerCase() !== 'w'");
		// Escape is NOT handled here: windows are not on the dismiss stack (C7).
		expect(page).not.toContain("'Escape'");
		for (const name of COMPONENTS) {
			expect(sources.get(name), name).not.toContain('onkeydown');
		}
	});

	it('provides the AppHostContext to a hosted page (C4)', () => {
		expect(frame).toContain('APP_HOST_CONTEXT');
		expect(frame).toContain('setContext');
		// Every member of C4's interface is provided.
		for (const member of ['windowId', 'initial', 'active', 'minimized', 'openWindow', 'closeWindow', 'setTitle', 'refresh']) {
			expect(frame, member).toContain(member);
		}
	});

	it('wires the pointer discipline the browser gate will exercise', () => {
		// Capture, one rAF per burst, persist only at the end (C5).
		expect(frame).toContain('setPointerCapture');
		expect(frame).toContain('requestAnimationFrame');
		expect(frame).toContain('cancelAnimationFrame');
		expect(frame).toContain('onpointerup={endGesture}');
		// A drag must not select the title or scroll the page (R1's guards).
		expect(frame).toContain('touch-none select-none');
		expect(frame).toContain('event.preventDefault()');
		expect(frame).toContain('ondragstart={preventDragStart}');
		// Only the final update writes persistence.
		expect(frame).toContain('onbounds(nextBounds(current), true)');
		expect(page).toContain('{ persist: false }');
	});

	it('routes every user-visible string through the catalog', () => {
		for (const [name, source] of sources) {
			const body = source
				.replace(/<script[\s\S]*?<\/script>/g, '')
				.replace(/<!--[\s\S]*?-->/g, '')
				.replace(/\/\*[\s\S]*?\*\//g, '');
			// No English sentence text node (the rule components.i18n.test.ts uses).
			expect(
				[...body.matchAll(/>\s*([A-Z][a-z]+(?: [^\s<>{}]+){2,})\s*</g)].map((match) => match[1]),
				`${name} hardcodes a sentence`
			).toEqual([]);
			// No literal English attribute copy.
			const attributes = [
				...source.matchAll(/(?:aria-label|title|placeholder)="([A-Za-z][A-Za-z0-9 ,.'?!/()-]{3,})"/g)
			].map((match) => match[1]);
			expect(attributes, `${name} hardcodes an attribute string`).toEqual([]);
		}
	});
});
