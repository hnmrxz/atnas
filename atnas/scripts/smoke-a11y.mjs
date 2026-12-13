#!/usr/bin/env node
// Accessibility gate: axe-core inside the existing CDP harness.
//
// Why axe and why here: `UI-AUDIT.md` lists structural accessibility debt
// (aria-invalid used 8 times against 59 required-field helpers, 24 of 36 routes
// without an `<h1>`), but nothing measured the *rendered* page. axe runs in the
// browser the gates already drive, needs no Playwright, and reports rules with
// impact levels - so the debt becomes a number per rule instead of a paragraph.
//
// Why a baseline instead of "zero violations": the current UI has real
// violations, and a gate that is red on day one is a gate people mute. The
// baseline records each rule's node count on a known commit; the gate fails
// when a rule is new or its count grows, so the ratchet only turns one way.
// `--write-baseline` is how the baseline moves down after a fix, in the same PR
// that fixes it.
//
// Scope honesty: axe cannot see contrast rendered behind an image, focus order,
// or whether a screen reader announcement is *useful*. It also runs one viewport
// (1440x900, the desktop console). Flow-level keyboard behaviour is the browser
// gates' job (`smoke-desktop` A12/A13/A23-A30).
//
// Usage:
//   node atnas/scripts/smoke-a11y.mjs --base https://<host> --password <pw> \
//     [--out reports/a11y] [--baseline atnas/a11y-baseline.json] [--write-baseline] [--user admin]
//
// Exit codes: 0 pass (or no baseline yet, see below), 1 regression, 2 usage/setup.
//
// First run has no baseline to compare against. Rather than pretend, it writes
// `a11y-baseline.candidate.json` into the output directory, says so, and exits 0
// - CI uploads it as an artifact and a human commits it. From then on the
// comparison is strict.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
	DEFAULT_EDGE,
	createProfile,
	connectCdp,
	launchEdge,
	parseArgs,
	sleep,
	waitFor
} from './lib/cdp.mjs';

const args = parseArgs(process.argv);
const BASE = String(args.base ?? '').replace(/\/$/, '');
const PASSWORD = args.password;
const USER = args.user ?? 'admin';
const OUT = resolve(args.out ?? 'reports/a11y');
const BASELINE = resolve(args.baseline ?? 'atnas/a11y-baseline.json');
const WRITE_BASELINE = process.argv.includes('--write-baseline');
const detailRules = new Set(
	(typeof args.detail === 'string' ? args.detail : '')
		.split(',')
		.map((rule) => rule.trim())
		.filter(Boolean)
);
const PORT = Number(args.port ?? 9333 + Math.floor(Math.random() * 400));

if (!BASE || !PASSWORD) {
	console.error('usage: smoke-a11y.mjs --base <url> --password <pw> [--out dir] [--baseline path] [--write-baseline] [--user name]');
	process.exit(2);
}

const SCRIPTS = resolve(import.meta.dirname);
const AXE_PATH = resolve(SCRIPTS, '..', '..', 'webui', 'node_modules', 'axe-core', 'axe.min.js');
if (!existsSync(AXE_PATH)) {
	console.error(`smoke-a11y: ${AXE_PATH} is missing; axe-core is a devDependency of webui/ - run npm ci there`);
	process.exit(2);
}
const AXE = readFileSync(AXE_PATH, 'utf8');

/**
 * The route list must be the one the E2E gate walks. They are two files on
 * purpose (this gate must not fail because the other one is mid-edit), so read
 * the list out of smoke-e2e.mjs and refuse to run if they disagree - a silent
 * divergence would mean a page nobody ever scans.
 */
