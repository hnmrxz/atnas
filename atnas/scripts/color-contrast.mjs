#!/usr/bin/env node
/**
 * Contrast audit for the design tokens in webui/src/app.css.
 *
 * axe reports 483 `color-contrast` nodes but not which token pair causes them.
 * This script converts the oklch tokens to sRGB and prints WCAG contrast for the
 * pairs the UI actually composes (text token on surface token, both themes), so a
 * token change can be chosen by arithmetic instead of by squinting at a page.
 *
 * oklch -> sRGB follows the CSS Color 4 conversion (OKLab -> linear sRGB matrix),
 * which is what Chromium implements for `oklch()`.
 */
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../webui/src/app.css', import.meta.url), 'utf8');

/** Parse `--name: oklch(L C H)` (alpha optional) for one block. */
function tokens(block) {
	const out = new Map();
	for (const m of block.matchAll(/--([a-z0-9-]+):\s*oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\)/g)) {
		out.set(m[1], { l: +m[2], c: +m[3], h: +m[4], a: m[5] ? (m[5].endsWith('%') ? parseFloat(m[5]) / 100 : +m[5]) : 1 });
	}
	return out;
}

const [lightCss, darkCss] = css.split(/\.dark\s*\{/);
const light = tokens(lightCss);
const dark = tokens(darkCss ?? '');

function oklchToSrgb({ l, c, h }) {
	const hr = (h * Math.PI) / 180;
	const a = c * Math.cos(hr);
	const b = c * Math.sin(hr);
	const L = l;
	const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
	const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
	const s_ = L - 0.0894841775 * a - 1.291485548 * b;
	const lc = l_ ** 3;
	const mc = m_ ** 3;
	const sc = s_ ** 3;
	const lin = [
		4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc,
		-1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc,
		-0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc
	];
	return lin.map((v) => Math.min(1, Math.max(0, v)));
}

function luminance(rgb) {
	// `rgb` is already linear-light.
	return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

/** Composite a translucent colour over an opaque one, in linear light. */
function over(fg, bg, alpha) {
	return fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));
}

function ratio(fg, bg, alpha = 1) {
	const f = alpha < 1 ? over(fg, bg, alpha) : fg;
	const a = luminance(f);
	const b = luminance(bg);
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const SURFACES = ['background', 'card', 'popover', 'muted', 'secondary', 'accent'];
const TEXT = ['foreground', 'muted-foreground', 'card-foreground', 'popover-foreground', 'secondary-foreground'];

function audit(theme, map) {
	const rows = [];
	for (const t of TEXT) {
		if (!map.has(t)) continue;
		const fg = oklchToSrgb(map.get(t));
		for (const s of SURFACES) {
			if (!map.has(s)) continue;
			const bg = oklchToSrgb(map.get(s));
			const r = ratio(fg, bg);
			if (r < 4.5) rows.push({ text: t, surface: s, ratio: r });
		}
	}
	// The most common composed class is text-muted-foreground/70 on a card.
	if (map.has('muted-foreground') && map.has('card')) {
		const fg = oklchToSrgb(map.get('muted-foreground'));
		for (const alpha of [0.9, 0.8, 0.7, 0.6, 0.5]) {
			const r = ratio(fg, oklchToSrgb(map.get('card')), alpha);
			if (r < 4.5) rows.push({ text: `muted-foreground/${Math.round(alpha * 100)}`, surface: 'card', ratio: r });
		}
	}
	return rows;
}

function report(name, map) {
	console.log(`\n== ${name}`);
	const rows = audit(name, map);
	if (rows.length === 0) console.log('  all text/surface pairs >= 4.5:1');
	for (const row of rows) console.log(`  ${row.text.padEnd(24)} on ${row.surface.padEnd(10)} ${row.ratio.toFixed(2)}:1`);
	const key = ['foreground', 'muted-foreground', 'background', 'card', 'muted'];
	for (const k of key) {
		const t = map.get(k);
		if (!t) continue;
		const srgb = oklchToSrgb(t).map((v) => {
			const s = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
			return Math.round(s * 255).toString(16).padStart(2, '0');
		});
		console.log(`  token --${k.padEnd(18)} oklch(${t.l} ${t.c} ${t.h})  #${srgb.join('')}`);
	}
}

report('light', light);
if (dark.size) report('dark', dark);
