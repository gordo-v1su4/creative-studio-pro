import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ChatCompletion } from 'openai/resources/chat/completions';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { cutsOf } from '../../src/lib/domain/cuts';
import { claudeCost, gptSolCost, type CouncilAnswer } from '../../src/lib/domain/council';
import { editorCost } from '../../src/lib/domain/editor';
import type { CounterEntry } from '../../src/lib/domain/frame-counter';
import type { Cut, CutEntry, Project } from '../../src/lib/domain/schemas';
import type { GeminiClient, GeminiRequest } from '../../src/lib/server/gemini';
import { CouncilRunLog, claudeRequest, gptRequest, handleCouncilQuote, handleCouncilRun, type AnthropicPost, type CouncilDeps, type OpenAIComplete } from '../../src/lib/server/council';
import { testMedia } from '../helpers/media-copy';

/**
 * The council (R&D, ADR 0019) through its handlers, on the locked version recorded for the Editor
 * (tests/fixtures/gemini-editor). Every seat is a fake: nothing here calls Google, OpenAI, Anthropic or ffmpeg.
 * The first entry runs 0–2.04 s, the second 2.04–3.88 s.
 */

const FIXTURES = join(import.meta.dir, '..', 'fixtures', 'gemini-editor');
const recorded = JSON.parse(readFileSync(join(FIXTURES, 'cut.json'), 'utf8')) as {
	fps: number; frames: number; counter: CounterEntry[]; entries: CutEntry[];
	cards: Array<{ card_id: string; title: string }>; takes: Array<{ asset_id: string; card_id: string; name: string; duration_s?: number }>;
};

let root: string;
let store: ProjectStore;
let gateway: ProjectCommandGateway;
let project: Project;
let cut: Cut;
let log: CouncilRunLog;
let calls: string[];

const must = <T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): T => { if (!r.ok) throw new Error(r.error.message); return r.data; };

const USAGE = { input_tokens: 20_000, output_tokens: 2_000 };
const member = (notes: Array<{ at_s: number; note: string; kind?: string; severity?: number }>, score: number, summary = 'It holds.') =>
	JSON.stringify({ notes: notes.map((n) => ({ kind: 'note', severity: 2, ...n })), score, summary });
const votes = (ids: Array<[string, boolean]>, score: number) => JSON.stringify({ votes: ids.map(([id, agree]) => ({ id, agree, why: agree ? '' : 'It reads fine' })), score });
const VERDICT = JSON.stringify({ verdict: 'It mostly works. Trim the door.', agreed: ['Trim the door'], differ: ['The vial beat'] });

type Script = { round1: string; round2?: string; chair?: string | Error };
const kindOf = (schema: unknown) => {
	const props = Object.keys((schema as { properties?: Record<string, unknown> })?.properties ?? {});
	return props.includes('verdict') ? 'chair' : props.includes('votes') ? 'round2' : 'round1';
};

const fakeGemini = (script: Script): GeminiClient => ({
	async generate(request: GeminiRequest) {
		const kind = kindOf(request.responseJsonSchema);
		calls.push(`gemini:${kind}`);
		if (kind === 'round1') expect(request.video).toBeTruthy();
		const reply = kind === 'chair' ? script.chair ?? VERDICT : kind === 'round2' ? script.round2 ?? votes([], 7) : script.round1;
		if (reply instanceof Error) throw reply;
		return { text: reply, usage: { ...USAGE, thought_tokens: 0 }, finish: 'STOP', body: {} };
	}
});
const fakeOpenAI = (script: Script | Error): OpenAIComplete => async (body) => {
	const kind = kindOf((body.response_format as { json_schema: { schema: unknown } }).json_schema.schema);
	calls.push(`gpt:${kind}`);
	if (script instanceof Error) throw script;
	const content = kind === 'round2' ? script.round2 ?? votes([], 7) : script.round1;
	return { id: 'x', object: 'chat.completion', created: 0, model: 'gpt-6.1-sol', choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content, refusal: null } }], usage: { prompt_tokens: USAGE.input_tokens, completion_tokens: USAGE.output_tokens, total_tokens: 0 } } as ChatCompletion;
};
const fakeClaude = (script: Script): AnthropicPost => async (body) => {
	const kind = kindOf((body.output_config as { format: { schema: unknown } }).format.schema);
	calls.push(`claude:${kind}`);
	const text = kind === 'round2' ? script.round2 ?? votes([], 7) : script.round1;
	return { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: USAGE.input_tokens, output_tokens: USAGE.output_tokens } };
};

