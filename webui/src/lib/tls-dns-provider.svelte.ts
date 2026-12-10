import { t } from './i18n/i18n.svelte';

/** Keep the dropdown choice independent of the custom code being edited. */
export class TlsDnsProviderForm {
	selection = $state('');
	customCode = $state('');

	get provider(): string {
		return this.selection === 'other' ? this.customCode.trim() : this.selection;
	}

	load(savedProvider: string, knownProviders: readonly { code: string }[]): void {
		const provider = savedProvider.trim();
		const custom = !!provider && !knownProviders.some(p => p.code === provider);
		this.selection = custom ? 'other' : provider;
		this.customCode = custom ? provider : '';
	}

	validationError(acmeEnabled: boolean, challengeType: string): string | null {
		if (!acmeEnabled || challengeType !== 'dns' || this.provider) return null;
		// Resolved on every call, not cached in a field: the locale can change
		// between renders and the inline hint must follow it.
		return this.selection === 'other'
			? t('validation.dns.enterCode')
			: t('validation.dns.selectProvider');
	}
}
