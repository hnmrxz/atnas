#!/usr/bin/env node
// ATNAS E2E smoke gate.
//
// Why this exists: every round so far verified the deployed box with a throwaway
// script, which meant the evidence lived in a conversation instead of in the repo.
// These are the same checks, kept and made runnable.
//
// What it can prove: that the box is up, that authentication works, that every
// route renders without a page error, that the locale actually reaches the
// document, that the responsive shell keeps content full-width at phone sizes, and
// that the mobile drawer opens and closes. What it cannot prove: visual quality,
// or that a control does the right thing to the engine - those need targeted tests.
//
// Usage:
//   node atnas/scripts/smoke-e2e.mjs --base https://<host> --password <pw> [--out dir]
//
// Exit code 0 = all assertions passed. Non-zero = the numbered assertion failed.

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = Object.fromEntries(
	process.argv.slice(2).reduce((acc, cur, i, all) => {
		if (cur.startsWith('--')) acc.push([cur.slice(2), all[i + 1]]);
		return acc;
	}, [])
);

const BASE = args.base;
const PASSWORD = args.password;
const OUT = args.out ?? join(process.cwd(), 'reports', 'e2e');
const USER = args.user ?? 'admin';
const EDGE =
	args.edge ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = Number(args.port ?? 9337);

if (!BASE || !PASSWORD) {
	console.error('usage: smoke-e2e.mjs --base <url> --password <pw> [--out dir]');
	process.exit(2);
}

mkdirSync(OUT, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'atnas-e2e-'));

const ROUTES = [
	['/', 'dashboard'],
	['/filesystems', 'filesystems'],
	['/disks', 'disks'],
	['/subvolumes', 'subvolumes'],
	['/operations', 'operations'],
	['/sharing', 'sharing'],
	['/backups', 'backups'],
	['/alerts', 'alerts'],
	['/settings', 'settings'],
	['/users', 'users'],
	['/files', 'files'],
	['/menu', 'menu'],
	['/vpn', 'vpn'],
	['/firewall', 'firewall'],
	['/tls', 'tls'],
	['/ingress', 'ingress'],
	['/hardware', 'hardware'],
	['/ups', 'ups'],
	['/services', 'services'],
	['/update', 'update'],
	['/logs', 'logs'],
	['/vms', 'vms'],
	['/apps', 'apps'],
	['/terminal', 'terminal'],
	['/help', 'help'],
	['/shares', 'shares'],
	['/portal', 'portal'],
	['/photos', 'photos'],
	['/downloads', 'downloads']
];

