#!/usr/bin/env node
// End-to-end acceptance for the app template library: list, get, install a real app from
// a template on the appliance, then remove it. Also checks the sensors RPC.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const BASE = 'https://192.168.118.128';
const PASSWORD = 'Jat08033500.';
const TEMPLATE = process.argv[2] ?? 'syncthing';
const APP_NAME = `atnas-tpl-${Date.now().toString(36)}`;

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

let installed = false;
try {
	const login = await raw('/api/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: PASSWORD })
	});
	check('login', login.status === 200, `HTTP ${login.status}`);

	// ---------- SENSORS ----------
	const sensors = await raw('/api/v1/system/sensors');
	check('system.sensors is reachable', sensors.status === 200, `HTTP ${sensors.status}`);
	const t = sensors.body?.temperatures ?? [];
	const f = sensors.body?.fans ?? [];
	console.log(`  info sensors: ${t.length} temperatures, ${f.length} fans (a VM usually has none)`);
	check(
		'sensors returns arrays even when the machine has none',
		Array.isArray(t) && Array.isArray(f),
		JSON.stringify(sensors.body).slice(0, 160)
	);

	// ---------- TEMPLATE LIBRARY ----------
	const list = await raw('/api/v1/apps/template/list');
	check('apps.template.list is reachable', list.status === 200, `HTTP ${list.status} ${JSON.stringify(list.body).slice(0, 200)}`);
	const rows = Array.isArray(list.body) ? list.body : (list.body?.result ?? list.body?.templates ?? []);
	console.log(`  info ${rows.length} templates loaded: ${rows.map((r) => r.id).join(', ')}`);
	check('the library is installed on this system', rows.length >= 6, `${rows.length} templates`);
	const broken = rows.filter((r) => r.valid === false);
	check('no template in the shipped library is broken', broken.length === 0, JSON.stringify(broken.map((b) => b.id)));

	const one = await raw(`/api/v1/apps/template/get?id=${encodeURIComponent(TEMPLATE)}`);
	check(`${TEMPLATE} can be fetched`, one.status === 200, `HTTP ${one.status}`);
	const tpl = one.body?.template ?? one.body;
	const composeText = one.body?.compose ?? tpl?.compose ?? '';
	check('it carries a compose body with placeholders', String(composeText).includes('{{'), String(composeText).slice(0, 120));
	const params = tpl?.params ?? [];
	const defaults = one.body?.defaults ?? {};
	console.log(`  info ${TEMPLATE}: ${params.length} params (${params.map((p) => p.id).join(', ')}), defaults ${JSON.stringify(defaults).slice(0, 120)}`);

	// ---------- REFUSALS ----------
	const missing = await sendJson('/api/v1/apps/template/install', { id: 'no-such-template', name: APP_NAME, params: {} });
	check('an unknown template is refused', missing.status >= 400, `HTTP ${missing.status} ${JSON.stringify(missing.body).slice(0, 140)}`);

	const badPath = await sendJson('/api/v1/apps/template/install', {
		id: TEMPLATE,
		name: APP_NAME,
		params: Object.fromEntries(params.filter((p) => p.kind === 'filesystem_path').map((p) => [p.id, '../../etc']))
	});
	check('a path outside /fs is refused', badPath.status >= 400, `HTTP ${badPath.status} ${JSON.stringify(badPath.body).slice(0, 160)}`);

	const badPort = await sendJson('/api/v1/apps/template/install', {
		id: TEMPLATE,
		name: APP_NAME,
		params: Object.fromEntries(params.filter((p) => p.kind === 'port').map((p) => [p.id, 70000]))
	});
	check('a port out of range is refused', badPort.status >= 400, `HTTP ${badPort.status} ${JSON.stringify(badPort.body).slice(0, 160)}`);

	// ---------- REAL INSTALL ----------
	// Fill every filesystem_path with a real directory so the install can succeed.
	const fsList = await raw('/api/files/browse?path=first');
	const rootEntries = (fsList.body?.entries ?? []).map((e) => e.name);
	const dataRoot = rootEntries.includes('appdata') ? 'first/appdata/atnas-tpl-test' : 'first/atnas-tpl-test';
	await sendJson(`/api/files/mkdir?path=${encodeURIComponent(dataRoot)}`);

	const usedPorts = new Set();
	const installParams = {};
	for (const p of params) {
		if (p.kind === 'filesystem_path') installParams[p.id] = `/fs/${dataRoot}/${p.id}`;
		else if (p.kind === 'port') {
			// pick a free-ish high port per param
			installParams[p.id] = 24000 + usedPorts.size;
			usedPorts.add(p.id);
		}
	}
	// make sure the subdirectories exist
	for (const [id, value] of Object.entries(installParams)) {
		if (typeof value === 'string' && value.startsWith('/fs/')) {
			await sendJson(`/api/files/mkdir?path=${encodeURIComponent(value.replace('/fs/', ''))}`);
		}
	}

	const install = await sendJson('/api/v1/apps/template/install', {
		id: TEMPLATE,
		name: APP_NAME,
		params: installParams
	});
	check(
		`installing ${TEMPLATE} from the template succeeds`,
		install.status < 300,
		`HTTP ${install.status} ${JSON.stringify(install.body).slice(0, 300)}`
	);
	installed = install.status < 300;
	if (installed) {
		const apps = await raw('/api/v1/apps/list');
		const all = Array.isArray(apps.body) ? apps.body : (apps.body?.result ?? []);
		check('the created app appears in apps.list', JSON.stringify(all).includes(APP_NAME), JSON.stringify(all).slice(0, 200));
	}
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	try {
		if (installed) {
			// .remove maps to DELETE on the REST surface
			const rm = await sendJson('/api/v1/apps/remove', { name: APP_NAME }, 'DELETE');
			check('cleanup removes the app', rm.status < 300, `HTTP ${rm.status} ${JSON.stringify(rm.body).slice(0, 160)}`);
		}
		const fsList = await raw('/api/files/browse?path=first');
		const names = (fsList.body?.entries ?? []).map((e) => e.name);
		const dir = names.includes('appdata') ? 'first/appdata/atnas-tpl-test' : 'first/atnas-tpl-test';
		await sendJson('/api/files/trash/empty', { path: 'first' });
		await raw(`/api/files?path=${encodeURIComponent(dir)}&recursive=true`, { method: 'DELETE' });
		await sendJson('/api/files/trash/empty', { path: 'first' });
		const after = await raw('/api/files/browse?path=first');
		const left = (after.body?.entries ?? []).map((e) => e.name);
		check('no test directory is left behind', !left.includes('atnas-tpl-test'), JSON.stringify(left).slice(0, 200));
	} catch (e) {
		console.log(`  FAIL cleanup -> ${e.message}`);
		failures++;
	}
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
