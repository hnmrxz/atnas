/** Toast notification store */

import { getSessionGeneration, registerSessionReset } from './client';
import { isOutcomeUnknown } from './rpc';

type ToastType = 'success' | 'error' | 'info';

export interface ToastLink {
	/** In-app route to open, e.g. `/operations`. */
	href: string;
	/** Translated, self-contained action label ("View on Operations"). */
	label: string;
}

export interface Toast {
	id: number;
	type: ToastType;
	message: string;
	/** Optional navigable follow-up rendered inside the toast. */
	link?: ToastLink;
}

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

/** Number of in-flight withToast operations */
let _busy = $state(0);

/** True when any withToast operation is in progress */
export function isBusy(): boolean {
	return _busy > 0;
}

/** Wrap an async RPC call with automatic error toast and busy tracking */
export async function withToast<T>(
	fn: () => Promise<T>,
	successMsg?: string
): Promise<T | undefined> {
	const generation = getSessionGeneration();
	_busy++;
	try {
		const result = await fn();
		if (successMsg && generation === getSessionGeneration()) success(successMsg);
		return result;
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : typeof e === 'object' && e !== null && 'message' in e ? String((e as { message: unknown }).message) : String(e);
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
