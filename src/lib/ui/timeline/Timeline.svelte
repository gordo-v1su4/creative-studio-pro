<script lang="ts" module>
	import type { ResidentFrameBank } from '$lib/media/gpu/ResidentFrameBank';
	import type { SpeedPoint } from '$lib/media/speed-curve';

	export interface TimelineClip {
		id: string;
		title: string;
		bank: ResidentFrameBank | null;
		duration: number;
		in: number;
		out: number;
		speed: SpeedPoint[] | undefined;
		/** The take's own audio peaks over its full length (see media/waveform), when it has audio. */
		wave?: number[] | null;
	}
</script>

<script lang="ts">
	import { onMount, untrack, type Snippet } from 'svelte';
	import { isFlat, programElapsed } from '$lib/media/speed-curve';
	import { edgeSnaps, inTrimStarts, pickedRun, placeEdge, rulerTicks, takeSecondsFor } from '$lib/domain/cut-edits';
	import Filmstrip from './Filmstrip.svelte';
	import Waveform from './Waveform.svelte';

	/**
	 * One-track review timeline. Clips butt end to end in sequence order, each block as
	 * long as its kept span plays (speed ramps included). Hover a block's edge to trim it
	 * (the trimmed-off media shows as a ghost while you drag; edges land on whole frames and
	 * snap to the playhead and the other blocks' edges, Alt for no snapping), drag a block's
	 * body to move it (a picked run of side-by-side blocks moves as one). A click picks a block
	 * (Shift for a run, Cmd/Ctrl to add or remove one); the player moves the playhead to its start.
	 * The frame ruler on top scrubs, and so does Alt-drag anywhere over the lanes. A double-click opens
	 * the Modify window (the player's) for the block, or for the picked run it belongs to; ramps are
	 * made there, so the timeline has no speed lane (V1S-561). A ramped block keeps its small mark.
	 * Zoom (buttons, or ⌘/Ctrl + wheel or a pinch around the pointer) widens the track
	 * inside a scrolling view; while it plays, the view keeps the playhead on screen.
	 */
	let {
		clips,
		index,
		programTime,
		onseek,
		onseekstart,
		onseekend,
		ontrim,
		ontrimend,
		onmove,
		onmodify,
		onpick,
		picked = [],
		selected = null,
		marks = {},
		locked = false,
		beats = [],
		song = null,
		songName = '',
		songOn = true,
		zoom = $bindable(1),
		zoomMax = $bindable(1),
		viewX = $bindable(0),
		showZoom = true,
		rows = 'all',
		fps = 24,
		markerLane
	}: {
		clips: TimelineClip[];
		index: number;
		programTime: number;
		onseek: (programSeconds: number) => void;
		onseekstart?: () => void;
		onseekend?: () => void;
		ontrim: (clip: number, edge: 'in' | 'out', seconds: number) => void;
		ontrimend: () => void;
		/** Move `count` clips from `from` (a picked run, or one) to place `to` among the others. */
		onmove: (from: number, to: number, count: number) => void;
		/** A double-click on a clip: open the Modify window, given what was picked before the double-click's clicks. */
		onmodify?: (clip: number, pickedBefore: string[]) => void;
		/** A click on a clip: 'only' plain, 'run' with Shift, 'toggle' with Cmd/Ctrl. */
		onpick?: (clip: number, mode: 'only' | 'run' | 'toggle') => void;
		/** The picked entries' ids (the player keeps them). */
		picked?: string[];
		/** The selected entry's id, the last clicked. */
		selected?: string | null;
		/** Suggested trims per clip id: a new in- or out-point in take seconds, drawn with what it would cut. */
		marks?: Record<string, Array<{ at: number; edge: 'in' | 'out' }>>;
		/** A locked cut: click to pick, but nothing can be trimmed, moved or ramped. */
		locked?: boolean;
		/** The attached song's beats, in cut seconds, ticked on the ruler. */
		beats?: number[];
		/** The attached song's peaks: drawn as the main audio lane under the clips, from the cut's start. */
		song?: number[] | null;
		/** The song's name, shown on its lane. */
		songName?: string;
		/** Whether the song is heard (the player's Song key). */
		songOn?: boolean;
		/** 1 = the whole cut fits the view; above 1 the track is that many views wide. Bindable, for zoom keys drawn elsewhere. */
		zoom?: number;
		/** The most the track may be zoomed, written here for zoom keys drawn elsewhere. */
		zoomMax?: number;
		/** How far the lanes are scrolled, in px, written here so lanes drawn elsewhere (Sound's) can follow. */
		viewX?: number;
		/** Draw the zoom keys above the lanes. */
		showZoom?: boolean;
		/** 'all': ruler, picture, take sound and song lanes. 'picture': ruler and picture only (Sound's row), zoomed by keys drawn elsewhere up to SOUND_MAX_ZOOM. */
		rows?: 'all' | 'picture';
		/** The cut's frame rate: the ruler counts these frames and trims land on them. */
		fps?: number;
		/** A lane drawn under the ruler at the track's scale (Editor 2: the cut version's markers). */
		markerLane?: Snippet<[{ scale: number; total: number; scrollX: number }]>;
	} = $props();

	/** Where a take time sits inside a clip's block, in pixels from its left edge (speed ramp included). */
	function markX(clip: TimelineClip, at: number) {
		const span = Math.max(1e-6, clip.out - clip.in);
		return programElapsed(clip.speed, span, Math.min(1, Math.max(0, (at - clip.in) / span))) * scale;
	}

	const EDGE = 7;
	/** How close, in pixels, a dragged edge comes to a target before it snaps there. */
	const SNAP_PX = 6;
	/** Sound lanes drawn like SVS Studio (V1S-554): two greys, the peaks darker and the body lighter; what has played in the timecode's amber. */
	const WAVE = { peak: 'oklch(.31 .004 70)', body: 'oklch(.52 .0045 70)' };
	const WAVE_PLAYED = { peak: '#f5b84a66', body: '#f5b84a' };
	/** The loudest peak takes this much of a sound lane's height, so peaks sit inside it instead of looking cut off (operator). */
	const WAVE_FILL = 0.62;
	/** Most a clip block may be stretched: one second of program as wide as the view. */
	const MAX_PX_PER_S = 900;
	/** A long cut opens zoomed in enough that an average clip is about this wide. */
	const OPEN_CLIP_PX = 86;
	let host = $state<HTMLDivElement>();
	let scroller = $state<HTMLDivElement>();
	let width = $state(900);
	/** How far the lanes are scrolled, so the sound lanes' names stay at the view's left edge. */
	let scrollX = $state(0);
	let zoomTouched = false;
	type Gesture =
		| { kind: 'trim'; clip: number; edge: 'in' | 'out'; startX: number; start: number; scale: number; starts: number[]; length: number; snaps: number[] }
		| { kind: 'move'; clip: number; from: number; count: number; startX: number; dx: number; moved: boolean; scale: number; starts: number[] }
		| { kind: 'seek' };
	let gesture = $state<Gesture | null>(null);
	/** Alt is held: the lanes scrub instead of picking up a block. */
	let alt = $state(false);
	/** The selected entry (the last clicked), not the one playing. */
	const focus = $derived(Math.max(0, clips.findIndex((clip) => clip.id === (selected ?? clips[0]?.id))));
	const pickedSet = $derived(new Set(picked));

	const lengths = $derived(clips.map((clip) => programElapsed(clip.speed, Math.max(0, clip.out - clip.in))));
	const liveStarts = $derived(lengths.reduce<number[]>((starts, _l, i) => [...starts, i === 0 ? 0 : starts[i - 1] + lengths[i - 1]], []));
	const total = $derived(lengths.reduce((sum, length) => sum + length, 0));
	// Freeze the layout mid-gesture so blocks don't slide under the pointer.
	const scale = $derived(gesture && gesture.kind !== 'seek' ? gesture.scale : (width * zoom) / Math.max(1, total));
	/** Sound's picture row zooms with its audio lanes, which draw whole waveforms, so it stops well short of Picture's. */
	const SOUND_MAX_ZOOM = 12;
	const maxZoom = $derived(Math.max(1, Math.min(rows === 'picture' ? SOUND_MAX_ZOOM : Infinity, (MAX_PX_PER_S * Math.max(1, total)) / width)));
	$effect(() => { zoomMax = maxZoom; });
	// A zoom asked for from outside (the keys drawn elsewhere) counts as the operator's own.
	let lastZoom = 1;
	$effect(() => { if (Math.abs(zoom - lastZoom) > 1e-6 && untrack(() => clips.length)) zoomTouched = true; lastZoom = zoom; });
	// A long cut opens readable, until the operator picks a zoom themselves.
	$effect(() => {
		if (rows === 'picture') return;
		if (zoomTouched || !clips.length) return;
		zoom = lastZoom = Math.min(maxZoom, Math.max(1, (clips.length * OPEN_CLIP_PX) / width));
	});

	/** Zoom keeping one program time (the pointer's, else the playhead's) at the same place in the view. */
	function setZoom(next: number, anchorClientX?: number) {
		zoomTouched = true;
		const view = scroller;
		const target = Math.min(maxZoom, Math.max(1, next));
		if (!view) { zoom = target; return; }
		const rect = view.getBoundingClientRect();
		const offset = anchorClientX !== undefined ? anchorClientX - rect.left : Math.min(rect.width, Math.max(0, programTime * scale - view.scrollLeft));
		const time = (view.scrollLeft + offset) / scale;
		zoom = lastZoom = target;
		const nextScale = (width * target) / Math.max(1, total);
		requestAnimationFrame(() => (view.scrollLeft = Math.max(0, time * nextScale - offset)));
	}

	// A scroll asked for from outside (Sound's lanes, by setting viewX) moves the scroller; it reads back clamped.
	$effect(() => {
		const x = viewX;
		const view = untrack(() => scroller);
		if (!view || Math.abs(view.scrollLeft - x) < 0.5) return;
		view.scrollLeft = x;
		viewX = scrollX = view.scrollLeft;
	});

	function wheel(event: WheelEvent) {
		// ⌘/Ctrl + wheel, and a trackpad pinch (which arrives as Ctrl + wheel), zoom; plain wheel scrolls.
		if (!(event.ctrlKey || event.metaKey)) return;
		event.preventDefault();
		setZoom(zoom * Math.exp(-event.deltaY * 0.01), event.clientX);
	}

	// While playing zoomed in, keep the playhead on screen: page on when it nears the right edge.
	$effect(() => {
		const view = scroller;
		if (!view || zoom <= 1 || gesture) return;
		const x = programTime * scale;
		if (x < view.scrollLeft || x > view.scrollLeft + view.clientWidth - 24) view.scrollLeft = Math.max(0, x - view.clientWidth * 0.2);
	});
	/**
	 * Where the blocks sit. Mid-gesture the layout is frozen so blocks don't slide under the pointer; dragging an in-edge
	 * moves that edge with the pointer and leaves a gap, which closes on release (V1S-557).
	 */
	const starts = $derived.by(() => {
		const g = gesture;
		if (!g || g.kind === 'seek') return liveStarts;
		if (g.kind === 'trim' && g.edge === 'in') return inTrimStarts(g.starts, g.clip, g.length, lengths[g.clip]);
		return g.starts;
	});
	/** Where the last block ends: past `total` while an in-trim's gap is open. */
	const extent = $derived(clips.length ? starts[clips.length - 1] + lengths[clips.length - 1] : 0);
	/** The playhead as drawn: on the in-edge being dragged, which has moved off the entry's frozen start. */
	const headTime = $derived(gesture?.kind === 'trim' && gesture.edge === 'in' && index === gesture.clip ? programTime + starts[gesture.clip] - gesture.starts[gesture.clip] : programTime);

	/** Some clip has its own sound to draw. */
	const heard = $derived(clips.some((clip) => clip.wave));

	/** Is clip i in the block being dragged? */
	const inRun = (g: Gesture | null, i: number) => g?.kind === 'move' && i >= g.from && i < g.from + g.count;
	/** Where the dragged block (one clip or a picked run) would land, as a place among the other clips. */
	const dropIndex = $derived.by(() => {
		if (gesture?.kind !== 'move' || !gesture.moved) return null;
		const g = gesture;
		const runEnd = starts[g.from + g.count - 1] + lengths[g.from + g.count - 1];
		const center = (starts[g.from] + runEnd) / 2 + g.dx / g.scale;
		return clips.reduce((target, _clip, i) => (!inRun(g, i) && starts[i] + lengths[i] / 2 < center ? target + 1 : target), 0);
	});
	const dropX = $derived.by(() => {
		const g = gesture;
		if (dropIndex === null || g?.kind !== 'move') return 0;
		const others = clips.map((_, i) => i).filter((i) => !inRun(g, i));
		return dropIndex < others.length ? starts[others[dropIndex]] * scale : total * scale;
	});

	function programAt(clientX: number) {
		const rect = host!.getBoundingClientRect();
		return Math.min(total, Math.max(0, (clientX - rect.left) / scale));
	}

	function seekDown(event: PointerEvent) {
		if (event.button !== 0) return;
		event.stopPropagation();
		gesture = { kind: 'seek' };
		onseekstart?.();
		onseek(programAt(event.clientX));
	}

	/** What was picked before the first click of a possible double-click: its clicks re-pick, the double-click wants the run. */
	let pickedBefore: string[] = [];
	let lastDown = { at: -Infinity, clip: -1 };
	function blockDown(event: PointerEvent, clip: number) {
		if (event.button !== 0) return;
		event.stopPropagation();
		if (event.timeStamp - lastDown.at > 500 || clip !== lastDown.clip) pickedBefore = [...picked];
		lastDown = { at: event.timeStamp, clip };
		if (event.altKey) { seekDown(event); return; }
		const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
		const offset = event.clientX - rect.left;
		// Shift picks a run, Cmd/Ctrl adds or removes one: picking only, nothing is picked up.
		if (event.shiftKey || event.metaKey || event.ctrlKey) { onpick?.(clip, event.shiftKey ? 'run' : 'toggle'); return; }
		const id = clips[clip].id;
		if (locked) { onpick?.(clip, 'only'); return; }
		if (offset < EDGE || rect.right - event.clientX < EDGE) {
			if (!pickedSet.has(id)) onpick?.(clip, 'only');
			const edge = offset < EDGE ? 'in' : 'out';
			// Snap targets are program time; through the clip's ramp they become take seconds for this edge, so a snapped
			// edge sits on its target in the cut at any speed. The edge follows the pointer the same way.
			const snaps = edgeSnaps(liveStarts, lengths, clip, programTime, edge, clips[clip]);
			gesture = { kind: 'trim', clip, edge, startX: event.clientX, start: clips[clip][edge], scale, starts: [...liveStarts], length: lengths[clip], snaps };
		} else {
			// A picked clip in a side-by-side picked run carries the run; any other clip moves alone and is picked.
			const run = pickedSet.has(id) ? pickedRun(clips.map((c) => c.id), picked) : null;
			if (!run) onpick?.(clip, 'only');
			const { from, count } = run ?? { from: clip, count: 1 };
			gesture = { kind: 'move', clip, from, count, startX: event.clientX, dx: 0, moved: false, scale, starts: [...liveStarts] };
		}
	}

	function windowMove(event: PointerEvent) {
		if (!gesture) return;
		if (gesture.kind === 'seek') onseek(programAt(event.clientX));
		else if (gesture.kind === 'trim') {
			const g = gesture;
			const speed = clips[g.clip]?.speed;
			const raw = g.start + takeSecondsFor(speed, (event.clientX - g.startX) / g.scale);
			ontrim(g.clip, g.edge, placeEdge(raw, { fps, snaps: g.snaps, tolerance: takeSecondsFor(speed, SNAP_PX / g.scale), free: event.altKey }));
		}
		else {
			gesture.dx = event.clientX - gesture.startX;
			gesture.moved ||= Math.abs(gesture.dx) > 4;
		}
	}

	function windowUp() {
		if (!gesture) return;
		const done = gesture;
		const target = dropIndex;
		gesture = null;
		if (done.kind === 'seek') onseekend?.();
		else if (done.kind === 'trim') ontrimend();
		else if (done.kind === 'move') {
			if (done.moved && target !== null && target !== done.from) onmove(done.from, target, done.count);
			// A click without a drag picks just this clip (and the player puts the playhead at its start).
			else if (!done.moved) onpick?.(done.clip, 'only');
		}
	}

	/** Alt-drag anywhere over the lanes (the sound lanes and the gaps included) scrubs. */
	function lanesDown(event: PointerEvent) {
		if (event.altKey) seekDown(event);
	}

	function altKey(event: KeyboardEvent) {
		alt = event.altKey;
	}

	/** The ruler's ticks for what is on screen (a long cut zoomed in would otherwise draw thousands). */
	const ruler = $derived(rulerTicks({ from: Math.max(0, scrollX / scale - 1), to: Math.min(total, (scrollX + width) / scale + 1), pxPerSecond: scale, fps }));

	onMount(() => {
		const resize = new ResizeObserver(([entry]) => (width = Math.max(200, entry.contentRect.width)));
		resize.observe(scroller!);
		return () => resize.disconnect();
	});
