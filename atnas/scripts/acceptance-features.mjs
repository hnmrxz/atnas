#!/usr/bin/env node
// Acceptance test for the three new features: recycle bin, file search, downloads.
// Runs against the deployed appliance and cleans up after itself.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const BASE = 'https://192.168.118.128';
const PASSWORD = 'Jat08033500.';
const FS = '/fs/first';
const DIR = 'atnas-acceptance';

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
	try {
		body = JSON.parse(text);
	} catch {
		body = text.slice(0, 300);
	}
	return { status: res.status, body };
}
const json = (method, body) =>
	raw(method, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body ?? {})
	});

// The files API takes paths relative to /fs, e.g. "first/foo".
const rel = (p) => p.replace(/^\/fs\//, '');

try {
	const login = await raw('/api/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: PASSWORD })
	});
	check('login succeeds', login.status === 200, `HTTP ${login.status}`);

	// --- make a scratch directory with a couple of files ---
	const mkdir = await json(`/api/files/mkdir?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`);
	check('mkdir for the test directory', mkdir.status >= 200 && mkdir.status < 300, `HTTP ${mkdir.status}`);

	// Upload is multipart/form-data with a single file field - NOT a raw body. The
	// filename comes from the part's filename, not a query parameter.
	const upload = async (name, content) => {
		const form = new FormData();
		form.append('file', new Blob([content], { type: 'text/plain' }), name);
		const res = await fetch(
			`${BASE}/api/files/upload?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`,
			{ method: 'POST', headers: { Cookie: cookie }, body: form }
		);
		if (res.status >= 300) {
			const text = await res.text();
			console.log(`  info upload ${name}: HTTP ${res.status} ${text.slice(0, 120)}`);
		}
		return res.status;
	};
	const up1 = await upload('searchable-needle.txt', 'hello one');
	const up2 = await upload('other-file.txt', 'hello two');
	check('upload two test files', up1 < 300 && up2 < 300, `${up1}/${up2}`);

	// --- FILE SEARCH ---
	const search = await raw(
		`/api/files/search?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}&q=needle&limit=10`
	);
	const hits = Array.isArray(search.body) ? search.body : (search.body?.entries ?? search.body?.results ?? []);
	check('search returns 200', search.status === 200, `HTTP ${search.status} ${JSON.stringify(search.body).slice(0, 120)}`);
	check(
		'search finds the file by a name substring',
		JSON.stringify(hits).includes('searchable-needle'),
		JSON.stringify(hits).slice(0, 200)
	);
	check(
		'search does not return the non-matching file',
		!JSON.stringify(hits).includes('other-file'),
		JSON.stringify(hits).slice(0, 200)
	);
	const miss = await raw(`/api/files/search?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}&q=zzz-no-such-thing`);
	const missHits = Array.isArray(miss.body) ? miss.body : (miss.body?.entries ?? miss.body?.results ?? []);
	check('search for a non-existent name returns no hits', missHits.length === 0, `${missHits.length}`);

	// --- RECYCLE BIN ---
	const del = await raw(
		`/api/files?path=${encodeURIComponent(rel(`${FS}/${DIR}/searchable-needle.txt`))}`,
		{ method: 'DELETE' }
	);
	check('delete succeeds', del.status >= 200 && del.status < 300, `HTTP ${del.status}`);

	const browseAfter = await raw(`/api/files/browse?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`);
	const afterNames = JSON.stringify(browseAfter.body);
	check('the deleted file is gone from the listing', !afterNames.includes('searchable-needle'), afterNames.slice(0, 200));

	const bin = await raw(`/api/files/trash?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`);
	const binEntries = Array.isArray(bin.body) ? bin.body : (bin.body?.entries ?? []);
	check('the trash lists the deleted file', bin.status === 200 && JSON.stringify(binEntries).includes('searchable-needle'), `HTTP ${bin.status} ${JSON.stringify(binEntries).slice(0, 220)}`);

	const entry = binEntries.find((e) => JSON.stringify(e).includes('searchable-needle'));
	if (entry?.id) {
		const restored = await json('/api/files/trash/restore', { id: entry.id });
		check('restore succeeds', restored.status >= 200 && restored.status < 300, `HTTP ${restored.status} ${JSON.stringify(restored.body).slice(0, 140)}`);
		const browseRestored = await raw(`/api/files/browse?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}`);
		check('the restored file is back in place', JSON.stringify(browseRestored.body).includes('searchable-needle'));
	} else {
		check('the trash entry has an id to restore', false, String(JSON.stringify(entry) ?? entry).slice(0, 200));
	}

	// --- DOWNLOADS (list only: a real transfer needs the internet) ---
	const dl = await raw('/api/v1/downloads/list');
	check('downloads.list is reachable', dl.status === 200, `HTTP ${dl.status}`);
	const bad = await json('/api/v1/downloads/start', {
		url: 'http://127.0.0.1/secret',
		directory: rel(FS)
	});
	check(
		'SSRF: a loopback URL is refused',
		bad.status >= 400,
		`HTTP ${bad.status} ${JSON.stringify(bad.body).slice(0, 160)}`
	);
	const fileUrl = await json('/api/v1/downloads/start', {
		url: 'file:///etc/shadow',
		directory: rel(FS)
	});
	check('SSRF: a file:// URL is refused', fileUrl.status >= 400, `HTTP ${fileUrl.status}`);
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	// --- cleanup ---
	try {
		// empty the bin for this filesystem so the test leaves nothing behind
		const empty = await json('/api/files/trash/empty', { path: rel(FS) });
		void empty;
		await raw(`/api/files?path=${encodeURIComponent(rel(`${FS}/${DIR}`))}&recursive=true`, { method: 'DELETE' });
		const checkGone = await raw(`/api/files/browse?path=${encodeURIComponent(rel(FS))}`);
		// Exact name match on the entries array, not a substring of the whole JSON.
		// A substring check was a false positive once: snapshot directories are named
		// `<subvol>@<snap>`, so a snapshot called atnas-acceptance-snap contains this
		// directory's name inside a name that has nothing to do with it.
		const entries = Array.isArray(checkGone.body)
			? checkGone.body
			: (checkGone.body?.entries ?? []);
		check(
			'the test directory is gone',
			!entries.some((e) => e.name === DIR),
			JSON.stringify(entries.map((e) => e.name)).slice(0, 200)
		);
	} catch (e) {
		console.log(`  FAIL cleanup -> ${e.message}`);
		failures++;
	}
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
