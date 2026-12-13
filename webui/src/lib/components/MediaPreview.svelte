<script lang="ts">
	import { onMount } from 'svelte';
	import { mediaPreviewKind } from '$lib/public-share';
	import { formatBytes } from '$lib/format';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { readMediaProperties, type MediaProperties } from '$lib/media-properties';
	import { automaticDecodedTrack, MediaAudioSync, type AudioDiagnostics } from '$lib/media-audio';
	import {
		audioOptionState,
		decoderStatusLabel,
		diagnosticRows,
		durationLabel,
		nativeSupportLabel,
		trackHeading,
		trackOptionLabel,
		type NetworkDiagnostics
	} from '$lib/media-preview-labels';
	import { Play, Pause, Volume2, VolumeX, Maximize, Minimize, Loader2 } from '@lucide/svelte';

	let { url, name, onclose, mediaKind }: { url: string; name: string; onclose?: () => void; mediaKind?: 'video' | 'audio' } = $props();
	/** Which fixed sentence the status line shows; engine error text is separate. */
	let detailKey = $state<'inspecting' | 'metadata' | 'unavailable'>('inspecting');
	let inspectionError = $state('');
	let playbackError = $state(false);
	let poster = $state<string>();
	let properties = $state<MediaProperties | null>(null);
	let fileSize = $state<number | null>(null);
	let player = $state<HTMLMediaElement>();
	let seeking = $state(false);
	/** `null` until probed; `''` is a real "not supported" answer from the browser. */
	let nativeSupport = $state<CanPlayTypeResult | null>(null);
	const kind = $derived(mediaKind ?? mediaPreviewKind(name));
	const ac3Tracks = $derived(properties?.tracks.filter(track => track.type === 'audio' && ['ac3', 'eac3'].includes(track.codec ?? '')) ?? []);
	let selectedAudioId = $state<number | null>(null);
	let audioLoading = $state(false);
	let audioBuffering = $state(false);
	let decodedAudio = $state(false);
	let wasmDecoderLoaded = $state(false);
	let audioError = $state('');
	let audioVolume = $state(1);
	let soundMuted = $state(false);
	let playerFrame = $state<HTMLDivElement>();
	let paused = $state(true);
	let hasPlayed = $state(false);
	let position = $state(0);
	let playerDuration = $state(0);
	let playbackRate = $state(1);
	let fullscreen = $state(false);
	const duration = $derived(playerDuration || properties?.duration || 0);
	let audioSync: MediaAudioSync | undefined;
	let audioInput: import('mediabunny').Input | undefined;
	let audioContext: AudioContext | undefined;
	let audioGeneration = 0;
	let diagnosticsOpen = $state(false);
	let audioDiagnostics = $state<AudioDiagnostics | null>(null);
	let networkDiagnostics = $state<NetworkDiagnostics>({ requests: 0, failures: 0, cancelled: 0, inFlight: 0, averageHeadersMs: 0, worstHeadersMs: 0, lastStatus: 0 });
	/** '' until the operator asks for a copy; then which outcome to report. */
	let copyState = $state<'' | 'copied' | 'failed'>('');
	let networkStats = { requests: 0, failures: 0, cancelled: 0, inFlight: 0, totalHeadersMs: 0, worstHeadersMs: 0, lastStatus: 0 };

	/** The fixed status sentence, recomposed when the language changes. */
	const detailText = $derived(
		detailKey === 'inspecting'
			? i18n.t('components.mediaPreview.inspecting')
			: detailKey === 'metadata'
				? i18n.t('components.mediaPreview.metadataRead')
				: i18n.t('components.mediaPreview.metadataUnavailable')
	);
	/** Diagnostics rows: labels are copy, values are locale-formatted numbers. */
	const diagnosticTable = $derived(
		audioDiagnostics ? diagnosticRows(audioDiagnostics, networkDiagnostics) : []
	);

	function updateDiagnostics() {
		if (audioSync) audioDiagnostics = audioSync.getDiagnostics();
		const { totalHeadersMs, ...stats } = networkStats;
		networkDiagnostics = { ...stats, averageHeadersMs: totalHeadersMs / Math.max(1, stats.requests - stats.inFlight) };
	}

	$effect(() => {
		const active = decodedAudio;
		if (!diagnosticsOpen) return;
		updateDiagnostics();
		if (!active) return;
		// Poll only while the panel is visible, not on every decoded frame.
		const timer = setInterval(updateDiagnostics, 500);
		return () => clearInterval(timer);
	});

	function diagnosticReport() {
		return JSON.stringify({ browser: navigator.userAgent, codec: ac3Tracks.find(track => track.id === selectedAudioId)?.codec, audio: audioDiagnostics, network: networkDiagnostics }, null, 2);
	}

	async function copyDiagnostics() {
		updateDiagnostics();
		try { await navigator.clipboard.writeText(diagnosticReport()); copyState = 'copied'; }
		catch { copyState = 'failed'; }
	}

	function timeLabel(time: number) {
		const seconds = Math.max(0, Math.floor(Number.isFinite(time) ? time : 0));
		const hours = Math.floor(seconds / 3600);
		const minutes = Math.floor(seconds / 60) % 60;
		return `${hours ? `${hours}:${String(minutes).padStart(2, '0')}` : Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
	}

	async function togglePlayback() {
		if (!player || audioLoading) return;
		if (audioBuffering || !player.paused) {
			if (audioSync) audioSync.pause(); else player.pause();
			return;
		}
		resumeDecodedAudio();
		if (audioSync) { audioSync.play(); return; }
		try { await player.play(); } catch { playbackError = true; }
	}

	function setVolume(volume: number) {
		audioVolume = Math.max(0, Math.min(1, volume));
		if (player) player.volume = audioVolume;
		audioSync?.setVolume(soundMuted ? 0 : audioVolume);
	}

	function toggleMute() {
		soundMuted = !soundMuted;
		if (player && !decodedAudio) player.muted = soundMuted;
		audioSync?.setVolume(soundMuted ? 0 : audioVolume);
	}

	function seek(time: number) {
		if (player && duration > 0) player.currentTime = Math.max(0, Math.min(duration, time));
	}

	async function toggleFullscreen() {
		try {
			if (document.fullscreenElement === playerFrame) await document.exitFullscreen();
			else await playerFrame?.requestFullscreen();
		} catch { /* The browser may not expose the Fullscreen API. */ }
	}

	function playerKey(event: KeyboardEvent) {
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
		if (event.target instanceof HTMLButtonElement && (event.code === 'Space' || event.key === 'Enter')) return;
		if (event.code === 'Space' || event.key === 'k') { event.preventDefault(); void togglePlayback(); }
		else if (event.key === 'm') { event.preventDefault(); toggleMute(); }
		else if (event.key === 'f' && kind === 'video') { event.preventDefault(); void toggleFullscreen(); }
		else if (event.key === 'ArrowLeft') { event.preventDefault(); seek(position - 5); }
		else if (event.key === 'ArrowRight') { event.preventDefault(); seek(position + 5); }
	}

	// Decoder wording lives in lib/media-preview-labels.ts so it can be tested
	// without a browser media stack.

	function stopDecodedAudio() {
		audioGeneration++;
		audioSync?.dispose();
		updateDiagnostics();
		audioSync = undefined;
		audioInput?.dispose();
		audioInput = undefined;
		void audioContext?.close().catch(() => {});
		audioContext = undefined;
		decodedAudio = false;
		audioLoading = false;
		if (player) player.muted = soundMuted;
	}

	function resumeDecodedAudio() {
		if (!audioContext) return;
		const generation = audioGeneration;
		void audioContext.resume().catch(error => {
			if (generation === audioGeneration) audioError = error instanceof Error ? error.message : i18n.t('components.mediaPreview.error.audioStart');
		});
	}

	async function enableDecodedAudio(automatic = false) {
		if (!player || selectedAudioId == null) return;
		const wasPlaying = !player.paused;
		player.pause();
		stopDecodedAudio();
		const generation = audioGeneration;
		audioLoading = true;
		audioError = '';
		audioDiagnostics = null;
		copyState = '';
		const requests = { requests: 0, failures: 0, cancelled: 0, inFlight: 0, totalHeadersMs: 0, worstHeadersMs: 0, lastStatus: 0 };
		networkStats = requests;
		try {
			// Open/resume Web Audio in the button gesture, before fetching WASM.
			// Match the PCM rate: resampling each short source independently can
			// introduce high-frequency artifacts at its boundaries.
			const sampleRate = ac3Tracks.find(track => track.id === selectedAudioId)?.sampleRate;
			audioContext = new AudioContext(sampleRate ? { sampleRate } : undefined);
			// Automatic preparation must not wait indefinitely for an autoplay
			// grant. Native Play/control gestures resume the prepared context.
			if (automatic) resumeDecodedAudio();
			else await audioContext.resume();
			const [{ registerAc3Decoder }, m] = await Promise.all([import('@mediabunny/ac3'), import('$lib/media-readers')]);
			if (generation !== audioGeneration) return;
			registerAc3Decoder();
			wasmDecoderLoaded = true;
			audioInput = new m.Input({
				formats: [m.MP4, m.QTFF, m.MATROSKA, m.WEBM],
				source: new m.UrlSource(url, {
					maxCacheSize: 4 * 1024 * 1024,
					getRetryDelay: () => null,
					fetchFn: async (request, init) => {
						const before = performance.now();
						requests.requests++; requests.inFlight++;
						try {
							const response = await fetch(request, {
								...init, redirect: 'error',
								signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), AbortSignal.timeout(15000)])
							});
							requests.lastStatus = response.status;
							if (!response.ok) requests.failures++;
							return response;
						} catch (error) {
							if (error instanceof DOMException && error.name === 'AbortError') requests.cancelled++;
							else requests.failures++;
							throw error;
						} finally {
							const elapsed = performance.now() - before;
							requests.inFlight--; requests.totalHeadersMs += elapsed;
							requests.worstHeadersMs = Math.max(requests.worstHeadersMs, elapsed);
						}
					}
				})
			});
			const track = (await audioInput.getAudioTracks()).find(track => track.id === selectedAudioId);
			if (generation !== audioGeneration) return;
			if (!track || !['ac3', 'eac3'].includes(await track.getCodec() ?? '') || !await track.canDecode()) {
				throw new Error(i18n.t('components.mediaPreview.error.trackDecode'));
			}
			if (generation !== audioGeneration) return;
			audioSync = new MediaAudioSync(player, audioContext, new m.AudioBufferSink(track), error => {
				stopDecodedAudio();
				audioError = error instanceof Error ? error.message : i18n.t('components.mediaPreview.error.decode');
			}, value => audioBuffering = value);
			audioSync.setVolume(soundMuted ? 0 : audioVolume);
			decodedAudio = true;
			if (wasPlaying) audioSync.play();
		} catch (error) {
			if (generation === audioGeneration) {
				stopDecodedAudio();
				audioError = error instanceof Error ? error.message : i18n.t('components.mediaPreview.error.decode');
			}
		} finally {
			if (generation === audioGeneration) audioLoading = false;
		}
	}

	onMount(() => {
		let cancelled = false;
		// Resume while a control gesture is active, including native controls.
		const mountedPlayer = player;
		const mountedFrame = playerFrame;
		mountedFrame?.addEventListener('keydown', playerKey);
		const updatePlayer = () => {
			if (!mountedPlayer) return;
			paused = mountedPlayer.paused;
			position = mountedPlayer.currentTime;
			playerDuration = Number.isFinite(mountedPlayer.duration) ? mountedPlayer.duration : 0;
			playbackRate = mountedPlayer.playbackRate;
			if (!paused) hasPlayed = true;
		};
		const updateVolume = () => {
			if (!mountedPlayer) return;
			audioVolume = mountedPlayer.volume;
			if (!decodedAudio) soundMuted = mountedPlayer.muted;
			audioSync?.setVolume(soundMuted ? 0 : audioVolume);
		};
		const updateFullscreen = () => { fullscreen = document.fullscreenElement === playerFrame; };
		const playbackEvents = ['loadedmetadata', 'durationchange', 'timeupdate', 'play', 'pause', 'ended', 'ratechange'];
		for (const event of playbackEvents) mountedPlayer?.addEventListener(event, updatePlayer);
		mountedPlayer?.addEventListener('volumechange', updateVolume);
		document.addEventListener('fullscreenchange', updateFullscreen);
		updatePlayer();
		updateVolume();
		mountedPlayer?.addEventListener('pointerdown', resumeDecodedAudio, true);
		mountedPlayer?.addEventListener('keydown', resumeDecodedAudio, true);
		mountedPlayer?.addEventListener('play', resumeDecodedAudio);
		const controller = new AbortController();
		let input: import('mediabunny').Input | undefined;
		// Metadata/frame probing is capped independently of native playback.
		// Never load the whole file merely to inspect a large video.
		let readBytes = 0;
		const deadline = setTimeout(() => {
			controller.abort();
			input?.dispose();
		}, 15000);
		void (async () => {
			try {
				const m = await import('$lib/media-readers');
				if (cancelled) return;
				input = new m.Input({
					formats: [m.MP4, m.QTFF, m.MATROSKA, m.WEBM, m.MP3, m.WAVE, m.OGG, m.FLAC, m.ADTS],
					source: new m.CustomSource({
						maxCacheSize: 4 * 1024 * 1024,
						getSize: async () => {
							const response = await fetch(url, { method: 'HEAD', signal: controller.signal, redirect: 'error' });
							if (!response.ok) throw new Error(i18n.t('components.mediaPreview.error.expired'));
							const length = Number(response.headers.get('Content-Length'));
							if (!Number.isSafeInteger(length) || length <= 0) throw new Error(i18n.t('components.mediaPreview.error.size'));
							if (!cancelled) fileSize = length;
							return length;
						},
						read: async (start, end) => {
							if (end - start > 1024 * 1024 || readBytes + end - start > 16 * 1024 * 1024) {
								throw new Error(i18n.t('components.mediaPreview.error.budget'));
							}
							readBytes += end - start;
							const response = await fetch(url, {
								headers: { Range: `bytes=${start}-${end - 1}` },
								signal: controller.signal, redirect: 'error'
							});
							if (response.status !== 206 || Number(response.headers.get('Content-Length')) !== end - start) {
								await response.body?.cancel();
								throw new Error(i18n.t('components.mediaPreview.error.range'));
							}
							const bytes = new Uint8Array(await response.arrayBuffer());
							if (bytes.length !== end - start) throw new Error(i18n.t('components.mediaPreview.error.changed'));
							return bytes;
						}
					})
				});
				const nextProperties = await readMediaProperties(input);
				if (cancelled) return;
				properties = nextProperties;
				const audioTracks = nextProperties.tracks.filter(track => track.type === 'audio' && ['ac3', 'eac3'].includes(track.codec ?? ''));
				selectedAudioId = (audioTracks.find(track => track.isDefault) ?? audioTracks[0])?.id ?? null;
				const capability = player?.canPlayType(nextProperties.mimeType);
				nativeSupport = capability ?? '';
				if (player) {
					const automaticTrack = automaticDecodedTrack(nextProperties.tracks, type => player!.canPlayType(type));
					if (automaticTrack != null) {
						selectedAudioId = automaticTrack;
						void enableDecodedAudio(true);
					}
				}
				const video = await input.getPrimaryVideoTrack();
				if (cancelled) return;
				detailKey = 'metadata';
				if (video && await video.canDecode()) {
					const sink = new m.CanvasSink(video, { width: 480 });
					const frame = await sink.getCanvas(Math.max(0, await video.getFirstTimestamp()));
					if (!cancelled && frame) {
						const canvas = document.createElement('canvas');
						canvas.width = frame.canvas.width;
						canvas.height = frame.canvas.height;
						canvas.getContext('2d')?.drawImage(frame.canvas, 0, 0);
						poster = canvas.toDataURL('image/jpeg', 0.8);
					}
				}
			} catch (error) {
				if (!cancelled) {
					if (detailKey === 'inspecting') detailKey = 'unavailable';
					inspectionError = error instanceof Error ? error.message : i18n.t('components.mediaPreview.inspectionUnavailable');
				}
			} finally {
				clearTimeout(deadline);
				input?.dispose();
			}
		})();
		return () => {
			mountedFrame?.removeEventListener('keydown', playerKey);
			mountedPlayer?.pause();
			for (const event of playbackEvents) mountedPlayer?.removeEventListener(event, updatePlayer);
			mountedPlayer?.removeEventListener('volumechange', updateVolume);
			document.removeEventListener('fullscreenchange', updateFullscreen);
			mountedPlayer?.removeEventListener('pointerdown', resumeDecodedAudio, true);
			mountedPlayer?.removeEventListener('keydown', resumeDecodedAudio, true);
			mountedPlayer?.removeEventListener('play', resumeDecodedAudio);
			stopDecodedAudio();
			cancelled = true;
			clearTimeout(deadline);
			controller.abort();
			input?.dispose();
		};
	});
</script>

<section class="my-4 space-y-3 rounded-lg border border-border p-4" aria-label={i18n.t('components.mediaPreview.aria')}>
	<div class="flex items-center justify-between gap-3">
		<h2 class="min-w-0 truncate font-medium">{name}</h2>
		{#if onclose}<button type="button" onclick={onclose} class="rounded-md border px-3 py-1 text-sm">{i18n.t('components.mediaPreview.close')}</button>{/if}
	</div>
	<div bind:this={playerFrame} class="media-player overflow-hidden rounded bg-black text-white" role="group" aria-label={i18n.t('components.mediaPreview.playerAria')}>
		{#if kind === 'video'}
			<div class="media-picture relative">
				<!-- svelte-ignore a11y_media_has_caption -->
				<video bind:this={player} src={url} {poster} preload="metadata" playsinline onerror={() => { playbackError = true; seeking = false; }} onseeking={() => seeking = true} onseeked={() => seeking = false} class="aspect-video max-h-96 w-full object-contain"></video>
				<button type="button" aria-label={audioBuffering ? i18n.t('components.mediaPreview.cancelAudioBufferingAria') : !hasPlayed ? i18n.t('components.mediaPreview.playVideoAria') : paused ? i18n.t('components.mediaPreview.resumeVideoAria') : i18n.t('components.mediaPreview.pauseVideoAria')} disabled={audioLoading} onclick={() => void togglePlayback()} class="absolute inset-0 flex items-center justify-center disabled:opacity-60">
					{#if audioBuffering}<span class="flex size-16 items-center justify-center rounded-full bg-black/70"><Loader2 size={32} class="animate-spin" /></span>{:else if paused}<span class="flex size-16 items-center justify-center rounded-full bg-black/70 shadow-lg"><Play size={32} fill="currentColor" /></span>{/if}
				</button>
			</div>
		{:else}
			<audio bind:this={player} src={url} preload="metadata" onerror={() => { playbackError = true; seeking = false; }} onseeking={() => seeking = true} onseeked={() => seeking = false}></audio>
		{/if}
		{#if hasPlayed || kind === 'audio'}
			<div class="flex shrink-0 items-center gap-2 bg-black/90 px-3 py-2 text-xs sm:gap-3" aria-label={i18n.t('components.mediaPreview.controlsAria')}>
				<button type="button" aria-label={audioBuffering ? i18n.t('components.mediaPreview.cancelBuffering') : paused ? i18n.t('components.mediaPreview.play') : i18n.t('components.mediaPreview.pause')} disabled={audioLoading} onclick={() => void togglePlayback()} class="shrink-0 rounded p-1 hover:bg-white/20">{#if paused && !audioBuffering}<Play size={20} />{:else}<Pause size={20} />{/if}</button>
				<input type="range" aria-label={i18n.t('components.mediaPreview.seekAria')} min="0" max={Math.max(duration, 1)} step="0.1" value={position} disabled={!duration} oninput={event => seek(event.currentTarget.valueAsNumber)} class="min-w-0 flex-1 accent-sky-400" />
				<span class="shrink-0 tabular-nums">{timeLabel(position)}<span class="hidden sm:inline"> / {timeLabel(duration)}</span></span>
				<select aria-label={i18n.t('components.mediaPreview.speedAria')} value={playbackRate} onchange={event => { if (player) player.playbackRate = Number(event.currentTarget.value); }} class="w-12 shrink-0 rounded bg-black text-white">
					{#each [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as rate}<option value={rate}>{rate}×</option>{/each}
				</select>
				<button type="button" aria-label={soundMuted ? i18n.t('components.mediaPreview.unmute') : i18n.t('components.mediaPreview.mute')} onclick={toggleMute} class="shrink-0 rounded p-1 hover:bg-white/20">{#if soundMuted || audioVolume === 0}<VolumeX size={20} />{:else}<Volume2 size={20} />{/if}</button>
				<input type="range" aria-label={i18n.t('components.mediaPreview.volumeAria')} min="0" max="1" step="0.01" value={audioVolume} oninput={event => setVolume(event.currentTarget.valueAsNumber)} class="w-12 shrink-0 accent-sky-400 sm:w-20" />
				{#if kind === 'video'}<button type="button" aria-label={fullscreen ? i18n.t('components.mediaPreview.exitFullscreen') : i18n.t('components.mediaPreview.enterFullscreen')} onclick={() => void toggleFullscreen()} class="shrink-0 rounded p-1 hover:bg-white/20">{#if fullscreen}<Minimize size={20} />{:else}<Maximize size={20} />{/if}</button>{/if}
			</div>
		{/if}
	</div>
	{#if audioBuffering}<p role="status" class="text-xs text-muted-foreground">{i18n.t('components.mediaPreview.buffering')}</p>{/if}
	{#if playbackError}<p class="text-sm text-muted-foreground">{i18n.t('components.mediaPreview.playbackFailed')}</p>{/if}
	{#if ac3Tracks.length}
		<details class="space-y-2 rounded-md border border-border p-3 text-sm">
			<summary class="cursor-pointer font-medium">{i18n.t('components.mediaPreview.audioOptions')} · {audioOptionState(audioLoading, decodedAudio)}</summary>
			<label for="decoded-audio-track" class="block font-medium">{i18n.t('components.mediaPreview.decodedTrackLabel')}</label>
			<select id="decoded-audio-track" bind:value={selectedAudioId} disabled={audioLoading} onchange={() => { if (decodedAudio) void enableDecodedAudio(); }} class="w-full rounded-md border bg-background p-2">
				{#each ac3Tracks as track (track.id)}<option value={track.id}>{trackOptionLabel(track)}</option>{/each}
			</select>
			<button type="button" disabled={audioLoading} onclick={() => { if (decodedAudio) stopDecodedAudio(); else void enableDecodedAudio(); }} class="rounded-md border px-3 py-1">{audioLoading ? i18n.t('components.mediaPreview.audioState.loading') : decodedAudio ? i18n.t('components.mediaPreview.useNative') : i18n.t('components.mediaPreview.enableDecoded')}</button>
			<p class="text-xs text-muted-foreground">{i18n.t('components.mediaPreview.ac3Blurb')}</p>
		</details>
	{/if}
	{#if audioError}<p role="alert" class="text-sm text-destructive-foreground">{audioError}</p>{/if}
	{#if ac3Tracks.length}
		<details class="rounded-md border border-border p-3 text-sm" ontoggle={event => diagnosticsOpen = event.currentTarget.open}>
			<summary class="cursor-pointer font-medium">{i18n.t('components.mediaPreview.diagnosticsTitle')}</summary>
			{#if audioDiagnostics}
				<dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
					{#each diagnosticTable as row}<dt>{row.label}</dt><dd>{row.value}</dd>{/each}
				</dl>
				<p class="mt-3 text-xs text-muted-foreground">{i18n.t('components.mediaPreview.countersNote')}</p>
				<button type="button" onclick={() => void copyDiagnostics()} class="mt-3 rounded-md border px-3 py-1 text-xs">{i18n.t('components.mediaPreview.copyDiagnostics')}</button>
				{#if copyState}<p role="status" class="mt-1 text-xs">{copyState === 'copied' ? i18n.t('components.mediaPreview.copied') : i18n.t('components.mediaPreview.copyFailed')}</p>{/if}
				<pre class="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs" aria-label={i18n.t('components.mediaPreview.reportAria')}>{diagnosticReport()}</pre>
			{:else}<p class="mt-3 text-xs text-muted-foreground">{i18n.t('components.mediaPreview.diagnosticsEmpty')}</p>{/if}
		</details>
	{/if}
	<p class="text-xs text-muted-foreground">{detailText}</p>
	{#if seeking}<p role="status" class="text-sm text-muted-foreground">{i18n.t('components.mediaPreview.seeking')}</p>{/if}
	<details class="rounded-md border border-border p-3 text-sm">
		<summary class="cursor-pointer font-medium">{i18n.t('components.mediaPreview.fileProperties')}</summary>
		<dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
			<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.file')}</dt><dd class="break-all">{name}</dd>
			<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.size')}</dt><dd>{fileSize != null ? formatBytes(fileSize) : i18n.t('components.mediaPreview.unavailable')}</dd>
			{#if properties}
				<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.container')}</dt><dd>{properties.container}</dd>
				<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.mimeType')}</dt><dd class="break-all">{properties.mimeType}</dd>
				<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.duration')}</dt><dd>{durationLabel(properties.duration)}</dd>
				<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.nativeSupportLabel')}</dt><dd>{nativeSupportLabel(nativeSupport)}</dd>
			{/if}
		</dl>
		{#if properties}
			{#each properties.tracks as track (track.id)}
				<div class="mt-3 rounded border border-border p-3">
					<h3 class="font-medium">{trackHeading(track)}</h3>
					<dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
						<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.codec')}</dt><dd class="break-all">{track.codec ?? i18n.t('components.mediaPreview.unrecognized')}{track.internalCodec ? ` (${track.internalCodec})` : ''}</dd>
						{#if track.codecParameter}<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.codecIdentifier')}</dt><dd class="break-all">{track.codecParameter}</dd>{/if}
						{#if track.name}<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.title')}</dt><dd class="break-all">{track.name}</dd>{/if}
						{#if track.language && track.language !== 'und'}<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.language')}</dt><dd>{track.language}</dd>{/if}
						{#if track.width && track.height}<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.dimensions')}</dt><dd>{track.width} × {track.height}</dd>{/if}
						{#if track.channels}<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.channels')}</dt><dd>{track.channels}</dd>{/if}
						{#if track.sampleRate}<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.sampleRate')}</dt><dd>{track.sampleRate} Hz</dd>{/if}
						{#if track.bitrate}<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.bitrate')}</dt><dd>{Math.round(track.bitrate / 1000)} kbps</dd>{/if}
						<dt class="text-muted-foreground">{i18n.t('components.mediaPreview.decoding')}</dt><dd>{decoderStatusLabel(track, { decodedAudio, selectedAudioId, wasmDecoderLoaded })}</dd>
					</dl>
					{#if track.type === 'audio' && ['ac3', 'eac3'].includes(track.codec ?? '')}
						<p class="mt-2 text-xs text-muted-foreground">{i18n.t('components.mediaPreview.ac3TrackNote')}</p>
					{:else if track.type === 'audio' && track.codec === 'dts'}
						<p class="mt-2 text-xs text-muted-foreground">{i18n.t('components.mediaPreview.dtsTrackNote')}</p>
					{/if}
				</div>
			{/each}
			{#if properties.trackCount > properties.tracks.length}<p class="mt-2 text-xs text-muted-foreground">{i18n.t('components.mediaPreview.tracksTruncated', { shown: properties.tracks.length, total: properties.trackCount })}</p>{/if}
			{#if !properties.tracks.some(track => track.type === 'audio')}<p class="mt-2 text-xs text-muted-foreground">{i18n.t('components.mediaPreview.noAudioTrack')}</p>{/if}
			<p class="mt-3 text-xs text-muted-foreground">{i18n.t('components.mediaPreview.containerSupportNote')}</p>
		{/if}
	</details>
	{#if inspectionError}<p class="text-xs text-muted-foreground">{inspectionError}</p>{/if}
</section>

<style>
	.media-player:fullscreen { display: flex; flex-direction: column; width: 100%; height: 100%; border-radius: 0; }
	.media-player:fullscreen .media-picture { flex: 1; min-height: 0; }
	.media-player:fullscreen video { width: 100%; height: 100%; max-height: none; }
</style>
