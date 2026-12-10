// Browser-globals stubs for vitest's node environment.
//
// rpc.ts and theme.svelte.ts both touch `localStorage` at module-import time.
// Vitest's node env provides a partial localStorage without getItem, so the
// import would throw before any test runs. We back it with a real Map so
// theme tests can verify persistence too.
const store = new Map<string, string>();
globalThis.localStorage = {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => {
		store.set(k, v);
	},
	removeItem: (k: string) => {
		store.delete(k);
	},
	clear: () => {
		store.clear();
	},
	key: (i: number) => Array.from(store.keys())[i] ?? null,
	get length() {
		return store.size;
	}
};
// Tests must not depend on the host machine's language.
// Node exposes navigator.language from the OS, and on a Chinese Windows box that
// is "zh-CN" - which makes i18n.init() pick Chinese and turns every assertion on
// an English label into a failure that only reproduces on Chinese machines.
// Pinning it here keeps the suite deterministic everywhere; tests that want a
// specific locale set it explicitly with i18n.set(...).
Object.defineProperty(globalThis, 'navigator', {
	value: { language: 'en-US', languages: ['en-US'] },
	configurable: true,
	writable: true
});
