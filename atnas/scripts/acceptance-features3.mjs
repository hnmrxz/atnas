#!/usr/bin/env node
// Acceptance test for the permissions editor and snapshot retention against the live box.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const BASE = 'https://192.168.118.128';
const PASSWORD = 'Jat08033500.';
const FS = '/fs/first';
const DIR = 'atnas-acc3';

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
	try { body = JSON.parse(text); } catch { body = text.slice(0, 300); }
	return { status: res.status, body };
}
const sendJson = (path, body, verb = 'POST') =>
	raw(path, { method: verb, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });

try {
	const login = await raw('/api/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: PASSWORD })
	});
	check('login', login.status === 200, `HTTP ${login.status}`);

	await sendJson(`/api/files/mkdir?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`);

	// make a file to chmod
	const form = new FormData();
	form.append('file', new Blob(['perm-test'], { type: 'text/plain' }), 'target.txt');
	const up = await fetch(`${BASE}/api/files/upload?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`, {
		method: 'POST',
		headers: { Cookie: cookie },
		body: form
	});
	check('upload a file to chmod', up.status < 300, `HTTP ${up.status}`);

	const p = rel(`${FS}/${DIR}`) + '/target.txt';

	// ---------- PERMISSIONS ----------
	const stat = await raw(`/api/files/stat?path=${encodeURIComponent(p)}`);
	check('stat returns 200', stat.status === 200, `HTTP ${stat.status} ${JSON.stringify(stat.body).slice(0, 160)}`);
	const mode0 = stat.body?.mode;
	const symbolic0 = stat.body?.symbolic;
	console.log(`  info mode=${mode0} symbolic=${symbolic0}`);
	check('stat reports an octal mode and a symbolic form', Boolean(mode0) && Boolean(symbolic0));

	const readOnlyMode = {
		owner: { read: true, write: true, execute: false },
		group: { read: true, write: false, execute: false },
		other: { read: false, write: false, execute: false },
		setuid: false,
		setgid: false,
		sticky: false
	};
	const chmod = await sendJson('/api/files/chmod', { path: p, mode: readOnlyMode });
	check('chmod succeeds', chmod.status < 300, `HTTP ${chmod.status} ${JSON.stringify(chmod.body).slice(0, 160)}`);
	const stat2 = await raw(`/api/files/stat?path=${encodeURIComponent(p)}`);
	check('the mode actually changed to 0640', stat2.body?.mode === '0640', `${stat2.body?.mode}`);
	check('the symbolic form agrees (-rw-r-----)', stat2.body?.symbolic === '-rw-r-----', `${stat2.body?.symbolic}`);

	// setuid must be refused without the explicit flag
	const setuid = await sendJson('/api/files/chmod', {
		path: p,
		mode: { ...readOnlyMode, setuid: true }
	});
	check('setuid on a file is refused without allow_special', setuid.status >= 400, `HTTP ${setuid.status} ${JSON.stringify(setuid.body).slice(0, 140)}`);

	// a path outside the filesystem must be refused
	const escape = await raw(`/api/files/stat?path=${encodeURIComponent('../../etc/shadow')}`);
	check('a traversal path is refused', escape.status >= 400, `HTTP ${escape.status}`);

	// chown needs an id
	const chownEmpty = await sendJson('/api/files/chown', { path: p });
	check('chown with no uid/gid is refused', chownEmpty.status >= 400, `HTTP ${chownEmpty.status}`);

	// ---------- RETENTION ----------
	const policyList = await raw('/api/v1/snapshot_policy/list?filesystem=first');
	check('snapshot_policy.list is reachable', policyList.status === 200, `HTTP ${policyList.status}`);

	const setPolicy = await sendJson(
		'/api/v1/snapshot_policy/set',
		{ filesystem: 'first', subvolume: 'appdata', keep_last: 2, keep_daily: 3, enabled: true },
		'PUT'
	);
	check('snapshot_policy.set accepts a policy', setPolicy.status < 300, `HTTP ${setPolicy.status} ${JSON.stringify(setPolicy.body).slice(0, 160)}`);

	const keepNothing = await sendJson(
		'/api/v1/snapshot_policy/set',
		{ filesystem: 'first', subvolume: 'appdata', keep_last: 0, keep_daily: 0, enabled: true },
		'PUT'
	);
	check('a policy that keeps nothing is refused', keepNothing.status >= 400, `HTTP ${keepNothing.status}`);

	const preview = await sendJson('/api/v1/snapshot_policy/preview', { filesystem: 'first', subvolume: 'appdata' });
	check('preview returns a plan', preview.status === 200, `HTTP ${preview.status} ${JSON.stringify(preview.body).slice(0, 200)}`);

	// apply WITHOUT dry_run:false must not delete anything
	const applyDefault = await sendJson('/api/v1/snapshot_policy/apply', { filesystem: 'first', subvolume: 'appdata' });
	const defaultDeletes = Array.isArray(applyDefault.body?.deleted) ? applyDefault.body.deleted.length : 0;
	check('apply without an explicit dry_run:false deletes nothing', defaultDeletes === 0, `deleted ${defaultDeletes}`);

	// cleanup
	await sendJson('/api/v1/snapshot_policy/delete', { filesystem: 'first', subvolume: 'appdata' }, 'DELETE');
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	try {
		await sendJson('/api/files/trash/empty', { path: rel(FS) });
		await raw(`/api/files?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}&recursive=true`, { method: 'DELETE' });
		const entries = (await raw(`/api/files/browse?path=${encodeURIComponent(rel(FS))}`)).body?.entries ?? [];
		check('the appliance is left clean', !entries.some((e) => e.name === DIR), JSON.stringify(entries.map((e) => e.name)).slice(0, 200));
	} catch (e) {
		console.log(`  FAIL cleanup -> ${e.message}`);
		failures++;
	}
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
