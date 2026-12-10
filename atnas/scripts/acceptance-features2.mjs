#!/usr/bin/env node
// Acceptance test for archives, batch rename, scheduler and snapshot file browsing.
// Runs against the deployed appliance and cleans up after itself.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const BASE = 'https://192.168.118.128';
const PASSWORD = 'Jat08033500.';
const FS = '/fs/first';
const DIR = 'atnas-acc2';

let cookie = '';
let failures = 0;
function check(name, ok, detail) {
	if (ok) console.log(`  ok   ${name}`);
	else {
		console.log(`  FAIL ${name}${detail ? ` -> ${detail}` : ''}`);
		failures++;
	}
}
const rel = (p) => p.replace(/^\/fs\//, '');

async function raw(path, init = {}) {
	const res = await fetch(`${BASE}${path}`, {
		...init,
		headers: { ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) }
	});
	const sc = res.headers.get('set-cookie');
	if (sc) cookie = sc.split(';')[0];
	const text = await res.text();
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		body = text.slice(0, 400);
	}
	return { status: res.status, body };
}
const sendJson = (method, body, verb = 'POST') =>
	raw(method, {
		method: verb,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body ?? {})
	});

async function upload(name, content) {
	const form = new FormData();
	form.append('file', new Blob([content], { type: 'text/plain' }), name);
	const res = await fetch(`${BASE}/api/files/upload?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`, {
		method: 'POST',
		headers: { Cookie: cookie },
		body: form
	});
	return res.status;
}

