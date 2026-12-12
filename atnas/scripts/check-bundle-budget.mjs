#!/usr/bin/env node
// Bundle size budget: the cheapest gate against "a page got slower and nobody
// noticed".
//
// Why a budget file and not a hard-coded number: the boundary has to move when
// a feature lands, and moving it should be a one-line diff in a review with a
// reason, not a magic constant deep in a script. atnas/bundle-budget.json holds
// the ceilings and the commit they were measured on; this script compares the
// built WebUI against them and prints every measurement either way, so a run
// that passes still tells you how close it was.
//
// Scope: gzip bytes of the built `_app/immutable` tree. Not a Core Web Vitals
// measurement - LCP/CLS need a browser and a network, and a CI gate that flakes
// on timing is worse than no gate (see M1.5 in the plan: runtime metrics are
// recorded, not enforced).
//
// Usage:
//   node atnas/scripts/check-bundle-budget.mjs --dir webui/build [--budget atnas/bundle-budget.json] [--fragment out.json]
//
// `--fragment` writes the shape atnas/scripts/collect-evidence.mjs merges, so a
// CI job can hand its numbers to the evidence file instead of a human copying
// them.

import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = resolve(import.meta.dirname, '..', '..');

function parseArgs(argv) {
	const out = { dir: 'webui/build', budget: 'atnas/bundle-budget.json', fragment: null };
	for (let i = 2; i < argv.length; i += 1) {
		const key = argv[i].replace(/^--/, '');
		if (!['dir', 'budget', 'fragment'].includes(key)) {
			console.error(`unknown flag --${key}`);
			process.exit(2);
		}
		out[key] = argv[++i];
	}
	return out;
}

const args = parseArgs(process.argv);
const buildDir = resolve(ROOT, args.dir);
const budgetPath = resolve(ROOT, args.budget);
if (!existsSync(join(buildDir, '_app', 'immutable'))) {
	console.error(`bundle-budget: ${args.dir}/_app/immutable does not exist; run \`npm run build\` first`);
	process.exit(2);
}
if (!existsSync(budgetPath)) {
	console.error(`bundle-budget: ${args.budget} is missing`);
	process.exit(2);
}

function walk(dir) {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]
	);
}

const files = walk(join(buildDir, '_app', 'immutable'));
const gzipped = files.map((file) => ({
	file: file.slice(buildDir.length + 1).split('\\').join('/'),
	raw: readFileSync(file).length,
	gzip: gzipSync(readFileSync(file)).length
}));

const sum = (list) => list.reduce((total, item) => total + item.gzip, 0);
const kb = (bytes) => Math.round((bytes / 1024) * 10) / 10;

const js = gzipped.filter((item) => item.file.endsWith('.js'));
const css = gzipped.filter((item) => item.file.endsWith('.css'));
const entry = js.filter((item) => item.file.includes('/entry/'));
const largest = js.slice().sort((a, b) => b.gzip - a.gzip)[0];

const measured = {
	entry_js_gzip_kb: kb(sum(entry)),
	total_js_gzip_kb: kb(sum(js)),
	total_css_gzip_kb: kb(sum(css)),
	largest_chunk_gzip_kb: kb(largest?.gzip ?? 0)
};

const budget = JSON.parse(readFileSync(budgetPath, 'utf8'));
const failures = [];
for (const [metric, value] of Object.entries(measured)) {
	const ceiling = budget.budgets?.[metric];
	if (typeof ceiling !== 'number') {
		failures.push(`${metric}: no budget in ${args.budget} (measured ${value})`);
		continue;
	}
	const state = value <= ceiling ? 'ok  ' : 'OVER';
	console.log(`  ${state} ${metric.padEnd(24)} ${String(value).padStart(8)} KB  <= ${ceiling} KB`);
	if (value > ceiling) failures.push(`${metric} is ${value} KB, budget ${ceiling} KB (${(value - ceiling).toFixed(1)} KB over)`);
}

console.log(`  files: ${js.length} js, ${css.length} css (~${kb(sum(gzipped))} KB gzip total)`);

if (args.fragment) {
	const sha = execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], { cwd: ROOT }).toString().trim();
	writeFileSync(
		resolve(ROOT, args.fragment),
		JSON.stringify(
			{ gate: 'perf', metrics: measured, sha, generated_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') },
			null,
			'\t'
		) + '\n',
		'utf8'
	);
	console.log(`  wrote fragment ${args.fragment}`);
}

if (failures.length) {
	for (const failure of failures) console.error(`bundle-budget: ${failure}`);
	console.error('bundle-budget: raise the ceiling in atnas/bundle-budget.json only with a reason in the PR');
	process.exit(1);
}
console.log('bundle-budget: OK');
