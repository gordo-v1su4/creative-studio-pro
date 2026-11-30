import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { idSchema, type Project } from '$lib/domain/schemas';
import { cutLength, cutsOf } from '$lib/domain/cuts';
import { TASK_MAX } from '$lib/domain/live-delegation';
import { WATCH_FRAMES, WATCH_SYSTEM, verdictSchema, watchPrompt, watchStretch, type VerdictCard } from '$lib/domain/live-watch';
import { readScreenState, screenContext } from '$lib/domain/screen-context';
import { shortName } from '$lib/domain/shot-card';
import { generateStructured, type AgentModelClient, type ModelImage } from './model-provider';
import { grabCutFrames, type CutFrameDeps } from './cut-frames';
import type { ConversationStore, Turn } from './conversation-store';

/**
 * Live chat 9 (#96 / V1S-574, ADR 0014): a watch job the voice handed over ("let me watch it"). Stills of the
 * stretch of the cut around the playhead (`WATCH_FRAMES` of them, `WATCH_WIDTH` px wide: the cap is in
 * domain/live-watch) go with what's on screen to the project's Agent model, the same provider the operator types
 * to. Its verdict is saved as one Agent turn with a verdict card, and the answer carries the short form for the
 * voice. Nothing here spends credits or writes outside the app.
 */

/** A watch job gets this long before it is given up (the browser waits a little longer: `WATCH_WAIT_MS`). */
export const WATCH_TIMEOUT_MS = 240_000;

export type WatchModel = { ok: true; client: AgentModelClient; vision: boolean | null } | { ok: false; message: string };

export type WatchDeps = {
	readProject: (projectId: string) => Promise<Project | null>;
	store: ConversationStore;
	/** The project's Agent model, and whether it is known to take images (null: not known). */
	model: (project: Project) => Promise<WatchModel>;
	frames: CutFrameDeps;
	timeoutMs?: number;
};

const watchBody = z.object({
	delegation_id: z.string().regex(/^[\w-]+$/).max(200),
	thread_id: z.string().min(1).max(200).optional(),
	task: z.string().trim().min(1).max(TASK_MAX),
	screen: z.unknown().optional()
});

type Result = { status: number; body: unknown };
const fail = (status: number, message: string, code?: string): Result => ({ status, body: { ok: false, error: { message, ...(code ? { code } : {}) } } });

/** What the voice says when the model can't see: plain, and what to do about it. */
export const blindMessage = (model: string) => `the Agent's model (${model}) can't take images, so it can't watch the cut. A model that can see is picked in Settings, Agent model`;

/** A project's own media file for an `/api/projects/<id>/files/…` URL, kept inside its files folder. */
export function projectFile(projectRoot: string, projectId: string, url: string): string | null {
	const prefix = `/api/projects/${projectId}/files/`;
	if (!url.startsWith(prefix)) return null;
	const files = resolve(join(projectRoot, projectId, 'files'));
	const file = resolve(join(files, decodeURIComponent(url.slice(prefix.length).split('?')[0])));
	return file.startsWith(files + sep) ? file : null;
}

/**
 * POST `/api/projects/[projectId]/live-chat/watch`: `{ delegation_id, thread_id?, task, screen }`. Answers the saved
 * Agent turn (with its verdict card), the thread, and `summary` / `cards` for the voice. A model that can't take
 * images is refused before anything is grabbed (`NO_IMAGES`).
 */
