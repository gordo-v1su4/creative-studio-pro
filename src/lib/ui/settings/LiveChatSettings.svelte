<script lang="ts">
	import { onMount } from 'svelte';
	import { formatUsd } from '$lib/domain/live-chat';
	import { liveChat } from '$lib/ui/chat/live-chat.svelte';

	/** Settings → Live chat (ADR 0014, #93): the daily amount past which the Agent bar warns. Shown only with the key. */
	let amount = $state('');
	let saving = $state(false);
	let error = $state<string | null>(null);
	onMount(async () => { await liveChat.load(true); amount = liveChat.warnUsd.toFixed(2); });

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

{#if liveChat.available}
	<section class="border border-[#29434a] bg-[#11171d] p-5" aria-label="Live chat settings">
		<div class="meta-label text-[#59d9cf]">LIVE CHAT</div>
		<p class="mt-2 text-[12px] leading-5 text-[#789da7]">GPT-Live costs $0.05 a minute talking and $0.02 a minute in Standby. Past this amount in a day, the Agent bar shows a warning. Today so far: {formatUsd(liveChat.todayUsd)}.</p>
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
	.amount:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -1px; }
</style>
