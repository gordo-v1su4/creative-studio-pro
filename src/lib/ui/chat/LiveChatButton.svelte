<script lang="ts">
	import { onMount } from 'svelte';
	import { formatUsd } from '$lib/domain/live-chat';
	import { liveChat } from './live-chat.svelte';

	/**
	 * Live chat in the Agent bar (ADR 0014, #93): one button that turns the spoken chat on and off, and while it runs,
	 * "this chat $… · today $…", with a warning past the daily amount (a setting). Absent when the server has no
	 * OpenAI key. `onStart` lets the Agent panel show the conversation the spoken turns go into.
	 */
	let { projectId, onStart }: { projectId: string; onStart?: () => void } = $props();
	onMount(() => void liveChat.load());

	const busy = $derived(liveChat.state === 'connecting' || liveChat.state === 'closing');
	const live = $derived(liveChat.state !== 'off' && liveChat.projectId === projectId);
	function toggle() {
		if (liveChat.state === 'off') onStart?.();
		liveChat.toggle(projectId);
	}
	const over = $derived(liveChat.warning);
</script>

{#if liveChat.available}
	<div class="live" aria-live="polite">
		<!-- The label never changes (nothing reflows on click): the fill and the dot say it's on. -->
		<button type="button" class={['tg', 'live-key', live && 'is-live']} onclick={toggle} disabled={liveChat.state === 'closing' || (liveChat.state !== 'off' && !live)} aria-pressed={live}
			title={live ? 'End the spoken chat and release the microphone' : 'Talk with the Agent out loud. Ends itself after two quiet minutes.'}>
			<span class={['dot', live && liveChat.state === 'on' && 'on', busy && 'wait']} aria-hidden="true"></span>Live chat
		</button>
		{#if live && busy}
			<span class="meta">{liveChat.state === 'connecting' ? 'Connecting…' : 'Ending…'}</span>
		{:else if live}
			<span class="meta" title={`This chat ${formatUsd(liveChat.chatUsd)}. GPT-Live: $0.05 a minute talking, $0.02 a minute in Standby`}><span class="chat-part">chat {formatUsd(liveChat.chatUsd)} · </span><span class={[over && 'warn']}>today {formatUsd(liveChat.todayUsd)}{over ? ` over ${formatUsd(liveChat.warnUsd)}` : ''}</span></span>
		{:else if liveChat.error}
			<span class="meta warn" role="alert" title={liveChat.error}>{liveChat.error}</span>
		{:else if liveChat.ended && liveChat.projectId === projectId}
			<span class="meta" title={liveChat.ended}><span class={[over && 'warn']}>today {formatUsd(liveChat.todayUsd)}{over ? ` over ${formatUsd(liveChat.warnUsd)}` : ''}</span></span>
		{/if}
	</div>
{/if}

<style>
	.live { display: flex; min-width: 0; flex: 1 1 auto; align-items: center; gap: 8px; overflow: hidden; }
	.live-key { display: inline-flex; flex: none; align-items: center; gap: 6px; white-space: nowrap; }
	.live-key.is-live { background: var(--color-agent-purple-deep); color: #d8cffc; }
	.dot { width: 6px; height: 6px; flex: none; border-radius: 2px; background: var(--color-ink-3); }
	.dot.on { background: var(--color-agent-purple); animation: live-pulse 1.6s ease-in-out infinite; }
	.dot.wait { background: var(--color-ink-2); animation: live-pulse 0.8s ease-in-out infinite; }
	.meta { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink-3); font: 10px var(--font-mono); letter-spacing: 0.04em; }
	.warn { color: #ffb36b; }
	/* On a phone the day's total (and its warning) is what matters; this chat's share is in the title. */
	@media (max-width: 480px) { .chat-part { display: none; } }
	@keyframes live-pulse { 50% { opacity: 0.35; } }
	@media (prefers-reduced-motion: reduce) { .dot.on, .dot.wait { animation: none; } }
</style>