export async function handleWatch(deps: WatchDeps, projectId: string, raw: unknown): Promise<Result> {
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id');
	const body = watchBody.safeParse(raw);
	if (!body.success) return fail(400, 'Send { delegation_id, task, thread_id?, screen }');
	const project = await deps.readProject(projectId);
	if (!project) return fail(404, 'Project not found');

	const screen = readScreenState(body.data.screen);
	const open = screen?.stage === 'cut' ? screen.cut : null;
	const cut = open ? cutsOf(project.production).find((entry) => entry.cut_id === open.cut_id) : null;
	if (!open || !cut) return fail(409, 'nothing is open to watch: open the cut on the Cut stage and play to the stretch you mean', 'NO_CUT');
	const version = open.version && open.version !== cut.version ? cut.versions?.find((entry) => entry.version === open.version) : null;
	const length = cutLength(version ?? cut);
	if (!(length > 0)) return fail(409, 'that cut is empty', 'NO_CUT');

	const model = await deps.model(project);
	if (!model.ok) return fail(503, `No Agent model: ${model.message}`);
	if (model.vision === false) return fail(422, blindMessage(model.client.choice.model), 'NO_IMAGES');

	const stretch = watchStretch(open.time_s, length);
	const grabbed = await grabCutFrames(deps.frames, project, { cut_id: cut.cut_id, version: open.version ?? null, ...stretch, count: WATCH_FRAMES }).catch((cause) => ({ ok: false as const, message: cause instanceof Error ? cause.message : String(cause) }));
	if (!grabbed.ok) return fail(422, `the stills could not be taken: ${grabbed.message}`);
	const images = grabbed.frames.flatMap((frame) => (frame.image ? [frame.image] : [])) as ModelImage[];
	if (!images.length) return fail(422, 'none of those shots has a picture to watch yet (slates or missing files)');

	const name = `"${cut.name}" v${open.version ?? cut.version}`;
	const prompt = watchPrompt({
		cut: name, ...stretch, ask: body.data.task, screen: screenContext(project, screen),
		frames: grabbed.frames.map((frame) => ({ at_s: frame.at_s, code: shortName(frame.code), title: frame.title, seen: !!frame.image }))
	});
	let verdict;
	try {
		verdict = await generateStructured(model.client, { system: WATCH_SYSTEM, prompt, images, maxOutputTokens: 1500, timeoutMs: deps.timeoutMs ?? WATCH_TIMEOUT_MS }, (value) => verdictSchema.parse(value));
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : String(cause);
		// A provider that turns the images away: say it plainly rather than as an error.
		if (/image|vision|multimodal|image_url|file part/i.test(message) && !/broke the answer rules/.test(message)) return fail(422, blindMessage(model.client.choice.model), 'NO_IMAGES');
		return fail(502, `the Agent could not watch it: ${message.slice(0, 300)}`);
	}

	const shots = [...new Set(grabbed.frames.map((frame) => shortName(frame.code)))];
	// Notes name only shots that are in the stretch; a code the model made up is dropped from the note's list.
	const known = new Set(shots);
	const notes = verdict.notes.map((note) => ({ ...note, codes: note.codes.map(shortName).filter((code) => known.has(code)) }));
	const card: VerdictCard = { ok: true, card: 'verdict', cut: name, ...stretch, shots, frames: images.length, verdict: verdict.verdict, summary: verdict.summary, notes };

	const thread = (body.data.thread_id ? await deps.store.read(projectId, body.data.thread_id) : null) ?? (await deps.store.current(projectId));
	const turn: Turn = {
		id: `agent-watch-${body.data.delegation_id}`, role: 'assistant',
		parts: [{ type: 'text', text: verdict.summary }, { type: 'data-verdict', data: card }],
		metadata: { delegated: body.data.delegation_id }
	};
	await deps.store.saveTurns(projectId, thread.thread_id, [turn]);
	return { status: 200, body: { ok: true, data: { thread_id: thread.thread_id, turn, summary: verdictSpoken(card), cards: 1 } } };
}

/** The verdict for the voice: the call, the summary, and the notes in a line each. */
export function verdictSpoken(card: VerdictCard): string {
	const call = card.verdict === 'works' ? 'It works.' : card.verdict === 'mostly' ? 'It mostly works.' : 'Not yet.';
	const notes = card.notes.map((note) => `${note.codes.length ? `${note.codes.join(', ')}: ` : ''}${note.note}`);
	return [`A verdict card on ${card.shots.join(', ')} (${card.frames} stills). ${call} ${card.summary}`, ...notes].join('\n');
}
