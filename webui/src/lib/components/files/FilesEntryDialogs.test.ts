import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import FilesEntryDialogs from './FilesEntryDialogs.svelte';
import { catalogs } from '$lib/i18n/catalogs';

function renderShare(shareUrl: string) {
	return render(FilesEntryDialogs, {
		props: {
			instanceId: 'test',
			viewPath: 'tank/docs',
			mkdirTried: false,
			renameTarget: null,
			renameTried: false,
			deleteTarget: null,
			shareTarget: { name: 'report.pdf', is_dir: false, size: 100, modified: 1 },
			shareUrl,
			shareCopied: false,
			shareBusy: false,
			shareError: '',
			onBeforeCloseNewFolder: () => true,
			onCloseNewFolder: () => {},
			onRequestCloseNewFolder: () => {},
			onCreateDir: () => {},
			onBeforeCloseRename: () => true,
			onCloseRename: () => {},
			onRequestCloseRename: () => {},
			onConfirmRename: () => {},
			onConfirmDelete: () => {},
			onCancelDelete: () => {},
			onCopyShareUrl: () => {},
			onCloseShare: () => {},
			onCreateShare: () => {}
		}
	}).body;
}

describe('guest-share link-ready QR', () => {
	it('renders a real scannable QR SVG for the one-time link', () => {
		const body = renderShare('http://192.168.1.10:8080/share/token-123');
		expect(body).toContain('data-guest-share-qr');
		expect(body).toContain(catalogs.en['files.share.qrAlt']);
		expect(body).toContain('<path d="M4,4h1v1h-1z');
		expect(body).not.toContain(catalogs.en['files.share.qrUnavailable']);
	});

	it('states honestly when the link exceeds the supported QR capacity', () => {
		const body = renderShare(`https://atnas.example.com/share/${'x'.repeat(400)}`);
		expect(body).not.toContain('data-guest-share-qr');
		expect(body).toContain(catalogs.en['files.share.qrUnavailable']);
	});
});
