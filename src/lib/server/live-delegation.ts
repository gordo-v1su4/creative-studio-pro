import { convertToModelMessages, streamText, type LanguageModel } from 'ai';
import { z } from 'zod';
import { idSchema, type Project } from '$lib/domain/schemas';
import { TASK_MAX, spokenSummary, type TurnPart } from '$lib/domain/live-delegation';
import { agentChatTurn, type AgentChatDeps } from './agent-chat';
import type { ConversationStore, Turn } from './conversation-store';

/**
 * Live chat 7 (#94 / V1S-572, ADR 0014): a job GPT-Live handed over, run as an ordinary Agent turn.
 *
 * The browser hears `session.delegation.created`, builds the task from what the operator said, and posts it here.
 * The turn is the typed Story chat's (`agent-chat.ts`): the same model provider, skill, rules, screen context and
 * tools, so its loglines and Notion writes come back as the same cards. It sees the conversation so far; the spoken
 * words are already saved there as spoken turns, so the task itself isn't saved again. The Agent's reply is saved as
 * one Agent turn (`metadata.delegated`), and the answer carries a short summary for the voice to say once the
 * browser has the cards on screen.
 *
 * Nothing it can do spends credits or writes outside the app: every tool only reads or hands back a card.
 */

/** A delegated job gets this long before it is given up; the voice keeps talking meanwhile. */
export const DELEGATION_TIMEOUT_MS = 180_000;
/** How much of the conversation a delegated job sees: its newest turns, in order (a long call's thread grows fast). */
export const DELEGATION_HISTORY_TURNS = 40;

export type ModelFor = (project: Project) => Promise<{ ok: true; model: LanguageModel } | { ok: false; message: string }>;

export type DelegationDeps = {
	readProject: (projectId: string) => Promise<Project | null>;
	store: ConversationStore;
	model: ModelFor;
	chat: AgentChatDeps;
	timeoutMs?: number;
};

const delegationBody = z.object({
	delegation_id: z.string().regex(/^[\w-]+$/).max(200),
	thread_id: z.string().min(1).max(200).optional(),
	task: z.string().trim().min(1).max(TASK_MAX),
	/** The spoken turns the task was built from; left out of the history so the words aren't sent twice. */
	turn_ids: z.array(z.string().max(200)).max(50).default([]),
	screen: z.unknown().optional()
});

type Result = { status: number; body: unknown };
const fail = (status: number, message: string): Result => ({ status, body: { ok: false, error: { message } } });

/**
 * POST `/api/projects/[projectId]/live-chat/delegate`: `{ delegation_id, thread_id?, task, turn_ids?, screen? }`. Answers the
 * saved Agent turn (`turn`, with its card parts), the thread it went into, and `summary` / `cards` for the voice.
 */
export async function handleDelegation(deps: DelegationDeps, projectId: string, raw: unknown): Promise<Result> {
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id');
	const body = delegationBody.safeParse(raw);
	if (!body.success) return fail(400, 'Send { delegation_id, task, thread_id?, screen? }');
	const project = await deps.readProject(projectId);
	if (!project) return fail(404, 'Project not found');
	const model = await deps.model(project);
	if (!model.ok) return fail(503, `No Agent model: ${model.message}`);

	const thread = (body.data.thread_id ? await deps.store.read(projectId, body.data.thread_id) : null) ?? (await deps.store.current(projectId));
	const task: Turn = { id: `live-task-${body.data.delegation_id}`, role: 'user', parts: [{ type: 'text', text: body.data.task }] };
	// The spoken words the task was built from are the task itself, sent as the turn's last message. The brief is the
	// system prompt, so only the newest turns of the thread go with it.
	const asked = new Set(body.data.turn_ids);
	const messages = [...thread.turns.filter((turn) => !asked.has(turn.id)).slice(-DELEGATION_HISTORY_TURNS), task];
	const setup = await agentChatTurn(project, body.data.screen, deps.chat, { delegated: true });

	let response: Turn | null = null;
	let failure: string | null = null;
	try {
		const result = streamText({
			model: model.model,
			system: setup.system,
			messages: await convertToModelMessages(messages),
			stopWhen: setup.stopWhen,
			tools: setup.tools,
			abortSignal: AbortSignal.timeout(deps.timeoutMs ?? DELEGATION_TIMEOUT_MS),
			// Reported in the answer below, not logged twice.
			onError: ({ error }) => { failure ??= error instanceof Error ? error.message : String(error); }
		});
		const stream = result.toUIMessageStream<Turn>({
			originalMessages: messages,
			generateMessageId: () => `agent-live-${body.data.delegation_id}`,
			onError: (cause) => (failure = cause instanceof Error ? cause.message : String(cause)),
			onFinish: ({ responseMessage }) => { response = responseMessage; }
		});
		for await (const _chunk of stream) { /* read to the end; onFinish has the turn */ }
	} catch (cause) {
		failure = cause instanceof Error ? cause.message : String(cause);
	}
	const turn = response as Turn | null;
	if (failure || !turn || !turn.parts.length) return fail(502, `The Agent could not answer: ${failure ?? 'no reply'}`);

	const saved: Turn = { ...turn, metadata: { ...turn.metadata, delegated: body.data.delegation_id } };
	await deps.store.saveTurns(projectId, thread.thread_id, [saved]);
	const summary = spokenSummary(saved.parts as TurnPart[]);
	return { status: 200, body: { ok: true, data: { thread_id: thread.thread_id, turn: saved, summary: summary.text, cards: summary.cards } } };
}
