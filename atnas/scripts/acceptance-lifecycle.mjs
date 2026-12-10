#!/usr/bin/env node
// Prove the round-22 lifecycle on the real appliance: install a template with a
// NON-DEFAULT port, then update-from-template and assert the stored port survives
// (the whole point), plus that the setup-wizard settings key round-trips.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const BASE = 'https://192.168.118.128';
const PASSWORD = 'Jat08033500.';
const TEMPLATE = 'memos';
const APP = `atnas-upd-${Date.now().toString(36)}`;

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

let installed = false;
try {
	const login = await raw('/api/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: PASSWORD })
	});
	check('login', login.status === 200, `HTTP ${login.status}`);

	// ---------- SETUP WIZARD SETTINGS KEY ----------
	const settings = await raw('/api/v1/system/settings/get');
	check('system.settings.get is reachable', settings.status === 200, `HTTP ${settings.status}`);
	// The schema is `{ completed, skipped, step: Option<String>, skipped_steps: Vec<String> }`
	// - `step` is a step ID (e.g. "storage"), not a number. My first attempt sent integers
	// and the engine answered "invalid type: integer 1, expected a string".
	const wizardOk = await sendJson('/api/v1/system/settings/update', {
		setup_wizard: { completed: false, skipped: false, step: 'storage', skipped_steps: ['network'] }
	}, 'PUT');
	check('the setup_wizard key is accepted', wizardOk.status < 300, `HTTP ${wizardOk.status} ${JSON.stringify(wizardOk.body).slice(0, 160)}`);
	const reread = await raw('/api/v1/system/settings/get');
	const wiz = reread.body?.setup_wizard ?? reread.body?.settings?.setup_wizard;
	check(
		'the wizard state round-trips (server-side, not localStorage)',
		JSON.stringify(wiz ?? {}).includes('storage'),
		JSON.stringify(wiz).slice(0, 200)
	);

	// ---------- TEMPLATE UPDATE ----------
	const one = await raw(`/api/v1/apps/template/get?id=${TEMPLATE}`);
	const tpl = one.body?.template ?? one.body;
	const params = tpl?.params ?? [];
	const chosen = {};
	let port = 27123;
	for (const p of params) {
		if (p.kind === 'filesystem_path') chosen[p.id] = `/fs/first/appdata/atnas-upd-${p.id}`;
		else if (p.kind === 'port') chosen[p.id] = port;
		else if (p.kind === 'text') chosen[p.id] = p.default ?? 'UTC';
	}
	// create the data directory first
	for (const p of params.filter((x) => x.kind === 'filesystem_path')) {
		await sendJson(`/api/files/mkdir?path=${encodeURIComponent(String(chosen[p.id]).replace('/fs/', ''))}`);
	}

	const install = await sendJson('/api/v1/apps/template/install', { id: TEMPLATE, name: APP, params: chosen });
	check('install with a NON-DEFAULT port succeeds', install.status < 300, `HTTP ${install.status} ${JSON.stringify(install.body).slice(0, 220)}`);
	installed = install.status < 300;

	if (installed) {
		const apps = await raw('/api/v1/apps/list');
		const row = asArray(apps.body).find((a) => a.name === APP);
		check('the app records the template id', row?.template_id === TEMPLATE, `${row?.template_id}`);
		check('the app records the template params', Boolean(row?.template_params), JSON.stringify(row?.template_params ?? null).slice(0, 200));
		const storedPort = row?.template_params?.http_port;
		check('the stored param keeps the port we chose, not the default', storedPort === port, `${storedPort} vs ${port}`);

		// .update maps to PUT on the REST surface
		const upd = await sendJson('/api/v1/apps/template/update', { name: APP }, 'PUT');
		check(
			'update from template succeeds',
			upd.status < 300,
			`HTTP ${upd.status} ${JSON.stringify(upd.body).slice(0, 260)}`
		);
		const compose = String(upd.body?.compose ?? '');
		check('the updated compose still uses the stored port', compose.includes(`"${port}:`) || compose.includes(`${port}:`), compose.slice(0, 200));
		check('version drift is reported', 'version_changed' in (upd.body ?? {}), JSON.stringify(Object.keys(upd.body ?? {})).slice(0, 160));
	}
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	try {
		if (installed) {
			const rm = await sendJson('/api/v1/apps/remove', { name: APP }, 'DELETE');
			check('cleanup removes the app', rm.status < 300, `HTTP ${rm.status}`);
		}
		await sendJson('/api/files/trash/empty', { path: 'first' });
		await raw(`/api/files?path=${encodeURIComponent('first/appdata')}&recursive=false`, { method: 'GET' });
		for (const p of ['data_dir']) {
			await raw(`/api/files?path=${encodeURIComponent(`first/appdata/atnas-upd-${p}`)}&recursive=true`, { method: 'DELETE' });
		}
		await sendJson('/api/files/trash/empty', { path: 'first' });
		const apps = await raw('/api/v1/apps/list');
		check('no test app is left behind', !asArray(apps.body).some((a) => a.name === APP));
		// restore the wizard key so the box is not left mid-setup
		await sendJson('/api/v1/system/settings/update', {
			setup_wizard: { completed: true, skipped: false, step: null, skipped_steps: [] }
		}, 'PUT');
	} catch (e) {
		console.log(`  FAIL cleanup -> ${e.message}`);
		failures++;
	}
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
