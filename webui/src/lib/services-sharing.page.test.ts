import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), 'src', ...parts), 'utf8');
const SERVICES = read('routes', 'services', '+page.svelte');
const GUEST = read('routes', 'sharing', 'GuestSharesPanel.svelte');

describe('Services / Sharing professional interaction wiring', () => {
	it('points protocol and UPS configuration at their dedicated surfaces instead of duplicating entry buttons', () => {
		expect(SERVICES).toContain("['nfs', 'smb', 'iscsi', 'nvmeof'].includes(proto.name)");
		expect(SERVICES).toContain('goto(`/sharing#${proto.name}`)');
		expect(SERVICES).toContain("proto.name === 'nut'");
		expect(SERVICES).toContain("goto('/ups')");
		expect(SERVICES).toContain("['ssh', 'watchdog', 'rest-server'].includes(proto.name)");
	});

	it('keeps guest share access limits explicit and disables lifecycle actions while a mutation is in flight', () => {
		expect(GUEST).toContain('data-guest-share={s.id}');
		expect(GUEST).toContain('sharing.guests.passwordRequired');
		expect(GUEST).toContain('sharing.guests.passwordNone');
		expect(GUEST).toContain('sharing.guests.downloadsUsedOfMax');
		expect(GUEST).toContain('sharing.guests.downloadsUnlimited');
		expect(GUEST).toContain('sharing.guests.expiresOn');
		expect(GUEST).toContain('disabled={busyId !== null}');
		expect(GUEST).toContain('await withToast(() => getClient().call(\'guestshare.revoke\'');
		expect(GUEST).toContain('await withToast(() => getClient().call(\'guestshare.remove\'');
	});
});
