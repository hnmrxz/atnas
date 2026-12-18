/**
 * Small dependency-free QR Code encoder (byte mode, error correction M,
 * versions 1–10, mask 0). Used to render one-time guest-share links offline;
 * it is not a general-purpose QR library. The implementation follows the
 * ISO/IEC 18004 bit layout and is verified against a real decoder in tests.
 */

const ECC_CODEWORDS_PER_BLOCK_M = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const NUM_BLOCKS_M = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const ALIGN_POSITIONS: number[][] = [
	[],
	[],
	[6, 18],
	[6, 22],
	[6, 26],
	[6, 30],
	[6, 34],
	[6, 22, 38],
	[6, 24, 42],
	[6, 26, 46],
	[6, 28, 50]
];

function gfMul(a: number, b: number): number {
	let result = 0;
	for (let i = 7; i >= 0; i--) {
		result = (result << 1) ^ ((result >>> 7) * 0x11d);
		result ^= ((b >>> i) & 1) * a;
	}
	return result & 0xff;
}

function rsDivisor(degree: number): Uint8Array {
	const result = new Uint8Array(degree);
	result[degree - 1] = 1;
	let root = 1;
	for (let i = 0; i < degree; i++) {
		for (let j = 0; j < degree; j++) {
			result[j] = gfMul(result[j], root);
			if (j + 1 < degree) result[j] ^= result[j + 1];
		}
		root = gfMul(root, 2);
	}
	return result;
}

function rsRemainder(data: Uint8Array, divisor: Uint8Array): Uint8Array {
	const result = new Uint8Array(divisor.length);
	for (const b of data) {
		const factor = b ^ result[0];
		result.copyWithin(0, 1);
		result[result.length - 1] = 0;
		for (let i = 0; i < divisor.length; i++) {
			result[i] ^= gfMul(divisor[i], factor);
		}
	}
	return result;
}

function rawDataModules(version: number): number {
	let result = (16 * version + 128) * version + 64;
	if (version >= 2) {
		const numAlign = Math.floor(version / 7) + 2;
		result -= (25 * numAlign - 10) * numAlign - 55;
		if (version >= 7) result -= 36;
	}
	return result;
}

function charCountBits(version: number): number {
	return version <= 9 ? 8 : 16;
}

function chooseVersion(payloadLength: number): number {
	for (let version = 1; version <= 10; version++) {
		const capacityBits =
			Math.floor(rawDataModules(version) / 8) * 8 -
			ECC_CODEWORDS_PER_BLOCK_M[version] * NUM_BLOCKS_M[version] * 8;
		const neededBits = 4 + charCountBits(version) + payloadLength * 8;
		if (neededBits <= capacityBits) return version;
	}
	throw new Error('QR payload is too long');
}

function buildCodewords(bytes: Uint8Array, version: number): Uint8Array {
	const totalCodewords = Math.floor(rawDataModules(version) / 8);
	const ecPerBlock = ECC_CODEWORDS_PER_BLOCK_M[version];
	const blocks = NUM_BLOCKS_M[version];
	const dataCodewords = totalCodewords - ecPerBlock * blocks;
	const bits: number[] = [];
	const appendBits = (value: number, length: number) => {
		for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
	};
	appendBits(4, 4);
	appendBits(bytes.length, charCountBits(version));
	for (const b of bytes) appendBits(b, 8);
	const capacityBits = dataCodewords * 8;
	for (let i = 0; i < 4 && bits.length < capacityBits; i++) bits.push(0);
	while (bits.length % 8 !== 0) bits.push(0);
	const data = new Uint8Array(dataCodewords);
	for (let i = 0; i < bits.length; i += 8) {
		let value = 0;
		for (let j = 0; j < 8; j++) value = (value << 1) | bits[i + j];
		data[i / 8] = value;
	}
	for (let i = bits.length / 8; i < dataCodewords; i++) {
		data[i] = (i - bits.length / 8) % 2 === 0 ? 0xec : 0x11;
	}
	const shortBlockLen = Math.floor(dataCodewords / blocks);
	const numLongBlocks = dataCodewords % blocks;
	const divisor = rsDivisor(ecPerBlock);
	const dataBlocks: Uint8Array[] = [];
	const eccBlocks: Uint8Array[] = [];
	let offset = 0;
	for (let i = 0; i < blocks; i++) {
		const len = shortBlockLen + (i < blocks - numLongBlocks ? 0 : 1);
		const block = data.slice(offset, offset + len);
		offset += len;
		dataBlocks.push(block);
		eccBlocks.push(rsRemainder(block, divisor));
	}
	const result = new Uint8Array(totalCodewords);
	let pos = 0;
	const maxDataLen = Math.max(...dataBlocks.map((block) => block.length));
	for (let i = 0; i < maxDataLen; i++) {
		for (const block of dataBlocks) {
			if (i < block.length) result[pos++] = block[i];
		}
	}
	for (let i = 0; i < ecPerBlock; i++) {
		for (const block of eccBlocks) result[pos++] = block[i];
	}
	return result;
}

