#!/usr/bin/env node
// Fail when a ledger stops describing the repository.
//
// Why: every number in atnas/ is a quotation of a run, and every document is an
// index into the others. Both decay silently — a renamed file leaves a dead
// link, a merged PR leaves "not in CI" in three places, a re-run changes 2169
// to 2201 in one file and not the other. This checker is the ratchet for that
// class of drift, and it is deliberately boring: four independent checks, each
// printing what it looked at, each failing with file:line.
//
//   1. links    every relative link in the tracked docs resolves
//   2. anchors  every `#fragment` matches a heading in its target
//   3. index    atnas/README.md lists every document in atnas/
//   4. numbers  every gate count quoted in PROJECT/CI-STATUS equals atnas/evidence.json
//   5. sha      CI-STATUS' "latest main" is the commit evidence.json measured
//
// No dependencies on purpose: this must run in the `docs-consistency` CI job
// and on a maintainer's machine without a network or an npm install.
//
// Usage:
//   node atnas/scripts/check-docs.mjs [--quiet] [--strict-sha]
//
// Staleness (evidence measured on an older commit than the one CI-STATUS
// cites) is reported as a warning by default, because it is a property of the
// normal merge cadence, not an error; `--strict-sha` turns it into a failure for
// a maintainer who is about to quote the numbers.
//
// What "stale" means changed on 2026-12-13: a number is a property of the
// **tree**, not of a commit id, so the check now asks whether the code the
// numbers measure has changed since they were taken — not whether the commit
// id is an ancestor. That distinction matters twice:
//
//   * a docs-only merge between the measurement and HEAD cannot invalidate a
//     number, and used to produce a warning on every such merge;
//   * a squash merge gives the merged tree a *new commit id* with the same
//     content, which is why the ledger used to need a second PR (measure on the
//     PR head, merge, then re-record the merged sha without re-measuring). With
//     this rule the numbers can be recorded on the PR head, where they were
//     actually measured, and survive the squash.
//
// `CODE_PATHS` is the conservative half: anything that can move a gate number
// counts as code, including the gate scripts themselves. A changed file outside
// that list is documentation, and documentation cannot change a test count.

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = resolve(import.meta.dirname, '..', '..');
const EVIDENCE = join(ROOT, 'atnas', 'evidence.json');

const args = new Set(process.argv.slice(2));
const quiet = args.has('--quiet');
const strictSha = args.has('--strict-sha');

/// Paths whose content can move a number in `evidence.json`.
const CODE_PATHS = [
	/^engine\//,
	/^webui\//,
	/^nixos\//,
	/^templates\//,
	/^flake\.(nix|lock)$/,
	/^atnas\/scripts\//
];

/**
 * Files that differ between `from` and `to` and can move a number.
 * `null` means the diff itself failed, which is a different failure.
 */
const codeChangedSince = (from, to) => {
	let names;
	try {
		names = execFileSync('git', ['diff', '--name-only', `${from}..${to}`], { cwd: ROOT })
			.toString()
			.split('\n')
			.map((line) => line.trim())
			.filter(Boolean);
	} catch {
		return null;
	}
	return names.filter((name) => CODE_PATHS.some((pattern) => pattern.test(name)));
};

const rel = (path) => relative(ROOT, path).split('\\').join('/');

/** The documents this checker owns. docs/upstream is an archive: do not lint it. */
function trackedDocs() {
	const root = ['README.md', 'CONTRIBUTING.md', 'INSTALL.md', 'UPDATE.md', 'FAQ.md', 'CHANGELOG.md'];
	const atnas = readdirSync(join(ROOT, 'atnas'))
		.filter((name) => name.endsWith('.md'))
		.map((name) => `atnas/${name}`);
	const docs = readdirSync(join(ROOT, 'docs'))
		.filter((name) => name.endsWith('.md'))
		.map((name) => `docs/${name}`);
	return [...root, ...atnas, ...docs].filter((file) => existsSync(join(ROOT, file)));
}

