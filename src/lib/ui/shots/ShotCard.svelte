<script lang="ts">
	/**
	 * A shot at rest (DESIGN.md: Shot card; Shots look 6, GitHub #52 / V1S-531, option A): its pick as a 16:9 frame
	 * that it fills edge to edge, one upright mark per take bottom left and the length bottom right; under it the code
	 * with the pick's version beside it, the shot line, then status · takes. Hovering plays the pick, muted.
	 * Selecting it changes its fill (graphite) and nothing else. Double-click or Enter grows it in place (Shots look 7,
	 * GitHub #53 / V1S-532): it spans the columns and rows the grid gives it and plays its pick full-frame.
	 */
	import type { StoryCard } from '$lib/domain/schemas';
	import type { Take } from '$lib/domain/takes';
	import type { ShotCardFacts } from '$lib/domain/shot-card';
	import { referenceImageUrl } from '$lib/media/reference-images';
	import { posterUrl, proxyUrl } from '$lib/media/gpu/clipBanks';
	import { SHOT_DRAG } from '$lib/ui/shots/SelectionStrip.svelte';
	import ShotPlayer from '$lib/ui/shots/ShotPlayer.svelte';

	let { card, facts, pick, newTake = [], selected = false, dropTarget = false, position = 0, draggable = true, tag = null, takes = [], pickBusy = false, grown = false, span = null, playerWidth = 0, playing: grownPlaying = $bindable(true), muted = $bindable(false), onpick, onselect, onopen, ongrow }: {
		card: StoryCard;
		facts: ShotCardFacts;
		pick: Take | null;
		/** Editor 9: why the pick needs a new take (its technical or continuity markers), e.g. "Hand morphs at frame 140". */
		newTake?: string[];
		selected?: boolean;
		/** Files are held over this card: letting go adds them as takes of this shot. */
		dropTarget?: boolean;
		/** Its place in the selection (1 = first), or 0 when it is not in it. */
		position?: number;
		/** Whether the card can be picked up and dropped (off on the canvas, where the canvas moves cards itself). */
		draggable?: boolean;
		/** The shot's takes, for choosing between them on the card (hover a take to see it, click to make it the pick). */
		takes?: Take[];
		/** A pick is being saved, or the workspace has unsaved edits: takes can be looked at but not chosen. */
		pickBusy?: boolean;
		/** Make this take the pick. Without it the card only shows its takes as marks. */
		onpick?: (takeId: string) => void;
		/** One short note over the frame, e.g. a draft's time left or "Under 2K". */
		tag?: { text: string; tone?: 'warn' | 'bad'; title?: string } | null;
		/** Clicked; `gather` is true for a shift-click, which also adds it to the selection or takes it out. */
		onselect: (gather: boolean) => void;
		/** Asked to play the shot in the viewer (Space). */
		onopen: () => void;
		/** Grown in place: the take plays full-frame in the card, which spans `span` of the grid. */
		grown?: boolean;
		span?: { columns: number; rows: number } | null;
		/** The grown picture's width in px, so the grown card fits on screen. */
		playerWidth?: number;
		playing?: boolean;
		muted?: boolean;
		/** Asked to grow or shrink in place (double-click or Enter). Without it, double-click opens the viewer. */
		ongrow?: () => void;
	} = $props();

	// Hover plays the pick's kept span, muted and looping, over its still; leaving shows the still again.
	const poster = $derived(pick?.kind === 'video' ? posterUrl(pick.url, pick.in_s ?? 0) : null);
	let video = $state<HTMLVideoElement>();
	/** The clip is loaded only once the card is near the screen, so the first hover does not wait for the request. */
	let near = $state(false);
	let playing = $state(false);
	let hovered = false;
	const spanIn = $derived(Math.max(0, pick?.in_s ?? 0));

	function play() {
		hovered = true;
		if (!video || pick?.kind !== 'video') return;
		if (video.currentTime < spanIn || (pick.out_s !== undefined && video.currentTime >= pick.out_s)) video.currentTime = spanIn;
		void video.play().then(() => { if (hovered) playing = true; else video?.pause(); }).catch(() => null);
	}
	function stop() {
		hovered = false;
		playing = false;
		video?.pause();
	}
	/** Loops the kept span: past its out point it starts again from its in point. */
	function looped() {
		if (!video || !pick) return;
		if (pick.out_s !== undefined && video.currentTime >= pick.out_s) video.currentTime = spanIn;
	}

	// Choosing between takes on the card: its marks open into one labelled chip per take while the card is hovered
	// or selected. Hovering a chip shows that take in the frame; clicking it makes it the pick. Nothing changes size.
	/** The take being looked at through its chip, or null. */
	let looking = $state<string | null>(null);
	const lookingAt = $derived(looking ? (takes.find((take) => take.asset_id === looking) ?? null) : null);
	const stillOf = (take: Take) => (take.kind === 'video' ? (posterUrl(take.url, take.in_s ?? 0) ?? '') : referenceImageUrl(take.url, 'small'));
	const chipLabel = (label: string) => label.replace(/^Take /, 'T');

	/** Marks the card as near the screen once it comes within 200px of it, so its clip can start loading. */
	function onScreen(node: HTMLElement) {
		if (typeof IntersectionObserver === 'undefined') { near = true; return; }
		const watch = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) { near = true; watch.disconnect(); } }, { rootMargin: '200px' });
		watch.observe(node);
		return { destroy: () => watch.disconnect() };
	}
