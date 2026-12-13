/**
 * Engine-emitted error literals — the ONLY place the WebUI translates text that
 * came from the Rust engine.
 *
 * Why this exists
 * ---------------
 * A JSON-RPC error is `{ code, message }`. The code is coarse (`InternalError`
 * covers dozens of unrelated failures), so the only usable key is the message
 * itself — and the message is free-form English. A Chinese operator in an
 * otherwise fully Chinese UI therefore reads "Permission denied" and "no such
 * filesystem".
 *
 * The rule this module implements, and the reason it is a map instead of a
 * translator:
 *
 *   1. The engine's own message literals are a FINITE, KNOWN set, so they can be
 *      translated exactly.
 *   2. Everything else in `message` is data — user-supplied names, paths,
 *      command output, a future message this map has not learned yet. Guessing
 *      at it ("looks like a sentence, translate it") would corrupt user data.
 *      So an unmapped message is returned untouched, byte for byte.
 *
 * Matching is EXACT EQUALITY after trimming. No regexes, no substring scans, no
 * case folding, no "ends with". A message with a dynamic tail
 * (`filesystem not found: tank`) is a different string from any literal here and
 * must not match: the tail is the operator's own data.
 *
 * Drift
 * -----
 * `engineMessages.test.ts` reads every Rust source file under `engine/` and fails
 * if a literal listed here is no longer present, naming the literal. Rewording a
 * message in Rust without updating this file (or vice versa) breaks the test
 * instead of silently regressing the UI to English.
 */

import { i18n } from './i18n.svelte';

