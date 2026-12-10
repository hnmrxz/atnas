import { afterEach, describe, expect, test } from 'vitest';
import { render } from 'svelte/server';
import ProgressBar from './ProgressBar.svelte';
import LiveRegion from './LiveRegion.svelte';
import Toasts from './Toasts.svelte';
import { dismiss, getToasts, info } from '$lib/toast.svelte';

// These are SSR assertions over the rendered ARIA surface. They prove the
// markup emitted by the component carries the attributes; they cannot prove a
// screen reader announces it, which needs a browser + AT (see the report).
function bar(props: {
	value: number | null;
	label: string;
	valueText?: string;
}): string {
	return render(ProgressBar, { props }).body;
}

afterEach(() => {
	for (const toast of [...getToasts()]) dismiss(toast.id);
});

describe('ProgressBar ARIA', () => {
	test('a determinate bar exposes name, min, max, now and value text', () => {
		const body = bar({
			value: 42,
			label: 'Scrub progress on pool',
			valueText: '42% complete'
		});

		expect(body).toContain('role="progressbar"');
		expect(body).toContain('aria-label="Scrub progress on pool"');
		expect(body).toContain('aria-valuemin="0"');
		expect(body).toContain('aria-valuemax="100"');
		expect(body).toContain('aria-valuenow="42"');
		expect(body).toContain('aria-valuetext="42% complete"');
		expect(body).toContain('width: 42%');
	});

	test('clamps out-of-range progress instead of exposing a lie', () => {
		expect(bar({ value: -5, label: 'x' })).toContain('aria-valuenow="0"');
		expect(bar({ value: 250, label: 'x' })).toContain('aria-valuenow="100"');
	});

	test('an indeterminate bar has no aria-valuenow', () => {
		const body = bar({ value: null, label: 'Working…' });

		expect(body).toContain('role="progressbar"');
		expect(body).toContain('aria-label="Working…"');
		expect(body).not.toContain('aria-valuenow');
	});
});

describe('LiveRegion', () => {
	test('is always mounted so a text change is the announced event', () => {
		const empty = render(LiveRegion, { props: { message: '' } }).body;
		const filled = render(LiveRegion, { props: { message: 'Operation started: Scrub on pool' } }).body;

		expect(empty).toContain('role="status"');
		expect(empty).toContain('aria-live="polite"');
		expect(empty).toContain('aria-atomic="true"');
		expect(filled).toContain('Operation started: Scrub on pool');
	});
});

describe('toast navigation affordance', () => {
	test('renders an info toast link as a real anchor to the operations page', () => {
		info('Removing sda from "pool".', {
			href: '/operations',
			label: 'View on Operations'
		});

		const body = render(Toasts, { props: {} }).body;

		expect(body).toContain('Removing sda from "pool".');
		expect(body).toContain('<a');
		expect(body).toContain('href="/operations"');
		expect(body).toContain('View on Operations');
	});

	test('omits the anchor when a toast has no link', () => {
		info('plain message');

		const body = render(Toasts, { props: {} }).body;

		expect(body).toContain('plain message');
		expect(body).not.toContain('href="/operations"');
	});
});
