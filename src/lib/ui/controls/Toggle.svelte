<script lang="ts">
	/**
	 * The app's on/off control: a small, quiet key that lights teal when on.
	 * Never a browser checkbox.
	 */
	let { checked = $bindable(false), label, on = 'on', off = 'off', onchange }: {
		checked?: boolean; label: string; on?: string; off?: string; onchange?: (checked: boolean) => void;
	} = $props();

	function flip() {
		checked = !checked;
		onchange?.(checked);
	}
</script>

<button type="button" role="switch" aria-checked={checked} aria-label={label} class={['key', checked && 'lit']} onclick={flip}>{checked ? on : off}</button>

<style>
	.key {
		flex: none;
		border: 0;
		border-radius: 3px;
		background: var(--color-panel);
		padding: 0 4px;
		line-height: 14px;
		color: oklch(.496 .004 70);
		font: 9px/14px var(--font-mono);
		letter-spacing: 0.12em;
		text-transform: uppercase;
		cursor: pointer;
		transition: background-color 140ms ease, color 140ms ease;
	}
	.key:hover { color: oklch(.666 .004 70); }
	.key.lit { background: var(--color-control); color: var(--color-ink); }
	.key:focus-visible { outline: 1px solid var(--color-teal); outline-offset: 1px; }
	@media (prefers-reduced-motion: reduce) { .key { transition: none; } }
</style>
