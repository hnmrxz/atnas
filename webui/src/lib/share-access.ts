/**
 * Share access matrix — pure logic.
 *
 * Why this module is separate from the panel: a matrix is mostly decisions
 * (what a state means, which states are visually distinct, what a narrow screen
 * shows, which edits the engine can even express). Those decisions are testable
 * without a browser or an engine, so they live here and the Svelte component
 * only renders them.
 *
 * The engine is the authority on every cell (`share.access.matrix`); nothing in
 * this file re-derives access from a share record. What it does re-state is the
 * *write* surface, because a disabled button with a reason is better than a
 * click that returns "cannot be expressed".
 */

/** What a principal can do with one share. Mirrors the engine's `ShareAccess`. */
export type ShareAccess = 'read' | 'write' | 'none' | 'unknown';

/** The rule that produced a cell. Mirrors the engine's `AccessSource`. */
export type AccessSource =
	| 'valid_users'
	| 'read_only'
	| 'posix'
	| 'guest'
	| 'implicit'
	| 'disabled'
	| 'unknown';

export type PrincipalKind = 'user' | 'group' | 'domain' | 'guest';

export interface AccessCell {
	/** Share id — the column key. */
	share: string;
	share_name: string;
	access: ShareAccess;
	source: AccessSource;
	/** Engine-authored evidence, English (directive names, group names, paths). */
	reason: string;
	/** Whether the read-only WebUI portal shows this share to this principal. */
	portal: boolean;
}

export interface PrincipalRow {
	principal: string;
	kind: PrincipalKind;
	groups: string[] | null;
	cells: AccessCell[];
}

export interface ShareAccessColumn {
	id: string;
	name: string;
	path: string;
	enabled: boolean;
	read_only: boolean;
	guest_ok: boolean;
	valid_users: string[];
	forced_user: string | null;
	mode: string | null;
	path_exists: boolean | null;
}

export interface AccessModel {
	posix_acl_managed: boolean;
	per_principal_level: boolean;
	per_principal_identity: boolean;
	modelled_protocols: string[];
	unmodelled_protocols: string[];
}

export interface ShareAccessMatrix {
	principals: PrincipalRow[];
	shares: ShareAccessColumn[];
	model: AccessModel;
}

export interface ShareAccessChange {
	share_id: string;
	principal: string;
	access: ShareAccess;
	changed: boolean;
	valid_users: string[];
	forced_user_before: string | null;
	forced_user_after: string | null;
	note: string | null;
}

/** The published wire names, pinned so a rename cannot silently empty the UI. */
export const SHARE_ACCESS_STATES: readonly ShareAccess[] = ['read', 'write', 'none', 'unknown'];
export const ACCESS_SOURCES: readonly AccessSource[] = [
	'valid_users',
	'read_only',
	'posix',
	'guest',
	'implicit',
	'disabled',
	'unknown'
];

// ── Cell presentation ───────────────────────────────────────────────────────

export type CellTone = 'writable' | 'readable' | 'absent' | 'undecided';

export interface CellVisual {
	/** Language-neutral glyph drawn inside the cell ("RW" / "RO" / "" / "?"). */
	glyph: string;
	tone: CellTone;
	/** Layout classes for the cell box. Semantic tokens only. */
	className: string;
	/** i18n key naming the state, for the tooltip and the screen reader. */
	labelKey: string;
}

/**
 * Map a cell state to its visual.
 *
 * `unknown` is deliberately different from `none` on three axes at once — a
 * glyph, a dotted border and a decided-vs-undecided tone — because the one
 * message this UI must never send is "we know you cannot reach this" when the
 * truth is "we do not know". Colour alone would not survive a greyscale screen
 * or a colour-blind operator.
 */
