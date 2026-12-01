<script lang="ts">
	/**
	 * Live chat 5 (V1S-570): what the Agent is doing for an action, shown where it was asked. While it works, the
	 * thinking line with the Agent's own words; once done, the same place keeps what came of it, then rolls through
	 * up to three next steps (main road first, optional ones marked), until the next Agent action on this project.
	 */
	import ThinkingLine from '$lib/ui/chat/ThinkingLine.svelte';
	import { agentWork } from '$lib/ui/story/agent-work.svelte';
	import { nextHints, type HintState } from '$lib/domain/next-hints';

	let { projectId, keys, context }: { projectId: string; keys: string[]; context: HintState } = $props();
	const line = $derived(agentWork.lineFor(projectId, keys));
	// What came of it first, then the next steps; a failure stays on its reason.
	const lines = $derived(line && line.state === 'done' ? [line.text, ...nextHints(line.key, context)] : line ? [line.text] : []);
	let at = $state(0);
	$effect(() => {
		void line?.id; void line?.state;
		at = 0;
		if (lines.length < 2) return;
		const timer = setInterval(() => (at = (at + 1) % lines.length), 4500);
		return () => clearInterval(timer);
	});
</script>

{#if line}<ThinkingLine label={lines[at] ?? line.text} still={line.state !== 'doing'} bad={line.state === 'failed'} />{/if}
