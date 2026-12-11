/**
 * Per-instance UI state for the application centre (DESKTOP.md R2 C4/C8).
 *
 * Why this module exists at all: `AppsView` runs in TWO places — as the `/apps`
 * route and inside a desktop window. Every piece of state a window must not
 * share with another window (selection, search, the gallery's category, which
 * wizard step is open) therefore has to be OWNED BY AN INSTANCE, not by a module
 * singleton. The factory below is that instance: two calls produce two objects
 * with no shared mutable data, which `apps-view-state.test.ts` asserts by
 * mutating one and reading the other.
 *
 * Deliberately plain data + plain functions, not a class with methods and not a
 * `$state` rune module:
 *
 *   - vitest runs in Node with no DOM and no Svelte compiler for `.ts` files, so
 *     the interesting parts of the state machine have to be testable without
 *     runes. `createAppsViewState()` returns an ordinary object; the view wraps
 *     it once in `$state(...)`, which deep-proxies plain objects and arrays, and
 *     mutations from here become reactive there.
 *   - the transitions are pure functions of (state, facts) so "which step comes
 *     next" is decided in one place, not by the markup.
 *
 * What is NOT in here: anything that talks to the engine, anything that needs a
 * DOM node, and any i18n lookup that would need the Svelte store. The wizard
 * labels are returned as catalog KEYS; the view translates them.
 */
import type { AppInitial } from './components/desktop/context';

/** How an app is being created or edited in the wizard. */
export type InstallSource = 'template' | 'image' | 'compose';

/**
 * The four steps of the install wizard.
 *
 * `source` exists only in install mode: editing an existing app has nothing to
 * choose. Opening the wizard from a gallery card counts as "source = template
 * already chosen", so it starts at `configure` — the gallery IS the source
 * picker in that flow, and re-showing a source step would ask the operator to
 * pick a template they just clicked.
 */
export type WizardStep = 'source' | 'configure' | 'review' | 'progress';

export type WizardMode = 'install' | 'edit';

/**
 * `running` while the engine call / deploy stream is in flight. `done` and
 * `error` are terminal for the progress step: the footer swaps to Close.
 */
export type WizardPhase = 'idle' | 'running' | 'done' | 'error';

export interface WizardState {
	open: boolean;
	mode: WizardMode;
	source: InstallSource;
	step: WizardStep;
	/** The template picked in the gallery or the source step; null until then. */
	templateId: string | null;
	phase: WizardPhase;
}

/**
 * Which of the view's two surfaces is showing.
 *
 * The catalogue (installed strip + template gallery) is the default, because a
 * desktop application opens on what you can DO. The engine-wide surfaces —
 * Docker status details, appdata relocation, networks, registry logins, compose
 * startup order — moved here instead of being deleted: they are real
 * capabilities, and stacking them under the gallery is what made the old page
 * read as an admin form rather than an app centre.
 */
export type AppsViewTab = 'catalogue' | 'runtime';

/** Everything the view remembers per instance. */
export interface AppsViewState {
	/** Which surface is showing. */
	tab: AppsViewTab;
	/** Installed-app search box (the gallery has its own). */
	search: string;
	/** Template-gallery category chip: `all` or a category id. */
	category: string;
	/** App whose detail drawer is open; null = closed. */
	selectedApp: string | null;
	/** App name a reveal request should scroll to, consumed once by the view. */
	scrollTo: string | null;
	wizard: WizardState;
}

/** A wizard that is closed and at its initial position. */
export function emptyWizard(): WizardState {
	return {
		open: false,
		mode: 'install',
		source: 'template',
		step: 'source',
		templateId: null,
		phase: 'idle'
	};
}

/**
 * A fresh, independent view state.
 *
 * `initial` only seeds the *selection*, never the form: the app/template a deep
 * link names is opened by the view once its data has loaded (the RPC is async,
 * so the module cannot resolve it here).
 */
export function createAppsViewState(initial: AppInitial = {}): AppsViewState {
	const app = (initial.app ?? '').trim();
	return {
		tab: 'catalogue',
		search: '',
		category: 'all',
		selectedApp: app || null,
		scrollTo: null,
		wizard: emptyWizard()
	};
}

// ── Wizard: open / close ────────────────────────────────────────────────────

export interface OpenWizardOptions {
	mode?: WizardMode;
	source?: InstallSource;
	/** Preselected template (gallery click or `?template=` deep link). */
	templateId?: string | null;
}

/**
 * Open the wizard, normalising the entry point into (mode, source, step).
 *
 * The three entry points and what they mean:
 *   - "Install" button            → install, source not chosen yet, step `source`
 *   - a gallery card              → install, source `template`, step `configure`
 *   - the drawer's Edit action    → edit, source `image`/`compose`, step `configure`
 */
