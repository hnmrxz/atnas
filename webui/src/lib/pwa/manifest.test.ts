/**
 * The web-app manifest is what makes the WebUI installable, and every icon it
 * points at has to exist with the dimensions it claims — a manifest that lies
 * about its icons is silently not installable. This test reads the manifest off
 * disk, resolves every icon, decodes each PNG, and ties the theme colours back
 * to the design tokens in `src/app.css` so they cannot drift apart.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const STATIC = join(ROOT, 'static');
const MANIFEST_PATH = join(STATIC, 'manifest.webmanifest');

interface ManifestIcon {
	src: string;
	sizes: string;
	type: string;
	purpose?: string;
}

interface Manifest {
	name: string;
	short_name: string;
	description: string;
	start_url: string;
	scope: string;
	display: string;
	background_color: string;
	theme_color: string;
	lang?: string;
	icons: ManifestIcon[];
	id?: string;
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Manifest;
const appHtml = readFileSync(join(ROOT, 'src', 'app.html'), 'utf8');

/** Resolve a manifest `src` (a public URL) to the file that serves it. */
function iconFile(src: string): string {
	expect(src.startsWith('/')).toBe(true);
	return join(STATIC, src.slice(1));
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Minimal PNG reader: only what these icons are (8-bit RGBA, non-interlaced).
 * Node's zlib does the inflate; the unfilter loop below is the IDAT part of the
 * spec (all five filter types, so a regenerated icon with a different encoder
 * still decodes).
 */
function decodePng(file: string): { width: number; height: number; rgba: Buffer } {
	const buf = readFileSync(file);
	expect(buf.subarray(0, 8).equals(PNG_SIGNATURE), `${file} is not a PNG`).toBe(true);

	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	const idat: Buffer[] = [];

	while (offset < buf.length) {
		const length = buf.readUInt32BE(offset);
		const type = buf.toString('ascii', offset + 4, offset + 8);
		const data = buf.subarray(offset + 8, offset + 8 + length);
		offset += length + 12;
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			bitDepth = data[8];
			colorType = data[9];
		} else if (type === 'IDAT') {
			idat.push(Buffer.from(data));
		} else if (type === 'IEND') {
			break;
		}
	}

	expect(bitDepth, `${file} bit depth`).toBe(8);
	expect(colorType, `${file} not RGBA`).toBe(6);

	const raw = inflateSync(Buffer.concat(idat));
	const stride = width * 4;
	const out = Buffer.alloc(stride * height);
	let pos = 0;
	for (let y = 0; y < height; y++) {
		const filter = raw[pos++];
		const row = y * stride;
		for (let x = 0; x < stride; x++) {
			const byte = raw[pos + x];
			const a = x >= 4 ? out[row + x - 4] : 0;
			const b = y > 0 ? out[row - stride + x] : 0;
			const c = x >= 4 && y > 0 ? out[row - stride + x - 4] : 0;
			let value: number;
			switch (filter) {
				case 0:
					value = byte;
					break;
				case 1:
					value = byte + a;
					break;
				case 2:
					value = byte + b;
					break;
				case 3:
					value = byte + ((a + b) >> 1);
					break;
				case 4: {
					const p = a + b - c;
					const pa = Math.abs(p - a);
					const pb = Math.abs(p - b);
					const pc = Math.abs(p - c);
					value = byte + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
					break;
				}
				default:
					throw new Error(`${file}: unsupported PNG filter ${filter}`);
			}
			out[row + x] = value & 0xff;
		}
		pos += stride;
	}
	return { width, height, rgba: out };
}

function alphaAt(png: { width: number; rgba: Buffer }, x: number, y: number): number {
	return png.rgba[(y * png.width + x) * 4 + 3];
}

/** `--background`, `--card`, … of one block in app.css, converted to hex. */
function tokenHex(block: string, name: string): string {
	const match = new RegExp(`--${name}:\\s*oklch\\(([^)]+)\\)`).exec(block);
	expect(match, `--${name} is not an oklch() token`).not.toBeNull();
	const [l, c, h] = (match as RegExpExecArray)[1].trim().split(/\s+/).map(Number);
	return oklchToHex(l, c, h);
}

