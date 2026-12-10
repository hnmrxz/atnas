import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { catalogs } from './catalogs';
import { i18n } from './i18n.svelte';
import { ENGINE_ERROR_LITERALS } from './engineMessages';
import {
	REST_ERROR_LITERALS,
	restErrorKey,
	restErrorMessage,
	translateRestError,
	translateRestMessage
} from './restMessages';

const ENGINE_DIR = join(process.cwd(), '..', 'engine');

function rustSources(dir: string = ENGINE_DIR, out: string[] = []): string[] {
	if (!existsSync(dir)) return out;
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			// `target/` holds build artifacts, not source, and is huge.
			if (name === 'target' || name === 'node_modules') continue;
			rustSources(path, out);
		} else if (name.endsWith('.rs')) {
			out.push(path);
		}
	}
	return out;
}

afterEach(() => i18n.set('en'));

describe('REST error literals — exact-literal lookup', () => {
	it('maps every mapped literal to Simplified Chinese under zh-CN', () => {
		i18n.set('zh-CN');
		// Enumerated rather than spot-checked: the whole point of the map is that
		// each entry was reviewed, so each entry must actually translate.
		const untranslated = REST_ERROR_LITERALS.filter(
			({ literal }) => translateRestMessage(literal) === literal
		).map(({ literal, key }) => `${key} => "${literal}"`);
		expect(untranslated).toEqual([]);
	});

	it('renders the original English literal under en for every entry', () => {
		i18n.set('en');
		const changed = REST_ERROR_LITERALS.filter(
			({ literal }) => translateRestMessage(literal) !== literal
		).map(({ literal, key }) => `${key} => "${literal}"`);
		expect(changed).toEqual([]);
	});

	it('renders each specific Chinese string the catalogue holds', () => {
		i18n.set('zh-CN');
		expect(translateRestMessage('No filesystems available')).toBe('没有可用的文件系统');
		expect(translateRestMessage('File not found')).toBe('文件未找到');
		expect(translateRestMessage('Filesystem not mounted')).toBe('文件系统未挂载');
		expect(
			translateRestMessage('Cannot rename filesystem or subvolume roots — use the Subvolumes page')
		).toBe('不能重命名文件系统或子卷根目录 — 请使用「子卷」页面');
		expect(translateRestMessage('Too many attempts; try again later')).toBe(
			'尝试次数过多，请稍后再试'
		);
		expect(translateRestMessage('invalid credentials')).toBe('用户名或密码无效');
	});

	it('matches after trimming surrounding whitespace only', () => {
		i18n.set('zh-CN');
		expect(restErrorKey('  Not found\n')).toBe('errors.rest.notFound');
		expect(translateRestMessage('\tNo file provided ')).toBe('未提供文件');
	});

	it('returns an unmapped message byte for byte, whitespace included', () => {
		i18n.set('zh-CN');
		for (const message of [
			'systemctl: exit status 1',
			'failed to open terminal: No such file or directory',
			'  tank@snap-2026-12-10 备份失败  ',
			'',
			'Not found.'
		]) {
			expect(restErrorKey(message)).toBeUndefined();
			expect(translateRestMessage(message)).toBe(message);
		}
	});

	it('does not match a mapped literal embedded in a longer message', () => {
		// The whole point: a substring hit means the message is NOT one of the
		// handlers' literals, so its content is data and must not be translated.
		i18n.set('zh-CN');
		for (const message of [
			'Not found in /fs/tank',
			'File not found: /fs/tank/photos/a.jpg',
			'path is required: /fs/tank',
			'Invalid path component: ..',
			'xNot found',
			'No filesystems available yet'
		]) {
			expect(restErrorKey(message)).toBeUndefined();
			expect(translateRestMessage(message)).toBe(message);
		}
	});

	it('is case-sensitive and spelling-sensitive', () => {
		i18n.set('zh-CN');
		// `Not found` (REST) and `not found` (RPC) are different Rust literals and
		// different keys; neither may borrow the other's match.
		expect(restErrorKey('not found')).toBeUndefined();
		expect(restErrorKey('NOT FOUND')).toBeUndefined();
		expect(restErrorKey('Invalid Path')).toBeUndefined();
		// ... but the engine map covers the lower-case RPC literal.
		expect(translateRestMessage('not found')).toBe('未找到');
	});

	it('falls back to the RPC literal map for the shared authorization messages', () => {
		// `validate_bearer` answers 403 with `{"error": reason.message()}`, and
		// `AccessDenied::message()` reuses RPC-surface literals. Those keys live in
		// `engineMessages.ts`; duplicating them here would be two translations for
		// one Rust string.
		i18n.set('zh-CN');
		expect(translateRestMessage('Permission denied')).toBe('权限不足');
		expect(translateRestMessage('Password change required')).toBe('需要修改密码');
		expect(translateRestMessage('Scoped credentials cannot access this endpoint')).toBe(
			'受限凭据不能访问该接口'
		);
		expect(translateRestMessage('invalid token')).toBe('令牌无效');
	});
});

