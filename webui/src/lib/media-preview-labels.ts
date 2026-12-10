/**
 * Copy and value formatting for `MediaPreview.svelte`.
 *
 * The component needs `AudioContext`, `fetch` and a `<video>` element, so it
 * cannot be rendered in the node test environment. Everything that decides
 * *what a label says* and *how a number is spelled* lives here instead, so the
 * en / zh-CN table in `media-preview-labels.test.ts` covers it directly.
 *
 * Every function reads `i18n.t()`/the locale-aware helpers at call time, never
 * at module load (I18N.md §4.2), so a language switch re-renders the labels and
 * the diagnostics table.
 *
 * What stays as data, deliberately: MIME types, container names, codec names,
 * codec identifiers, track titles, language tags, the engine's own error
 * strings and every raw counter value. Only the words around them are copy.
 */

import { i18n } from './i18n/i18n.svelte';
import { formatFixed } from './format';
import type { AudioDiagnostics } from './media-audio';
import type { MediaTrackProperties } from './media-properties';

/** The request counters the component keeps while a decoded session is open. */
export interface NetworkDiagnostics {
	requests: number;
	failures: number;
	cancelled: number;
	inFlight: number;
	averageHeadersMs: number;
	worstHeadersMs: number;
	lastStatus: number;
}

/** One row of the decoded-audio diagnostics table: both halves are rendered. */
export interface DiagnosticRow {
	label: string;
	value: string;
}

type TrackIdentity = Pick<MediaTrackProperties, 'id' | 'number' | 'type' | 'codec' | 'canDecode'>;
type TrackOption = Pick<MediaTrackProperties, 'number' | 'language' | 'codec' | 'name'>;

/** State the decoder line depends on, passed explicitly so it is testable. */
export interface DecoderState {
	decodedAudio: boolean;
	selectedAudioId: number | null;
	wasmDecoderLoaded: boolean;
}

/** Files the preview can identify: the panel's kind, not a translated word. */
export function trackKindLabel(kind: 'audio' | 'video'): string {
	return kind === 'audio'
		? i18n.t('components.mediaPreview.track.audio')
		: i18n.t('components.mediaPreview.track.video');
}

/**
 * `Audio track 2`, `Video track 1 · Default`.
 *
 * The track number stays the engine's number; only the heading is copy. The
 * default marker keeps its middle-dot separator in both languages.
 */
export function trackHeading(track: Pick<MediaTrackProperties, 'type' | 'number' | 'isDefault'>): string {
	const heading = i18n.t('components.mediaPreview.track.heading', {
		kind: trackKindLabel(track.type === 'audio' ? 'audio' : 'video'),
		number: track.number
	});
	if (!track.isDefault) return heading;
	return `${heading} · ${i18n.t('components.mediaPreview.track.default')}`;
}

/**
 * One AC-3 / E-AC-3 option: `Track 2 · English · AC3 · Surround 5.1`.
 *
 * The language tag is data; a missing one is copy. The codec is uppercased
 * exactly as before (a display transform, not a translation).
 */
export function trackOptionLabel(track: TrackOption): string {
	const base = i18n.t('components.mediaPreview.trackOption', {
		number: track.number,
		language: track.language ?? i18n.t('components.mediaPreview.unknownLanguage'),
		codec: track.codec?.toUpperCase() ?? ''
	});
	return track.name ? `${base} · ${track.name}` : base;
}

/**
 * `canPlayType()` returns `''` for "no", so `null` means "not probed yet" and
 * the empty string is a real answer.
 */
export function nativeSupportLabel(capability: CanPlayTypeResult | string | null): string {
	if (capability === null || capability === undefined) {
		return i18n.t('components.mediaPreview.nativeSupport.notChecked');
	}
	if (capability === 'probably') return i18n.t('components.mediaPreview.nativeSupport.probably');
	if (capability === 'maybe') return i18n.t('components.mediaPreview.nativeSupport.maybe');
	return i18n.t('components.mediaPreview.nativeSupport.notAdvertised');
}

/**
 * `Mediabunny decoding` cell. The AC-3 branch reports the optional WASM
 * decoder's state; every other codec reports only whether Mediabunny can
 * decode it, which is why the two vocabularies are separate.
 */
export function decoderStatusLabel(track: TrackIdentity, state: DecoderState): string {
	if (track.type === 'audio' && ['ac3', 'eac3'].includes(track.codec ?? '')) {
		if (state.decodedAudio && track.id === state.selectedAudioId) {
			return i18n.t('components.mediaPreview.decoder.active');
		}
		if (state.wasmDecoderLoaded) return i18n.t('components.mediaPreview.decoder.loaded');
		return track.canDecode
			? i18n.t('components.mediaPreview.decoder.available')
			: i18n.t('components.mediaPreview.decoder.notLoaded');
	}
	if (track.canDecode == null) return i18n.t('components.mediaPreview.decoder.unknown');
	return track.canDecode
		? i18n.t('components.mediaPreview.decoder.available')
		: i18n.t('components.mediaPreview.decoder.unavailable');
}

