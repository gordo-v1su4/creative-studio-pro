import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { cutLength } from '$lib/domain/cuts';
import { idSchema, type Cut, type Project, type ScoreRequest } from '$lib/domain/schemas';
import type { ProjectCommandGateway } from '$lib/application/gateway';
import { commandStatus } from './http';
import { advanceScore, quoteScore, ScoreRequestError, sendScore, type ScoreDeps } from './score-takes';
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

/** Saves the request on the project; a version moved by another edit is read again once and saved on top. */
async function save(deps: ScoreRouteDeps, project: Project, request: ScoreRequest) {
	let outcome = await deps.gateway.setScoreRequest({ command: 'set_score_request', project_id: project.project_id, expected_version: project.version, request });
	if (!outcome.ok && outcome.error.code === 'CONFLICT') {
		const fresh = await deps.readProject(project.project_id);
		if (fresh) outcome = await deps.gateway.setScoreRequest({ command: 'set_score_request', project_id: fresh.project_id, expected_version: fresh.version, request });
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

/**
 * GET …/score/takes: one step of waiting on the latest request (reads the songs still being made, stores the ones
 * done). POST …/score/takes/download with `{ clip_id }` is the operator's click approving one take's download credit.
 */
export async function advanceRoute(deps: ScoreRouteDeps, rawProjectId: string | undefined, confirmDownload?: string) {
	const projectId = idSchema.safeParse(rawProjectId);
	if (!projectId.success) return fail(400, 'Invalid project id');
	const project = await deps.readProject(projectId.data);
	if (!project) return fail(404, 'Project not found');
	const current = project.production.score_request;
	if (!current) return json({ ok: true, data: project, request: null });
	if (confirmDownload && !current.takes.some((take) => take.clip_id === confirmDownload && take.status === 'needs_download_credit')) return fail(400, 'That take is not waiting for a download credit');
	if (current.status !== 'making' && !confirmDownload) return json({ ok: true, data: project, request: current });
	let next: ScoreRequest;
	try {
		next = await serially(async () => {
			// Read again inside the queue: a step that ran while this one waited may have settled the request already.
			const latest = (await deps.readProject(project.project_id))?.production.score_request;
			if (!latest || latest.request_id !== current.request_id) return current;
			return advanceScore(deps.score(project.project_id), latest, { confirm_download: confirmDownload });
		});
	} catch (cause) { return failFrom(cause); }
	if (JSON.stringify(next) === JSON.stringify(current)) return json({ ok: true, data: project, request: current });
	return save(deps, project, next);
}
