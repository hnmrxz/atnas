/**
 * Incremental SHA-256, in plain TypeScript.
 *
 * Why not `crypto.subtle.digest`? It takes an `ArrayBuffer` — the WHOLE file in
 * memory. A phone asked to hash a 1.5 GB video that way either crashes the tab
 * or forces the OS to swap; and `subtle.digest` cannot be fed incrementally, so
 * there is no streaming variant to switch to. This project already ships a
 * browser-only build with no bundler-level node polyfills, so a dependency that
 * wraps the same algorithm is not free either. ~150 lines of the published
 * FIPS 180-4 algorithm, with the NIST vectors pinned in `sha256.test.ts`, is the
 * smaller and more honest trade.
 *
 * What it is used for: the dedupe key of a phone photo. It is computed once per
 * file, streamed in 4 MiB slices (`hashFile`), so peak memory is one slice plus
 * a 64-byte block buffer.
 *
 * It is **not** used for anything security-critical: it decides "have I already
 * uploaded this exact file", and the engine records the digest as a claim
 * (`atnas/PHOTO-BACKUP.md` §7). Nothing authenticates with it.
 */

/** Round constants: the first 32 bits of the fractional parts of the cube roots
 *  of the first 64 primes (FIPS 180-4 §4.2.2). */
const K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const BLOCK_BYTES = 64;

function rotr(value: number, shift: number): number {
	return (value >>> shift) | (value << (32 - shift));
}

/** One 64-byte block through the compression function, in place on `state`. */
function compress(state: Uint32Array, block: Uint8Array, offset: number, w: Uint32Array): void {
	for (let i = 0; i < 16; i++) {
		const at = offset + i * 4;
		w[i] = ((block[at] << 24) | (block[at + 1] << 16) | (block[at + 2] << 8) | block[at + 3]) >>> 0;
	}
	for (let i = 16; i < 64; i++) {
		const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
		const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
		w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
	}

	let a = state[0];
	let b = state[1];
	let c = state[2];
	let d = state[3];
	let e = state[4];
	let f = state[5];
	let g = state[6];
	let h = state[7];

	for (let i = 0; i < 64; i++) {
		const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
		const ch = (e & f) ^ (~e & g);
		const temp1 = (h + s1 + ch + K[i] + w[i]) >>> 0;
		const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
		const maj = (a & b) ^ (a & c) ^ (b & c);
		const temp2 = (s0 + maj) >>> 0;

		h = g;
		g = f;
		f = e;
		e = (d + temp1) >>> 0;
		d = c;
		c = b;
		b = a;
		a = (temp1 + temp2) >>> 0;
	}

	state[0] = (state[0] + a) >>> 0;
	state[1] = (state[1] + b) >>> 0;
	state[2] = (state[2] + c) >>> 0;
	state[3] = (state[3] + d) >>> 0;
	state[4] = (state[4] + e) >>> 0;
	state[5] = (state[5] + f) >>> 0;
	state[6] = (state[6] + g) >>> 0;
	state[7] = (state[7] + h) >>> 0;
}

/**
 * A streaming SHA-256.
 *
 * `update` may be called any number of times with any byte counts; `digest`
 * finalises. A hasher is single-use: after `digest()` the state is padding-
 * extended and further `update` calls are ignored.
 */
export class Sha256 {
	private state = new Uint32Array([
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
	]);
	private buffer = new Uint8Array(BLOCK_BYTES);
	private buffered = 0;
	/** Total bytes fed in. A Number is exact to 2^53 bytes (9 PB). */
	private totalBytes = 0;
	private schedule = new Uint32Array(64);
	private finished = false;

	update(data: Uint8Array): this {
		if (this.finished) return this;
		this.totalBytes += data.length;
		let offset = 0;

		// Top up a partially filled block first.
		if (this.buffered > 0) {
			const take = Math.min(BLOCK_BYTES - this.buffered, data.length);
			this.buffer.set(data.subarray(0, take), this.buffered);
			this.buffered += take;
			offset += take;
			if (this.buffered === BLOCK_BYTES) {
				compress(this.state, this.buffer, 0, this.schedule);
				this.buffered = 0;
			}
		}

		// Whole blocks straight out of the caller's buffer: no copy.
		while (offset + BLOCK_BYTES <= data.length) {
			compress(this.state, data, offset, this.schedule);
			offset += BLOCK_BYTES;
		}

		// Keep the tail for the next call / the final padding.
		if (offset < data.length) {
			this.buffer.set(data.subarray(offset), 0);
			this.buffered = data.length - offset;
		}
		return this;
	}

	/** Lowercase hex digest. Idempotent: the second call returns the same hex. */
	digest(): string {
		if (!this.finished) {
			this.finish();
		}
		return [...this.state].map((word) => word.toString(16).padStart(8, '0')).join('');
	}

	private finish(): void {
		this.finished = true;
		// Pad: 0x80, zeros, then the message length in BITS as a 64-bit big-endian
		// integer. Bit length = bytes * 8; both halves are exact for any byte
		// count below 2^53.
		const bitsHigh = Math.floor(this.totalBytes / 0x20000000) >>> 0;
		const bitsLow = ((this.totalBytes % 0x20000000) * 8) >>> 0;

		const padding = new Uint8Array(this.buffered < 56 ? BLOCK_BYTES : BLOCK_BYTES * 2);
		padding.set(this.buffer.subarray(0, this.buffered), 0);
		padding[this.buffered] = 0x80;

		const tail = padding.length;
		padding[tail - 8] = (bitsHigh >>> 24) & 0xff;
		padding[tail - 7] = (bitsHigh >>> 16) & 0xff;
		padding[tail - 6] = (bitsHigh >>> 8) & 0xff;
		padding[tail - 5] = bitsHigh & 0xff;
		padding[tail - 4] = (bitsLow >>> 24) & 0xff;
		padding[tail - 3] = (bitsLow >>> 16) & 0xff;
		padding[tail - 2] = (bitsLow >>> 8) & 0xff;
		padding[tail - 1] = bitsLow & 0xff;

		for (let offset = 0; offset < padding.length; offset += BLOCK_BYTES) {
			compress(this.state, padding, offset, this.schedule);
		}
		this.buffered = 0;
	}
}

/** SHA-256 of one buffer, as lowercase hex. */
export function sha256Hex(data: Uint8Array): string {
	return new Sha256().update(data).digest();
}

/** Default read size for [`hashFile`]: one upload chunk, so the two passes over
 *  a file page through it the same way. */
export const HASH_SLICE_BYTES = 4 * 1024 * 1024;

/**
 * SHA-256 of a `Blob`/`File`, streamed in `sliceBytes` pieces.
 *
 * `onProgress` receives whole-file progress 0..1. A zero-length blob hashes to
 * the empty-string digest, which is what FIPS 180-4 says and what the dedupe
 * index never sees (the engine rejects size 0).
 */
export async function hashFile(
	file: Blob,
	onProgress?: (fraction: number) => void,
	sliceBytes: number = HASH_SLICE_BYTES
): Promise<string> {
	const hasher = new Sha256();
	const total = file.size;
	if (total === 0) {
		onProgress?.(1);
		return hasher.digest();
	}
	const step = Math.max(1, Math.floor(sliceBytes));
	for (let offset = 0; offset < total; offset += step) {
		const slice = file.slice(offset, Math.min(offset + step, total));
		const buffer = await slice.arrayBuffer();
		hasher.update(new Uint8Array(buffer));
		onProgress?.(Math.min(1, (offset + step) / total));
	}
	return hasher.digest();
}
