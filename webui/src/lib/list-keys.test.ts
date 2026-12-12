import { describe, expect, test, vi, beforeEach } from 'vitest';
import { uniqueKeys, resetDuplicateKeysReported } from './list-keys';

beforeEach(() => {
	resetDuplicateKeysReported();
	vi.restoreAllMocks();
});

describe('uniqueKeys', () => {
	test('keeps the bare key when nothing collides', () => {
		const result = uniqueKeys([{ id: 'a' }, { id: 'b' }], (x) => x.id, 'test.clean');
		expect(result.map((r) => r.key)).toEqual(['a', 'b']);
		expect(result.map((r) => r.item.id)).toEqual(['a', 'b']);
	});

	test('suffixes the colliding keys and keeps the first bare', () => {
		const items = [{ id: 'x' }, { id: 'y' }, { id: 'x' }, { id: 'x' }];
		expect(uniqueKeys(items, (x) => x.id, 'test.dup').map((r) => r.key)).toEqual([
			'x',
			'y',
			'x#1',
			'x#2'
		]);
	});

	test('treats null, undefined and empty-string keys as one key', () => {
		const items = [{ id: null }, { id: undefined }, { id: '' }];
		expect(uniqueKeys(items, (x) => x.id, 'test.empty').map((r) => r.key)).toEqual([
			'',
			'#1',
			'#2'
		]);
	});

	test('accepts numeric keys', () => {
		expect(uniqueKeys([{ id: 1 }, { id: 1 }], (x) => x.id, 'test.num').map((r) => r.key)).toEqual([
			'1',
			'1#1'
		]);
	});

	test('preserves item order so a stable list does not reorder the DOM', () => {
		const items = ['c', 'a', 'b'];
		expect(uniqueKeys(items, (x) => x, 'test.order').map((r) => r.item)).toEqual(items);
	});

	test('returns an empty array for an empty list', () => {
		expect(uniqueKeys([], () => 'x', 'test.emptyList')).toEqual([]);
	});

	test('warns exactly once per label even when two labels each collide', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		uniqueKeys([1, 1, 1], (x) => x, 'label.a');
		uniqueKeys([1, 1], (x) => x, 'label.a');
		uniqueKeys([2, 2], (x) => x, 'label.b');
		expect(warn).toHaveBeenCalledTimes(2);
		expect(warn.mock.calls[0][0]).toContain('label.a');
		expect(warn.mock.calls[1][0]).toContain('label.b');
	});

	test('the warning names the duplicated key and says what to fix', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		uniqueKeys(['tank', 'tank'], (x) => x, 'storage.pools');
		const message = String(warn.mock.calls[0][0]);
		expect(message).toContain('storage.pools');
		expect(message).toContain('"tank"');
		expect(message).toContain('Fix the data source');
	});

	test('does not warn when there is no collision', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		uniqueKeys([1, 2, 3], (x) => x, 'test.quiet');
		expect(warn).not.toHaveBeenCalled();
	});
});
