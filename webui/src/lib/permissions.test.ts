import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	canMutatePage,
	canOpenPage,
	canSeePage,
	canSeePageWithCapabilities,
	isManagementRole,
	mutationDeniedReason,
	PAGE_IDS,
	PAGE_POLICY,
	pageIdForPath,
	ROLE_RANK,
	type ManagementRole,
	type PageId
} from './permissions';
import { flattenNavigation, resolveNavigation } from './navigation';

const SRC = join(process.cwd(), 'src');
const ROUTES = join(SRC, 'routes');

/**
 * Routes deliberately outside PAGE_POLICY:
 *   portal — standard users (access.ts confines them to it)
 *   share  — anonymous guest links (/share/<token>)
 *   menu   — the full-screen launcher, visible to every management role
 *   desktop — the desktop shell (DESKTOP.md R1). Like /menu it is a ROUTE made of
 *            other pages rather than a page with its own RPC surface: it has no
 *            policy of its own and every window it hosts passes
 *            `canOpenPage`-equivalent authorization at mount time
 *            (`$lib/appRegistry.ts#canOpenDesktopPage`, asserted in
 *            `appRegistry.test.ts`). An open-window set is therefore a set of
 *            already-gated pages, and giving the shell itself a minRole would
 *            only decide whether an operator sees a desktop whose windows they
 *            may open anyway.
 */
const NON_MANAGEMENT_SEGMENTS = new Set(['portal', 'share', 'menu', 'desktop']);

const ROLES: ManagementRole[] = ['readonly', 'operator', 'admin'];

/** Collect the segment of every route page directory. */
function routeSegments(): { segment: string; file: string }[] {
	const out: { segment: string; file: string }[] = [];
	const walk = (dir: string) => {
		for (const name of readdirSync(dir)) {
			const p = join(dir, name);
			if (statSync(p).isDirectory()) walk(p);
			else if (name === '+page.svelte') {
				const rel = relative(ROUTES, p).replace(/\\/g, '/');
				const segment = rel.split('/')[0] === '+page.svelte' ? '' : rel.split('/')[0];
				out.push({ segment, file: rel });
			}
		}
	};
	walk(ROUTES);
	return out;
}

describe('permissions: coverage', () => {
	it('every management route page has a policy entry', () => {
		const missing = routeSegments()
			.filter(({ segment }) => segment !== '' && !NON_MANAGEMENT_SEGMENTS.has(segment))
			.filter(({ segment }) => !(PAGE_IDS as string[]).includes(segment))
			.map(({ file }) => file);
		expect(missing, `route pages with no PAGE_POLICY entry: ${missing.join(', ')}`).toEqual([]);
	});

	it('every policy entry corresponds to a real route page', () => {
		// The root route has no directory segment; it is the dashboard.
		const segments = new Set(routeSegments().map((r) => r.segment || 'dashboard'));
		const orphans = PAGE_IDS.filter((id) => !segments.has(id));
		expect(orphans, `PAGE_POLICY entries with no route: ${orphans.join(', ')}`).toEqual([]);
	});

	it('the root route maps to dashboard', () => {
		expect(routeSegments().some((r) => r.segment === '')).toBe(true);
		expect(pageIdForPath('/')).toBe('dashboard');
	});
});

describe('permissions: page access matrix', () => {
	it('readonly can open most pages but never admin-only ones', () => {
		for (const id of PAGE_IDS) {
			const expected = PAGE_POLICY[id].minRole === 'readonly';
			expect(canSeePage('readonly', id), `${id} for readonly`).toBe(expected);
		}
	});

	it('operator can open everything except admin-only pages', () => {
		const adminOnly = PAGE_IDS.filter((id) => PAGE_POLICY[id].minRole === 'admin');
		// `welcome` is the first-run setup wizard: its writes go through
		// `system.settings.update`, which needs an unscoped admin.
		expect(adminOnly.sort()).toEqual(['logs', 'settings', 'terminal', 'users', 'welcome']);
		for (const id of PAGE_IDS) {
			expect(canSeePage('operator', id), `${id} for operator`).toBe(!adminOnly.includes(id));
		}
	});

	it('admin can open every management page', () => {
		for (const id of PAGE_IDS) expect(canSeePage('admin', id), `${id} for admin`).toBe(true);
	});

	it('standard users are never treated as management', () => {
		expect(isManagementRole('user')).toBe(false);
		for (const id of PAGE_IDS) {
			expect(canSeePage('user', id), `${id} for user`).toBe(false);
			expect(canMutatePage('user', id), `${id} mutate for user`).toBe(false);
		}
	});

	it('readonly mutation is confined to pages that declare readonly writes', () => {
		for (const id of PAGE_IDS) {
			const expected = PAGE_POLICY[id].mutateRole === 'readonly';
			expect(canMutatePage('readonly', id), `${id} mutate for readonly`).toBe(expected);
			if (expected) expect(mutationDeniedReason('readonly', id), `${id}`).toBeNull();
			else expect(mutationDeniedReason('readonly', id), `${id}`).not.toBeNull();
		}
	});
});

