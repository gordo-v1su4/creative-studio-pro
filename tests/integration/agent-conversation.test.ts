import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { convertToModelMessages, stepCountIs, streamText, tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { ConversationStore, beginChatTurn, handleConversation, type Turn } from '../../src/lib/server/conversation-store';

/**
 * Live chat 2 (#89 / V1S-567): the Story chat's turns are saved per project and load again on reload. The chat
 * route runs `streamText` → `toUIMessageStreamResponse(turn.stream)`; this drives the same path with the AI SDK's
 * fake model (the route's model is an AI SDK LanguageModel, so the fake is one too), then reads back through the
 * thread route's handler, as the browser does on reload.
 */
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function setup() {
	const root = await mkdtemp(join(tmpdir(), 'csp-conversation-')); roots.push(root);
	const store = new ProjectStore({ root });
	const created = await new ProjectCommandGateway(store).createProject({ command: 'create_project', title: 'Chat Project', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	const deps = () => ({ store: new ConversationStore(root), exists: async (id: string) => Boolean(await store.readProject(id)) });
	return { root, projectId: created.data.project_id, deps };
}

const usage = { inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
const finish = { type: 'finish' as const, finishReason: { unified: 'stop' as const, raw: 'stop' }, usage };

/** A fake model: the first call asks for the read_series tool, the next streams the reply text. */
function fakeModel(reply: string, withTool = false) {
	let call = 0;
	return new MockLanguageModelV4({
		doStream: async () => {
			call += 1;
			const chunks = withTool && call === 1
				? [{ type: 'tool-call' as const, toolCallId: 'call-1', toolName: 'read_series', input: '{}' }, { ...finish, finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' } }]
				: [{ type: 'text-start' as const, id: 't1' }, { type: 'text-delta' as const, id: 't1', delta: reply }, { type: 'text-end' as const, id: 't1' }, finish];
			return { stream: new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } }) };
		}
	});
}

/** One Story chat send, the way the route runs it; the response body is read to the end like the browser does. */
async function send(store: ConversationStore, projectId: string, messages: Turn[], reply: string, threadId?: string, withTool = false) {
	const turn = await beginChatTurn(store, projectId, messages, threadId);
	const result = streamText({
		model: fakeModel(reply, withTool),
		messages: await convertToModelMessages(messages),
		stopWhen: stepCountIs(4),
		tools: { read_series: tool({ description: 'Read the series', inputSchema: z.object({}), execute: async () => ({ title: 'Cold Open' }) }) }
	});
	await result.toUIMessageStreamResponse(turn.stream).text();
	return turn.thread_id;
}

const user = (id: string, text: string, spoken = false): Turn => ({ id, role: 'user', parts: [{ type: 'text', text }], ...(spoken ? { metadata: { spoken: true } } : {}) });
const texts = (turns: Turn[]) => turns.map((turn) => turn.parts.filter((part) => part.type === 'text').map((part) => (part as { text: string }).text).join(''));

describe('one saved Agent conversation per project', () => {
	test('a Story chat is saved, tool results included, and loads again after a restart', async () => {
		const { projectId, deps } = await setup();
		const first = user('u1', 'A heist in a flooded city');
		await send(deps().store, projectId, [first], 'Three directions coming.', undefined, true);

		// A new store object stands in for a server restart: everything comes from disk.
		const reloaded = await handleConversation('GET', projectId, deps());
		expect(reloaded.status).toBe(200);
		const thread = (reloaded.body as { data: { thread: { thread_id: string; turns: Turn[] } } }).data.thread;
		expect(thread.turns.map((turn) => turn.role)).toEqual(['user', 'assistant']);
		expect(texts(thread.turns)).toEqual(['A heist in a flooded city', 'Three directions coming.']);
		const toolPart = thread.turns[1].parts.find((part) => part.type === 'tool-read_series') as { state: string; output: unknown } | undefined;
		expect(toolPart).toMatchObject({ state: 'output-available', output: { title: 'Cold Open' } });

		// The next send carries the loaded turns plus a new one; nothing is duplicated.
		await send(deps().store, projectId, [...thread.turns, user('u2', 'The second one')], 'Filling the season.', thread.thread_id);
		const again = (await deps().store.current(projectId)).turns;
		expect(texts(again)).toEqual(['A heist in a flooded city', 'Three directions coming.', 'The second one', 'Filling the season.']);
		expect(again.every((turn) => typeof turn.metadata?.at === 'string')).toBe(true);
	});

	test('a spoken turn joins the same thread, and spoken and typed turns read back in order', async () => {
		const { projectId, deps } = await setup();
		const threadId = await send(deps().store, projectId, [user('u1', 'Typed first')], 'Typed reply.');
		// Live chat saves its spoken turns into the current thread.
		await deps().store.saveTurns(projectId, threadId, [user('s1', 'Spoken second', true), { id: 's2', role: 'assistant', parts: [{ type: 'text', text: 'Spoken reply.' }], metadata: { spoken: true } }]);
		// A typed send from a browser that never saw the spoken turns does not drop them.
		const loaded = (await deps().store.current(projectId)).turns;
		await send(deps().store, projectId, [...loaded.slice(0, 2), user('u2', 'Typed third')], 'Typed reply two.', threadId);

		const turns = (await deps().store.current(projectId)).turns;
		expect(texts(turns)).toEqual(['Typed first', 'Typed reply.', 'Spoken second', 'Spoken reply.', 'Typed third', 'Typed reply two.']);
		expect(turns.map((turn) => Boolean(turn.metadata?.spoken))).toEqual([false, false, true, true, false, false]);
	});

	test('"New chat" starts a fresh thread and keeps the old one', async () => {
		const { projectId, deps } = await setup();
		const oldId = await send(deps().store, projectId, [user('u1', 'Old idea')], 'Old reply.');

		const fresh = await handleConversation('POST', projectId, deps());
		expect(fresh.status).toBe(200);
		const { thread, threads } = (fresh.body as { data: { thread: { thread_id: string; turns: Turn[] }; threads: { thread_id: string; turns: number }[] } }).data;
		expect(thread.thread_id).not.toBe(oldId);
		expect(thread.turns).toEqual([]);
		expect(threads.map((t) => [t.thread_id, t.turns])).toEqual([[oldId, 2], [thread.thread_id, 0]]);

		await send(deps().store, projectId, [user('n1', 'New idea')], 'New reply.', thread.thread_id);
		expect(texts((await deps().store.current(projectId)).turns)).toEqual(['New idea', 'New reply.']);
		expect(texts((await deps().store.read(projectId, oldId))!.turns)).toEqual(['Old idea', 'Old reply.']);
	});

	test('the thread route refuses a bad or unknown project and writes nothing', async () => {
		const { root, deps } = await setup();
		expect((await handleConversation('GET', '../etc', deps())).status).toBe(400);
		expect((await handleConversation('POST', 'no-such-project', deps())).status).toBe(404);
		expect(await new ConversationStore(root).list('no-such-project')).toEqual([]);
	});
});
