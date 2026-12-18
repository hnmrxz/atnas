import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import DiskDrawer from './DiskDrawer.svelte';
import { catalogs } from '$lib/i18n/catalogs';
import { i18n } from '$lib/i18n/i18n.svelte';
import type { DiskHealth } from '$lib/types';
import type { TopologyRow } from '$lib/storage-view-state';

const ROW: TopologyRow = {
	path: '/dev/sdb',
	pool: 'tank',
	memberIndex: 0,
	state: 'rw',
	role: 'member',
	sizeBytes: 4_000_000_000_000,
	model: 'WD40',
	serial: 'SN1',
	deviceClass: 'hdd',
	health: 'passed',
	temperatureC: 41
};

function health(overrides: Partial<DiskHealth> = {}): DiskHealth {
	return {
		device: '/dev/sdb',
		model: 'WD40',
		serial: 'SN1',
		firmware: 'FW1',
		capacity_bytes: 4_000_000_000_000,
		temperature_c: 41,
		power_on_hours: 1234,
		health_passed: true,
		smart_status: 'PASSED',
		attributes: [
			{ id: 194, name: 'Temperature', value: 59, worst: 42, threshold: 0, raw_value: 41, failing: false },
			{ id: 5, name: 'Reallocated Sectors', value: 100, worst: 100, threshold: 10, raw_value: 0, failing: false },
			{ id: 241, name: 'Total LBAs Written', value: 99, worst: 99, threshold: 0, raw_value: 123456, failing: false }
		],
		...overrides
	};
}

function drawer(healthValue: DiskHealth | null) {
	return render(DiskDrawer, {
		props: {
			open: true,
			row: ROW,
			poolName: 'tank',
			health: healthValue,
			risk: null,
			canMutate: false,
			onClose: () => {},
			onRemove: () => {},
			onEvacuate: () => {}
		}
	}).body;
}

afterEach(() => i18n.set('en'));

describe('DiskDrawer honesty for SMART and temperature', () => {
	it('shows unavailable instead of inventing values when SMART data was not returned', () => {
		const body = drawer(null);
		expect(body).toContain(catalogs.en['filesystems.smartUnavailable']);
		expect(body).toContain(catalogs.en['filesystems.temperatureUnavailable']);
		expect(body).toContain(catalogs.en['filesystems.smartAttributesUnavailable']);
		expect(body).toContain(catalogs.en['filesystems.notReported']);
		expect(body).not.toContain(catalogs.en['filesystems.healthPassed']);
	});

	it('shows a missing temperature as unavailable even when other SMART fields exist', () => {
		const body = drawer(health({ temperature_c: null }));
		expect(body).toContain(catalogs.en['filesystems.temperatureUnavailable']);
		expect(body).not.toContain('41°C');
		expect(body).toContain('PASSED');
	});

	it('renders the real key attributes first and offers the remaining returned attributes', () => {
		const body = drawer(health());
		expect(body).toContain('Temperature');
		expect(body).toContain('Reallocated Sectors');
		expect(body).toContain(catalogs.en['filesystems.showAllSmart'].replace('{count}', '3'));
		// The non-key attribute is real data but stays behind the local show-all toggle.
		expect(body).not.toContain('Total LBAs Written');
		expect(body).not.toContain(catalogs.en['filesystems.smartAttributesUnavailable']);
	});
});
