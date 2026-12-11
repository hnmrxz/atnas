/**
 * The desktop entry: where a session lands, and what the desktop may show.
 *
 * R2-08 ("make the desktop the default entry") is not a route change — every
 * route keeps rendering exactly what it rendered before. It is a change to ONE
 * decision: *after a login, which URL does the shell open?* That decision used
 * to be scattered (`redirectForRole()` in the connect path, a second copy of the
 * same call in a reactive effect, `goto('/')` inside the setup wizard's
 * completion, `goto('/')` on the access-denied page), and two of those copies
 * disagreed about who the "home" page is. This module is the single place that
 * answers it, and `routes/+layout.svelte` is the single call site.
 *
 * ## The routing decision, stated plainly
 *
 *   - `/` keeps rendering the classic dashboard. It is not redirected, not
 *     replaced, and not aliased. Two browser gates (`smoke-e2e.mjs`'s
 *     `['/', 'dashboard']` row and the 375 px shell assertions) encode `/` as
 *     the classic shell and they may not be edited for this change, so `'/'`
 *     staying the dashboard is what keeps them meaningful.
 *   - the desktop is the **login landing** for every management role: `/desktop`
 *     for a credential ceremony, `/portal` for a standard `user` (whose only
 *     authenticated surface is the portal — `access.ts`).
 *   - an **existing session** never gets moved: a reload, a bookmark, a browser
 *     back/forward step and a deep link are all honoured verbatim. That is what
 *     makes the classic console survive a refresh after the operator entered it
 *     explicitly, and it is why this module needs no "which mode am I in"
 *     preference in localStorage.
 *
 * ## Why there is no redirect loop
 *
 * `landingDestination()` is the transition function; `loopFreedom` is asserted
 * in `desktop-entry.test.ts` as a property: from every route the app has, the
 * chain of destinations is either empty or ends in one step, no route maps to
 * itself, and no two routes map onto each other. The two facts that make that
 * true structurally are:
 *
 *   1. the only non-null destination is a HOME (`/desktop`, `/portal`), and
 *   2. a home never maps anywhere (`landingDestination(home)` is null).
 *
 * `roleRedirect` from `access.ts` is composed in the shell as a fallback, not a
 * second hop, so the pair is provably terminating too (see the same test file).
 */

import { PORTAL_PATH, isStandardUser, redirectForRole } from './access';
import {
  isNavGroup,
  resolveNavigation,
  type NavEntry,
  type NavIcon,
  type NavItem,
  type NavigationContext
} from './navigation';
import { canOpenPage, pageIdForPath, type PageId } from './permissions';
import type { SystemStatus } from './types';

/** The desktop shell's route (DESKTOP.md R1/R2). A route, next to the pages. */
export const DESKTOP_HOME = '/desktop';

/** The classic console's entry route: the dashboard, unchanged. */
export const CLASSIC_HOME = '/';

/** The first-run wizard. It is a setup surface, not a destination. */
export const SETUP_PATH = '/welcome';

/** The desktop route and everything under it. */
export function isDesktopPath(path: string): boolean {
  return path === DESKTOP_HOME || path.startsWith(`${DESKTOP_HOME}/`);
}

/** The portal and everything under it. */
export function isPortalPath(path: string): boolean {
  return path === PORTAL_PATH || path.startsWith(`${PORTAL_PATH}/`);
}

/**
 * Why the shell is deciding a destination at all.
 *
 *   `login`   a credential ceremony just succeeded (password, security key, or
 *             the forced password change that re-establishes the session).
 *   `session` an already-authenticated session loaded this URL.
 *
 * The distinction is the whole behaviour: only a LOGIN lands the operator
 * somewhere. A reload is not a login — otherwise the classic console would be
 * unreachable, because refreshing `/` would bounce to the desktop.
 */
export type LandingReason = 'login' | 'session';

export interface LandingInput {
  role: string | null | undefined;
  /** The pathname at the moment of the decision. */
  path: string;
  reason: LandingReason;
  /** The URL carries a deep-link query (`?path=`, `?file=`, `?app=`, `?template=`). */
  hasQuery?: boolean;
  kvmAvailable?: boolean;
}

export interface LandingDecision {
  /** The route to navigate to, or null to stay where we are. */
  to: string | null;
  /**
   * Whether the caller may forget that a login just happened.
   *
   * False while the landing is still owed: a navigation that has not happened
   * yet must not be forgotten, or an interrupted landing (the setup wizard
   * opening over it) would silently degrade into the classic dashboard.
   */
  consume: boolean;
}

