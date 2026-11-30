<script lang="ts">
	/**
	 * The frame counter over a player's picture (Editor 3, ADR 0015): the shot code and its frame within the take
	 * (`PCK_0010 · 112/265`) top left, the cut's timecode top right. Drawn over the picture only; nothing here is ever
	 * rendered into a file (the Editor's mp4 burns the same counter in on the server, domain/frame-counter).
	 */
	import { counterView } from './frame-counter.svelte';

	let { shot, timecode }: { shot: string; timecode: string } = $props();
</script>

{#if counterView.on && shot}
	<div class="counter" aria-label="Frame counter">
		<span class="tag" title="Shot · frame within its take / frames in the take">{shot}</span>
		<span class="tag" title="Cut timecode (minutes:seconds:frames)">{timecode}</span>
	</div>
{/if}

<style>
	.counter { position: absolute; inset: 6px 6px auto; z-index: 2; display: flex; justify-content: space-between; gap: 8px; pointer-events: none; }
	.tag { min-width: 0; overflow: hidden; padding: 2px 6px; border-radius: 4px; background: rgb(0 0 0 / 0.62); box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.06); color: #e8e4de; font: 400 11px/1.3 var(--font-mono); letter-spacing: 0.02em; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
	.tag:last-child { flex: none; }
</style>
