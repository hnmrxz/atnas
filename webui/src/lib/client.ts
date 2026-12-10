import { NastyClient } from './rpc';
import { translateRpcError } from './i18n/engineMessages';

/** Singleton RPC client shared across all pages */
let instance: NastyClient | null = null;
const sessionResetHandlers = new Set<() => void>();
let sessionGeneration = 0;

/**
 * The RPC client every page uses.
 *
 * One override, one job: when the engine rejects a call, its English literal is
 * replaced by the localized one *before* any caller sees it. Every page and the
 * toast store read `error.message` to build the string they show, so translating
 * here is the single conversion point — pages stay untouched.
 *
 * The translation is exact-literal only, so anything that is not a known engine
 * message (user data, a dynamic "filesystem not found: tank", a client-synthesized
 * "Request timed out") keeps its original text byte for byte.
 */
class EngineMessageClient extends NastyClient {
	override async call<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
		try {
			return await super.call<T>(method, params, timeoutMs);
		} catch (error) {
			throw translateRpcError(error);
		}
	}
}

export function getClient(): NastyClient {
	if (!instance) {
		const wsProto = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
		const host = typeof window !== 'undefined' ? window.location.host : 'localhost';
		instance = new EngineMessageClient(`${wsProto}//${host}/ws`);
	}
	return instance;
}

export function resetClient() {
	sessionGeneration++;
	if (instance) {
		instance.disconnect();
		instance = null;
	}
	for (const reset of sessionResetHandlers) reset();
}

export function getSessionGeneration(): number {
	return sessionGeneration;
}

/** Register state that must be cleared when the authenticated session ends. */
export function registerSessionReset(reset: () => void): () => void {
	sessionResetHandlers.add(reset);
	return () => sessionResetHandlers.delete(reset);
}
