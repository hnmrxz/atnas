import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { resetDuplicateKeysReported, uniqueKeys } from '$lib/list-keys';

/**
 * Issue #50, finally pinned.
 *
 * The browser gate kept failing / , /hardware and /portal with
 * `each_key_duplicate` on a production build, intermittently, and only under
 * the hermetic stack. The minified stack pointed at one shared chunk; reading
 * that chunk identified it as this component: `chip/attribute` is not unique
 * when a hwmon tree reports two chips with the same name (two NVMe drives both
 * called "nvme", two ACPI zones). Svelte throws, SvelteKit paints its 500
 * boundary, and the route is gone.
 *
 * A source guard plus a behavioural test, because the failure was
 * data-dependent: no unit test can conjure the runner's hwmon tree, but it can
 * refuse the raw key that caused the throw.
 */

const SOURCE = readFileSync(new URL('./SensorsCard.svelte', import.meta.url), 'utf8');

beforeEach(() => {
	resetDuplicateKeysReported();
	vi.restoreAllMocks();
});

describe('SensorsCard keyed lists', () => {
	test.each([
		['report.temperatures', 'sensors.temperatures'],
		['report.fans', 'sensors.fans'],
		['report.voltages', 'sensors.voltages']
	])('%s goes through uniqueKeys with the label %s', (list, label) => {
		expect(SOURCE).toContain(`uniqueKeys(${list}`);
		expect(SOURCE).toContain(`'${label}'`);
	});

	test('no raw chip/attribute key survives anywhere in the component', () => {
		// The exact shape that threw: {#each ... as x (`${x.chip}/${x.attribute}`)}
		expect(SOURCE).not.toMatch(/\{#each\s+report\.\w+\s+as\s+\w+\s+\(`\$\{\w+\.chip\}\/\$\{\w+\.attribute\}`\)/);
	});
});

describe('duplicate sensors keep rendering', () => {
	test('two chips with the same name get distinct keys and one warning', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const sensors = [
			{ chip: 'nvme', attribute: 'temp1' },
			{ chip: 'nvme', attribute: 'temp1' },
			{ chip: 'nvme', attribute: 'temp2' }
		];
		const rows = uniqueKeys(sensors, (s) => `${s.chip}/${s.attribute}`, 'sensors.temperatures');
		expect(rows.map((row) => row.key)).toEqual(['nvme/temp1', 'nvme/temp1#1', 'nvme/temp2']);
		expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0][0])).toContain('sensors.temperatures');
	});
});
