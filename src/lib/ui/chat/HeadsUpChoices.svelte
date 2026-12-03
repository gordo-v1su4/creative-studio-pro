<script lang="ts">
	import type { HeadsUp } from '$lib/domain/heads-up';
	import { headsUps } from './heads-up.svelte';

	/**
	 * A heads-up's three choices (#145, Q19/Q21): its one action ("Hear them"), I'll do it (gone, and that kind is not
	 * offered again this session) and ×. The same on the Agent bar's line (`compact`) and under the chat message.
	 */
	let { item, compact = false }: { item: HeadsUp; compact?: boolean } = $props();
</script>

<span class={['choices', compact && 'compact']} role="group" aria-label="Answer the heads-up">
	<button type="button" class="tg act" onclick={() => headsUps.take(item)} title="{item.line} · {item.action.label}: opens it; nothing is spent or changed">{item.action.label}</button>
	<button type="button" class="tg later" onclick={() => headsUps.decline(item)} title="You'll do it yourself: this goes, and the Agent won't offer this kind again this session">I'll do it</button>
	<button type="button" class="tg x" onclick={() => headsUps.dismiss(item)} aria-label="Dismiss the heads-up" title="Dismiss">×</button>
</span>

<style>
	.choices { display: inline-flex; flex: none; align-items: center; gap: 1px; white-space: nowrap; }
	.act { color: #d8cffc; }
	.x { padding-inline: 5px; font-size: 13px; line-height: 1; }
	.compact .tg { height: 20px; }
	/* On a phone the bar keeps the action and ×; I'll do it is in the chat. */
	@media (max-width: 640px) { .compact .later { display: none; } }
</style>