const failures = [];
let current = 0;
function check(name, condition, detail) {
	current++;
	if (condition) {
		console.log(`  ok   ${current}. ${name}`);
	} else {
		console.log(`  FAIL ${current}. ${name}${detail ? ` -> ${detail}` : ''}`);
		failures.push(`${current}. ${name}${detail ? ` (${detail})` : ''}`);
	}
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const edge = spawn(
	EDGE,
	[
		'--headless=new',
		'--disable-gpu',
		'--no-sandbox',
		'--hide-scrollbars',
		'--ignore-certificate-errors',
		'--no-first-run',
		`--user-data-dir=${profile}`,
		`--remote-debugging-port=${PORT}`,
		'--window-size=1600,1000',
		'about:blank'
	],
	{ stdio: 'ignore' }
);

async function targetUrl() {
	for (let i = 0; i < 100; i++) {
		try {
			const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
			const page = list.find((t) => t.type === 'page');
			if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
		} catch {
			/* not up yet */
		}
		await sleep(250);
	}
	throw new Error('Edge remote debugging did not come up');
}

let id = 0;
const pending = new Map();
let ws;
const send = (method, params = {}) => {
	const msgId = ++id;
	ws.send(JSON.stringify({ id: msgId, method, params }));
	return new Promise((resolve, reject) => {
		pending.set(msgId, { resolve, reject });
		setTimeout(() => {
			if (pending.delete(msgId)) reject(new Error(`${method} timed out`));
		}, 30000);
	});
};
const evalJs = async (expression) => {
	const r = await send('Runtime.evaluate', {
		expression,
		returnByValue: true,
		awaitPromise: true
	});
	return r.result?.value;
};
async function shot(name) {
	const out = await send('Page.captureScreenshot', {
		format: 'png',
		captureBeyondViewport: false
	});
	writeFileSync(join(OUT, `${name}.png`), Buffer.from(out.data, 'base64'));
}

try {
	ws = new WebSocket(await targetUrl());
	await new Promise((res, rej) => {
		ws.addEventListener('open', res, { once: true });
		ws.addEventListener('error', rej, { once: true });
	});

	// Collect page errors from every navigation; a route that throws is a failure
	// even if it still paints something.
	let pageErrors = [];
	ws.addEventListener('message', (ev) => {
		const m = JSON.parse(ev.data);
		if (m.id && pending.has(m.id)) {
			const { resolve, reject } = pending.get(m.id);
			pending.delete(m.id);
			m.error ? reject(new Error(m.error.message)) : resolve(m.result);
			return;
		}
		if (m.method === 'Runtime.exceptionThrown') {
			const d = m.params?.exceptionDetails;
			// Only our own origin. A browser extension injected into the profile throws
			// from chrome-extension://, and a gate that fails on that is red for a
			// reason no commit in this repo can fix.
			const url = d?.url ?? '';
			const isAppOrigin = typeof url === 'string' && (url.startsWith(BASE) || url === '');
			const isExtension = typeof url === 'string' && !/^https?:/.test(url) && url !== '';
			if (isAppOrigin && !isExtension) {
				pageErrors.push(`${d?.text ?? 'exception'} @ ${url || 'inline'}`);
			}
		}
		if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
			// Only count console errors raised by our own bundle. The browser itself
			// logs errors from its internal services (Edge probes /ai/wr/user/conf on
			// any page with a text input); none of those strings exist in this repo,
			// so counting them makes the gate red for reasons no commit can fix.
			const frameUrl = m.params?.stackTrace?.callFrames?.[0]?.url ?? '';
			const fromApp = typeof frameUrl === 'string' && frameUrl.startsWith(BASE);
			if (fromApp) {
				pageErrors.push(
					(m.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ')
				);
			}
		}
	});

	await send('Page.enable');
	await send('Runtime.enable');

	console.log(`E2E smoke against ${BASE}`);

	// --- 1. the box answers ---
	await send('Page.navigate', { url: `${BASE}/` });
	await sleep(2500);
	const title = await evalJs('document.title');
	check('page loads and has a title', typeof title === 'string' && title.length > 0, title);

	// --- 2. login ---
	const status = await evalJs(
		`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({username:${JSON.stringify(USER)},password:${JSON.stringify(PASSWORD)}})}).then(r=>r.status)`
	);
	check('login returns 200', status === 200, `status ${status}`);

	// --- 3. every route renders with no page error ---
	for (const [path, name] of ROUTES) {
		pageErrors = [];
		await send('Page.navigate', { url: `${BASE}${path}` });
		await sleep(2600);
		const text = await evalJs('document.body.innerText.length');
		check(
			`${path} renders content`,
			typeof text === 'number' && text > 50,
			`innerText length ${text}`
		);
		check(`${path} throws no page error`, pageErrors.length === 0, pageErrors[0]);
		await shot(`route-${name}`);
	}

	// --- 4. locale reaches the document, and both catalogs are live ---
	await send('Page.navigate', { url: `${BASE}/filesystems` });
	await sleep(2000);
	await evalJs(`localStorage.setItem('atnas:locale','zh-CN')`);
	await send('Page.navigate', { url: `${BASE}/filesystems` });
	await sleep(3000);
	const lang = await evalJs('document.documentElement.lang');
	check('selecting zh-CN sets <html lang>', lang === 'zh-CN', `lang=${lang}`);
	const navText = await evalJs('document.body.innerText');
	check(
		'Chinese strings actually render',
		/[\u4e00-\u9fff]/.test(navText ?? ''),
		'no Han characters found in body text'
	);
	await shot('locale-zh');

	// --- 4b. every page must show Chinese chrome, not just the sidebar ---
	//
	// This is the assertion that would have caught fifteen pages that were never
	// translated at all. The sidebar is always Chinese, so measuring body.innerText
	// would pass on a completely English page - measure <main> instead, and count Han
	// characters there. /terminal is exempt: its main is a live shell, and the page's
	// chrome is checked by the route-renders assertions instead.
	const ZH_EXEMPT = new Set(['/terminal']);
	const untranslated = [];
	for (const [path] of ROUTES) {
		if (ZH_EXEMPT.has(path)) continue;
		await send('Page.navigate', { url: `${BASE}${path}` });
		await sleep(2200);
		const han = await evalJs(`(() => {
      const m = document.querySelector('main');
      const text = m ? m.innerText : '';
      return (text.match(/[\\u4e00-\\u9fff]/g) || []).length;
    })()`);
		if (typeof han !== 'number' || han < 10) {
			untranslated.push(`${path} (${han} Han chars in main)`);
		}
	}
	check(
		'every page shows Chinese text in main when zh-CN is selected',
		untranslated.length === 0,
		untranslated.join('; ')
	);

	await evalJs(`localStorage.setItem('atnas:locale','en')`);
	await send('Page.navigate', { url: `${BASE}/filesystems` });
	await sleep(2600);
	const langEn = await evalJs('document.documentElement.lang');
	check('switching back to en restores <html lang>', langEn === 'en', `lang=${langEn}`);

	// --- 5. responsive shell at phone width ---
	await send('Emulation.setDeviceMetricsOverride', {
		width: 375,
		height: 812,
		deviceScaleFactor: 1,
		mobile: true
	});
	await sleep(1200);
	const m375 = JSON.parse(
		await evalJs(`(() => {
      const m = document.querySelector('main');
      const a = document.querySelector('aside');
      const btn = document.querySelector('header button[aria-label]');
      return JSON.stringify({
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        mainWidth: m ? Math.round(m.getBoundingClientRect().width) : null,
        asideLeft: a ? Math.round(a.getBoundingClientRect().left) : null,
        toggleVisible: btn ? getComputedStyle(btn).display !== 'none' : false
      });
    })()`)
	);
	check(
		'no horizontal scroll at 375px',
		m375.scrollWidth <= m375.innerWidth,
		`${m375.scrollWidth} > ${m375.innerWidth}`
	);
	check(
		'main uses the full viewport width at 375px',
		m375.mainWidth === 375,
		`main ${m375.mainWidth}px`
	);
	check('sidebar is off-canvas at 375px', m375.asideLeft < 0, `aside left ${m375.asideLeft}`);
	check('drawer toggle is visible at 375px', m375.toggleVisible === true);

	// --- 6. the drawer opens and the backdrop closes it ---
	await evalJs(`document.querySelector('header button[aria-label]')?.click()`);
	await sleep(800);
	const open = JSON.parse(
		await evalJs(
			`(() => { const a = document.querySelector('aside'); return JSON.stringify({ left: a ? Math.round(a.getBoundingClientRect().left) : null }); })()`
		)
	);
	check('drawer slides in when toggled', open.left === 0, `aside left ${open.left}`);
	await shot('drawer-open-375');
	await evalJs(`document.querySelector('.fixed.inset-0.z-30')?.click()`);
	await sleep(700);
	const closed = JSON.parse(
		await evalJs(
			`(() => { const a = document.querySelector('aside'); return JSON.stringify({ left: a ? Math.round(a.getBoundingClientRect().left) : null }); })()`
		)
	);
	check('backdrop closes the drawer', closed.left < 0, `aside left ${closed.left}`);

	// --- 7. topbar menus behave as menus ---
	await send('Emulation.setDeviceMetricsOverride', {
		width: 1440,
		height: 900,
		deviceScaleFactor: 1,
		mobile: false
	});
	await sleep(1000);
	const menuTrigger = JSON.parse(
		await evalJs(`(() => {
      const t = [...document.querySelectorAll('header button[aria-haspopup="menu"]')][0];
      if (!t) return JSON.stringify({ found: false });
      const r = t.getBoundingClientRect();
      return JSON.stringify({ found: true, expanded: t.getAttribute('aria-expanded'), hasControls: !!t.getAttribute('aria-controls'), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
    })()`)
	);
	check('topbar has a menu trigger with aria-haspopup', menuTrigger.found === true);
	check('menu trigger starts collapsed', menuTrigger.expanded === 'false', menuTrigger.expanded);
	check('menu trigger points at its panel', menuTrigger.hasControls === true);

	await evalJs(`[...document.querySelectorAll('header button[aria-haspopup="menu"]')][0]?.click()`);
	await sleep(600);
	const menuOpen = JSON.parse(
		await evalJs(`(() => {
      const t = [...document.querySelectorAll('header button[aria-haspopup="menu"]')][0];
      const panel = t ? document.getElementById(t.getAttribute('aria-controls')) : null;
      return JSON.stringify({
        expanded: t ? t.getAttribute('aria-expanded') : null,
        panelRole: panel ? panel.getAttribute('role') : null,
        items: panel ? panel.querySelectorAll('[role="menuitem"]').length : 0
      });
    })()`)
	);
	check('menu opens (aria-expanded)', menuOpen.expanded === 'true', menuOpen.expanded);
	check('open panel has role="menu"', menuOpen.panelRole === 'menu', menuOpen.panelRole);
	check('open panel has menuitems', menuOpen.items > 0, `${menuOpen.items} items`);
	await shot('menu-open');

	await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await sleep(600);
	const menuClosed = JSON.parse(
		await evalJs(`(() => {
      const t = [...document.querySelectorAll('header button[aria-haspopup="menu"]')][0];
      return JSON.stringify({ expanded: t ? t.getAttribute('aria-expanded') : null, focusOnTrigger: document.activeElement === t });
    })()`)
	);
	check('Escape closes the menu', menuClosed.expanded === 'false', menuClosed.expanded);
	check('Escape returns focus to the trigger', menuClosed.focusOnTrigger === true);

	// --- 8. mobile action bar appears only below lg (files page) ---
	await send('Emulation.setDeviceMetricsOverride', {
		width: 375,
		height: 812,
		deviceScaleFactor: 1,
		mobile: true
	});

	// At /fs root there is no primary action, so the bar is deliberately NOT
	// rendered. Assert that rule first, then enter a real directory.
	await send('Page.navigate', { url: `${BASE}/files` });
	await sleep(3000);
	const rootBar = await evalJs(
		`[...document.querySelectorAll('nav[aria-label]')].some((n) => getComputedStyle(n).position === 'fixed')`
	);
	check('no action bar at the /fs root (no primary action there)', rootBar === false);

	// The page takes the directory from ?path=, so this is a real listing.
	await send('Page.navigate', { url: `${BASE}/files?path=/fs/first` });
	await sleep(3200);
	const bar375 = JSON.parse(
		await evalJs(`(() => {
      const bar = document.querySelector('nav[aria-label]');
      const navs = [...document.querySelectorAll('nav[aria-label]')];
      const found = navs.find((n) => getComputedStyle(n).position === 'fixed');
      return JSON.stringify({
        present: !!found,
        bottom: found ? Math.round(found.getBoundingClientRect().bottom) : null,
        viewportH: window.innerHeight,
        overflowX: document.documentElement.scrollWidth - window.innerWidth
      });
    })()`)
	);
	check('mobile action bar is rendered at 375px', bar375.present === true);
	check(
		'mobile action bar is anchored to the bottom',
		bar375.bottom !== null && Math.abs(bar375.bottom - bar375.viewportH) <= 2,
		`bottom ${bar375.bottom} vs viewport ${bar375.viewportH}`
	);
	check('files page has no horizontal scroll at 375px', bar375.overflowX <= 0, `${bar375.overflowX}px`);
	await shot('files-mobile-bar-375');

	await send('Emulation.setDeviceMetricsOverride', {
		width: 1440,
		height: 900,
		deviceScaleFactor: 1,
		mobile: false
	});
	await sleep(1200);
	const bar1440 = JSON.parse(
		await evalJs(`(() => {
      const navs = [...document.querySelectorAll('nav[aria-label]')];
      const found = navs.find((n) => getComputedStyle(n).position === 'fixed');
      return JSON.stringify({ visible: found ? getComputedStyle(found).display !== 'none' : false });
    })()`)
	);
	check('mobile action bar is hidden at 1440px', bar1440.visible === false);

	// --- 9. progress is exposed to assistive tech ---
	const progress = JSON.parse(
		await evalJs(`(() => {
      const bars = [...document.querySelectorAll('[role="progressbar"]')];
      return JSON.stringify({
        count: bars.length,
        named: bars.filter((b) => !!(b.getAttribute('aria-label') || b.getAttribute('aria-labelledby') || b.textContent.trim())).length
      });
    })()`)
	);
	check(
		'every rendered progressbar has an accessible name',
		progress.count === 0 || progress.named === progress.count,
		`${progress.named}/${progress.count} named`
	);

	// --- 10. desktop layout is unaffected ---
	await send('Emulation.setDeviceMetricsOverride', {
		width: 1440,
		height: 900,
		deviceScaleFactor: 1,
		mobile: false
	});
	await sleep(1200);
	const desk = JSON.parse(
		await evalJs(
			`(() => { const a = document.querySelector('aside'); const b = document.querySelector('header button[aria-label]'); return JSON.stringify({ asideLeft: a ? Math.round(a.getBoundingClientRect().left) : null, toggleVisible: b ? getComputedStyle(b).display !== 'none' : false }); })()`
		)
	);
	check('sidebar is in flow at 1440px', desk.asideLeft === 0, `aside left ${desk.asideLeft}`);
	check('drawer toggle is hidden at 1440px', desk.toggleVisible === false);
	await shot('desktop-1440');
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures.push(`harness: ${e.message}`);
} finally {
	try {
		ws?.close();
	} catch {
		/* ignore */
	}
	edge.kill();
	await sleep(400);
	try {
		rmSync(profile, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
}

console.log(
	`\n${failures.length === 0 ? 'PASS' : 'FAIL'} — ${current} assertions, ${failures.length} failed`
);
if (failures.length) {
	for (const f of failures) console.log(`  - ${f}`);
	process.exit(1);
}
