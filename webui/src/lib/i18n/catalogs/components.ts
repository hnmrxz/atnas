import type { Catalog } from './types';

/**
 * Strings owned by shared components rather than by a page: pickers, dialogs and
 * other widgets that are reused across domains and therefore belong to none of
 * them.
 *
 * `components.listenAddress.interfaceOption` is also emitted by
 * `lib/network.ts`'s `listenAddressOptions()` — the dropdown labels belong to
 * the picker even though the list is derived in the library. Only the label
 * text is translated there; `key`, `addr` and `family` stay verbatim because
 * the picker sends `addr` to the engine.
 */
export const en: Catalog = {
	// ── components/ListenAddressPicker.svelte + lib/network.ts › listenAddressOptions() ──
	'components.listenAddress.label': 'Listen Address',
	'components.listenAddress.custom': 'Custom address…',
	'components.listenAddress.family': 'Family',
	'components.listenAddress.address': 'Address',
	// The sentence wraps a <code> element, so the translatable text is split
	// around it rather than interpolated into an HTML string. The family suffix
	// carries its own leading space/parenthesis: Chinese wants a full-width
	// parenthesis with no preceding space, English wants a space before "(".
	'components.listenAddress.listeningOn': 'Listening on',
	'components.listenAddress.listeningOnFamily': ' ({family})',
	'components.listenAddress.noInterfaces':
		'No live interface addresses detected — fall back to a custom address below.',
	'components.listenAddress.wildcardV4': 'All IPv4 interfaces (0.0.0.0)',
	'components.listenAddress.wildcardV6': 'All IPv6 interfaces (::)',
	'components.listenAddress.interfaceOption': '{name} — {addr}',

	// ── components/PathPicker.svelte ──
	'components.pathPicker.title': 'Pick host path',
	'components.pathPicker.up': 'Up',
	'components.pathPicker.newFolder': 'New folder',
	'components.pathPicker.newSubvolume': 'New subvolume',
	'components.pathPicker.newFolderName': 'New folder name',
	'components.pathPicker.newSubvolumeName': 'New subvolume name',
	'components.pathPicker.loading': 'Loading…',
	'components.pathPicker.noSubfolders': 'No subfolders here.',
	'components.pathPicker.pickFolderHint': 'Pick a folder under /fs',
	'components.pathPicker.useThisPath': 'Use this path',
	'components.pathPicker.folderNameNoSlashes': 'Folder name cannot contain slashes.',
	'components.pathPicker.subvolumeNameNoSlashes': 'Subvolume name cannot contain slashes.',
	'components.pathPicker.mkdirFailed': 'Failed to create folder',
	'components.pathPicker.subvolumeCreated': 'Subvolume {name} created',
	// The unsaved-changes question the picker asks when a name is typed but not
	// created (see `lib/unsaved-guard.svelte.ts`). The shared copy below is the
	// default; these two say what is actually pending.
	'components.pathPicker.discardTitle': 'Discard the typed name?',
	'components.pathPicker.discardMessage':
		'A new folder or subvolume name is typed but has not been created. Closing the picker now discards it.',

	// ── lib/unsaved-guard.svelte.ts ──
	// Default copy for the guard's confirm prompt. A surface may override any of
	// these; they exist so a surface that does not is still fully translated.
	'components.unsaved.title': 'Unsaved changes',
	'components.unsaved.message': 'Closing now discards the changes you have not saved.',
	'components.unsaved.discard': 'Discard changes',
	'components.unsaved.keepEditing': 'Keep editing',

	// ── components/io-chart.svelte ──
	// The chart's screen-reader summary is assembled from these pieces: the
	// labels come from the caller (already localized), the connectives and the
	// units of speech are here. {from}/{to} are formatted stamps, {latest} and
	// {peak} are already-formatted values.
	'components.ioChart.collecting': 'Collecting data...',
	'components.ioChart.subjectSingle': '{inLabel} history',
	'components.ioChart.subjectPaired': '{inLabel} and {outLabel} history',
	'components.ioChart.summary': '{subject}. {count} samples from {from} to {to}. {values}{outgoing}',
	'components.ioChart.valueLine': '{inLabel} latest {latest}, peak {peak}',
	'components.ioChart.valueLineOut': '; {outLabel} latest {latest}, peak {peak}',

	// ── components/MediaPreview.svelte (via lib/media-preview-labels.ts) ──
	// Diagnostics panel: every visible word is here, every number is formatted
	// by the locale-aware helpers. Engine-supplied values (MIME type, container,
	// codec, track title, language tag, raw counters, engine error text) stay
	// verbatim on purpose: they are data, not copy.
	'components.mediaPreview.aria': 'Media preview',
	'components.mediaPreview.close': 'Close preview',
	'components.mediaPreview.playerAria': 'Media player',
	'components.mediaPreview.controlsAria': 'Playback controls',
	'components.mediaPreview.playVideoAria': 'Play video',
	'components.mediaPreview.resumeVideoAria': 'Resume video',
	'components.mediaPreview.pauseVideoAria': 'Pause video',
	'components.mediaPreview.cancelAudioBufferingAria': 'Cancel audio buffering',
	'components.mediaPreview.cancelBuffering': 'Cancel buffering',
	'components.mediaPreview.play': 'Play',
	'components.mediaPreview.pause': 'Pause',
	'components.mediaPreview.seekAria': 'Seek',
	'components.mediaPreview.speedAria': 'Playback speed',
	'components.mediaPreview.mute': 'Mute',
	'components.mediaPreview.unmute': 'Unmute',
	'components.mediaPreview.volumeAria': 'Volume',
	'components.mediaPreview.enterFullscreen': 'Enter fullscreen',
	'components.mediaPreview.exitFullscreen': 'Exit fullscreen',
	'components.mediaPreview.buffering': 'Buffering decoded audio before playback…',
	'components.mediaPreview.playbackFailed':
		'This browser could not play the file, or preview access ended. You can still try downloading it.',
	'components.mediaPreview.audioOptions': 'Audio options',
	'components.mediaPreview.audioState.native': 'Native audio',
	'components.mediaPreview.audioState.decoded': 'Decoded audio',
	'components.mediaPreview.audioState.loading': 'Loading decoder…',
	'components.mediaPreview.decodedTrackLabel': 'Decoded audio track',
	'components.mediaPreview.trackOption': 'Track {number} · {language} · {codec}',
	'components.mediaPreview.unknownLanguage': 'Unknown language',
	'components.mediaPreview.enableDecoded': 'Enable decoded sound',
	'components.mediaPreview.useNative': 'Use native audio',
	'components.mediaPreview.ac3Blurb':
		'AC-3 / E-AC-3 decoding runs on this device. Player mute and volume control either audio mode, including fullscreen. Stereo output, no Atmos passthrough. Video still requires native browser playback.',
	'components.mediaPreview.diagnosticsTitle': 'Decoded audio diagnostics',
	'components.mediaPreview.copyDiagnostics': 'Copy diagnostics',
	'components.mediaPreview.copied': 'Copied',
	'components.mediaPreview.copyFailed': 'Select the report below to copy it.',
	'components.mediaPreview.diagnosticsEmpty':
		'Enable decoded sound in Audio options to collect diagnostics.',
	'components.mediaPreview.countersNote':
		'Counters cover this decoded session, including startup and seeks. Queue gaps are scheduling estimates, not measured speaker underruns. Read/decode wait includes demuxing, network body reads and WASM decoding; HTTP timing measures headers only.',
	'components.mediaPreview.reportAria': 'Audio diagnostic report',
	'components.mediaPreview.fileProperties': 'File properties',
	'components.mediaPreview.file': 'File',
	'components.mediaPreview.size': 'Size',
	'components.mediaPreview.unavailable': 'Unavailable',
	'components.mediaPreview.container': 'Container',
	'components.mediaPreview.mimeType': 'MIME type',
	'components.mediaPreview.duration': 'Duration',
	'components.mediaPreview.durationSeconds': '{seconds} seconds',
	'components.mediaPreview.durationMissing': 'Not present in metadata',
	'components.mediaPreview.nativeSupportLabel': 'Native container support',
	'components.mediaPreview.track.audio': 'Audio',
	'components.mediaPreview.track.video': 'Video',
	'components.mediaPreview.track.heading': '{kind} track {number}',
	'components.mediaPreview.track.default': 'Default',
	'components.mediaPreview.codec': 'Codec',
	'components.mediaPreview.unrecognized': 'Unrecognized',
	'components.mediaPreview.codecIdentifier': 'Codec identifier',
	'components.mediaPreview.title': 'Title',
	'components.mediaPreview.language': 'Language',
	'components.mediaPreview.dimensions': 'Dimensions',
	'components.mediaPreview.channels': 'Channels',
	'components.mediaPreview.sampleRate': 'Sample rate',
	'components.mediaPreview.bitrate': 'Metadata bitrate',
	'components.mediaPreview.decoding': 'Mediabunny decoding',
	'components.mediaPreview.ac3TrackNote':
		'Native playback may show video without sound. Use Enable decoded sound to try the optional AC-3 / E-AC-3 WASM decoder.',
	'components.mediaPreview.dtsTrackNote':
		'No optional DTS decoder is included. Native playback may show video without sound.',
	'components.mediaPreview.tracksTruncated':
		'Showing the first {shown} of {total} audio/video tracks.',
	'components.mediaPreview.noAudioTrack': 'No audio track found in the container.',
	'components.mediaPreview.containerSupportNote':
		'Container support is only a browser capability hint. Mediabunny decoding and native player support are separate; these checks do not confirm which audio track the native player selected.',
	'components.mediaPreview.seeking':
		'Seeking… The browser may need to fetch an index and decode from an earlier keyframe.',
	'components.mediaPreview.inspecting': 'Inspecting media with Mediabunny…',
	'components.mediaPreview.metadataRead': 'File properties read from container metadata.',
	'components.mediaPreview.metadataUnavailable': 'Media metadata unavailable.',
	'components.mediaPreview.inspectionUnavailable': 'Media inspection unavailable.',
	'components.mediaPreview.nativeSupport.probably': 'Probably',
	'components.mediaPreview.nativeSupport.maybe': 'Maybe',
	'components.mediaPreview.nativeSupport.notAdvertised': 'Not advertised by this browser',
	'components.mediaPreview.nativeSupport.notChecked': 'Not checked',
	'components.mediaPreview.decoder.active': 'Active (WASM decoder)',
	'components.mediaPreview.decoder.loaded': 'Optional WASM decoder loaded',
	'components.mediaPreview.decoder.available': 'Available',
	'components.mediaPreview.decoder.notLoaded': 'Optional WASM decoder not loaded',
	'components.mediaPreview.decoder.unknown': 'Unknown',
	'components.mediaPreview.decoder.unavailable': 'Unavailable to Mediabunny',
	'components.mediaPreview.error.audioStart': 'Audio could not start.',
	'components.mediaPreview.error.decode': 'Audio decoding failed.',
	'components.mediaPreview.error.trackDecode': 'The selected AC-3/E-AC-3 track could not be decoded.',
	'components.mediaPreview.error.expired': 'Preview access expired or this file is unavailable.',
	'components.mediaPreview.error.size': 'Media size is unavailable.',
	'components.mediaPreview.error.budget': 'Media inspection exceeded the prototype read budget.',
	'components.mediaPreview.error.range': 'Media range access failed or the share expired.',
	'components.mediaPreview.error.changed': 'Media changed while reading.',
	'components.mediaPreview.notPlaying': 'Not playing',
	'components.mediaPreview.unknown': 'Unknown',
	// Diagnostics rows. The label is copy; the value template carries the
	// already-formatted numbers and keeps `ms`/`Hz` Latin in both languages.
	'components.mediaPreview.diag.status': 'Status / context',
	'components.mediaPreview.diag.statusValue': '{status} / {context}',
	'components.mediaPreview.diag.pcmRate': 'PCM / context rate',
	'components.mediaPreview.diag.pcmRateValue': '{pcm} / {context} Hz · {channels} channels',
	'components.mediaPreview.diag.batch': 'PCM batch target / average',
	'components.mediaPreview.diag.batchValue': '{target} / {average} ms',
	'components.mediaPreview.diag.lookAhead': 'Look-ahead / prebuffer target',
	'components.mediaPreview.diag.lookAheadValue': '{lookAhead} / {prebuffer} ms of playback',
	'components.mediaPreview.diag.prebuffered': 'Prebuffered / decoder starts',
	'components.mediaPreview.diag.prebufferedValue': '{prebuffered} ms / {starts}',
	'components.mediaPreview.diag.drift': 'Video vs audio clock drift',
	'components.mediaPreview.diag.driftValue': '{drift} ms',
	'components.mediaPreview.diag.queued': 'Audio queued ahead',
	'components.mediaPreview.diag.queuedValue': '{queued} ms · {nodes} nodes',
	'components.mediaPreview.diag.decoded': 'Decoded frames / scheduled batches',
	'components.mediaPreview.diag.decodedValue': '{frames} / {batches}',
	'components.mediaPreview.diag.late': 'Late batches (above 5 ms) / worst',
	'components.mediaPreview.diag.lateValue': '{late} / {worst} ms',
	'components.mediaPreview.diag.trimmed': 'Trimmed late PCM / dropped batches',
	'components.mediaPreview.diag.trimmedValue': '{trimmed} ms / {dropped}',
	'components.mediaPreview.diag.gaps': 'Possible queue gaps / total',
	'components.mediaPreview.diag.gapsValue': '{gaps} / {total} ms',
	'components.mediaPreview.diag.discontinuities': 'Source discontinuities',
	'components.mediaPreview.diag.discontinuitiesValue': '{count}',
	'components.mediaPreview.diag.wait': 'Read/decode wait average / worst',
	'components.mediaPreview.diag.waitValue': '{average} / {worst} ms',
	'components.mediaPreview.diag.latency': 'Base / output latency',
	'components.mediaPreview.diag.latencyValue': '{base} / {output} ms',
	'components.mediaPreview.diag.http': 'HTTP requests / failures / cancelled',
	'components.mediaPreview.diag.httpValue': '{requests} / {failures} / {cancelled}',
	'components.mediaPreview.diag.headers': 'HTTP headers average / worst',
	'components.mediaPreview.diag.headersValue': '{average} / {worst} ms',

	// ── components/UnlockFsDialog.svelte ──
	'components.unlockFs.title': 'Unlock "{name}"',
	'components.unlockFs.description': 'Enter the passphrase to unlock this encrypted filesystem.',
	'components.unlockFs.passphrase': 'Passphrase',
	'components.unlockFs.unlock': 'Unlock',
	'components.unlockFs.unlocking': 'Unlocking…',
	'components.unlockFs.unlockedToast': 'Filesystem "{name}" unlocked',

	// ── components/ReconnectSpinner.svelte ──
	'components.reconnectSpinner.reconnecting': 'Reconnecting...',

	// ── components/AlertRuleEditor.svelte ──
	'components.alertRuleEditor.title': 'Edit Alert Rule',
	'components.alertRuleEditor.detail':
		'{metric} · {condition}. Metric and condition remain unchanged.',
	'components.alertRuleEditor.name': 'Name',
	'components.alertRuleEditor.threshold': 'Threshold{unit}',
	'components.alertRuleEditor.unitFahrenheit': ' (°F)',
	'components.alertRuleEditor.unitCelsius': ' (°C)',
	'components.alertRuleEditor.thresholdNote':
		'Stored in Celsius. This threshold applies to {scope}, not just one device.',
	'components.alertRuleEditor.scopeEveryDisk': 'every {type} disk',
	'components.alertRuleEditor.scopeAllDisks': 'all monitored disks',
	'components.alertRuleEditor.severity': 'Severity',
	'components.alertRuleEditor.severityWarning': 'Warning',
	'components.alertRuleEditor.severityCritical': 'Critical',
	'components.alertRuleEditor.saving': 'Saving...',
	'components.alertRuleEditor.saveChanges': 'Save changes',
	'components.alertRuleEditor.saveFailed': 'Could not save rule.',

	// ── components/BridgeCreator.svelte ──
	'components.bridgeCreator.title': 'Create Bridge Interface',
	'components.bridgeCreator.blurb':
		'A virtual switch for VMs to share the host\'s network. Members are optional — leave empty for a host-internal bridge that VMs attach to via veth pairs, or add a physical interface to bridge VMs onto the LAN.',
	'components.bridgeCreator.name': 'Name',
	'components.bridgeCreator.ipv4Config': 'IPv4 configuration',
	'components.bridgeCreator.inherit': 'Inherit from members (no IP when empty)',
	'components.bridgeCreator.static': 'Static address',
	'components.bridgeCreator.addressPrefix': 'IPv4 address / prefix',
	'components.bridgeCreator.gateway': 'Host default gateway (optional)',
	'components.bridgeCreator.gatewayHint':
		'Leave empty for an internal VM bridge. This is not the gateway advertised to guests.',
	'components.bridgeCreator.members': 'Members (optional)',
	'components.bridgeCreator.mtu': 'MTU (optional)',
	'components.bridgeCreator.mtuPlaceholder': 'default (1500), 9000 for jumbo frames',
	'components.bridgeCreator.inheritMacLabel': 'Don\'t inherit member MAC',
	'components.bridgeCreator.inheritMacHelp':
		'By default, the bridge adopts the primary member\'s MAC so DHCP keeps handing out the same lease across the enslave step. Check this to let NM/the kernel pick a random MAC instead — you\'ll likely get a new IP.',
	'components.bridgeCreator.mgmtTitle': 'Heads up — this bridges your management interface',
	'components.bridgeCreator.mgmtBodyLead': 'You\'re connected through ',
	'components.bridgeCreator.mgmtBodyTail':
		'. The bridge will adopt its IP and route. After applying, you\'ll have 30 seconds to keep the change before it auto-rolls back.',
	'components.bridgeCreator.mgmtMembersLead':
		'With multiple members, the bridge will use ',
	'components.bridgeCreator.mgmtMembersTail':
		'\'s MAC (the management interface, preferred when it\'s a member). The other members keep their own MACs as bridge slaves — they\'re L2-only inside the bridge.',
	'components.bridgeCreator.mgmtWarnMac':
		'⚠ "Don\'t inherit member MAC" is checked. Your DHCP server will treat the bridge as a new client and is very likely to hand out a different IP — your session will land on the new IP and you\'ll need to reconnect there to confirm before the 30-second rollback fires.',
	'components.bridgeCreator.creating': 'Creating…',
	'components.bridgeCreator.create': 'Create Bridge',
	'components.bridgeCreator.createdToast': 'Bridge {name} created',

	// ── components/DhcpRelayEditor.svelte ──
	'components.dhcpRelay.enable': 'Relay guest DHCP to an upstream server',
	'components.dhcpRelay.serverLabel': 'DHCP server IPv4 address',
	'components.dhcpRelay.upstreamLabel': 'Upstream interface',
	'components.dhcpRelay.selectInterface': 'Select interface',
	'components.dhcpRelay.note':
		'Requires a memberless bridge with one static IPv4 address and no host default gateway. Configure the guest DHCP pool, gateway, DNS, and a route back through ATNAS on your upstream router. ATNAS does not add NAT or security isolation.',

	// ── navigation sidebars (ClassicSidebarNav / IconSidebarNav / LauncherSidebarNav) ──
	// The entry labels themselves come from `navigation.ts`; only the
	// accessible names and the launcher subtitles are copy.
	'components.nav.primary': 'Primary navigation',
	'components.nav.searchResults': 'Navigation search results',
	'components.nav.backToCategories': 'Back to categories',
	'components.nav.backToCategoriesAria': 'Back to navigation categories',
	'components.nav.back': 'Back',
	'components.nav.openCategory': 'Open {label}',
	'components.launcher.start': 'Start',
	'components.launcher.browse': 'Browse categories and pages',
	'components.launcher.returnToCategory': 'Return to category',
	'components.launcher.openCategory': 'Open {label} category',

	// ── components/MaintenanceReboot.svelte ──
	'components.maintenanceReboot.title': 'Rebooting into storage maintenance',
	'components.maintenanceReboot.statusLine':
		'{state} This page will open the maintenance landing page when it is available.',
	'components.maintenanceReboot.waiting': 'Waiting for the NAS to return…',
	'components.maintenanceReboot.requested': 'Maintenance reboot requested.',
	'components.maintenanceReboot.offline':
		'Data pools and consumers stay offline. No repairs run automatically. The landing page will check SSH readiness and show connection instructions.',
	'components.maintenanceReboot.unreachable':
		'If the page cannot be reached, use your existing SSH access or the console. You may need to accept a certificate warning if the usual certificate is unavailable.',
	'components.maintenanceReboot.manualLink': 'Check the maintenance page manually',
	'components.maintenanceReboot.exitHint': 'To exit over SSH or the console:',

	// ── components/PerformanceDiagnostics.svelte ──
	'components.performanceDiagnostics.title': 'Performance diagnostics',
	'components.performanceDiagnostics.intro':
		'Bounded timing history stays on this NAS and in this browser. Detailed capture adds subprocess and filesystem-stage timings for 15 minutes. No additional filesystem scans or automatic uploads.',
	'components.performanceDiagnostics.privacyIntro':
		'Reports exclude raw logs, paths, filenames, credentials, usernames, addresses, serial numbers, and command arguments/output. Bucketed system and pool sizes still reveal some workload characteristics. Review before sharing.',
	'components.performanceDiagnostics.rebootIntro':
		'Opt-in reboot capture writes a checkpoint to the OS disk every 5 seconds for 30 minutes, retaining at most 3 engine sessions for 24 hours. It captures engine boot phases, not firmware/kernel boot or maintenance mode. Sudden interruption may lose the last interval. Stop capture retains history; Clear history stops capture and deletes it.',
	'components.performanceDiagnostics.stopDetailed': 'Stop detailed capture',
	'components.performanceDiagnostics.startDetailed': 'Capture details for 15 minutes',
	'components.performanceDiagnostics.stopReboot': 'Stop reboot capture',
	'components.performanceDiagnostics.startReboot': 'Capture across reboot for 30 minutes',
	'components.performanceDiagnostics.previewReport': 'Preview report',
	'components.performanceDiagnostics.clearHistory': 'Clear history',
	'components.performanceDiagnostics.collectFailed':
		'Could not collect diagnostics. Try again when the engine is responsive.',
	'components.performanceDiagnostics.summary':
		'{backends} backend timings; {browser} browser timings; {dropped} evicted records. Detailed capture {state} at preview time.',
	'components.performanceDiagnostics.sessions':
		'{sessions} previous engine sessions retained. Reboot capture {state} at preview time.',
	'components.performanceDiagnostics.active': 'active',
	'components.performanceDiagnostics.inactive': 'inactive',
	'components.performanceDiagnostics.checkpointFailed':
		'The last OS-disk checkpoint failed. Retained history may be incomplete after restart.',
	'components.performanceDiagnostics.tableOperation': 'Operation / stage',
	'components.performanceDiagnostics.tableCount': 'Count',
	'components.performanceDiagnostics.tableTotal': 'Total ms',
	'components.performanceDiagnostics.tableMax': 'Max ms',
	'components.performanceDiagnostics.tableP95': 'p95 ms',
	'components.performanceDiagnostics.stageNote':
		'Stage totals overlap with backend totals; do not add them together. A browser timeout does not cancel server work. Late responses are included when this browser receives them.',
	'components.performanceDiagnostics.reviewReport': 'Review complete report',
	'components.performanceDiagnostics.download': 'Download reviewed JSON report',
	'components.performanceDiagnostics.privacyNote':
		'Nothing is sent to ATNAS developers. Attach this file yourself if you choose to share it. Browser history is lost on reload. Engine history survives restart only when reboot capture is enabled.',

	// ── components/UnavailableVmDisks.svelte ──
	'components.unavailableVmDisks.summary': 'Unavailable disks',
	'components.unavailableVmDisks.blurb':
		'These disks are reserved by another workload and cannot be attached. Expand a disk to see its volume and usage details.',
	'components.unavailableVmDisks.volume': 'Volume',
	'components.unavailableVmDisks.device': 'Device',
	'components.unavailableVmDisks.usedBy': 'Used by',

	// ── components/WebuiListeners.svelte ──
	'components.webuiListeners.title': 'WebUI listening ports',
	'components.webuiListeners.intro':
		'HTTPS is required. HTTP only redirects to HTTPS; it can be disabled. Firewall source/interface restrictions remain in effect for IPv4 and IPv6.',
	'components.webuiListeners.confirmed': 'Confirmed: HTTPS {https}; HTTP {http}',
	'components.webuiListeners.disabledHttp': 'disabled',
	'components.webuiListeners.httpsLabel': 'HTTPS',
	'components.webuiListeners.httpsAria': 'WebUI HTTPS port',
	'components.webuiListeners.enableHttp': 'Enable HTTP redirect',
	'components.webuiListeners.httpLabel': 'HTTP',
	'components.webuiListeners.httpAria': 'WebUI HTTP redirect port',
	'components.webuiListeners.apply': 'Apply ports',
	'components.webuiListeners.rollbackHintLead': 'If applying disconnects this page, open ',
	'components.webuiListeners.rollbackHintTail': ' to confirm, or wait 30 seconds for rollback.',
	'components.webuiListeners.invalidPorts':
		'Choose distinct ports between 1 and 65535. Ports 2019 and 2137 are reserved.',
	'components.webuiListeners.pendingRollback':
		'Unconfirmed change: automatic rollback in {seconds} seconds.',
	'components.webuiListeners.openNewUrl': 'Open new HTTPS URL: {url}',
	'components.webuiListeners.confirmPorts': 'Confirm these ports',
	'components.webuiListeners.rollbackNow': 'Roll back now',
	'components.webuiListeners.confirmHint':
		'Confirm from the Settings page opened on the new HTTPS port. If it cannot be reached, wait for rollback.',
	'components.webuiListeners.unavailable':
		'Listener settings unavailable. No changes can be applied.',
	'components.webuiListeners.footerNote':
		'Blocked public ports 80/443 require DNS-01 for ACME certificates; alternative local ports do not change the CA challenge ports. Prefer VPN access over exposing NAS administration directly to the Internet.',
	'components.webuiListeners.confirmTitle': 'Change WebUI ports?',
	'components.webuiListeners.confirmBody':
		'Open the new HTTPS URL and confirm within 30 seconds, otherwise the previous ports will be restored. Re-login or certificate trust may be required. This also changes the listener used by app ingress. SSH is unchanged.',
	'components.webuiListeners.confirmedToast': 'WebUI ports confirmed',
	'components.webuiListeners.restoredToast': 'Previous WebUI ports restored',

	// ── components/BcachefsDiagnostics.svelte ──
	// Tab labels stay the bcachefs subcommand names (`fs usage`, `scrub`, …);
	// only the description sentence under the tab bar is copy.
	'components.bcachefsDiagnostics.title': 'bcachefs Diagnostics',
	'components.bcachefsDiagnostics.subtitle': 'Real-time filesystem health and performance',
	'components.bcachefsDiagnostics.filesystem': 'Filesystem',
	'components.bcachefsDiagnostics.noFilesystems': 'No filesystems available',
	'components.bcachefsDiagnostics.unmountedSuffix': ' (unmounted)',
	'components.bcachefsDiagnostics.topSuggestion':
		'For live IO monitoring, latency graphs, and tuning use',
	'components.bcachefsDiagnostics.refresh': 'Refresh',
	'components.bcachefsDiagnostics.live': 'Live',
	'components.bcachefsDiagnostics.liveEvery': 'Live ({seconds}s)',
	'components.bcachefsDiagnostics.tab.usage':
		'Space breakdown by data type (superblock, journal, btree, data, cached, parity) and per-device usage.',
	'components.bcachefsDiagnostics.tab.top':
		'Btree operations by process — reads, writes, transaction restarts. Updates live in a real PTY.',
	'components.bcachefsDiagnostics.tab.timestats':
		'Operation latency: min/max/mean/stddev for data reads, writes, btree ops, journal flushes, and more.',
	'components.bcachefsDiagnostics.tab.scrub':
		'Verify checksums and correct errors. Run periodically to detect silent data corruption.',
	'components.bcachefsDiagnostics.tab.reconcile':
		'Background data rebalancing status — moves data between tiers and restripes after device changes.',
	'components.bcachefsDiagnostics.scrubHintLead': 'Run scrubs from the ',
	'components.bcachefsDiagnostics.scrubHintTail': ' page.',
	'components.bcachefsDiagnostics.reconcileHintLead': 'Pause or resume reconcile from the ',
	'components.bcachefsDiagnostics.reconcileHintTail': ' page.',
	'components.bcachefsDiagnostics.selectFsView':
		'Select a mounted filesystem to view diagnostics.',
	'components.bcachefsDiagnostics.selectFs': 'Select a mounted filesystem.',
	'components.bcachefsDiagnostics.loading': 'Loading...',
	'components.bcachefsDiagnostics.noData': 'No data available.',
	'components.bcachefsDiagnostics.noScrubData':
		'No scrub data available yet — run a scrub from the Operations page to verify checksums.',
	'components.bcachefsDiagnostics.noScrubDataShort': 'No scrub data available.',
	'components.bcachefsDiagnostics.noReconcileData': 'No reconcile data available.',
	'components.bcachefsDiagnostics.loadFailed': 'Failed to load filesystems',
	'components.bcachefsDiagnostics.cancellingScrub': 'Cancelling scrub',
	'components.bcachefsDiagnostics.scrubInProgress': 'Scrub in progress',
	'components.bcachefsDiagnostics.scrubStarted': 'started {ago}',
	'components.bcachefsDiagnostics.lastScrub': 'Last scrub {state}',
	'components.bcachefsDiagnostics.outcomeOk': 'completed successfully',
	'components.bcachefsDiagnostics.outcomeCorrected': 'completed with corrected errors',
	'components.bcachefsDiagnostics.outcomeUncorrected': 'completed with uncorrected errors',
	'components.bcachefsDiagnostics.outcomeErrors': 'completed with errors',
	'components.bcachefsDiagnostics.outcomeFailedCorrected': 'failed with corrected errors',
	'components.bcachefsDiagnostics.outcomeFailedUncorrected': 'failed with uncorrected errors',
	'components.bcachefsDiagnostics.outcomeCancelled': 'cancelled',
	'components.bcachefsDiagnostics.outcomeFailed': 'failed',
	'components.bcachefsDiagnostics.took': 'took {duration}',
	'components.bcachefsDiagnostics.corrected': 'Corrected',
	'components.bcachefsDiagnostics.uncorrected': 'Uncorrected',
	'components.bcachefsDiagnostics.sumTitle':
		'Sum of bcachefs\'s rounded per-device values',
	'components.bcachefsDiagnostics.run': 'Run',
	'components.bcachefsDiagnostics.exit': 'Exit',
	'components.bcachefsDiagnostics.running': 'running',
	'components.bcachefsDiagnostics.exitUnavailable': 'unavailable',
	'components.bcachefsDiagnostics.tools': 'bcachefs tools',
	'components.bcachefsDiagnostics.module': 'Module',
	'components.bcachefsDiagnostics.kernel': 'Kernel',
	'components.bcachefsDiagnostics.unknown': 'unknown',
	'components.bcachefsDiagnostics.agoSeconds': '{count}s ago',
	'components.bcachefsDiagnostics.agoMinutes': '{count}m ago',
	'components.bcachefsDiagnostics.agoHours': '{count}h ago',
	'components.bcachefsDiagnostics.agoDays': '{count}d ago',
	'components.bcachefsDiagnostics.durationSeconds': '{count}s',
	'components.bcachefsDiagnostics.durationMinutes': '{count}m',
	'components.bcachefsDiagnostics.durationHours': '{count}h',
	'components.bcachefsDiagnostics.durationHoursMinutes': '{hours}h{minutes}m',
	'components.bcachefsDiagnostics.tableName': 'Name',
	'components.bcachefsDiagnostics.tableCount': 'Count',
	'components.bcachefsDiagnostics.tableMin': 'Min',
	'components.bcachefsDiagnostics.tableMax': 'Max',
	'components.bcachefsDiagnostics.tableTotal': 'Total',
	'components.bcachefsDiagnostics.tableMean': 'Mean',
	'components.bcachefsDiagnostics.tableEwma': 'EWMA',
	'components.bcachefsDiagnostics.tableStddev': 'Stddev'
};

