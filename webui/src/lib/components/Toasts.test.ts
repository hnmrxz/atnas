import { beforeEach, describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import Toasts from './Toasts.svelte';
import { clearToasts, success, undoable } from '$lib/toast.svelte';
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
});