describe('permissions: mutation matrix', () => {
	it('operator can mutate pages whose mutation role is operator or lower', () => {
		for (const id of PAGE_IDS) {
			const policy = PAGE_POLICY[id];
			// An unscoped operator may use every page whose mutation role is not
			// admin. `unscopedMutation` (root-equivalent pages, and the task
			// scheduler whose methods all refuse a scoped session) is about the
			// *session scope*, not the role — the scoped case is asserted below.
			const expected = policy.mutateRole !== 'admin';
			expect(canMutatePage('operator', id), `${id} mutate for operator`).toBe(expected);
		}
	});

	it('admin can mutate every page in an unscoped session', () => {
		for (const id of PAGE_IDS) expect(canMutatePage('admin', id), `${id} for admin`).toBe(true);
	});

	it('a scoped admin session loses root-equivalent writes', () => {
		for (const id of PAGE_IDS) {
			const rootEquivalent = PAGE_POLICY[id].unscopedMutation === true;
			expect(canMutatePage('admin', id, true), `${id} scoped admin`).toBe(!rootEquivalent);
		}
		// The pages the SSRF-style risk R1 lives behind are root-equivalent.
		for (const id of ['filesystems', 'terminal', 'settings', 'users', 'update'] as PageId[]) {
			expect(canMutatePage('admin', id, true), `${id} must be blocked when scoped`).toBe(false);
			expect(mutationDeniedReason('admin', id, true)).toContain('scoped');
		}
	});

	it('every page declares a rationale when mutation is denied', () => {
		for (const id of PAGE_IDS) {
			expect(mutationDeniedReason('admin', id), `${id} admin allowed`).toBeNull();
			const denied = !canMutatePage('readonly', id);
			expect(mutationDeniedReason('readonly', id) !== null, `${id} denial rationale`).toBe(denied);
		}
	});
});

describe('permissions: photos mirrors files', () => {
	it('opens at the same minimum role as Files', () => {
		// Photos only ever reads what Files already lists (`files.browse`) and
		// serves (`files.content`), so a stricter gate would hide a page from
		// exactly the operators who may already download the bytes.
		expect(PAGE_POLICY.photos.minRole).toBe(PAGE_POLICY.files.minRole);
		expect(pageIdForPath('/photos')).toBe('photos');
	});

	it('a role that cannot open Files cannot open Photos either', () => {
		const roles: (ManagementRole | 'user' | null | undefined)[] = [
			'readonly',
			'operator',
			'admin',
			'user',
			null,
			undefined
		];
		for (const role of roles) {
			if (canSeePage(role, 'files')) continue;
			expect(canSeePage(role, 'photos'), `${String(role)} must not open Photos`).toBe(false);
		}
		// Non-vacuous: every management role that can open Files can open Photos.
		for (const role of ROLES) {
			expect(canSeePage(role, 'files'), `${role} files`).toBe(true);
			expect(canSeePage(role, 'photos'), `${role} photos`).toBe(true);
		}
	});

	it('has no write action, so it declares no mutation gate', () => {
		expect(PAGE_POLICY.photos.mutateRole).toBe('readonly');
		expect(PAGE_POLICY.photos.unscopedMutation).toBeUndefined();
		for (const role of ROLES) {
			expect(canMutatePage(role, 'photos'), `${role} photos mutate`).toBe(true);
			expect(mutationDeniedReason(role, 'photos'), `${role} photos reason`).toBeNull();
		}
	});
});

