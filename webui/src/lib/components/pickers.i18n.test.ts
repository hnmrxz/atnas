import { beforeEach, describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import ListenAddressPicker from './ListenAddressPicker.svelte';
import PathPicker from './PathPicker.svelte';
import { i18n } from '$lib/i18n/i18n.svelte';

// These two pickers sit inside already-translated pages (sharing, files,
// backups), so their own copy is the last thing a Chinese operator sees in
// English. Render them in both locales; the locale is a module-level singleton,
// so pin it per test (I18N.md §4.4).
beforeEach(() => {
	i18n.set('en');
});

function picker(): string {
	const { body } = render(ListenAddressPicker, {
		props: { address: '0.0.0.0', family: 'ipv4', allowWildcards: true }
	});
	return body;
}

function pathPicker(): string {
	const { body } = render(PathPicker, {
		props: { open: true, onPick: () => {}, onClose: () => {} }
	});
	return body;
}

describe('ListenAddressPicker locale', () => {
	it('renders English labels by default', () => {
		const body = picker();
		expect(body).toContain('Listen Address');
		expect(body).toContain('Custom address…');
		expect(body).toContain('Family');
		expect(body).toContain('Address');
		expect(body).toContain('All IPv4 interfaces (0.0.0.0)');
		expect(body).toContain('All IPv6 interfaces (::)');
	});

	it('renders Chinese labels once zh-CN is selected', () => {
		i18n.set('zh-CN');
		const body = picker();
		expect(body).toContain('监听地址');
		expect(body).toContain('自定义地址…');
		expect(body).toContain('地址族');
		expect(body).toContain('地址');
		expect(body).toContain('所有 IPv4 接口（0.0.0.0）');
		expect(body).toContain('所有 IPv6 接口（::）');
		expect(body).not.toContain('Listen Address');
		// Protocol names are never translated, and the option values stay the
		// exact strings the engine expects.
		expect(body).toContain('value="ipv4"');
		expect(body).toContain('>IPv4</option>');
		expect(body).toContain('<option value="wild:0.0.0.0">');
	});
});

describe('PathPicker locale', () => {
	it('renders its default title and controls in English', () => {
		const body = pathPicker();
		expect(body).toContain('Pick host path');
		expect(body).toContain('Use this path');
		expect(body).toContain('Cancel');
		expect(body).toContain('No subfolders here.');
		expect(body).toContain('Pick a folder under /fs');
	});

	it('renders its default title and controls in Chinese', () => {
		i18n.set('zh-CN');
		const body = pathPicker();
		expect(body).toContain('选择主机路径');
		expect(body).toContain('使用此路径');
		expect(body).toContain('取消');
		expect(body).toContain('此目录下没有子文件夹。');
		expect(body).toContain('在 /fs 下选择一个文件夹');
		expect(body).not.toContain('Pick host path');
	});
});
