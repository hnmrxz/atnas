import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { catalogs } from './catalogs';
import { i18n } from './i18n.svelte';
import {
	ENGINE_ERROR_LITERALS,
	engineErrorKey,
	translateEngineMessage,
	translateRpcError
} from './engineMessages';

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

describe('engine error literals — exact-literal lookup', () => {
	it('maps an exact literal to Simplified Chinese under zh-CN', () => {
		i18n.set('zh-CN');
		expect(translateEngineMessage('Permission denied')).toBe('权限不足');
		expect(translateEngineMessage('access denied')).toBe('访问被拒绝');
		expect(translateEngineMessage('no devices specified')).toBe('未指定设备');
		expect(translateEngineMessage('Password change required')).toBe('需要修改密码');
	});

	it('renders the original English literal under en', () => {
		i18n.set('en');
		expect(translateEngineMessage('Permission denied')).toBe('Permission denied');
		expect(translateEngineMessage('no devices specified')).toBe('no devices specified');
	});

	it('matches after trimming surrounding whitespace only', () => {
		i18n.set('zh-CN');
		expect(engineErrorKey('  Permission denied\n')).toBe('errors.engine.permissionDenied');
		expect(translateEngineMessage('\tPermission denied ')).toBe('权限不足');
	});

	it('returns an unmapped message byte for byte, whitespace included', () => {
		i18n.set('zh-CN');
		for (const message of [
			'Filesystem tank is degraded',
			'  tank@snap-2026-12-10 备份失败  ',
			'',
			'Permission denied.'
		]) {
			expect(engineErrorKey(message)).toBeUndefined();
			expect(translateEngineMessage(message)).toBe(message);
		}
	});

	it('does not match a mapped literal embedded in a longer message', () => {
		// The whole point: a substring hit means the message is NOT one of the
		// engine's literals, so its content is data and must not be translated.
		i18n.set('zh-CN');
		for (const message of [
			'Permission denied: /dev/sda',
			'fs.create failed: access denied',
			'Permission denied by policy',
			'not found in /fs/tank',
			'alert is no longer active (rule media-temperature)',
			'xaccess denied'
		]) {
			expect(engineErrorKey(message)).toBeUndefined();
			expect(translateEngineMessage(message)).toBe(message);
		}
	});

	it('is case-sensitive and spelling-sensitive', () => {
		i18n.set('zh-CN');
		expect(engineErrorKey('permission denied')).toBeUndefined();
		expect(engineErrorKey('Permission Denied')).toBeUndefined();
		expect(engineErrorKey('Access denied')).toBeUndefined();
	});

	it('does not match messages with an interpolated tail', () => {
		// Deliberately NOT in the map: the engine builds these with `format!`, so
		// the tail is operator data (a filesystem name, a path, a method name).
		// Keying them exactly is impossible without parsing user text — which is
		// the thing this design refuses to do.
		i18n.set('zh-CN');
		for (const message of [
			'filesystem not found: tank',
			'subvolume not found: photos',
			'share not found: media',
			'Unknown method: fs.does_not_exist',
			'Invalid params: port must be a number',
			'fs protocol is not enabled — enable it first via service.protocol.enable'
		]) {
			expect(engineErrorKey(message)).toBeUndefined();
			expect(translateEngineMessage(message)).toBe(message);
		}
	});
});

