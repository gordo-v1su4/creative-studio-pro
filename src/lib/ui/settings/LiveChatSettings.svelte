<script lang="ts">
	import { onMount } from 'svelte';
	import { LIVE_PRICE_TEXT, formatUsd, type LiveEngine } from '$lib/domain/live-chat';
	import { GEMINI_LIVE_PRICE_TEXT } from '$lib/domain/gemini-live';
	import { liveChat } from '$lib/ui/chat/live-chat.svelte';

	/** Settings → Live chat (ADR 0014, #93): the daily amount past which the Agent bar warns. Shown only with the key. */
	let amount = $state('');
	let saving = $state(false);
	let error = $state<string | null>(null);
	onMount(async () => { await liveChat.load(true); amount = liveChat.warnUsd.toFixed(2); });

	/** R&D: which voice a Live chat uses. Gemini Live sees the player and works the app through its own tools. */
	async function choose(engine: LiveEngine) {
		if (engine === liveChat.engine || liveChat.state !== 'off') return;
		error = null;
		const result = await fetch('/api/live-chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ engine }) }).then((r) => r.json()).catch(() => null) as { ok: boolean; error?: { message: string } } | null;
		if (!result?.ok) { error = result?.error?.message ?? 'Not saved'; return; }
		await liveChat.load(true);
	}

	async function save() {
		const value = amount.trim() === '' ? null : Number(amount);
		if (value !== null && (!Number.isFinite(value) || value < 0)) { error = 'A dollar amount, like 2.00'; return; }
		saving = true; error = null;
		try {
			const result = await fetch('/api/live-chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ daily_warn_usd: value }) }).then((r) => r.json()) as { ok: boolean; error?: { message: string } };
			if (!result.ok) { error = result.error?.message ?? 'Not saved'; return; }
			await liveChat.load(true);
			amount = liveChat.warnUsd.toFixed(2);
		} finally { saving = false; }
	}
</script>

{#if liveChat.engines['gpt-live'] || liveChat.engines['gemini-live']}
	<section class="border border-[#29434a] bg-[#11171d] p-5" aria-label="Live chat settings">
		<div class="meta-label text-[#59d9cf]">LIVE CHAT</div>
		<div class="mt-3 flex items-center gap-2" role="radiogroup" aria-label="Voice">
			<span class="font-mono text-[12px] text-[#789da7]">Voice</span>
			{#each [{ id: 'gpt-live', label: 'GPT-Live' }, { id: 'gemini-live', label: 'Gemini Live (sees the player)' }] as option (option.id)}
				<button type="button" class="choice" class:on={liveChat.engine === option.id} role="radio" aria-checked={liveChat.engine === option.id}
					disabled={!liveChat.engines[option.id as LiveEngine] || liveChat.state !== 'off'} title={liveChat.engines[option.id as LiveEngine] ? '' : 'Its key is not set on the server'}
					onclick={() => void choose(option.id as LiveEngine)}>{option.label}</button>
			{/each}
		</div>
		<p class="mt-2 text-[12px] leading-5 text-[#789da7]">{liveChat.engine === 'gemini-live' ? GEMINI_LIVE_PRICE_TEXT : LIVE_PRICE_TEXT}. Past this amount in a day, the Agent bar shows a warning. Today so far: {formatUsd(liveChat.todayUsd)}.</p>
		<div class="mt-3 flex items-center gap-2">
			<span class="font-mono text-[12px] text-[#789da7]">$</span>
			<input class="amount" bind:value={amount} inputmode="decimal" aria-label="Daily warning amount in dollars" />
			<button type="button" class="btn btn-accent" onclick={() => void save()} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
		</div>
		{#if error}<p class="mt-2 text-gate-failed" role="alert">{error}</p>{/if}
	</section>
{/if}

<style>
	.amount { width: 88px; border: 0; border-radius: 5px; background: var(--color-raised); padding: 4px 8px; color: var(--color-ink); font: 12px var(--font-mono); outline: none; }
	.choice { border: 0; border-radius: 5px; background: var(--color-raised); padding: 4px 10px; color: var(--color-ink-3); font: 12px var(--font-mono); cursor: pointer; }
	.choice.on { color: var(--color-ink); background: var(--color-raised-2, var(--color-raised)); text-decoration: underline; text-underline-offset: 4px; }
	.choice:disabled { opacity: 0.45; cursor: default; }
	.amount:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -1px; }
</style>
