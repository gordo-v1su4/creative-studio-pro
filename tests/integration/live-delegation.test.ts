import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MockLanguageModelV4 } from 'ai/test';
import { simulateReadableStream } from 'ai';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import type { Project } from '../../src/lib/domain/schemas';
import { LiveTranscript } from '../../src/lib/domain/live-chat';
import { commentaryFor, delegationTask } from '../../src/lib/domain/live-delegation';
import { isLoglinesCard } from '../../src/lib/domain/logline-card';
import { isStoryCard } from '../../src/lib/domain/story-card';
import { AGENT_CHAT_TOOLS, agentChatTurn } from '../../src/lib/server/agent-chat';
import { ConversationStore, type Turn } from '../../src/lib/server/conversation-store';
import { DELEGATION_HISTORY_TURNS, handleDelegation, type DelegationDeps } from '../../src/lib/server/live-delegation';
import { createNotionApi } from '../../src/lib/server/notion';
import type { SeriesRecord } from '../../src/lib/server/series';
import { notionFetchFake } from '../helpers/notion-fetch-fake';

/**
 * Live chat 7 (#94 / V1S-572): a job GPT-Live hands over runs as an ordinary Agent turn. The transcript and the
 * delegation come from the call captured live in ticket 1 (`tests/fixtures/openai-live/`); the Agent's model is the
 * AI SDK's fake. No OpenAI or Notion calls.
 */
