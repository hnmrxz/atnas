/**
 * The app centre's read side for deploy jobs (`jobs.list`, kind prefix `apps.`).
 *
 * Why a module instead of inline logic in the view: the rules are small but easy
 * to get subtly wrong — which states mean "still going", which mean "tell the
 * operator something", and which job belongs to which app. All of it is pure, so
 * it is unit-tested here rather than only exercised through a browser gate.
 *
 * Contract source: `router/jobs.rs` on the engine side. Jobs are machine-wide
 * (owner `None`) for app deploys, so every session sees them, and the registry is
 * in memory — an empty list means "nothing ran recently", never "nothing is
 * deployed". The view must never present absence as a state.
 */

/** `router/apps.rs` records every deploy as `<kind>` starting with this prefix. */
export const DEPLOY_KIND_PREFIX = 'apps.';

export type DeployState = 'running' | 'succeeded' | 'refused' | 'failed' | 'cancelled';

export interface DeployJob {
	id: string;
	kind: string;
	target: string;
	state: DeployState;
	/** Unix seconds. */
	started_at: number;
	finished_at?: number | null;
	error?: string | null;
}

const DEPLOY_KINDS = new Set([
	'apps.install',
	'apps.update',
	'apps.remove',
	'apps.template.install',
	'apps.template.update'
]);

/** True for a job this panel should render. */
export function isDeployJob(job: { kind?: string | null }): boolean {
	return typeof job.kind === 'string' && DEPLOY_KINDS.has(job.kind);
}

/** Keeps registry order (engine returns newest first); drops everything else. */
export function deployOnly<T extends { kind?: string | null }>(jobs: readonly T[]): T[] {
	return jobs.filter(isDeployJob);
}

export function isRunning(job: { state?: string | null }): boolean {
	return job.state === 'running';
}

export function isFailure(job: { state?: string | null }): boolean {
	return job.state === 'failed' || job.state === 'refused';
}

/**
 * The action word shown in the row. Deriving it from `kind` keeps the engine
 * contract as the single source of vocabulary; the view only translates.
 */
export function actionOf(kind: string): 'install' | 'update' | 'remove' | 'unknown' {
	if (kind.endsWith('template.install') || kind === 'apps.install') return 'install';
	if (kind.endsWith('template.update') || kind === 'apps.update') return 'update';
	if (kind === 'apps.remove') return 'remove';
	return 'unknown';
}

/** The most recent job for one app name, or null when it never ran. */
export function latestFor<T extends { target?: string | null }>(
	jobs: readonly T[],
	target: string
): T | null {
	for (const job of jobs) if (job.target === target) return job;
	return null;
}

export interface DeploySummary {
	running: number;
	failed: number;
	/** Newest failure, for a one-line strip. */
	latestFailed: DeployJob | null;
	/** True when the panel should keep polling. */
	poll: boolean;
}

/**
 * One pass over the list for the strip. `poll` is true while anything is
 * running: a strip that keeps polling an idle engine is a battery bug, and one
 * that stops polling mid-deploy shows a stale "running" forever.
 */
export function summarize<T extends DeployJob>(jobs: readonly T[]): DeploySummary {
	let running = 0;
	let failed = 0;
	let latestFailed: DeployJob | null = null;
	for (const job of jobs) {
		if (isRunning(job)) running += 1;
		if (isFailure(job)) {
			failed += 1;
			if (!latestFailed) latestFailed = job;
		}
	}
	return { running, failed, latestFailed, poll: running > 0 };
}

/** Errors are engine prose and can be long; the strip shows one line. */
export function shortError(error: string | null | undefined, max = 160): string {
	if (!error) return '';
	const oneLine = error.replace(/\s+/g, ' ').trim();
	return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`;
}
