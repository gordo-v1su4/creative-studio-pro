<script lang="ts">
	/**
	 * The listening meter (operator, 2026-12-02): while Live chat has the microphone, a few bars move with the level of
	 * what it hears, so it is plain the Agent is listening. Still bars mean it hears nothing (check the microphone).
	 * Reads the stream with an AnalyserNode; nothing is recorded or sent from here.
	 */
	let { stream, bars = 5 }: { stream: MediaStream | null; bars?: number } = $props();
	let levels = $state<number[]>([]);

	$effect(() => {
		const source = stream;
		levels = Array(bars).fill(0);
		if (!source || typeof AudioContext === 'undefined') return;
		const context = new AudioContext();
		const analyser = context.createAnalyser();
		analyser.fftSize = 256;
		analyser.smoothingTimeConstant = 0.6;
		context.createMediaStreamSource(source).connect(analyser);
		const data = new Uint8Array(analyser.frequencyBinCount);
		let raf = 0;
		const draw = () => {
			analyser.getByteFrequencyData(data);
			// Voice sits in the low bins: split the first third into `bars` bands.
			const span = Math.max(1, Math.floor(data.length / 3 / bars));
			levels = Array.from({ length: bars }, (_, i) => {
				let sum = 0;
				for (let j = i * span; j < (i + 1) * span; j++) sum += data[j];
				return Math.min(1, sum / span / 160);
			});
			raf = requestAnimationFrame(draw);
		};
		draw();
		return () => { cancelAnimationFrame(raf); void context.close(); };
	});
</script>

<span class="meter" role="img" aria-label="Listening">
	{#each levels as level, i (i)}<i style:transform={`scaleY(${0.18 + level * 0.82})`}></i>{/each}
</span>

<style>
	.meter { display: inline-flex; flex: none; align-items: center; gap: 2px; height: 14px; }
	i { display: block; width: 3px; height: 100%; border-radius: 2px; background: var(--color-agent-purple); transform-origin: center; transition: transform 60ms linear; }
	@media (prefers-reduced-motion: reduce) { i { transition: none; } }
</style>
