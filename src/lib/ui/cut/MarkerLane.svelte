<script lang="ts">
	/**
	 * Markers on a cut version's timeline (Editor 2, ADR 0015). A thin lane under the frame ruler: one flag per marker,
	 * in its kind's colour, at its frame. A click on the empty lane adds a note there and opens it; a click on a flag
	 * moves the playhead to it and opens it. The open marker's editor (kind, note, state, delete) floats over the page,
	 * so the timeline's scrolling never clips it. While it is mounted the lane also takes the voice's "put a marker
	 * here" (Live chat), which adds at the playhead and is undone by taking the marker off.
	 */
	import { tick } from 'svelte';
	import type { Marker, MarkerKind, MarkerState, Project } from '$lib/domain/schemas';
	import { MARKER_KINDS, MARKER_STATES } from '$lib/domain/schemas';
	import { MARKER_AUTHOR_LABEL, MARKER_KIND_LABEL, MARKER_STATE_LABEL, frameAt, markerSeconds, markersOf } from '$lib/domain/markers';
	import { cutsOf } from '$lib/domain/cuts';
	import { liveSteering } from '$lib/ui/live-steering.svelte';
	import { MARKER_COLOUR, isMissingShotMarker, markerColour, sendMarker, type MarkerCommand } from './marker-client';

	let { project, cutId, version, fps, scale, total, onUpdated, onseek, scrollX = 0 }: {
		project: Project;
		cutId: string;
		version: number;
		/** The cut's frame rate: new markers land on its frames. */
		fps: number;
		/** Pixels per program second, and the program's length, from the timeline. */
		scale: number;
		total: number;
		onUpdated: (project: Project) => void;
		onseek: (seconds: number) => void;
		/** How far the lanes are scrolled, so the hint stays at the view's left edge. */
		scrollX?: number;
	} = $props();

	const cut = $derived(cutsOf(project.production).find((entry) => entry.cut_id === cutId));
	const markers = $derived(cut ? markersOf(cut, version) : []);
	let lane = $state<HTMLDivElement>();
	let openId = $state<string | null>(null);
	let anchor = $state<{ left: number; top: number }>({ left: 0, top: 0 });
	let draft = $state('');
	/** Saves waiting or under way: they go one after another, so each sends the project version the one before left. */
	let pending = $state(0);
	let error = $state<string | null>(null);
	let noteInput = $state<HTMLInputElement>();
	const open = $derived(markers.find((marker) => marker.marker_id === openId) ?? null);
	/** The project the last save left, newer than the prop until the page passes it back down. */
	let latest: Project | null = null;
	let queue: Promise<unknown> = Promise.resolve();
	/** The note last sent for a marker, so Enter then a blur sends it once. */
	let sentNote: { id: string; note: string } | null = null;

	function send(body: MarkerCommand): Promise<boolean> {
		pending += 1;
		const run = queue.then(async () => {
			error = null;
			try {
				const saved = await sendMarker(latest && latest.version > project.version ? latest : project, body);
				latest = saved;
				onUpdated(saved);
				return true;
			} catch (cause) {
				error = cause instanceof Error ? cause.message : 'The marker did not save';
				return false;
			} finally { pending -= 1; }
		});
		queue = run;
		return run;
	}

	/** The editor sits under the flag, kept inside the window. */
	function place(x: number) {
		const box = lane?.getBoundingClientRect();
		if (!box) return;
		const width = Math.min(360, window.innerWidth - 16);
		// Under the lane, or above it when the window has no room below (about 190px tall on a phone).
		const below = box.bottom + 6;
		anchor = { left: Math.max(8, Math.min(window.innerWidth - width - 8, box.left + x - 12)), top: below + 190 > window.innerHeight ? Math.max(8, box.top - 196) : below };
	}

	async function openMarker(marker: Marker, focusNote = false) {
		if (open && open.marker_id !== marker.marker_id) void saveNote();
		openId = marker.marker_id;
		draft = marker.note;
		sentNote = null;
		error = null;
		place(markerSeconds(marker) * scale);
		if (focusNote) { await tick(); noteInput?.focus(); }
	}

	async function laneDown(event: PointerEvent) {
		event.stopPropagation();
		if (event.button !== 0 || !lane || (event.target as HTMLElement).closest('.flag')) return;
		const x = event.clientX - lane.getBoundingClientRect().left;
		const frame = frameAt(Math.min(total, Math.max(0, x / scale)), fps);
		const marker_id = crypto.randomUUID();
		if (await send({ command: 'add_marker', cut_id: cutId, marker_id, version, frame, fps, kind: 'note', note: '' })) {
			await tick();
			const added = markers.find((marker) => marker.marker_id === marker_id);
			if (added) void openMarker(added, true);
		}
	}

	function flagDown(event: PointerEvent, marker: Marker) {
		event.stopPropagation();
		if (event.button !== 0) return;
		onseek(markerSeconds(marker));
		void openMarker(marker);
	}

	/** The note typed and not yet sent, if any (marked as sent). */
	function unsentNote(): string | undefined {
		if (!open) return undefined;
		const note = draft.trim();
		if (note === (sentNote?.id === open.marker_id ? sentNote.note : open.note)) return undefined;
		sentNote = { id: open.marker_id, note };
		return note;
	}

	/** A change to the open marker; a note still being typed goes with it. */
	function edit(patch: { kind?: MarkerKind; state?: MarkerState }) {
		if (!open) return;
		const note = unsentNote();
		void send({ command: 'edit_marker', cut_id: cutId, marker_id: open.marker_id, ...patch, ...(note !== undefined ? { note } : {}) });
	}

	async function saveNote() {
		const note = unsentNote();
		if (open && note !== undefined) await send({ command: 'edit_marker', cut_id: cutId, marker_id: open.marker_id, note });
	}

	async function remove() {
		if (!open) return;
		const id = open.marker_id;
		if (await send({ command: 'remove_marker', cut_id: cutId, marker_id: id })) openId = null;
	}

	async function close() {
		await saveNote();
		openId = null;
	}

	function key(event: KeyboardEvent) {
		if (!open) return;
		if (event.key === 'Escape') { event.preventDefault(); void close(); }
	}

	function outside(event: PointerEvent) {
		if (!open) return;
		const target = event.target as HTMLElement;
		if (target.closest('.mk-editor') || target.closest('.flag')) return;
		void close();
	}

	/** The editor is moved to the page's body so the lanes' scrolling never clips it. */
	function portal(node: HTMLElement) {
		document.body.appendChild(node);
		return { destroy: () => node.remove() };
	}

	const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

	// The voice's "put a marker here" lands here while this cut's lane is on screen.
	$effect(() => liveSteering.provide('marker', async (action) => {
		if (action.cut_id !== cutId) return false;
		if (action.type === 'remove_marker') {
			if (openId === action.marker_id) openId = null;
			return send({ command: 'remove_marker', cut_id: cutId, marker_id: action.marker_id });
		}
		return send({ command: 'add_marker', cut_id: cutId, marker_id: action.marker_id, version: action.version, frame: action.frame, fps: action.fps, kind: action.kind, note: action.note });
	}));
