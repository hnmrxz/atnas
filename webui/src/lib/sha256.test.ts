import { describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { HASH_SLICE_BYTES, Sha256, hashFile, sha256Hex } from './sha256';

/**
 * The algorithm is pinned against `node:crypto`, not against itself.
 *
 * A hash implemented in the browser cannot be checked by the browser, so this
 * file takes the one authoritative implementation the test runner already has
 * and compares: NIST's published vectors first (so a systematic off-by-one in
 * both implementations would still be caught), then a deterministic corpus of
 * lengths around every block boundary, then a streaming-vs-one-shot equality
 * proof for the incremental path the uploader actually uses.
 */

function nodeSha256(data: Uint8Array): string {
	return createHash('sha256').update(data).digest('hex');
}

/** Deterministic pseudo-random bytes: the same corpus on every run and machine. */
function corpus(length: number): Uint8Array {
	const out = new Uint8Array(length);
	let seed = 0x9e3779b9 ^ length;
	for (let index = 0; index < length; index++) {
		seed = (seed * 1664525 + 1013904223) >>> 0;
		out[index] = (seed >>> 16) & 0xff;
	}
	return out;
}

describe('SHA-256 — published vectors', () => {
	it('hashes the empty input', () => {
		expect(sha256Hex(new Uint8Array(0))).toBe(
			'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
		);
	});

	it('hashes "abc"', () => {
		expect(sha256Hex(new TextEncoder().encode('abc'))).toBe(
			'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
		);
	});

	it('hashes the two-block NIST message', () => {
		const message = new TextEncoder().encode(
			'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu'
		);
		expect(sha256Hex(message)).toBe(
			'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1'
		);
	});

	it('hashes one million "a"s (the long-message vector)', () => {
		const million = new Uint8Array(1_000_000).fill(0x61);
		expect(sha256Hex(million)).toBe(
			'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'
		);
	});
});

describe('SHA-256 — the padding boundary', () => {
	// 55/56/57 and 63/64/65 are where the length field starts a second block.
	it.each([0, 1, 55, 56, 57, 63, 64, 65, 127, 128, 129, 1000, 4097])(
		'matches node:crypto for %i bytes',
		(length) => {
			const data = corpus(length);
			expect(sha256Hex(data)).toBe(nodeSha256(data));
		}
	);

	it('matches node:crypto on real random bytes', () => {
		for (const length of [7, 64, 65, 1024, 65_537]) {
			const data = new Uint8Array(randomBytes(length));
			expect(sha256Hex(data)).toBe(nodeSha256(data));
		}
	});
});

describe('SHA-256 — incremental path', () => {
	it('streams in many small updates to the same digest as one update', () => {
		const data = corpus(5000);
		const oneShot = sha256Hex(data);
		const streamed = new Sha256();
		// Deliberately misaligned, cumulative splits: 1, 63, 64, 65 and a large
		// tail, each one offset from where the previous ended.
		let offset = 0;
		for (const size of [1, 63, 64, 65, 1024, 3783]) {
			streamed.update(data.subarray(offset, offset + size));
			offset += size;
		}
		expect(offset).toBe(data.length);
		expect(streamed.digest()).toBe(oneShot);
	});

	it('tolerates an empty update', () => {
		const data = corpus(10);
		const hasher = new Sha256();
		hasher.update(new Uint8Array(0));
		hasher.update(data);
		hasher.update(new Uint8Array(0));
		expect(hasher.digest()).toBe(nodeSha256(data));
	});

	it('returns the same digest twice (a UI may read it more than once)', () => {
		const hasher = new Sha256().update(new TextEncoder().encode('abc'));
		expect(hasher.digest()).toBe(hasher.digest());
	});

	it('ignores updates after digest instead of corrupting the finished value', () => {
		const hasher = new Sha256().update(new TextEncoder().encode('abc'));
		const finished = hasher.digest();
		hasher.update(new TextEncoder().encode('more'));
		expect(hasher.digest()).toBe(finished);
	});
});

describe('SHA-256 — hashing a Blob the way the uploader does', () => {
	it('hashes a blob through many slices and reports progress to 1', async () => {
		const bytes = corpus(10_000);
		const blob = new Blob([bytes as unknown as BlobPart]);
		const fractions: number[] = [];
		// 700 bytes per slice: 15 slices, so the buffered tail is exercised.
		const hex = await hashFile(blob, (fraction) => fractions.push(fraction), 700);
		expect(hex).toBe(nodeSha256(bytes));
		expect(fractions.length).toBeGreaterThan(1);
		expect(fractions.at(-1)).toBe(1);
		// Monotonic: a progress bar must never jump backwards.
		expect([...fractions].sort((a, b) => a - b)).toEqual(fractions);
	});

	it('hashes an empty file without dividing by zero', async () => {
		const fractions: number[] = [];
		const hex = await hashFile(new Blob([]), (fraction) => fractions.push(fraction));
		expect(hex).toBe(
			'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
		);
		expect(fractions).toEqual([1]);
	});

	it('uses a 4 MiB default slice, which is one upload chunk', () => {
		expect(HASH_SLICE_BYTES).toBe(4 * 1024 * 1024);
	});

	it('hashes a blob larger than one default slice', async () => {
		// 2 slices + 1 byte, with a small slice size so the test stays fast.
		const bytes = corpus(HASH_SLICE_BYTES * 2 + 1);
		const hex = await hashFile(new Blob([bytes as unknown as BlobPart]), undefined, 3_000_000);
		expect(hex).toBe(nodeSha256(bytes));
	});
});