describe('permissions: capability gating', () => {
	it('VMs are hidden without KVM, everything else is unaffected', () => {
		const noKvm = { kvmAvailable: false };
		expect(canSeePageWithCapabilities('admin', 'vms', noKvm)).toBe(false);
		for (const id of PAGE_IDS.filter((id) => id !== 'vms')) {
			expect(
				canSeePageWithCapabilities('admin', id, noKvm),
				`${id} must not depend on KVM`
			).toBe(canSeePage('admin', id));
		}
	});
});

/**
 * `canOpenPage` — the gate a window host calls before mounting a page
 * (DESKTOP.md §4.1). Unlike the shell's `pageDenial`, it must never answer
 * "allowed" because the session has not resolved yet: every unknown is a no.
 */
describe('permissions: canOpenPage is fail-closed', () => {
	const ROLES_UNDER_TEST: (string | undefined)[] = [
		'readonly',
		'operator',
		'admin',
		'user',
		undefined,
		''
	];

	it('truth table: every page id x every role, with and without KVM', () => {
		let combos = 0;
		for (const id of PAGE_IDS) {
			for (const role of ROLES_UNDER_TEST) {
				const policy = PAGE_POLICY[id];
				const roleAllows = isManagementRole(role) && ROLE_RANK[role] >= ROLE_RANK[policy.minRole];
				// With the capability proven, only the role can deny.
				expect(canOpenPage(role, id, { kvm: true }), `${id} / ${String(role)} with kvm`).toBe(
					roleAllows
				);
				// Without capability data, a capability-gated page is closed.
				expect(canOpenPage(role, id), `${id} / ${String(role)} without caps`).toBe(
					roleAllows && !policy.requiresKvm
				);
				// An explicit "no KVM" is the same as unknown: closed.
				expect(canOpenPage(role, id, { kvm: false }), `${id} / ${String(role)} no kvm`).toBe(
					roleAllows && !policy.requiresKvm
				);
				combos += 1;
			}
		}
		// Non-vacuous: 32 pages x 6 roles. If a page is added the table grows
		// automatically; this only catches a walker that silently stopped.
		expect(combos).toBe(PAGE_IDS.length * ROLES_UNDER_TEST.length);
		expect(combos).toBeGreaterThan(180);
	});

	it('an unknown, empty or non-management role never opens anything', () => {
		for (const role of ['user', undefined, '', 'root', 'ADMIN', ' admin', null] as const) {
			for (const id of PAGE_IDS) {
				expect(canOpenPage(role, id, { kvm: true }), `${id} for ${String(role)}`).toBe(false);
			}
		}
	});

	it('an id outside PAGE_POLICY is a denial, not a throw or a default page', () => {
		// /portal and /share/<token> are handled by access.ts, not PAGE_POLICY.
		for (const id of ['portal', 'share', 'menu', '', 'nope', 'files/../users', 'toString', '__proto__']) {
			expect(canOpenPage('admin', id, { kvm: true }), id).toBe(false);
		}
	});

	it('agrees with canSeePageWithCapabilities for every management role', () => {
		for (const role of ROLES) {
			for (const kvm of [true, false]) {
				for (const id of PAGE_IDS) {
					expect(
						canOpenPage(role, id, { kvm }),
						`${id} / ${role} / kvm=${kvm}`
					).toBe(canSeePageWithCapabilities(role, id, { kvmAvailable: kvm }));
				}
			}
		}
	});

	it('is wired into the shell through the desktop entry (R2-08), not re-implemented', () => {
		// This guard used to pin the opposite: `canOpenPage` was NOT yet wired into
		// the shell, and this assertion was the reviewable marker for the change that
		// wired it. R2-08 is that change - the shell's role decisions (the post-login
		// landing, the mode switch, the refusal fallback) go through
		// `$lib/desktop-entry.ts`, whose permission primitive is `canOpenPage`. What
		// must never reappear is a second policy table in the layout.
		const layout = readFileSync(join(ROUTES, '+layout.svelte'), 'utf8');
		expect(layout).toContain("from '$lib/desktop-entry'");
		expect(layout).toContain('landingDecision(');
		expect(layout).not.toContain('ROLE_RANK');
		expect(layout).not.toMatch(/minRole\s*:/);
		// The mode switch that used `canEnterDesktop` was deleted with the classic
		// shell (P1): the desk is the only destination, so the layout no longer
		// needs to ask "may this role enter it" — `landingDecision` already did.
		expect(layout).not.toContain('canEnterDesktop(');
	});
});

