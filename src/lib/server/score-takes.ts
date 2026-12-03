import type { CutMusic, ScoreRequest, ScoreTake } from '$lib/domain/schemas';
import { SCORE_REQUEST_CREDITS } from '$lib/domain/score';
import { readAccount, SunoError, missingSpendScopes, NEEDS_SPEND_SIGN_IN, type SunoSession, type SunoToolInfo } from './suno';
import type { SongGrid } from './song-grid';

/**
 * Score 2 (#131, ADR 0018): GHOSTSUNO's three fields go to Suno's `audio-create` as one request, which makes two
 * **score takes**. The price is shown first and the request is sent only from the operator's click; the app then
 * waits for both songs, keeps them in the studio store (`stored/` keys, ADR 0016) and gives each the beat grid every
 * attached song gets. Nothing here picks a take: that is Score 3 (#132).
 */

export { SCORE_REQUEST_CREDITS };

/** GHOSTSUNO's fields as the operator edited them; `title` is GHOSTSUNO's cue line. */
export interface ScoreFields { title: string; styles: string; lyrics: string; exclude: string }

/** What one request sends: the arguments, and in plain words what went and what the live schema or plan could not take. */
export interface ScoreMapping { args: Record<string, unknown>; sent: string[]; not_sent: string[] }

interface Property { maxLength?: number; minimum?: number; maximum?: number; type?: string }
const propertiesOf = (tool: SunoToolInfo | undefined): Record<string, Property> =>
	((tool?.inputSchema as { properties?: Record<string, Property> } | undefined)?.properties) ?? {};

export class ScoreRequestError extends Error {}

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
	for (const [label, name, text] of [['Styles', 'style', fields.styles.trim()], ['Lyrics', 'lyrics', fields.lyrics.trim()]] as const) {
		if (!text) throw new ScoreRequestError(`${label} is empty`);
		if (!props[name]) throw new ScoreRequestError(`Suno's audio-create no longer takes ${label.toLowerCase()} (\`${name}\`), so the score cannot be asked for`);
		if (!fits(name, text)) throw new ScoreRequestError(`${label} is ${text.length} characters; Suno takes at most ${props[name].maxLength}. Shorten it.`);
		args[name] = text;
		sent.push(label);
	}
	if (props.instrumental) args.instrumental = true;
	else notSent.push('Instrumental: the schema has no instrumental switch');

	const exclude = fields.exclude.trim();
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

export interface ClipState { id: string; status: string; title: string; error: string | null }

/** Each clip a read answered about: every song under `clips` (`audio-wait`), or the one song (`audio-retrieve`). */
export function clipsOf(reply: unknown): ClipState[] {
	const record = asRecord(reply);
	const list = Array.isArray(record.clips) ? record.clips : [record];
	return list.map(asRecord).filter((clip) => typeof clip.id === 'string').map((clip) => ({
		id: clip.id as string,
		status: typeof clip.status === 'string' ? clip.status : (clip.error ? 'error' : 'unknown'),
		title: typeof clip.title === 'string' ? clip.title : '',
		error: typeof clip.error === 'string' ? clip.error : (typeof asRecord(clip.metadata).error_message === 'string' ? (asRecord(clip.metadata).error_message as string) : null)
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
	keep(fileName: string, bytes: Uint8Array): Promise<{ url: string }>;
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
 * One step of waiting on a request: reads each song still being made once, stores each finished song with its beat grid, and when every take is settled reads the credits again.
 * `confirm_download` names a take whose download credit the operator approved. Spends nothing else.
 */
export async function advanceScore(deps: ScoreDeps, request: ScoreRequest, options: { confirm_download?: string } = {}): Promise<ScoreRequest> {
	const waiting = request.takes.filter((take) => take.status === 'making' || (take.status === 'needs_download_credit' && take.clip_id === options.confirm_download));
	if (!waiting.length) return request;
	const session = await deps.openSession();
	try {
		const takes = new Map(request.takes.map((take) => [take.clip_id, { ...take }]));
		const making = waiting.filter((take) => take.status === 'making').map((take) => take.clip_id);
		const finished = new Set(waiting.filter((take) => take.status === 'needs_download_credit').map((take) => take.clip_id));
		if (making.length) {
			// One quick read per song (`audio-retrieve`), not `audio-wait`, which holds the request for up to 50 s: the
			// page asks again every few seconds instead, and no Suno call outlasts the 20 s limit.
			const read = await Promise.all(making.map((id) => session.callReadTool('audio-retrieve', { id })));
			for (const clip of read.flatMap(clipsOf)) {
				const take = takes.get(clip.id);
				if (!take) continue;
				if (clip.title) take.title = clip.title.slice(0, 300);
				if (SUNO_DONE.has(clip.status)) finished.add(clip.id);
				else if (SUNO_FAILED.has(clip.status)) Object.assign(take, { status: 'failed', error: (clip.error ?? 'Suno could not make this song').slice(0, 500) });
			}
		}
		for (const [index, take] of request.takes.entries()) {
			if (!finished.has(take.clip_id)) continue;
			const current = takes.get(take.clip_id)!;
			Object.assign(current, await storeTake(deps, session, current, index, current.clip_id === options.confirm_download));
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

/** Downloads one finished song, keeps it in the studio store and gives it a beat grid. */
async function storeTake(deps: ScoreDeps, session: SunoSession, take: ScoreTake, index: number, confirm: boolean): Promise<Partial<ScoreTake>> {
	const download = downloadOf(await session.downloadAudio(take.clip_id, confirm));
	if (download.state === 'requires_credit') return { status: 'needs_download_credit' };
	if (download.state === 'processing') return { status: 'making' };
	if (download.state === 'refused') return { status: 'failed', error: download.message.slice(0, 500) };
	if (!isSunoFile(download.url)) return { status: 'failed', error: 'Suno gave a download address that is not on suno.com or suno.ai, so it was not fetched' };
	const response = await deps.fetch(download.url);
	if (!response.ok) return { status: 'making', error: `The song file answered ${response.status}; trying again` };
	const bytes = new Uint8Array(await response.arrayBuffer());
	const fileName = `${take.clip_id.slice(0, 8)}-score-take-${index + 1}.mp3`;
	const grid = await deps.grid(bytes, fileName);
	const kept = await deps.keep(fileName, bytes);
	const name = `${take.title || 'Score'} · take ${index + 1}`.slice(0, 300);
	const music: CutMusic = { url: kept.url, name, ...grid };
	return { status: 'ready', music, error: undefined };
}
