<script lang="ts">
	import { liveSections } from '$lib/domain/story-live';
	import { storyLive, type LiveItem } from '$lib/ui/chat/story-live.svelte';

	/**
	 * Live chat 11 (V1S-576, design A "Docked"): what the Agent proposes, on the Story page in two columns, the
	 * season's story beats on the left and the episode's outline and scenes on the right. A proposed item is tinted
	 * until it is written; its Write to Notion sits on the item. Nothing is written until it is clicked.
	 */
	let { projectId }: { projectId: string } = $props();
	const items = $derived(storyLive.projectId === projectId ? storyLive.items : []);
	const live = $derived(liveSections(items));
	const open = $derived(items.filter((item) => !item.card.written && item.card.kind !== 'series').length);
	const anyWriting = $derived(items.some((item) => item.writing));
	const whereRest = (where: string) => where.split(' · ').slice(1).join(' · ');
	const section = (where: string) => where.split(' · ')[0];
	let arrived = new Set<string>();
	/** A new item flashes once as it lands. */
	function fresh(id: string) { if (arrived.has(id)) return false; arrived.add(id); return true; }
</script>

{#snippet item(entry: LiveItem, chrome: string, where: string)}
	{@const written = entry.card.written}
	<article class={['item', !written && 'proposed', fresh(entry.id) && 'arriving']}>
		<div class="head">
			<span class="chrome">{chrome}</span>
			{#if where}<span class="where">{where}</span>{/if}
			<span class={['tag', written && 'done']}>{written ? (written.action === 'created' ? 'Written' : 'Updated') : entry.card.action === 'update' ? 'Update' : 'Proposed'}</span>
		</div>
		<h4>{entry.card.title}</h4>
		<dl>
			{#each entry.card.fields as field (field.label)}
				<dt>{field.label}</dt><dd>{field.text}</dd>
			{/each}
		</dl>
		{#if entry.card.fixes?.length}
			<ul class="fixes">{#each entry.card.fixes as fix (fix.what)}<li><span class="chrome">Fixed</span><span>{fix.what}: {fix.why}</span></li>{/each}</ul>
		{/if}
		<footer>
			{#if entry.error}<p class="error" role="alert">{entry.error}</p>{/if}
			{#if written}
				<a href={written.url} target="_blank" rel="noreferrer">Open in Notion</a>
			{:else}
				<button type="button" class="key go" disabled={entry.writing || storyLive.busy} onclick={() => storyLive.write?.(entry.id)}>{entry.writing ? 'Writing…' : entry.error ? 'Try again' : 'Write to Notion'}</button>
			{/if}
		</footer>
	</article>
{/snippet}

{#if items.length}
	<section class="live" aria-label="What the Agent proposed">
		<header class="top">
			<span class="chrome">From the Agent</span>
			<span class="count">{open ? `${open} to write` : 'All written'}</span>
			<span class="grow"></span>
			{#if open > 1}<button type="button" class="key" disabled={anyWriting || storyLive.busy} onclick={() => storyLive.writeAll?.()}>Write all {open}</button>{/if}
		</header>
		<div class="cols">
			<div class="col">
				<h3 class="chrome">Season · story beats <span class="count">{live.beats.length}</span></h3>
				{#each live.beats as entry (entry.id)}{@render item(entry, section(entry.card.where), whereRest(entry.card.where))}{:else}<p class="none">No story beats proposed yet</p>{/each}
			</div>
			<div class="col">
				{#if live.outlines.length}
					<h3 class="chrome">Episode outline</h3>
					{#each live.outlines as entry (entry.id)}{@render item(entry, entry.card.where, '')}{/each}
				{/if}
				<h3 class="chrome">Scenes <span class="count">{live.scenes.length}</span></h3>
				{#each live.scenes as entry (entry.id)}{@render item(entry, section(entry.card.where), whereRest(entry.card.where))}{:else}<p class="none">No scenes proposed yet</p>{/each}
			</div>
		</div>
	</section>
{/if}

<style>
	.live { display: grid; gap: 10px; min-width: 0; }
	.top { display: flex; align-items: center; gap: 10px; min-width: 0; }
	.grow { flex: 1; }
	.chrome { flex: none; color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	.top > .chrome { color: #b7a6f5; }
	.count { min-width: 0; overflow: hidden; color: var(--color-ink-3); font: 10.5px var(--font-mono); letter-spacing: 0; text-overflow: ellipsis; text-transform: none; white-space: nowrap; }
	.cols { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 24px; align-items: start; }
	.col { display: grid; gap: 5px; min-width: 0; }
	h3 { display: flex; gap: 8px; margin: 6px 0 2px; font-weight: 400; }
	.none { border-radius: 8px; background: oklch(.17 .004 70); padding: 7px 10px; color: var(--color-ink-3); font-size: 12px; }
	.item { display: grid; gap: 3px; min-width: 0; border-radius: 9px; background: linear-gradient(oklch(.215 .004 70), oklch(.19 .004 70)); box-shadow: inset 0 1px 0 #ffffff0d; padding: 8px 10px; }
	.item.proposed { background: linear-gradient(oklch(.235 .03 290 / .55), oklch(.2 .02 290 / .45)); box-shadow: inset 0 1px 0 #ffffff10; }
	.item.arriving { animation: arrive 900ms ease-out; }
	@keyframes arrive { from { background: oklch(.33 .09 290 / .7); } }
	.head { display: flex; align-items: center; gap: 8px; min-width: 0; }
	.where { min-width: 0; overflow: hidden; color: var(--color-ink-2); font: 10.5px var(--font-mono); text-overflow: ellipsis; white-space: nowrap; }
	.tag { flex: none; display: inline-flex; align-items: center; height: 18px; margin-left: auto; border-radius: 4px; background: oklch(.27 .06 290 / .45); padding: 0 6px; color: #d8cffc; font: 9px var(--font-mono); letter-spacing: 0.1em; text-transform: uppercase; white-space: nowrap; }
	.tag.done { background: oklch(.3 .05 160 / .45); color: oklch(.85 .08 160); }
	h4 { overflow-wrap: anywhere; color: var(--color-ink); font-size: 13px; font-weight: 400; }
	dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 3px 10px; }
	dt { padding-top: 2px; color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	dd { max-height: 160px; overflow-y: auto; overflow-wrap: anywhere; color: oklch(.835 .004 70); font-size: 12px; line-height: 1.5; white-space: pre-wrap; scrollbar-color: oklch(.271 .004 70) transparent; }
	.fixes { display: grid; gap: 2px; list-style: none; }
	.fixes li { display: flex; align-items: baseline; gap: 8px; min-width: 0; border-radius: 5px; background: oklch(.27 .06 290 / .35); padding: 3px 7px; color: #d8cffc; font-size: 11.5px; }
	.fixes li span:last-child { min-width: 0; overflow-wrap: anywhere; }
	footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; margin-top: 3px; }
	footer a { color: var(--color-ink); font-size: 11.5px; text-decoration: underline; text-underline-offset: 2px; white-space: nowrap; }
	.error { min-width: 0; flex: 1; color: #ff7a6b; font-size: 11.5px; overflow-wrap: anywhere; }
	@media (max-width: 900px) {
		.cols { grid-template-columns: minmax(0, 1fr); gap: 4px; }
		dl { grid-template-columns: minmax(0, 1fr); gap: 1px; }
		dd { margin-bottom: 4px; }
	}
</style>
