/**
 * Brand guard: user-visible copy says ATNAS, not the pre-rebrand "NASty".
 *
 * The rebrand is staged (issue #12): identifiers stay because they are contracts
 * (`services.nasty` alias, `/var/lib/nasty` migration, `nasty-engine.service`,
 * `table inet nasty` cleanup, the `nasty_session` cookie), and so does the webhook
 * signature header `X-NASty-Signature` — receivers verify with that exact name.
 * What must not linger is the brand in *copy a user reads*.
 *
 * This test reads the catalogs and the engine-message map (the two places UI copy
 * lives) and fails on any leftover "NASty" that is not the protocol header. It is
 * deliberately a text scan, not a rendered check: a missing translation or a
 * template that forgets a key is the i18n parity test's job.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const CATALOG_DIR = join(process.cwd(), 'src/lib/i18n/catalogs');
const ENGINE_MESSAGES = join(process.cwd(), 'src/lib/i18n/engineMessages.ts');

const ALLOWED = 'X-NASty-Signature';

function files(): string[] {
	return [
		...readdirSync(CATALOG_DIR)
			.filter((name) => name.endsWith('.ts'))
			.map((name) => join(CATALOG_DIR, name)),
		ENGINE_MESSAGES
	];
}

describe('brand in user-visible copy', () => {
	it('no catalog or engine-message string still says NASty', () => {
		const offenders: string[] = [];
		for (const file of files()) {
			const text = readFileSync(file, 'utf8').split(ALLOWED).join('');
			const lines = text.split('\n');
			lines.forEach((line, index) => {
				if (/NASty/.test(line)) {
					offenders.push(`${file.split(/[\\/]/).pop()}:${index + 1}: ${line.trim().slice(0, 120)}`);
				}
			});
		}
		expect(offenders, `leftover pre-rebrand brand in copy:\n${offenders.join('\n')}`).toEqual([]);
	});

	it('the webhook header keeps its pre-rebrand name on purpose', () => {
		const text = files()
			.map((file) => readFileSync(file, 'utf8'))
			.join('\n');
		// If this ever disappears, the rename of the header happened without an
		// explicit decision — receivers would silently stop verifying.
		expect(text.includes(ALLOWED)).toBe(true);
	});
});
