import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { cutLength } from '$lib/domain/cuts';
import { idSchema, type Cut, type CutMusic, type Project, type ScoreRequest } from '$lib/domain/schemas';
import { clearOthers, scoreRequestsOf, scoreTakesOf, STEM_SPLIT_CREDITS, withTake } from '$lib/domain/score';
import type { ProjectCommandGateway } from '$lib/application/gateway';
import { commandStatus } from './http';
import { advanceScore, advanceUse, quoteScore, ScoreRequestError, sendScore, type ScoreDeps } from './score-takes';
import { serially, SunoError } from './suno';
import { SilentSongError } from './song-grid';

/**
 * The bodies of the Score routes (#131), with their reach passed in so a test runs them on a temp store and a fake
 * Suno. Every Suno step runs through `serially`, like the sign-in, so two pages never refresh the sign-in at once.
 */
export interface ScoreRouteDeps {
	readProject(projectId: string): Promise<Project | null>;
	gateway: ProjectCommandGateway;
	/** Suno, the studio store and the beat grid for this project. */
	score(projectId: string): ScoreDeps;
}

export const scoreFieldsSchema = z.object({
	title: z.string().max(300).default(''),
	styles: z.string().max(5000),
	lyrics: z.string().max(5000),
	exclude: z.string().max(5000).default('')
});

/** After this long a request still 'making' no longer blocks a new one (Suno usually takes a minute or two). */
const STALE_MS = 30 * 60 * 1000;

const fail = (status: number, message: string, extra: Record<string, unknown> = {}) =>
	json({ ok: false, error: { code: status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'INVALID_COMMAND', message, retryable: status >= 500, source: 'suno', ...extra } }, { status });

function failFrom(cause: unknown) {
	if (cause instanceof SunoError) return fail(cause.needsSignIn ? 401 : 502, cause.message, { needs_sign_in: cause.needsSignIn });
	if (cause instanceof ScoreRequestError || cause instanceof SilentSongError) return fail(422, cause.message);
	return fail(502, cause instanceof Error ? cause.message : 'Suno could not be reached');
}

type Found = { ok: true; project: Project; cut: Cut } | { ok: false; error: Response };
async function projectAndCut(deps: ScoreRouteDeps, rawProjectId: string | undefined, rawCutId: unknown): Promise<Found> {
	const projectId = idSchema.safeParse(rawProjectId);
	if (!projectId.success) return { ok: false, error: fail(400, 'Invalid project id') };
	const project = await deps.readProject(projectId.data);
	if (!project) return { ok: false, error: fail(404, 'Project not found') };
	const cutId = idSchema.safeParse(rawCutId);
	const cut = cutId.success ? project.production.cuts?.find((entry) => entry.cut_id === cutId.data) : undefined;
	if (!cut) return { ok: false, error: fail(404, 'That cut is not in this project') };
	return { ok: true, project, cut };
}

/**
 * Saves the request on the project (and, when given, the history as it now stands and a used take's song on a cut's
 * Music lane, in the same change); a version moved by another edit is read again once and saved on top.
 */
async function save(deps: ScoreRouteDeps, project: Project, request: ScoreRequest | null, change: { history?: ScoreRequest[]; cut_music?: { cut_id: string; music: CutMusic } } = {}) {
	const command = (version: number) => ({ command: 'set_score_request', project_id: project.project_id, expected_version: version, request, ...change });
	let outcome = await deps.gateway.setScoreRequest(command(project.version));
	if (!outcome.ok && outcome.error.code === 'CONFLICT') {
		const fresh = await deps.readProject(project.project_id);
		if (fresh) outcome = await deps.gateway.setScoreRequest(command(fresh.version));
	}
	return outcome.ok ? json({ ok: true, data: outcome.data, request }) : json(outcome, { status: commandStatus(outcome.error) });
}

/** POST …/score/takes/quote: the price and what would be sent. Reads only; spends nothing. */
export async function quoteRoute(deps: ScoreRouteDeps, projectId: string | undefined, request: Request) {
	const body = z.object({ cut_id: idSchema, fields: scoreFieldsSchema }).safeParse(await request.json().catch(() => null));
	if (!body.success) return fail(400, 'Send the cut id and the three fields');
	const found = await projectAndCut(deps, projectId, body.data.cut_id);
	if (!found.ok) return found.error;
	try {
		const quote = await serially(() => quoteScore(deps.score(found.project.project_id), body.data.fields, cutLength(found.cut)));
		return json({ ok: true, data: quote });
	} catch (cause) { return failFrom(cause); }
}

