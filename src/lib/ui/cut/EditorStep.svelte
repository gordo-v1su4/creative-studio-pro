<script lang="ts">
	/**
	 * Cut → Editor (ADR 0015). On the operator's cut: the copies of it the Editor (Gemini) made, each from a locked
	 * version, with its state; "Edit this version" (E5) shows its price first and runs in the background
	 * (`editor-pass.svelte.ts`). The Editor never touches the operator's cut.
	 *
	 * On an Editor's copy (E8): the pass's summary and cost, the missing shots it put in as slates (E6), and its notes
	 * as one-line rows, each answered Keep (into your cut, as its working version), Revert (in the copy only) or Deny,
	 * and undone the same way (domain/editor-notes). A click on a note opens it and puts the playhead there for when
	 * Picture opens. Nothing here renders or prices anything.
	 *
	 * Beside the edit pass, "Ask the council" (R&D, ADR 0019): three models judge the locked version and agree on
	 * notes; their verdict, scores and notes show as a small card, read-only. A note's row opens Picture at its time.
	 */
	import type { Snippet } from 'svelte';
	import type { Cut, Marker, Project } from '$lib/domain/schemas';
	import { cutsOf } from '$lib/domain/cuts';
	import { editorCopiesOf } from '$lib/domain/cut-stage';
	import { editorNotesOf, isEditorCopy, NOTE_ACTION_LABEL, type NoteAction } from '$lib/domain/editor-notes';
	import { MARKER_KIND_LABEL, MARKER_STATE_LABEL, markerSeconds } from '$lib/domain/markers';
	import { isSlateId } from '$lib/domain/slate';
	import { specLine } from '$lib/domain/shot-spec';
	import { ui } from '$lib/ui/app-state.svelte';
	import { cutView } from './cut-view.svelte';
	import { editorPass } from './editor-pass.svelte';
	import { councilRun } from './council-run.svelte';
	import { SEAT_LABEL } from '$lib/domain/council';
	import { MARKER_COLOUR, MARKER_KEY, isMissingShotMarker, markerColour, sendMarker } from './marker-client';

	let { project, cut, version, facts, onUpdated, onOpenCopy, ab }: {
		project: Project;
		cut: Cut;
		/** The locked version an edit pass would watch, or null while nothing is locked. */
		version: number | null;
		facts: string;
		onUpdated: (project: Project) => void;
		/** Open a copy (or the copy on screen) in Picture. */
		onOpenCopy: () => void;
		/** The A/B key (CutStage), drawn in the header. */
		ab?: Snippet;
	} = $props();

	const cuts = $derived(cutsOf(project.production));
	const copyView = $derived(isEditorCopy(cut));

	// --- The operator's cut: its copies and the edit pass.
	const copies = $derived(copyView ? [] : editorCopiesOf(cuts, cut));
	const costOf = (cutId: string) => cuts.find((entry) => entry.cut_id === cutId)?.edit_pass?.usd ?? null;
	const label = $derived(version === null ? '' : `${cut.name} v${String(version).padStart(3, '0')}`);
	const quote = $derived(version === null || copyView ? null : editorPass.quoteFor(project.project_id, cut.cut_id, version));
	const line = $derived(copyView ? null : editorPass.lineFor(project.project_id, cut.cut_id));
	const running = $derived(editorPass.busy());
	$effect(() => { if (version !== null && !copyView) void editorPass.quote(project.project_id, cut.cut_id, version); });
	const priced = $derived(quote && 'usd' in quote ? quote : null);

	// --- The council (R&D): on a locked version of the operator's cut.
	const councilQuote = $derived(version === null || copyView ? null : councilRun.quoteFor(project.project_id, cut.cut_id, version));
	const council = $derived(version === null || copyView ? null : councilRun.stateFor(project.project_id, cut.cut_id, version));
	const seated = $derived(councilQuote && 'seats' in councilQuote ? councilQuote : null);
	$effect(() => { if (version !== null && !copyView) void councilRun.quote(project.project_id, cut.cut_id, version); });
	let question = $state('');
	const councilTitle = $derived(seated
		? `${seated.seats.map((seat) => `${seat.label} (${seat.model}, ${seat.sees})`).join(', ')}${seated.missing.length ? `. Not sitting: ${seated.missing.map((seat) => `${seat.label}, ${seat.why}`).join('; ')}` : ''}. They only leave notes: nothing changes in the cut. About ${seated.price} a run, up to $${seated.budget_usd.toFixed(2)} a day.`
		: 'Asking who sits');
	const sat = $derived(council?.answer ? council.answer.seats.filter((seat) => seat.ok).length : 0);
	function seekCouncil(at_s: number) {
		if (version === null) return;
		cutView.open(cut.cut_id, version);
		cutView.startAt = at_s;
		onOpenCopy();
	}

	// --- An Editor's copy: its pass, missing shots and notes.
	const mine = $derived(copyView ? cuts.find((entry) => entry.cut_id === cut.copied_from?.cut_id) ?? null : null);
	const pass = $derived(copyView ? cut.edit_pass ?? null : null);
	const notes = $derived(copyView ? editorNotesOf(cut) : []);
	const openCount = $derived(notes.filter((note) => note.state === 'open').length);
	const missing = $derived.by(() => {
		if (!copyView) return [];
		return cut.entries.filter((entry) => isSlateId(entry.asset_id)).flatMap((entry) => {
			const card = project.production.cards.find((item) => item.card_id === entry.card_id);
			const spec = card?.fit?.spec;
			return card && spec ? [{ id: entry.entry_id, title: card.title, spec: specLine(spec), length: entry.out_s - entry.in_s }] : [];
		});
	});
	let openNote = $state<string | null>(null);
	let busy = $state<string | null>(null);
	let error = $state<string | null>(null);
	/** The project the last answer left, newer than the prop until the page passes it back down. */
	let latest: Project | null = null;

	const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

	function pick(note: Marker) {
		openNote = openNote === note.marker_id ? null : note.marker_id;
		// No player in this view: the playhead waits here for Picture.
		cutView.startAt = markerSeconds(note);
	}

	async function answer(note: Marker, action: NoteAction) {
		busy = note.marker_id; error = null;
		try {
			const saved = await sendMarker(latest && latest.version > project.version ? latest : project, { command: 'answer_editor_note', cut_id: cut.cut_id, marker_id: note.marker_id, action });
			latest = saved;
			onUpdated(saved);
		} catch (cause) { error = cause instanceof Error ? cause.message : 'That answer did not save'; }
		finally { busy = null; }
	}

	const answerTitle = (note: Marker, action: Exclude<NoteAction, 'undo'>) => {
		if (action === 'keep') return note.change ? `Put this change into ${mine?.name ?? 'your cut'} as its working version (a locked version is unlocked into the next one)` : 'Mark it kept; it changes nothing';
		if (action === 'revert') return 'Take this change back out of the Editor’s copy; your cut stays as it is';
		return 'Dismiss it; the next edit pass on your cut is told not to suggest it again';
	};
	const undoTitle = (note: Marker) =>
		note.state === 'kept' && note.change ? `Take it back out of ${mine?.name ?? 'your cut'} and reopen the note` : note.state === 'reverted' ? 'Put the change back in the copy and reopen the note' : 'Reopen the note';
