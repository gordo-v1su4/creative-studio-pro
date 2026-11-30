<script lang="ts">
	import { VERDICT_LABEL, type VerdictCard } from '$lib/domain/live-watch';

	/**
	 * Live chat 9 (#96 / V1S-574): the Agent's verdict on a stretch of the cut it watched ("let me watch it"): the
	 * call, the shots by code, and a note per change. It only shows it; nothing is changed.
	 */
	let { card }: { card: VerdictCard } = $props();
	const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
</script>

<article class="card">
	<header>
		<span class="chrome">Watched · {clock(card.from_s)}–{clock(card.to_s)}</span>
		<span class={['call', card.verdict]}>{VERDICT_LABEL[card.verdict]}</span>
	</header>
	<p class="shots" title={`${card.cut}: ${card.frames} stills`}>{card.shots.join(' · ')}</p>
	<p class="summary">{card.summary}</p>
	{#if card.notes.length}
		<ol>
			{#each card.notes as note, i (i)}
				<li>
					<span class="codes">{note.codes.length ? note.codes.join(', ') : 'All'}</span>
					<p>{note.note}</p>
				</li>
			{/each}
		</ol>
	{/if}
</article>

<style>
	.card { display: grid; gap: 6px; min-width: 0; border-radius: 9px; background: linear-gradient(oklch(.215 .004 70), oklch(.19 .004 70)); box-shadow: inset 0 1px 0 #ffffff0d; padding: 8px 10px; }
	header { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
	.chrome { overflow: hidden; text-overflow: ellipsis; color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	.call { flex: none; border-radius: 5px; padding: 2px 6px; font: 9.5px var(--font-mono); letter-spacing: 0.08em; text-transform: uppercase; white-space: nowrap; }
	.call.works { background: oklch(.32 .06 150 / .55); color: oklch(.86 .08 150); }
	.call.mostly { background: oklch(.34 .06 80 / .5); color: oklch(.88 .08 80); }
	.call.not_yet { background: oklch(.32 .07 40 / .5); color: oklch(.86 .09 40); }
	.shots { overflow-x: auto; color: var(--color-ink-2); font: 10.5px var(--font-mono); letter-spacing: 0.03em; white-space: nowrap; scrollbar-width: none; }
	.summary { overflow-wrap: anywhere; color: var(--color-ink); font-size: 13px; line-height: 1.45; }
	ol { display: grid; gap: 2px; }
	li { display: grid; gap: 1px; min-width: 0; border-radius: 6px; padding: 5px 6px; margin: 0 -6px; }
	li:hover { background: #ffffff08; }
	.codes { overflow-x: auto; color: var(--color-ink-3); font: 10px var(--font-mono); letter-spacing: 0.04em; white-space: nowrap; scrollbar-width: none; }
	li p { overflow-wrap: anywhere; color: oklch(.72 .004 70); font-size: 12px; line-height: 1.5; }
</style>
