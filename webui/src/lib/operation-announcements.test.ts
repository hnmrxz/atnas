import { beforeEach, describe, expect, test } from 'vitest';
import { i18n } from '$lib/i18n/i18n.svelte';
import {
	activeOperationSnapshots,
	diffOperationSnapshots,
	formatOperationTransitions,
	operationSnapshots,
	type OperationStateSnapshot
} from './operation-announcements';
import type { ActiveOperation, Operation } from './types';

beforeEach(() => {
	i18n.set('en');
});

function snapshot(overrides: Partial<OperationStateSnapshot> = {}): OperationStateSnapshot {
	return {
		key: 'scrub:pool:',
		kind: 'scrub',
		fs: 'pool',
		state: 'running',
		...overrides
	};
}

function op(overrides: Partial<Operation> = {}): Operation {
	return {
		kind: 'scrub',
		fs: 'pool',
		state: 'running',
		detail: '42%',
		control: 'cancel',
		...overrides
	};
}

function active(overrides: Partial<ActiveOperation> = {}): ActiveOperation {
	return { kind: 'scrub', fs: 'pool', detail: '42%', ...overrides };
}

describe('operation transition diff', () => {
	test('stays silent on the first poll', () => {
		expect(diffOperationSnapshots(null, [snapshot()])).toEqual([]);
	});

	test('stays silent when a poll repeats the same states', () => {
		const before = [snapshot({ state: 'running' })];
		// Progress moves between polls, but the operation has not started, finished
		// or failed again - the live region must not speak.
		const next = [snapshot({ state: 'running' })];
		expect(diffOperationSnapshots(before, next)).toEqual([]);
	});

	test('announces a newly running operation once', () => {
		const changes = diffOperationSnapshots([], [snapshot()]);
		expect(changes).toEqual([
			{ type: 'started', key: 'scrub:pool:', kind: 'scrub', fs: 'pool' }
		]);
		// The next poll with the same row is silent, which is what stops the 4s
		// Operations poll from re-announcing for the whole scrub.
		expect(diffOperationSnapshots([snapshot()], [snapshot()])).toEqual([]);
	});

	test('does not treat a new idle row as a start', () => {
		expect(diffOperationSnapshots([], [snapshot({ state: 'idle' })])).toEqual([]);
	});

	test('announces idle -> running as a start', () => {
		const changes = diffOperationSnapshots(
			[snapshot({ state: 'idle' })],
			[snapshot({ state: 'running' })]
		);
		expect(changes.map((change) => change.type)).toEqual(['started']);
	});

	test('announces running -> idle as finished', () => {
		const changes = diffOperationSnapshots(
			[snapshot({ state: 'running' })],
			[snapshot({ state: 'idle', last_outcome: 'ok' })]
		);
		expect(changes.map((change) => change.type)).toEqual(['finished']);
	});

	test('reports a failure when the completed run says it failed', () => {
		for (const outcome of ['failed', 'failed_corrected', 'failed_uncorrected']) {
			const changes = diffOperationSnapshots(
				[snapshot({ state: 'running' })],
				[snapshot({ state: 'idle', last_outcome: outcome })]
			);
			expect(changes.map((change) => change.type), outcome).toEqual(['failed']);
		}
	});

	test('a non-failure outcome finishes rather than fails', () => {
		for (const outcome of ['ok', 'corrected', 'cancelled', null]) {
			const changes = diffOperationSnapshots(
				[snapshot({ state: 'running' })],
				[snapshot({ state: 'idle', last_outcome: outcome })]
			);
			expect(changes.map((change) => change.type), String(outcome)).toEqual(['finished']);
		}
	});

	test('a running row disappearing counts as finished, an idle one does not', () => {
		expect(
			diffOperationSnapshots([snapshot({ state: 'running' })], []).map((change) => change.type)
		).toEqual(['finished']);
		expect(diffOperationSnapshots([snapshot({ state: 'idle' })], [])).toEqual([]);
	});

	test('ignores pause/resume transitions (not start, finish or failure)', () => {
		expect(
			diffOperationSnapshots(
				[snapshot({ state: 'running' })],
				[snapshot({ state: 'paused' })]
			)
		).toEqual([]);
		expect(
			diffOperationSnapshots(
				[snapshot({ state: 'paused' })],
				[snapshot({ state: 'active' })]
			)
		).toEqual([]);
	});

	test('a changed target is a different operation (finish + start)', () => {
		const changes = diffOperationSnapshots(
			[snapshot({ key: 'evacuate:pool:dev-a', kind: 'evacuate', state: 'running' })],
			[snapshot({ key: 'evacuate:pool:dev-b', kind: 'evacuate', state: 'running' })]
		);
		expect(changes.map((change) => [change.type, change.key])).toEqual([
			['started', 'evacuate:pool:dev-b'],
			['finished', 'evacuate:pool:dev-a']
		]);
	});

	test('orders starts before vanished rows, deterministically', () => {
		const changes = diffOperationSnapshots(
			[
				snapshot({ key: 'scrub:a:', fs: 'a', state: 'running' }),
				snapshot({ key: 'scrub:b:', fs: 'b', state: 'running' })
			],
			[
				snapshot({ key: 'scrub:c:', fs: 'c', state: 'running' }),
				snapshot({ key: 'scrub:d:', fs: 'd', state: 'running' })
			]
		);
		expect(changes.map((change) => change.type)).toEqual([
			'started',
			'started',
			'finished',
			'finished'
		]);
	});
});

