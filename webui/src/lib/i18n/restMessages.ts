/**
 * Engine-emitted HTTP/REST error literals — the sibling of `engineMessages.ts`
 * for the error surface that does NOT travel inside a JSON-RPC envelope.
 *
 * Why a second module instead of appending to `ENGINE_ERROR_LITERALS`
 * ------------------------------------------------------------------
 * The two surfaces differ in shape, not in kind:
 *
 *   - JSON-RPC carries `{ code, message }` and is converted at exactly one
 *     point (`client.ts`'s `call` override). The message is always a string.
 *   - HTTP carries `{ "error": "<string>" }` from most handlers, but the
 *     `/api/v1` gateway rewrites an RPC failure to
 *     `{ "error": { "code": -32603, "message": "…" } }`, so the payload has two
 *     shapes and the read site has to sniff which one it got.
 *   - HTTP is read at ~15 scattered `fetch`/`XHR` call sites rather than one,
 *     so each site needs a helper that also copes with "this body has no
 *     `error` field at all" without inventing the string `"undefined"`.
 *
 * Keeping the literal table in its own module keeps `engineMessages.ts`'s
 * contract — "the ONE conversion point for the WebSocket path" — literally true,
 * while using the identical mechanism (exact literal -> key, drift-tested).
 *
 * The rule is the same as the RPC surface's, for the same reason:
 *
 *   The literals below are a FINITE, KNOWN set that the Rust handlers build
 *   themselves, so they can be keyed exactly. Everything else in `error` is
 *   data — a path the operator typed, a `systemctl` failure line, an `e.to_string()`
 *   from the OS — and guessing at it would corrupt operator data. So an unmapped
 *   message is returned untouched, byte for byte.
 *
 * Matching is EXACT EQUALITY after trimming. No regex, no substring, no case
 * folding. `path is required` matches; `path is required: /fs/tank` does not.
 *
 * Cross-check against `engineMessages.ts`
 * ---------------------------------------
 * The two literal sets are disjoint: a literal is either an RPC literal or a REST
 * literal, never both, and `restMessages.test.ts` asserts it. Where they overlap
 * in *meaning* the REST map deliberately holds nothing and falls through to
 * `engineErrorKey` — see `translateRestMessage`.
 *
 * One case is worth calling out because it is easy to miss: the 403 body built by
 * `validate_bearer` is `{"error": reason.message()}` where `reason` is
 * `auth::AccessDenied`, whose `message()` returns the *same* literals the RPC
 * surface uses (`Permission denied`, `Password change required`, …). So a REST
 * body can legitimately contain an RPC literal, and `translateRestMessage`
 * consults the RPC map as a second lookup instead of duplicating those keys here.
 *
 * Drift
 * -----
 * `restMessages.test.ts` reads every Rust source file under `engine/` and fails
 * if a literal listed here is no longer present, naming the literal. Rewording a
 * handler message in Rust without updating this file (or vice versa) breaks the
 * test instead of silently regressing the UI to English.
 *
 * Deliberately absent: `res.statusText`. That is browser-supplied text from the
 * HTTP status line ("Not Found", "Internal Server Error"), not an engine literal;
 * it is HTTP protocol vocabulary, the browser localizes it itself where it
 * localizes anything, and it carries no operator-actionable detail. Call sites
 * keep using it as a last-resort fallback after the engine's own `error` text.
 */

import { engineErrorKey } from './engineMessages';
import { i18n } from './i18n.svelte';

export interface RestErrorLiteral {
	/** The message exactly as the Rust source spells it. */
	readonly literal: string;
	/**
	 * Key in `catalogs/errors.ts`. The English value of that key MUST equal
	 * `literal` — the test asserts it, so an English locale always renders the
	 * original text.
	 */
	readonly key: string;
}

/**
 * Every *static* error string the HTTP handlers can put in a response body, i.e.
 * every one they spell out themselves instead of building from a variable.
 *
 * Interpolated messages are deliberately absent (`failed to open terminal: {e}`,
 * `systemctl: {e}`, `shell must be 1..=N`): their tail is runtime data, so the
 * whole string is not stable and cannot be keyed exactly.
 *
 * Ordered alphabetically by literal (plain code-unit order, so the order is
 * reproducible); `catalogs/errors.ts` uses the same order.
 */