</script>

<svelte:window onkeydown={key} onpointerdown={outside} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div bind:this={lane} class="mkl" onpointerdown={laneDown} title="Click to add a marker here">
	{#if !markers.length}<span class="say" style:left={`${scrollX + 6}px`}>Markers · click to add one</span>{/if}
	{#each markers as marker (marker.marker_id)}
		{@const x = markerSeconds(marker) * scale}
		<button
			type="button"
			class={['flag', marker.author === 'editor' && 'editor', (marker.state === 'denied' || marker.state === 'reverted') && 'shut', marker.marker_id === openId && 'on']}
			style:left={`${x}px`}
			style:--mk={markerColour(marker)}
			title={`${isMissingShotMarker(marker) ? 'Missing shot' : MARKER_KIND_LABEL[marker.kind]} · ${MARKER_AUTHOR_LABEL[marker.author]} · ${clock(markerSeconds(marker))} · frame ${marker.frame}${marker.state === 'open' ? '' : ` · ${MARKER_STATE_LABEL[marker.state].toLowerCase()}`}${marker.note ? ` · ${marker.note}` : ''}`}
			aria-label={`${MARKER_KIND_LABEL[marker.kind]} marker at ${clock(markerSeconds(marker))}${marker.note ? `: ${marker.note}` : ''}`}
			onpointerdown={(event) => flagDown(event, marker)}
		></button>
	{/each}
</div>

{#if open}
	<div class="mk-editor" use:portal style:left={`${anchor.left}px`} style:top={`${anchor.top}px`} role="dialog" aria-label="Marker" tabindex="-1"
		onmousedown={(event) => { if (!(event.target as HTMLElement).closest('input')) event.preventDefault(); }}>
		<div class="row head">
			<span class="dot" style:--mk={markerColour(open)}></span>
			<span class="cp">{MARKER_AUTHOR_LABEL[open.author]}</span>
			<span class="code">{clock(markerSeconds(open))} · f{open.frame}{pending ? ' · saving…' : ''}</span>
			<span class="grow"></span>
			<button type="button" class="tg" onclick={() => void remove()}>Delete</button>
			<button type="button" class="tg" onclick={() => void close()} aria-label="Close">×</button>
		</div>
		<div class="row scroll" role="group" aria-label="Kind">
			{#each MARKER_KINDS as kind (kind)}
				<button type="button" class="tg kind" aria-pressed={open.kind === kind} style:--mk={MARKER_COLOUR[kind]} onclick={() => edit({ kind })}><span class="dot"></span>{MARKER_KIND_LABEL[kind]}</button>
			{/each}
		</div>
		<input bind:this={noteInput} class="note" bind:value={draft} maxlength="400" placeholder="What is here" aria-label="Note"
			onkeydown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void saveNote(); } }} onblur={() => void saveNote()} />
		<div class="row scroll" role="group" aria-label="State">
			{#each MARKER_STATES as state (state)}
				<button type="button" class="tg" aria-pressed={open.state === state} onclick={() => edit({ state })}>{MARKER_STATE_LABEL[state]}</button>
			{/each}
		</div>
		{#if error}<p class="bad" role="alert">{error}</p>{/if}
	</div>
{/if}

<style>
	.mkl { position: relative; height: 14px; border-radius: 2px; background: oklch(.135 .002 70); cursor: copy; touch-action: none; }
	.say { position: absolute; top: 1px; color: var(--color-ink-3); font: 9px/12px var(--font-mono); letter-spacing: 0.02em; white-space: nowrap; pointer-events: none; }
	/* A flag: a small rounded tab in its kind's colour. The Editor's are a tonal fill of it; a denied or reverted one fades. */
	.flag { position: absolute; top: 1px; z-index: 2; width: 8px; height: 12px; margin-left: -4px; border: 0; border-radius: 2px; background: var(--mk); padding: 0; cursor: pointer; }
	.flag.editor { background: color-mix(in oklch, var(--mk) 45%, oklch(.2 .004 70)); box-shadow: inset 0 1px 0 color-mix(in oklch, var(--mk) 80%, transparent); }
	.flag.shut { opacity: 0.35; }
	.flag:hover, .flag.on { box-shadow: 0 0 0 1.5px oklch(.92 .004 70 / .85); }
	.mk-editor { position: fixed; z-index: 80; display: flex; width: min(360px, calc(100vw - 16px)); box-sizing: border-box; flex-direction: column; gap: 6px; border-radius: 8px; background: linear-gradient(oklch(.215 .0036 70), oklch(.185 .0034 70)); box-shadow: inset 0 1px 0 #ffffff12, 0 12px 32px rgb(0 0 0 / .6); padding: 8px; color: var(--color-ink-2); font: 12px/1.35 var(--font-sans); }
	.row { display: flex; min-width: 0; align-items: center; gap: 3px; }
	.row.scroll { overflow-x: auto; scrollbar-width: none; }
	.head { gap: 6px; }
	.grow { flex: 1; }
	.code { color: var(--color-ink-3); font: 10.5px var(--font-mono); white-space: nowrap; }
	.cp { color: var(--color-ink-2); }
	.dot { display: inline-block; width: 7px; height: 7px; flex: none; border-radius: 2px; background: var(--mk); }
	.kind { gap: 5px; }
	.note { box-sizing: border-box; width: 100%; height: 26px; border: 0; border-radius: 5px; background: oklch(.13 .002 70); padding: 0 8px; color: var(--color-ink); font: 12px var(--font-sans); outline: none; }
	.note:focus { background: oklch(.11 .002 70); }
	.bad { margin: 0; color: #ff7a6b; font: 10.5px var(--font-mono); }
</style>
