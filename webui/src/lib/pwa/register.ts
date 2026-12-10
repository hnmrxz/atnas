/**
 * Service-worker registration for the ATNAS shell.
 *
 * Kept out of `+layout.svelte` so the update handshake can be read (and
 * reasoned about) on its own, and so nothing here runs at import time.
 *
 * Registration is production-only. `vite dev` serves the worker from source
 * too, and a cache in front of a dev server turns every reload into "is this
 * the stale shell or a broken change?" — so Kit's automatic registration is
 * switched off in `vite.config.ts` and this module registers by hand, gated on
 * `import.meta.env.PROD`.
 *
 * Update strategy: **prompt, do not hijack**. A newly installed worker waits
 * (the worker never calls `skipWaiting()` on its own). The shell shows a
 * non-blocking "a new version is ready — Reload" banner; the operator's click
 * posts `SKIP_WAITING`, the worker claims the clients, and `controllerchange`
 * reloads the page exactly once. Nothing reloads under an open dialog, a
 * running terminal session or a half-typed form. The one thing this must never
 * do is let a new version sit in `waiting` forever with no way to say so, which
 * is what `onUpdateReady` exists for.
 */

/** What the shell wants to know about the worker's lifecycle. */
export interface ServiceWorkerHooks {
	/** A new version finished installing and is waiting for a reload. */
	onUpdateReady(): void;
}

/** Where `src/service-worker.ts` is emitted by the build. Scope is `/`, so no `Service-Worker-Allowed` header is needed. */
export const SERVICE_WORKER_URL = '/service-worker.js';

/** Armed only by an explicit update click, so a first install never reloads the page. */
let reloadWhenClaimed = false;
let reloaded = false;

/**
 * Register the worker (production only) and wire the update handshake.
 *
 * Resolves to the registration, or null when the worker is not applicable —
 * a dev build, a browser without service-worker support, or a registration
 * that failed. A failure must never break the shell: the app works perfectly
 * well online without a worker.
 */
export async function registerServiceWorker(
	hooks: ServiceWorkerHooks
): Promise<ServiceWorkerRegistration | null> {
	if (!import.meta.env.PROD) return null;
	if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;

	let registration: ServiceWorkerRegistration;
	try {
		registration = await navigator.serviceWorker.register(SERVICE_WORKER_URL, {
			type: 'module',
			scope: '/'
		});
	} catch (error) {
		// Browsers without module service workers (older Safari) reject the
		// `type: 'module'` registration outright. The build emits one
		// self-contained chunk with no imports, which is also valid as a classic
		// worker, so try that before giving up on offline support.
		try {
			registration = await navigator.serviceWorker.register(SERVICE_WORKER_URL, {
				scope: '/'
			});
		} catch (fallbackError) {
			console.warn(
				'[pwa] service worker registration failed; the app will run online-only',
				error,
				fallbackError
			);
			return null;
		}
	}

	navigator.serviceWorker.addEventListener('controllerchange', () => {
		if (!reloadWhenClaimed || reloaded) return;
		reloaded = true;
		location.reload();
	});

	// A page can load while a previous visit's update is already waiting (the
	// `updatefound` event fires once per install, not once per page load).
	if (registration.waiting && navigator.serviceWorker.controller) {
		hooks.onUpdateReady();
	}

	registration.addEventListener('updatefound', () => {
		const installing = registration.installing;
		if (!installing) return;
		installing.addEventListener('statechange', () => {
			// `controller` is null on the very first install: nothing is being
			// replaced, so there is nothing to announce.
			if (installing.state === 'installed' && navigator.serviceWorker.controller) {
				hooks.onUpdateReady();
			}
		});
	});

	// An appliance upgrade replaces the worker file; without this the browser
	// would notice on its own schedule (up to 24h). Cheap: a conditional GET.
	registration.update().catch(() => {
		/* offline or the engine is restarting: the next load re-checks */
	});

	return registration;
}

/**
 * Apply a waiting update: ask the worker to skip waiting, and let
 * `controllerchange` reload the page once. Falls back to a plain reload when
 * there is no waiting worker (e.g. the update was already applied).
 */
export function applyServiceWorkerUpdate(): void {
	if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
		location.reload();
		return;
	}
	reloadWhenClaimed = true;
	navigator.serviceWorker
		.getRegistration()
		.then((registration) => {
			const waiting = registration?.waiting;
			if (!waiting) {
				location.reload();
				return;
			}
			waiting.postMessage({ type: 'SKIP_WAITING' });
		})
		.catch(() => location.reload());
}
