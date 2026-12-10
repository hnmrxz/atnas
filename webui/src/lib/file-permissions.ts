/**
 * POSIX mode ⇄ the 3×3 grid the Files permissions dialog edits.
 *
 * Pure: no DOM, no fetch, no Svelte. The engine is the authority on what a
 * change may do; this module only converts between the shapes the dialog
 * renders, the structured object `POST /api/files/chmod` accepts, and the
 * octal/symbolic text an operator reads.
 *
 * The wire shape is the structured object rather than an octal string: every
 * structured value maps to exactly one mode, while `"644"`, `"0644"` and
 * `"00644"` are three spellings of one mode, `"888"` parses as nothing, and a
 * trailing newline is impossible to see. The dialog still shows both the
 * numeric and the symbolic form, because that is how operators think.
 */

export type EntryKind = 'file' | 'dir' | 'symlink';
export type PermWho = 'owner' | 'group' | 'other';
export type PermWhat = 'read' | 'write' | 'execute';

export interface PermissionBits {
	read: boolean;
	write: boolean;
	execute: boolean;
}

/** A complete POSIX mode, including the three bits outside the rwx grid. */
export interface ModeState {
	owner: PermissionBits;
	group: PermissionBits;
	other: PermissionBits;
	setuid: boolean;
	setgid: boolean;
	sticky: boolean;
}

/** The JSON body of `POST /api/files/chmod`'s `mode` field. */
export type ModeRequest = ModeState;

export const MODE_MASK = 0o7777;

export const PERM_WHOS: readonly PermWho[] = ['owner', 'group', 'other'];
export const PERM_WHATS: readonly PermWhat[] = ['read', 'write', 'execute'];

const CLASS_BITS: Record<PermWho, Record<PermWhat, number>> = {
	owner: { read: 0o400, write: 0o200, execute: 0o100 },
	group: { read: 0o040, write: 0o020, execute: 0o010 },
	other: { read: 0o004, write: 0o002, execute: 0o001 }
};

const SPECIAL_BITS = { setuid: 0o4000, setgid: 0o2000, sticky: 0o1000 } as const;

/** All bits clear: `----------`, `0000`. */
export function emptyMode(): ModeState {
	return {
		owner: { read: false, write: false, execute: false },
		group: { read: false, write: false, execute: false },
		other: { read: false, write: false, execute: false },
		setuid: false,
		setgid: false,
		sticky: false
	};
}

/** Decode a `0o7777`-style mode word into the grid state. */
export function modeFromBits(bits: number): ModeState {
	const value = bits & MODE_MASK;
	const classOf = (who: PermWho): PermissionBits => ({
		read: value & CLASS_BITS[who].read ? true : false,
		write: value & CLASS_BITS[who].write ? true : false,
		execute: value & CLASS_BITS[who].execute ? true : false
	});
	return {
		owner: classOf('owner'),
		group: classOf('group'),
		other: classOf('other'),
		setuid: (value & SPECIAL_BITS.setuid) !== 0,
		setgid: (value & SPECIAL_BITS.setgid) !== 0,
		sticky: (value & SPECIAL_BITS.sticky) !== 0
	};
}

/** Encode the grid state as a `0o7777`-style mode word. */
export function modeToBits(mode: ModeState): number {
	let value = 0;
	for (const who of PERM_WHOS) {
		for (const what of PERM_WHATS) {
			if (mode[who][what]) value |= CLASS_BITS[who][what];
		}
	}
	if (mode.setuid) value |= SPECIAL_BITS.setuid;
	if (mode.setgid) value |= SPECIAL_BITS.setgid;
	if (mode.sticky) value |= SPECIAL_BITS.sticky;
	return value;
}

/**
 * Parse the engine's four-digit octal (`"0644"`, `"4755"`). Three digits are
 * accepted too because `chmod 644` is what every operator types; anything
 * else — signs, prefixes, eight or nine digits, whitespace — is `null`.
 */
export function parseOctal(text: string): number | null {
	if (!/^[0-7]{3,4}$/.test(text)) return null;
	const value = Number.parseInt(text, 8);
	return value <= MODE_MASK ? value : null;
}

/** Four-digit octal, always padded: `"0644"`, `"4755"`, `"1777"`. */
export function formatOctal(mode: ModeState): string {
	return (modeToBits(mode) & MODE_MASK).toString(8).padStart(4, '0');
}

export function modeFromOctal(text: string): ModeState | null {
	const value = parseOctal(text);
	return value === null ? null : modeFromBits(value);
}

function symbolicChar(mode: ModeState, who: PermWho, what: PermWhat): string {
	if (what !== 'execute') return mode[who][what] ? what.charAt(0) : '-';
	if (!mode[who].execute) {
		// The setuid/setgid/sticky bit replaces the execute character; the
		// upper-case letter means "special bit set, but not executable".
		if (who === 'owner' && mode.setuid) return 'S';
		if (who === 'group' && mode.setgid) return 'S';
		if (who === 'other' && mode.sticky) return 'T';
		return '-';
	}
	if (who === 'owner' && mode.setuid) return 's';
	if (who === 'group' && mode.setgid) return 's';
	if (who === 'other' && mode.sticky) return 't';
	return 'x';
}

