<script lang="ts">
	import { onMount } from 'svelte';
	import { LIVE_PRICE_TEXT, formatUsd, usdTier } from '$lib/domain/live-chat';
	import { liveChat } from './live-chat.svelte';
	import { liveSteering } from '$lib/ui/live-steering.svelte';

	/**
	 * Live chat in the Agent bar (ADR 0014, #93): one button that turns the spoken chat on and off, and while it runs,
	 * "this chat $… · today $…", with a warning past the daily amount (a setting). Absent when the server has no
	 * OpenAI key. While the Agent works on a job the voice handed over (ticket 7), "Agent working" leads it.
	 * `onStart` lets the Agent panel show the conversation the spoken turns go into. A spoken move (ticket 8) shows
	 * here for a few seconds: what the app did, or why it couldn't.
	 */
	let { projectId, onStart }: { projectId: string; onStart?: () => void } = $props();
	onMount(() => void liveChat.load());

	const busy = $derived(liveChat.state === 'connecting' || liveChat.state === 'closing');
	const live = $derived(liveChat.state !== 'off' && liveChat.projectId === projectId);
	function toggle() {
		if (liveChat.state === 'off') onStart?.();
		liveChat.toggle(projectId);
	}
</script>

{#snippet usd(value: number)}<span class={['usd', usdTier(value)]}>{formatUsd(value)}</span>{/snippet}
{#snippet today()}<span class={[liveChat.warning && 'warn']}>today {@render usd(liveChat.todayUsd)}{liveChat.warning ? ` over ${formatUsd(liveChat.warnUsd)}` : ''}</span>{/snippet}

{#if liveChat.available}
	<div class="live" aria-live="polite">
		<!-- The label never changes (nothing reflows on click): the fill and the dot say it's on. -->
		<button type="button" class={['tg', 'live-key', live && 'is-live']} onclick={toggle} disabled={liveChat.state === 'closing' || (liveChat.state !== 'off' && !live)} aria-pressed={live}
			title={live ? 'End the spoken chat and release the microphone' : 'Talk with the Agent out loud. Ends itself after two quiet minutes.'}>
			<span class={['dot', live && liveChat.state === 'on' && 'on', busy && 'wait']} aria-hidden="true"></span>Live chat{liveChat.engine === 'gemini-live' ? ' · Gemini' : ''}
		</button>
		{#if live && busy}
			<span class="meta">{liveChat.state === 'connecting' ? 'Connecting…' : 'Ending…'}</span>
		{:else if live && liveSteering.last}
			<span class="meta move" title={liveSteering.last}>{liveSteering.last}</span>
		{:else if live}
			<span class="meta" title={`${liveChat.working ? 'The Agent is working on what you asked. ' : ''}This chat ${formatUsd(liveChat.chatUsd)}: this call's voice time. Today: every call today plus the fast reader. The Agent's own work is billed apart. ${LIVE_PRICE_TEXT}.`}>{#if liveChat.watching}<span class="work">Watching · </span>{/if}{#if liveChat.working}<span class="work">Agent working · </span>{/if}<span class="words">this chat&nbsp;</span>{@render usd(liveChat.chatUsd)} · {@render today()}</span>
		{:else if liveChat.error}
			<span class="meta warn" role="alert" title={liveChat.error}>{liveChat.error}</span>
		{:else if liveChat.ended && liveChat.projectId === projectId}
			<span class="meta" title={liveChat.ended}>{@render today()}</span>
		{/if}
	</div>
{/if}

<style>
	.live { display: flex; min-width: 0; flex: 1 1 auto; align-items: center; gap: 8px; overflow: hidden; }
	.live-key { display: inline-flex; flex: none; align-items: center; gap: 6px; white-space: nowrap; }
	/* No focus ring (operator, 2026-12-02: it looked bad after V); keyboard focus shows as a lighter fill. Red while on. */
	.live-key:focus, .live-key:focus-visible { outline: none; }
	.live-key:focus-visible:not(.is-live) { background: var(--color-control); }
	.live-key.is-live { background: oklch(.42 .15 25); color: #ffe1dc; }
	.live-key.is-live:hover { background: oklch(.47 .16 25); }
	.dot { width: 6px; height: 6px; flex: none; border-radius: 2px; background: var(--color-ink-3); }
	.dot.on { background: #ff6b5b; animation: live-pulse 1.6s ease-in-out infinite; }
	.dot.wait { background: var(--color-ink-2); animation: live-pulse 0.8s ease-in-out infinite; }
	.meta { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink-3); font: 10px var(--font-mono); letter-spacing: 0.04em; }
	.warn { color: #ffb36b; }
	.work { color: #b9a8f5; }
	/* Money: green, yellow from $5, red from $10 (operator, 2026-12-03). */
	.usd.green { color: oklch(.78 .14 150); }
	.usd.yellow { color: oklch(.86 .15 95); }
	.usd.red { color: oklch(.68 .19 25); }
	.move { color: var(--color-ink-2); }
	/* On a phone the words "this chat" go (both amounts and the warning stay); the title still says it. */
	@media (max-width: 480px) { .words { display: none; } }
	@keyframes live-pulse { 50% { opacity: 0.35; } }
	@media (prefers-reduced-motion: reduce) { .dot.on, .dot.wait { animation: none; } }
</style>