const deps = (extra: Partial<CouncilDeps> = {}): CouncilDeps => ({
	gemini: fakeGemini({ round1: member([{ at_s: 1.0, note: 'Trim the door', severity: 3 }], 7) }),
	openai: fakeOpenAI({ round1: member([{ at_s: 1.4, note: 'The door drags' }], 6) }),
	anthropic: fakeClaude({ round1: member([{ at_s: 0.6, note: 'Door beat is long' }], 8) }),
	agent: async () => { throw new Error('the Agent is not asked while Claude sits'); },
	readProject: (id) => store.readProject(id),
	media: testMedia(root),
	burn: async (_media, _project, input) => ({ ok: true, file: input.output, entries: recorded.counter, fps: recorded.fps, frames: recorded.frames }),
	frames: () => ({ sourceFor: () => '/take.mp4', grab: async () => new Uint8Array([0xff, 0xd8, 0xff]) }),
	budget: async () => 5,
	log,
	...extra
});

beforeEach(async () => {
	calls = [];
	root = await mkdtemp(join(tmpdir(), 'csp-council-'));
	store = new ProjectStore({ root });
	gateway = new ProjectCommandGateway(store);
	log = new CouncilRunLog(join(root, 'council-runs.jsonl'));
	project = must(await gateway.createProject({ command: 'create_project', title: 'Council', brief: '', creative_focus: 'full room', created_by: 'test' }));
	const take = (t: (typeof recorded.takes)[number]) => ({ asset_id: t.asset_id, kind: 'video' as const, name: t.name, url: `/api/projects/${project.project_id}/files/${t.asset_id}.mp4`, mime_type: 'video/mp4', created_at: new Date().toISOString(), ...(t.duration_s ? { duration_s: t.duration_s } : {}) });
	for (const card of recorded.cards) {
		const [first, ...more] = recorded.takes.filter((t) => t.card_id === card.card_id);
		project = must(await gateway.handle({ command: 'add_beat', project_id: project.project_id, expected_version: project.version, card_id: card.card_id, title: card.title, take: take(first) })) as Project;
		for (const t of more) project = must(await gateway.handle({ command: 'add_take', project_id: project.project_id, expected_version: project.version, card_id: card.card_id, take: take(t) })) as Project;
	}
	project = must(await gateway.handle({ command: 'push_cut', project_id: project.project_id, expected_version: project.version, name: 'A1', entries: recorded.entries.map(({ entry_id: _id, ...entry }) => entry) })) as Project;
	cut = cutsOf(project.production)[0];
	project = must(await gateway.handle({ command: 'lock_cut', project_id: project.project_id, expected_version: project.version, cut_id: cut.cut_id })) as Project;
	cut = cutsOf(project.production)[0];
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const run = (extra: Partial<CouncilDeps> = {}, body: Record<string, unknown> = {}) => handleCouncilRun(deps(extra), project.project_id, { cut_id: cut.cut_id, version: 1, question: 'Does the door land?', ...body });
const data = (result: { body: unknown }) => (result.body as { data: CouncilAnswer }).data;

describe('the council route', () => {
	test('all three agree on one moment: one merged note, 3 of 3, no round 2, the chair’s verdict; nothing written to the project', async () => {
		const before = JSON.stringify(await store.readProject(project.project_id));
		const result = await run();
		expect(result.status).toBe(200);
		const answer = data(result);
		expect(answer.rounds).toBe(1);
		expect(calls.filter((c) => c.endsWith('round2'))).toEqual([]);
		expect(answer.notes).toHaveLength(1);
		expect(answer.notes[0]).toMatchObject({ id: 'n1', at_s: 1, kind: 'note', note: 'Trim the door', members: ['gemini', 'gpt', 'claude'], agree: 3, severity: 3 });
		expect(answer.notes[0].code).toBeTruthy();
		expect(answer.verdict).toBe('It mostly works. Trim the door.');
		expect(answer.seats.map((s) => [s.seat, s.ok, s.score_round1, s.score_round2])).toEqual([['gemini', true, 7, null], ['gpt', true, 6, null], ['claude', true, 8, null]]);
		expect(answer.budget_usd).toBe(5);
		expect(JSON.stringify(await store.readProject(project.project_id))).toBe(before);
	});

	test('the cost is the sum of every call, by each seat’s price, and today’s spend reads it from the log', async () => {
		const answer = data(await run());
		const expected = editorCost(USAGE) * 2 /* round 1 + chair */ + gptSolCost(USAGE) + claudeCost(USAGE);
		expect(answer.usd).toBeCloseTo(expected, 9);
		expect(answer.today_usd).toBeCloseTo(expected, 9);
		const [line] = await log.lines();
		expect(line).toMatchObject({ ok: true, cut_id: cut.cut_id, version: 1, rounds: 1 });
		expect(line.usd).toBeCloseTo(expected, 9);
		expect(line.seats.map((s) => s.seat)).toEqual(['gemini', 'gpt', 'claude']);
	});

	test('they disagree: round 2 runs on text alone and the votes set the agree counts', async () => {
		const result = await run({
			gemini: fakeGemini({ round1: member([{ at_s: 1.0, note: 'Trim the door' }, { at_s: 3.0, note: 'Vial reads late' }], 6), round2: votes([['n1', true], ['n2', true]], 6.5) }),
			openai: fakeOpenAI({ round1: member([{ at_s: 1.2, note: 'Door drags' }], 5), round2: votes([['n1', true], ['n2', false]], 5) }),
			anthropic: fakeClaude({ round1: member([], 8), round2: votes([['n1', true], ['n2', true]], 7) })
		});
		const answer = data(result);
		expect(answer.rounds).toBe(2);
		expect(calls.filter((c) => c.endsWith('round2')).sort()).toEqual(['claude:round2', 'gemini:round2', 'gpt:round2']);
		expect(answer.notes.map((n) => [n.id, n.agree, n.members])).toEqual([['n1', 3, ['gemini', 'gpt']], ['n2', 2, ['gemini']]]);
		expect(answer.seats.map((s) => s.score_round2)).toEqual([6.5, 5, 7]);
	});

	test('a seat that fails is reported and the others go on', async () => {
		const result = await run({ openai: fakeOpenAI(new Error('OpenAI is down (503)')) });
		expect(result.status).toBe(200);
		const answer = data(result);
		expect(answer.seats.find((s) => s.seat === 'gpt')).toMatchObject({ ok: false, error: 'OpenAI is down (503)', score_round1: null });
		expect(answer.notes[0]).toMatchObject({ members: ['gemini', 'claude'], agree: 2 });
		const [line] = await log.lines();
		expect(line.seats.find((s) => s.seat === 'gpt')).toMatchObject({ ok: false, usd: 0 });
	});

	test('no Claude key: the Agent model sits on stills; with no images it is reported instead', async () => {
		const seen: number[] = [];
		const agentClient = {
			choice: { provider: 'hyper', model: 'kimi-k3', source: 'app' },
			async generate(input: { images?: unknown[] }) { seen.push(input.images?.length ?? 0); return member([{ at_s: 1.1, note: 'Door' }], 7); }
		};
		const sat = data(await run({ anthropic: null, agent: async () => ({ ok: true, client: agentClient as never, vision: true }) }));
		expect(sat.seats.map((s) => [s.seat, s.model, s.ok])).toEqual([['gemini', 'gemini-3.1-pro-preview', true], ['gpt', 'gpt-6.1-sol', true], ['agent', 'kimi-k3', true]]);
		expect(seen[0]).toBeGreaterThan(0);
		const blind = data(await run({ anthropic: null, agent: async () => ({ ok: true, client: agentClient as never, vision: false }) }));
		expect(blind.seats.find((s) => s.seat === 'agent')).toMatchObject({ ok: false, error: expect.stringContaining("can't take images") });
	});

	test('the chair fails: the verdict is built from the counts, under 400 characters', async () => {
		const answer = data(await run({ gemini: fakeGemini({ round1: member([{ at_s: 1.0, note: 'Trim the door', severity: 3 }], 7), chair: new Error('Gemini 500') }) }));
		expect(answer.verdict).toContain('3 seats answered, scoring it 7 out of 10');
		expect(answer.verdict).toContain('Trim the door');
		expect(answer.verdict.length).toBeLessThanOrEqual(400);
		expect(answer.agreed).toHaveLength(1);
		expect((await log.lines())[0].message).toContain('chair: Gemini 500');
	});

	test('over the daily budget it refuses, saying the amount, and asks no one', async () => {
		await log.append({ at: new Date().toISOString(), project_id: project.project_id, cut_id: cut.cut_id, version: 1, ok: true, seats: [], rounds: 1, usd: 5.25, seconds: 40, message: 'earlier' });
		const result = await run();
		expect(result.status).toBe(429);
		expect(result.body).toMatchObject({ ok: false, error: { code: 'OVER_BUDGET' } });
		expect(JSON.stringify(result.body)).toContain('$5.25');
		expect(JSON.stringify(result.body)).toContain('$5.00');
		expect(calls).toEqual([]);
	});

	test('refusals: no Gemini key, a version not locked, a bad body', async () => {
		expect((await run({ gemini: null })).body).toMatchObject({ error: { code: 'NO_KEY' } });
		expect((await handleCouncilRun(deps(), project.project_id, { cut_id: cut.cut_id, version: 9 })).body).toMatchObject({ error: { code: 'NOT_LOCKED' } });
		expect((await handleCouncilRun(deps(), project.project_id, { cut_id: cut.cut_id })).body).toMatchObject({ error: { code: 'BAD_REQUEST' } });
		expect((await run({}, { from_s: 30, to_s: 10 })).body).toMatchObject({ error: { code: 'BAD_REQUEST' } });
		expect(calls).toEqual([]);
	});

	test('the quote names the seats, an estimate, today’s spend and the budget, and asks no model', async () => {
		const quote = await handleCouncilQuote(deps({ openai: null }), project.project_id, new URLSearchParams({ cut_id: cut.cut_id, version: '1' }));
		expect(quote.status).toBe(200);
		const q = (quote.body as { data: { seats: Array<{ seat: string }>; missing: Array<{ seat: string }>; usd: number; today_usd: number; budget_usd: number; available: boolean } }).data;
		expect(q.seats.map((s) => s.seat)).toEqual(['gemini', 'claude']);
		expect(q.missing.map((s) => s.seat)).toEqual(['gpt']);
		expect(q).toMatchObject({ available: true, today_usd: 0, budget_usd: 5 });
		expect(q.usd).toBeGreaterThan(0);
		expect(calls).toEqual([]);
	});
});

describe('the requests each seat gets', () => {
	const still = { label: 'Still 1: 0:01.0 DRP_0010', image: { data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' } };
	const ask = { system: 'sys', text: 'judge', stills: [still], schema: { type: 'object' }, effort: 'medium' as const, maxTokens: 16_000, timeoutMs: 1000 };

	test('GPT: labelled images then the words, strict JSON, reasoning effort', () => {
		const body = gptRequest(ask);
		expect(body).toMatchObject({ model: 'gpt-6.1-sol', reasoning_effort: 'medium', response_format: { type: 'json_schema', json_schema: { strict: true } } });
		const parts = body.messages[1].content as Array<{ type: string }>;
		expect(parts.map((p) => p.type)).toEqual(['text', 'image_url', 'text']);
	});

	test('Claude: Opus 5.5, adaptive thinking with effort, structured output, fallbacks, base64 images', () => {
		const body = claudeRequest(ask) as { model: string; thinking: unknown; output_config: unknown; fallbacks: unknown; messages: Array<{ content: Array<{ type: string; source?: { data: string } }> }> };
		expect(body).toMatchObject({ model: 'claude-opus-5-5', thinking: { type: 'adaptive' }, output_config: { effort: 'medium', format: { type: 'json_schema' } }, fallbacks: 'default' });
		expect(body.messages[0].content.map((c) => c.type)).toEqual(['text', 'image', 'text']);
		expect(body.messages[0].content[1].source?.data).toBe('AQID');
	});
});