describe('HTTP error body shapes', () => {
	it('reads `{"error": "…"}` — every /api/* handler', () => {
		i18n.set('zh-CN');
		expect(restErrorMessage({ error: 'Not found' })).toBe('Not found');
		expect(translateRestError({ error: 'Not found' })).toBe('未找到');
	});

	it('reads the /api/v1 gateway shape `{"error": {"code", "message"}}`', () => {
		i18n.set('zh-CN');
		const body = { error: { code: -32603, message: 'Permission denied' } };
		expect(restErrorMessage(body)).toBe('Permission denied');
		expect(translateRestError(body)).toBe('权限不足');
	});

	it('accepts a bare message string', () => {
		i18n.set('zh-CN');
		expect(translateRestError('Invalid path')).toBe('路径无效');
	});

	it('returns undefined when the body carries no error field', () => {
		// This is what keeps `translateRestError(data) || fallback` honest: the
		// call site must fall through to its own copy, never render "undefined".
		i18n.set('zh-CN');
		for (const body of [
			{},
			{ ok: true },
			{ error: null },
			{ error: 42 },
			{ error: {} },
			{ error: { code: -32603 } },
			null,
			undefined,
			0,
			false,
			[]
		]) {
			expect(restErrorMessage(body)).toBeUndefined();
			expect(translateRestError(body)).toBeUndefined();
		}
	});

	it('keeps an empty error string empty, so `||` still reaches the fallback', () => {
		i18n.set('zh-CN');
		expect(restErrorMessage({ error: '' })).toBe('');
		expect(translateRestError({ error: '' }) || 'fallback').toBe('fallback');
	});

	it('keeps an unmapped body error untouched', () => {
		i18n.set('zh-CN');
		const body = { error: 'failed to sync file: Input/output error', overwrite_allowed: true };
		expect(translateRestError(body)).toBe('failed to sync file: Input/output error');
	});
});

describe('REST error literal map — integrity', () => {
	it('is not accidentally empty', () => {
		expect(REST_ERROR_LITERALS.length).toBeGreaterThan(50);
	});

	it('has no duplicate literal and no duplicate key', () => {
		const literals = REST_ERROR_LITERALS.map((entry) => entry.literal);
		const keys = REST_ERROR_LITERALS.map((entry) => entry.key);
		expect(new Set(literals).size).toBe(literals.length);
		expect(new Set(keys).size).toBe(keys.length);
	});

	it('shares no literal with the RPC map', () => {
		// A literal belongs to exactly one surface. If this ever collides, one of
		// the two maps is translating a string the other one owns.
		const rest = new Set(REST_ERROR_LITERALS.map((entry) => entry.literal));
		const overlap = ENGINE_ERROR_LITERALS.map((entry) => entry.literal).filter((literal) =>
			rest.has(literal)
		);
		expect(overlap).toEqual([]);
	});

	it('every mapped key has an English value equal to the Rust literal', () => {
		for (const { literal, key } of REST_ERROR_LITERALS) {
			expect(catalogs.en[key], `en catalog value for ${key} must equal the Rust literal`).toBe(
				literal
			);
		}
	});

	it('every mapped key has a real Chinese translation', () => {
		const zh = catalogs['zh-CN'];
		for (const { key } of REST_ERROR_LITERALS) {
			const value = zh[key];
			expect(value, `zh-CN catalog is missing ${key}`).toBeTruthy();
			expect(value, `${key} does not contain any Chinese character`).toMatch(/[\u4e00-\u9fff]/);
			expect(value, `${key} was left identical to the English literal`).not.toBe(catalogs.en[key]);
		}
	});

	it('the catalog fragment holds no errors.rest.* keys the map does not know', () => {
		const mapped = new Set(REST_ERROR_LITERALS.map((entry) => entry.key));
		const inCatalog = Object.keys(catalogs.en).filter((key) => key.startsWith('errors.rest.'));
		expect(inCatalog.filter((key) => !mapped.has(key))).toEqual([]);
		expect(inCatalog).toHaveLength(mapped.size);
	});
});

describe('REST error literal drift', () => {
	// Same rationale as `engineMessages.test.ts`: a reworded Rust handler is
	// otherwise invisible — the map keeps translating nothing, the UI quietly
	// regresses to English, and no other test notices.
	it('every mapped literal still exists verbatim in engine/', () => {
		const files = rustSources();
		expect(
			files.length,
			`no Rust sources found under ${ENGINE_DIR}. This test must never pass by finding nothing — check the repository layout.`
		).toBeGreaterThan(20);

		const sources = files.map((path) => ({ path, text: readFileSync(path, 'utf8') }));
		const missing: string[] = [];
		for (const { literal, key } of REST_ERROR_LITERALS) {
			if (!sources.some((source) => source.text.includes(literal))) {
				missing.push(`${key} => "${literal}"`);
			}
		}

		expect(
			missing,
			`these REST error literals no longer appear in engine/**.rs — the Rust message was ` +
				`reworded or removed, so the map now translates nothing and the UI regressed to ` +
				`English. Update lib/i18n/restMessages.ts (literal) and lib/i18n/catalogs/errors.ts ` +
				`(both locales) to the new wording, or delete the entry if the message is gone:\n  ` +
				missing.join('\n  ')
		).toEqual([]);
	});
});
