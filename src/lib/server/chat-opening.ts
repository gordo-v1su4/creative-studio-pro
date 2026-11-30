import { randomUUID } from 'node:crypto';
import { createUIMessageStream } from 'ai';
import type { Project } from '$lib/domain/schemas';
import { isUnsure, suggestNext } from '$lib/domain/brief-suggestions';
import type { ConversationStore, Thread, Turn } from './conversation-store';
import type { SeriesRecord } from './series';
import { OPENING_QUESTION, fallbackQuestion, type StageAgentCast } from './stage-agent';

/**
 * The Story chat's opening (operator, 2026-11-30): an empty thread starts with a plain summary of the project in
 * names, then "What do you want to work on?". An "I don't know" to it gets two or three concrete next things from
 * the project, without the model. Every project gets this; a thread with turns is never opened again.
 */

/** The show's people and places by name, from its References. */
export function castOf(show: SeriesRecord | null): StageAgentCast | null {
	if (!show) return null;
	const items = show.references?.items ?? [];
	const named = (kind: string) => items.filter((item) => item.kind.toLowerCase() === kind).map((item) => item.name);
	return { show: show.title, characters: named('character'), places: named('location') };
}

export const openingText = (summary: string) => `${summary.trim()}\n\n${OPENING_QUESTION}`;

/**
 * Open the thread if it is empty: write the summary (slow on some models), then save it as the Agent's first turn,
 * unless a turn arrived meanwhile. Returns the thread as it now stands.
 */
export async function openThread(store: ConversationStore, projectId: string, threadId: string | null, summary: () => Promise<string>): Promise<Thread> {
	const thread = (threadId ? await store.read(projectId, threadId) : null) ?? (await store.current(projectId));
	if (thread.turns.length) return thread;
	const text = openingText(await summary());
	const now = await store.read(projectId, thread.thread_id);
	if (!now || now.turns.length) return now ?? thread;
	const turn: Turn = { id: randomUUID(), role: 'assistant', parts: [{ type: 'text', text }], metadata: { opening: true } };
	return store.saveTurns(projectId, thread.thread_id, [turn]);
}

const textOf = (turn: Turn | undefined) => turn?.parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ').trim() ?? '';

/** The suggestions for an "I don't know" that answers the opening (or the suggestions themselves); else null. */
export function suggestionReply(project: Project, messages: Turn[]): { text: string; suggestions: string[] } | null {
	const last = messages.at(-1);
	const before = messages.at(-2);
	if (last?.role !== 'user' || before?.role !== 'assistant') return null;
	if (!before.metadata?.opening && !before.metadata?.suggestions) return null;
	if (!isUnsure(textOf(last))) return null;
	return { text: 'No worries. Here are a few things on the table. Pick one, or tell me something else.', suggestions: suggestNext(project, fallbackQuestion) };
}

/** The suggestions as a chat reply, streamed like a model's and saved through the same end-of-turn callback. */
export function suggestionStream(reply: { text: string; suggestions: string[] }, options: { originalMessages: Turn[]; generateMessageId: () => string; onFinish: (event: { responseMessage: Turn }) => Promise<void> }) {
	return createUIMessageStream<Turn>({
		originalMessages: options.originalMessages,
		generateId: options.generateMessageId,
		onEnd: ({ responseMessage }) => options.onFinish({ responseMessage }),
		execute: ({ writer }) => {
			writer.write({ type: 'start', messageMetadata: { suggestions: reply.suggestions } });
			writer.write({ type: 'text-start', id: 'suggestions' });
			writer.write({ type: 'text-delta', id: 'suggestions', delta: reply.text });
			writer.write({ type: 'text-end', id: 'suggestions' });
			writer.write({ type: 'finish' });
		}
	});
}