/** oklch → sRGB hex, the same conversion the browser performs. */
function oklchToHex(lightness: number, chroma: number, hueDeg: number): string {
	const h = (hueDeg * Math.PI) / 180;
	const a = chroma * Math.cos(h);
	const b = chroma * Math.sin(h);
	const L = Math.pow(lightness + 0.3963377774 * a + 0.2158037573 * b, 3);
	const M = Math.pow(lightness - 0.1055613458 * a - 0.0638541728 * b, 3);
	const S = Math.pow(lightness - 0.0894841775 * a - 1.291485548 * b, 3);
	const linear = [
		4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
		-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
		-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S
	];
	const encode = (v: number) => {
		const clamped = Math.min(1, Math.max(0, v));
		return clamped <= 0.0031308
			? Math.round(clamped * 12.92 * 255)
			: Math.round((1.055 * Math.pow(clamped, 1 / 2.4) - 0.055) * 255);
	};
	return `#${linear
		.map(encode)
		.map((v) => v.toString(16).padStart(2, '0'))
		.join('')}`;
}

const css = readFileSync(join(ROOT, 'src', 'app.css'), 'utf8');
const darkBlock = css.slice(css.indexOf('.dark {'), css.indexOf('\n}', css.indexOf('.dark {')));

describe('manifest.webmanifest', () => {
	it('is valid JSON with the fields an installable app requires', () => {
		expect(manifest.name).toBe('ATNAS');
		expect(manifest.short_name.length).toBeGreaterThan(0);
		expect(manifest.short_name.length).toBeLessThanOrEqual(12);
		expect(manifest.description.length).toBeGreaterThan(20);
		expect(manifest.start_url).toBe('/');
		expect(manifest.scope).toBe('/');
		expect(manifest.display).toBe('standalone');
		expect(manifest.lang).toBe('en');
	});

	it('uses the design tokens for theme and splash colours', () => {
		// The installed window chrome and the splash screen must match the shell,
		// not a hand-picked colour: --card is the top bar/sidebar surface and
		// --background is the page. Compare against the dark block because the
		// shell boots dark unless the OS asks for light.
		expect(manifest.theme_color).toBe(tokenHex(darkBlock, 'card'));
		expect(manifest.background_color).toBe(tokenHex(darkBlock, 'background'));
		// v2 «档案台» graphite: --card / --background in the dark block above.
		// Pinned as literals on purpose — a token drift that does not reach the
		// manifest is what this pair catches.
		expect(manifest.theme_color).toBe('#212224');
		expect(manifest.background_color).toBe('#191a1c');
	});

	it('is linked from the shell template, together with the theme colour', () => {
		expect(appHtml).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
		const meta = /<meta name="theme-color" content="(#[0-9a-f]{6})" \/>/.exec(appHtml);
		expect(meta, 'app.html has no theme-color meta').not.toBeNull();
		expect((meta as RegExpExecArray)[1]).toBe(manifest.theme_color);
	});

	it('references an apple-touch-icon that exists (iOS ignores manifest icons)', () => {
		const link = /<link rel="apple-touch-icon" href="([^"]+)" \/>/.exec(appHtml);
		expect(link, 'app.html has no apple-touch-icon').not.toBeNull();
		expect(existsSync(iconFile((link as RegExpExecArray)[1]))).toBe(true);
	});
});

