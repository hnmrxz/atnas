/**
 * First-run guidance — the state model behind the dashboard checklist and the
 * full-page setup wizard (`/welcome`).
 *
 * A new install used to open onto empty widgets and pages that said "no shares"
 * with no hint about what to do first. The checklist answers that, but only from
 * REAL state: every step below is derived from data the WebUI already fetches.
 * There is no "tour" and no fake progress.
 *
 * The two surfaces deliberately share ONE definition of "set up": the three
 * checklist facts below (`filesystem`, `share`, `backup`). The wizard's
 * appearance rule (`setupAppears`) calls `firstRunComplete(firstRunSteps(...))`
 * rather than inventing its own notion of a configured box.
 *
 * The wizard differs from the checklist in one respect: it must not reappear on
 * every login, and that cannot live in localStorage (a different browser would
 * show it again). Its completion / skip / resume step are persisted server-side
 * under the single settings key `setup_wizard` (`system.settings.*`). The
 * checklist's dismissal stays in localStorage exactly as before — see
 * `readFirstRunDismissed` at the bottom.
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

import type { UserRole } from './types';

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

/** The page that performs a checklist step, so callers need not duplicate hrefs. */
export function firstRunHref(id: FirstRunStepId): string {
	return FIRST_RUN_HREFS[id];
}

// ─────────────────────────────────────────────────────────────────────────────
// Setup wizard (/welcome)
//
// The wizard is an ORDERED pass over the same box, not a second definition of
// "set up". Every step below derives its state from an RPC the WebUI already
// calls; the only state the wizard itself owns is "did the operator finish,
// skip, or leave at step N", and that lives in server settings (a different
// browser must see the same answer).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Settings key for the wizard's own state. It is a single, narrow field on the
 * existing `system.settings.*` document — not a settings subsystem. `null`
 * (the field exists but is empty) means "never completed or skipped", which is
 * what a fresh install reports.
 */
export const SETUP_WIZARD_SETTINGS_KEY = 'setup_wizard';

/**
 * The one piece of the wizard's admin step that no read-only RPC exposes:
 * whether the engine flagged THIS session's own account as still using a
 * default password. The shell knows it from the WebSocket auth result and
 * provides it through context; everything else the step reads via `auth.me`.
 */
export interface SetupSessionContext {
	mustChangePassword: boolean;
	username: string | null;
}

export const SETUP_SESSION_CONTEXT = Symbol('setup-session');

export type SetupStepId = 'welcome' | 'admin' | 'network' | 'storage' | 'access' | 'finish';

/** Order matters: it is the order the wizard presents. */
export const SETUP_STEP_IDS: readonly SetupStepId[] = [
	'welcome',
	'admin',
	'network',
	'storage',
	'access',
	'finish'
];

/** Persisted server-side via `system.settings.update`. */
export interface SetupWizardState {
	completed: boolean;
	skipped: boolean;
	/** Step to resume at; `null` starts at the beginning. */
	step: SetupStepId | null;
	/**
	 * Steps the operator explicitly skipped, in wizard order. Kept with the
	 * rest of the state so the Finish summary still says "you skipped this"
	 * after a resume, rather than silently forgetting it.
	 */
	skippedSteps: SetupStepId[];
}

/**
 * `SetupWizardState` plus whether the engine even has the key. An engine that
 * predates it must NEVER auto-open the wizard: the completion could not be
 * written back, so it would reappear on every login.
 */
export interface SetupPersistence extends SetupWizardState {
	supported: boolean;
}

/** A never-completed wizard state; `supported` follows the caller's engine. */
export function emptySetupPersistence(supported = true): SetupPersistence {
	return {
		supported,
		completed: false,
		skipped: false,
		step: null,
		skippedSteps: []
	};
}

export interface SetupSshStatus {
	enabled: boolean;
	running: boolean;
}

