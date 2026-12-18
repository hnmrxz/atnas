import type { UserRole } from './types';

/**
 * Page-level authorisation, in one place.
 *
 * Why this file exists: before it, only 13 of 29 routes looked at the session
 * role at all. `routes/filesystems/+page.svelte` contained zero references to
 * `isAdmin` or `.role`, while every `fs.*` method it calls is declared
 * `MethodRole::Admin` on the server. A ReadOnly account therefore saw Create,
 * Destroy, Evacuate, Remove and Scrub buttons, and only learned the truth from a
 * toast after clicking. That is a correctness defect, not a cosmetic one.
 *
 * The server is still the authority — this is the UI being honest about what it
 * already knows. Every page must be able to answer two different questions:
 *
 *   canSeePage(role, id)            — may I open this route at all?
 *   canMutatePage(role, id, scoped) — may I run this route's write actions?
 *
 * `unscopedMutation` mirrors the backend's `EndpointAccess::RootEquivalent`:
 * admin AND an unscoped session (see lib/access.ts#hasRootEquivalentAccess).
 *
 * Role ordering is readonly < operator < admin. `user` is not a management role
 * and never reaches these pages (it is confined to /portal by access.ts).
 */

export type ManagementRole = Exclude<UserRole, 'user'>;

export const ROLE_RANK: Record<UserRole, number> = {
	user: 0,
	readonly: 1,
	operator: 2,
	admin: 3
};

/** Every route that is reachable with a management role, except /portal and
 *  /share/[token] (standard user and anonymous respectively). */
export type PageId =
	| 'dashboard'
	| 'alerts'
	| 'apps'
	| 'control-panel'
	| 'backups'
	| 'disks'
	| 'downloads'
	| 'files'
	| 'filesystems'
	| 'firewall'
	| 'hardware'
	| 'help'
	| 'ingress'
	| 'licenses'
	| 'logs'
	| 'operations'
	| 'photos'
	| 'scheduler'
	| 'services'
	| 'settings'
	| 'shares'
	| 'sharing'
	| 'snapshots'
	| 'storage'
	| 'subvolumes'
	| 'terminal'
	| 'tls'
	| 'update'
	| 'ups'
	| 'users'
	| 'vms'
	| 'vpn'
	// The first-run setup wizard (/welcome). Admin-only: every step that writes
	// (`system.settings.update`, hostname, password) needs an unscoped admin.
	| 'welcome';

export interface PagePolicy {
	/** Lowest role that may open the page. */
	minRole: ManagementRole;
	/** Lowest role that may run the page's write actions. */
	mutateRole: ManagementRole;
	/** Page requires /dev/kvm on the host (currently only VMs). */
	requiresKvm?: boolean;
	/** Write access additionally requires an unscoped session (root-equivalent). */
	unscopedMutation?: boolean;
}

/**
 * Derived from the server's method registry (`engine/atnas-engine/src/registry/methods.rs`,
 * 353 methods: Admin 142 / Any 129 / Operator 82) plus the
 * `require_root_equivalent` gates in `engine/atnas-engine/src/router/*.rs`.
 *
 * NOTE: this is a sampled derivation (~40 methods plus every root-equivalent
 * gate), not an exhaustive 353-method reconciliation. Generating it from
 * `/api/openapi.json` is the follow-up tracked in atnas/UI-AUDIT.md so that it
 * cannot drift the way types.ts and access.ts already do (RISK-REGISTER R12).
 */