function makeMatrix(version: number): { modules: boolean[][]; isFunction: boolean[][] } {
	const size = version * 4 + 17;
	const modules = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
	const isFunction = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
	const setFunction = (x: number, y: number, dark: boolean) => {
		if (x < 0 || y < 0 || x >= size || y >= size) return;
		modules[y][x] = dark;
		isFunction[y][x] = true;
	};
	const drawFinder = (x: number, y: number) => {
		for (let dy = -4; dy <= 4; dy++) {
			for (let dx = -4; dx <= 4; dx++) {
				const dist = Math.max(Math.abs(dx), Math.abs(dy));
				setFunction(x + dx, y + dy, dist !== 2 && dist !== 4);
			}
		}
	};
	drawFinder(3, 3);
	drawFinder(size - 4, 3);
	drawFinder(3, size - 4);

	for (let i = 8; i < size - 8; i++) {
		setFunction(6, i, i % 2 === 0);
		setFunction(i, 6, i % 2 === 0);
	}

	const align = ALIGN_POSITIONS[version];
	for (let i = 0; i < align.length; i++) {
		for (let j = 0; j < align.length; j++) {
			if (
				(i === 0 && j === 0) ||
				(i === 0 && j === align.length - 1) ||
				(i === align.length - 1 && j === 0)
			) continue;
			for (let dy = -2; dy <= 2; dy++) {
				for (let dx = -2; dx <= 2; dx++) {
					setFunction(align[i] + dx, align[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
				}
			}
		}
	}

	if (version >= 7) {
		let rem = version;
		for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
		const bits = (version << 12) | rem;
		for (let i = 0; i < 18; i++) {
			const bit = ((bits >>> i) & 1) !== 0;
			const a = size - 11 + (i % 3);
			const b = Math.floor(i / 3);
			setFunction(a, b, bit);
			setFunction(b, a, bit);
		}
	}

	// Reserve format-information modules; the real bits are drawn after masking.
	for (let i = 0; i < 9; i++) {
		if (i !== 6) {
			setFunction(8, i, false);
			setFunction(i, 8, false);
		}
	}
	for (let i = 0; i < 8; i++) {
		setFunction(size - 1 - i, 8, false);
		setFunction(8, size - 1 - i, false);
	}
	return { modules, isFunction };
}

function drawFormatBits(modules: boolean[][], size: number, mask: number) {
	const data = (0 << 3) | mask; // ECC level M has format bits 0.
	let rem = data;
	for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
	const bits = ((data << 10) | rem) ^ 0x5412;
	const set = (x: number, y: number, bit: number) => {
		modules[y][x] = ((bits >>> bit) & 1) !== 0;
	};
	for (let i = 0; i <= 5; i++) set(8, i, i);
	set(8, 7, 6);
	set(8, 8, 7);
	set(7, 8, 8);
	for (let i = 9; i < 15; i++) set(14 - i, 8, i);
	for (let i = 0; i < 8; i++) set(size - 1 - i, 8, i);
	for (let i = 8; i < 15; i++) set(8, size - 15 + i, i);
	modules[size - 8][8] = true;
}

function maskBit(mask: number, x: number, y: number): boolean {
	switch (mask) {
		case 0: return (x + y) % 2 === 0;
		case 1: return y % 2 === 0;
		case 2: return x % 3 === 0;
		case 3: return (x + y) % 3 === 0;
		case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
		case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
		case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
		default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
	}
}

/**
 * Returns the QR matrix WITHOUT the quiet zone. `true` = dark module.
 * Throws when the payload does not fit in versions 1–10 (byte mode, ECC M).
 */
export function qrMatrix(text: string): boolean[][] {
	const bytes = new TextEncoder().encode(text);
	if (bytes.length === 0) throw new Error('QR payload is empty');
	const version = chooseVersion(bytes.length);
	const size = version * 4 + 17;
	const { modules, isFunction } = makeMatrix(version);
	const codewords = buildCodewords(bytes, version);
	let bitIndex = 0;
	let upward = true;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let vert = 0; vert < size; vert++) {
			const y = upward ? size - 1 - vert : vert;
			for (let j = 0; j < 2; j++) {
				const x = right - j;
				if (!isFunction[y][x]) {
					let bit = 0;
					if (bitIndex < codewords.length * 8) {
						bit = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
					}
					bitIndex++;
					modules[y][x] = (bit === 1) !== maskBit(0, x, y);
				}
			}
		}
		upward = !upward;
	}
	drawFormatBits(modules, size, 0);
	return modules;
}

/** Compact SVG path data for a QR matrix with a 4-module quiet zone. */
export function qrSvgPath(matrix: boolean[][]): string {
	const quiet = 4;
	const parts: string[] = [];
	for (let y = 0; y < matrix.length; y++) {
		for (let x = 0; x < matrix[y].length; x++) {
			if (matrix[y][x]) parts.push(`M${x + quiet},${y + quiet}h1v1h-1z`);
		}
	}
	return parts.join('');
}
