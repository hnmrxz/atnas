import { beforeEach, describe, expect, it } from 'vitest';
import {
	ACTIVE_POLL_MS,
	canCancel,
	canRemove,
	downloadPercent,
	isActive,
	isCancelling,
	isTerminalState,
	progressLabel,
	progressValueText,
	sortedJobs,
	stateBadgeVariant,
	stateLabelKey,
	shouldKeepPolling,
	type DownloadJob,
	type DownloadState
} from './downloads';
import { catalogs } from './i18n/catalogs';
import { i18n } from './i18n/i18n.svelte';

// Pure-logic tests for the download queue view model. No DOM, no RPC, no
// network: the state machine and the progress arithmetic are what break.

const STATES: DownloadState[] = ['queued', 'downloading', 'done', 'failed', 'cancelled'];
const TERMINAL = new Set<DownloadState>(['done', 'failed', 'cancelled']);

/** A translator that renders `key|param=value,…` so a test can assert exactly
 *  which key and parameters were used without asserting English copy. */
function fakeTranslator(): (key: string, params?: Record<string, string | number>) => string {
	return (key, params) => {
		if (!params) return key;
		const rendered = Object.entries(params)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([name, value]) => `${name}=${value}`)
			.join(',');
		return `${key}|${rendered}`;
	};
}

function job(overrides: Partial<DownloadJob> = {}): DownloadJob {
	return {
		id: 'job-1',
		url: 'https://example.com/movie.iso',
		directory: '/fs/tank/downloads',
		filename: 'movie.iso',
		path: '/fs/tank/downloads/movie.iso',
		filesystem: 'tank',
		state: 'queued',
		bytes_done: 0,
		bytes_total: null,
		error: null,
		started_at: 100,
		finished_at: null,
		cancel_requested: false,
		...overrides
	};
}

beforeEach(() => {
	i18n.set('en');
});