export const PAGE_POLICY: Record<PageId, PagePolicy> = {
	dashboard: { minRole: 'readonly', mutateRole: 'readonly' },
	// alert rules are Admin; acknowledging an alert is Operator.
	alerts: { minRole: 'readonly', mutateRole: 'operator' },
	apps: { minRole: 'readonly', mutateRole: 'operator' },
	// v3: DSM-style Control Panel landing page — read-only directory of existing pages.
	'control-panel': { minRole: 'readonly', mutateRole: 'readonly' },
	backups: { minRole: 'readonly', mutateRole: 'operator' },
	// device.wipe / device.prepare / device.set_* are Admin.
	disks: { minRole: 'readonly', mutateRole: 'admin' },
	// Downloads writes files into a mounted filesystem. That is the same class of
	// change as a file upload (`EndpointAccess::Mutation`) and the engine declares
	// `downloads.start|cancel|remove` as Operator, so the page follows /files and
	// /backups: every management role may read the queue, an operator may change
	// it. No `unscopedMutation`: a filesystem-scoped operator is allowed, and the
	// engine confines it to its own filesystem.
	downloads: { minRole: 'readonly', mutateRole: 'operator' },
	files: { minRole: 'readonly', mutateRole: 'operator' },
	// Every fs.* method is Admin, and several are RootEquivalent.
	filesystems: { minRole: 'readonly', mutateRole: 'admin', unscopedMutation: true },
	firewall: { minRole: 'readonly', mutateRole: 'admin' },
	// IOMMU / vfio-pci / SR-IOV are root-equivalent.
	hardware: { minRole: 'readonly', mutateRole: 'admin', unscopedMutation: true },
	help: { minRole: 'readonly', mutateRole: 'readonly' },
	// /ingress renders Caddy's route table via `apps.caddy.routes`, a read. It has
	// no write controls at all (route changes live on /apps), so declaring an
	// admin mutation role here would force every reader to be gated for nothing.
	ingress: { minRole: 'readonly', mutateRole: 'readonly' },
	licenses: { minRole: 'readonly', mutateRole: 'readonly' },
	logs: { minRole: 'admin', mutateRole: 'admin' },
	operations: { minRole: 'readonly', mutateRole: 'admin' },
	// Photos is a read-only view of file content, so it opens at the same role as
	// /files (`files.browse` and `files.content` are EndpointAccess::Read). It has
	// no write actions at all — every tile only reads bytes — so declaring a
	// mutation role above readonly would gate readers for nothing, exactly like
	// /ingress.
	photos: { minRole: 'readonly', mutateRole: 'readonly' },
	// Task scheduler: every management role may read the task list and run
	// history, an operator may create/update/delete/run tasks (backup-profile and
	// snapshot actions are Operator on the engine; a scrub task additionally
	// needs Admin, which the page shows as a denial). `unscopedMutation` mirrors
	// `router/scheduler.rs`: every method there refuses a filesystem- or
	// owner-scoped session, so the UI must not offer the controls either.
	scheduler: { minRole: 'readonly', mutateRole: 'operator', unscopedMutation: true },
	services: { minRole: 'readonly', mutateRole: 'operator' },
	settings: { minRole: 'admin', mutateRole: 'admin', unscopedMutation: true },
	// /shares only redirects to /sharing#guest.
	shares: { minRole: 'readonly', mutateRole: 'readonly' },
	sharing: { minRole: 'readonly', mutateRole: 'operator' },
	// Storage Analyzer only reads: `storage_report.start|status|largest` are
	// declared `MethodRole::Any` and write nothing, so every management role may
	// start a scan and read its report, and there is no write action to gate — the
	// same shape as /photos and /ingress. No `unscopedMutation`: a
	// filesystem-scoped session is allowed and the engine confines it to its own
	// filesystem, while an owner-scoped one is refused by the engine outright.
	storage: { minRole: 'readonly', mutateRole: 'readonly' },
	// Snapshot browsing is a read (`snapshot_files.list` is MethodRole::Any) while
	// a restore writes into the live filesystem as a background job. On the
	// engine `snapshot_files.restore` is MethodRole::Operator — the same class of
	// change as a file upload — so every management role may look and an operator
	// may pull a file back. No `unscopedMutation`: a filesystem-scoped operator is
	// allowed and the engine confines it to its own filesystem, while an
	// owner-scoped token is refused by the engine outright.
	snapshots: { minRole: 'readonly', mutateRole: 'operator' },
	subvolumes: { minRole: 'readonly', mutateRole: 'operator' },
	// Web terminal is a root shell.
	terminal: { minRole: 'admin', mutateRole: 'admin', unscopedMutation: true },
	tls: { minRole: 'readonly', mutateRole: 'admin' },
	update: { minRole: 'readonly', mutateRole: 'admin', unscopedMutation: true },
	ups: { minRole: 'readonly', mutateRole: 'admin' },
	users: { minRole: 'admin', mutateRole: 'admin', unscopedMutation: true },
	vms: { minRole: 'readonly', mutateRole: 'operator', requiresKvm: true },
	vpn: { minRole: 'readonly', mutateRole: 'admin' },
	// The setup wizard saves its own progress through `system.settings.update`,
	// which is Admin + root-equivalent. A read-only or operator session would
	// be offered a wizard whose Finish could never persist.
	welcome: { minRole: 'admin', mutateRole: 'admin', unscopedMutation: true }
};

export const PAGE_IDS = Object.keys(PAGE_POLICY) as PageId[];

