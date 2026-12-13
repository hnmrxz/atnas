#!/usr/bin/env node
// The single evidence file: one commit, one time, one number per gate.
//
// Why this exists: the ledgers kept drifting because a "current" number lived
// in prose, was copied between files, and nothing compared it to a run. The
// fix is not more discipline — it is a file that a machine can read and a
// checker that fails when a document disagrees with it (atnas/scripts/
// check-docs.mjs). Numbers in docs are then quotations of this file, not
// independent claims.
//
// The shape is deliberately flat and small: gates -> metric -> integer. A
// metric that has not been measured yet is `null`, never 0 — "not measured"
// and "measured zero" are different statements, and the checker refuses to let
// a document turn one into the other.
//
// Every measured gate also carries a `provenance` entry, because a number with
// no run id is a claim, not evidence. Two shapes are accepted:
//
//   { "run": "49072676061", "job": "Engine (fmt, clippy, test)",
//     "conclusion": "success", "artifact": "..." }      ← CI said so
//   { "local": true, "note": "why no run id exists" }   ← measured by hand
//
// `metrics: { <key>: {...} }` overrides a single metric inside a gate, which is
// how `smoke_desktop` can be `null` while `smoke_e2e` cites the hermetic run.
//
// Usage:
//   node atnas/scripts/collect-evidence.mjs print
//   node atnas/scripts/collect-evidence.mjs check
//   node atnas/scripts/collect-evidence.mjs merge <dir-of-fragments>
//
// A fragment (what a CI job writes next to its artifact) is:
//   { "gate": "vitest", "metrics": { "files": 161, "passed": 2696, "failed": 0 },
//     "sha": "<the commit the job checked>", "generated_at": "<ISO-8601 Z>" }
//
// CI cannot commit the merged file back, and it should not: the merge is a
// maintainer action, done on the same commit whose numbers it records. CI's job
// is to write fragments and to run `check`, which fails on a malformed file and
// reports (loudly, in the job summary) when this file's `sha` is not the commit
// under test.

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const EVIDENCE = join(ROOT, 'atnas', 'evidence.json');

/** Metrics each gate must carry, and whether they may be null (not measured yet). */
const SCHEMA = {
	cargo_test: { required: ['passed', 'failed', 'targets'], nullable: [] },
	vitest: { required: ['files', 'passed', 'failed'], nullable: [] },
	svelte_check: { required: ['errors', 'warnings'], nullable: [] },
	e2e: {
		required: ['smoke_e2e', 'smoke_interactions', 'smoke_desktop', 'smoke_desktop_flows'],
		nullable: ['smoke_desktop', 'smoke_desktop_flows']
	},
	a11y: { required: ['routes', 'critical', 'serious', 'moderate'], nullable: [] },
	// Sizes are KB with one decimal: `float` metrics are finite non-negative
	// numbers, every other metric is a count and must be an integer.
	perf: {
		required: ['entry_js_gzip_kb', 'total_js_gzip_kb', 'total_css_gzip_kb', 'largest_chunk_gzip_kb'],
		nullable: [],
		float: true
	}
};

const RUN_KEYS = ['ci', 'security', 'integration', 'nix_engine_build', 'browser_e2e'];

const isIso = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value);
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isSize = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const metricOk = (spec, value) => (spec.float ? isSize(value) : isCount(value));

function readEvidence() {
	if (!existsSync(EVIDENCE)) fail(`missing ${rel(EVIDENCE)}`);
	try {
		return JSON.parse(readFileSync(EVIDENCE, 'utf8'));
	} catch (error) {
		fail(`${rel(EVIDENCE)} is not valid JSON: ${error.message}`);
	}
}

const rel = (path) => path.slice(ROOT.length + 1).split('\\').join('/');

function fail(message) {
	console.error(`evidence: ${message}`);
	process.exit(1);
}

