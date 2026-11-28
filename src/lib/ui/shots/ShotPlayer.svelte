<script lang="ts">
	/**
	 * A grown shot's player (Shots look 7, GitHub #53 / V1S-532): the take full-frame in its 16:9 box, sized to fit
	 * the room it is given, with its frame strip, scrub bar and sound right under it and the play controls under those.
	 * The frame under the pointer shows in the room under the lanes, which the fit keeps free.
	 */
	import type { Take } from '$lib/domain/takes';
	import { timecode } from '$lib/domain/viewer-keys';
	import { posterUrl, proxyUrl } from '$lib/media/gpu/clipBanks';
	import { referenceImageUrl } from '$lib/media/reference-images';
	import ScrubLanes from '$lib/ui/shots/ScrubLanes.svelte';

	let { take, width, playing = $bindable(true), muted = $bindable(false), planned = '' }: {
		take: Take | null;
		/** The picture's width in px, worked out by the grid so the grown card fits on screen. */
		width: number;
		playing?: boolean;
		muted?: boolean;
		/** The planned length, said when the shot has no take yet. */
		planned?: string;
	} = $props();

	let video = $state<HTMLVideoElement | null>(null);
	let time = $state(0);
	let length = $state(0);
	let aspect = $state(16 / 9);
	const spanIn = $derived(Math.max(0, take?.in_s ?? 0));

	$effect(() => {
		void take?.asset_id;
		time = 0; length = take?.kind === 'video' ? (take.duration_s ?? 0) : 0; playing = true;
	});
	// While playing, the playhead follows the picture every frame (timeupdate alone fires a few times a second).
	$effect(() => {
		if (!video || !playing) return;
		const element = video;
		let frame = requestAnimationFrame(function tick() { time = element.currentTime; frame = requestAnimationFrame(tick); });
		return () => cancelAnimationFrame(frame);
	});
	$effect(() => {
		if (!video) return;
		video.muted = muted;
		// A browser that will not start sound on its own starts the picture muted, and the mute control says so.
		if (playing) void video.play().catch(() => { if (video && !video.muted) { muted = true; video.muted = true; void video.play().catch(() => (playing = false)); } });
		else video.pause();
	});

	function seek(to: number) {
		if (!video || !length) return;
		video.currentTime = Math.min(length, Math.max(0, to));
		time = video.currentTime;
	}
	const still = (clip: Take) => (clip.kind === 'video' ? (posterUrl(clip.url, clip.in_s ?? 0) ?? '') : referenceImageUrl(clip.url, 'large'));
</script>

<div class="player" style:width={`${Math.round(width)}px`}>
	<div class="picture">
		{#if take?.kind === 'video'}
			{#key take.asset_id}
				<!-- svelte-ignore a11y_media_has_caption -->
				<video bind:this={video} src={`${proxyUrl(take.url)}#t=${spanIn}`} poster={still(take) || undefined} loop playsinline preload="auto" disablepictureinpicture
					ontimeupdate={(event) => (time = event.currentTarget.currentTime)}
					onloadedmetadata={(event) => { length = event.currentTarget.duration; if (event.currentTarget.videoHeight) aspect = event.currentTarget.videoWidth / event.currentTarget.videoHeight; }}
					onclick={(event) => { event.stopPropagation(); playing = !playing; }}></video>
			{/key}
		{:else if take}
			<img src={still(take)} alt="" draggable="false" />
		{:else}
			<span class="none cp">No take{planned ? ` · planned ${planned}` : ''}</span>
		{/if}
	</div>
	{#if take?.kind === 'video'}
		<ScrubLanes {take} {time} {length} {aspect} peek="below" onseek={seek} />
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
		<div class="transport" onclick={(event) => event.stopPropagation()} ondblclick={(event) => event.stopPropagation()}>
			<button type="button" class="tg" onclick={() => (playing = !playing)} title={playing ? 'Pause (Space)' : 'Play (Space)'}>{playing ? 'Pause' : 'Play'}</button>
			<button type="button" class="tg" aria-pressed={muted} onclick={() => (muted = !muted)} title={muted ? 'Sound on (M)' : 'Mute (M)'}>{muted ? 'Muted' : 'Sound'}</button>
			<span class="tc code"><b>{timecode(time)}</b><span>/ {timecode(length)}</span></span>
			<span class="keys cp"><b>Esc</b> shrink · <b>↑↓</b> shot</span>
		</div>
	{/if}
</div>

<style>
	.player { display: flex; max-width: 100%; flex-direction: column; margin: 0 auto; container-type: inline-size; }
	/* The picture keeps 16:9 at any size: its box is set by the width the grid worked out, never stretched. */
	.picture { position: relative; display: flex; width: 100%; aspect-ratio: 16 / 9; align-items: center; justify-content: center; overflow: hidden; border-radius: 5px; background: #000; }
	.picture video, .picture img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
	.picture video { cursor: pointer; }
	.none { color: var(--color-ink-3); }
	.transport { display: flex; height: 24px; align-items: center; gap: 2px; white-space: nowrap; }
	.tc { display: flex; gap: 6px; margin-left: 8px; color: var(--color-ink-3); font: 10.5px var(--font-mono); }
	.tc b { font-weight: 400; color: var(--color-amber); }
	.keys { margin-left: auto; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink-3); }
	.keys b { font-weight: 400; color: var(--color-ink-2); }
	/* A narrow player (a phone) keeps its controls and drops the key hints. */
	@container (max-width: 460px) { .keys { display: none; } }
</style>
