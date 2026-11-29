<script lang="ts">
	import type { NodeProps } from '@xyflow/svelte';
	import ClipHoverPlayer from '$lib/ui/ClipHoverPlayer.svelte';
	import { referenceImageUrl } from '$lib/media/reference-images';

	/**
	 * One scene on an assembly's canvas: its name, shot count and running time, and four glimpses of its
	 * picks (first, early middle, late middle, last) so its opening, middle and end read at a glance.
	 * Hover a glimpse to play it. Benched shots are counted but do not play.
	 */
	type Glimpse = { card_id: string; title: string; kind: 'video' | 'image' | null; url: string | null; in_s?: number | null; out_s?: number | null };
	type SceneNodeData = {
		name: string;
		shots: number;
		benched: number;
		seconds: number;
		glimpses: Glimpse[];
		onRemove?: () => void;
		onOpen?: () => void;
	};
	let { data, selected }: NodeProps & { data: SceneNodeData } = $props();
	const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<article class={['scene-node', selected && 'selected']} aria-label={`Scene ${data.name}, ${data.shots} shots`} ondblclick={() => data.onOpen?.()} title="Double-click to go inside this scene">
	<!-- The scene's own shot graph is one double-click away; ← back returns to the assembly. -->
	<header>
		<b class="min-w-0 grow truncate" title={data.name}>{data.name}</b>
		<small>{data.shots - data.benched} shots · {time(data.seconds)}{data.benched ? ` · ${data.benched} benched` : ''}</small>
		{#if data.onOpen}<button type="button" class="nodrag" onclick={data.onOpen} title="Go inside this scene (or double-click the node)">open ↘</button>{/if}
		{#if data.onRemove}<button type="button" class="nodrag" onclick={data.onRemove} title="Take this scene out of the assembly (its shots stay in the scene)" aria-label={`Remove ${data.name} from the assembly`}>×</button>{/if}
	</header>
	<div class="glimpses">
		{#each data.glimpses as glimpse (glimpse.card_id)}
			<figure title={glimpse.title}>
				{#if glimpse.kind === 'video' && glimpse.url}
					<ClipHoverPlayer src={glimpse.url} label={glimpse.title} maxHeight={144} inS={glimpse.in_s ?? null} outS={glimpse.out_s ?? null} />
				{:else if glimpse.kind === 'image' && glimpse.url}
					<img src={referenceImageUrl(glimpse.url, 'small')} alt={glimpse.title} />
				{:else}
					<span class="none">no take</span>
				{/if}
			</figure>
		{:else}
			<span class="none wide">No shots in this scene yet</span>
		{/each}
	</div>
</article>

<style>
	/* Look fix 6: a tone block with round corners, no line; selected takes the graphite fill, as a shot does. */
	.scene-node { width: 1120px; display: grid; gap: 10px; padding: 12px 12px 14px; border-radius: 10px; background: oklch(.15 .0032 70 / .85); color: var(--color-ink); transition: background-color 140ms ease-out; }
	.scene-node:hover { background: oklch(.2 .0036 70 / .7); }
	.scene-node.selected { background: var(--color-selected); }
	header { display: flex; align-items: center; gap: 10px; min-width: 0; }
	header b { font: 400 14px var(--font-sans); color: var(--color-ink); }
	header small { flex: none; color: var(--color-ink-3); font: 10.5px var(--font-mono); }
	header button { flex: none; height: 20px; border: 0; border-radius: 5px; background: transparent; color: var(--color-ink-3); padding: 1px 7px 0 8px; font: 9.5px var(--font-mono); letter-spacing: .11em; text-transform: uppercase; white-space: nowrap; cursor: pointer; }
	header button:hover { background: oklch(.2 .0036 70 / .7); color: var(--color-ink); }
	.glimpses { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
	figure { margin: 0; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 5px; background: var(--color-raised); }
	figure :global(canvas), figure img { display: block; width: 100%; height: 100%; object-fit: cover; }
	.none { display: grid; place-items: center; height: 100%; color: var(--color-ink-3); font: 400 9.5px var(--font-mono); letter-spacing: .11em; text-transform: uppercase; white-space: nowrap; }
	.wide { grid-column: 1 / -1; aspect-ratio: auto; padding: 24px 0; }
</style>
