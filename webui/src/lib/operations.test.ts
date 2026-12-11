import { beforeEach, describe, expect, test } from 'vitest';
import { i18n } from '$lib/i18n/i18n.svelte';
import { operationDetail, operationKey, operationKindLabel } from './operations';
import type { Operation } from './types';

// The detail line is locale-dependent, so pin the locale rather than inherit
// whatever another test file left in the singleton (see I18N.md §4.4).
beforeEach(() => {
	i18n.set('en');
});

function scrub(overrides: Partial<Operation> = {}): Operation {
	return {
		kind: 'scrub',
		fs: 'first',
		state: 'idle',
		detail: 'Last run clean',
		control: 'start',
		...overrides,
	};
}

/**
 * Chinese duration words come from `Intl.DurationFormat`, which the declared
 * toolchain (Node 22, see `atnas/ENVIRONMENT.md`) does not ship; without it
 * `format.ts` falls back to the ASCII compact shape on purpose. Pin whichever
 * of the two the runtime can actually produce, exactly like
 * `format.i18n.test.ts` does, so the line is asserted in CI instead of skipped.
 */
const HAS_DURATION_FORMAT =
	typeof (Intl as unknown as { DurationFormat?: unknown }).DurationFormat === 'function';

function zhDuration(localized: string, fallback: string): string {
	return HAS_DURATION_FORMAT ? localized : fallback;
}

describe('operation identity and labels', () => {
	test('keys distinguish kind, filesystem and target', () => {
		expect(operationKey('scrub', 'pool')).toBe('scrub:pool:');
		expect(operationKey('evacuate', 'pool', 'dev-a')).toBe('evacuate:pool:dev-a');
		expect(operationKey('evacuate', 'pool', 'dev-b')).not.toBe(operationKey('evacuate', 'pool', 'dev-a'));
		expect(operationKey('scrub', 'pool', 'dev-a')).not.toBe(operationKey('evacuate', 'pool', 'dev-a'));
	});

	test('translates known kinds and passes unknown wire values through', () => {
		expect(operationKindLabel('scrub')).toBe('Scrub');
		expect(operationKindLabel('copygc')).toBe('Copygc');
		expect(operationKindLabel('future-kind')).toBe('future-kind');
	});

	test('uses the Chinese kind labels when that locale is selected', () => {
		i18n.set('zh-CN');
		expect(operationKindLabel('evacuate')).toBe('数据疏散');
		expect(operationKindLabel('remove')).toBe('移除设备');
	});
});

describe('operation details', () => {
	test('shows scrub age, outcome, and duration', () => {
		expect(operationDetail(scrub({
			last_run_at: 1_000,
			last_duration_secs: 7_260,
			last_outcome: 'ok',
		}), 1_000 + 3 * 86400)).toBe('Last run 3d ago · clean · took 2h 1m');
	});

	test('distinguishes corrected and uncorrected scrub outcomes', () => {
		expect(operationDetail(scrub({
			last_run_at: 1_000,
			last_outcome: 'corrected',
		}), 1_060)).toBe('Last run 1m ago · corrected errors');
		expect(operationDetail(scrub({
			last_run_at: 1_000,
			last_outcome: 'uncorrected',
		}), 1_060)).toBe('Last run 1m ago · found uncorrected errors');
		expect(operationDetail(scrub({
			last_run_at: 1_000,
			last_outcome: 'failed_uncorrected',
		}), 1_060)).toBe('Last run 1m ago · failed with uncorrected errors');
	});

	test('preserves live and non-scrub details', () => {
		expect(operationDetail(scrub({ state: 'running', detail: '42%' }), 2_000)).toBe('42%');
		expect(operationDetail({
			kind: 'reconcile', fs: 'first', state: 'idle', detail: 'Enabled', control: 'pause',
		}, 2_000)).toBe('Enabled');
	});

	test('falls back for old responses without structured history', () => {
		expect(operationDetail(scrub(), 2_000)).toBe('Last run clean');
	});

	test('shows a zero-second duration', () => {
		expect(operationDetail(scrub({
			last_run_at: 1_000,
			last_duration_secs: 0,
			last_outcome: 'ok',
		}), 1_000)).toBe('Last run 0s ago · clean · took 0s');
	});
});

describe('operation details in Chinese', () => {
	test('translates the whole line, including age, outcome and duration', () => {
		i18n.set('zh-CN');
		expect(operationDetail(scrub({
			last_run_at: 1_000,
			last_duration_secs: 7_260,
			last_outcome: 'ok',
		}), 1_000 + 3 * 86400)).toBe(
			`上次运行 3 天前 · 无错误 · 耗时 ${zhDuration('2小时1分钟', '2h 1m')}`
		);
		expect(operationDetail(scrub({
			last_run_at: 1_000,
			last_outcome: 'failed_corrected',
		}), 1_060)).toBe('上次运行 1 分钟前 · 失败（已纠正错误）');
		expect(operationDetail(scrub({
			last_run_at: 1_000,
			last_duration_secs: 45,
			last_outcome: 'cancelled',
		}), 1_000)).toBe(`上次运行 0 秒前 · 已取消 · 耗时 ${zhDuration('45秒', '45s')}`);
	});

	test('still passes engine-supplied detail through untranslated', () => {
		// "42%" is server data, and a missing structured history means `detail`
		// already carries the engine's own sentence - not UI copy to localize.
		i18n.set('zh-CN');
		expect(operationDetail(scrub({ state: 'running', detail: '42%' }), 2_000)).toBe('42%');
		expect(operationDetail(scrub(), 2_000)).toBe('Last run clean');
	});

	test('keeps the last_outcome enum values English on the wire', () => {
		// The labels are translated, but the operation object itself is untouched:
		// the enum is what the engine sends and what callers compare against.
		i18n.set('zh-CN');
		const op = scrub({ last_run_at: 1_000, last_outcome: 'corrected' });
		operationDetail(op, 1_060);
		expect(op.last_outcome).toBe('corrected');
	});

	test('is recomputed per call rather than frozen at import time', () => {
		const op = scrub({ last_run_at: 1_000, last_outcome: 'ok' });
		const english = operationDetail(op, 1_060);
		i18n.set('zh-CN');
		const chinese = operationDetail(op, 1_060);
		expect(english).toBe('Last run 1m ago · clean');
		expect(chinese).toBe('上次运行 1 分钟前 · 无错误');
	});
});
