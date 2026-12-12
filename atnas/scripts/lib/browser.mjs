#!/usr/bin/env node
// Cross-platform Chromium discovery for the ATNAS browser gates.
//
// Why this module exists: `cdp.mjs` used to export a single constant,
// `DEFAULT_EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'`,
// and "the browser" was therefore a Windows desktop with Edge installed in the
// x86 program-files directory. Every gate inherited that assumption, so on a
// Linux runner — the only place a CI gate can run — `spawn()` failed with ENOENT
// and the gate died before its first assertion. A gate that cannot start is not
// a failing test, it is a missing test, and the difference matters when the
// printed conclusion says "PASS".
//
// So discovery is a first-class step now: an explicit path wins, then
// `--browser`, then `ATNAS_BROWSER`, then the legacy `--edge` flag (kept because
// three gates and every hand-written command line already use it), then an
// ordered candidate list per platform. When nothing is found the error names
// every path that was tried, because "browser not found" on a runner with a
// custom Chrome location otherwise costs an hour of guessing.
//
// The candidate lists are deliberately ordered: a distro `chromium` first (what
// `apt install chromium` provides away from Ubuntu's snap stub), then the
// Google Chrome stable package (what CI installs), then Edge. Nothing here
// downloads a browser or inspects its version — the gates need Chromium-family
// CDP, and a version check would be a second failure mode in front of the first.

