import { beforeEach, describe, expect, it } from 'vitest';
import { i18n } from './i18n/i18n.svelte';
import { selectPrimaryTlsStatus, type AcmeStatus, type HostTlsStatus } from './tls-status';

// The fallback sentences this module builds are UI copy now, so the tests that
// read them pin the locale (I18N.md §4.4) instead of relying on whatever locale
// a previous test file left behind.
beforeEach(() => {
	i18n.set('en');
});

const staleStatus: AcmeStatus = {
	state: 'success',
	message: 'Certificate active for nas.0f.ee',
	domain: 'nas.0f.ee',
	issuer: 'E7',
	issued: 'Wed, 20 May 2026 11:38:36 +0000',
	expires: 'Tue, 18 Aug 2026 11:38:35 +0000'
};

const renewedHost: HostTlsStatus = {
	host: 'nas.0f.ee',
	state: 'active',
	issuer: 'YE1',
	issued: 'Wed, 19 Aug 2026 00:54:50 +0000',
	expires: 'Tue, 17 Nov 2026 00:54:49 +0000'
};

describe('selectPrimaryTlsStatus', () => {
	it('uses the live primary-domain certificate instead of a stale ACME snapshot', () => {
		const selected = selectPrimaryTlsStatus('NAS.0F.EE', staleStatus, [renewedHost]);

		expect(selected).toMatchObject({
			state: 'success',
			domain: 'nas.0f.ee',
			issuer: 'YE1',
			issued: renewedHost.issued,
			expires: renewedHost.expires
		});
	});

	it('does not use another managed hostname for the primary card', () => {
		const selected = selectPrimaryTlsStatus('nas.0f.ee', staleStatus, [
			{ ...renewedHost, host: 'haze.0f.ee' }
		]);

		expect(selected).toBe(staleStatus);
	});

	it('keeps provisioning errors until a primary certificate exists', () => {
		const error: AcmeStatus = {
			state: 'error',
			message: 'DNS challenge failed',
			domain: 'nas.0f.ee'
		};

		expect(
			selectPrimaryTlsStatus('nas.0f.ee', error, [
				{ host: 'nas.0f.ee', state: 'pending' }
			])
		).toBe(error);
	});

	it('uses the live certificate when the operation snapshot is stale', () => {
		const running: AcmeStatus = {
			...staleStatus,
			state: 'running',
			message: 'Provisioning replacement certificate'
		};

		expect(selectPrimaryTlsStatus('nas.0f.ee', running, [renewedHost])).toMatchObject({
			state: 'success',
			issued: renewedHost.issued
		});

		const error: AcmeStatus = {
			...staleStatus,
			state: 'error',
			message: 'Replacement failed',
			issued: renewedHost.issued
		};
		expect(selectPrimaryTlsStatus('nas.0f.ee', error, [renewedHost])).toMatchObject({
			state: 'success',
			issued: renewedHost.issued
		});
	});

	it('ignores an ACME snapshot for a previously configured domain', () => {
		expect(selectPrimaryTlsStatus('new.0f.ee', staleStatus, [])).toBeNull();
		expect(
			selectPrimaryTlsStatus('new.0f.ee', staleStatus, [
				{ host: 'new.0f.ee', state: 'pending' }
			])
		).toMatchObject({ state: 'running', domain: 'new.0f.ee' });
	});

	it('uses live operation state if the ACME status request failed', () => {
		expect(
			selectPrimaryTlsStatus('nas.0f.ee', null, [
				{ host: 'nas.0f.ee', state: 'failed', renewal_error: 'DNS challenge failed' }
			])
		).toMatchObject({ state: 'error', message: 'DNS challenge failed' });

		expect(
			selectPrimaryTlsStatus('nas.0f.ee', null, [
				{ host: 'nas.0f.ee', state: 'issuing' }
			])
		).toMatchObject({ state: 'running' });
	});

	it('uses a live failure instead of a stale running snapshot', () => {
		const running: AcmeStatus = {
			state: 'running',
			message: 'Waiting for Caddy',
			domain: 'nas.0f.ee'
		};

		expect(
			selectPrimaryTlsStatus('nas.0f.ee', running, [
				{ host: 'nas.0f.ee', state: 'failed', renewal_error: 'DNS challenge failed' }
			])
		).toMatchObject({ state: 'error', message: 'DNS challenge failed' });
	});

	it('does not let stale success override a pending live host', () => {
		expect(
			selectPrimaryTlsStatus('nas.0f.ee', staleStatus, [
				{ host: 'nas.0f.ee', state: 'pending' }
			])
		).toMatchObject({ state: 'running', domain: 'nas.0f.ee' });
	});

	it('handles Caddy success before certificate metadata reaches disk', () => {
		expect(
			selectPrimaryTlsStatus('nas.0f.ee', staleStatus, [
				{ host: 'nas.0f.ee', state: 'active', message: 'certificate obtained successfully' }
			])
		).toMatchObject({ state: 'success', domain: 'nas.0f.ee' });
	});

	it('surfaces an expired live primary certificate as an error', () => {
		const selected = selectPrimaryTlsStatus('nas.0f.ee', staleStatus, [
			{ ...renewedHost, state: 'expired' }
		]);

		expect(selected?.state).toBe('error');
		expect(selected?.message).toContain('expired');
		expect(selected?.expires).toBe(renewedHost.expires);
	});
});