</script>

<svelte:window onpointermove={windowMove} onpointerup={windowUp} onpointercancel={windowUp} onkeydown={altKey} onkeyup={altKey} onblur={() => (alt = false)} />

<!-- The viewer's lanes (DESIGN.md: Viewer lanes): an 18px frame ruler to scrub on, picture, the takes' own sound and the
     song, with one 1px playhead across them and its amber tab in the ruler; the selected clip's speed ramp sits under it. -->
<div class="timeline select-none">
	{#if showZoom && rows === 'all'}
		<div class="zoom" role="group" aria-label="Timeline zoom">
			<button type="button" class="tg" onclick={() => setZoom(zoom / 1.6)} disabled={zoom <= 1} aria-label="Zoom out" title="Zoom out (⌘/Ctrl + scroll)">−</button>
			<span class="code" title="How many screens wide the cut is">{zoom < 1.05 ? 'Fit' : `${zoom.toFixed(1)}×`}</span>
			<button type="button" class="tg" onclick={() => setZoom(zoom * 1.6)} disabled={zoom >= maxZoom} aria-label="Zoom in" title="Zoom in (⌘/Ctrl + scroll, or pinch)">+</button>
		</div>
	{/if}
	<div class="frame">
		{#if rows === 'all'}
			<div class="lbs cp" aria-hidden="true">
				<span class="l-rul"></span>{#if markerLane}<span class="l-mk"></span>{/if}<span class="l-pic">Pic</span>
				{#if heard}<span class="l-wav">Aud</span>{/if}
				<span class="l-wav">Sco</span>
				<span class="l-wav">Sfx</span>
			</div>
		{/if}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div bind:this={scroller} class="scroller" onwheel={wheel} onscroll={() => (viewX = scrollX = scroller?.scrollLeft ?? 0)}>
		<div class="content" style:width={`${Math.max(width, Math.max(total, extent) * scale)}px`}>
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div bind:this={host} class={['lanes', alt && 'alt']} onpointerdown={lanesDown}>
			<!-- Frame ruler: press or drag anywhere to scrub. It counts frames, labels sparser as the view zooms out. -->
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div class="rul" onpointerdown={seekDown} title="Scrub (or Alt-drag over the lanes)">
				{#each ruler.ticks as tick (tick.frame)}
					{@const x = (tick.frame / fps) * scale}
					<i class={['tick', tick.label && 'major']} style:left={`${x}px`}></i>
					{#if tick.label}<span class="fr" style:left={`${x + 3}px`}>{tick.frame}</span>{/if}
				{/each}
				<!-- Held inside the ruler at either end, so the whole tab shows at 0 and at the last frame; the line below is held the same way, so the tab never slides off it (operator, 2026-12-02). -->
				<b class="tab" style:left={`clamp(4.5px, ${headTime * scale}px, calc(100% - 4.5px))`}></b>
			</div>
			{#if markerLane}{@render markerLane({ scale, total, scrollX })}{/if}
			<!-- Picture: one block per clip, as long as it plays -->
			<div class="pic">
				{#each clips as clip, i (clip.id)}
					{@const left = starts[i] * scale}
					{@const w = Math.max(6, lengths[i] * scale - 2)}
					{@const moving = gesture?.kind === 'move' && gesture.moved && inRun(gesture, i)}
					{@const trimming = gesture?.kind === 'trim' && gesture.clip === i}
					{#if trimming && gesture?.kind === 'trim' && gesture.edge === 'in'}
						<!-- What the in-trim takes off, inside the entry's own block: never over the entry before it (V1S-557) -->
						{@const from = gesture.starts[i] * scale}
						{#if left > from}<div class="ghost" style:left={`${from}px`} style:width={`${left - from}px`}></div>{/if}
					{:else if trimming}
						<!-- The take's media past the out-edge -->
						<div class="ghost" style:left={`${left + w + 2}px`} style:width={`${(clip.duration - clip.out) * scale}px`}></div>
					{/if}
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<div
						class={['clip', !gesture && 'settle', moving && 'lifted']}
						data-now={i === index ? '' : undefined}
						data-focus={i === focus ? '' : undefined}
						data-picked={pickedSet.has(clip.id) ? '' : undefined}
						style:left={`${left}px`}
						style:width={`${w}px`}
						style:transform={moving && gesture?.kind === 'move' ? `translateX(${gesture.dx}px)` : undefined}
						title={`${i + 1} · ${clip.title} · ${lengths[i].toFixed(1)}s${isFlat(clip.speed) ? '' : ' · ramped'}`}
						onpointerdown={(event) => blockDown(event, i)}
						ondblclick={(event) => { if (!event.altKey) onmodify?.(i, pickedBefore); }}
					>
						<div class="strip"><Filmstrip bank={clip.bank} inS={clip.in} outS={clip.out} /></div>
						<span class="num code">{i + 1}{isFlat(clip.speed) ? '' : ' ⟿'}</span>
						{#each marks[clip.id] ?? [] as mark, m (m)}
							{@const x = markX(clip, mark.at)}
							<!-- A suggested trim: the part it would cut is shaded, the new edge is a line. -->
							<div class="mark-cut" style:left={`${mark.edge === 'in' ? 0 : x}px`} style:width={`${mark.edge === 'in' ? x : Math.max(0, w - x)}px`}></div>
							<div class="mark-line" style:left={`${x - 1}px`}></div>
						{/each}
						{#if !locked}
							<div class="edge edge-in" style:width={`${EDGE}px`}></div>
							<div class="edge edge-out" style:width={`${EDGE}px`}></div>
						{/if}
					</div>
				{/each}
				{#if dropIndex !== null}<div class="drop" style:left={`${dropX}px`}></div>{/if}
			</div>

			{#if rows === 'all' && heard}
				<!-- Each take's own sound, under its clip, through its ramp -->
				<div class="wav">
					<span class="say" style:left={`${scrollX + 6}px`}>Take sound · plays with its picture</span>
					{#each clips as clip, i (clip.id)}
						{#if clip.wave}<div class="part" style:left={`${starts[i] * scale}px`} style:width={`${Math.max(2, lengths[i] * scale - 2)}px`}><Waveform peaks={clip.wave} from={clip.in} to={clip.out} speed={clip.speed} color={WAVE.peak} body={WAVE.body} fill={WAVE_FILL} /></div>{/if}
					{/each}
					<div class="played" style:width={`${headTime * scale}px`}>
						{#each clips as clip, i (clip.id)}
							{#if clip.wave}<div class="part" style:left={`${starts[i] * scale}px`} style:width={`${Math.max(2, lengths[i] * scale - 2)}px`}><Waveform peaks={clip.wave} from={clip.in} to={clip.out} speed={clip.speed} color={WAVE_PLAYED.peak} body={WAVE_PLAYED.body} fill={WAVE_FILL} /></div>{/if}
						{/each}
					</div>
				</div>
			{/if}
			{#if rows === 'all' && song}
				<!-- The score: the song, straight through from the cut's start (no beat ticks: no grid lines across the lanes, V1S-554) -->
				<div class="wav" aria-label="Score waveform">
					<span class="say" style:left={`${scrollX + 6}px`}>Score{songName ? ` · ${songName}` : ''} · {songOn ? 'plays over the take sound' : 'off'}</span>
					<div class="part" style:left="0" style:width={`${total * scale}px`}><Waveform peaks={song} from={0} to={total} color={WAVE.peak} body={WAVE.body} fill={WAVE_FILL} /></div>
					<div class="played" style:width={`${headTime * scale}px`}><div class="part" style:left="0" style:width={`${total * scale}px`}><Waveform peaks={song} from={0} to={total} color={WAVE_PLAYED.peak} body={WAVE_PLAYED.body} fill={WAVE_FILL} /></div></div>
				</div>
			{/if}
			{#if rows === 'all' && !song}
				<!-- Room kept for the score until one is attached (operator: two audio lanes, score and sound effects). -->
				<div class="wav" aria-label="Score lane"><span class="say" style:left={`${scrollX + 6}px`}>Score · none attached yet</span></div>
			{/if}
			{#if rows === 'all'}
				<!-- Room kept for sound effects, which come later (operator). -->
				<div class="wav" aria-label="Sound effects lane"><span class="say" style:left={`${scrollX + 6}px`}>Sound effects · none yet</span></div>
			{/if}
			<!-- Playhead -->
			<b class="head" style:left={`clamp(4.5px, ${headTime * scale}px, calc(100% - 4.5px))`}></b>
		</div>

		</div>
		</div>
	</div>
</div>

<style>
	.timeline { display: flex; min-width: 0; flex-direction: column; gap: 4px; }
	.zoom { display: flex; align-items: center; justify-content: flex-end; gap: 2px; }
	.code { color: var(--color-ink-3); font: 10.5px var(--font-mono); letter-spacing: 0.01em; white-space: nowrap; }
	.frame { display: flex; min-width: 0; gap: 8px; }
	/* The track names read up the side, so the column takes 12px, not 24 (operator, Look fix 8). */
	.lbs { display: flex; width: 12px; flex: none; flex-direction: column; gap: 3px; color: var(--color-ink-3); }
	.frame:has(.lbs) { gap: 4px; }
	.lbs span { display: flex; align-items: center; justify-content: center; overflow: hidden; letter-spacing: 0.06em; white-space: nowrap; writing-mode: vertical-rl; transform: rotate(180deg); }
	/* Lane heights (operator, Look fix 7): picture 120, each sound lane 80. The speed lane went to the Modify window; its
	   room is kept for two audio lanes, the score and sound effects, drawn empty until they have something (operator). */
	.l-pic { height: 120px; }
	.l-rul { height: 18px; }
	.l-mk { height: 14px; }
	.l-wav { height: 80px; }
	.scroller { min-width: 0; flex: 1; overflow-x: auto; overflow-y: hidden; scrollbar-width: thin; scrollbar-color: oklch(.271 .004 70) transparent; }
	.content { position: relative; }
	.lanes { position: relative; display: flex; flex-direction: column; gap: 3px; }
	/* Sound (#134) sets a slimmer picture lane through --pic-h; Picture keeps 120. */
	.pic { position: relative; height: var(--pic-h, 120px); }
	.clip { position: absolute; top: 0; bottom: 0; z-index: 1; overflow: hidden; border-radius: 4px; background: var(--color-raised); cursor: grab; }
	.clip:active { cursor: grabbing; }
	.clip .strip { position: absolute; inset: 0; opacity: 0.55; pointer-events: none; }
	.clip[data-now] .strip { opacity: 1; }
	/* Rings (V1S-554): drawn inside the block on all four sides, in its own rounded shape, so nothing reads clipped.
	   Hover is 1px light grey; picked clips (V1S-556) 1.5px teal over a faint teal tint. Only colour and weight differ. */
	.clip::after { content: ''; position: absolute; inset: 0; z-index: 4; border-radius: inherit; box-shadow: inset 0 0 0 1px transparent; pointer-events: none; transition: box-shadow 90ms ease; }
	.clip:hover::after { box-shadow: inset 0 0 0 1px oklch(.78 .004 70 / .75); }
	.clip[data-picked]::after { box-shadow: inset 0 0 0 1.5px var(--color-teal); background: color-mix(in oklch, var(--color-teal) 13%, transparent); }
	.clip.lifted { z-index: 3; opacity: 0.9; box-shadow: 0 6px 18px rgba(0, 0, 0, 0.55); }
	.num { position: absolute; left: 4px; top: 4px; z-index: 2; border-radius: 2px; background: #000000b8; padding: 0 3px; color: var(--color-ink-2); pointer-events: none; }
	.clip[data-focus] .num { background: var(--color-selected); color: var(--color-teal-ink); }
	/* After a drop or a swap the other clips slide to their new places instead of jumping. */
	.clip.settle { transition: left 180ms cubic-bezier(0.2, 0.7, 0.2, 1), width 180ms cubic-bezier(0.2, 0.7, 0.2, 1); }
	.ghost { position: absolute; top: 0; bottom: 0; border-radius: 4px; background: oklch(.9 .004 70 / .07); pointer-events: none; }
	.mark-cut { position: absolute; top: 0; bottom: 0; z-index: 2; background: #f5b84a40; pointer-events: none; }
	.mark-line { position: absolute; top: 0; bottom: 0; z-index: 2; width: 2px; background: var(--color-amber); pointer-events: none; }
	.edge { position: absolute; top: 0; bottom: 0; z-index: 3; cursor: ew-resize; }
	.edge-in { left: 0; }
	.edge-out { right: 0; }
	.edge::after { content: ''; position: absolute; top: 0; bottom: 0; width: 3px; background: var(--color-ink); opacity: 0; transition: opacity 90ms ease; }
	.edge-in::after { left: 0; }
	.edge-out::after { right: 0; }
	.edge:hover::after { opacity: 1; }
	.drop { position: absolute; top: -3px; bottom: -3px; z-index: 4; width: 2px; margin-left: -1px; background: var(--color-ink); pointer-events: none; }
	/* The frame ruler (V1S-555): a quiet tonal strip that scrubs. Ticks stay inside it; nothing runs down the lanes. */
	.rul { position: relative; height: 18px; overflow: hidden; border-radius: 2px; background: oklch(.135 .002 70); cursor: ew-resize; touch-action: none; }
	.tick { position: absolute; bottom: 0; width: 1px; height: 4px; background: oklch(.34 .003 70); pointer-events: none; }
	.tick.major { height: 8px; background: oklch(.46 .004 70); }
	.fr { position: absolute; top: 1px; color: var(--color-ink-3); font: 9px/1.2 var(--font-mono); letter-spacing: 0.02em; white-space: nowrap; pointer-events: none; }
	/* The playhead's handle in the ruler: an amber tab, pointed at the bottom, over the 2px line. */
	.tab { position: absolute; top: 0; z-index: 6; width: 9px; height: 12px; margin-left: -4.5px; border-radius: 2px 2px 0 0; background: var(--color-amber); clip-path: polygon(0 0, 100% 0, 100% 62%, 50% 100%, 0 62%); pointer-events: none; }
	/* Alt held: every lane scrubs, so every lane shows the scrub cursor. */
	.lanes.alt, .lanes.alt :global(*) { cursor: ew-resize !important; }
	.wav { position: relative; height: 80px; overflow: hidden; border-radius: 2px; background: oklch(.155 .002 70); pointer-events: none; }
	/* What a sound lane is and where it goes, held at the view's left edge. */
	.say { position: absolute; top: 3px; z-index: 2; border-radius: 3px; background: #000000a6; padding: 1px 5px; color: var(--color-ink-3); font: 9.5px/1.3 var(--font-mono); letter-spacing: 0.02em; white-space: nowrap; }
	.part { position: absolute; top: 0; bottom: 0; }
	.played { position: absolute; inset: 0 auto 0 0; overflow: hidden; }
	/* The playhead: 1px, in the timecode's amber, as see-through as its tab (operator 2026-11-28). */
	.head { position: absolute; top: 0; bottom: -2px; z-index: 5; width: 1px; margin-left: -0.5px; background: var(--color-amber); opacity: 0.7; pointer-events: none; }
	@media (prefers-reduced-motion: reduce) { .clip.settle, .clip::after, .edge::after { transition: none; } }
</style>
