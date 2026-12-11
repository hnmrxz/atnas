/**
 * How each section of the Settings page stores an edit — the decision table,
 * and the one state machine behind the "saved" confirmation.
 *
 * The page used to mix two save models inside one section: three controls in
 * "Date & Time" wrote `system.settings.update` the moment they changed, while
 * the timezone select right next to them waited for an Apply button. Nothing
 * told the operator which was which, so an edit was either assumed saved (and
 * lost) or applied twice by pressing a Save that was not needed
 * (UI-BENCHMARK §7.2/7.3).
 *
 * The rules this file encodes, so they can be reviewed and tested instead of
 * being inferred from 2 000 lines of markup:
 *
 *   R1  A section carries exactly one model. `instant` and `deferred` never
 *       mix in the same section.
 *   R2  `instant` is for a control whose every selectable value is already a
 *       complete, valid setting: a toggle, a segmented choice, a select over a
 *       fixed list. `deferred` is for free text and multi-field forms, where
 *       an intermediate state is partial and committing it would be wrong.
 *   R3  A `deferred` section commits through explicit buttons — exactly one per
 *       form — and nothing in it persists merely because a control changed.
 *   R4  Creating, removing, joining, testing or capturing is an OPERATION, not
 *       a save. It keeps its own verb and its own button (and its own confirm
 *       where destructive), and is exempt from R1–R3 because it does not edit
 *       a setting that could be half-typed.
 *
 * The table is the reviewable record; `settingsSaveModel.test.ts` checks it
 * against the page's real markup and against the set of engine calls the page
 * makes (so a save-model refactor cannot smuggle in an RPC change).
 */

export type SaveModel =
	/** Every control stores its value on change; the section shows a saved state. */
	| 'instant'
	/** Controls stage a value; exactly one explicit button commits the section. */
	| 'deferred'
	/** Displays data only; nothing in it writes. */
	| 'read-only'
	/** No editable setting at all — buttons run one-shot operations. */
	| 'actions';

/**
 * How an instant section tells the operator that a change stuck.
 *
 * `inline-saved`   a "Saved" indicator next to the control (or its group).
 * `toast`          the existing success toast is the confirmation (used where
 *                  there is no save button in the section, so nothing is
 *                  ambiguous, and every mutation already toasts).
 * `visible-effect` a purely local view preference whose effect is on screen
 *                  immediately (language, logo, navigation style).
 */
export type InstantConfirmation = 'inline-saved' | 'toast' | 'visible-effect';

export interface SettingsSectionSpec {
	/** Matches the `data-settings-section` attribute in `+page.svelte`. */
	id: string;
	/** i18n key of the heading the operator sees; null when a child component owns it. */
	headingKey: string | null;
	model: SaveModel;
	/** Where an edit ends up. Documentation for review, not a call site. */
	persists: string | null;
	/** Set only for `instant` sections; null otherwise (see R3/R4). */
	confirmation: InstantConfirmation | null;
	/** Function names wired to the section's explicit commit buttons (R3). */
	commit: readonly string[];
	/**
	 * Where those buttons live. `component` means the section renders a child
	 * component that owns its own commit control (so the page's markup cannot be
	 * checked for it); the names above are then documentation.
	 */
	commitOwner: 'page' | 'component';
	/** R4 operations exposed in the section, with the verb the operator sees. */
	operations: readonly string[];
}

/**
 * Every editable (or explicitly non-editable) region of the page, in document
 * order. A region without an entry here fails `settingsSaveModel.test.ts`, so a
 * new section has to be classified before it can ship.
 */
