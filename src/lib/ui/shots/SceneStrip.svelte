<script lang="ts">
	/**
	 * The right half of the bottom band (Shots look 8, GitHub #54): the open scene's shots in order, each as wide as
	 * it is long, always fitting the width. The selected shot is at full strength with a short mark under it; clicking
	 * a shot selects it; shift-click (or, on a touch screen, holding it) gathers it. Play scene is the one main button; with shots gathered by shift-click it plays those instead
	 * ("Play 2"), and Push to cut saves what Play would play as a new cut.
	 */
	import type { Project, StoryCard } from '$lib/domain/schemas';
	import { pickFor } from '$lib/domain/takes';
	import { shotCardFacts, shotCode } from '$lib/domain/shot-card';
	import { itemSeconds, type ReadLengths } from '$lib/domain/selection';
	import { playItemFor } from '$lib/domain/slate';
	import { posterUrl } from '$lib/media/gpu/clipBanks';
	import { referenceImageUrl } from '$lib/media/reference-images';

	let { project, code, title, cards, pushable = true, selectedId, gathered = [], read = {}, busy = false, note = '', onselect, onplay, onpush }: {
		project: Project;
		/** The scene's code (DRP) and title; '' when the shots are not in a scene. */
		code: string;
		title: string;
		cards: StoryCard[];
		/** Whether anything would be pushed: false when no shot here plays (still picks only), so Push to cut is off. */
		pushable?: boolean;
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
	// Gathering on a touch screen (no shift key): hold a shot for half a second. The click that follows is swallowed.
	let held: ReturnType<typeof setTimeout> | null = null;
	let gatheredByHold = false;
	function holdStart(event: PointerEvent, cardId: string) {
		if (event.pointerType !== 'touch') return;
		gatheredByHold = false;
		held = setTimeout(() => { held = null; gatheredByHold = true; onselect(`+${cardId}`); }, 450);
	}
	function holdEnd() { if (held) { clearTimeout(held); held = null; } }
	function tap(event: MouseEvent, cardId: string) {
		if (gatheredByHold) { gatheredByHold = false; return; }
		onselect(event.shiftKey ? `+${cardId}` : cardId);
	}
	const playLabel = $derived(gathered.length ? `Play ${gathered.length}` : 'Play scene');
</script>

<section class="half" aria-label="The open scene">
	<header class="head">
		<span class="cp">Scene</span>
		{#if code}<span class="code">{code}</span>{/if}
		<!-- A push note takes the title's place for a moment: one line in the room left, its whole text on hover. -->
		<span class={['ttl', note && 'note']} aria-live="polite" title={note || title}>{note || title}</span>
		<button type="button" class="tg" disabled={!pushable || busy} onclick={onpush} title={gathered.length ? 'Save the gathered shots, in order, as a new cut' : 'Save this scene, in order, as a new cut'}>Push to cut</button>
		<button type="button" class="key go" disabled={!pushable} onclick={onplay} title={gathered.length ? 'Play the shots gathered with shift-click' : 'Play the scene straight through'}>{playLabel}</button>
	</header>
	<div class="row">
		{#each shots as shot (shot.card.card_id)}
			<button type="button" class="shot" class:on={shot.card.card_id === selectedId} class:gathered={shot.gathered} style:flex-grow={shot.seconds}
				title={`${shot.short} · ${shot.card.title} · ${Math.round(shot.seconds * 10) / 10}s${shot.gathered ? ' · gathered' : ''}`}
				aria-pressed={shot.card.card_id === selectedId}
				onclick={(event) => tap(event, shot.card.card_id)}
				onpointerdown={(event) => holdStart(event, shot.card.card_id)} onpointerup={holdEnd} onpointerleave={holdEnd} onpointercancel={holdEnd}
				oncontextmenu={(event) => { if (held || gatheredByHold) event.preventDefault(); }}>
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
	.ttl { min-width: 0; flex: 1 1 0; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink-2); font-size: 12px; }
	/* The note keeps to the title's room and never more, so the buttons never move. */
	.note { color: var(--color-ink-3); }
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
	.shot { container-type: inline-size; -webkit-touch-callout: none; user-select: none; }
	@container (max-width: 32px) { .n { visibility: hidden; } }
	.shot.on .n { visibility: visible; overflow: visible; }
	.shot:focus-visible { outline: 2px solid var(--color-teal); outline-offset: 2px; }
</style>