/**
 * POST …/score/takes: one score request. SPENDS Suno credits: the page sends it only from the click on the priced
 * button, with the price it showed. `request_id` is the page's, kept for a retry, so a retry after a timeout replays
 * the first request instead of paying twice (Suno's idempotency key).
 */
export async function sendRoute(deps: ScoreRouteDeps, projectId: string | undefined, request: Request) {
	const body = z.object({ cut_id: idSchema, request_id: idSchema, fields: scoreFieldsSchema, price_credits: z.number().nonnegative() }).safeParse(await request.json().catch(() => null));
	if (!body.success) return fail(400, 'Send the cut id, the request id, the three fields and the price shown');
	const found = await projectAndCut(deps, projectId, body.data.cut_id);
	if (!found.ok) return found.error;
	const last = found.project.production.score_request;
	// A request still being made blocks another, unless Suno has said nothing about it for half an hour.
	if (last?.status === 'making' && Date.now() - Date.parse(last.sent_at) < STALE_MS) return fail(409, 'Suno is still making the last request\'s takes');
	let made: ScoreRequest;
	try {
		made = await serially(() => sendScore(deps.score(found.project.project_id), { request_id: body.data.request_id, cut_id: found.cut.cut_id, fields: body.data.fields, length_s: cutLength(found.cut), price_credits: body.data.price_credits }));
	} catch (cause) { return failFrom(cause); }
	return save(deps, found.project, made);
}

/** A used take still on its way in (the WAV, then the stems), if any; one at a time. */
const usingNow = (project: Project) => scoreTakesOf(project.production).find(({ take }) => take.use?.status === 'wav' || take.use?.status === 'stems') ?? null;

/** One Use step for the take being used, saved with its song on the cut's Music lane. Spends only what the yes allowed. */
async function stepUse(deps: ScoreRouteDeps, project: Project, clipId: string) {
	const latest = await deps.readProject(project.project_id) ?? project;
	const found = scoreTakesOf(latest.production).find(({ take }) => take.clip_id === clipId);
	if (!found?.take.use) return null;
	const cut = latest.production.cuts?.find((entry) => entry.cut_id === found.take.use!.cut_id);
	const step = await advanceUse(deps.score(project.project_id), { take: found.take, request_id: found.request.request_id, n: found.n, music: cut?.music ?? null });
	if (JSON.stringify(step.take) === JSON.stringify(found.take) && !step.music) return { project: latest, changed: false };
	const { request, history } = withTake(latest.production, clipId, () => step.take);
	return { project: latest, changed: true, request, history, cut_music: step.music && cut ? { cut_id: cut.cut_id, music: step.music } : undefined };
}

/**
 * A Use that cannot go on without the operator (Suno signed out, or the sign-in lacks the scopes) ends as failed, so the
 * page stops asking; Use this take can be pressed again after Connect. Other errors (the network) leave it to retry.
 */
async function endUse(deps: ScoreRouteDeps, projectId: string, clipId: string, cause: unknown) {
	if (!(cause instanceof SunoError && cause.needsSignIn)) return;
	const latest = await deps.readProject(projectId);
	if (!latest) return;
	const { request, history } = withTake(latest.production, clipId, (take) => (take.use && (take.use.status === 'wav' || take.use.status === 'stems') ? { ...take, use: { ...take.use, status: 'failed', error: cause.message.slice(0, 500) } } : take));
	await save(deps, latest, request, { history });
}

/**
 * GET …/score/takes: one step of waiting on the latest request (reads the songs still being made, keeps their
 * listening copies), and one step of a used take still on its way in (the WAV, then the stems). Spends only what a
 * Use yes already allowed.
 */
export async function advanceRoute(deps: ScoreRouteDeps, rawProjectId: string | undefined) {
	const projectId = idSchema.safeParse(rawProjectId);
	if (!projectId.success) return fail(400, 'Invalid project id');
	const project = await deps.readProject(projectId.data);
	if (!project) return fail(404, 'Project not found');
	const current = project.production.score_request ?? null;
	const using = usingNow(project);
	if (current?.status !== 'making' && !using) return json({ ok: true, data: project, request: current });
	try {
		if (current?.status === 'making') {
			const next = await serially(async () => {
				// Read again inside the queue: a step that ran while this one waited may have settled the request already.
				const latest = (await deps.readProject(project.project_id))?.production;
				if (!latest?.score_request || latest.score_request.request_id !== current.request_id) return current;
				const first = scoreRequestsOf(latest).slice(0, -1).reduce((sum, request) => sum + request.takes.length, 0) + 1;
				return advanceScore(deps.score(project.project_id), latest.score_request, { first });
			});
			if (JSON.stringify(next) !== JSON.stringify(current)) {
				const saved = await save(deps, project, next);
				if (!using || !saved.ok) return saved;
			}
		}
		if (using) {
			const step = await serially(() => stepUse(deps, project, using.take.clip_id));
			if (step?.changed) return save(deps, step.project, step.request ?? null, { history: step.history, cut_music: step.cut_music });
		}
	} catch (cause) {
		if (using) await endUse(deps, project.project_id, using.take.clip_id, cause);
		return failFrom(cause);
	}
	const fresh = await deps.readProject(project.project_id) ?? project;
	return json({ ok: true, data: fresh, request: fresh.production.score_request ?? null });
}

