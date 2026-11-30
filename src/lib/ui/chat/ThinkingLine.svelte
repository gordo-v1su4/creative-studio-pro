<script lang="ts">
	/**
	 * Live chat 5 (V1S-570): the Agent is working. One quiet line: the Agent's purple mark breathing, and the
	 * label in muted ink with a slow shimmer. No frame, under 28px; it takes no space once the work is done.
	 */
	let { label }: { label: string } = $props();
</script>

<p class="thinking" role="status" aria-live="polite">
	<span class="mark" aria-hidden="true"></span>
	<span class="label">{label}</span>
</p>

<style>
	.thinking { display: flex; height: 20px; align-items: center; gap: 8px; margin: 0; color: var(--color-ink-3); font: 11.5px/1 var(--font-sans); white-space: nowrap; }
	.mark { width: 7px; height: 7px; flex: none; border-radius: 2px; background: var(--color-agent-purple); animation: breathe 1.4s ease-in-out infinite; }
	.label {
		overflow: hidden; text-overflow: ellipsis;
		background: linear-gradient(90deg, var(--color-ink-3) 0%, var(--color-ink-3) 40%, var(--color-ink-2) 50%, var(--color-ink-3) 60%, var(--color-ink-3) 100%);
		background-size: 250% 100%; -webkit-background-clip: text; background-clip: text; color: transparent;
		animation: shimmer 2.2s linear infinite;
	}
	@keyframes breathe { 0%, 100% { opacity: 0.35; transform: scale(0.85); } 50% { opacity: 1; transform: scale(1); } }
	@keyframes shimmer { from { background-position: 100% 0; } to { background-position: -150% 0; } }
	@media (prefers-reduced-motion: reduce) { .mark, .label { animation: none; } .label { color: var(--color-ink-3); background: none; } }
</style>