export const zhCN: Catalog = {
	// ── components/ListenAddressPicker.svelte + lib/network.ts › listenAddressOptions() ──
	'components.listenAddress.label': '监听地址',
	'components.listenAddress.custom': '自定义地址…',
	'components.listenAddress.family': '地址族',
	'components.listenAddress.address': '地址',
	'components.listenAddress.listeningOn': '正在监听',
	'components.listenAddress.listeningOnFamily': '（{family}）',
	'components.listenAddress.noInterfaces': '未检测到在用的接口地址，请在下方改用自定义地址。',
	'components.listenAddress.wildcardV4': '所有 IPv4 接口（0.0.0.0）',
	'components.listenAddress.wildcardV6': '所有 IPv6 接口（::）',
	'components.listenAddress.interfaceOption': '{name} — {addr}',

	// ── components/PathPicker.svelte ──
	'components.pathPicker.title': '选择主机路径',
	'components.pathPicker.up': '上一级',
	'components.pathPicker.newFolder': '新建文件夹',
	'components.pathPicker.newSubvolume': '新建子卷',
	'components.pathPicker.newFolderName': '新文件夹名称',
	'components.pathPicker.newSubvolumeName': '新子卷名称',
	'components.pathPicker.loading': '加载中…',
	'components.pathPicker.noSubfolders': '此目录下没有子文件夹。',
	'components.pathPicker.pickFolderHint': '在 /fs 下选择一个文件夹',
	'components.pathPicker.useThisPath': '使用此路径',
	'components.pathPicker.folderNameNoSlashes': '文件夹名称不能包含斜杠。',
	'components.pathPicker.subvolumeNameNoSlashes': '子卷名称不能包含斜杠。',
	'components.pathPicker.mkdirFailed': '创建文件夹失败',
	'components.pathPicker.subvolumeCreated': '子卷 {name} 已创建',
	'components.pathPicker.discardTitle': '放弃已输入的名称？',
	'components.pathPicker.discardMessage':
		'新文件夹或子卷的名称已输入但尚未创建。现在关闭选择器将放弃该名称。',

	// ── lib/unsaved-guard.svelte.ts ──
	'components.unsaved.title': '未保存的更改',
	'components.unsaved.message': '现在关闭将放弃尚未保存的更改。',
	'components.unsaved.discard': '放弃更改',
	'components.unsaved.keepEditing': '继续编辑',

	// ── components/io-chart.svelte ──
	'components.ioChart.collecting': '正在采集数据…',
	'components.ioChart.subjectSingle': '{inLabel}历史',
	'components.ioChart.subjectPaired': '{inLabel}与{outLabel}历史',
	'components.ioChart.summary': '{subject}。共 {count} 个采样，范围 {from} 至 {to}。{values}{outgoing}',
	'components.ioChart.valueLine': '{inLabel} 最新 {latest}，峰值 {peak}',
	'components.ioChart.valueLineOut': '；{outLabel} 最新 {latest}，峰值 {peak}',

	// ── components/MediaPreview.svelte (via lib/media-preview-labels.ts) ──
	'components.mediaPreview.aria': '媒体预览',
	'components.mediaPreview.close': '关闭预览',
	'components.mediaPreview.playerAria': '媒体播放器',
	'components.mediaPreview.controlsAria': '播放控制',
	'components.mediaPreview.playVideoAria': '播放视频',
	'components.mediaPreview.resumeVideoAria': '继续播放视频',
	'components.mediaPreview.pauseVideoAria': '暂停视频',
	'components.mediaPreview.cancelAudioBufferingAria': '取消音频缓冲',
	'components.mediaPreview.cancelBuffering': '取消缓冲',
	'components.mediaPreview.play': '播放',
	'components.mediaPreview.pause': '暂停',
	'components.mediaPreview.seekAria': '跳转',
	'components.mediaPreview.speedAria': '播放速度',
	'components.mediaPreview.mute': '静音',
	'components.mediaPreview.unmute': '取消静音',
	'components.mediaPreview.volumeAria': '音量',
	'components.mediaPreview.enterFullscreen': '进入全屏',
	'components.mediaPreview.exitFullscreen': '退出全屏',
	'components.mediaPreview.buffering': '正在缓冲解码后的音频，准备播放…',
	'components.mediaPreview.playbackFailed':
		'此浏览器无法播放该文件，或预览访问已结束。你仍然可以尝试下载它。',
	'components.mediaPreview.audioOptions': '音频选项',
	'components.mediaPreview.audioState.native': '原生音频',
	'components.mediaPreview.audioState.decoded': '解码音频',
	'components.mediaPreview.audioState.loading': '正在加载解码器…',
	'components.mediaPreview.decodedTrackLabel': '解码音频轨道',
	'components.mediaPreview.trackOption': '轨道 {number} · {language} · {codec}',
	'components.mediaPreview.unknownLanguage': '未知语言',
	'components.mediaPreview.enableDecoded': '启用解码音频',
	'components.mediaPreview.useNative': '使用原生音频',
	'components.mediaPreview.ac3Blurb':
		'AC-3 / E-AC-3 解码在本机运行。播放器的静音与音量控制对两种音频模式都生效，包括全屏。输出为立体声，不透传 Atmos。视频仍需依赖浏览器原生播放。',
	'components.mediaPreview.diagnosticsTitle': '解码音频诊断',
	'components.mediaPreview.copyDiagnostics': '复制诊断信息',
	'components.mediaPreview.copied': '已复制',
	'components.mediaPreview.copyFailed': '请选择下方报告进行复制。',
	'components.mediaPreview.diagnosticsEmpty': '在音频选项中启用解码音频即可收集诊断信息。',
	'components.mediaPreview.countersNote':
		'计数器覆盖本次解码会话，包括启动与跳转。队列缺口是调度估算值，并非实测的扬声器欠载。读取/解码等待包含解封装、网络正文读取与 WASM 解码；HTTP 计时仅统计响应头。',
	'components.mediaPreview.reportAria': '音频诊断报告',
	'components.mediaPreview.fileProperties': '文件属性',
	'components.mediaPreview.file': '文件',
	'components.mediaPreview.size': '大小',
	'components.mediaPreview.unavailable': '不可用',
	'components.mediaPreview.container': '容器',
	'components.mediaPreview.mimeType': 'MIME 类型',
	'components.mediaPreview.duration': '时长',
	'components.mediaPreview.durationSeconds': '{seconds} 秒',
	'components.mediaPreview.durationMissing': '元数据中未提供',
	'components.mediaPreview.nativeSupportLabel': '原生容器支持',
	'components.mediaPreview.track.audio': '音频',
	'components.mediaPreview.track.video': '视频',
	'components.mediaPreview.track.heading': '{kind}轨道 {number}',
	'components.mediaPreview.track.default': '默认',
	'components.mediaPreview.codec': '编码',
	'components.mediaPreview.unrecognized': '无法识别',
	'components.mediaPreview.codecIdentifier': '编码标识',
	'components.mediaPreview.title': '标题',
	'components.mediaPreview.language': '语言',
	'components.mediaPreview.dimensions': '尺寸',
	'components.mediaPreview.channels': '声道',
	'components.mediaPreview.sampleRate': '采样率',
	'components.mediaPreview.bitrate': '元数据比特率',
	'components.mediaPreview.decoding': 'Mediabunny 解码',
	'components.mediaPreview.ac3TrackNote':
		'原生播放可能只有画面没有声音。请使用「启用解码音频」尝试可选的 AC-3 / E-AC-3 WASM 解码器。',
	'components.mediaPreview.dtsTrackNote':
		'未附带可选的 DTS 解码器。原生播放可能只有画面没有声音。',
	'components.mediaPreview.tracksTruncated':
		'仅显示 {total} 条音频/视频轨道中的前 {shown} 条。',
	'components.mediaPreview.noAudioTrack': '容器中未找到音频轨道。',
	'components.mediaPreview.containerSupportNote':
		'容器支持只是浏览器的能力提示。Mediabunny 解码与原生播放器支持是两回事；这些检查无法确认原生播放器实际选择了哪条音频轨道。',
	'components.mediaPreview.seeking': '正在跳转…浏览器可能需要获取索引并从更早的关键帧开始解码。',
	'components.mediaPreview.inspecting': '正在使用 Mediabunny 检查媒体…',
	'components.mediaPreview.metadataRead': '已从容器元数据读取文件属性。',
	'components.mediaPreview.metadataUnavailable': '媒体元数据不可用。',
	'components.mediaPreview.inspectionUnavailable': '媒体检查不可用。',
	'components.mediaPreview.nativeSupport.probably': '很可能支持',
	'components.mediaPreview.nativeSupport.maybe': '可能支持',
	'components.mediaPreview.nativeSupport.notAdvertised': '此浏览器未声明支持',
	'components.mediaPreview.nativeSupport.notChecked': '未检查',
	'components.mediaPreview.decoder.active': '活动中（WASM 解码器）',
	'components.mediaPreview.decoder.loaded': '已加载可选的 WASM 解码器',
	'components.mediaPreview.decoder.available': '可用',
	'components.mediaPreview.decoder.notLoaded': '未加载可选的 WASM 解码器',
	'components.mediaPreview.decoder.unknown': '未知',
	'components.mediaPreview.decoder.unavailable': 'Mediabunny 不可用',
	'components.mediaPreview.error.audioStart': '音频无法开始播放。',
	'components.mediaPreview.error.decode': '音频解码失败。',
	'components.mediaPreview.error.trackDecode': '无法解码所选的 AC-3/E-AC-3 轨道。',
	'components.mediaPreview.error.expired': '预览访问已过期，或该文件不可用。',
	'components.mediaPreview.error.size': '无法获取媒体大小。',
	'components.mediaPreview.error.budget': '媒体检查超出了原型读取额度。',
	'components.mediaPreview.error.range': '媒体范围访问失败，或共享已过期。',
	'components.mediaPreview.error.changed': '读取期间媒体发生了变化。',
	'components.mediaPreview.notPlaying': '未在播放',
	'components.mediaPreview.unknown': '未知',
	'components.mediaPreview.diag.status': '状态 / 上下文',
	'components.mediaPreview.diag.statusValue': '{status} / {context}',
	'components.mediaPreview.diag.pcmRate': 'PCM / 上下文采样率',
	'components.mediaPreview.diag.pcmRateValue': '{pcm} / {context} Hz · {channels} 声道',
	'components.mediaPreview.diag.batch': 'PCM 批次目标 / 平均',
	'components.mediaPreview.diag.batchValue': '{target} / {average} ms',
	'components.mediaPreview.diag.lookAhead': '前瞻 / 预缓冲目标',
	'components.mediaPreview.diag.lookAheadValue': '{lookAhead} / {prebuffer} ms 的播放时长',
	'components.mediaPreview.diag.prebuffered': '已预缓冲 / 解码器启动次数',
	'components.mediaPreview.diag.prebufferedValue': '{prebuffered} ms / {starts}',
	'components.mediaPreview.diag.drift': '视频与音频时钟漂移',
	'components.mediaPreview.diag.driftValue': '{drift} ms',
	'components.mediaPreview.diag.queued': '已排队音频',
	'components.mediaPreview.diag.queuedValue': '{queued} ms · {nodes} 个节点',
	'components.mediaPreview.diag.decoded': '已解码帧 / 已调度批次',
	'components.mediaPreview.diag.decodedValue': '{frames} / {batches}',
	'components.mediaPreview.diag.late': '迟到批次（超过 5 ms）/ 最差',
	'components.mediaPreview.diag.lateValue': '{late} / {worst} ms',
	'components.mediaPreview.diag.trimmed': '被裁剪的迟到 PCM / 丢弃批次',
	'components.mediaPreview.diag.trimmedValue': '{trimmed} ms / {dropped}',
	'components.mediaPreview.diag.gaps': '可能的队列缺口 / 总计',
	'components.mediaPreview.diag.gapsValue': '{gaps} / {total} ms',
	'components.mediaPreview.diag.discontinuities': '源不连续',
	'components.mediaPreview.diag.discontinuitiesValue': '{count}',
	'components.mediaPreview.diag.wait': '读取/解码等待 平均 / 最差',
	'components.mediaPreview.diag.waitValue': '{average} / {worst} ms',
	'components.mediaPreview.diag.latency': '基础 / 输出延迟',
	'components.mediaPreview.diag.latencyValue': '{base} / {output} ms',
	'components.mediaPreview.diag.http': 'HTTP 请求 / 失败 / 取消',
	'components.mediaPreview.diag.httpValue': '{requests} / {failures} / {cancelled}',
	'components.mediaPreview.diag.headers': 'HTTP 响应头 平均 / 最差',
	'components.mediaPreview.diag.headersValue': '{average} / {worst} ms',

	// ── components/UnlockFsDialog.svelte ──
	'components.unlockFs.title': '解锁“{name}”',
	'components.unlockFs.description': '输入口令以解锁此加密文件系统。',
	'components.unlockFs.passphrase': '口令',
	'components.unlockFs.unlock': '解锁',
	'components.unlockFs.unlocking': '正在解锁…',
	'components.unlockFs.unlockedToast': '文件系统“{name}”已解锁',

	// ── components/ReconnectSpinner.svelte ──
	'components.reconnectSpinner.reconnecting': '正在重新连接…',

	// ── components/AlertRuleEditor.svelte ──
	'components.alertRuleEditor.title': '编辑告警规则',
	'components.alertRuleEditor.detail': '{metric} · {condition}。指标与条件保持不变。',
	'components.alertRuleEditor.name': '名称',
	'components.alertRuleEditor.threshold': '阈值{unit}',
	'components.alertRuleEditor.unitFahrenheit': '（°F）',
	'components.alertRuleEditor.unitCelsius': '（°C）',
	'components.alertRuleEditor.thresholdNote':
		'以摄氏度存储。此阈值适用于{scope}，而不仅是一块设备。',
	'components.alertRuleEditor.scopeEveryDisk': '每个 {type} 磁盘',
	'components.alertRuleEditor.scopeAllDisks': '所有受监控的磁盘',
	'components.alertRuleEditor.severity': '严重级别',
	'components.alertRuleEditor.severityWarning': '警告',
	'components.alertRuleEditor.severityCritical': '严重',
	'components.alertRuleEditor.saving': '正在保存…',
	'components.alertRuleEditor.saveChanges': '保存更改',
	'components.alertRuleEditor.saveFailed': '无法保存规则。',

	// ── components/BridgeCreator.svelte ──
	'components.bridgeCreator.title': '创建网桥接口',
	'components.bridgeCreator.blurb':
		'供虚拟机共享主机网络的虚拟交换机。成员接口可选——留空则创建主机内部网桥，虚拟机通过 veth 对接入；也可以添加物理接口，把虚拟机桥接到局域网。',
	'components.bridgeCreator.name': '名称',
	'components.bridgeCreator.ipv4Config': 'IPv4 配置',
	'components.bridgeCreator.inherit': '继承自成员接口（为空时不设 IP）',
	'components.bridgeCreator.static': '静态地址',
	'components.bridgeCreator.addressPrefix': 'IPv4 地址 / 前缀',
	'components.bridgeCreator.gateway': '主机默认网关（可选）',
	'components.bridgeCreator.gatewayHint': '内部虚拟机网桥请留空。这不是通告给来宾的网关。',
	'components.bridgeCreator.members': '成员接口（可选）',
	'components.bridgeCreator.mtu': 'MTU（可选）',
	'components.bridgeCreator.mtuPlaceholder': '默认（1500），巨型帧用 9000',
	'components.bridgeCreator.inheritMacLabel': '不继承成员接口的 MAC',
	'components.bridgeCreator.inheritMacHelp':
		'默认情况下，网桥会沿用主成员接口的 MAC，这样 DHCP 在完成 enslave 步骤前后会继续下发同一个租约。勾选后改由 NM/内核随机选择 MAC——你很可能会拿到新 IP。',
	'components.bridgeCreator.mgmtTitle': '注意：这会桥接你的管理接口',
	'components.bridgeCreator.mgmtBodyLead': '你正通过 ',
	'components.bridgeCreator.mgmtBodyTail':
		' 连接。网桥将接管它的 IP 与路由。应用后你有 30 秒确认保留此更改，否则会自动回滚。',
	'components.bridgeCreator.mgmtMembersLead': '当存在多个成员时，网桥将使用 ',
	'components.bridgeCreator.mgmtMembersTail':
		' 的 MAC（管理接口是成员时优先）。其余成员保留各自的 MAC 作为网桥从属接口——它们在网桥内部仅工作在二层。',
	'components.bridgeCreator.mgmtWarnMac':
		'⚠ 已勾选“不继承成员接口的 MAC”。你的 DHCP 服务器会把网桥当作新客户端，极有可能下发不同的 IP——会话会落到新 IP 上，你需要在 30 秒回滚触发前到那里重新连接并确认。',
	'components.bridgeCreator.creating': '正在创建…',
	'components.bridgeCreator.create': '创建网桥',
	'components.bridgeCreator.createdToast': '网桥 {name} 已创建',

	// ── components/DhcpRelayEditor.svelte ──
	'components.dhcpRelay.enable': '将来宾 DHCP 中继到上游服务器',
	'components.dhcpRelay.serverLabel': 'DHCP 服务器 IPv4 地址',
	'components.dhcpRelay.upstreamLabel': '上游接口',
	'components.dhcpRelay.selectInterface': '选择接口',
	'components.dhcpRelay.note':
		'需要一个无成员、带一个静态 IPv4 地址且没有主机默认网关的网桥。请在上游路由器上配置来宾 DHCP 地址池、网关、DNS，以及回指 ATNAS 的路由。ATNAS 不会添加 NAT 或安全隔离。',

	// ── navigation sidebars (ClassicSidebarNav / IconSidebarNav / LauncherSidebarNav) ──
	'components.nav.primary': '主导航',
	'components.nav.searchResults': '导航搜索结果',
	'components.nav.backToCategories': '返回分类',
	'components.nav.backToCategoriesAria': '返回导航分类',
	'components.nav.back': '返回',
	'components.nav.openCategory': '打开 {label}',
	'components.launcher.start': '开始',
	'components.launcher.browse': '浏览分类与页面',
	'components.launcher.returnToCategory': '返回分类',
	'components.launcher.openCategory': '打开 {label} 分类',

	// ── components/MaintenanceReboot.svelte ──
	'components.maintenanceReboot.title': '正在重启进入存储维护模式',
	'components.maintenanceReboot.statusLine': '{state}维护落地页可用时，此页面会自动打开它。',
	'components.maintenanceReboot.waiting': '正在等待 NAS 恢复…',
	'components.maintenanceReboot.requested': '已请求维护重启。',
	'components.maintenanceReboot.offline':
		'数据池与使用方保持离线。不会自动执行修复。落地页将检查 SSH 是否就绪并显示连接说明。',
	'components.maintenanceReboot.unreachable':
		'如果无法访问该页面，请使用现有的 SSH 访问或控制台。如果常用证书不可用，你可能需要接受证书警告。',
	'components.maintenanceReboot.manualLink': '手动检查维护页面',
	'components.maintenanceReboot.exitHint': '通过 SSH 或控制台退出：',

	// ── components/PerformanceDiagnostics.svelte ──
	'components.performanceDiagnostics.title': '性能诊断',
	'components.performanceDiagnostics.intro':
		'有界的耗时历史只保存在这台 NAS 和当前浏览器中。详细采集会额外记录子进程与文件系统各阶段耗时，持续 15 分钟。不会增加文件系统扫描，也不会自动上传。',
	'components.performanceDiagnostics.privacyIntro':
		'报告会排除原始日志、路径、文件名、凭据、用户名、地址、序列号以及命令参数与输出。分桶后的系统与存储池大小仍会透露部分负载特征。分享前请先审阅。',
	'components.performanceDiagnostics.rebootIntro':
		'选择性开启的重启采集每 5 秒向系统盘写入一次检查点，持续 30 分钟，最多保留 3 个引擎会话共 24 小时。它记录的是引擎启动阶段，而不是固件/内核启动或维护模式。突然中断可能丢失最后一个间隔。停止采集会保留历史；清除历史会停止采集并删除历史。',
	'components.performanceDiagnostics.stopDetailed': '停止详细采集',
	'components.performanceDiagnostics.startDetailed': '采集 15 分钟详细数据',
	'components.performanceDiagnostics.stopReboot': '停止重启采集',
	'components.performanceDiagnostics.startReboot': '跨重启采集 30 分钟',
	'components.performanceDiagnostics.previewReport': '预览报告',
	'components.performanceDiagnostics.clearHistory': '清除历史',
	'components.performanceDiagnostics.collectFailed':
		'无法收集诊断信息。请在引擎可用时重试。',
	'components.performanceDiagnostics.summary':
		'{backends} 条后端耗时；{browser} 条浏览器耗时；{dropped} 条被淘汰记录。预览时详细采集{state}。',
	'components.performanceDiagnostics.sessions':
		'保留了 {sessions} 个先前的引擎会话。预览时重启采集{state}。',
	'components.performanceDiagnostics.active': '已启用',
	'components.performanceDiagnostics.inactive': '未启用',
	'components.performanceDiagnostics.checkpointFailed':
		'最近一次系统盘检查点写入失败。重启后保留的历史可能不完整。',
	'components.performanceDiagnostics.tableOperation': '操作 / 阶段',
	'components.performanceDiagnostics.tableCount': '次数',
	'components.performanceDiagnostics.tableTotal': '总 ms',
	'components.performanceDiagnostics.tableMax': '最大 ms',
	'components.performanceDiagnostics.tableP95': 'p95 ms',
	'components.performanceDiagnostics.stageNote':
		'阶段合计与后端合计存在重叠，不要相加。浏览器超时不会取消服务器端的工作。迟到的响应只要送达此浏览器就会被计入。',
	'components.performanceDiagnostics.reviewReport': '查看完整报告',
	'components.performanceDiagnostics.download': '下载已查看的 JSON 报告',
	'components.performanceDiagnostics.privacyNote':
		'不会向 ATNAS 开发者发送任何内容。如果你选择分享，请自行附上此文件。刷新页面会丢失浏览器历史。只有在启用重启采集时，引擎历史才能在重启后保留。',

	// ── components/UnavailableVmDisks.svelte ──
	'components.unavailableVmDisks.summary': '不可用磁盘',
	'components.unavailableVmDisks.blurb':
		'这些磁盘已被其他负载占用，无法挂接。展开磁盘可查看其卷与使用情况。',
	'components.unavailableVmDisks.volume': '卷',
	'components.unavailableVmDisks.device': '设备',
	'components.unavailableVmDisks.usedBy': '使用者',

	// ── components/WebuiListeners.svelte ──
	'components.webuiListeners.title': 'WebUI 监听端口',
	'components.webuiListeners.intro':
		'必须使用 HTTPS。HTTP 只会重定向到 HTTPS，可以禁用。防火墙的来源/接口限制对 IPv4 与 IPv6 仍然生效。',
	'components.webuiListeners.confirmed': '已确认：HTTPS {https}；HTTP {http}',
	'components.webuiListeners.disabledHttp': '已禁用',
	'components.webuiListeners.httpsLabel': 'HTTPS',
	'components.webuiListeners.httpsAria': 'WebUI HTTPS 端口',
	'components.webuiListeners.enableHttp': '启用 HTTP 重定向',
	'components.webuiListeners.httpLabel': 'HTTP',
	'components.webuiListeners.httpAria': 'WebUI HTTP 重定向端口',
	'components.webuiListeners.apply': '应用端口',
	'components.webuiListeners.rollbackHintLead': '如果应用后本页面断开，请打开 ',
	'components.webuiListeners.rollbackHintTail': ' 进行确认，或等待 30 秒自动回滚。',
	'components.webuiListeners.invalidPorts':
		'请选择 1 到 65535 之间的不同端口。2019 和 2137 端口为保留端口。',
	'components.webuiListeners.pendingRollback': '未确认的更改：{seconds} 秒后自动回滚。',
	'components.webuiListeners.openNewUrl': '打开新的 HTTPS 地址：{url}',
	'components.webuiListeners.confirmPorts': '确认这些端口',
	'components.webuiListeners.rollbackNow': '立即回滚',
	'components.webuiListeners.confirmHint':
		'请在新 HTTPS 端口上打开的设置页面中确认。如果无法访问，请等待回滚。',
	'components.webuiListeners.unavailable': '监听设置不可用，无法应用任何更改。',
	'components.webuiListeners.footerNote':
		'被阻止的公网端口 80/443 需要 DNS-01 才能申请 ACME 证书；改用其他本地端口不会改变 CA 质询端口。与其把 NAS 管理暴露到公网，不如优先使用 VPN 访问。',
	'components.webuiListeners.confirmTitle': '更改 WebUI 端口？',
	'components.webuiListeners.confirmBody':
		'请打开新的 HTTPS 地址并在 30 秒内确认，否则将恢复原有端口。可能需要重新登录或信任证书。这也会更改应用入口所使用的监听。SSH 不受影响。',
	'components.webuiListeners.confirmedToast': 'WebUI 端口已确认',
	'components.webuiListeners.restoredToast': '已恢复原有 WebUI 端口',

	// ── components/BcachefsDiagnostics.svelte ──
	'components.bcachefsDiagnostics.title': 'bcachefs 诊断',
	'components.bcachefsDiagnostics.subtitle': '实时文件系统健康状况与性能',
	'components.bcachefsDiagnostics.filesystem': '文件系统',
	'components.bcachefsDiagnostics.noFilesystems': '没有可用的文件系统',
	'components.bcachefsDiagnostics.unmountedSuffix': '（未挂载）',
	'components.bcachefsDiagnostics.topSuggestion': '实时 IO 监控、延迟图表与调优请使用',
	'components.bcachefsDiagnostics.refresh': '刷新',
	'components.bcachefsDiagnostics.live': '实时',
	'components.bcachefsDiagnostics.liveEvery': '实时（{seconds} 秒）',
	'components.bcachefsDiagnostics.tab.usage':
		'按数据类型（超级块、日志、btree、数据、缓存、校验）划分的空间明细，以及各设备用量。',
	'components.bcachefsDiagnostics.tab.top':
		'按进程统计的 btree 操作——读取、写入、事务重启。更新在真实 PTY 中实时进行。',
	'components.bcachefsDiagnostics.tab.timestats':
		'操作延迟：数据读写、btree 操作、日志刷写等的 最小/最大/平均/标准差。',
	'components.bcachefsDiagnostics.tab.scrub':
		'校验校验和并修正错误。定期执行可发现静默数据损坏。',
	'components.bcachefsDiagnostics.tab.reconcile':
		'后台数据再平衡状态——在存储层之间移动数据，并在设备变化后重新条带化。',
	'components.bcachefsDiagnostics.scrubHintLead': '请前往',
	'components.bcachefsDiagnostics.scrubHintTail': '页面运行 scrub。',
	'components.bcachefsDiagnostics.reconcileHintLead': '请前往',
	'components.bcachefsDiagnostics.reconcileHintTail': '页面暂停或恢复 reconcile。',
	'components.bcachefsDiagnostics.selectFsView': '选择一个已挂载的文件系统以查看诊断。',
	'components.bcachefsDiagnostics.selectFs': '请选择一个已挂载的文件系统。',
	'components.bcachefsDiagnostics.loading': '正在加载…',
	'components.bcachefsDiagnostics.noData': '暂无数据。',
	'components.bcachefsDiagnostics.noScrubData':
		'尚无 scrub 数据——请前往“运维”页面运行 scrub 以校验校验和。',
	'components.bcachefsDiagnostics.noScrubDataShort': '暂无 scrub 数据。',
	'components.bcachefsDiagnostics.noReconcileData': '暂无 reconcile 数据。',
	'components.bcachefsDiagnostics.loadFailed': '加载文件系统失败',
	'components.bcachefsDiagnostics.cancellingScrub': '正在取消 scrub',
	'components.bcachefsDiagnostics.scrubInProgress': '正在 scrub',
	'components.bcachefsDiagnostics.scrubStarted': '{ago}开始',
	'components.bcachefsDiagnostics.lastScrub': '上次 scrub {state}',
	'components.bcachefsDiagnostics.outcomeOk': '已成功完成',
	'components.bcachefsDiagnostics.outcomeCorrected': '已完成并修正了错误',
	'components.bcachefsDiagnostics.outcomeUncorrected': '已完成但存在未修正的错误',
	'components.bcachefsDiagnostics.outcomeErrors': '已完成但存在错误',
	'components.bcachefsDiagnostics.outcomeFailedCorrected': '失败，但已修正错误',
	'components.bcachefsDiagnostics.outcomeFailedUncorrected': '失败且存在未修正的错误',
	'components.bcachefsDiagnostics.outcomeCancelled': '已取消',
	'components.bcachefsDiagnostics.outcomeFailed': '失败',
	'components.bcachefsDiagnostics.took': '耗时 {duration}',
	'components.bcachefsDiagnostics.corrected': '已修正',
	'components.bcachefsDiagnostics.uncorrected': '未修正',
	'components.bcachefsDiagnostics.sumTitle': 'bcachefs 各设备取整值之和',
	'components.bcachefsDiagnostics.run': '运行',
	'components.bcachefsDiagnostics.exit': '退出',
	'components.bcachefsDiagnostics.running': '运行中',
	'components.bcachefsDiagnostics.exitUnavailable': '不可用',
	'components.bcachefsDiagnostics.tools': 'bcachefs 工具',
	'components.bcachefsDiagnostics.module': '模块',
	'components.bcachefsDiagnostics.kernel': '内核',
	'components.bcachefsDiagnostics.unknown': '未知',
	'components.bcachefsDiagnostics.agoSeconds': '{count} 秒前',
	'components.bcachefsDiagnostics.agoMinutes': '{count} 分钟前',
	'components.bcachefsDiagnostics.agoHours': '{count} 小时前',
	'components.bcachefsDiagnostics.agoDays': '{count} 天前',
	'components.bcachefsDiagnostics.durationSeconds': '{count} 秒',
	'components.bcachefsDiagnostics.durationMinutes': '{count} 分钟',
	'components.bcachefsDiagnostics.durationHours': '{count} 小时',
	'components.bcachefsDiagnostics.durationHoursMinutes': '{hours} 小时 {minutes} 分钟',
	'components.bcachefsDiagnostics.tableName': '名称',
	'components.bcachefsDiagnostics.tableCount': '次数',
	'components.bcachefsDiagnostics.tableMin': '最小',
	'components.bcachefsDiagnostics.tableMax': '最大',
	'components.bcachefsDiagnostics.tableTotal': '总计',
	'components.bcachefsDiagnostics.tableMean': '平均',
	'components.bcachefsDiagnostics.tableEwma': 'EWMA',
	'components.bcachefsDiagnostics.tableStddev': '标准差'
};
