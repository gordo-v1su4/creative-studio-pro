<script lang="ts">
	import type { StoryCard, StoryCardWrite } from '$lib/domain/story-card';

	/**
	 * Live chat 4 (V1S-569, ADR 0014): one Notion write the Agent proposed. It shows where it lands, the title and
	 * the text; nothing is written until "Write to Notion". Once written it links the page; a failed write says
	 * why and can be tried again.
	 */
	let { card, written, error, writing, disabled, onWrite }: {
		card: StoryCard;
		written?: Extract<StoryCardWrite, { ok: true }>;
		error?: string;
		writing: boolean;
		disabled: boolean;
		/** A series card for a show already in Notion: 'use' links that series, 'new' makes a fresh one. */
		onWrite: (choice?: 'use' | 'new') => void;
	} = $props();
	let picked = $state<'use' | 'new' | null>(null);
	const choose = (choice: 'use' | 'new') => { picked = choice; onWrite(choice); };
	const verb = $derived(card.action === 'create' ? 'New' : 'Update');
</script>

<article class={['card', written && 'done', error && 'failed']}>
	<header>
		<span class="chrome">Notion · {card.existing ? "Series found" : `${verb} ${card.kind}`}</span>
		<span class="where">{card.where}</span>
	</header>
	<h4>{card.title}</h4>
	<dl>
		{#each card.fields as field (field.label)}
			<dt>{field.label}</dt>
			<dd>{field.text}</dd>
		{/each}
	</dl>
	{#if card.fixes?.length}
		<ul class="fixes" aria-label="Fixed to film">
			{#each card.fixes as fix (fix.what)}<li><span class="chrome">Fixed</span><span>{fix.what}: {fix.why}</span></li>{/each}
		</ul>
	{/if}
	<footer>
		{#if written}
			{#if written.warning}<p class="error" role="alert">{written.warning}</p>{/if}
			<span class="chrome">{card.kind === 'series' && written.action === 'updated' ? 'Linked' : written.action === 'created' ? 'Created' : 'Updated'}</span>
			<a href={written.url} target="_blank" rel="noreferrer">Open in Notion</a>
		{:else}
			{#if error}<p class="error" role="alert">{error}</p>{/if}
			{#if card.existing}
				<button type="button" class="key" disabled={disabled || writing} onclick={() => choose('new')} title="Make a fresh series from the template anyway">{writing && picked === 'new' ? 'Making…' : 'Make a new one'}</button>
				<button type="button" class="key go" disabled={disabled || writing} onclick={() => choose('use')} title="Make this project an episode of the series already in Notion">{writing && picked === 'use' ? 'Linking…' : 'Use it'}</button>
			{:else}
			<button type="button" class="key go" disabled={disabled || writing} onclick={() => onWrite()}>{writing ? (card.kind === 'series' ? 'Making…' : 'Writing…') : error ? 'Try again' : card.kind === 'series' ? 'Make the series' : 'Write to Notion'}</button>
			{/if}
		{/if}
	</footer>
</article>

<style>
	.card { display: grid; gap: 6px; min-width: 0; border-radius: 9px; background: linear-gradient(oklch(.215 .004 70), oklch(.19 .004 70)); box-shadow: inset 0 1px 0 #ffffff0d; padding: 8px 10px; }
	.card.done { background: oklch(.19 .004 70); }
	header { display: flex; align-items: center; gap: 8px; min-width: 0; }
	.chrome { flex: none; color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	.where { min-width: 0; overflow: hidden; color: var(--color-ink-2); font: 10.5px var(--font-mono); text-overflow: ellipsis; white-space: nowrap; }
	h4 { overflow-wrap: anywhere; color: var(--color-ink); font-size: 13px; font-weight: 400; }
	dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 10px; }
	dt { padding-top: 2px; color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	dd { max-height: 132px; overflow-y: auto; overflow-wrap: anywhere; color: oklch(.835 .004 70); font-size: 12px; line-height: 1.5; white-space: pre-wrap; scrollbar-color: oklch(.271 .004 70) transparent; }
	.fixes { display: grid; gap: 2px; list-style: none; }
	.fixes li { display: flex; align-items: baseline; gap: 8px; min-width: 0; border-radius: 5px; background: oklch(.27 .06 290 / .35); padding: 3px 7px; color: #d8cffc; font-size: 11.5px; line-height: 1.45; }
	.fixes li span:last-child { min-width: 0; overflow-wrap: anywhere; }
	.fixes .chrome { color: #b7a6f5; }
	footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; }
	footer a { color: var(--color-ink); font-size: 11.5px; text-decoration: underline; text-underline-offset: 2px; white-space: nowrap; }
	.error { min-width: 0; flex: 1; color: #ff7a6b; font-size: 11.5px; line-height: 1.4; overflow-wrap: anywhere; }
	@media (max-width: 480px) {
		dl { grid-template-columns: minmax(0, 1fr); gap: 2px; }
		dd { margin-bottom: 4px; }
	}
</style>
