<script lang="ts">
	/**
	 * A take's lanes under one playhead (CONTEXT.md: Viewer): its frame strip, the scrub bar with any Review Room
	 * notes on it, and its own sound. Moving over the lanes shows the frame at that point and its timecode; pressing
	 * or dragging seeks. Shared by the viewer and a grown shot card.
	 */
	import type { Take } from '$lib/domain/takes';
	import { timecode } from '$lib/domain/viewer-keys';
	import { proxyUrl, stripUrl } from '$lib/media/gpu/clipBanks';
	import { laneFrames, stripFrameStyle, stripIndex } from '$lib/media/strips';
	import { loadPeaks, waveColumns, wavePath } from '$lib/media/waveform';

	let { take, time, length, aspect = 16 / 9, marks = [], peek = 'above', onseek }: {
		take: Take | null;
		time: number;
		length: number;
		/** The picture's shape (width over height), so strip frames are drawn undistorted. */
		aspect?: number;
		/** Review Room notes, placed on the bar at their timecodes. */
		marks?: Array<{ id: string; left: number; at: number; done: boolean; title: string }>;
		/** Where the frame under the pointer is shown: over the lanes, or in the room under them. */
		peek?: 'above' | 'below';
		onseek: (to: number) => void;
	} = $props();

	const FRAME_LANE = 30;
	let hover = $state<number | null>(null);
	let track = $state<HTMLElement | null>(null);
	let laneWidth = $state(0);
	const strip = $derived(take?.kind === 'video' ? stripUrl(take.url) : null);
	const tiles = $derived(laneFrames(laneWidth / (FRAME_LANE * aspect)));
	const played = $derived(length ? Math.min(100, (time / length) * 100) : 0);

	let sound = $state<{ take: string; path: string; columns: number } | 'none' | null>(null);
	$effect(() => {
		const clip = take?.kind === 'video' ? take : null;
		sound = null;
		if (!clip) return;
		void loadPeaks(proxyUrl(clip.url)).then((peaks) => {
			if (take?.asset_id !== clip.asset_id) return;
			const columns = peaks ? waveColumns(peaks, 320) : [];
			sound = columns.length ? { take: clip.asset_id, path: wavePath(columns), columns: columns.length } : 'none';
		});
	});

	function scrub(event: PointerEvent) {
		if (!track || !length) return;
		const box = track.getBoundingClientRect();
		const at = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * length;
		hover = at;
		if (event.buttons & 1) onseek(at);
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div class="scrub" data-peek={peek} bind:this={track} bind:clientWidth={laneWidth} onpointermove={scrub} onpointerdown={scrub} onpointerleave={() => (hover = null)} onclick={(event) => event.stopPropagation()} ondblclick={(event) => event.stopPropagation()}>
	<div class="frames" style:height={`${FRAME_LANE}px`}>
		{#if strip}{#each tiles as frame, i (i)}<i style={stripFrameStyle(strip, frame)}></i>{/each}{/if}
	</div>
	<div class="track"><i style:width={`${played}%`}></i>{#each marks as mark (mark.id)}<button type="button" class="note" class:done={mark.done} style:left={`${mark.left}%`} title={mark.title} aria-label={`Note at ${timecode(mark.at)}`} onpointerdown={(event) => event.stopPropagation()} onclick={() => onseek(mark.at)}></button>{/each}</div>
	<div class="wave">
		{#if sound && sound !== 'none'}
			<svg viewBox={`0 0 ${sound.columns} 2`} preserveAspectRatio="none" aria-hidden="true"><path d={sound.path} /></svg>
			<svg class="played" viewBox={`0 0 ${sound.columns} 2`} preserveAspectRatio="none" aria-hidden="true" style:clip-path={`inset(0 ${100 - played}% 0 0)`}><path d={sound.path} /></svg>
		{:else if sound === 'none'}
			<span class="cp">No sound</span>
		{/if}
	</div>
	<b class="playhead" style:left={`${played}%`}></b>
	{#if hover !== null && length}
		<span class="at" style:left={`${Math.min(Math.max(hover / length * laneWidth, strip ? 80 : 30), laneWidth - (strip ? 80 : 30))}px`}>
			{#if strip}<i class="peek" style={`${stripFrameStyle(strip, stripIndex(hover, length))} aspect-ratio: ${aspect};`}></i>{/if}
			<span class="code">{timecode(hover)}</span>
		</span>
	{/if}
</div>

<style>
	.scrub { position: relative; display: flex; flex: none; flex-direction: column; gap: 4px; padding: 4px 0 6px; cursor: ew-resize; touch-action: none; }
	.frames { display: flex; flex: none; overflow: hidden; border-radius: 3px; background: var(--color-raised); }
	.frames i { min-width: 0; flex: 1; background-repeat: no-repeat; opacity: 0.8; }
	.scrub:hover .frames i { opacity: 1; }
	.track { position: relative; height: 3px; flex: none; background: oklch(.241 .004 70); transition: height 110ms ease-out, margin 110ms ease-out; }
	.scrub:hover .track { height: 8px; margin: -2.5px 0; }
	.track i { position: absolute; inset: 0 auto 0 0; background: linear-gradient(90deg, oklch(.319 .004 70), var(--color-graphite-400)); }
	/* A note from Review Room: an amber rectangle on the bar at its timecode. */
	.track .note { position: absolute; top: 50%; width: 4px; height: 12px; margin: -6px 0 0 -2px; border: 0; background: var(--color-amber); padding: 0; cursor: pointer; }
	.track .note.done { opacity: 0.4; }
	.wave { position: relative; display: flex; height: 22px; flex: none; align-items: center; }
	.wave svg { position: absolute; inset: 0; width: 100%; height: 100%; fill: oklch(.328 .004 70); }
	.wave svg.played { fill: var(--color-ink-2); opacity: 0.85; }
	.wave .cp { color: var(--color-ink-3); }
	.playhead { position: absolute; top: 2px; bottom: 4px; width: 3px; margin-left: -1px; background: oklch(.952 .004 70); pointer-events: none; }
	.at { position: absolute; bottom: calc(100% + 2px); z-index: 6; display: flex; flex-direction: column; align-items: center; gap: 3px; transform: translateX(-50%); pointer-events: none; }
	/* Under the lanes the timecode sits on top, against the bar, and the frame hangs below it. */
	.scrub[data-peek='below'] .at { top: calc(100% + 2px); bottom: auto; flex-direction: column-reverse; }
	.at .peek { display: block; width: 160px; border-radius: 4px; background-color: #000; background-repeat: no-repeat; }
	.at .code { border-radius: 3px; background: oklch(.241 .004 70); padding: 1px 5px; color: var(--color-amber); font: 10.5px var(--font-mono); }
</style>
