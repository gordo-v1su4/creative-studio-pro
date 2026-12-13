<script lang="ts">
	import { untrack } from 'svelte';
	import { screenNow } from '$lib/ui/screen-now.svelte';
	import { liveSteering } from '$lib/ui/live-steering.svelte';
	import LiveMarkLayer from '$lib/ui/chat/LiveMarkLayer.svelte';
	/**
	 * The viewer (CONTEXT.md: Viewer): the full-size player that opens over the work from any shot or take.
	 * One take plays straight from its 480p proxy in a plain video element, so nothing has to be decoded
	 * into GPU memory before the first frame. Its review controls are drawn into the dock.
	 */
	import type { ProductionAsset, ProductionState, StoryCard } from '$lib/domain/schemas';
	import { pickFor, takesFor, type Take } from '$lib/domain/takes';
	import { shotCardFacts } from '$lib/domain/shot-card';
	import { REVIEW_STATUSES, step, timecode, viewerAction, type ReviewStatus } from '$lib/domain/viewer-keys';
	import { posterUrl, proxyUrl } from '$lib/media/gpu/clipBanks';
	import ScrubLanes from '$lib/ui/shots/ScrubLanes.svelte';
	import { noteMarks, orderedNotes, type ReviewNote } from '$lib/domain/review-notes';
	import { referenceImageUrl } from '$lib/media/reference-images';

	let { production, cards, codeOf = null, shotId = $bindable(), busy = false, reviewHost = null, roomHref = null, notesFor = null, notesStamp = 0, rerender = null, onclose, onpick, onreview }: {
		production: ProductionState;
		/** The shots in the order the grid shows them; arrow keys walk this list. */
		cards: StoryCard[];
		/** What a shot is called (its shot code); without it a shot is named by its short number. */
		codeOf?: ((card: StoryCard) => string) | null;
		shotId: string;
		busy?: boolean;
		/** Where the review controls are drawn: the dock. */
		reviewHost?: HTMLElement | null;
		/** The address of a shot's take in Review Room, when it has one there. */
		roomHref?: ((cardId: string, take: Take | null) => string | null) | null;
		/** Reads the notes reviewers left on a take's shot in Review Room. */
		notesFor?: ((take: Take) => Promise<ReviewNote[]>) | null;
		/** Changes when Review Room reports a change, so the notes on screen are read again. */
		notesStamp?: number;
		onclose: () => void;
		onpick: (cardId: string, takeId: string) => void;
		onreview: (take: ProductionAsset, change: { status?: ReviewStatus; excluded?: boolean }) => void;
		/** "Queue re-render" for a take marked Needs changes (slice 8): drawn under the review decisions. */
		rerender?: import('svelte').Snippet<[ProductionAsset]> | null;
	} = $props();

	const index = $derived(Math.max(0, cards.findIndex((card) => card.card_id === shotId)));
	const card = $derived(cards[index] ?? null);
	const takes = $derived(card ? takesFor(production, card.card_id, true) : []);
	const pick = $derived(card ? pickFor(production, card) : null);
	const facts = $derived(card ? shotCardFacts(card, production.assets, pick?.asset_id ?? null, codeOf?.(card)) : null);

	/** The take on screen; it follows the pick until another take is chosen for this shot. */
	let chosen = $state<{ shot: string; take: string } | null>(null);
	const shown = $derived<Take | null>((chosen?.shot === shotId ? takes.find((take) => take.asset_id === chosen!.take) : null) ?? pick ?? takes[0] ?? null);
	$effect(() => { screenNow.takeId = shown?.asset_id ?? null; });
	$effect(() => () => { screenNow.takeId = null; });
	const shownMark = $derived(facts?.takes.find((mark) => mark.id === shown?.asset_id) ?? null);
	const reviewStatus = $derived<ReviewStatus>(facts?.status === 'approved' ? 'approved' : facts?.status === 'changes' ? 'needs_changes' : facts?.status === 'progress' ? 'in_progress' : 'awaiting_review');

	let video = $state<HTMLVideoElement | null>(null);
	let playing = $state(true);
	let rate = $state(1);
	let time = $state(0);
	let length = $state(0);
	/** The picture's shape (width over height), so strip frames are drawn undistorted. */
	let aspect = $state(16 / 9);

	// Notes from Review Room for the shot on screen: listed in the dock and marked on the scrub bar at their timecodes.
	let notes = $state<{ asset: string; list: ReviewNote[] }>({ asset: '', list: [] });
	const noteAsset = $derived(shown?.review_room?.asset_id ?? '');
	$effect(() => {
		void notesStamp;
		// Keyed on the note asset: a new copy of the same take (any project update) does not ask again.
		const asset = noteAsset, take = untrack(() => shown);
		if (!take || !asset || !notesFor) { if (notes.asset !== asset) notes = { asset, list: [] }; return; }
		if (notes.asset !== asset) notes = { asset, list: [] };
		void notesFor(take).then((list) => { if (noteAsset === asset) notes = { asset, list }; }).catch(() => null);
	});
	const noteList = $derived(orderedNotes(notes.list));
	const marks = $derived(noteMarks(notes.list, length));
	const still = (take: Take) => (take.kind === 'video' ? (posterUrl(take.url, take.in_s ?? 0) ?? '') : referenceImageUrl(take.url, 'small'));

	// A new take starts from the top and plays; the next shots' proxies are fetched ahead so stepping does not wait.
	// Keyed on the take's id: a project update (a new copy of the same take) leaves a paused frame paused.
	const shownId = $derived(shown?.asset_id ?? null);
	$effect(() => {
		void shownId;
		untrack(() => { time = 0; length = shown?.kind === 'video' ? (shown.duration_s ?? 0) : 0; rate = 1; playing = true; });
	});
	const neighbourProxies = $derived([cards[index + 1], cards[index - 1]].map((neighbour) => {
		const take = neighbour ? pickFor(production, neighbour) : null;
		return take?.kind === 'video' ? proxyUrl(take.url) : '';
	}).filter(Boolean).join('\n'));
	$effect(() => {
		for (const url of neighbourProxies.split('\n')) if (url) void fetch(url).catch(() => null);
	});
	// While playing, the playhead follows the picture every frame (timeupdate alone fires a few times a second).
	$effect(() => {
		if (!video || !playing) return;
		const element = video;
		let frame = requestAnimationFrame(function tick() { time = element.currentTime; frame = requestAnimationFrame(tick); });
		return () => cancelAnimationFrame(frame);
	});
	$effect(() => {
		if (!video) return;
		video.playbackRate = rate;
		if (playing) void video.play().catch(() => { if (video && !video.muted) { video.muted = true; void video.play().catch(() => (playing = false)); } });
		else video.pause();
	});

	function showTake(by: -1 | 1) {
		if (!shown) return;
		const next = takes[step(takes.length, takes.findIndex((take) => take.asset_id === shown.asset_id), by)];
		if (next) chosen = { shot: shotId, take: next.asset_id };
	}

	function showShot(by: -1 | 1) {
		const next = cards[step(cards.length, index, by)];
		if (next) shotId = next.card_id;
	}

	function seek(to: number) {
		if (!video || !length) return;
		video.currentTime = Math.min(length, Math.max(0, to));
		time = video.currentTime;
	}

	// Live chat 8: the voice shows a take here, and plays, pauses and seeks a video take.
	$effect(() => liveSteering.provide('take', (cardId, takeId) => { shotId = cardId; chosen = takeId ? { shot: cardId, take: takeId } : null; }));
	const isVideo = $derived(shown?.kind === 'video');
	$effect(() => {
		if (!isVideo) return;
		return liveSteering.player({
			surface: 'viewer', playing: () => playing, time: () => time, length: () => length,
			play: () => { playing = true; }, pause: () => { playing = false; rate = 1; }, seek,
			frame: () => video ?? null,
			frameLabel: () => `${card ? (codeOf?.(card) ?? card.title) : ''} ${shown?.name ?? ''} at ${time.toFixed(2)} s`.trim()
		});
	});

	function key(event: KeyboardEvent) {
		const target = event.target as HTMLElement | null;
		if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
		const action = viewerAction(event);
		if (!action) return;
		event.preventDefault();
		event.stopPropagation();
		switch (action.type) {
			case 'toggle-play': playing = !playing; break;
			case 'pause': playing = false; rate = 1; break;
			case 'forward': if (playing) rate = rate >= 2 ? 1 : 2; else playing = true; break;
			case 'back': seek(time - 1); break;
			case 'shot': showShot(action.by); break;
			case 'take': showTake(action.by); break;
			case 'pick': if (card && shown && !busy && !shown.rejected && shown.asset_id !== pick?.asset_id) onpick(card.card_id, shown.asset_id); break;
			case 'exclude': if (shown && !busy) onreview(shown, { excluded: !shown.rejected }); break;
			case 'status': if (shown && !busy && shown.review_room) onreview(shown, { status: action.status }); break;
			case 'close': onclose(); break;
		}
	}

	/** Draws the review controls at the top of the dock while the viewer is open. */
	function intoDock(node: HTMLElement, target: HTMLElement | null) {
		const place = (host: HTMLElement | null) => { if (host && node.parentNode !== host) host.prepend(node); };
		place(target);
		return { update: place, destroy: () => node.remove() };
	}
