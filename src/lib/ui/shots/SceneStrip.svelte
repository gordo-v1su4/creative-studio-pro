<script lang="ts">
	/**
	 * The right half of the bottom band (Shots look 8, GitHub #54): the open scene's shots in order, each as wide as
	 * it is long, always fitting the width. The selected shot is at full strength with a short mark under it; clicking
	 * a shot selects it. Play scene is the one main button; with shots gathered by shift-click it plays those instead
	 * ("Play 2"), and Push to cut saves what Play would play as a new cut.
	 */
	import type { Project, StoryCard } from '$lib/domain/schemas';
	import { pickFor } from '$lib/domain/takes';
	import { shotCardFacts, shotCode } from '$lib/domain/shot-card';
	import { itemSeconds, type ReadLengths } from '$lib/domain/selection';
	import { playItemFor } from '$lib/domain/slate';
	import { posterUrl } from '$lib/media/gpu/clipBanks';
	import { referenceImageUrl } from '$lib/media/reference-images';

	let { project, code, title, cards, selectedId, gathered = [], read = {}, busy = false, note = '', onselect, onplay, onpush }: {
		project: Project;
		/** The scene's code (DRP) and title; '' when the shots are not in a scene. */
		code: string;
		title: string;
		cards: StoryCard[];
		selectedId: string;
		/** Shots gathered by shift-click, in order; Play and Push use them when there are any. */
		gathered?: string[];
		read?: ReadLengths;
		busy?: boolean;
		/** What a push did, or why it could not, said in place of the scene's length. */
		note?: string;
		onselect: (cardId: string) => void;
		onplay: () => void;
		onpush: () => void;
	} = $props();

	const shots = $derived(cards.map((card) => {
		const pick = pickFor(project.production, card);
		const item = playItemFor(project, card);
		const seconds = (item ? itemSeconds(project, item, read) : null) ?? Math.max(1, card.duration_ms / 1000);
		const facts = shotCardFacts(card, project.production.assets, pick?.asset_id ?? null, shotCode(project, card));
		const still = pick ? (pick.kind === 'video' ? posterUrl(pick.url, pick.in_s ?? 0) : referenceImageUrl(pick.url, 'small')) : null;
		return { card, seconds, number: facts.short.replace(/^[A-Z]+_/, ''), short: facts.short, still, gathered: gathered.includes(card.card_id) };
	}));
	const playLabel = $derived(gathered.length ? `Play ${gathered.length}` : 'Play scene');
</script>

<section class="half" aria-label="The open scene">
	<header class="head">
		<span class="cp">Scene</span>
		{#if code}<span class="code">{code}</span>{/if}
		<span class="ttl">{title}</span>
		<span class="cp len" aria-live="polite">{note}</span>
		<span class="spacer"></span>
		<button type="button" class="tg" disabled={!shots.length && !gathered.length || busy} onclick={onpush} title={gathered.length ? 'Save the gathered shots, in order, as a new cut' : 'Save this scene, in order, as a new cut'}>Push to cut</button>
		<button type="button" class="key go" disabled={!shots.length && !gathered.length} onclick={onplay} title={gathered.length ? 'Play the shots gathered with shift-click' : 'Play the scene straight through'}>{playLabel}</button>
	</header>
	<div class="row">
		{#each shots as shot (shot.card.card_id)}
			<button type="button" class="shot" class:on={shot.card.card_id === selectedId} class:gathered={shot.gathered} style:flex-grow={shot.seconds}
				title={`${shot.short} · ${shot.card.title} · ${Math.round(shot.seconds * 10) / 10}s${shot.gathered ? ' · gathered' : ''}`}
				aria-pressed={shot.card.card_id === selectedId}
				onclick={(event) => onselect(event.shiftKey ? `+${shot.card.card_id}` : shot.card.card_id)}>
				<span class="frame">{#if shot.still}<img src={shot.still} alt="" loading="lazy" decoding="async" draggable="false" />{/if}</span>
				<span class="n">{shot.number}</span>
			</button>
		{:else}
			<span class="cp hint">No shots in this scene yet</span>
		{/each}
	</div>
</section>

<style>
	.half { display: flex; min-width: 0; flex-direction: column; gap: var(--band-gap, 6px); }
	.head { display: flex; height: 20px; min-width: 0; align-items: center; gap: 8px; white-space: nowrap; }
	.head > .cp:first-child { color: var(--color-ink-2); }
	.code { flex: none; color: var(--color-ink-3); font: 10.5px var(--font-mono); letter-spacing: 0.01em; }
	.ttl { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink-2); font-size: 12px; }
	.len { flex: none; color: var(--color-ink-3); }
	.spacer { flex: 1; }
	.row { display: flex; min-width: 0; height: var(--scene-h, 92px); align-items: stretch; gap: 2px; }
	.hint { align-self: center; color: var(--color-ink-3); }
	.shot { display: flex; min-width: 0; flex: 1 1 0; flex-direction: column; gap: 4px; border: 0; background: none; padding: 0; cursor: pointer; opacity: 0.55; transition: opacity 140ms ease-out; }
	.shot:hover { opacity: 0.85; }
	.shot.on { opacity: 1; }
	.frame { position: relative; min-height: 0; flex: 1; overflow: hidden; border-radius: 3px; background: var(--color-control); }
	.shot.gathered .frame { box-shadow: inset 0 -3px 0 var(--color-graphite-400); }
	.frame img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
	.n { height: 14px; flex: none; overflow: hidden; color: var(--color-ink-3); font: 10px/14px var(--font-mono); text-align: left; text-overflow: clip; white-space: nowrap; padding-left: 1px; }
	.shot.on .n { color: var(--color-teal-ink); }
	/* A slot too narrow for its number drops it, so numbers never run together; the selected one keeps its own. */
	.shot { container-type: inline-size; }
	@container (max-width: 32px) { .n { visibility: hidden; } }
	.shot.on .n { visibility: visible; overflow: visible; }
	.shot:focus-visible { outline: 2px solid var(--color-teal); outline-offset: 2px; }
</style>
