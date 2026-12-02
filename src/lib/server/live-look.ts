import { z } from 'zod';
import { idSchema, type Project } from '$lib/domain/schemas';
import { cutLength, cutsOf } from '$lib/domain/cuts';
import { TASK_MAX } from '$lib/domain/live-delegation';
import { CUT_SYSTEM, LOOK_SYSTEM, cutAdviceSchema, cutFrameTimes, cutPointOf, cutPrompt, cutSpoken, lookPrompt, lookSchema, trimsFor, type CutCard } from '$lib/domain/live-look';
import { readScreenState, screenContext } from '$lib/domain/screen-context';
import { shotCode, shortName } from '$lib/domain/shot-card';
import { pickFor, takesFor } from '$lib/domain/takes';
import { generateStructured, type ModelImage } from './model-provider';
import { grabCutFrames, grabFrame } from './cut-frames';
import { blindMessage, type WatchDeps } from './live-watch';
import type { Turn } from './conversation-store';

/**
 * Live chat 13 (#101 / V1S-578): the Agent looks at the screen for the voice (rules in domain/live-look).
 *
 * POST `…/live-chat/look`: one frame from the app's own media (under the cut's playhead, or the take on screen at
 * the viewer's playhead) and the ask go to the project's Agent model; its answer, naming the shot, is saved as one
 * Agent turn and said by the voice.
 *
 * POST `…/live-chat/cut`: the cut point on screen with a few frames each side goes to the Agent, whose call (a trim,
 * a new shot, or keep) lands as a cut card. The trims come back for the browser to apply as an undoable board move;
 * nothing here changes the project, a saved cut, or anything outside the app.
 */

export const LOOK_TIMEOUT_MS = 120_000;
export const CUT_TIMEOUT_MS = 240_000;

export type LookDeps = WatchDeps;

const body = z.object({
	delegation_id: z.string().regex(/^[\w-]+$/).max(200),
	thread_id: z.string().min(1).max(200).optional(),
	task: z.string().trim().min(1).max(TASK_MAX),
	screen: z.unknown().optional()
});

type Result = { status: number; body: unknown };
const fail = (status: number, message: string, code?: string): Result => ({ status, body: { ok: false, error: { message, ...(code ? { code } : {}) } } });

const clock = (seconds: number) => `${Math.floor(Math.max(0, seconds) / 60)}:${String(Math.floor(Math.max(0, seconds) % 60)).padStart(2, '0')}`;

async function setup(deps: LookDeps, projectId: string, raw: unknown) {
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id');
	const parsed = body.safeParse(raw);
	if (!parsed.success) return fail(400, 'Send { delegation_id, task, thread_id?, screen }');
	const project = await deps.readProject(projectId);
	if (!project) return fail(404, 'Project not found');
	return { project, data: parsed.data, screen: readScreenState(parsed.data.screen) };
}

async function visionModel(deps: LookDeps, project: Project) {
	const model = await deps.model(project);
	if (!model.ok) return fail(503, `No Agent model: ${model.message}`);
	if (model.vision === false) return fail(422, blindMessage(model.client.choice.model), 'NO_IMAGES');
	return model;
}

const refusedImages = (message: string) => /image|vision|multimodal|image_url|file part/i.test(message) && !/broke the answer rules/.test(message);

async function save(deps: LookDeps, projectId: string, threadId: string | undefined, turn: Turn) {
	const thread = (threadId ? await deps.store.read(projectId, threadId) : null) ?? (await deps.store.current(projectId));
	await deps.store.saveTurns(projectId, thread.thread_id, [turn]);
	return thread.thread_id;
}

/** The one frame on screen: under the cut's playhead, or the take on screen (or the selected shot's pick). */
async function frameOnScreen(deps: LookDeps, project: Project, screen: ReturnType<typeof readScreenState>): Promise<{ ok: true; image: ModelImage; what: string; label: string } | { ok: false; message: string }> {
	if (screen?.stage === 'cut' && screen.cut) {
		const cut = cutsOf(project.production).find((entry) => entry.cut_id === screen.cut!.cut_id);
		if (!cut) return { ok: false, message: 'that cut is not in the project any more' };
		const version = screen.cut.version && screen.cut.version !== cut.version ? cut.versions?.find((entry) => entry.version === screen.cut!.version) : null;
		const length = cutLength(version ?? cut);
		const at = Math.max(0, Math.min(length - 0.04, screen.cut.time_s));
		const grabbed = await grabCutFrames(deps.frames, project, { cut_id: cut.cut_id, version: screen.cut.version ?? null, from_s: Math.max(0, at - 0.02), to_s: Math.min(length, at + 0.02), count: 1 });
		if (!grabbed.ok) return grabbed;
		const frame = grabbed.frames[0];
		if (!frame?.image) return { ok: false, message: `the playhead is on ${frame ? `${shortName(frame.code)}, which has no picture yet (a slate)` : 'nothing'}` };
		const label = `${shortName(frame.code)}${frame.title ? ` "${frame.title}"` : ''}, in cut "${cut.name}" at ${clock(at)}`;
		return { ok: true, image: frame.image, what: `the frame under the playhead: ${label}`, label };
	}
	const card = screen?.shot_id ? project.production.cards.find((entry) => entry.card_id === screen.shot_id) : null;
	const takeId = screen?.take_id ?? (card ? pickFor(project.production, card)?.asset_id : null) ?? null;
	const take = takeId ? project.production.assets.find((asset) => asset.asset_id === takeId) : null;
	const owner = take ? project.production.cards.find((entry) => entry.card_id === take.card_id) : null;
	if (!take || !owner || take.kind === 'audio') return { ok: false, message: card ? `${shortName(shotCode(project, card))} has no take to look at yet` : 'nothing is on screen to look at: select a shot or open a take, or open the cut on the Cut stage' };
	const source = await deps.frames.sourceFor(take);
	if (!source) return { ok: false, message: "that take's file can't be found in the project" };
	const n = takesFor(project.production, owner.card_id, true).findIndex((entry) => entry.asset_id === take.asset_id) + 1;
	const at = take.kind === 'image' ? 0 : Math.max(0, Math.min((take.duration_s ?? Infinity) - 0.04, screen?.take_time_s ?? take.in_s ?? 0));
	const data = await (deps.frames.grab ?? grabFrame)(source, at);
	const label = `${shortName(shotCode(project, owner))} "${owner.title}", take ${n}${take.kind === 'image' ? ' (a still)' : ` at ${clock(at)}`}`;
	return { ok: true, image: { data, mediaType: 'image/jpeg' }, what: label, label };
}

