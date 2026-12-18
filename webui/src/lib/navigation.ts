import {
	Activity,
	AppWindow,
	Archive,
	Bell,
	Box,
	CalendarClock,
	ChartPie,
	CircuitBoard,
	Cpu,
	Database,
	Download,
	Flame,
	FolderOpen,
	Globe,
	Grid3X3,
	HardDrive,
	History,
	Images,
	Layers,
	LayoutDashboard,
	Lock,
	Monitor,
	Network,
	PlugZap,
	RefreshCw,
	ScrollText,
	Server,
	Settings,
	Share2,
	Shield,
	ShieldCheck,
	Terminal,
	Wrench
} from '@lucide/svelte';
import { isStandardUser } from './access';
import { canSeePageWithCapabilities, pageIdForPath } from './permissions';
import { t } from './i18n/i18n.svelte';

/**
 * Localised label for a nav entry.
 *
 * `label` stays as the English source string so tests and non-component callers
 * keep a stable value; rendering paths use this helper so the UI follows the
 * selected locale. Falls back to the English `label` when a translation is
 * missing, which `catalogs.test.ts` also guards against.
 */
export function navLabel(entry: { id: string; label: string }): string {
	const key = `nav.${entry.id}`;
	const translated = t(key);
	return translated === key ? entry.label : translated;
}

/** Localised label for a nav group (its id is the group id). */
export function navGroupLabel(entry: { id: string; label: string }): string {
	const key = `navGroup.${entry.id}`;
	const translated = t(key);
	return translated === key ? entry.label : translated;
}

export type NavIcon = typeof LayoutDashboard;
export type NavMode = 'full' | 'common';

export interface NavItem {
	kind: 'item';
	id: string;
	href: string;
	label: string;
	icon: NavIcon;
	keywords: string[];
	commonRank?: number;
}

export interface NavGroup {
	kind: 'group';
	id: string;
	label: string;
	icon: NavIcon;
	children: NavItem[];
}

export type NavEntry = NavItem | NavGroup;

export interface NavigationContext {
	kvmAvailable: boolean;
	role?: string | null;
}

export const NAVIGATION_CONTEXT = Symbol('navigation');

const item = (
	id: string,
	href: string,
	label: string,
	icon: NavIcon,
	keywords: string[],
	options: Pick<NavItem, 'commonRank'> = {}
): NavItem => ({ kind: 'item', id, href, label, icon, keywords, ...options });