export function openWizard(state: AppsViewState, options: OpenWizardOptions = {}): void {
	const mode = options.mode ?? 'install';
	const source = options.source ?? 'template';
	const templateId = (options.templateId ?? '').trim() || null;
	const startAtConfigure = mode === 'edit' || templateId !== null;
	state.wizard = {
		open: true,
		mode,
		source,
		templateId,
		// `progress` is never an entry point: it is reached by submitting.
		step: startAtConfigure ? 'configure' : 'source',
		phase: 'idle'
	};
}

/** Close the wizard and forget everything about it, including the template. */
export function closeWizard(state: AppsViewState): void {
	state.wizard = emptyWizard();
}

/** The template the wizard is configuring, if any — normalised, trimmed. */
export function wizardTemplateId(wizard: WizardState): string | null {
	const id = (wizard.templateId ?? '').trim();
	return id === '' ? null : id;
}

// ── Wizard: the step machine ────────────────────────────────────────────────

/**
 * The ordered steps for this wizard instance.
 *
 * A function of `mode` only — never of the current step or of whether a template
 * is picked. If the list could change mid-flight, selecting a template in the
 * source step would renumber the steps under the operator's feet (the current
 * step would fall out of the list and `wizardStepIndex` would return -1).
 */
export function wizardSteps(wizard: WizardState): WizardStep[] {
	return wizard.mode === 'edit'
		? ['configure', 'review', 'progress']
		: ['source', 'configure', 'review', 'progress'];
}

/** 0-based position of the current step; -1 only if the state is inconsistent. */
export function wizardStepIndex(wizard: WizardState): number {
	return wizardSteps(wizard).indexOf(wizard.step);
}

/** True when the current step is the last one that accepts input. */
export function wizardIsAtReview(wizard: WizardState): boolean {
	return wizard.step === 'review';
}

/**
 * Advance one step. Returns false when the next step would be `progress`:
 * `progress` is entered by SUBMITTING (`wizardStartProgress`), not by pressing
 * Continue, so "next" deliberately stops at `review`. That keeps the single
 * write of `phase: 'running'` in one function and means the markup cannot
 * advance past the form by accident.
 */
export function wizardNext(wizard: WizardState): boolean {
	const steps = wizardSteps(wizard);
	const index = steps.indexOf(wizard.step);
	if (index < 0 || index >= steps.length - 1) return false;
	const next = steps[index + 1];
	if (next === 'progress') return false;
	wizard.step = next;
	return true;
}

/**
 * Go back one step. Refused while the engine call is running: the deploy stream
 * cannot be cancelled from here, so letting the operator leave the progress step
 * would hide a running install behind a closed-looking wizard.
 */
export function wizardBack(wizard: WizardState): boolean {
	if (wizard.phase === 'running') return false;
	const steps = wizardSteps(wizard);
	const index = steps.indexOf(wizard.step);
	if (index <= 0) return false;
	wizard.step = steps[index - 1];
	return true;
}

/**
 * What the wizard knows at this instant, computed by the view from its forms.
 *
 * Passed in rather than stored on the state so the state module stays free of
 * form rules (and of the template library): the view already derives
 * `templateFormValid`, the port-conflict list and so on.
 */
export interface WizardFacts {
	/** A usable source is chosen: an image name, compose text, or a template. */
	sourceChosen: boolean;
	/** The configure step's own validation passes. */
	formValid: boolean;
	/** The review step may submit right now (not already running, no blockers). */
	submittable: boolean;
}

/** May the primary footer button move past the current step? */
export function wizardCanAdvance(wizard: WizardState, facts: WizardFacts): boolean {
	switch (wizard.step) {
		case 'source':
			return facts.sourceChosen;
		case 'configure':
			return facts.formValid;
		case 'review':
			return facts.submittable;
		default:
			return false;
	}
}

/** Enter the progress step (the submit handler calls this exactly once). */
export function wizardStartProgress(wizard: WizardState): void {
	wizard.step = 'progress';
	wizard.phase = 'running';
}

/** The engine answered: success or a named failure. */
export function wizardFinish(wizard: WizardState, ok: boolean): void {
	wizard.phase = ok ? 'done' : 'error';
}

/** True while the wizard must refuse to close (a deploy is in flight). */
export function wizardBusy(wizard: WizardState): boolean {
	return wizard.phase === 'running';
}

/** Catalog key for a step's short label (chip / breadcrumb). */
export function wizardStepLabelKey(step: WizardStep): string {
	switch (step) {
		case 'source':
			return 'apps.wizard.stepSource';
		case 'configure':
			return 'apps.wizard.stepConfigure';
		case 'review':
			return 'apps.wizard.stepReview';
		default:
			return 'apps.wizard.stepInstall';
	}
}

