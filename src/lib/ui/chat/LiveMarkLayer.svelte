<script lang="ts">
	import { liveMarks } from './live-marks.svelte';

	/**
	 * Gemini Live (R&D): the pen over a player. Only during a Gemini Live call: a small pen key in the corner; with it
	 * on, dragging on the picture draws a mark the voice sees. Marks are drawn here in screen coordinates (as stored).
	 */
	let layer = $state<HTMLDivElement | null>(null);
	let drawing = false;
	let box = $state({ left: 0, top: 0 });

	function at(event: PointerEvent) { return { x: event.clientX, y: event.clientY }; }
	function down(event: PointerEvent) {
		if (!liveMarks.pen) return;
		event.preventDefault(); event.stopPropagation();
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		drawing = true;
		liveMarks.start(at(event));
	}
	function move(event: PointerEvent) { if (drawing) liveMarks.extend(at(event)); }
	function up() { if (drawing) { drawing = false; liveMarks.end(); } }
	$effect(() => {
		void liveMarks.strokes;
		const rect = layer?.getBoundingClientRect();
		if (rect) box = { left: rect.left, top: rect.top };
	});
	const path = (points: { x: number; y: number }[]) => points.map((p, i) => `${i ? 'L' : 'M'}${(p.x - box.left).toFixed(1)} ${(p.y - box.top).toFixed(1)}`).join(' ');
</script>

{#if liveMarks.offered}
	<div bind:this={layer} class="marks" class:pen={liveMarks.pen} onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} role="presentation">
		<svg aria-hidden="true">{#each liveMarks.strokes as stroke, i (i)}<path d={path(stroke)} />{/each}</svg>
		<button type="button" class="penkey" class:on={liveMarks.pen} onpointerdown={(event) => event.stopPropagation()} onclick={(event) => { event.stopPropagation(); liveMarks.pen = !liveMarks.pen; if (!liveMarks.pen) liveMarks.clear(); }}
			title={liveMarks.pen ? 'Stop marking (clears the marks)' : 'Mark the picture for the voice: drag to circle what you mean'} aria-pressed={liveMarks.pen}>{liveMarks.pen ? 'Marking' : 'Mark'}</button>
	</div>
{/if}

<style>
	.marks { position: absolute; inset: 0; pointer-events: none; z-index: 4; }
	.marks.pen { pointer-events: auto; cursor: crosshair; }
	svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
	path { fill: none; stroke: #ff4d4d; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
	.penkey { pointer-events: auto; position: absolute; top: 8px; right: 8px; border: 0; border-radius: 5px; background: rgb(0 0 0 / 0.55); padding: 3px 10px; color: var(--color-ink-2, #c9d1d6); font: 11px var(--font-mono, monospace); cursor: pointer; }
	.penkey.on { background: rgb(255 77 77 / 0.85); color: #fff; }
</style>
