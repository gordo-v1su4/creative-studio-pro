<script lang="ts">
	/**
	 * The Cut stage's work area (slice 7): one stage, four steps (ADR 0015). Picture opens, edits, locks and duplicates
	 * the cut (the cut player, drawn in place); Editor lists the copies the Editor made of it; Sound lays sound against
	 * a locked version and builds its mix; Deliver renders and checks it. Which cut and version is open comes from the
	 * Cut outline (cut-view). A cut can be opened, locked, mixed and delivered without leaving the stage.
	 */
	import type { Snippet } from 'svelte';
	import type { Project } from '$lib/domain/schemas';
	import type { WorkspaceTab } from '$lib/domain/stages';
	import { cutsOf } from '$lib/domain/cuts';
	import { cutBar, openCutOf, shownVersion, stepBlocked, stepOfTab, versionRows } from '$lib/domain/cut-stage';
	import SequencePlayer from '$lib/ui/SequencePlayer.svelte';
	import ScorePromptPanel from '$lib/ui/ScorePromptPanel.svelte';
	import SoundStep from './SoundStep.svelte';
	import ExportStep from './ExportStep.svelte';
	import EditorStep from './EditorStep.svelte';
	import CutOutline from './CutOutline.svelte';
	import { cutView } from './cut-view.svelte';
	import { abOther } from './ab-flip';
	import { isEditorCopy } from '$lib/domain/editor-notes';
	import { screenNow } from '$lib/ui/screen-now.svelte';

	let { project, tab = $bindable(), detailsHost = null, onUpdated, onAgent, onManifest, notice = null, score }: {
		project: Project;
		tab: Exclude<WorkspaceTab, 'canvas'>;
		detailsHost?: HTMLElement | null;
		onUpdated: (project: Project) => void;
		/** Show the dock's Agent tab. */
		onAgent?: () => void;
		onManifest?: () => void;
		/** What the last change that opened a cut here did (the first cut to the score). */
		notice?: string | null;
		/** The score line (add a score, tag shots, first cut to score), shown over Picture; moved here from Shots. */
		score?: Snippet;
	} = $props();

	const step = $derived(stepOfTab(tab));
	const cuts = $derived(cutsOf(project.production));
	const cut = $derived(openCutOf(cuts, cutView.cutId));
	// The cut shown by default (the newest changed) is pinned once shown, so a change to another cut (Keep on an Editor's
	// note changes the operator's cut) never swaps the screen to that one.
	$effect(() => { if (cut && cutView.cutId === null) cutView.open(cut.cut_id, cutView.version); });
	/** Built once per change and shared, so the shown version, the blocker and the facts read one snapshot. */
	const rows = $derived(cut ? versionRows(cut) : []);
	const version = $derived(cut ? shownVersion(cut, cutView.version, step, rows) : null);
	const blocked = $derived(cut ? stepBlocked(cut, version, step, rows) : null);
	const facts = $derived(cut && version !== null ? cutBar(cut, version, step, rows) : '');
	let locking = $state(false);
	/** The cut player, so Lock can write its last edit first. */
	let player = $state<ReturnType<typeof SequencePlayer>>();
	let error = $state<string | null>(null);
	let scoring = $state(false);
	/** Below 768px the shell hides its outline: the Cuts key opens the same list over the work area. */
	let phoneCuts = $state(false);
	/** The playhead in program seconds, for what's on screen (Live chat 3). */
	let playTime = $state(0);
	$effect(() => { screenNow.cut = cut ? { cut_id: cut.cut_id, version, time_s: playTime } : null; });
	$effect(() => () => { screenNow.cut = null; });
	$effect(() => { void cutView.cutId; void cutView.version; void tab; phoneCuts = false; });

	/** Lock freezes the current version's picture so sound can be laid against it; unlock opens the next version from it. */
	async function setLocked(lock: boolean) {
		if (!cut) return;
		locking = true; error = null;
		try {
			// An edit still waiting on its half-second save goes in first: Lock freezes what is on screen, and an edit
			// written after it would be refused on the locked cut.
			if (lock && player && !(await player.flushSave())) throw new Error('The last edit did not save, so the cut was not locked');
			const response = await fetch(`/api/projects/${project.project_id}/cuts`, {
				method: 'POST', headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ command: lock ? 'lock_cut' : 'unlock_cut', expected_version: project.version, cut_id: cut.cut_id })
			});
			const result = (await response.json()) as { ok: true; data: Project } | { ok: false; error: { message: string } };
			if (!result.ok) throw new Error(result.error.message);
			onUpdated(result.data);
			// The version on screen follows: the locked one, or the new one being edited.
			cutView.open(cut.cut_id, null);
		} catch (cause) { error = cause instanceof Error ? cause.message : lock ? 'Lock failed' : 'Unlock failed'; }
		finally { locking = false; }
	}

	/** Duplicate cut (#107): copy the version on screen into a new cut, "<name> · copy", and open it. */
	let duplicating = $state(false);
	async function duplicate() {
		if (!cut || version === null) return;
		duplicating = true; error = null;
		try {
			// An edit still waiting on its save goes in first, so the copy is what is on screen.
			if (version === cut.version && !cut.locked && player && !(await player.flushSave())) throw new Error('The last edit did not save, so the cut was not duplicated');
			const before = new Set(cuts.map((item) => item.cut_id));
			const response = await fetch(`/api/projects/${project.project_id}/cuts`, {
				method: 'POST', headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ command: 'duplicate_cut', expected_version: project.version, cut_id: cut.cut_id, version })
			});
			const result = (await response.json()) as { ok: true; data: Project } | { ok: false; error: { message: string } };
			if (!result.ok) throw new Error(result.error.message);
			onUpdated(result.data);
			const copy = cutsOf(result.data.production).find((item) => !before.has(item.cut_id));
			if (copy) cutView.open(copy.cut_id, null);
		} catch (cause) { error = cause instanceof Error ? cause.message : 'Duplicate failed'; }
		finally { duplicating = false; }
	}

	/** A/B (Editor 8): the other side of an Editor's copy, and the flip to it at the playhead's frame. */
	const abTo = $derived(cut ? abOther(cuts, cut, cutView.abCopy) : null);
	async function flipAB() {
		if (!cut) return;
		// An edit still waiting on its save goes in first, so the side flipped back to is what was on screen.
		if (player && !(await player.flushSave())) { error = 'The last edit did not save, so the flip waited'; return; }
		cutView.flip(cuts, cut, playTime, player?.frameRate() ?? 24);
	}

	function intoDock(node: HTMLElement, host: HTMLElement | null) {
		const place = (target: HTMLElement | null) => { if (target && node.parentNode !== target) target.appendChild(node); };
		place(host);
		return { update: place, destroy: () => node.remove() };
	}
