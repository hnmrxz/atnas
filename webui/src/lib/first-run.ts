/**
 * First-run guidance — the state model behind the dashboard checklist.
 *
 * A new install used to open onto empty widgets and pages that said "no shares"
 * with no hint about what to do first. The checklist answers that, but only from
 * REAL state: every step below is derived from data the WebUI already fetches.
 * There is no "tour", no completion flag of its own, and no fake progress.
 *
 * Data sources, by step:
 *   filesystem — `fs.list`, which the dashboard fetches unconditionally on every
 *                refresh (so this fact is always known once the page has loaded).
 *   share      — `share.{nfs,smb,iscsi,nvmeof}.list`, probed ONCE per dashboard
 *                mount and only when a filesystem exists (see
 *                `hasAnyShare` for how partial failures are treated). The
 *                dashboard has no share inventory of its own, and there is no
 *                aggregate `share.list` method in the engine.
 *   backup     — `backup.schedule.list`, already fetched by the dashboard when
 *                the schedule widget is visible; otherwise it joins the same
 *                one-shot probe instead of adding a poll.
 *
 * "Unknown" is a first-class value (`FirstRunFact = boolean | null`) because a
 * page must not claim "not done yet" about a fact it has not observed. The card
 * only renders rows it can support, and disappears when it cannot support any.
 */

/** Same `nasty:` namespace and `'1'` encoding as the other dismissible banners. */
export const FIRST_RUN_DISMISSED_KEY = 'nasty:first_run_checklist_dismissed:v1';

export type FirstRunStepId = 'filesystem' | 'share' | 'backup';

/** An observed fact, or `null` while the engine has not answered yet. */
export type FirstRunFact = boolean | null;

export interface FirstRunFacts {
	hasFilesystem: FirstRunFact;
	hasShare: FirstRunFact;
	hasBackupSchedule: FirstRunFact;
}

export interface FirstRunStep {
	id: FirstRunStepId;
	done: boolean;
	/** False when the underlying fact is still unknown; `done` is then false too. */
	known: boolean;
	/** The page that performs this step, so the row is an action, not a label. */
	href: string;
}

/**
 * Order matters: it is the order the operator has to do them in, and the card
 * highlights the first unfinished step as the one to do now.
 */
const FIRST_RUN_ORDER: readonly FirstRunStepId[] = ['filesystem', 'share', 'backup'];

const FIRST_RUN_HREFS: Record<FirstRunStepId, string> = {
	// The filesystems page opens its create wizard on `?create`.
	filesystem: '/filesystems?create',
	// `#smb` preselects the tab most home operators want; the page's own
	// empty state carries the "create a share" action.
	share: '/sharing#smb',
	backup: '/backups'
};

const FIRST_RUN_FACT: Record<FirstRunStepId, keyof FirstRunFacts> = {
	filesystem: 'hasFilesystem',
	share: 'hasShare',
	backup: 'hasBackupSchedule'
};

export function firstRunSteps(facts: FirstRunFacts): FirstRunStep[] {
	return FIRST_RUN_ORDER.map((id) => {
		const fact = facts[FIRST_RUN_FACT[id]];
		return {
			id,
			done: fact === true,
			known: fact !== null,
			href: FIRST_RUN_HREFS[id]
		};
	});
}

export function firstRunDoneCount(steps: FirstRunStep[]): number {
	return steps.filter((step) => step.done).length;
}

/** True only when every step is positively observed as done. */
export function firstRunComplete(steps: FirstRunStep[]): boolean {
	return steps.length > 0 && steps.every((step) => step.known && step.done);
}

/** The step to do next: the first one not positively observed as done. */
export function firstRunActiveStep(steps: FirstRunStep[]): FirstRunStep | null {
	return steps.find((step) => !step.done) ?? null;
}

/**
 * Whether the checklist earns screen space right now.
 *
 * Dismissed wins. After that the card shows only while at least one step is
 * known to be unfinished: a probe that failed leaves a fact unknown, and an
 * unknown fact must not keep a "you have not set this up" card on screen
 * forever. Once everything is done the card disappears on its own.
 */
export function checklistVisible(steps: FirstRunStep[], dismissed: boolean): boolean {
	if (dismissed) return false;
	return steps.some((step) => step.known && !step.done);
}

/**
 * Decide "does any share exist?" from the four per-protocol list sizes.
 *
 * `null` in the input means that protocol's list call failed. A failed call is
 * not evidence of a share, but it is not evidence of none either, so a partial
 * probe stays unknown rather than telling a configured box it has no shares.
 * Only a probe where every list answered can support "no shares yet".
 */
export function hasAnyShare(listSizes: (number | null)[]): FirstRunFact {
	if (listSizes.some((size) => size !== null && size > 0)) return true;
	if (listSizes.length === 0 || listSizes.some((size) => size === null)) return null;
	return false;
}

type ReadableStorage = Pick<Storage, 'getItem'>;
type WritableStorage = Pick<Storage, 'setItem'>;

/**
 * Dismissal is persisted exactly like the other dismissible banners in
 * `+layout.svelte` (`nasty:*` key, `'1'` value). Reading and writing are wrapped
 * because storage throws in private mode and a UI must still render.
 */
export function readFirstRunDismissed(storage: ReadableStorage | null | undefined): boolean {
	if (!storage) return false;
	try {
		return storage.getItem(FIRST_RUN_DISMISSED_KEY) === '1';
	} catch {
		return false;
	}
}

export function writeFirstRunDismissed(storage: WritableStorage | null | undefined): void {
	if (!storage) return;
	try {
		storage.setItem(FIRST_RUN_DISMISSED_KEY, '1');
	} catch {
		/* non-fatal: the card comes back on the next load */
	}
}