</script>

<div
	class={['shot', selected && 'selected', dropTarget && 'over', card.benched && 'benched', grown && 'grown']}
	data-shot={card.card_id}
	style:grid-column={span ? `span ${span.columns}` : undefined}
	style:grid-row={span && span.rows > 1 ? `span ${span.rows}` : undefined}
	data-status={facts.status}
	role="button"
	aria-label={`Shot ${facts.code}, ${card.title}, ${newTake.length ? `needs a new take: ${newTake.join('; ')}` : facts.statusLabel}`}
	aria-pressed={selected}
	tabindex="0"
	draggable={draggable && !grown ? 'true' : 'false'}
	ondragstart={(event) => { if (!draggable) return; event.dataTransfer?.setData(SHOT_DRAG, card.card_id); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copyMove'; stop(); }}
	onclick={(event) => onselect(event.shiftKey)}
	ondblclick={(event) => { if (event.shiftKey) return; if (ongrow) ongrow(); else onopen(); }}
	onpointerenter={(event) => { if (event.pointerType !== 'touch' && !grown) play(); }}
	onpointerleave={stop}
	onkeydown={(event) => {
		if (event.target !== event.currentTarget) return;
		// Grown, Space plays and pauses in the card (the grid's keys), so it is left to them.
		if (event.key === 'Enter' && ongrow) { event.preventDefault(); event.stopPropagation(); onselect(false); ongrow(); }
		else if ((event.key === ' ' && !grown) || (event.key === 'Enter' && !ongrow)) { event.preventDefault(); event.stopPropagation(); onselect(false); onopen(); }
	}}
	use:onScreen
>
	{#if grown}
		<ShotPlayer take={pick} width={playerWidth} bind:playing={grownPlaying} bind:muted planned={facts.length} />
	{:else}
	<div class="frame">
		{#if pick?.kind === 'video'}
			{#if poster}<img src={poster} alt="" draggable="false" loading="lazy" decoding="async" />{/if}
			{#if near}
				<video bind:this={video} class:playing src={`${proxyUrl(pick.url)}#t=${spanIn}`} muted loop playsinline preload="metadata" disablepictureinpicture ontimeupdate={looped} aria-hidden="true"></video>
			{/if}
		{:else if pick}
			<img src={referenceImageUrl(pick.url, 'small')} alt="" draggable="false" loading="lazy" decoding="async" />
		{:else}
			<span class="none">No take · planned {facts.length}</span>
		{/if}
		{#if lookingAt && stillOf(lookingAt)}<img class="looking" src={stillOf(lookingAt)} alt="" draggable="false" />{/if}
		{#if facts.takes.length}
			<span class={['marks', onpick && 'opens']} aria-hidden="true">{#each facts.takes as take (take.id)}<i class:pick={take.pick} class:excluded={take.excluded}></i>{/each}</span>
			{#if onpick}
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<span class="chips" role="group" aria-label={`Takes of ${card.title}`} onpointerleave={() => (looking = null)}>
					{#each facts.takes as take (take.id)}
						{@const choosable = !take.pick && !take.excluded && !pickBusy}
						<button type="button" class="chip" class:pick={take.pick} class:excluded={take.excluded} aria-pressed={take.pick} aria-disabled={!choosable}
							title={`${take.pick ? `${take.name} is the pick` : take.excluded ? `${take.name} is excluded` : pickBusy ? 'Save the workspace before changing the pick' : `Make ${take.name} the pick`}${take.file ? ` · ${take.file}` : ''}`}
							onpointerenter={() => (looking = take.id)} onfocus={() => (looking = take.id)} onblur={() => (looking = null)}
							onclick={(event) => { event.stopPropagation(); if (choosable) onpick(take.id); }} ondblclick={(event) => event.stopPropagation()}
							onkeydown={(event) => event.stopPropagation()}>{chipLabel(take.label)}</button>
					{/each}
				</span>
			{/if}
		{/if}
		{#if position}<span class="place" title="Its place in the selection">{position}</span>{/if}
		{#if tag}<span class="tag" data-tone={tag.tone} title={tag.title}>{tag.text}</span>{/if}
		{#if pick}<span class="length">{facts.length}</span>{/if}
	</div>
	{/if}
	<div class="meta">
		<p class="l1"><span class="code" title={facts.code}>{facts.short}</span>{#if facts.version}<span class="ver">{facts.version}</span>{/if}</p>
		<p class="l2" title={card.title}>{card.title}</p>
		{#if newTake.length}
			<p class="l3 cp newtake" title={`Needs a new take:\n${newTake.join('\n')}`}><span class="status">New take</span><span class="why">{` · ${newTake[0]}`}</span>{#if newTake.length > 1}<span class="more">{` +${newTake.length - 1}`}</span>{/if}</p>
		{:else}
		<p class="l3 cp"><span class="status">{facts.statusLabel}</span>{#if card.benched}<span class="bench">{' · Benched'}</span>{/if}{#if facts.takesLabel}<span>{` · ${facts.takesLabel}`}</span>{/if}</p>
		{/if}
	</div>
</div>

<style>
	.shot { display: flex; min-width: 0; align-self: start; flex-direction: column; gap: 6px; border-radius: 8px; padding: 6px; cursor: default; user-select: none; transition: background-color 140ms ease-out; }
	.shot:hover { background: oklch(.2 .0036 70 / .7); }
	.shot.selected { background: var(--color-selected); }
	.shot.over { background: var(--color-control); }
	.shot.benched .frame { opacity: 0.45; }
	/* Grown, the card takes the keys (it is focused as it moves), so it shows no focus ring over its picture. */
	.shot.grown:focus-visible { outline: none; }
	.shot:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; }
	/* Every frame keeps its 16:9 shape at any width and its picture fills it: a still a few pixels off 16:9 loses them. */
	.frame { position: relative; display: flex; width: 100%; aspect-ratio: 16 / 9; align-items: center; justify-content: center; overflow: hidden; border-radius: 5px; background: var(--color-raised); }
	.frame img, .frame video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
	.frame video { opacity: 0; transition: opacity 120ms ease-out; pointer-events: none; }
	.frame video.playing { opacity: 1; }
	.none { color: var(--color-ink-3); font-size: 11.5px; white-space: nowrap; }
	.marks { position: absolute; bottom: 5px; left: 5px; display: flex; gap: 2px; pointer-events: none; }
	.marks i { width: 3px; height: 9px; background: rgb(255 255 255 / 0.35); }
	.marks i.pick { background: var(--color-teal); }
	.marks i.excluded { background: rgb(255 255 255 / 0.14); }
	/* While the card is hovered, selected or focused, the marks give way to one chip per take. */
	.chips { position: absolute; bottom: 4px; left: 4px; display: none; max-width: calc(100% - 50px); gap: 2px; overflow: hidden; }
	.shot:hover .chips, .shot.selected .chips, .shot:focus-within .chips { display: flex; }
	.shot:hover .marks.opens, .shot.selected .marks.opens, .shot:focus-within .marks.opens { display: none; }
	.chip { height: 18px; flex: none; border: 0; border-radius: 3px; background: rgb(0 0 0 / 0.72); padding: 0 5px; color: var(--color-ink-2); font: 10.5px var(--font-mono); cursor: pointer; }
	.chip:hover:not([aria-disabled='true']) { background: var(--color-control); color: var(--color-ink); }
	.chip.pick { background: var(--color-selected); color: var(--color-teal-ink); cursor: default; }
	.chip.excluded { color: var(--color-ink-3); text-decoration: line-through; cursor: default; }
	.chip[aria-disabled='true']:not(.pick) { cursor: default; }
	.chip:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -1px; }
	.frame img.looking { z-index: 1; }
	.chips, .marks, .length, .place, .tag { z-index: 2; }
	.length { position: absolute; right: 5px; bottom: 4px; color: rgb(255 255 255 / 0.87); font: 10px var(--font-mono); text-shadow: 0 1px 2px #000; pointer-events: none; }
	.place { position: absolute; top: 4px; left: 4px; border-radius: 3px; background: oklch(.1 .003 70 / .8); padding: 0 5px; color: var(--color-ink); font: 10.5px var(--font-mono); pointer-events: none; }
	.tag { position: absolute; top: 4px; right: 4px; border-radius: 3px; background: rgb(0 0 0 / 0.72); padding: 0 4px; color: var(--color-ink-2); font: 10.5px var(--font-mono); pointer-events: none; }
	.tag[data-tone='warn'] { color: var(--color-amber); }
	.tag[data-tone='bad'] { color: #ff7a6b; }
	.meta { display: flex; min-width: 0; flex-direction: column; padding: 0 1px; }
	.meta p { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.l1 { display: flex; align-items: baseline; gap: 8px; }
	.l1 .code { overflow: hidden; text-overflow: ellipsis; color: var(--color-ink); font: 12px var(--font-mono); letter-spacing: 0.01em; }
	.shot.selected .l1 .code { color: var(--color-teal); }
	.l1 .ver { flex: none; color: var(--color-ink-3); font: 10.5px var(--font-mono); }
	.l2 { margin-top: 1px !important; color: var(--color-ink-2); font-size: 12.5px; }
	.l3 { margin-top: 3px !important; color: var(--color-ink-3); }
	.status { color: var(--color-ink-3); }
	.shot[data-status='approved'] .status { color: var(--color-teal); }
	.shot[data-status='awaiting'] .status { color: var(--color-amber); }
	.shot[data-status='changes'] .status { color: #ff7a6b; }
	.shot[data-status='progress'] .status { color: var(--color-amber); }
	.bench { color: var(--color-amber); }
	/* Editor 9: the reason sits on the status line and ends in an ellipsis; the whole list is in the title. */
	.newtake { display: flex; min-width: 0; align-items: baseline; }
	.shot .l3.newtake .status { flex: none; color: #ff7a6b; }
	.newtake .why { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink-2); font: 11.5px var(--font-sans); letter-spacing: 0; text-transform: none; white-space: pre; }
	.newtake .more { flex: none; color: var(--color-ink-3); }
</style>
