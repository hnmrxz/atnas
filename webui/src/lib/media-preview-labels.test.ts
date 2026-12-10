/**
 * MediaPreview's copy and diagnostics table, in both languages.
 *
 * The component cannot be rendered here (it needs `AudioContext` and a real
 * `<video>`), so every decision it makes about wording and number spelling was
 * extracted into `media-preview-labels.ts`. The table below pins each one:
 * the English string, the Simplified Chinese string, and — where the old code
 * called `.toFixed()` — the number that must not change.
 *
 * A final structural assertion keeps the browser-locale / bare-`toFixed` calls
 * from coming back into the component's source.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import MediaPreview from './components/MediaPreview.svelte';
import { i18n } from './i18n/i18n.svelte';
import {
	audioOptionState,
	decoderStatusLabel,
	diagnosticRows,
	durationLabel,
	nativeSupportLabel,
	trackHeading,
	trackOptionLabel
} from './media-preview-labels';
import type { AudioDiagnostics } from './media-audio';
import type { MediaTrackProperties } from './media-properties';

const DIAGNOSTICS: AudioDiagnostics = {
	status: 'running',
	contextState: 'running',
	contextSampleRate: 48000,
	pcmSampleRate: 48000,
	channels: 2,
	playbackRate: 1,
	targetBatchMs: 80,
	averageBatchMs: 79.48,
	queuedAheadMs: 501.24,
	activeNodes: 3,
	decodedBuffers: 12,
	scheduledBatches: 7,
	lateBatches: 1,
	worstLateMs: 9.46,
	trimmedLateMs: 0.5,
	droppedBatches: 0,
	possibleQueueGaps: 2,
	queueGapMs: 42.5,
	sourceDiscontinuities: 1,
	averageReadDecodeWaitMs: 3.21,
	worstReadDecodeWaitMs: 11.04,
	baseLatencyMs: 5.333,
	outputLatencyMs: 21.07,
	lookAheadTargetMs: 1000,
	prebufferTargetMs: 500,
	prebufferedAheadMs: 250.5,
	decoderStarts: 4,
	clockDriftMs: 12.34
};

const NETWORK = {
	requests: 10,
	failures: 1,
	cancelled: 2,
	inFlight: 0,
	averageHeadersMs: 12.46,
	worstHeadersMs: 30,
	lastStatus: 206
};

const TRACK: MediaTrackProperties = {
	id: 2,
	number: 2,
	type: 'audio',
	codec: 'ac3',
	codecParameter: null,
	internalCodec: null,
	name: null,
	language: null,
	isDefault: false,
	bitrate: 384000,
	width: null,
	height: null,
	channels: 2,
	sampleRate: 48000,
	canDecode: true
};

afterEach(() => i18n.set('en'));

/** One localized decision per row: en, then the same call under zh-CN. */
const CASES: { name: string; en: string; zh: string; call: () => string }[] = [
	{
		name: 'detail line while probing',
		en: 'Inspecting media with Mediabunny…',
		zh: '正在使用 Mediabunny 检查媒体…',
		call: () => i18n.t('components.mediaPreview.inspecting')
	},
	{
		name: 'file properties heading',
		en: 'File properties',
		zh: '文件属性',
		call: () => i18n.t('components.mediaPreview.fileProperties')
	},
	{
		name: 'duration with one decimal',
		en: '96.5 seconds',
		zh: '96.5 秒',
		call: () => durationLabel(96.54)
	},
	{
		name: 'duration absent from metadata',
		en: 'Not present in metadata',
		zh: '元数据中未提供',
		call: () => durationLabel(null)
	},
	{
		name: 'native support not probed',
		en: 'Not checked',
		zh: '未检查',
		call: () => nativeSupportLabel(null)
	},
	{
		name: 'native support probably',
		en: 'Probably',
		zh: '很可能支持',
		call: () => nativeSupportLabel('probably')
	},
	{
		name: 'native support maybe',
		en: 'Maybe',
		zh: '可能支持',
		call: () => nativeSupportLabel('maybe')
	},
	{
		name: 'native support refused',
		en: 'Not advertised by this browser',
		zh: '此浏览器未声明支持',
		call: () => nativeSupportLabel('')
	},
	{
		name: 'track heading',
		en: 'Audio track 2',
		zh: '音频轨道 2',
		call: () => trackHeading(TRACK)
	},
	{
		name: 'track heading, default track',
		en: 'Audio track 2 · Default',
		zh: '音频轨道 2 · 默认',
		call: () => trackHeading({ ...TRACK, isDefault: true })
	},
	{
		name: 'track option, unknown language',
		en: 'Track 2 · Unknown language · AC3',
		zh: '轨道 2 · 未知语言 · AC3',
		call: () => trackOptionLabel(TRACK)
	},
	{
		name: 'track option, named track keeps the engine title',
		en: 'Track 2 · English · AC3 · Surround 5.1',
		zh: '轨道 2 · English · AC3 · Surround 5.1',
		call: () =>
			trackOptionLabel({ ...TRACK, language: 'English', name: 'Surround 5.1' })
	},
	{
		name: 'decoder active',
		en: 'Active (WASM decoder)',
		zh: '活动中（WASM 解码器）',
		call: () =>
			decoderStatusLabel(TRACK, {
				decodedAudio: true,
				selectedAudioId: 2,
				wasmDecoderLoaded: true
			})
	},
	{
		name: 'decoder loaded for another track',
		en: 'Optional WASM decoder loaded',
		zh: '已加载可选的 WASM 解码器',
		call: () =>
			decoderStatusLabel(TRACK, {
				decodedAudio: false,
				selectedAudioId: 9,
				wasmDecoderLoaded: true
			})
	},
	{
		name: 'decoder available',
		en: 'Available',
		zh: '可用',
		call: () =>
			decoderStatusLabel(TRACK, {
				decodedAudio: false,
				selectedAudioId: null,
				wasmDecoderLoaded: false
			})
	},
	{
		name: 'decoder not loaded and undecodable',
		en: 'Optional WASM decoder not loaded',
		zh: '未加载可选的 WASM 解码器',
		call: () =>
			decoderStatusLabel(
				{ ...TRACK, canDecode: false },
				{ decodedAudio: false, selectedAudioId: null, wasmDecoderLoaded: false }
			)
	},
	{
		name: 'decoder unknown for a video track',
		en: 'Unknown',
		zh: '未知',
		call: () =>
			decoderStatusLabel(
				{ ...TRACK, type: 'video', codec: 'h264', canDecode: null },
				{ decodedAudio: false, selectedAudioId: null, wasmDecoderLoaded: false }
			)
	},
	{
		name: 'decoder unavailable to Mediabunny',
		en: 'Unavailable to Mediabunny',
		zh: 'Mediabunny 不可用',
		call: () =>
			decoderStatusLabel(
				{ ...TRACK, type: 'video', codec: 'av1', canDecode: false },
				{ decodedAudio: false, selectedAudioId: null, wasmDecoderLoaded: false }
			)
	},
	{
		name: 'audio options while loading',
		en: 'Loading decoder…',
		zh: '正在加载解码器…',
		call: () => audioOptionState(true, false)
	},
	{
		name: 'audio options decoded',
		en: 'Decoded audio',
		zh: '解码音频',
		call: () => audioOptionState(false, true)
	},
	{
		name: 'audio options native',
		en: 'Native audio',
		zh: '原生音频',
		call: () => audioOptionState(false, false)
	}
];

