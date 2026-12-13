<script lang="ts">
	import MaintenanceReboot from '$lib/components/MaintenanceReboot.svelte';
	import CommandPalette from '$lib/components/CommandPalette.svelte';
	import TaskCenter from '$lib/components/TaskCenter.svelte';
	import { onMount, setContext, tick as nextTick } from 'svelte';
	import { page } from '$app/state';
	import { getClient, resetClient } from '$lib/client';
	import { startLayoutTracking } from '$lib/desktop-layout.svelte';
	import { EngineUnavailableError, login as doLogin, logout as doLogout, loginWebauthn as doLoginWebauthn } from '$lib/auth';
	import { pollEngineUntilReady, waitingBootStatus } from '$lib/engine-startup';
	import { error as showError, isBusy, withToast } from '$lib/toast.svelte';
	import Toasts from '$lib/components/Toasts.svelte';
	import ProgressBar from '$lib/components/ProgressBar.svelte';
	import LiveRegion from '$lib/components/LiveRegion.svelte';
	import {
		activeOperationSnapshots,
		diffOperationSnapshots,
		formatOperationTransitions
	} from '$lib/operation-announcements';
	import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
	import ConfirmDangerousDialog from '$lib/components/ConfirmDangerousDialog.svelte';
	import UnlockFsDialog from '$lib/components/UnlockFsDialog.svelte';
	import ReconnectSpinner from '$lib/components/ReconnectSpinner.svelte';
	import ClassicSidebarNav from '$lib/components/ClassicSidebarNav.svelte';
	import IconSidebarNav from '$lib/components/IconSidebarNav.svelte';
	import LauncherSidebarNav from '$lib/components/LauncherSidebarNav.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import type { AuthResult } from '$lib/rpc';
	import type { BackupJob, BackupProfile, BackupScheduleEntry, BootStatus, BootPhase, Filesystem, Operation, SecureBootReadinessReport, SystemStatus, UpdateInfo, UpdateStatus, VersionInfo } from '$lib/types';
	import type { DownloadJob } from '$lib/downloads';
