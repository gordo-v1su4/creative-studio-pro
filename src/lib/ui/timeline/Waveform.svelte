<script lang="ts">
	import { onMount, untrack } from 'svelte';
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
	let { peaks, from, to, speed = undefined, color = 'oklch(.708 .0049 70)', body = undefined, mirror = true, fill = 1, solid = false, sweep = undefined }: {
		peaks: number[]; from: number; to: number; speed?: SpeedPoint[]; color?: string; body?: string; mirror?: boolean;
		/** How much of the height the loudest peak takes (1: all of it). Below 1 leaves headroom so peaks never look cut off. */
		fill?: number;
		/** One smooth closed shape with a vertical shade, rather than a column per pixel. */
		solid?: boolean;
		/** With `solid`: a left-to-right gradient across the whole lane rather than this piece, as project-stack-structure
		 *  draws it. `at` and `of` are where the piece starts and how wide it is, as fractions of the lane. */
		sweep?: { colors: [string, string, string]; at: number; of: number };
	} = $props();

	/** Peak samples either side of a column that its body averages over (about 30 ms each way). */
	const REACH = 3;

	/** A browser draws nothing on a canvas much past 32,767 backing px; keep each one under this, lowering its pixel ratio. */
	const MAX_BACKING_PX = 16384;

	/* Callers build `sweep` as a new object on every render (Sound's lanes re-render with the playhead each frame); the
	   draw reads it through this key, which only changes when its values do, so a canvas redraws only for its own inputs. */
	const sweepKey = $derived(sweep ? `${sweep.colors.join('|')}|${sweep.at}|${sweep.of}` : '');

	let canvas = $state<HTMLCanvasElement>();
	let width = $state(0);
	let height = $state(0);

	$effect(() => {
		const c = canvas;
		if (!c || width < 2 || height < 2) return;
		void sweepKey;
		const sweepNow = untrack(() => sweep);
		const ratio = Math.min(window.devicePixelRatio || 1, MAX_BACKING_PX / width, MAX_BACKING_PX / height);
		c.width = Math.round(width * ratio);
		c.height = Math.round(height * ratio);
		const g = c.getContext('2d')!;
		g.scale(ratio, ratio);
		g.clearRect(0, 0, width, height);
		const span = Math.max(1e-6, to - from);
		const played = programElapsed(speed, span);
		if (solid) {
			// project-stack-structure's SolidWaveform, line for line: each column is the loudest peak in its slice, lifted by
			// a 0.72 power so the body reads full, drawn edge to edge with 4px headroom as one closed shape.
			const mid = height / 2;
			const reach = Math.max(1, mid - 4);
			g.strokeStyle = 'rgb(110 110 110 / 0.14)';
			g.lineWidth = 1;
			g.beginPath(); g.moveTo(0, mid); g.lineTo(width, mid); g.stroke();
			const amp: number[] = [];
			for (let x = 0; x < width; x++) {
				const t0 = from + fractionAtProgram(speed, span, (x / width) * played) * span;
				const t1 = from + fractionAtProgram(speed, span, ((x + 1) / width) * played) * span;
				const a = Math.floor(t0 * PEAKS_HZ), b = Math.max(a + 1, Math.ceil(t1 * PEAKS_HZ));
				let peak = 0;
				for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(peaks[i] ?? 0));
				amp.push(Math.pow(Math.min(1, peak), 0.72) * reach);
			}
			// Each piece (a clip, a loop of the bed) runs edge to edge without closing to the centre line at its ends, so
			// pieces side by side read as one wave with no black gap between them (#134, operator).
			const top = new Path2D(), bottom = new Path2D();
			amp.forEach((h, x) => { top[x ? 'lineTo' : 'moveTo'](x, mid - h); top.lineTo(x + 1, mid - h); });
			amp.forEach((h, x) => { bottom[x ? 'lineTo' : 'moveTo'](x, mid + h); bottom.lineTo(x + 1, mid + h); });
			const shape = new Path2D();
			amp.forEach((h, x) => { shape[x ? 'lineTo' : 'moveTo'](x, mid - h); shape.lineTo(x + 1, mid - h); });
			for (let x = amp.length - 1; x >= 0; x--) { shape.lineTo(x + 1, mid + amp[x]); shape.lineTo(x, mid + amp[x]); }
			shape.closePath();
			let shade: CanvasGradient;
			if (sweepNow) {
				const lane = width / Math.max(1e-6, sweepNow.of);
				const x0 = -sweepNow.at * lane;
				shade = g.createLinearGradient(x0, 0, x0 + lane, 0);
				sweepNow.colors.forEach((stop, i) => shade.addColorStop(i / 2, stop));
			} else {
				shade = g.createLinearGradient(0, 0, 0, height);
				shade.addColorStop(0, color);
				shade.addColorStop(0.5, body ?? color);
				shade.addColorStop(1, color);
			}
			g.fillStyle = shade;
			g.fill(shape);
			g.strokeStyle = 'rgb(255 255 255 / 0.08)';
			g.stroke(top);
			g.stroke(bottom);
			return;
		}
		const full = (mirror ? height : height - 1) * Math.min(1, Math.max(0.05, fill));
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