/**
 * May this role use the desktop at all?
 *
 * This is NOT a second role table. The desktop's baseline app is the dashboard,
 * and the dashboard is the lowest-policy page in `PAGE_POLICY` (`readonly`), so
 * "may this role enter the desktop" is exactly `canOpenPage(role, 'dashboard')`.
 * The question stays inside `permissions.ts`: an unknown role, the standard
 * `user` role and anything the policy refuses are all `false`, fail-closed.
 */
export function canEnterDesktop(
  role: string | null | undefined,
  capabilities: { kvmAvailable?: boolean } = {}
): boolean {
  return canOpenPage(role, 'dashboard', { kvm: capabilities.kvmAvailable === true });
}

/**
 * The route a role belongs on. Used for "back to …" affordances, never as a
 * redirect: it answers "where is this account's home?", not "move now".
 */
export function homeForRole(
  role: string | null | undefined,
  capabilities: { kvmAvailable?: boolean } = {}
): string {
  if (isStandardUser(role)) return PORTAL_PATH;
  if (canEnterDesktop(role, capabilities)) return DESKTOP_HOME;
  return CLASSIC_HOME;
}

/**
 * The pure transition: where this role goes, given where it is and why.
 *
 * `null` means "stay exactly here", and it is the answer in every case the shell
 * did not ask for — an unknown role, an existing session, a deep link, a route
 * that is already a home, and the setup wizard.
 */
export function landingDestination(input: LandingInput): string | null {
  const { role, path, reason, hasQuery = false } = input;
  const capabilities = { kvmAvailable: input.kvmAvailable === true };

  // No role yet: nothing is decided, so nothing is moved (and `not decided` is
  // not permission — `landingDecision` will not consume the flag either).
  if (!role) return null;

  // A standard `user` has exactly one authenticated surface (access.ts) and the
  // desktop can open NOTHING for it (`canEnterDesktop` is false). The honest
  // fallback for `/desktop` — or any other management route — is the classic
  // portal shell, not an empty desktop.
  if (isStandardUser(role)) {
    return isPortalPath(path) ? null : PORTAL_PATH;
  }

  // An existing session's URL belongs to the operator: a reload of `/` is the
  // classic dashboard, a reload of `/desktop` is the desktop, and a bookmark is
  // not a reason to move anyone.
  if (reason !== 'login') return null;

  // The wizard must be able to run: a fresh box legitimately opens /welcome over
  // the landing, and the landing resumes when the wizard is left (see
  // `landingDecision`).
  if (path === SETUP_PATH || path.startsWith(`${SETUP_PATH}/`)) return null;

  // A URL that carries a deep-link parameter is an explicit destination
  // (`/files?path=`, `/apps?app=`, `/desktop?app=`). Honouring it across a
  // re-auth is what keeps those links working end to end.
  if (hasQuery) return null;

  if (!canEnterDesktop(role, capabilities)) return null;
  // Already home: no navigation, and in particular no self-redirect.
  return path === DESKTOP_HOME ? null : DESKTOP_HOME;
}

/**
 * The shell's decision, including whether its one-shot flag may be cleared.
 *
 * The flag is consumed only when nothing is owed any more: after the operator is
 * where they belong, or when staying here is the final answer. `hasQuery` and
 * the setup wizard are not "final answers", they are interruptions.
 */
export function landingDecision(input: LandingInput): LandingDecision {
  if (!input.role) return { to: null, consume: false };
  if (input.path === SETUP_PATH || input.path.startsWith(`${SETUP_PATH}/`)) {
    return { to: null, consume: false };
  }
  const to = landingDestination(input);
  return { to, consume: to === null };
}

/**
 * The composed shell transition: the landing first, then `access.ts`'s role
 * confinement. Composing them here (rather than letting two effects race) is
 * what makes "which page wins" answerable, and it is what the loop-freedom test
 * walks.
 */
export function shellDestination(input: LandingInput): string | null {
  const landing = landingDecision(input);
  if (landing.to) return landing.to;
  if (!input.role) return null;
  return redirectForRole(input.role, input.path);
}

// ── the application catalogue ────────────────────────────────────────────

/**
 * One row of the desktop's application list.
 *
 * Labels and icons are taken from `resolveNavigation()` — the same objects the
 * sidebar, the command palette and `/menu` render. There is deliberately no
 * second icon table here (DESKTOP.md §4.3): if a page has no navigation row it
 * has no desktop entry.
 */
