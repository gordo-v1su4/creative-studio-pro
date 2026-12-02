<script lang="ts">
	/**
	 * The left half of the bottom band (Shots look 8, GitHub #54): the selected shot's takes as 16:9 frames.
	 * Clicking a take watches it (the shot shows it; nothing is saved). The take being watched is at full strength,
	 * the others dim; the pick carries a small PICK. "Make pick" shows on a take that is not the pick while it is
	 * hovered or focused (round four: on the take itself, never a button that comes and goes), and P picks the watched one.
	 */
	import type { Take } from '$lib/domain/takes';
	import type { ShotCardFacts } from '$lib/domain/shot-card';
	import { referenceImageUrl } from '$lib/media/reference-images';
	import { posterUrl } from '$lib/media/gpu/clipBanks';

	let { facts, takes, watchedId, busy = false, notFiled = new Set<string>(), onwatch, onpick }: {
		facts: ShotCardFacts | null;
		takes: Take[];
		/** The take being watched: the one clicked, else the pick. */
		watchedId: string;
		busy?: boolean;
		/** ADR 0013 (#71): Higgsfield takes not yet in the show's Higgsfield project. */
		notFiled?: Set<string>;
		onwatch: (takeId: string) => void;
		onpick: (takeId: string) => void;
	} = $props();

	const still = (take: Take) => (take.kind === 'video' ? (posterUrl(take.url, take.in_s ?? 0) ?? '') : referenceImageUrl(take.url, 'small'));
	const seconds = (take: Take | undefined) => {
		if (!take) return '';
		const out = take.out_s ?? take.duration_s;
		if (out === undefined) return '';
		const s = Math.max(0, out - (take.in_s ?? 0));
		return s >= 10 ? `${Math.round(s)}s` : `${Math.round(s * 10) / 10}s`;
	};
	const short = (label: string) => label.replace(/^Take /, 'T');
</script>

<section class="half" aria-label="Takes of the selected shot">
	<header class="head">
		<span class="cp">Takes</span>
		{#if facts}<span class="code">{facts.code}</span>{/if}
		{#if facts && facts.takes.length > 1}<span class="cp count">{facts.takes.length}</span>{/if}
	</header>
	<div class="row">
		{#if !facts}
			<span class="cp hint">Select a shot to see its takes</span>
		{:else if facts.takes.length === 0}
			<span class="cp hint">No take yet</span>
		{:else}
			{#each facts.takes as mark (mark.id)}
				{@const take = takes.find((item) => item.asset_id === mark.id)}
				<div class="slot">
				<button type="button" class="take" class:watched={mark.id === watchedId} class:excluded={mark.excluded}
					aria-pressed={mark.id === watchedId}
					title={`${mark.name}${mark.pick ? ' · the pick' : mark.excluded ? ' · excluded' : ''}${mark.file ? ` · ${mark.file}` : ''}${notFiled.has(mark.id) ? ' · not filed in the Higgsfield project yet' : ''}`}
					onclick={() => onwatch(mark.id)}>
					<span class="frame">
						{#if take && still(take)}<img src={still(take)} alt="" loading="lazy" decoding="async" draggable="false" />{/if}
						{#if notFiled.has(mark.id)}<i class="nf" aria-label="not filed in the Higgsfield project yet"></i>{/if}
					</span>
					<span class="cap">
						<span class="v">{short(mark.label)}</span>
						{#if mark.pick}<span class="pk">Pick</span>{/if}
						<span class="len">{seconds(take)}</span>
					</span>
				</button>
				{#if !mark.pick && !mark.excluded}<button type="button" class="key mk" disabled={busy} onclick={() => onpick(mark.id)} title={`Make ${mark.name} the pick (P on the watched take)`}>Make pick</button>{/if}
				</div>
			{/each}
		{/if}
	</div>
</section>

<style>
	.half { display: flex; min-width: 0; flex-direction: column; gap: var(--band-gap, 6px); }
	.head { display: flex; height: 20px; min-width: 0; align-items: center; gap: 8px; white-space: nowrap; }
	.head .cp { color: var(--color-ink-2); }
	.head .count { color: var(--color-ink-3); }
	.code { overflow: hidden; text-overflow: ellipsis; color: var(--color-ink-3); font: 10.5px var(--font-mono); letter-spacing: 0.01em; }
	.row { display: flex; min-width: 0; height: var(--take-h, 92px); align-items: stretch; gap: 6px; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
	.hint { align-self: center; color: var(--color-ink-3); }
	.slot { position: relative; height: 100%; flex: none; }
	.mk { position: absolute; top: 6px; left: 6px; opacity: 0; pointer-events: none; transition: opacity 110ms ease-out; }
	.slot:hover .mk, .slot:focus-within .mk { opacity: 1; pointer-events: auto; }
	@media (pointer: coarse) { .take.watched + .mk { opacity: 1; pointer-events: auto; } }
	.take { display: flex; height: 100%; flex: none; flex-direction: column; gap: 4px; border: 0; border-radius: 6px; background: none; padding: 0; cursor: pointer; opacity: 0.5; transition: opacity 140ms ease-out; }
	.take:hover { opacity: 0.8; }
	.take.watched { opacity: 1; }
	.frame { position: relative; height: calc(var(--take-h, 92px) - 18px); flex: none; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 5px; background: var(--color-control); }
	.frame img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
	.cap { display: flex; width: 0; min-width: 100%; overflow: hidden; height: 14px; flex: none; align-items: center; gap: 6px; padding: 0 1px; font: 10px/14px var(--font-mono); letter-spacing: 0.02em; color: var(--color-ink-2); white-space: nowrap; }
	.take.watched .v { color: var(--color-ink); }
	.pk { color: var(--color-teal-ink); font-size: 9px; letter-spacing: 0.11em; text-transform: uppercase; }
	.nf { position: absolute; top: 5px; right: 5px; width: 4px; height: 4px; border-radius: 1px; background: var(--color-ink-3); }
	.len { margin-left: auto; color: var(--color-ink-3); }
	/* An excluded take stays set apart from an ordinary dimmed one, watched or not: its picture faint, its version struck. */
	.take.excluded .frame img { opacity: 0.25; }
	.take.excluded .v { text-decoration: line-through; }
	.take:focus-visible { outline: 2px solid var(--color-teal); outline-offset: 2px; }
</style>