import { accessSync, constants as fsConstants } from 'node:fs';
import { posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Recognised override flags, in precedence order after an explicit argument. */
export const OVERRIDE_FLAGS = ['--browser', '--edge'];

/** Environment variable consulted before the platform candidate list. */
export const OVERRIDE_ENV = 'ATNAS_BROWSER';

/**
 * Ordered candidate *names* per platform. Each name is looked up on `PATH` and,
 * for Linux, in the standard absolute locations where a package manager puts it
 * (a runner whose `PATH` omits `/snap/bin` must still find a snap chromium).
 */
export const CANDIDATE_NAMES = {
	linux: ['chromium', 'chromium-browser', 'google-chrome-stable', 'google-chrome', 'microsoft-edge'],
	win32: ['msedge'],
	darwin: ['chromium', 'google-chrome', 'microsoft-edge']
};

/** Linux locations that are not always on `PATH`, checked in this order. */
export const LINUX_DIRS = ['/usr/bin', '/usr/local/bin', '/snap/bin'];

/**
 * Linux binaries whose name does not match the package: Chromium's own build
 * ships as `/opt/google/chrome/chrome`, Edge's deb as
 * `/opt/microsoft/msedge/msedge`. These are real installs, not guesses.
 */
export const LINUX_EXTRA_PATHS = [
	'/snap/bin/chromium',
	'/opt/google/chrome/chrome',
	'/opt/microsoft/msedge/msedge',
	'/usr/lib/chromium/chromium'
];

/** Windows program-directory variables, in the order Windows installs Edge. */
const WINDOWS_EDGE_ROOTS = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'];

/** macOS application bundles. */
export const DARWIN_EXTRA_PATHS = [
	'/Applications/Chromium.app/Contents/MacOS/Chromium',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
];

/**
 * Is `path` an executable regular file?
 *
 * On Windows `X_OK` is effectively "exists" (the platform has no execute bit);
 * on POSIX it rejects a non-executable file, which is exactly the case a
 * `chromium-browser` snap stub or a `.desktop` launcher would produce. Nothing
 * here follows a directory: a directory named `chromium` on `PATH` is not a
 * browser.
 */
export function isExecutableFile(path, platform = process.platform) {
	try {
		accessSync(path, platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** Environment lookup that tolerates Windows' case-insensitive variable names. */
function envValue(env, name) {
	if (env[name] !== undefined) return env[name];
	const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
	return key === undefined ? undefined : env[key];
}

/** Path flavour of a target platform, so `{ platform: 'linux' }` parses as POSIX. */
function pathApi(platform) {
	return platform === 'win32' ? win32 : posix;
}

/** Expand `PATH` into a de-duplicated list of directories. */
function pathDirs(env, platform = process.platform) {
	const raw = envValue(env, 'PATH') ?? '';
	// A Windows PATH is ';'-separated and a POSIX PATH is ':'-separated. Splitting
	// on the host delimiter would turn every simulated POSIX path into one string.
	const separator = platform === 'win32' ? ';' : ':';
	return [
		...new Set(
			raw
				.split(separator)
				.map((entry) => entry.replace(/^"(.*)"$/, '$1').trim())
				.filter(Boolean)
		)
	];
}

/**
 * Build the ordered list of paths to try, before anything is checked.
 *
 * Returning the list (rather than checking as we go) is what lets the failure
 * message print *every* path that was tried, in the order they were tried — the
 * only form of that message an operator can act on.
 */
export function candidatePaths({ platform = process.platform, env = process.env } = {}) {
	const { join } = pathApi(platform);
	const names = CANDIDATE_NAMES[platform] ?? CANDIDATE_NAMES.linux;
	const dirs = pathDirs(env, platform);
	const paths = [];

	if (platform === 'win32') {
		// Edge on Windows is installed under a program directory, never on PATH
		// in a default install; check the executable name anyway so a portable
		// copy on PATH still wins over a system install.
		for (const rootName of WINDOWS_EDGE_ROOTS) {
			const root = envValue(env, rootName);
			if (root) paths.push(join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
		}
		for (const dir of dirs) paths.push(join(dir, 'msedge.exe'));
	} else {
		for (const name of names) {
			for (const dir of dirs) paths.push(join(dir, name));
			for (const dir of platform === 'darwin' ? [] : LINUX_DIRS) paths.push(join(dir, name));
		}
		for (const extra of platform === 'darwin' ? DARWIN_EXTRA_PATHS : LINUX_EXTRA_PATHS) {
			paths.push(extra);
		}
	}

	// Preserve first-seen order: `chromium` from PATH must stay ahead of the
	// same file discovered again under /usr/bin.
	return [...new Set(paths)];
}

/** One-line description of what is available for this platform, for errors. */
function platformHint(platform) {
	if (platform === 'linux') {
		return (
			'Install one of: chromium (distro package), google-chrome-stable (Google\'s ' +
			'apt package), microsoft-edge — or point --browser/ATNAS_BROWSER at an ' +
			'existing Chromium-family binary.'
		);
	}
	if (platform === 'win32') {
		return 'Install Microsoft Edge, or point --browser/ATNAS_BROWSER at msedge.exe.';
	}
	return 'Install Chromium/Chrome/Edge, or point --browser/ATNAS_BROWSER at the binary.';
}

/**
 * Find a Chromium-family executable.
 *
 * Precedence: an `explicit` argument (what a gate passes as `--edge`), then
 * `--browser <path>`, then `$ATNAS_BROWSER`, then the legacy `--edge <path>`,
 * then the platform candidate list.
 *
 * The four overrides are all "the operator told us which browser to use", so a
 * bad override is an error rather than a hint: falling through to the candidate
 * list would make `--edge /typo` run on a different browser than the one asked
 * for, and the gate would report a verdict about a binary nobody selected. Only
 * when no override exists at all does the candidate list decide.
 *
 * Returns `{ path, source, tried }`; `tried` records every path considered and
 * why it was rejected. Throws `BrowserNotFoundError` carrying that list.
 */
export function resolveBrowser({
	argv = process.argv,
	env = process.env,
	platform = process.platform,
	explicit
} = {}) {
	const tried = [];

	const flagValue = (flag) => {
		const index = argv.findIndex((arg) => arg === flag);
		if (index === -1) return undefined;
		const value = argv[index + 1];
		if (value === undefined || value.startsWith('--')) return `${flag} (given without a value)`;
		return value;
	};

	const overrides = [
		explicit === undefined || explicit === '' ? undefined : { value: explicit, source: '--edge' },
		(() => {
			const value = flagValue('--browser');
			return value === undefined ? undefined : { value, source: '--browser' };
		})(),
		(() => {
			const value = envValue(env, OVERRIDE_ENV);
			return value === undefined || value === '' ? undefined : { value, source: `$${OVERRIDE_ENV}` };
		})(),
		(() => {
			const value = flagValue('--edge');
			return value === undefined ? undefined : { value, source: '--edge flag' };
		})()
	].filter(Boolean);

	// At most one override is ever present, and it decides alone.
	const override = overrides[0];
	if (override) {
		// A bare name (`ATNAS_BROWSER=chromium`) is a PATH lookup, not a path —
		// and a Windows-style absolute path is not resolvable on Linux, so check
		// the path as given, then the bare name on PATH.
		const path = pathApi(platform).resolve(override.value);
		if (isExecutableFile(path, platform)) {
			return {
				path,
				source: override.source,
				tried: [...tried, { path, why: 'ok', source: override.source }]
			};
		}
		const onPath = pathDirs(env, platform)
			.map((dir) => pathApi(platform).join(dir, override.value))
			.find((candidate) => isExecutableFile(candidate, platform));
		if (onPath) {
			return {
				path: onPath,
				source: `${override.source} (found on PATH)`,
				tried: [...tried, { path: onPath, why: 'ok', source: override.source }]
			};
		}
		tried.push({ path, why: 'override given but not an executable file', source: override.source });
		throw new BrowserNotFoundError({ platform, tried });
	}

	for (const path of candidatePaths({ platform, env })) {
		if (isExecutableFile(path, platform)) {
			return {
				path,
				source: 'platform candidate',
				tried: [...tried, { path, why: 'ok', source: 'platform candidate' }]
			};
		}
		tried.push({ path, why: 'not an executable file', source: 'platform candidate' });
	}

	throw new BrowserNotFoundError({ platform, tried });
}

export class BrowserNotFoundError extends Error {
	constructor({ platform, tried }) {
		const lines = tried.length
			? tried.map((row) => `  - ${row.path}  [${row.source}: ${row.why}]`).join('\n')
			: '  (no candidate paths on this platform)';
		super(
			`no Chromium-family browser found on ${platform}.\n` +
				`Tried, in order:\n${lines}\n` +
				'Override with --browser <path>, ATNAS_BROWSER=<path>, or the legacy --edge <path>.\n' +
				platformHint(platform)
		);
		this.name = 'BrowserNotFoundError';
		this.platform = platform;
		this.tried = tried;
	}
}

// ── CLI ───────────────────────────────────────────────────────────────────
//
// `node atnas/scripts/lib/browser.mjs` prints what discovery decided, so a CI
// log shows which binary the gates will drive without running a 30-second gate
// to find out. Exit 0 + path on success, exit 1 + the full tried list on failure.

const invokedDirectly =
	process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
	try {
		const found = resolveBrowser();
		console.log(`browser: ${found.path}`);
		console.log(`source:  ${found.source}`);
		console.log('checked:');
		for (const row of found.tried) console.log(`  - ${row.path}  [${row.source}: ${row.why}]`);
	} catch (error) {
		console.error(error.message);
		process.exit(1);
	}
}