type Captured = { dir: string; at: number; event: Record<string, unknown> & { type: string } };
const events = readFileSync(join(import.meta.dir, '../fixtures/openai-live/session-events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Captured);
const delegationAt = events.findIndex((entry) => entry.event.type === 'session.delegation.created');
const delegation = events[delegationAt].event as unknown as { delegation: { id: string }; offset_ms: number };
const capturedCommentary = events.find((entry) => entry.dir === 'client' && entry.event.type === 'session.commentary.append')!.event;

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const toolCall = (toolName: string, input: unknown) => ({ stream: simulateReadableStream({ chunks: [
	{ type: 'tool-call' as const, toolCallId: `call-${toolName}`, toolName, input: JSON.stringify(input) },
	{ type: 'finish' as const, finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' }, usage }
] }) });
const says = (text: string, delayMs = 0) => ({ stream: simulateReadableStream({ initialDelayInMs: delayMs, chunks: [
	{ type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: text }, { type: 'text-end' as const, id: 't' },
	{ type: 'finish' as const, finishReason: { unified: 'stop' as const, raw: 'stop' }, usage }
] }) });
const PITCHES = { pitches: [
	{ logline: 'A paramedic finds her own name on a body tag.', description: 'Grounded dread, night shifts.' },
	{ logline: 'A night-shift DJ takes a call from tomorrow.', description: 'Radio noir.' },
	{ logline: 'A getaway driver who can only drive in reverse.', description: 'Comic heist.' }
] };

const check = { ok: true, missing: [], wrongType: [], optionalMissing: [] };
const record: SeriesRecord = {
	schema_version: 1, series_id: 'root', title: 'Blood Rush', notion_root_id: 'root',
	sources: { episodes: 'src-ep', scenes: 'src-sc', shots: 'src-sh' }, checks: { episodes: check, scenes: check, shots: check }, story: null,
	episodes: [{ page_id: 'ep1', number: 101, title: 'Pilot', status: '', act: '', season: 1, summary: '', twist: '', cliffhanger: '', scene_ids: [], scene_count: 0 }],
	story_beats: { database: 'db-beats', check, beats: [] },
	references: { database: 'db-refs', source: 'src-refs', check, items: [] },
	runtime_min: 10, episode_projects: {}, checked_at: '2026-10-17T00:00:00Z', created_at: '2026-10-17T00:00:00Z'
};

/** A project with the captured call's spoken turns, up to the hand-over, saved in its conversation. */
async function setup(options: { series?: boolean } = {}) {
	const root = await mkdtemp(join(tmpdir(), 'csp-delegate-')); roots.push(root);
	const projects = new ProjectStore({ root: join(root, 'projects') });
	const created = await new ProjectCommandGateway(projects).createProject({ command: 'create_project', title: 'Live Project', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	const project: Project = options.series
		? { ...created.data, series: { series_id: 'root', episode_page_id: 'ep1', scenes: [] } as unknown as Project['series'] }
		: created.data;
	const store = new ConversationStore(join(root, 'projects'));
	const transcript = new LiveTranscript('live-call');
	for (const entry of events.slice(0, delegationAt + 1)) if (entry.dir === 'server') transcript.add(entry.event);
	const thread = await store.current(project.project_id);
	await store.saveTurns(project.project_id, thread.thread_id, transcript.all().map((turn) => ({ id: turn.id, role: turn.role, parts: [{ type: 'text', text: turn.text }], metadata: { spoken: true } })));
	const notion = notionFetchFake();
	const deps = (model: MockLanguageModelV4, extra: Partial<DelegationDeps> = {}): DelegationDeps => ({
		readProject: async (id) => (id === project.project_id ? project : null),
		store,
		model: async () => ({ ok: true, model }),
		chat: { skill: 'STORY INTERVIEW SKILL', readSeries: async (id) => (options.series && id === 'root' ? record : null), notion: options.series ? createNotionApi('fake-token', { fetch: notion.fetch }) : null },
		...extra
	});
	return { project, store, thread, transcript, notion, deps };
}

describe('the task, from the transcript', () => {
	test('is what the operator asked before the hand-over', async () => {
		const { transcript } = await setup();
		const { task, turn_ids } = delegationTask(transcript.all(), 0);
		expect(task).toContain('three loglines');
		expect(turn_ids.length).toBeGreaterThan(0);
		// A second hand-over only takes what was said after the first.
		expect(delegationTask(transcript.all(), delegation.offset_ms + 60_000).task).toBe(transcript.all().filter((turn) => turn.role === 'user').at(-1)!.text);
	});
});

describe('the delegation route', () => {
	test('"pitch me three loglines" spoken gives the same logline card as typed, saved as an Agent turn', async () => {
		const { project, store, thread, transcript, deps } = await setup();
		const model = new MockLanguageModelV4({ doStream: [toolCall('pitch_loglines', PITCHES), says('Three loglines, on the card.')] });
		const result = await handleDelegation(deps(model), project.project_id, {
			delegation_id: delegation.delegation.id, thread_id: thread.thread_id, ...delegationTask(transcript.all(), 0), screen: { stage: 'story' }
		});
		expect(result.status).toBe(200);
		const data = (result.body as { data: { turn: Turn; summary: string; cards: number } }).data;
		const cards = data.turn.parts.map((part) => (part as { output?: unknown }).output).filter(isLoglinesCard);
		expect(cards).toHaveLength(1);
		expect(cards[0].pitches.map((pitch) => pitch.logline)).toEqual(PITCHES.pitches.map((pitch) => pitch.logline));
		expect(data.cards).toBe(1);
		expect(data.summary).toContain('A card of 3 loglines');

		// An ordinary Agent turn: the chat's brief, the screen, the conversation so far, then the task as the last word.
		const call = model.doStreamCalls[0];
		const system = call.prompt.filter((message) => message.role === 'system').map((message) => message.content).join('\n');
		expect(system).toContain('STORY INTERVIEW SKILL');
		expect(system).toContain('- Stage: Story');
		expect(system).toContain('said aloud in a Live chat');
		const last = call.prompt.at(-1)!;
		expect(last.role).toBe('user');
		expect(JSON.stringify(last.content)).toContain('three loglines');
		expect(call.prompt.filter((message) => message.role === 'assistant').length).toBeGreaterThan(0);
		// The asked words go once, as the task, not again from the saved spoken turns.
		expect(call.prompt.filter((message) => message.role === 'user' && JSON.stringify(message.content).includes('loglines')).length).toBe(1);

		// Saved in the one conversation after the spoken turns; the spoken words aren't saved twice.
		const saved = (await store.read(project.project_id, thread.thread_id))!;
		const agent = saved.turns.at(-1)!;
		expect(agent.role).toBe('assistant');
		expect(agent.metadata?.delegated).toBe(delegation.delegation.id);
		expect(saved.turns.some((turn) => turn.id.startsWith('live-task-'))).toBeFalse();
		expect(saved.turns.length).toBe(transcript.all().length + 1);
	});

	test('typed and spoken turns get the same tools; only the spoken one is told it is spoken', async () => {
		const { project, deps } = await setup({ series: true });
		const chat = deps(new MockLanguageModelV4({ doStream: [says('x')] })).chat;
		const typed = await agentChatTurn(project, null, chat);
		const spoken = await agentChatTurn(project, null, chat, { delegated: true });
		expect(Object.keys(spoken.tools).sort()).toEqual(Object.keys(typed.tools).sort());
		expect(Object.keys(typed.tools)).toContain('pitch_loglines');
		expect(typed.system).not.toContain('said aloud');
	});

	test('the typed Agent reads the same app map as the voice (#159)', async () => {
		const { project, deps } = await setup({ series: true });
		const chat = { ...deps(new MockLanguageModelV4({ doStream: [says('x')] })).chat, map: '# The app\n\n## Cut\n- **Score takes** `control:score_takes` `move:open_score`' };
		const typed = await agentChatTurn(project, null, chat);
		const spoken = await agentChatTurn(project, null, chat, { delegated: true });
		for (const turn of [typed, spoken]) expect(turn.system).toContain('**Score takes** `control:score_takes` `move:open_score`');
		expect(typed.system).toContain('never send them hunting');
	});

	test('the voice gets a commentary.append in the captured shape, under 500 tokens, and "up" only once landed', async () => {
		const { project, deps, transcript } = await setup();
		const model = new MockLanguageModelV4({ doStream: [toolCall('pitch_loglines', PITCHES), says('x'.repeat(5000))] });
		const result = await handleDelegation(deps(model), project.project_id, { delegation_id: delegation.delegation.id, ...delegationTask(transcript.all(), 0) });
		const data = (result.body as { data: { summary: string; cards: number } }).data;
		const landed = commentaryFor({ ok: true, summary: data.summary, cards: data.cards, landed: true });
		const event = { type: 'session.commentary.append', event_id: 'csp_1', delegation_id: delegation.delegation.id, content: landed };
		expect(Object.keys(event).sort()).toEqual(Object.keys(capturedCommentary).sort());
		expect(event.delegation_id).toBe(capturedCommentary.delegation_id as string);
		expect(landed.length).toBeLessThanOrEqual(1800);
		expect(landed).toContain('landed on screen');
		expect(commentaryFor({ ok: true, summary: data.summary, cards: 1, landed: false })).toContain('not up');
	});

	test('a delegated turn never spends or writes outside: every tool only reads or hands back a card', async () => {
		const { project, deps, notion } = await setup({ series: true });
		const scene = { episode_page_id: 'ep1', title: 'Morning Quad', number: 20, section: 'Act 1', summary: 'Kai meets Mara.', action: '1. Kai crosses the quad.', dialogue: 'MARA (sharp): "You dropped this."' };
		const model = new MockLanguageModelV4({ doStream: [toolCall('write_scene', scene), says('The scene is on a card, ready to write.')] });
		const d = deps(model);
		const setupTools = await agentChatTurn(project, null, d.chat, { delegated: true });
		expect(Object.keys(setupTools.tools).every((name) => (AGENT_CHAT_TOOLS as readonly string[]).includes(name))).toBeTrue();
		expect(Object.keys(setupTools.tools).some((name) => /render|generate|higgsfield|review_room|publish|spend/i.test(name))).toBeFalse();

		const result = await handleDelegation(d, project.project_id, { delegation_id: 'item_write', task: 'Write the morning quad scene and send it to Notion, yes, do it.' });
		expect(result.status).toBe(200);
		const turn = (result.body as { data: { turn: Turn } }).data.turn;
		const outputs = turn.parts.filter((part) => part.type.startsWith('tool-')).map((part) => (part as { output?: unknown }).output);
		expect(outputs.length).toBeGreaterThan(0);
		expect(outputs.every((output) => isStoryCard(output) || isLoglinesCard(output))).toBeTrue();
		expect(notion.writes()).toEqual([]);
	});

	test('a job of 30 s or more still answers (the call is never cut by the route)', async () => {
		const { project, deps } = await setup();
		const model = new MockLanguageModelV4({ doStream: [says('Done after a long think.', 30)] });
		// The route's own limit is minutes, not seconds; a 30 ms stand-in keeps the test quick.
		const result = await handleDelegation(deps(model, { timeoutMs: 5000 }), project.project_id, { delegation_id: 'item_slow', task: 'Write the prompt for DRP_0040' });
		expect(result.status).toBe(200);
		const { DELEGATION_TIMEOUT_MS } = await import('../../src/lib/server/live-delegation');
		expect(DELEGATION_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
	});

	test('a long thread sends only its newest turns, in order, then the task', async () => {
		const { project, store, thread, deps } = await setup();
		const older = Array.from({ length: 60 }, (_, i): Turn => ({ id: `typed-${i}`, role: i % 2 ? 'assistant' : 'user', parts: [{ type: 'text', text: `line ${i}` }] }));
		await store.saveTurns(project.project_id, thread.thread_id, older);
		const model = new MockLanguageModelV4({ doStream: [says('Done.')] });
		const result = await handleDelegation(deps(model), project.project_id, { delegation_id: 'long', thread_id: thread.thread_id, task: 'what next?' });
		expect(result.status).toBe(200);
		const prompt = model.doStreamCalls[0].prompt;
		const sent = prompt.filter((message) => message.role !== 'system').map((message) => JSON.stringify(message.content));
		expect(sent).toHaveLength(DELEGATION_HISTORY_TURNS + 1);
		expect(sent[0]).toContain(`line ${60 - DELEGATION_HISTORY_TURNS}`);
		expect(sent.at(-2)).toContain('line 59');
		expect(sent.at(-1)).toContain('what next?');
		expect(prompt.some((message) => message.role === 'system')).toBeTrue();
	});

	test('refusals: bad body, unknown project, no model, a failed model', async () => {
		const { project, deps } = await setup();
		const model = new MockLanguageModelV4({ doStream: [says('x')] });
		expect((await handleDelegation(deps(model), project.project_id, { task: 'x' })).status).toBe(400);
		expect((await handleDelegation(deps(model), 'p_nope', { delegation_id: 'a', task: 'x' })).status).toBe(404);
		expect((await handleDelegation(deps(model, { model: async () => ({ ok: false, message: 'none set' }) }), project.project_id, { delegation_id: 'a', task: 'x' })).status).toBe(503);
		const broken = new MockLanguageModelV4({ doStream: async () => { throw new Error('model down'); } });
		const failed = await handleDelegation(deps(broken), project.project_id, { delegation_id: 'a', task: 'x' });
		expect(failed.status).toBe(502);
		expect(JSON.stringify(failed.body)).toContain('model down');
	});
});