describe('shell active-operation snapshots', () => {
	test('treats the shell list as live work (missing state means active)', () => {
		const before = activeOperationSnapshots([active()]);
		expect(diffOperationSnapshots(null, before)).toEqual([]);
		// Same live operation on the next poll: silence.
		expect(diffOperationSnapshots(before, activeOperationSnapshots([active()]))).toEqual([]);
		// It leaves the live list: finished.
		expect(diffOperationSnapshots(before, activeOperationSnapshots([])).map((c) => c.type)).toEqual([
			'finished'
		]);
	});

	test('progress-only changes are silent', () => {
		// The shell list carries `detail`/`progress_percent`; neither is part of a
		// snapshot, so a scrub advancing from 10% to 40% does not speak.
		const before = activeOperationSnapshots([
			active({ detail: '10%', progress_percent: 10 })
		]);
		const next = activeOperationSnapshots([
			active({ detail: '40%', progress_percent: 40 })
		]);
		expect(diffOperationSnapshots(before, next)).toEqual([]);
	});

	test('keeps the filesystem and target in the key', () => {
		const snapshots = activeOperationSnapshots([
			active({ kind: 'evacuate', target: 'dev-a' })
		]);
		expect(snapshots[0].key).toBe('evacuate:pool:dev-a');
	});
});

describe('Operations page snapshots', () => {
	test('carries state and outcome through', () => {
		expect(operationSnapshots([op({ state: 'paused', last_outcome: 'failed' })])).toEqual([
			{
				key: 'scrub:pool:',
				kind: 'scrub',
				fs: 'pool',
				state: 'paused',
				last_outcome: 'failed'
			}
		]);
	});
});

describe('announcement formatting', () => {
	test('formats one transition as a spoken sentence with a translated kind', () => {
		expect(
			formatOperationTransitions([{ type: 'started', key: 'k', kind: 'copygc', fs: 'tank' }])
		).toBe('Operation started: Copygc on tank');
	});

	test('formats failures explicitly', () => {
		expect(
			formatOperationTransitions([{ type: 'failed', key: 'k', kind: 'scrub', fs: 'tank' }])
		).toBe('Operation failed: Scrub on tank');
	});

	test('joins a multi-transition poll into one announcement', () => {
		expect(
			formatOperationTransitions([
				{ type: 'started', key: 'a', kind: 'scrub', fs: 'tank' },
				{ type: 'finished', key: 'b', kind: 'evacuate', fs: 'backup' }
			])
		).toBe('Operation started: Scrub on tank; Operation finished: Evacuate on backup');
	});

	test('is empty when nothing changed', () => {
		expect(formatOperationTransitions([])).toBe('');
	});

	test('uses full-width punctuation and translated labels in Chinese', () => {
		i18n.set('zh-CN');
		expect(
			formatOperationTransitions([
				{ type: 'started', key: 'a', kind: 'scrub', fs: 'tank' },
				{ type: 'failed', key: 'b', kind: 'evacuate', fs: 'backup' }
			])
		).toBe('运维操作已开始：tank 上的校验；运维操作失败：backup 上的数据疏散');
	});
});
