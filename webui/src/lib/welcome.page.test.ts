import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import WelcomePage from '../routes/welcome/+page.svelte';
import StepWelcome from '../routes/welcome/StepWelcome.svelte';
import StepAdmin from '../routes/welcome/StepAdmin.svelte';
import StepNetwork from '../routes/welcome/StepNetwork.svelte';
import StepStorage from '../routes/welcome/StepStorage.svelte';
import StepAccess from '../routes/welcome/StepAccess.svelte';
import StepFinish from '../routes/welcome/StepFinish.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import { canSeePage, PAGE_POLICY, pageIdForPath } from './permissions';
import {
	emptySetupFacts,
	firstRunSteps,
	setupSteps,
	type SetupStepId
} from './first-run';

// Server-side rendering of `/welcome` and of each step.
//
// `vitest.config.ts` deliberately brings in only the Svelte plugin, not
// SvelteKit, so `$app/navigation` has no implementation here. The page imports
// `goto` for Finish/Skip; stubbing it is what lets the page itself render —
// the same workaround files.page.test.ts uses.
//
// What this CAN prove: the route renders in both locales with only translated
// copy, the step indicator names every step and marks the current one, each
// step component renders its real state, and every step's action links to the
// page that owns it.
//
// What this CANNOT prove, and a browser plus a fresh appliance are still needed
// for: that the shell really redirects after a first admin login (the probe is
// `onMount` + WebSocket), that the heading actually receives focus on Next
// (focus is a DOM behaviour), that Finish writes the settings key and returns
// to the dashboard, and that a second browser does not see the wizard again.

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

const ROUTES = join(process.cwd(), 'src', 'routes');

beforeEach(() => {
	i18n.set('en');
});

afterEach(() => {
	i18n.set('en');
});

function page(initialStep?: SetupStepId): string {
	return render(WelcomePage, initialStep ? { props: { initialStep } } : undefined).body;
}

describe('welcome page: first paint, both locales', () => {
	it('renders the heading, the ordered steps and a server-rendered current step', () => {
		const body = page();

		expect(body).toContain('<h1');
		expect(body).toContain('Set up ATNAS');
		expect(body).toContain('An ordered pass over this box');
		// Every step is named in the indicator, in order.
		expect(body).toContain('This box');
		expect(body).toContain('Administrator');
		expect(body).toContain('Network');
		expect(body).toContain('Storage');
		expect(body).toContain('Access');
		expect(body).toContain('Finish');
		// The first step is the current one, announced in text.
		expect(body).toContain('aria-current="step"');
		expect(body).toContain('Step 1 of 6');
		expect(body).toContain('Current step');
		// The full-page route keeps a real heading hierarchy: one h1, then the
		// step's h2 (focus target) and any step-local h3.
		expect(body).toContain('id="welcome-step-heading"');
		expect(body).toContain('tabindex="-1"');
	});

	it('renders a one-click "Skip setup" control', () => {
		expect(page()).toContain('Skip setup');
		expect(page()).toContain('You can run setup again from the Help menu.');
	});

	it('renders Chinese copy once zh-CN is selected', () => {
		i18n.set('zh-CN');
		const body = page();

		expect(body).toContain('设置 ATNAS');
		expect(body).toContain('按顺序检查这台机器的关键设置');
		expect(body).toContain('这台机器');
		expect(body).toContain('管理员');
		expect(body).toContain('网络');
		expect(body).toContain('存储');
		expect(body).toContain('访问方式');
		expect(body).toContain('完成');
		expect(body).toContain('第 1 步，共 6 步');
		expect(body).toContain('当前步骤');
		expect(body).toContain('跳过设置');
		expect(body).not.toContain('Set up ATNAS');
	});

	it('opens on a requested step (the hook the SSR step test uses)', () => {
		const storage = page('storage');
		expect(storage).toContain('Storage');
		expect(storage).toContain('Reading filesystems');

		const admin = page('admin');
		expect(admin).toContain('Administrator');
		expect(admin).toContain('Signed in as');

		const finish = page('finish');
		expect(finish).toContain('Finish');
		expect(finish).toContain('What is set');
	});
});

