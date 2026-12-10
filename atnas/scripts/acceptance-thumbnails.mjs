#!/usr/bin/env node
// Prove the thumbnail endpoint on the appliance with REAL images generated here:
// a small valid PNG, a pixel-bomb PNG whose header declares 30000x30000, and a text file.
// Checks: 200 + JPEG at the requested size, cache hit on repeat, 422 for the bomb,
// 415 for a non-image, and cleanup afterwards.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
import { deflateSync } from 'node:zlib';

const BASE = 'https://192.168.118.128';
const PASSWORD = 'Jat08033500.';
const DIR = 'atnas-thumb';
let cookie = '';
let failures = 0;
const check = (name, ok, detail) => {
	if (ok) console.log(`  ok   ${name}`);
	else {
		console.log(`  FAIL ${name}${detail ? ` -> ${detail}` : ''}`);
		failures++;
	}
};

// --- minimal PNG encoder (enough for a solid colour image) ---
const CRC_T = (() => {
	const t = new Int32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c;
	}
	return t;
})();
const crc32 = (buf) => {
	let c = -1;
	for (const b of buf) c = CRC_T[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ -1) >>> 0;
};
const chunk = (type, data) => {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(td));
	return Buffer.concat([len, td, crc]);
};
function png(width, height, rgb) {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 2; // colour type RGB
	const row = Buffer.alloc(1 + width * 3);
	for (let x = 0; x < width; x++) {
		row[1 + x * 3] = rgb[0];
		row[2 + x * 3] = rgb[1];
		row[3 + x * 3] = rgb[2];
	}
	const raw = Buffer.concat(Array.from({ length: height }, () => row));
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** A PNG whose HEADER claims huge dimensions - the pixel-bomb case. */
function pngBomb() {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(30000, 0);
	ihdr.writeUInt32BE(30000, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(0))), chunk('IEND', Buffer.alloc(0))]);
}

async function raw(path, init = {}) {
	const res = await fetch(`${BASE}${path}`, {
		...init,
		headers: { ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) }
	});
	const sc = res.headers.get('set-cookie');
	if (sc) cookie = sc.split(';')[0];
	const buf = Buffer.from(await res.arrayBuffer());
	const isJson = (res.headers.get('content-type') ?? '').includes('json');
	let body;
	try { body = isJson ? JSON.parse(buf.toString()) : buf; } catch { body = buf; }
	return { status: res.status, headers: res.headers, body };
}
async function upload(name, buf, mime = 'image/png') {
	const form = new FormData();
	form.append('file', new Blob([buf], { type: mime }), name);
	const res = await fetch(`${BASE}/api/files/upload?path=${encodeURIComponent(`first/${DIR}`)}`, {
		method: 'POST',
		headers: { Cookie: cookie },
		body: form
	});
	return res.status;
}
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

