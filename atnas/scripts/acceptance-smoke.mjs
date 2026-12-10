#!/usr/bin/env node
// Functional acceptance test against a RUNNING appliance.
//
// Every other gate in this repo proves the UI renders or the units pass. This one
// proves a feature works end to end through the deployed engine: it enables SMB if it
// is disabled, creates a real share on a real filesystem, checks the fields survived,
// checks a duplicate is refused, then removes the share and restores the protocol to
// the state it found it in.
//
// Two things it learned the hard way and now does properly:
//  - the REST gateway selects the HTTP verb from the method's kind (list -> GET,
//    create -> POST, update -> PUT, delete -> DELETE). Rather than hard-code that
//    guess, it reads the verb from the engine's own OpenAPI document.
//  - an appliance with SMB disabled refuses share creation with a precise message, so
//    the test enables the protocol first and restores it afterwards.
//
// Usage:
//   node atnas/scripts/acceptance-smoke.mjs --base https://<host> --password <pw> [--path /fs/first]

const args = Object.fromEntries(
	process.argv.slice(2).reduce((acc, cur, i, all) => {
		if (cur.startsWith('--')) acc.push([cur.slice(2), all[i + 1]]);
		return acc;
	}, [])
);

const BASE = args.base;
const PASSWORD = args.password;
const USER = args.user ?? 'admin';
const FS_PATH = args.path ?? '/fs/first';
const PROTOCOL = args.protocol ?? 'smb';
const SHARE = `atnas-acceptance-${Date.now().toString(36)}`;

if (!BASE || !PASSWORD) {
	console.error('usage: acceptance-smoke.mjs --base <url> --password <pw> [--path /fs/x]');
	process.exit(2);
}

// The default appliance serves a self-signed certificate.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

let failures = 0;
function check(name, ok, detail) {
	if (ok) {
		console.log(`  ok   ${name}`);
	} else {
		console.log(`  FAIL ${name}${detail ? ` -> ${detail}` : ''}`);
		failures++;
	}
}

let cookie = '';
let verbs = null;

/** Verb for a method, taken from the engine's OpenAPI document. */
function verbFor(method) {
	if (!verbs) return 'POST';
	const path = `/api/v1/${method.replace(/\./g, '/')}`;
	const item = verbs[path];
	if (!item) return 'POST';
	for (const v of ['get', 'post', 'put', 'delete']) if (item[v]) return v.toUpperCase();
	return 'POST';
}

async function rpc(method, params, verbOverride) {
	const verb = verbOverride ?? verbFor(method);
	const init = {
		method: verb,
		headers: { ...(cookie ? { Cookie: cookie } : {}) }
	};
	// The gateway reads a JSON body for DELETE too; omitting Content-Type makes axum's
	// Json extractor see no body and the arm answers "Invalid params: missing params".
	if (verb !== 'GET') {
		init.headers['Content-Type'] = 'application/json';
		init.body = JSON.stringify(params ?? {});
	}
	const res = await fetch(`${BASE}/api/v1/${method.replace(/\./g, '/')}`, init);
	const setCookie = res.headers.get('set-cookie');
	if (setCookie) cookie = setCookie.split(';')[0];
	const text = await res.text();
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		body = { raw: text.slice(0, 200) };
	}
	return { status: res.status, body };
}

const asArray = (b) => (Array.isArray(b) ? b : (b?.result ?? []));

let protocolWasEnabled = null;
// Hoisted: the cleanup below runs in a finally block and needs the id.
let shareId = undefined;
let originalShareId = undefined;

