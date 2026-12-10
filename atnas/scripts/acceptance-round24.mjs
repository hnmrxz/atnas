#!/usr/bin/env node
// Prove round-24 on the appliance: universal search (grouped, bounded, scoped),
// per-entry trash purge (#22), and photo capture-date metadata with a real JPEG+EXIF.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
import { deflateSync } from 'node:zlib';

const BASE = 'https://192.168.118.128';
const PASSWORD = 'Jat08033500.';
const DIR = 'atnas-r24';
let cookie = '';
let failures = 0;
const check = (name, ok, detail) => {
	if (ok) console.log(`  ok   ${name}`);
	else {
		console.log(`  FAIL ${name}${detail ? ` -> ${detail}` : ''}`);
		failures++;
	}
};

// A REAL JPEG with a REAL EXIF DateTimeOriginal, 780 bytes, produced by Pillow and
// proven readable by the engine. Baked in as base64 because pure Node cannot build a
// JPEG that a decoder accepts, and my hand-rolled APP1 was silently malformed - the
// engine correctly reported "no EXIF" for it, which took an independent reader
// (Pillow -> "2021:07:04 12:34:56") to diagnose. Expected epoch: 1625402096.
const EXIF_JPEG_B64 =
	'/9j/4AAQSkZJRgABAQAAAQABAAD/4QBkRXhpZgAATU0AKgAAAAgAAwEPAAIAAAAGAAAAMgEQAAIAAAAPAAAAOJADAAIAAAAUAAAASAAAAABBVE5BUwBBVE5BUyBQcm9iZUNhbQAAMjAyMTowNzowNCAxMjozNDo1NgD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAwAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDzSiiivkT+iAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKAP//Z';