describe('manifest icons', () => {
	it('offers the sizes Chrome requires before it will install', () => {
		const sizes = manifest.icons.map((icon) => icon.sizes);
		expect(sizes).toContain('192x192');
		expect(sizes).toContain('512x512');
	});

	it('has one maskable variant and no duplicate sources', () => {
		const maskable = manifest.icons.filter((icon) => icon.purpose === 'maskable');
		expect(maskable).toHaveLength(1);
		expect(new Set(manifest.icons.map((icon) => icon.src)).size).toBe(manifest.icons.length);
	});

	it('every entry resolves to a PNG whose real size matches its claim', () => {
		for (const icon of manifest.icons) {
			const file = iconFile(icon.src);
			expect(existsSync(file), `${icon.src} is missing from static/`).toBe(true);
			expect(icon.type).toBe('image/png');
			const png = decodePng(file);
			const [w, h] = icon.sizes.split('x').map(Number);
			expect([png.width, png.height], `${icon.src} dimensions`).toEqual([w, h]);
		}
	});

	it('the "any" icons keep transparent rounded corners', () => {
		for (const icon of manifest.icons.filter((entry) => entry.purpose === 'any')) {
			const png = decodePng(iconFile(icon.src));
			expect(alphaAt(png, 0, 0), `${icon.src} top-left`).toBe(0);
			expect(alphaAt(png, png.width - 1, png.height - 1), `${icon.src} bottom-right`).toBe(0);
			// …but the middle of the plate is opaque, or the icon is empty.
			expect(alphaAt(png, png.width >> 1, png.height >> 1)).toBe(255);
		}
	});

	it('the maskable icon is opaque and keeps its art inside the safe zone', () => {
		const maskable = manifest.icons.find((icon) => icon.purpose === 'maskable');
		expect(maskable).toBeDefined();
		const png = decodePng(iconFile((maskable as ManifestIcon).src));

		// A maskable icon must fill its square: any transparency shows up as a
		// cropped shape once the platform applies its mask.
		let transparent = 0;
		for (let i = 3; i < png.rgba.length; i += 4) if (png.rgba[i] !== 255) transparent++;
		expect(transparent, `${transparent} non-opaque pixels in a maskable icon`).toBe(0);

		// Maskable art must live in the central 80% (the safe zone); the outer
		// 10% band on every side may only be background. This is what stops a
		// cropped logo from being shipped as "maskable".
		// v3 (R84): the maskable plate is the dark --background token #191a1c; the
		// icons were re-rendered from the v3 tile, so the pinned plate colour moves with it.
		const bg = [25, 26, 28]; // #191a1c, the v3 dark --background token = the maskable plate
		const bandX = Math.floor(png.width * 0.1);
		const bandY = Math.floor(png.height * 0.1);
		const violations: string[] = [];
		for (let y = 0; y < png.height; y++) {
			for (let x = 0; x < png.width; x++) {
				const outside =
					x < bandX || x >= png.width - bandX || y < bandY || y >= png.height - bandY;
				if (!outside) continue;
				const i = (y * png.width + x) * 4;
				if (png.rgba[i] !== bg[0] || png.rgba[i + 1] !== bg[1] || png.rgba[i + 2] !== bg[2]) {
					violations.push(`${x},${y}`);
					if (violations.length > 5) break;
				}
			}
			if (violations.length > 5) break;
		}
		expect(violations, 'maskable art reaches the safe-zone margin').toEqual([]);
	});
});

describe('offline page', () => {
	const offline = readFileSync(join(STATIC, 'offline.html'), 'utf8');

	it('is bilingual and self-contained', () => {
		expect(offline).toContain('data-locale="en"');
		expect(offline).toContain('data-locale="zh-CN"');
		expect(offline).toContain('无法连接到 ATNAS');
		expect(offline).toContain('ATNAS is unreachable');
		// No engine, no data, no requests: it has to render offline.
		expect(offline).not.toContain('/api');
		expect(offline).not.toContain('fetch(');
		expect(offline).not.toContain('src="/_app');
	});

	it('lives in static/, so Kit lists it in the precache manifest', () => {
		// $app/manifest's `assets` is exactly the contents of static/, which is
		// what the worker precaches at install (src/service-worker.ts).
		expect(existsSync(join(STATIC, 'offline.html'))).toBe(true);
		expect(existsSync(join(STATIC, 'manifest.webmanifest'))).toBe(true);
	});
});