</script>

<svelte:window onkeydowncapture={key} />

<div class="viewer" role="dialog" aria-label="Viewer">
	<header>
		<button type="button" class="tg" onclick={onclose} aria-label="Close the viewer" title="Back to the shots (Esc)">←</button>
		{#if card && facts}
			<span class="code teal">{facts.code}</span>
			<h2>{card.title}</h2>
			<span class="code" title={shownMark?.file || undefined}>{shownMark?.name ?? ''}</span>
		{/if}
		<span class="grow"></span>
		<button type="button" class="tg" onclick={() => showShot(-1)} disabled={index === 0} aria-label="Previous shot">←</button>
		<span class="code">{index + 1} / {cards.length}</span>
		<button type="button" class="tg" onclick={() => showShot(1)} disabled={index >= cards.length - 1} aria-label="Next shot">→</button>
	</header>

	<div class="stage">
		{#if shown?.kind === 'video'}
			{#key shown.asset_id}
				<!-- svelte-ignore a11y_media_has_caption -->
				<video bind:this={video} src={proxyUrl(shown.url)} poster={still(shown) || undefined} loop playsinline preload="auto"
					ontimeupdate={(event) => (time = event.currentTarget.currentTime)}
					onloadedmetadata={(event) => { length = event.currentTarget.duration; if (event.currentTarget.videoHeight) aspect = event.currentTarget.videoWidth / event.currentTarget.videoHeight; }}
					onclick={() => (playing = !playing)}></video>
			{/key}
			<LiveMarkLayer />
		{:else if shown}
			<img src={referenceImageUrl(shown.url, 'large')} alt={card?.title ?? ''} />
		{:else}
			<p class="cp">No take yet{facts ? ` · planned ${facts.length}` : ''}</p>
		{/if}
	</div>

	<!-- The lanes: the take's frame strip above the scrub bar and its own sound below, all under one playhead. -->
	<div class="lanes"><ScrubLanes take={shown} {time} {length} {aspect} {marks} onseek={seek} /></div>

	<div class="transport">
		<button type="button" class="tg" onclick={() => (playing = !playing)} disabled={shown?.kind !== 'video'}>{playing ? 'Pause' : 'Play'}</button>
		<button type="button" class="tg" aria-pressed={rate > 1} onclick={() => (rate = rate >= 2 ? 1 : 2)} disabled={shown?.kind !== 'video'}>{rate}×</button>
		<span class="tc code"><b>{timecode(time)}</b><span>/ {timecode(length)}</span></span>
		<span class="cp">{shown?.kind === 'video' ? '480p proxy' : shown ? 'Still' : ''}</span>
	</div>

	<p class="cp lab">Takes <span class="code">↑↓</span></p>
	<div class="takes">
		{#each takes as take (take.asset_id)}
			{@const mark = facts?.takes.find((item) => item.id === take.asset_id)}
			<button type="button" class="take" class:shown={take.asset_id === shown?.asset_id} class:excluded={take.rejected} onclick={() => (chosen = { shot: shotId, take: take.asset_id })} title={mark ? `${mark.name} · ${take.name}` : take.name}>
				{#if still(take)}<img src={still(take)} alt="" loading="lazy" decoding="async" />{/if}
				<span class="b"><span class="code v">{mark?.name ?? ''}</span><span class="code name">{take.name}</span><span class="cp state">{take.rejected ? 'Excluded' : mark?.pick ? 'Pick' : take.generation?.resolution === '480p' ? 'Draft' : take.kind === 'image' ? 'Still' : 'Take'}</span></span>
			</button>
		{/each}
	</div>

	<p class="cp keys"><span><b>Space</b> play</span><span><b>←→</b> shot</span><span><b>↑↓</b> take</span><span><b>J K L</b> shuttle</span><span><b>P</b> pick</span><span><b>X</b> exclude</span><span><b>1–4</b> status</span><span><b>Esc</b> close</span></p>
</div>

{#if reviewHost && card && facts}
	<div class="review" use:intoDock={reviewHost}>
		<p class="cp head"><b>Review</b><span>{facts.code}</span></p>
		<div class="statuses">
			{#each REVIEW_STATUSES as item (item.status)}
				<button type="button" class="st cp" data-status={item.status} aria-pressed={!!shown?.review_room && reviewStatus === item.status} disabled={busy || !shown?.review_room} onclick={() => shown && onreview(shown, { status: item.status })}>{item.label}<span class="code">{item.key}</span></button>
			{/each}
		</div>
		{#if shown && !shown.review_room}<p class="hint">This take is not stored in Review Room yet, so it has no review status.</p>{/if}
		<div class="row">
			<button type="button" class="key go" disabled={busy || !shown || !!shown.rejected || shown.asset_id === pick?.asset_id} onclick={() => card && shown && onpick(card.card_id, shown.asset_id)}>{shown && shown.asset_id === pick?.asset_id ? 'This is the pick' : 'Make pick'}</button>
			<button type="button" class="key" disabled={busy || !shown} onclick={() => shown && onreview(shown, { excluded: !shown.rejected })}>{shown?.rejected ? 'Restore' : 'Exclude'}</button>
		</div>
		{#if shown && rerender}{@render rerender(shown)}{/if}
		{#if shown?.review_room}
			<p class="cp">Review Room</p>
			<p class="code stored">{shownMark?.name}</p>
		{/if}
		{#if noteList.length}
			<p class="cp">Notes <span class="code">{noteList.length}</span></p>
			<div class="notes">
				{#each noteList as note (note.id)}
					<button type="button" class="nt" class:done={note.completedAt !== null} title={`${note.authorName}: ${note.body}`} disabled={note.timecodeSec === null || note.timecodeSec > length + 0.05} onclick={() => note.timecodeSec !== null && seek(note.timecodeSec)}>
						<span class="code tc">{note.timecodeSec === null ? '—' : timecode(note.timecodeSec)}</span><span class="who">{note.authorName}</span><span class="body">{note.body}</span>
					</button>
				{/each}
			</div>
		{/if}
		{#if roomHref?.(card.card_id, shown)}
			<div class="row"><a class="key" href={roomHref(card.card_id, shown)} target="_blank" rel="noopener" title="Open this in Review Room, where clients review">Open in Review Room</a></div>
		{/if}
	</div>
{/if}

<style>
	.viewer { position: absolute; inset: 0; z-index: 20; display: flex; flex-direction: column; background: linear-gradient(var(--color-side), var(--color-side)), var(--ground-glow); background-attachment: fixed; }
	header { display: flex; flex: none; align-items: center; gap: 8px; overflow: hidden; padding: 8px 10px 6px; white-space: nowrap; }
	h2 { margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink); font-size: 13px; font-weight: 400; }
	.grow { flex: 1; }
	.code { color: var(--color-ink-3); font: 10.5px var(--font-mono); letter-spacing: 0.01em; white-space: nowrap; }
	.code.teal { color: var(--color-teal); }
	.stage { position: relative; display: flex; min-height: 120px; flex: 1; align-items: center; justify-content: center; overflow: hidden; padding: 2px 14px 6px; container-type: size; }
	.stage video, .stage img { max-width: 100%; max-height: 100%; border-radius: 6px; background: #000; object-fit: contain; }
	/* The picture keeps its 16:9 box, as large as the stage allows, so a tall window shows no black above and below it. */
	.stage video { width: min(100cqw, 100cqh * 16 / 9); height: auto; aspect-ratio: 16 / 9; cursor: pointer; }
	.stage p { color: var(--color-ink-3); }
	.lanes { flex: none; margin: 0 14px; }
	.transport { display: flex; flex: none; align-items: center; gap: 2px; padding: 0 10px 2px; }
	.tc { display: flex; gap: 6px; margin: 0 auto; }
	.tc b { font-weight: 400; color: var(--color-amber); }
	.transport .cp { color: var(--color-ink-3); padding: 0 6px; }
	.lab { margin: 0; flex: none; padding: 8px 14px 4px; color: var(--color-ink-3); }
	.takes { display: flex; flex: none; gap: 2px; overflow-x: auto; padding: 0 10px; scrollbar-width: none; }
	.take { display: flex; flex: none; align-items: center; gap: 8px; border: 0; border-radius: 7px; background: none; padding: 4px 10px 4px 4px; text-align: left; cursor: pointer; }
	.take.shown { background: var(--color-selected); }
	.take img { width: 92px; flex: none; aspect-ratio: 16 / 9; border-radius: 4px; object-fit: cover; }
	.take.excluded img { opacity: 0.25; }
	.take .b { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
	.take .v { color: var(--color-ink); }
	.take.shown .v { color: var(--color-teal-ink); }
	.take.excluded .v { color: var(--color-ink-3); text-decoration: line-through; }
	.take .name { max-width: 170px; overflow: hidden; text-overflow: ellipsis; }
	.take .state { color: var(--color-ink-3); }
	.take:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; }
	.keys { display: flex; flex: none; gap: 16px; margin: 0; overflow: hidden; padding: 10px 14px 8px; color: var(--color-ink-3); }
	.keys b { font-weight: 400; color: var(--color-ink-2); }
	.review { display: flex; flex-direction: column; gap: 6px; padding: 12px 12px 4px; color: var(--color-ink-2); font-size: 12.5px; }
	.review .cp { margin: 6px 0 0; color: var(--color-ink-3); }
	.review .head { display: flex; gap: 10px; margin: 0; }
	.review .head b { font-weight: 400; color: var(--color-teal); }
	.statuses { display: flex; flex-direction: column; }
	.st { display: flex; height: 22px; align-items: center; border: 0; border-radius: 5px; background: none; padding: 0 6px; margin: 0 !important; text-align: left; cursor: pointer; }
	.st[data-status='awaiting_review'] { color: var(--color-amber); }
	.st[data-status='in_progress'] { color: var(--color-amber); }
	.st[data-status='needs_changes'] { color: #ff7a6b; }
	.st[data-status='approved'] { color: var(--color-teal); }
	.st[aria-pressed='true'] { background: var(--color-selected); }
	.st:disabled { opacity: 0.45; cursor: default; }
	.st .code { margin-left: auto; }
	.hint { margin: 0; color: var(--color-ink-3); font-size: 12px; line-height: 1.5; }
	.row { display: flex; gap: 4px; margin-top: 4px; }
	.notes { display: flex; max-height: 132px; flex-direction: column; overflow-y: auto; }
	.nt { display: flex; height: 22px; min-width: 0; flex: none; align-items: center; gap: 8px; overflow: hidden; border: 0; border-radius: 5px; background: none; padding: 0 6px; text-align: left; white-space: nowrap; cursor: pointer; }
	.nt:hover:not(:disabled) { background: var(--color-control); }
	.nt:disabled { cursor: default; }
	.nt .tc { width: 54px; flex: none; color: var(--color-amber); }
	.nt .who { flex: none; color: var(--color-ink-3); font-size: 11.5px; }
	.nt .body { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink-2); font-size: 12px; }
	.nt.done .body, .nt.done .tc { opacity: 0.45; }
	.stored { margin: 0; color: var(--color-ink); }
</style>
