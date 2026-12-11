/**
 * The Downloads view's per-INSTANCE state (DESKTOP.md R2 C4).
 *
 * The downloads page was a singleton: one mount, one set of form fields. It is
 * now a VIEW that a desktop window can host, so the fields that describe *this
 * surface* — the URL being typed, the destination, the optional file name, the
 * folder picker and which task's detail drawer is open — are built per mount by
 * `createDownloadsViewState()`. Two instances must not share a half-typed URL or
 * an open drawer.
 *
 * What stays in the component: `jobs`, the load/error flags, the role facts and
 * the poll timer. Those are engine data, host facts and an effect — not "where
 * the operator is", and the module stays data + pure functions so it can be
 * tested in Node (no DOM, no component).
 *
 * The polling gate is NOT re-implemented here: `$lib/view-lifecycle` owns the
 * C8 rule, so Downloads and every later view answer "may I poll now?" the same
 * way. What this module adds is the downloads-specific "is there anything left
 * to poll" half, restated through the existing `shouldKeepPolling()` predicate —
 * never a second copy of the state machine.
 */
import { shouldKeepPolling, type DownloadJob } from './downloads';

/** The form a new download is started from. */
export interface DownloadsViewState {
	/** The URL being typed. */
	url: string;
	/** Destination directory, `/fs`-relative, chosen with the picker or typed. */
	directory: string;
	/** Optional file name override. */
	filename: string;
	/** Is the shared PathPicker open? */
	pickerOpen: boolean;
	/** The task whose detail drawer is open (`null` = closed). */
	detailJobId: string | null;
}

export type DownloadsViewStateInit = Partial<DownloadsViewState>;

/**
 * Build the state for ONE view instance. Call it once per mount, never at module
 * scope: the returned object must not be shared between two windows.
 */
export function createDownloadsViewState(init: DownloadsViewStateInit = {}): DownloadsViewState {
	return {
		url: init.url ?? '',
		directory: init.directory ?? '',
		filename: init.filename ?? '',
		pickerOpen: init.pickerOpen ?? false,
		detailJobId: init.detailJobId ?? null
	};
}

/** What a successful start leaves behind: the form is cleared, the fields stay. */
export function clearStartedFields(state: DownloadsViewState): void {
	state.url = '';
	state.filename = '';
}

/** The job the detail drawer describes, resolved against the current list. */
export function detailJob(
	state: DownloadsViewState,
	jobs: readonly DownloadJob[]
): DownloadJob | null {
	if (state.detailJobId === null) return null;
	return jobs.find((job) => job.id === state.detailJobId) ?? null;
}

/** Close the detail drawer without touching the queue. */
export function closeDetail(state: DownloadsViewState): void {
	state.detailJobId = null;
}

/**
 * Is a job worth offering a retry for?
 *
 * `failed` only: the engine has no retry RPC, so a retry means starting the SAME
 * request again (`downloads.start` with the job's own url/directory/filename).
 * Cancelled and done jobs are terminal on purpose — "retry" there would re-queue
 * something the operator ended deliberately or already has.
 */
export function canRetry(job: Pick<DownloadJob, 'state'>): boolean {
	return job.state === 'failed';
}

/** The exact request a retry re-issues: same bytes, same destination, same name. */
export function retryRequest(job: DownloadJob): {
	url: string;
	directory: string;
	filename: string;
} {
	return { url: job.url, directory: job.directory, filename: job.filename };
}

/**
 * Should this view keep its poll timer armed right now? (C8 + "anything left?")
 *
 * Thin on purpose: the C8 half is delegated to the shared lifecycle module and
 * the queue half to the existing `shouldKeepPolling()`, so this cannot become a
 * third opinion about when a transfer is finished.
 */
export function pollWhilePending(
	jobs: readonly DownloadJob[],
	options: { active: boolean; documentHidden: boolean }
): boolean {
	return shouldKeepPolling(jobs) && options.active && !options.documentHidden;
}