/** GitHub-style heading slug, good enough for our own headings (CJK included). */
function slug(text) {
	return text
		.replace(/`[^`]*`/g, '')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/[*_~]/g, '')
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s_-]/gu, '')
		.replace(/\s+/g, '-');
}

function headingsOf(path) {
	const lines = readFileSync(path, 'utf8').split('\n');
	const slugs = new Set();
	let inFence = false;
	for (const line of lines) {
		if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
		if (inFence) continue;
		const match = /^(#{1,6})\s+(.*)$/.exec(line);
		if (match) slugs.add(slug(match[2]));
	}
	return slugs;
}

const headingCache = new Map();
const headings = (path) => {
	if (!headingCache.has(path)) headingCache.set(path, headingsOf(path));
	return headingCache.get(path);
};

const issues = [];

function issue(check, file, line, message) {
	issues.push({ check, where: `${file}:${line}`, message });
}

// ---------------------------------------------------------------- 1 + 2. links
const LINK = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

function checkLinks(docs) {
	let checked = 0;
	let anchors = 0;
	for (const file of docs) {
		const path = join(ROOT, file);
		const lines = readFileSync(path, 'utf8').split('\n');
		let inFence = false;
		lines.forEach((text, index) => {
			if (/^\s*(```|~~~)/.test(text)) inFence = !inFence;
			if (inFence) return;
			// Inline code can contain `[x](y)` as an example; strip it first.
			const line = text.replace(/`[^`]*`/g, '');
			LINK.lastIndex = 0;
			let match;
			while ((match = LINK.exec(line))) {
				const target = match[1];
				if (/^(https?:|mailto:|tel:)/.test(target)) continue;
				checked += 1;
				const [rawPath, rawAnchor] = target.split('#');
				const targetPath = rawPath === '' ? path : resolve(dirname(path), rawPath);
				if (!existsSync(targetPath)) {
					issue('links', file, index + 1, `missing target ${rawPath}`);
					continue;
				}
				if (!rawAnchor) continue;
				if (statSync(targetPath).isDirectory()) continue;
				if (!targetPath.endsWith('.md')) continue;
				anchors += 1;
				if (!headings(targetPath).has(decodeURIComponent(rawAnchor).toLowerCase())) {
					issue('anchors', file, index + 1, `#${rawAnchor} does not match any heading in ${rel(targetPath)}`);
				}
			}
		});
	}
	return { checked, anchors };
}

// ------------------------------------------------------------------- 3. index
function checkIndex() {
	const indexPath = join(ROOT, 'atnas', 'README.md');
	if (!existsSync(indexPath)) {
		issue('index', 'atnas/README.md', 0, 'index file is missing');
		return { listed: 0, actual: 0 };
	}
	const text = readFileSync(indexPath, 'utf8');
	const actual = readdirSync(join(ROOT, 'atnas'))
		.filter((name) => name.endsWith('.md') && name !== 'README.md')
		.sort();
	const missing = actual.filter((name) => !text.includes(`(${name})`) && !text.includes(`(./${name})`));
	for (const name of missing) {
		issue('index', 'atnas/README.md', 0, `${name} exists but is not linked from the index`);
	}
	return { listed: actual.length - missing.length, actual: actual.length };
}

// ----------------------------------------------------------------- 4. numbers
const PATTERNS = [
	{
		name: 'cargo',
		re: /(\d+) passed \/ (\d+) failed[，,]\s*(\d+) 个 target/g,
		from: (m) => ['cargo_test.passed', 'cargo_test.failed', 'cargo_test.targets'],
		value: (m) => [Number(m[1]), Number(m[2]), Number(m[3])]
	},
	{
		name: 'vitest',
		re: /(\d+) files \/ (\d+) tests/g,
		from: (m) => ['vitest.files', 'vitest.passed'],
		value: (m) => [Number(m[1]), Number(m[2])]
	},
	{
		// The a11y numbers were the ones that drifted furthest (PROJECT said
		// critical 4 while STATUS cited a run with 0), so they are now checked
		// against evidence.json like the test counts always were. Historical
		// prose in CI-STATUS writes "critical 4 ——" without the slash, so it
		// does not match this shape and stays readable as history.
		name: 'a11y',
		re: /critical (\d+) \/ serious (\d+)/g,
		from: () => ['a11y.critical', 'a11y.serious'],
		value: (m) => [Number(m[1]), Number(m[2])]
	}
];

function evidenceValue(path) {
	const [gate, key] = path.split('.');
	return JSON.parse(readFileSync(EVIDENCE, 'utf8')).gates?.[gate]?.[key];
}

