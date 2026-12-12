#!/usr/bin/env node
// Hermetic ATNAS stack for the browser gates: serve the built WebUI and proxy
// the engine's API/WebSocket on one origin.
//
// Why this exists: the three browser gates were written against a deployed
// appliance, where Caddy terminates TLS, serves `webui` from
// `share/nasty-webui`, and reverse-proxies `/api/*`, `/ws` and `/health` to the
// engine on 127.0.0.1:2137. A GitHub runner has no Caddy, no certificate, and
// no appliance. Without this file the only way to run a gate in CI would be a
// real device with a password — which is exactly the "not in CI" state
// RISK-REGISTER.md R8 describes.
//
// So this script reproduces the *serving contract* and nothing else:
//
//   - static files from a SvelteKit `build/` directory, with the SPA fallback
//     to `index.html` the appliance's static adapter produces;
//   - `/api/*`, `/api/v1/*`, `/ws`, `/health` and `/metrics` proxied to the
//     engine, including the WebSocket upgrade (the WebUI polls JSON-RPC over
//     `/ws`, so a proxy that drops upgrades would make every page look dead);
//   - `/__stack/ready` for the workflow to poll instead of sleeping.
//
// It deliberately does NOT mock the engine. A stack that fakes the API would
// let a gate pass on behaviour no real appliance has — the exact "fake green"
// the honesty rules forbid. If the engine is not running, `--seed-password`
// fails and the gates are never started.
//
// Zero dependencies: node:http + node:net are enough for a
// same-origin static server plus a byte-level reverse proxy.
//
// Usage:
//   node atnas/scripts/e2e-stack.mjs --dist webui/build --port 8080 \
//     [--host 127.0.0.1] [--engine http://127.0.0.1:2137] \
//     [--seed-password <pw>] [--admin-name admin] [--seed-from admin/admin] \
//     [--complete-setup true] [--ready-timeout-ms 180000]
//
// Prints `STACK READY base=http://<host>:<port>` once the engine answers
// `/health` and (when asked) the admin password has been seeded. Runs until
// SIGINT/SIGTERM; exits non-zero if it cannot become ready.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { createConnection } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';

const args = Object.fromEntries(
	process.argv.slice(2).reduce((acc, cur, i, all) => {
		if (cur.startsWith('--')) acc.push([cur.slice(2), all[i + 1]]);
		return acc;
	}, [])
);

const DIST = args.dist;
const PORT = Number(args.port ?? 8080);
const HOST = args.host ?? '127.0.0.1';
const ENGINE = new URL(args.engine ?? 'http://127.0.0.1:2137');
const SEED_PASSWORD = args['seed-password'];
const COMPLETE_SETUP = args['complete-setup'] === 'true';
const ADMIN_NAME = args['admin-name'] ?? 'admin';
const SEED_FROM = args['seed-from'] ?? 'admin:admin';
const READY_TIMEOUT_MS = Number(args['ready-timeout-ms'] ?? 180000);

if (!DIST) {
	console.error(
		'usage: e2e-stack.mjs --dist <webui build dir> [--port 8080] [--host 127.0.0.1] ' +
			'[--engine http://127.0.0.1:2137] [--seed-password <pw>]'
	);
	process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Paths the appliance's Caddy sends to the engine rather than to static files. */
function isEnginePath(pathname) {
	return (
		pathname === '/ws' ||
		pathname === '/health' ||
		pathname === '/metrics' ||
		pathname === '/api' ||
		pathname.startsWith('/api/')
	);
}

const CONTENT_TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.webmanifest': 'application/manifest+json',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.gif': 'image/gif',
	'.ico': 'image/x-icon',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.map': 'application/json; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
	'.wasm': 'application/wasm',
	'.mp4': 'video/mp4',
	'.webm': 'video/webm'
};

/** Resolve a URL path inside `DIST`, refusing to escape it. */
function localPath(pathname) {
	const decoded = (() => {
		try {
			return decodeURIComponent(pathname);
		} catch {
			return pathname;
		}
	})();
	const relative = normalize(decoded).replace(/^([/\\])+/, '');
	const absolute = join(DIST, relative);
	const root = join(DIST, '.');
	if (absolute !== root && !absolute.startsWith(root + sep)) return null;
	return absolute;
}