/**
 * POST …/score/takes/use: Use this take (#160), the operator's yes (click or voice) to its price: one download credit
 * (spent only if Suno asks one) and the stem split's credits, sent back as shown (`stem_credits`). Starts the WAV,
 * then the stems; the WAV goes on the cut's Music lane, the stems are kept with it.
 */
export async function useRoute(deps: ScoreRouteDeps, projectId: string | undefined, request: Request) {
	const body = z.object({ cut_id: idSchema, clip_id: z.string().min(1).max(200), stem_credits: z.number().nonnegative() }).safeParse(await request.json().catch(() => null));
	if (!body.success) return fail(400, 'Send the cut id, the take and the price shown');
	const found = await projectAndCut(deps, projectId, body.data.cut_id);
	if (!found.ok) return found.error;
	if (body.data.stem_credits !== STEM_SPLIT_CREDITS) return fail(409, `The stems now cost ${STEM_SPLIT_CREDITS} credits, not ${body.data.stem_credits}: nothing was spent`);
	const take = scoreTakesOf(found.project.production).find((entry) => entry.take.clip_id === body.data.clip_id)?.take;
	if (!take) return fail(404, 'That take is not kept here');
	if (take.status !== 'ready' && take.status !== 'needs_download_credit') return fail(400, 'That take is not finished');
	const busy = usingNow(found.project);
	if (busy && busy.take.clip_id !== take.clip_id) return fail(409, `Take ${busy.n} is still coming in`);
	if (take.use?.status === 'done' && found.cut.music?.suno?.clip_id === take.clip_id) return fail(400, 'That take is already on the Music lane');
	let started = found.project;
	if (!busy) {
		const { request, history } = withTake(found.project.production, take.clip_id, (entry) => ({ ...entry, use: { cut_id: found.cut.cut_id, status: 'wav', at: new Date().toISOString() } }));
		const saved = await save(deps, found.project, request, { history });
		if (!saved.ok) return saved;
		started = await deps.readProject(found.project.project_id) ?? found.project;
	}
	try {
		const step = await serially(() => stepUse(deps, started, take.clip_id));
		if (step?.changed) return save(deps, step.project, step.request ?? null, { history: step.history, cut_music: step.cut_music });
	} catch (cause) {
		await endUse(deps, found.project.project_id, take.clip_id, cause);
		return failFrom(cause);
	}
	return json({ ok: true, data: started, request: started.production.score_request ?? null });
}

/**
 * POST …/score/takes/clear: the answer to the one offer after a take is used. `clear: true` (the operator's yes)
 * takes every other take off the list and its listening copy out of our storage; Suno's library is never touched.
 * `clear: false` keeps them and the offer is not made again.
 */
export async function clearRoute(deps: ScoreRouteDeps, rawProjectId: string | undefined, request: Request) {
	const body = z.object({ keep_clip_id: z.string().min(1).max(200), clear: z.boolean() }).safeParse(await request.json().catch(() => null));
	if (!body.success) return fail(400, 'Send the take kept and the answer');
	const projectId = idSchema.safeParse(rawProjectId);
	if (!projectId.success) return fail(400, 'Invalid project id');
	const project = await deps.readProject(projectId.data);
	if (!project) return fail(404, 'Project not found');
	const keep = scoreTakesOf(project.production).find(({ take }) => take.clip_id === body.data.keep_clip_id);
	if (!keep) return fail(404, 'That take is not kept here');
	if (!body.data.clear) {
		const { request, history } = withTake(project.production, keep.take.clip_id, (take) => (take.use ? { ...take, use: { ...take.use, clear_asked: true } } : take));
		return save(deps, project, request, { history });
	}
	const cleared = clearOthers(project.production, keep.take.clip_id);
	if (!cleared) return fail(404, 'That take is not kept here');
	const saved = await save(deps, project, cleared.request, { history: cleared.history });
	if (saved.ok) {
		const reach = deps.score(project.project_id);
		// Only after the list is saved, so a file never leaves while a take still points at it.
		await Promise.all(cleared.drop.map((url) => reach.drop(url).catch(() => {})));
	}
	return saved;
}