const NAVIGATION: NavEntry[] = [
	item('dashboard', '/', 'Dashboard', LayoutDashboard, ['dashboard', 'overview', 'stats', 'cpu', 'memory', 'load', 'charts', 'home'], { commonRank: 0 }),
	// The desktop shell (`/desktop`, DESKTOP.md phase R1) is a ROUTE, next to the
	// dashboard rather than inside a group: it is a second way to present the same
	// management pages, not a feature area of its own. It carries no `commonRank`
	// (the Common menu stays the short list of work pages) and no page policy —
	// `pageIdForPath('/desktop')` is null on purpose, because every window it
	// hosts passes its OWN gate (`$lib/appRegistry.ts#canOpenDesktopPage`).
	item('desktop', '/desktop', 'Desktop', AppWindow, ['desktop', 'window', 'windows', 'dock', 'taskbar', 'shell', 'workspace', 'icon grid']),
// v3: DSM-style Control Panel landing page (8 domains → existing pages).
item('control-panel', '/control-panel', 'Control Panel', Wrench, ['control panel', 'control', 'preferences', 'settings', 'overview', 'domains']),
	{
		kind: 'group',
		id: 'storage',
		label: 'Storage',
		icon: Database,
		children: [
			item('filesystems', '/filesystems', 'Filesystems', Database, ['filesystem', 'pool', 'bcachefs', 'format', 'mount', 'unmount', 'create', 'encryption', 'replicas', 'erasure', 'tiering', 'compression', 'scrub', 'fsck', 'check', 'repair', 'balance', 'rebuild', 'defrag', 'add disk', 'remove disk', 'tpm', 'tpm2', 'seal', 'unlock', 'key', 'quota'], { commonRank: 1 }),
			item('subvolumes', '/subvolumes', 'Subvolumes', Layers, ['subvolume', 'snapshot', 'quota', 'block device', 'dataset', 'clone', 'send', 'receive', 'replication', 'volume', 'zvol', 'lun', 'namespace'], { commonRank: 2 }),
			item('disks', '/disks', 'Disks', HardDrive, ['disk', 'drive', 'smart', 'health', 'temperature', 'ssd', 'hdd', 'sas', 'nvme', 'topology', 'device', 'wipe', 'format', 'partition', 'serial', 'model', 'firmware', 'pcie', 'endurance', 'wear', 'scan', 'scheduler', 'elevator'], { commonRank: 3 }),
			item('operations', '/operations', 'Operations', Activity, ['operation', 'scrub', 'reconcile', 'balance', 'copygc', 'evacuate', 'progress', 'activity', 'job']),
			// Storage Analyzer sits beside Operations: both are job-driven views of
			// the same pool, but this one answers "where did the space go?" — the
			// question a nearly-full filesystem raises. No `commonRank`: the Common
			// sidebar stays the short list of pages an operator opens first.
			item('storage', '/storage', 'Storage Analyzer', ChartPie, ['storage', 'analyzer', 'space', 'usage', 'size', 'largest', 'biggest', 'folder size', 'disk usage', 'capacity', 'full', 'what is using', 'cleanup', 'clean up', 'treemap', 'breakdown', 'ncdu', 'drill down', 'quota']),
			item('files', '/files', 'Files', FolderOpen, ['file', 'browser', 'folder', 'directory', 'upload', 'download', 'rename', 'move', 'copy', 'permissions'], { commonRank: 4 }),
			// Photos sits in Storage, next to Files, rather than in a group of its
			// own: it is a read-only view of the same filesystem content (same
			// `/api/files/browse` + `/api/files/content`), so the page people
			// expect next to it is Files. A single-child group would only add a
			// nesting level to the launcher and the command palette.
			//
			// No `commonRank`: the Common sidebar is a deliberately short list of
			// the pages an operator opens first, and a photo wall is not one of
			// them. The keywords are what make it findable from the palette.
			item('photos', '/photos', 'Photos', Images, ['photo', 'photos', 'media', 'image', 'images', 'picture', 'gallery', 'album', 'wall', 'thumbnail', 'camera', 'jpeg', 'png', 'heic', 'screenshot', 'lightbox']),
			// Downloads also sits in Storage: it writes into a mounted filesystem,
			// next to the Files page it feeds. No `commonRank` — the Common sidebar
			// stays the short list of pages an operator opens first.
			item('downloads', '/downloads', 'Downloads', Download, ['download', 'downloads', 'url', 'http', 'https', 'queue', 'transfer', 'fetch', 'wget', 'curl', 'iso', 'torrent', 'file', 'directory'])
		]
	},
	item('sharing', '/sharing', 'Sharing', Share2, ['share', 'nfs', 'smb', 'samba', 'cifs', 'iscsi', 'nvmeof', 'nvme-of', 'export', 'target', 'lun', 'acl', 'chap', 'portal', 'subsystem', 'nqn', 'iqn', 'client', 'username']),
	{
		kind: 'group',
		id: 'protection',
		label: 'Protection',
		icon: Shield,
		children: [
			item('backups', '/backups', 'Backups', Archive, ['backup', 'restore', 'rustic', 'restic', 'snapshot', 'retention', 'schedule', 'offsite', 'encrypt', 'cron', 's3', 'b2', 'sftp', 'rest', 'repository', 'repo', 'init', 'prune', 'check', 'cacert', 'ca cert', 'password'], { commonRank: 7 }),
			// Snapshot browsing + single-file restore. It sits next to Backups
			// because it is the other half of "get yesterday's data back": the
			// bcachefs snapshots created on /subvolumes, opened as a folder so one
			// file can be pulled out without rolling the whole subvolume back.
			item('snapshots', '/snapshots', 'Snapshots', History, ['snapshot', 'snapshots', 'restore', 'recover', 'undelete', 'rollback', 'past', 'previous', 'version', 'file history', 'browse', 'bcachefs', 'time travel', 'deleted file']),
			item('alerts', '/alerts', 'Alerts', Bell, ['alert', 'notification', 'warning', 'critical', 'rule', 'threshold', 'monitor', 'webhook', 'email', 'telegram', 'discord', 'notify', 'severity', 'acknowledge', 'resolve']),
			item('firewall', '/firewall', 'Firewall', Flame, ['firewall', 'port', 'nftables', 'restrict', 'ip', 'interface', 'security', 'network', 'rule', 'block', 'allow', 'tcp', 'udp']),
			item('tls', '/tls', 'TLS', Lock, ['tls', 'ssl', 'certificate', 'cert', 'https', 'encrypt', 'letsencrypt', 'acme', 'dns', 'cloudflare', 'domain', 'ca', 'caddy', 'internal', 'self-signed', 'selfsigned', 'staging', 'renew', 'root']),
			item('ingress', '/ingress', 'Ingress', Network, ['ingress', 'reverse', 'proxy', 'route', 'caddy', 'subdomain', 'host', 'path', 'apps', 'domain', 'https', 'redirect']),
			item('vpn', '/vpn', 'VPN', Globe, ['vpn', 'tailscale', 'remote', 'access', 'tunnel', 'wireguard', 'connect', 'auth key', 'exit node', 'subnet', 'peer'])
		]
	},
	{
		kind: 'group',
		id: 'compute',
		label: 'Compute',
		icon: Cpu,
		children: [
			item('vms', '/vms', 'VMs', Monitor, ['vm', 'virtual', 'machine', 'qemu', 'kvm', 'cpu', 'vnc', 'passthrough', 'iso', 'cdrom', 'disk', 'memory', 'ram', 'boot', 'uefi', 'ovmf', 'spice', 'bridge', 'console'], { commonRank: 6 }),
			item('apps', '/apps', 'Apps', Box, ['app', 'docker', 'container', 'compose', 'install', 'image', 'port', 'volume', 'env', 'pull', 'logs', 'restart', 'stop', 'start'], { commonRank: 5 })
		]
	},
	item('terminal', '/terminal', 'Terminal', Terminal, ['terminal', 'shell', 'ssh', 'console', 'command', 'bash', 'web', 'tty']),
	{
		kind: 'group',
		id: 'system',
		label: 'System',
		icon: Wrench,
		children: [
			item('services', '/services', 'Services', Server, ['service', 'protocol', 'nfs', 'smb', 'iscsi', 'smart', 'avahi', 'mdns', 'enable', 'disable', 'rest server', 'backup server', 'receiver', 'htpasswd', 'docker', 'container', 'runtime', 'watchdog', 'load', 'memory', 'ping', 'reboot']),
			// General task scheduler: the one place a maintenance job runs on a
			// recurring schedule across features (scrub, backup profile, snapshot).
			// It sits with the host-level pages because a task is not tied to a
			// single filesystem view the way Files/Photos/Downloads are.
			item('scheduler', '/scheduler', 'Scheduler', CalendarClock, ['scheduler', 'task', 'task scheduler', 'cron', 'cron job', 'schedule', 'scheduled', 'maintenance', 'periodic', 'timer', 'recurring', 'nightly', 'snapshot', 'scrub', 'automation']),
			// /ups was reachable only by typing the URL: no navigation entry and
			// zero inbound hrefs. Its keywords used to sit on Services, which has
			// no UPS content, so searching "UPS" landed on the wrong page.
			item('ups', '/ups', 'UPS & Power', PlugZap, ['ups', 'nut', 'battery', 'power', 'shutdown', 'uninterruptible', 'runtime', 'charge', 'apc', 'eaton', 'voltronic']),
			item('hardware', '/hardware', 'Hardware', CircuitBoard, ['hardware', 'pci', 'iommu', 'group', 'passthrough', 'vfio', 'gpu', 'device', 'driver', 'lspci', 'tpm', 'tpm2', 'secure boot', 'secureboot', 'cpu', 'memory', 'ram', 'dmi', 'bios', 'firmware', 'motherboard', 'mainboard', 'usb', 'nic']),
			item('logs', '/logs', 'Logs', ScrollText, ['log', 'journal', 'systemd', 'debug', 'error', 'follow', 'stream', 'filter', 'level', 'tail', 'kernel', 'dmesg'], { commonRank: 8 }),
			item('update', '/update', 'Update', RefreshCw, ['update', 'upgrade', 'version', 'release', 'nixos', 'rebuild', 'generation', 'atnas', 'nixpkgs', 'bcachefs', 'flake', 'lock', 'rollback', 'pin']),
			item('users', '/users', 'Access Control', ShieldCheck, ['user', 'password', 'role', 'admin', 'group', 'permission', 'token', 'api', 'access', 'auth', 'login', 'security key', 'webauthn', 'passkey', 'yubikey', 'touch id', 'windows hello', 'authenticator', 'fido', '2fa', 'mfa', 'sso', 'oidc', 'single sign-on', 'provider']),
			item('settings', '/settings', 'Settings', Settings, ['setting', 'hostname', 'timezone', 'clock', 'motd', 'dashboard notice', 'directory', 'active directory', 'domain', 'ad', 'network', 'ip', 'dhcp', 'dns', 'bond', 'vlan', 'bridge', 'static', 'gateway', 'route', 'mtu', 'notification', 'email', 'smtp', 'telegram', 'webhook', 'tuning', 'nfs threads', 'metrics', 'prometheus', 'telemetry', 'log level', 'theme', 'dark', 'light', 'appearance', 'custom nix', 'custom.nix', 'nixos', 'package', 'systemd'])
		]
	}
];

