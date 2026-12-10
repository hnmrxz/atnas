#!/usr/bin/env node
// Round-26 checks on the appliance: content search finds text INSIDE a file (and refuses
// to claim a match it cannot see), the storage analyzer scans and reports, and a video gets
// a real poster frame from the ffmpeg that the Nix wrapper put on the engine's PATH.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
import { execFileSync } from 'node:child_process';

const BASE = 'https://192.168.118.128';
const PASSWORD = 'Jat08033500.';
const DIR = 'atnas-r26';
const NEEDLE = 'honestneedle42';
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
	const json = (res.headers.get('content-type') ?? '').includes('json');
	let body;
	try { body = json ? JSON.parse(buf.toString()) : buf; } catch { body = buf; }
	return { status: res.status, headers: res.headers, body };
};
const sendJson = (path, body) =>
	raw(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
const asArray = (b) => (Array.isArray(b) ? b : (b?.result ?? []));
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

/** A real 2-second MP4, generated in WSL with the distribution's ffmpeg. If that tool is
 *  absent we skip the poster assertion with a printed reason rather than pretending it
 *  passed - the engine's own 12 poster tests cover the argv, but only this proves the
 *  wrapper put ffmpeg on the appliance engine's PATH. */
function makeVideo() {
	try {
		execFileSync(
			'wsl.exe',
			[
				'-d',
				'Ubuntu-24.04',
				'-u',
				'root',
				'--',
				'bash',
				'-lc',
				'ffmpeg -y -hide_banner -loglevel error -f lavfi -i testsrc=duration=2:size=160x120:rate=10 -pix_fmt yuv420p /mnt/e/atnas/probe-clip.mp4'
			],
			{ stdio: 'ignore' }
		);
		return true;
	} catch {
		return false;
	}
}

try {
	const login = await raw('/api/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: 'Jat08033500.' })
	});
	check('login', login.status === 200, `HTTP ${login.status}`);
	await sendJson(`/api/files/mkdir?path=${encodeURIComponent(`first/${DIR}`)}`);

	// ---------- CONTENT SEARCH ----------
	await upload('notes.txt', Buffer.from(`first line\nsecond line mentions ${NEEDLE} here\nthird\n`), 'text/plain');
	await upload('binary.bin', Buffer.concat([Buffer.from([0, 1, 2, 3, 0]), Buffer.from(NEEDLE)]), 'application/octet-stream');

	const search = await sendJson('/api/v1/search/universal', { query: NEEDLE });
	check('search.universal is reachable', search.status === 200, `HTTP ${search.status}`);
	const content = asArray(search.body?.content);
	check('a content hit is returned', content.length > 0, JSON.stringify(search.body).slice(0, 260));
	check(
		'it points at the text file, not the binary one',
		content.some((hit) => String(hit.name) === 'notes.txt') && !content.some((hit) => String(hit.name) === 'binary.bin'),
		JSON.stringify(content.map((h) => h.name))
	);
	const hit = content.find((h) => String(h.name) === 'notes.txt');
	check('the hit carries the line number', Number(hit?.line) === 2, `${hit?.line}`);
	check('the hit carries an excerpt containing the term', String(hit?.excerpt ?? '').toLowerCase().includes(NEEDLE), String(hit?.excerpt ?? ''));
	check('the engine does not return HTML', !/<mark|<script/i.test(JSON.stringify(search.body)), 'found markup in the response');

	// ---------- STORAGE ANALYZER ----------
	await upload('big.bin', Buffer.alloc(200 * 1024, 7), 'application/octet-stream');
	// The scan path is /fs-relative and must NAME the filesystem, e.g. "first/atnas-r26" -
	// the engine's error message says exactly that, which is how this was fixed.
	const start = await sendJson('/api/v1/storage_report/start', {
		filesystem: 'first',
		path: `first/${DIR}`,
		max_depth: 4
	});
	check('storage_report.start returns a job', start.status === 200, `HTTP ${start.status} ${JSON.stringify(start.body).slice(0, 200)}`);
	const jobId = start.body?.job_id ?? start.body?.jobId;
	check('it returns a job id', Boolean(jobId), JSON.stringify(start.body).slice(0, 200));
	if (jobId) {
		let status = null;
		for (let i = 0; i < 40; i++) {
			status = await raw(`/api/v1/storage_report/status?job_id=${encodeURIComponent(jobId)}`);
			if (status.body && status.body.running === false) break;
			await new Promise((r) => setTimeout(r, 500));
		}
		check('the scan finishes', status?.body?.running === false, JSON.stringify(status?.body ?? {}).slice(0, 240));
		const report = status?.body?.report;
		check('it reports totals', Number(report?.bytes) > 200 * 1024, `bytes=${report?.bytes}`);
		check('it lists the largest file', JSON.stringify(report?.largest_files ?? []).includes('big.bin'), JSON.stringify(report?.largest_files ?? []).slice(0, 200));
		check('it reports whether the answer is complete', 'complete' in (report ?? {}), JSON.stringify(Object.keys(report ?? {})).slice(0, 200));
	}

	// ---------- VIDEO POSTER ----------
	if (makeVideo()) {
		const { readFileSync } = await import('node:fs');
		const mp4 = readFileSync('E:/atnas/probe-clip.mp4');
		check('a real MP4 uploads', (await upload('clip.mp4', mp4, 'video/mp4')) < 300);
		const poster = await raw(`/api/files/thumbnail?path=${encodeURIComponent(`first/${DIR}/clip.mp4`)}&size=128`);
		check('a video gets a poster (200)', poster.status === 200, `HTTP ${poster.status} ${Buffer.isBuffer(poster.body) ? poster.body.toString().slice(0, 120) : ''}`);
		check('the poster is a JPEG', Buffer.isBuffer(poster.body) && poster.body[0] === 0xff && poster.body[1] === 0xd8, `${poster.body?.length} bytes`);
	} else {
		console.log('  info could not generate a test video here, so the poster path is unverified on this run');
	}
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	try {
		await raw(`/api/files?path=${encodeURIComponent(`first/${DIR}`)}&recursive=true`, { method: 'DELETE' });
		const bin = await raw('/api/files/trash?path=first');
		const entries = asArray(bin.body?.entries ?? bin.body);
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