try {
	const login = await raw('/api/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: PASSWORD })
	});
	check('login', login.status === 200, `HTTP ${login.status}`);

	await raw(`/api/files/mkdir?path=${encodeURIComponent(`first/${DIR}`)}`, { method: 'POST' });
	check('a good PNG uploads', (await upload('good.png', png(64, 48, [200, 30, 30]))) < 300);
	check('a pixel-bomb PNG uploads', (await upload('bomb.png', pngBomb())) < 300);
	check('a text file uploads', (await upload('note.txt', Buffer.from('not an image'), 'text/plain')) < 300);

	// --- the good image ---
	const t1 = await raw(`/api/files/thumbnail?path=${encodeURIComponent(`first/${DIR}/good.png`)}&size=128`);
	check('a good PNG gets a thumbnail (200)', t1.status === 200, `HTTP ${t1.status}`);
	check('it is served as JPEG', (t1.headers.get('content-type') ?? '').includes('image/jpeg'), t1.headers.get('content-type'));
	check('the bytes are a JPEG', Buffer.isBuffer(t1.body) && t1.body.subarray(0, 3).equals(JPEG_MAGIC), `${t1.body?.length} bytes`);
	// JPEG SOF0 carries the dimensions
	let w = 0;
	let h = 0;
	const b = t1.body;
	for (let i = 2; i < b.length - 9; i++) {
		if (b[i] === 0xff && (b[i + 1] === 0xc0 || b[i + 1] === 0xc2)) {
			h = b.readUInt16BE(i + 5);
			w = b.readUInt16BE(i + 7);
			break;
		}
	}
	check('the thumbnail is 128x128 (square cover crop)', w === 128 && h === 128, `${w}x${h}`);

	const etag1 = t1.headers.get('etag');
	const cached = await raw(`/api/files/thumbnail?path=${encodeURIComponent(`first/${DIR}/good.png`)}&size=128`);
	check('a repeat request returns the same ETag (cache hit)', cached.headers.get('etag') === etag1, `${etag1} vs ${cached.headers.get('etag')}`);
	const cond = await raw(`/api/files/thumbnail?path=${encodeURIComponent(`first/${DIR}/good.png`)}&size=128`, {
		headers: etag1 ? { 'If-None-Match': etag1 } : {}
	});
	check('If-None-Match yields 304', cond.status === 304, `HTTP ${cond.status}`);

	const other = await raw(`/api/files/thumbnail?path=${encodeURIComponent(`first/${DIR}/good.png`)}&size=256`);
	check('a different size is a different entry', other.headers.get('etag') !== etag1, `${other.headers.get('etag')}`);

	// --- refusals ---
	const bomb = await raw(`/api/files/thumbnail?path=${encodeURIComponent(`first/${DIR}/bomb.png`)}&size=128`);
	check('the pixel bomb is refused (422)', bomb.status === 422, `HTTP ${bomb.status} ${JSON.stringify(bomb.body).slice(0, 140)}`);
	const txt = await raw(`/api/files/thumbnail?path=${encodeURIComponent(`first/${DIR}/note.txt`)}&size=128`);
	check('a non-image is refused (415)', txt.status === 415, `HTTP ${txt.status}`);
	const escape = await raw(`/api/files/thumbnail?path=${encodeURIComponent('../../etc/passwd')}&size=128`);
	check('a traversal path is refused', escape.status >= 400, `HTTP ${escape.status}`);
	const badSize = await raw(`/api/files/thumbnail?path=${encodeURIComponent(`first/${DIR}/good.png`)}&size=9999`);
	check('an unbounded size is refused (400)', badSize.status === 400, `HTTP ${badSize.status}`);
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	try {
		await raw(`/api/files?path=${encodeURIComponent(`first/${DIR}`)}&recursive=true`, { method: 'DELETE' });
		// Purge ONLY our own trash entry, by id. The first version of this loop
		// called /api/files/trash/restore on it, which put the directory back -
		// the opposite of cleanup. Emptying the whole bin would be worse still:
		// it would destroy whatever an operator had in there. `trash/purge`
		// takes the id from the listing, so this loop never needs the engine's
		// internal `<mount>/.atnas-trash/<id>` layout.
		const after = await raw('/api/files/trash?path=first');
		const entries = Array.isArray(after.body) ? after.body : (after.body?.entries ?? []);
		for (const entry of entries) {
			if (String(entry.original_path ?? '').endsWith(DIR)) {
				await raw('/api/files/trash/purge', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ id: entry.id })
				});
			}
		}
		const listing = await raw('/api/files/browse?path=first');
		const names = (listing.body?.entries ?? []).map((e) => e.name);
		check('the test directory is gone', !names.includes(DIR), JSON.stringify(names));
		const bin = await raw('/api/files/trash?path=first');
		const left = (Array.isArray(bin.body) ? bin.body : (bin.body?.entries ?? [])).filter((e) =>
			String(e.original_path ?? '').endsWith(DIR)
		);
		check('no test entry is left in the recycle bin', left.length === 0, `${left.length}`);
	} catch (e) {
		console.log(`  FAIL cleanup -> ${e.message}`);
		failures++;
	}
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
