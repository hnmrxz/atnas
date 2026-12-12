/**
 * Unique keys for Svelte keyed `{#each}` blocks.
 *
 * Why this exists: Svelte throws `each_key_duplicate` when two items share a
 * key, and in a production build that throw takes the whole route down —
 * SvelteKit paints its 500 boundary and the user loses the page. An engine
 * payload is data; a duplicated id in it must not be able to blank a route.
 *
 * So the list keeps rendering, and the data bug stays visible instead of being
 * silently absorbed: the first collision per label is reported once through
 * `console.warn`, naming the label, the key and how many items collided. The
 * browser gates record that warning in `browser-console.log`, which is how a
 * duplicate becomes a fact with a name rather than a 500 with no explanation.
 *
 * The first occurrence keeps the bare key; later ones get `#1`, `#2`, … so the
 * suffix only appears in the pathological case.
 */

const reported = new Set<string>();

/** Test-only: forget which labels have already warned. */
export function resetDuplicateKeysReported(): void {
	reported.clear();
}

export interface Keyed<T> {
	/** Guaranteed unique within this call's result. */
	key: string;
	item: T;
}

export function uniqueKeys<T>(
	items: readonly T[],
	keyOf: (item: T) => string | number | null | undefined,
	label: string
): Array<Keyed<T>> {
	const seen = new Map<string, number>();
	const out: Array<Keyed<T>> = [];
	for (const item of items) {
		const base = String(keyOf(item) ?? '');
		const count = seen.get(base) ?? 0;
		seen.set(base, count + 1);
		if (count > 0 && !reported.has(label)) {
			reported.add(label);
			console.warn(
				`[list-keys] duplicate key in ${label}: ${JSON.stringify(base)} occurs ${count + 1} times so far; keys are suffixed with #n and the page keeps rendering. Fix the data source, not this warning.`
			);
		}
		out.push({ key: count === 0 ? base : `${base}#${count}`, item });
	}
	return out;
}