export interface DesktopCatalogueItem {
  /** The navigation item id (the page id for every management page). */
  id: string;
  href: string;
  /** Already-localised label, straight from the navigation entry. */
  label: string;
  icon: NavIcon;
  /** `PageId` for a management page; null for a route outside PAGE_POLICY. */
  pageId: PageId | null;
  /**
   * True when the desktop can host this page in a WINDOW (registry id + the
   * live `canOpenPage` gate, supplied by the caller). False means "opens in the
   * classic shell" — the row is a plain link, never a window.
   */
  windowed: boolean;
}

/**
 * One category of the catalogue. A navigation GROUP is a labelled category; a
 * top-level navigation ITEM is its own unlabelled section, in navigation order.
 *
 * Nothing is invented: the alternative (`dashboard` filed under a made-up
 * "Workspace" heading, `terminal` filed under "System") would be a second
 * taxonomy, which is the same defect as a second icon list.
 */
export interface DesktopCatalogueSection {
  /** The navigation entry id — a group id, or the lone item's id. */
  id: string;
  /** Localised category name, or null for an ungrouped top-level page. */
  label: string | null;
  items: DesktopCatalogueItem[];
}

export interface CatalogueOptions {
  /**
   * May this page be hosted in a window? The caller passes the registry gate
   * (`isDesktopPageId` + `canOpenDesktopPage`); this module must not import the
   * registry, which eagerly imports every route component.
   */
  canWindow: (pageId: PageId) => boolean;
}

function toCatalogueItem(
  entry: NavItem,
  context: NavigationContext,
  options: CatalogueOptions
): DesktopCatalogueItem[] {
  const pageId = pageIdForPath(entry.href);
  if (pageId) {
    // Fail closed, exactly like `canOpenDesktopPage`: `resolveNavigation()`
    // fails OPEN when the role has not resolved, so the catalogue re-asks the
    // page policy for every row. An unknown role therefore gets no catalogue at
    // all rather than the full menu.
    if (!canOpenPage(context.role, pageId, { kvm: context.kvmAvailable })) return [];
    return [
      {
        id: entry.id,
        href: entry.href,
        label: entry.label,
        icon: entry.icon,
        pageId,
        windowed: options.canWindow(pageId)
      }
    ];
  }
  // A route outside PAGE_POLICY (today: `/desktop` itself). It is only offered
  // to a role that may use the desktop — the same gate the page applies.
  if (!canEnterDesktop(context.role, context)) return [];
  return [
    { id: entry.id, href: entry.href, label: entry.label, icon: entry.icon, pageId: null, windowed: false }
  ];
}

/**
 * The FULL application catalogue for a role, grouped by the navigation's own
 * categories — not the windowable subset.
 *
 * R2's launcher listed "every page this role may open in a window" (six rows
 * plus a link to `/menu`). That is a curated subset: the other twenty pages
 * were reachable only by leaving the desktop. R2-08 replaces it with the whole
 * catalogue, exactly as the sidebar groups it, with windowable pages opening a
 * window and the rest linking to their classic route.
 */
export function desktopCatalogue(
  context: NavigationContext,
  options: CatalogueOptions
): DesktopCatalogueSection[] {
  const sections: DesktopCatalogueSection[] = [];
  for (const entry of resolveNavigation(context)) {
    const items = sectionItems(entry, context, options);
    if (items.length === 0) continue;
    sections.push({
      id: entry.id,
      label: isNavGroup(entry) ? entry.label : null,
      items
    });
  }
  return sections;
}

function sectionItems(
  entry: NavEntry,
  context: NavigationContext,
  options: CatalogueOptions
): DesktopCatalogueItem[] {
  if (!isNavGroup(entry)) return toCatalogueItem(entry, context, options);
  return entry.children.flatMap((child) => toCatalogueItem(child, context, options));
}

/** Every item, flattened in render order — for counts and for tests. */
export function flattenCatalogue(
  sections: readonly DesktopCatalogueSection[]
): DesktopCatalogueItem[] {
  return sections.flatMap((section) => section.items);
}

/**
 * The shell's live system status, for the desktop's top bar.
 *
 * The classic sidebar carried the status band (`system.status`: level, headline,
 * active operations, critical/warning counts). The desktop's top bar carries the
 * SAME snapshot through this context instead of polling the RPC again — one
 * poller in the shell, two renderings, and no second source of truth for "is
 * anything wrong right now".
 */
export const SHELL_STATUS_CONTEXT = Symbol('shell-status');

export interface ShellStatusContext {
  readonly status: SystemStatus | null;
}
