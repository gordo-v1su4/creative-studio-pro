<script lang="ts" module>
	import { liveSteering } from '$lib/ui/live-steering.svelte';
	import LiveMarkLayer from '$lib/ui/chat/LiveMarkLayer.svelte';
	import type { SpeedPoint } from '$lib/media/speed-curve';
	/**
	 * What the player plays and where its edits go. A selection (the shift-clicked beats)
	 * saves trims and ramps onto the takes themselves, as their defaults, and can be pushed
	 * into a new cut. A cut saves trims, ramps and order onto the cut only.
	 */
	/** mixUrl: play this version's built sound mix instead of the takes' own audio and the song. */
	export type PlayerSource = { kind: 'selection' } | { kind: 'cut'; cutId: string; version?: number; mixUrl?: string };
	/** What lanes drawn under the player's picture lane (Sound's layers) need to line up with it. */
	export type LaneView = {
		/** Program seconds at the playhead, and the cut's length. */
		time: number; total: number; seek: (seconds: number) => void;
		/** Each entry where it plays, with its take's own peaks when it has sound. */
		clips: Array<{ start: number; length: number; wave: number[] | null; in: number; out: number; speed: SpeedPoint[] | undefined }>;
		/** The lanes' zoom (1 = the whole cut fits) and how far they are scrolled, in px, so Sound's lanes follow the picture row. */
		zoom: number;
		x: number;
		/** Scrolls the picture row (and so the lanes) by this many px: a sideways trackpad swipe over the lanes. */
		scroll: (dx: number) => void;
	};
</script>

