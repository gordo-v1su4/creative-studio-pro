<script lang="ts">
	import { headsUps } from './heads-up.svelte';
	import HeadsUpChoices from './HeadsUpChoices.svelte';

	/**
	 * Heads-ups in the chat (#145): each an Agent message with the same three choices as the bar line. They stay until
	 * answered or their reason is gone; Only when I ask shows none.
	 */
</script>

{#if headsUps.items.length}
	<section class="heads-ups" aria-label="Heads-ups">
		{#each headsUps.items as item (item.id)}
			<div class="msg">
				<span class="cp who">Agent</span>
				<p>{item.line}</p>
				<HeadsUpChoices {item} />
			</div>
		{/each}
	</section>
{/if}

<style>
	.heads-ups { display: flex; flex: none; flex-direction: column; gap: 8px; max-height: 32vh; overflow-y: auto; padding: 8px 10px 2px; color: oklch(.835 .004 70); font: 12.5px/1.5 var(--font-sans); scrollbar-color: oklch(.271 .004 70) transparent; }
	.msg { display: flex; flex-direction: column; align-items: flex-start; }
	.who { display: block; margin-bottom: 2px; color: #8f86b8; }
	p { margin: 0; }
	.msg :global(.choices) { margin-left: -6px; }
</style>
