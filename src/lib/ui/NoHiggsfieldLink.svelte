<script lang="ts">
	import { filingStatusOf, loadFilingStatus } from '$lib/ui/higgsfield-status.svelte';

	/**
	 * ADR 0013 (#71): one quiet line on a price card while the project's show has no Higgsfield project linked, with
	 * the name to use and a way to Series, where it is linked. It never blocks a render.
	 */
	let { projectId }: { projectId: string } = $props();
	$effect(() => loadFilingStatus(projectId));
	const show = $derived(filingStatusOf(projectId)?.show ?? null);
	const text = $derived(show ? `No Higgsfield project linked · make “${show.name}” in the web app, keep it private` : '');
</script>

{#if show && !show.linked}
	<p class="hf-line" title={`${text}, then link it in Series. Renders still go ahead; they are filed once it is linked.`}>
		<span class="text">{text}</span>
		<a href="/series">Link in Series</a>
	</p>
{/if}

<style>
	.hf-line { display: flex; align-items: center; gap: 10px; min-width: 0; max-width: 100%; overflow: hidden; contain: inline-size; margin: 0; color: var(--color-nr-faint); font-size: 11px; line-height: 18px; }
	.text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	a { flex: none; color: var(--color-nr-muted); white-space: nowrap; text-decoration: underline; text-underline-offset: 2px; }
	a:hover { color: var(--color-nr-ink); }
</style>