async function serveStatic(req, res, pathname) {
	let file = localPath(pathname);
	if (!file) {
		res.writeHead(400).end('bad path');
		return;
	}
	let info = await stat(file).catch(() => null);
	// SPA fallback: adapter-static writes `index.html`, and every client route
	// (/filesystems, /desktop, …) must answer with it — the same contract the
	// appliance's Caddy try_files provides.
	if (!info || info.isDirectory()) {
		file = join(DIST, 'index.html');
		info = await stat(file).catch(() => null);
		if (!info) {
			res.writeHead(404).end('index.html missing from --dist');
			return;
		}
	}
	res.writeHead(200, {
		'Content-Type': CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
		'Content-Length': info.size,
		'Cache-Control': 'no-store'
	});
	createReadStream(file).pipe(res);
}

/** Proxy one HTTP request to the engine and stream the response back. */
function proxyHttp(req, res, engineUrl) {
	const headers = { ...req.headers, host: engineUrl.host };
	const upstream = httpRequest(
		{
			host: engineUrl.hostname,
			port: engineUrl.port || 80,
			method: req.method,
			path: req.url,
			headers
		},
		(upstreamRes) => {
			res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
			upstreamRes.pipe(res);
		}
	);
	upstream.on('error', (error) => {
		if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
		res.end(`engine proxy error: ${error.message}`);
	});
	req.pipe(upstream);
}

/**
 * Proxy a WebSocket upgrade by hand.
 *
 * There is no `node:net`-level shortcut for an HTTP upgrade, and a plain
 * `http.request` cannot carry one: the request line plus headers must reach the
 * engine verbatim so its axum route sees `Connection: Upgrade`. So the raw
 * bytes are written and the two sockets are piped together in both directions.
 */
function proxyUpgrade(req, socket, head, engineUrl) {
	const upstream = createConnection({
		host: engineUrl.hostname,
		port: Number(engineUrl.port || 80)
	});
	upstream.on('connect', () => {
		const headers = Object.entries(req.headers)
			.map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : value}`)
			.join('\r\n');
		upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers}\r\n\r\n`);
		if (head?.length) upstream.write(head);
		upstream.pipe(socket);
		socket.pipe(upstream);
	});
	upstream.on('error', (error) => {
		console.error(`engine websocket proxy error: ${error.message}`);
		socket.destroy();
	});
	socket.on('error', () => upstream.destroy());
}

/** Poll the engine's `/health` until it answers, or throw with a deadline. */
async function waitForEngine(engineUrl, timeoutMs) {
	const started = Date.now();
	let lastError = 'no attempt made';
	while (Date.now() - started < timeoutMs) {
		try {
			const response = await fetch(new URL('/health', engineUrl));
			if (response.ok) return;
			lastError = `HTTP ${response.status}`;
		} catch (error) {
			lastError = error.message;
		}
		await sleep(1000);
	}
	throw new Error(`engine did not answer /health within ${timeoutMs}ms (last: ${lastError})`);
}

/** Minimal cookie jar for the seed request sequence. */
function cookieJar() {
	const jar = new Map();
	return {
		store(response) {
			const raw = response.headers.getSetCookie?.() ?? [];
			for (const line of raw) {
				const [pair] = line.split(';');
				const index = pair.indexOf('=');
				if (index > 0) jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
			}
		},
		header() {
			return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
		}
	};
}

/**
 * Log in with the factory credentials and set the run's admin password.
 *
 * A freshly-initialised engine ships `admin`/`admin` with
 * `must_change_password` set (the NixOS tests rely on the same fact), and the
 * gates were written for an appliance whose password was already changed. This
 * seeds that state through the public HTTP surface — `/api/login` and the REST
 * gateway in front of the JSON-RPC registry — so the gates log in exactly the
 * way a user does. The password is never written to a file by this script.
 */
async function seedAdmin(engineUrl, { from, to, adminName }) {
	const [fromUser, fromPassword] = from.split(':');
	const jar = cookieJar();

	const login = await fetch(new URL('/api/login', engineUrl), {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: fromUser, password: fromPassword })
	});
	jar.store(login);
	if (login.status !== 200) {
		const body = await login.text().catch(() => '');
		throw new Error(
			`seed: POST /api/login as ${fromUser} returned ${login.status} (expected 200). ` +
				`The engine has no factory credential, or one is already set. ${body.slice(0, 300)}`
		);
	}

	// `auth.change_password` is a POST in the registry's verb map; the gateway
	// puts every method at /api/v1/<dotted/path>. Try POST, then PUT, so a verb
	// change upstream produces "the endpoint rejected it" rather than a mystery.
	let lastStatus = 0;
	let lastBody = '';
	for (const method of ['POST', 'PUT']) {
		const response = await fetch(new URL('/api/v1/auth/change_password', engineUrl), {
			method,
			headers: { 'Content-Type': 'application/json', Cookie: jar.header() },
			body: JSON.stringify({ username: adminName, new_password: to })
		});
		lastStatus = response.status;
		lastBody = await response.text().catch(() => '');
		if (response.ok) break;
	}

	const verify = await fetch(new URL('/api/login', engineUrl), {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: adminName, password: to })
	});
	if (verify.status !== 200) {
		throw new Error(
			`seed: password change returned ${lastStatus} (${lastBody.slice(0, 300)}), ` +
				`then login with the new password returned ${verify.status}`
		);
	}
	console.log(`seed: admin "${adminName}" password set through /api/v1/auth/change_password`);
}