describe('engine error literal map — integrity', () => {
	it('is not accidentally empty', () => {
		// Guards the case where the map is emptied (or the file is replaced by a
		// stub) and every one of these tests passes vacuously.
		expect(ENGINE_ERROR_LITERALS.length).toBeGreaterThan(50);
	});

	it('has no duplicate literal and no duplicate key', () => {
		const literals = ENGINE_ERROR_LITERALS.map((entry) => entry.literal);
		const keys = ENGINE_ERROR_LITERALS.map((entry) => entry.key);
		expect(new Set(literals).size).toBe(literals.length);
		expect(new Set(keys).size).toBe(keys.length);
	});

	it('every mapped key has an English value equal to the Rust literal', () => {
		// This is what makes `en` render exactly today's text, and it also means a
		// typo in either file is caught here rather than silently downgrading the
		// English locale.
		for (const { literal, key } of ENGINE_ERROR_LITERALS) {
			expect(catalogs.en[key], `en catalog value for ${key} must equal the Rust literal`).toBe(
				literal
			);
		}
	});

	it('every mapped key has a real Chinese translation', () => {
		const zh = catalogs['zh-CN'];
		for (const { key } of ENGINE_ERROR_LITERALS) {
			const value = zh[key];
			expect(value, `zh-CN catalog is missing ${key}`).toBeTruthy();
			expect(value, `${key} does not contain any Chinese character`).toMatch(/[\u4e00-\u9fff]/);
			expect(value, `${key} was left identical to the English literal`).not.toBe(
				catalogs.en[key]
			);
		}
	});

	it('the catalog fragment holds no keys the map does not know', () => {
		// An orphan translation is the same class of bug as a missing one: it
		// silently rots because nothing exercises it.
		const mapped = new Set(ENGINE_ERROR_LITERALS.map((entry) => entry.key));
		const inCatalog = Object.keys(catalogs.en).filter((key) => key.startsWith('errors.engine.'));
		expect(inCatalog.filter((key) => !mapped.has(key))).toEqual([]);
		expect(inCatalog).toHaveLength(mapped.size);
	});
});

describe('engine error literal drift', () => {
	// The whole reason this file exists: a reworded Rust message is otherwise
	// invisible. The map keeps translating nothing (its literal no longer occurs),
	// the UI quietly regresses to English, and no other test notices.
	it('every mapped literal still exists verbatim in engine/', () => {
		const files = rustSources();
		expect(
			files.length,
			`no Rust sources found under ${ENGINE_DIR}. This test must never pass by finding nothing — check the repository layout.`
		).toBeGreaterThan(20);

		const sources = files.map((path) => ({ path, text: readFileSync(path, 'utf8') }));
		const missing: string[] = [];
		for (const { literal, key } of ENGINE_ERROR_LITERALS) {
			if (!sources.some((source) => source.text.includes(literal))) {
				missing.push(`${key} => "${literal}"`);
			}
		}

		expect(
			missing,
			`these engine error literals no longer appear in engine/**.rs — the Rust message was ` +
				`reworded or removed, so the map now translates nothing and the UI regressed to ` +
				`English. Update lib/i18n/engineMessages.ts (literal) and lib/i18n/catalogs/errors.ts ` +
				`(both locales) to the new wording, or delete the entry if the message is gone:\n  ` +
				missing.join('\n  ')
		).toEqual([]);
	});
});

describe('translateRpcError', () => {
	it('translates only the message, preserving the rest of the error object', () => {
		i18n.set('zh-CN');
		const error = {
			code: -32603,
			message: 'Permission denied',
			data: { method: 'fs.create' },
			outcomeUnknown: true
		};
		const out = translateRpcError(error) as typeof error;
		expect(out.message).toBe('权限不足');
		expect(out.code).toBe(-32603);
		expect(out.data).toEqual({ method: 'fs.create' });
		expect(out.outcomeUnknown).toBe(true);
	});

	it('returns an unmapped error object unchanged, by identity', () => {
		// Today's behaviour: the caller gets the very object the RPC layer built.
		i18n.set('zh-CN');
		const error = { code: -32603, message: 'filesystem not found: tank' };
		expect(translateRpcError(error)).toBe(error);
	});

	it('returns errors without a string message unchanged', () => {
		const noMessage = { code: 1 };
		expect(translateRpcError(noMessage)).toBe(noMessage);
		expect(translateRpcError('boom')).toBe('boom');
		expect(translateRpcError(null)).toBe(null);
		expect(translateRpcError(undefined)).toBe(undefined);
	});

	it('leaves Error instances alone — those are client-synthesized, not engine text', () => {
		// The RPC layer rejects with plain JSON objects; an Error here came from the
		// client (network failure, timeout) and must keep its prototype.
		i18n.set('zh-CN');
		const error = new Error('Permission denied');
		expect(translateRpcError(error)).toBe(error);
		expect(error).toBeInstanceOf(Error);
		expect(error.message).toBe('Permission denied');
	});
});
