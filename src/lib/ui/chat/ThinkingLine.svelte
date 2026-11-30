<script lang="ts">
	/**
	 * Live chat 5 (V1S-570): the Agent is working. One quiet line: the Agent's purple mark, on while it works and
	 * dim once it's done (no pulse); the words shimmer slowly while it works, then sit
	 * still in muted ink. No frame, under 28px.
	 * `still`: the work is done; the line stays with what came of it. `bad`: it failed.
	 */
	let { label, still = false, bad = false }: { label: string; still?: boolean; bad?: boolean } = $props();
</script>

<p class={['thinking', still && 'still', bad && 'bad']} role="status" aria-live="polite">
	<span class="mark" aria-hidden="true"></span>
	<span class="label">{label}</span>
</p>

<style>
	.thinking { display: flex; min-height: 20px; align-items: center; gap: 8px; margin: 0; color: var(--color-ink-3); font: 11.5px/1.35 var(--font-sans); }
	.mark { width: 7px; height: 7px; flex: none; border-radius: 2px; background: var(--color-agent-purple); opacity: 1; }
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
