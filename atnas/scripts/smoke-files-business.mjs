#!/usr/bin/env node
// Real-engine Files business gate (v3.5 P0).
//
// This is NOT a UI mock and does not synthesize file results: every step below
// calls the same engine HTTP endpoints the Files page calls, against the real
// hermetic stack. The browser interaction gate separately drives the list/grid
// toggle, context menu and Delete→Undo through real input events.
//
// Coverage: browse, upload, previewed text content + edit, permissions change
// and refusal, single rename, copy job, move, ZIP archive job, extract job,
// batch-rename dry-run + apply, recycle bin list/restore/purge, cleanup proof.
//
// Usage:
//   node atnas/scripts/smoke-files-business.mjs --base http://127.0.0.1:8080 \
//     --password <pw> [--dir <filesystem-relative-root>]
//
// --dir defaults to the first directory under /fs (the isolated hermetic
// fixture created by Browser E2E). The gate always creates its own timestamped
// subdirectory and removes it, then compares the root listing to its baseline.

import { Buffer } from 'node:buffer';

const args = Object.fromEntries(
	process.argv.slice(2).reduce((acc, cur, i, all) => {
		if (cur.startsWith('--')) acc.push([cur.slice(2), all[i + 1]]);
		return acc;
	}, [])
);
const BASE = String(args.base ?? '').replace(/\/$/, '');
const PASSWORD = args.password;
if (!BASE || !PASSWORD) {
	console.error('usage: smoke-files-business.mjs --base <url> --password <pw> [--dir root]');
	process.exit(2);
}
if (BASE.startsWith('https:')) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

let cookie = '';
let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
	if (ok) {
		passed++;
		console.log(`  ok   ${name}`);
	} else {
		failed++;
		console.log(`  FAIL ${name}${detail ? ` -> ${detail}` : ''}`);
	}
}

async function raw(path, init = {}) {
	const headers = { ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) };
	const res = await fetch(`${BASE}${path}`, { ...init, headers });
	const setCookie = res.headers.getSetCookie?.()[0] ?? res.headers.get('set-cookie');
	if (setCookie) cookie = setCookie.split(';')[0];
	const text = await res.text();
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		body = text.slice(0, 300);
	}
	return { status: res.status, body };
}

const post = (path, body, method = 'POST') =>
	raw(path, {
		method,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body ?? {})
	});
const enc = (value) => encodeURIComponent(value);

async function upload(dir, name, content) {
	const form = new FormData();
	form.append('file', new Blob([content], { type: 'text/plain' }), name);
	return raw(`/api/files/upload?path=${enc(dir)}`, { method: 'POST', body: form });
}

async function list(dir) {
	const res = await raw(`/api/files/browse?path=${enc(dir)}`);
	return { status: res.status, entries: res.body?.entries ?? [], body: res.body };
}

async function names(dir) {
	return (await list(dir)).entries.map((entry) => entry.name).sort();
}

async function content(path) {
	const res = await fetch(`${BASE}/api/files/content?path=${enc(path)}`, {
		headers: cookie ? { Cookie: cookie } : {}
	});
	return { status: res.status, text: await res.text() };
}

async function waitJob(jobId, label) {
	const deadline = Date.now() + 30000;
	while (Date.now() < deadline) {
		const res = await raw('/api/files/jobs');
		const jobs = Array.isArray(res.body) ? res.body : [];
		const job = jobs.find((item) => item.id === jobId);
		if (!job) {
			await new Promise((r) => setTimeout(r, 250));
			continue;
		}
		if (job.state !== 'running' && job.state !== 'queued') {
			check(`${label} job completes`, job.state === 'succeeded', JSON.stringify(job).slice(0, 300));
			return job;
		}
		await new Promise((r) => setTimeout(r, 400));
	}
	check(`${label} job completes`, false, 'timeout waiting for /api/files/jobs');
	return null;
}

async function exists(path) {
	const res = await raw(`/api/files/stat?path=${enc(path)}`);
	return res.status === 200;
}

const stamp = Date.now().toString(36);
const runName = `atnas-files-business-${stamp}`;
let root = args.dir;
let runDir;
let rootBefore = [];

