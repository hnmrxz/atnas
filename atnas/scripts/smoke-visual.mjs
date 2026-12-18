#!/usr/bin/env node
// Visual regression: does the console still look like the console?
//
// Why this gate: axe measures what a screen reader meets and the bundle budget
// measures bytes; neither notices a layout that collapsed, a colour that
// shifted, or a card that lost its padding. Those are the regressions a UI
// rewrite actually produces, and they are cheap to catch when the pixels are
// compared against a known-good set.
//
// Why PNG baselines in the repository instead of a hosted service: this project
// has no SaaS dependency and the appliance has no outbound network by design. The
// baselines are ~20 shots of static pages, committed under atnas/visual-baseline,
// and a diff is a reviewable image rather than a number in someone else's
// dashboard.
//
// Determinism: animations and transitions are neutralised, the theme is forced
// per shot, the viewport is fixed, and the pages chosen carry no clock or live
// counter. Rendering still depends on the machine's fonts, which is why the
// comparison runs in the same hermetic stack that produces the baselines - a
// baseline captured on a laptop would be a different font stack, not a
// regression.
//
// Usage:
//   node atnas/scripts/smoke-visual.mjs --base https://<host> --password <pw> \
//     [--out reports/visual] [--baseline atnas/visual-baseline] [--update-baseline]
//
// Exit codes: 0 pass (or bootstrap when no baseline exists), 1 diff, 2 setup.

import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// webui/ owns the devDependencies and this script lives in atnas/scripts, so a
// bare specifier would have to climb out of the repo to resolve. Load them by
// file URL instead - the same 'no second dependency tree' rule the a11y gate
// follows for axe-core.
const WEBUI_MODULES = resolve(import.meta.dirname, '..', '..', 'webui', 'node_modules');
const pngModule = await import(pathToFileURL(join(WEBUI_MODULES, 'pngjs', 'lib', 'png.js')).href);
const PNG = pngModule.PNG ?? pngModule.default?.PNG;
const pixelmatchModule = await import(pathToFileURL(join(WEBUI_MODULES, 'pixelmatch', 'index.js')).href);
const pixelmatch = pixelmatchModule.default;
if (!PNG || !pixelmatch) {
	console.error('smoke-visual: could not load pngjs/pixelmatch from webui/node_modules; run npm ci in webui/');
	process.exit(2);
}
import { createProfile, connectCdp, launchEdge, parseArgs, sleep, waitFor, setViewport, clearViewport, DEFAULT_EDGE } from './lib/cdp.mjs';

const args = parseArgs(process.argv);
const BASE = String(args.base ?? '').replace(/\/$/, '');
const PASSWORD = args.password;
const USER = args.user ?? 'admin';
const OUT = resolve(args.out ?? 'reports/visual');
const BASELINE = resolve(args.baseline ?? 'atnas/visual-baseline');
const UPDATE = process.argv.includes('--update-baseline');
const PORT = Number(args.port ?? 9800 + Math.floor(Math.random() * 400));

if (!BASE || !PASSWORD) {
	console.error('usage: smoke-visual.mjs --base <url> --password <pw> [--out dir] [--baseline dir] [--update-baseline]');
	process.exit(2);
}

/**
 * The shots. Two rules decided this list, both learned from the first strict
 * runs:
 *
 *   1. no live counters — the storage and hardware pages render temperatures,
 *      ages ("checked 12 minutes ago"), usage and uptime, so their pixels change
 *      because time passed, not because the UI changed. They were removed after
 *      run 48995658241 failed four of them by 0.15–2.4% with no code touching
 *      those pages. Their correctness is covered by the browser E2E assertions
 *      and the unit tests, not by pixels.
 *   2. no dashboard clock, no uptime strip, no transfer list — same reason.
 *
 * What remains is configuration and empty-state surface, which is what a layout
 * regression actually damages. Phone shots only in dark (the default) to keep the
 * committed set small.
 */
const SHOTS = [
	{ path: '/apps', name: 'apps', theme: 'dark' },
	{ path: '/settings', name: 'settings', theme: 'dark' },
	{ path: '/photos', name: 'photos', theme: 'dark' },
	{ path: '/users', name: 'users', theme: 'dark' },
	{ path: '/apps', name: 'apps', theme: 'light' },
	{ path: '/settings', name: 'settings', theme: 'light' },
	{ path: '/photos', name: 'photos', theme: 'light' },
	// The desktop itself: the screen the product is judged on, and the only one
	// the other shots do not cover. Its host-state parts (status headline,
	// problem count) carry data-visual-volatile, so the frame is deterministic.
	{ path: '/desktop', name: 'desktop', theme: 'dark' },
	{ path: '/desktop', name: 'desktop', theme: 'light' },
	{ path: '/apps', name: 'apps', theme: 'dark', width: 375, height: 812 },
	{ path: '/files', name: 'files', theme: 'dark', width: 375, height: 812 },
	{ path: '/photos', name: 'photos', theme: 'dark', width: 375, height: 812 },
	{ path: '/settings', name: 'settings', theme: 'dark', width: 375, height: 812 }
].map((shot) => ({ width: 1440, height: 900, ...shot }));

const filename = (shot) =>
	`${shot.theme}-${shot.width}-${shot.name}${shot.width < 600 ? '-phone' : ''}.png`;

// Neutralise everything time-based before the first paint.
const STILL = `(() => {
	const style = document.createElement('style');
	style.textContent = '*,*::before,*::after{animation-duration:0s !important;animation-delay:0s !important;transition-duration:0s !important;caret-color:transparent !important}html{scroll-behavior:auto !important}';
	document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
	if (document.head) document.head.appendChild(style);
})();`;