// ── Installed-app strip (the gallery's pinned rows) ─────────────────────────

export interface InstalledStrip {
	/** Every installed app, name-ascending — what the strip renders. */
	all: string[];
	/** The subset matching the search box, name-ascending. */
	shown: string[];
	/** How many apps exist, regardless of the search. */
	total: number;
}

/**
 * The pinned "installed" rows above the catalogue.
 *
 * Two filters that must not be confused: the strip narrows with the search box
 * but the CATALOGUE never does. A store that queued apps out of view behind a
 * filter would hide the thing the operator came to manage; a search that returns
 * nothing has to say "nothing matches", not render an empty shelf.
 *
 * Sorted by name so the strip does not reshuffle when a container restarts —
 * `apps.list` order is Docker's, which changes on recreate.
 */
export function installedStrip(
	apps: readonly { name: string }[],
	query = ''
): InstalledStrip {
	const names = (apps ?? [])
		.map((app) => (app?.name ?? '').trim())
		.filter((name) => name !== '')
		.sort((a, b) => a.localeCompare(b));
	const needle = (query ?? '').trim().toLowerCase();
	const shown = needle === '' ? names : names.filter((name) => name.toLowerCase().includes(needle));
	return { all: names, shown, total: names.length };
}

// ── Deploy stream: the progress log ─────────────────────────────────────────

/**
 * Docker's pull/run output interleaves progress lines that only differ by the
 * percentage of the same layer (`abcdef123456 Downloading 42%`). Appending every
 * one of them turns the progress pane into thousands of rows, so a line that
 * continues the previous line's action on the same layer REPLACES it.
 *
 * Kept as a pure function (and tested) because the deploy stream itself needs a
 * WebSocket and a live engine; the interesting part — "is this the same layer's
 * next tick?" — does not.
 */
const PROGRESS_LINE_RE =
	/^[0-9a-f]{12}\s+(Extracting|Downloading|Waiting|Verifying Checksum|Download complete)\b/;

/** Append `line`, replacing the previous row when it is the same layer's tick. */
export function mergeDeployLine(log: readonly string[], line: string): string[] {
	const prev = log.length > 0 ? log[log.length - 1] : '';
	const prevMatch = prev.match(PROGRESS_LINE_RE);
	const nextMatch = line.match(PROGRESS_LINE_RE);
	if (
		prevMatch &&
		nextMatch &&
		prev.slice(0, 12) === line.slice(0, 12) &&
		prevMatch[1] === nextMatch[1]
	) {
		return [...log.slice(0, -1), line];
	}
	return [...log, line];
}

// ── Identity and data locations ─────────────────────────────────────────────

/**
 * DOM id for an installed app's card, used for scroll-to-app.
 *
 * App names are validated by the engine (`[a-z0-9][a-z0-9_-]{0,62}`), but this
 * is also fed from deep links, i.e. from input a caller does not control, so
 * everything outside that alphabet is replaced rather than trusted. The prefix
 * keeps a name like `files` from colliding with a page element id.
 */
export function appCardId(name: string): string {
	const safe = (name ?? '').replace(/[^a-zA-Z0-9_-]/g, '-');
	return `installed-app-${safe}`;
}

/** A bind mount as `apps.config` reports it. */
export interface AppVolumeFact {
	host_path?: string | null;
	mount_path?: string | null;
}

/**
 * The host paths an app's data actually lives at, as far as the engine proves.
 *
 * `apps.config` reports the bind sources for a simple app; those are the paths
 * the deploy mapped, so they are the honest answer to "where does my data live"
 * and to "what survives an uninstall". A blank `host_path` is a Docker-managed
 * volume (the engine auto-creates the directory), so it names no location and is
 * skipped rather than guessed at.
 *
 * For a compose stack the client has only the compose TEXT, and parsing YAML in
 * the browser to answer this would be a second implementation of the engine's
 * validator; the caller says so instead of guessing (see the uninstall copy).
 */
export function dataLocations(volumes: readonly AppVolumeFact[] | null | undefined): string[] {
	const out: string[] = [];
	for (const volume of volumes ?? []) {
		const host = (volume?.host_path ?? '').trim();
		if (host === '' || out.includes(host)) continue;
		out.push(host);
	}
	return out;
}

/**
 * One place to name, for the uninstall prompt: the appdata root the appliance
 * exposes as `/appdata`, so "data stays on disk" points somewhere real even when
 * the stack's own bind sources are unknown to the client.
 */
export function appdataLocation(appdataPath: string | null | undefined): string | null {
	const path = (appdataPath ?? '').trim();
	return path === '' ? null : path;
}
