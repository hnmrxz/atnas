import { describe, expect, test } from 'vitest';
import {
	actionOf,
	deployOnly,
	isDeployJob,
	isFailure,
	isRunning,
	latestFor,
	shortError,
	summarize,
	type DeployJob
} from './app-deploy-activity';

const job = (over: Partial<DeployJob> = {}): DeployJob => ({
	id: 'j1',
	kind: 'apps.template.install',
	target: 'jellyfin',
	state: 'running',
	started_at: 1_000,
	finished_at: null,
	error: null,
	...over
});

// Newest first, the order `jobs.list` returns.
const jobs: DeployJob[] = [
	job({ id: 'a', kind: 'apps.template.install', target: 'jellyfin', state: 'running' }),
	job({ id: 'b', kind: 'apps.remove', target: 'plex', state: 'failed', error: 'docker: no such container' }),
	job({ id: 'c', kind: 'files.copy', target: '/fs/tank/a.mkv', state: 'running' }),
	job({ id: 'd', kind: 'apps.update', target: 'gitea', state: 'succeeded' }),
	job({ id: 'e', kind: 'apps.template.update', target: 'memos', state: 'refused', error: 'template removed' })
];

describe('which jobs the app centre shows', () => {
	test('only app deploy kinds are rendered', () => {
		// Order is preserved exactly as the engine returned it (newest first);
		// the strip must not re-sort, because "newest first" is the contract.
		expect(deployOnly(jobs).map((j) => j.id)).toEqual(['a', 'b', 'd', 'e']);
	});

	test('a file copy is not an app deploy, even though it is a job', () => {
		expect(isDeployJob({ kind: 'files.copy' })).toBe(false);
		expect(isDeployJob({ kind: 'apps.install' })).toBe(true);
		expect(isDeployJob({})).toBe(false);
	});

	test('simulated and unknown kinds are ignored instead of guessed', () => {
		expect(isDeployJob({ kind: 'apps.whatever' })).toBe(false);
		expect(actionOf('apps.whatever')).toBe('unknown');
	});
});

describe('state classification', () => {
	test('running is the only state that keeps polling', () => {
		expect(isRunning({ state: 'running' })).toBe(true);
		for (const state of ['succeeded', 'refused', 'failed', 'cancelled']) {
			expect(isRunning({ state })).toBe(false);
		}
	});

	test('refused counts as a failure the operator must see', () => {
		// A refusal is a decision the engine made, not a no-op: it carries the
		// reason the deploy did not happen.
		expect(isFailure({ state: 'refused' })).toBe(true);
		expect(isFailure({ state: 'failed' })).toBe(true);
		expect(isFailure({ state: 'cancelled' })).toBe(false);
		expect(isFailure({ state: 'succeeded' })).toBe(false);
	});

	test('the action word follows the kind, including both template spellings', () => {
		expect(actionOf('apps.template.install')).toBe('install');
		expect(actionOf('apps.install')).toBe('install');
		expect(actionOf('apps.template.update')).toBe('update');
		expect(actionOf('apps.update')).toBe('update');
		expect(actionOf('apps.remove')).toBe('remove');
	});
});

describe('summary for the strip', () => {
	test('counts running and failures, newest failure first', () => {
		const summary = summarize(deployOnly(jobs));
		expect(summary.running).toBe(1);
		expect(summary.failed).toBe(2);
		expect(summary.latestFailed?.id).toBe('b');
		expect(summary.poll).toBe(true);
	});

	test('stops polling when nothing is running', () => {
		const idle = deployOnly(jobs).filter((j) => !isRunning(j));
		expect(summarize(idle).poll).toBe(false);
		expect(summarize([]).poll).toBe(false);
		expect(summarize([]).running).toBe(0);
	});

	test('a finished failure does not resurrect polling', () => {
		const onlyFailures = [job({ state: 'failed', error: 'boom' })];
		expect(summarize(onlyFailures).poll).toBe(false);
		expect(summarize(onlyFailures).failed).toBe(1);
	});
});

describe('lookup by app', () => {
	test('the newest job wins, because the list is newest first', () => {
		expect(latestFor(jobs, 'jellyfin')?.id).toBe('a');
		expect(latestFor(jobs, 'plex')?.id).toBe('b');
	});

	test('an app that never deployed returns null, not an empty job', () => {
		expect(latestFor(jobs, 'nextcloud')).toBeNull();
	});
});

describe('error text for one line', () => {
	test('collapses whitespace and ellipsises long engine prose', () => {
		const long = `${'x'.repeat(200)}\n  second line`;
		const out = shortError(long, 40);
		expect(out.length).toBeLessThanOrEqual(40);
		expect(out.endsWith('…')).toBe(true);
		expect(out).not.toContain('\n');
	});

	test('keeps short text intact and tolerates missing text', () => {
		expect(shortError('deploy_busy: apps.install is already running')).toBe(
			'deploy_busy: apps.install is already running'
		);
		expect(shortError(null)).toBe('');
		expect(shortError(undefined)).toBe('');
	});
});
