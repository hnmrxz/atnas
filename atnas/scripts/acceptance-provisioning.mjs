#!/usr/bin/env node
// Provenance test for the differentiator: installing a template with dedicated storage
// must create a real bcachefs subvolume, rewrite the data paths into it, bind a snapshot
// retention policy, and schedule snapshot tasks - then we tear it all down.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const BASE = 'https://192.168.118.128';
const PASSWORD = 'Jat08033500.';
const TEMPLATE = process.argv[2] ?? 'memos';
const APP = `atnas-prov-${Date.now().toString(36)}`;
const SUBVOL = `app-prov-${Date.now().toString(36)}`;

let cookie = '';
let failures = 0;
function check(name, ok, detail) {
	if (ok) console.log(`  ok   ${name}`);
	else {
		console.log(`  FAIL ${name}${detail ? ` -> ${detail}` : ''}`);
		failures++;
	}
}
async function raw(path, init = {}) {
	const res = await fetch(`${BASE}${path}`, {
		...init,
		headers: { ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) }
	});
	const sc = res.headers.get('set-cookie');
	if (sc) cookie = sc.split(';')[0];
	const text = await res.text();
	let body;
	try { body = JSON.parse(text); } catch { body = text.slice(0, 400); }
	return { status: res.status, body };
}
const sendJson = (path, body, verb = 'POST') =>
	raw(path, { method: verb, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
const asArray = (b) => (Array.isArray(b) ? b : (b?.result ?? []));

let provisioned = null;
try {
	const login = await raw('/api/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: PASSWORD })
	});
	check('login', login.status === 200, `HTTP ${login.status}`);

	const list = await raw('/api/v1/apps/template/list');
	const rows = asArray(list.body);
	const ids = rows.map((r) => r.id);
	check('14 templates are installed', rows.length === 14, `${rows.length}: ${ids.join(', ')}`);
	check('the P1 batch is present', ['vaultwarden', 'home_assistant', 'adguard_home', 'uptime_kuma', 'gitea', 'portainer', 'memos', 'seafile'].every((id) => ids.includes(id)), ids.join(', '));
	const broken = rows.filter((r) => r.valid === false);
	check('no shipped template is broken', broken.length === 0, JSON.stringify(broken.map((b) => b.id)));

	const one = await raw(`/api/v1/apps/template/get?id=${encodeURIComponent(TEMPLATE)}`);
	const tpl = one.body?.template ?? one.body;
	const params = tpl?.params ?? [];
	check(`${TEMPLATE} has params to fill`, params.length > 0, `${params.length}`);

	// build params: every filesystem_path under a subvolume we ask the engine to create
	const installParams = {};
	let portBase = 26000;
	for (const p of params) {
		if (p.kind === 'filesystem_path') installParams[p.id] = `/fs/first/${SUBVOL}/data-${p.id}`;
		else if (p.kind === 'port') installParams[p.id] = portBase++;
		else if (p.kind === 'text') {
			if (p.pattern && !/^[A-Za-z0-9_-]*$/.test('UTC')) continue;
			installParams[p.id] = p.default ?? 'UTC';
		}
	}

	const install = await sendJson('/api/v1/apps/template/install', {
		id: TEMPLATE,
		name: APP,
		params: installParams,
		subvolume: { create: true, name: SUBVOL, quota_bytes: 1024 * 1024 * 1024 },
		snapshot_policy: { keep_last: 3, keep_daily: 2 },
		scheduled_snapshot: { schedule: 'daily 03:30' }
	});
	check(
		'install with dedicated storage is accepted',
		install.status < 300,
		`HTTP ${install.status} ${JSON.stringify(install.body).slice(0, 300)}`
	);
	provisioned = install.body?.provisioning ?? null;
	if (provisioned) {
		console.log(`  info provisioning: ${JSON.stringify(provisioned).slice(0, 320)}`);
		check('the result reports the subvolume it created', provisioned.subvolume === SUBVOL, `${provisioned.subvolume}`);
		check('the subvolume is reported as created (not reused)', provisioned.created === true, `${provisioned.created}`);
		check('the retention policy is reported', Boolean(provisioned.snapshot_policy), JSON.stringify(provisioned.snapshot_policy).slice(0, 160));
		check('a snapshot task is reported', Boolean(provisioned.scheduled_snapshot), JSON.stringify(provisioned.scheduled_snapshot).slice(0, 160));
	} else {
		console.log('  info no provisioning block in the result (the engine may not support it on this build)');
	}

	// the subvolume must really exist
	const subs = await raw('/api/v1/subvolume/list?filesystem=first');
	const subNames = asArray(subs.body).map((s) => s.name ?? s);
	check('the subvolume really exists on the filesystem', subNames.includes(SUBVOL), subNames.join(', '));

	// the app must be linked to its template now
	const apps = await raw('/api/v1/apps/list');
	const appRow = asArray(apps.body).find((a) => a.name === APP);
	check('the app exists', Boolean(appRow), JSON.stringify(asArray(apps.body).map((a) => a.name)).slice(0, 200));
	check('the app records the template it came from', appRow?.template_id === TEMPLATE, `${appRow?.template_id}`);

	// the retention policy must exist for the subvolume
	const pol = await raw('/api/v1/snapshot_policy/list?filesystem=first');
	const pols = asArray(pol.body);
	check(
		'a retention policy is bound to the new subvolume',
		JSON.stringify(pols).includes(SUBVOL),
		JSON.stringify(pols).slice(0, 240)
	);

	// the scheduled snapshot task must exist
	const tasks = await raw('/api/v1/scheduler/list');
	const taskList = asArray(tasks.body);
	check(
		'a snapshot task was scheduled',
		taskList.some((t) => String(t.name ?? '').includes(APP) || JSON.stringify(t).includes(SUBVOL)),
		JSON.stringify(taskList.map((t) => t.name)).slice(0, 200)
	);
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	// teardown, in reverse order, and every step is itself checked
	try {
		const apps = await raw('/api/v1/apps/list');
		if (asArray(apps.body).some((a) => a.name === APP)) {
			const rm = await sendJson('/api/v1/apps/remove', { name: APP }, 'DELETE');
			check('cleanup removes the app', rm.status < 300, `HTTP ${rm.status}`);
		}
		const tasks = await raw('/api/v1/scheduler/list');
		for (const t of asArray(tasks.body)) {
			if (String(t.name ?? '').includes(APP) || JSON.stringify(t).includes(SUBVOL)) {
				await sendJson('/api/v1/scheduler/delete', { id: t.id }, 'DELETE');
			}
		}
		const pol = await raw('/api/v1/snapshot_policy/list?filesystem=first');
		for (const p of asArray(pol.body)) {
			if (JSON.stringify(p).includes(SUBVOL)) {
				await sendJson('/api/v1/snapshot_policy/delete', { filesystem: p.filesystem ?? 'first', subvolume: p.subvolume ?? SUBVOL }, 'DELETE');
			}
		}
		const subs = await raw('/api/v1/subvolume/list?filesystem=first');
		if (asArray(subs.body).some((s) => (s.name ?? s) === SUBVOL)) {
			const del = await sendJson('/api/v1/subvolume/delete', { filesystem: 'first', name: SUBVOL }, 'DELETE');
			check('cleanup removes the subvolume', del.status < 300, `HTTP ${del.status} ${JSON.stringify(del.body).slice(0, 160)}`);
		}
		const after = await raw('/api/v1/subvolume/list?filesystem=first');
		check(
			'no test subvolume is left behind',
			!asArray(after.body).some((s) => (s.name ?? s) === SUBVOL),
			asArray(after.body).map((s) => s.name ?? s).join(', ')
		);
		const appsAfter = await raw('/api/v1/apps/list');
		check('no test app is left behind', !asArray(appsAfter.body).some((a) => a.name === APP));
	} catch (e) {
		console.log(`  FAIL cleanup -> ${e.message}`);
		failures++;
	}
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
