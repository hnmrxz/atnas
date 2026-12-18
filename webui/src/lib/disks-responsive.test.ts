import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const page = readFileSync(
	join(process.cwd(), 'src', 'routes', 'disks', '+page.svelte'),
	'utf8'
);
const alerts = readFileSync(
	join(process.cwd(), 'src', 'routes', 'alerts', '+page.svelte'),
	'utf8'
);

describe('v3.5 Disks table at phone widths', () => {
	it('keeps a readable minimum width in its controlled horizontal scroller', () => {
		expect(page).toContain('<div class="overflow-x-auto">');
		expect(page).toContain('min-w-[760px] text-sm [&_th]:whitespace-nowrap');
	});
	it('keeps Alerts rule table readable via a controlled horizontal scroller', () => {
		expect(alerts).toContain('<div class="overflow-x-auto">');
		expect(alerts).toContain('min-w-[760px] text-sm [&_th]:whitespace-nowrap');
	});
});