export function cellVisual(access: ShareAccess): CellVisual {
	switch (access) {
		case 'write':
			return {
				glyph: 'RW',
				tone: 'writable',
				className: 'border-solid border-primary/45 bg-primary/15 text-foreground',
				labelKey: 'sharing.access.state.write'
			};
		case 'read':
			return {
				glyph: 'RO',
				tone: 'readable',
				className: 'border-solid border-border bg-secondary text-secondary-foreground',
				labelKey: 'sharing.access.state.read'
			};
		case 'none':
			return {
				glyph: '',
				tone: 'absent',
				className: 'border-dashed border-border/60 bg-transparent text-muted-foreground',
				labelKey: 'sharing.access.state.none'
			};
		case 'unknown':
			return {
				glyph: '?',
				tone: 'undecided',
				className:
					'border-2 border-dotted border-foreground/50 bg-muted font-semibold text-foreground',
				labelKey: 'sharing.access.state.unknown'
			};
	}
}

/** i18n key for the rule that decided a cell. */
export function sourceLabelKey(source: AccessSource): string {
	switch (source) {
		case 'valid_users':
			return 'sharing.access.source.validUsers';
		case 'read_only':
			return 'sharing.access.source.readOnly';
		case 'posix':
			return 'sharing.access.source.posix';
		case 'guest':
			return 'sharing.access.source.guest';
		case 'implicit':
			return 'sharing.access.source.implicit';
		case 'disabled':
			return 'sharing.access.source.disabled';
		case 'unknown':
			return 'sharing.access.source.unknown';
	}
}

/**
 * Everything the tooltip and the aria-label need for one cell, as i18n keys plus
 * the engine's evidence. The component joins them with the current locale; this
 * function stays pure.
 */
export interface CellDescription {
	labelKey: string;
	sourceKey: string;
	reason: string;
	/** True when the stricter read-only WebUI portal also shows this share. */
	portal: boolean;
	portalKey: string;
}

export function describeCell(cell: AccessCell): CellDescription {
	return {
		labelKey: cellVisual(cell.access).labelKey,
		sourceKey: sourceLabelKey(cell.source),
		reason: cell.reason,
		portal: cell.portal,
		portalKey: cell.portal ? 'sharing.access.portalVisible' : 'sharing.access.portalHidden'
	};
}

// ── Wide vs narrow presentation ────────────────────────────────────────────

/** Below this viewport width the matrix becomes one card per principal. */
export const MOBILE_BREAKPOINT = 640;

export type Presentation = 'matrix' | 'by-principal';

/**
 * Decide how the matrix is presented at a given viewport width.
 *
 * Chosen: a scrolling grid with a pinned first column on wide screens, and one
 * card per principal on narrow ones.
 *
 * Why not the pinned-column grid on a phone: with the operator's 5 users ×
 * 6 shares, the grid needs a ~120px principal column plus 6 × ~80px cells
 * ≈ 600px. At 375px that hides three of six shares behind a horizontal gesture
 * with no affordance, and the cell tooltips cannot be hovered on touch, so the
 * "why" — the entire point of this screen — is unreachable. A card per
 * principal answers the operator's real question ("what can Alice reach?")
 * one card at a time, with every reason visible inline and no sideways
 * scrolling. The wide layout keeps the grid because comparison across shares is
 * what a desktop is for.
 */
export function presentationFor(width: number): Presentation {
	return width < MOBILE_BREAKPOINT ? 'by-principal' : 'matrix';
}

// ── Write surface ──────────────────────────────────────────────────────────

export interface Expressibility {
	allowed: boolean;
	/** i18n key explaining the refusal, when `allowed` is false. */
	whyKey?: string;
}

const ALLOWED: Expressibility = { allowed: true };

/**
 * Whether `share.access.set` can express `target` for this cell.
 *
 * This mirrors the engine's `plan_membership` refusals so the UI can explain a
 * refusal before the operator clicks. It is an affordance, not the authority:
 * the engine still refuses (and explains) everything it cannot express.
 */