export const REST_ERROR_LITERALS: readonly RestErrorLiteral[] = [
	{ literal: 'Already exists', key: 'errors.rest.alreadyExists' },
	{
		literal: 'Cannot access block subvolume contents',
		key: 'errors.rest.cannotAccessBlockSubvolumeContents'
	},
	{
		literal: 'Cannot create directories inside block subvolumes',
		key: 'errors.rest.cannotCreateDirectoriesInBlockSubvolumes'
	},
	{
		literal: 'Cannot delete filesystem or subvolume roots — use the Subvolumes page',
		key: 'errors.rest.cannotDeleteRoots'
	},
	{
		literal: 'Cannot edit block subvolume contents — manage via the Subvolumes page',
		key: 'errors.rest.cannotEditBlockSubvolumeContents'
	},
	{
		literal: 'Cannot edit filesystem root directories',
		key: 'errors.rest.cannotEditRootDirectories'
	},
	{
		literal: 'Cannot modify block subvolume contents — manage via the Subvolumes page',
		key: 'errors.rest.cannotModifyBlockSubvolumeContents'
	},
	{
		literal: 'Cannot move into block subvolume contents',
		key: 'errors.rest.cannotMoveIntoBlockSubvolume'
	},
	{
		literal: 'Cannot rename block subvolume contents — manage via the Subvolumes page',
		key: 'errors.rest.cannotRenameBlockSubvolumeContents'
	},
	{
		literal: 'Cannot rename filesystem or subvolume roots — use the Subvolumes page',
		key: 'errors.rest.cannotRenameRoots'
	},
	{ literal: 'Cannot serve directory', key: 'errors.rest.cannotServeDirectory' },
	{
		literal: 'Cannot upload into block subvolume — manage via the Subvolumes page',
		key: 'errors.rest.cannotUploadIntoBlockSubvolume'
	},
	{ literal: 'Could not read the directory size', key: 'errors.rest.directorySizeUnreadable' },
	{ literal: 'Could not total the directory', key: 'errors.rest.directoryTotalFailed' },
	{
		literal: 'Cross-filesystem rename not supported — use copy + delete',
		key: 'errors.rest.crossFilesystemRenameUnsupported'
	},
	{ literal: 'Destination already exists', key: 'errors.rest.destinationAlreadyExists' },
	{ literal: 'Destination is a directory', key: 'errors.rest.destinationIsDirectory' },
	{
		literal: 'Destination must include a filesystem path component',
		key: 'errors.rest.destinationMissingFilesystemComponent'
	},
	{
		literal: 'Directory is too large to total quickly (timed out)',
		key: 'errors.rest.directoryTooLargeToTotal'
	},
	{ literal: 'File not found', key: 'errors.rest.fileNotFound' },
	{ literal: 'Filesystem not mounted', key: 'errors.rest.filesystemNotMounted' },
	{ literal: 'Incorrect password', key: 'errors.rest.incorrectPassword' },
	{ literal: 'Invalid destination name', key: 'errors.rest.invalidDestinationName' },
	{ literal: 'Invalid destination parent', key: 'errors.rest.invalidDestinationParent' },
	{ literal: 'Invalid destination path', key: 'errors.rest.invalidDestinationPath' },
	{ literal: 'Invalid directory name', key: 'errors.rest.invalidDirectoryName' },
	{ literal: 'Invalid filename', key: 'errors.rest.invalidFilename' },
	{ literal: 'Invalid path', key: 'errors.rest.invalidPath' },
	{ literal: 'Invalid source path', key: 'errors.rest.invalidSourcePath' },
	// The bearer-token gate's 401. Distinct from the RPC map's lowercase
	// `invalid token` (which is a different Rust literal and a different key).
	{ literal: 'Invalid token', key: 'errors.rest.invalidToken' },
	{ literal: 'Missing token', key: 'errors.rest.missingToken' },
	{ literal: 'No file in request', key: 'errors.rest.noFileInRequest' },
	{ literal: 'No file provided', key: 'errors.rest.noFileProvided' },
	{ literal: 'No filesystems available', key: 'errors.rest.noFilesystemsAvailable' },
	{ literal: 'Not a directory', key: 'errors.rest.notADirectory' },
	{ literal: 'Not found', key: 'errors.rest.notFound' },
	{ literal: 'Parent directory changed; try again', key: 'errors.rest.parentDirectoryChanged' },
	{ literal: 'Password required', key: 'errors.rest.passwordRequired' },
	{
		literal: 'Path must include a filesystem and parent directory',
		key: 'errors.rest.pathNeedsFilesystemAndParent'
	},
	{ literal: 'Resource unavailable', key: 'errors.rest.resourceUnavailable' },
	{ literal: 'Source or destination changed; try again', key: 'errors.rest.sourceOrDestinationChanged' },
	{ literal: 'Target directory changed; try again', key: 'errors.rest.targetDirectoryChanged' },
	{ literal: 'Target is not a directory', key: 'errors.rest.targetNotADirectory' },
	{ literal: 'Target is not a regular file', key: 'errors.rest.targetNotARegularFile' },
	{ literal: 'This share is not available', key: 'errors.rest.shareUnavailable' },
	{ literal: 'Too many attempts; try again later', key: 'errors.rest.tooManyAttempts' },
	// Lower-case block: the Rust messages that start with a lower-case word sort
	// after every capitalised one, exactly as `catalogs/errors.ts` lists them.
	{ literal: 'authentication failed', key: 'errors.rest.authenticationFailed' },
	{
		literal: 'cannot restore block subvolume contents — manage via the Subvolumes page',
		key: 'errors.rest.cannotRestoreBlockSubvolumeContents'
	},
	{
		literal: 'cannot restore into block subvolume contents',
		key: 'errors.rest.cannotRestoreIntoBlockSubvolume'
	},
	{ literal: 'expected JSON auth message', key: 'errors.rest.expectedJsonAuthMessage' },
	{ literal: 'first message must be JSON with token', key: 'errors.rest.firstMessageNeedsToken' },
	{ literal: 'invalid credentials', key: 'errors.rest.invalidCredentials' },
	{ literal: 'invalid destination', key: 'errors.rest.invalidDestination' },
	{ literal: 'invalid destination path', key: 'errors.rest.invalidDestinationPathRestore' },
	{ literal: 'invalid session', key: 'errors.rest.invalidSession' },
	{ literal: 'missing session', key: 'errors.rest.missingSession' },
	{ literal: 'missing session token', key: 'errors.rest.missingSessionToken' },
	{ literal: 'no items to restore', key: 'errors.rest.noItemsToRestore' },
	{ literal: 'overwrite must be true or false', key: 'errors.rest.overwriteMustBeBoolean' },
	{ literal: 'path is required', key: 'errors.rest.pathRequired' },
	{ literal: 'token expired', key: 'errors.rest.tokenExpired' },
	{ literal: 'unknown error', key: 'errors.rest.unknownError' },
	{ literal: 'username mismatch', key: 'errors.rest.usernameMismatch' }
];