const profile = createProfile('atnas-visual-');
const edge = launchEdge({ edge: DEFAULT_EDGE, port: PORT, profile });
mkdirSync(OUT, { recursive: true });
const blobsDir = UPDATE ? BASELINE : join(OUT, 'blob');
mkdirSync(blobsDir, { recursive: true });
mkdirSync(join(OUT, 'diff'), { recursive: true });

let theme = null;
const results = [];

try {
	const session = await connectCdp({ port: PORT, out: OUT });
	const { send, evalJs } = session;

	await send('Page.enable');
	await send('Page.addScriptToEvaluateOnNewDocument', { source: STILL });

	await send('Page.navigate', { url: `${BASE}/` });
	await sleep(2500);
	const status = await evalJs(
		`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({username:${JSON.stringify(USER)},password:${JSON.stringify(PASSWORD)}})}).then(r=>r.status)`
	);
	if (status !== 200) {
		console.error(`smoke-visual: login failed with HTTP ${status}`);
		process.exit(2);
	}

	for (const shot of SHOTS) {
		const file = filename(shot);
		if (theme !== shot.theme) {
			await evalJs(`localStorage.setItem('atnas-theme', ${JSON.stringify(shot.theme)})`);
			theme = shot.theme;
		}
		await setViewport(session, { width: shot.width, height: shot.height, deviceScaleFactor: 1 });
		await send('Page.navigate', { url: `${BASE}${shot.path}` });
		await waitFor(session, "document.querySelector('main, [data-desktop-root]') !== null", { timeoutMs: 20000 }).catch(() => {});
		// Freeze the surfaces that move without a code change: the sidebar clock, the
		// version/kernel footer, and the shell notices (their presence depends on the
		// host's sshd config and boot phases). They are hidden from the SHOT, not from
		// the app - CI-STATUS 6.5 has the two runs that made this necessary.
		await evalJs("document.documentElement.setAttribute('data-visual-freeze','')");
		await sleep(1400);
		const { data } = await send('Page.captureScreenshot', {
			format: 'png',
			captureBeyondViewport: false,
			fromSurface: true
		});
		const bytes = Buffer.from(data, 'base64');
		writeFileSync(join(blobsDir, file), bytes);
		results.push({ shot, file, bytes: bytes.length });
		console.log(`  captured ${file} (${Math.round(bytes.length / 1024)} KB)`);
	}
	await clearViewport(session);
} finally {
	try {
		const { closeEdge } = await import('./lib/cdp.mjs');
		await closeEdge(edge, profile);
	} catch {
		// see smoke-a11y: a teardown failure must not mask a result
	}
}

if (UPDATE) {
	console.log(`smoke-visual: wrote ${results.length} baseline shot(s) to ${BASELINE}`);
	process.exit(0);
}

const baselineExists = existsSync(BASELINE) && readdirSync(BASELINE).some((name) => name.endsWith('.png'));
if (!baselineExists) {
	const manifest = {
		schema: 1,
		base_kind: BASE.startsWith('http://127.0.0.1') ? 'hermetic' : 'appliance',
		note: 'Candidate visual baseline from the first run. Commit the blob/ directory as atnas/visual-baseline and the shots array above defines what is compared.',
		shots: results.map(({ file, shot }) => ({ file, path: shot.path, theme: shot.theme, viewport: `${shot.width}x${shot.height}` }))
	};
	writeFileSync(join(OUT, 'visual-manifest.candidate.json'), JSON.stringify(manifest, null, '\t') + '\n', 'utf8');
	console.log('');
	console.log(`smoke-visual: no baseline in ${BASELINE} yet - this run is a bootstrap.`);
	console.log(`smoke-visual: candidate shots are in ${join(OUT, 'blob')}; commit them as the baseline to make this gate strict.`);
	process.exit(0);
}

const failures = [];
const THRESHOLD = 0.1; // pixelmatch's per-pixel colour distance
const MAX_RATIO = 0.001; // 0.1% of the frame may differ (font hinting at edges)

for (const { shot, file } of results) {
	const baselinePath = join(BASELINE, file);
	if (!existsSync(baselinePath)) {
		failures.push(`${file}: no baseline shot (new shot? add it with --update-baseline in a reviewed PR)`);
		continue;
	}
	const a = PNG.sync.read(readFileSync(baselinePath));
	const b = PNG.sync.read(readFileSync(join(blobsDir, file)));
	if (a.width !== b.width || a.height !== b.height) {
		failures.push(`${file}: size changed ${a.width}x${a.height} -> ${b.width}x${b.height}`);
		continue;
	}
	const diff = new PNG({ width: a.width, height: a.height });
	const changed = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold: THRESHOLD });
	const ratio = changed / (a.width * a.height);
	if (ratio > MAX_RATIO) {
		writeFileSync(join(OUT, 'diff', file), PNG.sync.write(diff));
		failures.push(`${file}: ${changed} px differ (${(ratio * 100).toFixed(3)}%), diff written to diff/${file}`);
	}
}

for (const failure of failures) console.error(`smoke-visual: FAIL ${failure}`);
if (failures.length) {
	console.error(`smoke-visual: ${failures.length} of ${results.length} shot(s) changed; inspect diff/*.png from the artifact, then either fix the UI or update the baseline in a reviewed PR`);
	process.exit(1);
}
console.log(`smoke-visual: OK (${results.length} shots match their baselines)`);
