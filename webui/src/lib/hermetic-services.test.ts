import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCaddyFixture } from '../../../atnas/scripts/hermetic-caddy.mjs';
import {
	evaluateHealth,
	probeServices
} from '../../../atnas/scripts/hermetic-health.mjs';

const openServers: any[] = [];

async function listen(handler: (req: any, res: any) => void) {
	const server = (await import('node:http')).createServer(handler);
	openServers.push(server);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const address = server.address();
	return `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
}

afterEach(async () => {
	for (const server of openServers.splice(0)) {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

describe('hermetic Caddy admin fixture', () => {
	it('serves a Caddy-shaped HTTPS config and honours If-Match PATCH semantics', async () => {
		const server = createCaddyFixture();
		openServers.push(server);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		const port = typeof address === 'object' && address ? address.port : 0;
		const base = `http://127.0.0.1:${port}`;
		const config = await (await fetch(`${base}/config/`)).json();
		expect(config.apps.http.servers.atnas_webui.listen).toEqual([':443']);
		expect(config.apps.http.servers.atnas_webui.tls_connection_policies).toBeTruthy();

		const http = await fetch(`${base}/config/apps/http/`);
		expect(http.status).toBe(200);
		const etag = http.headers.get('etag');
		expect(etag).toBeTruthy();
		const body = await http.json();
		body.https_port = 8443;
		const patched = await fetch(`${base}/config/apps/http/`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json', 'If-Match': etag! },
			body: JSON.stringify(body)
		});
		expect(patched.status).toBe(200);
		const next = await (await fetch(`${base}/config/apps/http/`)).json();
		expect(next.https_port).toBe(8443);
		const stale = await fetch(`${base}/config/apps/http/`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json', 'If-Match': etag! },
			body: JSON.stringify(body)
		});
		expect(stale.status).toBe(412);
	});

	it('stores and deletes app routes via the admin endpoints the engine uses', async () => {
		const server = createCaddyFixture();
		openServers.push(server);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		const port = typeof address === 'object' && address ? address.port : 0;
		const base = `http://127.0.0.1:${port}`;
		const route = { '@id': 'atnas-app-demo', handle: [] };
		expect(
			(
				await fetch(`${base}/config/apps/http/servers/atnas_webui/routes/0`, {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(route)
				})
			).status
		).toBe(200);
		const routes = await (
			await fetch(`${base}/config/apps/http/servers/atnas_webui/routes/`)
		).json();
		expect(routes).toHaveLength(1);
		expect(routes[0]['@id']).toBe('atnas-app-demo');
		expect((await fetch(`${base}/id/atnas-app-demo`, { method: 'DELETE' })).status).toBe(200);
		expect((await fetch(`${base}/id/atnas-app-demo`, { method: 'DELETE' })).status).toBe(404);
	});
});

describe('hermetic dependency health classification', () => {
	it('treats all healthy services as OK and names a faulty service separately', () => {
		const healthy = evaluateHealth({
			engine: { ok: true, detail: 'ok' },
			metrics: { ok: true, detail: 'ok' },
			caddy: { ok: true, detail: 'ok' }
		});
		expect(healthy.ok).toBe(true);
		expect(healthy.failures).toEqual([]);
		const metricsDown = evaluateHealth({
			engine: { ok: true, detail: 'ok' },
			metrics: { ok: false, detail: 'connect ECONNREFUSED' },
			caddy: { ok: true, detail: 'ok' }
		});
		expect(metricsDown.ok).toBe(false);
		expect(metricsDown.failures).toEqual(['metrics: connect ECONNREFUSED']);
	});

	it('probes the real engine/metrics health contract and reports a wrong caddy shape', async () => {
		const engineUrl = await listen((_req, res) => {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ status: 'ok', version: '0.1.5' }));
		});
		const metricsUrl = await listen((_req, res) => {
			res.writeHead(200, { 'Content-Type': 'text/plain' });
			res.end('ok');
		});
		const caddyUrl = await listen((_req, res) => {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ apps: { http: { servers: {} } } }));
		});
		const report = await probeServices({ engineUrl, metricsUrl, caddyUrl });
		expect(report.ok).toBe(true);
		expect(report.services.caddy.ok).toBe(true);

		const wrongCaddy = await listen((_req, res) => {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ nope: true }));
		});
		const failed = await probeServices({
			engineUrl,
			metricsUrl,
			caddyUrl: wrongCaddy
		});
		expect(failed.ok).toBe(false);
		expect(failed.failures[0]).toMatch(/^caddy:/);
	});
});

describe('hermetic Browser E2E workflow ordering', () => {
	const workflow = readFileSync(
		join(process.cwd(), '..', '.github', 'workflows', 'browser-e2e.yml'),
		'utf8'
	);
	it('builds and starts the real metrics binary plus caddy fixture before the engine', () => {
		expect(workflow).toContain('cargo build -p atnas-engine -p atnas-metrics');
		const deps = workflow.indexOf('- name: Start hermetic dependencies');
		const engine = workflow.indexOf('- name: Start the engine');
		expect(deps).toBeGreaterThan(-1);
		expect(engine).toBeGreaterThan(deps);
		expect(workflow).toContain('engine/target/debug/atnas-metrics');
		expect(workflow).toContain('node atnas/scripts/hermetic-caddy.mjs');
	});
	it('runs the health assertion after stack readiness and before any gate', () => {
		const serve = workflow.indexOf('- name: Serve the WebUI and proxy the engine');
		const health = workflow.indexOf('- name: Verify hermetic dependency health before gates');
		const gates = workflow.indexOf('- name: Run the gates this stack can honour');
		expect(serve).toBeGreaterThan(-1);
		expect(health).toBeGreaterThan(serve);
		expect(gates).toBeGreaterThan(health);
		expect(workflow).toContain('--base "$ATNAS_E2E_BASE"');
	});
});