describe('permissions: path mapping', () => {
	it('maps routes and ignores query/hash', () => {
		expect(pageIdForPath('/filesystems')).toBe('filesystems');
		expect(pageIdForPath('/filesystems?tab=pools')).toBe('filesystems');
		expect(pageIdForPath('/subvolumes/abc')).toBe('subvolumes');
		expect(pageIdForPath('/')).toBe('dashboard');
		expect(pageIdForPath('')).toBe('dashboard');
	});

	it('returns null for non-management routes', () => {
		expect(pageIdForPath('/portal')).toBeNull();
		expect(pageIdForPath('/share/abc123')).toBeNull();
		expect(pageIdForPath('/menu')).toBeNull();
		expect(pageIdForPath('/nonexistent')).toBeNull();
	});
});

describe('permissions: navigation agrees with the page gate', () => {
	it('no visible nav item points at a page the role cannot open', () => {
		for (const role of ROLES) {
			for (const kvmAvailable of [true, false]) {
				const hrefs = flattenNavigation(resolveNavigation({ kvmAvailable, role })).map((i) => i.href);
				for (const href of hrefs) {
					const id = pageIdForPath(href);
					if (id === null) continue;
					expect(
						canSeePageWithCapabilities(role, id, { kvmAvailable }),
						`${role} sees ${href} but cannot open it`
					).toBe(true);
				}
			}
		}
	});

	it('admin sees every management page that is not capability-gated', () => {
		const hrefs = new Set(
			flattenNavigation(resolveNavigation({ kvmAvailable: true, role: 'admin' })).map((i) => i.href)
		);
		for (const href of ['/filesystems', '/terminal', '/settings', '/users', '/logs', '/ups']) {
			expect(hrefs.has(href), `admin navigation is missing ${href}`).toBe(true);
		}
	});

	it('readonly never sees an admin-only page', () => {
		const hrefs = flattenNavigation(
			resolveNavigation({ kvmAvailable: true, role: 'readonly' })
		).map((i) => i.href);
		for (const href of ['/logs', '/settings', '/users', '/terminal']) {
			expect(hrefs.includes(href), `readonly must not see ${href}`).toBe(false);
		}
	});
});

/**
 * Does this page actually CALL a permission gate?
 *
 * Two deliberate restrictions, both learned the hard way:
 *  - comments are stripped, so a comment explaining the policy cannot satisfy the check
 *  - the identifier must be followed by "(", so prose cannot satisfy it
 *
 * The previous version accepted any mention of the word "permissions", and
 * tls/+page.svelte passed with no gate at all because one translated sentence ended
 * "…DNS record-management permissions." Its siblings' string literals are left in
 * place: a gate name inside a template string would be odd but harmless, while
 * stripping strings from Svelte templates reliably is not worth the parser it needs.
 */
const GATE_CALL = /\b(canMutatePage|canSeePage|hasRootEquivalentAccess|hasUnscopedMutationAccess|deniedByRole|mutationDeniedReason)\s*\(/;
// An admin flag is equally valid: derive it from auth.me once, then branch on it.
const GATE_FLAG_DECL = /\b(let|const|var)\s+(isAdmin|canMutate)\b/;
const GATE_FLAG_USE = /(\{#if[^}]*\b(isAdmin|canMutate)\b|\bif\s*\([^)]*\b(isAdmin|canMutate)\b)/;

function hasMutationGate(source: string): boolean {
	const withoutComments = source
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/^\s*\/\/.*$/gm, '');
	if (GATE_CALL.test(withoutComments)) return true;
	return GATE_FLAG_DECL.test(withoutComments) && GATE_FLAG_USE.test(withoutComments);
}

/** `$lib/...` component imports an adapter page mounts (DESKTOP.md R2 C4). */
const VIEW_IMPORT = /from\s+'(\$lib\/(?:components|)[^']+\.svelte)'/g;

/**
 * Does the view this thin adapter mounts carry the mutation gate?
 *
 * Only `$lib/**` Svelte components are followed, and only one level: an adapter's
 * job is to mount ONE shared view, so a chain of indirection would itself be the
 * defect this guard should catch. Unresolvable imports are tried against `SRC`
 * and skipped when absent rather than counted as ungated.
 */
