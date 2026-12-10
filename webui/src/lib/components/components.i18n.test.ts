/**
 * The remaining shared components, localized.
 *
 * Three layers, because these widgets have three different kinds of guard:
 *
 *  1. **Every `components.*` key a component file names must exist in both
 *     catalogs.** Extracted from the source, so a typo or a key added to one
 *     language only fails here even when the component never renders in a test
 *     (the two permission-gated diagnostics panels cannot be SSR-rendered —
 *     their gate is set inside `onMount`).
 *  2. **A table-driven render matrix**: each component is rendered in English
 *     and in Chinese and must show its own string in one and not the other.
 *     That is the proof that nothing was captured at import time (I18N.md §4.2).
 *  3. **A structural guard** over `src/lib/components/**` (excluding the
 *     `ui/` primitives, which carry no copy): no hardcoded English sentence
 *     node and no hardcoded English `aria-label` / `title` / `placeholder`.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import { catalogs } from '$lib/i18n/catalogs';
import { i18n } from '$lib/i18n/i18n.svelte';
import AlertRuleEditor from './AlertRuleEditor.svelte';
import BcachefsDiagnostics from './BcachefsDiagnostics.svelte';
import BridgeCreator from './BridgeCreator.svelte';
import ClassicSidebarNav from './ClassicSidebarNav.svelte';
import DhcpRelayEditor from './DhcpRelayEditor.svelte';
import LauncherSidebarNav from './LauncherSidebarNav.svelte';
import MaintenanceReboot from './MaintenanceReboot.svelte';
import ReconnectSpinner from './ReconnectSpinner.svelte';
import UnavailableVmDisks from './UnavailableVmDisks.svelte';

const COMPONENTS = join(process.cwd(), 'src', 'lib', 'components');
const PRIMITIVES = join(COMPONENTS, 'ui');

function componentFiles(dir: string = COMPONENTS, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			if (path === PRIMITIVES) continue;
			componentFiles(path, out);
		} else if (name.endsWith('.svelte')) {
			out.push(path);
		}
	}
	return out;
}

afterEach(() => {
	i18n.set('en');
});

describe('every components.* key a component names exists in both locales', () => {
	const files = componentFiles();
	expect(files.length).toBeGreaterThan(20);

	for (const file of files) {
		const relative = file.slice(COMPONENTS.length + 1);
		const keys = [...readFileSync(file, 'utf8').matchAll(/'(components\.[A-Za-z0-9.]+)'/g)].map(
			(match) => match[1]
		);
		if (keys.length === 0) continue;
		it(relative, () => {
			for (const key of new Set(keys)) {
				expect(catalogs.en[key], `${relative}: missing English ${key}`).toBeTruthy();
				expect(catalogs['zh-CN'][key], `${relative}: missing Chinese ${key}`).toBeTruthy();
			}
		});
	}
});

/** Render in English, then in Chinese; both strings must be visible in turn. */
function bothWays(
	name: string,
	body: () => string,
	en: string,
	zh: string
): void {
	it(name, () => {
		i18n.set('en');
		const english = body();
		expect(english).toContain(en);
		i18n.set('zh-CN');
		const chinese = body();
		expect(chinese).toContain(zh);
		expect(chinese).not.toContain(en);
	});
}

// Each component has its own props type; the matrix only ever passes a plain
// object literal, so the helper takes the component as `any` rather than a
// fifteen-way union of unrelated `Component<Props>` types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function renderBody(Component: any, props: Record<string, unknown>): string {
	return render(Component, { props }).body;
}

const ALERT_RULE = {
	id: 'r1',
	name: 'CPU hot',
	enabled: true,
	metric: 'disk_temperature' as const,
	condition: 'above' as const,
	threshold: 55,
	severity: 'warning' as const,
	disk_type: 'ssd' as const
};

const VM_CANDIDATES = [
	{
		subvolume: { filesystem: 'tank', name: 'vm-disk', block_device: '/dev/zvol/tank/vm-disk' },
		consumers: ['VM web (running)']
	}
];

