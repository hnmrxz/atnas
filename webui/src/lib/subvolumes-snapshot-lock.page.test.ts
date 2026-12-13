import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Structural gate for the snapshot lock (WORM) UI on `/subvolumes`.
//
// This is deliberately NOT a behaviour test: the delete button, the dialog and
// the badge are glue over three RPCs whose semantics are already pinned down by
// `engine/atnas-engine/src/router/snapshot_lock.rs` (19 unit tests) and by
// `apply_locks` in `snapshot_policy.rs`. What a reviewer cannot see from a
// screenshot is whether the glue is wired to the right method, whether the
// disabled state follows the *active* flag rather than the presence of a record,
// whether the expiry is shown instead of a generic "locked" word, and whether
// every translation it renders exists in both locales. Those are the assertions.

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, 'src', ...path.split('/')), 'utf8');

const PAGE = read('routes/subvolumes/+page.svelte');
const STORAGE = read('lib/i18n/catalogs/storage.ts');
const SNAPSHOTS_PAGE = read('routes/snapshots/+page.svelte');
const SNAPSHOTS_CATALOG = read('lib/i18n/catalogs/snapshots.ts');

const LOCK_KEYS = [...PAGE.matchAll(/i18n\.t\('(subvolumes\.snapshotLock\.[a-zA-Z.]+)'/g)].map(
	(match) => match[1]
);

describe('snapshot lock UI on /subvolumes', () => {
	it('calls all three lock methods, and only those', () => {
		expect(PAGE).toContain("'snapshot.lock.list'");
		expect(PAGE).toContain("'snapshot.lock.set'");
		expect(PAGE).toContain("'snapshot.lock.release'");
		// No fourth lock verb crept in (e.g. a client-side "unlock anyway").
		expect(PAGE).not.toContain("'snapshot.lock.delete'");
		expect(PAGE).not.toContain("'snapshot.lock.force'");
	});

	it('disables delete on an *active* lock and not merely on a record', () => {
		// An expired lock still has a record (so it can be released) but blocks
		// nothing — the whole point of `active`. Binding the button to the
		// record's existence would make an expired lock keep looking enforced.
		expect(PAGE).toContain('disabled={lock?.active === true}');
	});

	it('shows the expiry instant rather than a bare "locked" label', () => {
		expect(PAGE).toMatch(/new Date\(lock\.locked_until \* 1000\)/);
		expect(PAGE).toContain('formatLockUntil(lock)');
	});

	it('reloads the lock list after a set or a release', () => {
		const reloads = PAGE.split('await loadSnapshotLocks()').length - 1;
		expect(reloads).toBeGreaterThanOrEqual(3); // initial load + set + release
	});

	it('renders every lock key it uses in both locales', () => {
		expect(LOCK_KEYS.length).toBeGreaterThan(5);
		for (const key of new Set(LOCK_KEYS)) {
			const seen = STORAGE.split(`'${key}':`).length - 1;
			expect(seen, `${key} must exist exactly twice (en + zh)`).toBe(2);
		}
	});

	it('collects the inputs in the page dialog rather than a browser prompt', () => {
		// `prompt()` cannot show a validation error in place, and the engine
		// rejects three of the inputs a lock can carry (past instant, shortening,
		// out-of-range days) — so the error has to render where the form is.
		expect(PAGE).toContain('open={lockTarget !== null}');
		expect(PAGE).toContain('id="snapshot-lock-days"');
		expect(PAGE).toContain('id="snapshot-lock-reason"');
		expect(PAGE).toContain("role=\"alert\"");
	});
});

describe('snapshot lock visibility on /snapshots (the retention page)', () => {
	// The retention page is where a policy is configured, so it is where "this
	// one will not be deleted" has to be visible — otherwise the preview quietly
	// omitting a snapshot is the only clue.
	it('reads the locks in the same refresh as the snapshots and the policies', () => {
		expect(SNAPSHOTS_PAGE).toContain("'snapshot.lock.list'");
		expect(SNAPSHOTS_PAGE).toMatch(
			/Promise\.all\(\[\s*loadSnapshots\(\),\s*loadPolicies\(\),\s*loadLocks\(\)\s*\]\)/
		);
	});

	it('marks a snapshot only while the lock is active', () => {
		expect(SNAPSHOTS_PAGE).toContain('{@const lock = lockFor(entry)}');
		expect(SNAPSHOTS_PAGE).toContain('{#if lock?.active}');
		// The badge names the expiry; a bare "locked" would not say for how long.
		expect(SNAPSHOTS_PAGE).toMatch(/formatDateTime\(lock\.locked_until \* 1000\)/);
	});

	it('translates the badge in both locales', () => {
		expect(SNAPSHOTS_CATALOG.split("'snapshots.lockedUntil':").length - 1).toBe(2);
	});
});
