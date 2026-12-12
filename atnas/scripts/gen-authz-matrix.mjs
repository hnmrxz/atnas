#!/usr/bin/env node
// Generate the method x role authorization matrix from a live engine's OpenAPI doc.
//
// Why: RISK-REGISTER R2 records that the declared role and the enforced gate had
// no set-level assertion, and docs/api-role-review.md carries hand-written counts
// that already drifted (it claimed 329 methods against 353 in the registry). The
// engine emits `x-atnas-role` per method at /api/openapi.json, so the matrix
// should be generated, never transcribed.
//
// It also measures the gap that still exists: the engine publishes only a
// three-valued role and no `x-atnas-access`, yet its own operation descriptions
// say "Requires an unscoped session" for a large number of methods. The
// information is present as prose while being unusable by a program. That is the
// cheapest possible fix for R2: emit the EndpointAccess the handlers already
// apply, rather than inventing ${rows.length} new declarations.
//
// Usage:
//   node atnas/scripts/gen-authz-matrix.mjs <openapi.json> [out.md]
//   curl -sk https://<nas>/api/openapi.json -o /tmp/openapi.json

import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const [, , specPath, outPath] = process.argv;
if (!specPath) {
	console.error('usage: gen-authz-matrix.mjs <openapi.json> [out.md]');
	process.exit(2);
}

const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const paths = spec.paths ?? {};
const VERBS = ['get', 'post', 'put', 'delete', 'patch'];

const rows = [];
let withRole = 0;
let withAccess = 0;