// v3 (R73) — DSM 8-domain regroup.
//
// The item objects are unchanged (same id, href, icon, keywords, commonRank);
// only their grouping changes. Kept as a post-pass so the long hand-written
// item definitions above stay the single source of every item's metadata.
{
	const all = flattenNavigation(NAVIGATION);
	const byId = new Map(all.map((it) => [it.id, it]));
	const pick = (...ids: string[]): NavItem[] =>
		ids.map((id) => byId.get(id)).filter((it): it is NavItem => it !== undefined);
	const domain = (id: string, label: string, icon: NavIcon, children: NavItem[]): NavGroup => ({
		kind: 'group',
		id,
		label,
		icon,
		children
	});
	NAVIGATION.splice(
		0,
		NAVIGATION.length,
		...pick('dashboard', 'desktop', 'control-panel'),
		domain('files-media', 'Files & Media', FolderOpen, pick('files', 'photos', 'downloads', 'sharing')),
		domain('storage', 'Storage', Database, pick('filesystems', 'subvolumes', 'disks', 'operations', 'storage')),
		domain('protection', 'Protection', Shield, pick('backups', 'snapshots')),
		domain('apps', 'Apps & Containers', Box, pick('apps', 'services')),
		domain('network', 'Network & Connection', Network, pick('firewall', 'tls', 'ingress', 'vpn')),
		domain('compute', 'Compute & Virtualisation', Cpu, pick('vms', 'terminal')),
		domain('monitor', 'Monitoring & Logs', ScrollText, pick('logs', 'scheduler', 'alerts')),
		domain('system', 'System', Wrench, pick('ups', 'hardware', 'update', 'users', 'settings'))
	);
}

