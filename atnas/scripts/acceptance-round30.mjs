#!/usr/bin/env node
// Round-30 acceptance: photo albums/favourites, notification history + test send,
// and the attention sources being readable. Cleans up after itself.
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
	const text = await res.text();
	let body;
	try { body = JSON.parse(text); } catch { body = text.slice(0, 300); }
	return { status: res.status, body };
};
const send = (path, body, verb = 'POST') =>
	raw(path, { method: verb, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
const asArray = (b) => (Array.isArray(b) ? b : (b?.result ?? []));

const ALBUM = `atnas-album-${Date.now().toString(36)}`;
let albumId = null;

try {
	const login = await raw('/api/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: PASSWORD })
	});
	check('login', login.status === 200, `HTTP ${login.status}`);

	// ---------- PHOTO ALBUMS ----------
	const list0 = await raw('/api/v1/photos/albums/list');
	check('photos.albums.list is reachable', list0.status === 200, `HTTP ${list0.status} ${JSON.stringify(list0.body).slice(0, 160)}`);
	const created = await send('/api/v1/photos/albums/create', { name: ALBUM });
	check('an album can be created', created.status === 200, `HTTP ${created.status} ${JSON.stringify(created.body).slice(0, 200)}`);
	albumId = created.body?.album_id ?? asArray(created.body?.albums).find((a) => a.name === ALBUM)?.id;
	check('the created album has an id', Boolean(albumId), JSON.stringify(created.body).slice(0, 200));

	// The live contract (read from the appliance's own OpenAPI document, not guessed):
	// add_items takes {id, paths}; favourites.set is PUT {path, favorite}; album delete is
	// DELETE {id}; rename is POST {id, name}.
	const added = await send('/api/v1/photos/albums/add_items', {
		id: albumId,
		paths: ['first/lost+found', 'first/does-not-exist.jpg']
	});
	check('items can be added (including a path that does not exist)', added.status === 200, `HTTP ${added.status} ${JSON.stringify(added.body).slice(0, 200)}`);
	const withItems = asArray(added.body?.albums).find((a) => a.id === albumId);
	check('both paths were stored', (withItems?.items ?? []).length === 2, JSON.stringify(withItems?.items ?? null).slice(0, 200));

	const fav = await send('/api/v1/photos/favorites/set', { path: 'first/lost+found', favorite: true }, 'PUT');
	check('a favourite can be starred', fav.status === 200, `HTTP ${fav.status}`);
	const favList = await raw('/api/v1/photos/favorites/list');
	check('the favourite is listed', JSON.stringify(favList.body).includes('first/lost+found'), JSON.stringify(favList.body).slice(0, 200));

	const renamed = await send('/api/v1/photos/albums/rename', { id: albumId, name: `${ALBUM}-r` }, 'POST');
	check('an album can be renamed', renamed.status === 200, `HTTP ${renamed.status}`);

	// ---------- NOTIFICATION HISTORY ----------
	const hist = await raw('/api/v1/system/notifications/history');
	check('system.notifications.history is reachable', hist.status === 200, `HTTP ${hist.status} ${JSON.stringify(hist.body).slice(0, 200)}`);
	check('it reports its capacity and the version history begins at', Number(hist.body?.capacity) > 0 && Boolean(hist.body?.since_version), JSON.stringify(Object.keys(hist.body ?? {})).slice(0, 160));
	const records = asArray(hist.body?.records);
	check('records is an array', Array.isArray(records), `${records.length}`);

	// a test send to a bogus channel must report an error, not crash
	const badTest = await send('/api/v1/system/notifications/test', { channel_id: 'no-such-channel' });
	check('testing an unknown channel is refused', badTest.status >= 400, `HTTP ${badTest.status}`);

	// ---------- ATTENTION SOURCES ----------
	for (const [name, path, verb] of [
		['backup.schedule.list', '/api/v1/backup/schedule/list'],
		['system.operations.list', '/api/v1/system/operations/list'],
		['system.disks', '/api/v1/system/disks'],
		['system.tls.host_statuses', '/api/v1/system/tls/host_statuses', 'POST']
	]) {
		const r = verb ? await send(path, {}, verb) : await raw(path);
		check(`attention source ${name} is readable`, r.status === 200, `HTTP ${r.status}`);
	}
} catch (e) {
	console.log(`  FAIL harness -> ${e.message}`);
	failures++;
} finally {
	try {
		if (albumId) {
			const del = await send('/api/v1/photos/albums/delete', { id: albumId }, 'DELETE');
			check('cleanup removes the album', del.status === 200, `HTTP ${del.status}`);
		}
		await send('/api/v1/photos/favorites/set', { path: 'first/lost+found', favorite: false }, 'PUT');
		const after = await raw('/api/v1/photos/albums/list');
		check('no test album is left behind', !JSON.stringify(after.body).includes(ALBUM), JSON.stringify(after.body).slice(0, 200));
	} catch (e) {
		console.log(`  FAIL cleanup -> ${e.message}`);
		failures++;
	}
}
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
