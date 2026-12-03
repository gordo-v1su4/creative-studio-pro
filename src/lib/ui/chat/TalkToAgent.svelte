<script lang="ts" module>
	import type { AppMap } from '$lib/domain/app-map';

	/** The map's lists, read once per page load (they change only with a release). */
	let lists: Promise<Pick<AppMap, 'say' | 'bar'> | null> | null = null;
	function readLists() {
		lists ??= fetch('/api/app-map').then((response) => response.json()).then((result) => (result?.ok ? result.data : null)).catch(() => null);
		return lists;
	}
</script>

<script lang="ts">
	/**
	 * "Talk to the Agent" in Details (#159): a few things to say on the stage on screen, and one line each for More,
	 * Heads-up and Quiet. Drawn from the app map (`prompts/app-map.md`), the one the voice and the Agent read.
	 */
	import type { StageId } from '$lib/domain/stages';
	import { talkSheet } from '$lib/domain/app-map';

	let { stage }: { stage: StageId | null } = $props();
	let map = $state<Pick<AppMap, 'say' | 'bar'> | null>(null);
	$effect(() => { void readLists().then((read) => (map = read)); });
	const sheet = $derived(map ? talkSheet(map, stage) : null);
</script>

{#if sheet}
	<section class="talk" aria-label="Talk to the Agent">
		<p class="cp">Talk to the Agent · {sheet.stage}</p>
		{#if sheet.say.length}
			<ul class="say">
				{#each sheet.say as line (line)}<li>“{line}”</li>{/each}
			</ul>
		{/if}
		<dl>
			{#each sheet.bar as line (line.name)}
				<div><dt>{line.name}</dt><dd>{line.text}</dd></div>
			{/each}
		</dl>
	</section>
{/if}

<style>
	.talk { display: flex; flex-direction: column; gap: 6px; padding: 10px 14px 12px; color: var(--color-ink-2); font: 12.5px/1.4 var(--font-sans); }
	.cp { margin: 0; color: var(--color-ink-3); }
	.say { display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0; list-style: none; color: var(--color-ink); }
	dl { display: flex; flex-direction: column; gap: 4px; margin: 4px 0 0; }
	dl div { display: flex; gap: 6px; }
	dt { flex: none; min-width: 58px; color: var(--color-ink); }
	dd { margin: 0; color: var(--color-ink-3); }
</style>