/**
 * Each sentence the module synthesises (as opposed to the engine's own
 * `message`/`renewal_error`, which is passed through verbatim) in both
 * languages. The zh-CN column is the translation the /tls page shows after the
 * operator switches language; the sentence is produced at selection time, so
 * the page's `$derived` picks the new language up without a reload.
 */
describe('selectPrimaryTlsStatus fallback copy', () => {
	const cases: {
		name: string;
		domain: string;
		acme: AcmeStatus | null;
		hosts: HostTlsStatus[];
		en: string;
		zh: string;
	}[] = [
		{
			name: 'active host without certificate metadata',
			domain: 'nas.0f.ee',
			acme: null,
			hosts: [{ host: 'nas.0f.ee', state: 'active' }],
			en: 'Certificate active for nas.0f.ee',
			zh: 'nas.0f.ee 的证书已生效'
		},
		{
			name: 'active host with certificate metadata',
			domain: 'nas.0f.ee',
			acme: null,
			hosts: [renewedHost],
			en: 'Certificate active for nas.0f.ee',
			zh: 'nas.0f.ee 的证书已生效'
		},
		{
			name: 'failed issuance with no engine error',
			domain: 'nas.0f.ee',
			acme: null,
			hosts: [{ host: 'nas.0f.ee', state: 'failed' }],
			en: 'Certificate issuance failed',
			zh: '证书签发失败'
		},
		{
			name: 'pending issuance',
			domain: 'nas.0f.ee',
			acme: null,
			hosts: [{ host: 'nas.0f.ee', state: 'issuing' }],
			en: 'Waiting for Caddy to obtain a certificate...',
			zh: '正在等待 Caddy 获取证书…'
		},
		{
			name: 'expired host with an expiry stamp',
			domain: 'nas.0f.ee',
			acme: null,
			hosts: [{ ...renewedHost, state: 'expired' }],
			en: `Certificate for nas.0f.ee expired on ${renewedHost.expires}`,
			zh: `nas.0f.ee 的证书已于 ${renewedHost.expires} 过期`
		},
		{
			name: 'expired host with no expiry stamp',
			domain: 'nas.0f.ee',
			acme: null,
			hosts: [
				{ host: 'nas.0f.ee', state: 'expired', issuer: 'YE1', issued: renewedHost.issued }
			],
			en: 'Certificate for nas.0f.ee expired',
			zh: 'nas.0f.ee 的证书已过期'
		}
	];

	for (const c of cases) {
		it(`${c.name} — en`, () => {
			i18n.set('en');
			expect(selectPrimaryTlsStatus(c.domain, c.acme, c.hosts)?.message).toBe(c.en);
		});

		it(`${c.name} — zh-CN`, () => {
			i18n.set('zh-CN');
			expect(selectPrimaryTlsStatus(c.domain, c.acme, c.hosts)?.message).toBe(c.zh);
		});
	}

	it('leaves the engine\'s own sentence alone in both languages', () => {
		const host: HostTlsStatus = {
			host: 'nas.0f.ee',
			state: 'active',
			message: 'certificate obtained successfully'
		};
		i18n.set('en');
		expect(selectPrimaryTlsStatus('nas.0f.ee', null, [host])?.message).toBe(
			'certificate obtained successfully'
		);
		i18n.set('zh-CN');
		expect(selectPrimaryTlsStatus('nas.0f.ee', null, [host])?.message).toBe(
			'certificate obtained successfully'
		);
	});
});
