import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import DownloadsPage from '../routes/downloads/+page.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import { canMutatePage, PAGE_POLICY } from './permissions';

// Server-side rendering of `/downloads`.
//
// What this CAN prove: the page mounts in both locales with only translated
// copy, it exposes the four RPC methods the engine serves, and the role gate is
// the same one the nav visibility uses.
//
// What this CANNOT prove, and a browser is still needed for: that a started
// download visibly moves its progress bar over time, that the PathPicker dialog
// opens on screen, that the toast appears, and that the poll stops after the
// last job finishes (the timer is `onMount`-only, which never runs here).

const PAGE = join(process.cwd(), 'src', 'lib', 'components', 'downloads', 'DownloadsView.svelte');
const ADAPTER = join(process.cwd(), 'src', 'routes', 'downloads', '+page.svelte');

beforeEach(() => {
	i18n.set('en');
});

function page(): string {
	return render(DownloadsPage).body;
}

describe('downloads page: first paint, both locales', () => {
	it('renders its heading, the start form and a loading state in English', () => {
		const body = page();
		expect(body).toContain('<h1');
		expect(body).toContain('Downloads');
		expect(body).toContain('Queue an HTTP or HTTPS download into a folder on this NAS');
		expect(body).toContain('URL');
		expect(body).toContain('Destination folder');
		expect(body).toContain('Start download');
		expect(body).toContain('Browse');
		// The first paint is the form plus "loading", not a claim about the queue:
		// the empty state only becomes truthful once `downloads.list` answered.
		expect(body).toContain('Loading downloads');
	});

	it('renders the same page in Chinese without leaving English copy behind', () => {
		i18n.set('zh-CN');
		const body = page();
		expect(body).toContain('下载');
		expect(body).toContain('把 HTTP 或 HTTPS 下载任务排入本机某个文件夹，并查看进度。');
		expect(body).toContain('链接');
		expect(body).toContain('目标文件夹');
		expect(body).toContain('开始下载');
		expect(body).toContain('正在加载下载任务');
		for (const english of [
			'Start download',
			'Destination folder',
			'Loading downloads',
			'File name'
		]) {
			expect(body, `zh-CN still renders "${english}"`).not.toContain(english);
		}
	});

	it('offers the empty state through the catalog once the queue answered', () => {
		// The empty state is rendered only when `loading` is false, which needs an
		// RPC answer; the SSR first paint therefore cannot show it. Wiring it to
		// the catalog is what a browser test would then exercise.
		const source = readFileSync(PAGE, 'utf8');
		expect(source).toContain("i18n.t('downloads.empty')");
		expect(catalogs.en['downloads.empty']).toBeTruthy();
		expect(catalogs['zh-CN']['downloads.empty']).toBeTruthy();
	});

	it('never invents a job row before the first RPC answer', () => {
		// A skeleton that pretends a download exists would be a lie the operator
		// cannot distinguish from a real one.
		const body = page();
		expect(body).toContain('aria-busy');
		for (const label of ['Queued', 'Downloading', 'Done', 'Failed', 'Cancelled']) {
			expect(body, `no job row should render "${label}"`).not.toContain(`>${label}<`);
		}
	});
});

describe('downloads page: wiring', () => {
	const source = readFileSync(PAGE, 'utf8');

	it('calls exactly the methods the engine registers', () => {
		for (const method of [
			'downloads.start',
			'downloads.list',
			'downloads.cancel',
			'downloads.remove'
		]) {
			expect(source, method).toContain(`'${method}'`);
		}
	});

	it('gates every mutation on the same policy the navigation uses', () => {
		expect(source).toContain('canMutatePage(');
		expect(source).toContain('mutationDeniedReason(');
		expect(PAGE_POLICY.downloads).toEqual({ minRole: 'readonly', mutateRole: 'operator' });
		// A read-only account can open the page and read the queue...
		expect(canMutatePage('readonly', 'downloads')).toBe(false);
		// ... but only an operator or admin may start, cancel or remove.
		expect(canMutatePage('operator', 'downloads')).toBe(true);
		expect(canMutatePage('admin', 'downloads')).toBe(true);
		// A filesystem-scoped operator is allowed: the engine confines it to its
		// own filesystem instead of refusing the session outright.
		expect(canMutatePage('operator', 'downloads', true)).toBe(true);
	});

	it('uses the shared path browser instead of a free-text-only folder field', () => {
		expect(source).toContain('PathPicker');
	});

	it('polls only while the surface is active and the tab visible (C8)', () => {
		// The gate itself is the shared lifecycle rule; the view must use it and
		// must re-arm when the tab comes back.
		expect(source).toContain('pollWhilePending(');
		expect(source).toContain("document.addEventListener('visibilitychange'");
		expect(source).toContain("document.removeEventListener('visibilitychange'");
		expect(source).toContain('stopPolling()');
		expect(source).toContain('host.active');
		expect(source).toContain('onDestroy');
	});

	it('retries a failure by re-issuing the same request, and confirms a delete', () => {
		// No retry RPC exists in the engine; the retry is `downloads.start` with the
		// failed job's own fields.
		expect(source).toContain('retryRequest(');
		expect(source).toContain("client.call<DownloadJob>('downloads.start', retryRequest(job))");
		expect(source).toContain('confirmDangerous(');
		expect(source).toContain('DownloadDetailDrawer');
	});

	it('routes all copy through the catalog', () => {
		// Every visible sentence in the template is an `i18n.t(...)` call; the
		// design-system/i18n ratchet proves the global count did not move.
		expect(source).toContain("i18n.t('downloads.");
		for (const key of Object.keys(catalogs.en).filter((key) => key.startsWith('downloads.'))) {
			expect(catalogs['zh-CN'][key], key).toBeTruthy();
		}
	});
});

// The route adapter is a THIN ADAPTER (DESKTOP.md R2 C4): it may mount the view
// and build the route host, and it may not contain business logic. Structural,
// because a rendered page cannot prove where the RPC moved.
describe('downloads route adapter is thin (not behaviour proof)', () => {
	const adapter = readFileSync(ADAPTER, 'utf8');

	it('mounts the one view and carries no RPC, fetch or state of its own', () => {
		expect(adapter).toContain(
			"import DownloadsView from '$lib/components/downloads/DownloadsView.svelte'"
		);
		expect(adapter).toContain('<DownloadsView {host}');
		expect(adapter).not.toContain('getClient(');
		expect(adapter).not.toContain('fetch(');
		expect(adapter).not.toContain('$state');
		expect(adapter).not.toContain('onMount');
		expect(adapter).not.toContain('downloads.');
		// The view owns the engine conversation.
		expect(readFileSync(PAGE, 'utf8')).toContain("'downloads.list'");
	});
});
