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
	// The files surface moved into a view component so a desktop window can host
	// it too (DESKTOP.md R2); the dates it renders moved with it, and the route
	// adapter is a pass-through with no formatting of its own.
	'lib/components/files/FilesView.svelte',
	'routes/users/+page.svelte',
	'routes/portal/+page.svelte',
	'routes/operations/+page.svelte',
	'routes/share/[token]/+page.svelte',
	'routes/sharing/GuestSharesPanel.svelte',
	// The backup centre moved into a view so a desktop window can host it too
	// (DESKTOP.md R2); the dates moved with it and the route adapter is a
	// pass-through with no formatting of its own.
	'lib/components/backups/BackupsView.svelte',
	// The tail of I18N.md §3 item 5: the sites that were still on the browser
	// locale after the first pass, plus the two components that render a clock
	// or a calendar chip of their own.
	'routes/+page.svelte',
	'routes/services/+page.svelte',
	'lib/components/dashboard/schedule-widget.svelte',
	'lib/components/io-chart.svelte',
	'lib/components/SecureBootEnrollmentWizard.svelte'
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
			// `formatComponents` is the component-level fallback for shapes
			// `dateStyle`/`timeStyle` cannot express (a month-only chip, a
			// two-digit-hour axis tick, the numeric range stamp).
			expect(src).toMatch(/\bformat(?:Date|DateTime|Time|Components)\(/);
		});
	}
});

describe('explicit date components stay explicit', () => {
	it('the schedule chip keeps its UTC zone and deliberate 24-hour label', () => {
		const src = code('lib/components/dashboard/schedule-widget.svelte');
		// next_run_at is recorded in UTC; a local zone would change the day the
		// chip shows. The h23 label is a design choice, not the clock setting.
		expect(src.match(/timeZone: 'UTC'/g) ?? []).toHaveLength(3);
		expect(src).toContain("hourCycle: 'h23'");
		expect(src).not.toContain('clock_24h');
	});

	it('the dashboard range stamp keeps the numeric date shape', () => {
		const src = code('routes/+page.svelte');
		// `dateStyle: 'short'` drops the century (`12/10/26`); the stamp is
		// numeric year/month/day, exactly what toLocaleString() produced.
		expect(src).toMatch(/year: 'numeric',\n\s*month: 'numeric',\n\s*day: 'numeric',/);
		expect(src).toContain('formatComponents(rangeStart, RANGE_STAMP)');
	});
});

describe('event rows are re-rendered, not snapshotted', () => {
	// Both panels used to store an already-rendered sentence in their state, so
	// entries created before a language switch stayed in the old language until
	// they aged out. They now store keys/instants and compose the copy while
	// rendering (I18N.md §4.2).
	it('the services activity feed stores the verb and the outcome, not the sentence', () => {
		const src = code('routes/services/+page.svelte');
		expect(src).not.toMatch(/action: enabling \? i18n\.t\(/);
		expect(src).toContain("action: enabling ? 'enable' : 'disable'");
		// The instant, not a browser-formatted clock string.
		expect(src).toMatch(/time: new Date\(\)/);
		expect(src).not.toMatch(/toLocaleTimeString/);
		expect(src).toContain("formatTime(entry.time, { timeStyle: 'medium' })");
		// The copy is composed while rendering, from the stored keys, by a module
		// that reads i18n.t() at call time.
		expect(src).toContain(
			"import { activityAction, activityDetail, type ServiceActivity } from '$lib/service-activity';"
		);
		expect(src).toContain('{activityAction(entry)} {entry.service}');
		expect(src).toContain('{activityDetail(entry)}');

		const composition = code('lib/service-activity.ts');
		expect(composition).toMatch(/i18n\.t\(entry\.action === 'enable' \? 'services\.enabling'/);
		expect(composition).toContain("i18n.t(entry.pendingKey ?? 'services.waitingForManager')");
		// No module-level constant: the sentence must be built per call.
		expect(composition).not.toMatch(/^(?:export )?const \w+ = i18n\.t\(/m);
	});

	it('the logs pane derives its error lead-in instead of baking it in', () => {
		const src = code('routes/logs/+page.svelte');
		expect(src).not.toMatch(/content = i18n\.t\(/);
		expect(src).toContain("if (loadError) return i18n.t('logs.errorPrefix', { error: loadError });");
		expect(src).toContain("loadError = String(e)");
	});
});

describe('the backup rows keep their UTC marker', () => {
	it('labels both stamps with the engine record zone', () => {
		const src = code('lib/components/backups/BackupsView.svelte');
		// Scheduled runs are recorded in UTC; dropping the marker would change
		// what the row says, not just how it is spelled.
		expect(src).toContain("timeZone: 'UTC'");
		expect(src.match(/timeZoneName: 'short'/g) ?? []).toHaveLength(2);
	});

	it('keeps the raw engine string when the timestamp is unparseable', () => {
		const src = code('lib/components/backups/BackupsView.svelte');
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