import type { DeployJob } from '$lib/app-deploy-activity';
	import type { SnapshotRestoreJob } from '$lib/snapshot-files';
	import {
		buildTaskCenter,
		type PhotoBackupDevice,
		type SourceState,
		type TaskCenterSources
	} from '$lib/task-center';
	import favicon from '$lib/assets/favicon.svg';
	import logoLight from '$lib/assets/atnas.svg';
	import logoDark from '$lib/assets/atnas-white.svg';
	import { uiPrefs } from '$lib/uiPrefs.svelte';
	import {
		activeNavigationGroup,
		currentNavigationItem,
		isNavGroup,
		NAVIGATION_CONTEXT,
		navigationForMode,
		resolveNavigation,
		searchNavigation,
		type NavEntry,
		type NavGroup,
		type NavMode
	} from '$lib/navigation';
	import {
		canSeePageWithCapabilities,
		PAGE_POLICY,
		pageIdForPath
	} from '$lib/permissions';
	import { i18n } from '$lib/i18n/i18n.svelte';
	// PWA: install affordance + service-worker lifecycle. The decisions
	// themselves are pure functions in $lib/pwa (unit-tested there); this
	// layout only feeds them browser facts.
	import {
		canInstallFromMenu,
		installState,
		isStandaloneDisplayMode,
		persistInstallDismissed,
		readInstallDismissed,
		showInstallBanner,
		type InstallPromptEvent
	} from '$lib/pwa/install-prompt';
	import { applyServiceWorkerUpdate, registerServiceWorker } from '$lib/pwa/register';
	import {
		SHELL_NOTICES_CONTEXT,
		shellNoticeViews,
		type ShellNoticesContext
	} from '$lib/shell-notices';
	import { formatTime } from '$lib/format';
	import {
		SETUP_SESSION_CONTEXT,
		hasAnyShare,
		readSetupPersistence,
		setupAppears,
		type SetupPersistence,
		type SetupSessionContext,
		type SetupSignals
	} from '$lib/first-run';
	import { isMenuNavKey, nextMenuIndex, type MenuNavKey } from '$lib/menu-nav';
	import '../app.css';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import {
		Settings,
		RefreshCw,
		Power,
		RotateCcw,
		PowerOff,
		LogOut,
		User,
		Sun,
		Moon,
		PanelLeftClose,
		PanelLeftOpen,
		Menu,
		Bug,
		CircleHelp,
		ExternalLink,
		MessageCircle,
		Code2,
		Globe,
		Search,
		AlertTriangle,
		ShieldAlert,
		ArchiveRestore,
		EyeOff,
		ListChecks,
		Download,
		AppWindow,
		LayoutDashboard,
	} from '@lucide/svelte';
	import { goto } from '$app/navigation';
	import { refreshState } from '$lib/refresh.svelte';
	import { rebootState } from '$lib/reboot.svelte';
	import { rollbackState, confirmRollback, loadPendingRollback, reconcileExpiredRollback, recoverPendingRollback } from '$lib/rollbackState.svelte';
	import { tempUnit } from '$lib/temperature.svelte';
	import { sysInfoRefresh } from '$lib/sysInfoRefresh.svelte';
	import { theme } from '$lib/theme.svelte';
	import { terminalStatus } from '$lib/terminalStatus.svelte';
	import { RELEASE_UPDATE_CHANGED_EVENT, publishReleaseUpdate, releaseUpdateDisplay, requestReleaseUpdateCheck, setReleaseUpdateSnapshot, shouldCheckReleaseUpdate, type ReleaseUpdateChangedDetail, type ReleaseUpdateRequestState } from '$lib/release-update';
	import { isManagementRole, isStandardUser, redirectForRole } from '$lib/access';
	import {
		CLASSIC_HOME,
		DESKTOP_HOME,
		SHELL_STATUS_CONTEXT,
		canEnterDesktop,
		homeForRole,
		isDesktopPath,
		landingDecision,
		type LandingInput,
		type LandingReason
	} from '$lib/desktop-entry';
	import { CORE_RECOVERY_PATHS, RECOVERY_BACKUP_CHANGED_EVENT, SECURE_BOOT_RECOVERY_SOURCE } from '$lib/recoveryBackup';
	import { buildBcachefsSyncInputs } from '$lib/bcachefs-update';
	import { Z } from '$lib/z';
	import { dispatchEscape, popSurface, pushSurface } from '$lib/dismiss-stack';

	let { children } = $props();
	let connected = $state(false);
	let authInfo: AuthResult | null = $state(null);

	// Debug helper for the reconnect / power-cycle state machine.
	// Mirrors `NastyClient.debug` in `rpc.ts` — both are gated on the
	// same localStorage flag (`localStorage.setItem('nasty-debug', '1')`
	// then reload). Used to trace the path through `onDisconnect` →
	// 800ms timer → `reconnecting = true` → `onReconnect`, which is
	// load-bearing for the "Reconnecting…" spinner appearing during
	// reboots. Cached at module load — set the flag then reload.
	const _uiDebug =
		typeof localStorage !== 'undefined'
		&& localStorage.getItem('nasty-debug') === '1';
	function dbg(...args: unknown[]) {
		if (_uiDebug) console.debug('[ui]', ...args);
	}

	// Login form
	let showLogin = $state(false);
	let loginUser = $state('admin');
	let loginPass = $state('');
	let loginError = $state('');
	let loginPending = $state(false);
	/**
	 * One-shot post-login destination flag (R2-08).
	 *
	 * `'login'` from the moment a credential ceremony succeeds until the shell
	 * has actually landed the session; `null` (= an existing session) otherwise.
	 * Declared here because the login handlers, the setup-wizard probe and the
	 * landing effect all read or write it — one flag, one meaning.
	 */
	let landingReason = $state<LandingReason | null>(null);
	let ssoEnabled = $state(false);
	let ssoAvailabilityKnown = $state(false);
	// Whether the engine reports at least one user has registered a
	// WebAuthn credential. Gates the "Sign in with security key"
	// button on top of the browser-capability check — on a fresh
	// install with no keys yet, clicking the button just fails at
	// "no credentials for user", so hide it until there's something
	// to sign in with. Populated by /api/auth/webauthn/available
	// (unauthenticated, parallel to /api/auth/oidc/available).
	let webauthnHasCredentials = $state(false);

	// Boot status — populated by polling /api/boot_status. While
	// `overall === 'booting'` we show a TrueNAS-style overlay
	// instead of the login form because the engine isn't yet able
	// to authenticate anyone. After READY the same snapshot lets
	// us surface `ready_with_errors` as a persistent banner so the
	// operator knows a phase failed at boot and can act on it.
	// See engine PRs #300 + #301 (#299 design issue).
	let bootStatus = $state<BootStatus | null>(waitingBootStatus());
	let startupAbortController: AbortController | null = null;
	/// Dismiss flag for the post-login "boot had errors" banner so
	/// it doesn't reappear every page load until manually fixed.
	const BOOT_BANNER_DISMISSED_KEY = 'nasty:boot_errors_dismissed';
	// Mobile drawer. Below `md` the sidebar is off-canvas: kept in flow it left
	// main only 200px wide at a 400px viewport, which is unusable. Both products we
	// benchmark (fnOS, ZimaOS) use an overlay drawer at this width.
	let mobileSidebarOpen = $state(false);
	function closeMobileSidebar() {
		mobileSidebarOpen = false;
	}
	/**
	 * Which shell this document is in (DESKTOP.md §1.4): the desktop, or the
	 * classic console.
	 *
	 * ONE derivation, read by four things — the two classic-sidebar guards below,
	 * the drawer reset, and the `data-shell-mode` marker other browser gates read
	 * to tell the two shells apart. A second copy of "is this the desktop" is
	 * exactly how a shell ends up half in each mode, which is what the mobile
	 * drawer was: its trigger and its scrim were rendered on `/desktop`, where
	 * there is no sidebar to open (fixed in A1.1).
	 */
	const desktopMode = $derived(isDesktopPath(page.url.pathname));
	// A drawer opened on a classic page must not survive the move to the
	// desktop: there is no sidebar to draw, so an open drawer would be a scrim
	// over the desk with nothing behind it. (The trigger is not rendered there
	// either — see the `{#if !desktopMode}` on its header button.)
	$effect(() => {
		if (desktopMode) mobileSidebarOpen = false;
	});

	let bootBannerDismissed = $state(
		typeof localStorage !== 'undefined'
			&& localStorage.getItem(BOOT_BANNER_DISMISSED_KEY) === '1'
	);
	function dismissBootBanner() {
		bootBannerDismissed = true;
		localStorage.setItem(BOOT_BANNER_DISMISSED_KEY, '1');
	}

	// Consume an OIDC redirect's URL fragment. The fragment used to carry
	// `#nasty_token=…` but the engine now sets the session via httpOnly
	// Set-Cookie, so the fragment is just a flag (`#oidc=1`) for "we just
	// came back from SSO, treat the session as live". `#oidc_error=…` still
	// carries a human-readable failure message.
	function consumeSsoFragment(): boolean {
		if (typeof window === 'undefined' || !window.location.hash) return false;
		const params = new URLSearchParams(window.location.hash.slice(1));
		const oidcOk = params.get('oidc') === '1';
		const err = params.get('oidc_error');
		if (oidcOk) {
			history.replaceState(null, '', window.location.pathname + window.location.search);
			return true;
		}
		if (err) {
			loginError = err;
			history.replaceState(null, '', window.location.pathname + window.location.search);
		}
		return false;
	}

	async function refreshSsoAvailability() {
		ssoEnabled = false;
		ssoAvailabilityKnown = false;
		try {
			const res = await fetch('/api/auth/oidc/available', { cache: 'no-store' });
			if (res.ok) {
				const body = await res.json();
				ssoEnabled = !!body.enabled;
				ssoAvailabilityKnown = true;
			} else if (res.status < 500) {
				ssoEnabled = false;
				ssoAvailabilityKnown = true;
			}
		} catch { /* Keep the disabled placeholder until capability detection succeeds. */ }
	}

	async function refreshWebauthnAvailability() {
		try {
			const res = await fetch('/api/auth/webauthn/available');
			if (res.ok) {
				const body = await res.json();
				webauthnHasCredentials = !!body.has_credentials;
			} else {
				webauthnHasCredentials = false;
			}
		} catch { webauthnHasCredentials = false; }
	}

	function startSso() {
		if (!ssoEnabled || !engineReady) return;
		window.location.assign('/api/auth/oidc/start');
	}

	// Engine version tracking — used to detect updates during reconnect
	let initialCommit: string | null = null;

	// Power menu
	let powerOpen = $state(false);
	let powering = $state(false);

	// Profile menu
	let profileOpen = $state(false);
	let helpOpen = $state(false);

	// ── Top-bar menus: ARIA menu semantics + keyboard model ──
	//
	// The Help / Account / Power popovers are non-modal `role="menu"`s: the
	// trigger owns aria-haspopup + aria-expanded, the panel owns role="menu" and
	// is labelled by its trigger, and every entry is `role="menuitem"` with
	// tabindex="-1" so Tab leaves the menu instead of walking each entry. Escape
	// closes the panel and puts focus back on its trigger; Arrow Up/Down and
	// Home/End move between entries (the index arithmetic lives in
	// `$lib/menu-nav.ts`, which is unit-tested: this environment has no DOM, so
	// the layout can only be checked structurally).
	//
	// Handlers live on the trigger and panel for arrow navigation, plus one
	// document-level Escape (see onDocumentKeydown) because element handlers only
	// fire when focus is inside the menu. The document handler exits immediately
	// unless a menu is actually open, so it cannot swallow Escape from dialogs or
	// unrelated controls.
	type TopbarMenu = 'help' | 'profile' | 'power';
	let helpPanel = $state<HTMLDivElement | null>(null);
	let profilePanel = $state<HTMLDivElement | null>(null);
	let powerPanel = $state<HTMLDivElement | null>(null);
	let helpTrigger = $state<HTMLButtonElement | null>(null);
	let profileTrigger = $state<HTMLButtonElement | null>(null);
	let powerTrigger = $state<HTMLButtonElement | null>(null);

	function isTopbarMenuOpen(id: TopbarMenu): boolean {
		return id === 'help' ? helpOpen : id === 'profile' ? profileOpen : powerOpen;
	}
	function setTopbarMenuOpen(id: TopbarMenu, open: boolean): void {
		if (id === 'help') helpOpen = open;
		else if (id === 'profile') profileOpen = open;
		else powerOpen = open;
	}
	function topbarTrigger(id: TopbarMenu): HTMLButtonElement | null {
		return id === 'help' ? helpTrigger : id === 'profile' ? profileTrigger : powerTrigger;
	}
	function topbarPanel(id: TopbarMenu): HTMLDivElement | null {
		return id === 'help' ? helpPanel : id === 'profile' ? profilePanel : powerPanel;
	}
	function closeTopbarMenus(): void {
		helpOpen = false;
		profileOpen = false;
		powerOpen = false;
	}
	function closeTopbarMenu(id: TopbarMenu): void {
		// Focus before closing: the panel unmounts on the next render, and a
		// focused node that disappears drops focus to <body>, losing the user's
		// place in the tab order.
		topbarTrigger(id)?.focus();
		setTopbarMenuOpen(id, false);
	}
	function toggleTopbarMenu(id: TopbarMenu): void {
		const open = !isTopbarMenuOpen(id);
		// Opening one closes the others: the three popovers used to be closed
		// independently, so opening the account menu left Help open underneath.
		closeTopbarMenus();
		if (open) setTopbarMenuOpen(id, true);
	}
	function menuItems(panel: HTMLDivElement | null): HTMLElement[] {
		if (!panel) return [];
		// `disabled` items are skipped so arrow keys never park focus on a
		// control the user cannot activate.
		return Array.from(panel.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'));
	}
	function focusMenuItem(panel: HTMLDivElement | null, index: number): void {
		if (!panel || index < 0) return;
		menuItems(panel)[index]?.focus();
	}
	function onTopbarTriggerKeydown(e: KeyboardEvent, id: TopbarMenu): void {
		if (e.key === 'Escape') {
			if (isTopbarMenuOpen(id)) {
				e.preventDefault();
				closeTopbarMenu(id);
			}
			return;
		}
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		e.preventDefault();
		const key: MenuNavKey = e.key === 'ArrowUp' ? 'ArrowUp' : 'ArrowDown';
		closeTopbarMenus();
		setTopbarMenuOpen(id, true);
		// The panel does not exist until this rune update renders, so the focus
		// move waits for the next tick. (`tick` alone is taken by the clock
		// counter below, hence the alias.)
		void nextTick().then(() => {
			const panel = topbarPanel(id);
			focusMenuItem(panel, nextMenuIndex(-1, menuItems(panel).length, key));
		});
	}
	function onTopbarPanelKeydown(e: KeyboardEvent, id: TopbarMenu): void {
		if (e.key === 'Escape') {
			e.preventDefault();
			closeTopbarMenu(id);
			return;
		}
		// Tab is deliberately NOT intercepted: a non-modal menu must not trap
		// focus. The wrapper's focusout handler closes the panel once focus
		// leaves it.
		if (!isMenuNavKey(e.key)) return;
		const panel = topbarPanel(id);
		const items = menuItems(panel);
		if (items.length === 0) return;
		e.preventDefault();
		const current = items.indexOf(document.activeElement as HTMLElement);
		focusMenuItem(panel, nextMenuIndex(current, items.length, e.key));
	}
	function onTopbarWrapperFocusOut(e: FocusEvent, id: TopbarMenu): void {
		// Tab (or a pointer press on a control outside) moved focus away from the
		// trigger/panel pair: close, without stealing focus back.
		const next = e.relatedTarget as Node | null;
		if (next && (topbarPanel(id)?.contains(next) || topbarTrigger(id)?.contains(next))) return;
		if (isTopbarMenuOpen(id)) setTopbarMenuOpen(id, false);
	}
	function onDocumentPointerDown(e: PointerEvent): void {
		if (!(helpOpen || profileOpen || powerOpen)) return;
		const target = e.target as Node | null;
		if (!target) return;
		const anchors: [HTMLDivElement | null, HTMLButtonElement | null][] = [
			[helpPanel, helpTrigger],
			[profilePanel, profileTrigger],
			[powerPanel, powerTrigger]
		];
		for (const [panel, trigger] of anchors) {
			// A press on the trigger's own panel/button is handled by the click
			// handlers; closing here would make the following click re-open it.
			if (panel?.contains(target) || trigger?.contains(target)) return;
		}
		closeTopbarMenus();
	}
	// One document listener dismisses any top-bar menu on a press outside it.
	// There was no outside-click dismissal before (only `onmouseleave`, which
	// closed a menu when the pointer merely passed over it: hostile to someone
	// who opened it with the keyboard).
	// Escape must close an open surface no matter where focus sits. The per-element
	// keydown handlers above only fire when the trigger or panel has focus, and a
	// programmatic or touch-driven click does not always move focus there - the E2E
	// gate caught exactly that: the menu opened and Escape left it open.
	//
	// ONE listener, ONE arbiter: `dispatchEscape()` names the topmost surface
	// registered in `$lib/dismiss-stack.ts`, and only that surface is closed. This
	// replaces the pairwise guards that used to live here and in the surfaces
	// themselves (an `if (paletteOpen) return;` in this handler, a second Escape
	// listener in the palette, a third in the task centre). A new shell surface now
	// registers itself; it does not need a boolean added to every other listener.
	function openTopbarMenuId(): TopbarMenu | null {
		return helpOpen ? 'help' : profileOpen ? 'profile' : powerOpen ? 'power' : null;
	}
	function onDocumentKeydown(e: KeyboardEvent): void {
		if (e.key !== 'Escape') return;
		const owner = dispatchEscape();
		if (!owner) return;
		// Only a surface this shell owns consumes the key. An id another host has
		// registered (the /desktop window manager, R1) is left untouched so its own
		// handler can act — swallowing it here would make Escape dead there.
		let handled = false;
		switch (owner) {
			case 'topbar-menu': {
				const open = openTopbarMenuId();
				// closeTopbarMenu restores focus to the trigger, for the same reason it
				// does in the per-element handler: the panel unmounts and focus would
				// fall to body.
				if (open) {
					closeTopbarMenu(open);
					handled = true;
				}
				break;
			}
			case 'drawer':
				closeMobileSidebar();
				handled = true;
				break;
			case 'command-palette':
				// The component performs the close (and restores focus); clearing the
				// binding is how the shell asks it to.
				paletteOpen = false;
				handled = true;
				break;
			case 'task-center':
				taskCenterOpen = false;
				handled = true;
				break;
		}
		if (handled) e.preventDefault();
	}
	onMount(() => {
		document.addEventListener('pointerdown', onDocumentPointerDown, true);
		document.addEventListener('keydown', onDocumentKeydown, true);
		return () => {
			document.removeEventListener('pointerdown', onDocumentPointerDown, true);
			document.removeEventListener('keydown', onDocumentKeydown, true);
		};
	});

	/**
	 * The ONE viewport listener (R2.1-07).
	 *
	 * `$lib/desktop-layout.svelte` is the single place a width becomes a mode, so
	 * the shell — which owns the viewport — is the only thing that measures it.
	 * Every consumer (the desktop page, the window frame's chrome, the app.css
	 * touch-target rule through `data-layout-mode`) reads that module instead of
	 * adding its own `window.innerWidth` check, which is what keeps "the mode that
	 * laid out this window" and "the mode that sized its buttons" the same fact.
	 *
	 * Reference-counted and idempotent: the shell can remount without leaking a
	 * listener, and unmounting removes it.
	 */
	onMount(() => startLayoutTracking());

	// ── Dismiss stack registration ──
	//
	// A surface joins the stack only while it is open; the effect cleanup pops it
	// by id. That cleanup runs on close, on unmount and on session teardown, so a
	// surface closed out of order (navigation closes the drawer while a menu is
	// open) cannot leave a phantom Escape owner behind. The command palette and
	// the task centre register themselves — they own their open state — while the
	// shell owns the drawer and the three top-bar menus.
	$effect(() => {
		if (!mobileSidebarOpen) return;
		pushSurface('drawer', { kind: 'drawer' });
		return () => {
			popSurface('drawer');
		};
	});
	$effect(() => {
		if (!helpOpen && !profileOpen && !powerOpen) return;
		pushSurface('topbar-menu', { kind: 'menu' });
		return () => {
			popSurface('topbar-menu');
		};
	});

	// SSH password auth warning
	const SSH_DISMISSED_KEY = 'nasty:ssh_password_auth_dismissed';
	let sshPasswordAuth = $state(false);
	let sshPasswordAuthDismissed = $state(
		typeof localStorage !== 'undefined' && localStorage.getItem(SSH_DISMISSED_KEY) === '1'
	);
	async function checkSshStatus() {
		if (!connected || !isManagementRole(authInfo?.role) || sshPasswordAuthDismissed) return;
		try {
			const result = await getClient().call<{ password_auth: boolean; keys: string[] }>('system.ssh.status');
			sshPasswordAuth = result.password_auth;
		} catch { /* ignore */ }
	}
	function dismissSshPasswordAuth() {
		sshPasswordAuthDismissed = true;
		sshPasswordAuth = false;
		localStorage.setItem(SSH_DISMISSED_KEY, '1');
	}

	// Config backup warning
	const BACKUP_DISMISSED_KEY = 'nasty:system_recovery_backup_dismissed:v1';
	let configBackupMissing = $state(false);
	let configBackupDismissed = $state(
		typeof localStorage !== 'undefined' && localStorage.getItem(BACKUP_DISMISSED_KEY) === '1'
	);
	async function checkConfigBackup() {
		if (!connected || authInfo?.role !== 'admin' || configBackupDismissed) return;
		try {
			const requiredSources: string[] = [...CORE_RECOVERY_PATHS];
			try {
				const readiness = await getClient().call<SecureBootReadinessReport>('system.secure_boot.readiness');
				if (readiness.sbctl_keys_already_generated) {
					requiredSources.push(SECURE_BOOT_RECOVERY_SOURCE.path);
				}
			} catch { /* Secure Boot is optional. */ }
			const profiles = await getClient().call<BackupProfile[]>('backup.profile.list');
			configBackupMissing = !profiles.some(profile =>
				profile.enabled
				&& profile.repo_initialized
				&& profile.last_run?.success === true
				&& requiredSources.every(source => profile.sources.includes(source))
			);
		} catch { /* ignore */ }
	}
	function dismissConfigBackup() {
		configBackupDismissed = true;
		configBackupMissing = false;
		localStorage.setItem(BACKUP_DISMISSED_KEY, '1');
	}

	// Forced password change
	let showPasswordChange = $state(false);
	let newPassword = $state('');
	let confirmPassword = $state('');
	let passwordError = $state('');

	// Sidebar collapse — default collapsed on mobile (<768px), expanded on desktop.
	// Persisted in localStorage so the user's choice sticks.
	const SIDEBAR_KEY = 'nasty:sidebar_collapsed';
	let sidebarCollapsed = $state(
		typeof localStorage !== 'undefined'
			? localStorage.getItem(SIDEBAR_KEY) === '1'
				|| (localStorage.getItem(SIDEBAR_KEY) === null && typeof window !== 'undefined' && window.innerWidth < 768)
			: false
	);
	function toggleSidebar() {
		sidebarCollapsed = !sidebarCollapsed;
		localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed ? '1' : '0');
	}

	// Version and release status shown in the sidebar footer.
	let sysInfo: { hostname: string; version: string; kernel: string; bcachefs_version: string; bcachefs_commit: string | null; bcachefs_pinned_ref: string | null; bcachefs_recommended_ref: string | null; bcachefs_is_custom: boolean; bcachefs_debug_checks: boolean; kvm_available: boolean; is_virtual: boolean } | null = $state(null);
	let releaseInfo: UpdateInfo | null = $state(null);
	let releaseRequestState: ReleaseUpdateRequestState = $state('idle');
	let releaseRequest = 0;
	const RELEASE_UPDATE_POLL_MS = 5 * 60_000;
	let releaseUpdatePoll: ReturnType<typeof setTimeout> | null = null;
	let releaseUpdatePolling = false;
	let releaseUpdateRefresh: Promise<void> | null = null;
	let releaseUpdate = $derived(releaseUpdateDisplay(releaseInfo, releaseRequestState));
	let releaseUpdateClass = $derived(
		releaseUpdate.kind === 'current' ? 'text-success-foreground'
		: releaseUpdate.kind === 'available' ? 'text-warning-foreground'
		: 'text-muted-foreground'
	);
	setContext(NAVIGATION_CONTEXT, {
		get kvmAvailable() { return sysInfo?.kvm_available === true; },
		get role() { return authInfo?.role; }
	});

	// ── First-run setup wizard (/welcome) ──────────────────────────────────
	//
	// The wizard's completion / skip / resume step is persisted SERVER-SIDE in
	// `system.settings.*` (key `setup_wizard`), not localStorage: a different
	// browser must see the same answer. The shell only decides whether to open
	// the wizard once, right after an admin logs in, and only while the box is
	// not already set up by the dashboard checklist's own definition. It never
	// navigates the operator back afterwards, so the wizard's links out to
	// /filesystems, /services, /tls and /vpn keep working.
	//
	// `must_change_password` is the one signal no read-only RPC exposes; the
	// admin step needs it to say whether the account is still in its default
	// state. The value is the session's own flag — never another account's.
	setContext(SETUP_SESSION_CONTEXT, {
		get mustChangePassword() { return !!authInfo?.must_change_password; },
		get username() { return authInfo?.username ?? null; }
	} satisfies SetupSessionContext);

	// Plain (non-reactive) guard: the probe must run at most once per session,
	// not on every refresh trigger. Reset on logout so the next admin is asked.
	let setupProbeStarted = false;

	function probeValue<T>(results: PromiseSettledResult<unknown>[], index: number): T | null {
		const entry = results[index];
		return entry !== undefined && entry.status === 'fulfilled' ? (entry.value as T) : null;
	}

	/**
	 * The one-shot probe behind the auto-open decision.
	 *
	 * It reads the same three facts the dashboard checklist uses — filesystem
	 * (`fs.list`), any share (`share.*.list`) and a backup schedule
	 * (`backup.schedule.list`) — because `setupAppears()` reuses the
	 * checklist's own "is there observed work left?" rule. A failed probe leaves
	 * facts unknown and therefore never redirects.
	 */
	async function maybeOpenSetupWizard(persistence: SetupPersistence): Promise<void> {
		if (setupProbeStarted) return;
		if (!connected || authInfo?.role !== 'admin') return;
		if (showLogin || showPasswordChange) return;
		if (isPublicShare || isPortalRoute) return;
		setupProbeStarted = true;
		const client = getClient();
		const shareMethods = [
			'share.nfs.list',
			'share.smb.list',
			'share.iscsi.list',
			'share.nvmeof.list'
		] as const;
		try {
			const results = await Promise.allSettled([
				client.call<Filesystem[]>('fs.list'),
				...shareMethods.map((method) => client.call<unknown[]>(method)),
				client.call<BackupScheduleEntry[]>('backup.schedule.list')
			]);
			const filesystems = probeValue<Filesystem[]>(results, 0);
			const shareSizes = shareMethods.map((_, offset) => {
				const entry = results[1 + offset];
				if (!entry || entry.status !== 'fulfilled') return null;
				return Array.isArray(entry.value) ? entry.value.length : 0;
			});
			const schedule = probeValue<BackupScheduleEntry[]>(results, 1 + shareMethods.length);
			const signals: SetupSignals = {
				role: authInfo?.role ?? null,
				hasFilesystem: filesystems === null ? null : filesystems.length > 0,
				hasShare: hasAnyShare(shareSizes),
				hasBackupSchedule: schedule === null ? null : schedule.length > 0
			};
			if (
				page.url.pathname !== '/welcome' &&
				setupAppears(persistence, signals)
			) {
				// The wizard opens OVER the landing, it does not cancel it: R2-08
				// keeps the debt armed so that leaving the wizard lands the admin on
				// the desktop instead of the classic dashboard. (`/welcome` itself
				// postpones the decision — see `landingDecision`.)
				landingReason = 'login';
				await goto('/welcome', { replaceState: true });
			}
		} catch {
			/* A failed probe must not pull the operator out of the page. */
		}
	}

	function onSetupSettings(settings: Record<string, unknown>): void {
		const persistence = readSetupPersistence(settings);
		if (!persistence || !persistence.supported) return;
		if (persistence.completed || persistence.skipped) return;
		if (authInfo?.role !== 'admin') return;
		void maybeOpenSetupWizard(persistence);
	}

	// bcachefs "update available": the pin differs from the version this
	// ATNAS build ships, so a one-click sync is offered. Distinct from
	// "reboot pending" (bcachefs_is_custom), which the restart banner owns.
	const bcachefsUpdateAvail = $derived.by(() => {
		const rec = sysInfo?.bcachefs_recommended_ref;
		return !!rec && rec !== sysInfo?.bcachefs_pinned_ref;
	});
	const BCACHEFS_CHIP_SWITCH_KEY = 'nasty:bcachefs-chip-switch';
	let bcachefsSwitching = $state(false);
	let bcachefsSwitchPoll: ReturnType<typeof setInterval> | null = null;

	function writeBcachefsSwitchMarker(active: boolean) {
		if (typeof window === 'undefined') return;
		if (active) sessionStorage.setItem(BCACHEFS_CHIP_SWITCH_KEY, '1');
		else sessionStorage.removeItem(BCACHEFS_CHIP_SWITCH_KEY);
	}

	function hasBcachefsSwitchMarker(): boolean {
		return typeof window !== 'undefined' && sessionStorage.getItem(BCACHEFS_CHIP_SWITCH_KEY) === '1';
	}

	function stopBcachefsSwitchPolling() {
		if (bcachefsSwitchPoll) {
			clearInterval(bcachefsSwitchPoll);
			bcachefsSwitchPoll = null;
		}
		getClient().setAggressiveReconnect(false);
	}

	function finishBcachefsSwitch(status: UpdateStatus) {
		if (!bcachefsSwitching && !hasBcachefsSwitchMarker()) return;
		stopBcachefsSwitchPolling();
		writeBcachefsSwitchMarker(false);
		bcachefsSwitching = false;
		sysInfoRefresh.triggerReconcile();
		if (status.state === 'success') {
			if (status.webui_changed) refreshState.set();
			if (status.reboot_required) rebootState.set();
		} else if (status.state === 'failed') {
			showError('bcachefs switch failed. Open Update for details.');
		}
	}

	function startBcachefsSwitchPolling() {
		bcachefsSwitching = true;
		const client = getClient();
		client.setAggressiveReconnect(true);
		if (bcachefsSwitchPoll) return;
		bcachefsSwitchPoll = setInterval(async () => {
			try {
				const status = await client.call<UpdateStatus>('system.update.status');
				if (status.state !== 'running') finishBcachefsSwitch(status);
			} catch {
				// Activation may briefly restart the engine; reconnect resumes polling.
			}
		}, 3000);
	}

	async function reconcileBcachefsSwitch() {
		try {
			const status = await getClient().call<UpdateStatus>('system.update.status', undefined, 300000);
			if (status.state === 'running') startBcachefsSwitchPolling();
			else finishBcachefsSwitch(status);
		} catch {
			startBcachefsSwitchPolling();
		}
	}

	async function switchBcachefsFromChip() {
		const recommendedRef = sysInfo?.bcachefs_recommended_ref;
		if (authInfo?.role !== 'admin' || !recommendedRef || bcachefsSwitching) return;
		if (!await confirm(
			`Switch bcachefs to ${recommendedRef}?`,
			`This re-pins bcachefs-tools to ${recommendedRef} — the version bundled with this ATNAS release — and rebuilds immediately. You may need to reboot afterward to load the new kernel module.`,
			{ confirmLabel: 'Switch', cancelLabel: 'Cancel' }
		)) return;

		const version = await withToast(() => getClient().call<VersionInfo>('system.version.get'));
		if (!version) return;
		const inputs = buildBcachefsSyncInputs(version.inputs, recommendedRef);
		if (!inputs) {
			showError('The bcachefs-tools input is missing from the system version configuration.');
			return;
		}

		bcachefsSwitching = true;
		writeBcachefsSwitchMarker(true);
		getClient().setAggressiveReconnect(true);
		const result = await withToast(
			() => getClient().call('system.version.switch', { inputs }, 120000),
			'bcachefs switch started'
		);
		if (result !== undefined) startBcachefsSwitchPolling();
		else await reconcileBcachefsSwitch();
	}
	let clock24h = $state(true);

	// Network rollback countdown — ticks once per second while a rollback is
	// pending so the banner can show "Xs left to keep changes". Auto-clears
	// the local store at deadline; the engine has already reverted by then.
	//
	// `tick` is just a re-run trigger for the $derived; the actual time is
	// read from Date.now() at derivation time so the very first frame after
	// `pending` appears is correct. (Storing a `nowSec` $state initialized
	// at layout mount made the first render show seconds-remaining computed
	// against page-load time — visible as a brief "429s"-style flash before
	// the first interval tick corrected it.)
	let tick = $state(0);
	$effect(() => {
		if (!rollbackState.pending) return;
		const handle = setInterval(() => {
			tick++;
			if (
				rollbackState.pending &&
				Math.floor(Date.now() / 1000) >= rollbackState.pending.revertAtUnix
			) {
				reconcileExpiredRollback();
			}
		}, 1000);
		return () => clearInterval(handle);
	});
	let rollbackSecondsLeft = $derived.by(() => {
		void tick;
		if (!rollbackState.pending) return 0;
		return Math.max(0, rollbackState.pending.revertAtUnix - Math.floor(Date.now() / 1000));
	});

	$effect(() => {
		const _r = sysInfoRefresh.count; // track refresh triggers
		if (connected && isManagementRole(authInfo?.role)) {
			getClient().call('system.info').then((info: any) => { sysInfo = info; }).catch(() => {});
			getClient().call('system.settings.get').then((s: any) => {
				clock24h = s.clock_24h ?? true;
				tempUnit.set(s.temp_unit ?? 'celsius');
				// The wizard's persisted state rides the same document the
				// clock/temperature settings already come from — no extra fetch.
				onSetupSettings(s as Record<string, unknown>);
			}).catch(() => {});
		}
	});

	async function loadReleaseUpdate() {
		const request = ++releaseRequest;
		releaseRequestState = 'loading';
		setReleaseUpdateSnapshot(releaseInfo, 'loading');
		try {
			let info = await getClient().call<UpdateInfo>('system.update.version');
			if (request !== releaseRequest) return;
			releaseInfo = info;
			// The local endpoint is cheap and may gain a cached result later. Only
			// fall through to the remote lookup when the status is still unknown.
			if (shouldCheckReleaseUpdate(info)) {
				info = await requestReleaseUpdateCheck(getClient(), 'cached');
				if (request !== releaseRequest) return;
				releaseInfo = info;
			}
			releaseRequestState = 'ready';
			publishReleaseUpdate(releaseInfo, 'ready');
		} catch {
			if (request === releaseRequest) {
				releaseRequestState = 'failed';
				publishReleaseUpdate(releaseInfo, 'failed');
			}
		}
	}

	function refreshReleaseUpdate() {
		if (releaseUpdateRefresh) return releaseUpdateRefresh;
		const request = loadReleaseUpdate();
		releaseUpdateRefresh = request;
		void request.finally(() => {
			if (releaseUpdateRefresh === request) releaseUpdateRefresh = null;
		});
		return request;
	}

	function scheduleReleaseUpdatePoll() {
		if (!releaseUpdatePolling) return;
		if (releaseUpdatePoll) clearTimeout(releaseUpdatePoll);
		releaseUpdatePoll = setTimeout(async () => {
			releaseUpdatePoll = null;
			if (connected && isManagementRole(authInfo?.role) && !document.hidden) {
				await refreshReleaseUpdate();
			}
			scheduleReleaseUpdatePoll();
		}, RELEASE_UPDATE_POLL_MS);
	}

	function triggerReleaseUpdateRefresh() {
		if (!connected || !isManagementRole(authInfo?.role) || document.hidden) return;
		if (releaseUpdatePoll) {
			clearTimeout(releaseUpdatePoll);
			releaseUpdatePoll = null;
		}
		void refreshReleaseUpdate().finally(scheduleReleaseUpdatePoll);
	}

	function handleReleaseUpdateVisibility() {
		if (!document.hidden) triggerReleaseUpdateRefresh();
	}

	function handleReleaseUpdateChanged(event: Event) {
		if (!connected || !isManagementRole(authInfo?.role)) return;
		const detail = (event as CustomEvent<ReleaseUpdateChangedDetail>).detail;
		releaseRequest++;
		releaseInfo = detail.info;
		releaseRequestState = detail.requestState;
	}

	async function checkAuth() {
		if (!connected) return;
		try {
			// Cookie auth: same-origin fetch sends `nasty_session` automatically.
			const res = await fetch('/api/auth/check');
			if (res.status === 401) {
				resetClient();
				location.reload();
			}
		} catch { /* network error — reconnect spinner handles this */ }
	}

	function checkRebootRequired() {
		if (connected && isManagementRole(authInfo?.role)) {
			getClient().call<boolean>('system.reboot_required').then((v) => {
				if (v) rebootState.set(); else rebootState.clear();
			}).catch(() => {});
		}
	}

	// Persistent sidebar status band (#528): poll the aggregated system status
	// (level + headline + in-progress array operations). Null = hide the band
	// (e.g. older engine without the RPC), so it degrades gracefully.
	let systemStatus = $state<SystemStatus | null>(null);
	// The desktop's top bar shows the SAME snapshot (R2-08). It reads it through
	// a context instead of polling `system.status` a second time: one poller, two
	// renderings, and the sidebar band and the desktop top bar cannot disagree
	// about "is anything wrong right now".
	setContext(SHELL_STATUS_CONTEXT, {
		get status() { return systemStatus; }
	});
	let statusExpanded = $state(false);
	// The shell owns the globally-visible live region. Its text changes only when
	// a poll reveals a start/finish transition (never on a plain re-poll); the
	// Operations page renders its own richer region (failure outcomes) and this
	// one stays silent while that route is open to avoid double announcements.
	let operationAnnouncement = $state('');
	let lastOperationSnapshots: ReturnType<typeof activeOperationSnapshots> | null = null;
	const onOperationsRoute = $derived(
		page.url.pathname === '/operations' || page.url.pathname.startsWith('/operations/')
	);
	// Literal Tailwind classes (purge-safe) chosen by level — green Healthy /
	// amber Activity / red Critical, per #528.
	const statusDot = $derived(
		systemStatus?.level === 'critical' ? 'bg-red-500'
		: systemStatus?.level === 'activity' ? 'bg-amber-500'
		: 'bg-green-500'
	);
	const statusText = $derived(
		systemStatus?.level === 'critical' ? 'text-destructive-foreground'
		: systemStatus?.level === 'activity' ? 'text-warning-foreground'
		: 'text-success-foreground'
	);
	const statusHasDetail = $derived(
		!!systemStatus && (systemStatus.operations.length > 0
			|| systemStatus.critical_count + systemStatus.warning_count > 0)
	);
	function refreshSystemStatus() {
		if (!connected || !isManagementRole(authInfo?.role) || document.hidden) return;
		getClient().call<SystemStatus>('system.status')
			.then((s) => {
				const snapshots = activeOperationSnapshots(s.operations);
				// Update the baseline even while suppressed, so leaving /operations
				// does not replay transitions that happened while the page owned them.
				if (!onOperationsRoute) {
					const message = formatOperationTransitions(
						diffOperationSnapshots(lastOperationSnapshots, snapshots)
					);
					if (message) operationAnnouncement = message;
				}
				lastOperationSnapshots = snapshots;
				systemStatus = s;
			})
			.catch(() => {});
	}

	$effect(() => {
		if (connected) checkRebootRequired();
	});
	$effect(() => {
		if (connected) refreshSystemStatus();
	});

	// ── Global task centre (top-bar panel) ──
	//
	// One place for "what is the machine doing right now", the way DSM's top-bar
	// task centre works. Every row comes from an RPC the WebUI already calls for
	// the page that owns that kind of work, so the panel cannot invent a number
	// and cannot disagree with the page it links to:
	//
	//   system.operations.list            scrubs, evacuations/removals, reconcile,
	//                                     copygc, in-flight file copies + last
	//                                     scrub outcome (→ /operations)
	//   backup.jobs.list                  init / run / check / restore jobs
	//                                     (→ /backups); backup.profile.list only
	//                                     names the profile
	//   snapshot_files.restore.status     one call per mounted filesystem from
	//                                     fs.list (→ /snapshots)
	//   downloads.list                    queued / running / finished downloads
	//                                     (→ /downloads)
	//
	// The aggregation itself is pure and unit-tested in `$lib/task-center.ts`;
	// this block is only fetching. `alerts.list` does not exist (the engine has
	// `system.alerts`, which is *active* occurrences the sidebar band already
	// shows), so alerts are deliberately not part of these rows.
	let taskSources = $state<TaskCenterSources>({});
	let taskLoading = $state(false);
	// Non-reactive: a poll already in flight is simply skipped, and bumping
	// `taskRequest` (logout) invalidates whatever it eventually returns.
	let taskFetching = false;
	let taskRequest = 0;
	const TASK_CENTER_RESTORE_FS_LIMIT = 8;

	const taskCenter = $derived(buildTaskCenter(taskSources));

	/**
	 * One source, one slot. A rejecting call lands in its own `error` and every
	 * other source keeps its rows, which is the whole point: a source an older
	 * engine does not implement, or one that is briefly refused, must not blank
	 * the panel.
	 */
	async function fetchTaskSource<T>(
		call: () => Promise<T[]>
	): Promise<SourceState<T>> {
		try {
			return { data: await call(), error: null };
		} catch (error) {
			return { data: null, error: error instanceof Error ? error.message : String(error) };
		}
	}

	/**
	 * Snapshot restores live behind a per-filesystem RPC, so the source is
	 * "fs.list then one status call per mounted filesystem". One filesystem
	 * failing is not the source failing: the rest still contribute, and the
	 * source is only marked degraded when some of them failed.
	 */
	async function fetchTaskRestores(): Promise<SourceState<SnapshotRestoreJob>> {
		try {
			const filesystems = await getClient().call<Filesystem[]>('fs.list');
			const mounted = filesystems
				.filter((filesystem) => filesystem.mounted)
				.slice(0, TASK_CENTER_RESTORE_FS_LIMIT);
			const results = await Promise.allSettled(
				mounted.map((filesystem) =>
					getClient().call<SnapshotRestoreJob[]>('snapshot_files.restore.status', {
						filesystem: filesystem.name
					})
				)
			);
			const jobs: SnapshotRestoreJob[] = [];
			let refused = 0;
			for (const result of results) {
				if (result.status === 'fulfilled') jobs.push(...result.value);
				else refused++;
			}
			return {
				data: jobs,
				error: refused > 0 ? `${refused}/${mounted.length} filesystems refused` : null
			};
		} catch (error) {
			return { data: null, error: error instanceof Error ? error.message : String(error) };
		}
	}

	/**
	 * Refresh every task-centre source.
	 *
	 * Polling: the panel does NOT own a timer. It rides the shell's existing 20 s
	 * `system.status` interval (see `onMount`) plus one refresh when it is opened,
	 * and skips while the tab is hidden — the same guards `refreshSystemStatus`
	 * uses. That keeps the badge honest without a second fast poller.
	 */
	async function refreshTaskCenter(): Promise<void> {
		if (!connected || !isManagementRole(authInfo?.role) || document.hidden) return;
		if (taskFetching) return;
		taskFetching = true;
		const request = ++taskRequest;
		taskLoading = true;
		const client = getClient();
		try {
			const [operations, backups, profiles, downloads, appDeploys, photoBackups, restores] = await Promise.all([
				fetchTaskSource<Operation>(() =>
					client.call<Operation[]>('system.operations.list')
				),
				fetchTaskSource<BackupJob>(() => client.call<BackupJob[]>('backup.jobs.list', {})),
				fetchTaskSource<BackupProfile>(() =>
					client.call<BackupProfile[]>('backup.profile.list')
				),
				fetchTaskSource<DownloadJob>(() => client.call<DownloadJob[]>('downloads.list')),
				// App deploys the engine recorded (jobs.list, kind prefix pps.).
				// Failing here is isolated to its own slot like every other source.
				fetchTaskSource<DeployJob>(() =>
					client.call<DeployJob[]>('jobs.list', { kind: 'apps.', limit: 50 })
				),
				// Phone backups: one account's devices, flattened to the ones with a
				// run. The engine reports the run when the phone finishes it, so this
				// source never claims a running row.
				fetchTaskSource<PhotoBackupDevice>(() =>
					client
						.call<{ devices: PhotoBackupDevice[] }>('photos.backup.status')
						.then((status) => status.devices ?? [])
				),
				fetchTaskRestores()
			]);
			// A logout (or a newer round) invalidated this one: drop the result
			// rather than repopulating a panel nobody is signed in to.
			if (request !== taskRequest) return;
			const backupProfileNames: Record<string, string> = {};
			for (const profile of profiles.data ?? []) backupProfileNames[profile.id] = profile.name;
			taskSources = {
				operations,
				backups,
				downloads,
				snapshots: restores,
				appDeploy: appDeploys,
				photoBackup: photoBackups,
				backupProfileNames
			};
		} finally {
			taskFetching = false;
			if (request === taskRequest) taskLoading = false;
		}
	}

	$effect(() => {
		if (connected) void refreshTaskCenter();
	});

	// Recover any pending rollback the server is tracking — covers the
	// "user changed mgmt-iface IP and reconnected on the new address"
	// case, where the original session that initiated the change has
	// already been torn down. The txn is still alive server-side; this
	// fetch puts the banner back so the user can confirm.
	$effect(() => {
		if (connected && authInfo?.role === 'admin') loadPendingRollback();
	});

	// Clock
	let now = $state(new Date());
	// `Intl.DateTimeFormat(undefined, …)` follows the browser language, so a
	// Chinese UI on an English browser still printed `AM`/`PM` and English digit
	// grouping. `formatTime` resolves `i18n.locale` on every call, so the header
	// clock re-renders when the operator switches language.
	const clockText = $derived(formatTime(now, { timeStyle: 'medium', hour12: !clock24h }));

	let reconnecting = $state(false);
	// Debounce timer for the reconnect overlay. WebSocket disconnects of
	// well under a second happen routinely (page navigations, NixOS
	// activations restarting the engine in ~2s, transient network blips
	// behind a Caddy reverse_proxy, etc.) and the WS auto-reconnects fast
	// enough that flashing the full-screen overlay just makes the UI feel
	// flaky. Only show the overlay if the disconnect persists past this
	// threshold; if reconnect happens first we cancel the pending state-
	// change and the user sees nothing.
	let reconnectingTimer: ReturnType<typeof setTimeout> | null = null;
	const RECONNECT_OVERLAY_DELAY_MS = 800;

	// Public guest-share pages (/share/[token]) are the one route group that
	// renders without a session: a recipient who was handed a link has no
	// ATNAS account. We skip the auth probe + WebSocket entirely and render
	// the page bare (no sidebar, no login gate) — it talks to the engine
	// only through the unauthenticated /api/public/share/* endpoints.
	const isPublicShare = $derived(page.url.pathname.startsWith('/share/'));
	const isPortalRoute = $derived(
		page.url.pathname === '/portal' || page.url.pathname.startsWith('/portal/')
	);

	const onReconnect = async () => {
		dbg(`reconnect cb fired — clearing powering=${powering}, reconnecting=${reconnecting}, timer=${reconnectingTimer ? 'armed' : 'none'}`);
		powering = false;
		if (reconnectingTimer) {
			clearTimeout(reconnectingTimer);
			reconnectingTimer = null;
		}
		reconnecting = false;
		if (authInfo?.role === 'admin') void recoverPendingRollback();
		// Check if engine was updated while we were disconnected.
		// If the commit changed, the WebUI bundle likely changed too — force reload.
		try {
			const res = await fetch('/health');
			const health = await res.json();
			if (initialCommit && health.commit && health.commit !== initialCommit) {
				console.log(`Engine commit changed: ${initialCommit} → ${health.commit} — reloading`);
				location.reload();
				return;
			}
		} catch { /* health check failed, continue with stale UI */ }
		// Engine binary is the same, but the kernel/bcachefs module may have
		// changed underneath (e.g. a bcachefs-tools-only bump rebuilt the DKMS
		// module without moving the engine commit). The footer reads
		// system.info, which is fetched once on connect and cached client-side
		// — without this trigger it shows the pre-reboot version until the
		// user hits cmd+R.
		sysInfoRefresh.trigger();
		if (bcachefsSwitching) void reconcileBcachefsSwitch();
		triggerReleaseUpdateRefresh();
	};
	const onDisconnect = () => {
		dbg(`disconnect cb fired — arming ${RECONNECT_OVERLAY_DELAY_MS}ms reconnect-overlay timer (powering=${powering}, prior timer=${reconnectingTimer ? 'rearming' : 'fresh'})`);
		if (reconnectingTimer) clearTimeout(reconnectingTimer);
		reconnectingTimer = setTimeout(() => {
			dbg(`reconnect-overlay timer fired — reconnecting=true (powering=${powering})`);
			reconnecting = true;
			reconnectingTimer = null;
		}, RECONNECT_OVERLAY_DELAY_MS);
	};
	let lifecycleClient: ReturnType<typeof getClient> | null = null;
	function bindClientLifecycle(client: ReturnType<typeof getClient>) {
		if (lifecycleClient === client) return;
		lifecycleClient?.offReconnect(onReconnect);
		lifecycleClient?.offDisconnect(onDisconnect);
		lifecycleClient = client;
		client.onReconnect(onReconnect);
		client.onDisconnect(onDisconnect);
	}

	onMount(() => {
		if (isPublicShare) return;
		releaseUpdatePolling = true;
		tryConnect();
		window.addEventListener(RECOVERY_BACKUP_CHANGED_EVENT, checkConfigBackup);
		window.addEventListener(RELEASE_UPDATE_CHANGED_EVENT, handleReleaseUpdateChanged);
		document.addEventListener('visibilitychange', handleReleaseUpdateVisibility);
		const tick = setInterval(() => { now = new Date(); }, 1000);
		const rebootPoll = setInterval(checkRebootRequired, 30_000);
		const statusPoll = setInterval(() => {
			refreshSystemStatus();
			// Same cadence, no second poller: the task centre's badge has to be
			// truthful without the panel being open, so it rides this interval.
			void refreshTaskCenter();
		}, 20_000);
		const authPoll = setInterval(checkAuth, 60_000);
		const sshPoll = setInterval(checkSshStatus, 30_000);
		const backupPoll = setInterval(checkConfigBackup, 30_000);
		return () => {
			releaseUpdatePolling = false;
			startupAbortController?.abort();
			startupAbortController = null;
			stopBcachefsSwitchPolling();
			if (reconnectingTimer) clearTimeout(reconnectingTimer);
			if (releaseUpdatePoll) clearTimeout(releaseUpdatePoll);
			lifecycleClient?.offReconnect(onReconnect);
			lifecycleClient?.offDisconnect(onDisconnect);
			lifecycleClient?.disconnect();
			lifecycleClient = null;
			clearInterval(sshPoll);
			clearInterval(backupPoll);
			clearInterval(tick);
			clearInterval(rebootPoll);
			clearInterval(statusPoll);
			clearInterval(authPoll);
			window.removeEventListener(RECOVERY_BACKUP_CHANGED_EVENT, checkConfigBackup);
			window.removeEventListener(RELEASE_UPDATE_CHANGED_EVENT, handleReleaseUpdateChanged);
			document.removeEventListener('visibilitychange', handleReleaseUpdateVisibility);
		};
	});

	async function tryConnect() {
		consumeSsoFragment();
		startupAbortController?.abort();
		const controller = new AbortController();
		startupAbortController = controller;

		// Caddy serves the WebUI before atnas-engine binds its API port.
		// Treat an initial gateway/network failure as "still waiting" and
		// keep the login controls disabled until boot status is reachable.
		for (;;) {
			const ready = await pollEngineUntilReady({
				onStatus: (status) => { bootStatus = status; },
				signal: controller.signal,
			});
			if (!ready || controller.signal.aborted) return;

			try {
				const probe = await fetch('/api/auth/check', {
					cache: 'no-store',
					signal: controller.signal,
				});
				if (probe.status === 200) break;
				if (probe.status >= 500) {
					bootStatus = waitingBootStatus();
					await new Promise((resolve) => setTimeout(resolve, 600));
					continue;
				}
				void refreshSsoAvailability();
				void refreshWebauthnAvailability();
				// A page load that finds no live session is a 401 like any other, and
				// the session reset has to fire here too (DESKTOP.md §4.2). Without
				// it, a tab that reloaded after its session was revoked kept the
				// desktop store's persisted window set, and the NEXT login restored
				// the previous session's windows — the stale-window defect R2-08 has
				// to prove absent. `resetClient()` also bumps the session generation,
				// so any window left in memory can never become "active" again.
				resetClient();
				showLogin = true;
				startupAbortController = null;
				return;
			} catch {
				if (controller.signal.aborted) return;
				bootStatus = waitingBootStatus();
				await new Promise((resolve) => setTimeout(resolve, 600));
			}
		}
		startupAbortController = null;

		// Probe the cookie before opening a WS — saves us from the WS auth
		// timeout when the user isn't logged in yet.
		try {
			const client = getClient();
			bindClientLifecycle(client);
			authInfo = await client.connect();
			// The destination is decided by the shell's single landing effect
			// ($lib/desktop-entry.ts), not here: `connected` is what arms it, and
			// having one call site is what stops the login path, the guard and the
			// setup wizard from disagreeing (R2-08).
			connected = true;
			showLogin = false;
			if (authInfo.role === 'admin' && hasBcachefsSwitchMarker()) {
				bcachefsSwitching = true;
				void reconcileBcachefsSwitch();
			}
			if (isManagementRole(authInfo.role)) {
				checkSshStatus();
				checkConfigBackup();
				triggerReleaseUpdateRefresh();
			}
			// Capture engine commit on first connect for reconnect version check
			if (!initialCommit) {
				try {
					const health = await fetch('/health').then(r => r.json());
					initialCommit = health.commit ?? null;
				} catch { /* ignore */ }
			}
			showPasswordChange = !!authInfo?.must_change_password;
		} catch (e) {
			resetClient();
			refreshSsoAvailability();
			refreshWebauthnAvailability();
			showLogin = true;
			// The session is gone; whoever signs in next deserves a fresh
			// first-run decision (the probe guard is per signed-in session).
			setupProbeStarted = false;
			if (e instanceof Error && e.message !== 'WebSocket connection failed') {
				showError('Session expired, please sign in again');
			}
		}
	}

	async function handleLogin() {
		if (loginDisabled) return;
		loginError = '';
		loginPending = true;
		try {
			await doLogin(loginUser, loginPass);
			loginPass = '';
			// A credential ceremony just succeeded: the shell now owes the
			// operator a destination (R2-08, `$lib/desktop-entry.ts`). The session
			// expiry path lands here too — a 401 reloads into this same form, and
			// signing in again returns to the desktop because of this line.
			landingReason = 'login';
			await tryConnect();
		} catch (e) {
			if (e instanceof EngineUnavailableError) {
				bootStatus = waitingBootStatus();
				await tryConnect();
			} else {
				landingReason = null;
				loginError = e instanceof Error ? e.message : 'Login failed';
			}
		} finally {
			loginPending = false;
		}
	}

	// WebAuthn sign-in (issue #289 PR #2). Visible alongside the
	// password form when the browser exposes the WebAuthn API and
	// the operator has typed a username. Same lockout/audit machinery
	// on the server side as the password path, so this isn't an
	// alternative "bypass" — just a credential-only login flow.
	let webauthnPending = $state(false);
	const webauthnLoginSupported = $derived(
		typeof window !== 'undefined'
			&& 'PublicKeyCredential' in window
			&& typeof navigator !== 'undefined'
			&& !!navigator.credentials?.get,
	);
	const engineReady = $derived(bootStatus !== null && bootStatus.overall !== 'booting');
	const loginDisabled = $derived(!engineReady || loginPending || webauthnPending);
	const showSsoLogin = $derived(!engineReady || !ssoAvailabilityKnown || ssoEnabled);
	const completedBootPhases = $derived(
		bootStatus?.phases.filter((phase) => phase.state === 'ok' || phase.state === 'failed').length ?? 0,
	);
	const bootProgressPercent = $derived(
		bootStatus?.phases.length
			? Math.round(completedBootPhases / bootStatus.phases.length * 100)
			: undefined,
	);

	async function handleWebauthnLogin() {
		loginError = '';
		const username = loginUser.trim();
		if (!username) {
			loginError = 'Enter your username first.';
			return;
		}
		webauthnPending = true;
		try {
			await doLoginWebauthn(username);
			loginPass = '';
			// Same landing debt as the password path: a ceremony just succeeded.
			landingReason = 'login';
			await tryConnect();
		} catch (e) {
			landingReason = null;
			loginError = e instanceof Error ? e.message : 'Sign-in failed';
		} finally {
			webauthnPending = false;
		}
	}

	async function handlePasswordChange() {
		passwordError = '';
		if (newPassword.length < 8) {
			passwordError = 'Password must be at least 8 characters';
			return;
		}
		if (newPassword !== confirmPassword) {
			passwordError = 'Passwords do not match';
			return;
		}
		try {
			await getClient().call('auth.change_password', {
				username: authInfo?.username,
				new_password: newPassword,
			});
			newPassword = '';
			confirmPassword = '';
			// Reconnect so the WebSocket picks up the cleared must_change_password flag
			getClient().disconnect();
			resetClient();
			// The forced change is part of the sign-in flow, not a later edit: the
			// session was re-established, so the operator is owed a destination.
			landingReason = 'login';
			await tryConnect();
			// `connected` was already true during the forced change, so the
			// settings/sysinfo effect would not re-run by itself. Bump its
			// refresh trigger so the first-run probe (which deliberately waits
			// until the forced change is out of the way) gets its chance.
			sysInfoRefresh.trigger();
		} catch (e) {
			passwordError = e instanceof Error ? e.message : 'Failed to change password';
		}
	}

	async function handleLogout() {
		// /api/logout revokes the session AND tells the browser to drop the
		// httpOnly cookie. Hitting the WS auth.logout RPC isn't enough on its
		// own because JS can't clear an httpOnly cookie itself.
		await doLogout();
		resetClient();
		if (reconnectingTimer) {
			clearTimeout(reconnectingTimer);
			reconnectingTimer = null;
		}
		reconnecting = false;
		powering = false;
		connected = false;
		authInfo = null;
		sysInfo = null;
		releaseRequest++;
		releaseInfo = null;
		releaseRequestState = 'idle';
		systemStatus = null;
		statusExpanded = false;
		// Task-centre data is session data; drop it and invalidate any fetch that
		// is still in flight so it cannot repopulate the panel after logout.
		taskRequest++;
		taskSources = {};
		taskLoading = false;
		sshPasswordAuth = false;
		configBackupMissing = false;
		showPasswordChange = false;
		newPassword = '';
		confirmPassword = '';
		passwordError = '';
		profileOpen = false;
		powerOpen = false;
		// Every registered surface must leave the dismiss stack with the session:
		// its registration lives in an `$effect` keyed on the open state, so
		// leaving the state set would keep a phantom Escape owner for a panel
		// that is no longer on screen (and reopen it over the next login).
		helpOpen = false;
		mobileSidebarOpen = false;
		// A different admin may sign in next: let the setup-wizard probe run
		// again for them (and forget the previous session's persisted answer).
		setupProbeStarted = false;
		// The landing debt belongs to the session that just ended (R2-08).
		landingReason = null;
		// The palette unmounts with the session; clearing the flag stops it from
		// reappearing over the next login.
		paletteOpen = false;
		// Same for the bound task-centre panel: it is mounted only while
		// `connected`, so without this a panel left open at logout would reopen
		// itself over the next admin's session.
		taskCenterOpen = false;
		showLogin = true;
		void refreshSsoAvailability();
		void refreshWebauthnAvailability();
	}

	async function handleRestart() {
		powerOpen = false;
		if (!await confirm('Restart ATNAS?', 'All active connections will be dropped.')) return;
		dbg('handleRestart — powering=true, calling system.reboot');
		powering = true;
		rebootState.clear();
		// Safety net: the spinner relies on `onDisconnect` firing and
		// arming the 800ms overlay timer. If anything in that path
		// silently breaks (we hit this once on a first-reboot post-
		// upgrade — couldn't repro deterministically), the operator
		// stares at "Shutting down…" forever with no motion.
		// Promote `reconnecting` to true after 5s regardless if
		// `powering` is still set; cleared cleanly by `onReconnect`
		// when the engine comes back. Costs nothing on the normal
		// path because `onReconnect` clears both flags long before 5s.
		const safetyTimer = setTimeout(() => {
			if (powering && !reconnecting) {
				console.warn(
					'[atnas] reboot: spinner safety net fired at 5s — onDisconnect path did not arm the reconnect overlay. Enable nasty-debug for a state-machine trace.'
				);
				reconnecting = true;
			}
		}, 5000);
		try { await getClient().call('system.reboot'); } catch { /* expected — engine dies */ }
		// Don't clear the safety timer on RPC completion — the engine
		// returning success here doesn't mean the reboot finished, just
		// that the request was accepted. The timer self-cancels via the
		// `powering` check if `onReconnect` has already cleared things.
		void safetyTimer;
	}

	let maintenanceRequested = $state(false);
	async function handleMaintenance() {
		powerOpen = false;
		if (!await confirm('Reboot into storage maintenance?', 'Data pools, shares, apps, VMs and the normal dashboard will stay offline across reboots. A read-only maintenance page will show readiness and SSH instructions. Verify SSH access with a local OS account or console access first. Exit over SSH with sudo atnas-maintenance exit. No repairs run automatically.')) return;
		maintenanceRequested = true;
		const result = await withToast(
			() => getClient().call('system.maintenance.enter'),
			'Maintenance reboot scheduled'
		);
		if (result === undefined) maintenanceRequested = false;
	}

	async function handleShutdown() {
		powerOpen = false;
		if (!await confirm('Shut down ATNAS?', 'The system will power off. All active connections will be dropped.')) return;
		powering = true;
		try { await getClient().call('system.shutdown'); } catch { /* expected — engine dies */ }
	}

	const nav = $derived.by((): NavEntry[] => resolveNavigation({
		kvmAvailable: sysInfo?.kvm_available === true,
		role: authInfo?.role,
	}));

	// ── The post-login destination (R2-08) ────────────────────────────────
	//
	// DESKTOP.md R2's default-home flip: ATNAS Desktop is the entry a login lands
	// on, and the classic console is an explicit mode. Every decision about
	// where a session belongs now goes through `$lib/desktop-entry.ts` — this
	// block is its ONLY call site, so the login form, the security-key path, the
	// forced password change, the session-expiry re-auth and the setup wizard
	// cannot disagree about the destination any more.
	//
	// `landingReason` is the one-shot flag (declared with the login form above):
	// `'login'` for exactly as long as a credential ceremony has landed the
	// operator nowhere yet, `null` (= `'session'`) otherwise. A reload is NOT a
	// login — that is what keeps `/` the classic dashboard reachable across a
	// refresh and gives the classic console a working round trip.
	// `authInfo` and `sysInfo` are read inside the derivation (not at the top
	// level of the script) because they are reassigned by the connect/logout
	// paths: reading them here keeps the declared `| null` type instead of a
	// flow-narrowed `null`.
	const landingInput = $derived.by((): LandingInput => ({
		role: authInfo?.role,
		path: page.url.pathname,
		reason: landingReason ?? 'session',
		hasQuery: page.url.search.length > 1,
		kvmAvailable: sysInfo?.kvm_available === true
	}));
	const landing = $derived(landingDecision(landingInput));
	/** Role confinement for an already-landed session: `access.ts`, unchanged. */
	const roleRedirect = $derived.by(() => {
		const session = authInfo as AuthResult | null;
		return session && !isPublicShare ? redirectForRole(session.role, page.url.pathname) : null;
	});
	/**
	 * What the shell is about to open: the landing first, then confinement. Also
	 * what the "Opening your workspace…" surface below is keyed on, so the
	 * classic dashboard never flashes for one frame on the way to the desktop.
	 */
	const shellRedirect = $derived(landing.to ?? roleRedirect);
	$effect(() => {
		if (!connected) return;
		const decision = landing;
		const destination = shellRedirect;
		if (destination) void goto(destination, { replaceState: true });
		// Only NOW may the one-shot flag be cleared: a landing that has not
		// happened yet (because the setup wizard opened over it, or because the
		// navigation is still in flight) must not be forgotten.
		if (decision.consume) landingReason = null;
	});

	// ── Nav mode (#588): opt-in "Common" short menu vs the full grouped tree ──
	const NAV_MODE_KEY = 'nasty:nav_mode';
	let navMode: NavMode = $state(
		typeof localStorage !== 'undefined' && localStorage.getItem(NAV_MODE_KEY) === 'common'
			? 'common'
			: 'full'
	);
	function setNavMode(m: NavMode) {
		navMode = m;
		if (typeof localStorage !== 'undefined') localStorage.setItem(NAV_MODE_KEY, m);
	}

	const currentNav = $derived(currentNavigationItem(page.url.pathname, nav));
	// /welcome is a route, not a sidebar entry, so `currentNavigationItem` would
	// otherwise label it "Dashboard" in the top bar.
	const currentNavLabel = $derived(
		page.url.pathname === '/welcome' ? i18n.t('welcome.title') : currentNav.label
	);

	// Shell-level page gate. Navigation already hides pages a role cannot open,
	// but a hidden link is not an access control: typing the URL used to render
	// the page anyway, and every write then failed with a toast. This renders a
	// refusal instead, so the shell and lib/permissions agree by construction.
	// Per-page mutation controls are gated separately by each page.
	const pageDenial = $derived.by((): { title: string; detail: string } | null => {
		const id = pageIdForPath(page.url.pathname);
		if (!id) return null;
		const role = authInfo?.role;
		if (!role) return null;
		if (canSeePageWithCapabilities(role, id, { kvmAvailable: sysInfo?.kvm_available === true })) {
			return null;
		}
		const policy = PAGE_POLICY[id];
		return {
			title:
				policy.minRole === 'admin'
					? 'This page requires an administrator.'
					: 'This page requires an operator or administrator.',
			detail: `${currentNavLabel || id} needs ${policy.minRole} access; your account is signed in as ${role}.`
		};
	});

	// Track which groups are expanded — auto-expand based on active route
	const SIDEBAR_GROUPS_KEY = 'nasty:sidebar_groups';
	function loadExpandedGroups(): Record<string, boolean> {
		if (typeof localStorage === 'undefined') return {};
		try {
			const stored = JSON.parse(localStorage.getItem(SIDEBAR_GROUPS_KEY) || '{}') as Record<string, boolean>;
			return {
				...stored,
				storage: stored.storage ?? stored.Storage ?? false,
				protection: stored.protection ?? stored.Protection ?? false,
				compute: stored.compute ?? stored.Compute ?? false,
				system: stored.system ?? stored.System ?? false
			};
		} catch {
			return {};
		}
	}
	let expandedGroups: Record<string, boolean> = $state(loadExpandedGroups());

	function toggleGroup(id: string) {
		expandedGroups[id] = !expandedGroups[id];
		if (typeof localStorage !== 'undefined') {
			localStorage.setItem(SIDEBAR_GROUPS_KEY, JSON.stringify(expandedGroups));
		}
	}

	const activeGroup = $derived(activeNavigationGroup(page.url.pathname, nav));
	const launcherGroup = $derived.by((): NavGroup | null => {
		const entry = nav.find((candidate) => candidate.id === activeGroup);
		return entry && isNavGroup(entry) ? entry : null;
	});

	// ── Sidebar search ──────────────────────────────
	let sidebarSearch = $state('');
	const searchMatches = $derived(searchNavigation(nav, sidebarSearch));
	const isSearching = $derived(sidebarSearch.trim().length > 0);

	// While searching, render the full grouped tree so search can reach every page;
	// otherwise honor the chosen nav mode (Full grouped tree vs Common short-list).
	const renderNav = $derived<NavEntry[]>(isSearching ? nav : navigationForMode(nav, navMode));

	// ── Command palette (Ctrl+K / ⌘K, `/`, `?`) ──
	//
	// The visible half of the shortcut layer. It lists `nav`, i.e. exactly the
	// entries `resolveNavigation()` already filtered for this role and host
	// capability set, so the palette cannot show a page the sidebar hides. A
	// standard user's palette therefore contains the files portal and nothing
	// else. The keyboard layer itself (which keys, and when they are ignored)
	// lives in the component + `$lib/command-palette.ts`.
	let paletteOpen = $state(false);
	// Bound to the task centre's panel so the shell's Escape arbiter can close it
	// (the component still owns its markup, focus and outside-press behaviour).
	let taskCenterOpen = $state(false);
	function gotoFromPalette(href: string) {
		// Also collapse the off-canvas drawer: on a phone the palette overlay sits
		// above it, and leaving the drawer open behind the new page is confusing.
		closeMobileSidebar();
		void goto(href);
	}
	// ── PWA: install affordance + service-worker update prompt ─────────────
	//
	// The browser fires `beforeinstallprompt` once, on its own schedule, and
	// only when the app is genuinely installable (manifest + icons + https +
	// a registered worker). We hold the event so the offer happens on the
	// operator's terms instead of Chromium's mini-infobar: a dismissible
	// banner, plus a permanent entry in Help so "not now" never strands
	// someone who changes their mind.
	//
	// `installState()` is pure and unit-tested ($lib/pwa/install-prompt);
	// this block only gathers the three facts it needs.
	let installPrompt = $state<InstallPromptEvent | null>(null);
	let standalone = $state(false);
	let installDismissed = $state(
		typeof localStorage !== 'undefined' && readInstallDismissed(localStorage)
	);
	const pwaInstall = $derived(
		installState({
			standalone,
			promptAvailable: installPrompt !== null,
			dismissed: installDismissed
		})
	);
	// Dismissal only silences the banner (the nag); the Help entry stays.
	const canInstall = $derived(canInstallFromMenu(pwaInstall));
	const showInstall = $derived(showInstallBanner(pwaInstall));

	function dismissInstall() {
		installDismissed = true;
		if (typeof localStorage !== 'undefined') persistInstallDismissed(localStorage);
	}

	async function promptInstall() {
		const event = installPrompt;
		if (!event) return;
		// The event is single-use: clear it before awaiting so a double click
		// cannot call prompt() twice (which throws).
		installPrompt = null;
		try {
			await event.prompt();
			await event.userChoice;
		} catch {
			/* the browser declined the prompt; the Help entry is back on next load */
		}
	}

	/**
	 * A new shell build is installed and waiting. We never reload on our own —
	 * the operator may have a dialog open, a terminal session running or a form
	 * half typed — so the banner asks, and `applyServiceWorkerUpdate()` posts
	 * SKIP_WAITING and lets `controllerchange` do one reload.
	 */
	let pwaUpdateReady = $state(false);

	onMount(() => {
		standalone = isStandaloneDisplayMode(
			typeof window !== 'undefined' && window.matchMedia('(display-mode: standalone)').matches,
			(navigator as Navigator & { standalone?: boolean }).standalone
		);
		const onBeforeInstallPrompt = (event: Event) => {
			// Without preventDefault Chromium shows its own mini-infobar; the
			// offer should wait for a deliberate click instead.
			event.preventDefault();
			installPrompt = event as InstallPromptEvent;
		};
		const onInstalled = () => {
			installPrompt = null;
			standalone = true;
		};
		window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
		window.addEventListener('appinstalled', onInstalled);
		// Production-only registration lives in $lib/pwa/register.ts; in dev it
		// is a no-op, so `vite dev` never gets a cache in front of it.
		void registerServiceWorker({
			onUpdateReady: () => {
				pwaUpdateReady = true;
			}
		});
		return () => {
			window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
			window.removeEventListener('appinstalled', onInstalled);
		};
	});

	// ── the notice inventory, handed to the desktop surface ──────────────────
	//
	// The classic shell renders these notices as rows inline (`shellNotices`
	// below). The desktop must NOT paint them over the wallpaper, so it renders
	// the same inventory as one compact indicator (`DesktopNoticeCenter`), which
	// reads this context. Everything the indicator can do — the per-notice action
	// and the per-notice dismissal — is wired here, because this is the component
	// that owns the state and the persisted dismiss flags.
	//
	// The getters are live on purpose: the context object is created once, and
	// the shell's polling updates the underlying `$state` as it resolves.
	const noticeViews = $derived(
		shellNoticeViews({
			install: showInstall,
			update: pwaUpdateReady,
			sshPasswordAuth,
			recoveryBackupMissing: configBackupMissing,
			bootFailures:
				bootStatus && bootStatus.overall === 'ready_with_errors' && !bootBannerDismissed
					? bootStatus.phases.filter((phase: BootPhase) => phase.state === 'failed').length
					: 0
		})
	);

	const shellNoticesContext: ShellNoticesContext = {
		get views() {
			return noticeViews;
		},
		act(id) {
			if (id === 'install') void promptInstall();
			else if (id === 'update') void applyServiceWorkerUpdate();
			else if (id === 'ssh-password-auth') goto('/services?configure=ssh');
			else if (id === 'recovery-backup') goto('/backups?create=config');
		},
		dismiss(id) {
			if (id === 'install') dismissInstall();
			else if (id === 'ssh-password-auth') dismissSshPasswordAuth();
			else if (id === 'recovery-backup') dismissConfigBackup();
			else if (id === 'boot-errors') dismissBootBanner();
			// `update` has no dismissal by design: the only way out is the reload,
			// because the stale build keeps serving this tab until it does.
		}
	};
	setContext(SHELL_NOTICES_CONTEXT, shellNoticesContext);
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>{sysInfo?.hostname ? `${sysInfo.hostname} — ATNAS` : 'ATNAS'}</title>
</svelte:head>

