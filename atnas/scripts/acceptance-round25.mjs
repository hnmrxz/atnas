#!/usr/bin/env node
// Round-25 checks against the appliance: the PWA assets are served with the right MIME
// types (the one thing the Nix header rule exists to fix), video content is served with
// Range support, and a HEIC file is refused BY NAME rather than with a generic error.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const BASE = 'https://192.168.118.128';
const PASSWORD = 'Jat08033500.';
let cookie = '';
let failures = 0;
const check = (name, ok, detail) => {
	if (ok) console.log(`  ok   ${name}`);
	else {
		console.log(`  FAIL ${name}${detail ? ` -> ${detail}` : ''}`);
		failures++;
	}
};
const raw = async (path, init = {}) => {
	const res = await fetch(`${BASE}${path}`, {
		...init,
		headers: { ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) }
	});
	const sc = res.headers.get('set-cookie');
	if (sc) cookie = sc.split(';')[0];
	const buf = Buffer.from(await res.arrayBuffer());
	const isText = (res.headers.get('content-type') ?? '').match(/json|text|manifest|javascript/);
	let body;
	try { body = isText ? JSON.parse(buf.toString()) : buf; } catch { body = isText ? buf.toString().slice(0, 300) : buf; }
	return { status: res.status, headers: res.headers, body };
};
const sendJson = (path, body) =>
	raw(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });

try {
	// ---------- PWA ASSETS (public, no auth) ----------
	const manifest = await raw('/manifest.webmanifest');
	check('the manifest is served', manifest.status === 200, `HTTP ${manifest.status}`);
	const ctype = manifest.headers.get('content-type') ?? '';
	check(
		'the manifest has the manifest MIME type (the one Nix rule)',
		ctype.includes('application/manifest+json'),
		ctype || '(no content-type)'
	);
	const m = typeof manifest.body === 'string' ? null : null;
	void m;
	const manifestText = Buffer.isBuffer(manifest.body) ? manifest.body.toString() : JSON.stringify(manifest.body);
	check('the manifest names the app', manifestText.includes('ATNAS'), manifestText.slice(0, 120));
	check('the manifest lists icons', manifestText.includes('icons'), manifestText.slice(0, 200));

	const sw = await raw('/service-worker.js');
	check('the service worker is served', sw.status === 200, `HTTP ${sw.status}`);
	const swType = sw.headers.get('content-type') ?? '';
	check('the worker is JavaScript', swType.includes('javascript'), swType);
	const swText = Buffer.isBuffer(sw.body) ? sw.body.toString() : '';
	check('the worker does not precache the app document', !/addAll\(\s*\[\s*['"]\//.test(swText), 'found a blanket addAll');

	const offline = await raw('/offline.html');
	check('the offline page is served', offline.status === 200, `HTTP ${offline.status}`);

	for (const icon of ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png']) {
		const r = await raw(icon);
		check(`${icon} is served`, r.status === 200 && (r.headers.get('content-type') ?? '').includes('png'), `HTTP ${r.status} ${r.headers.get('content-type')}`);
	}

	// ---------- AUTHENTICATED ----------
	const login = await raw('/api/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: PASSWORD })
	});
	check('login', login.status === 200, `HTTP ${login.status}`);

	const DIR = 'atnas-r25';
	await sendJson(`/api/files/mkdir?path=${encodeURIComponent(`first/${DIR}`)}`);

	// a HEIC file: an ISOBMFF container with an ftyp brand of heic - refused by name
	const heic = Buffer.concat([
		Buffer.from([0x00, 0x00, 0x00, 0x18]),
		Buffer.from('ftypheic', 'ascii'),
		Buffer.from([0x00, 0x00, 0x00, 0x00]),
		Buffer.from('heicmif1', 'ascii')
	]);
	const uploadHeic = async () => {
		const form = new FormData();
		form.append('file', new Blob([heic], { type: 'image/heic' }), 'photo.heic');
		const res = await fetch(`${BASE}/api/files/upload?path=${encodeURIComponent(`first/${DIR}`)}`, {
			method: 'POST',
			headers: { Cookie: cookie },
			body: form
		});
		return res.status;
	};
	check('a HEIC file uploads', (await uploadHeic()) < 300);

	const thumb = await raw(`/api/files/thumbnail?path=${encodeURIComponent(`first/${DIR}/photo.heic`)}&size=128`);
	check('a HEIC thumbnail is refused (not a generic error)', thumb.status === 415, `HTTP ${thumb.status}`);
	const msg = Buffer.isBuffer(thumb.body) ? thumb.body.toString() : JSON.stringify(thumb.body);
	check('the refusal names the format', /heic/i.test(msg), msg.slice(0, 160));

	// video Range support (the precondition for playback)
	const mp4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypisom', 'ascii'), Buffer.from([0, 0, 2, 0]), Buffer.from('isomiso2', 'ascii'), Buffer.alloc(64)]);
	const form = new FormData();
	form.append('file', new Blob([mp4], { type: 'video/mp4' }), 'clip.mp4');
	await fetch(`${BASE}/api/files/upload?path=${encodeURIComponent(`first/${DIR}`)}`, {
		method: 'POST',
		headers: { Cookie: cookie },
		body: form
	});
	const ranged = await raw(`/api/files/content?path=${encodeURIComponent(`first/${DIR}/clip.mp4`)}`, {
		headers: { Range: 'bytes=0-15' }
	});
	check('video content honours a Range request (206)', ranged.status === 206, `HTTP ${ranged.status}`);
	check('it reports Accept-Ranges', (ranged.headers.get('accept-ranges') ?? '').includes('bytes'), ranged.headers.get('accept-ranges'));
	check('the video content type is video', (ranged.headers.get('content-type') ?? '').includes('video'), ranged.headers.get('content-type'));
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	try {
		const DIR = 'atnas-r25';
		await raw(`/api/files?path=${encodeURIComponent(`first/${DIR}`)}&recursive=true`, { method: 'DELETE' });
		const bin = await raw('/api/files/trash?path=first');
		const entries = Array.isArray(bin.body) ? bin.body : (bin.body?.entries ?? []);
		const ids = entries.filter((e) => String(e.original_path ?? '').includes(DIR)).map((e) => e.id);
		if (ids.length) await sendJson('/api/files/trash/purge', { ids });
		const listing = await raw('/api/files/browse?path=first');
		const names = (listing.body?.entries ?? []).map((e) => e.name);
		check('the test directory is gone', !names.includes(DIR), JSON.stringify(names));
	} catch (e) {
		console.log(`  FAIL cleanup -> ${e.message}`);
		failures++;
	}
}
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