export interface SetupTlsStatus {
	acmeEnabled: boolean;
	domain: string | null;
}

export interface SetupRemoteAccessStatus {
	enabled: boolean;
	connected: boolean;
	address: string | null;
}

/**
 * Everything a step reads. `null` means "not observed yet" for every field
 * except `scoped` / `mustChangePassword`, which are booleans from the session.
 */
export interface SetupFacts extends FirstRunFacts {
	hostname: string | null;
	role: UserRole | null;
	scoped: boolean;
	mustChangePassword: boolean;
	/** `"eth0: 192.168.1.10/24"` lines; `null` until `system.network.get` answers. */
	networkAddresses: string[] | null;
	ssh: SetupSshStatus | null;
	tls: SetupTlsStatus | null;
	remote: SetupRemoteAccessStatus | null;
}

/** A fresh, entirely unobserved snapshot — also what SSR renders. */
export function emptySetupFacts(): SetupFacts {
	return {
		hasFilesystem: null,
		hasShare: null,
		hasBackupSchedule: null,
		hostname: null,
		role: null,
		scoped: false,
		mustChangePassword: false,
		networkAddresses: null,
		ssh: null,
		tls: null,
		remote: null
	};
}

export interface SetupStep {
	id: SetupStepId;
	/** The step's real state is already satisfied; nothing has to be done here. */
	done: boolean;
	/** False when the underlying fact has not been observed yet. */
	known: boolean;
	/** Whether "Skip this step" is legitimate here. */
	skippable: boolean;
	/** Owning page for the step's action, when the wizard links out. */
	href: string | null;
}

/**
 * Access is "configured" when at least one way in besides the WebUI is live.
 * It is an optional step (skippable), so a box that only ever uses the WebUI is
 * not treated as broken.
 */
export function setupAccessConfigured(
	facts: Pick<SetupFacts, 'ssh' | 'tls' | 'remote'>
): boolean {
	return (
		facts.ssh?.running === true ||
		facts.ssh?.enabled === true ||
		facts.tls?.acmeEnabled === true ||
		facts.remote?.connected === true
	);
}

export function setupAccessKnown(facts: Pick<SetupFacts, 'ssh' | 'tls' | 'remote'>): boolean {
	return facts.ssh !== null || facts.tls !== null || facts.remote !== null;
}

/**
 * The ordered step list with each step's completion predicate evaluated against
 * REAL state. `welcome` and `network` are confirmations: they are complete once
 * the fact was observed. `finish` is never "done" — it is the action itself.
 *
 * Note that no step waits to be "visited": a box that already has a filesystem
 * reports `storage.done === true`, so the operator is never asked to create one
 * again, and the summary can be produced without walking the wizard.
 */
export function setupSteps(facts: SetupFacts): SetupStep[] {
	return [
		{
			id: 'welcome',
			done: typeof facts.hostname === 'string' && facts.hostname.trim() !== '',
			known: facts.hostname !== null,
			skippable: true,
			href: null
		},
		{
			id: 'admin',
			done: facts.role === 'admin' && !facts.scoped && !facts.mustChangePassword,
			known: facts.role !== null,
			// The account you are already signed in as is a confirmation, not an
			// optional extra: if it were not an admin, the shell would not render
			// this page. Password changes remain optional, hence skippable.
			skippable: true,
			href: '/users'
		},
		{
			id: 'network',
			done: facts.networkAddresses !== null && facts.networkAddresses.length > 0,
			known: facts.networkAddresses !== null,
			skippable: true,
			href: '/settings'
		},
		{
			id: 'storage',
			done: facts.hasFilesystem === true,
			known: facts.hasFilesystem !== null,
			skippable: true,
			href: '/filesystems'
		},
		{
			id: 'access',
			done: setupAccessConfigured(facts),
			known: setupAccessKnown(facts),
			skippable: true,
			href: '/services'
		},
		{
			id: 'finish',
			done: false,
			known: true,
			skippable: false,
			href: null
		}
	];
}