export const LAUNCHER_NAV_ITEM = item('launcher', '/menu', 'Launcher', Grid3X3, ['launcher', 'menu', 'navigation', 'pages']);
export const PORTAL_NAV_ITEM = item('portal', '/portal', 'Files Portal', FolderOpen, ['files', 'folders', 'activity', 'account']);

export function isNavGroup(entry: NavEntry): entry is NavGroup {
	return entry.kind === 'group';
}

/**
 * Visibility is derived from PAGE_POLICY rather than declared per item, so the
 * nav cannot disagree with the page's own gate (RISK-REGISTER R11: the old
 * `requires?: 'kvm' | 'admin'` could only express two of the four roles and had
 * to be repeated by hand on every item).
 */
function isVisible(item: NavItem, context: NavigationContext): boolean {
	const pageId = pageIdForPath(item.href);
	if (!pageId) return true;
	if (!context.role) return true;
	return canSeePageWithCapabilities(context.role, pageId, {
		kvmAvailable: context.kvmAvailable
	});
}

export function resolveNavigation(context: NavigationContext): NavEntry[] {
	if (isStandardUser(context.role)) {
		return [{ ...PORTAL_NAV_ITEM, label: navLabel(PORTAL_NAV_ITEM) }];
	}
	// Localisation happens here rather than in the renderers: callers derive the
	// navigation inside a `$derived`, so reading the locale through navLabel
	// subscribes that derivation to locale changes and every sidebar variant
	// re-renders without touching the three renderer components.
	return NAVIGATION.map((entry) => {
		if (!isNavGroup(entry)) {
			return { ...entry, label: navLabel(entry) };
		}
		return {
			...entry,
			label: navGroupLabel(entry),
			children: entry.children
				.filter((child) => isVisible(child, context))
				.map((child) => ({ ...child, label: navLabel(child) }))
		};
	}).filter((entry) => isNavGroup(entry) ? entry.children.length > 0 : isVisible(entry, context));
}