function pngPlain(w, h) {
	const CRC_T = (() => {
		const t = new Int32Array(256);
		for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
		return t;
	})();
	const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC_T[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
	const chunk = (type, data) => {
		const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
		const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
		const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
		return Buffer.concat([len, td, crc]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
	const row = Buffer.alloc(1 + w * 3, 40);
	const raw = Buffer.concat(Array.from({ length: h }, () => row));
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
	]);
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
	try { body = JSON.parse(text); } catch { body = text.slice(0, 300); }
	return { status: res.status, body };
}
const sendJson = (path, body, verb = 'POST') =>
	raw(path, { method: verb, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
async function upload(name, buf, mime) {
	const form = new FormData();
	form.append('file', new Blob([buf], { type: mime }), name);
	const res = await fetch(`${BASE}/api/files/upload?path=${encodeURIComponent(`first/${DIR}`)}`, {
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
	await sendJson(`/api/files/mkdir?path=${encodeURIComponent(`first/${DIR}`)}`);
	await upload('holiday.jpg', Buffer.from(EXIF_JPEG_B64, 'base64'), 'image/jpeg');
	await upload('plain.png', pngPlain(16, 16), 'image/png');

	// ---------- UNIVERSAL SEARCH ----------
	const s1 = await sendJson('/api/v1/search/universal', { query: 'atnas-r24' });
	check('search.universal is reachable', s1.status === 200, `HTTP ${s1.status} ${JSON.stringify(s1.body).slice(0, 200)}`);
	// The response is flat: { files: [...], apps: [...], templates: [...], bounds, truncated }.
	// My first version assumed a nested { groups: { files: { entries } } } and failed on a
	// working feature - the shape was in the response the whole time.
	const fileHits = s1.body?.files ?? [];
	const appHits = s1.body?.apps ?? [];
	const tplHits = s1.body?.templates ?? [];
	check('it returns a files group', Array.isArray(fileHits), JSON.stringify(s1.body).slice(0, 220));
	check('it finds our directory by name', JSON.stringify(fileHits).includes('atnas-r24'), JSON.stringify(fileHits).slice(0, 220));
	check('the other groups are arrays too', Array.isArray(appHits) && Array.isArray(tplHits));
	check('the bounds are reported', Boolean(s1.body?.bounds), JSON.stringify(s1.body?.bounds ?? null));
	check('the answer reports truncation state', s1.body?.truncated !== undefined || s1.body?.bounds !== undefined, JSON.stringify(Object.keys(s1.body ?? {})).slice(0, 200));
	const s2 = await sendJson('/api/v1/search/universal', { query: 'zzz-no-such-anything-xyz' });
	check('a query matching nothing is an answer, not an error', s2.status === 200, `HTTP ${s2.status}`);

	// ---------- PHOTO METADATA ----------
	// The batch route is /photo-info/batch; the single one is a GET with ?path=.
	const info = await sendJson('/api/files/photo-info/batch', { paths: [`first/${DIR}/holiday.jpg`, `first/${DIR}/plain.png`] });
	check('photo-info is reachable', info.status === 200, `HTTP ${info.status} ${JSON.stringify(info.body).slice(0, 200)}`);
	const items = Array.isArray(info.body) ? info.body : (info.body?.items ?? info.body?.photos ?? []);
	const jpg = items.find((i) => String(i.path ?? '').includes('holiday'));
	const png = items.find((i) => String(i.path ?? '').includes('plain'));
	check('the JPEG date comes from EXIF', jpg?.source === 'exif', `${jpg?.source} capturedAt=${jpg?.capturedAt}`);
	// capturedAt is a Unix timestamp in UTC seconds, not a formatted string - my first
	// version looked for "2021-07" inside it and failed on a correct value.
	check('the EXIF date equals the recorded capture time', Number(jpg?.capturedAt) === 1625402096, `${jpg?.capturedAt}`);
	check('the camera model is read from EXIF', String(jpg?.cameraModel ?? '').includes('ProbeCam'), `${jpg?.cameraModel}`);
	check('a PNG without EXIF reports mtime as its source', png?.source === 'mtime', `${png?.source}`);

	// ---------- TRASH PURGE (#22) ----------
	await upload('drop-me.txt', Buffer.from('drop'), 'text/plain');
	await upload('keep-me.txt', Buffer.from('keep'), 'text/plain');
	await raw(`/api/files?path=${encodeURIComponent(`first/${DIR}/drop-me.txt`)}`, { method: 'DELETE' });
	await raw(`/api/files?path=${encodeURIComponent(`first/${DIR}/keep-me.txt`)}`, { method: 'DELETE' });
	const bin = await raw('/api/files/trash?path=first');
	const entries = Array.isArray(bin.body) ? bin.body : (bin.body?.entries ?? []);
	const dropEntry = entries.find((e) => String(e.name) === 'drop-me.txt');
	const keepEntry = entries.find((e) => String(e.name) === 'keep-me.txt');
	check('the trash listing now carries a path', Boolean(dropEntry?.path), JSON.stringify(dropEntry ?? null).slice(0, 200));

	const purge = await sendJson('/api/files/trash/purge', { id: dropEntry?.id });
	check('trash/purge removes by id', purge.status < 300, `HTTP ${purge.status} ${JSON.stringify(purge.body).slice(0, 160)}`);
	const after = await raw('/api/files/trash?path=first');
	const remaining = Array.isArray(after.body) ? after.body : (after.body?.entries ?? []);
	check('the purged entry is gone', !remaining.some((e) => String(e.name) === 'drop-me.txt'));
	check('THE SIBLING ENTRY IS UNTOUCHED', remaining.some((e) => String(e.name) === 'keep-me.txt'), JSON.stringify(remaining.map((e) => e.name)));
	const restore = await sendJson('/api/files/trash/restore', { id: keepEntry?.id });
	check('the sibling still restores', restore.status < 300, `HTTP ${restore.status}`);
	const bad = await sendJson('/api/files/trash/purge', { id: '../etc' });
	check('a crafted id is refused, not 500', bad.status >= 400 && bad.status < 500, `HTTP ${bad.status}`);
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	try {
		await raw(`/api/files?path=${encodeURIComponent(`first/${DIR}`)}&recursive=true`, { method: 'DELETE' });
		const bin = await raw('/api/files/trash?path=first');
		const entries = Array.isArray(bin.body) ? bin.body : (bin.body?.entries ?? []);
		const ids = entries
			.filter((e) => String(e.original_path ?? '').includes(DIR))
			.map((e) => e.id);
		if (ids.length > 0) await sendJson('/api/files/trash/purge', { ids });
		const listing = await raw('/api/files/browse?path=first');
		const names = (listing.body?.entries ?? []).map((e) => e.name);
		check('the test directory is gone', !names.includes(DIR), JSON.stringify(names));
		const bin2 = await raw('/api/files/trash?path=first');
		const left = (Array.isArray(bin2.body) ? bin2.body : (bin2.body?.entries ?? [])).filter((e) =>
			String(e.original_path ?? '').includes(DIR)
		);
		check('no test entry is left in the recycle bin', left.length === 0, `${left.length}`);
	} catch (e) {
		console.log(`  FAIL cleanup -> ${e.message}`);
		failures++;
	}
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
