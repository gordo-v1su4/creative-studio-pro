<script lang="ts">
	import { CUT_CALL_LABEL, type CutCard } from '$lib/domain/live-look';
	import { SIZE_WORDS } from '$lib/domain/shot-spec';

	/**
	 * Live chat 13 (#101 / V1S-578): the Agent's call on one cut point ("find a better place to cut"), shown under its
	 * words in the chat: the two shots, the call, and what moved (a trim already applied on the takes, undone by "undo
	 * that"), or the shot spec for a missing shot. It only shows it: a shot spec here never renders on its own.
	 */
	let { card }: { card: CutCard } = $props();
	const sec = (value: number) => `${value.toFixed(2)}s`;
</script>

<article class="card">
	<header>
		<span class="chrome">Cut · {card.outgoing.code} → {card.incoming.code}</span>
		<span class={['call', card.call]}>{CUT_CALL_LABEL[card.call]}</span>
	</header>
	{#if card.trims.length}
		<ol>
			{#each card.trims as trim (trim.take_id)}
				<li>
					<span class="codes">{trim.code} · {trim.side === 'outgoing' ? 'out' : 'in'}</span>
					<p>{sec(trim.was)} → {sec(trim.now)}</p>
				</li>
			{/each}
		</ol>
		<p class="foot">On the takes' own trims · "undo that" puts it back · a saved cut is unchanged</p>
	{:else if card.shot}
		<div class="spec">
			<span class="codes">New shot · {SIZE_WORDS[card.shot.size]} · {card.shot.duration_s}s</span>
			<p class="title">{card.shot.title}</p>
			<p>{card.shot.action}</p>
			<p class="why">{card.shot.why}</p>
		</div>
		<p class="foot">A shot spec only · nothing renders without the price card and a click</p>
	{/if}
</article>

<style>
	.card { display: grid; gap: 6px; min-width: 0; border-radius: 9px; background: linear-gradient(oklch(.215 .004 70), oklch(.19 .004 70)); box-shadow: inset 0 1px 0 #ffffff0d; padding: 8px 10px; }
	header { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
	.chrome { overflow: hidden; text-overflow: ellipsis; color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	.call { flex: none; border-radius: 5px; padding: 2px 6px; font: 9.5px var(--font-mono); letter-spacing: 0.08em; text-transform: uppercase; white-space: nowrap; }
	.call.keep { background: oklch(.32 .06 150 / .55); color: oklch(.86 .08 150); }
	.call.trim { background: oklch(.34 .06 80 / .5); color: oklch(.88 .08 80); }
	.call.new_shot { background: oklch(.32 .07 40 / .5); color: oklch(.86 .09 40); }
	ol { display: grid; gap: 2px; }
	li { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; min-width: 0; border-radius: 6px; padding: 4px 6px; margin: 0 -6px; }
	li:hover { background: #ffffff08; }
	.codes { overflow-x: auto; color: var(--color-ink-3); font: 10px var(--font-mono); letter-spacing: 0.04em; white-space: nowrap; scrollbar-width: none; }
	li p { color: oklch(.72 .004 70); font: 11px var(--font-mono); white-space: nowrap; }
	.spec { display: grid; gap: 2px; min-width: 0; border-radius: 6px; background: #ffffff06; padding: 6px; }
	.spec p { overflow-wrap: anywhere; color: oklch(.72 .004 70); font-size: 12px; line-height: 1.5; }
	.spec .title { color: var(--color-ink); }
	.spec .why { color: var(--color-ink-3); }
	.foot { color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.04em; }
</style>
