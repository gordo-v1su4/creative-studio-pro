import { z } from 'zod';
import { idSchema, type Project } from '$lib/domain/schemas';
import { EDITOR_MODEL, editorCost } from '$lib/domain/editor';
import { TASK_MAX } from '$lib/domain/live-delegation';
import { EDITOR_ASK_SYSTEM, editorAskContext, editorAskText, editorCopyFor } from '$lib/domain/live-editor';
import type { GeminiClient } from './gemini';
import type { EditorRunLog } from './editor';

/**
 * Editor 10 (#113 / V1S-590): a spoken question about the Editor's notes ("why did you drop 49?"), put to the Editor
 * (Gemini Pro) with that pass's context: its summary, notes and change markers, the copy's entries and the watched
 * version's. Text only: no video goes, so it costs cents, not the pass's dollars. It reads only; nothing is written to
 * the project. The call gets a line in the Editor's run log with its cost, as a pass does.
 */

export type EditorAskDeps = {
	/** Null when GEMINI_API_KEY isn't set: no Editor. */
	gemini: GeminiClient | null;
	readProject: (projectId: string) => Promise<Project | null>;
	log: Pick<EditorRunLog, 'append'>;
	now?: () => Date;
	timeoutMs?: number;
};

/** Gemini Pro thinks before it answers; past this the voice says it took too long. */
export const EDITOR_ASK_TIMEOUT_MS = 90_000;

const askBody = z.object({
	task: z.string().trim().min(1).max(TASK_MAX),
	/** The cut open on the Cut stage, if any: its copy (or the copy made from it) is the one asked about. */
	cut_id: idSchema.nullish(),
	/** The playhead in the open cut, so "that note" can be told apart. */
	time_s: z.number().nonnegative().nullish()
});

type Result = { status: number; body: unknown };
const fail = (status: number, message: string, code?: string): Result => ({ status, body: { ok: false, error: { message, ...(code ? { code } : {}) } } });

/**
 * POST `/api/projects/[projectId]/cuts/editor/ask` `{ task, cut_id?, time_s? }`. Answers
 * `{ answer, copy_cut_id, copy_name, usd }`; `NO_COPY` when the Editor has made no copy to ask about.
 */
export async function handleEditorAsk(deps: EditorAskDeps, projectId: string, raw: unknown): Promise<Result> {
	if (!deps.gemini) return fail(503, 'The Editor is off: GEMINI_API_KEY is not set', 'NO_KEY');
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id');
	const body = askBody.safeParse(raw);
	if (!body.success) return fail(400, 'Send { task, cut_id?, time_s? }');
	const project = await deps.readProject(projectId);
	if (!project) return fail(404, 'Project not found');
	const copy = editorCopyFor(project.production, body.data.cut_id);
	if (!copy) return fail(404, 'The Editor has made no copy in this project yet', 'NO_COPY');

	const playhead = body.data.cut_id === copy.cut_id ? body.data.time_s : null;
	const now = deps.now ?? (() => new Date());
	const started = now();
	const run = { model: EDITOR_MODEL, usd: 0, input_tokens: 0, output_tokens: 0 };
	const log = (ok: boolean, message: string) => deps.log.append({
		at: started.toISOString(), project_id: projectId, cut_id: copy.copied_from?.cut_id ?? copy.cut_id, version: copy.copied_from?.version ?? copy.version, ...run,
		seconds: Math.round((now().getTime() - started.getTime()) / 100) / 10, ok, copy_cut_id: copy.cut_id, message: `Asked: ${message}`.slice(0, 300)
	}).catch(() => undefined);

	let answer: string;
	try {
		const reply = await deps.gemini.generate(
			{ model: EDITOR_MODEL, system: EDITOR_ASK_SYSTEM, text: editorAskText(editorAskContext(project, copy, playhead), body.data.task) },
			AbortSignal.timeout(deps.timeoutMs ?? EDITOR_ASK_TIMEOUT_MS)
		);
		run.input_tokens = reply.usage.input_tokens;
		run.output_tokens = reply.usage.output_tokens;
		run.usd = editorCost(reply.usage);
		answer = reply.text.trim();
	} catch (cause) {
		const timedOut = (cause as { name?: string })?.name === 'TimeoutError';
		const message = timedOut ? 'it took too long' : cause instanceof Error ? cause.message : 'Gemini failed';
		await log(false, `${body.data.task} (${message})`);
		return fail(502, `The Editor could not answer: ${message}`, 'GEMINI');
	}
	await log(Boolean(answer), body.data.task);
	if (!answer) return fail(502, 'The Editor gave no answer', 'EMPTY');
	return { status: 200, body: { ok: true, data: { answer, copy_cut_id: copy.cut_id, copy_name: copy.name, usd: run.usd } } };
}