</script>

{#snippet abKey()}
	{#if cut && abTo}
		<button type="button" class="tg" aria-pressed={isEditorCopy(cut)} onclick={() => void flipAB()} title={`Flip to ${abTo.name}${isEditorCopy(cut) ? ' (your cut, the version being worked on)' : ' (the Editor’s copy)'} at the same frame`}>A/B</button>
	{/if}
{/snippet}

{#snippet lockKey()}
	{@render abKey()}
	{#if cut && version !== null}
		<button type="button" class="key" onclick={() => void duplicate()} disabled={duplicating || locking} title={`Copy v${version} into a new cut, "${cut.name} · copy", for someone to play with; this one stays as it is`}>{duplicating ? 'Duplicating…' : 'Duplicate'}</button>
	{/if}
	{#if cut && version === cut.version}
		{#if cut.locked}
			<button type="button" class="key" onclick={() => void setLocked(false)} disabled={locking} title={`Start v${cut.version + 1} as a copy of v${cut.version}; v${cut.version} stays as it is, with its sound`}>{locking ? 'Unlocking…' : `Unlock to v${cut.version + 1}`}</button>
			<button type="button" class="key go" onclick={() => (tab = 'sound')}>Sound</button>
		{:else}
			<button type="button" class="key go" onclick={() => void setLocked(true)} disabled={locking} title={`Freeze v${cut.version}'s picture (no trims, ramps, reorders, swaps or drops) so sound can be laid against it`}>{locking ? 'Locking…' : `Lock v${cut.version}`}</button>
		{/if}
	{:else if cut}
		<button type="button" class="key" onclick={() => cutView.open(cut.cut_id, null)} title="The version being worked on">Open v{cut.version}</button>
	{/if}
{/snippet}

<div class="cut-stage">
	<div class="phone-bar"><button type="button" class="tg" aria-pressed={phoneCuts} aria-expanded={phoneCuts} onclick={() => (phoneCuts = !phoneCuts)}><span class="nm">Cuts{cut ? ` · ${cut.name}` : ''}</span></button></div>
	{#if phoneCuts}<div class="phone-cuts"><CutOutline {project} {tab} /></div>{/if}
	{#if score && step === 'picture'}{@render score()}{/if}
	{#if !cut}
		<div class="bar"><h1>Cut</h1></div>
		<div class="none">
			<p class="cp">No cuts yet</p>
			<p class="text">In Shots, click shots to add them to the selection, put them in order, then press Push to cut. The cut opens here, to trim, lock, mix and deliver.</p>
		</div>
	{:else if step === 'editor'}
		<EditorStep {project} {cut} {version} {facts} {onUpdated} onOpenCopy={() => (tab = 'cuts')} ab={abKey} />
	{:else if version === null || blocked}
		<div class="bar">{#if version !== null}<span class="code teal">v{version}</span>{/if}<h1>{cut.name}</h1></div>
		<div class="none">
			<p class="cp">{step === 'sound' ? 'Sound' : 'Deliver'}</p>
			<p class="text">{blocked}</p>
			<div class="row">
				{#if step === 'deliver' && version !== null}<button type="button" class="key go" onclick={() => (tab = 'sound')}>Open Sound</button>{:else}<button type="button" class="key go" onclick={() => { cutView.open(cut.cut_id, null); tab = 'cuts'; }}>Open Picture</button>{/if}
			</div>
		</div>
	{:else if step === 'picture'}
		{#key `${project.project_id}:${cut.cut_id}:${version}`}
			<SequencePlayer bind:this={player} {project} {onUpdated} source={{ kind: 'cut', cutId: cut.cut_id, version: version === cut.version ? undefined : version }} inline lanes="edit" {facts} actions={lockKey} {detailsHost} bind:entry={cutView.entry} bind:time={playTime} startAt={cutView.startAt} onstarted={() => (cutView.startAt = null)} onscore={() => (scoring = true)} />
		{/key}
	{:else if step === 'sound'}
		<SoundStep {project} {cut} {version} {facts} {detailsHost} {onUpdated} {onAgent} />
	{:else}
		<ExportStep {project} {cut} {version} {facts} {detailsHost} {onUpdated} {onManifest} />
	{/if}
	{#if notice && step === 'picture'}<p class="said note" role="status">{notice}</p>{/if}
	{#if error}<p class="said" role="alert">{error}</p>{/if}
	{#if scoring && cut}<div class="score"><ScorePromptPanel projectId={project.project_id} cutId={cut.cut_id} cutName={cut.name} onclose={() => (scoring = false)} /></div>{/if}
</div>

{#if detailsHost && (!cut || step === 'editor' || version === null || blocked)}
	<div class="details" use:intoDock={detailsHost}><p class="cp">Nothing selected</p></div>
{/if}

<style>
	.cut-stage { position: relative; display: flex; height: 100%; min-height: 0; flex-direction: column; color: var(--color-ink-2); font: 12.5px/1.35 var(--font-sans); }
	.bar { display: flex; flex: none; align-items: center; gap: 7px; padding: 10px 14px 6px; }
	h1 { margin: 0; color: var(--color-ink); font-size: 13px; font-weight: 400; white-space: nowrap; }
	.code { color: var(--color-teal); font: 10.5px var(--font-mono); letter-spacing: 0.01em; }
	.none { display: flex; flex-direction: column; gap: 6px; padding: 12px 14px; }
	.none .cp { margin: 0; color: var(--color-ink-3); }
	.text { margin: 0; max-width: 60ch; line-height: 1.5; }
	.row { display: flex; gap: 4px; padding-top: 4px; }
	.said { margin: 0; flex: none; padding: 0 14px 8px; color: #ff7a6b; font: 10.5px var(--font-mono); }
	.said.note { color: var(--color-teal-ink); }
	.score { position: absolute; right: 12px; bottom: 12px; z-index: 30; width: min(560px, calc(100% - 24px)); max-height: calc(100% - 24px); overflow-y: auto; border-radius: 10px; background: var(--color-raised); box-shadow: 0 12px 32px rgb(0 0 0 / 0.6); }
	.phone-bar { display: none; flex: none; padding: 8px 10px 0; }
	/* A long cut name ends in an ellipsis; centred in the key, it would be cut off at both ends. */
	.phone-bar .tg { max-width: 100%; min-width: 0; justify-content: flex-start; }
	.phone-bar .nm { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
	.phone-cuts { position: absolute; inset: 36px 0 0; z-index: 20; overflow-y: auto; background: var(--color-panel); }
	@media (max-width: 767px) { .phone-bar { display: flex; } }
	.details { padding: 12px 14px; }
	.details .cp { margin: 0; color: var(--color-ink-3); }
</style>