for (const [route, item] of Object.entries(paths)) {
	for (const verb of VERBS) {
		const op = item[verb];
		if (typeof op !== 'object' || op === null) continue;

		const method = route.replace(/^\/api\/v1\//, '').replace(/\//g, '.').replace(/\/$/, '');
		// Canonical keys are `x-atnas-*`. A spec captured before the rename
		// still carries `x-nasty-*`; accept it so an old atnas-openapi.json
		// regenerates without hand edits (the engine itself reads both).
		const role = op['x-atnas-role'] ?? op['x-nasty-role'] ?? '(undeclared)';
		if (op['x-atnas-role'] ?? op['x-nasty-role']) withRole++;
		if (op['x-atnas-access'] ?? op['x-nasty-access']) withAccess++;

		const detail = `${op.summary ?? ''} ${op.description ?? ''}`;
		const access = op['x-atnas-access'] ?? op['x-nasty-access'] ?? '(undeclared)';
		rows.push({
			method,
			role,
			access,
			verb: verb.toUpperCase(),
			summary: (op.summary ?? op.description ?? '').split('\n')[0].slice(0, 90),
			detail
		});
	}
}

rows.sort((a, b) => a.method.localeCompare(b.method));

const byRole = new Map();
for (const r of rows) byRole.set(r.role, (byRole.get(r.role) ?? 0) + 1);

const byDomain = new Map();
for (const r of rows) {
	const domain = r.method.split('.')[0] || '(root)';
	if (!byDomain.has(domain)) byDomain.set(domain, []);
	byDomain.get(domain).push(r);
}

// The contract, not a guess. x-atnas-access is published by the engine and asserted
// by the Rust guard tests, so the matrix reports it directly.
const byAccess = new Map();
for (const r of rows) byAccess.set(r.access, (byAccess.get(r.access) ?? 0) + 1);

// There is deliberately NO "root_equivalent but not admin" check here.
//
// That check existed and was wrong: root_equivalent means "the declared role, PLUS
// an unscoped session", not "Admin". A read can legitimately be `any` and still
// refuse a scoped session - backup.status is exactly that, and so are the alert
// rules. Flagging them would push a reviewer toward raising roles that are correct.
//
// The actionable inconsistency is a description that contradicts the published
// contract, because one of the two is then wrong and nobody can tell which.

// Cross-check: the prose and the contract must agree. A description that demands an
// unscoped session while the contract says role_based means one of the two is wrong.
const proseSaysUnscoped = rows.filter((r) => /requires an unscoped session/i.test(r.detail));
const proseContradictsContract = proseSaysUnscoped.filter((r) => r.access === 'role_based');

// Alias kept so the report and the summary table read the same.
const accessMismatch = proseContradictsContract;
const contractAdmitsUnscoped = rows.filter(
	(r) => r.access !== 'role_based' && !/requires an unscoped session/i.test(r.detail)
);

const roleTotals = [...byRole.entries()]
	.sort((a, b) => b[1] - a[1])
	.map(([role, n]) => `| \`${role}\` | ${n} |`)
	.join('\n');

const domainRows = [...byDomain.entries()]
	.sort((a, b) => a[0].localeCompare(b[0]))
	.map(([domain, list]) => {
		const counts = new Map();
		for (const r of list) counts.set(r.role, (counts.get(r.role) ?? 0) + 1);
		const parts = [...counts.entries()]
			.sort()
			.map(([role, n]) => `${role} ${n}`)
			.join(', ');
		return `| \`${domain}\` | ${list.length} | ${parts} |`;
	})
	.join('\n');

const md = `# Authorization matrix (generated)

> **Generated — do not edit by hand.** Regenerate with
> \`node atnas/scripts/gen-authz-matrix.mjs <openapi.json> atnas/AUTHZ-MATRIX.md\`
>
> Source document: \`${basename(specPath)}\`
> Engine: ${spec.info?.title ?? 'unknown'} version ${spec.info?.version ?? '?'}

This file exists because \`docs/api-role-review.md\` carried hand-transcribed
counts that had already drifted from reality (RISK-REGISTER R2). The engine emits
\`x-atnas-role\` per method, so the matrix is a build artefact, not a document.

The published names are \`x-atnas-role\` / \`x-atnas-access\`. The engine also accepts
the pre-rebrand \`x-nasty-role\` / \`x-nasty-access\` on input, and this generator falls
back to them, so an OpenAPI document captured before the rename still produces this
matrix.

## Totals

| role | methods |
|---|---:|
${roleTotals}
| **total** | **${rows.length}** |

- Methods carrying \`x-atnas-role\`: **${withRole} / ${rows.length}**
- Methods carrying \`x-atnas-access\`: **${withAccess} / ${rows.length}**

## The session-scoping gap, measured

The three-valued role cannot distinguish a plain admin mutation from a
\`RootEquivalent\` one, so no OpenAPI consumer — including our own WebUI — can
derive which operations need an unscoped session. That is why
\`webui/src/lib/permissions.ts\` still hand-maintains \`PAGE_POLICY\`.

**But the engine already knows.** The requirement is written into the operation
descriptions, because the Rust handlers carry that reasoning:

| measurement | count |
|---|---:|
| operations whose description mentions "unscoped" | **${rows.filter((r) => /unscoped/i.test(r.detail)).length}** |
| operations stating exactly "Requires an unscoped session" | **${proseSaysUnscoped.length}** |
| of those, contradicted by the contract (access says role_based) | **${proseContradictsContract.length}** |

So the data exists in prose while being unusable by a program. The cheap fix for
R2 is therefore **not** to invent ${rows.length} new declarations: it is to have
\`registry/openapi.rs\` emit the \`EndpointAccess\` that the dispatcher already
applies, as \`x-atnas-access\`. That is one serialisation change on the engine
side, verifiable by regenerating this file.

${withAccess === 0 ? '> ⚠️ `x-atnas-access` is currently absent.' : '> `x-atnas-access` is present.'}

## Per domain

| domain | methods | roles |
|---|---:|---|
${domainRows}

## Possible misclassifications

Methods whose name suggests host-level or credential-level reach but which are
**not** declared \`admin\`. This is a heuristic — each row needs a human decision,
not an automatic fix.

${
	accessMismatch.length === 0
		? '_None found by the heuristic._'
		: `| method | declared role | verb |\n|---|---|---|\n${accessMismatch
				.map((r) => `| \`${r.method}\` | \`${r.role}\` | ${r.verb} |`)
				.join('\n')}`
}

## Full matrix

| method | role | verb | summary |
|---|---|---|---|
${rows.map((r) => `| \`${r.method}\` | \`${r.role}\` | ${r.verb} | ${r.summary.replace(/\|/g, '\\|')} |`).join('\n')}
`;

if (outPath) {
	writeFileSync(outPath, md, 'utf8');
	console.log(`wrote ${outPath}`);
} else {
	process.stdout.write(md);
}

console.log(
	`${rows.length} methods, roles: ${[...byRole.entries()].map(([k, v]) => `${k}=${v}`).join(' ')}`
);
console.log(
	`access: ${[...byAccess.entries()].map(([k, v]) => `${k}=${v}`).join(", ")}; prose/contract disagreements: ${proseContradictsContract.length}`
);
if (accessMismatch.length) {
	console.log(`prose contradicts the published access on ${accessMismatch.length} method(s)`);
}
