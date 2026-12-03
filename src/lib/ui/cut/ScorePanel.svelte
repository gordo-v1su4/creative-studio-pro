<script lang="ts">
	/**
	 * Score 2 (#131, ADR 0018): GHOSTSUNO writes Suno's fields from the current cut (it need not be locked), the operator
	 * edits them, and the button shows the price before anything is sent. One click is one request to Suno, which makes
	 * two score takes; the page follows them until both are stored and plays each with its beat grid. Asking again is
	 * the same priced button. A take Suno wants a download credit for waits for its own priced click, which says how many
	 * download credits are left this month. A downloaded take plays on its own (Play) or against the cut (#146): the
	 * Sound step puts it on the Music lane for the listen and silences the Take audio lane; nothing is placed or saved.
	 */
	import { untrack } from 'svelte';
	import type { Cut, CutMusic, Project, ScoreRequest } from '$lib/domain/schemas';
	import { cutLength } from '$lib/domain/cuts';
	import { SCORE_REQUEST_CREDITS } from '$lib/domain/score';
	import AudioPlayer from '$lib/ui/controls/AudioPlayer.svelte';
	import { scoreVoice } from './score-voice.svelte';

	let { project, cut, canScore, downloadCredits = null, listening = null, onlisten, ondownloadcredits, onUpdated, onclose }: {
		project: Project; cut: Cut;
		/** From the Suno line: connected with the score scopes. */
		canScore: boolean;
		/** From the Suno line: download credits left this month (`download_credits_remaining`); null when Suno did not say. */
		downloadCredits?: number | null;
		/** The take being heard against the cut, by clip id. */
		listening?: string | null;
		/** Play against the cut (a take) or Stop (null). Nothing is placed or saved. */
		onlisten?: (take: { clip_id: string; music: CutMusic } | null) => void;
		/** Download credits read again after Use this take spent one. */
		ondownloadcredits?: (left: number | null) => void;
		onUpdated: (project: Project) => void; onclose: () => void;
	} = $props();

	type Fields = { title: string; styles: string; lyrics: string; exclude: string };
	type Quote = { price_credits: number; credits: number | null; can_score: boolean; reason: string | null; sent: string[]; not_sent: string[] };

	const request = $derived(project.production.score_request ?? null);
	// The fields start from the last request's (as sent), else empty until GHOSTSUNO writes them.
	let fields = $state<Fields>(untrack(() => ({ title: '', styles: '', lyrics: '', exclude: '', ...project.production.score_request?.fields })));
	let advice = $state('');
	/** What the operator heard wrong; Write again sends it with the fields as they stand, so GHOSTSUNO fixes that. */
	let note = $state('');
	let writing = $state(false);
	let quote = $state<Quote | null>(null);
	let quoting = $state(false);
	let sending = $state(false);
	let error = $state<string | null>(null);
	/** Kept until a request is recorded, so a retry after an error replays it at Suno instead of paying twice. */
	let requestId = $state(newId());

	function newId(): string { return crypto.randomUUID(); }
	const filled = $derived(!!fields.styles.trim() && !!fields.lyrics.trim());
	const credits = (n: number) => n.toLocaleString('en-US');

	async function answer(response: Response, what: string): Promise<Record<string, unknown>> {
		let body: { ok?: boolean; error?: { message?: string } } & Record<string, unknown> | null = null;
		try { body = await response.json(); } catch { /* said below */ }
		if (!body || typeof body !== 'object') throw new Error(`${what}: the app answered ${response.status} without JSON`);
		if (!response.ok || !body.ok) throw new Error(body.error?.message ?? `${what} (${response.status})`);
		return body;
	}
	const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

	async function write() {
		writing = true; error = null;
		try {
			const revise = filled && note.trim() ? { note: note.trim(), previous: fields } : {};
			const body = await answer(await post(`/api/projects/${project.project_id}/score`, { cut_id: cut.cut_id, ...revise }), 'GHOSTSUNO could not write the prompt');
			const data = body.data as Fields & { cue: string; advice: string };
			fields = { title: data.cue, styles: data.styles, lyrics: data.lyrics, exclude: data.exclude };
			advice = data.advice;
		} catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
		finally { writing = false; }
	}

	// The price and what goes, read again a moment after the fields stop changing. Reads only.
	let quoted = 0;
	$effect(() => {
		const snapshot = JSON.stringify(fields), ready = filled && canScore;
		quote = null;
		if (!ready) return;
		const id = ++quoted;
		const timer = setTimeout(async () => {
			quoting = true;
			try {
				const body = await answer(await post(`/api/projects/${project.project_id}/score/takes/quote`, { cut_id: cut.cut_id, fields: JSON.parse(snapshot) }), 'Could not price the request');
				if (id === quoted) quote = body.data as Quote;
			} catch (cause) { if (id === quoted) error = cause instanceof Error ? cause.message : String(cause); }
			finally { if (id === quoted) quoting = false; }
		}, 700);
		return () => clearTimeout(timer);
	});

	const making = $derived(request?.status === 'making');
	/** Spends credits: only from this click, at the price on the button. */
	async function send(): Promise<true | string> {
		if (!quote?.can_score || making || sending) return 'Suno cannot take a request right now.';
		sending = true; error = null;
		try {
			const body = await answer(await post(`/api/projects/${project.project_id}/score/takes`, { cut_id: cut.cut_id, request_id: requestId, fields, price_credits: quote.price_credits }), 'Suno did not take the request');
			requestId = newId();
			onUpdated(body.data as Project);
			return true;
		} catch (cause) { return (error = cause instanceof Error ? cause.message : String(cause)); }
		finally { sending = false; }
	}

	// While Suno is making the takes, ask after them every few seconds.
	let following = false;
	async function follow() {
		if (following) return;
		following = true;
		try {
			const body = await answer(await fetch(`/api/projects/${project.project_id}/score/takes`), 'Could not follow the takes');
			if (body.data) onUpdated(body.data as Project);
		} catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
		finally { following = false; }
	}
	$effect(() => {
		if (!making) return;
		const timer = setInterval(() => void follow(), 5000);
		return () => clearInterval(timer);
	});

	let approving = $state<string | null>(null);
	/** Spends one download credit: only from this click. */
	async function approveDownload(clipId: string): Promise<true | string> {
		if (approving !== null) return 'A take is already downloading.';
		if (downloadCredits === 0) return 'No download credits are left this month.';
		approving = clipId; error = null;
		try {
			const body = await answer(await post(`/api/projects/${project.project_id}/score/takes/download`, { clip_id: clipId }), 'Suno did not download the take');
			if (body.data) onUpdated(body.data as Project);
			void recount();
			return true;
		} catch (cause) { return (error = cause instanceof Error ? cause.message : String(cause)); }
		finally { approving = null; }
	}
	/** Reads Suno's download credits again (read only), so the next Use this take shows what is left. */
	async function recount() {
		try {
			const body = await answer(await fetch('/api/suno/status'), 'Could not read Suno');
			const data = body.data as { state?: string; account?: { download_credits?: number | null } } | undefined;
			ondownloadcredits?.(data?.state === 'connected' ? data.account?.download_credits ?? null : null);
		} catch { /* the count stays as it was; the Suno line reads it again on its next load */ }
	}
	/**
	 * Score by voice (#147): the voice runs these same functions, the ones the buttons call. Ask Suno and Use this take
	 * reach them only after the spoken yes to their price (ui/cut/score-voice).
	 */
	let players = $state<Record<string, { play: () => void } | undefined>>({});
	const takeAt = (n: number) => request?.takes[n - 1] ?? null;
	$effect(() => scoreVoice.provide({
		screen: () => ({
			filled, making, styles: fields.styles,
			ask: !canScore ? { price_credits: SCORE_REQUEST_CREDITS, credits_left: null, can: false, reason: 'Suno is not connected with score requests allowed. Connect it on the Score line first.' } : quote ? { price_credits: quote.price_credits, credits_left: quote.credits, can: quote.can_score, reason: quote.reason } : null,
			download_credits: downloadCredits,
			takes: (request?.takes ?? []).map((take) => ({ status: take.status === 'ready' && !take.music ? 'failed' : take.status }))
		}),
		rewrite: async (text) => { note = text; await write(); return error ?? true; },
		play: (n) => { const take = takeAt(n); if (take) players[take.clip_id]?.play(); },
		listen: (n) => { const take = takeAt(n); if (take?.music) onlisten?.({ clip_id: take.clip_id, music: take.music }); },
		ask: () => send(),
		use: (n) => { const take = takeAt(n); return take ? approveDownload(take.clip_id) : Promise.resolve(`There is no take ${n}.`); }
	}));
	const creditLine = $derived(downloadCredits === null ? '1 download credit · Suno did not say how many are left' : `1 download credit · ${credits(downloadCredits)} left this month`);

	const sentCut = $derived(request ? project.production.cuts?.find((entry) => entry.cut_id === request.cut_id)?.name ?? 'a cut no longer here' : '');
	const charged = (r: ScoreRequest) => (r.credits_before !== null && typeof r.credits_after === 'number' ? r.credits_before - r.credits_after : null);
	const length = $derived(cutLength(cut));
	const buttonLabel = $derived.by(() => {
		if (sending) return 'Sending…';
		if (making) return 'Suno is making them…';
		return `Ask Suno · 2 takes · ${quote?.price_credits ?? SCORE_REQUEST_CREDITS} credits`;
	});