/** `-rw-r--r--`, `drwxrwxrwt`, `-rwsr-xr-x` — exactly `ls -l`. */
export function formatSymbolic(mode: ModeState, kind: EntryKind): string {
	const type = kind === 'dir' ? 'd' : kind === 'symlink' ? 'l' : '-';
	let out = type;
	for (const who of PERM_WHOS) {
		for (const what of PERM_WHATS) out += symbolicChar(mode, who, what);
	}
	return out;
}

/**
 * Parse the ten-character symbolic form back to the grid state.
 *
 * The reverse direction exists so the dialog can be fed either spelling (the
 * engine also returns `symbolic`) and so the round trip is exhaustively
 * testable. Inconsistent input is rejected rather than guessed at.
 */
export function parseSymbolic(text: string): ModeState | null {
	if (text.length !== 10) return null;
	const type = text[0];
	if (type !== '-' && type !== 'd' && type !== 'l') return null;
	const mode = emptyMode();
	const slots: [PermWho, number][] = [
		['owner', 1],
		['group', 4],
		['other', 7]
	];
	for (const [who, start] of slots) {
		const read = text[start];
		const write = text[start + 1];
		const exec = text[start + 2];
		if (read !== 'r' && read !== '-') return null;
		if (write !== 'w' && write !== '-') return null;
		mode[who].read = read === 'r';
		mode[who].write = write === 'w';
		if (exec === 'x') {
			mode[who].execute = true;
		} else if (exec === '-') {
			// nothing
		} else if (who === 'owner' && (exec === 's' || exec === 'S')) {
			mode.setuid = true;
			mode.owner.execute = exec === 's';
		} else if (who === 'group' && (exec === 's' || exec === 'S')) {
			mode.setgid = true;
			mode.group.execute = exec === 's';
		} else if (who === 'other' && (exec === 't' || exec === 'T')) {
			mode.sticky = true;
			mode.other.execute = exec === 't';
		} else {
			return null;
		}
	}
	return mode;
}

/** Same twelve bits, independent of object identity. */
export function modeEquals(a: ModeState, b: ModeState): boolean {
	return modeToBits(a) === modeToBits(b);
}

/** Flip one cell, returning a new object (Svelte state stays immutable). */
export function toggleBit(mode: ModeState, who: PermWho, what: PermWhat): ModeState {
	return {
		...mode,
		[who]: { ...mode[who], [what]: !mode[who][what] }
	};
}

/** The object sent to the engine; a copy so a caller cannot mutate state. */
export function modeToRequest(mode: ModeState): ModeRequest {
	return {
		owner: { ...mode.owner },
		group: { ...mode.group },
		other: { ...mode.other },
		setuid: mode.setuid,
		setgid: mode.setgid,
		sticky: mode.sticky
	};
}

/**
 * Parse a numeric uid/gid from the dialog's text field. Empty means "leave
 * unchanged" (`null`); a value outside `u32` or with any non-digit is invalid.
 */
export function parseId(text: string): number | null {
	const trimmed = text.trim();
	if (!/^\d{1,10}$/.test(trimmed)) return null;
	const value = Number.parseInt(trimmed, 10);
	return value <= 0xffffffff ? value : null;
}

/** True when the field names a different id than the current one. */
export function idChanged(original: number, text: string): boolean {
	const parsed = parseId(text);
	return parsed !== null && parsed !== original;
}

/**
 * Engine refusal code → catalogue key. The engine sends a stable code with
 * every 4xx/5xx permission answer; the dialog translates it instead of
 * showing the engine's English prose.
 */
const REFUSAL_KEYS: Readonly<Record<string, string>> = {
	invalid_mode: 'files.perm.refusal.invalidMode',
	chown_needs_id: 'files.perm.refusal.chownNeedsId',
	recursive_not_directory: 'files.perm.refusal.recursiveNotDirectory',
	unsupported_type: 'files.perm.refusal.unsupportedType',
	symlink: 'files.perm.refusal.symlink',
	trash: 'files.perm.refusal.trash',
	engine_state: 'files.perm.refusal.engineState',
	block_subvolume: 'files.perm.refusal.blockSubvolume',
	storage_root: 'files.perm.refusal.storageRoot',
	managed_dir_0777: 'files.perm.refusal.managedDirectory0777',
	subvolume_inside: 'files.perm.refusal.subvolumeInside',
	subvolumes_unavailable: 'files.perm.refusal.subvolumesUnavailable',
	setuid_requires_flag: 'files.perm.refusal.setuidRequiresFlag',
	clearing_sticky: 'files.perm.refusal.clearingSticky',
	too_large: 'files.perm.refusal.tooLarge',
	outside_filesystem: 'files.perm.refusal.outsideFilesystem',
	owner_scoped: 'files.perm.refusal.ownerScoped',
	role: 'files.perm.refusal.role',
	admin_required: 'files.perm.refusal.adminRequired',
	io_error: 'files.perm.refusal.ioError',
	not_found: 'files.perm.refusal.notFound'
};

export function refusalKey(code: string | null | undefined): string | null {
	if (!code) return null;
	return REFUSAL_KEYS[code] ?? 'files.perm.refusal.generic';
}
