import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { qrMatrix, qrSvgPath } from './qr';

describe('dependency-free QR encoder', () => {
	it('matches a known-good version-3 matrix for a short guest-share URL', () => {
		const matrix = qrMatrix('http://192.168.1.10/share/abc123');
		expect(matrix).toHaveLength(29);
		const flat = matrix.map((row) => row.map((dark) => (dark ? '1' : '0')).join('')).join('');
		expect(createHash('sha256').update(flat).digest('hex')).toBe(
			'749458f29ca9c8716a6691938548a734687a6d55eae02f64ca72850460c9c781'
		);
		expect(qrSvgPath(matrix)).toContain('M4,4h1v1h-1z');
	});

	it('grows the symbol with the payload and stays deterministic', () => {
		const short = qrMatrix('http://192.168.1.10/share/abc123');
		const longer = qrMatrix('https://atnas.example.com/share/8f3c2d1e4b5a69788796a5b4c3d2e1f0');
		expect(longer.length).toBeGreaterThan(short.length);
		expect(qrMatrix('https://atnas.example.com/share/8f3c2d1e4b5a69788796a5b4c3d2e1f0')).toEqual(longer);
		// Always-dark module from the format information.
		expect(longer[longer.length - 8][8]).toBe(true);
	});

	it('refuses unsupported input instead of returning a partial symbol', () => {
		expect(() => qrMatrix('')).toThrow(/empty/);
		expect(() => qrMatrix('x'.repeat(500))).toThrow(/too long/);
	});
});
