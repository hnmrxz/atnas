/**
 * Operation-transition announcements for screen readers.
 *
 * The shell polls `system.status` every 20s and the Operations page polls
 * `system.operations.list` every 4s. Announcing the list on every poll would
 * interrupt the operator over and over, so the only thing that reaches the live
 * region is a *transition*: a key appeared, a running key became idle, or a
 * running key disappeared. Two identical consecutive polls produce `[]`.
 *
 * All functions here are pure: the caller keeps the previous snapshot and feeds
 * the result into one polite live region. Formatting is separate so the diff can
 * be tested without a locale.
 */

import type { ActiveOperation, Operation } from './types';
import { operationKey, operationKindLabel } from './operations';
import { t } from './i18n/i18n.svelte';

/** The minimum a poll needs to expose for transition detection. */
export interface OperationStateSnapshot {
	/** `operationKey(...)` of the operation. */
	key: string;
	/** Engine kind enum ("scrub", "copygc", ...), not a translated label. */
	kind: string;
	fs: string;
	/**
	 * Engine state. `undefined` means "present and therefore active", which is
	 * what the shell's `ActiveOperation` list conveys by only listing live work.
	 */
	state?: string | null;
	/** Outcome of the last completed run, when the endpoint exposes it. */
	last_outcome?: string | null;
}

export type OperationTransitionType = 'started' | 'finished' | 'failed';

export interface OperationTransition {
	type: OperationTransitionType;
	key: string;
	kind: string;
	fs: string;
}

const ACTIVE_STATES = new Set(['running', 'active']);
const FAILED_OUTCOMES = new Set(['failed', 'failed_corrected', 'failed_uncorrected']);

function isActive(state: string | null | undefined): boolean {
	// The shell list only contains work that is currently happening, so a missing
	// state is active. The Operations page always sends a real state.
	return state == null || ACTIVE_STATES.has(state);
}

function isFailure(outcome: string | null | undefined): boolean {
	return outcome != null && FAILED_OUTCOMES.has(outcome);
}

/** Map the shell's live-operation list to comparable snapshots. */
export function activeOperationSnapshots(
	operations: readonly ActiveOperation[]
): OperationStateSnapshot[] {
	return operations.map((operation) => ({
		key: operationKey(operation.kind, operation.fs, operation.target),
		kind: operation.kind,
		fs: operation.fs
	}));
}

/** Map the Operations page's full list to comparable snapshots. */
export function operationSnapshots(operations: readonly Operation[]): OperationStateSnapshot[] {
	return operations.map((operation) => ({
		key: operationKey(operation.kind, operation.fs, operation.target),
		kind: operation.kind,
		fs: operation.fs,
		state: operation.state,
		last_outcome: operation.last_outcome
	}));
}

/**
 * Transitions between two polls, in a deterministic order: new/state changes in
 * `next` order, then vanished operations in `previous` order.
 *
 * `previous === null` is the first load and is always silent: the operator did
 * not witness those operations starting, so announcing them would be a lie.
 */
export function diffOperationSnapshots(
	previous: readonly OperationStateSnapshot[] | null,
	next: readonly OperationStateSnapshot[]
): OperationTransition[] {
	if (previous === null) return [];

	const previousByKey = new Map(previous.map((operation) => [operation.key, operation]));
	const nextByKey = new Map(next.map((operation) => [operation.key, operation]));
	const changes: OperationTransition[] = [];

	for (const operation of next) {
		const before = previousByKey.get(operation.key);
		if (!before) {
			if (isActive(operation.state)) {
				changes.push(transition('started', operation));
			}
			continue;
		}
		if (isActive(before.state) && operation.state === 'idle') {
			changes.push(transition(isFailure(operation.last_outcome) ? 'failed' : 'finished', operation));
		} else if (before.state === 'idle' && isActive(operation.state)) {
			// A scrub normally exists while idle, so "start" is idle -> running
			// rather than a new key.
			changes.push(transition('started', operation));
		}
	}

	for (const operation of previous) {
		if (nextByKey.has(operation.key)) continue;
		// Only a running operation disappearing counts as finished; an idle row
		// being removed from the list (e.g. a scrub target no longer present) is
		// not a completion.
		if (isActive(operation.state)) {
			changes.push(transition('finished', operation));
		}
	}

	return changes;
}

function transition(type: OperationTransitionType, operation: OperationStateSnapshot): OperationTransition {
	return { type, key: operation.key, kind: operation.kind, fs: operation.fs };
}

const TRANSITION_KEYS: Record<OperationTransitionType, string> = {
	started: 'a11y.operationStarted',
	finished: 'a11y.operationFinished',
	failed: 'a11y.operationFailed'
};

/**
 * Build the single string handed to the live region. One batch of transitions
 * becomes one announcement joined by a locale separator, so a poll that both
 * starts and finishes work still speaks once.
 */
export function formatOperationTransitions(transitions: readonly OperationTransition[]): string {
	if (transitions.length === 0) return '';
	const separator = t('a11y.announcementSeparator');
	return transitions
		.map((change) =>
			t(TRANSITION_KEYS[change.type], {
				kind: operationKindLabel(change.kind),
				fs: change.fs
			})
		)
		.join(separator);
}
