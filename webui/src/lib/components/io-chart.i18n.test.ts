/**
 * The chart's copy is only reachable through rendering: its `aria-label` is the
 * screen-reader summary of the series, and its empty state is a visible line.
 *
 * These assert the two languages the operator can pick (I18N.md §4.4: the
 * locale is a module-level singleton, so pin it per test) and that a caller's
 * own `ariaLabel`/`emptyMessage` still replaces the component's wording — the
 * three dashboard widgets pass localized labels of their own.
 *
 * The stamps are local-time on purpose: the chart shows samples in the
 * operator's zone (the old `toLocaleString()` did the same), so the expected
 * value is computed with the browser's own locale formatting instead of being
 * pinned to a zone that would make the test machine-dependent.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import IoChart from './io-chart.svelte';
import { i18n } from '$lib/i18n/i18n.svelte';

const FIRST = new Date('2026-12-10T18:00:00Z');
const LATEST = new Date('2026-12-10T18:30:00Z');
const SAMPLES = [
	{ time: FIRST, in: 4096, out: 8192 },
	{ time: LATEST, in: 1024, out: 2048 }
];

/** The stamp the old `toLocaleString()` produced for this instant and language. */
function stamp(date: Date, locale: 'en' | 'zh-CN'): string {
	return date.toLocaleString(locale);
}

/** Latin labels on purpose: the caller localizes those, not the component. */
function chart(props: Record<string, unknown> = {}): string {
	const { body } = render(IoChart, {
		props: { samples: SAMPLES, inLabel: 'CPU', outLabel: 'Memory', ...props }
	});
	return body;
}

beforeEach(() => {
	i18n.set('en');
});

describe('io-chart summary', () => {
	it('assembles an English summary from the caller labels and formatted values', () => {
		const body = chart();
		expect(body).toContain('aria-label="CPU and Memory history.');
		expect(body).toContain(`2 samples from ${stamp(FIRST, 'en')} to ${stamp(LATEST, 'en')}`);
		expect(body).toContain('CPU latest 1.0 KiB/s, peak 4.0 KiB/s');
		expect(body).toContain('; Memory latest 2.0 KiB/s, peak 8.0 KiB/s');
	});

	it('assembles the same summary in Chinese', () => {
		i18n.set('zh-CN');
		const body = chart();
		expect(body).toContain('aria-label="CPU与Memory历史。');
		expect(body).toContain(
			`共 2 个采样，范围 ${stamp(FIRST, 'zh-CN')} 至 ${stamp(LATEST, 'zh-CN')}`
		);
		expect(body).toContain('CPU 最新 1.0 KiB/s，峰值 4.0 KiB/s');
		expect(body).toContain('；Memory 最新 2.0 KiB/s，峰值 8.0 KiB/s');
		expect(body).not.toContain('samples from');
	});

	it('localizes the empty state, which the network and disk widgets rely on', () => {
		expect(chart({ samples: [] })).toContain('Collecting data...');
		i18n.set('zh-CN');
		const empty = chart({ samples: [] });
		expect(empty).toContain('正在采集数据…');
		expect(empty).not.toContain('Collecting data...');
	});

	it('lets a caller replace the summary subject', () => {
		const body = chart({ ariaLabel: 'Rendered by the caller' });
		expect(body).toContain('aria-label="Rendered by the caller. 2 samples from');
		expect(body).not.toContain('CPU and Memory history');
	});

	it('lets a caller replace the empty message', () => {
		const body = chart({ samples: [], emptyMessage: 'waiting for samples' });
		expect(body).toContain('>waiting for samples</div>');
		expect(body).not.toContain('Collecting data...');
	});

	it('keeps the single-series subject when there is no out-label', () => {
		const body = chart({ outLabel: undefined });
		expect(body).toContain('aria-label="CPU history.');
		expect(body).not.toContain('Memory');
		i18n.set('zh-CN');
		expect(chart({ outLabel: undefined })).toContain('aria-label="CPU历史。');
	});
});
