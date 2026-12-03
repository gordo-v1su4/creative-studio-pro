import type { CutMusic, ScoreRequest, ScoreTake } from '$lib/domain/schemas';
import { SCORE_REQUEST_CREDITS, STEM_SPLIT_CREDITS } from '$lib/domain/score';
import { readAccount, SunoError, missingSpendScopes, NEEDS_SPEND_SIGN_IN, type SunoSession, type SunoToolInfo } from './suno';
import type { SongGrid } from './song-grid';

/**
 * Score 2 (#131, ADR 0018): GHOSTSUNO's three fields go to Suno's `audio-create` as one request, which makes two
 * **score takes**. The price is shown first and the request is sent only from the operator's click; the app then
 * waits for both songs, keeps them in the studio store (`stored/` keys, ADR 0016) and gives each the beat grid every
 * attached song gets. Nothing here picks a take: that is Score 3 (#132).
 */

export { SCORE_REQUEST_CREDITS, STEM_SPLIT_CREDITS };

/** GHOSTSUNO's fields as the operator edited them; `title` is GHOSTSUNO's cue line. */
export interface ScoreFields { title: string; styles: string; lyrics: string; exclude: string }

/** What one request sends: the arguments, and in plain words what went and what the live schema or plan could not take. */
export interface ScoreMapping { args: Record<string, unknown>; sent: string[]; not_sent: string[] }

interface Property { maxLength?: number; minimum?: number; maximum?: number; type?: string }
const propertiesOf = (tool: SunoToolInfo | undefined): Record<string, Property> =>
	((tool?.inputSchema as { properties?: Record<string, Property> } | undefined)?.properties) ?? {};

export class ScoreRequestError extends Error {}

/**
 * The score is instrumental, and Suno sings every lyrics line that is not in brackets (heard 2026-12-03: a voice
 * reading out "60 bpm; dry frame-drum pulse…"). So nothing reaches Suno outside brackets: each loose line goes into
 * its own brackets on its own line, under its tag, the layout Suno reads best (`[Intro]` then `[low strings]`, as in
 * the operator's own GhostSuno songs). Blank lines between sections are kept, one at a time.
 */