export function flattenNavigation(entries: NavEntry[]): NavItem[] {
	return entries.flatMap((entry) => isNavGroup(entry) ? entry.children : [entry]);
}

/**
 * The icon a management page is drawn with, taken from the SAME data the
 * sidebar, the launcher and the command palette already render.
 *
 * Why this exists: the desktop shell (`$lib/appRegistry.ts`) has to show a page
 * as an icon before any navigation context exists (a persisted window set is
 * restored from storage, never from a nav row). Copying the four icons it needs
 * into a second table would be exactly the "second source of truth" that
 * RISK-REGISTER R11 was about and that DESKTOP.md §4.3 forbids, so the lookup
 * goes through `NAVIGATION` instead. Nav item ids ARE page ids for every
 * management page that has an entry, which is what makes this a pure lookup.
 *
 * Returns null for pages with no navigation entry (`/help`, `/licenses`,
 * `/shares`, `/welcome`): those are reachable from the top bar, not the tree.
 */
export function navIconForPageId(pageId: string): NavIcon | null {
	for (const entry of NAVIGATION) {
		if (!isNavGroup(entry)) {
			if (entry.id === pageId) return entry.icon;
			continue;
		}
		const child = entry.children.find((item) => item.id === pageId);
		if (child) return child.icon;
	}
	return null;
}

export function commonNavigation(entries: NavEntry[]): NavItem[] {
	return flattenNavigation(entries)
		.filter((entry) => entry.commonRank !== undefined)
		.sort((a, b) => (a.commonRank ?? 0) - (b.commonRank ?? 0));
}

export function navigationForMode(entries: NavEntry[], mode: NavMode): NavEntry[] {
	return mode === 'common' ? commonNavigation(entries) : entries;
}

export function pathMatches(path: string, href: string): boolean {
	return path === href || (href !== '/' && path.startsWith(href));
}

export function currentNavigationItem(path: string, entries: NavEntry[]): NavItem {
	if (path === LAUNCHER_NAV_ITEM.href) return LAUNCHER_NAV_ITEM;
	const items = flattenNavigation(entries);
	return [...items].sort((a, b) => b.href.length - a.href.length)
		.find((entry) => pathMatches(path, entry.href)) ?? items[0];
}

export function activeNavigationGroup(path: string, entries: NavEntry[]): string | null {
	return entries.find((entry) => isNavGroup(entry) && entry.children.some((child) => pathMatches(path, child.href)))?.id ?? null;
}

export function searchNavigation(entries: NavEntry[], query: string): Set<string> {
	const normalized = query.trim().toLowerCase();
	if (!normalized) return new Set();

	const matches = new Set<string>();
	for (const entry of entries) {
		if (isNavGroup(entry)) {
			const groupMatches = entry.label.toLowerCase().includes(normalized);
			for (const child of entry.children) {
				if (groupMatches || itemMatches(child, normalized)) matches.add(child.href);
			}
		} else if (itemMatches(entry, normalized)) {
			matches.add(entry.href);
		}
	}
	return matches;
}

function itemMatches(item: NavItem, query: string): boolean {
	return item.label.toLowerCase().includes(query) || item.keywords.some((keyword) => keyword.includes(query));
}