/** A commit that does not exist makes every number in the file unattributable. */
function requireCommit(sha) {
	if (typeof sha !== 'string' || !/^[0-9a-f]{7,40}$/.test(sha)) fail(`sha is not a commit id: ${sha}`);
	try {
		execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: ROOT, stdio: 'ignore' });
	} catch {
		fail(`sha ${sha} does not resolve to a commit in this repository`);
	}
}

function checkEvidence(evidence) {
	const problems = [];
	if (evidence.schema !== 1) problems.push(`schema must be 1, got ${evidence.schema}`);
	if (!isIso(evidence.generated_at ?? '')) problems.push(`generated_at is not ISO-8601 Z: ${evidence.generated_at}`);
	if (!evidence.environment?.os) problems.push('environment.os is missing');
	const gates = evidence.gates ?? {};
	for (const [gate, spec] of Object.entries(SCHEMA)) {
		const metrics = gates[gate];
		if (!metrics) {
			problems.push(`gate ${gate} is missing`);
			continue;
		}
		for (const key of spec.required) {
			if (!(key in metrics)) {
				problems.push(`gate ${gate} is missing metric ${key}`);
				continue;
			}
			const value = metrics[key];
			const nullable = spec.nullable.includes(key);
			if (value === null) {
				if (!nullable) problems.push(`gate ${gate}.${key} must be a number, got null`);
			} else if (!metricOk(spec, value)) {
				problems.push(`gate ${gate}.${key} must be a non-negative integer, got ${JSON.stringify(value)}`);
			}
		}
		for (const key of Object.keys(metrics)) {
			if (!spec.required.includes(key) && metrics[key] !== null && !metricOk(spec, metrics[key])) {
				problems.push(`gate ${gate}.${key} carries a value but is not a declared metric`);
			}
		}
	}
	const runs = evidence.runs ?? {};
	for (const key of RUN_KEYS) {
		if (!(key in runs)) problems.push(`runs.${key} is missing (empty string means "not run")`);
		else if (typeof runs[key] !== 'string') problems.push(`runs.${key} must be a string`);
		else if (runs[key] && !/^\d+$/.test(runs[key])) problems.push(`runs.${key} is not a workflow run id: ${runs[key]}`);
	}
	problems.push(...checkProvenance(evidence));
	return problems;
}

/** Every non-null metric must name where it came from. */
function checkProvenance(evidence) {
	const problems = [];
	const provenance = evidence.provenance ?? {};
	const isCiSource = (source) =>
		source &&
		typeof source.run === 'string' &&
		/^\d+$/.test(source.run) &&
		typeof source.job === 'string' &&
		source.job.length > 0 &&
		typeof source.conclusion === 'string' &&
		source.conclusion.length > 0;
	const isLocalSource = (source) =>
		source && source.local === true && typeof source.note === 'string' && source.note.length > 0;

	for (const [gate, metrics] of Object.entries(evidence.gates ?? {})) {
		const measured = Object.keys(metrics).filter((key) => metrics[key] !== null);
		if (measured.length === 0) continue;
		const entry = provenance[gate];
		if (!entry) {
			problems.push(`provenance.${gate} is missing: ${measured.length} measured metric(s) with no source`);
			continue;
		}
		const overrides = entry.metrics ?? {};
		for (const key of measured) {
			const source = overrides[key] ?? entry;
			if (overrides[key] && !(key in metrics)) {
				problems.push(`provenance.${gate}.metrics.${key} does not name a metric of that gate`);
				continue;
			}
			if (!isCiSource(source) && !isLocalSource(source)) {
				problems.push(
					`provenance.${gate}.${key} needs either run+job+conclusion or local:true with a note`
				);
			}
		}
	}
	return problems;
}

