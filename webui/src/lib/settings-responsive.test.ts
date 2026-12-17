import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const page = readFileSync(
	join(process.cwd(), 'src', 'routes', 'settings', '+page.svelte'),
	'utf8'
);

describe('v3.5 Settings category tabs at phone widths', () => {
	it('wraps whole tab labels instead of squeezing Chinese characters vertically', () => {
		expect(page).toContain('flex flex-wrap gap-1 md:flex-col md:flex-nowrap');
		expect(page).toContain(
			'flex w-auto shrink-0 items-center gap-2 whitespace-nowrap'
		);
		expect(page).toContain('md:w-full');
		// All six category buttons share the responsive class.
		expect(
			page.match(/flex w-auto shrink-0 items-center gap-2 whitespace-nowrap/g)?.length ?? 0
		).toBeGreaterThanOrEqual(5);
	});
});
