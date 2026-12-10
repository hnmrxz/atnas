import { describe, expect, it } from 'vitest';
import {
	emptyMode,
	formatOctal,
	formatSymbolic,
	idChanged,
	modeEquals,
	modeFromBits,
	modeFromOctal,
	modeToBits,
	modeToRequest,
	parseId,
	parseOctal,
	parseSymbolic,
	refusalKey,
	toggleBit,
	type ModeState
} from './file-permissions';

/** A mode with exactly the given twelve bits. */
function mode(bits: number): ModeState {
	return modeFromBits(bits);
}

describe('file permissions: mode ⇄ bits', () => {
	it('round-trips every one of the 4096 mode words', () => {
		for (let bits = 0; bits <= 0o7777; bits += 1) {
			expect(modeToBits(modeFromBits(bits)), bits.toString(8)).toBe(bits);
		}
	});

	it('decodes each class and the special bits independently', () => {
		const state = mode(0o4755);
		expect(state.owner).toEqual({ read: true, write: true, execute: true });
		expect(state.group).toEqual({ read: true, write: false, execute: true });
		expect(state.other).toEqual({ read: true, write: false, execute: true });
		expect(state.setuid).toBe(true);
		expect(state.setgid).toBe(false);
		expect(state.sticky).toBe(false);

		const full = mode(0o7777);
		expect(full.setuid && full.setgid && full.sticky).toBe(true);
		expect(modeToBits(full)).toBe(0o7777);

		expect(modeToBits(emptyMode())).toBe(0);
	});

	it('ignores bits above the mode mask when decoding', () => {
		// st_mode's file-type bits must not leak into the grid.
		expect(modeToBits(modeFromBits(0o100644))).toBe(0o644);
		expect(modeToBits(modeFromBits(0o40755))).toBe(0o755);
	});
});

describe('file permissions: octal both directions', () => {
	it('formats four digits and parses them back for every mode', () => {
		for (let bits = 0; bits <= 0o7777; bits += 1) {
			const text = formatOctal(mode(bits));
			expect(text).toHaveLength(4);
			expect(parseOctal(text), text).toBe(bits);
			expect(modeToBits(modeFromOctal(text) as ModeState)).toBe(bits);
		}
	});

	it('accepts the three-digit form every chmod user types', () => {
		expect(parseOctal('644')).toBe(0o644);
		expect(parseOctal('4755')).toBe(0o4755);
		expect(parseOctal('000')).toBe(0);
	});

	it('rejects signs, prefixes, whitespace and out-of-range text', () => {
		for (const text of [
			'',
			'6',
			'64',
			'00644',
			'888',
			'0o644',
			'+644',
			'-644',
			' 644',
			'644 ',
			'644\n',
			'１２３'
		]) {
			expect(parseOctal(text), JSON.stringify(text)).toBeNull();
		}
	});
});

describe('file permissions: symbolic both directions', () => {
	it('round-trips every mode for files and directories', () => {
		for (let bits = 0; bits <= 0o7777; bits += 1) {
			for (const kind of ['file', 'dir'] as const) {
				const text = formatSymbolic(mode(bits), kind);
				expect(text).toHaveLength(10);
				const parsed = parseSymbolic(text);
				expect(parsed, text).not.toBeNull();
				expect(modeToBits(parsed as ModeState), text).toBe(bits);
			}
		}
	});

	it('renders the special bits like ls -l', () => {
		const file = (bits: number) => formatSymbolic(mode(bits), 'file');
		const dir = (bits: number) => formatSymbolic(mode(bits), 'dir');
		expect(file(0o000)).toBe('----------');
		expect(file(0o644)).toBe('-rw-r--r--');
		expect(file(0o4755)).toBe('-rwsr-xr-x');
		expect(file(0o4644)).toBe('-rwSr--r--');
		expect(file(0o2755)).toBe('-rwxr-sr-x');
		expect(file(0o2644)).toBe('-rw-r-Sr--');
		expect(dir(0o755)).toBe('drwxr-xr-x');
		expect(dir(0o1777)).toBe('drwxrwxrwt');
		expect(dir(0o1666)).toBe('drw-rw-rwT');
		expect(dir(0o7777)).toBe('drwsrwsrwt');
		expect(dir(0o000)).toBe('d---------');
		expect(formatSymbolic(mode(0o777), 'symlink')).toBe('lrwxrwxrwx');
	});

	it('rejects inconsistent input instead of guessing', () => {
		for (const text of [
			'',
			'rw-r--r--',
			'-rw-r--r-',
			'-rw-r--r--x',
			'Xrw-r--r--',
			'-rw-r--r-z',
			'-rwxrwxrwq',
			'-rwsrwsrws',
			'drwxrwxrwT-'
		]) {
			expect(parseSymbolic(text), text).toBeNull();
		}
		expect(modeToBits(parseSymbolic('-rwsr-xr-x') as ModeState)).toBe(0o4755);
		expect(modeToBits(parseSymbolic('-rwSr--r--') as ModeState)).toBe(0o4644);
		expect(modeToBits(parseSymbolic('drwxrwxrwt') as ModeState)).toBe(0o1777);
		expect(modeToBits(parseSymbolic('drw-rw-rwT') as ModeState)).toBe(0o1666);
	});
});

