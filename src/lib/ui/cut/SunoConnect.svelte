<script lang="ts">
	/**
	 * The Score step's Suno line in Cut → Sound (#130, ADR 0018): Connect Suno signs in once (Suno's page opens in a
	 * new tab, `/api/suno/callback` finishes it on the server; when the browser blocks that tab, Sign in here does it in
	 * this tab and the callback sends the browser back), then the line shows the account and its credits, read
	 * only. When Suno refuses the refresh it says so and offers Connect again, and a sign-in made before score requests
	 * (#131) is offered Connect again for their scopes. Nothing here spends credits.
	 */
	import { onMount } from 'svelte';

	type Account = { account: string | null; plan: string | null; credits: number | null; monthly_limit: number | null; advanced_controls?: boolean | null };
	type Status =
		| { state: 'disconnected' }
		| { state: 'signed_out'; message: string }
		| { state: 'connected'; account: Account; can_score?: boolean }
		| { state: 'error'; message: string };

	let { onstatus }: { /** Told each status read, so the score panel knows whether it may ask. */ onstatus?: (status: Status) => void } = $props();
	let status = $state<Status | null>(null);
	let busy = $state(false);
	let waiting = $state(false);
	/** Suno's sign-in page when the browser blocked the pop-up, for Sign in here; null otherwise. */
	let blocked = $state<string | null>(null);
	let error = $state<string | null>(null);
	// Each status read is numbered; only the latest one's answer is kept, so an overlapping older one never wins.
	let reads = 0;

	const STATES = new Set(['disconnected', 'signed_out', 'connected', 'error']);
	/** The `{ ok, data }` answer of an app route, or an error that says what came back instead. */
	async function answer(response: Response, what: string): Promise<{ data?: unknown }> {
		let body: { ok?: boolean; data?: unknown; error?: { message?: string } } | null = null;
		try { body = await response.json(); } catch { /* not JSON: said below */ }
		if (!body || typeof body !== 'object') throw new Error(`${what}: the app answered ${response.status} without JSON`);
		if (!response.ok || !body.ok) throw new Error(body.error?.message ?? `${what} (${response.status})`);
		return body;
	}
	function isStatus(value: unknown): value is Status {
		const v = value as { state?: unknown; account?: unknown; message?: unknown } | null;
		if (!v || typeof v !== 'object' || typeof v.state !== 'string' || !STATES.has(v.state)) return false;
		if (v.state === 'connected') return !!v.account && typeof v.account === 'object';
		if (v.state === 'signed_out' || v.state === 'error') return typeof v.message === 'string';
		return true;
	}
	/** Suno's sign-in page only: https on suno.com or one of its subdomains. */
	function sunoPage(url: unknown): string | null {
		if (typeof url !== 'string' || !URL.canParse(url)) return null;
		const target = new URL(url);
		const host = target.hostname.toLowerCase();
		return target.protocol === 'https:' && (host === 'suno.com' || host.endsWith('.suno.com')) ? target.href : null;
	}

	async function load() {
		const read = ++reads;
		busy = true;
		error = null;
		try {
			const { data } = await answer(await fetch('/api/suno/status'), 'Could not read Suno');
			if (!isStatus(data)) throw new Error('Could not read Suno: the app sent an answer this page does not know');
			if (read !== reads) return;
			status = data;
			onstatus?.(data);
			if (status.state === 'connected') { waiting = false; blocked = null; }
		} catch (cause) {
			if (read === reads) error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			if (read === reads) busy = false;
		}
	}

	async function connect() {
		// Opened before the request so the browser treats it as the click's own tab, not a pop-up.
		const tab = window.open('about:blank', '_blank');
		reads++; // a status read still under way is older than this sign-in
		busy = true;
		error = null;
		try {
			const { data } = await answer(await fetch('/api/suno/connect', { method: 'POST' }), 'Could not start the Suno sign-in');
			const url = (data as { url?: unknown } | undefined)?.url;
			if (url !== undefined) {
				const page = sunoPage(url);
				if (!page) throw new Error('The Suno sign-in page is not on suno.com, so it was not opened');
				if (!tab) {
					// Never send the app itself away unasked: Sign in here does it, on the operator's click.
					blocked = page;
					error = 'This browser blocked the pop-up: Sign in here opens Suno in this tab and comes back here';
					return;
				}
				tab.location.href = page;
				blocked = null;
				waiting = true;
			} else {
				tab?.close();
				busy = false;
				await load();
			}
		} catch (cause) {
			tab?.close();
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}

	/**
	 * The pop-up was blocked: sign in in this tab. The server keeps where to come back to (this page, with its
	 * project) with the sign-in, and `/api/suno/callback` sends the browser back here when Suno is done.
	 */
	async function signInHere() {
		const page = blocked;
		if (!page) return;
		const state = new URL(page).searchParams.get('state');
		busy = true;
		error = null;
		try {
			if (!state) throw new Error('The Suno sign-in page has no state: Connect Suno again');
			const back = `${location.pathname}${location.search}${location.hash}`;
			await answer(await fetch('/api/suno/return', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state, return_to: back }) }), 'Could not keep the way back');
			location.assign(page);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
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
				return status.can_score === false ? `${parts.join(' · ')} · connect again to allow score requests` : parts.join(' · ');
			}
		}
	});
	const connected = $derived(status?.state === 'connected');
</script>

<div class="ln">
	<span class="cp lab">Score</span>
	<span class="t" class:dim={!connected} class:warn={status?.state === 'signed_out' || status?.state === 'error'} title={line}>{line}</span>
	{#if connected && status?.state === 'connected' && status.can_score === false}
		<button type="button" class="key go" onclick={() => void connect()} disabled={busy} title="The sign-in was made before score requests: sign in once more to allow them (credits:spend, download)">Connect again</button>
	{:else if connected}
		<button type="button" class="key" onclick={() => void load()} disabled={busy} title="Read the account and credits again (read only)">{busy ? 'Reading…' : 'Refresh'}</button>
	{:else if waiting || blocked}
		{#if waiting}<button type="button" class="key" onclick={() => void load()} disabled={busy}>{busy ? 'Checking…' : 'Check'}</button>{/if}
		{#if blocked}<button type="button" class="key go" onclick={() => void signInHere()} disabled={busy} title="Go to Suno's sign-in in this tab; when it is done the app opens again here, with Suno connected">Sign in here</button>{/if}
		<button type="button" class="key" onclick={() => void connect()} disabled={busy} title="Try the sign-in in a new tab again">Open again</button>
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
