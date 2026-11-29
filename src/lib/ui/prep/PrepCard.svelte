<script lang="ts">
	/**
	 * A reference at rest (Prep look 2, GitHub #57 / V1S-535; the Shots card's shape): its sheet as a 16:9 frame it
	 * fills edge to edge, then its code in Geist Mono, its name, then the version in use in small capitals, or
	 * "Needs a sheet" in amber over an empty frame that says so. Selecting it changes its fill and nothing else.
	 */
	import type { CardFacts } from '$lib/domain/prep-cards';
	import { referenceImageUrl } from '$lib/media/reference-images';

	let { facts, selected = false, dropTarget = false, drag = null, onselect, onopen }: {
		facts: CardFacts;
		/** Set for an image waiting in intake: it can be picked up and dropped on a reference to place it there. */
		drag?: { type: string; id: string } | null;
		selected?: boolean;
		/** Files are held over this card: letting go proposes them for this reference. */
		dropTarget?: boolean;
		onselect: () => void;
		/** Asked to open (double-click, Enter or Space). */
		onopen: () => void;
	} = $props();
</script>

<div
	class={['ref', selected && 'selected', dropTarget && 'over']}
	data-ref={facts.key}
	data-status={facts.status}
	role="button"
	tabindex="0"
	aria-pressed={selected}
	aria-label={`${facts.code}, ${facts.name}, ${facts.line}`}
	draggable={drag ? 'true' : 'false'}
	ondragstart={(event) => { if (!drag || !event.dataTransfer) return; event.dataTransfer.setData(drag.type, drag.id); event.dataTransfer.effectAllowed = 'move'; }}
	onclick={onselect}
	ondblclick={onopen}
	onkeydown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onselect(); onopen(); } }}
>
	<div class="frame">
		{#if facts.url}
			<img src={referenceImageUrl(facts.url, 'small')} alt="" draggable="false" loading="lazy" decoding="async" />
		{:else}
			<span class="none cp">Needs a sheet</span>
		{/if}
	</div>
	<div class="meta">
		<p class="l1" title={facts.code}>{facts.code}</p>
		<p class="l2" title={facts.name}>{facts.name}</p>
		<p class="l3 cp">{facts.line}</p>
	</div>
</div>

<style>
	.ref { display: flex; min-width: 0; flex-direction: column; gap: 6px; border-radius: 8px; padding: 6px; cursor: default; user-select: none; transition: background-color 140ms ease-out; }
	.ref:hover { background: oklch(.2 .0036 70 / .7); }
	/* Approval fix 2 (GitHub #85 / V1S-563, operator: "that's really harsh… I really do want that gradient"): a selected
	   sheet card is lit at its top left and darkens towards its bottom-right corner, not one flat block. */
	.ref.selected { background: linear-gradient(135deg, oklch(.265 .0044 70), oklch(.235 .004 70) 45%, oklch(.165 .0034 70)); }
	.ref.over { background: var(--color-control); }
	.ref:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; }
	/* Every frame keeps its 16:9 shape at any width and its picture fills it: a sheet a few pixels off 16:9 loses them. */
	.frame { position: relative; display: flex; width: 100%; aspect-ratio: 16 / 9; align-items: center; justify-content: center; overflow: hidden; border-radius: 5px; background: var(--color-raised); }
	.frame img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
	.none { color: var(--color-ink-3); white-space: nowrap; }
	.meta { display: flex; min-width: 0; flex-direction: column; padding: 0 1px; }
	.meta p { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.l1 { color: var(--color-ink); font: 12px var(--font-mono); letter-spacing: 0.01em; }
	.ref.selected .l1 { color: var(--color-teal); }
	.l2 { margin-top: 1px !important; color: var(--color-ink-2); font-size: 12.5px; }
	.l3 { margin-top: 3px !important; color: var(--color-ink-3); }
	.ref[data-status='needs'] .l3, .ref[data-status='proposed'] .l3 { color: var(--color-amber); }
	.ref[data-status='making'] .l3 { color: var(--color-amber); }
</style>
