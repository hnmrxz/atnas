/**
 * STRUCTURAL guard for the twelve REST error read sites that live in route
 * templates (I18N.md §3 item 1).
 *
 * Scope note — read this before trusting the green tick:
 * these tests read the route *sources*. They prove the wiring — `translateRestError`
 * is called on the HTTP body, next to the caller's own fallback — not that a
 * given response renders a given string. The translation itself (exact-literal
 * matching, the `/api/v1` nested shape, the untouched-data passthrough) is
 * `restMessages.test.ts`'s job, and mounting the files / portal / terminal pages
 * would exercise the test harness far more than this change. So: structural
 * evidence of wiring, deliberately not behaviour proof.
 *
 * The four pre-existing sites (`auth.ts` ×3, `PathPicker.svelte` ×1) are covered
 * behaviourally by `auth.i18n.test.ts` and are not repeated here.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { i18n } from './i18n.svelte';
import { translateRestError } from './restMessages';

const SRC = join(process.cwd(), 'src');

/**
 * The files surface lives in a view component since DESKTOP.md R2 (a desktop
 * window hosts the same component, so the route is a thin adapter). Its REST
 * read sites moved with it; the path is spelled out here so the guard keeps
 * watching the file the code is really in.
 */
const FILES_VIEW = 'lib/components/files/FilesView.svelte';

afterEach(() => {
	// Tests share the i18n singleton; never leak a language into another file.
	i18n.set('en');
});

function source(relative: string): string {
	return readFileSync(join(SRC, ...relative.split('/')), 'utf8');
}

/** Lines in a file that call the translator. */
function wiredLines(relative: string): string[] {
	return source(relative)
		.split('\n')
		.filter((line) => line.includes('translateRestError('));
}

function bareBodyErrorLines(relative: string): string[] {
	return source(relative)
		.split('\n')
		.filter((line) => /\b(?:data|body|detail)\.error\b/.test(line));
}

describe('REST error read sites in the files view', () => {
	const FILE = FILES_VIEW;

	it('imports the translator from the shared REST module', () => {
		expect(source(FILE)).toContain("import { translateRestError } from '$lib/i18n/restMessages';");
	});

	it('translates every statusText fallback, keeping the fallback intact', () => {
		const lines = source(FILE)
			.split('\n')
			.filter((line) => line.includes('res.statusText'));
		// copy batch, move batch, delete batch, restore
		expect(lines).toHaveLength(4);
		for (const line of lines) {
			expect(line, `unwired statusText fallback: ${line.trim()}`).toContain(
				'translateRestError(data) || res.statusText'
			);
		}
	});

	it('translates every copy that falls back to an i18n key', () => {
		const lines = source(FILE)
			.split('\n')
			.filter((line) => line.includes("|| i18n.t('files.err."));
		// folder size, createDir, delete, rename, saveEdit
		expect(lines).toHaveLength(5);
		for (const line of lines) {
			expect(line, `unwired i18n fallback: ${line.trim()}`).toContain(
				'translateRestError(data) || i18n.t('
			);
		}
	});

	it('translates the XHR upload body without changing the overwrite probe', () => {
		const src = source(FILE);
		expect(src).toContain('message = translateRestError(body) ?? message;');
		// The 409 path still needs the raw flag: it is control data, not copy.
		expect(src).toContain('overwriteAllowed = body?.overwrite_allowed === true;');
		expect(src).not.toContain('typeof body?.error');
	});

	it('leaves no bare `.error` read from a response body', () => {
		expect(bareBodyErrorLines(FILE)).toEqual([]);
	});

	it('wires all eleven file-page read sites', () => {
		// Ten inline sites plus the shared `restDetail` helper the recycle-bin and
		// search endpoints go through, so the per-site fallback cannot be missed.
		expect(wiredLines(FILE)).toHaveLength(11);
	});
});

describe('REST error read site in the portal route', () => {
	const FILE = 'routes/portal/+page.svelte';

	it('imports the translator and translates the fetchJson error body', () => {
		const src = source(FILE);
		expect(src).toContain("import { translateRestError } from '$lib/i18n/restMessages';");
		expect(src).toContain('const detail = translateRestError(body);');
		// The previous read was a cast + direct field access.
		expect(src).not.toContain('(body as { error?: string }).error');
	});

	it('wires the one read site and keeps the HTTP-status fallback', () => {
		expect(wiredLines(FILE)).toHaveLength(1);
		expect(source(FILE)).toContain('Request failed (HTTP ${response.status})');
	});
});

describe('REST error read site in the terminal route', () => {
	const FILE = 'routes/terminal/+page.svelte';

	it('translates the WebSocket frame error, message supplied by the engine', () => {
		const src = source(FILE);
		expect(src).toContain("import { translateRestError } from '$lib/i18n/restMessages';");
		expect(src).toContain('${translateRestError(msg.error) ?? msg.error}');
	});

	it('wires the one frame read site', () => {
		expect(wiredLines(FILE)).toHaveLength(1);
	});
});

describe('the thirteen route sites together', () => {
	it('call the translator 13 times — 12 as the task asked for, plus the files page helper', () => {
		const total =
			wiredLines(FILES_VIEW).length +
			wiredLines('routes/portal/+page.svelte').length +
			wiredLines('routes/terminal/+page.svelte').length;
		expect(total).toBe(13);
	});
});

describe('the literals these endpoints return actually translate', () => {
	// One representative literal per route: the files handlers' own copy, the
	// portal's 404, and the WebSocket session gate the terminal frame reports.
	// The full 63-literal matrix stays in `restMessages.test.ts`; these three
	// prove the wiring above lands on a real translation, not just a call.
	const CASES: Array<[string, string, string]> = [
		[
			'files mkdir',
			'Path must include a filesystem and parent directory',
			'路径必须包含文件系统和父目录'
		],
		['portal 404', 'Not found', '未找到'],
		['terminal session', 'invalid session', '会话无效']
	];

	for (const [label, literal, chinese] of CASES) {
		it(label, () => {
			i18n.set('zh-CN');
			expect(translateRestError({ error: literal })).toBe(chinese);
			i18n.set('en');
			// An English locale must render the engine's original text.
			expect(translateRestError({ error: literal })).toBe(literal);
		});
	}

	it('an unmapped engine string still reaches the operator unchanged', () => {
		i18n.set('zh-CN');
		// Interpolated handler errors and OS text are data, not copy.
		const data = 'failed to sync file: Input/output error';
		expect(translateRestError({ error: data })).toBe(data);
	});
});