describe('welcome step components: every step in both locales', () => {
	it('welcome step: hostname, version and kernel, no duplicate settings form', () => {
		const body = render(StepWelcome, {
			props: {
				hostname: 'atnas',
				version: '1.2.3',
				kernel: '6.12.0-atnas',
				draft: 'atnas'
			}
		}).body;

		expect(body).toContain('Device name');
		expect(body).toContain('Save name');
		expect(body).toContain('Version');
		expect(body).toContain('1.2.3');
		expect(body).toContain('Kernel');
		expect(body).toContain('6.12.0-atnas');

		i18n.set('zh-CN');
		const zh = render(StepWelcome, {
			props: { hostname: 'atnas', version: '1.2.3', kernel: '6.12.0-atnas', draft: 'atnas' }
		}).body;
		expect(zh).toContain('设备名称');
		expect(zh).toContain('保存名称');
		expect(zh).toContain('版本');
		expect(zh).toContain('内核');
		expect(zh).not.toContain('Device name');
	});

	it('admin step: reads the signed-in account and can only target that account', () => {
		const body = render(StepAdmin, {
			props: { username: 'admin', role: 'admin', scoped: false, adminCount: 1 }
		}).body;

		expect(body).toContain('Signed in as admin.');
		expect(body).toContain('This account is an administrator.');
		expect(body).toContain('1 administrator account(s) exist.');
		expect(body).toContain('Open Access Control');
		// No default password → no password form.
		expect(body).not.toContain('New password');

		i18n.set('zh-CN');
		const zh = render(StepAdmin, {
			props: { username: 'admin', role: 'admin', scoped: false, adminCount: 1 }
		}).body;
		expect(zh).toContain('当前登录账户：admin。');
		expect(zh).toContain('该账户是管理员。');
		expect(zh).toContain('共有 1 个管理员账户。');
		expect(zh).toContain('打开访问控制');
	});

	it('admin step: offers a self-service password only for a default-password session', () => {
		const body = render(StepAdmin, {
			props: { username: 'admin', role: 'admin', scoped: false, mustChangePassword: true }
		}).body;

		expect(body).toContain('This account still uses its default password');
		expect(body).toContain('New password');
		expect(body).toContain('Confirm password');
		expect(body).toContain('Set password');
		// There is no username field: the form can only change the session's own
		// account, never an arbitrary one.
		expect(body).not.toContain('name="username"');
	});

	it('network step: shows the addresses it was given, with no control', () => {
		const body = render(StepNetwork, {
			props: { addresses: ['eth0: 192.168.1.10/24', 'eth0: fd00::1/64'] }
		}).body;

		expect(body).toContain('Current addresses');
		expect(body).toContain('192.168.1.10/24');
		expect(body).toContain('fd00::1/64');
		expect(body).toContain('href="/settings"');
		expect(body).not.toContain('<input');
		expect(body).not.toContain('<select');

		i18n.set('zh-CN');
		const zh = render(StepNetwork, {
			props: { addresses: ['eth0: 192.168.1.10/24'] }
		}).body;
		expect(zh).toContain('当前地址');
		expect(zh).toContain('修改网络设置');
	});

	it('storage step: explains an empty box and links into the create wizard', () => {
		const empty = render(StepStorage, {
			props: { filesystems: [], createHref: '/filesystems?create' }
		}).body;

		expect(empty).toContain('No filesystem yet');
		expect(empty).toContain('href="/filesystems?create"');
		expect(empty).toContain('Create a filesystem');

		i18n.set('zh-CN');
		const zh = render(StepStorage, { props: { filesystems: [] } }).body;
		expect(zh).toContain('还没有文件系统');
		expect(zh).toContain('创建文件系统');
	});

	it('storage step: reports the space a configured box actually has', () => {
		// Only the fields this step renders are populated; the rest are cast.
		const filesystem = {
			name: 'tank',
			uuid: 'uuid-1',
			available_bytes: 3 * 1024 ** 4
		} as unknown as import('./types').Filesystem;
		const body = render(StepStorage, {
			props: { filesystems: [filesystem] }
		}).body;

		expect(body).toContain('Storage is ready');
		expect(body).toContain('1 filesystem(s) available.');
		expect(body).toContain('tank');
		expect(body).toContain('free across all filesystems');
		// A done step still offers management, not creation.
		expect(body).toContain('href="/filesystems"');
		expect(body).not.toContain('href="/filesystems?create"');
	});

	it('access step: every way in is a status plus a link to the owning page', () => {
		const body = render(StepAccess, {
			props: {
				ssh: { enabled: true, running: true },
				tls: { acmeEnabled: true, domain: 'nas.example.com' },
				remote: { enabled: true, connected: true, address: '100.64.0.2' }
			}
		}).body;

		expect(body).toContain('Enabled and running');
		expect(body).toContain('Issued for nas.example.com');
		expect(body).toContain('Connected at 100.64.0.2');
		expect(body).toContain('href="/services?configure=ssh"');
		expect(body).toContain('href="/tls"');
		expect(body).toContain('href="/vpn"');
		// No duplicated controls: links only.
		expect(body).not.toContain('<button');

		i18n.set('zh-CN');
		const zh = render(StepAccess, {
			props: {
				ssh: { enabled: true, running: true },
				tls: { acmeEnabled: false, domain: null },
				remote: { enabled: false, connected: false, address: null }
			}
		}).body;
		expect(zh).toContain('已启用并正在运行');
		expect(zh).toContain('内部证书（未配置公网域名）');
		expect(zh).toContain('未连接');
		expect(zh).toContain('配置 SSH');
		expect(zh).toContain('配置 TLS');
		expect(zh).toContain('配置远程访问');
	});

	it('finish step: summarises real state, skips, remaining checklist gaps and the app gallery', () => {
		const facts = {
			...emptySetupFacts(),
			hostname: 'atnas',
			role: 'admin' as const,
			networkAddresses: ['eth0: 192.168.1.10/24'],
			ssh: { enabled: true, running: true },
			hasFilesystem: true,
			hasShare: false,
			hasBackupSchedule: false
		};
		const body = render(StepFinish, {
			props: {
				steps: setupSteps(facts),
				checklist: firstRunSteps(facts),
				skipped: ['access'],
				supported: true
			}
		}).body;

		expect(body).toContain('What is set');
		expect(body).toContain('What was skipped');
		expect(body).toContain('Access');
		expect(body).toContain('Skipped');
		expect(body).toContain('Still to do');
		// The remaining gaps come from the dashboard checklist, including their
		// own action links.
		expect(body).toContain('Create a share');
		expect(body).toContain('href="/sharing#smb"');
		expect(body).toContain('Schedule your first backup');
		expect(body).toContain('href="/backups"');
		// App template gallery entry.
		expect(body).toContain('Open the app gallery');
		expect(body).toContain('href="/apps"');

		i18n.set('zh-CN');
		const zh = render(StepFinish, {
			props: {
				steps: setupSteps(facts),
				checklist: firstRunSteps(facts),
				skipped: ['access'],
				supported: true
			}
		}).body;
		expect(zh).toContain('已设置');
		expect(zh).toContain('已跳过');
		expect(zh).toContain('仍待完成');
		expect(zh).toContain('打开应用模板库');
	});

	it('finish step: says so when the engine cannot persist the choice', () => {
		const body = render(StepFinish, {
			props: {
				steps: setupSteps(emptySetupFacts()),
				checklist: firstRunSteps(emptySetupFacts()),
				skipped: [],
				supported: false
			}
		}).body;

		expect(body).toContain('cannot store setup progress');
	});
});

