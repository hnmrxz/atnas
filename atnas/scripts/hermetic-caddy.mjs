#!/usr/bin/env node
// @ts-nocheck
// Hermetic Caddy admin API fixture (localhost:2019) for the browser-E2E stack.
//
// The hosted runner has no Caddy daemon, so the engine's WebUI listener
// recovery and app-ingress reconciliation cannot talk to 127.0.0.1:2019.
// That produced a persistent red "Rollback failed" banner in the default
// Settings screenshot. This fixture implements only the admin endpoints the
// engine actually uses, over an in-memory Caddy-shaped config:
//
//   GET/PATCH /config/apps/http/                     (WebUI listener recovery)
//   GET /config/apps/http/servers/                   (route listing / lookup)
//   GET/PUT/POST /config/apps/http/servers/<name>/routes[...]
//   DELETE /id/<id>                                  (app route removal)
//   GET/PATCH /config/apps/tls                       (TLS policy reconciliation)
//   GET /config/                                     (startup readiness probe)
//
// It is a service fixture, not an engine mock: the engine still owns all
// decisions and runs its real config-transformation code against this API.
// The /health probe lets the workflow assert the dependency is up before tests.
//
// Usage: node atnas/scripts/hermetic-caddy.mjs [--port 2019] [--host 127.0.0.1]

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

function initialConfig() {
	const http = {
		servers: {
			atnas_webui: {
				listen: [':443'],
				routes: [],
				tls_connection_policies: [{}],
				automatic_https: { disable_redirects: true }
			}
		},
		https_port: 443,
		http_port: 80
	};
	return {
		apps: {
			http,
			tls: {
				automation: { policies: [] },
				certificates: { automate: [] }
			}
		}
	};
}

function readBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		req.on('data', (chunk) => chunks.push(chunk));
		req.on('end', () => {
			const raw = Buffer.concat(chunks).toString('utf8');
			if (!raw.trim()) return resolve(undefined);
			try {
				resolve(JSON.parse(raw));
			} catch (error) {
				reject(error);
			}
		});
		req.on('error', reject);
	});
}

function removeRouteById(routes, id) {
	if (!Array.isArray(routes)) return false;
	let removed = false;
	for (let i = routes.length - 1; i >= 0; i--) {
		const route = routes[i];
		if (route && typeof route === 'object') {
			if (route['@id'] === id) {
				routes.splice(i, 1);
				removed = true;
				continue;
			}
			if (Array.isArray(route.handle) && removeRouteById(route.handle, id)) removed = true;
			if (route.handle && !Array.isArray(route.handle) && typeof route.handle === 'object') {
				if (Array.isArray(route.handle.routes) && removeRouteById(route.handle.routes, id)) removed = true;
			}
		}
	}
	return removed;
}

/**
 * Create the fixture without listening; tests can use `server.address()` on an
 * ephemeral port. The CLI below starts it on 127.0.0.1:2019 by default.
 */
