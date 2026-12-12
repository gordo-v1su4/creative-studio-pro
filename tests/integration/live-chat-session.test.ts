import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { LiveCreateParams, LiveCreateResponse } from 'openai/resources/live/live';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { ConversationStore } from '../../src/lib/server/conversation-store';
import { LiveChatLedger, handleLiveSession, handleLiveStatus, handleLiveUsage, handleSpokenTurns, liveInstructions } from '../../src/lib/server/live-chat';
import { LiveTranscript, usageOf } from '../../src/lib/domain/live-chat';

/**
 * Live chat 6 (#93 / V1S-571): the session, usage, status and spoken-turn routes, through their handlers, with a
 * fake GPT-Live that answers the reply captured live in ticket 1 (`tests/fixtures/openai-live/`). No OpenAI calls.
 */
const FIXTURES = join(import.meta.dir, '../fixtures/openai-live');
const captured = JSON.parse(readFileSync(join(FIXTURES, 'session-create.json'), 'utf8')) as { request: LiveCreateParams; reply: LiveCreateResponse };
const events = readFileSync(join(FIXTURES, 'session-events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { dir: string; event: { type: string } });
const PROMPT = readFileSync(join(import.meta.dir, '../../prompts/live-chat.md'), 'utf8');
const KEY = 'sk-test-REALKEYNEVERLEAVES';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function setup(now = () => new Date('2026-11-29T15:00:00')) {
	const root = await mkdtemp(join(tmpdir(), 'csp-live-')); roots.push(root);
	const projects = new ProjectStore({ root: join(root, 'projects') });
	const created = await new ProjectCommandGateway(projects).createProject({ command: 'create_project', title: 'Live Project', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	const store = new ConversationStore(join(root, 'projects'));
	const ledger = new LiveChatLedger(join(root, 'live-chat-ledger.json'), now);
	const requests: LiveCreateParams[] = [];
	const deps = {
		apiKey: KEY as string | null,
		createSession: async (request: LiveCreateParams) => { requests.push(request); return captured.reply; },
		ledger,
		readProject: (id: string) => projects.readProject(id),
		readPrompt: async () => PROMPT,
		store
	};
	return { root, projectId: created.data.project_id, deps, requests, ledger, store, exists: async (id: string) => Boolean(await projects.readProject(id)) };
}

const offer = captured.request.transport.sdp;

describe('session route', () => {
	test('opens GPT-Live with the captured settings and hands back only the answer', async () => {
		const { deps, requests, projectId, store } = await setup();
		const result = await handleLiveSession(deps, projectId, { sdp: offer, screen: { stage: 'shots' } });
		expect(result.status).toBe(201);
		const data = (result.body as { data: Record<string, unknown> }).data;
		expect(data.session_id).toBe(captured.reply.session.id);
		expect(data.sdp).toBe(captured.reply.transport.sdp);
		expect(data.thread_id).toBe((await store.current(projectId)).thread_id);
		expect(data.today_usd).toBeCloseTo((15 * 0.05) / 60, 10);
		// The same settings ticket 1 captured, apart from the prompt text and the offer.
		const [sent] = requests;
		expect({ ...sent, session: { ...sent.session, instructions: '<prompts/live-chat.md>' } } as unknown).toEqual({ ...captured.request, transport: { type: 'webrtc', sdp: offer } });
		expect(sent.session.instructions).toContain('You are the voice of Creative Studio Pro');
		expect(sent.session.instructions).toContain('Stage: Shots.');
		expect(sent.session.instructions).not.toContain('{{');
	});

	test('the key never reaches the browser, even when OpenAI refuses', async () => {
		const { deps, projectId } = await setup();
		const ok = await handleLiveSession(deps, projectId, { sdp: offer });
		expect(JSON.stringify(ok.body)).not.toContain(KEY);
		const refused = await handleLiveSession({ ...deps, createSession: async () => { throw Object.assign(new Error(`Incorrect API key provided: ${KEY}`), { status: 401 }); } }, projectId, { sdp: offer });
		expect(refused.status).toBe(502);
		expect(JSON.stringify(refused.body)).not.toContain(KEY);
		expect(JSON.stringify(refused.body)).toContain('(401)');
	});

	test('a refused session costs nothing in the ledger', async () => {
		const { deps, projectId, ledger } = await setup();
		await handleLiveSession({ ...deps, createSession: async () => { throw new Error('nope'); } }, projectId, { sdp: offer });
		expect(await ledger.day()).toMatchObject({ usd: 0, sessions: 0 });
	});

	test('no key: no Live chat', async () => {
		const { deps, projectId, requests } = await setup();
		expect((await handleLiveSession({ ...deps, apiKey: null }, projectId, { sdp: offer })).status).toBe(404);
		expect(requests).toEqual([]);
		const status = await handleLiveStatus({ apiKey: null, ledger: null, dailyWarnUsd: null });
		expect((status.body as { data: { available: boolean } }).data.available).toBe(false);
	});

	test('bad input and unknown projects', async () => {
		const { deps, projectId } = await setup();
		expect((await handleLiveSession(deps, projectId, {})).status).toBe(400);
		expect((await handleLiveSession(deps, '../etc', { sdp: offer })).status).toBe(400);
		expect((await handleLiveSession(deps, '01a0f10b-cee6-7765-bdb9-d1de0d611a5e', { sdp: offer })).status).toBe(404);
	});
});

describe('usage route and the ledger', () => {
	test('the captured usage events price the chat and today', async () => {
		const { deps, projectId, ledger } = await setup();
		await handleLiveSession(deps, projectId, { sdp: offer });
		const id = captured.reply.session.id;
		let last: { chat_usd: number; today_usd: number } | null = null;
		for (const line of events) {
			if (line.event.type !== 'session.usage.updated' && line.event.type !== 'session.closed') continue;
			const result = await handleLiveUsage({ ledger }, { session_id: id, usage: usageOf(line.event), closed: line.event.type === 'session.closed' });
			expect(result.status).toBe(200);
			last = (result.body as { data: typeof last }).data;
		}
		expect(last!.chat_usd).toBeCloseTo((42 * 0.05) / 60, 10);
		expect(last!.today_usd).toBeCloseTo((42 * 0.05) / 60, 10);
		expect((await ledger.session(id))?.closed_at).not.toBeNull();
	});

	test('counts only grow; an unknown session is refused', async () => {
		const { deps, projectId, ledger } = await setup();
		await handleLiveSession(deps, projectId, { sdp: offer });
		const id = captured.reply.session.id;
		await handleLiveUsage({ ledger }, { session_id: id, usage: { active_seconds: 120, paused_seconds: 60 } });
		await handleLiveUsage({ ledger }, { session_id: id, usage: { active_seconds: 30, paused_seconds: 0 } });
		expect((await ledger.session(id))?.usd).toBeCloseTo(0.1 + 0.02, 10);
		expect((await handleLiveUsage({ ledger }, { session_id: 'live_made_up', usage: { active_seconds: 1, paused_seconds: 0 } })).status).toBe(404);
		expect((await handleLiveUsage({ ledger }, { session_id: id })).status).toBe(400);
	});

	test('the ledger is per day: a new day starts at zero, a session stays on the day it started', async () => {
		let clock = new Date('2026-11-29T23:59:00');
		const { root } = await setup();
		const ledger = new LiveChatLedger(join(root, 'ledger.json'), () => clock);
		await ledger.open('live_a', 'p');
		await ledger.open('live_b', 'p');
		expect(await ledger.day()).toMatchObject({ day: '2026-11-29', sessions: 2 });
		clock = new Date('2026-11-30T00:05:00');
		await ledger.record('live_a', { active_seconds: 600, paused_seconds: 0 });
		expect(await ledger.day()).toMatchObject({ day: '2026-11-30', usd: 0, sessions: 0 });
		const yesterday = await ledger.day('2026-11-29');
		expect(yesterday.usd).toBeCloseTo(0.5 + (15 * 0.05) / 60, 10);
		const file = JSON.parse(await readFile(join(root, 'ledger.json'), 'utf8'));
		expect(Object.keys(file.days)).toEqual(['2026-11-29']);
	});

	test('status gives today and the warning amount, default $2', async () => {
		const { deps, projectId, ledger } = await setup();
		await handleLiveSession(deps, projectId, { sdp: offer });
		const status = (await handleLiveStatus({ apiKey: KEY, ledger, dailyWarnUsd: null })).body as { data: Record<string, unknown> };
		expect(status.data).toEqual({ available: true, today_usd: (15 * 0.05) / 60, daily_warn_usd: 2, engine: 'gpt-live', engines: { 'gpt-live': true, 'gemini-live': false } });
		expect(JSON.stringify(status)).not.toContain(KEY);
		expect(((await handleLiveStatus({ apiKey: KEY, ledger, dailyWarnUsd: 0.5 })).body as { data: { daily_warn_usd: number } }).data.daily_warn_usd).toBe(0.5);
	});
});

describe('spoken turns', () => {
	test('the captured call is saved into the thread as spoken turns, and re-saving grows them in place', async () => {
		const { projectId, store, exists } = await setup();
		const thread = await store.current(projectId);
		const transcript = new LiveTranscript(`live-${captured.reply.session.id}`);
		const half = Math.floor(events.length / 2);
		const save = async () => handleSpokenTurns({ store, exists }, projectId, { thread_id: thread.thread_id, turns: transcript.takeChanged() });
		for (const line of events.slice(0, half)) if (line.dir === 'server') transcript.add(line.event);
		expect((await save()).status).toBe(200);
		for (const line of events.slice(half)) if (line.dir === 'server') transcript.add(line.event);
		await save();
		const saved = (await store.current(projectId)).turns;
		expect(saved.map((turn) => (turn.parts[0] as { text: string }).text)).toEqual(transcript.all().map((turn) => turn.text));
		expect(saved.every((turn) => turn.metadata?.spoken === true && turn.metadata?.at)).toBe(true);
		expect(saved[0]).toMatchObject({ role: 'user', parts: [{ type: 'text', text: 'Hey.' }] });
	});

	test('refuses an unknown thread, a bad id or a missing project', async () => {
		const { projectId, store, exists } = await setup();
		const turn = { id: 'live-x-1', role: 'user', text: 'Hi' };
		expect((await handleSpokenTurns({ store, exists }, projectId, { thread_id: 'nope', turns: [turn] })).status).toBe(404);
		const thread = await store.current(projectId);
		expect((await handleSpokenTurns({ store, exists }, projectId, { thread_id: thread.thread_id, turns: [{ ...turn, id: 'typed-1' }] })).status).toBe(400);
		expect((await handleSpokenTurns({ store, exists }, '01a0f10b-cee6-7765-bdb9-d1de0d611a5e', { thread_id: thread.thread_id, turns: [turn] })).status).toBe(404);
	});

	test('saves to one thread at the same moment both land', async () => {
		const { projectId, store, exists } = await setup();
		const thread = await store.current(projectId);
		await Promise.all(Array.from({ length: 8 }, (_, i) => handleSpokenTurns({ store, exists }, projectId, { thread_id: thread.thread_id, turns: [{ id: `live-race-${i}`, role: 'user', text: `turn ${i}` }] })));
		expect((await store.current(projectId)).turns).toHaveLength(8);
	});
});

test('liveInstructions fills the fields below the line', () => {
	const text = liveInstructions(PROMPT, { show: 'BLR', project: 'TR130 (Cold Open)', stage: 'Cut', screen_context: '# On screen now' });
	expect(text.startsWith('You are the voice of Creative Studio Pro')).toBe(true);
	expect(text).toContain('Show: BLR. Project: TR130 (Cold Open). Stage: Cut.\n# On screen now');
	expect(text).not.toContain('The instructions for GPT-Live');
});

test('the voice is given only the steering moves, each handed to the app (Live chat 8)', () => {
	const text = liveInstructions(PROMPT, { show: 'BLR', project: 'TR130', stage: 'Cut', screen_context: '' });
	expect(text).not.toContain('{{steering}}');
	const moves = text.split('These are the moves:\n\n')[1].split('\n\n')[0].split('\n');
	expect(moves.map((line) => line.split(':')[0])).toEqual(['- play', '- pause', '- seek', '- go to stage', '- open shot', '- open scene', '- select take', '- next take', '- previous take', '- next shot', '- previous shot', '- mark pick', '- find shot', '- select entries', '- loop', '- mute', '- latest cut', '- put marker', '- answer note', '- go to step', '- open score', '- open build mix', '- open details', '- undo', '- talk level', '- score']);
	// Live chat 14: never "do it yourself" about a move.
	expect(text).toContain('never say you can\'t move the app');
});

test('the app map is in the voice\'s instructions, with her rule: move first, then say it; never "click" (#159)', () => {
	const map = readFileSync(join(import.meta.dir, '../../prompts/app-map.md'), 'utf8');
	const body = map.replace(/\r\n/g, '\n').split('\n---\n')[1].trim();
	const text = liveInstructions(PROMPT, { show: 'BLR', project: 'TR130', stage: 'Cut', screen_context: '', app_map: body });
	expect(text).not.toContain('{{app_map}}');
	expect(text).toContain('**Score takes** `control:score_takes` `move:open_score`');
	expect(text).toContain('Take them there first, then say it in a line.');
	expect(text).toContain('never "you can click…"');
	expect(text).toContain('ask how they feel');
	// Without the map the call still opens, and the voice is told so.
	expect(liveInstructions(PROMPT, { show: 'BLR', project: 'TR130', stage: 'Cut', screen_context: '' })).toContain('The app map could not be read.');
});