function printEvidence(evidence) {
	console.log(`evidence for ${evidence.sha} (${evidence.generated_at})`);
	console.log(`environment: ${evidence.environment.os}, cargo ${evidence.environment.cargo}, node ${evidence.environment.node}`);
	console.log('');
	const rows = [];
	for (const [gate, metrics] of Object.entries(evidence.gates ?? {})) {
		for (const [key, value] of Object.entries(metrics)) {
			rows.push([gate, key, value === null ? 'NOT MEASURED' : value]);
		}
	}
	const width = Math.max(...rows.map((r) => r[0].length));
	for (const [gate, key, value] of rows) {
		console.log(`  ${gate.padEnd(width)}  ${key.padEnd(22)} ${value}`);
	}
	console.log('');
	for (const [gate, source] of Object.entries(evidence.provenance ?? {})) {
		const where = source.local
			? `local — ${source.note}`
			: `run ${source.run} / ${source.job} (${source.conclusion})${source.artifact ? ` / ${source.artifact}` : ''}`;
		console.log(`  proof ${gate.padEnd(width)} ${where}`);
	}
	console.log('');
	for (const [key, value] of Object.entries(evidence.runs ?? {})) {
		console.log(`  run ${key.padEnd(18)} ${value || 'not run'}`);
	}
}

function mergeFragments(dir) {
	const evidence = readEvidence();
	const problems = [];
	for (const name of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
		const path = join(dir, name);
		let fragment;
		try {
			fragment = JSON.parse(readFileSync(path, 'utf8'));
		} catch (error) {
			problems.push(`${name}: not valid JSON (${error.message})`);
			continue;
		}
		if (!fragment.gate || !SCHEMA[fragment.gate]) {
			problems.push(`${name}: unknown gate ${JSON.stringify(fragment.gate)}`);
			continue;
		}
		// A fragment measured on a different commit is not evidence about this one.
		if (!evidence.sha.startsWith(String(fragment.sha)) && !String(fragment.sha).startsWith(evidence.sha)) {
			problems.push(`${name}: measured on ${fragment.sha}, evidence is for ${evidence.sha}`);
			continue;
		}
		if (fragment.generated_at && !isIso(fragment.generated_at)) {
			problems.push(`${name}: generated_at is not ISO-8601 Z`);
		}
		evidence.gates[fragment.gate] = { ...(evidence.gates[fragment.gate] ?? {}), ...fragment.metrics };
		if (fragment.provenance) {
			evidence.provenance = evidence.provenance ?? {};
			evidence.provenance[fragment.gate] = { ...(evidence.provenance[fragment.gate] ?? {}), ...fragment.provenance };
		}
		console.log(`merged ${name}: ${fragment.gate}`);
	}
	if (problems.length) {
		for (const problem of problems) console.error(`  ${problem}`);
		fail(`${problems.length} fragment(s) rejected; nothing was written`);
	}
	writeFileSync(EVIDENCE, JSON.stringify(evidence, null, '\t') + '\n', 'utf8');
	console.log(`wrote ${rel(EVIDENCE)}`);
}

function usage() {
	console.error('usage: collect-evidence.mjs print|check|merge <dir>');
	process.exit(2);
}

const [, , command, argument] = process.argv;
switch (command) {
	case 'print': {
		printEvidence(readEvidence());
		break;
	}
	case 'check': {
		const evidence = readEvidence();
		requireCommit(evidence.sha);
		const problems = checkEvidence(evidence);
		if (problems.length) {
			for (const problem of problems) console.error(`  ${problem}`);
			fail(`${problems.length} problem(s) in ${rel(EVIDENCE)}`);
		}
		console.log(`evidence: OK (${rel(EVIDENCE)}, sha ${evidence.sha}, ${Object.keys(evidence.gates).length} gates)`);
		break;
	}
	case 'merge': {
		if (!argument) usage();
		mergeFragments(argument);
		const problems = checkEvidence(readEvidence());
		if (problems.length) {
			for (const problem of problems) console.error(`  ${problem}`);
			fail('merged file does not validate');
		}
		console.log('evidence: merged and valid');
		break;
	}
	default:
		usage();
}
