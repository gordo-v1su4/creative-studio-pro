<script lang="ts">
	import type { LoglinesCard } from '$lib/domain/logline-card';

	/**
	 * Live chat 7 (#94 / V1S-572): loglines the Agent pitched in the chat, spoken or typed. It only shows them;
	 * nothing is saved or made.
	 */
	let { card }: { card: LoglinesCard } = $props();
</script>

<article class="card">
	<header><span class="chrome">Loglines · {card.pitches.length}</span></header>
	<ol>
		{#each card.pitches as pitch, i (i)}
			<li>
				<span class="n">{String(i + 1).padStart(2, '0')}</span>
				<div class="b">
					<h4>{pitch.logline}</h4>
					{#if pitch.description}<p>{pitch.description}</p>{/if}
				</div>
			</li>
		{/each}
	</ol>
</article>

<style>
	.card { display: grid; gap: 6px; min-width: 0; border-radius: 9px; background: linear-gradient(oklch(.215 .004 70), oklch(.19 .004 70)); box-shadow: inset 0 1px 0 #ffffff0d; padding: 8px 10px; }
	header { display: flex; align-items: center; min-width: 0; }
	.chrome { color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	ol { display: grid; gap: 2px; }
	li { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 10px; border-radius: 6px; padding: 5px 6px; margin: 0 -6px; }
	li:hover { background: #ffffff08; }
	.n { padding-top: 2px; color: var(--color-ink-3); font: 10px var(--font-mono); letter-spacing: 0.04em; }
	.b { display: grid; gap: 2px; min-width: 0; }
	h4 { overflow-wrap: anywhere; color: var(--color-ink); font-size: 13px; font-weight: 400; line-height: 1.4; }
	p { overflow-wrap: anywhere; color: oklch(.72 .004 70); font-size: 12px; line-height: 1.5; }
</style>
