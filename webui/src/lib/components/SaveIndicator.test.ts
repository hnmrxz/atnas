// The inline save confirmation is the only thing that tells an operator an
// instant-save control worked: the section has no Save button. These render the
// component server-side (no DOM, no pointer) and assert what the operator gets
// in the accessibility tree and in the label text — in both locales.

import { beforeEach, describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import SaveIndicator from './SaveIndicator.svelte';
import { i18n } from '$lib/i18n/i18n.svelte';
import type { SaveStatus } from './settingsSaveModel';

function indicator(status: SaveStatus): string {
	return render(SaveIndicator, { props: { status } }).body;
}

beforeEach(() => {
	i18n.set('en');
});

describe('SaveIndicator', () => {
	it('is a polite live region in every state, so a late label is announced', () => {
		for (const status of ['idle', 'saving', 'saved', 'error'] as SaveStatus[]) {
			const body = indicator(status);
			expect(body, `${status} lost its live region`).toContain('role="status"');
			expect(body).toContain('aria-live="polite"');
		}
	});

	it('says nothing while idle', () => {
		const body = indicator('idle');
		expect(body).not.toContain('Saving');
		expect(body).not.toContain('Saved');
		expect(body).not.toContain('Not saved');
		// The region itself stays mounted; only its content is empty.
		expect(body).toContain('data-save-indicator="idle"');
	});

	it('says Saving, Saved and Not saved for the three outcomes', () => {
		expect(indicator('saving')).toContain('Saving');
		expect(indicator('saved')).toContain('Saved');
		expect(indicator('error')).toContain('Not saved');
	});

	it('translates the confirmation, so it is not English-only', () => {
		i18n.set('zh-CN');
		expect(indicator('saved')).toContain('已保存');
		expect(indicator('error')).toContain('未保存');
		expect(indicator('saving')).toContain('保存中');
	});

	it('marks the failure state with the destructive token, not a palette colour', () => {
		// The design-system ratchet forbids new hard-coded palette classes; a
		// failure must read as a failure through the theme token instead.
		expect(indicator('error')).toContain('text-destructive-foreground');
		expect(indicator('saved')).not.toContain('text-destructive-foreground');
	});
});
