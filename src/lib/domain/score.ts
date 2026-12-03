import type { ProductionState, ScoreRequest, ScoreTake } from './schemas';

/**
 * Credits one Suno score request costs (#131): `audio-create` makes two songs at suno.com's standard price. Suno's tool
 * schema gives no number and has no dry run for songs (2026-12-02), so this is the price the button shows; each
 * request also records the account's credits before and after, so the real charge is on the request.
 */
export const SCORE_REQUEST_CREDITS = 10;

/**
 * Credits Suno's vocals and instrumental split costs (#160): `audio-stems-create` in `two` mode, "5 per take for two
 * (10)", charged in the account's credits (Suno's tool description, tests/fixtures/suno/tools.json, 2026-12-02). Use
 * this take shows it beside the download credit and waits for the yes to both.
 */
export const STEM_SPLIT_CREDITS = 10;

/** A score take with its number across every request (take 1 is the first ever), and the request it came from. */
export interface NumberedTake { n: number; take: ScoreTake; request: ScoreRequest }

/** Every request kept, oldest first: the history, then the latest. */
export function scoreRequestsOf(production: Pick<ProductionState, 'score_request' | 'score_history'>): ScoreRequest[] {
	const latest = production.score_request;
	const history = (production.score_history ?? []).filter((entry) => entry.request_id !== latest?.request_id);
	return latest ? [...history, latest] : history;
}

/** Every take kept, numbered across requests (take 3, 4, 5…), oldest first. */
export function scoreTakesOf(production: Pick<ProductionState, 'score_request' | 'score_history'>): NumberedTake[] {
	let n = 0;
	return scoreRequestsOf(production).flatMap((request) => request.takes.map((take) => ({ n: ++n, take, request })));
}

/** The latest request and the history after one take is changed, wherever it sits. */
export function withTake(production: Pick<ProductionState, 'score_request' | 'score_history'>, clipId: string, change: (take: ScoreTake) => ScoreTake): { request: ScoreRequest | null; history: ScoreRequest[] } {
	const edit = (request: ScoreRequest): ScoreRequest => ({ ...request, takes: request.takes.map((take) => (take.clip_id === clipId ? change(take) : take)) });
	const latest = production.score_request ?? null;
	return { request: latest ? edit(latest) : null, history: (production.score_history ?? []).filter((entry) => entry.request_id !== latest?.request_id).map(edit) };
}

/** The used take the panel offers to clear around: used, the question not yet answered, and other takes kept. */
export function clearOffer(production: Pick<ProductionState, 'score_request' | 'score_history'>): { keep: NumberedTake; others: number } | null {
	const takes = scoreTakesOf(production);
	const keep = [...takes].reverse().find(({ take }) => take.use?.status === 'done' && !take.use.clear_asked);
	if (!keep) return null;
	const others = takes.filter(({ take }) => take.clip_id !== keep.take.clip_id && take.status !== 'making').length;
	return others ? { keep, others } : null;
}

/**
 * Clearing the others (#160, on the operator's yes): every take but the kept one leaves the list, and requests left
 * empty go too. `drop` names the files that leave our storage (the listening copies); Suno's library is never touched.
 * A request still being made is not cleared.
 */
export function clearOthers(production: Pick<ProductionState, 'score_request' | 'score_history'>, keepClipId: string): { request: ScoreRequest | null; history: ScoreRequest[]; drop: string[] } | null {
	const requests = scoreRequestsOf(production);
	if (!requests.some((request) => request.takes.some((take) => take.clip_id === keepClipId))) return null;
	const drop: string[] = [];
	const kept = requests.flatMap((request) => {
		if (request.status === 'making') return [request];
		const takes = request.takes.filter((take) => {
			if (take.clip_id === keepClipId) return true;
			if (take.music?.url) drop.push(take.music.url);
			return false;
		}).map((take) => (take.clip_id === keepClipId && take.use ? { ...take, use: { ...take.use, clear_asked: true } } : take));
		return takes.length ? [{ ...request, takes }] : [];
	});
	const latest = kept.at(-1) ?? null;
	return { request: latest, history: kept.slice(0, -1), drop };
}