export const SETTINGS_SECTIONS: readonly SettingsSectionSpec[] = [
	{
		id: 'webui-listeners',
		headingKey: null, // heading lives in WebuiListeners.svelte
		model: 'deferred',
		persists: 'system.webui.update',
		confirmation: null,
		commit: ['apply'], // "Apply ports" lives in WebuiListeners.svelte
		commitOwner: 'component',
		operations: ['confirm ports', 'roll back ports']
	},
	{
		id: 'general.system',
		headingKey: 'settings.system.title',
		model: 'deferred',
		persists: 'system.settings.update{hostname}',
		confirmation: null,
		commit: ['saveHostname'],
		commitOwner: 'page',
		operations: []
	},
	{
		id: 'general.datetime',
		headingKey: 'settings.dateTime',
		// Was mixed: clock format / temperature unit / SMART poll saved on change,
		// timezone waited for Apply. Unified on `instant` — each control is a
		// complete value from a fixed list, so there is no partial state to lose.
		model: 'instant',
		persists: 'system.settings.update{clock_24h|temp_unit|smart_poll_minutes|timezone}',
		confirmation: 'inline-saved',
		commit: [],
		commitOwner: 'page',
		operations: []
	},
	{
		id: 'general.motd',
		headingKey: 'settings.motd.title',
		model: 'deferred',
		persists: 'system.settings.update{dashboard_motd}',
		confirmation: null,
		commit: ['saveDashboardMotd'],
		commitOwner: 'page',
		operations: []
	},
	{
		id: 'general.custom',
		headingKey: 'settings.custom.title',
		model: 'read-only',
		persists: null,
		confirmation: null,
		commit: [],
		commitOwner: 'page',
		operations: []
	},
	{
		id: 'general.log',
		headingKey: 'settings.log.title',
		model: 'deferred',
		persists: 'system.log.set_level{filter}',
		confirmation: null,
		commit: ['applyLogLevel'],
		commitOwner: 'page',
		operations: []
	},
	{
		id: 'general.telemetry',
		headingKey: 'settings.telemetry.title',
		model: 'instant',
		persists: 'system.settings.update{telemetry_enabled}',
		confirmation: 'inline-saved',
		commit: [],
		commitOwner: 'page',
		operations: ['telemetry.send']
	},
	{
		id: 'general.appearance',
		headingKey: 'settings.appearance',
		model: 'instant',
		persists: 'browser-local: i18n locale + uiPrefs (no engine call)',
		confirmation: 'visible-effect',
		commit: [],
		commitOwner: 'page',
		operations: []
	},
	{
		id: 'directory',
		headingKey: 'settings.directory.title',
		model: 'deferred',
		persists: 'domain.join | domain.leave | dc.provision',
		confirmation: null,
		commit: ['domainJoinGuarded', 'dcProvisionGuarded', 'domainLeaveConfirmed'],
		commitOwner: 'page',
		operations: ['join domain', 'leave domain', 'host a new domain']
	},
	{
		id: 'network.interfaces',
		headingKey: 'settings.network.interfaces',
		model: 'deferred',
		persists: 'system.network.update',
		confirmation: null,
		commit: ['saveInterfaceConfig'],
		commitOwner: 'page',
		operations: ['remove saved config for an absent device']
	},
	{
		id: 'network.advanced',
		headingKey: 'settings.network.advanced',
		model: 'deferred',
		persists: 'system.network.update',
		confirmation: null,
		commit: ['createBond', 'createVlan'], // bridge creation lives in BridgeCreator.svelte
		commitOwner: 'page',
		operations: ['create bond', 'create bridge', 'create VLAN', 'remove bond/bridge/VLAN']
	},
	{
		id: 'notifications',
		headingKey: 'settings.notif.title',
		model: 'instant',
		persists: 'notifications.config.update',
		confirmation: 'toast',
		commit: [],
		commitOwner: 'page',
		// The add form is a create operation: its fields are staged until the
		// channel exists, then the whole config is written. There is no Save
		// button anywhere in the section, so no save model is being mixed.
		operations: ['add channel', 'test channel', 'remove channel', 'enable/disable channel']
	},
	{
		// Delivery history: the evidence half of the Notifications tab. It shows
		// what the engine already sent and writes nothing, so it is read-only by
		// construction. Refreshing re-reads it; the per-channel "Test" button is
		// an operation of the `notifications` section above, not a setting here.
		id: 'notifications.history',
		headingKey: 'settings.notif.history.title',
		model: 'read-only',
		persists: null,
		confirmation: null,
		commit: [],
		commitOwner: 'page',
		operations: []
	},
	{
		id: 'tuning.diagnostics',
		headingKey: null, // headings live in PerformanceDiagnostics.svelte
		model: 'actions',
		persists: 'system.diagnostics.capture | report | clear',
		confirmation: null,
		commit: [],
		commitOwner: 'component',
		operations: ['start/stop capture', 'preview report', 'clear history', 'download report']
	},
	{
		id: 'tuning',
		headingKey: 'settings.tuning.vmWriteback',
		model: 'deferred',
		persists: 'system.tuning.update',
		confirmation: null,
		commit: ['saveTuning'],
		commitOwner: 'page',
		operations: []
	},
	{
		id: 'metrics',
		headingKey: 'settings.metrics.title',
		model: 'read-only',
		persists: null,
		confirmation: null,
		commit: [],
		commitOwner: 'page',
		operations: []
	}
];

export function sectionSpec(id: string): SettingsSectionSpec | undefined {
	return SETTINGS_SECTIONS.find((s) => s.id === id);
}

export function sectionModel(id: string): SaveModel | undefined {
	return sectionSpec(id)?.model;
}

export function isInstantSection(id: string): boolean {
	return sectionModel(id) === 'instant';
}

export function confirmationOf(id: string): InstantConfirmation | null {
	return sectionSpec(id)?.confirmation ?? null;
}

/** How long a successful instant save keeps saying "Saved" before it fades. */
export const SAVE_CONFIRMATION_MS = 4000;

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export interface SaveTrackerState {
	status: SaveStatus;
	/**
	 * Sequence number of the most recent attempt for this control. A response
	 * that comes back after a newer attempt has started (an operator toggling
	 * twice quickly, or a slow link) is stale: applying its outcome would tell
	 * the operator "Saved" for a value that was overwritten a moment ago.
	 */
	attempt: number;
}

export const initialSaveState: SaveTrackerState = { status: 'idle', attempt: 0 };

export function startAttempt(state: SaveTrackerState): SaveTrackerState {
	return { status: 'saving', attempt: state.attempt + 1 };
}

export function finishAttempt(
	state: SaveTrackerState,
	attempt: number,
	stored: boolean
): SaveTrackerState {
	if (attempt !== state.attempt) return state;
	return { status: stored ? 'saved' : 'error', attempt: state.attempt };
}

/**
 * Fade a stale "Saved" back to idle. The attempt guard is what lets the page
 * arm one timer per save without clearing the timers of newer saves; an error
 * is deliberately left on screen until the next attempt, because "not saved"
 * is information the operator still needs a moment later.
 */
export function resetAttempt(state: SaveTrackerState, attempt: number): SaveTrackerState {
	if (attempt !== state.attempt) return state;
	return { status: state.status === 'saved' ? 'idle' : state.status, attempt: state.attempt };
}

/** i18n key for the indicator label; empty for `idle` (nothing is rendered). */
export function saveStatusLabelKey(status: SaveStatus): string {
	switch (status) {
		case 'saving':
			// Reuses the translation the rest of the page already shows for Save
			// buttons, so "Saving…" cannot drift between the two.
			return 'settings.saving';
		case 'saved':
			return 'settings.save.saved';
		case 'error':
			return 'settings.save.error';
		default:
			return '';
	}
}