try {
	const login = await raw('/api/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: PASSWORD })
	});
	check('login', login.status === 200, `HTTP ${login.status}`);

	const mk = await sendJson(`/api/files/mkdir?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`);
	check('mkdir', mk.status < 300, `HTTP ${mk.status}`);
	await upload('one.txt', 'alpha');
	await upload('two.txt', 'beta');

	// ---------- BATCH RENAME ----------
	const dry = await sendJson('/api/files/rename/batch', {
		items: [
			{ path: `${rel(`${FS}/${DIR}`)}/one.txt`, newName: 'two.txt' },
			{ path: `${rel(`${FS}/${DIR}`)}/two.txt`, newName: 'one.txt' }
		],
		dry_run: true
	});
	const dryBody = JSON.stringify(dry.body);
	check('batch rename dry run returns 200', dry.status === 200, `HTTP ${dry.status} ${dryBody.slice(0, 160)}`);
	check(
		'dry run detects the swap as valid (both are renamed away)',
		!dryBody.includes('"status":"conflict"'),
		dryBody.slice(0, 220)
	);
	const browseBefore = JSON.stringify((await raw(`/api/files/browse?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`)).body);
	check('dry run changed nothing', browseBefore.includes('one.txt') && browseBefore.includes('two.txt'));

	const bad = await sendJson('/api/files/rename/batch', {
		items: [{ path: `${rel(`${FS}/${DIR}`)}/one.txt`, newName: '../escape' }],
		dry_run: false
	});
	check('an invalid new name is refused', bad.status >= 400, `HTTP ${bad.status}`);

	const real = await sendJson('/api/files/rename/batch', {
		items: [{ path: `${rel(`${FS}/${DIR}`)}/one.txt`, newName: 'renamed.txt' }],
		dry_run: false
	});
	check('a real batch rename succeeds', real.status < 300, `HTTP ${real.status}`);
	const afterRename = JSON.stringify((await raw(`/api/files/browse?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`)).body);
	check('the file is renamed', afterRename.includes('renamed.txt') && !afterRename.includes('one.txt'));

	// ---------- ARCHIVE ----------
	const archive = await sendJson('/api/files/archive', {
		paths: [`${rel(`${FS}/${DIR}`)}/renamed.txt`, `${rel(`${FS}/${DIR}`)}/two.txt`],
		destination: rel(`${FS}/${DIR}`),
		name: 'bundle.zip',
		format: 'zip'
	});
	check('archive creation is accepted (job)', archive.status < 300, `HTTP ${archive.status} ${JSON.stringify(archive.body).slice(0, 160)}`);
	// give the job a moment
	await new Promise((r) => setTimeout(r, 2500));
	const listing = JSON.stringify((await raw(`/api/files/browse?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`)).body);
	check('the archive exists afterwards', listing.includes('bundle.zip'), listing.slice(0, 220));

	const extract = await sendJson('/api/files/archive/extract', {
		path: `${rel(`${FS}/${DIR}`)}/bundle.zip`,
		destination: rel(`${FS}/${DIR}`)
	});
	check('extract is accepted', extract.status < 300, `HTTP ${extract.status} ${JSON.stringify(extract.body).slice(0, 160)}`);
	await new Promise((r) => setTimeout(r, 2500));

	// a non-zip must be refused rather than guessed
	const notZip = await sendJson('/api/files/archive/extract', {
		path: `${rel(`${FS}/${DIR}`)}/renamed.txt`,
		destination: rel(`${FS}/${DIR}`)
	});
	// Before the fix this returned 202 and the failure only surfaced in the job list.
	check(
		'extracting a non-archive is refused synchronously (not as a doomed job)',
		notZip.status >= 400,
		`HTTP ${notZip.status} ${JSON.stringify(notZip.body).slice(0, 140)}`
	);

	// ---------- SCHEDULER ----------
	const list = await raw('/api/v1/scheduler/list');
	check('scheduler.list is reachable', list.status === 200, `HTTP ${list.status}`);
	const makeTask = await sendJson('/api/v1/scheduler/create', {
		name: 'acceptance task',
		schedule: 'every 30m',
		action: 'snapshot',
		params: { filesystem: 'first', subvolume: 'first' },
		enabled: true
	});
	check('scheduler.create accepts a valid task', makeTask.status < 300, `HTTP ${makeTask.status} ${JSON.stringify(makeTask.body).slice(0, 200)}`);
	const shellAction = await sendJson('/api/v1/scheduler/create', {
		name: 'rce attempt',
		schedule: 'every 30m',
		action: 'shell',
		params: { command: 'id' }
	});
	check('an arbitrary shell action is refused', shellAction.status >= 400, `HTTP ${shellAction.status}`);
	const badSchedule = await sendJson('/api/v1/scheduler/create', {
		name: 'bad cron',
		schedule: '0 3 * * *',
		action: 'snapshot',
		params: { filesystem: 'first', subvolume: 'first' }
	});
	check('an unsupported cron expression is refused', badSchedule.status >= 400, `HTTP ${badSchedule.status}`);

	// ---------- SNAPSHOT FILES ----------
	// .list is a GET with a query parameter on the REST surface, not a POST body.
	let snap = await raw('/api/v1/snapshot/list?filesystem=first');
	check('snapshot.list is reachable', snap.status === 200, `HTTP ${snap.status}`);
	let snapList = Array.isArray(snap.body) ? snap.body : (snap.body?.result ?? []);

	// Ensure there is something to browse: take a snapshot, then remove it at the end.
	let createdSnapshot = null;
	if (snapList.length === 0) {
		const made = await sendJson('/api/v1/snapshot/create', {
			filesystem: 'first',
			subvolume: 'appdata',
			name: 'atnas-acceptance-snap'
		});
		check('snapshot.create works (needed to exercise browsing)', made.status < 300, `HTTP ${made.status} ${JSON.stringify(made.body).slice(0, 160)}`);
		if (made.status < 300) {
			createdSnapshot = 'atnas-acceptance-snap';
			await new Promise((r) => setTimeout(r, 1500));
			snap = await raw('/api/v1/snapshot/list?filesystem=first');
			snapList = Array.isArray(snap.body) ? snap.body : (snap.body?.result ?? []);
		}
	}
	console.log(`  info ${snapList.length} snapshot(s) available`);

	if (createdSnapshot) {
		await sendJson('/api/v1/snapshot/delete', { filesystem: 'first', subvolume: 'appdata', name: createdSnapshot });
	}
	if (snapList.length > 0) {
		const s = snapList[0];
		const fsName = s.filesystem ?? 'first';
		const snapName = s.name ?? s.snapshot;
		// .list is a GET with query parameters - the engine answers 405 with the verb
		// it wants, which is how this was discovered.
		const browse = await raw(
			`/api/v1/snapshot_files/list?filesystem=${encodeURIComponent(fsName)}&snapshot=${encodeURIComponent(snapName)}&path=`
		);
		check(
			'snapshot_files.list browses a real snapshot',
			browse.status === 200,
			`HTTP ${browse.status} ${JSON.stringify(browse.body).slice(0, 160)}`
		);
		const escape = await raw(
			`/api/v1/snapshot_files/list?filesystem=${encodeURIComponent(fsName)}&snapshot=${encodeURIComponent("../etc")}&path=`
		);
		check('a traversal snapshot name is refused', escape.status >= 400, `HTTP ${escape.status}`);
	} else {
		console.log('  info no snapshots exist, so snapshot browsing cannot be exercised here');
	}
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	try {
		// delete every task we created
		const tasks = await raw('/api/v1/scheduler/list');
		const arr = Array.isArray(tasks.body) ? tasks.body : (tasks.body?.result ?? tasks.body?.tasks ?? []);
		for (const tk of arr) {
			if ((tk.name ?? '').startsWith('acceptance task') || (tk.name ?? '').startsWith('rce attempt') || (tk.name ?? '').startsWith('bad cron')) {
				// .delete maps to the DELETE verb with a JSON body - POST leaves the task behind.\n\t\t\t\tawait sendJson('/api/v1/scheduler/delete', { id: tk.id }, 'DELETE');
			}
		}
		await sendJson('/api/files/trash/empty', { path: rel(FS) });
		await raw(`/api/files?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}&recursive=true`, { method: 'DELETE' });
		const gone = JSON.stringify((await raw(`/api/files/browse?path=${encodeURIComponent(rel(FS))}`)).body);
		check('the appliance is left clean', !gone.includes(DIR), gone.slice(0, 200));
	} catch (e) {
		console.log(`  FAIL cleanup -> ${e.message}`);
		failures++;
	}
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