describe('MediaPreview localized labels', () => {
	for (const { name, en, zh, call } of CASES) {
		it(`${name} — en / zh-CN`, () => {
			i18n.set('en');
			expect(call()).toBe(en);
			i18n.set('zh-CN');
			expect(call()).toBe(zh);
		});
	}
});

describe('MediaPreview diagnostics table', () => {
	it('renders every row in English, keeping the previous precision', () => {
		i18n.set('en');
		const rows = diagnosticRows(DIAGNOSTICS, NETWORK);
		expect(rows).toEqual([
			{ label: 'Status / context', value: 'running / running' },
			{ label: 'PCM / context rate', value: '48000 / 48000 Hz · 2 channels' },
			{ label: 'PCM batch target / average', value: '80 / 79.5 ms' },
			{ label: 'Look-ahead / prebuffer target', value: '1000 / 500 ms of playback' },
			{ label: 'Prebuffered / decoder starts', value: '250.5 ms / 4' },
			{ label: 'Video vs audio clock drift', value: '12.3 ms' },
			{ label: 'Audio queued ahead', value: '501.2 ms · 3 nodes' },
			{ label: 'Decoded frames / scheduled batches', value: '12 / 7' },
			{ label: 'Late batches (above 5 ms) / worst', value: '1 / 9.5 ms' },
			{ label: 'Trimmed late PCM / dropped batches', value: '0.5 ms / 0' },
			{ label: 'Possible queue gaps / total', value: '2 / 42.5 ms' },
			{ label: 'Source discontinuities', value: '1' },
			{ label: 'Read/decode wait average / worst', value: '3.2 / 11.0 ms' },
			{ label: 'Base / output latency', value: '5.3 / 21.1 ms' },
			{ label: 'HTTP requests / failures / cancelled', value: '10 / 1 / 2' },
			{ label: 'HTTP headers average / worst', value: '12.5 / 30.0 ms' }
		]);
	});

	it('renders the same rows and values in Chinese', () => {
		i18n.set('zh-CN');
		const rows = diagnosticRows(DIAGNOSTICS, NETWORK);
		expect(rows.map((row) => row.label)).toEqual([
			'状态 / 上下文',
			'PCM / 上下文采样率',
			'PCM 批次目标 / 平均',
			'前瞻 / 预缓冲目标',
			'已预缓冲 / 解码器启动次数',
			'视频与音频时钟漂移',
			'已排队音频',
			'已解码帧 / 已调度批次',
			'迟到批次（超过 5 ms）/ 最差',
			'被裁剪的迟到 PCM / 丢弃批次',
			'可能的队列缺口 / 总计',
			'源不连续',
			'读取/解码等待 平均 / 最差',
			'基础 / 输出延迟',
			'HTTP 请求 / 失败 / 取消',
			'HTTP 响应头 平均 / 最差'
		]);
		// Units stay Latin and the numbers keep their precision; only the words
		// around them moved.
		expect(rows.map((row) => row.value)).toEqual([
			'running / running',
			'48000 / 48000 Hz · 2 声道',
			'80 / 79.5 ms',
			'1000 / 500 ms 的播放时长',
			'250.5 ms / 4',
			'12.3 ms',
			'501.2 ms · 3 个节点',
			'12 / 7',
			'1 / 9.5 ms',
			'0.5 ms / 0',
			'2 / 42.5 ms',
			'1',
			'3.2 / 11.0 ms',
			'5.3 / 21.1 ms',
			'10 / 1 / 2',
			'12.5 / 30.0 ms'
		]);
	});

	it('localizes the two absent-value cells instead of the old English fallbacks', () => {
		i18n.set('zh-CN');
		const rows = diagnosticRows(
			{ ...DIAGNOSTICS, clockDriftMs: null, outputLatencyMs: null },
			NETWORK
		);
		expect(rows[5].value).toBe('未在播放 ms');
		expect(rows[13].value).toBe('5.3 / 未知 ms');
		i18n.set('en');
		const english = diagnosticRows(
			{ ...DIAGNOSTICS, clockDriftMs: null, outputLatencyMs: null },
			NETWORK
		);
		expect(english[5].value).toBe('Not playing ms');
		expect(english[13].value).toBe('5.3 / Unknown ms');
	});
});