try {
	const login = await raw('/api/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: PASSWORD })
	});
	check('admin login succeeds', login.status === 200, `HTTP ${login.status}`);
	if (login.status !== 200) throw new Error('login failed');

	if (!root) {
		const rootListing = await list('');
		root = rootListing.entries.find((entry) => entry.is_dir)?.name;
		if (!root) throw new Error('no directory under /fs to host the isolated fixture');
	}
	root = root.replace(/^\/+|\/+$/g, '');
	runDir = root ? `${root}/${runName}` : runName;
	if (!root) {
		const roots = (await list('')).entries.filter((entry) => entry.is_dir);
		if (roots.length === 0) {
			check('filesystem fixture is reachable under /fs', false, 'no directories under /fs');
			throw new Error('no files fixture');
		}
	}
	rootBefore = await names(root);

	check(
		'isolated run directory is created under the fixture root',
		(await post(`/api/files/mkdir?path=${enc(runDir)}`)).status < 300
	);
	for (const sub of ['source', 'copy', 'moved', 'unpacked']) {
		check(
			`fixture subdirectory ${sub} is created`,
			(await post(`/api/files/mkdir?path=${enc(`${runDir}/${sub}`)}`)).status < 300
		);
	}

	check('upload alpha.txt', (await upload(`${runDir}/source`, 'alpha.txt', 'alpha-original')).status < 300);
	check('upload beta.txt', (await upload(`${runDir}/source`, 'beta.txt', 'beta-original')).status < 300);
	check('upload notes.md', (await upload(`${runDir}/source`, 'notes.md', 'notes-original')).status < 300);

	const sourceBefore = await names(`${runDir}/source`);
	check(
		'opening the directory lists all uploaded files',
		['alpha.txt', 'beta.txt', 'notes.md'].every((name) => sourceBefore.includes(name)),
		sourceBefore.join(', ')
	);

	const alphaPath = `${runDir}/source/alpha.txt`;
	check('file preview returns the stored content', (await content(alphaPath)).text === 'alpha-original');
	const edited = await raw(`/api/files/content?path=${enc(alphaPath)}`, {
		method: 'PUT',
		headers: { 'Content-Type': 'text/plain; charset=utf-8' },
		body: 'alpha-edited'
	});
	check('text edit saves through the content endpoint', edited.status < 300 && (await content(alphaPath)).text === 'alpha-edited');

	const stat0 = await raw(`/api/files/stat?path=${enc(alphaPath)}`);
	const mode0 = stat0.body?.mode;
	const readOnlyGroup = {
		owner: { read: true, write: true, execute: false },
		group: { read: true, write: false, execute: false },
		other: { read: false, write: false, execute: false },
		setuid: false,
		setgid: false,
		sticky: false
	};
	check('permission edit to 0640 succeeds', (await post('/api/files/chmod', { path: alphaPath, mode: readOnlyGroup })).status < 300);
	const stat1 = await raw(`/api/files/stat?path=${enc(alphaPath)}`);
	check('permission edit is observable as 0640', stat1.body?.mode === '0640', JSON.stringify(stat1.body).slice(0, 160));
	const denied = await post('/api/files/chmod', {
		path: alphaPath,
		mode: { ...readOnlyGroup, setuid: true }
	});
	check('permission refusal: setuid without allow_special is rejected', denied.status >= 400, `HTTP ${denied.status}`);
	check(
		'permission refusal: traversal outside /fs is rejected',
		(await raw('/api/files/stat?path=../../etc/passwd')).status >= 400
	);
	if (typeof mode0 === 'string' && /^[0-7]{4}$/.test(mode0)) {
		const restored = {
			owner: { read: true, write: mode0[2] !== '4' && mode0[2] !== '5', execute: mode0[2] === '5' || mode0[2] === '7' },
			group: { read: mode0[3] === '4' || mode0[3] === '5' || mode0[3] === '6' || mode0[3] === '7', write: false, execute: false },
			other: { read: mode0[4] === '4' || mode0[4] === '5' || mode0[4] === '6' || mode0[4] === '7', write: false, execute: false },
			setuid: false,
			setgid: false,
			sticky: false
		};
		await post('/api/files/chmod', { path: alphaPath, mode: restored });
	}

	const rename = await post('/api/files/rename', {
		from: `${runDir}/source/notes.md`,
		to: `${runDir}/source/notes-renamed.md`
	});
	const sourceAfterRename = await names(`${runDir}/source`);
	check(
		'single rename renames the file in place',
		rename.status < 300 && sourceAfterRename.includes('notes-renamed.md') && !sourceAfterRename.includes('notes.md'),
		sourceAfterRename.join(', ')
	);

	const copy = await post('/api/files/copy', {
		items: [{ from: alphaPath, to: `${runDir}/copy/alpha-copy.txt` }]
	});
	check('copy is accepted by the engine as a job', copy.status < 300, `HTTP ${copy.status} ${JSON.stringify(copy.body).slice(0, 120)}`);
	await waitJob(copy.body?.id, 'copy');
	check('copied file contains the edited content', (await content(`${runDir}/copy/alpha-copy.txt`)).text === 'alpha-edited');

	const move = await post('/api/files/rename', {
		from: `${runDir}/source/beta.txt`,
		to: `${runDir}/moved/beta.txt`
	});
	const sourceAfterMove = await names(`${runDir}/source`);
	check(
		'move relocates the file between folders',
		move.status < 300 && !sourceAfterMove.includes('beta.txt') && (await names(`${runDir}/moved`)).includes('beta.txt'),
		sourceAfterMove.join(', ')
	);

	const archive = await post('/api/files/archive', {
		paths: [alphaPath, `${runDir}/source/notes-renamed.md`],
		destination: runDir,
		name: 'bundle.zip',
		format: 'zip'
	});
	check('compress is accepted by the engine as a job', archive.status < 300, `HTTP ${archive.status}`);
	await waitJob(archive.body?.id, 'compress');
	check('compressed bundle.zip exists', (await names(runDir)).includes('bundle.zip'));

	const extract = await post('/api/files/archive/extract', {
		path: `${runDir}/bundle.zip`,
		destination: `${runDir}/unpacked`,
		overwrite: true
	});
	check('extract is accepted by the engine as a job', extract.status < 300, `HTTP ${extract.status}`);
	await waitJob(extract.body?.id, 'extract');
	const extractedAlpha = `${runDir}/unpacked/alpha.txt`;
	check('extracted archive restores alpha.txt content', (await exists(extractedAlpha)) && (await content(extractedAlpha)).text === 'alpha-edited');

	const batchDry = await post('/api/files/rename/batch', {
		items: [{ path: `${runDir}/copy/alpha-copy.txt`, newName: 'alpha-batch.txt' }],
		dry_run: true
	});
	check('batch-rename dry-run succeeds', batchDry.status === 200, `HTTP ${batchDry.status}`);
	check('batch-rename dry-run changed nothing', (await names(`${runDir}/copy`)).includes('alpha-copy.txt'));
	const batchApply = await post('/api/files/rename/batch', {
		items: [{ path: `${runDir}/copy/alpha-copy.txt`, newName: 'alpha-batch.txt' }],
		dry_run: false
	});
	check(
		'batch-rename applies and renames the file',
		batchApply.status === 200 && (await names(`${runDir}/copy`)).includes('alpha-batch.txt'),
		JSON.stringify(batchApply.body).slice(0, 160)
	);

	const deleted = await raw(`/api/files?path=${enc(alphaPath)}`, { method: 'DELETE' });
	const binId = deleted.body?.id;
	check('delete moves alpha.txt to the recycle bin', deleted.status === 200 && !!binId, JSON.stringify(deleted.body).slice(0, 160));
	const trash = await raw(`/api/files/trash?path=${enc(runDir)}`);
	const trashRows = trash.body?.entries ?? [];
	const trashed = trashRows.find((row) => row.id === binId);
	check('recycle bin lists the deleted entry', !!trashed && trashed.name === 'alpha.txt', JSON.stringify(trashRows).slice(0, 200));
	const restore = await post('/api/files/trash/restore', { id: binId });
	check(
		'Undo/restore puts alpha.txt back with its edited content',
		restore.status === 200 && (await names(`${runDir}/source`)).includes('alpha.txt') && (await content(alphaPath)).text === 'alpha-edited'
	);
	const deletedAgain = await raw(`/api/files?path=${enc(alphaPath)}`, { method: 'DELETE' });
	check('second delete returns a bin id', deletedAgain.status === 200 && !!deletedAgain.body?.id);
	const purge = await post('/api/files/trash/purge', { ids: [deletedAgain.body?.id] });
	check(
		'permanent delete removes only the named bin entry',
		purge.status === 200 && !(await names(`${runDir}/source`)).includes('alpha.txt'),
		`HTTP ${purge.status} ${JSON.stringify(purge.body).slice(0, 120)}`
	);

	// Cleanup is part of the gate: remove the run directory, purge its recycle
	// entry, then prove the fixture root is back to its pre-run listing.
	const removed = await raw(`/api/files?path=${enc(runDir)}&recursive=true`, { method: 'DELETE' });
	check('cleanup: isolated run directory removed', removed.status < 300, `HTTP ${removed.status}`);
	const remainingTrash = await raw(`/api/files/trash?path=${enc(runDir)}`);
	const ids = (remainingTrash.body?.entries ?? []).map((row) => row.id).filter(Boolean);
	if (ids.length > 0) await post('/api/files/trash/purge', { ids });
	const rootAfter = await names(root);
	check(
		'cleanup: fixture root listing equals its baseline',
		JSON.stringify(rootAfter) === JSON.stringify(rootBefore),
		`before=${rootBefore.join(', ')} after=${rootAfter.join(', ')}`
	);
} catch (error) {
	check('harness ran to completion without throwing', false, String(error?.stack ?? error).slice(0, 500));
}

console.log('');
console.log(
	failed === 0
		? `PASS — files business gate: ${passed} assertions, 0 failed`
		: `FAIL — files business gate: ${passed} passed, ${failed} failed`
);
process.exit(failed === 0 ? 0 : 1);
