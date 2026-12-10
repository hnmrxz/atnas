/**
 * Certificate-state copy is UI text, not engine data: the endpoint reports
 * `state` (active/failed/issuing/…), the domain, and the certificate metadata —
 * it does not ship a sentence. The fall-through sentences below are therefore
 * built here and must follow the selected language. They are produced at
 * **call time** (I18N.md §4.2), not from a module-level constant, so a locale
 * switch re-renders the card: the `/tls` page reads the result inside a
 * `$derived.by`, which re-runs when `i18n.locale` changes.
 *
 * An engine-supplied `message`/`renewal_error` is passed through verbatim — it
 * is engine prose (journal/ACME diagnostics), not ours to translate.
 */

import { t } from './i18n/i18n.svelte';

export type AcmeStatus = {
	state: string;
	message: string;
	domain?: string;
	expires?: string;
	issued?: string;
	issuer?: string;
	last_attempt?: string;
};

export type HostTlsStatus = {
	host: string;
	state: 'active' | 'expiring' | 'expired' | 'issuing' | 'failed' | 'pending';
	issuer?: string;
	issued?: string;
	expires?: string;
	expires_in_days?: number;
	message?: string;
	renewal_error?: string;
	app?: string;
};

export function selectPrimaryTlsStatus(
	domain: string,
	acmeStatus: AcmeStatus | null,
	hostStatuses: HostTlsStatus[]
): AcmeStatus | null {
	const normalizedDomain = domain.trim().toLowerCase();
	const scopedAcmeStatus =
		acmeStatus?.domain && acmeStatus.domain.toLowerCase() !== normalizedDomain
			? null
			: acmeStatus;
	const hostStatus = hostStatuses.find((status) => status.host.toLowerCase() === normalizedDomain);
	if (!hostStatus) {
		return scopedAcmeStatus;
	}
	const hasCertificate = Boolean(hostStatus.issued || hostStatus.expires || hostStatus.issuer);
	if (!hasCertificate) {
		if (hostStatus.state === 'active') {
			return {
				state: 'success',
				message: hostStatus.message ?? t('tls.statusActiveForHost', { host: hostStatus.host }),
				domain: hostStatus.host
			};
		}
		if (hostStatus.state === 'failed') {
			return {
				state: 'error',
				message:
					hostStatus.renewal_error ?? hostStatus.message ?? t('tls.statusIssuanceFailed'),
				domain: hostStatus.host
			};
		}
		if (hostStatus.state === 'issuing' || hostStatus.state === 'pending') {
			if (
				hostStatus.state === 'pending' &&
				(scopedAcmeStatus?.state === 'running' || scopedAcmeStatus?.state === 'error')
			) {
				return scopedAcmeStatus;
			}
			return {
				state: 'running',
				message: hostStatus.message ?? t('tls.statusAwaitingCertificate'),
				domain: hostStatus.host
			};
		}
		return null;
	}

	const expired = hostStatus.state === 'expired';
	return {
		state: expired ? 'error' : 'success',
		message: expired
			? hostStatus.expires
				/* `expires` is the engine's stamp, shown verbatim — only the
				   surrounding sentence is ours. */
				? t('tls.statusExpiredForHostOn', { host: hostStatus.host, date: hostStatus.expires })
				: t('tls.statusExpiredForHost', { host: hostStatus.host })
			: t('tls.statusActiveForHost', { host: hostStatus.host }),
		domain: hostStatus.host,
		issuer: hostStatus.issuer,
		issued: hostStatus.issued,
		expires: hostStatus.expires,
		last_attempt: scopedAcmeStatus?.last_attempt
	};
}