export function expressibleTarget(
	column: ShareAccessColumn,
	cell: AccessCell,
	target: ShareAccess
): Expressibility {
	if (target === 'unknown') {
		return { allowed: false, whyKey: 'sharing.access.why.unknownTarget' };
	}
	if (cell.access === 'unknown') {
		return { allowed: false, whyKey: 'sharing.access.why.indeterminate' };
	}
	if (!column.enabled) {
		return { allowed: false, whyKey: 'sharing.access.why.disabled' };
	}
	if (column.guest_ok) {
		return { allowed: false, whyKey: 'sharing.access.why.guestMapped' };
	}
	if (cell.access === target) return ALLOWED;
	if (column.valid_users.length === 0) {
		return { allowed: false, whyKey: 'sharing.access.why.unrestricted' };
	}
	if (target === 'none') {
		// Removing the only entry would empty `valid users`, which Samba reads as
		// "every authenticated user" — the opposite of revoking one principal.
		// And when that entry is a group, a member's access is the group's access.
		if (column.valid_users.length === 1) {
			const only = column.valid_users[0];
			return {
				allowed: false,
				whyKey: only.startsWith('@')
					? 'sharing.access.why.groupOnly'
					: 'sharing.access.why.lastPrincipal'
			};
		}
		return ALLOWED;
	}
	// Samba has one `read only` flag per share, so the level must already agree.
	if (target === 'read' && !column.read_only) {
		return { allowed: false, whyKey: 'sharing.access.why.readOnWritable' };
	}
	if (target === 'write' && column.read_only) {
		return { allowed: false, whyKey: 'sharing.access.why.writeOnReadOnly' };
	}
	return ALLOWED;
}

/** Targets the editor offers for a cell, in display order. */
export function targetChoices(): readonly ShareAccess[] {
	return ['read', 'write', 'none'];
}

/** Whether any cell of the matrix can be edited at all. */
export function matrixEditable(matrix: ShareAccessMatrix): boolean {
	return matrix.shares.some((column) => column.enabled && !column.guest_ok);
}

// ── Presentation helpers ───────────────────────────────────────────────────

export interface MatrixSummary {
	write: number;
	read: number;
	none: number;
	unknown: number;
	total: number;
}

export function summarize(matrix: ShareAccessMatrix): MatrixSummary {
	const summary: MatrixSummary = { write: 0, read: 0, none: 0, unknown: 0, total: 0 };
	for (const row of matrix.principals) {
		for (const cell of row.cells) {
			summary[cell.access] += 1;
			summary.total += 1;
		}
	}
	return summary;
}

/** Display name for a row: groups keep Samba's `@`, the guest row is anonymous. */
export function principalLabel(row: PrincipalRow): string {
	return row.kind === 'guest' ? '' : row.principal;
}

export function principalKindKey(kind: PrincipalKind): string {
	switch (kind) {
		case 'user':
			return 'sharing.access.kind.user';
		case 'group':
			return 'sharing.access.kind.group';
		case 'domain':
			return 'sharing.access.kind.domain';
		case 'guest':
			return 'sharing.access.kind.guest';
	}
}

/** Column key for a share, used to look a row's cell up. */
export function cellFor(row: PrincipalRow, shareId: string): AccessCell | undefined {
	return row.cells.find((cell) => cell.share === shareId);
}

export interface ShareFlags {
	disabled: boolean;
	guest: boolean;
	readOnly: boolean;
	/** The identity every write on the share runs as, or null for none. */
	forcedUser: string | null;
	/** `false` when the share root is gone; null when it could not be stat'd. */
	pathExists: boolean | null;
	mode: string | null;
	/** True when the mode is not world-writable (ATNAS writes 0777 itself). */
	narrowMode: boolean;
}

export function shareFlags(column: ShareAccessColumn): ShareFlags {
	const mode = column.mode;
	const narrowMode = mode !== null && (parseInt(mode, 8) & 0o003) !== 0o003;
	return {
		disabled: !column.enabled,
		guest: column.guest_ok,
		readOnly: column.read_only,
		forcedUser: column.forced_user,
		pathExists: column.path_exists,
		mode,
		narrowMode
	};
}

/**
 * The one-paragraph statement the screen cannot omit: what the system enforces.
 * Built from the engine's own `model` flags so the UI cannot drift from the
 * facts it is displaying.
 */
export function modelCaveats(model: AccessModel): string[] {
	const caveats: string[] = [];
	if (!model.posix_acl_managed) caveats.push('sharing.access.caveat.noAcl');
	if (!model.per_principal_level) caveats.push('sharing.access.caveat.oneLevelPerShare');
	if (!model.per_principal_identity) caveats.push('sharing.access.caveat.oneIdentity');
	if (model.unmodelled_protocols.length > 0) caveats.push('sharing.access.caveat.unmodelled');
	return caveats;
}