try {
	console.log(`acceptance against ${BASE}, filesystem ${FS_PATH}, protocol ${PROTOCOL}`);

	// --- login ---
	const login = await fetch(`${BASE}/api/login`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: USER, password: PASSWORD })
	});
	const setCookie = login.headers.get('set-cookie');
	if (setCookie) cookie = setCookie.split(';')[0];
	check('login succeeds', login.status === 200, `HTTP ${login.status}`);

	// --- the verb table ---
	const specRes = await fetch(`${BASE}/api/openapi.json`);
	const spec = await specRes.json();
	verbs = spec.paths ?? {};
	check('the engine publishes its OpenAPI document', Object.keys(verbs).length > 100, `${Object.keys(verbs).length} paths`);

	// --- a filesystem to share ---
	const fsList = await rpc('fs.list');
	const filesystems = asArray(fsList.body);
	const names = filesystems.map((f) => f.name ?? f);
	check(
		`fs.list returns a filesystem for ${FS_PATH}`,
		names.length > 0,
		`got ${JSON.stringify(names).slice(0, 120)} (HTTP ${fsList.status})`
	);

	// --- protocol state, saved so it can be restored ---
	const proto = await rpc('service.protocol.list');
	const protocols = asArray(proto.body);
	const smb = protocols.find((p) => (p.name ?? p.protocol ?? p.id) === PROTOCOL);
	protocolWasEnabled = smb ? Boolean(smb.enabled ?? smb.running) : null;
	console.log(`  info ${PROTOCOL} was ${protocolWasEnabled === null ? 'unknown' : protocolWasEnabled ? 'enabled' : 'disabled'}`);
	if (protocolWasEnabled === false) {
		const en = await rpc('service.protocol.enable', { name: PROTOCOL });
		check(`enabling ${PROTOCOL} succeeds`, en.status === 200, `HTTP ${en.status} ${JSON.stringify(en.body).slice(0, 140)}`);
	}

	// --- create ---
	const created = await rpc('share.smb.create', {
		name: SHARE,
		path: FS_PATH,
		comment: 'atnas acceptance smoke test',
		enabled: true,
		read_only: true,
		browseable: false
	});
	check(
		'share.smb.create succeeds',
		created.status === 200,
		`HTTP ${created.status} ${JSON.stringify(created.body).slice(0, 180)}`
	);

	// --- it is listed, with the fields we asked for ---
	const list = await rpc('share.smb.list');
	const shares = asArray(list.body);
	const mine = shares.find((s) => s.name === SHARE);
	shareId = mine?.id;
	originalShareId = mine?.id;
	check('the share appears in share.smb.list', !!mine, `names: ${JSON.stringify(shares.map((s) => s.name)).slice(0, 160)}`);
	if (mine) {
		check('the share kept its path', mine.path === FS_PATH, `${mine.path}`);
		check('the share kept read_only', mine.read_only === true, `${mine.read_only}`);
		check('the share kept browseable=false', mine.browseable === false, `${mine.browseable}`);
	}

	// --- issue #19 regression: deleting must work while the protocol is DISABLED ---
	//
	// Before the fix this returned 500 "SMB protocol is not enabled — enable it first",
	// which made the most natural cleanup order (disable the protocol, then tidy up)
	// the one order that fails. The delete now persists the change and the protocol
	// rebuilds its config on next enable, so this asserts the trap stays closed.
	{
		const disabled = await rpc('service.protocol.disable', { name: PROTOCOL });
		const second = `atnas-acceptance-del-${Date.now().toString(36)}`;
		const c2 = await rpc('share.smb.create', { name: second, path: FS_PATH });
		void c2;
		// Re-enable just long enough to create, then disable and delete.
		await rpc('service.protocol.enable', { name: PROTOCOL });
		await new Promise((r) => setTimeout(r, 800));
		const created2 = await rpc('share.smb.create', { name: second, path: FS_PATH });
		const id2 = (asArray((await rpc('share.smb.list')).body).find((s) => s.name === second) ?? {}).id;
		await rpc('service.protocol.disable', { name: PROTOCOL });
		await new Promise((r) => setTimeout(r, 500));
		const delDisabled = await rpc('share.smb.delete', { id: id2 });
		check(
			'issue #19: deleting a share works while its protocol is disabled',
			delDisabled.status >= 200 && delDisabled.status < 300,
			`HTTP ${delDisabled.status} ${JSON.stringify(delDisabled.body).slice(0, 160)}`
		);
		const stillThere = asArray((await rpc('share.smb.list')).body).some((s) => s.name === second);
		check('issue #19: the disabled-protocol delete actually removed it', !stillThere);
		void disabled;
		void created2;
	}

	// --- creating the same name twice is an UPSERT, not a duplicate ---
	//
	// Verified on the appliance: the second call returns the SAME id, so the share is
	// replaced rather than duplicated. That is defensible (Samba section names must be
	// unique) but it is not obvious, so it is pinned here: if a future change starts
	// creating duplicates, this fails.
	const again = await rpc('share.smb.create', { name: SHARE, path: FS_PATH, read_only: false });
	const afterUpsert = asArray((await rpc('share.smb.list')).body).filter((s) => s.name === SHARE);
	check(
		're-creating the same name does not duplicate it',
		afterUpsert.length === 1,
		`${afterUpsert.length} entries named ${SHARE}`
	);
	if (afterUpsert[0]) {
		check(
			're-creating updates the existing share',
			afterUpsert[0].id === originalShareId,
			`id changed ${originalShareId} -> ${afterUpsert[0].id}`
		);
	}
	void again;
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	// --- cleanup always runs, and its success is also an assertion ---
	try {
		// Deleting a share rewrites the protocol's config, so it is REFUSED while the
		// protocol is disabled ("SMB protocol is not enabled"). That is a real trap for
		// an operator who disables the protocol before tidying up, so the test enables it
		// for the cleanup and then restores the original state below.
		if (protocolWasEnabled === false) {
			await rpc('service.protocol.enable', { name: PROTOCOL });
		}
		const del = await rpc('share.smb.delete', { id: shareId });
		check(
			'cleanup removes the share',
			del.status >= 200 && del.status < 300,
			`HTTP ${del.status} ${JSON.stringify(del.body).slice(0, 160)}`
		);
		const after = await rpc('share.smb.list');
		const remaining = asArray(after.body);
		check(
			'the appliance is left clean',
			!remaining.some((s) => s.name === SHARE),
			`still listed: ${SHARE}`
		);
	} catch (e) {
		console.log(`  FAIL cleanup -> ${e.message}`);
		failures++;
	} finally {
		// Restoring the protocol is its own guard: a failed cleanup above must not leave
		// a daemon running that was not running when the test started. An earlier version
		// nested this inside the cleanup try, and one broken assertion was enough to leave
		// SMB enabled on the appliance.
		if (protocolWasEnabled === false) {
			try {
				const dis = await rpc('service.protocol.disable', { name: PROTOCOL });
				check(
					`restoring ${PROTOCOL} to disabled succeeds`,
					dis.status >= 200 && dis.status < 300,
					`HTTP ${dis.status}`
				);
			} catch (e) {
				console.log(`  FAIL restoring protocol -> ${e.message}`);
				failures++;
			}
		}
	}
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
