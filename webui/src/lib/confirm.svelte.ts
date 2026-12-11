/**
 * Imperative confirm dialog — drop-in replacement for window.confirm().
 * Mount <ConfirmDialog /> once in the root layout, then call:
 *   if (!await confirm('Title', 'Message')) return;
 *
 * The button labels are optional and stay in the locale's own words: callers
 * that care pass an already-translated string, and `ConfirmDialog` fills the
 * default from the catalog at render time. The default must NOT be resolved
 * here — this module is imported once, so `i18n.t('common.confirm')` at module
 * scope would freeze the label in whatever language was active at import
 * (I18N.md §4.2), and the dialog would then ignore a later language switch.
 */

import { registerSessionReset } from './client';

interface ConfirmState {
	open: boolean;
	title: string;
	message: string;
	confirmLabel?: string;
	cancelLabel?: string;
	resolve: ((v: boolean) => void) | null;
}

export const confirmState = $state<ConfirmState>({
	open: false,
	title: '',
	message: '',
	resolve: null,
});

interface ConfirmOptions {
	confirmLabel?: string;
	cancelLabel?: string;
}

export function confirm(title: string, message?: string, options?: ConfirmOptions): Promise<boolean> {
	return new Promise((resolve) => {
		confirmState.resolve?.(false);
		confirmState.title = title;
		confirmState.message = message ?? '';
		confirmState.confirmLabel = options?.confirmLabel;
		confirmState.cancelLabel = options?.cancelLabel;
		confirmState.resolve = resolve;
		confirmState.open = true;
	});
}

export function confirmRespond(value: boolean) {
	confirmState.open = false;
	confirmState.resolve?.(value);
	confirmState.resolve = null;
	confirmState.title = '';
	confirmState.message = '';
	confirmState.confirmLabel = undefined;
	confirmState.cancelLabel = undefined;
}

registerSessionReset(() => confirmRespond(false));