<script lang="ts">
	import { onMount, untrack, type Snippet } from 'svelte';
	import type { CutEntry, CutMusic, Project } from '$lib/domain/schemas';
	import { cutVersionEntries, cutsOf, nextCutName } from '$lib/domain/cuts';
	import { isSlateId, slateUrl } from '$lib/domain/slate';
	import { attachCanvas, estimateBankBytes, getResidentBudget, loadBank, loadClipBlob, loadClipMetadata, pinBank, stripUrl, unpinBank } from '$lib/media/gpu/clipBanks';
	import { stripFrameStyle, stripIndex } from '$lib/media/strips';
	import { canOpenUnread, readTimes, unreadTimes } from '$lib/media/timeline-open';
	import { clampSpeed, fractionAtProgram, isFlat, normalizeSpeed, programElapsed, rateAt } from '$lib/media/speed-curve';
	import { reviewSequence } from '$lib/ui/review-sequence.svelte';
	import Timeline, { type TimelineClip } from '$lib/ui/timeline/Timeline.svelte';
	import MarkerLane from '$lib/ui/cut/MarkerLane.svelte';
	import { acceptAll, type TrimSuggestion } from '$lib/domain/trim-suggest';
	import type { MatchedEntry } from '$lib/domain/music';
	import { loadPeaks } from '$lib/media/waveform';
	import Toggle from '$lib/ui/controls/Toggle.svelte';
	import Pick from '$lib/ui/controls/Pick.svelte';
	import { cutKey, framesElapsed, frameTimecode, timecode } from '$lib/domain/viewer-keys';
	import { cutEditsOpen, cutFps, dropPicked, joinRamps, layRamp, moveRun, pickedRun, pickEntries, splitEntry, splitPoint, wholeFrame, type Picking } from '$lib/domain/cut-edits';
	import ModifyWindow from '$lib/ui/cut/ModifyWindow.svelte';
	import { canRedo, canUndo, emptyHistory, record, redo, redoLabel, undo, undoLabel } from '$lib/domain/undo-history';
	import { shotCardFacts } from '$lib/domain/shot-card';
	import { pickFor } from '$lib/domain/takes';
	import { saveQueue } from '$lib/ui/save-queue';
	import FrameCounter from '$lib/ui/cut/FrameCounter.svelte';
	import { counterView, toggleCounter } from '$lib/ui/cut/frame-counter.svelte';
	import { counterText, takeFrame, takeFrames } from '$lib/domain/frame-counter';
	import { shortName, shotCode } from '$lib/domain/shot-card';

	/**
	 * Rough-cut review of a selection or a cut: each clip's kept span (in → out) plays
	 * back to back in order with its own sound and speed ramp, looping. Trims, ramps and
	 * order are edited on the timeline below and saved per the source (see PlayerSource).
	 * Keys: space pause · ←/→ one frame (shift: 10) · ↑/↓ previous/next clip ·
	 * I / O set in / out · Esc close.
	 */
	let { project, onUpdated, source = { kind: 'selection' }, onclose, inline = false, lanes = 'edit', facts = '', actions, below, side, lead, detailsHost = null, entry = $bindable(0), time = $bindable(0), startAt = null, onstarted, levels, audition = null, onauditionend }: {
		project: Project; onUpdated: (project: Project) => void; source?: PlayerSource; onclose?: () => void;
		/**
		 * Sound's lane switches and faders, heard while playing (not only in the built mix): the takes' own sound and the
		 * song. A level above 0 dB plays at full volume here; the built mix applies it. Ignored while a built mix plays.
		 */
		levels?: { take?: LaneLevel; music?: LaneLevel };
		/**
		 * Score listening (#146): a score take heard against the picture. While set it plays in place of the song (and of a
		 * built mix), the takes' own sound is silent, and the cut plays once from the start; a pause or the cut's end
		 * calls `onauditionend`. Nothing is placed or saved: clear it and the cut's own song and lanes are back.
		 */
		audition?: CutMusic | null;
		onauditionend?: () => void;
		/**
		 * Drawn in the work area as a step of the Cut stage rather than over the page (slice 7): it opens paused,
		 * Esc does not close it, and the selected entry's details go to the dock (detailsHost).
		 */
		inline?: boolean;
		/** Inline only. 'edit': the full lanes (Picture). 'mix': the picture lane, then `below` (Sound's layers). */
		lanes?: 'edit' | 'mix';
		/** Inline only: the header's line of facts (domain/cut-stage cutBar). */
		facts?: string;
		/** Inline only: buttons at the end of the header (Lock, Build mix). */
		actions?: Snippet;
		/** Inline 'mix' only: rows under the picture lane, given where the playhead is. */
		below?: Snippet<[LaneView]>;
		/** Inline 'mix' only: Sound's settings rows, under the lanes on the same header column. */
		side?: Snippet<[LaneView]>;
		/** Inline only: a key at the start of the header (Sound's list toggle). */
		lead?: Snippet;
		detailsHost?: HTMLElement | null;
		/** The entry at the playhead; set it to jump there (the Cut outline does). */
		entry?: number;
		/** Program seconds at the playhead, read-only for the caller (what's on screen for the Agent). */
		time?: number;
		/** Program seconds to open at, once the clips are laid out (the A/B flip, an Editor's note); then `onstarted`. */
		startAt?: number | null;
		onstarted?: () => void;
	} = $props();

	const MAX_HEIGHT = 288;
	const MIN_SPAN = 0.2;

	let canvas = $state<HTMLCanvasElement>();
	// Bound in either layout (over the page, or inline in the Cut stage), so it is state.
	let seekPreview = $state() as unknown as HTMLVideoElement;
	let previewVisible = $state(false);
	let previewSource = '';
	let previewTarget = -1;
	let previewEpoch = 0;
	let previewObjectUrl = '';
	const LOOK_AHEAD = 3;
	type Voice = { audio: HTMLAudioElement; src: string; target: number; objectUrl: string };
	type LaneLevel = { mute: boolean; gain_db: number };
	const voices = new Map<string, Voice>();
	/** id is the beat for a selection, the cut entry for a cut. */
	type Clip = TimelineClip & {
		src: string; assetId: string; cardId: string; fps: number; hasAudio: boolean;
		/** Laid out from what the cut or the take already says; its file has not been read yet (see timeline-open). */
		pending?: boolean;
	};
	let clips = $state<Clip[]>([]);
	let index = $state(0);
	let playhead = $state(0);
	let paused = $state(false);
	let loading = $state(0);
	let expected = $state(0);
	/** Clips playing from what is already known while their files are still being read. */
	let unread = $state(0);
	/** Resolves when every clip's file has been read; a save waits for it so it never writes a guessed length. */
	let allRead: Promise<void> = Promise.resolve();
	/** The clip at the playhead has no frame in memory yet: its frame strip stands in for the picture. */
	let cold = $state(false);
	let error = $state('');
	let saveState = $state<'' | 'saving' | 'saved'>('');
	let scrubbing = false;
	let buffering = $state(false);
	/** Push: the name being typed (null = closed), and the last pushed cut's name. */
	let pushName = $state<string | null>(null);
	let pushing = $state(false);
	let pushed = $state('');
	/** A cut whose takes are missing plays what it can but is not saved, so nothing is dropped from it. */
	let readOnly = $state(false);

	const cut = $derived(source.kind === 'cut' ? cutsOf(project.production).find((entry) => entry.cut_id === source.cutId) : undefined);
	/** Which version is shown: the asked-for one, else the cut's current. A locked or earlier version is read-only. */
	const shownVersion = $derived(source.kind === 'cut' ? source.version ?? cut?.version ?? 1 : 0);
	const frozen = $derived(source.kind === 'cut' && !!cut && (cut.locked || shownVersion !== cut.version));

	let draw: ((view: GPUTextureView) => void) | null = null;
	let frame = 0;
	let lastTick = 0;
	/** Edits save half a second after they settle; Lock and push flush it first so they carry the last edit. */
	const saves = saveQueue(save, 500);

	const current = $derived(clips[index]);
	const lengths = $derived(clips.map((clip) => programElapsed(clip.speed, clip.out - clip.in)));
	const starts = $derived(lengths.reduce<number[]>((acc, _l, i) => [...acc, i === 0 ? 0 : acc[i - 1] + lengths[i - 1]], []));
	const total = $derived(lengths.reduce((sum, length) => sum + length, 0));
	const fraction = $derived(current ? (playhead - current.in) / Math.max(1e-6, current.out - current.in) : 0);
	const programTime = $derived(current ? starts[index] + programElapsed(current.speed, current.out - current.in, fraction) : 0);
	const rate = $derived(current ? rateAt(current.speed, fraction) : 1);
	$effect(() => { time = programTime; });
	/** Frames per second of the playing take (from its decoded frames), for frame stepping. */
	const fps = $derived(current?.fps || 24);
	/** The cut's frame rate (24 unless the takes say otherwise): the ruler counts it and trims land on it. */
	const editFps = $derived(cutFps(clips.map((clip) => clip.fps)));
	/** The transport shows frames elapsed instead of timecode (clicking it swaps), remembered on this machine. */
	const READOUT_KEY = 'csp.cut.readout';
	let showFrames = $state(false);
	function swapReadout() {
		showFrames = !showFrames;
		try { localStorage.setItem(READOUT_KEY, showFrames ? 'frames' : 'timecode'); } catch { /* storage blocked: it holds for this visit */ }
	}
	const frameNumber = $derived(current ? Math.floor(playhead * fps + 1e-6) : 0);
	const frameTotal = $derived(current ? Math.round(current.duration * fps) : 0);

	// --- The cut's song (V1S-126): plays from the cut's start, kept in step with the program time.
	let song: HTMLAudioElement | null = null;
	let songOn = $state(true);
	/** Live chat 14: all sound off (the takes' own and the song or mix), on screen as the Mute key; kept per player. */
	let muted = $state(false);
	/** A lane's On and fader as a volume: 0 when off, else its level (capped at full: an element can't play louder). */
	const laneVolume = (level: LaneLevel | undefined) => (!level ? 1 : level.mute ? 0 : Math.min(1, 10 ** (level.gain_db / 20)));
	const mixUrl = $derived(source.kind === 'cut' && !audition ? source.mixUrl : undefined);
	/** The song heard: a score take being listened to against the cut, else the cut's own. */
	const tune = $derived(audition ?? cut?.music ?? null);
	const songPlays = $derived(songOn || !!audition);
	const takeVolume = $derived(audition ? 0 : mixUrl ? 1 : laneVolume(levels?.take));
	const songVolume = $derived(audition || mixUrl ? 1 : laneVolume(levels?.music));
	/** A take's voice at the take lane's level (and the Mute key). */
	function voiceLevel(audio: HTMLAudioElement) { untrack(() => { audio.muted = muted || takeVolume === 0; audio.volume = takeVolume; }); }
	$effect(() => {
		const off = muted, take = takeVolume, music = songVolume;
		for (const voice of voices.values()) { voice.audio.muted = off || take === 0; voice.audio.volume = take; }
		if (song) { song.muted = off || music === 0; song.volume = music; }
	});
	$effect(() => {
		const url = mixUrl ?? tune?.url;
		if (!url) return;
		const audio = new Audio(url);
		audio.preload = 'auto';
		audio.muted = untrack(() => muted || songVolume === 0);
		audio.volume = untrack(() => songVolume);
		song = audio;
		untrack(() => syncSong(!paused && !scrubbing && !buffering));
		return () => { audio.pause(); audio.removeAttribute('src'); audio.load(); if (song === audio) song = null; };
	});

	// Waveforms: the song lane and each take's own audio, loaded in the background.
	let songPeaks = $state<number[] | null>(null);
	let takePeaks = $state<Record<string, number[] | null>>({});
	$effect(() => {
		const url = cut?.music?.url;
		songPeaks = null;
		if (url) void loadPeaks(url).then((peaks) => { if (cut?.music?.url === url) songPeaks = peaks; });
	});
	function warmPeaks(clip: Clip) {
		if (!clip.hasAudio || clip.src in takePeaks) return;
		takePeaks[clip.src] = null;
		void loadPeaks(clip.src).then((peaks) => { takePeaks[clip.src] = peaks; });
	}
	// Sound draws every take's wave at once, so read them all up front (a few at a time) instead of as each clip plays.
	$effect(() => {
		if (lanes !== 'mix') return;
		const queue = [...new Set(clips.filter((clip) => clip.hasAudio).map((clip) => clip.src))].filter((src) => untrack(() => !(src in takePeaks)));
		// Claimed up front, so a clips change mid-read never queues the same file twice. A read that gives no wave drops
		// its claim, so a later clips change asks again (loadPeaks keeps no failed read, and a silent file answers at once).
		for (const src of queue) takePeaks[src] = null;
		const next = (): void => {
			const src = queue.shift();
			if (!src) return;
			void loadPeaks(src).then((peaks) => { if (peaks) takePeaks[src] = peaks; else delete takePeaks[src]; }, () => { delete takePeaks[src]; }).finally(next);
		};
		for (let i = 0; i < 3; i++) next();
	});
	const timelineClips = $derived(clips.map((clip) => ({ ...clip, wave: takePeaks[clip.src] ?? null })));

	function syncSong(play = !paused && !scrubbing && !buffering) {
		if (!song) return;
		if (!songPlays || !clips.length || programTime >= (mixUrl ? Infinity : tune?.duration_s ?? Infinity)) { song.pause(); return; }
		if (!play) { song.pause(); return; }
		if (song.paused) {
			if (Math.abs(song.currentTime - programTime) > 0.06) song.currentTime = programTime;
			void song.play().catch(() => {});
		}
	}

	function releaseVoice(voice: Voice) {
		voice.audio.pause();
		voice.audio.removeAttribute('src');
		voice.audio.load();
		if (voice.objectUrl) URL.revokeObjectURL(voice.objectUrl);
	}

	/** Set the incoming trim while the previous shot is still playing. */
	function armVoice(clip: Clip, target: number): HTMLAudioElement | undefined {
		if (mixUrl || !clip.hasAudio) return;
		let voice = voices.get(clip.id);
		if (voice?.src !== clip.src) {
			if (voice) releaseVoice(voice);
			const audio = new Audio();
			audio.preload = 'auto';
			voiceLevel(audio);
			const staged: Voice = { audio, src: clip.src, target: NaN, objectUrl: '' };
			audio.addEventListener('loadedmetadata', () => {
				if (Number.isFinite(staged.target)) seekVoice(staged);
			}, { once: true });
			voices.set(clip.id, staged);
			void loadClipBlob(clip.src).then((blob) => {
				if (voices.get(clip.id) !== staged) return;
				staged.objectUrl = URL.createObjectURL(blob);
				audio.src = staged.objectUrl;
			}).catch(() => {
				if (voices.get(clip.id) === staged) audio.src = clip.src;
			});
			voice = staged;
		}
		if (voice.target !== target) {
			voice.target = target;
			seekVoice(voice);
		}
		return voice.audio;
	}

	function seekVoice({ audio, target }: { audio: HTMLAudioElement; target: number }) {
		if (audio.readyState >= HTMLMediaElement.HAVE_METADATA && Math.abs(audio.currentTime - target) > 0.025) audio.currentTime = target;
	}

	function readyAudio(audio: HTMLAudioElement | undefined) {
		return !audio || audio.ended || !!audio.error || (!audio.seeking && audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA);
	}

	function syncAudio(play = !paused) {
		if (!play || scrubbing || !current) { pauseAll(); return; }
		const audio = armVoice(current, playhead);
		const music = songPlays && programTime < (mixUrl ? Infinity : tune?.duration_s ?? Infinity) ? song ?? undefined : undefined;
		if (music?.paused && !music.seeking && Math.abs(music.currentTime - programTime) > 0.06) {
			music.currentTime = programTime;
		}
		if (!current.bank?.frameAt(playhead) || !readyAudio(audio) || !readyAudio(music)) { holdPlayback(); return; }
		buffering = false;
		syncSong();
		if (!audio || audio.error) return;
		audio.playbackRate = rate;
		if (audio.paused) {
			voices.get(current.id)!.target = NaN;
			void audio.play().catch(() => {});
		}
	}

	function startClip(next: number) {
		if (!clips.length) return;
		pauseAll();
		index = (next + clips.length) % clips.length;
		playhead = clips[index].in;
		lastTick = performance.now();
		syncAudio();
	}

	/** Keep the playing take and the consecutive ready takes it can cut to. */
	$effect(() => {
		if (!current) return;
		const urls = new Set([current.src]);
		if (current.bank?.stats.ready) {
			for (const clip of upcoming()) {
				if (!clip.bank?.stats.ready) break;
				urls.add(clip.src);
			}
		}
		for (const src of urls) pinBank(src, MAX_HEIGHT);
		return () => { for (const src of urls) unpinBank(src, MAX_HEIGHT); };
	});

	/** The clips that play after this one, in play order (a loop's order while one is on), never this one again. */
	function upcoming() {
		const next: Clip[] = [];
		const seen = new Set([index]);
		for (let i = following(index); next.length < LOOK_AHEAD && !seen.has(i); i = following(i)) { seen.add(i); next.push(clips[i]); }
		return next;
	}

	// --- Loop (V1S-559): plays the picked entries over and over, or with none picked the entry under the playhead. It
	// stays on until turned off and follows whatever is picked next.
	let looping = $state(false);
	/** The entries a loop plays, in cut order; null when no loop is on. */
	function loopOrder(): number[] | null {
		if (modify && modifyAt.length) return modifyAt;
		if (!looping || !clips.length) return null;
		const picked = new Set(picking.picked);
		const at = clips.flatMap((clip, i) => (picked.has(clip.id) ? [i] : []));
		return at.length ? at : [index];
	}
	/** Which clip plays after clip i. */
	function following(i: number): number {
		const loop = loopOrder();
		if (!loop) return (i + 1) % clips.length;
		const at = loop.indexOf(i);
		return loop[at < 0 || at === loop.length - 1 ? 0 : at + 1];
	}
	function toggleLoop() {
		looping = !looping;
		const loop = loopOrder();
		if (loop && !loop.includes(index)) seekProgram(starts[loop[0]]);
	}

	/**
	 * Long cuts can outgrow the GPU frame budget, so the least-recently-used clips are
	 * evicted (their banks stop returning frames). Warm the next cold bank in order,
	 * if it fits alongside the banks already staged for playback.
	 */
	const reloading = new Set<string>();
	function startBankLoad(clip: Clip) {
		reloading.add(clip.id);
		void loadBank(clip.src, MAX_HEIGHT)
			.then((bank) => {
				const at = clips.findIndex((entry) => entry.id === clip.id && entry.src === clip.src && entry.assetId === clip.assetId);
				if (at >= 0) clips[at] = { ...clips[at], bank };
			})
			.catch(() => { /* a later tick retries */ })
			.finally(() => reloading.delete(clip.id));
	}
	// One metadata probe per candidate and playing take, including candidates that do not fit.
	let prefetchFor = '';
	function ensureBank(i: number) {
		const clip = clips[i];
		if (!clip || reloading.size || clip.bank?.frameAt(clip.in)) return;
		if (i !== index) {
			const playing = clips[index];
			if (!playing?.bank?.stats.ready) return;
			const budget = getResidentBudget();
			if (budget) {
				const request = JSON.stringify([playing.id, playing.src, clip.id, clip.src]);
				if (prefetchFor === request) return;
				prefetchFor = request;
				void estimateBankBytes(clip.src, MAX_HEIGHT)
					.then((needed) => {
						if (clips[index]?.id !== playing.id || clips[index]?.src !== playing.src) return;
						const live = getResidentBudget();
						const banks = new Set([playing.bank, ...upcoming().flatMap((entry) => entry.bank?.stats.ready ? [entry.bank] : [])]);
						const stagedBytes = [...banks].reduce((sum, bank) => sum + (bank?.stats.bytes ?? 0), 0);
						if (!live || needed > live.limit - stagedBytes) return;
						const again = clips[i];
						if (!again || again.src !== clip.src || again.assetId !== clip.assetId || reloading.size || again.bank?.frameAt(again.in)) return;
						startBankLoad(again);
					})
					.catch(() => {});
				return;
			}
		}
		prefetchFor = '';
		startBankLoad(clip);
	}

	function holdPlayback() {
		if (!buffering) pauseAll();
		buffering = true;
	}

	function previewSeek(clip: Clip) {
		if (clip.src !== previewSource) {
			clearSeekPreview();
			previewSource = clip.src;
			previewTarget = -1;
			const epoch = previewEpoch;
			void loadClipBlob(clip.src).then((blob) => {
				if (epoch !== previewEpoch) return;
				previewObjectUrl = URL.createObjectURL(blob);
				seekPreview.src = previewObjectUrl;
			}).catch(() => {});
		}
		if (Math.abs(previewTarget - playhead) < 0.02) return;
		previewTarget = playhead;
		if (seekPreview.readyState >= HTMLMediaElement.HAVE_METADATA) seekPreview.currentTime = previewTarget;
	}

	function seekPreviewAfterMetadata() {
		if (previewSource && current?.src === previewSource) seekPreview.currentTime = previewTarget;
	}

	function showSeekPreview() {
		if (current?.src === previewSource && !current.bank?.frameAt(playhead) &&
			!seekPreview.seeking && Math.abs(seekPreview.currentTime - playhead) < 0.06) previewVisible = true;
	}

	function clearSeekPreview() {
		if (!previewSource) return;
		previewEpoch++;
		previewSource = '';
		seekPreview.removeAttribute('src');
		seekPreview.load();
		if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
		previewObjectUrl = '';
		previewVisible = false;
	}

	// Compressed proxies for the clips coming up are fetched ahead of the playhead, so a frame bank never waits on the network.
	const FETCH_AHEAD = 8;
	const fetchedAhead = new Set<string>();
	function fetchAhead() {
		for (let offset = 0; offset <= FETCH_AHEAD && offset < clips.length; offset++) {
			const src = clips[(index + offset) % clips.length].src;
			if (fetchedAhead.has(src)) continue;
			fetchedAhead.add(src);
			void loadClipBlob(src).catch(() => fetchedAhead.delete(src));
		}
	}

	/** While the clip at the playhead is still loading, the nearest frame of its strip is shown in its place. */
	const standIn = $derived.by(() => {
		const strip = cold && current ? stripUrl(current.src) : null;
		return strip && current ? stripFrameStyle(strip, stripIndex(playhead, current.duration)) : '';
	});

	/** A clip's file has been read (or could not be): settle its length, frame rate and sound in place. */
	function settleClip(waiting: Clip, metadata: { duration: number; fps: number; hasAudio: boolean } | null, fail: (title: string) => void) {
		const at = clips.findIndex((entry) => entry.pending && entry.id === waiting.id && entry.src === waiting.src);
		// Swapped for another take or dropped while it was being read: nothing to settle.
		if (at < 0) return;
		if (!metadata) {
			fail(waiting.title);
			if (clips.length < 2) return;
			const voice = voices.get(waiting.id);
			if (voice) { releaseVoice(voice); voices.delete(waiting.id); }
			clips.splice(at, 1);
			if (at < index) index -= 1;
			else if (at === index) startClip(Math.min(at, clips.length - 1));
			return;
		}
		const now = clips[at];
		clips[at] = { ...now, ...metadata, ...readTimes(now, metadata.duration, MIN_SPAN), pending: false };
		// Its sound was unknown until now; start it if this is the clip playing.
		if (at === index && metadata.hasAudio) syncAudio();
	}

	function stageUpcoming() {
		if (scrubbing) return;
		const next = upcoming();
		const staged = new Set([current?.id, ...next.map((clip) => clip.id)]);
		for (const [id, voice] of voices) {
			if (staged.has(id)) continue;
			releaseVoice(voice);
			voices.delete(id);
		}
		for (const clip of next) armVoice(clip, clip.in);
		const cold = next.find((clip) => !clip.bank?.frameAt(clip.in));
		if (cold) ensureBank(clips.indexOf(cold));
	}

	function tick(now: number) {
		const clip = clips[index];
		const ready = !!clip?.bank?.frameAt(playhead);
		if (cold !== (!!clip && !ready)) cold = !!clip && !ready;
		fetchAhead();
		if (clip && !ready) {
			if (scrubbing) previewSeek(clip);
			else ensureBank(index);
			if (!paused && !scrubbing) armVoice(clip, playhead);
			if (!paused && !scrubbing) holdPlayback();
		}
		else if (clip) stageUpcoming();
		if (clip && ready && !paused && !scrubbing) {
			const audio = voices.get(clip.id)?.audio;
			const music = songPlays && programTime < (mixUrl ? Infinity : tune?.duration_s ?? Infinity) ? song ?? undefined : undefined;
			if (buffering) syncAudio();
			else if (!readyAudio(audio) || !readyAudio(music)) holdPlayback();
			else {
				const elapsed = Math.min(100, Math.max(0, now - lastTick)) / 1000;
				const nextTime = programTime + elapsed;
				if (nextTime >= starts[index] + lengths[index]) advanceClip(nextTime);
				else {
					playhead = sourceTime(clip, nextTime - starts[index]);
					if (audio && !audio.paused && !audio.ended) {
						if (Math.abs(audio.playbackRate - rate) > 0.01) audio.playbackRate = rate;
						if (Math.abs(audio.currentTime - playhead) > 0.15) audio.currentTime = playhead;
					}
					if (music && !music.paused && Math.abs(music.currentTime - programTime) > 0.18) music.currentTime = programTime;
				}
			}
		}
		const visible = clips[index]?.bank;
		const resident = visible?.frameAt(Math.min(playhead, visible.duration - 1e-3));
		if (draw && resident && (!buffering || paused || scrubbing)) {
			draw(resident.view);
			clearSeekPreview();
		}
		if (clip && ready) warmPeaks(clip);
		lastTick = now;
		frame = requestAnimationFrame(tick);
	}

	function sourceTime(clip: Clip, elapsed: number) {
		const span = clip.out - clip.in;
		return clip.in + fractionAtProgram(clip.speed, span, elapsed) * span;
	}

	function advanceClip(nextTime: number) {
		voices.get(current.id)?.audio.pause();
		const next = following(index);
		// A listen against the cut plays it once: at the end it stops instead of going round.
		if (audition && next !== index + 1) { endAudition(); return; }
		// Back round to the start (of the cut, or of the loop), or a jump past entries a loop leaves out.
		if (next !== index + 1) { startClip(next); return; }
		index = next;
		const clip = clips[next];
		// Use the pre-armed trim for audio. Video-only shots can carry the fractional tick.
		const audio = voices.get(clip.id)?.audio;
		const ready = clip.bank?.frameAt(clip.in) && readyAudio(audio);
		playhead = ready && !audio ? sourceTime(clip, nextTime - starts[next]) : clip.in;
		syncAudio();
	}

	// Score listening: a new take to hear starts the cut from the top; a pause while hearing it ends the listen.
	let heard: string | null = null;
	$effect(() => {
		const url = audition?.url ?? null;
		untrack(() => {
			if (url === heard) return;
			heard = url;
			if (!url) { if (!paused) { paused = true; pauseAll(); } return; }
			seekProgram(0);
			paused = false;
			lastTick = performance.now();
			syncAudio();
		});
	});
	$effect(() => { if (paused && audition) untrack(() => endAudition()); });
	function endAudition() {
		paused = true;
		pauseAll();
		if (heard) { heard = null; onauditionend?.(); }
	}

	function pauseAll() {
		for (const { audio } of voices.values()) audio.pause();
		song?.pause();
	}

	function togglePause() {
		paused = !paused;
		lastTick = performance.now();
		syncAudio();
	}

	function close() {
		pauseAll();
		if (source.kind === 'selection') reviewSequence.playing = false;
		onclose?.();
	}

	// Live chat 8: the voice plays, pauses and seeks the cut or selection playing here; Live chat 14: it picks entries,
	// loops and mutes too.
	$effect(() => liveSteering.player({
		surface: source.kind === 'cut' ? 'cut' : 'selection', playing: () => !paused, time: () => programTime, length: () => total,
		play: () => { if (paused) togglePause(); }, pause: () => { if (!paused) togglePause(); },
		seek: (seconds) => { seekProgram(Math.max(0, Math.min(total, seconds))); lastTick = performance.now(); },
		looping: () => looping, loop: (on) => { if (looping !== on) toggleLoop(); },
		muted: () => muted, mute: (on) => { muted = on; },
		entries: () => clips.map((clip, i) => ({ id: clip.id, card_id: clip.cardId, start_s: starts[i] ?? 0 })),
		picked: () => [...picking.picked],
		fps: () => editFps,
		frame: () => canvas ?? null,
		frameLabel: () => `${counterShot ?? ''} ${frameTimecode(programTime, editFps)}`.trim(),
		pick: (ids) => { const known = new Set(clips.map((clip) => clip.id)); const picked = ids.filter((id) => known.has(id)); picking = { picked, anchor: picked[0] ?? null, selected: picked[0] ?? null }; }
	}));

	// Opens at `startAt` (read once, when this player mounts) as soon as there are clips to seek in.
	let pendingStart = untrack(() => startAt);
	$effect(() => {
		if (pendingStart === null || !clips.length) return;
		const at = pendingStart;
		pendingStart = null;
		untrack(() => { seekProgram(Math.max(0, Math.min(total, at))); onstarted?.(); });
	});

	/** The cut's frame rate, for a caller that keeps the playhead on a frame (the A/B flip). */
	export function frameRate(): number { return editFps; }

	function seekProgram(seconds: number) {
		const i = Math.max(0, starts.findLastIndex((start) => start <= seconds + 1e-9));
		const clip = clips[i];
		if (!clip) return;
		if (!scrubbing) pauseAll();
		index = i;
		playhead = Math.max(clip.in, Math.min(clip.out - 0.02, sourceTime(clip, seconds - starts[i])));
		if (!clip.bank?.frameAt(playhead)) previewSeek(clip);
		if (!scrubbing) syncAudio();
	}

	function beginSeek() {
		scrubbing = true;
		pauseAll();
	}

	function endSeek() {
		scrubbing = false;
		lastTick = performance.now();
		syncAudio();
	}

	function trim(i: number, edge: 'in' | 'out', seconds: number) {
		if (frozen) return;
		trimBefore ??= snapshot();
		const clip = clips[i];
		// Edges land on whole frames of the cut (the timeline has already snapped them); the take's own end is the one exception.
		const frame = 1 / editFps;
		const value = edge === 'in'
			? Math.min(wholeFrame(Math.max(0, seconds), editFps), Math.floor((clip.out - MIN_SPAN) * editFps + 1e-6) * frame)
			: Math.min(clip.duration, Math.max(wholeFrame(seconds, editFps), Math.ceil((clip.in + MIN_SPAN) * editFps - 1e-6) * frame));
		clips[i] = { ...clip, [edge]: Math.round(value * 1e6) / 1e6 };
		// Show the frame at the edge being trimmed.
		scrubbing = true;
		index = i;
		playhead = edge === 'in' ? clips[i].in : clips[i].out - 0.04;
		pauseAll();
	}

	function trimEnd() {
		if (frozen) return;
		if (trimBefore && JSON.stringify(entriesOf(trimBefore)) !== JSON.stringify(entriesOf(clips))) remember('trim', trimBefore);
		trimBefore = null;
		scrubbing = false;
		if (clips[index]) pruneSuggestions(clips[index].id);
		playhead = clips[index].in;
		syncAudio();
		scheduleSave();
	}

	// --- Picked entries (V1S-556): kept here, not saved. The player is remounted for each cut and version, so a new
	// cut or version opens with nothing picked.
	const NO_PICKS: Picking = { picked: [], anchor: null, selected: null };
	let picking = $state<Picking>(NO_PICKS);

	/**
	 * A click on an entry (plain, Shift or Cmd/Ctrl) picks and always puts the playhead at that entry's start, never
	 * where the click landed. Paused stays paused there; playing carries on from there (operator, 2026-11-28).
	 */
	function pickClip(i: number, mode: 'only' | 'run' | 'toggle') {
		const id = clips[i]?.id;
		if (!id) return;
		picking = pickEntries(picking, clips.map((clip) => clip.id), id, mode);
		seekProgram(starts[i]);
	}

	/** Delete or Backspace: drop the picked entries from the cut, keeping at least one. */
	function dropPickedEntries() {
		if (source.kind !== 'cut' || frozen || readOnly || matchPreview || clips.length < 2 || !picking.picked.length) return;
		const next = dropPicked(clips, picking.picked);
		if (next.length === clips.length) return;
		const kept = new Set(next.map((clip) => clip.id));
		for (const clip of clips) {
			if (kept.has(clip.id)) continue;
			const voice = voices.get(clip.id);
			if (voice) { releaseVoice(voice); voices.delete(clip.id); }
		}
		const first = clips.findIndex((clip) => !kept.has(clip.id));
		remember('drop');
		clips = next;
		picking = NO_PICKS;
		startClip(Math.min(Math.max(0, first), clips.length - 1));
		scheduleSave();
	}

	function move(from: number, to: number, count = 1) {
		if (frozen) return;
		const next = moveRun(clips, from, count, to);
		const playing = clips[index]?.id;
		remember('move');
		clips = next;
		index = Math.max(0, next.findIndex((c) => c.id === playing));
		// A cut keeps its order; a selection's order lives in the card badges.
		if (source.kind === 'cut') scheduleSave();
		else reviewSequence.items = next.map((c) => reviewSequence.items.find((item) => item.id === c.id)).filter((item) => item !== undefined);
	}

	// --- Cut editing beyond trims (V1S-122): swap an entry's take, drop an entry, see where it came from.
	let swapping = $state(false);
	const assetOf = (id: string) => project.production.assets.find((entry) => entry.asset_id === id);
	/** Live video takes of the selected entry's beat, the one in use first among equals by creation order. */
	const takeChoices = $derived(current ? project.production.assets.filter((asset) => asset.card_id === current.cardId && asset.kind === 'video' && (!asset.rejected || asset.asset_id === current.assetId)) : []);
	const currentTake = $derived(current ? assetOf(current.assetId) : undefined);
	const currentCard = $derived(current ? project.production.cards.find((card) => card.card_id === current.cardId) : undefined);
	/** Editor 3: the frame counter over the picture, the shot and its take frame (`PCK_0010 · 112/265`). */
	const counterShot = $derived(current ? counterText({ code: currentCard ? shortName(shotCode(project, currentCard)) : '', frame: takeFrame(playhead, fps), total: takeFrames(current.duration, fps), slate: isSlateId(current.assetId) }) : '');

	/** Put another take of the same beat in this entry's place; its trim and ramp stay, clamped to the new take's length. */
	async function swapTake(i: number, assetId: string) {
		const clip = clips[i];
		const asset = assetOf(assetId);
		if (!clip || !asset || asset.asset_id === clip.assetId || swapping) return;
		swapping = true; error = '';
		try {
			const metadata = await loadClipMetadata(asset.url);
			const bank = await loadBank(asset.url, MAX_HEIGHT);
			const out = Math.min(clip.out, bank.duration);
			const voice = voices.get(clip.id);
			if (voice) { releaseVoice(voice); voices.delete(clip.id); }
			remember('take');
			clips[i] = { ...clip, ...metadata, assetId: asset.asset_id, src: asset.url, bank, duration: bank.duration, out, in: Math.max(0, Math.min(clip.in, out - MIN_SPAN)), pending: false };
			// Suggestions were for the old take.
			const { [clip.id]: _stale, ...rest } = suggestions;
			suggestions = rest;
			if (i === index) startClip(i);
			scheduleSave();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'That take failed to load';
		} finally {
			swapping = false;
		}
	}

	/** Remove an entry from the cut (the take itself stays on its beat). A cut keeps at least one entry. */
	function dropEntry(i: number) {
		if (clips.length < 2) return;
		remember('drop');
		const [gone] = clips.splice(i, 1);
		const voice = voices.get(gone.id);
		if (voice) { releaseVoice(voice); voices.delete(gone.id); }
		startClip(Math.min(i, clips.length - 1));
		scheduleSave();
	}

	// --- Suggest trims (V1S-123): marks the operator accepts or dismisses; nothing changes a trim until then.
	let suggestions = $state<Record<string, TrimSuggestion[]>>({});
	let suggesting = $state<'' | 'running' | 'done'>('');
	let skipped = $state<string[]>([]);
	const suggestionCount = $derived(Object.values(suggestions).reduce((sum, list) => sum + list.length, 0));
	const marks = $derived(Object.fromEntries(Object.entries(suggestions).map(([id, list]) => [id, list.map((s) => ({ at: s.at_s, edge: s.edge }))])));
	const kindLabel: Record<TrimSuggestion['kind'], string> = { freeze: 'freeze', stutter: 'stutter', bad_start: 'bad start', stray_frame: 'stray frame' };

	async function suggestTrims() {
		suggesting = 'running'; error = ''; skipped = [];
		try {
			const response = await fetch(`/api/projects/${project.project_id}/cuts/suggest`, {
				method: 'POST', headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ entries: clips.map((clip) => ({ entry_id: clip.id, asset_id: clip.assetId, in_s: clip.in, out_s: clip.out })) })
			});
			const result = (await response.json()) as { ok: true; data: Array<{ entry_id: string; suggestions?: TrimSuggestion[]; skipped?: string }> } | { ok: false; error: { message: string } };
			if (!result.ok) throw new Error(result.error.message);
			suggestions = Object.fromEntries(result.data.filter((row) => row.suggestions?.length).map((row) => [row.entry_id, row.suggestions!]));
			skipped = result.data.filter((row) => row.skipped).map((row) => `${clips.find((clip) => clip.id === row.entry_id)?.title ?? row.entry_id}: ${row.skipped}`);
			suggesting = 'done';
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Suggest trims failed';
			suggesting = '';
		}
	}

	/** Drop suggestions that no longer fall inside a clip's trim (after any edit to it). */
	function pruneSuggestions(id: string) {
		const clip = clips.find((entry) => entry.id === id);
		const list = suggestions[id];
		if (!list) return;
		const kept = clip ? list.filter((s) => s.at_s > clip.in + 1e-6 && s.at_s < clip.out - 1e-6 && (s.edge === 'in' ? clip.out - s.at_s : s.at_s - clip.in) >= MIN_SPAN) : [];
		const { [id]: _gone, ...rest } = suggestions;
		suggestions = kept.length ? { ...rest, [id]: kept } : rest;
	}

	function dismissSuggestion(id: string, suggestion: TrimSuggestion) {
		const list = (suggestions[id] ?? []).filter((s) => s !== suggestion);
		const { [id]: _gone, ...rest } = suggestions;
		suggestions = list.length ? { ...rest, [id]: list } : rest;
	}

	function acceptSuggestion(i: number, suggestion: TrimSuggestion) {
		const clip = clips[i];
		const next = acceptAll({ in_s: clip.in, out_s: clip.out }, [suggestion]);
		remember('suggested trim');
		clips[i] = { ...clip, in: next.in_s, out: next.out_s };
		dismissSuggestion(clip.id, suggestion);
		pruneSuggestions(clip.id);
		if (i === index) startClip(i);
		scheduleSave();
	}

	function acceptAllSuggestions() {
		remember('suggested trims');
		clips = clips.map((clip) => {
			const list = suggestions[clip.id];
			if (!list?.length) return clip;
			const next = acceptAll({ in_s: clip.in, out_s: clip.out }, list);
			return { ...clip, in: next.in_s, out: next.out_s };
		});
		suggestions = {};
		suggesting = '';
		startClip(index);
		scheduleSave();
	}

	// --- Match to music (V1S-126): a preview of the proposed trims with the song underneath; saved only on keep.
	let matching = $state(false);
	let matchPreview = $state<{ before: Clip[]; report: MatchedEntry[] } | null>(null);
	let attaching = $state(false);
	const matchReport = $derived(matchPreview ? Object.fromEntries(matchPreview.report.map((r) => [r.entry_id, r])) : {});
	const matchCounts = $derived(matchPreview ? (['aligned', 'snapped', 'kept'] as const).map((mode) => `${matchPreview!.report.filter((r) => r.mode === mode).length} ${mode}`).join(' · ') : '');

	async function attachSong(file: File | undefined) {
		if (!file || source.kind !== 'cut') return;
		attaching = true; error = '';
		try {
			const query = new URLSearchParams({ cut_id: source.cutId, expected_version: String(project.version), name: file.name });
			const response = await fetch(`/api/projects/${project.project_id}/cuts/music?${query}`, { method: 'POST', headers: { 'content-type': file.type || 'audio/*' }, body: file });
			const result = (await response.json()) as { ok: true; data: Project } | { ok: false; error: { message: string } };
			if (!result.ok) throw new Error(result.error.message);
			onUpdated(result.data);
		} catch (cause) { error = cause instanceof Error ? cause.message : 'Attaching the song failed'; }
		finally { attaching = false; }
	}

	async function removeSong() {
		if (source.kind !== 'cut') return;
		try { await post('cuts', { command: 'set_cut_music', expected_version: project.version, cut_id: source.cutId, music: null }); }
		catch (cause) { error = cause instanceof Error ? cause.message : 'Removing the song failed'; }
	}

	async function matchMusic() {
		if (source.kind !== 'cut' || matching) return;
		matching = true; error = '';
		try {
			await flushSave();
			const response = await fetch(`/api/projects/${project.project_id}/cuts/match`, {
				method: 'POST', headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ cut_id: source.cutId, entries: clips.map((clip) => ({ entry_id: clip.id, asset_id: clip.assetId, in_s: clip.in, out_s: clip.out, duration_s: clip.duration, ...(clip.speed ? { speed: clip.speed } : {}) })) })
			});
			const result = (await response.json()) as { ok: true; data: MatchedEntry[] } | { ok: false; error: { message: string } };
			if (!result.ok) throw new Error(result.error.message);
			const byId = new Map(result.data.map((r) => [r.entry_id, r]));
			const before = clips.map((clip) => ({ ...clip }));
			clips = clips.map((clip) => {
				const r = byId.get(clip.id);
				if (!r) return clip;
				const out = Math.min(clip.duration, r.out_s);
				return { ...clip, in: Math.min(r.in_s, out - MIN_SPAN), out };
			});
			matchPreview = { before, report: result.data };
			suggestions = {};
			songOn = true;
			paused = false;
			startClip(0);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Match to music failed';
		} finally {
			matching = false;
		}
	}

	function keepMatch() {
		const before = matchPreview?.before;
		matchPreview = null;
		if (before) remember('music match', before);
		scheduleSave();
	}

	function undoMatch() {
		if (!matchPreview) return;
		clips = matchPreview.before;
		matchPreview = null;
		startClip(0);
	}

	// --- Undo (V1S-558): what the entries were before each edit to the open cut, kept while it and its version stay
	// open. The player is remounted for each cut and version, so another one (or a reload) starts with none. Nothing
	// is recorded on a locked or read-only cut, or for a selection; lock and unlock are never part of it.
	let history = $state.raw(emptyHistory<Clip[]>());
	let trimBefore: Clip[] | null = null;
	const snapshot = () => clips.map((clip) => ({ ...clip }));

	/** An edit labelled `label` is about to change the entries (from `before`, else as they are now). */
	function remember(label: string, before: Clip[] = snapshot()) {
		if (source.kind !== 'cut' || frozen || readOnly) return;
		history = record(history, label, before);
	}

	/** Put the entries back as a step held them, keeping what has been read of each take since, and save that. */
	function restore(list: Clip[]) {
		const media = new Map(clips.map((clip) => [clip.src, clip]));
		const next = list.map((clip) => {
			const now = media.get(clip.src);
			return now ? { ...clip, bank: now.bank, duration: now.duration, fps: now.fps, hasAudio: now.hasAudio, pending: now.pending } : { ...clip };
		});
		const kept = new Set(next.map((clip) => clip.id));
		for (const [id, voice] of voices) if (!kept.has(id)) { releaseVoice(voice); voices.delete(id); }
		const playing = clips[index]?.id;
		clips = next;
		picking = { ...picking, picked: picking.picked.filter((id) => kept.has(id)), anchor: picking.anchor && kept.has(picking.anchor) ? picking.anchor : null, selected: picking.selected && kept.has(picking.selected) ? picking.selected : null };
		for (const id of Object.keys(suggestions)) pruneSuggestions(id);
		const at = next.findIndex((clip) => clip.id === playing);
		startClip(at >= 0 ? at : Math.min(index, next.length - 1));
		scheduleSave();
	}

	function undoEdit() {
		if (!undoable) return;
		const step = undo(history, snapshot());
		if (!step) return;
		history = step.history;
		restore(step.entries);
	}

	function redoEdit() {
		if (!undoable) return;
		const step = redo(history, snapshot());
		if (!step) return;
		history = step.history;
		restore(step.entries);
	}

	// --- Split (V1S-560): the entry under the playhead in two at the playhead, one undo step.
	/** A short word after a refused key, under the deck. */
	let notice = $state('');
	let noticeTimer: ReturnType<typeof setTimeout> | null = null;
	function say(words: string) {
		notice = words;
		if (noticeTimer) clearTimeout(noticeTimer);
		noticeTimer = setTimeout(() => (notice = ''), 2600);
	}

	function splitAtPlayhead() {
		if (!editable || !current) { if (frozen) say('A locked cut can’t be split'); return; }
		const halves = splitEntry(current, playhead, editFps, crypto.randomUUID());
		if (!halves) { say('Too near the entry’s edge to split (2 frames)'); return; }
		remember('split');
		const at = index;
		clips.splice(at, 1, ...halves);
		// Its suggested trims now belong to whichever half they fall in.
		const list = suggestions[halves[0].id];
		if (list) suggestions = { ...suggestions, [halves[1].id]: list };
		pruneSuggestions(halves[0].id);
		pruneSuggestions(halves[1].id);
		startClip(at + 1);
		scheduleSave();
	}

	// --- The Modify window (V1S-561): a double-click on an entry opens it for that entry, or for the picked run it is in
	// (side-by-side entries only). While it is open the picture loops them with the curve applied as it is drawn; the
	// curve runs across the run and each entry keeps its own piece of it. Keep is one undo step; Cancel puts them back.
	type Modify = { ids: string[]; before: Clip[]; curve: SpeedPoint[] | undefined; note: string };
	let modify = $state.raw<Modify | null>(null);
	// Undo, Redo and Split are off while it is open, so the entries can't change under what Keep and Cancel hold.
	const undoable = $derived(cutEditsOpen({ cut: source.kind === 'cut', frozen, readOnly, matchPreview: !!matchPreview, modifying: !!modify }));
	const editable = $derived(undoable);
	const canSplit = $derived(editable && !!current && splitPoint(current, playhead, editFps) !== null);
	const modifyAt = $derived(modify ? modify.ids.map((id) => clips.findIndex((clip) => clip.id === id)).filter((at) => at >= 0) : []);
	const modifySpans = $derived(modifyAt.map((at) => clips[at].out - clips[at].in));
	const modifyMarks = $derived.by(() => {
		const total = modifySpans.reduce((sum, span) => sum + span, 0);
		let run = 0;
		return modifySpans.slice(0, -1).map((span) => (run += span) / Math.max(1e-6, total));
	});
	/** Where the playhead is through the run's curve, 0..1. */
	const modifyPhase = $derived.by(() => {
		const k = modifyAt.indexOf(index);
		if (k < 0 || !current) return null;
		const total = modifySpans.reduce((sum, span) => sum + span, 0);
		const before = modifySpans.slice(0, k).reduce((sum, span) => sum + span, 0);
		return Math.min(1, Math.max(0, (before + playhead - current.in) / Math.max(1e-6, total)));
	});
	const modifyTime = $derived.by(() => {
		if (!modifyAt.length) return '';
		const from = starts[modifyAt[0]] ?? 0;
		const length = modifyAt.reduce((sum, at) => sum + (lengths[at] ?? 0), 0);
		return `${frameTimecode(Math.max(0, programTime - from), editFps)} / ${frameTimecode(length, editFps)}`;
	});

	function openModify(i: number, pickedBefore: string[]) {
		const clip = clips[i];
		if (!clip || modify) return;
		if (frozen || readOnly || matchPreview) { say(frozen ? 'A locked cut can’t be ramped' : 'This cut can’t be changed here'); return; }
		let run = [i];
		let note = '';
		if (pickedBefore.length > 1 && pickedBefore.includes(clip.id)) {
			const block = pickedRun(clips.map((entry) => entry.id), pickedBefore);
			if (block) {
				run = Array.from({ length: block.count }, (_, n) => block.from + n);
				picking = { ...picking, picked: pickedBefore, selected: clip.id };
			} else note = 'Only side-by-side picked entries share a ramp: this is the one you double-clicked';
		}
		const list = run.map((at) => clips[at]);
		const curve = list.length === 1 ? (isFlat(clip.speed) ? undefined : normalizeSpeed(clip.speed)) : joinRamps(list.map((entry) => entry.speed), list.map((entry) => entry.out - entry.in));
		modify = { ids: list.map((entry) => entry.id), before: snapshot(), curve, note };
		seekProgram(starts[run[0]]);
		paused = false;
		lastTick = performance.now();
		syncAudio();
	}

	/** Lay the curve across the open run, each entry its own piece. */
	function applyRun(curve: SpeedPoint[] | undefined) {
		const pieces = modifyAt.length === 1 ? [curve] : layRamp(curve, modifySpans);
		modifyAt.forEach((at, k) => { clips[at] = { ...clips[at], speed: pieces[k] && !isFlat(pieces[k]) ? pieces[k] : undefined }; });
	}

	function modifyCurve(points: SpeedPoint[]) {
		if (!modify) return;
		const curve = isFlat(points) ? undefined : normalizeSpeed(points);
		modify = { ...modify, curve };
		applyRun(curve);
	}

	function keepModify() {
		if (!modify) return;
		const { before, curve } = modify;
		// Kept here, an older ramp above 3× comes into 1×–3×.
		const kept = curve ? clampSpeed(curve) : undefined;
		applyRun(kept && !isFlat(kept) ? kept : undefined);
		modify = null;
		if (JSON.stringify(entriesOf(before)) === JSON.stringify(entriesOf(clips))) return;
		remember('speed', before);
		scheduleSave();
	}

	function cancelModify() {
		if (!modify) return;
		const was = new Map(modify.before.map((clip) => [clip.id, clip.speed]));
		clips = clips.map((clip) => (was.has(clip.id) ? { ...clip, speed: was.get(clip.id) } : clip));
		modify = null;
	}

	/** Step whole frames, pausing; crossing a clip edge continues into the neighbouring clip. */
	function step(frames: number) {
		if (!current) return;
		paused = true;
		pauseAll();
		let i = index;
		let target = Math.floor(playhead * fps + 1e-6) + frames;
		for (;;) {
			const clip = clips[i];
			const clipFps = clip.fps || 24;
			const first = Math.ceil(clip.in * clipFps - 1e-6);
			const last = Math.ceil(clip.out * clipFps - 1e-6) - 1;
			if (target > last && i < clips.length - 1) { target = target - last - 1; i += 1; target += Math.ceil(clips[i].in * (clips[i].fps || 24) - 1e-6); continue; }
			if (target < first && i > 0) { const over = first - target; i -= 1; const prev = clips[i]; const prevFps = prev.fps || 24; target = Math.ceil(prev.out * prevFps - 1e-6) - over; continue; }
			index = i;
			// Land in the middle of the frame so the frame bank picks exactly that frame.
			playhead = (Math.min(last, Math.max(first, target)) + 0.5) / clipFps;
			return;
		}
	}

	// The entry at the playhead, both ways: playback moves it, and the Cut outline sets it to jump.
	$effect(() => { const at = index; untrack(() => { if (entry !== at) entry = at; }); });
	$effect(() => { const want = entry; untrack(() => { if (clips[want] && want !== index) startClip(want); }); });

	/** Zoom of the edit lanes, driven by keys in the transport row. */
	let zoom = $state(1);
	let zoomMax = $state(1);
	/** How far the lanes are scrolled (px), for Sound's audio lanes to follow the picture row. */
	let viewX = $state(0);

	const laneClips = $derived(clips.map((clip, i) => ({ start: starts[i] ?? 0, length: lengths[i] ?? 0, wave: takePeaks[clip.src] ?? null, in: clip.in, out: clip.out, speed: clip.speed })));
	const scrollLanes = (dx: number) => { viewX = Math.max(0, viewX + dx); };
	const laneView: LaneView = $derived({ time: programTime, total, seek: seekProgram, clips: laneClips, zoom, x: viewX, scroll: scrollLanes });
	/** The selected entry's takes with the labels the Shots stage gives them (v001…). */
	const takeRows = $derived.by(() => {
		if (!current || !currentCard) return [];
		const pick = pickFor(project.production, currentCard)?.asset_id ?? null;
		const labels = shotCardFacts(currentCard, project.production.assets, pick);
		return takeChoices.map((take) => {
			const mark = labels.takes.find((item) => item.id === take.asset_id);
			return { id: take.asset_id, label: mark?.label ?? take.name, state: take.rejected ? 'Excluded' : mark?.pick ? 'Pick' : '', excluded: !!take.rejected };
		});
	});
	const promptText = $derived(currentTake?.generation?.prompt ?? currentCard?.video_prompt ?? '');
	const entryCode = $derived(current ? (project.review_room?.shots[current.cardId]?.code ?? null) : null);
	/** Shows a node inside another element of the page (the dock), keeping it part of this component. */
	function intoDock(node: HTMLElement, host: HTMLElement | null) {
		const place = (target: HTMLElement | null) => { if (target && node.parentNode !== target) target.appendChild(node); };
		place(host);
		return { update: place, destroy: () => node.remove() };
	}

	const keyHints: [string, string][] = [['Space', 'play / pause'], ['← →', 'step a frame · shift 10'], ['↑ ↓', 'previous / next clip'], ['I  O', 'in / out at the playhead'], ['Esc', 'close']];

	function key(event: KeyboardEvent) {
		const target = event.target;
		if (event.defaultPrevented || target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)) return;
		const action = cutKey(event);
		if (action?.type === 'toggle-play') { event.preventDefault(); togglePause(); return; }
		// The Modify window holds the keys while it is open: Esc throws it away, Enter keeps it.
		if (modify) {
			if (event.key === 'Escape') { event.preventDefault(); cancelModify(); }
			else if (event.key === 'Enter') { event.preventDefault(); keepModify(); }
			return;
		}
		if (action?.type === 'drop') { if (source.kind === 'cut') { event.preventDefault(); dropPickedEntries(); } return; }
		if (action?.type === 'loop') { event.preventDefault(); toggleLoop(); return; }
		if (action?.type === 'split') { if (source.kind === 'cut') { event.preventDefault(); splitAtPlayhead(); } return; }
		if (action?.type === 'undo' || action?.type === 'redo') { if (source.kind === 'cut') { event.preventDefault(); if (action.type === 'undo') undoEdit(); else redoEdit(); } return; }
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (event.key === 'Escape') { if (!inline) close(); }
		else if (event.key === 'ArrowRight') { event.preventDefault(); step(event.shiftKey ? 10 : 1); }
		else if (event.key === 'ArrowLeft') { event.preventDefault(); step(event.shiftKey ? -10 : -1); }
		else if (event.key === 'ArrowDown') { event.preventDefault(); startClip(index + 1); }
		else if (event.key === 'ArrowUp') { event.preventDefault(); startClip(index - 1); }
		else if ((event.key === 'i' || event.key === 'I') && current) { event.preventDefault(); trim(index, 'in', playhead); trimEnd(); }
		else if ((event.key === 'o' || event.key === 'O') && current) { event.preventDefault(); trim(index, 'out', playhead); trimEnd(); }
	}

	function scheduleSave() {
		if (readOnly || matchPreview) return;
		saveState = 'saving';
		saves.schedule();
	}

	/**
	 * Write any pending edit now, and wait for one already on its way (before a push or a Lock, so it carries the same
	 * version and every edit). False when the write failed.
	 */
	export function flushSave(): Promise<boolean> {
		return saves.flush();
	}

	async function post(path: string, body: Record<string, unknown>, projectId = project.project_id): Promise<Project> {
		const response = await fetch(`/api/projects/${projectId}/${path}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});
		const result = (await response.json()) as { ok: true; data: Project } | { ok: false; error: { message: string } };
		if (!result.ok) throw new Error(result.error.message);
		onUpdated(result.data);
		return result.data;
	}

	/** The clips as cut entries: their order, takes, trims and ramps. */
	const entriesOf = (list: Clip[]) => list.map((clip) => ({
		card_id: clip.cardId, asset_id: clip.assetId, in_s: clip.in, out_s: clip.out, ...(clip.speed ? { speed: clip.speed } : {})
	}));

	/** What the last save writes when the player closes with an edit still waiting (frozen as it closed). */
	let closing: { source: typeof source; project: Project; clips: Clip[] } | null = null;

	/** After the player closed, its props stop following the project: each save hands the next one the version it left. */
	const keepClosing = (saved: Project) => { if (closing) closing = { ...closing, project: saved }; };

	async function save(): Promise<boolean> {
		// Every clip's real length is in before anything is written.
		await allRead;
		const at = closing ?? { source, project, clips };
		try {
			if (at.source.kind === 'cut') {
				const entries: CutEntry[] = entriesOf(at.clips).map((entry, i) => ({ entry_id: at.clips[i].id, ...entry }));
				keepClosing(await post('cuts', { command: 'edit_cut', expected_version: at.project.version, cut_id: at.source.cutId, entries }, at.project.project_id));
			} else {
				// A selection's trims and ramps are the takes' own defaults.
				const byAsset = new Map(at.clips.map((clip) => [clip.assetId, clip]));
				const assets = at.project.production.assets.map((asset) => {
					const clip = byAsset.get(asset.asset_id);
					if (!clip) return asset;
					const { speed: _old, ...rest } = asset;
					return { ...rest, in_s: clip.in, out_s: clip.out, ...(clip.speed ? { speed: clip.speed } : {}) };
				});
				keepClosing(await post('production', { mode: 'save', expected_version: at.project.version, production: { ...at.project.production, assets } }, at.project.project_id));
			}
			saveState = 'saved';
			return true;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Save failed';
			saveState = '';
			return false;
		}
	}

	async function push() {
		const name = pushName?.trim();
		if (!name || pushing) return;
		pushing = true;
		error = '';
		try {
			await flushSave();
			await post('cuts', { command: 'push_cut', expected_version: project.version, name, entries: entriesOf(clips) });
			pushed = name;
			pushName = null;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Push failed';
		} finally {
			pushing = false;
		}
	}

	function pushKey(event: KeyboardEvent) {
		if (event.key === 'Enter') { event.preventDefault(); void push(); }
		else if (event.key === 'Escape') { event.preventDefault(); pushName = null; }
	}

	/** What to load: each clip's beat, take and starting trim and ramp. */
	function sources(): Array<{ id: string; cardId: string; assetId: string; title: string; src: string; in?: number; out?: number; length?: number; speed?: SpeedPoint[] }> {
		const assetOf = (id: string) => project.production.assets.find((entry) => entry.asset_id === id);
		if (source.kind === 'selection') {
			// Start from the take's saved trim and ramp; untouched takes keep their whole length at 1×.
			return reviewSequence.items.map((item) => {
				const asset = assetOf(item.assetId);
				return { id: item.id, cardId: item.id, assetId: item.assetId, title: item.title, src: item.src, in: asset?.in_s, out: asset?.out_s, length: asset?.duration_s, speed: asset?.speed };
			});
		}
		if (!cut) throw new Error('Cut not found');
		const entries = cutVersionEntries(cut, shownVersion);
		if (!entries) throw new Error(`Version ${shownVersion} of this cut is not recorded`);
		if (frozen) readOnly = true;
		const found = entries.flatMap((entry) => {
			const title = project.production.cards.find((card) => card.card_id === entry.card_id)?.title ?? entry.card_id;
			// A missing shot plays as its text card (V1S-495).
			const src = isSlateId(entry.asset_id) ? slateUrl(project.project_id, entry.card_id) : assetOf(entry.asset_id)?.url;
			return src ? [{ id: entry.entry_id, cardId: entry.card_id, assetId: entry.asset_id, title, src, in: entry.in_s, out: entry.out_s, length: assetOf(entry.asset_id)?.duration_s, speed: entry.speed }] : [];
		});
		if (found.length < entries.length) {
			readOnly = true;
			error = `${entries.length - found.length} of this cut's takes are missing; playing the rest, edits are not saved`;
		}
		return found;
	}

	let resized: ResizeObserver | null = null;
	onMount(() => {
		try { showFrames = localStorage.getItem(READOUT_KEY) === 'frames'; } catch { /* storage blocked: timecode */ }
		let disposed = false;
		let everyClipRead = () => {};
		allRead = new Promise<void>((resolve) => (everyClipRead = resolve));
		(async () => {
			try {
				// In the Cut stage it waits for Space: opening a step must not start the sound.
				if (inline) paused = true;
				draw = await attachCanvas(canvas!);
				const ratio = window.devicePixelRatio || 1;
				canvas!.width = Math.round(canvas!.clientWidth * ratio);
				canvas!.height = Math.round(canvas!.clientHeight * ratio);
				if (inline && canvas) {
					// The picture fills the work area, so it follows the window.
					const sized = canvas;
					resized = new ResizeObserver(() => { sized.width = Math.max(2, Math.round(sized.clientWidth * ratio)); sized.height = Math.max(2, Math.round(sized.clientHeight * ratio)); });
					resized.observe(sized);
				}
				const items = sources();
				expected = items.length;
				const failed: string[] = [];
				// One clip that cannot be read must not stop the whole timeline from opening.
				const fail = (title: string) => {
					failed.push(title);
					readOnly = true;
					error = `${failed.length} of ${items.length} clips could not be read (${failed.slice(0, 2).join(', ')}${failed.length > 2 ? '…' : ''}); playing the rest, edits are not saved`;
				};
				// A clip whose length nothing records has to be read before the timeline can be laid out. A cut entry
				// always says where it ends, so a cut opens at once and its files are read while it plays.
				const mustRead = items.flatMap((item, at) => (canOpenUnread(item) ? [] : [at]));
				const read: Array<Clip | undefined> = new Array(items.length);
				loading = items.length - mustRead.length;
				let nextItem = 0;
				const readFirst = async () => {
					while (!disposed && nextItem < mustRead.length) {
						const at = mustRead[nextItem++];
						const item = items[at];
						const metadata = await loadClipMetadata(item.src).catch(() => null);
						if (disposed) return;
						if (metadata) {
							const out = Math.min(item.out ?? metadata.duration, metadata.duration);
							read[at] = { ...item, ...metadata, speed: item.speed, bank: null, in: Math.max(0, Math.min(item.in ?? 0, out - MIN_SPAN)), out };
						} else fail(item.title);
						loading++;
					}
				};
				await Promise.all(Array.from({ length: Math.min(6, mustRead.length) }, readFirst));
				if (disposed) return;
				const waiting: Clip[] = [];
				clips = items.flatMap((item, at): Clip[] => {
					if (read[at]) return [read[at]];
					if (!canOpenUnread(item)) return [];
					const clip: Clip = { ...item, ...unreadTimes(item, MIN_SPAN), fps: 24, hasAudio: false, speed: item.speed, bank: null, pending: true };
					waiting.push(clip);
					return [clip];
				});
				if (!clips.length) throw new Error('None of these clips could be read');
				unread = waiting.length;
				startClip(0);
				lastTick = performance.now();
				frame = requestAnimationFrame(tick);
				// The rest are read in play order, a few at a time, while the timeline already plays.
				let turn = 0;
				const readRest = async () => {
					while (!disposed && turn < waiting.length) {
						const clip = waiting[turn++];
						const metadata = await loadClipMetadata(clip.src).catch(() => null);
						if (disposed) return;
						settleClip(clip, metadata, fail);
						unread -= 1;
					}
				};
				await Promise.all(Array.from({ length: Math.min(4, waiting.length) }, readRest));
			} catch (cause) {
				error = cause instanceof Error ? cause.message : 'Sequence failed to load';
			} finally {
				everyClipRead();
			}
		})();
		return () => {
			disposed = true;
			resized?.disconnect();
			cancelAnimationFrame(frame);
			for (const voice of voices.values()) releaseVoice(voice);
			voices.clear();
			clearSeekPreview();
			// A trim made just before closing (Esc, another cut, another stage) is still written, as it stood.
			if (saves.pending && !readOnly) {
				closing = { source, project, clips: [...clips] };
				void saves.flush();
			} else saves.cancel();
		};
	});
