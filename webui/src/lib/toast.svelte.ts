/** Toast notification store */

import { getSessionGeneration, registerSessionReset } from './client';
import { isOutcomeUnknown } from './rpc';
import { i18n } from './i18n/i18n.svelte';

type ToastType = 'success' | 'error' | 'info';

export interface ToastLink {
	/** In-app route to open, e.g. `/operations`. */
	href: string;
	/** Translated, self-contained action label ("View on Operations"). */
	label: string;
}

/**
 * Outcome of a toast action. The action performs a real operation (today: the
 * inverse of the undo it offers), so it must report whether that operation
 * actually happened; the toast layer turns `ok: false` into an error toast
 * instead of dismissing as though the undo worked.
 */
export type ToastActionResult =
	| { ok: true }
	| {
			ok: false;
			message: string;
			/** The request lost its reply: the action may still have happened. */
			unknown?: boolean;
			done?: number;
			total?: number;
	  };

export interface ToastAction {
	/**
	 * What the button says, already translated. Optional so the common case —
	 * "Undo" — needs no argument, and so every existing caller keeps working.
	 * A delete offers "Restore" instead, because that is what pressing it does.
	 */
	label?: string;
	/** Run the operation behind the button. Reject or resolve `ok: false` on failure. */
	run: () => Promise<ToastActionResult>;
}

export interface Toast {
	id: number;
	type: ToastType;
	message: string;
	/** Optional navigable follow-up rendered inside the toast. */
	link?: ToastLink;
	/** Optional single action button. Today the only action is undo. */
	action?: ToastAction;
	/** True while the action is running, so the button cannot be clicked twice. */
	pending?: boolean;
}

/**
 * How long an undo toast stays. Undo is an action the operator has to notice,
 * decide on, and reach; the 5s used for plain confirmations routinely expires
 * mid-read.
 *
 * This is deliberately the *same* number as `UNDO_WINDOW_MS` in lib/undo.ts: the
 * toast is the only way to reach the offer, so a toast that outlives the window
 * would advertise an undo that refuses to run, and one that dies early would
 * hide an offer that is still valid. The two live in different modules to keep
 * the import graph acyclic; `undo.test.ts` asserts they are equal so they cannot
 * drift apart.
 */
export const UNDO_TOAST_MS = 30_000;

let nextId = 0;
let toasts = $state<Toast[]>([]);

export function getToasts(): Toast[] {
	return toasts;
}

function add(type: ToastType, message: string, durationMs = 5000, link?: ToastLink) {
	const id = nextId++;
	toasts.push({ id, type, message, link });

	if (durationMs > 0) {
		setTimeout(() => dismiss(id), durationMs);
	}
}

export function dismiss(id: number) {
	toasts = toasts.filter((t) => t.id !== id);
}

export function clearToasts() {
	toasts = [];
}

export function success(message: string) {
	add('success', message);
}

export function error(message: string) {
	add('error', message, 8000);
}

export function info(message: string, link?: ToastLink) {
	// A link is an action the operator has to notice and reach; 5s routinely
	// expires while the sentence is still being read. Plain info stays at 5s.
	add('info', message, link ? 12_000 : 5000, link);
}

/**
 * Show a toast that offers to undo the action that just succeeded.
 *
 * `run` must perform the real inverse request (see lib/undo.ts for which actions
 * are reversible at all). Callers should only call this after classifying the
 * action as reversible; `undoable` itself cannot tell whether the callback is
 * honest, which is why the inventory in lib/undo.ts is the gate.
 *
 * `label` overrides the button text for the one case where "Undo" is not the
 * clearest word — a delete is undone with "Restore". It is a translated string,
 * not a key, so the toast layer stays ignorant of which page raised it.
 */
export function undoable(
	message: string,
	run: () => Promise<ToastActionResult>,
	label?: string
): number {
	const id = nextId++;
	toasts.push({ id, type: 'info', message, action: label ? { run, label } : { run } });
	setTimeout(() => dismiss(id), UNDO_TOAST_MS);
	return id;
}

/**
 * Run a toast's action, dismiss the toast, and report the outcome.
 *
 * Exported (rather than inlined in the component) so the behaviour is testable
 * without a DOM, and so a failing inverse is never swallowed: a rejected action
 * or `ok: false` becomes an error toast carrying the reason.
 */
export async function runToastAction(toast: Toast): Promise<ToastActionResult | undefined> {
	if (!toast.action || toast.pending) return undefined;
	toast.pending = true;
	const generation = getSessionGeneration();

	let result: ToastActionResult;
	try {
		result = await toast.action.run();
	} catch (e: unknown) {
		result = { ok: false, message: errorMessage(e) };
	}

	if (generation !== getSessionGeneration()) return result;
	dismiss(toast.id);
	if (result.ok) {
		success(i18n.t('undo.done'));
	} else if (result.unknown) {
		// The inverse request lost its reply. Saying "failed" would be as wrong as
		// saying "done", so tell the operator the state is unknown.
		add('info', i18n.t('undo.unknown', { detail: result.message }), 8000);
	} else if (result.total !== undefined && result.total > 1) {
		error(i18n.t('undo.partial', {
			done: result.done ?? 0,
			total: result.total,
			detail: result.message
		}));
	} else {
		error(i18n.t('undo.failed', { detail: result.message }));
	}
	return result;
}

/** Extract a human-readable message from whatever an RPC/fetch rejection carried. */
export function errorMessage(e: unknown): string {
	if (e instanceof Error) return e.message;
	if (typeof e === 'object' && e !== null && 'message' in e) return String((e as { message: unknown }).message);
	return String(e);
}

/** Number of in-flight withToast operations */
let _busy = $state(0);

/** True when any withToast operation is in progress */
export function isBusy(): boolean {
	return _busy > 0;
}

/**
 * Wrap an async RPC call with automatic error toast and busy tracking.
 *
 * Pass `undo` when the operation is in the reversible inventory: on success the
 * toast then offers an Undo button that runs it, instead of a plain
 * confirmation, so the operator can take the action back.
 */
export async function withToast<T>(
	fn: () => Promise<T>,
	successMsg?: string,
	undo?: () => Promise<ToastActionResult>
): Promise<T | undefined> {
	const generation = getSessionGeneration();
	_busy++;
	try {
		const result = await fn();
		if (generation === getSessionGeneration() && successMsg) {
			if (undo) undoable(successMsg, undo);
			else success(successMsg);
		}
		return result;
	} catch (e: unknown) {
		const msg = errorMessage(e);
		if (generation === getSessionGeneration()) {
			if (isOutcomeUnknown(e)) add('info', `${msg}. The action may still be running; check its status before retrying.`, 8000);
			else error(msg);
		}
		return undefined;
	} finally {
		if (generation === getSessionGeneration()) _busy--;
	}
}

registerSessionReset(() => {
	clearToasts();
	_busy = 0;
});