describe('file permissions: the dialog grid', () => {
	it('toggles exactly one cell and leaves the original untouched', () => {
		const original = mode(0o644);
		const next = toggleBit(original, 'group', 'write');
		expect(modeToBits(next)).toBe(0o664);
		// Immutability: Svelte state is replaced, never mutated in place.
		expect(modeToBits(original)).toBe(0o644);
		expect(next).not.toBe(original);
		expect(next.group).not.toBe(original.group);

		const back = toggleBit(next, 'group', 'write');
		expect(modeEquals(back, original)).toBe(true);
	});

	it('every one of the nine cells maps to its own bit', () => {
		const expected: [Parameters<typeof toggleBit>[1], Parameters<typeof toggleBit>[2], number][] = [
			['owner', 'read', 0o400],
			['owner', 'write', 0o200],
			['owner', 'execute', 0o100],
			['group', 'read', 0o040],
			['group', 'write', 0o020],
			['group', 'execute', 0o010],
			['other', 'read', 0o004],
			['other', 'write', 0o002],
			['other', 'execute', 0o001]
		];
		for (const [who, what, bit] of expected) {
			expect(modeToBits(toggleBit(emptyMode(), who, what)), `${who}.${what}`).toBe(bit);
		}
	});

	it('sends the engine the structured object with all three classes', () => {
		const request = modeToRequest(mode(0o4755));
		expect(request).toEqual({
			owner: { read: true, write: true, execute: true },
			group: { read: true, write: false, execute: true },
			other: { read: true, write: false, execute: true },
			setuid: true,
			setgid: false,
			sticky: false
		});
		const source = mode(0o644);
		const request2 = modeToRequest(source);
		request2.owner.read = false;
		expect(source.owner.read).toBe(true);
	});
});

describe('file permissions: owner and group ids', () => {
	it('accepts u32 ids and rejects everything else', () => {
		expect(parseId('0')).toBe(0);
		expect(parseId('1000')).toBe(1000);
		expect(parseId('4294967295')).toBe(4294967295);
		expect(parseId('')).toBeNull();
		expect(parseId('  ')).toBeNull();
		expect(parseId('4294967296')).toBeNull();
		expect(parseId('-1')).toBeNull();
		expect(parseId('1.5')).toBeNull();
		expect(parseId('alice')).toBeNull();
	});

	it('reports a change only for a different valid id', () => {
		expect(idChanged(1000, '1000')).toBe(false);
		expect(idChanged(1000, ' 1000 ')).toBe(false);
		expect(idChanged(1000, '1001')).toBe(true);
		expect(idChanged(1000, '')).toBe(false);
		expect(idChanged(1000, 'nope')).toBe(false);
	});
});

describe('file permissions: refusal codes', () => {
	it('maps every engine code to a catalogue key', () => {
		const expected: Record<string, string> = {
			invalid_mode: 'invalidMode',
			chown_needs_id: 'chownNeedsId',
			recursive_not_directory: 'recursiveNotDirectory',
			unsupported_type: 'unsupportedType',
			symlink: 'symlink',
			trash: 'trash',
			engine_state: 'engineState',
			block_subvolume: 'blockSubvolume',
			storage_root: 'storageRoot',
			managed_dir_0777: 'managedDirectory0777',
			subvolume_inside: 'subvolumeInside',
			subvolumes_unavailable: 'subvolumesUnavailable',
			setuid_requires_flag: 'setuidRequiresFlag',
			clearing_sticky: 'clearingSticky',
			too_large: 'tooLarge',
			outside_filesystem: 'outsideFilesystem',
			owner_scoped: 'ownerScoped',
			role: 'role',
			admin_required: 'adminRequired',
			io_error: 'ioError',
			not_found: 'notFound'
		};
		for (const [code, name] of Object.entries(expected)) {
			expect(refusalKey(code), code).toBe(`files.perm.refusal.${name}`);
		}
	});

	it('returns null for no code and a generic key for an unknown one', () => {
		expect(refusalKey(null)).toBeNull();
		expect(refusalKey(undefined)).toBeNull();
		expect(refusalKey('')).toBeNull();
		expect(refusalKey('something_new')).toBe('files.perm.refusal.generic');
	});
});