describe('download states', () => {
	it('classifies exactly done, failed and cancelled as terminal', () => {
		for (const state of STATES) {
			expect(isTerminalState(state), state).toBe(TERMINAL.has(state));
		}
	});

	it('offers cancel exactly while the engine would accept it', () => {
		// Mirrors `DownloadManager::cancel`, which refuses a finished job.
		for (const state of STATES) {
			expect(canCancel({ state }), state).toBe(!TERMINAL.has(state));
		}
	});

	it('offers remove only once the job cannot change any more', () => {
		// Mirrors `DownloadManager::remove`, which refuses a queued or running job.
		for (const state of STATES) {
			expect(canRemove({ state }), state).toBe(TERMINAL.has(state));
		}
	});

	it('never offers both actions at once', () => {
		for (const state of STATES) {
			expect(canCancel({ state }) && canRemove({ state }), state).toBe(false);
		}
	});

	it('counts a job as active until it is terminal', () => {
		for (const state of STATES) {
			expect(isActive({ state }), state).toBe(!TERMINAL.has(state));
		}
	});

	it('maps every state to a catalog key that exists in both locales', () => {
		for (const state of STATES) {
			const key = stateLabelKey(state);
			expect(key, state).toBe(`downloads.state.${state}`);
			expect(catalogs.en[key], `en ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key]).not.toBe(catalogs.en[key]);
		}
	});

	it('uses a quiet badge for a cancellation and a loud one for a failure', () => {
		expect(stateBadgeVariant('failed')).toBe('destructive');
		expect(stateBadgeVariant('cancelled')).toBe('outline');
		expect(stateBadgeVariant('downloading')).toBe('default');
		expect(stateBadgeVariant('done')).toBe('secondary');
		expect(stateBadgeVariant('queued')).toBe('outline');
	});

	it('shows the winding-down hint only for a cancelling transfer', () => {
		expect(isCancelling({ state: 'downloading', cancel_requested: true })).toBe(true);
		expect(isCancelling({ state: 'downloading', cancel_requested: false })).toBe(false);
		expect(isCancelling({ state: 'queued', cancel_requested: true })).toBe(false);
		expect(isCancelling({ state: 'done', cancel_requested: false })).toBe(false);
	});
});

describe('progress', () => {
	it('is indeterminate when the origin sent no usable Content-Length', () => {
		expect(downloadPercent({ bytes_done: 10, bytes_total: null })).toBeNull();
		expect(downloadPercent({ bytes_done: 10, bytes_total: 0 })).toBeNull();
		expect(downloadPercent({ bytes_done: 10, bytes_total: -1 })).toBeNull();
		expect(downloadPercent({ bytes_done: 10, bytes_total: Number.NaN })).toBeNull();
	});

	it('reports a clamped percentage', () => {
		expect(downloadPercent({ bytes_done: 0, bytes_total: 1000 })).toBe(0);
		expect(downloadPercent({ bytes_done: 250, bytes_total: 1000 })).toBe(25);
		expect(downloadPercent({ bytes_done: 1000, bytes_total: 1000 })).toBe(100);
		// A body larger than its declared length must not draw a bar past the end.
		expect(downloadPercent({ bytes_done: 1200, bytes_total: 1000 })).toBe(100);
	});

	it('names the file in the bar label', () => {
		expect(progressLabel({ filename: 'movie.iso' }, fakeTranslator())).toBe(
			'downloads.progressLabel|name=movie.iso'
		);
	});

	it('says how much is done and how much is left when the total is known', () => {
		const text = progressValueText(
			{ bytes_done: 512, bytes_total: 1024 },
			fakeTranslator(),
			(bytes) => `${bytes}B`
		);
		expect(text).toBe('downloads.progressKnown|done=512B,percent=50,total=1024B');
	});

	it('says only what is known when the total is unknown', () => {
		const text = progressValueText(
			{ bytes_done: 512, bytes_total: null },
			fakeTranslator(),
			(bytes) => `${bytes}B`
		);
		expect(text).toBe('downloads.progressUnknown|done=512B');
	});

	it('has a real translation for both progress sentences', () => {
		for (const key of ['downloads.progressKnown', 'downloads.progressUnknown', 'downloads.progressLabel']) {
			expect(catalogs.en[key], key).toBeTruthy();
			expect(catalogs['zh-CN'][key], key).toBeTruthy();
			expect(catalogs['zh-CN'][key]).not.toBe(catalogs.en[key]);
		}
	});
});

describe('ordering and polling', () => {
	it('lists the newest job first', () => {
		const oldest = job({ id: 'a', started_at: 100 });
		const middle = job({ id: 'b', started_at: 200 });
		const newest = job({ id: 'c', started_at: 300 });
		expect(sortedJobs([middle, oldest, newest]).map((entry) => entry.id)).toEqual(['c', 'b', 'a']);
	});

	it('keeps engine order for equal timestamps instead of shuffling', () => {
		const first = job({ id: 'a', started_at: 100 });
		const second = job({ id: 'b', started_at: 100 });
		expect(sortedJobs([first, second]).map((entry) => entry.id)).toEqual(['a', 'b']);
		expect(sortedJobs([second, first]).map((entry) => entry.id)).toEqual(['b', 'a']);
	});

	it('does not mutate the array it was given', () => {
		const jobs = [job({ id: 'a', started_at: 100 }), job({ id: 'b', started_at: 200 })];
		sortedJobs(jobs);
		expect(jobs.map((entry) => entry.id)).toEqual(['a', 'b']);
	});

	it('polls only while something is in flight', () => {
		expect(shouldKeepPolling([])).toBe(false);
		expect(shouldKeepPolling([job({ state: 'done' }), job({ state: 'failed' })])).toBe(false);
		expect(shouldKeepPolling([job({ state: 'done' }), job({ state: 'queued' })])).toBe(true);
		expect(shouldKeepPolling([job({ state: 'downloading' })])).toBe(true);
	});

	it('polls every few seconds, not in a hot loop', () => {
		expect(ACTIVE_POLL_MS).toBeGreaterThanOrEqual(1000);
		expect(ACTIVE_POLL_MS).toBeLessThanOrEqual(10_000);
	});
});
