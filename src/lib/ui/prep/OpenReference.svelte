<script lang="ts">
	/**
	 * An open reference (Prep look 4, GitHub #59 / V1S-537): its card grown in place to a block of about four columns
	 * and three rows, with the next cards around it. On the left the sheet whole in a 16:9 frame it fills, its version
	 * strip under it, then its code and name; on the right, 16px from the picture, its details and a quiet "Remove
	 * reference…" that says what it removes before it does. Hovering a version (or showing it) gives "Use this" and
	 * "Set aside"; a set-aside one is dimmed and kept, and "Restore" brings it back. "+" adds a version, used only on
	 * "Use this". ← → step through the versions. On a phone it takes the full width and stacks.
	 */
	import type { PrepEntry, PrepState } from '$lib/domain/prep';
	import type { CardFacts } from '$lib/domain/prep-cards';
	import { referenceImageUrl } from '$lib/media/reference-images';
	import { notesOf } from '$lib/domain/prep';
	import { openVersions } from '$lib/domain/prep-cards';

	type Version = { id: string; name?: string; url: string; made_at: string; outside: boolean; current: boolean; removed?: boolean };
	let { entry, prep, versions, facts, span, rows, pictureWidth, stacked, busy, onclose, onuse, onaside, onupload, onwork, onremove, onzoom }: {
		entry: PrepEntry;
		prep: PrepState;
		versions: Version[];
		facts: CardFacts;
		/** The columns and rows the block spans; rows are measured so the cards beside it pack tight. */
		span: number;
		rows: number;
		/** The picture's width: its columns' width, or less so the whole block fits the grid's height. */
		pictureWidth: number;
		/** A narrow grid: the block takes the full width and stacks picture, versions, then details. */
		stacked: boolean;
		/** What the reference is busy with, when a request is out. */
		busy?: string;
		onclose: () => void;
		onuse: (versionId: string) => void;
		onaside: (versionId: string, aside: boolean) => void;
		onupload: (files: File[]) => void;
		/** The sheet page (making a sheet, a change of clothes, a new look from a prompt). */
		onwork: () => void;
		onremove: () => void;
		onzoom: (src: string, alt: string) => void;
	} = $props();

	const tiles = $derived(openVersions(versions, facts.url));
	/** The version being looked at; the one in use until another is shown. */
	let shownId = $state<string | null>(null);
	const shown = $derived(tiles.find((tile) => tile.id === shownId) ?? tiles.find((tile) => tile.current) ?? tiles[0] ?? null);
	let confirming = $state(false);
	let adding = $state(false);
	let file = $state<HTMLInputElement>();
	const who = $derived(prep.spec?.description || (prep.spec ? notesOf(prep.spec) : ''));
	const scenes = $derived(entry.scenes.map((scene) => scene.title));
	const linked = $derived(!!entry.reference_page_id);

	/** ← → step through the versions while the block is open (not while typing). */
	function step(event: KeyboardEvent) {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		const target = event.target as HTMLElement | null;
		if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.closest('nav'))) return;
		if (event.metaKey || event.ctrlKey || event.altKey || tiles.length < 2 || !shown) return;
		event.preventDefault();
		const at = tiles.indexOf(shown);
		shownId = tiles[(at + (event.key === 'ArrowRight' ? 1 : tiles.length - 1)) % tiles.length].id;
	}
	const inside = (event: MouseEvent) => !!(event.target as Element | null)?.closest('button, input, .vt, .menu');
</script>

<svelte:window onkeydown={step} onclick={(event) => { if (adding && !(event.target as Element | null)?.closest('.add-wrap')) adding = false; }} />

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<section
	class={['open', stacked && 'stacked']}
	data-ref={entry.key}
	data-status={facts.status}
	tabindex="-1"
	aria-label={`${facts.code}, ${facts.name}, open`}
	style:--span={span}
	style:--rows={rows}
	style:--pw={stacked ? undefined : `${pictureWidth}px`}
	ondblclick={(event) => { if (!inside(event)) onclose(); }}