describe('nothing is frozen at import', () => {
	it('a locale switch changes what the labels and the table say', () => {
		i18n.set('en');
		const before = diagnosticRows(DIAGNOSTICS, NETWORK);
		const labelBefore = trackHeading(TRACK);
		i18n.set('zh-CN');
		const after = diagnosticRows(DIAGNOSTICS, NETWORK);
		const labelAfter = trackHeading(TRACK);
		expect(after).not.toEqual(before);
		expect(labelAfter).not.toBe(labelBefore);
		// Values are recomputed too, not snapshotted from the English pass.
		expect(after[1].value).not.toBe(before[1].value);
	});

	it('the rendered panel switches language without being re-imported', () => {
		// Server-side render exercises the template's `i18n.t()` call sites and
		// the `$derived` status line; `onMount` does not run here, so the panel
		// shows its initial (pre-probe) state.
		i18n.set('en');
		const english = render(MediaPreview, { props: { url: 'blob:preview', name: 'clip.mp4' } }).body;
		expect(english).toContain('aria-label="Media preview"');
		expect(english).toContain('File properties');
		expect(english).toContain('Inspecting media with Mediabunny…');
		i18n.set('zh-CN');
		const chinese = render(MediaPreview, { props: { url: 'blob:preview', name: 'clip.mp4' } }).body;
		expect(chinese).toContain('aria-label="媒体预览"');
		expect(chinese).toContain('文件属性');
		expect(chinese).toContain('正在使用 Mediabunny 检查媒体…');
		expect(chinese).not.toContain('File properties');
		expect(chinese).not.toContain('Inspecting media with Mediabunny…');
	});

	it('the component source has no browser-locale or bare toFixed formatting left', () => {
		const src = readFileSync(
			join(process.cwd(), 'src', 'lib', 'components', 'MediaPreview.svelte'),
			'utf8'
		);
		expect(src).not.toMatch(/\.toLocale(?:String|DateString|TimeString)\(/);
		expect(src).not.toMatch(/\.toFixed\(/);
		// The helpers must actually be used, not merely imported.
		expect(src).toMatch(/\bformatBytes\(/);
		expect(src).toMatch(/\bdurationLabel\(/);
		expect(src).toMatch(/\bdiagnosticRows\(/);
		expect(src).toMatch(/\bdecoderStatusLabel\(/);
	});
});
