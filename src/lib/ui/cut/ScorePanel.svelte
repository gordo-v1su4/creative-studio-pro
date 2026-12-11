<script lang="ts">
	/**
	 * Score 2 (#131, ADR 0018): GHOSTSUNO writes Suno's fields from the current cut (it need not be locked), the operator
	 * edits them, and the button shows the price before anything is sent. One click is one request to Suno, which makes
	 * two score takes; the page follows them until both are stored and plays each with its beat grid. Asking again is
	 * the same priced button.
	 *
	 * Score takes, reworked (#160): every request's takes stay (take 3, 4, 5…), newest on top in compact rows. Each shows
	 * Suno's own preview card, plays on its own (Play) or against the cut (#146; nothing placed or saved) and shows its
	 * BPM and length. Use this take says its price (one download credit, and the stem split's credits), waits for the
	 * yes, then brings the WAV onto the Music lane with the vocals and instrumental stems kept beside it, and the panel
	 * folds into its button. Once a take is used, the panel offers once to clear the others.
	 */
	import { untrack } from 'svelte';
	import type { Cut, CutMusic, Project, ScoreRequest } from '$lib/domain/schemas';
	import { cutLength } from '$lib/domain/cuts';
	import { clearOffer, SCORE_REQUEST_CREDITS, scoreTakesOf, STEM_SPLIT_CREDITS, type NumberedTake } from '$lib/domain/score';
	import { scoreVoice } from './score-voice.svelte';

	let { project, cut, canScore, downloadCredits = null, listening = null, onlisten, ondownloadcredits, onUpdated, onused, onclose }: {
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
		onUpdated: (project: Project) => void;
		/** Use this take started: the panel folds back into its button (the Sound step follows the WAV and stems in). */
		onused?: () => void;
		onclose: () => void;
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
		// A price on its way for the old fields is no longer wanted: the line must not stay on "pricing".
		const id = ++quoted;
		quoting = false;
		if (!ready) return;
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

	/** Every take kept, across requests (take 1 first); shown newest first. */
	const takes = $derived(scoreTakesOf(project.production));
	const shown = $derived([...takes].reverse());
	const offer = $derived(clearOffer(project.production));
	const coming = $derived(takes.find(({ take }) => take.use?.status === 'wav' || take.use?.status === 'stems') ?? null);
	const onLane = (clipId: string) => cut.music?.suno?.clip_id === clipId;

	/** The take asked about: Use this take waits here for the yes to its price. */
	let confirming = $state<string | null>(null);
	let using = $state<string | null>(null);
	/** Why the last Use did not go, said in that take's own row. */
	let useError = $state<{ clip_id: string; message: string } | null>(null);
	/** Spends one download credit (only if Suno asks one) and the stem split's credits: only after the yes. */
	async function useTake(clipId: string): Promise<true | string> {
		if (using !== null || coming) return 'A take is already coming in.';
		if (downloadCredits === 0) return 'No download credits are left this month.';
		using = clipId; error = null; useError = null;
		try {
			const body = await answer(await post(`/api/projects/${project.project_id}/score/takes/use`, { cut_id: cut.cut_id, clip_id: clipId, stem_credits: STEM_SPLIT_CREDITS }), 'Suno did not bring the take in');
			if (body.data) onUpdated(body.data as Project);
			confirming = null;
			void recount();
			onused?.();
			return true;
		} catch (cause) {
			const message = cause instanceof Error ? cause.message : String(cause);
			useError = { clip_id: clipId, message };
			// The take may now say why on the server too (a sign-in Use cannot go on without): read the takes again.
			try { const body = await answer(await fetch(`/api/projects/${project.project_id}/score/takes`), 'Could not read the takes'); if (body.data) onUpdated(body.data as Project); } catch { /* the row already says why */ }
			return message;
		}
		finally { using = null; }
	}
	/** Reads Suno's download credits again (read only), so the next Use this take shows what is left. */
	async function recount() {
		try {
			const body = await answer(await fetch('/api/suno/status'), 'Could not read Suno');
			const data = body.data as { state?: string; account?: { download_credits?: number | null } } | undefined;
			ondownloadcredits?.(data?.state === 'connected' ? data.account?.download_credits ?? null : null);
		} catch { /* the count stays as it was; the Suno line reads it again on its next load */ }
	}

	let clearing = $state(false);
	/** The one offer after Use: yes takes the others' files out of our storage (never Suno's library); no keeps them. */
	async function answerClear(clear: boolean) {
		if (!offer) return;
		clearing = true; error = null;
		try {
			const body = await answer(await post(`/api/projects/${project.project_id}/score/takes/clear`, { keep_clip_id: offer.keep.take.clip_id, clear }), clear ? 'Could not clear the other takes' : 'Could not keep the other takes');
			if (body.data) onUpdated(body.data as Project);
		} catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
		finally { clearing = false; }
	}

	/** Play: one take's listening copy on its own, through one player, so two takes never play over each other. */
	let audio = $state<HTMLAudioElement>();
	let playing = $state<string | null>(null);
	function play(entry: NumberedTake, toggle = true) {
		const url = entry.take.music?.url;
		if (!audio || !url) return;
		if (playing === entry.take.clip_id && toggle) { audio.pause(); return; }
		if (playing !== entry.take.clip_id) { audio.src = url; audio.currentTime = 0; }
		playing = entry.take.clip_id;
		void audio.play().catch(() => (playing = null));
	}

	/**
	 * Score by voice (#147): the voice runs these same functions, the ones the buttons call. Ask Suno and Use this take
	 * reach them only after the spoken yes to their price (ui/cut/score-voice). Take numbers run across requests (#160).
	 */
	const takeAt = (n: number) => takes[n - 1] ?? null;
	$effect(() => scoreVoice.provide({
		screen: () => ({
			filled, making, styles: fields.styles,
			ask: !canScore ? { price_credits: SCORE_REQUEST_CREDITS, credits_left: null, can: false, reason: 'Suno is not connected with score requests allowed. Connect it on the Score line first.' } : quote ? { price_credits: quote.price_credits, credits_left: quote.credits, can: quote.can_score, reason: quote.reason } : null,
			download_credits: downloadCredits,
			stem_credits: STEM_SPLIT_CREDITS,
			takes: takes.map(({ take }) => ({ status: take.status === 'ready' && !take.music ? 'failed' : take.status, used: onLane(take.clip_id) }))
		}),
		rewrite: async (text) => { note = text; await write(); return error ?? true; },
		play: (n) => { const entry = takeAt(n); if (entry) play(entry, false); },
		listen: (n) => { const entry = takeAt(n); if (entry?.take.music) onlisten?.({ clip_id: entry.take.clip_id, music: entry.take.music }); },
		ask: () => send(),
		use: (n) => { const entry = takeAt(n); return entry ? useTake(entry.take.clip_id) : Promise.resolve(`There is no take ${n}.`); }
	}));
	const creditLine = $derived(`${downloadCredits === null ? '1 download credit · Suno did not say how many are left' : `1 download credit · ${credits(downloadCredits)} left`} · stems ${STEM_SPLIT_CREDITS} credits`);

	const cutName = (r: ScoreRequest) => project.production.cuts?.find((entry) => entry.cut_id === r.cut_id)?.name ?? 'a cut no longer here';
	const charged = (r: ScoreRequest) => (r.credits_before !== null && typeof r.credits_after === 'number' ? r.credits_before - r.credits_after : null);
	const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
	const length = $derived(cutLength(cut));
	const buttonLabel = $derived.by(() => {
		if (sending) return 'Sending…';
		if (making) return 'Suno is making them…';
		return `Ask Suno · 2 takes · ${quote?.price_credits ?? SCORE_REQUEST_CREDITS} credits`;
	});
</script>

<div class="panel" role="dialog" aria-label={`Score for ${cut.name}`}>
	<div class="head"><span class="cp">Score · {cut.name} · {length.toFixed(1)} s</span><span class="grow"></span><button type="button" class="key" onclick={onclose}>Close</button></div>

	{#if takes.length}
		<section class="takes" aria-label="Score takes">
			{#if offer}
				<div class="offer" role="group" aria-label="Clear the other takes">
					<span>Take {offer.keep.n} is on the Music lane. Clear the other {offer.others === 1 ? 'take' : `${offer.others} takes`}? Their files leave the studio; Suno's library keeps them.</span>
					<span class="row">
						<button type="button" class="key" disabled={clearing} onclick={() => void answerClear(true)}>{clearing ? 'Clearing…' : 'Clear them'}</button>
						<button type="button" class="key" disabled={clearing} onclick={() => void answerClear(false)}>Keep them</button>
					</span>
				</div>
			{/if}
			{#each shown as entry, i (entry.take.clip_id)}
				{@const take = entry.take}
				{@const music = take.music}
				{#if i === 0 || shown[i - 1].request.request_id !== entry.request.request_id}
					<p class="req cp">{when(entry.request.sent_at)} · {cutName(entry.request)}{#if charged(entry.request) !== null}{' · '}Suno charged {charged(entry.request)} credits{/if}{#if entry.request.not_sent.length}{' · '}not sent: {entry.request.not_sent.join(' · ')}{/if}</p>
					{#if entry.request.error}<p class="said">{entry.request.error}</p>{/if}
				{/if}
				<div class={['take', onLane(take.clip_id) && 'used']}>
					<div class="trow">
						<span class="tn">Take {entry.n}</span>
						{#if take.title}<span class="tt" title={take.title}>{take.title}</span>{/if}
						<span class="grow"></span>
						{#if music}
							<button type="button" class={['key', playing === take.clip_id && 'on']} onclick={() => play(entry)} title="This take on its own">{playing === take.clip_id ? 'Pause' : 'Play'}</button>
							{#if listening === take.clip_id}
								<button type="button" class="key on" onclick={() => onlisten?.(null)} title="Stop the listen: the cut's own song and lanes are back as they were">Stop</button>
							{:else}
								<button type="button" class="key" disabled={!onlisten} onclick={() => onlisten?.({ clip_id: take.clip_id, music })} title="Play the picture from the start with this take on the Music lane and the Take audio lane muted, just for this listen. Nothing is placed, saved or spent.">Play against the cut</button>
							{/if}
						{/if}
						{#if take.status === 'ready' || take.status === 'needs_download_credit'}
							{#if onLane(take.clip_id) && take.use?.status !== 'failed'}
								<span class="state">{take.use?.status === 'wav' ? 'Bringing in the WAV…' : take.use?.status === 'stems' || cut.music?.suno?.stems?.status === 'pending' ? 'On the Music lane · stems coming' : 'On the Music lane'}</span>
							{:else if coming?.take.clip_id === take.clip_id}
								<span class="state">Bringing in the WAV…</span>
							{:else}
								<button type="button" class="key go" disabled={using !== null || !!coming || downloadCredits === 0} aria-expanded={confirming === take.clip_id} onclick={() => (confirming = confirming === take.clip_id ? null : take.clip_id)} title="Bring this take onto the Music lane as a WAV, with its vocals and instrumental stems kept beside it. Asks first: it spends a download credit and the stems' credits.">Use this take</button>
							{/if}
						{/if}
					</div>
					{#if music}<p class="code">{music.bpm} BPM · {music.duration_s.toFixed(1)} s · {music.beats.length} beats</p>{/if}
					{#if take.status === 'making'}<p class="hint">Suno is making it…{take.error ? ` (${take.error})` : ''}</p>{/if}
					{#if take.status === 'failed'}<p class="said">{take.error ?? 'Suno could not make it'}</p>{/if}
					{#if take.use?.error && !(confirming === take.clip_id && useError?.clip_id === take.clip_id)}<p class={take.use.status === 'failed' ? 'said' : 'hint'}>{take.use.error}</p>{/if}
					{#if confirming === take.clip_id}
						<div class="yes" role="group" aria-label={`Use take ${entry.n}?`}>
							<span class="credit">{creditLine}</span>
							<span class="row">
								<button type="button" class="key go" disabled={using !== null} onclick={() => void useTake(take.clip_id)}>{using === take.clip_id ? 'Bringing it in…' : 'Yes, use it'}</button>
								<button type="button" class="key" disabled={using !== null} onclick={() => { confirming = null; useError = null; }}>Not now</button>
							</span>
							{#if useError?.clip_id === take.clip_id}<p class="said" role="alert">{useError.message}</p>{/if}
						</div>
					{/if}
					{#if take.status !== 'failed' && take.status !== 'making'}
						<!-- Suno's own preview card on every take (#160): Take 1 used to show only our plain player because it had
						     downloaded free. Sandboxed without pop-ups: its title, cover and logo would open suno.com in a new window. -->
						<div class="cardbox"><iframe class="card" src={`https://suno.com/embed/${encodeURIComponent(take.clip_id)}`} title={`Take ${entry.n} on Suno`} loading="lazy" allow="autoplay; encrypted-media" sandbox="allow-scripts allow-same-origin"></iframe></div>
					{/if}
				</div>
			{/each}
			<audio bind:this={audio} preload="none" onpause={() => (playing = null)} onended={() => (playing = null)}></audio>
		</section>
	{/if}

	<p class="cp newreq">{takes.length ? 'Ask again' : 'Ask Suno'} · GHOSTSUNO writes Suno's fields from this cut</p>
	{#if filled}
		<label class="field"><span class="cp">Your note · what to change</span><textarea rows="2" bind:value={note} maxlength="2000" placeholder="What you heard and what you want instead, e.g. doesn't feel like a trailer; needs a pulse from the start and fewer stops"></textarea></label>
	{/if}
	<div class="row">
		<button type="button" class="key write" disabled={writing} onclick={() => void write()} title={filled && note.trim() ? 'GHOSTSUNO rewrites these fields to fix your note (the Agent model; no Suno credits)' : "GHOSTSUNO writes Suno's fields from this cut's shots and timings (the Agent model; no Suno credits)"}>{writing ? 'Writing…' : filled ? (note.trim() ? 'Write again with my note' : 'Write again') : 'Write with GHOSTSUNO'}</button>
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
		<button type="button" class="key ask" disabled={!quote?.can_score || sending || making || !filled} onclick={() => void send()} title="One request to Suno: two score takes, charged to the account's credits. Sent only on this click.">{buttonLabel}</button>
		<span class="hint">{quoting ? 'Checking the price with Suno…' : quote?.credits !== null && quote?.credits !== undefined ? `${credits(quote.credits)} left · ` : ''}Suno's standard price; its tools give no quote</span>
	</div>

	{#if error}<p class="said" role="alert">{error}</p>{/if}
</div>

<style>
	/* Glass (#160): the joined drop blurs what is behind; this is the Agent drop's own tone, dark at the top, clearing. */
	/* Dark all the way down: the drop's fading tone let a long list of takes show the timeline through it, sharp
	   (seen 2026-12-03): the drop's tone on top, a dark floor under it. */
	.panel { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px 12px; background: var(--agent-drop-tone) 0 0 / 100% var(--joined-fade, 560px) no-repeat, oklch(.1 .003 70 / .9); color: var(--color-ink-2); font: 12.5px/1.35 var(--font-sans); }
	.head, .row { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
	.grow { flex: 1; }
	.cp { color: var(--color-ink-3); white-space: nowrap; }
	.head .cp { overflow: hidden; text-overflow: ellipsis; }
	.field { display: flex; flex-direction: column; gap: 3px; }
	.field input, .field textarea { box-sizing: border-box; width: 100%; border: 0; border-radius: 5px; background: rgb(255 255 255 / 0.05); padding: 6px 8px; color: var(--color-ink); font: 11px/1.5 var(--font-mono); outline: none; resize: vertical; }
	.field input:focus, .field textarea:focus { background: rgb(255 255 255 / 0.09); }
	.note { margin: 0; overflow-wrap: anywhere; color: var(--color-ink-2); font-size: 11.5px; }
	.note .cp { margin-right: 6px; }
	.warn { color: #ffb86b; }
	.hint { min-width: 0; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink-3); font-size: 11.5px; }
	.said { margin: 0; color: #ff7a6b; font: 10.5px var(--font-mono); overflow-wrap: anywhere; }
	/* About the newest two takes show; the rest scroll inside the list, so Ask again and the fields stay in reach
	   (operator, 2026-12-03). */
	.takes { display: flex; flex-direction: column; gap: 4px; max-height: 330px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
	.newreq { margin: 6px 0 0; overflow: hidden; text-overflow: ellipsis; }
	/* A request's line over its takes; it wraps at 375 px instead of running off the panel (#146 note). */
	.req { margin: 2px 0 0; overflow-wrap: anywhere; white-space: normal; font-size: 11px; }
	/* Compact rows, like Suno's own list. */
	.take { display: flex; flex-direction: column; gap: 4px; border-radius: 6px; background: rgb(255 255 255 / 0.04); padding: 6px 8px; }
	.take.used { background: rgb(255 255 255 / 0.08); }
	.trow { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
	.tn { flex: none; color: var(--color-ink); white-space: nowrap; }
	.tt { min-width: 0; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink-3); }
	.state { color: var(--color-ink-2); font-size: 11.5px; white-space: nowrap; }
	.code { margin: 0; color: var(--color-ink-3); font: 10.5px var(--font-mono); white-space: nowrap; }
	.key { white-space: nowrap; }
	.key.on { color: var(--color-ink); background: var(--color-control); }
	/* The two actions read apart (operator, 2026-12-03): Write again green, Ask Suno in Suno's darker orange, like Suggest effects' purple. */
	.key.write { background: oklch(.33 .08 150); color: #c9f5d6; }
	.key.write:hover:not(:disabled) { background: oklch(.38 .09 150); }
	.key.ask { background: oklch(.42 .13 45); color: #ffe2cc; }
	.key.ask:hover:not(:disabled) { background: oklch(.47 .14 45); }
	.credit { min-width: 0; color: var(--color-ink-2); font-size: 11.5px; }
	.yes .said { flex-basis: 100%; }
	.yes, .offer { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; border-radius: 5px; background: rgb(255 255 255 / 0.06); padding: 6px 8px; }
	.offer { color: var(--color-ink-2); font-size: 11.5px; }
	/* Suno's card is a fixed 132px layout that crops when shorter, so it is laid out at twice the width and drawn at half
	   scale: a 66px card with everything in it (operator, 2026-12-03: half as big). It never shrinks in a long list,
	   and its bright blue and pink are muted into the studio's dark. */
	.cardbox { flex: none; height: 66px; overflow: hidden; border-radius: 5px; }
	.card { display: block; width: 200%; height: 132px; border: 0; background: rgb(0 0 0 / 0.3); transform: scale(.5); transform-origin: 0 0; filter: saturate(.3) brightness(.85) contrast(1.05); }
</style>