>
	<div class="left">
		<button type="button" class="frame" aria-label={`Show ${facts.name}'s sheet big`} disabled={!shown} onclick={() => shown && onzoom(shown.url, `${facts.name}, ${shown.label}`)}>
			{#if shown}
				<img src={referenceImageUrl(shown.url)} alt="" draggable="false" decoding="async" />
			{:else}
				<span class="none cp">Needs a sheet</span>
			{/if}
		</button>
		<div class="strip" role="list" aria-label="Versions">
			{#each tiles as tile (tile.id)}
				<div class={['vt', tile === shown && 'shown', tile.removed && 'aside']} role="listitem">
					<button type="button" class="pick" aria-label={`Show ${tile.label}`} aria-pressed={tile === shown} onclick={() => (shownId = tile.id)}>
						<img src={referenceImageUrl(tile.url, 'small')} alt="" draggable="false" loading="lazy" />
						<span class="no">{tile.label}{tile.removed ? ' · set aside' : ''}</span>
						{#if tile.current}<span class="use">In use</span>{/if}
					</button>
					{#if tile.saved}
						<div class="act">
							{#if tile.removed}
								<button type="button" disabled={!!busy || !!prep.job} onclick={() => onaside(tile.id, false)}>Restore</button>
							{:else}
								{#if !tile.current}<button type="button" disabled={!!busy || !!prep.job} onclick={() => onuse(tile.id)}>Use this</button>{/if}
								<button type="button" disabled={!!busy || !!prep.job} onclick={() => onaside(tile.id, true)}>Set aside</button>
							{/if}
						</div>
					{/if}
				</div>
			{/each}
			<div class="add-wrap">
				<button type="button" class="vt add" aria-label="New version" aria-expanded={adding} title="New version" onclick={() => (adding = !adding)}>
					<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
				</button>
			</div>
		</div>
		{#if adding}
			<div class="menu" role="menu">
				<p class="h cp">New version of {entry.name}</p>
				<button type="button" class="it" role="menuitem" onclick={() => { adding = false; file?.click(); }}>Upload a picture…</button>
				<button type="button" class="it" role="menuitem" onclick={() => { adding = false; onwork(); }}>Change of clothes…</button>
				<button type="button" class="it" role="menuitem" onclick={() => { adding = false; onwork(); }}>New look from a prompt…</button>
				<p class="note">It lands beside the others and is used only on "Use this".</p>
			</div>
		{/if}
		<input bind:this={file} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onchange={(event) => { const files = [...(event.currentTarget.files ?? [])]; event.currentTarget.value = ''; if (files.length) onupload(files); }} />
		<div class="meta">
			<p class="l1" title={facts.code}>{facts.code}</p>
			<p class="l2" title={facts.name}>{facts.name}</p>
			<p class="l3 cp">{busy ?? facts.line}</p>
		</div>
	</div>
	<div class="det">
		<dl>
			<dt class="cp">Code</dt><dd class="mono">{facts.code}</dd>
			{#if entry.role}<dt class="cp">Role</dt><dd>{entry.role}</dd>{/if}
			{#if who}<dt class="cp">Who / what</dt><dd class="who">{who}</dd>{/if}
			<dt class="cp">Used in</dt>
			<dd>{scenes.length} {scenes.length === 1 ? 'scene' : 'scenes'}{#if scenes.length}<span class="dim">: {scenes.slice(0, 4).join(', ')}{scenes.length > 4 ? '…' : ''}</span>{/if}</dd>
		</dl>
		<p class="work"><button type="button" class="tg" onclick={onwork}>{facts.url ? 'Sheet page' : 'Make the sheet'} →</button></p>
		<div class="rm">
			{#if confirming}
				<p class="warn">Removes {entry.name} from {linked ? "Notion's References and from " : ''}Prep. The sheets stay in Review Room.</p>
				<p><button type="button" class="yes" disabled={!!busy} onclick={() => { confirming = false; onremove(); }}>Remove</button><button type="button" class="no-btn" onclick={() => (confirming = false)}>Keep</button></p>
			{:else}
				<button type="button" class="ask" disabled={!!busy} onclick={() => (confirming = true)}>Remove reference…</button>
			{/if}
		</div>
	</div>
</section>

<style>
	/* Like a selected card (Approval fix 2, #85 / V1S-563): lit at the top left, darkening to the bottom-right corner. */
	.open { position: relative; grid-column: span var(--span); grid-row: span var(--rows); display: grid; grid-template-columns: var(--pw) minmax(180px, 300px); gap: 16px; align-items: start; min-width: 0; border-radius: 8px; padding: 6px; background: linear-gradient(135deg, oklch(.265 .0044 70), oklch(.235 .004 70) 45%, oklch(.165 .0034 70)); outline: none; }
	.open.stacked { grid-column: 1 / -1; grid-row: auto; grid-template-columns: minmax(0, 1fr); }
	.left { position: relative; display: flex; min-width: 0; flex-direction: column; gap: 6px; }
	/* The open sheet keeps 16:9 at any width and fills its frame; the frame is only as wide as fits the screen. */
	.frame { position: relative; display: flex; width: 100%; aspect-ratio: 16 / 9; align-items: center; justify-content: center; overflow: hidden; border: 0; border-radius: 5px; padding: 0; background: var(--color-raised); cursor: zoom-in; }
	.frame:disabled { cursor: default; }
	.frame img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
	.none { color: var(--color-ink-3); }
	.strip { display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; min-width: 0; }
	.vt { position: relative; flex: 0 0 112px; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 4px; background: var(--color-raised); opacity: .55; transition: opacity 140ms ease-out; }
	.vt.shown, .vt:hover { opacity: 1; }
	.vt.aside { opacity: .22; }
	.vt.aside:hover, .vt.aside.shown { opacity: .6; }
	.pick { position: absolute; inset: 0; border: 0; padding: 0; background: none; cursor: pointer; }
	.pick img { width: 100%; height: 100%; object-fit: cover; }
	.no { position: absolute; left: 4px; bottom: 2px; color: #fffd; font: 9.5px var(--font-mono); text-shadow: 0 1px 2px #000; white-space: nowrap; }
	.use { position: absolute; right: 4px; top: 2px; color: var(--color-teal); font: 9px var(--font-mono); letter-spacing: .1em; text-transform: uppercase; text-shadow: 0 1px 2px #000; }
	/* Stacked at the tile's right edge, so both fit a 112px tile beside its number. */
	.act { position: absolute; top: 0; right: 0; bottom: 0; display: none; flex-direction: column; align-items: flex-end; justify-content: flex-end; gap: 2px; padding: 3px; }
	.vt:hover .pick::after, .vt.shown .pick::after { content: ""; position: absolute; inset: 0; background: linear-gradient(90deg, transparent 45%, #0009); }
	.vt:hover .act, .vt.shown .act, .vt:focus-within .act { display: flex; }
	.act button { height: 16px; flex: none; border: 0; border-radius: 3px; padding: 0 4px; background: #000a; color: #fff; font: 9px var(--font-mono); letter-spacing: .08em; text-transform: uppercase; white-space: nowrap; cursor: pointer; }
	.act button:hover:not(:disabled) { background: var(--color-control); color: var(--color-ink); }
	.act button:disabled { opacity: .4; cursor: default; }
	.add-wrap { flex: 0 0 auto; }
	.vt.add { display: grid; width: 112px; place-items: center; border: 0; padding: 0; background: oklch(.2 .0036 70 / .7); color: var(--color-ink-2); opacity: 1; cursor: pointer; }
	.vt.add:hover, .vt.add[aria-expanded='true'] { color: var(--color-ink); background: oklch(.26 .0039 70); }
	.vt.add svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
	.menu { position: absolute; z-index: 30; left: 0; top: 100%; min-width: 230px; margin-top: 2px; border-radius: 0 0 9px 9px; padding: 6px; background: oklch(.17 .0035 70 / .94); backdrop-filter: blur(20px); box-shadow: 0 12px 30px #0009; }
	.menu .h { margin: 0; padding: 6px 8px 4px; color: var(--color-ink-3); }
	.menu .it { display: flex; width: 100%; height: 26px; align-items: center; border: 0; border-radius: 5px; padding: 0 8px; background: none; color: var(--color-ink-2); font-size: 12.5px; text-align: left; white-space: nowrap; cursor: pointer; }
	.menu .it:hover { background: oklch(.2 .0036 70 / .9); color: var(--color-ink); }
	.menu .note { margin: 4px 0 0; padding: 4px 8px; max-width: 260px; color: var(--color-ink-3); font-size: 11.5px; }
	.meta { display: flex; min-width: 0; flex-direction: column; padding: 0 1px; }
	.meta p { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.l1 { color: var(--color-teal); font: 12px var(--font-mono); letter-spacing: .01em; }
	.l2 { margin-top: 1px !important; color: var(--color-ink-2); font-size: 12.5px; }
	.l3 { margin-top: 3px !important; color: var(--color-ink-3); }
	.open[data-status='needs'] .l3 { color: var(--color-amber); }
	.det { min-width: 0; color: var(--color-ink-2); font-size: 12px; line-height: 1.5; }
	.det dl { margin: 0; }
	.det dt { margin-top: 8px; color: var(--color-ink-3); }
	.det dt:first-child { margin-top: 0; }
	.det dd { margin: 0; overflow-wrap: anywhere; color: var(--color-ink); }
	.det .mono { font: 11px var(--font-mono); }
	.det .who { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 6; line-clamp: 6; color: var(--color-ink-2); }
	.dim { color: var(--color-ink-2); }
	.work { margin: 14px 0 0 -6px; }
	.rm { margin-top: 14px; font-size: 12px; }
	.rm p { margin: 0; }
	.rm button { height: 20px; border: 0; padding: 0; background: none; color: var(--color-ink-3); font: inherit; white-space: nowrap; cursor: pointer; }
	.rm button:hover:not(:disabled) { color: #ff7a6b; }
	.rm button:disabled { opacity: .4; cursor: default; }
	.rm .warn { margin-bottom: 6px; color: var(--color-ink-2); }
	.rm .yes { margin-right: 14px; color: #ff7a6b; }
</style>