</script>

<div class="panel" role="dialog" aria-label={`Score for ${cut.name}`}>
	<div class="head"><span class="cp">Score · {cut.name} · {length.toFixed(1)} s</span><span class="grow"></span><button type="button" class="key" onclick={onclose}>Close</button></div>

	{#if filled}
		<label class="field"><span class="cp">Your note · what to change</span><textarea rows="2" bind:value={note} maxlength="2000" placeholder="What you heard and what you want instead, e.g. doesn't feel like a trailer; needs a pulse from the start and fewer stops"></textarea></label>
	{/if}
	<div class="row">
		<button type="button" class="key" disabled={writing} onclick={() => void write()} title={filled && note.trim() ? 'GHOSTSUNO rewrites these fields to fix your note (the Agent model; no Suno credits)' : "GHOSTSUNO writes Suno's fields from this cut's shots and timings (the Agent model; no Suno credits)"}>{writing ? 'Writing…' : filled ? (note.trim() ? 'Write again with my note' : 'Write again') : 'Write with GHOSTSUNO'}</button>
		{#if advice}<span class="hint" title={advice}>{advice}</span>{/if}
	</div>

	<label class="field"><span class="cp">Title</span><input type="text" bind:value={fields.title} maxlength="300" /></label>
	<label class="field"><span class="cp">Styles</span><textarea rows="3" bind:value={fields.styles} maxlength="5000"></textarea></label>
	<label class="field"><span class="cp">Lyrics · instrumental section tags</span><textarea rows="7" bind:value={fields.lyrics} maxlength="5000"></textarea></label>
	<label class="field"><span class="cp">Exclude styles</span><textarea rows="2" bind:value={fields.exclude} maxlength="5000"></textarea></label>

	{#if quote}
		<p class="note"><span class="cp">Sends</span> {quote.sent.join(' · ')} · the plan's default model</p>
		{#if quote.not_sent.length}<p class="note warn"><span class="cp">Not sent</span> {quote.not_sent.join(' · ')}</p>{/if}
		{#if quote.reason}<p class="note warn">{quote.reason}</p>{/if}
	{:else if !canScore}
		<p class="note warn">Connect Suno with score requests allowed (the Score line above) to ask for takes.</p>
	{/if}

	<div class="row">
		<button type="button" class="key go" disabled={!quote?.can_score || sending || making || !filled} onclick={() => void send()} title="One request to Suno: two score takes, charged to the account's credits. Sent only on this click.">{buttonLabel}</button>
		<span class="hint">{quoting ? 'Checking the price with Suno…' : quote?.credits !== null && quote?.credits !== undefined ? `${credits(quote.credits)} left · ` : ''}Suno's standard price; its tools give no quote</span>
	</div>

	{#if request}
		<section class="takes" aria-label="Score takes">
			<p class="cp">Latest request · {sentCut} · {new Date(request.sent_at).toLocaleString()}{#if charged(request) !== null} · Suno charged {charged(request)} credits{/if}</p>
			{#if request.not_sent.length}<p class="note warn">Not sent then: {request.not_sent.join(' · ')}</p>{/if}
			{#if request.error}<p class="said">{request.error}</p>{/if}
			{#each request.takes as take, i (take.clip_id)}
				<div class="take">
					<p class="tname"><span>Take {i + 1}</span>{#if take.title}<span class="dim" title={take.title}>{take.title}</span>{/if}</p>
					{#if take.status === 'ready' && take.music}
						{@const music = take.music}
						<AudioPlayer bind:this={players[take.clip_id]} src={music.url} label={`Score take ${i + 1}`} />
						<div class="row">
							{#if listening === take.clip_id}
								<button type="button" class="key on" onclick={() => onlisten?.(null)} title="Stop the listen: the cut's own song and lanes are back as they were">Stop</button>
								<span class="hint">Playing against the cut · Take audio muted · nothing saved</span>
							{:else}
								<button type="button" class="key" disabled={!onlisten} onclick={() => onlisten?.({ clip_id: take.clip_id, music })} title="Play the picture from the start with this take on the Music lane and the Take audio lane muted, just for this listen. Nothing is placed, saved or spent.">Play against the cut</button>
							{/if}
						</div>
						<p class="code">{music.bpm} BPM · {music.duration_s.toFixed(1)} s · {music.beats.length} beats</p>
					{:else if take.status === 'making'}
						<p class="hint">Suno is making it…{take.error ? ` (${take.error})` : ''}</p>
					{:else if take.status === 'needs_download_credit'}
						<!-- Listen first, on Suno's own player (free while signed in to suno.com); only the take picked is paid for. Sandboxed
						     without pop-ups: its title, cover and logo open suno.com in a new window, which the browser blocked (operator). -->
						<iframe class="listen" src={`https://suno.com/embed/${encodeURIComponent(take.clip_id)}`} title={`Listen to score take ${i + 1} on Suno`} loading="lazy" allow="autoplay; encrypted-media" sandbox="allow-scripts allow-same-origin"></iframe>
						<div class="row">
							<button type="button" class="key go" disabled={approving !== null || downloadCredits === 0} onclick={() => void approveDownload(take.clip_id)} title="Bring this take into the studio: spends one of Suno's monthly download credits, only on this click. Listen above first; the other take costs nothing unless you use it too.">{approving === take.clip_id ? 'Downloading…' : 'Use this take'}</button>
							<span class="hint credit" title={creditLine}>{creditLine}</span>
						</div>
					{:else}
						<p class="said">{take.error ?? 'Suno could not make it'}</p>
					{/if}
				</div>
			{/each}
		</section>
	{/if}
	{#if error}<p class="said" role="alert">{error}</p>{/if}
</div>

<style>
	.panel { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px 12px; color: var(--color-ink-2); font: 12.5px/1.35 var(--font-sans); }
	.head, .row { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
	.grow { flex: 1; }
	.cp { color: var(--color-ink-3); white-space: nowrap; }
	.field { display: flex; flex-direction: column; gap: 3px; }
	.field input, .field textarea { box-sizing: border-box; width: 100%; border: 0; border-radius: 5px; background: var(--color-raised); padding: 6px 8px; color: var(--color-ink); font: 11px/1.5 var(--font-mono); outline: none; resize: vertical; }
	.field input:focus, .field textarea:focus { background: var(--color-control); }
	.note { margin: 0; overflow-wrap: anywhere; color: var(--color-ink-2); font-size: 11.5px; }
	.note .cp { margin-right: 6px; }
	.warn { color: #ffb86b; }
	.hint { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink-3); font-size: 11.5px; }
	.said { margin: 0; color: #ff7a6b; font: 10.5px var(--font-mono); overflow-wrap: anywhere; }
	.takes { display: flex; flex-direction: column; gap: 8px; padding-top: 4px; }
	.takes > p { margin: 0; overflow-wrap: anywhere; }
	.take { display: flex; flex-direction: column; gap: 4px; border-radius: 5px; background: var(--color-panel); padding: 6px 8px; }
	.tname { display: flex; min-width: 0; gap: 8px; margin: 0; color: var(--color-ink); white-space: nowrap; }
	.tname .dim { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink-3); }
	.code { margin: 0; color: var(--color-ink-3); font: 10.5px var(--font-mono); white-space: nowrap; }
	.key { white-space: nowrap; }
	.key.on { color: var(--color-ink); background: var(--color-control); }
	.credit { color: var(--color-ink-2); }
	.listen { display: block; width: 100%; height: 132px; border: 0; border-radius: 5px; background: var(--color-raised); }
</style>