</script>

<svelte:window onkeydown={key} />

{#snippet transportKeys()}
	<button type="button" class="ib" onclick={() => startClip(index - 1)} disabled={clips.length < 2} aria-label="Previous clip" title="Previous clip (↑)"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 12 12" fill="currentColor"><rect x="1.5" y="2" width="1.6" height="8" /><path d="M10.5 2v8L4 6z" /></svg></button>
	<button type="button" class="ib" onclick={() => step(-1)} disabled={!current} aria-label="Back one frame" title="Back one frame (←)"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 12 12" fill="currentColor"><path d="M8.5 2v8L2.5 6z" /></svg></button>
	<button type="button" class="ib play" onclick={togglePause} disabled={!clips.length} aria-label={paused ? 'Play' : 'Pause'} title="Play / pause (Space)">{#if paused}<svg aria-hidden="true" width="14" height="14" viewBox="0 0 12 12" fill="currentColor"><path d="M3 1.5v9l7-4.5z" /></svg>{:else}<svg aria-hidden="true" width="14" height="14" viewBox="0 0 12 12" fill="currentColor"><rect x="2" y="1.5" width="3" height="9" /><rect x="7" y="1.5" width="3" height="9" /></svg>{/if}</button>
	<button type="button" class="ib" onclick={() => step(1)} disabled={!current} aria-label="Forward one frame" title="Forward one frame (→)"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 12 12" fill="currentColor"><path d="M3.5 2v8l6-4z" /></svg></button>
	<button type="button" class="ib" onclick={() => startClip(index + 1)} disabled={clips.length < 2} aria-label="Next clip" title="Next clip (↓)"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 12 12" fill="currentColor"><rect x="8.9" y="2" width="1.6" height="8" /><path d="M1.5 2v8L8 6z" /></svg></button>
{/snippet}

{#snippet markers({ scale, total: length, scrollX }: { scale: number; total: number; scrollX: number })}
	{#if cut}<MarkerLane {project} cutId={cut.cut_id} version={shownVersion} fps={editFps} {scale} total={length} {scrollX} {onUpdated} onseek={seekProgram} />{/if}
{/snippet}

{#snippet modifyWindow()}
	{#if modify}
		<ModifyWindow titles={modifyAt.map((at) => `${at + 1} · ${clips[at].title}`)} curve={modify.curve} marks={modifyMarks} phase={modifyPhase} {paused} time={modifyTime} note={modify.note} ontoggle={togglePause} onchange={modifyCurve} onkeep={keepModify} oncancel={cancelModify} />
	{/if}
{/snippet}

{#if inline}
	<!-- A step of the Cut stage: header, picture, transport and lanes in the work area (slice 7). -->
	<div class={['docked', lanes === 'edit' && 'edit', lanes === 'mix' && 'mixd', cut?.music && !mixUrl && 'sung']} role="region" aria-label={lanes === 'mix' ? 'Sound' : 'Picture'}>
		<div class="bar">
			{@render lead?.()}
			<span class="code teal">v{shownVersion}</span>
			<h1>{cut?.name ?? ''}</h1>
			<span class="code facts" title={facts}>{facts}{saveState === 'saving' ? ' · saving…' : saveState === 'saved' ? ' · saved' : ''}{unread > 0 ? ` · reading ${clips.length - unread}/${clips.length}` : ''}{buffering && !paused ? ' · buffering' : ''}{!clips.length && expected ? ` · loading ${loading}/${expected}` : ''}</span>
			<span class="grow"></span>
			{#if lanes === 'edit' && source.kind === 'cut' && !readOnly && !frozen}
				{#if matchPreview}
					<span class="cp amber" title="Previewing: nothing is saved until you keep it">Matched · {matchCounts}</span>
					<button type="button" class="key go" onclick={keepMatch}>Keep</button>
					<button type="button" class="key" onclick={undoMatch}>Undo</button>
				{:else}
					<button type="button" class="key" onclick={() => void suggestTrims()} disabled={suggesting === 'running' || !clips.length} title="Look for frozen frames, stutter, bad starts and stray frames in each entry's kept span (measured, not guessed). Nothing changes until you accept.">{suggesting === 'running' ? 'Looking…' : 'Suggest trims'}</button>
				{/if}
			{/if}
			{@render actions?.()}
		</div>
		<div class="picture">
			<div class="pin">
				<canvas bind:this={canvas} class="screen" onclick={togglePause}></canvas>
				{#if standIn}<div class="cover" style={standIn} aria-hidden="true"></div>{/if}
				<video bind:this={seekPreview} muted playsinline preload="auto" aria-hidden="true" class="cover peek" style:visibility={previewVisible ? 'visible' : 'hidden'} onloadedmetadata={seekPreviewAfterMetadata} onseeked={showSeekPreview} onloadeddata={showSeekPreview}></video>
				<FrameCounter shot={counterShot} timecode={frameTimecode(programTime, editFps)} />
				<LiveMarkLayer />
			</div>
		</div>
		<div class="deck">
		{#if modify && lanes === 'edit'}{@render modifyWindow()}{/if}
		<div class="transport" role="group" aria-label="Transport">
			{@render transportKeys()}
			{#if lanes === 'edit' && source.kind === 'cut'}
				<button type="button" class="ib cut" onclick={splitAtPlayhead} disabled={!canSplit} aria-label="Split at the playhead" title={frozen ? 'A locked cut can’t be split' : canSplit ? 'Split the entry at the playhead (S)' : 'Split the entry at the playhead (S) · not within 2 frames of its edge'}><svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.2"><circle cx="3.6" cy="10.4" r="1.9" /><circle cx="10.4" cy="10.4" r="1.9" /><path d="M4.9 9 10.6 1.6M9.1 9 3.4 1.6" stroke-linecap="round" /></svg></button>
			{/if}
			{#if lanes === 'edit' || lanes === 'mix'}
				<button type="button" class="tg loop" aria-pressed={looping} onclick={toggleLoop} disabled={!clips.length} title={looping ? 'Looping the picked entries, or the entry under the playhead · click to stop (L)' : 'Loop the picked entries, or the entry under the playhead (L)'}>Loop</button>
				<button type="button" class="tg" aria-pressed={muted} onclick={() => (muted = !muted)} disabled={!clips.length} title={muted ? 'Muted: the takes and the song or mix are silent · click to hear them' : 'Mute the takes and the song or mix'}>Mute</button>
			{/if}
			<button type="button" class="tg" aria-pressed={counterView.on} onclick={toggleCounter} title={counterView.on ? 'Hide the frame counter over the picture (never in a delivered file)' : 'Show the frame counter: shot, take frame and cut timecode'}>Counter</button>
			{#if lanes === 'edit' && source.kind === 'cut'}
				<span class="ukeys">
					<button type="button" class="tg" onclick={undoEdit} disabled={!undoable || !canUndo(history)} title={frozen ? 'A locked cut can’t change' : 'Undo (⌘/Ctrl Z)'}>{undoable ? undoLabel(history) : 'Undo'}</button>
					<button type="button" class="tg" onclick={redoEdit} disabled={!undoable || !canRedo(history)} title={frozen ? 'A locked cut can’t change' : 'Redo (⇧ ⌘/Ctrl Z)'}>{undoable ? redoLabel(history) : 'Redo'}</button>
				</span>
			{/if}
			{#if current}<span class="code where">clip {index + 1} / {clips.length} · frame {frameNumber + 1} / {frameTotal}{rate > 1.001 ? ` · ${rate.toFixed(2)}×` : ''}</span>{/if}
			<button type="button" class="tc code" onclick={swapReadout} title={showFrames ? 'Frames elapsed · click for timecode' : 'Timecode (minutes:seconds:frames) · click for frames elapsed'}>{#if showFrames}<b>{framesElapsed(programTime, editFps)}</b><span>/ {framesElapsed(total, editFps)}</span>{:else}<b>{frameTimecode(programTime, editFps)}</b><span>/ {frameTimecode(total, editFps)}</span>{/if}</button>
			{#if mixUrl}
				<button type="button" class="tg" aria-pressed={songOn} onclick={() => { songOn = !songOn; syncSong(); }} title="The built mix of this locked version plays in place of the takes' own sound">Mix {songOn ? 'on' : 'off'}</button>
			{:else if cut?.music}
				<button type="button" class="tg" aria-pressed={songOn} onclick={() => { songOn = !songOn; syncSong(); }} title={`${cut.music.name} plays from the cut's start`}>Song {songOn ? 'on' : 'off'}</button>
			{/if}
			{#if lanes === 'edit' || lanes === 'mix'}
<span class="zkeys">
				<button type="button" class="tg" onclick={() => (zoom = Math.max(1, zoom / 1.6))} disabled={zoom <= 1} aria-label="Zoom out" title="Zoom out (⌘/Ctrl + scroll)">−</button>
				<span class="code zm">{zoom < 1.05 ? 'Fit' : `${zoom.toFixed(1)}×`}</span>
				<button type="button" class="tg" onclick={() => (zoom = Math.min(zoomMax, zoom * 1.6))} disabled={zoom >= zoomMax} aria-label="Zoom in" title="Zoom in (⌘/Ctrl + scroll, or pinch)">+</button>
				</span>
			{/if}
		</div>
		{#if lanes === 'edit'}
			<div class="lanes">
				{#if clips.length}
					<Timeline fps={editFps} clips={timelineClips} {index} {programTime} onseek={seekProgram} onseekstart={beginSeek} onseekend={endSeek} ontrim={trim} ontrimend={trimEnd} onmove={move} onmodify={openModify} onpick={pickClip} picked={picking.picked} selected={picking.selected} {marks} locked={frozen} beats={cut?.music?.beats ?? []} song={cut?.music && !mixUrl ? songPeaks : null} songName={cut?.music?.name ?? ''} songOn={songOn} bind:zoom bind:zoomMax showZoom={false} markerLane={source.kind === 'cut' ? markers : undefined} />
				{:else}
					<div class="empty"></div>
				{/if}
			</div>
		{:else}
			<div class="mix">
				<div class="mrow pr">
					<div class="mh"><span class="cp hr">Frames</span>{#if source.kind === 'cut'}<span class="cp hm">Markers</span>{/if}<span class="cp hp">Picture</span></div>
					<div class="ml">{#if clips.length}<Timeline fps={editFps} clips={timelineClips} {index} {programTime} onseek={seekProgram} onseekstart={beginSeek} onseekend={endSeek} ontrim={trim} ontrimend={trimEnd} onmove={move} onpick={pickClip} picked={picking.picked} selected={picking.selected} locked rows="picture" bind:zoom bind:zoomMax bind:viewX markerLane={source.kind === 'cut' ? markers : undefined} />{/if}</div>
				</div>
				{@render below?.(laneView)}
				{@render side?.(laneView)}
			</div>
		{/if}
		</div>
		{#if error}<p class="said bad" role="alert">{error}</p>{/if}
		{#if notice}<p class="said" role="status">{notice}</p>{/if}
		{#if skipped.length}<p class="said">Not analysed: {skipped.join(' · ')}</p>{/if}
	</div>

	{#if detailsHost && lanes === 'edit' && source.kind === 'cut' && current}
		<!-- The selected entry, in the dock's Details tab. Editing it pauses playback so the panel stays on it. -->
		<div class="entry-details" role="group" aria-label="Selected entry" use:intoDock={detailsHost} onpointerdown={() => { if (!paused) togglePause(); }}>
			<section>
				<p class="cp">Entry {index + 1} / {clips.length}</p>
				<p class="title">{current.title}</p>
				{#if entryCode}<p class="code">{entryCode}</p>{/if}
			</section>
			<section>
				<p class="cp">Take in this cut</p>
				{#each takeRows as take (take.id)}
					<button type="button" class="pickrow cp" class:excluded={take.excluded} aria-pressed={take.id === current.assetId} disabled={readOnly || frozen || swapping || take.id === current.assetId} onclick={() => void swapTake(index, take.id)}>
						<span class="code v">{take.label}</span><span class="state">{take.state}</span>{#if take.id === current.assetId}<span class="code r">{current.duration.toFixed(2)}s</span>{/if}
					</button>
				{/each}
				{#if swapping}<p class="hint">Loading the take…</p>{/if}
			</section>
			<section>
				<p class="cp">Trim and speed</p>
				<dl>
					<dt>In</dt><dd class="code">{timecode(current.in)}</dd>
					<dt>Out</dt><dd class="code">{timecode(current.out)}</dd>
					<dt>Plays</dt><dd class="code">{(lengths[index] ?? 0).toFixed(2)}s of {current.duration.toFixed(2)}s</dd>
					<dt>Speed</dt><dd class="code">{isFlat(current.speed) ? '1.00×' : `ramped, up to ${Math.max(...normalizeSpeed(current.speed).map((p) => p.rate)).toFixed(2)}×`}</dd>
				</dl>
				<div class="row"><button type="button" class="key" onclick={() => dropEntry(index)} disabled={readOnly || frozen || clips.length < 2} title={clips.length < 2 ? 'A cut keeps at least one entry' : 'Remove this entry from the cut; the take stays on its shot'}>Drop entry</button></div>
			</section>
			{#if matchReport[current.id]}
				{@const r = matchReport[current.id]}
				<section><p class="cp amber">Matched · {r.mode}</p><p class="hint">{r.note}</p></section>
			{/if}
			{#if suggestionCount || suggesting === 'done'}
				<section>
					<p class="cp">Suggested trims · {suggestionCount}</p>
					{#if !suggestionCount}<p class="hint">No trims to suggest.</p>{/if}
					{#each suggestions[current.id] ?? [] as suggestion (suggestion.frames.join('-') + suggestion.edge)}
						<div class="sug">
							<span class="line"><span class="code amber">{timecode(suggestion.at_s)}</span><span class="what">{kindLabel[suggestion.kind]}: {suggestion.note}</span></span>
							<span class="row"><button type="button" class="key" onclick={() => acceptSuggestion(index, suggestion)}>Accept</button><button type="button" class="key" onclick={() => dismissSuggestion(current.id, suggestion)}>Dismiss</button></span>
						</div>
					{/each}
					{#if suggestionCount && !(suggestions[current.id]?.length)}<p class="hint">None on this entry; the timeline marks them in amber.</p>{/if}
					{#if suggestionCount}<div class="row"><button type="button" class="key" onclick={acceptAllSuggestions}>Accept all</button><button type="button" class="key" onclick={() => { suggestions = {}; suggesting = ''; }}>Dismiss all</button></div>{/if}
				</section>
			{/if}
			<section>
				<p class="cp">Song</p>
				{#if cut?.music}
					<p class="title">{cut.music.name}</p>
					<p class="code">{cut.music.bpm} BPM · {cut.music.duration_s.toFixed(1)}s · from the cut's start</p>
					<div class="row">
						{#if !frozen && !readOnly && !matchPreview}<button type="button" class="key" onclick={() => void matchMusic()} disabled={matching || !clips.length} title="Slide each entry within its own footage to where its sound matches the song, keeping your order; entries that can't match confidently snap their cut to the nearest beat. You preview it before anything is saved.">{matching ? 'Matching…' : 'Match to music'}</button>{/if}
						<button type="button" class="key" onclick={() => void removeSong()} title="Detach the song from this cut (the file stays in the project)">Remove</button>
					</div>
				{:else}
					<p class="hint">No song on this cut.</p>
					<div class="row">
						<label class={['key', attaching && 'busy']} title="Attach a song: it plays from the cut's start, and its beat grid is worked out for Match to music">{attaching ? 'Attaching…' : 'Attach song'}<input type="file" accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.aif,.aiff" class="file" disabled={attaching} onchange={(event) => { void attachSong(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} /></label>
					</div>
				{/if}
			</section>
			<section>
				<p class="cp">Source</p>
				<p class="code cut1" title={currentTake?.name ?? current.assetId}>{currentTake?.name ?? current.assetId}{currentTake?.width ? ` · ${currentTake.width}×${currentTake.height}` : ''}</p>
				{#if currentTake?.job_id}<p class="code cut1">{currentTake.generation?.model ?? 'job'} · {currentTake.generation?.resolution ?? ''}{currentTake.generation?.draft && !currentTake.generation.finalized_at ? ' draft' : ''}</p>{/if}
				{#if promptText}<p class="prompt" title={promptText}>{promptText}</p>{/if}
			</section>
		</div>
	{/if}
{:else}
<div class="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-nr-deep/95 px-4 pb-6 pt-5 sm:px-6" role="dialog" aria-label={source.kind === 'cut' ? 'Cut player' : 'Sequence player'}>
	<div class="w-full max-w-[1320px]">
		<div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 font-mono text-[11px] text-nr-muted">
			{#if source.kind === 'cut'}
				<span class="tracking-[.14em] text-ink-3">CUT</span>
				<span class="text-nr-ink">{cut?.name ?? ''}</span>
				<span class={frozen ? 'text-nr-mark' : 'text-nr-muted'}>v{shownVersion}{frozen ? ' · locked' : ''}</span>
			{:else}
				<span class="tracking-[.14em] text-ink-3">SEQUENCE</span>
			{/if}
			<span>{clips.length ? `${clips.length} ${clips.length === 1 ? "clip" : "clips"} · ${total.toFixed(2)}s` : `loading ${loading}/${expected}`}</span>
			{#if unread > 0}<span class="text-nr-faint" title="The timeline plays from what the cut already says while each file is read">reading {clips.length - unread}/{clips.length}</span>{/if}
			{#if buffering && !paused}<span role="status" class="text-nr-mark">Buffering…</span>{/if}
			<span class="text-nr-faint" title={source.kind === 'cut' ? 'Trims, ramps and order save to this cut; takes and shots are untouched' : 'Trims and ramps save to the takes'}>
				{source.kind === 'cut' ? (frozen ? 'picture locked · read-only' : readOnly ? 'read-only' : 'edits save to this cut') : 'trims save to the takes'}
			</span>
			<span class="grow"></span>
			{#if saveState}<span class="text-nr-dim">{saveState === 'saving' ? 'saving…' : 'saved'}</span>{/if}
			{#if source.kind === 'cut' && cut}
				{#if matchPreview}
					<span class="text-nr-mark" title="Previewing: nothing is saved until you keep it">matched: {matchCounts}</span>
					<button type="button" class="ctl suggest" onclick={keepMatch}>keep</button>
					<button type="button" class="ctl" onclick={undoMatch}>undo</button>
				{:else if mixUrl}
					<span class="text-nr-mark" title="The built sound mix of this locked version plays in place of the takes' own audio">♪ sound mix v{shownVersion}</span>
					<Toggle label="Play the mix" on="mix" off="mix" bind:checked={songOn} onchange={() => syncSong()} />
				{:else if cut.music}
					<span class="max-w-[220px] truncate text-nr-mark" title={`${cut.music.name} · ${cut.music.bpm} BPM · ${cut.music.duration_s.toFixed(1)}s, plays from the cut's start`}>♪ {cut.music.name} · {cut.music.bpm} BPM</span>
					<Toggle label="Play the song" on="song" off="song" bind:checked={songOn} onchange={() => syncSong()} />
					{#if !frozen && !readOnly}<button type="button" class="ctl suggest" onclick={() => void matchMusic()} disabled={matching || !clips.length} title="Slide each entry within its own footage to where its audio matches the song, keeping your order; entries that can't match confidently snap their cut to the nearest musical beat. You preview it before anything is saved.">{matching ? 'matching…' : 'match to music'}</button>{/if}
					<button type="button" class="ctl" onclick={() => void removeSong()} title="Detach the song from this cut (the file stays in the project)">remove song</button>
				{:else}
					<label class={['ctl suggest cursor-pointer', attaching && 'opacity-50']} title="Attach a song to this cut: it plays from the cut's start, and its musical-beat grid is computed for Match to music">{attaching ? 'attaching…' : 'attach song'}<input type="file" accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.aif,.aiff" class="hidden" disabled={attaching} onchange={(event) => { void attachSong(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} /></label>
				{/if}
			{/if}
			{#if source.kind === 'cut' && !readOnly && !matchPreview}
				{#if suggestionCount}
					<span class="text-nr-mark">{suggestionCount} suggested {suggestionCount === 1 ? 'trim' : 'trims'}</span>
					<button type="button" class="ctl suggest" onclick={acceptAllSuggestions}>accept all</button>
					<button type="button" class="ctl" onclick={() => { suggestions = {}; suggesting = ''; }}>dismiss all</button>
				{:else if suggesting === 'done'}
					<span class="text-nr-dim">no trims to suggest</span>
				{/if}
				<button type="button" class="ctl suggest" onclick={() => void suggestTrims()} disabled={suggesting === 'running' || !clips.length} title="Look for frozen frames, stutter, bad starts and stray frames in each entry's kept span (measured, not guessed). Nothing changes until you accept.">{suggesting === 'running' ? 'analysing…' : 'suggest trims'}</button>
			{/if}
			{#if source.kind === 'selection'}
				{#if pushName !== null}
					<!-- svelte-ignore a11y_autofocus -->
					<input class="name" bind:value={pushName} onkeydown={pushKey} aria-label="Cut name" autofocus />
					<button type="button" class="ctl push" onclick={() => void push()} disabled={pushing || !pushName.trim() || !clips.length}>{pushing ? 'pushing…' : 'push'}</button>
					<button type="button" class="ctl" onclick={() => (pushName = null)}>cancel</button>
				{:else}
					{#if pushed}<span class="text-ink-2">pushed “{pushed}” · open it in Cuts</span>{/if}
					<button type="button" class="ctl push" onclick={() => (pushName = nextCutName(project.production))} disabled={!clips.length} title="Save this selection — order, takes, trims and ramps — as a new cut">push to cut</button>
				{/if}
			{/if}
			<button type="button" class="ctl" aria-pressed={counterView.on} onclick={toggleCounter} title={counterView.on ? 'Hide the frame counter over the picture' : 'Show the frame counter: shot, take frame and cut timecode'}>counter</button>
			<button type="button" class="ctl" onclick={close} title="Close (Esc)">close</button>
		</div>

		<!-- The picture gives way to the timeline on short windows: height is capped, width follows 16:9. A cut has
		     a song lane and an entry row under the timeline, so its picture leaves room for them: the whole player
		     fits on one screen in both modes. -->
		<div class="relative mx-auto w-fit max-w-full">
			<canvas bind:this={canvas} class="block aspect-video max-w-full rounded-[3px] bg-black" style:height={`min(calc((100vw - 48px) * 0.5625), clamp(220px, calc(100dvh - ${source.kind === 'cut' ? 515 : 410}px), 670px))`} onclick={togglePause}></canvas>
			{#if standIn}<div class="pointer-events-none absolute inset-0 rounded-[3px] bg-black bg-no-repeat" style={standIn} aria-hidden="true"></div>{/if}
			<video bind:this={seekPreview} muted playsinline preload="auto" aria-hidden="true" class="pointer-events-none absolute inset-0 h-full w-full rounded-[3px] bg-black object-contain" style:visibility={previewVisible ? 'visible' : 'hidden'} onloadedmetadata={seekPreviewAfterMetadata} onseeked={showSeekPreview} onloadeddata={showSeekPreview}></video>
			<FrameCounter shot={counterShot} timecode={frameTimecode(programTime, editFps)} />
			<LiveMarkLayer />
		</div>

		<div class="transport mt-3" role="group" aria-label="Transport">
			<button type="button" class="tkey" onclick={() => startClip(index - 1)} disabled={clips.length < 2} aria-label="Previous clip" title="Previous clip (↑)"><span class="ico skip back" aria-hidden="true"></span></button>
			<button type="button" class="tkey" onclick={() => step(-1)} disabled={!current} aria-label="Back one frame" title="Back one frame (←)"><span class="ico step back" aria-hidden="true"></span></button>
			<button type="button" class={['tkey play', !paused && 'on']} onclick={togglePause} disabled={!clips.length} aria-label={paused ? 'Play' : 'Pause'} title="Play / pause (Space)">{#if paused}<span class="ico tri" aria-hidden="true"></span>{:else}<span class="ico bars" aria-hidden="true"></span>{/if}</button>
			<button type="button" class="tkey" onclick={() => step(1)} disabled={!current} aria-label="Forward one frame" title="Forward one frame (→)"><span class="ico step" aria-hidden="true"></span></button>
			<button type="button" class="tkey" onclick={() => startClip(index + 1)} disabled={clips.length < 2} aria-label="Next clip" title="Next clip (↓)"><span class="ico skip" aria-hidden="true"></span></button>
			<span class="readout first" title="Program time / cut length"><b>{programTime.toFixed(2)}</b><i>/</i>{total.toFixed(2)}s</span>
			{#if current}
				<span class="pair"><span class="cap">clip</span><span class="readout"><b>{index + 1}</b><i>/</i>{clips.length}</span></span>
				<span class="pair" title="Frame within this clip (source frames)"><span class="cap">frame</span><span class="readout"><b>{frameNumber + 1}</b><i>/</i>{frameTotal}</span></span>
				<span class="ml-2 min-w-0 truncate text-nr-ink">{current.title}</span>
				<span class="shrink-0 text-nr-faint">in {current.in.toFixed(2)} · out {current.out.toFixed(2)}{rate > 1.001 ? ` · ${rate.toFixed(2)}×` : ''}</span>
			{/if}
		</div>

		<div class="relative mt-4 rounded-[3px] border border-nr-line-soft bg-nr-deep p-3">
			{#if modify}{@render modifyWindow()}{/if}
			{#if clips.length}
				<Timeline fps={editFps} clips={timelineClips} {index} {programTime} onseek={seekProgram} onseekstart={beginSeek} onseekend={endSeek} ontrim={trim} ontrimend={trimEnd} onmove={move} onmodify={openModify} onpick={pickClip} picked={picking.picked} selected={picking.selected} {marks} locked={frozen} beats={cut?.music?.beats ?? []} song={cut?.music ? songPeaks : null} markerLane={source.kind === 'cut' ? markers : undefined} />
			{:else}
				<div class="h-[170px]"></div>
			{/if}
		</div>

		{#if source.kind === 'cut' && current}
			<!-- Editing an entry pauses playback, so the panel stays on the entry being edited. -->
			<section class="entry mt-2" aria-label="Selected entry" onpointerdown={() => { if (!paused) togglePause(); }}>
				<div class="flex flex-wrap items-center gap-2">
					<span class="tracking-[.14em] text-ink-3">ENTRY {index + 1} / {clips.length}</span>
					<b class="text-nr-ink">{current.title}</b>
					<span class="grow"></span>
					<span title="The cut's running length, with every trim and ramp">cut length <b class="text-nr-ink">{total.toFixed(2)}s</b></span>
					<span class="flex items-center gap-1.5">take
						<Pick label="Take for this entry" value={current.assetId} options={takeChoices.map((take, i) => ({ value: take.asset_id, label: `${i + 1} · ${take.name}`, hint: take.rejected ? 'rejected' : undefined }))} onchange={(assetId) => void swapTake(index, assetId)} disabled={readOnly || swapping || takeChoices.length < 2} />
					</span>
					{#if swapping}<span class="text-nr-dim">loading…</span>{/if}
					<button type="button" class="ctl" onclick={() => dropEntry(index)} disabled={readOnly || clips.length < 2} title={clips.length < 2 ? 'A cut keeps at least one entry' : 'Remove this entry from the cut; the take stays on its beat'}>drop entry</button>
				</div>
				{#if matchReport[current.id]}
					{@const r = matchReport[current.id]}
					<p class="mt-1.5 text-nr-mark"><span class="uppercase">{r.mode}</span> <span class="text-nr-mark-dim">{r.note}</span></p>
				{/if}
				{#if suggestions[current.id]?.length}
					<ul class="mt-1.5 grid gap-1" aria-label="Suggested trims for this entry">
						{#each suggestions[current.id] as suggestion (suggestion.frames.join('-') + suggestion.edge)}
							<li class="flex flex-wrap items-center gap-2 text-nr-mark">
								<span class="uppercase">{kindLabel[suggestion.kind]}</span>
								<span class="text-nr-mark-dim">{suggestion.note}</span>
								<span>→ {suggestion.edge} {suggestion.at_s.toFixed(3)}s</span>
								<button type="button" class="ctl suggest" onclick={() => acceptSuggestion(index, suggestion)}>accept</button>
								<button type="button" class="ctl" onclick={() => dismissSuggestion(current.id, suggestion)}>dismiss</button>
							</li>
						{/each}
					</ul>
				{/if}
				<!-- Where the take came from folds away, so the player keeps the shape of the selection preview. -->
				<details class="source-details mt-1">
					<summary>{currentTake?.name ?? current.assetId} · {current.duration.toFixed(2)}s, kept {current.in.toFixed(2)}–{current.out.toFixed(2)}</summary>
					<dl class="source mt-1.5">
						<dt>full length</dt><dd>{current.duration.toFixed(2)}s{currentTake?.width ? ` · ${currentTake.width}×${currentTake.height}` : ''}</dd>
						<dt>generation</dt><dd>{#if currentTake?.job_id}{currentTake.generation?.model ?? 'job'} · {currentTake.job_id}{currentTake.generation?.resolution ? ` · ${currentTake.generation.resolution}` : ''}{:else}<span class="text-nr-faint">no generation job on record</span>{/if}</dd>
						<dt>prompt</dt><dd class="prompt">{#if currentTake?.generation?.prompt}{currentTake.generation.prompt}{:else if currentCard?.video_prompt}<span class="text-nr-faint">shot's video prompt:</span> {currentCard.video_prompt}{:else}<span class="text-nr-faint">none on record</span>{/if}</dd>
					</dl>
				</details>
			</section>
		{/if}

		<div class="hints mt-2" aria-label="Keys">
			{#each keyHints as [keys, what] (keys)}<span><kbd>{keys}</kbd>{what}</span>{/each}
			<span class="mouse">drag a clip edge to trim · drag a clip to move it · double-click a clip to change its speed</span>
		</div>
		{#if error}<p class="mt-1 font-mono text-[10px] text-nr-danger-text">{error}</p>{/if}
		{#if skipped.length}<p class="mt-1 font-mono text-[10px] text-nr-mark-dim">Not analysed: {skipped.join(' · ')}</p>{/if}
	</div>
</div>

{/if}

<style>
	.ctl { border: 0; border-radius: 4px; background: var(--color-control); padding: 0 8px; color: var(--color-ink-2); font: 9.5px/20px var(--font-mono); letter-spacing: .1em; text-transform: uppercase; transition: background-color 140ms ease, color 140ms ease; }
	.ctl:hover:not(:disabled) { background: oklch(.26 .0039 70); color: var(--color-ink); }
	.ctl:disabled { opacity: .45; }
	.ctl[aria-pressed='true'] { background: color-mix(in oklch, var(--color-teal) 22%, var(--color-control)); color: var(--color-ink); }
	.transport { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 8px; font: 11px var(--font-mono); color: var(--color-nr-muted); }
	.tkey { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 34px; height: 32px; border: 0; border-radius: 4px; background: var(--color-control); color: var(--color-ink-2); transition: background-color 140ms ease, color 140ms ease; }
	.tkey:hover:not(:disabled), .tkey.on { background: oklch(.26 .0039 70); color: var(--color-ink); }
	.tkey:disabled { opacity: .35; }
	.tkey.play { width: 44px; }
	.readout { flex: none; border: 0; border-radius: 4px; background: var(--color-panel); padding: 0 7px; color: var(--color-nr-muted); line-height: 22px; }
	.readout b { color: var(--color-nr-ink); font-weight: 400; }
	.readout i { margin: 0 3px; color: var(--color-nr-faint); font-style: normal; }
	.readout.first { margin-left: 8px; }
	.pair { display: inline-flex; flex: none; align-items: center; gap: 6px; margin-left: 6px; }
	.transport .cap { flex: none; color: var(--color-nr-faint); font: 9px var(--font-mono); letter-spacing: .1em; text-transform: uppercase; }
	.ico { display: block; }
	.ico.tri { width: 8px; height: 10px; margin-left: 2px; background: currentColor; clip-path: polygon(0 0, 100% 50%, 0 100%); }
	.ico.bars { width: 8px; height: 10px; border-inline: 3px solid currentColor; }
	.ico.step { width: 6px; height: 8px; background: currentColor; clip-path: polygon(0 0, 100% 50%, 0 100%); }
	.ico.step.back { transform: scaleX(-1); }
	.ico.skip { width: 8px; height: 8px; background: currentColor; clip-path: polygon(0 0, 6px 4px, 6px 0, 8px 0, 8px 8px, 6px 8px, 6px 4px, 0 8px); }
	.ico.skip.back { transform: scaleX(-1); }
	.hints { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; color: var(--color-nr-faint); font: 10px var(--font-sans); }
	.hints span { display: inline-flex; align-items: center; gap: 6px; }
	.hints kbd { border: 0; border-radius: 3px; background: var(--color-panel); padding: 0 4px; color: var(--color-nr-muted); font: 9px/14px var(--font-mono); white-space: pre; }
	.hints .mouse { opacity: .8; }
	.ctl.suggest { color: var(--color-amber); }
	.ctl.push { color: var(--color-ink); }
	.source-details summary { cursor: pointer; color: var(--color-nr-faint); }
	.source-details summary:hover { color: var(--color-nr-muted); }
	.source-details .prompt { max-height: 96px; overflow: auto; }
	.entry { border: 0; background: var(--color-nr-deep); padding: 6px 8px; border-radius: 3px; font: 10px var(--font-mono); color: var(--color-nr-muted); }
	.source { display: grid; grid-template-columns: 84px 1fr; gap: 2px 8px; }
	.source dt { color: var(--color-nr-faint); text-transform: uppercase; }
	.source dd { margin: 0; color: var(--color-nr-muted); overflow-wrap: anywhere; }
	.source .prompt { max-height: 3.6em; overflow-y: auto; }
	.name { width: 160px; border: 0; background: var(--color-raised); padding: 2px 6px; color: var(--color-ink); outline: none; border-radius: 4px; }
	.name:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -1px; }

	/* The docked steps (inline in the Cut stage) of the Cut stage (look B, DESIGN.md). */
	.docked { display: flex; height: 100%; min-height: 0; flex-direction: column; color: var(--color-ink-2); font: 12.5px/1.35 var(--font-sans); }
	.docked .bar { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 2px 7px; padding: 10px 14px 6px; }
	.docked h1 { margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink); font-size: 13px; font-weight: 400; }
	.docked .code, .entry-details .code { color: var(--color-ink-3); font: 10.5px var(--font-mono); letter-spacing: 0.01em; white-space: nowrap; }
	.docked .code.teal { color: var(--color-teal); }
	.docked .facts { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
	.docked .grow { flex: 1; }
	.amber { color: var(--color-amber) !important; }
	.docked .picture { display: flex; min-height: 160px; flex: 1; align-items: center; justify-content: center; overflow: hidden; padding: 2px 14px 4px; }
	.docked .pin { position: relative; height: 100%; max-width: 100%; aspect-ratio: 16 / 9; }
	.docked .screen { display: block; width: 100%; height: 100%; border-radius: 6px; background: #000; cursor: pointer; }
	.docked .cover { position: absolute; inset: 0; border-radius: 6px; background-color: #000; background-repeat: no-repeat; pointer-events: none; }
	.docked .peek { width: 100%; height: 100%; object-fit: contain; }
	/*
	 * Picture (Look fix 7, #73): the picture is always 16:9, sized by CSS alone so a window drag never throws it
	 * about. It takes the column's width unless that would leave the deck under it less than its room
	 * (--deck-room); then it narrows, centred, and the spare width shows as black bars at the left and right.
	 * Spare height never sits above or below the picture: it goes to the deck, under the lanes.
	 */
	/* Header 36 + deck margins 20 + transport 38 + lanes 423 (ruler, markers, picture, take sound, score, sound effects, and its padding). The
	   score and sound-effects lanes are always there, empty until they have sound (operator), so a song adds nothing. */
	/* Sound (#134, operator: the viewer must not shift between the steps) sizes its picture by Picture's own rule. */
	.docked:is(.edit, .mixd) { --deck-room: 522px; container-type: size; }
	.docked:is(.edit, .mixd) .picture { flex: none; min-height: 0; margin: 2px 14px 0; padding: 0; border-radius: 6px; background: #000; }
	.docked:is(.edit, .mixd) .pin { height: auto; width: max(212px, min(100%, calc((100cqh - var(--deck-room)) * 16 / 9))); }
	/* The deck: transport and lanes on one flat graphite surface, no top highlight or depth (operator). */
	.docked .deck { position: relative; display: flex; min-height: 0; flex-direction: column; }
	.docked.edit .deck { flex: 1; margin: 8px 14px 12px; border-radius: 8px; background: oklch(.145 .002 70); }
	.docked .transport { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 2px; padding: 6px 10px 2px; }
	.docked.edit .transport { gap: 3px; padding: 8px 10px 4px; }
	.ib { display: inline-flex; width: 22px; height: 22px; flex: none; align-items: center; justify-content: center; border: 0; border-radius: 5px; background: none; padding: 0; color: var(--color-ink-3); cursor: pointer; }
	/* Bigger transport keys (operator): 26px, square-ish, under the 28px ceiling; play sits on a tonal fill. */
	.docked.edit .ib { width: 30px; height: 26px; color: var(--color-ink-2); }
	.docked.edit .ib.play { width: 38px; background: var(--color-control); }
	.docked.edit .ib.play:hover:not(:disabled) { background: oklch(.26 .0039 70); }
	.ib:hover:not(:disabled) { color: var(--color-ink); }
	.ib.play { color: var(--color-ink); }
	.ib:disabled { opacity: 0.4; cursor: default; }
	.ib:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; }
	.docked .where { padding-left: 8px; }
	.docked .tc { display: flex; gap: 6px; margin: 0 auto; border: 0; border-radius: 3px; background: none; padding: 2px 5px; font-variant-numeric: tabular-nums; cursor: pointer; }
	.docked .tc:hover { background: oklch(.2 .003 70); }
	.docked .tc:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; }
	.docked .tc b { font-weight: 400; color: var(--color-amber); }
	.docked .zm { min-width: 30px; text-align: center; }
	.docked .zkeys, .docked .ukeys { display: inline-flex; flex: none; align-items: center; }
	.docked .ukeys { gap: 1px; }
	.docked .loop { margin-left: 6px; }
	.docked .cut { margin-left: 4px; }
	.docked .lanes { flex: none; padding: 6px 14px 12px; }
	.docked.edit .lanes { padding: 4px 10px 12px; }
	.docked .empty { height: 100px; }
	.docked .mix { display: flex; flex: none; flex-direction: column; gap: 3px; padding: 8px 14px 6px; }
	.docked .mrow { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 10px; }
	.docked .mh { display: flex; min-width: 0; height: 22px; flex: 0 0 284px; align-items: center; color: var(--color-ink-3); }
	.docked .ml { position: relative; min-width: 0; flex: 1 1 320px; }
	/*
	 * Sound (#134): a smaller picture and the room to the audio. One header column (--head) runs down the whole step:
	 * the ruler, markers and picture lane, every sound lane and every settings row put their names in it, and their
	 * lanes and controls all start on the same line after it. Nothing sits in the column that isn't a row's name.
	 */
	/* The picture is the tallest lane (operator, #134); audio lanes grow to fill but stop below it. */
	.docked.mixd { --head: 148px; --pic-h: 80px; --lane-h: 46px; }
	.docked.mixd .transport { padding: 6px 14px 2px; }
	.docked.mixd .deck { flex: 1; min-height: 0; }
	.docked.mixd .mix { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: thin; }
	.docked.mixd .mix > :global(*) { flex: none; }
	.docked.mixd .mix > :global(.mrow:not(.pr)) { flex: 1 1 var(--lane-h); }
	.docked.mixd .mh { flex-basis: var(--head); }
	.docked.mixd .mrow.pr { align-items: flex-start; }
	.docked.mixd .pr .mh { height: auto; flex-direction: column; align-items: stretch; gap: 3px; }
	.docked.mixd .pr .mh span { display: flex; align-items: center; }
	.docked.mixd .pr .hr { height: 18px; }
	.docked.mixd .pr .hm { height: 14px; }
	.docked.mixd .pr .hp { height: var(--pic-h); }
	@media (max-width: 767px) {
		.docked.mixd { --head: 100%; overflow-y: auto; }
		.docked.mixd .deck, .docked.mixd .mix { flex: none; overflow: visible; }
		.docked.mixd .pr .hr, .docked.mixd .pr .hm { display: none !important; }
		.docked.mixd .pr .hp { height: auto; }
	}
	.docked .said { margin: 0; flex: none; padding: 0 14px 8px; color: var(--color-amber); font: 10.5px var(--font-mono); }
	.docked .said.bad { color: #ff7a6b; }
	@media (pointer: coarse) { .ib, .docked.edit .ib { width: 36px; height: 36px; } }
	/* A phone: no side bars, the picture takes the column and the deck runs under it at its own height. */
	@media (max-width: 767px) { .docked:is(.edit, .mixd) { container-type: inline-size; overflow-y: auto; } .docked:is(.edit, .mixd) .picture { margin-inline: 10px; } .docked:is(.edit, .mixd) .pin { width: 100%; } .docked.edit .deck { flex: none; margin-inline: 10px; } }

	.entry-details { display: flex; flex-direction: column; gap: 14px; padding: 12px 8px 10px; color: var(--color-ink-2); font: 12.5px/1.35 var(--font-sans); }
	.entry-details section { display: flex; min-width: 0; flex-direction: column; gap: 3px; }
	.entry-details p { margin: 0; padding: 0 6px; }
	.entry-details .cp { color: var(--color-ink-3); padding-bottom: 1px; }
	.entry-details .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink); }
	.entry-details .hint { color: var(--color-ink-3); font-size: 12px; line-height: 1.5; }
	.entry-details .cut1 { overflow: hidden; text-overflow: ellipsis; }
	.entry-details .prompt { display: -webkit-box; overflow: hidden; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; color: var(--color-ink-2); font-size: 12px; line-height: 1.45; }
	.pickrow { display: flex; width: 100%; height: 22px; align-items: center; gap: 8px; border: 0; border-radius: 5px; background: none; padding: 0 6px; color: var(--color-ink-2); text-align: left; cursor: pointer; }
	.pickrow:hover:not(:disabled) { color: var(--color-ink); }
	.pickrow[aria-pressed='true'] { background: var(--color-selected); color: var(--color-teal-ink); cursor: default; }
	.pickrow .v { color: inherit !important; }
	.pickrow .state { color: var(--color-ink-3); }
	.pickrow[aria-pressed='true'] .state { color: var(--color-teal); }
	.pickrow.excluded .v { text-decoration: line-through; }
	.pickrow .r { margin-left: auto; }
	.pickrow:disabled:not([aria-pressed='true']) { opacity: 0.45; cursor: default; }
	.entry-details dl { display: grid; grid-template-columns: auto 1fr; gap: 3px 14px; margin: 0 6px 6px; font-size: 12px; }
	.entry-details dt { color: var(--color-ink-3); }
	.entry-details dd { margin: 0; color: var(--color-ink) !important; }
	.entry-details .row { display: flex; flex-wrap: wrap; gap: 4px; padding: 3px 6px 0; }
	.sug { display: flex; flex-direction: column; gap: 3px; padding: 2px 0 4px; }
	.sug .line { display: flex; min-width: 0; gap: 6px; padding: 0 6px; white-space: nowrap; }
	.sug .what { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: oklch(.835 .004 70); }
	.sug .row { padding-top: 0 !important; }
	.key.busy { opacity: 0.5; }
	.file { position: absolute; width: 1px; height: 1px; overflow: hidden; opacity: 0; }
	label.key { position: relative; }
</style>