export function setupDoneCount(steps: SetupStep[]): number {
	return steps.filter((step) => step.done).length;
}

export function isSetupStepId(value: unknown): value is SetupStepId {
	return typeof value === 'string' && (SETUP_STEP_IDS as readonly string[]).includes(value);
}

/**
 * Parse the `setup_wizard` field out of a `system.settings.get` response.
 * Returns `null` when the field is absent — i.e. an engine too old to persist
 * the wizard — so callers can refuse to auto-open it (otherwise it would
 * reappear forever).
 */
export function readSetupPersistence(
	settings: Record<string, unknown> | null | undefined
): SetupPersistence | null {
	if (!settings || !Object.prototype.hasOwnProperty.call(settings, SETUP_WIZARD_SETTINGS_KEY)) {
		return null;
	}
	const raw = settings[SETUP_WIZARD_SETTINGS_KEY];
	if (raw === null || raw === undefined) {
		return emptySetupPersistence(true);
	}
	if (typeof raw !== 'object') {
		return emptySetupPersistence(true);
	}
	const record = raw as Record<string, unknown>;
	return {
		supported: true,
		completed: record.completed === true,
		skipped: record.skipped === true,
		step: isSetupStepId(record.step) ? record.step : null,
		// Unknown ids (an older/newer WebUI) are dropped rather than trusted.
		skippedSteps: Array.isArray(record.skipped_steps)
			? record.skipped_steps.filter(isSetupStepId)
			: []
	};
}

/** What the auto-open rule needs: the role and the same three checklist facts. */
export interface SetupSignals extends FirstRunFacts {
	role: UserRole | null;
}

/**
 * Should the shell send this admin to /welcome right after login?
 *
 * - completed or skipped → no (the operator escaped it).
 * - a non-admin → no; the wizard's writes need an unscoped admin.
 * - the engine cannot persist the answer → no (a never-stick wizard is worse
 *   than no wizard).
 * - otherwise only while the dashboard checklist would itself ask for setup:
 *   `checklistVisible(firstRunSteps(...))`, i.e. at least one fact observed as
 *   NOT done. An "unknown" fact cannot pull the operator out of the page; that
 *   is the same rule the checklist card uses, so the two never disagree.
 */
export function setupAppears(
	persistence: SetupPersistence | null | undefined,
	signals: SetupSignals
): boolean {
	if (!persistence || !persistence.supported) return false;
	if (persistence.completed || persistence.skipped) return false;
	if (signals.role !== 'admin') return false;
	return checklistVisible(firstRunSteps(signals), false);
}

/**
 * Which step to open at. A completed/skipped wizard starts over (that is the
 * "Run setup again" path); an unfinished one resumes where it was left.
 */
export function setupResumeIndex(
	persistence: SetupPersistence | null | undefined,
	steps: SetupStep[]
): number {
	if (!persistence || persistence.completed || persistence.skipped || !persistence.step) {
		return 0;
	}
	const index = steps.findIndex((step) => step.id === persistence.step);
	return index >= 0 ? index : 0;
}

/** Record an explicit "Skip this step"; a step is recorded at most once. */
export function setupSkipStep(
	skipped: readonly SetupStepId[],
	id: SetupStepId
): SetupStepId[] {
	return skipped.includes(id) ? [...skipped] : [...skipped, id];
}

/** The skipped steps that also exist in this list, in wizard order. */
export function setupSkippedSteps(
	steps: SetupStep[],
	skipped: readonly SetupStepId[]
): SetupStep[] {
	return steps.filter((step) => skipped.includes(step.id));
}

export function setupNextIndex(index: number, count: number): number {
	if (count <= 0) return 0;
	return Math.min(Math.max(index, 0) + 1, count - 1);
}

export function setupPreviousIndex(index: number): number {
	return Math.max(0, index - 1);
}
