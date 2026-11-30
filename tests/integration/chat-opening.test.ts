import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readUIMessageStream } from 'ai';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { ConversationStore, beginChatTurn, type Turn } from '../../src/lib/server/conversation-store';
import { openThread, suggestionReply, suggestionStream } from '../../src/lib/server/chat-opening';
import { OPENING_QUESTION } from '../../src/lib/server/stage-agent';
import { agentChatTurn } from '../../src/lib/server/agent-chat';
import { readAgentVoice } from '../../src/lib/server/agent-voice';

/** The Story chat's opening (operator, 2026-11-30): summary in names, then "What do you want to work on?", once per thread. */
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function setup() {
	const root = await mkdtemp(join(tmpdir(), 'csp-opening-')); roots.push(root);
	const store = new ProjectStore({ root });
	const created = await new ProjectCommandGateway(store).createProject({ command: 'create_project', title: 'Party night', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	return { conversations: new ConversationStore(root), project: created.data };
}
const user = (id: string, text: string): Turn => ({ id, role: 'user', parts: [{ type: 'text', text }] });

describe('Story chat opening', () => {
	test('an empty thread opens once with the summary and the question; a reload never opens it again', async () => {
		const { conversations, project } = await setup();
		let writes = 0;
		const summary = async () => { writes += 1; return 'Party night follows Mara and Lucian. There is no brief yet.'; };
		const opened = await openThread(conversations, project.project_id, null, summary);
		expect(opened.turns).toHaveLength(1);
		expect(opened.turns[0].role).toBe('assistant');
		expect(opened.turns[0].metadata?.opening).toBeTrue();
		expect(opened.turns[0].parts[0]).toEqual({ type: 'text', text: `Party night follows Mara and Lucian. There is no brief yet.\n\n${OPENING_QUESTION}` });

		const again = await openThread(conversations, project.project_id, opened.thread_id, summary);
		expect(again.turns).toHaveLength(1);
		expect(writes).toBe(1);

		// New chat: a fresh thread gets its own opening.
		const fresh = await conversations.startThread(project.project_id);
		expect((await openThread(conversations, project.project_id, fresh.thread_id, summary)).turns).toHaveLength(1);
		expect(writes).toBe(2);
	});

	test('a turn sent while the summary was being written wins: no opening lands after it', async () => {
		const { conversations, project } = await setup();
		const thread = await conversations.current(project.project_id);
		const opened = await openThread(conversations, project.project_id, thread.thread_id, async () => {
			await conversations.saveTurns(project.project_id, thread.thread_id, [user('u1', 'Make the party scene darker')]);
			return 'Summary.';
		});
		expect(opened.turns.map((turn) => turn.id)).toEqual(['u1']);
	});

	test('"I don’t know" to the opening gets named suggestions without the model, streamed and saved like a reply', async () => {
		const { conversations, project } = await setup();
		const thread = await openThread(conversations, project.project_id, null, async () => 'Party night has no shots yet.');
		const messages = [...thread.turns, user('u1', "I don't know, what's next?")];
		const reply = suggestionReply(project, messages);
		expect(reply?.suggestions.length).toBeGreaterThanOrEqual(2);
		expect(reply?.suggestions.length).toBeLessThanOrEqual(3);
		expect(reply?.suggestions[0]).toBe('There is no brief yet. Write it together?');
		expect(`${reply?.text} ${reply?.suggestions.join(' ')}`).not.toMatch(/confidence|dimension|\/100|score|S1/i);

		const turn = await beginChatTurn(conversations, project.project_id, messages, thread.thread_id);
		let last: Turn | undefined;
		for await (const message of readUIMessageStream<Turn>({ stream: suggestionStream(reply!, turn.stream) })) last = message;
		expect(last?.metadata?.suggestions).toEqual(reply!.suggestions);
		const saved = (await conversations.read(project.project_id, thread.thread_id))!.turns;
		expect(saved.map((entry) => entry.role)).toEqual(['assistant', 'user', 'assistant']);
		expect(saved[2].metadata?.suggestions).toEqual(reply!.suggestions);

		// Not after other turns, and not for a real answer.
		expect(suggestionReply(project, [user('u0', 'Pitch me a show'), { id: 'a0', role: 'assistant', parts: [{ type: 'text', text: 'Which one?' }] }, user('u1', "I don't know")])).toBeNull();
		expect(suggestionReply(project, [...thread.turns, user('u2', 'The party scene')])).toBeNull();
	});

	test('the Story chat speaks in the shared voice and leads with what they want', async () => {
		const { project } = await setup();
		const voice = await readAgentVoice();
		const turn = await agentChatTurn(project, null, { skill: 'SKILL', readSeries: async () => null, notion: null, voice });
		expect(voice).toContain('creative partner');
		expect(turn.system).toContain(voice);
		expect(turn.system).toContain('What do you want to work on?');
	});
});