/** "What's in this shot?": one frame to the Agent; its answer names the shot. */
export async function handleLook(deps: LookDeps, projectId: string, raw: unknown): Promise<Result> {
	const ready = await setup(deps, projectId, raw);
	if ('status' in ready) return ready;
	const { project, data, screen } = ready;
	const model = await visionModel(deps, project);
	if ('status' in model) return model;
	const frame = await frameOnScreen(deps, project, screen).catch((cause) => ({ ok: false as const, message: `the frame could not be taken: ${cause instanceof Error ? cause.message : String(cause)}` }));
	if (!frame.ok) return fail(409, frame.message, 'NO_FRAME');

	let answer: string;
	try {
		const reply = await generateStructured(model.client, { system: LOOK_SYSTEM, prompt: lookPrompt({ ask: data.task, what: frame.what, screen: screenContext(project, screen) }), images: [frame.image], maxOutputTokens: 800, timeoutMs: deps.timeoutMs ?? LOOK_TIMEOUT_MS }, (value) => lookSchema.parse(value));
		answer = reply.answer;
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : String(cause);
		if (refusedImages(message)) return fail(422, blindMessage(model.client.choice.model), 'NO_IMAGES');
		return fail(502, `the Agent could not look at it: ${message.slice(0, 300)}`);
	}
	const text = `${frame.label}: ${answer}`;
	const turn: Turn = { id: `agent-look-${data.delegation_id}`, role: 'assistant', parts: [{ type: 'text', text }], metadata: { delegated: data.delegation_id } };
	const threadId = await save(deps, projectId, data.thread_id, turn);
	return { status: 200, body: { ok: true, data: { thread_id: threadId, turn, summary: text, cards: 0 } } };
}

/** "Find a better place to cut": the cut point and frames each side to the Agent; a cut card with its call. */
export async function handleCut(deps: LookDeps, projectId: string, raw: unknown): Promise<Result> {
	const ready = await setup(deps, projectId, raw);
	if ('status' in ready) return ready;
	const { project, data, screen } = ready;
	const found = cutPointOf(project, screen, data.task);
	if (!found.ok) return fail(409, found.message, 'NO_CUT_POINT');
	const { point } = found;
	const model = await visionModel(deps, project);
	if ('status' in model) return model;

	const grab = deps.frames.grab ?? grabFrame;
	const images: ModelImage[] = [];
	const frames: { side: 'outgoing' | 'incoming'; at_s: number; kept: boolean; image: number | null }[] = [];
	for (const time of cutFrameTimes(point)) {
		const side = time.side === 'outgoing' ? point.outgoing : point.incoming;
		const take = side.take_id ? project.production.assets.find((asset) => asset.asset_id === side.take_id) : null;
		const source = take ? await deps.frames.sourceFor(take) : null;
		const bytes = source ? await grab(source, time.at_s).catch(() => null) : null;
		if (bytes) images.push({ data: bytes, mediaType: 'image/jpeg' });
		frames.push({ ...time, image: bytes ? images.length : null });
	}
	if (!images.length) return fail(422, 'neither shot at that cut has a picture to look at yet (slates or missing files)');

	let advice;
	try {
		advice = await generateStructured(model.client, { system: CUT_SYSTEM, prompt: cutPrompt({ ask: data.task, point, frames, screen: screenContext(project, screen) }), images, maxOutputTokens: 1200, timeoutMs: deps.timeoutMs ?? CUT_TIMEOUT_MS }, (value) => cutAdviceSchema.parse(value));
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : String(cause);
		if (refusedImages(message)) return fail(422, blindMessage(model.client.choice.model), 'NO_IMAGES');
		return fail(502, `the Agent could not judge the cut: ${message.slice(0, 300)}`);
	}

	const trims = trimsFor(point, advice, project.production.assets);
	// A trim outside the takes (or no real move) changes nothing: said as such, not applied.
	const call = advice.call === 'trim' && !trims.length ? 'keep' : advice.call === 'new_shot' && !advice.shot ? 'keep' : advice.call;
	const card: CutCard = {
		ok: true, card: 'cut', where: point.where,
		outgoing: { code: point.outgoing.code, title: point.outgoing.title },
		incoming: { code: point.incoming.code, title: point.incoming.title },
		call, say: advice.call !== call ? `${advice.say} (The trim it named was outside the takes, so nothing changed.)`.slice(0, 600) : advice.say,
		trims, shot: call === 'new_shot' ? advice.shot ?? null : null, frames: images.length
	};
	const turn: Turn = { id: `agent-cut-${data.delegation_id}`, role: 'assistant', parts: [{ type: 'text', text: card.say }, { type: 'data-cut', data: card }], metadata: { delegated: data.delegation_id } };
	const threadId = await save(deps, projectId, data.thread_id, turn);
	return { status: 200, body: { ok: true, data: { thread_id: threadId, turn, card, summary: cutSpoken(card, null), cards: 1 } } };
}