function mountedViewHasGate(pageSource: string): boolean {
	const src = join(process.cwd(), 'src');
	for (const match of pageSource.matchAll(VIEW_IMPORT)) {
		const relative = match[1].replace(/^\$lib\//, 'lib/');
		try {
			const view = readFileSync(join(src, relative), 'utf8');
			if (hasMutationGate(view)) return true;
		} catch {
			/* not a file in this tree: the import is not a view we can inspect */
		}
	}
	return false;
}

describe('permissions: gate detector', () => {	it('is not satisfied by prose that merely mentions a permission', () => {
		// This is the exact shape that let tls through.
		const proseOnly = `<p>Configure DNS with record-management permissions.</p>`;
		expect(hasMutationGate(proseOnly)).toBe(false);
	});

	it('is not satisfied by a comment that mentions a gate', () => {
		const commentOnly = `<!-- canMutatePage(...) is checked elsewhere -->\n<div>hi</div>`;
		expect(hasMutationGate(commentOnly)).toBe(false);
	});

	it('accepts an admin flag derived from auth and used in a branch', () => {
		// operations/+page.svelte: no gate call, but it refuses the controls below.
		const flagShape = `
			let isAdmin = $state(false);
			onMount(() => client.call('auth.me').then((i) => { isAdmin = i.role === 'admin'; }));
			{#if isAdmin && op.kind === 'scrub'}<Button /></Issue>`;
		expect(hasMutationGate(flagShape)).toBe(true);
	});

	it('rejects a flag that is declared but never used to gate anything', () => {
		const declaredOnly = `let isAdmin = $state(false);\n<div>hello</div>`;
		expect(hasMutationGate(declaredOnly)).toBe(false);
	});

	it('recognises a real call', () => {
		for (const call of [
			`if (!canMutatePage(role, 'tls')) return;`,
			`const reason = mutationDeniedReason(role, 'firewall');`,
			`function gate() { return canSeePage(role, 'logs'); }`,
			`function deniedByRole() { return !hasUnscopedMutationAccess(); }`
		]) {
			expect(hasMutationGate(call), call).toBe(true);
		}
	});
});

describe('permissions: source guards', () => {
	it('the shell refuses pages the signed-in role cannot open', () => {
		// Page access is enforced once, in the shell, so a hidden nav link cannot
		// be bypassed by typing the URL.
		const layout = readFileSync(join(ROUTES, '+layout.svelte'), 'utf8');
		expect(layout).toContain('canSeePageWithCapabilities');
		expect(layout).toContain('pageIdForPath');
	});

	it('every page a non-admin can open must gate its own admin-only controls', () => {
		// The shell stops a role from *opening* a page. Pages whose minRole is
		// admin are therefore already covered. The risk is a page a ReadOnly user
		// may open whose writes need admin: without a page-level gate they see
		// live Destroy/Create controls that the engine rejects.
		const EXCEPTIONS = new Set(['shares']);
		const openableAdminMutation = PAGE_IDS.filter(
			(id) =>
				PAGE_POLICY[id].mutateRole === 'admin' &&
				PAGE_POLICY[id].minRole !== 'admin' &&
				!EXCEPTIONS.has(id)
		);
		const ungated: string[] = [];
		for (const id of openableAdminMutation) {
			const file = routeSegments().find((r) => r.segment === (id === 'dashboard' ? '' : id));
			if (!file) continue;
			const text = readFileSync(join(ROUTES, file.file), 'utf8');
			// DESKTOP.md R2 C4: a windowed page is a THIN ROUTE ADAPTER around one
			// shared view (`routes/filesystems/+page.svelte` → `StorageView`), so the
			// gate lives in the view. Following the adapter is what keeps this guard
			// honest instead of either failing on every windowed page or letting one
			// through ungated.
			if (!hasMutationGate(text) && !mountedViewHasGate(text)) {
				ungated.push(file.file);
			}
		}
		// Reached zero on 2026-12-10 after wiring filesystems, firewall, hardware
		// and vpn. This must stay at zero: a new page that lets a non-admin open
		// it while gating its writes for admin has to bring its own gate.
		expect(
			ungated.length,
			`openable pages with admin-only writes but no gate (${ungated.length}): ${ungated.join(', ')}`
		).toBe(0);
		expect(openableAdminMutation.length, 'sanity: the set should not be empty').toBeGreaterThan(3);
	});
});