</script>

<div class="step" role="region" aria-label="Editor">
	<div class="bar">
		{#if copyView}<span class="code teal">v{cut.version}</span>{:else if version !== null}<span class="code teal">v{version}</span>{/if}
		<h1>{cut.name}</h1>
		{#if copyView && cut.copied_from}<span class="code facts" title="The Editor’s copy of {mine?.name ?? 'a cut'} v{cut.copied_from.version}">from {mine?.name ?? 'a cut'} v{cut.copied_from.version}</span>{:else if facts}<span class="code facts" title={facts}>{facts}</span>{/if}
		<span class="grow"></span>
		{@render ab?.()}
		{#if copyView}<button type="button" class="key" onclick={onOpenCopy} title="Play the copy in Picture, at the note last opened here">Picture</button>{/if}
	</div>
	{#if copyView}
		<div class="body copy-view">
			<section class="pinned">
				<div class="hd"><span class="cp">Edit pass</span>{#if pass}<span class="grow"></span><span class="code" title="{pass.model} · {pass.input_tokens} in · {pass.output_tokens} out · {pass.seconds.toFixed(0)}s">${pass.usd.toFixed(2)} · {pass.applied} applied{pass.skipped ? ` · ${pass.skipped} skipped` : ''}</span>{/if}</div>
				{#if pass?.summary}<p class="text summary" title={pass.summary}>{pass.summary}</p>{:else}<p class="text dim">No summary from this pass.</p>{/if}
			</section>
			{#if missing.length}
				<section class="pinned">
					<div class="hd"><span class="cp">Missing shots · {missing.length}</span></div>
					<div class="rows">
						{#each missing as shot (shot.id)}
							<div class="row">
								<span class="ttl">{shot.title}</span>
								<span class="txt" title={shot.spec}>{shot.spec}</span>
								<span class="code len">{shot.length.toFixed(1)}s</span>
								<button type="button" class="key" onclick={() => ui.openStory?.()} title="Stills are made on Story once its spec is approved, with the price shown before Approve. Nothing renders from here.">Still…</button>
							</div>
						{/each}
					</div>
				</section>
			{/if}
			<section class="grow-list">
				<div class="hd"><span class="cp">Notes · {notes.length}{notes.length ? ` · ${openCount} open` : ''}</span><span class="grow"></span><span class="mkey" aria-label="Colour key">{#each MARKER_KEY as item (item.key)}<span class="cp"><span class="dot" style:--mk={MARKER_COLOUR[item.key]}></span>{item.label}</span>{/each}</span></div>
				{#if !notes.length}
					<p class="cp none">No notes on this copy</p>
				{:else}
					<div class="rows scroll" role="list">
						{#each notes as note (note.marker_id)}
							<div class={['note', openNote === note.marker_id && 'on', note.state !== 'open' && 'answered']} role="listitem">
								<div class="row">
									<button type="button" class="hit" onclick={() => pick(note)} aria-expanded={openNote === note.marker_id} title={note.note}>
										<span class="dot" style:--mk={markerColour(note)}></span>
										<span class="code tc">{clock(markerSeconds(note))}<span class="fr"> · f{note.frame}</span></span>
										<span class="cp kind">{isMissingShotMarker(note) ? 'Missing' : MARKER_KIND_LABEL[note.kind]}</span>
										<span class="txt">{note.note || '—'}</span>
									</button>
									<span class="acts">
										{#if note.state === 'open'}
											<button type="button" class="key" disabled={busy !== null} onclick={() => void answer(note, 'keep')} title={answerTitle(note, 'keep')}>{NOTE_ACTION_LABEL.keep}</button>
											{#if note.change}<button type="button" class="key" disabled={busy !== null} onclick={() => void answer(note, 'revert')} title={answerTitle(note, 'revert')}>{NOTE_ACTION_LABEL.revert}</button>{/if}
											<button type="button" class="key" disabled={busy !== null} onclick={() => void answer(note, 'deny')} title={answerTitle(note, 'deny')}>{NOTE_ACTION_LABEL.deny}</button>
										{:else}
											<span class="cp state">{MARKER_STATE_LABEL[note.state]}</span>
											<button type="button" class="tg" disabled={busy !== null} onclick={() => void answer(note, 'undo')} title={undoTitle(note)}>Undo</button>
										{/if}
									</span>
								</div>
								{#if openNote === note.marker_id}<p class="full">{note.note || 'No text on this note.'}</p>{/if}
							</div>
						{/each}
					</div>
				{/if}
				{#if error}<p class="bad" role="alert">{error}</p>{/if}
			</section>
		</div>
	{:else}
		<div class="body">
			{#if version !== null}
				<section>
					<div class="hd"><span class="cp">Edit pass</span></div>
					<div class="run">
						<button type="button" class="key go" disabled={running || !priced?.available} onclick={() => void editorPass.run(project, cut.cut_id, version, label)}
							title={priced ? `Gemini (${priced.model}) watches ${label}, sound included, and makes its own copy with its notes as markers. Your cut stays as it is. Nothing renders.` : 'Asking for the price'}>
							Edit v{version}{priced ? ` · ${priced.price}` : ''}
						</button>
						{#if priced}<span class="code" title="What edit passes have cost today">today ${priced.today_usd.toFixed(2)}</span>{/if}
					</div>
					<div class="run council-ask">
						<input class="ask" type="text" maxlength="1000" bind:value={question} placeholder="Ask the council something (optional)" aria-label="Question for the council" />
						<button type="button" class="key" disabled={councilRun.busy() || !seated?.available} onclick={() => void councilRun.run(project.project_id, cut.cut_id, version, label, question)} title={councilTitle}>
							{council?.state === 'doing' ? 'Council sitting…' : 'Ask the council'}
						</button>
						{#if seated}<span class="code" title="The council's spend today, of its daily budget (Settings)">${seated.today_usd.toFixed(2)} of ${seated.budget_usd.toFixed(2)}</span>{/if}
					</div>
					{#if councilQuote && 'error' in councilQuote}<p class="text dim">{councilQuote.error}</p>{:else if seated && !seated.available}<p class="text dim">{seated.today_usd >= seated.budget_usd ? `Today's council budget ($${seated.budget_usd.toFixed(2)}) is spent.` : 'The council is off: GEMINI_API_KEY is not set.'}</p>{/if}
					{#if council?.state === 'failed'}<p class="bad" role="alert">{council.error}</p>{/if}
					{#if council?.answer}
						{@const answer = council.answer}
						<div class="council" role="status">
							<p class="verdict">{answer.verdict}</p>
							<p class="seats">
								{#each answer.seats as seat (seat.seat)}
									<span class={['code', !seat.ok && 'off']} title={seat.error ?? seat.model}>{SEAT_LABEL[seat.seat]} {seat.ok ? `${seat.score_round1 ?? '–'}${seat.score_round2 !== null ? ` → ${seat.score_round2}` : ''}` : 'off'}</span>
								{/each}
								<span class="code dimmer">{answer.rounds} round{answer.rounds === 1 ? '' : 's'} · ${answer.usd.toFixed(2)}</span>
							</p>
							{#each answer.differ as line (line)}<p class="text dim differ">Differ: {line}</p>{/each}
							{#if answer.notes.length}
								<div class="rows">
									{#each answer.notes as note (note.id)}
										<button type="button" class="hit crow" onclick={() => seekCouncil(note.at_s)} title="{note.note} · {note.members.map((m) => SEAT_LABEL[m]).join(', ')} · open in Picture here">
											<span class="code tc">{clock(note.at_s)}</span>
											<span class="code ccode">{note.code}</span>
											<span class={['code', 'agree', note.agree >= sat && 'all']}>{note.agree} of {sat}</span>
											<span class="txt">{note.note}</span>
										</button>
									{/each}
								</div>
							{/if}
						</div>
					{/if}
					{#if quote && 'error' in quote}<p class="text dim">{quote.error}</p>{:else if priced && !priced.available}<p class="text dim">The Editor is off: GEMINI_API_KEY is not set.</p>{/if}
					{#if line}
						<p class="line {line.state}" role="status">
							<span class="txt">{line.text}</span>
							{#if line.state === 'done' && line.copyId}<button type="button" class="key" onclick={() => { cutView.open(line.copyId!, null); onOpenCopy(); }}>Open</button>{/if}
						</p>
					{/if}
				</section>
			{/if}
			<section>
				<div class="hd"><span class="cp">Editor's copies · {copies.length}</span></div>
				{#if copies.length === 0}
					<p class="cp none">No edit passes yet</p>
					<p class="text">The Editor watches a locked version of this cut, sound included, and makes its own copy with its notes pinned as markers. Your cut stays as it is. Its copies show here.</p>
					{#if version === null}<p class="text dim">Nothing of {cut.name} is locked yet. Lock v{cut.version} in Picture first.</p>{/if}
				{:else}
					{#each copies as copy (copy.cutId)}
						<button type="button" class="copy" onclick={() => { cutView.open(copy.cutId, null); onOpenCopy(); }} title="Open {copy.name} in Picture">
							<span class="name">{copy.name}</span><span class="code">from v{copy.from}</span><span class="cp state">{copy.state}</span>{#if costOf(copy.cutId) !== null}<span class="code cost">${costOf(copy.cutId)!.toFixed(2)}</span>{/if}<span class="code len">{copy.length.toFixed(1)}s</span>
						</button>
					{/each}
				{/if}
			</section>
		</div>
	{/if}
</div>

<style>
	.step { display: flex; height: 100%; min-height: 0; flex-direction: column; color: var(--color-ink-2); font: 12.5px/1.35 var(--font-sans); }
	.bar { display: flex; flex: none; align-items: center; gap: 7px; padding: 10px 14px 6px; }
	h1 { margin: 0; min-width: 0; flex: none; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink); font-size: 13px; font-weight: 400; }
	.grow { flex: 1; }
	.code { color: var(--color-ink-3); font: 10.5px var(--font-mono); letter-spacing: 0.01em; white-space: nowrap; }
	.code.teal { color: var(--color-teal); }
	.facts { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
	.body { min-height: 0; flex: 1; overflow-y: auto; padding-bottom: 12px; }
	section { display: flex; min-width: 0; flex-direction: column; gap: 4px; padding: 12px 14px 0; }
	.hd { display: flex; min-height: 22px; align-items: center; gap: 8px; }
	.hd .cp, .none { margin: 0; color: var(--color-ink-3); }
	.text { margin: 0; max-width: 74ch; line-height: 1.5; }
	.text.dim { color: var(--color-ink-3); }
	/* A copy: name, the version it was made from, its state, its length; one line, rows by tone, no fill until hover. */
	.copy { display: flex; height: 24px; min-width: 0; align-items: center; gap: 10px; overflow: hidden; margin: 0 -8px; border: 0; border-radius: 5px; background: none; padding: 0 8px; color: var(--color-ink-2); font: 12.5px var(--font-sans); text-align: left; white-space: nowrap; cursor: pointer; }
	.copy:hover { background: var(--color-raised); color: var(--color-ink); }
	.copy:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; }
	.copy .name { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink); }
	.copy .state { flex: none; color: var(--color-ink-3); }
	.copy .len { width: 44px; flex: none; text-align: right; }
	.copy .cost { flex: none; }
	/* The pass: one key that hugs its label (price on it), today's spend beside it, the activity line under. */
	.run { display: flex; min-width: 0; align-items: center; gap: 10px; }
	.run .key { flex: none; white-space: nowrap; }
	.line { display: flex; min-width: 0; align-items: center; gap: 8px; margin: 2px 0 0; color: var(--color-ink-2); }
	.line .txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.line.doing .txt { color: var(--color-teal); }
	.line.failed .txt { color: var(--color-ink); white-space: normal; }

	/* The council: the ask on one line; its card is plain text on the graphite, no box, rows like the notes'. */
	.council-ask { margin-top: 6px; }
	.ask { min-width: 0; flex: 1; max-width: 46ch; height: 24px; border: 0; border-radius: 5px; background: var(--color-raised); padding: 0 8px; color: var(--color-ink); font: 12.5px var(--font-sans); }
	.ask::placeholder { color: var(--color-ink-3); }
	.ask:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; }
	.council { display: flex; min-width: 0; flex-direction: column; gap: 4px; margin-top: 8px; animation: rise 0.24s ease-out; }
	.verdict { margin: 0; max-width: 74ch; color: var(--color-ink); line-height: 1.5; }
	.seats { display: flex; min-width: 0; flex-wrap: wrap; gap: 4px 12px; margin: 0; }
	.seats .off, .dimmer { color: var(--color-ink-3); opacity: 0.7; }
	.differ { font-size: 11.5px; }
	.crow { height: 26px; margin: 0 -8px; border-radius: 5px; padding: 0 8px; white-space: nowrap; }
	.crow:hover { background: var(--color-raised); }
	.crow .tc { width: 40px; }
	.ccode { width: 72px; flex: none; overflow: hidden; text-overflow: ellipsis; }
	.agree { width: 40px; flex: none; }
	.agree.all { color: var(--color-teal); }
	@keyframes rise { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: none; } }
	@media (prefers-reduced-motion: reduce) { .council { animation: none; } }

	/* An Editor's copy: the pass and missing shots stay put; the notes take the rest and scroll inside themselves. */
	.copy-view { display: flex; flex-direction: column; overflow: hidden; padding-bottom: 0; }
	.copy-view .pinned { flex: none; }
	.summary { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; }
	.grow-list { min-height: 0; flex: 1; padding-bottom: 12px; }
	.rows { display: flex; min-width: 0; flex-direction: column; gap: 1px; }
	.rows.scroll { min-height: 0; overflow-y: auto; margin: 0 -8px; padding: 0 8px; }
	/* One row: frame, kind, the note (ellipsis), then its answers in a fixed-width end so nothing shifts on click. */
	.row { display: flex; height: 26px; min-width: 0; flex: none; align-items: center; gap: 8px; white-space: nowrap; }
	.note { border-radius: 5px; margin: 0 -8px; padding: 0 8px; }
	.note:hover, .note.on { background: var(--color-raised); }
	.note.answered .txt, .note.answered .kind { color: var(--color-ink-3); }
	.hit { display: flex; height: 100%; min-width: 0; flex: 1; align-items: center; gap: 8px; border: 0; background: none; padding: 0; color: var(--color-ink-2); font: 12.5px var(--font-sans); text-align: left; cursor: pointer; }
	.hit:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; border-radius: 4px; }
	.dot { display: inline-block; width: 7px; height: 7px; flex: none; border-radius: 2px; background: var(--mk); }
	.tc { width: 92px; flex: none; overflow: hidden; }
	/* The colour key: one line, scrolls sideways inside itself on a phone rather than wrapping. */
	.mkey { display: flex; min-width: 0; align-items: center; gap: 12px; overflow-x: auto; scrollbar-width: none; white-space: nowrap; }
	.mkey .cp { display: inline-flex; flex: none; align-items: center; gap: 5px; color: var(--color-ink-3); }
	.kind { width: 82px; flex: none; overflow: hidden; color: var(--color-ink-3); }
	.txt { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink); }
	.ttl { min-width: 0; max-width: 30%; flex: none; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink); }
	.row .txt + .len { width: 40px; flex: none; text-align: right; }
	.acts { display: flex; width: 172px; flex: none; align-items: center; justify-content: flex-end; gap: 3px; }
	.acts .state { color: var(--color-ink-3); padding-right: 4px; }
	.full { margin: 0; padding: 0 0 8px 15px; max-width: 74ch; color: var(--color-ink); line-height: 1.5; white-space: normal; overflow-wrap: anywhere; }
	.bad { margin: 4px 0 0; color: #ff7a6b; font: 10.5px var(--font-mono); }
	@media (max-width: 767px) {
		.kind, .fr { display: none; }
		.tc { width: 34px; }
		/* Phone keys are 36px touch targets: the rows grow to hold them, so rows never overlap. */
		.row { height: 38px; }
		.acts { width: auto; }
		.ttl { max-width: 40%; }
	}
</style>
