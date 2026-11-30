<script lang="ts">
	import type { Snippet } from 'svelte';
	import { NOTE_KIND_LABEL, type ReviewNote, type StoryReview } from '$lib/domain/story-review';

	/**
	 * Live chat 12 (V1S-577): the Agent's review of the whole story. Each note names the people and the story beat
	 * or scene; Take opens its Write to Notion card (or asks the Agent to draft one), Skip sets it aside. Neither
	 * writes anything: only the card's own click does.
	 */
	let { review, disabled, onAnswer, card }: {
		review: StoryReview;
		disabled: boolean;
		onAnswer: (note: ReviewNote, answer: 'taken' | 'skipped') => void;
		/** The taken note's Write to Notion card, drawn by the chat (it owns the writes). */
		card: Snippet<[ReviewNote]>;
	} = $props();
	const open = $derived(review.notes.filter((note) => !note.answer).length);
</script>

<section class="review" aria-label="Story notes">
	<header>
		<span class="chrome">Story notes</span>
		<span class="count">{open ? `${open} to look at` : 'All answered'}</span>
	</header>
	{#each review.notes as note (note.id)}
		<article class={['note', note.answer]}>
			<div class="head">
				<span class="chrome">{NOTE_KIND_LABEL[note.kind]}</span>
				<span class="where">{note.where}</span>
			</div>
			<h4>{note.title}</h4>
			<p class="text">{note.note}</p>
			{#if note.people.length}<p class="people">{note.people.join(', ')}</p>{/if}
			{#if note.answer === 'taken' && note.card}
				{@render card(note)}
			{:else if note.answer}
				<p class="chrome answered">{note.answer === 'taken' ? 'Taken: drafting it' : 'Skipped'}</p>
			{:else}
				<footer>
					<button type="button" class="key" {disabled} onclick={() => onAnswer(note, 'skipped')}>Skip</button>
					<button type="button" class="key go" {disabled} onclick={() => onAnswer(note, 'taken')} title={note.card ? 'Show its Write to Notion card' : 'Ask the Agent to draft it as a card'}>Take it</button>
				</footer>
			{/if}
		</article>
	{/each}
</section>

<style>
	.review { display: grid; gap: 6px; min-width: 0; }
	header, .head { display: flex; align-items: center; gap: 8px; min-width: 0; }
	header { justify-content: space-between; }
	.chrome { flex: none; color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	.count { color: var(--color-ink-3); font: 10.5px var(--font-mono); white-space: nowrap; }
	.note { display: grid; gap: 4px; min-width: 0; border-radius: 9px; background: linear-gradient(oklch(.215 .004 70), oklch(.19 .004 70)); box-shadow: inset 0 1px 0 #ffffff0d; padding: 8px 10px; }
	.note.skipped { background: oklch(.17 .004 70); box-shadow: none; }
	.note.skipped h4, .note.skipped .text { color: var(--color-ink-3); }
	.note .head .chrome { color: #b7a6f5; }
	.where { min-width: 0; overflow: hidden; color: var(--color-ink-2); font: 10.5px var(--font-mono); text-overflow: ellipsis; white-space: nowrap; }
	h4 { overflow-wrap: anywhere; color: var(--color-ink); font-size: 13px; font-weight: 400; }
	.text { overflow-wrap: anywhere; color: oklch(.835 .004 70); font-size: 12px; line-height: 1.5; }
	.people { color: var(--color-ink-3); font-size: 11.5px; }
	.answered { padding-top: 2px; }
	footer { display: flex; justify-content: flex-end; gap: 6px; padding-top: 2px; }
</style>