/**
 * literal -> translation key. A `Map` rather than an object so a literal such as
 * `constructor` or `toString` cannot hit a prototype member.
 */
const REST_ERROR_KEYS: ReadonlyMap<string, string> = new Map(
	REST_ERROR_LITERALS.map(({ literal, key }) => [literal, key])
);

/**
 * Translation key for a REST error message, or `undefined` when the message is
 * not one of the handlers' own literals.
 *
 * Exact equality after trimming only, by design.
 */
export function restErrorKey(message: string): string | undefined {
	return REST_ERROR_KEYS.get(message.trim());
}

/**
 * Translate a REST error message, or return it untouched.
 *
 * Falls back to the RPC literal map on a miss: `validate_bearer` answers a denied
 * request with `{"error": reason.message()}`, and `AccessDenied::message()`
 * returns RPC-surface literals (`Permission denied`, `Password change required`,
 * …). Those already have drift-tracked keys in `engineMessages.ts`, so duplicating
 * them here would be two translations for one Rust string.
 *
 * Unmapped input is returned as the SAME string value.
 */
export function translateRestMessage(message: string): string {
	const key = restErrorKey(message) ?? engineErrorKey(message);
	return key === undefined ? message : i18n.t(key);
}

/**
 * The error text inside an HTTP response body, or `undefined` when the body
 * carries none.
 *
 * Handles both shapes the engine emits:
 *
 *   - `{"error": "Not found"}`                        (every `/api/*` handler)
 *   - `{"error": {"code": -32603, "message": "…"}}`    (`/api/v1` gateway)
 *
 * A bare string is accepted as well, so a caller that already pulled the value
 * out of the body can pass it straight in.
 *
 * Returning `undefined` rather than a string is what lets a call site keep its
 * existing shape: `data.error || res.statusText` becomes
 * `translateRestError(data) || res.statusText` and behaves identically when the
 * body has no `error` field — it falls through to the fallback instead of
 * rendering the word "undefined".
 */
export function restErrorMessage(payload: unknown): string | undefined {
	if (typeof payload === 'string') return payload;
	if (typeof payload !== 'object' || payload === null) return undefined;
	const field = (payload as { error?: unknown }).error;
	if (typeof field === 'string') return field;
	if (typeof field === 'object' && field !== null) {
		const nested = (field as { message?: unknown }).message;
		if (typeof nested === 'string') return nested;
	}
	return undefined;
}

/**
 * Translate an HTTP error body (or an already-extracted message).
 *
 * This is the helper every `fetch` error path uses:
 *
 *     const body = await res.json().catch(() => ({}));
 *     alert(translateRestError(body) || i18n.t('files.err.createDir'));
 *
 * Returns `undefined` when there is nothing to show, so `||` keeps the caller's
 * own fallback in charge.
 */
export function translateRestError(payload: unknown): string | undefined {
	const message = restErrorMessage(payload);
	return message === undefined ? undefined : translateRestMessage(message);
}
