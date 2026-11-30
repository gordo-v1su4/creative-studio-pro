<script lang="ts">
	import { ui } from '$lib/ui/app-state.svelte';
	import { storyLive } from './story-live.svelte';

	/**
	 * Live chat 11 (V1S-576, design A "Docked"): the Agent chat folded to a small box in the corner, so the Story page
	 * has the room while the Agent keeps going. It shows what she is doing, her newest "on the page" line, and a line
	 * to type to her; Open chat brings the whole chat back. A bar across the bottom on a phone.
	 */
	let { projectId }: { projectId: string } = $props();
	let text = $state('');
	const mine = $derived(storyLive.projectId === projectId);
	function send() {
		const words = text.trim();
		if (!words || storyLive.busy) return;
		text = '';
		storyLive.send?.(words);
	}
	function open() { storyLive.folded = false; ui.chatOpen = true; }
</script>

<aside class="dock" aria-label="Agent, folded">
	<div class="bar">
		<span class={['mark', storyLive.busy && 'working']} aria-hidden="true"></span>
		<span class="chrome">{storyLive.busy ? 'Agent · working' : 'Agent'}</span>
		<span class="grow"></span>
		<button type="button" class="key" onclick={open}>Open chat</button>
	</div>
	{#if mine && (storyLive.activity || storyLive.line)}
		<p class="line">{#if storyLive.activity}{storyLive.activity}{:else}{#if storyLive.lineKind === 'page'}<span class="chrome">On the page</span>{/if}<span class="text">{storyLive.line}</span>{/if}</p>
	{/if}
	<form class="composer" onsubmit={(event) => { event.preventDefault(); send(); }}>
		<input bind:value={text} placeholder="Talk or type…" aria-label="Message the Agent" />
		<button type="submit" class="key accent" disabled={!text.trim() || storyLive.busy || !storyLive.send}>Send</button>
	</form>
</aside>

<style>
	.dock { position: fixed; right: 16px; bottom: 16px; z-index: 45; display: grid; gap: 7px; width: 340px; border-radius: 11px; background: linear-gradient(oklch(.2 .004 70), oklch(.175 .004 70)); box-shadow: inset 0 1px 0 #ffffff12, 0 18px 40px #0009; padding: 8px; }
	.bar { display: flex; align-items: center; gap: 8px; min-width: 0; }
	.grow { flex: 1; }
	.chrome { flex: none; color: #d8cffc; font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	.mark { flex: none; width: 7px; height: 7px; border-radius: 1.5px; background: var(--color-agent-purple); opacity: .5; }
	.mark.working { opacity: 1; animation: pulse 1.2s ease-in-out infinite; }
	@keyframes pulse { 50% { opacity: .35; } }
	.line { display: flex; align-items: center; gap: 8px; min-width: 0; overflow: hidden; border-radius: 7px; background: oklch(.27 .06 290 / .38); padding: 5px 9px; color: #d8cffc; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
	.line .chrome { opacity: .75; }
	.line .text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
	/* The page keeps room under its last item, so the dock never covers it. */
	:global(body:has(.dock) section[aria-label='Production workspace']) { padding-bottom: 140px; }
	.composer { display: flex; align-items: center; gap: 4px; border-radius: 9px; background: #ffffff0d; padding: 4px 4px 4px 10px; }
	input { min-width: 0; flex: 1; border: 0; background: none; color: var(--color-ink); font: 12.5px/1.5 var(--font-sans); outline: none; caret-color: var(--color-agent-purple); }
	input::placeholder { color: var(--color-ink-3); }
	.key.accent { background: var(--color-agent-purple-deep); color: #d8cffc; }
	@media (prefers-reduced-motion: reduce) { .mark.working { animation: none; } }
	@media (max-width: 640px) { .dock { left: 8px; right: 8px; bottom: 8px; width: auto; } .line { display: none; } }
</style>
