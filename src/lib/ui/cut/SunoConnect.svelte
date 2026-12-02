<script lang="ts">
	/**
	 * The Score step's Suno line in Cut → Sound (#130, ADR 0018): Connect Suno signs in once (Suno's page opens in a
	 * new tab, `/api/suno/callback` finishes it on the server), then the line shows the account and its credits, read
	 * only. When Suno refuses the refresh it says so and offers Connect again. Nothing here spends credits.
	 */
	import { onMount } from 'svelte';

	type Account = { account: string | null; plan: string | null; credits: number | null; monthly_limit: number | null };
	type Status =
		| { state: 'disconnected' }
		| { state: 'signed_out'; message: string }
		| { state: 'connected'; account: Account }
		| { state: 'error'; message: string };

	let status = $state<Status | null>(null);
	let busy = $state(false);
	let waiting = $state(false);
	let error = $state<string | null>(null);

	async function load() {
		busy = true;
		error = null;
		try {
			const body = await (await fetch('/api/suno/status')).json();
			if (!body.ok) throw new Error(body.error?.message ?? 'Could not read Suno');
			status = body.data as Status;
			if (status.state === 'connected') waiting = false;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}

	async function connect() {
		// Opened before the request so the browser treats it as the click's own tab, not a pop-up.
		const tab = window.open('about:blank', '_blank');
		busy = true;
		error = null;
		try {
			const body = await (await fetch('/api/suno/connect', { method: 'POST' })).json();
			if (!body.ok) throw new Error(body.error?.message ?? 'Could not start the Suno sign-in');
			if (body.data.url) {
				if (tab) tab.location.href = body.data.url;
				else window.location.href = body.data.url;
				waiting = true;
			} else {
				tab?.close();
				await load();
			}
		} catch (cause) {
			tab?.close();
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}

	onMount(() => {
		void load();
		const onMessage = (event: MessageEvent) => { if (event.origin === location.origin && event.data?.suno === 'connected') void load(); };
		const onFocus = () => { if (waiting) void load(); };
		window.addEventListener('message', onMessage);
		window.addEventListener('focus', onFocus);
		return () => { window.removeEventListener('message', onMessage); window.removeEventListener('focus', onFocus); };
	});

	const credits = (n: number) => n.toLocaleString('en-US');
	const line = $derived.by(() => {
		if (!status) return busy ? 'Reading Suno…' : '';
		if (waiting && status.state !== 'connected') return 'Finish signing in on Suno’s page, then come back here';
		switch (status.state) {
			case 'disconnected': return 'Suno is not connected';
			case 'signed_out': return status.message;
			case 'error': return status.message;
			case 'connected': {
				const a = status.account;
				const parts = [a.account ?? 'Suno', a.plan, a.credits !== null ? `${credits(a.credits)} credits left` : 'credits unknown'].filter(Boolean);
				return parts.join(' · ');
			}
		}
	});
	const connected = $derived(status?.state === 'connected');
</script>

<div class="ln">
	<span class="cp lab">Score</span>
	<span class="t" class:dim={!connected} class:warn={status?.state === 'signed_out' || status?.state === 'error'} title={line}>{line}</span>
	{#if connected}
		<button type="button" class="key" onclick={() => void load()} disabled={busy} title="Read the account and credits again (read only)">{busy ? 'Reading…' : 'Refresh'}</button>
	{:else if waiting}
		<button type="button" class="key" onclick={() => void load()} disabled={busy}>{busy ? 'Checking…' : 'Check'}</button>
		<button type="button" class="key" onclick={() => void connect()} disabled={busy}>Open again</button>
	{:else if status}
		<button type="button" class="key go" onclick={() => void connect()} disabled={busy} title="Sign in to Suno once; the sign-in is kept on the server and refreshes by itself">{status.state === 'signed_out' ? 'Sign in again' : 'Connect Suno'}</button>
		{#if status.state === 'error'}<button type="button" class="key" onclick={() => void load()} disabled={busy}>Retry</button>{/if}
	{/if}
</div>
{#if error}<p class="said" role="alert">{error}</p>{/if}

<style>
	.ln { display: flex; min-height: var(--ln-h, 24px); flex-wrap: wrap; align-items: center; gap: 3px 10px; }
	.ln .lab { width: var(--head, 78px); flex: none; white-space: nowrap; color: var(--color-ink-3); }
	.ln .t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink); }
	.ln .t.dim { color: var(--color-ink-3); }
	.ln .t.warn { color: #ffb86b; }
	.said { margin: 4px 0 0; color: #ff7a6b; font: 10.5px var(--font-mono); }
</style>