function checkNumbers() {
	const files = ['atnas/PROJECT.md', 'atnas/CI-STATUS.md'];
	let matched = 0;
	for (const file of files) {
		const lines = readFileSync(join(ROOT, file), 'utf8').split('\n');
		lines.forEach((line, index) => {
			for (const pattern of PATTERNS) {
				pattern.re.lastIndex = 0;
				let match;
				while ((match = pattern.re.exec(line))) {
					const expected = pattern.value(match);
					const keys = pattern.from(match);
					keys.forEach((key, i) => {
						matched += 1;
						const actual = evidenceValue(key);
						if (actual === null) {
							issue('numbers', file, index + 1, `${key} is quoted as ${expected[i]} but evidence.json says NOT MEASURED`);
						} else if (actual !== expected[i]) {
							issue('numbers', file, index + 1, `${key} is quoted as ${expected[i]} but evidence.json says ${actual}`);
						}
					});
				}
			}
		});
	}
	return matched;
}

// --------------------------------------------------------------------- 5. sha
function checkSha() {
	const evidence = JSON.parse(readFileSync(EVIDENCE, 'utf8'));
	const status = readFileSync(join(ROOT, 'atnas', 'CI-STATUS.md'), 'utf8');
	const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT }).toString().trim();
	const match = /## 4\. 最近一次结果（`main` @ `([0-9a-f]{7,40})`/.exec(status);
	if (!match) {
		issue('sha', 'atnas/CI-STATUS.md', 0, 'the "## 4. 最近一次结果" heading does not name a commit');
		return { cited: null, evidence: evidence.sha, head };
	}
	const cited = match[1];
	// The document and the evidence file must name the same commit: a document
	// that cites a different run of commits than the numbers it prints is wrong,
	// not stale.
	if (!evidence.sha.startsWith(cited)) {
		issue('sha', 'atnas/CI-STATUS.md', 0, `CI-STATUS cites ${cited} but evidence.json was measured on ${evidence.sha}`);
	}
	// A number is a property of the tree, not of a commit id. What invalidates it
	// is a change to the code the gates measure — not a docs merge, and not the
	// new commit id a squash merge creates. That is why ancestry is no longer the
	// criterion: the numbers can live on the PR head where they were measured and
	// survive the squash onto main.
	const moved = codeChangedSince(evidence.sha, head);
	if (moved === null) {
		issue(
			'sha',
			'atnas/evidence.json',
			0,
			`cannot diff ${evidence.sha}..${head.slice(0, 8)}; the measurement cannot be attributed`
		);
	} else if (moved.length > 0) {
		const sample = moved.slice(0, 3).join(', ');
		const message =
			`evidence was measured on ${evidence.sha}, and ${moved.length} code file(s) changed since` +
			` (${sample}${moved.length > 3 ? ', …' : ''}); re-run the gates and refresh evidence.json`;
		if (strictSha) issue('sha', 'atnas/evidence.json', 0, message);
		else console.warn(`docs: WARN sha: ${message} (--strict-sha fails instead)`);
	}
	return { cited, evidence: evidence.sha, head: head.slice(0, 8) };
}

// --------------------------------------------------------------------- report
function main() {
	if (!existsSync(EVIDENCE)) {
		console.error('docs: atnas/evidence.json is missing; nothing to check numbers against');
		process.exit(1);
	}
	const docs = trackedDocs();
	const links = checkLinks(docs);
	const index = checkIndex();
	const numbers = checkNumbers();
	const sha = checkSha();

	for (const item of issues) {
		console.error(`  FAIL ${item.check.padEnd(8)} ${item.where}  ${item.message}`);
	}

	if (!quiet) {
		console.log(`docs scanned: ${docs.length} files`);
		console.log(`  links   ${links.checked} relative links checked, ${issues.filter((i) => i.check === 'links').length} broken`);
		console.log(`  anchors ${links.anchors} anchors checked, ${issues.filter((i) => i.check === 'anchors').length} broken`);
		console.log(`  index   atnas/README.md lists ${index.listed}/${index.actual} documents`);
		console.log(`  numbers ${numbers} quoted counts compared with atnas/evidence.json`);
		console.log(`  sha     CI-STATUS cites ${sha.cited ?? 'nothing'}, evidence measured ${sha.evidence}, HEAD ${sha.head}`);
	}
	if (issues.length) {
		console.error(`docs: ${issues.length} problem(s)`);
		process.exit(1);
	}
	console.log('docs: OK');
}

main();
