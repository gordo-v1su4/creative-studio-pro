<script lang="ts">
	import { onMount } from 'svelte';
	import type { ResidentFrameBank } from '$lib/media/gpu/ResidentFrameBank';
	import { attachTiles } from '$lib/media/gpu/clipBanks';

	/**
	 * Frames from the kept span laid side by side, drawn straight from the GPU frame bank. Every tile is a true 16:9
	 * frame at the strip's height, never stretched or squeezed to fit: the canvas is as wide as the whole tiles need,
	 * and the clip's edge cuts the last one off straight.
	 */
	let { bank, inS, outS }: { bank: ResidentFrameBank | null; inS: number; outS: number } = $props();

	let box = $state<HTMLDivElement>();
	let canvas = $state<HTMLCanvasElement>();
	let size = $state({ width: 0, height: 0 });
	let draw: ((views: GPUTextureView[]) => void) | null = $state(null);

	const tile = $derived((size.height * 16) / 9);
	const count = $derived(tile > 0 ? Math.max(1, Math.ceil(size.width / tile - 0.01)) : 1);

	$effect(() => {
		if (!draw || !bank || !canvas || size.width < 2 || tile < 2) return;
		const ratio = window.devicePixelRatio || 1;
		canvas.width = Math.round(count * tile * ratio);
		canvas.height = Math.round(size.height * ratio);
		// Each tile shows the frame at its own middle, by where that middle sits along the clip.
		const views: GPUTextureView[] = [];
		let last: GPUTextureView | null = null;
		for (let i = 0; i < count; i++) {
			const frame = bank.frameAt(inS + Math.min(1, ((i + 0.5) * tile) / size.width) * (outS - inS));
			last = frame?.view ?? last;
			if (last) views.push(last);
		}
		// A frame the bank hasn't got yet repeats the one before, so every tile keeps its 16:9 width.
		if (views.length === count) draw(views);
	});

	onMount(() => {
		const resize = new ResizeObserver(([entry]) => (size = { width: entry.contentRect.width, height: entry.contentRect.height }));
		resize.observe(box!);
		attachTiles(canvas!).then((attached) => (draw = attached)).catch(() => {});
		return () => resize.disconnect();
	});
</script>

<div bind:this={box} class="h-full w-full overflow-hidden">
	<!-- A clip narrower than one frame shows that frame's middle, cut straight on both sides. -->
	<canvas bind:this={canvas} class="block h-full" style:width="{count * tile}px" style:margin-left="{count === 1 ? Math.min(0, (size.width - tile) / 2) : 0}px"></canvas>
</div>
