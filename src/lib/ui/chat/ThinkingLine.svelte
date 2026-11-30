<script lang="ts">
	/**
	 * Live chat 5 (V1S-570): the Agent is working. One quiet line: the Agent's purple mark, on while it works and
	 * dim once it's done (no pulse); the words shimmer slowly while it works, then sit
	 * still in muted ink; a change of words rolls up into place. No frame, under 28px.
	 * `still`: the work is done; the line stays with what came of it. `bad`: it failed.
	 */
	import { fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';

	let { label, still = false, bad = false }: { label: string; still?: boolean; bad?: boolean } = $props();
	// Reduced motion: the words swap in place.
	const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
</script>

<p class={['thinking', still && 'still', bad && 'bad']} role="status" aria-live="polite">
	<span class="mark" aria-hidden="true"></span>
	<!-- When the words change (working → done, the next step), the old line rolls up and out and the new one rolls in. -->
	<span class="roll">
		{#key label}<span class="label" in:fly={{ y: 10, duration: calm ? 0 : 260, easing: cubicOut }} out:fly={{ y: -10, duration: calm ? 0 : 200, easing: cubicOut }}>{label}</span>{/key}
	</span>
</p>

<style>
	.thinking { display: flex; min-height: 20px; align-items: center; gap: 8px; margin: 0; color: var(--color-ink-3); font: 11.5px/1.35 var(--font-sans); }
	.mark { width: 7px; height: 7px; flex: none; border-radius: 2px; background: var(--color-agent-purple); opacity: 1; }
	.roll { display: grid; min-width: 0; overflow: hidden; }
	.roll > .label { grid-area: 1 / 1; }
	.label {
		min-width: 0; overflow-wrap: anywhere;
		background: linear-gradient(90deg, var(--color-ink-3) 0%, var(--color-ink-3) 40%, var(--color-ink-2) 50%, var(--color-ink-3) 60%, var(--color-ink-3) 100%);
		background-size: 250% 100%; -webkit-background-clip: text; background-clip: text; color: transparent;
		animation: shimmer 2.2s linear infinite;
	}
	.still .mark { opacity: 0.4; }
	.still .label { animation: none; background: none; color: var(--color-ink-2); }
	.bad .label { background: none; color: #ff7a6b; }
	@keyframes shimmer { from { background-position: 100% 0; } to { background-position: -150% 0; } }
	@media (prefers-reduced-motion: reduce) { .label { animation: none; } .label { background: none; color: var(--color-ink-3); } }
</style>
