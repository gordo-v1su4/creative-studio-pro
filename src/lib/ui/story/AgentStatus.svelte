<script lang="ts">
	/**
	 * Live chat 5 (V1S-570): what the Agent is doing for an action, shown where it was asked. While it works, the
	 * thinking line with the Agent's own words; once done, the same place keeps what came of it and the next step,
	 * until the next Agent action on this project.
	 */
	import ThinkingLine from '$lib/ui/chat/ThinkingLine.svelte';
	import { agentWork } from '$lib/ui/story/agent-work.svelte';

	let { projectId, keys }: { projectId: string; keys: string[] } = $props();
	const line = $derived(agentWork.lineFor(projectId, keys));
</script>

{#if line}<ThinkingLine label={line.text} still={line.state !== 'doing'} bad={line.state === 'failed'} />{/if}
