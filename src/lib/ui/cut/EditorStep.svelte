<script lang="ts">
	/**
	 * Cut → Editor (ADR 0015): the copies of this cut the Editor (Gemini) made, each from a locked version, with its
	 * state. The Editor never touches the operator's cut; its edit pass makes its own copy with its notes pinned as
	 * markers. "Edit this version" (E5) shows its price first and runs in the background (`editor-pass.svelte.ts`).
	 */
	import type { Cut, Project } from '$lib/domain/schemas';
	import { cutsOf } from '$lib/domain/cuts';
	import { editorCopiesOf } from '$lib/domain/cut-stage';
	import { cutView } from './cut-view.svelte';
	import { editorPass } from './editor-pass.svelte';

	let { project, cut, version, facts, onOpenCopy }: {
		project: Project;
		cut: Cut;
		/** The locked version an edit pass would watch, or null while nothing is locked. */
		version: number | null;
		facts: string;
		/** Open a copy in Picture. */
		onOpenCopy: () => void;
	} = $props();

	const copies = $derived(editorCopiesOf(cutsOf(project.production), cut));
	const costOf = (cutId: string) => cutsOf(project.production).find((entry) => entry.cut_id === cutId)?.edit_pass?.usd ?? null;
	const label = $derived(version === null ? '' : `${cut.name} v${String(version).padStart(3, '0')}`);
	const quote = $derived(version === null ? null : editorPass.quoteFor(project.project_id, cut.cut_id, version));
	const line = $derived(editorPass.lineFor(project.project_id, cut.cut_id));
	const running = $derived(editorPass.busy());
	$effect(() => { if (version !== null) void editorPass.quote(project.project_id, cut.cut_id, version); });
	const priced = $derived(quote && 'usd' in quote ? quote : null);
</script>

<div class="step" role="region" aria-label="Editor">
	<div class="bar">
		{#if version !== null}<span class="code teal">v{version}</span>{/if}
		<h1>{cut.name}</h1>
		{#if facts}<span class="code facts" title={facts}>{facts}</span>{/if}
	</div>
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
</div>

<style>
	.step { display: flex; height: 100%; min-height: 0; flex-direction: column; color: var(--color-ink-2); font: 12.5px/1.35 var(--font-sans); }
	.bar { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 2px 7px; padding: 10px 14px 6px; }
	h1 { margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink); font-size: 13px; font-weight: 400; }
	.code { color: var(--color-ink-3); font: 10.5px var(--font-mono); letter-spacing: 0.01em; white-space: nowrap; }
	.code.teal { color: var(--color-teal); }
	.facts { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
	.body { min-height: 0; flex: 1; overflow-y: auto; padding-bottom: 12px; }
	section { display: flex; min-width: 0; flex-direction: column; gap: 4px; padding: 12px 14px 0; }
	.hd { display: flex; min-height: 22px; align-items: center; }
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
</style>