/**
 * Mark first-run setup as complete, the way the installer's wizard leaves a
 * real appliance.
 *
 * Why this is seeding and not cheating: the WebUI opens `/welcome` after a
 * login while `settings.setup_wizard.completed` is false, and the gates were
 * written against a box whose setup was already done. Without this the shell
 * leaves every route for the wizard, and the gate's classic-shell assertions
 * fail on a UI state that no configured appliance has. The wizard itself is
 * still exercised — `smoke-interactions.mjs` reopens it from Help — so marking
 * it complete here removes a first-run state, not a test.
 *
 * `system.settings.update` is a POST through the REST gateway.
 */
async function completeSetup(engineUrl, adminName, password) {
	const login = await fetch(new URL('/api/login', engineUrl), {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: adminName, password })
	});
	if (login.status !== 200) {
		throw new Error(`complete-setup: POST /api/login returned ${login.status}`);
	}
	const jar = cookieJar();
	jar.store(login);

	const body = JSON.stringify({
		setup_wizard: { completed: true, skipped: false, step: null, skipped_steps: [] }
	});
	// The registry's verb map decides GET/PUT/POST per method; `settings.update`
	// is PUT (verified against the engine: POST answers 405 with the verb in the
	// body). Try PUT first, then POST, so a verb change upstream reads as a
	// status in the error rather than a mystery.
	let lastStatus = 0;
	let lastBody = '';
	for (const method of ['PUT', 'POST']) {
		const response = await fetch(new URL('/api/v1/system/settings/update', engineUrl), {
			method,
			headers: { 'Content-Type': 'application/json', Cookie: jar.header() },
			body
		});
		lastStatus = response.status;
		lastBody = await response.text().catch(() => '');
		if (response.ok) return console.log('seed: first-run setup marked complete (settings.setup_wizard.completed=true)');
	}
	throw new Error(
		`complete-setup: /api/v1/system/settings/update returned ${lastStatus} ${lastBody.slice(0, 300)}`
	);
	console.log('seed: first-run setup marked complete (settings.setup_wizard.completed=true)');
}

// ── run ──────────────────────────────────────────────────────────────────

const engineUrl = ENGINE;

try {
	const indexInfo = await stat(join(DIST, 'index.html')).catch(() => null);
	if (!indexInfo) throw new Error(`--dist ${DIST} has no index.html (run the WebUI build first)`);

	const server = createServer((req, res) => {
		const pathname = (req.url ?? '/').split('?')[0];
		if (pathname === '/__stack/ready') {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ ready: true, engine: engineUrl.href, dist: DIST }));
			return;
		}
		if (isEnginePath(pathname)) {
			proxyHttp(req, res, engineUrl);
			return;
		}
		serveStatic(req, res, pathname).catch((error) => {
			if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
			res.end(`static error: ${error.message}`);
		});
	});
	server.on('upgrade', (req, socket, head) => proxyUpgrade(req, socket, head, engineUrl));
	server.on('clientError', (_error, socket) => socket.destroy());

	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(PORT, HOST, resolve);
	});
	const base = `http://${HOST}:${PORT}`;
	console.log(`stack: serving ${DIST} on ${base}, proxying to ${engineUrl.href}`);

	await waitForEngine(engineUrl, READY_TIMEOUT_MS);
	console.log('stack: engine /health answered');

	if (SEED_PASSWORD) {
		await seedAdmin(engineUrl, { from: SEED_FROM, to: SEED_PASSWORD, adminName: ADMIN_NAME });
	}
	if (COMPLETE_SETUP) {
		if (!SEED_PASSWORD) throw new Error('--complete-setup needs --seed-password (it logs in first)');
		await completeSetup(engineUrl, ADMIN_NAME, SEED_PASSWORD);
	}

	console.log(`STACK READY base=${base}`);

	const shutdown = () => {
		server.close(() => process.exit(0));
		// A proxy connection that is still open must not keep the process alive.
		setTimeout(() => process.exit(0), 2000).unref();
	};
	process.on('SIGTERM', shutdown);
	process.on('SIGINT', shutdown);
} catch (error) {
	console.error(`stack: ${error.message}`);
	process.exit(1);
}
