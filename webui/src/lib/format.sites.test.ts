/**
 * STRUCTURAL guard for the two clocks and the seven route files that show
 * dates (I18N.md §3 item 5).
 *
 * Like `restSites.test.ts`, this reads sources rather than rendering pages: it
 * proves the locale-aware helpers replaced `Intl.DateTimeFormat(undefined, …)`
 * and the bare `toLocale*()` calls, not how a given timestamp looks. The
 * formatting behaviour itself is the matrix in `format.i18n.test.ts`.
 *
 * A green tick here means "nobody reintroduced a browser-locale date in these
 * files"; it is deliberately narrow to the files this change owns.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(process.cwd(), 'src');

function source(relative: string): string {
	return readFileSync(join(SRC, ...relative.split('/')), 'utf8');
}

/**
 * Source with comments blanked. A guard must not trip on its own prose: the
 * comments in these files explain the old `Intl.DateTimeFormat(undefined, …)`
 * call, and matching that text would fail the very fix it documents.
 */
function code(relative: string): string {
	return source(relative)
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/(^|\s)\/\/.*$/gm, '$1');
}

/** Files in this change's scope that render a date or a clock. */
const DATE_FILES = [
	'routes/files/+page.svelte',
	'routes/users/+page.svelte',
	'routes/portal/+page.svelte',
	'routes/operations/+page.svelte',
	'routes/share/[token]/+page.svelte',
	'routes/sharing/GuestSharesPanel.svelte',
	'routes/backups/+page.svelte'
];

describe('no route in scope formats a date with the browser locale', () => {
	for (const file of DATE_FILES) {
		it(file, () => {
			const src = code(file);
			// A locale-less `toLocale*()` follows the browser language, which is
			// exactly what left a Chinese UI printing English month names.
			expect(src).not.toMatch(/\.toLocale(?:String|DateString|TimeString)\(/);
			expect(src).not.toContain('Intl.DateTimeFormat(undefined');
			// The replacement must actually be imported, not just named in a comment.
			expect(src).toMatch(/import \{[^}]*\} from '\$lib\/format';/);
			expect(src).toMatch(/\bformat(?:Date|DateTime)\(/);
		});
	}
});

describe('the backup rows keep their UTC marker', () => {
	it('labels both stamps with the engine record zone', () => {
		const src = code('routes/backups/+page.svelte');
		// Scheduled runs are recorded in UTC; dropping the marker would change
		// what the row says, not just how it is spelled.
		expect(src).toContain("timeZone: 'UTC'");
		expect(src.match(/timeZoneName: 'short'/g) ?? []).toHaveLength(2);
	});

	it('keeps the raw engine string when the timestamp is unparseable', () => {
		const src = code('routes/backups/+page.svelte');
		expect(src.match(/if \(Number\.isNaN\(date\.getTime\(\)\)\) return timestamp;/g) ?? []).toHaveLength(2);
	});
});

describe('the shell clock follows the selected language', () => {
	it('layout renders through formatTime instead of a frozen formatter', () => {
		const src = code('routes/+layout.svelte');
		expect(src).toContain("import { formatTime } from '$lib/format';");
		expect(src).toMatch(/formatTime\(now, \{ timeStyle: 'medium', hour12: !clock24h \}\)/);
		// A pre-built formatter would freeze the locale at construction time.
		expect(src).not.toContain('clockFmt');
		expect(src).not.toContain('Intl.DateTimeFormat(undefined');
	});

	it('the dashboard clock uses both date helpers and the clock_24h setting', () => {
		const src = code('lib/components/dashboard/clock-widget.svelte');
		expect(src).toContain("import { formatDate, formatTime } from '$lib/format';");
		expect(src).toMatch(/formatTime\(hostNow, \{[^}]*hour12: !\(settings\?\.clock_24h \?\? true\)/s);
		expect(src).toMatch(/formatDate\(hostNow, \{[^}]*dateStyle: 'full'/s);
		expect(src).not.toContain('Intl.DateTimeFormat(undefined');
		// The analog hands still need numeric 24-hour parts; that formatter is
		// pinned to 'en-US' on purpose and is not a display string.
		expect(src).toContain("new Intl.DateTimeFormat('en-US'");
	});
});