export interface EngineErrorLiteral {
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
 * Every error message the engine can emit verbatim, i.e. every error string it
 * builds itself with no interpolation. Interpolated messages are deliberately
 * absent: their text is not stable, so they cannot be keyed exactly.
 *
 * Ordered alphabetically by literal; `catalogs/errors.ts` uses the same order.
 * The duplication is intentional — the catalog is translations, this file is the
 * drift-tracked literal set.
 */
export const ENGINE_ERROR_LITERALS: readonly EngineErrorLiteral[] = [
	{ literal: '`ip monitor` has no stdout', key: 'errors.engine.ipMonitorNoStdout' },
	{ literal: 'A file principal is required', key: 'errors.engine.filePrincipalRequired' },
	{ literal: 'a guest-tools rebuild is already running', key: 'errors.engine.guestToolsRebuildRunning' },
	{
		literal: 'a Time Machine share must be authenticated and writable (not guest, not read-only)',
		key: 'errors.engine.timeMachineSharePolicy'
	},
	{ literal: 'access denied', key: 'errors.engine.accessDenied' },
	{
		literal: 'account temporarily locked due to too many failed attempts',
		key: 'errors.engine.accountLockedTooManyAttempts'
	},
	{ literal: 'admin only', key: 'errors.engine.adminOnly' },
	{ literal: 'alert is no longer active', key: 'errors.engine.alertNoLongerActive' },
	{ literal: 'already joined to a domain', key: 'errors.engine.alreadyJoinedToDomain' },
	{ literal: 'an identical custom rule already exists', key: 'errors.engine.identicalCustomRuleExists' },
	{ literal: 'An interactive session is required', key: 'errors.engine.interactiveSessionRequired' },
	{ literal: 'apps runtime is already enabled', key: 'errors.engine.appsRuntimeAlreadyEnabled' },
	{ literal: 'apps runtime is not enabled', key: 'errors.engine.appsRuntimeNotEnabled' },
	{ literal: 'Auth key is required', key: 'errors.engine.authKeyRequired' },
	{
		literal: 'block_filesystem is only valid for block subvolumes',
		key: 'errors.engine.blockFilesystemOnlyForBlockSubvolumes'
	},
	{ literal: 'Bridge name is required', key: 'errors.engine.bridgeNameRequired' },
	{ literal: 'Caddy admin and engine API ports are reserved', key: 'errors.engine.caddyPortsReserved' },
	{
		literal: 'Caddy configuration changed concurrently; retry the port change',
		key: 'errors.engine.caddyConfigChangedConcurrently'
	},
	{
		literal: 'Caddy did not return an ETag; refusing unsafe concurrent configuration replacement',
		key: 'errors.engine.caddyMissingEtag'
	},
	{ literal: 'Caddy has no HTTP servers', key: 'errors.engine.caddyNoHttpServers' },
	{ literal: 'Caddy redirect server name is already in use', key: 'errors.engine.caddyRedirectNameInUse' },
	{
		literal: 'can only complete from PostEnrollment phase',
		key: 'errors.engine.secureBootPostEnrollmentRequired'
	},
	{ literal: 'cannot mix named and numeric weekdays', key: 'errors.engine.weekdayMixedNamedAndNumeric' },
	{ literal: 'compose file has no `services:` map', key: 'errors.engine.composeFileNoServicesMap' },
	{
		literal: 'Confirm or roll back the pending WebUI port change first',
		key: 'errors.engine.webuiPortChangePending'
	},
	{ literal: 'connection closed', key: 'errors.engine.connectionClosed' },
	{ literal: 'Could not clear retained diagnostics', key: 'errors.engine.diagnosticsClearFailed' },
	{ literal: 'could not determine PID', key: 'errors.engine.pidNotDetermined' },
	{
		literal: 'Could not save diagnostic capture configuration',
		key: 'errors.engine.diagnosticsCaptureSaveFailed'
	},
	{ literal: 'credential not found', key: 'errors.engine.credentialNotFound' },
	{
		literal: "destination is not empty — enable 'overwrite existing files' to restore into it",
		key: 'errors.engine.destinationNotEmpty'
	},
	{ literal: 'destination must be an absolute path', key: 'errors.engine.destinationMustBeAbsolute' },
	{
		literal: 'destination must be inside an ATNAS filesystem under /fs',
		key: 'errors.engine.destinationOutsideManagedFilesystem'
	},
	{ literal: 'DHCP relay bridge subnets must not overlap', key: 'errors.engine.dhcpRelaySubnetsOverlap' },
	{
		literal: 'DHCP relay routing requires IPv4 forwarding to be enabled',
		key: 'errors.engine.dhcpRelayNeedsIpv4Forwarding'
	},
	{
		literal: 'disk_type applies only to disk temperature rules',
		key: 'errors.engine.diskTypeOnlyForTemperatureRules'
	},
	{ literal: 'enabled must be a boolean', key: 'errors.engine.enabledMustBeBoolean' },
	{ literal: 'Expected a single SSH public key line', key: 'errors.engine.sshPublicKeySingleLineExpected' },
	{ literal: 'failed to determine system memory page size', key: 'errors.engine.memoryPageSizeUndetermined' },
	{ literal: 'Failed to parse JSON-RPC request', key: 'errors.engine.parseFailed' },
	{ literal: 'failed to read all current load averages', key: 'errors.engine.loadAveragesUnreadable' },
	{ literal: 'files portal domain contains an empty label', key: 'errors.engine.filesPortalDomainEmptyLabel' },
	{ literal: 'files portal domain must be a fully-qualified hostname', key: 'errors.engine.filesPortalDomainNotFqdn' },
	{ literal: 'files portal domain must contain ASCII characters only', key: 'errors.engine.filesPortalDomainNonAscii' },
	{ literal: 'files portal domain must differ from the main TLS domain', key: 'errors.engine.filesPortalDomainSameAsTls' },
	{ literal: 'files portal domain must not be empty', key: 'errors.engine.filesPortalDomainEmpty' },
	{ literal: 'files portal domain requires ACME to be enabled', key: 'errors.engine.filesPortalDomainRequiresAcme' },
	{ literal: 'filesystem not mounted', key: 'errors.engine.filesystemNotMounted' },
	{ literal: 'forbidden', key: 'errors.engine.forbidden' },
	{ literal: 'host shim requires a shim_ip', key: 'errors.engine.hostShimShimIpRequired' },
	{ literal: 'host shim requires the network to have a subnet', key: 'errors.engine.hostShimSubnetRequired' },
	{ literal: 'HTTP and HTTPS ports must differ', key: 'errors.engine.httpHttpsPortsMustDiffer' },
	{ literal: 'image has no parent directory', key: 'errors.engine.imageWithoutParentDirectory' },
	{
		literal: "image name doesn't end with the declared compression suffix",
		key: 'errors.engine.imageNameSuffixMismatch'
	},
	{ literal: 'invalid IPv4 prefix', key: 'errors.engine.invalidIpv4Prefix' },
	{ literal: 'invalid path component', key: 'errors.engine.invalidPathComponent' },
	{ literal: 'invalid snapshot path', key: 'errors.engine.invalidSnapshotPath' },
	{ literal: 'invalid state cookie or expired', key: 'errors.engine.invalidStateCookie' },
	{ literal: 'invalid token', key: 'errors.engine.invalidToken' },
	{ literal: 'invalid username or password', key: 'errors.engine.invalidCredentials' },
	{ literal: 'KVM not available: /dev/kvm not found', key: 'errors.engine.kvmUnavailable' },
	{ literal: 'label is empty', key: 'errors.engine.labelEmpty' },
	{ literal: 'label is required', key: 'errors.engine.labelRequired' },
	{ literal: 'label must be ≤ 64 characters', key: 'errors.engine.labelTooLong' },
	{ literal: 'label must not contain control characters', key: 'errors.engine.labelControlCharacters' },
	{
		literal: 'login denied: no role mapping matched and no default role configured',
		key: 'errors.engine.oidcLoginDeniedNoRoleMapping'
	},
	{ literal: 'macvlan name and parent are required', key: 'errors.engine.macvlanNameAndParentRequired' },
	{ literal: 'macvlan network has no parent', key: 'errors.engine.macvlanWithoutParent' },
	{ literal: 'manifest list entry missing digest', key: 'errors.engine.manifestEntryMissingDigest' },
	{ literal: 'manifest list is empty', key: 'errors.engine.manifestListEmpty' },
	{ literal: 'minimum memory value is too large', key: 'errors.engine.minimumMemoryTooLarge' },
	{
		literal: 'minimum memory value is too large for watchdog',
		key: 'errors.engine.minimumMemoryTooLargeForWatchdog'
	},
	{ literal: 'missing ID token in response', key: 'errors.engine.oidcMissingIdToken' },
	{ literal: 'missing params', key: 'errors.engine.missingParams' },
	{
		literal: 'New HTTPS listener failed its health check',
		key: 'errors.engine.webuiNewListenerHealthCheckFailed'
	},
	{ literal: 'NFS lease time cannot be changed while clients hold active leases. Disconnect all NFS clients first.', key: 'errors.engine.nfsLeaseTimeLocked' },
	{ literal: 'nfs_grace_time must be > 0', key: 'errors.engine.nfsGraceTimeMustBePositive' },
	{ literal: 'nfs_lease_time must be > 0', key: 'errors.engine.nfsLeaseTimeMustBePositive' },
	{ literal: 'nfs_threads must be > 0', key: 'errors.engine.nfsThreadsMustBePositive' },
	{ literal: 'no block subvolumes found for this VM', key: 'errors.engine.noBlockSubvolumesForVm' },
	{ literal: 'no config digest in manifest', key: 'errors.engine.manifestMissingConfigDigest' },
	{ literal: 'no devices specified', key: 'errors.engine.noDevicesSpecified' },
	{ literal: 'no paths supplied', key: 'errors.engine.noPathsSupplied' },
	{ literal: 'No pending WebUI port change', key: 'errors.engine.webuiNoPendingPortChange' },
	{
		literal: 'not a snapshot path (expected <filesystem>/<subvol>@<snap>/…)',
		key: 'errors.engine.notASnapshotPath'
	},
	{ literal: 'not found', key: 'errors.engine.notFound' },
	{ literal: 'not joined to a domain', key: 'errors.engine.notJoinedToDomain' },
	{ literal: 'OIDC is not enabled', key: 'errors.engine.oidcNotEnabled' },
	{ literal: 'Password change required', key: 'errors.engine.passwordChangeRequired' },
	{ literal: 'password must be at least 8 characters', key: 'errors.engine.passwordTooShort' },
	{ literal: 'password verification is busy', key: 'errors.engine.passwordVerificationBusy' },
	{ literal: 'Permission denied', key: 'errors.engine.permissionDenied' },
	{ literal: 'port must be ≥ 1', key: 'errors.engine.portMustBePositive' },
	{ literal: 'Ports must be between 1 and 65535', key: 'errors.engine.portsOutOfRange' },
	{ literal: 'qemu-img info: missing virtual-size', key: 'errors.engine.qemuImgMissingVirtualSize' },
	{ literal: 'qemu-img stdout missing', key: 'errors.engine.qemuImgNoStdout' },
	{ literal: 'range start must be ≤ range end', key: 'errors.engine.rangeStartAfterRangeEnd' },
	{
		literal:
			'RDMA transport is disabled on this box — enable RDMA on the Sharing page first (requires an RDMA-capable NIC)',
		key: 'errors.engine.rdmaTransportDisabled'
	},
	{ literal: 'relay bridge address needs an IPv4 prefix', key: 'errors.engine.dhcpRelayAddressNeedsPrefix' },
	{ literal: 'relay bridge needs a usable unicast host address', key: 'errors.engine.dhcpRelayNeedsUnicastHost' },
	{ literal: 'relay bridge prefix must be between 1 and 30', key: 'errors.engine.dhcpRelayPrefixOutOfRange' },
	{ literal: 'remote_host is required when mode = remote', key: 'errors.engine.nutRemoteHostRequired' },
	{ literal: 'rule ID already exists', key: 'errors.engine.alertRuleIdExists' },
	{ literal: 'rule not found', key: 'errors.engine.alertRuleNotFound' },
	{ literal: 'saveconfig has no storage_objects array', key: 'errors.engine.iscsiSaveconfigNoStorageObjects' },
	{ literal: 'saveconfig has no targets array', key: 'errors.engine.iscsiSaveconfigNoTargets' },
	{ literal: 'saveconfig target has no wwn', key: 'errors.engine.iscsiSaveconfigTargetNoWwn' },
	{ literal: 'Scoped credentials cannot access this endpoint', key: 'errors.engine.scopedCredentialForbidden' },
	{
		literal: 'selected device is not a managed block subvolume',
		key: 'errors.engine.selectedDeviceNotBlockSubvolume'
	},
	{ literal: 'shutdown_on_battery_percent must be 0-100', key: 'errors.engine.nutShutdownPercentOutOfRange' },
	{ literal: 'SMART poll interval must be 1-1440 minutes', key: 'errors.engine.smartPollIntervalOutOfRange' },
	{ literal: 'source is not inside a snapshot', key: 'errors.engine.sourceNotInSnapshot' },
	{ literal: 'stop the VM before cloning', key: 'errors.engine.vmMustBeStoppedBeforeClone' },
	{ literal: 'subdomain must not be empty', key: 'errors.engine.subdomainEmpty' },
	{ literal: 'systemctl returned incomplete watchdog service state', key: 'errors.engine.watchdogStateIncomplete' },
	{
		literal: 'tailscale up returned success but connection not established — check your auth key',
		key: 'errors.engine.tailscaleNotConnected'
	},
	{ literal: 'tailscale up timed out after 30s — check your auth key', key: 'errors.engine.tailscaleTimedOut' },
	{
		literal: 'target filesystem does not exist (expected a mounted filesystem under /fs)',
		key: 'errors.engine.targetFilesystemMissing'
	},
	{ literal: 'The same backing disk cannot be attached twice to one VM', key: 'errors.engine.duplicateBackingDisk' },
	{ literal: 'this box is already hosting a domain — demote it first', key: 'errors.engine.domainAlreadyHosted' },
	{ literal: 'this box is not hosting a domain', key: 'errors.engine.domainNotHosted' },
	{ literal: 'token has expired', key: 'errors.engine.tokenExpired' },
	{ literal: 'too many paths supplied', key: 'errors.engine.tooManyPaths' },
	{ literal: 'TPM2 not available on this host (/dev/tpmrm0 missing)', key: 'errors.engine.tpm2Unavailable' },
	{ literal: 'Unknown or expired WebUI port transaction', key: 'errors.engine.webuiPortTransactionUnknown' },
	{ literal: 'unscoped Admin session required', key: 'errors.engine.unscopedAdminSessionRequired' },
	{ literal: 'Unsupported Caddy listener address', key: 'errors.engine.unsupportedCaddyListener' },
	{ literal: 'update already in progress', key: 'errors.engine.updateInProgress' },
	{ literal: 'ups_name cannot be empty', key: 'errors.engine.nutUpsNameEmpty' },
	{ literal: 'user already exists', key: 'errors.engine.userAlreadyExists' },
	{ literal: 'user has no registered security keys', key: 'errors.engine.userHasNoSecurityKeys' },
	{ literal: 'user not found', key: 'errors.engine.userNotFound' },
	{ literal: 'vm_dirty_background_ratio must be 0-100', key: 'errors.engine.vmDirtyBackgroundRatioOutOfRange' },
	{ literal: 'vm_dirty_ratio must be 0-100', key: 'errors.engine.vmDirtyRatioOutOfRange' },
	{ literal: 'volsize is required for block subvolumes', key: 'errors.engine.volsizeRequiredForBlockSubvolumes' },
	{ literal: 'watchdog service exited after restart', key: 'errors.engine.watchdogServiceExited' },
	{ literal: 'WebUI firewall rule is not initialized', key: 'errors.engine.webuiFirewallRuleUninitialized' },
	{
		literal: 'WebUI listener startup recovery has not completed',
		key: 'errors.engine.webuiListenerRecoveryIncomplete'
	},
	{
		literal: 'WebUI listeners are being recovered; cannot confirm',
		key: 'errors.engine.webuiListenersRecovering'
	},
	{
		literal: 'WebUI port transaction expired during health check',
		key: 'errors.engine.webuiPortTransactionExpired'
	},
	{ literal: 'WebUI TLS server has no listener addresses', key: 'errors.engine.webuiTlsNoListenerAddresses' },
	{ literal: 'weekday field selects no days', key: 'errors.engine.weekdaySelectsNoDays' }
];

/**
 * literal -> translation key. Built once at module load; a `Map` rather than an
 * object so a literal such as `constructor` or `toString` cannot hit a prototype
 * member.
 */
const ENGINE_ERROR_KEYS: ReadonlyMap<string, string> = new Map(
	ENGINE_ERROR_LITERALS.map(({ literal, key }) => [literal, key])
);

/**
 * Translation key for an engine message, or `undefined` when the message is not
 * one of the engine's own literals.
 *
 * Exact equality after trimming, by design: the only thing allowed to vary is
 * surrounding whitespace. Anything cleverer would start matching operator data.
 */
export function engineErrorKey(message: string): string | undefined {
	return ENGINE_ERROR_KEYS.get(message.trim());
}

/**
 * Translate an engine message, or return it untouched.
 *
 * Unmapped input is returned as the SAME string value (byte-identical to the old
 * behaviour), which is what makes "this is data, not text" the default.
 */
export function translateEngineMessage(message: string): string {
	const key = engineErrorKey(message);
	return key === undefined ? message : i18n.t(key);
}

/**
 * Translate the message inside a JSON-RPC error object, leaving every other field
 * (`code`, `data`, `outcomeUnknown`) alone.
 *
 * Returns the original object when nothing matched, so the only behaviour that
 * changes is the text of messages this map actually knows.
 *
 * `Error` instances are left alone on purpose: the RPC layer rejects with plain
 * JSON objects, so an `Error` here was synthesized by the client itself (network
 * failure, timeout) and never carries engine text. Rebuilding one through a
 * spread would also drop its prototype.
 */
export function translateRpcError(error: unknown): unknown {
	if (typeof error !== 'object' || error === null || error instanceof Error) return error;
	const message = (error as { message?: unknown }).message;
	if (typeof message !== 'string') return error;
	const translated = translateEngineMessage(message);
	if (translated === message) return error;
	return { ...(error as Record<string, unknown>), message: translated };
}
