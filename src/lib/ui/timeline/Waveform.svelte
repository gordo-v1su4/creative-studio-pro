<script lang="ts">
	import { onMount } from 'svelte';
	import { fractionAtProgram, programElapsed, type SpeedPoint } from '$lib/media/speed-curve';
	import { PEAKS_HZ, waveLevel } from '$lib/media/waveform';

	/**
	 * Audio peaks drawn across a span as it plays: source seconds [from, to)
	 * mapped through the speed ramp onto the width, so a hit sits where it
	 * is heard. Used for the song lane and each clip's own audio. With `body`, it draws two tones
	 * like SVS Studio: each column's peak in `color`, and its RMS body over it in `body`.
	 * With `solid` (Sound's lanes, #134, after the operator's project-stack-structure waveform): one closed mirrored shape
	 * instead of columns, `color` at its edges shading to `body` through the middle, a faint centre line and a hairline edge.
	 */
	let { peaks, from, to, speed = undefined, color = 'oklch(.708 .0049 70)', body = undefined, mirror = true, fill = 1, solid = false }: {
		peaks: number[]; from: number; to: number; speed?: SpeedPoint[]; color?: string; body?: string; mirror?: boolean;
		/** How much of the height the loudest peak takes (1: all of it). Below 1 leaves headroom so peaks never look cut off. */
		fill?: number;
		/** One smooth closed shape with a vertical shade, rather than a column per pixel. */
		solid?: boolean;
	} = $props();

	/** Peak samples either side of a column that its body averages over (about 30 ms each way). */
	const REACH = 3;

	let canvas = $state<HTMLCanvasElement>();
	let width = $state(0);
	let height = $state(0);

	$effect(() => {
		const c = canvas;
		if (!c || width < 2 || height < 2) return;
		const ratio = window.devicePixelRatio || 1;
		c.width = Math.round(width * ratio);
		c.height = Math.round(height * ratio);
		const g = c.getContext('2d')!;
		g.scale(ratio, ratio);
		g.clearRect(0, 0, width, height);
		const span = Math.max(1e-6, to - from);
		const played = programElapsed(speed, span);
		const full = (mirror ? height : height - 1) * Math.min(1, Math.max(0.05, fill));
		if (solid) {
			const mid = height / 2;
			g.fillStyle = 'rgb(110 110 110 / 0.14)';
			g.fillRect(0, Math.floor(mid), width, 1);
			const half: number[] = [];
			for (let x = 0; x < width; x++) {
				const t0 = from + fractionAtProgram(speed, span, (x / width) * played) * span;
				const t1 = from + fractionAtProgram(speed, span, ((x + 1) / width) * played) * span;
				half.push((waveLevel(peaks, Math.floor(t0 * PEAKS_HZ), Math.ceil(t1 * PEAKS_HZ) + 1, REACH).peak * full) / 2);
			}
			const shape = new Path2D();
			shape.moveTo(0, mid);
			half.forEach((h, x) => shape.lineTo(x + 0.5, mid - h));
			for (let x = half.length - 1; x >= 0; x--) shape.lineTo(x + 0.5, mid + half[x]);
			shape.closePath();
			const shade = g.createLinearGradient(0, 0, 0, height);
			shade.addColorStop(0, color);
			shade.addColorStop(0.5, body ?? color);
			shade.addColorStop(1, color);
			g.fillStyle = shade;
			g.fill(shape);
			g.strokeStyle = 'rgb(255 255 255 / 0.08)';
			g.lineWidth = 1;
			g.stroke(shape);
			return;
		}
		for (let x = 0; x < width; x++) {
			// The source time under each column, through the ramp (program → source).
			const t0 = from + fractionAtProgram(speed, span, (x / width) * played) * span;
			const t1 = from + fractionAtProgram(speed, span, ((x + 1) / width) * played) * span;
			const level = waveLevel(peaks, Math.floor(t0 * PEAKS_HZ), Math.ceil(t1 * PEAKS_HZ) + 1, REACH);
			const h = Math.max(1, level.peak * full);
			g.fillStyle = color;
			g.fillRect(x, mirror ? (height - h) / 2 : height - h, 1, h);
			if (!body) continue;
			const b = Math.max(1, Math.min(level.body, level.peak) * full);
			g.fillStyle = body;
			g.fillRect(x, mirror ? (height - b) / 2 : height - b, 1, b);
		}
	});

	onMount(() => {
		const resize = new ResizeObserver(([entry]) => { width = entry.contentRect.width; height = entry.contentRect.height; });
		resize.observe(canvas!);
		return () => resize.disconnect();
	});
</script>

<canvas bind:this={canvas} class="block h-full w-full"></canvas>