export function instrumentalLyrics(text: string): string {
	const out: string[] = [];
	const bracket = (words: string) => { const clean = words.replace(/[\[\]]/g, '').replace(/^[\s:–—-]+|[\s:–—-]+$/g, '').trim(); if (clean) out.push(`[${clean}]`); };
	for (const raw of text.split(/\r?\n/)) {
		// Markdown the model wraps around the lyrics (code fences, bold, list dashes) never reaches Suno.
		if (/^\s*(```|~~~)/.test(raw)) continue;
		const line = raw.replace(/\*\*|__/g, '').replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim();
		if (!line) { if (out.length && out.at(-1) !== '') out.push(''); continue; }
		if (/^\[[^\[\]]*\]$/.test(line)) { out.push(line); continue; }
		// A tag with its direction on the same line ("[Drop] full hit", "[Outro]: [tail]"): tag, then direction under it.
		const tagged = line.match(/^(\[[^\[\]]+\])\s*(.+)$/);
		if (tagged) { out.push(tagged[1]); bracket(tagged[2]); continue; }
		bracket(line);
	}
	while (out.at(-1) === '') out.pop();
	return out.join('\n');
}

/**
 * Styles are what the music is; what it must not be is Exclude's job (operator, 2026-12-03: "-techno, -vocals…" and
 * "no voices" had ended up in Styles). Each comma or semicolon part that is a negative (`-x`, `no x`, `without x`,
 * `not x`) leaves Styles and joins Exclude, once.
 */
export function splitNegatives(styles: string, exclude: string): { styles: string; exclude: string } {
	const keep: string[] = [];
	const moved: string[] = [];
	for (const part of styles.split(/[,;]/).map((p) => p.trim()).filter(Boolean)) {
		const negative = part.match(/^(?:-\s*|(?:no|without|not)\s+)(.+)$/i);
		if (negative) moved.push(negative[1].trim());
		else keep.push(part);
	}
	if (!moved.length) return { styles: styles.trim(), exclude: exclude.trim() };
	const have = exclude.split(',').map((p) => p.trim()).filter(Boolean);
	const lower = new Set(have.map((p) => p.toLowerCase()));
	for (const item of moved) if (!lower.has(item.toLowerCase())) { have.push(item); lower.add(item.toLowerCase()); }
	return { styles: keep.join(', '), exclude: have.join(', ') };
}

/**
 * Maps the fields onto the live `audio-create` schema (custom mode: `style` and `lyrics`, `instrumental: true` since
 * the lyrics are instrumental section tags). Styles and lyrics are the request: if the schema cannot take either, it
 * is refused. Exclude, length and title go when the schema (and, for Exclude, the plan's advanced controls) allows,
 * and the rest is said plainly. The model is left to the plan's default.
 */
export function mapScoreRequest(tool: SunoToolInfo | undefined, fields: ScoreFields, options: { length_s: number; advanced_controls: boolean | null; key: string }): ScoreMapping {
	if (!tool) throw new ScoreRequestError('Suno has no audio-create tool right now, so no score can be asked for');
	const props = propertiesOf(tool);
	const args: Record<string, unknown> = {};
	const sent: string[] = [];
	const notSent: string[] = [];
	const fits = (name: string, text: string) => props[name] !== undefined && (props[name].maxLength === undefined || text.length <= props[name].maxLength!);
	const split = splitNegatives(fields.styles, fields.exclude);
	for (const [label, name, text] of [['Styles', 'style', split.styles], ['Lyrics', 'lyrics', instrumentalLyrics(fields.lyrics)]] as const) {
		if (!text) throw new ScoreRequestError(`${label} is empty`);
		if (!props[name]) throw new ScoreRequestError(`Suno's audio-create no longer takes ${label.toLowerCase()} (\`${name}\`), so the score cannot be asked for`);
		if (!fits(name, text)) throw new ScoreRequestError(`${label} is ${text.length} characters; Suno takes at most ${props[name].maxLength}. Shorten it.`);
		args[name] = text;
		sent.push(label);
	}
	if (props.instrumental) args.instrumental = true;
	else notSent.push('Instrumental: the schema has no instrumental switch');

	const exclude = split.exclude;
	if (exclude) {
		if (!props.negative_style) notSent.push('Exclude: Suno\'s audio-create has no field for it');
		else if (options.advanced_controls === false) notSent.push('Exclude: the plan has no advanced controls, which it needs');
		else if (!fits('negative_style', exclude)) notSent.push(`Exclude: ${exclude.length} characters, Suno takes at most ${props.negative_style.maxLength}`);
		else { args.negative_style = exclude; sent.push('Exclude'); }
	}

	if (!props.duration) notSent.push('Length: Suno\'s audio-create has no length field, so Suno chooses');
	else {
		const min = props.duration.minimum ?? 0, max = props.duration.maximum ?? Infinity;
		const target = Math.min(max, Math.max(min, Math.round(options.length_s)));
		args.duration = target;
		// Exact: the take ends where the timeline ends (ADR 0018, amended 2026-12-02).
		if (props.duration_strict) args.duration_strict = true;
		const how = props.duration_strict ? 'exact' : 'a target; Suno has no strict switch';
		sent.push(target === Math.round(options.length_s) ? `Length ${target} s (${how})` : `Length ${target} s (the cut is ${options.length_s.toFixed(1)} s; Suno takes ${min}–${max} s)`);
	}

	const title = fields.title.trim();
	if (title) {
		if (!props.title) notSent.push('Title: Suno\'s audio-create has no title field');
		else { args.title = props.title.maxLength ? title.slice(0, props.title.maxLength) : title; sent.push('Title'); }
	}
	if (props.idempotency_key) args.idempotency_key = options.key;
	return { args, sent, not_sent: notSent };
}

/** A JSON text answer (Suno's tools answer `audio-create` as text, 2026-12-02 live) is read as the object it holds. */
const parsed = (value: unknown): unknown => {
	if (typeof value !== 'string') return value;
	try { return JSON.parse(value); } catch { return value; }
};
const asRecord = (value: unknown): Record<string, unknown> => {
	const v = parsed(value);
	return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
};

/** The clip ids a creation answered with: `clip_ids`, else each of `clips`, else its own `id`. */
export function clipIdsOf(reply: unknown): string[] {
	const record = asRecord(reply);
	if (Array.isArray(record.clip_ids)) return record.clip_ids.filter((id): id is string => typeof id === 'string' && id.length > 0);
	if (Array.isArray(record.clips)) return record.clips.map((clip) => asRecord(clip).id).filter((id): id is string => typeof id === 'string' && id.length > 0);
	return typeof record.id === 'string' && record.id ? [record.id] : [];
}

export interface ClipState { id: string; status: string; title: string; error: string | null; audio_url: string | null }

/** Each clip a read answered about: every song under `clips` (`audio-wait`), or the one song (`audio-retrieve`). */
export function clipsOf(reply: unknown): ClipState[] {
	const record = asRecord(reply);
	const list = Array.isArray(record.clips) ? record.clips : [record];
	return list.map(asRecord).filter((clip) => typeof clip.id === 'string').map((clip) => ({
		id: clip.id as string,
		status: typeof clip.status === 'string' ? clip.status : (clip.error ? 'error' : 'unknown'),
		title: typeof clip.title === 'string' ? clip.title : '',
		error: typeof clip.error === 'string' ? clip.error : (typeof asRecord(clip.metadata).error_message === 'string' ? (asRecord(clip.metadata).error_message as string) : null),
		audio_url: typeof clip.audio_url === 'string' && clip.audio_url ? clip.audio_url : null
	}));
}

/** `audio-download`'s answer: a file to fetch, a download credit to approve first, or still being prepared. */
export type DownloadState = { state: 'url'; url: string } | { state: 'requires_credit' } | { state: 'processing' } | { state: 'refused'; message: string };
export function downloadOf(reply: unknown): DownloadState {
	const record = asRecord(reply);
	const said = [record.status, record.state, record.code, record.reason].filter((v): v is string => typeof v === 'string');
	if (said.includes('requires_credit')) return { state: 'requires_credit' };
	if (typeof record.url === 'string' && record.url) return { state: 'url', url: record.url };
	if (said.includes('processing')) return { state: 'processing' };
	return { state: 'refused', message: typeof record.error === 'string' ? record.error : `Suno answered the download with ${JSON.stringify(reply).slice(0, 200)}` };
}

/** Suno's own S3 bucket, where `audio-download` points a paid file (seen live 2026-12-02); this exact host only. */
const SUNO_BUCKETS = new Set(['suno-data-uploads.s3.amazonaws.com']);

/** Only Suno's own https hosts are fetched for a song file: suno.com, suno.ai and Suno's download bucket. */
export function isSunoFile(url: string): boolean {
	if (!URL.canParse(url)) return false;
	const target = new URL(url);
	const host = target.hostname.toLowerCase();
	return target.protocol === 'https:' && (SUNO_BUCKETS.has(host) || ['suno.ai', 'suno.com'].some((root) => host === root || host.endsWith(`.${root}`)));
}

/** What the score flow reaches: Suno, the studio store, a beat grid, and the clock. Tests pass stand-ins. */
export interface ScoreDeps {
	openSession(): Promise<SunoSession>;
	keep(fileName: string, bytes: Uint8Array, type?: string): Promise<{ url: string }>;
	/** Takes a kept file out of our storage (clearing the other takes, #160); Suno's library is never touched. */
	drop(url: string): Promise<void>;
	grid(bytes: Uint8Array, fileName: string): Promise<SongGrid>;
	fetch: typeof fetch;
	now(): Date;
}

/** The price and what would be sent, for the button and the not-sent line. Reads only; spends nothing. */
export interface ScoreQuote { price_credits: number; credits: number | null; can_score: boolean; reason: string | null; sent: string[]; not_sent: string[] }

export async function quoteScore(deps: ScoreDeps, fields: ScoreFields, length_s: number): Promise<ScoreQuote> {
	const session = await deps.openSession();
	try {
		const [tools, usage] = await Promise.all([session.listTools(), session.callReadTool('account-usage')]);
		const account = readAccount({}, usage);
		const missing = missingSpendScopes(session.scopes);
		let mapping: ScoreMapping | null = null;
		let reason: string | null = missing.length ? NEEDS_SPEND_SIGN_IN : null;
		try { mapping = mapScoreRequest(tools.find((tool) => tool.name === 'audio-create'), fields, { length_s, advanced_controls: account.advanced_controls, key: 'quote' }); }
		catch (cause) { if (!(cause instanceof ScoreRequestError)) throw cause; reason ??= cause.message; }
		if (!reason && account.credits !== null && account.credits < SCORE_REQUEST_CREDITS) reason = `Suno has ${account.credits} credits left; a score request costs ${SCORE_REQUEST_CREDITS}`;
		return { price_credits: SCORE_REQUEST_CREDITS, credits: account.credits, can_score: !reason, reason, sent: mapping?.sent ?? [], not_sent: mapping?.not_sent ?? [] };
	} finally {
		await session.close().catch(() => {});
	}
}

/**
 * Sends one score request: SPENDS Suno credits. The caller has the operator's click on the price shown, which must
 * still be the price (`price_credits`); a different price is refused before anything is sent.
 */
export async function sendScore(deps: ScoreDeps, input: { request_id: string; cut_id: string; fields: ScoreFields; length_s: number; price_credits: number }): Promise<ScoreRequest> {
	if (input.price_credits !== SCORE_REQUEST_CREDITS) throw new ScoreRequestError(`The price is now ${SCORE_REQUEST_CREDITS} credits, not ${input.price_credits}: nothing was sent`);
	const session = await deps.openSession();
	try {
		if (missingSpendScopes(session.scopes).length) throw new SunoError(NEEDS_SPEND_SIGN_IN, true);
		const [tools, usage] = await Promise.all([session.listTools(), session.callReadTool('account-usage')]);
		const account = readAccount({}, usage);
		const mapping = mapScoreRequest(tools.find((tool) => tool.name === 'audio-create'), input.fields, { length_s: input.length_s, advanced_controls: account.advanced_controls, key: input.request_id });
		const reply = await session.createAudio(mapping.args);
		const ids = clipIdsOf(reply);
		if (!ids.length) throw new ScoreRequestError(`Suno answered the request without any song: ${JSON.stringify(reply).slice(0, 200)}`);
		return {
			request_id: input.request_id, cut_id: input.cut_id, sent_at: deps.now().toISOString(), fields: input.fields,
			sent: mapping.sent, not_sent: mapping.not_sent, price_credits: SCORE_REQUEST_CREDITS, credits_before: account.credits,
			status: 'making', takes: ids.map((clip_id) => ({ clip_id, title: '', status: 'making' as const }))
		};
	} finally {
		await session.close().catch(() => {});
	}
}

const settled = (take: ScoreTake) => take.status !== 'making';
const SUNO_DONE = new Set(['complete']);
const SUNO_FAILED = new Set(['error', 'failed']);

/**
 * One step of waiting on a request: reads each song still being made once, keeps each finished song's listening copy
 * with its beat grid, and when every take is settled reads the credits again. Spends nothing. `first` is the number of
 * the request's first take across every request kept (take 3, 4…), for the copies' names.
 */
export async function advanceScore(deps: ScoreDeps, request: ScoreRequest, options: { first?: number } = {}): Promise<ScoreRequest> {
	const waiting = request.takes.filter((take) => take.status === 'making');
	if (!waiting.length) return request;
	const session = await deps.openSession();
	try {
		const takes = new Map(request.takes.map((take) => [take.clip_id, { ...take }]));
		const finished = new Map<string, string | null>();
		// One quick read per song (`audio-retrieve`), not `audio-wait`, which holds the request for up to 50 s: the
		// page asks again every few seconds instead, and no Suno call outlasts the 20 s limit.
		const read = await Promise.all(waiting.map((take) => session.callReadTool('audio-retrieve', { id: take.clip_id })));
		for (const clip of read.flatMap(clipsOf)) {
			const take = takes.get(clip.id);
			if (!take) continue;
			if (clip.title) take.title = clip.title.slice(0, 300);
			if (SUNO_DONE.has(clip.status)) finished.set(clip.id, clip.audio_url);
			else if (SUNO_FAILED.has(clip.status)) Object.assign(take, { status: 'failed', error: (clip.error ?? 'Suno could not make this song').slice(0, 500) });
		}
		for (const [index, take] of request.takes.entries()) {
			if (!finished.has(take.clip_id)) continue;
			const current = takes.get(take.clip_id)!;
			Object.assign(current, await storeTake(deps, session, current, (options.first ?? 1) + index, finished.get(take.clip_id) ?? null));
		}
		const next = request.takes.map((take) => takes.get(take.clip_id)!);
		const done = next.every(settled);
		let creditsAfter = request.credits_after;
		if (done) creditsAfter = readAccount({}, await session.callReadTool('account-usage').catch(() => null)).credits;
		return {
			...request,
			takes: next,
			status: done ? (next.some((take) => take.status === 'ready' || take.status === 'needs_download_credit') ? 'done' : 'failed') : 'making',
			...(done ? { credits_after: creditsAfter ?? null } : {}),
			...(done && next.every((take) => take.status === 'failed') ? { error: 'Suno could not make either take' } : {})
		};
	} finally {
		await session.close().catch(() => {});
	}
}

/** Fetches one file from Suno's own hosts; null when the address is elsewhere or the file did not come. */
async function fetchSuno(deps: ScoreDeps, url: string): Promise<Uint8Array | null> {
	if (!isSunoFile(url)) return null;
	const response = await deps.fetch(url);
	return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
}

/**
 * Keeps one finished song's listening copy (an MP3) and gives it a beat grid, so every take plays and plays against
 * the cut (#160). Suno's free download comes first; when Suno wants a download credit for it, the copy Suno itself
 * streams to its player (`audio_url`) is kept instead, and only with neither does the take wait for Use this take.
 */
async function storeTake(deps: ScoreDeps, session: SunoSession, take: ScoreTake, n: number, streamUrl: string | null): Promise<Partial<ScoreTake>> {
	// Suno's "too many downloads at once" (seen live 2026-12-03, for minutes on end) is not a failure: the copy Suno
	// streams to its player is kept instead, as for a take that wants a credit; with none, the take waits for the next look.
	let answer: unknown;
	try { answer = await session.downloadAudio(take.clip_id, false); }
	catch (cause) { if (/rate.?limit|too many downloads/i.test(cause instanceof Error ? cause.message : String(cause))) answer = { rate_limited: true }; else throw cause; }
	const limited = (answer as { rate_limited?: boolean } | null)?.rate_limited === true;
	const download: DownloadState = limited ? { state: 'requires_credit' } : downloadOf(answer);
	let url: string | null = null;
	if (download.state === 'url') {
		if (!isSunoFile(download.url)) return { status: 'failed', error: 'Suno gave a download address that is not on suno.com or suno.ai, so it was not fetched' };
		url = download.url;
	} else if (download.state === 'processing') return { status: 'making' };
	else if (download.state === 'refused') return { status: 'failed', error: download.message.slice(0, 500) };
	else if (streamUrl && isSunoFile(streamUrl)) url = streamUrl;
	else if (limited) return { status: 'making' };
	else return { status: 'needs_download_credit' };
	const response = await deps.fetch(url);
	if (!response.ok) return { status: 'making', error: `The song file answered ${response.status}; trying again` };
	const bytes = new Uint8Array(await response.arrayBuffer());
	const fileName = `${take.clip_id.slice(0, 8)}-score-take-${n}.mp3`;
	const grid = await deps.grid(bytes, fileName);
	const kept = await deps.keep(fileName, bytes, 'audio/mpeg');
	const name = `${take.title || 'Score'} · take ${n}`.slice(0, 300);
	const music: CutMusic = { url: kept.url, name, ...grid };
	return { status: 'ready', music, error: undefined };
}

/** `audio-stems-create` / `audio-stems-retrieve`'s answer: the group, where it stands, and each stem's clip, take and part. */
export interface StemGroup { id: string | null; status: string; stems: Array<{ audio_id: string; take: number; part: 'vocals' | 'instrumental' | null }> }
export function stemsOf(reply: unknown): StemGroup {
	const record = asRecord(reply);
	const list = Array.isArray(record.stems) ? record.stems : Array.isArray(record.clips) ? record.clips : [];
	const partOf = (stem: Record<string, unknown>): 'vocals' | 'instrumental' | null => {
		const said = ['part', 'stem', 'stem_type', 'type', 'name', 'label', 'kind', 'title'].map((key) => stem[key]).filter((v): v is string => typeof v === 'string').join(' ').toLowerCase();
		if (/instrument/.test(said)) return 'instrumental';
		if (/vocal/.test(said)) return 'vocals';
		return null;
	};
	return {
		id: typeof record.id === 'string' ? record.id : typeof record.group_id === 'string' ? record.group_id : null,
		status: typeof record.status === 'string' ? record.status : 'pending',
		stems: list.map(asRecord).map((stem) => ({
			audio_id: typeof stem.audio_id === 'string' ? stem.audio_id : typeof stem.id === 'string' ? stem.id : '',
			take: typeof stem.take === 'number' ? stem.take : Number(stem.take) || 1,
			part: partOf(stem)
		})).filter((stem) => stem.audio_id)
	};
}

/** One used take, one step: what changed on the take and on the song it put on the Music lane. */
export interface UseStep { take: ScoreTake; music?: CutMusic }

/**
 * Use this take (#160), one step at a time, after the operator's yes to the price (one download credit, and the stem
 * split's credits). SPENDS: `audio-download` as `wav` with `confirm` (Suno spends the download credit only if the song
 * needs one), then `audio-stems-create` in `two` mode once, keyed so a retry never pays twice.
 *
 * - `wav`: the WAV is fetched, given its beat grid and kept; it is the song returned for the Music lane, carrying
 *   the clip and the stems still to come. Suno still preparing it (or a call that ran past the time limit) waits.
 * - `stems`: the split is asked for once, then read until it leaves `pending`; take 1's vocals and instrumental are
 *   fetched from Suno's own player copy and kept with the song (never lanes). A split that fails leaves the WAV in.
 */
export async function advanceUse(deps: ScoreDeps, input: { take: ScoreTake; request_id: string; n: number; music: CutMusic | null }): Promise<UseStep> {
	const { take } = input;
	const use = take.use;
	if (!use || (use.status !== 'wav' && use.status !== 'stems')) return { take };
	const session = await deps.openSession();
	const failed = (error: string): UseStep => ({ take: { ...take, use: { ...use, status: 'failed', error: error.slice(0, 500) } } });
	try {
		if (use.status === 'wav') {
			let reply: unknown;
			try { reply = await session.downloadAudio(take.clip_id, true, 'wav'); }
			catch (cause) {
				if (cause instanceof SunoError && !cause.needsSignIn) return { take: { ...take, use: { ...use, error: 'Suno is still preparing the WAV; asking again' } } };
				throw cause;
			}
			const download = downloadOf(reply);
			if (download.state === 'processing') return { take: { ...take, use: { ...use, error: 'Suno is preparing the WAV' } } };
			if (download.state === 'requires_credit') return failed('Suno still asks a download credit for the WAV after the yes; nothing more was spent');
			if (download.state === 'refused') return failed(download.message);
			const bytes = await fetchSuno(deps, download.url);
			if (!bytes) return isSunoFile(download.url) ? { take: { ...take, use: { ...use, error: 'The WAV did not come; asking again' } } } : failed('Suno gave a WAV address that is not on suno.com or suno.ai, so it was not fetched');
			const fileName = `${take.clip_id.slice(0, 8)}-score-take-${input.n}.wav`;
			const grid = await deps.grid(bytes, fileName);
			const kept = await deps.keep(fileName, bytes, 'audio/wav');
			const music: CutMusic = { url: kept.url, name: `${take.title || 'Score'} · take ${input.n}`.slice(0, 300), ...grid, suno: { clip_id: take.clip_id, request_id: input.request_id, stems: { status: 'pending' } } };
			return { take: { ...take, use: { cut_id: use.cut_id, status: 'stems', at: use.at } }, music };
		}

		const music = input.music;
		if (!music || music.suno?.clip_id !== take.clip_id) return { take: { ...take, use: { ...use, status: 'done', error: 'The Music lane holds another song now, so the stems were not asked for' } } };
		const stems = music.suno.stems ?? { status: 'pending' as const };
		const withStems = (next: NonNullable<CutMusic['suno']>['stems']): CutMusic => ({ ...music, suno: { ...music.suno!, stems: next } });
		let group = stems.group_id ?? null;
		const stemsFailed = (error: string): UseStep => ({ take: { ...take, use: { ...use, status: 'done', error: error.slice(0, 500) } }, music: withStems({ status: 'failed', ...(group ? { group_id: group } : {}), error: error.slice(0, 500) }) });
		if (!group) {
			let reply: unknown;
			// A refusal (no credits, not on the plan) ends the split; the WAV stays on the Music lane.
			try { reply = await session.createStems(take.clip_id, `${input.request_id}:${take.clip_id}:stems-two`); }
			catch (cause) { if (cause instanceof SunoError && !cause.needsSignIn) return stemsFailed(cause.message); throw cause; }
			const created = stemsOf(reply);
			if (!created.id) return stemsFailed('Suno answered the stem split without a group');
			group = created.id;
		}
		let read: StemGroup;
		try { read = stemsOf(await session.callReadTool('audio-stems-retrieve', { id: take.clip_id, group_id: group })); }
		catch (cause) { if (cause instanceof SunoError && !cause.needsSignIn) return { take, music: withStems({ status: 'pending', group_id: group }) }; throw cause; }
		if (read.status === 'pending' || read.status === 'processing') return { take, music: withStems({ status: 'pending', group_id: group }) };
		if (read.status === 'error' || read.status === 'failed') return stemsFailed('Suno could not split the stems');
		const kept: { vocals?: { clip_id: string; url?: string }; instrumental?: { clip_id: string; url?: string } } = {};
		for (const part of ['vocals', 'instrumental'] as const) {
			const stem = read.stems.filter((entry) => entry.part === part).sort((a, b) => a.take - b.take)[0];
			if (!stem) continue;
			const clip = clipsOf(await session.callReadTool('audio-retrieve', { id: stem.audio_id }))[0];
			const bytes = clip?.audio_url ? await fetchSuno(deps, clip.audio_url) : null;
			const file = bytes ? await deps.keep(`${take.clip_id.slice(0, 8)}-score-take-${input.n}-${part}.mp3`, bytes, 'audio/mpeg') : null;
			kept[part] = { clip_id: stem.audio_id, ...(file ? { url: file.url } : {}) };
		}
		const complete = !!kept.vocals?.url && !!kept.instrumental?.url;
		return { take: { ...take, use: { cut_id: use.cut_id, status: 'done', at: use.at } }, music: withStems({ status: complete ? 'ready' : 'partial', group_id: group, ...kept }) };
	} finally {
		await session.close().catch(() => {});
	}
}