/** Routes that are not management pages and are handled by access.ts instead. */
export const PORTAL_PAGE_HREF = '/portal';
export const SHARE_LINK_PREFIX = '/share/';
/** Full-screen launcher; available to every management role. */
export const LAUNCHER_HREF = '/menu';

/**
 * Map a route path to its PageId.
 * Returns null for paths that are not management pages (/portal, /share/<token>)
 * and for the launcher, so callers can fall through to their own rules.
 */
export function pageIdForPath(path: string): PageId | null {
	if (path === '' || path === '/') return 'dashboard';
	if (path === LAUNCHER_HREF) return null;
	if (path === PORTAL_PAGE_HREF || path.startsWith(SHARE_LINK_PREFIX)) return null;

	const segment = path.split('?')[0].split('#')[0].replace(/^\//, '').split('/')[0];
	return segment && (PAGE_IDS as string[]).includes(segment) ? (segment as PageId) : null;
}

export function isManagementRole(role: string | null | undefined): role is ManagementRole {
	return role === 'admin' || role === 'operator' || role === 'readonly';
}

/** May this role open the page at all? */
export function canSeePage(role: string | null | undefined, pageId: PageId): boolean {
	if (!isManagementRole(role)) return false;
	return ROLE_RANK[role] >= ROLE_RANK[PAGE_POLICY[pageId].minRole];
}

/**
 * May this role run the page's write actions?
 * `scoped` reflects a filesystem- or owner-scoped session, which the backend
 * rejects for root-equivalent endpoints.
 */
export function canMutatePage(
	role: string | null | undefined,
	pageId: PageId,
	scoped = false
): boolean {
	if (!isManagementRole(role)) return false;
	const policy = PAGE_POLICY[pageId];
	if (ROLE_RANK[role] < ROLE_RANK[policy.mutateRole]) return false;
	if (policy.unscopedMutation && scoped) return false;
	return true;
}

/** May this role see the page for the given host capability set? */
export function canSeePageWithCapabilities(
	role: string | null | undefined,
	pageId: PageId,
	capabilities: { kvmAvailable: boolean }
): boolean {
	if (!canSeePage(role, pageId)) return false;
	if (PAGE_POLICY[pageId].requiresKvm && !capabilities.kvmAvailable) return false;
	return true;
}

/**
 * May this role open this page *at all* — the gate a window host must call
 * before it mounts a page.
 *
 * This is the fail-closed counterpart to the shell's current gate. The shell
 * (`routes/+layout.svelte`) returns "allowed" while `authInfo` is still
 * resolving — `if (!role) return null` — which is correct for a landing render
 * but wrong for anything that can outlive the first paint: a window opened
 * before the session resolves would keep rendering an admin page after the
 * answer was "no session". Here:
 *
 *  - an unknown / empty / non-management role returns `false` (never
 *    `undefined`, never "not yet decided");
 *  - an id that is not in `PAGE_POLICY` returns `false` rather than throwing or
 *    falling through to some default page's policy;
 *  - a page that requires a host capability is closed unless the caller proves
 *    it: `caps` omitted (or `kvm:false`) means "not known", and not known is
 *    not permission.
 *
 * `caps.kvm` is named the way the desktop brief writes it; the underlying
 * check is still `canSeePageWithCapabilities`, so the two cannot drift.
 */
export function canOpenPage(
	role: string | undefined | null,
	pageId: string,
	caps?: { kvm: boolean }
): boolean {
	// Fail closed. `role` is a plain string here because it comes from an RPC
	// payload; an unrecognised value is a denial, not a reason to skip the check.
	if (!isManagementRole(role)) return false;
	if (!Object.prototype.hasOwnProperty.call(PAGE_POLICY, pageId)) return false;
	return canSeePageWithCapabilities(role, pageId as PageId, {
		kvmAvailable: caps?.kvm === true
	});
}

/** Why a write action is unavailable — for a tooltip, never an empty state. */
export function mutationDeniedReason(
	role: string | null | undefined,
	pageId: PageId,
	scoped = false
): string | null {
	if (canMutatePage(role, pageId, scoped)) return null;
	if (!isManagementRole(role)) return 'Your account cannot change host settings.';
	if (scoped) return 'This session is scoped to one filesystem or owner, so host-wide writes are blocked.';
	if (PAGE_POLICY[pageId].mutateRole === 'admin') return 'Only an administrator can make changes on this page.';
	return 'Only an operator or administrator can make changes on this page.';
}
