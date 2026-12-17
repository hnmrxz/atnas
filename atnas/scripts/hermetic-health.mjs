#!/usr/bin/env node
// @ts-nocheck
// Pre-gate health check for the hermetic Browser E2E stack.
//
// The browser gates must not paint "service unavailable" banners into normal
// baselines simply because CI forgot to start part of the appliance. This
// script names every service the hermetic stack promises to provide and probes
// each one before any gate runs:
//
//   engine  -> real atnas-engine          GET /health            (text ok)
//   metrics -> real atnas-metrics         GET /health            (text ok)
//   caddy   -> hermetic-caddy fixture     GET /config/           (JSON config)
//   stack   -> e2e-stack.mjs (optional)   GET /__stack/ready     (ready true)
//
// It is also usable for deliberate failure checks: `probeServices` accepts a
// fetch implementation and returns per-service detail, so unit tests can prove
// a red service is reported separately from the healthy state.
//
// Usage: node atnas/scripts/hermetic-health.mjs [--engine URL] [--metrics URL]
//          [--caddy URL] [--base URL]

import { pathToFileURL } from 'node:url';

const DEFAULT_ENGINE = 'http://127.0.0.1:2137';
const DEFAULT_METRICS = 'http://127.0.0.1:2138';
const DEFAULT_CADDY = 'http://127.0.0.1:2019';

async function probe(url, { fetchImpl, timeoutMs, validate }) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetchImpl(url, { signal: controller.signal });
		let body;
		let text = '';
		try {
			text = await response.text();
			body = JSON.parse(text);
		} catch {
			body = undefined;
		}
		const ok = response.ok && validate(response, body, text);
		return {
			ok,
			status: response.status,
			detail: ok
				? 'ok'
				: `HTTP ${response.status}${text ? `: ${text.slice(0, 160)}` : ''}`
		};
	} catch (error) {
		return { ok: false, status: 0, detail: String(error?.message ?? error) };
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Probe each dependency independently. The returned object is also what the
 * CLI prints, so a failure names the service instead of just "not ready".
 */
export async function probeServices({
	engineUrl = DEFAULT_ENGINE,
	metricsUrl = DEFAULT_METRICS,
	caddyUrl = DEFAULT_CADDY,
	stackUrl,
	fetchImpl = fetch,
	timeoutMs = 5000
} = {}) {
	const services = {};
	const probeOptions = { fetchImpl, timeoutMs };
	services.engine = await probe(`${engineUrl.replace(/\/$/, '')}/health`, {
		...probeOptions,
		validate: (_response, body, text) =>
			text.trim() === 'ok' || (!!body && typeof body === 'object' && body.status === 'ok')
	});
	services.metrics = await probe(`${metricsUrl.replace(/\/$/, '')}/health`, {
		...probeOptions,
		validate: (_response, body, text) =>
			text.trim() === 'ok' || (!!body && typeof body === 'object' && body.status === 'ok')
	});
	services.caddy = await probe(`${caddyUrl.replace(/\/$/, '')}/config/`, {
		...probeOptions,
		validate: (_response, body) =>
			!!body && typeof body === 'object' && !!body.apps && typeof body.apps === 'object'
	});
	if (stackUrl) {
		services.stack = await probe(`${stackUrl.replace(/\/$/, '')}/__stack/ready`, {
			...probeOptions,
			validate: (_response, body) => body?.ready === true
		});
	}
	return evaluateHealth(services);
}

/** Pure classification so healthy and faulty service states are testable apart. */
export function evaluateHealth(services) {
	const failures = Object.entries(services)
		.filter(([, status]) => !status?.ok)
		.map(([name, status]) => `${name}: ${status?.detail ?? 'unknown failure'}`);
	return {
		ok: failures.length === 0,
		services,
		failures
	};
}

function printReport(report) {
	for (const [name, status] of Object.entries(report.services)) {
		console.log(`${status.ok ? '✓' : '✗'} ${name}: ${status.detail}`);
	}
	if (report.ok) console.log('hermetic-health: OK (all required services healthy)');
	else {
		for (const failure of report.failures) console.error(`hermetic-health: FAIL ${failure}`);
	}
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
	const report = await probeServices({
		engineUrl: args.engine ?? DEFAULT_ENGINE,
		metricsUrl: args.metrics ?? DEFAULT_METRICS,
		caddyUrl: args.caddy ?? DEFAULT_CADDY,
		stackUrl: args.base
	});
	printReport(report);
	process.exit(report.ok ? 0 : 1);
}
