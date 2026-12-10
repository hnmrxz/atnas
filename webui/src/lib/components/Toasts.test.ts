import { beforeEach, describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import Toasts from './Toasts.svelte';
import { clearToasts, info, success, undoable } from '$lib/toast.svelte';
import { i18n } from '$lib/i18n/i18n.svelte';

// Toasts reads module-level state and the locale is a module-level singleton, so
// each test pins both (I18N.md §4.4).
beforeEach(() => {
	clearToasts();
	i18n.set('en');
});

describe('Toasts undo affordance', () => {
	it('renders the Undo button on an undoable toast in English', () => {
		undoable('Renamed "a.txt" to "b.txt".', async () => ({ ok: true }));
		const { body } = render(Toasts);
		expect(body).toContain('Renamed');
		// Svelte emits comment markers between the button's children, so match the
		// label rather than the exact markup shape.
		expect(body).toContain('Undo');
		expect(body).not.toContain('撤销');
		// The button is the design-system primitive, not a native control.
		expect(body).toContain('data-slot="button"');
	});

	it('renders the Undo button in Simplified Chinese', () => {
		i18n.set('zh-CN');
		undoable('已将“a.txt”重命名为“b.txt”。', async () => ({ ok: true }));
		const { body } = render(Toasts);
		expect(body).toContain('已将');
		expect(body).toContain('撤销');
		expect(body).not.toContain('Undo');
	});

	it('does not render an action button on a plain toast', () => {
		success('Saved');
		const { body } = render(Toasts);
		expect(body).toContain('Saved');
		expect(body).not.toContain('Undo');
	});

	// ── the optional action label (added for the Files page) ──
	//
	// The extension must be additive: an action without a label keeps saying
	// "Undo", so the two pages that were already wired (protocols, mounts) need
	// no change, and a toast with no action at all still renders no button.

	it('uses the action label when one is given, in both locales', () => {
		undoable('"a.txt" moved to the recycle bin', async () => ({ ok: true }), 'Restore');
		let { body } = render(Toasts);
		expect(body).toContain('Restore');
		expect(body).not.toContain('Undo');

		clearToasts();
		i18n.set('zh-CN');
		undoable('“a.txt”已移入回收站', async () => ({ ok: true }), i18n.t('files.restore'));
		body = render(Toasts).body;
		expect(body).toContain('恢复');
	});

	it('falls back to the generic label when the action has none', () => {
		// This is what the protocols/mounts pages rely on: they pass no label.
		undoable('Moved "a.txt".', async () => ({ ok: true }));
		const toast = render(Toasts).body;
		expect(toast).toContain('Undo');
	});

	it('keeps a navigable link and an action apart on different toasts', () => {
		// An existing use of the toast shape that has nothing to do with undo: it
		// must still render its link, and must not sprout an action button.
		info('Removing sda from "pool".', { href: '/operations', label: 'View on Operations' });
		const { body } = render(Toasts);
		expect(body).toContain('View on Operations');
		expect(body).toContain('href="/operations"');
		expect(body).not.toContain('data-slot="button"');
	});

	it('does not steal focus when it appears', () => {
		// A toast that moves focus interrupts typing; the action has to be
		// reachable, not automatic. There is no autofocus on the panel or on the
		// action button, and the source guard below keeps it that way.
		undoable('Renamed "a.txt" to "b.txt".', async () => ({ ok: true }), 'Undo');
		const { body } = render(Toasts);
		expect(body).not.toContain('autofocus');
	});
});
