/**
 * Download-manager view model — the parts of `/downloads` that are ordinary
 * logic rather than DOM.
 *
 * Kept out of the page for the same reason `files-view.ts` and
 * `operation-announcements.ts` are: this environment cannot mount a Svelte
 * component, but it can prove the state machine, the progress arithmetic and the
 * action availability, which is where the bugs would be. The page then contains
 * only markup and RPC plumbing.
 *
 * No user-facing English lives here: every label is a catalog key, and the two
 * formatters take the translator in, so a test can assert the exact key and
 * parameters instead of asserting English copy.
 */

export type DownloadState = 'queued' | 'downloading' | 'done' | 'failed' | 'cancelled';

/** One entry of `downloads.list`, exactly as the engine serializes it. */
export interface DownloadJob {
	id: string;
	url: string;
	directory: string;
	filename: string;
	path: string;
	filesystem: string;
	state: DownloadState;
	bytes_done: number;
	bytes_total: number | null;
	error: string | null;
	/** Unix seconds. */
	started_at: number;
	/** Unix seconds; null while the job is queued or downloading. */
	finished_at: number | null;
	cancel_requested: boolean;
}

export type Translator = (key: string, params?: Record<string, string | number>) => string;

const TERMINAL: readonly DownloadState[] = ['done', 'failed', 'cancelled'];

export function isTerminalState(state: DownloadState): boolean {
	return TERMINAL.includes(state);
}

/** The engine refuses to cancel a finished job; so does the button. */
export function canCancel(job: Pick<DownloadJob, 'state'>): boolean {
	return !isTerminalState(job.state);
}

/** Only a finished job can be forgotten; a running one has to be cancelled first. */
export function canRemove(job: Pick<DownloadJob, 'state'>): boolean {
	return isTerminalState(job.state);
}

export function isActive(job: Pick<DownloadJob, 'state'>): boolean {
	return !isTerminalState(job.state);
}

/** Catalog key for a job's state pill — one key per engine state, no fallback copy. */
export function stateLabelKey(state: DownloadState): string {
	return `downloads.state.${state}`;
}

/**
 * Badge variant for a state. `destructive` is reserved for a real failure;
 * `cancelled` is deliberately quiet (it is an operator decision, not an error).
 */
export function stateBadgeVariant(
	state: DownloadState
): 'default' | 'secondary' | 'destructive' | 'outline' {
	switch (state) {
		case 'downloading':
			return 'default';
		case 'done':
			return 'secondary';
		case 'failed':
			return 'destructive';
		case 'queued':
		case 'cancelled':
			return 'outline';
	}
}

/**
 * Percentage for the progress bar, or `null` when the origin sent no usable
 * `Content-Length` (the bar then renders indeterminate rather than inventing a
 * number).
 */
export function downloadPercent(
	job: Pick<DownloadJob, 'bytes_done' | 'bytes_total'>
): number | null {
	const total = job.bytes_total;
	if (total === null || !Number.isFinite(total) || total <= 0) return null;
	const percent = (job.bytes_done / total) * 100;
	return Math.max(0, Math.min(100, percent));
}

/** Human sentence for the bar's `aria-valuetext`. */
export function progressValueText(
	job: Pick<DownloadJob, 'bytes_done' | 'bytes_total'>,
	t: Translator,
	formatBytes: (bytes: number) => string
): string {
	const done = formatBytes(job.bytes_done);
	if (downloadPercent(job) === null) {
		return t('downloads.progressUnknown', { done });
	}
	return t('downloads.progressKnown', {
		done,
		total: formatBytes(job.bytes_total ?? 0),
		percent: Math.round(downloadPercent(job) ?? 0)
	});
}

/** Accessible name for the bar, naming the file it belongs to. */
export function progressLabel(job: Pick<DownloadJob, 'filename'>, t: Translator): string {
	return t('downloads.progressLabel', { name: job.filename });
}

/**
 * Newest first, so a job just started appears at the top of the list. The engine
 * returns oldest first (queue order); the UI is about what is happening now, and
 * a stable sort keeps equal timestamps in engine order.
 */
export function sortedJobs(jobs: readonly DownloadJob[]): DownloadJob[] {
	return [...jobs].sort((left, right) => {
		if (right.started_at !== left.started_at) return right.started_at - left.started_at;
		return 0;
	});
}

/** A job row can show a "cancel requested, winding down" hint. */
export function isCancelling(job: Pick<DownloadJob, 'state' | 'cancel_requested'>): boolean {
	return job.state === 'downloading' && job.cancel_requested;
}

/** How often to poll while something is in flight, in milliseconds. */
export const ACTIVE_POLL_MS = 3000;

/**
 * Whether the next poll is worth making: only while a job is queued or
 * downloading. A finished list is static until the operator acts, so polling it
 * forever would be noise on the engine for no user-visible change.
 */
export function shouldKeepPolling(jobs: readonly Pick<DownloadJob, 'state'>[]): boolean {
	return jobs.some(isActive);
}
