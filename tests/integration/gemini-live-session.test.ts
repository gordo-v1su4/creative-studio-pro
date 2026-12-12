import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { ConversationStore } from '../../src/lib/server/conversation-store';
import { LiveChatLedger, handleLiveStatus, handleLiveUsage, liveEngineFor } from '../../src/lib/server/live-chat';
import { createTokenMinter, handleGeminiSession, tokenRequest, type TokenRequest } from '../../src/lib/server/gemini-live';

const PROMPT = readFileSync(join(import.meta.dir, '../../prompts/gemini-live.md'), 'utf8');
const KEY = 'AIzaTESTKEYNEVERLEAVES';
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function setup(mint: (body: TokenRequest) => Promise<string>) {
	const root = await mkdtemp(join(tmpdir(), 'csp-gemini-live-')); roots.push(root);
	const projects = new ProjectStore({ root: join(root, 'projects') });
	const created = await new ProjectCommandGateway(projects).createProject({ command: 'create_project', title: 'Live Project', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	const ledger = new LiveChatLedger(join(root, 'ledger.json'), () => new Date('2026-12-11T19:00:00'));
	const deps = {
		apiKey: KEY as string | null, mint, ledger,
		readProject: (id: string) => projects.readProject(id),
		readPrompt: async () => PROMPT,
		store: new ConversationStore(join(root, 'projects')),
		now: () => new Date('2026-12-11T19:00:00Z')
	};
	return { projectId: created.data.project_id, deps, ledger };
}

describe('Gemini Live session (R&D)', () => {
	test('mints a one-session token locked to the model and hands back the setup; the key never goes back', async () => {
		const asked: TokenRequest[] = [];
		const { projectId, deps, ledger } = await setup(async (body) => { asked.push(body); return 'auth_tokens/abc'; });
		const result = await handleGeminiSession(deps, projectId, { screen: { stage: 'cut' } });
		expect(result.status).toBe(201);
		const data = (result.body as { data: Record<string, string> }).data;
		expect(data.token).toBe('auth_tokens/abc');
		expect(data.model).toBe('gemini-4-live');
		expect(data.session_id).toMatch(/^gl_/);
		expect(data.instructions).toContain('`watch`');
		expect(data.instructions).not.toContain('{{');
		expect(JSON.stringify(result.body)).not.toContain(KEY);
		expect(asked[0]).toEqual({ uses: 1, expireTime: '2026-12-11T20:00:00.000Z', newSessionExpireTime: '2026-12-11T19:02:00.000Z', liveConnectConstraints: { model: 'models/gemini-4-live' } });
		expect((await ledger.session(data.session_id))?.engine).toBe('gemini-live');
	});

	test('no key: off; Google refuses: the message is passed on with any key-shaped text hidden', async () => {
		const { projectId, deps } = await setup(async () => { throw Object.assign(new Error(`bad key ${KEY}`), { status: 400 }); });
		expect((await handleGeminiSession({ ...deps, apiKey: null }, projectId, {})).status).toBe(404);
		const refused = await handleGeminiSession(deps, projectId, {});
		expect(refused.status).toBe(502);
		expect(JSON.stringify(refused.body)).not.toContain(KEY);
	});

	test('the ledger prices a Gemini call by its tokens, and the totals only grow', async () => {
		const { projectId, deps, ledger } = await setup(async () => 'auth_tokens/abc');
		const opened = await handleGeminiSession(deps, projectId, {});
		const sessionId = (opened.body as { data: { session_id: string } }).data.session_id;
		const first = await handleLiveUsage({ ledger }, { session_id: sessionId, tokens: { audio_in: 1500, audio_out: 1500 } });
		expect((first.body as { data: { chat_usd: number } }).data.chat_usd).toBeCloseTo(0.0225, 4);
		const late = await handleLiveUsage({ ledger }, { session_id: sessionId, tokens: { audio_in: 10 }, closed: true });
		expect((late.body as { data: { chat_usd: number } }).data.chat_usd).toBeCloseTo(0.0225, 4);
		expect((await handleLiveUsage({ ledger }, { session_id: sessionId })).status).toBe(400);
	});

	test('the token minter sends the key in a header and reads the token name', async () => {
		let sent: RequestInit | undefined;
		const mint = createTokenMinter(KEY, (async (_url: string, init: RequestInit) => { sent = init; return new Response(JSON.stringify({ name: 'auth_tokens/xyz' })); }) as unknown as typeof fetch);
		expect(await mint(tokenRequest(new Date('2026-12-11T19:00:00Z')))).toBe('auth_tokens/xyz');
		expect((sent?.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
	});

	test('the chosen voice is used when its key is set, else the other', async () => {
		expect(liveEngineFor('gemini-live', { 'gpt-live': true, 'gemini-live': true })).toBe('gemini-live');
		expect(liveEngineFor('gemini-live', { 'gpt-live': true, 'gemini-live': false })).toBe('gpt-live');
		const status = await handleLiveStatus({ apiKey: null, geminiKey: KEY, engine: 'gpt-live', ledger: null, dailyWarnUsd: null });
		expect((status.body as { data: { available: boolean; engine: string } }).data).toMatchObject({ available: true, engine: 'gemini-live' });
	});
});