function routesFromE2e() {
	const source = readFileSync(join(SCRIPTS, 'smoke-e2e.mjs'), 'utf8');
	const block = /const ROUTES = \[([\s\S]*?)\n\];/.exec(source);
	if (!block) {
		console.error('smoke-a11y: could not find `const ROUTES = [...]` in smoke-e2e.mjs');
		process.exit(2);
	}
	return [...block[1].matchAll(/\['([^']+)'/g)].map((match) => match[1]);
}

const ROUTES = routesFromE2e();
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const profile = createProfile('atnas-a11y-');
const edge = launchEdge({ edge: DEFAULT_EDGE, port: PORT, profile });
mkdirSync(OUT, { recursive: true });

const violations = new Map(); // rule id -> { impact, help, nodes, routes:Set }
let scanned = 0;

try {
	const session = await connectCdp({ port: PORT, out: OUT });
	const { send, evalJs } = session;
	// waitFor takes the session, not evalJs (it needs to survive a navigation).

	// Inject on every document, before any app script runs.
	await send('Page.enable');
	await send('Page.addScriptToEvaluateOnNewDocument', { source: AXE });

	await send('Page.navigate', { url: `${BASE}/` });
	await sleep(2500);
	const status = await evalJs(
		`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({username:${JSON.stringify(USER)},password:${JSON.stringify(PASSWORD)}})}).then(r=>r.status)`
	);
	if (status !== 200) {
		console.error(`smoke-a11y: login failed with HTTP ${status}`);
		process.exit(2);
	}

	for (const path of ROUTES) {
		await send('Page.navigate', { url: `${BASE}${path}` });
		await waitFor(session, "document.querySelector('main, [data-desktop-root], body') !== null", {
			timeoutMs: 15000
		}).catch(() => {});
		await sleep(1200);

		const raw = await evalJs(`axe.run(document, ${JSON.stringify({
			runOnly: { type: 'tag', values: TAGS },
			resultTypes: ['violations']
		})}).then(r => JSON.stringify(r.violations.map(v => ({
			id: v.id, impact: v.impact, help: v.help,
			nodes: v.nodes.length,
			targets: v.nodes.slice(0, 3).map(n => n.target.join(' ')),
			htmls: v.nodes.slice(0, 3).map(n => (n.html || '').slice(0, 300))
		}))))`);

		let found;
		try {
			found = JSON.parse(raw);
		} catch {
			console.error(`smoke-a11y: ${path}: axe returned something that is not JSON: ${String(raw).slice(0, 200)}`);
			process.exit(2);
		}
		scanned += 1;
		for (const violation of found) {
			const entry = violations.get(violation.id) ?? {
				impact: violation.impact,
				help: violation.help,
				nodes: 0,
				routes: new Set(),
				targets: [],
				htmls: []
			};
			entry.nodes += violation.nodes;
			entry.routes.add(path);
			if (entry.targets.length < 3) entry.targets.push(...violation.targets);
			if (entry.htmls.length < 3) entry.htmls.push(...(violation.htmls ?? []));
			violations.set(violation.id, entry);
		}
		console.log(`  scanned ${path}: ${found.length} rule(s)`);
	}
} finally {
	await closeQuietly(edge, profile);
}

async function closeQuietly(edgeProcess, profileDir) {
	try {
		const { closeEdge } = await import('./lib/cdp.mjs');
		await closeEdge(edgeProcess, profileDir);
	} catch {
		// The gate's own exports handle this; a failure here must not mask a result.
	}
}

const current = {};
for (const [id, entry] of [...violations].sort((a, b) => a[0].localeCompare(b[0]))) {
	// The SELECTORS travel with the report. Without them a red gate says "1 node
	// fires on /terminal" and the fix needs a second run with `--detail`; with
	// them the uploaded artifact answers "which control" on its own.
	current[id] = {
		impact: entry.impact,
		nodes: entry.nodes,
		routes: [...entry.routes].sort(),
		targets: entry.targets ?? [],
		htmls: entry.htmls ?? []
	};
}

const totals = { critical: 0, serious: 0, moderate: 0, minor: 0 };
for (const entry of Object.values(current)) totals[entry.impact ?? 'minor'] += entry.nodes;

const report = {
	schema: 1,
	base: BASE,
	scanned_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
	scanned_routes: scanned,
	viewport: '1440x900 (default window)',
	tags: TAGS,
	totals,
	rules: current
};
writeFileSync(join(OUT, 'a11y-report.json'), JSON.stringify(report, null, '\t') + '\n', 'utf8');

console.log('');
console.log(`routes scanned: ${scanned}/${ROUTES.length}`);
console.log(`nodes: critical ${totals.critical}, serious ${totals.serious}, moderate ${totals.moderate}, minor ${totals.minor}`);
for (const [id, entry] of Object.entries(current)) {
	console.log(`  ${String(entry.impact).padEnd(8)} ${id} (${entry.nodes} node(s))  ${entry.routes.join(' ')}`);
	// `--detail <rule>` prints the axe targets collected for that rule (up to
	// three per route). A count tells you the debt exists; the targets are what
	// you fix. Off by default: the gate output stays a summary.
	if (detailRules.has(id)) {
		// `current` is the serialised summary (it deliberately drops targets), so
		// read them from the live aggregation map instead.
		const live = violations.get(id);
		for (const target of live?.targets ?? []) console.log(`      ${target}`);
		// The selector alone was not enough to explain the palette trigger, so the
		// node's own HTML is printed too (truncated: some rows are long).
		for (const html of live?.htmls ?? []) console.log(`      html: ${html}`);
	}
}

if (WRITE_BASELINE) {
	const baseline = {
		schema: 1,
		measured_on: process.env.GITHUB_SHA?.slice(0, 8) ?? 'local',
		base_kind: BASE.startsWith('http://127.0.0.1') ? 'hermetic' : 'appliance',
		note: 'Only decreases are accepted without review. A rule missing from the report means it no longer fires; a rule present with a higher node count fails the gate.',
		totals,
		rules: current
	};
	writeFileSync(BASELINE, JSON.stringify(baseline, null, '\t') + '\n', 'utf8');
	console.log(`smoke-a11y: wrote baseline ${BASELINE}`);
	process.exit(0);
}

if (!existsSync(BASELINE)) {
	const candidate = {
		schema: 1,
		measured_on: 'unknown (first run)',
		base_kind: BASE.startsWith('http://127.0.0.1') ? 'hermetic' : 'appliance',
		note: 'Candidate baseline produced by the first a11y run. Commit it to atnas/a11y-baseline.json in the PR that introduces the gate.',
		totals,
		rules: current
	};
	writeFileSync(join(OUT, 'a11y-baseline.candidate.json'), JSON.stringify(candidate, null, '\t') + '\n', 'utf8');
	console.log('');
	console.log(`smoke-a11y: no baseline at ${BASELINE} yet - this run is a bootstrap.`);
	console.log(`smoke-a11y: wrote ${join(OUT, 'a11y-baseline.candidate.json')}; commit it as the baseline, then this gate is strict.`);
	process.exit(0);
}

const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
const failures = [];
for (const [id, entry] of Object.entries(current)) {
	const previous = baseline.rules?.[id];
	if (!previous) {
		failures.push(`${id} is new (${entry.nodes} node(s), impact ${entry.impact}) on ${entry.routes.join(', ')}`);
		continue;
	}
	// Some rules count *rendered text*, and the console renders live data (clock,
	// uptime, counters). The first strict run proved it: label-content-name-
	// mismatch moved 85 -> 87 between two identical builds (run 48987072190).
	// Per-rule tolerance absorbs that jitter; it defaults to 0, so static rules
	// stay exact and the critical ones (select-name, aria-required-children) get
	// no slack. Tolerances live in the baseline file so raising one is a diff.
	const tolerance = Number(baseline.tolerance?.[id] ?? 0);
	if (entry.nodes > previous.nodes + tolerance) {
		failures.push(
			`${id} grew from ${previous.nodes} to ${entry.nodes} node(s) (tolerance ${tolerance}) on ${entry.routes.join(', ')}`
		);
	}
}
for (const failure of failures) console.error(`smoke-a11y: FAIL ${failure}`);
if (failures.length) {
	console.error(`smoke-a11y: ${failures.length} accessibility regression(s); fix them or, if the rule is a false positive, document it and change the baseline in the same PR`);
	process.exit(1);
}
console.log('smoke-a11y: OK (no rule is new, no rule grew)');