<Toasts />
<ConfirmDialog />
<ConfirmDangerousDialog />
<UnlockFsDialog />

<!--
	Command palette. Mounted once for every authenticated shell (management
	roles AND the standard user's portal) and not for the public share link,
	the login/boot screens or the forced password change — a modal overlay on
	those would be noise, and none of them has a page to jump to.
-->
{#if !isPublicShare && connected && authInfo && !showLogin && !showPasswordChange}
	<CommandPalette entries={nav} bind:open={paletteOpen} onNavigate={gotoFromPalette} />
{/if}

<!--
	The shell's notice stack, in ONE place.

	R2.1-10 moved these out of the `<main>` body: they were the first thing on
	every page — two full-width amber bars, 48px tall each, with a black pill
	button — and pushed the page title towards the fold of a 900px laptop. They
	are compact now.

	The desktop does NOT reuse this markup any more: it renders the same inventory
	as one compact indicator (`DesktopNoticeCenter`, from `SHELL_NOTICES_CONTEXT`),
	because a floating column of warning cards over the wallpaper is exactly what a
	desktop must not open with. Each row below carries `data-shell-notice="<id>"`,
	where `<id>` is a `ShellNoticeId` from `$lib/shell-notices.ts`, so the two
	renderings can be held together by a test instead of by memory.
-->
{#snippet shellNotices()}
	<div class="mb-3 space-y-2">
		{#if showInstall}
			<div class="notice" role="status" data-shell-notice="install">
				<span class="flex-1">{i18n.t('pwa.installBanner')}</span>
				<Button size="xs" onclick={promptInstall}>
					<Download size={13} />
					{i18n.t('pwa.install')}
				</Button>
				<Button variant="ghost" size="xs" onclick={dismissInstall}>{i18n.t('pwa.notNow')}</Button>
			</div>
		{/if}
		{#if pwaUpdateReady}
			<div class="notice" role="status" data-shell-notice="update">
				<span class="flex-1">{i18n.t('pwa.updateReady')}</span>
				<Button size="xs" onclick={applyServiceWorkerUpdate}>{i18n.t('common.reload')}</Button>
			</div>
		{/if}
		{#if sshPasswordAuth}
			<div class="notice notice-warning" data-shell-notice="ssh-password-auth">
				<ShieldAlert size={14} class="shrink-0" aria-hidden="true" />
				<span class="min-w-0 flex-1">{i18n.t('banner.sshPasswordAuth')}</span>
				<Button variant="outline" size="xs" onclick={() => goto('/services?configure=ssh')}>{i18n.t('banner.configureSsh')}</Button>
				<button onclick={dismissSshPasswordAuth} class="grid min-h-6 min-w-6 shrink-0 place-items-center rounded px-1 text-xs text-muted-foreground transition-colors hover:text-foreground">{i18n.t('banner.dismiss')}</button>
			</div>
		{/if}
		{#if configBackupMissing}
			<div class="notice notice-warning" data-shell-notice="recovery-backup">
				<ArchiveRestore size={14} class="shrink-0" aria-hidden="true" />
				<span class="min-w-0 flex-1">{i18n.t('banner.noRecoveryBackup')}</span>
				<Button variant="outline" size="xs" onclick={() => goto('/backups?create=config')}>{i18n.t('banner.createRecoveryBackup')}</Button>
				<button onclick={dismissConfigBackup} class="grid min-h-6 min-w-6 shrink-0 place-items-center rounded px-1 text-xs text-muted-foreground transition-colors hover:text-foreground">{i18n.t('banner.dismiss')}</button>
			</div>
		{/if}
		{#if bootStatus && bootStatus.overall === 'ready_with_errors' && !bootBannerDismissed}
			{@const failed = bootStatus.phases.filter((p: BootPhase) => p.state === 'failed')}
			<div class="notice notice-warning flex-col items-stretch gap-1" data-shell-notice="boot-errors">
				<div class="flex items-start gap-3">
					<span class="flex-1">
						<strong>{failed.length} boot phase{failed.length === 1 ? '' : 's'} didn't complete cleanly.</strong>
						The engine is up, but the listed subsystems weren't restored. Check Logs for details and retry the affected operation (e.g. mount a filesystem, restart a protocol) once you've addressed the cause.
					</span>
					<button onclick={dismissBootBanner} class="grid min-h-6 min-w-6 shrink-0 place-items-center rounded px-1 text-xs text-muted-foreground transition-colors hover:text-foreground">dismiss</button>
				</div>
				<ul class="ml-1 space-y-0.5">
					{#each failed as p (p.name)}
						<li class="font-mono text-xs">
							<span class="font-medium">{p.name}</span>
							{#if p.error}<span class="text-muted-foreground"> — {p.error}</span>{/if}
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	</div>
{/snippet}

{#if isPublicShare}
	<!--
		Guest share landing — no sidebar, no login, no engine WebSocket.
		The page owns its own chrome and uses only public endpoints.
	-->
	{@render children()}
{:else if (bootStatus && bootStatus.overall === 'booting') || showLogin}
	{@const engineStarting = bootStatus?.overall === 'booting'}
	<div class="flex min-h-screen items-center justify-center bg-background p-6">
		<div class="w-full max-w-[380px] rounded-xl border border-border bg-card p-8" aria-busy={loginDisabled}>
			<img src={theme.isDark ? logoDark : logoLight} alt="ATNAS" class="mb-4 h-40 mx-auto" />
			{#if engineStarting}
				<h1 class="text-center text-lg font-semibold">{i18n.t('login.startingUp')}</h1>
				<p class="mt-1 text-center text-sm text-muted-foreground" aria-live="polite">
					{bootStatus?.phases.length
						? i18n.t('login.restoringState')
						: i18n.t('login.ready')}
				</p>
				<div class="my-5">
					<ProgressBar
						value={bootProgressPercent}
						label={i18n.t('login.startupProgress')}
						valueText={bootProgressPercent == null
							? i18n.t('login.connecting')
							: i18n.t('login.phasesComplete', {
									done: completedBootPhases,
									total: bootStatus?.phases.length ?? 0
								})}
					/>
					<p class="mt-2 text-center text-xs text-muted-foreground">
						{#if bootProgressPercent == null}
							{i18n.t('login.connecting')}
						{:else}
							{i18n.t('login.phasesComplete', { done: completedBootPhases, total: bootStatus?.phases.length ?? 0 })}
						{/if}
					</p>
				</div>
			{:else}
				<p class="mb-6 text-sm text-muted-foreground">{i18n.t('login.subtitle')}</p>
			{/if}
			{#if loginError && !engineStarting}
				<p class="mb-4 text-sm text-destructive-foreground">{loginError}</p>
			{/if}
			<form aria-busy={loginPending} onsubmit={(e) => { e.preventDefault(); handleLogin(); }}>
				<div class="mb-4">
					<Label for="username">{i18n.t('login.username')}</Label>
					<Input id="username" bind:value={loginUser} autocomplete="username" class="mt-1" disabled={loginDisabled} />
				</div>
				<div class="mb-4">
					<Label for="password">{i18n.t('login.password')}</Label>
					<Input id="password" type="password" bind:value={loginPass} autocomplete="current-password" class="mt-1" disabled={loginDisabled} />
				</div>
				<Button type="submit" class="w-full" disabled={loginDisabled}>
					{loginPending ? i18n.t('login.signingIn') : i18n.t('login.signIn')}
				</Button>
			</form>
			{#if (webauthnLoginSupported && webauthnHasCredentials) || showSsoLogin}
				<div class="my-4 flex items-center gap-3 text-xs text-muted-foreground">
					<div class="h-px flex-1 bg-border"></div>
					<span>or</span>
					<div class="h-px flex-1 bg-border"></div>
				</div>
			{/if}
			{#if webauthnLoginSupported && webauthnHasCredentials}
				<Button
					type="button"
					variant="outline"
					class="w-full {showSsoLogin ? 'mb-2' : ''}"
					disabled={loginDisabled}
					onclick={handleWebauthnLogin}
				>
					{#if webauthnPending}Tap your security key…{:else}Sign in with security key{/if}
				</Button>
			{/if}
			{#if showSsoLogin}
				<Button type="button" variant="outline" class="w-full" disabled={loginDisabled || !ssoEnabled} onclick={startSso}>
					{i18n.t('login.signInSso')}
				</Button>
			{/if}
			{#if engineStarting && bootStatus?.phases.length}
				<ul class="mt-5 max-h-36 divide-y divide-border/40 overflow-y-auto border-t border-border/60">
					{#each bootStatus.phases as phase (phase.name)}
						<li class="flex items-center justify-between gap-3 py-2 text-xs">
							<span class="flex min-w-0 items-center gap-2">
								<span aria-hidden="true" class:animate-pulse={phase.state === 'running'} class="inline-block h-2 w-2 shrink-0 rounded-full" class:bg-muted-foreground={phase.state === 'pending'} class:bg-blue-400={phase.state === 'running'} class:bg-emerald-500={phase.state === 'ok'} class:bg-amber-500={phase.state === 'failed'}></span>
								<span class="sr-only">{phase.state}: </span>
								<code class="truncate font-mono text-muted-foreground">{phase.name}</code>
							</span>
							<span class="tabular-nums text-muted-foreground">
								{phase.duration_ms != null ? `${(phase.duration_ms / 1000).toFixed(1)}s` : phase.state === 'running' ? '…' : '—'}
							</span>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</div>
{:else if showPasswordChange}
	<div class="flex min-h-screen items-center justify-center">
		<div class="w-[380px] rounded-xl border border-border bg-card p-8">
			<img src={theme.isDark ? logoDark : logoLight} alt="ATNAS" class="mb-4 h-48 mx-auto" />
			<h2 class="mb-2 text-lg font-semibold">Change your password</h2>
			<p class="mb-6 text-sm text-muted-foreground">The default password must be changed before continuing.</p>
			{#if passwordError}
				<p class="mb-4 text-sm text-destructive-foreground">{passwordError}</p>
			{/if}
			<form onsubmit={(e) => { e.preventDefault(); handlePasswordChange(); }}>
				<div class="mb-4">
					<Label for="new-password">New password</Label>
					<Input id="new-password" type="password" bind:value={newPassword} autocomplete="new-password" class="mt-1" />
				</div>
				<div class="mb-4">
					<Label for="confirm-password">Confirm password</Label>
					<Input id="confirm-password" type="password" bind:value={confirmPassword} autocomplete="new-password" class="mt-1" />
				</div>
				<Button type="submit" class="w-full">Set password</Button>
			</form>
		</div>
	</div>
{:else if shellRedirect}
	<div class="flex min-h-screen items-center justify-center bg-background text-sm text-muted-foreground">
		Opening your workspace...
	</div>
{:else if isStandardUser(authInfo?.role) || (!authInfo && isPortalRoute)}
	<div class="relative min-h-screen bg-background">
		{#if connected}
			{@render children()}
		{:else}
			<div class="flex min-h-screen items-center justify-center text-sm text-muted-foreground">Connecting...</div>
		{/if}
		{#if reconnecting}
			<div class="fixed inset-0 {Z.overlay} flex items-center justify-center bg-background/60 backdrop-blur-[2px]">
				<ReconnectSpinner />
			</div>
		{/if}
	</div>
{:else}
	<!--
		`/desktop` is the same shell with two things changed: the classic sidebar
		(and its mobile drawer — trigger, scrim and all) is not rendered (a desktop
		has no navigation rail), and the content surface is unpadded and unclipped
		(the desktop owns the viewport). Everything else — the top bar with search,
		the task centre, help, the ACCOUNT menu and power — stays mounted, because
		those are the only paths to sign-out and shutdown (DESKTOP.md R2-08 relies
		on the account menu; a desktop without it strands the operator).

		`data-shell-mode` publishes WHICH mode this document is in. Before A1.1 the
		attribute existed only on the two account-menu links (where it names the
		mode a link SWITCHES TO), so no gate could tell "the desktop renders no
		sidebar" from "the sidebar is merely hidden", and the drawer leak below was
		invisible to the browser gate. The root marker is a `div`; the menu links
		are `a[data-shell-mode]`, so the two meanings stay distinguishable.
	-->
	<div class="relative flex h-screen overflow-hidden" data-shell-mode={desktopMode ? 'desktop' : 'classic'}>
		<!-- Sidebar -->
		<!-- Backdrop only exists while the drawer is open, and only below md.
		     Escape is not handled here: the drawer registers with the dismiss stack
		     and the shell's one document listener closes it. It is also not rendered
		     in desktop mode: there is no sidebar for it to dim. -->
		{#if !desktopMode && mobileSidebarOpen}
			<div
				class="fixed inset-0 z-30 bg-foreground/40 md:hidden"
				onclick={closeMobileSidebar}
				role="presentation"
			></div>
		{/if}
		{#if !desktopMode}
		<aside class="fixed inset-y-0 left-0 {Z.dock} flex {sidebarCollapsed ? (uiPrefs.menuStyle === 'icons' ? 'w-[72px]' : 'w-[52px]') : 'w-[200px]'} shrink-0 flex-col border-r border-border bg-card transition-[width,transform] duration-200 md:static md:z-auto md:translate-x-0 {mobileSidebarOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full'}" id="app-sidebar">
			<!-- Logo / collapse toggle -->
			{#if sidebarCollapsed}
				<div class="shrink-0 border-b border-border flex items-center justify-center py-3">
					<button onclick={toggleSidebar} class="text-muted-foreground hover:text-foreground transition-colors" title="Expand sidebar">
						<PanelLeftOpen size={18} />
					</button>
				</div>
			{:else if uiPrefs.logoHidden}
				<!-- Logo hidden (restore via Settings → Appearance). Slim bar keeps
				     the collapse toggle reachable and reclaims the logo's height. -->
				<div class="shrink-0 border-b border-border px-2 py-1.5 flex justify-end">
					<button onclick={toggleSidebar} class="grid h-7 w-7 place-items-center rounded text-muted-foreground hover:text-foreground transition-colors" title="Collapse sidebar">
						<PanelLeftClose size={15} />
					</button>
				</div>
			{:else}
				<!-- The two chrome buttons used to be absolutely positioned ON the logo
				     link, so their hit areas overlapped a larger target and axe's
				     target-size rule kept reporting them however big they got. They sit
				     in their own row now: no overlap, 28x28 each, 8px apart. -->
				<div class="shrink-0 border-b border-border px-4 pt-4 pb-2">
					<a href="https://github.com/hnmrxz/atnas" target="_blank" rel="noopener noreferrer">
					<img src={theme.isDark ? logoDark : logoLight} alt="ATNAS" class="h-32" />
				</a>
					<div class="mt-1 flex justify-end gap-2">
						<button onclick={() => uiPrefs.setLogoHidden(true)} class="grid h-7 w-7 place-items-center rounded text-muted-foreground hover:text-foreground transition-colors" title="Hide logo (restore in Settings → Appearance)">
							<EyeOff size={15} />
						</button>
						<button onclick={toggleSidebar} class="grid h-7 w-7 place-items-center rounded text-muted-foreground hover:text-foreground transition-colors" title="Collapse sidebar">
							<PanelLeftClose size={15} />
						</button>
					</div>
				</div>
			{/if}

			<!-- System status band (#528): always-visible health / activity / critical -->
			{#if systemStatus}
				{#if sidebarCollapsed}
					<div class="shrink-0 border-b border-border flex items-center justify-center py-2.5" title={systemStatus.headline}>
						<span class="h-2.5 w-2.5 rounded-full {statusDot}"></span>
					</div>
				{:else}
					<div class="shrink-0 border-b border-border px-2 py-1.5">
						<button
							type="button"
							class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors {statusHasDetail ? 'cursor-pointer hover:bg-accent/50' : 'cursor-default'}"
							aria-expanded={statusHasDetail ? statusExpanded : undefined}
							aria-controls={statusHasDetail ? 'shell-status-detail' : undefined}
							onclick={() => { if (statusHasDetail) statusExpanded = !statusExpanded; }}
						>
							<span class="h-2 w-2 shrink-0 rounded-full {statusDot}"></span>
							<span class="min-w-0 flex-1 truncate font-medium {statusText}">{systemStatus.headline}</span>
							{#if statusHasDetail}
								<span class="shrink-0 text-muted-foreground">{statusExpanded ? '−' : '+'}</span>
							{/if}
						</button>
						{#if statusExpanded && statusHasDetail}
							<div id="shell-status-detail" class="mt-1 space-y-1 px-2 pb-1 text-[0.7rem] text-muted-foreground">
								{#each systemStatus.operations as op}
									<a href="/operations" class="block truncate hover:text-foreground">• {op.detail}</a>
								{/each}
								{#if systemStatus.critical_count + systemStatus.warning_count > 0}
									<a href="/alerts" class="block hover:text-foreground">
										{i18n.t('status.counts', {
											critical: systemStatus.critical_count,
											warning: systemStatus.warning_count
										})}
									</a>
								{/if}
							</div>
						{/if}
					</div>
				{/if}
			{/if}

			<!-- Search bar -->
			{#if !sidebarCollapsed && uiPrefs.menuStyle !== 'launcher'}
				<div class="shrink-0 px-2 pt-2 relative">
					<div class="relative">
						<Search size={13} class="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
						<input
							type="text"
							bind:value={sidebarSearch}
							placeholder={i18n.t('common.search')}
							class="w-full rounded-md border border-border bg-transparent pl-8 pr-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
						/>
					</div>
				</div>
			{/if}

			<!-- Nav mode toggle (#588): Common short-list vs Full grouped tree — hidden while searching -->
			{#if !sidebarCollapsed && !isSearching && uiPrefs.menuStyle !== 'launcher'}
				<div class="shrink-0 px-2 pt-2">
					<div class="flex rounded-md border border-border p-0.5 text-[0.7rem]">
						<button
							onclick={() => setNavMode('common')}
							class="flex-1 rounded px-2 py-1 transition-colors {navMode === 'common' ? 'bg-accent text-foreground font-medium' : 'text-muted-foreground hover:text-foreground'}"
							title={i18n.t('navMode.commonTitle')}
						>{i18n.t('common.common')}</button>
						<button
							onclick={() => setNavMode('full')}
							class="flex-1 rounded px-2 py-1 transition-colors {navMode === 'full' ? 'bg-accent text-foreground font-medium' : 'text-muted-foreground hover:text-foreground'}"
							title={i18n.t('navMode.fullTitle')}
						>{i18n.t('common.full')}</button>
					</div>
				</div>
			{/if}

			<!-- Nav — scrollable -->
			{#if uiPrefs.menuStyle === 'launcher'}
						<LauncherSidebarNav collapsed={sidebarCollapsed} active={page.url.pathname === '/menu'} group={launcherGroup} />
			{:else if uiPrefs.menuStyle === 'icons'}
				<IconSidebarNav
					entries={renderNav}
					fullEntries={nav}
					mode={navMode}
					currentHref={currentNav.href}
					activeGroupId={activeGroup}
					collapsed={sidebarCollapsed}
					{isSearching}
					{searchMatches}
					onNavigate={() => { sidebarSearch = ''; closeMobileSidebar(); }}
				/>
			{:else}
				<ClassicSidebarNav
					entries={renderNav}
					currentHref={currentNav.href}
					activeGroupId={activeGroup}
					{expandedGroups}
					collapsed={sidebarCollapsed}
					{isSearching}
					{searchMatches}
					onToggleGroup={toggleGroup}
					onNavigate={() => { sidebarSearch = ''; closeMobileSidebar(); }}
				/>
			{/if}

			{#if !sidebarCollapsed}
				<!-- Clock — centered above the footer separator -->
				<div data-visual-volatile class="shrink-0 px-4 pt-2 pb-1 text-center font-mono text-sm tabular-nums text-muted-foreground">{clockText}</div>

				<!-- Footer — version info -->
				<div data-visual-volatile class="shrink-0 border-t border-border px-4 py-3">
					{#if sysInfo}
						<div class="flex items-center justify-between">
							<a href="/licenses" class="text-[0.68rem] text-muted-foreground hover:text-muted-foreground transition-colors">ATNAS</a>
							{#if releaseUpdate.kind === 'available'}
								<a href="/update#version" class="ml-2 flex min-w-0 items-center gap-1 text-[0.68rem] font-mono text-warning-foreground transition-colors hover:text-warning-foreground" title={releaseUpdate.title}>
									<span class="truncate">{sysInfo.version}</span><span class="shrink-0 font-sans">{releaseUpdate.label}</span><ExternalLink size={10} class="shrink-0" />
								</a>
							{:else}
								<span class="ml-2 flex min-w-0 items-center gap-1 text-[0.68rem] font-mono {releaseUpdateClass}" title={releaseUpdate.title}>
									<span class="truncate">{sysInfo.version}</span><span class="shrink-0 font-sans">{releaseUpdate.label}</span>
								</span>
							{/if}
						</div>
						<div class="flex items-center justify-between mt-0.5">
							<span class="text-[0.68rem] text-muted-foreground">kernel</span>
							<span class="text-[0.68rem] font-mono text-muted-foreground truncate ml-2 text-right" title={sysInfo.kernel}>{sysInfo.kernel}</span>
						</div>
						{@const bcachefsCommit = sysInfo.bcachefs_is_custom && sysInfo.bcachefs_commit && !/^v\d/.test(sysInfo.bcachefs_pinned_ref ?? '') ? sysInfo.bcachefs_commit : null}
						{#if bcachefsCommit}
							<div class="mt-0.5">
								<span class="text-[0.68rem] text-muted-foreground">bcachefs</span>
								<div class="text-[0.68rem] font-mono text-muted-foreground">{sysInfo.bcachefs_version} @ {bcachefsCommit}</div>
							</div>
						{:else}
							<div class="flex items-center justify-between mt-0.5">
								<span class="text-[0.68rem] text-muted-foreground">bcachefs</span>
								<span class="text-[0.68rem] font-mono text-muted-foreground">{sysInfo.bcachefs_version}</span>
							</div>
						{/if}
					{:else}
						<div class="text-[0.68rem] text-muted-foreground">Loading…</div>
					{/if}
				</div>
			{/if}
		</aside>
		{/if}

		<!-- Right side: top bar + content -->
		<div class="flex flex-1 flex-col overflow-hidden">
			<!-- Top bar -->
			<header class="relative flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-4 md:px-5">
			<!--
				The classic drawer's trigger, and ONLY the classic drawer's. In
				desktop mode it was a control that could not do its job: the sidebar
				is not rendered there, so pressing it painted the drawer's scrim over
				the desk and revealed nothing (the phone's desktop model has its own
				app list in the bottom bar). Hidden, not disabled — a visible control
				that cannot act is worse than no control.
			-->
			{#if !desktopMode}
			<Button
				variant="ghost"
				size="icon"
				class="mr-1 md:hidden"
				aria-label={i18n.t('nav.openMenu')}
				aria-expanded={mobileSidebarOpen}
				aria-controls="app-sidebar"
				onclick={() => (mobileSidebarOpen = !mobileSidebarOpen)}
			>
				<Menu size={18} />
			</Button>
			{/if}
				<div class="flex min-w-0 items-center gap-2">
					{#if currentNav.icon}{@const NavIcon = currentNav.icon}<NavIcon size={16} class="shrink-0 text-muted-foreground" />{/if}
					<span class="truncate text-[0.9375rem] font-semibold tracking-tight">{currentNavLabel}</span>
					{#if currentNav.href === '/terminal' && terminalStatus.value !== 'idle'}
						<span class="text-[0.65rem] uppercase tracking-wide {
							terminalStatus.value === 'connected' ? 'text-success-foreground' :
							terminalStatus.value === 'connecting' ? 'text-warning-foreground' : 'text-muted-foreground'
						}">{terminalStatus.value}</span>
					{/if}
					{#if currentNav.href === '/terminal' && terminalStatus.toolbar}
						<div class="ml-3">{@render terminalStatus.toolbar()}</div>
					{/if}
				</div>

				<!-- Centered banners — reload and reboot notifications -->
				<div class="absolute left-1/2 -translate-x-1/2 flex items-center gap-3">
					{#if refreshState.needed}
						<button
							onclick={() => location.reload()}
							class="notice notice-warning h-7 gap-1.5 px-2 py-0 text-xs font-medium"
						>
							<RefreshCw size={15} />
							Reload required — click to refresh
						</button>
					{/if}
					{#if rebootState.needed}
						<button
							onclick={handleRestart}
							class="notice notice-warning h-7 gap-1.5 px-2 py-0 text-xs font-medium"
						>
							<RotateCcw size={15} />
							Kernel/driver update — click to restart
						</button>
					{/if}
					<!-- bcachefs chip. Two distinct states, two distinct owners:
					     - "update available" (pinned ref differs from the version
					       this ATNAS build ships) → THIS chip, blue + arrow,
					       click to switch the pin.
					     - "reboot pending" (running module differs from the pin)
					       → the amber "Kernel/driver update — click to restart"
					       banner ABOVE, which already fires whenever the
					       kernel-modules closure changes. We don't duplicate that
					       action here; the gear icon is just a passive glance cue.
					     The chip otherwise renders as a quiet status pill (debug
					     build flags). Note the render condition includes the sync
					     case directly — previously the offer was hidden unless a
					     debug flag or pending reboot happened to be set too. -->
					{#if sysInfo && (bcachefsUpdateAvail || sysInfo.bcachefs_is_custom || sysInfo.bcachefs_debug_checks)}
						{#if bcachefsUpdateAvail}
							<button
								onclick={switchBcachefsFromChip}
								disabled={authInfo?.role !== 'admin' || bcachefsSwitching}
								class="notice notice-info h-7 gap-1.5 px-2 py-0 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-60"
								title={bcachefsSwitching
									? 'bcachefs switch in progress'
									: authInfo?.role === 'admin'
										? `bcachefs update available — ATNAS ships ${sysInfo.bcachefs_recommended_ref} (you're pinned at ${sysInfo.bcachefs_pinned_ref ?? '—'}). Click to switch.`
										: 'Administrator access is required to switch bcachefs'}
							>
								<span>bcachefs</span>
								<span class="font-mono text-xs">{bcachefsSwitching ? 'Switching...' : `→ ${sysInfo.bcachefs_recommended_ref}`}</span>
								<span class="flex items-center gap-1.5">
									<span title="Reboot pending — running module differs from the pinned version"><Settings size={14} class={sysInfo.bcachefs_is_custom ? 'text-warning-foreground' : 'text-muted-foreground'} /></span>
									<span title="Debug checks enabled in the running module"><Bug size={14} class={sysInfo.bcachefs_debug_checks ? 'text-info-foreground' : 'text-muted-foreground'} /></span>
								</span>
							</button>
						{:else}
							<a
								href="/update"
								class="flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted-foreground no-underline transition-colors hover:bg-accent hover:text-foreground"
								title="bcachefs status — click for details"
							>
								<span>bcachefs</span>
								<span class="flex items-center gap-1.5">
									<span title="Reboot pending — running module differs from the pinned version"><Settings size={14} class={sysInfo.bcachefs_is_custom ? 'text-warning-foreground' : 'text-muted-foreground'} /></span>
									<span title="Debug checks enabled in the running module"><Bug size={14} class={sysInfo.bcachefs_debug_checks ? 'text-info-foreground' : 'text-muted-foreground'} /></span>
								</span>
							</a>
						{/if}
					{/if}
					{#if rollbackState.pending}
						<!-- Pending network rollback. Sticky on every page so the
						     user can confirm even after navigating away from
						     /settings. The engine reverts at revertAtUnix; this
						     banner auto-clears when the countdown hits zero. -->
						<div
							class="notice notice-warning h-7 gap-2 px-2 py-0 text-xs"
							role="status"
							title={rollbackState.pending.riskReason ?? ''}
						>
							<AlertTriangle size={15} />
							<span class="font-medium">
								{rollbackSecondsLeft}s to keep network change
							</span>
							{#if rollbackState.confirmationError}
								<span
									class="max-w-52 truncate text-xs text-destructive-foreground"
									role="alert"
									title={rollbackState.confirmationError}
								>{rollbackState.confirmationError}</span>
							{/if}
							<button
								onclick={() => confirmRollback()}
								disabled={rollbackState.confirming}
								class="rounded border border-current/30 px-1.5 py-0.5 text-xs hover:bg-foreground/10"
							>
								{rollbackState.confirming ? 'Keeping…' : 'Keep changes'}
							</button>
						</div>
					{/if}
				</div>

				<div class="flex items-center gap-2.5">
					{#if powering}
						<span class="text-sm text-warning-foreground">Shutting down…</span>
					{/if}

					<!--
						Command palette trigger. Discoverability is the whole point of
						the shortcut layer, and a keyboard-only affordance is invisible,
						so the palette is also reachable with a pointer here. The kbd
						hint is the discoverable half of Ctrl+K; it is hidden below lg
						where the top bar has no room for it.
					-->
					<Button
						variant="ghost-border"
						size="sm"
						aria-haspopup="dialog"
						aria-expanded={paletteOpen}
						aria-keyshortcuts="Control+K Meta+K"
						aria-label={i18n.t('palette.trigger')}
						title={i18n.t('palette.trigger')}
						onclick={() => (paletteOpen = true)}
					>
						<Search size={14} />
						<kbd aria-hidden="true" class="hidden rounded border border-border/70 px-1 font-mono text-xs font-normal text-muted-foreground lg:inline">Ctrl+K</kbd>
					</Button>

					<!--
						Global task centre: everything running and everything that
						recently finished, one click away from wherever the operator is.
						It renders its own trigger and popover, and is mounted only once
						the engine session is live — an empty "nothing running" panel on a
						disconnected shell would be a lie, not information.
					-->
					{#if connected}
						<TaskCenter
							model={taskCenter}
							bind:open={taskCenterOpen}
							loading={taskLoading}
							onRefresh={() => void refreshTaskCenter()}
						/>
					{/if}

					<!-- Help menu -->
					<div class="relative" onfocusout={(e) => onTopbarWrapperFocusOut(e, 'help')}>
						<button
							type="button"
							bind:this={helpTrigger}
							id="topbar-help-trigger"
							aria-haspopup="menu"
							aria-expanded={helpOpen}
							aria-controls="topbar-help-menu"
							aria-label={i18n.t('menu.help')}
							onclick={() => toggleTopbarMenu('help')}
							onkeydown={(e) => onTopbarTriggerKeydown(e, 'help')}
							class="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
							title={i18n.t('menu.help')}
						>
							<CircleHelp size={15} />
						</button>
						{#if helpOpen}
							<div
								bind:this={helpPanel}
								id="topbar-help-menu"
								role="menu"
								tabindex="-1"
								aria-labelledby="topbar-help-trigger"
								class="absolute right-0 top-full mt-2 {Z.popover} w-64 rounded-md border border-border bg-popover p-2 shadow-lg"
								onkeydown={(e) => onTopbarPanelKeydown(e, 'help')}
							>
								<a href="/help" role="menuitem" tabindex="-1" onclick={() => closeTopbarMenu('help')}
									class="flex items-center gap-2 rounded px-3 py-2 text-sm text-popover-foreground no-underline hover:bg-accent transition-colors">
									<CircleHelp size={15} />
									Glossary
								</a>
								{#if canInstall}
									<!-- Passive half of the install affordance: the banner is
									     dismissible, this entry is not, so a "not now" never
									     makes the app impossible to install. -->
									<Button
										role="menuitem"
										tabindex={-1}
										variant="ghost"
										class="w-full justify-start gap-2 px-3 text-sm font-normal text-popover-foreground"
										onclick={() => { closeTopbarMenu('help'); void promptInstall(); }}
									>
										<Download size={15} />
										{i18n.t('pwa.install')}
									</Button>
								{/if}
								{#if authInfo?.role === 'admin'}
									<!-- Re-runnable setup: the wizard remembers its own step
									     server-side, so this link resumes or starts over. -->
									<a href="/welcome" role="menuitem" tabindex="-1" onclick={() => closeTopbarMenu('help')}
										class="flex items-center gap-2 rounded px-3 py-2 text-sm text-popover-foreground no-underline hover:bg-accent transition-colors">
										<ListChecks size={15} />
										{i18n.t('welcome.runAgain')}
									</a>
								{/if}
								<div class="my-1 border-t border-border" role="separator"></div>
								<a href="https://github.com/hnmrxz/atnas#readme" target="_blank" rel="noopener noreferrer" role="menuitem" tabindex="-1" onclick={() => closeTopbarMenu('help')}
									class="flex items-center gap-2 rounded px-3 py-2 text-sm text-popover-foreground no-underline hover:bg-accent transition-colors">
									<Globe size={15} />
									Website
									<ExternalLink size={12} class="ml-auto text-muted-foreground" />
								</a>
								<a href="https://github.com/hnmrxz/atnas" target="_blank" rel="noopener noreferrer" role="menuitem" tabindex="-1" onclick={() => closeTopbarMenu('help')}
									class="flex items-center gap-2 rounded px-3 py-2 text-sm text-popover-foreground no-underline hover:bg-accent transition-colors">
									<Code2 size={15} />
									GitHub
									<ExternalLink size={12} class="ml-auto text-muted-foreground" />
								</a>
								<a href="https://webchat.oftc.net/?channels=#bcachefs" target="_blank" rel="noopener noreferrer" role="menuitem" tabindex="-1" onclick={() => closeTopbarMenu('help')}
									class="flex items-center gap-2 rounded px-3 py-2 text-sm text-popover-foreground no-underline hover:bg-accent transition-colors">
									<MessageCircle size={15} />
									bcachefs IRC (OFTC)
									<ExternalLink size={12} class="ml-auto text-muted-foreground" />
								</a>
								<a href="https://matrix.to/#/#_oftc_%23bcache:matrix.org" target="_blank" rel="noopener noreferrer" role="menuitem" tabindex="-1" onclick={() => closeTopbarMenu('help')}
									class="flex items-center gap-2 rounded px-3 py-2 text-sm text-popover-foreground no-underline hover:bg-accent transition-colors">
									<MessageCircle size={15} />
									bcachefs Matrix
									<ExternalLink size={12} class="ml-auto text-muted-foreground" />
								</a>
								<a href="https://github.com/hnmrxz/atnas/issues" target="_blank" rel="noopener noreferrer" role="menuitem" tabindex="-1" onclick={() => closeTopbarMenu('help')}
									class="flex items-center gap-2 rounded px-3 py-2 text-sm text-popover-foreground no-underline hover:bg-accent transition-colors">
									<MessageCircle size={15} />
									Report an issue
									<ExternalLink size={12} class="ml-auto text-muted-foreground" />
								</a>
								<a href="https://www.reddit.com/r/bcachefs/" target="_blank" rel="noopener noreferrer" role="menuitem" tabindex="-1" onclick={() => closeTopbarMenu('help')}
									class="flex items-center gap-2 rounded px-3 py-2 text-sm text-popover-foreground no-underline hover:bg-accent transition-colors">
									<MessageCircle size={15} />
									r/bcachefs
									<ExternalLink size={12} class="ml-auto text-muted-foreground" />
								</a>
							</div>
						{/if}
					</div>

					<!-- Profile button -->
					<div class="relative" onfocusout={(e) => onTopbarWrapperFocusOut(e, 'profile')}>
						<button
							type="button"
							bind:this={profileTrigger}
							id="topbar-profile-trigger"
							aria-haspopup="menu"
							aria-expanded={profileOpen}
							aria-controls="topbar-profile-menu"
							aria-label={i18n.t('menu.account', { user: authInfo?.username ?? '' })}
							onclick={() => toggleTopbarMenu('profile')}
							onkeydown={(e) => onTopbarTriggerKeydown(e, 'profile')}
							class="flex h-8 items-center gap-2 rounded-md border border-border bg-card px-2.5 text-[0.8125rem] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
						>
							<User size={15} />
							{authInfo?.username ?? ''}
						</button>
						{#if profileOpen}
							<div
								bind:this={profilePanel}
								id="topbar-profile-menu"
								role="menu"
								tabindex="-1"
								aria-labelledby="topbar-profile-trigger"
								class="absolute right-0 top-10 {Z.popover} min-w-[160px] rounded-lg border border-border bg-card shadow-lg"
								onkeydown={(e) => onTopbarPanelKeydown(e, 'profile')}
							>
								{#if authInfo}
									<!-- Informational header, not an actionable entry: it sits
									     inside the menu, so it is marked presentational rather
									     than pretending to be a menuitem. -->
									<div class="border-b border-border px-4 py-2.5" role="presentation">
										<div class="text-sm font-medium">{authInfo.username}</div>
										<div class="text-xs text-muted-foreground uppercase">{authInfo.role}</div>
									</div>
								{/if}
								<button
									type="button"
									role="menuitem"
									tabindex="-1"
									onclick={() => { theme.toggle(); closeTopbarMenu('profile'); }}
									class="flex w-full items-center gap-2.5 px-4 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground rounded-t-lg"
								>
									{#if theme.isDark}
										<Sun size={14} />
										Light mode
									{:else}
										<Moon size={14} />
										Dark mode
									{/if}
								</button>
								<!--
									The mode switch (DESKTOP.md R2-08). Since the desktop is the
									login landing, the classic console is a deliberate place to go
									— and the way back is here too. Both entries are real LINKS,
									not transient state, so a refresh (or a bookmark, or a
									back/forward step) lands in the mode that was chosen. The
									gate is `canEnterDesktop`, i.e. `canOpenPage('dashboard')`: a
									standard `user` never sees this, because the desktop can open
									nothing for that role.
								-->
								{#if canEnterDesktop(authInfo?.role, { kvmAvailable: sysInfo?.kvm_available === true })}
									{#if isDesktopPath(page.url.pathname)}
										<a
											href={CLASSIC_HOME}
											role="menuitem"
											tabindex="-1"
											data-shell-mode="classic"
											onclick={() => closeTopbarMenu('profile')}
											class="flex items-center gap-2.5 px-4 py-2.5 text-sm text-muted-foreground no-underline transition-colors hover:bg-accent hover:text-accent-foreground"
										>
											<LayoutDashboard size={14} />
											{i18n.t('desktop.classicMode')}
										</a>
									{:else}
										<a
											href={DESKTOP_HOME}
											role="menuitem"
											tabindex="-1"
											data-shell-mode="desktop"
											onclick={() => closeTopbarMenu('profile')}
											class="flex items-center gap-2.5 px-4 py-2.5 text-sm text-muted-foreground no-underline transition-colors hover:bg-accent hover:text-accent-foreground"
										>
											<AppWindow size={14} />
											{i18n.t('desktop.desktopMode')}
										</a>
									{/if}
								{/if}
								<div class="border-t border-border" role="separator"></div>
								<button
									type="button"
									role="menuitem"
									tabindex="-1"
									onclick={handleLogout}
									class="flex w-full items-center gap-2.5 px-4 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground rounded-b-lg"
								>
									<LogOut size={14} />
									Sign Out
								</button>
							</div>
						{/if}
					</div>

					<!-- Power button -->
					<div class="relative" onfocusout={(e) => onTopbarWrapperFocusOut(e, 'power')}>
						<button
							type="button"
							bind:this={powerTrigger}
							id="topbar-power-trigger"
							aria-haspopup="menu"
							aria-expanded={powerOpen}
							aria-controls="topbar-power-menu"
							aria-label={i18n.t('menu.power')}
							onclick={() => toggleTopbarMenu('power')}
							onkeydown={(e) => onTopbarTriggerKeydown(e, 'power')}
							disabled={powering}
							title={i18n.t('menu.power')}
							class="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
						>
							<Power size={15} />
						</button>
						{#if powerOpen}
							<div
								bind:this={powerPanel}
								id="topbar-power-menu"
								role="menu"
								tabindex="-1"
								aria-labelledby="topbar-power-trigger"
								class="absolute right-0 top-10 {Z.popover} min-w-[160px] rounded-lg border border-border bg-card shadow-lg"
								onkeydown={(e) => onTopbarPanelKeydown(e, 'power')}
							>
								<button
									type="button"
									role="menuitem"
									tabindex="-1"
									onclick={handleRestart}
									class="flex w-full items-center gap-2.5 px-4 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground rounded-t-lg"
								>
									<RotateCcw size={14} />
									Restart
								</button>
								{#if authInfo?.role === 'admin'}
									<button
										type="button"
										role="menuitem"
										tabindex="-1"
										onclick={handleMaintenance}
										class="flex w-full items-center gap-2.5 px-4 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
									>
										Storage maintenance
									</button>
								{/if}
								<div class="border-t border-border" role="separator"></div>
								<button
									type="button"
									role="menuitem"
									tabindex="-1"
									onclick={handleShutdown}
									class="flex w-full items-center gap-2.5 px-4 py-2.5 text-sm text-destructive-foreground transition-colors hover:bg-destructive/10 rounded-b-lg"
								>
									<PowerOff size={14} />
									Shut Down
								</button>
							</div>
						{/if}
					</div>
				</div>
			</header>

			<!-- Page content -->
			<main class={desktopMode ? 'min-h-0 flex-1 overflow-hidden' : 'flex-1 overflow-y-auto ' + (currentNav.href === '/terminal' ? 'p-2' : 'p-4 sm:p-6')}>
				<LiveRegion message={operationAnnouncement} />
				{#if isBusy()}
					<ProgressBar
						label={i18n.t('a11y.busyLabel')}
						trackClass="fixed top-0 left-0 right-0 {Z.overlay} h-0.5 bg-primary/20"
						barClass="bg-primary"
						indeterminateClass="animate-[indeterminate_1.5s_ease-in-out_infinite]"
						indeterminateWidthClass="w-1/3"
					/>
				{/if}
{#if !desktopMode}{@render shellNotices()}{/if}
				{#if !connected}
					<p class="text-muted-foreground">Connecting to engine...</p>
				{:else if pageDenial}
					<div class="mx-auto max-w-xl rounded-lg border border-border bg-card p-6 text-center">
						<h1 class="text-lg font-semibold">{i18n.t('denied.title')}</h1>
						<p class="mt-2 text-sm text-muted-foreground">{pageDenial.title}</p>
						<p class="mt-1 text-xs text-muted-foreground">{pageDenial.detail}</p>
						<!-- The way out of a refusal is the account's own home, which since
						     R2-08 is the desktop for every management role (and the portal
						     for a standard user). `homeForRole` keeps that decision in
						     `$lib/desktop-entry.ts` instead of a hard-coded dashboard. -->
						<Button class="mt-4" onclick={() => goto(homeForRole(authInfo?.role, { kvmAvailable: sysInfo?.kvm_available === true }))}>{i18n.t('denied.backToDashboard')}</Button>
					</div>
				{:else}
					{@render children()}
				{/if}
			</main>

			<!--
				No floating notice column on the desktop. The desktop renders its own
				compact notice indicator (`DesktopNoticeCenter`, inside the desktop's top
				status strip) from `SHELL_NOTICES_CONTEXT`: the column that used to live
				here was two 48px amber cards pinned at `bottom-28 right-3` over the
				wallpaper, competing with the dock. A desktop must not open with warning
				cards on top of the work area, and the notices themselves stay one click
				away — each with its own action and its own dismissal. The classic shell
				keeps its inline rows unchanged.
			-->

		</div>

		{#if maintenanceRequested}
			<MaintenanceReboot />
		{:else if reconnecting}
			<div class="absolute inset-0 {Z.overlay} flex items-center justify-center bg-background/60 backdrop-blur-[2px]">
				<ReconnectSpinner />
			</div>
		{/if}
	</div>
{/if}