export function createCaddyFixture() {
	let config = initialConfig();
	let version = 1;
	const etag = () => `"hermetic-caddy-${version}"`;
	const json = (res, status, value, headers = {}) => {
		const body = JSON.stringify(value);
		res.writeHead(status, {
			'Content-Type': 'application/json; charset=utf-8',
			'Content-Length': Buffer.byteLength(body),
			...headers
		});
		res.end(body);
	};
	const plain = (res, status, text) => {
		res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
		res.end(text);
	};

	const server = createServer(async (req, res) => {
		const url = new URL(req.url ?? '/', 'http://127.0.0.1');
		const path = url.pathname;
		const method = req.method ?? 'GET';
		try {
			if (path === '/health' || path === '/__fixture/ready') {
				plain(res, 200, 'ok');
				return;
			}
			if (path === '/config/' && method === 'GET') {
				json(res, 200, config);
				return;
			}
			if (path === '/config/apps/http/' && method === 'GET') {
				json(res, 200, config.apps.http, { ETag: etag() });
				return;
			}
			if (path === '/config/apps/http/' && method === 'PATCH') {
				if (req.headers['if-match'] && req.headers['if-match'] !== etag()) {
					json(res, 412, { error: 'If-Match does not match current config' });
					return;
				}
				const body = await readBody(req);
				if (!body || !body.servers) {
					json(res, 400, { error: 'invalid HTTP app config' });
					return;
				}
				config.apps.http = body;
				version += 1;
				json(res, 200, {});
				return;
			}
			if (path === '/config/apps/http/servers/' && method === 'GET') {
				json(res, 200, config.apps.http.servers);
				return;
			}
			const routesMatch = path.match(/^\/config\/apps\/http\/servers\/([^/]+)\/routes\/?$/);
			if (routesMatch) {
				const name = decodeURIComponent(routesMatch[1]);
				const serverConfig = config.apps.http.servers[name];
				if (!serverConfig) {
					json(res, 404, { error: `unknown server ${name}` });
					return;
				}
				if (!Array.isArray(serverConfig.routes)) serverConfig.routes = [];
				if (method === 'GET') {
					json(res, 200, serverConfig.routes);
					return;
				}
				if (method === 'POST') {
					const route = await readBody(req);
					if (!route) {
						json(res, 400, { error: 'missing route' });
						return;
					}
					serverConfig.routes.push(route);
					json(res, 200, {});
					return;
				}
			}
			const routeIndexMatch = path.match(
				/^\/config\/apps\/http\/servers\/([^/]+)\/routes\/(\d+)\/?$/
			);
			if (routeIndexMatch) {
				const name = decodeURIComponent(routeIndexMatch[1]);
				const index = Number(routeIndexMatch[2]);
				const serverConfig = config.apps.http.servers[name];
				if (!serverConfig) {
					json(res, 404, { error: `unknown server ${name}` });
					return;
				}
				if (!Array.isArray(serverConfig.routes)) serverConfig.routes = [];
				if (method === 'PUT') {
					const route = await readBody(req);
					if (!route) {
						json(res, 400, { error: 'missing route' });
						return;
					}
					if (index === 0) serverConfig.routes.unshift(route);
					else serverConfig.routes[index] = route;
					json(res, 200, {});
					return;
				}
				if (method === 'DELETE') {
					serverConfig.routes.splice(index, 1);
					json(res, 200, {});
					return;
				}
			}
			if (path.startsWith('/id/') && method === 'DELETE') {
				const id = decodeURIComponent(path.slice('/id/'.length));
				let removed = false;
				for (const serverConfig of Object.values(config.apps.http.servers)) {
					if (removeRouteById(serverConfig.routes, id)) removed = true;
				}
				if (removed) json(res, 200, {});
				else json(res, 404, { error: `unknown @id ${id}` });
				return;
			}
			if (path === '/config/apps/tls' && method === 'GET') {
				json(res, 200, config.apps.tls);
				return;
			}
			if (path === '/config/apps/tls' && method === 'PATCH') {
				const body = await readBody(req);
				if (!body || typeof body !== 'object') {
					json(res, 400, { error: 'invalid TLS config' });
					return;
				}
				config.apps.tls = body;
				version += 1;
				json(res, 200, {});
				return;
			}
			if (path === '/config/' && method === 'POST') {
				const body = await readBody(req);
				if (body && body.apps) config = body;
				version += 1;
				json(res, 200, {});
				return;
			}
			json(res, 404, { error: `hermetic Caddy fixture has no handler for ${method} ${path}` });
		} catch (error) {
			json(res, 400, { error: String(error?.message ?? error) });
		}
	});
	return server;
}

const isMain =
	process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
	const args = Object.fromEntries(
		process.argv.slice(2).reduce((acc, cur, i, all) => {
			if (cur.startsWith('--')) acc.push([cur.slice(2), all[i + 1]]);
			return acc;
		}, [])
	);
	const host = args.host ?? '127.0.0.1';
	const port = Number(args.port ?? 2019);
	const server = createCaddyFixture();
	server.listen(port, host, () => {
		console.log(`hermetic-caddy: listening on http://${host}:${port}`);
	});
	const stop = () => server.close(() => process.exit(0));
	process.on('SIGINT', stop);
	process.on('SIGTERM', stop);
}