describe('component render matrix', () => {
	bothWays(
		'BridgeCreator',
		() => renderBody(BridgeCreator, { networkState: null }),
		'Create Bridge Interface',
		'创建网桥接口'
	);

	bothWays(
		'DhcpRelayEditor',
		() =>
			renderBody(DhcpRelayEditor, {
				value: { server: '', upstream: '' },
				networkState: null,
				bridgeName: 'br0'
			}),
		'DHCP server IPv4 address',
		'DHCP 服务器 IPv4 地址'
	);

	bothWays(
		'MaintenanceReboot',
		() => renderBody(MaintenanceReboot, {}),
		'Rebooting into storage maintenance',
		'正在重启进入存储维护模式'
	);

	bothWays(
		'UnavailableVmDisks',
		() => renderBody(UnavailableVmDisks, { candidates: VM_CANDIDATES }),
		'Unavailable disks',
		'不可用磁盘'
	);

	bothWays(
		'AlertRuleEditor',
		() =>
			renderBody(AlertRuleEditor, {
				rule: ALERT_RULE,
				unit: 'celsius',
				metricLabel: 'Disk temperature',
				conditionLabel: 'Above',
				onSave: async () => true,
				onCancel: () => {}
			}),
		'Edit Alert Rule',
		'编辑告警规则'
	);

	bothWays(
		'LauncherSidebarNav',
		() => renderBody(LauncherSidebarNav, { collapsed: false, active: false, group: null }),
		'Browse categories and pages',
		'浏览分类与页面'
	);

	bothWays(
		'ClassicSidebarNav',
		() =>
			renderBody(ClassicSidebarNav, {
				entries: [],
				currentHref: '/',
				activeGroupId: null,
				expandedGroups: {},
				collapsed: false,
				isSearching: false,
				searchMatches: new Set<string>(),
				onToggleGroup: () => {},
				onNavigate: () => {}
			}),
		'aria-label="Primary navigation"',
		'aria-label="主导航"'
	);

	bothWays(
		'BcachefsDiagnostics',
		() => renderBody(BcachefsDiagnostics, {}),
		'bcachefs Diagnostics',
		'bcachefs 诊断'
	);

	bothWays(
		'ReconnectSpinner',
		() => renderBody(ReconnectSpinner, {}),
		'Reconnecting...',
		'正在重新连接…'
	);
});

describe('dialog copy (the primitives portal their content, so it cannot be SSR-rendered)', () => {
	// bits-ui's Dialog only renders its content on the client, so the two
	// modal components are guarded by the key table above, the structural
	// English guard below, and this explicit en/zh table.
	const DIALOG_KEYS = [
		'components.unlockFs.title',
		'components.unlockFs.description',
		'components.unlockFs.passphrase',
		'components.unlockFs.unlock',
		'components.unlockFs.unlocking',
		'components.unlockFs.unlockedToast'
	];

	it('has a distinct Chinese string for each dialog sentence', () => {
		for (const key of DIALOG_KEYS) {
			i18n.set('en');
			const english = i18n.t(key);
			i18n.set('zh-CN');
			const chinese = i18n.t(key);
			expect(chinese, key).not.toBe(english);
			expect(chinese, key).toMatch(/[\u4e00-\u9fff]/);
		}
	});

	it('the confirm dialog reuses the shared Cancel label', () => {
		i18n.set('en');
		expect(i18n.t('common.cancel')).toBe('Cancel');
		i18n.set('zh-CN');
		expect(i18n.t('common.cancel')).toBe('取消');
	});
});

describe('permission-gated panels resolve their copy through the catalog', () => {
	// PerformanceDiagnostics and WebuiListeners only render after an
	// authenticated probe in `onMount`, which server-side rendering never runs,
	// so their guard is the key table above plus these explicit checks.
	const PANEL_KEYS = [
		'components.performanceDiagnostics.title',
		'components.performanceDiagnostics.collectFailed',
		'components.performanceDiagnostics.checkpointFailed',
		'components.webuiListeners.title',
		'components.webuiListeners.invalidPorts',
		'components.webuiListeners.confirmTitle',
		'components.webuiListeners.confirmBody'
	];

	it('has a distinct Chinese string for each panel sentence', () => {
		for (const key of PANEL_KEYS) {
			i18n.set('en');
			const english = i18n.t(key);
			i18n.set('zh-CN');
			const chinese = i18n.t(key);
			expect(chinese, key).not.toBe(english);
			expect(chinese, key).toMatch(/[\u4e00-\u9fff]/);
		}
	});
});

describe('no component returns to hardcoded English display copy', () => {
	it('no English sentence text node survives outside the ui primitives', () => {
		for (const file of componentFiles()) {
			const src = readFileSync(file, 'utf8');
			// Code and comments are not copy; the template is.
			const body = src
				.replace(/<script[\s\S]*?<\/script>/g, '')
				.replace(/<!--[\s\S]*?-->/g, '')
				.replace(/\/\*[\s\S]*?\*\//g, '');
			const relative = file.slice(COMPONENTS.length + 1);
			const sentences = [...body.matchAll(/>\s*([A-Z][a-z]+(?: [^\s<>{}]+){2,})\s*</g)];
			expect(
				sentences.map((match) => match[1]),
				`${relative} still renders English copy`
			).toEqual([]);
		}
	});

	it('no English aria-label, title or placeholder survives', () => {
		for (const file of componentFiles()) {
			const src = readFileSync(file, 'utf8');
			const relative = file.slice(COMPONENTS.length + 1);
			const literals = [
				...src.matchAll(/(?:aria-label|title|placeholder)="([A-Za-z][A-Za-z0-9 ,.'?!/()-]{3,})"/g)
			]
				// Technical values are not copy: an editor key hint or a sample
				// address stays Latin in both languages.
				.filter((match) => !/^[A-Z]{2,}$/.test(match[1]))
				.map((match) => match[1]);
			expect(literals, `${relative} still has English attribute copy`).toEqual([]);
		}
	});
});
