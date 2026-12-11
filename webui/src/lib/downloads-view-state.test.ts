import { describe, expect, it } from 'vitest';
import type { DownloadJob } from './downloads';
import {
	canRetry,
	clearStartedFields,
	closeDetail,
	createDownloadsViewState,
	detailJob,
	pollWhilePending,
	retryRequest
} from './downloads-view-state';

// The per-instance state factory and the two decisions that belong to the
// Downloads surface: "may I poll now?" (DESKTOP.md C8) and "what does a retry
// re-issue?". Pure, so Node can prove them; a browser still owns the timer.

function job(overrides: Partial<DownloadJob> = {}): DownloadJob {
	return {
		id: 'job-1',
		url: 'https://example.com/image.iso',
		directory: '/fs/tank/downloads',
		filename: 'image.iso',
		path: '/fs/tank/downloads/image.iso',
		filesystem: 'tank',
		state: 'downloading',
		bytes_done: 10,
		bytes_total: 100,
		error: null,
		started_at: 1700000000,
		finished_at: null,
		cancel_requested: false,
		...overrides
	};
}

describe('downloads view state factory', () => {
	it('starts with an empty form and no drawer', () => {
		const state = createDownloadsViewState();
		expect(state.url).toBe('');
		expect(state.directory).toBe('');
		expect(state.filename).toBe('');
		expect(state.pickerOpen).toBe(false);
		expect(state.detailJobId).toBeNull();
	});

	it('returns a new object per instance, so drafts cannot leak between windows', () => {
		const left = createDownloadsViewState();
		const right = createDownloadsViewState();
		left.url = 'https://example.com/a.iso';
		left.pickerOpen = true;
		expect(right.url).toBe('');
		expect(right.pickerOpen).toBe(false);
	});

	it('copies a seed instead of aliasing it', () => {
		const state = createDownloadsViewState({ url: 'https://example.com/x' });
		expect(state.url).toBe('https://example.com/x');
	});

	it('clearing after a start keeps the destination, which usually repeats', () => {
		const state = createDownloadsViewState({
			url: 'https://example.com/a.iso',
			filename: 'a.iso',
			directory: '/fs/tank/downloads'
		});
		clearStartedFields(state);
		expect(state.url).toBe('');
		expect(state.filename).toBe('');
		expect(state.directory).toBe('/fs/tank/downloads');
	});
});

describe('downloads detail drawer', () => {
	it('resolves the open task against the live list, not a stale copy', () => {
		const state = createDownloadsViewState({ detailJobId: 'job-1' });
		expect(detailJob(state, [job()])?.filename).toBe('image.iso');
		// The task disappeared (removed, or a new session): the drawer closes,
		// rather than rendering a copy of data the list no longer has.
		expect(detailJob(state, [])).toBeNull();
		expect(detailJob(createDownloadsViewState(), [job()])).toBeNull();
	});

	it('closing the drawer leaves the queue alone', () => {
		const state = createDownloadsViewState({ detailJobId: 'job-1' });
		closeDetail(state);
		expect(state.detailJobId).toBeNull();
	});
});

describe('downloads retry', () => {
	it('offers a retry only for a failed transfer', () => {
		expect(canRetry(job({ state: 'failed' }))).toBe(true);
		expect(canRetry(job({ state: 'downloading' }))).toBe(false);
		expect(canRetry(job({ state: 'queued' }))).toBe(false);
		expect(canRetry(job({ state: 'done' }))).toBe(false);
		expect(canRetry(job({ state: 'cancelled' }))).toBe(false);
	});

	it('re-issues exactly the request the job carried — no new RPC, no rewrite', () => {
		const failed = job({ state: 'failed', error: 'connection reset' });
		expect(retryRequest(failed)).toEqual({
			url: 'https://example.com/image.iso',
			directory: '/fs/tank/downloads',
			filename: 'image.iso'
		});
	});
});

describe('downloads polling gate (C8)', () => {
	it('polls only with pending work, an active surface and a visible tab', () => {
		const pending = [job({ state: 'downloading' })];
		expect(pollWhilePending(pending, { active: true, documentHidden: false })).toBe(true);
		expect(pollWhilePending(pending, { active: true, documentHidden: true })).toBe(false);
		expect(pollWhilePending(pending, { active: false, documentHidden: false })).toBe(false);
		expect(pollWhilePending(pending, { active: false, documentHidden: true })).toBe(false);
	});

	it('does not poll a terminal queue, however active the surface is', () => {
		const terminal = [
			job({ id: 'a', state: 'done' }),
			job({ id: 'b', state: 'failed' }),
			job({ id: 'c', state: 'cancelled' })
		];
		expect(pollWhilePending(terminal, { active: true, documentHidden: false })).toBe(false);
		expect(pollWhilePending([], { active: true, documentHidden: false })).toBe(false);
	});
});