/**
 * The `<summary>` tail of the Audio options block: `Native audio`,
 * `Decoded audio`, `Loading decoder…`.
 */
export function audioOptionState(loading: boolean, decoded: boolean): string {
	if (loading) return i18n.t('components.mediaPreview.audioState.loading');
	return decoded
		? i18n.t('components.mediaPreview.audioState.decoded')
		: i18n.t('components.mediaPreview.audioState.native');
}

/**
 * Duration in the File properties table: `96.5 seconds` / `96.5 秒`.
 * `null` means the container did not carry a duration, which is copy.
 */
export function durationLabel(duration: number | null | undefined): string {
	if (duration == null || !Number.isFinite(duration)) {
		return i18n.t('components.mediaPreview.durationMissing');
	}
	return i18n.t('components.mediaPreview.durationSeconds', { seconds: formatFixed(duration, 1) });
}

/**
 * The decoded-audio diagnostics table, in the order the panel shows it.
 *
 * Precision is preserved from the previous `toFixed()` calls: batch target is
 * whole milliseconds, every other millisecond figure keeps one decimal. Counts
 * that came straight from the engine keep their exact value. Values are
 * formatted through `formatFixed` so the decimal separator follows the selected
 * language rather than the browser's.
 */
export function diagnosticRows(
	diagnostics: AudioDiagnostics,
	network: NetworkDiagnostics
): DiagnosticRow[] {
	const ms = (value: number, digits: number) => formatFixed(value, digits);
	return [
		{
			label: i18n.t('components.mediaPreview.diag.status'),
			value: i18n.t('components.mediaPreview.diag.statusValue', {
				status: diagnostics.status,
				context: diagnostics.contextState
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.pcmRate'),
			value: i18n.t('components.mediaPreview.diag.pcmRateValue', {
				pcm: diagnostics.pcmSampleRate,
				context: diagnostics.contextSampleRate,
				channels: diagnostics.channels
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.batch'),
			value: i18n.t('components.mediaPreview.diag.batchValue', {
				target: ms(diagnostics.targetBatchMs, 0),
				average: ms(diagnostics.averageBatchMs, 1)
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.lookAhead'),
			value: i18n.t('components.mediaPreview.diag.lookAheadValue', {
				lookAhead: diagnostics.lookAheadTargetMs,
				prebuffer: diagnostics.prebufferTargetMs
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.prebuffered'),
			value: i18n.t('components.mediaPreview.diag.prebufferedValue', {
				prebuffered: ms(diagnostics.prebufferedAheadMs, 1),
				starts: diagnostics.decoderStarts
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.drift'),
			value: i18n.t('components.mediaPreview.diag.driftValue', {
				drift:
					diagnostics.clockDriftMs == null
						? i18n.t('components.mediaPreview.notPlaying')
						: ms(diagnostics.clockDriftMs, 1)
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.queued'),
			value: i18n.t('components.mediaPreview.diag.queuedValue', {
				queued: ms(diagnostics.queuedAheadMs, 1),
				nodes: diagnostics.activeNodes
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.decoded'),
			value: i18n.t('components.mediaPreview.diag.decodedValue', {
				frames: diagnostics.decodedBuffers,
				batches: diagnostics.scheduledBatches
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.late'),
			value: i18n.t('components.mediaPreview.diag.lateValue', {
				late: diagnostics.lateBatches,
				worst: ms(diagnostics.worstLateMs, 1)
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.trimmed'),
			value: i18n.t('components.mediaPreview.diag.trimmedValue', {
				trimmed: ms(diagnostics.trimmedLateMs, 1),
				dropped: diagnostics.droppedBatches
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.gaps'),
			value: i18n.t('components.mediaPreview.diag.gapsValue', {
				gaps: diagnostics.possibleQueueGaps,
				total: ms(diagnostics.queueGapMs, 1)
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.discontinuities'),
			value: i18n.t('components.mediaPreview.diag.discontinuitiesValue', {
				count: diagnostics.sourceDiscontinuities
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.wait'),
			value: i18n.t('components.mediaPreview.diag.waitValue', {
				average: ms(diagnostics.averageReadDecodeWaitMs, 1),
				worst: ms(diagnostics.worstReadDecodeWaitMs, 1)
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.latency'),
			value: i18n.t('components.mediaPreview.diag.latencyValue', {
				base: ms(diagnostics.baseLatencyMs, 1),
				output:
					diagnostics.outputLatencyMs == null
						? i18n.t('components.mediaPreview.unknown')
						: ms(diagnostics.outputLatencyMs, 1)
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.http'),
			value: i18n.t('components.mediaPreview.diag.httpValue', {
				requests: network.requests,
				failures: network.failures,
				cancelled: network.cancelled
			})
		},
		{
			label: i18n.t('components.mediaPreview.diag.headers'),
			value: i18n.t('components.mediaPreview.diag.headersValue', {
				average: ms(network.averageHeadersMs, 1),
				worst: ms(network.worstHeadersMs, 1)
			})
		}
	];
}