describe('welcome page: wiring', () => {
	const pageSource = readFileSync(join(ROUTES, 'welcome', '+page.svelte'), 'utf8');
	const layoutSource = readFileSync(join(ROUTES, '+layout.svelte'), 'utf8');

	it('completion is persisted server-side, not in localStorage', () => {
		expect(pageSource).toContain("'system.settings.update'");
		expect(pageSource).toContain('setup_wizard');
		// Resume position and explicit skips ride the same server-side key.
		expect(pageSource).toContain('skipped_steps');
		expect(pageSource).toContain('persistence.skippedSteps');
		// The wizard owns no localStorage key at all (the word may appear in the
		// explanatory comment, so assert on the storage API itself).
		expect(pageSource).not.toContain('localStorage.getItem');
		expect(pageSource).not.toContain('localStorage.setItem');
	});

	it('reads real state from the existing RPCs rather than asking the user', () => {
		for (const method of [
			'system.settings.get',
			'system.info',
			'auth.me',
			'auth.list_users',
			'system.network.get',
			'fs.list',
			'service.protocol.list',
			'system.tailscale.get',
			'backup.schedule.list',
			'share.nfs.list',
			'share.smb.list',
			'share.iscsi.list',
			'share.nvmeof.list'
		]) {
			expect(pageSource, method).toContain(`'${method}'`);
		}
	});

	it('the admin step can only set the session account password', () => {
		// The username comes from auth.me / the session context, and a password
		// is only offered when the engine flagged a default password.
		expect(pageSource).toContain('auth.change_password');
		expect(pageSource).toContain("username = me?.username ?? session?.username ?? null");
		expect(pageSource).toContain('mustChangePassword');
	});

	it('focuses the step heading on a step change', () => {
		expect(pageSource).toContain('bind:this={headingEl}');
		expect(pageSource).toContain('headingEl?.focus()');
		expect(pageSource).toContain('tabindex="-1"');
	});

	it('the step indicator announces the current step', () => {
		expect(pageSource).toContain('aria-current');
		expect(pageSource).toContain('welcome.currentStep');
		expect(pageSource).toContain('welcome.stepsAria');
	});

	it('the shell opens it from the wizard model and never from a browser flag', () => {
		expect(layoutSource).toContain('setupAppears(');
		expect(layoutSource).toContain('readSetupPersistence(');
		expect(layoutSource).toContain("goto('/welcome'");
		expect(layoutSource).toContain('SETUP_SESSION_CONTEXT');
		expect(layoutSource).toContain("i18n.t('welcome.runAgain')");
		// No localStorage key of its own for the wizard.
		expect(layoutSource).not.toContain('setup_wizard_dismissed');
	});

	it('every welcome key exists in both locales', () => {
		const keys = Object.keys(catalogs.en).filter((key) => key.startsWith('welcome.'));
		expect(keys.length).toBeGreaterThan(40);
		for (const key of keys) {
			expect(catalogs['zh-CN'][key], `zh-CN missing ${key}`).toBeTruthy();
		}
	});
});

describe('welcome route: policy', () => {
	it('is an admin-only management page', () => {
		expect(pageIdForPath('/welcome')).toBe('welcome');
		expect(PAGE_POLICY.welcome.minRole).toBe('admin');
		expect(canSeePage('admin', 'welcome')).toBe(true);
		expect(canSeePage('operator', 'welcome')).toBe(false);
		expect(canSeePage('readonly', 'welcome')).toBe(false);
		expect(canSeePage('user', 'welcome')).toBe(false);
	});
});
