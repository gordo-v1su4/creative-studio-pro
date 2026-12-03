import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatCompletion, ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions';
import { LiveChatLedger } from '../../src/lib/server/live-chat';
import { handleLiveIntent, intentRequest } from '../../src/lib/server/live-intent';
import { INTENT_MODEL, intentCatalog, intentCost, intentOf } from '../../src/lib/domain/live-intent';
import { steer, type SteerState, type SteeringCall } from '../../src/lib/domain/live-steering';

/**
 * Live chat 14 (#102 / V1S-579): the fast model reads the operator's words from the call of 2026-11-30 into moves.
 * The model is a fake fed the replies in `tests/fixtures/openai-intent/` (see its README); no OpenAI calls.
 */

const reply = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, '../fixtures/openai-intent', name), 'utf8')) as ChatCompletion;
const PROJECT = '01a2067a-0000-7000-8000-00000000a861';
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

const shot = (card_id: string, code: string, title: string, beat: string, scene: string) => ({ card_id, code, title, takes: [], pick_id: null, room_takes: [], rejected: [], beat, scene, tags: '' });
/** TR130 on Cut, Cut 1 open (55 entries, Restraint slips at 47), Cut 3 the latest. */
const tr130: SteerState = {
	where: 'TR130', stage: 'shots', shot_id: null, scene_id: null, take_id: null, viewer: false, undo: null,
	shots: [
		shot('p1', 'BLR_TR130_PTY_0010', 'Amber at the party', 'Amber at the party', 'PTY Amber at the wrong party'),
		// Its pick tagged as the caption step would ("bathroom; drinks a red vial"): what the find needs to trust a code.
		{ ...shot('k1', 'BLR_TR130_PCK_0010', 'Restraint slips', 'Restraint slips', 'PCK Red and the pickup deadline'), tags: 'bathroom; Kai drinks a red vial' },
		// TR130's two party shots the real reply named, as they are: titles only.
		shot('p4', 'BLR_TR130_PTY_0040', 'The Pledge and the empty stair', 'The Pledge and the empty stair', 'PTY Amber at the wrong party'),
		shot('p5', 'BLR_TR130_PTY_0050', 'Mara corners Lucian', 'Mara corners Lucian', 'PTY Amber at the wrong party'),
		shot('k2', 'BLR_TR130_PCK_0020', 'Across the boundary', 'Across the boundary', 'PCK Red and the pickup deadline')
	],
	scenes: [{ group_id: 'g8', code: 'PTY', title: 'Amber at the wrong party' }, { group_id: 'g9', code: 'PCK', title: 'Red and the pickup deadline' }],
	playback: { surface: 'cut', playing: false, time_s: 0, length_s: 110, looping: false, muted: false, picked: [], entries: Array.from({ length: 55 }, (_, i) => ({ id: `e${i + 1}`, card_id: i === 46 ? 'k1' : i === 47 ? 'k2' : 'p1', start_s: i * 2 })) },
	cuts: [{ cut_id: 'c1', name: 'Cut 1', created_at: '2026-11-20T08:00:00.000Z' }, { cut_id: 'c3', name: 'Cut 3', created_at: '2026-11-29T08:00:00.000Z' }],
	cut_id: 'c1'
};

async function setup(name: string) {
	const root = await mkdtemp(join(tmpdir(), 'csp-intent-')); roots.push(root);
	const ledger = new LiveChatLedger(join(root, 'ledger.json'), () => new Date('2026-11-30T20:00:00'));
	const sent: ChatCompletionCreateParamsNonStreaming[] = [];
	let clock = 1000;
	const deps = {
		apiKey: 'sk-test', ledger, exists: async (id: string) => id === PROJECT, story: async () => 'Blood Rush.\n\nThe rules of the world:\n- The Rush (the red vial) strips away Amber\'s restraint.',
		now: () => (clock += 700),
		complete: async (body: ChatCompletionCreateParamsNonStreaming) => { sent.push(body); return reply(name); }
	};
	return { deps, ledger, sent, root };
}

async function movesFor(name: string, task: string) {
	const { deps, ledger, sent, root } = await setup(name);
	const result = await handleLiveIntent(deps, PROJECT, { task, catalog: intentCatalog(tr130) });
	expect(result.status).toBe(200);
	const data = (result.body as { data: { agent: boolean; moves: SteeringCall[]; ms: number; usd: number } }).data;
	return { data, ledger, sent, root };
}

/** The moves applied in order, each against the state the one before left (as the browser does). */
function run(moves: SteeringCall[], state: SteerState) {
	return moves.map((move) => steer(move, state));
}

describe('the call\'s words become the right moves through the fast model', () => {
	test('"can we go to the cut, the latest cut": the latest cut, opened on Cut', async () => {
		const { data, sent } = await movesFor('latest-cut.json', 'Um, can we go to the cut? I wanted to see some shots that were in the cut of the our most, our latest cut');
		expect(data.moves).toEqual([{ name: 'latest_cut', arguments: {} }]);
		expect(run(data.moves, tr130)).toEqual([{ ok: true, action: [{ type: 'cut', cut_id: 'c3' }], undo: { actions: [{ type: 'cut', cut_id: 'c1' }, { type: 'stage', stage: 'shots' }], what: 'opening Cut 3' }, say: 'Cut 3, the latest cut, is open on Cut.' }]);
		// What the model was sent: the fast model, strict JSON, the story, the list and the words.
		expect(sent[0].model).toBe(INTENT_MODEL);
		expect(sent[0].reasoning_effort).toBe('none');
		expect(sent[0].response_format).toMatchObject({ type: 'json_schema', json_schema: { name: 'moves', strict: true } });
		const user = String(sent[0].messages[1].content);
		expect(user).toContain('The Rush (the red vial)');
		expect(user).toContain('PCK_0010 | Restraint slips');
		expect(user).toContain('Cuts: Cut 1, Cut 3 (latest).');
		expect(user).toContain('47 PCK_0010');
	});
	test('"find the part when he drinks the red vial in the bathroom": Restraint slips, entry 47 of the cut', async () => {
		const { data } = await movesFor('find-red-vial.json', 'Okay, can we just focus on, Um, the part when he he drinks the the red the red blood rush Uh .vial in the bathroom? Can you find that for me');
		expect(data.moves.map((move) => move.name)).toEqual(['find_shot']);
		const [found] = run(data.moves, { ...tr130, stage: 'cut' });
		expect(found).toMatchObject({ ok: true, action: [{ type: 'entries', ids: ['e47'] }, { type: 'seek', to_s: 92 }], say: 'Found it: entry 47, PCK_0010, "Restraint slips".' });
	});
	test('"isolate entries forty-seven through fifty-one and loop it without sound": select, loop, mute', async () => {
		const { data } = await movesFor('isolate-loop-mute.json', 'So entry entry forty-seven through entry fifty-one. Let\'s just isolate that and like Um .loop that and just select that and have that loop without sound');
		expect(data.moves).toEqual([
			{ name: 'select_entries', arguments: { from: 47, to: 51 } }, { name: 'loop', arguments: { on: true } }, { name: 'mute', arguments: { on: true } }
		]);
		const onCut = { ...tr130, stage: 'cut' as const };
		const selected = steer(data.moves[0], onCut);
		expect(selected).toMatchObject({ ok: true, action: [{ type: 'entries', ids: ['e47', 'e48', 'e49', 'e50', 'e51'] }, { type: 'seek', to_s: 92 }] });
		const after = { ...onCut, playback: { ...onCut.playback!, picked: ['e47', 'e48', 'e49', 'e50', 'e51'] } };
		expect(steer(data.moves[1], after)).toMatchObject({ ok: true, action: [{ type: 'loop', on: true }], say: 'Looping entries 47 to 51.' });
		expect(steer(data.moves[2], { ...after, playback: { ...after.playback, looping: true } })).toMatchObject({ ok: true, action: [{ type: 'mute', on: true }], say: 'Muted.' });
	});
	test('the real reply (gpt-5-nano, 1.75 s): it guessed two party shots no word of the ask supports; the find asks, never opens one', async () => {
		const { data } = await movesFor('find-red-vial-real.json', 'the part when he drinks the red vial in the bathroom');
		expect(data.moves).toEqual([
			{ name: 'find_shot', arguments: { code: 'PTY TR130 08', query: 'the red blood rush vial in the bathroom', codes: ['PTY_0040', 'PTY_0050'] } },
			{ name: 'open_shot', arguments: { code: 'PTY_0040' } }
		]);
		// Here the tagged shot's words meet the ask, so the word match finds it in spite of the guess.
		expect(steer(data.moves[0], { ...tr130, stage: 'cut' })).toMatchObject({ ok: true, say: 'Found it: entry 47, PCK_0010, "Restraint slips".' });
		// On the board as it is (no tags), the guess is asked about, so the browser stops there (it runs moves until
		// the first refusal) and the open_shot after it never runs.
		const untagged = { ...tr130, stage: 'cut' as const, shots: tr130.shots.map((entry) => ({ ...entry, tags: '' })) };
		expect(steer(data.moves[0], untagged)).toEqual({ ok: false, reason: 'I\'m not sure. Maybe PTY_0040, "The Pledge and the empty stair", or PTY_0050, "Mara corners Lucian"? Nothing in their names says so; say the code to open one.' });
	});
	test('real work goes to the Agent: no moves', async () => {
		const { data } = await movesFor('trailer-ideas.json', 'what would a trailer of this look like, what do you think would be a good suggestion');
		expect(data).toMatchObject({ agent: true, moves: [] });
	});
});

describe('cost and time', () => {
	test('each call is its own ledger line, priced from its tokens, and counted in the day', async () => {
		const { data, ledger, root } = await movesFor('isolate-loop-mute.json', 'entries 47 to 51, loop, mute');
		expect(data.ms).toBe(700);
		const usd = intentCost({ input_tokens: 4644, cached_tokens: 4480, output_tokens: 118 });
		expect(data.usd).toBeCloseTo(usd, 10);
		expect(usd).toBeLessThan(0.002); // gpt-6.1-terra (2026-12-03): under a fifth of a cent a call
		const file = JSON.parse(await readFile(join(root, 'ledger.json'), 'utf8'));
		expect(file.intents['2026-11-30']).toEqual({ 'gpt-5-nano-2025-08-07': { calls: 1, input_tokens: 4644, cached_tokens: 4480, output_tokens: 118 } });
		expect(file.days).toEqual({});
		expect(await ledger.day('2026-11-30')).toMatchObject({ sessions: 0, intent_calls: 1 });
		expect((await ledger.day('2026-11-30')).usd).toBeCloseTo(usd, 10);
	});
});

describe('the handler', () => {
	test('off without the key; bad bodies and unknown projects refused; a failure hands the ask on, the key never shown', async () => {
		const { deps } = await setup('latest-cut.json');
		expect((await handleLiveIntent({ ...deps, apiKey: null }, PROJECT, { task: 'x', catalog: 'y' })).status).toBe(404);
		expect((await handleLiveIntent(deps, PROJECT, { task: '' })).status).toBe(400);
		expect((await handleLiveIntent(deps, '01a2067a-0000-7000-8000-000000000000', { task: 'x', catalog: 'y' })).status).toBe(404);
		const failed = await handleLiveIntent({ ...deps, complete: async () => { throw new Error('401 bad key sk-abc123'); } }, PROJECT, { task: 'x', catalog: 'y' });
		expect(failed.status).toBe(502);
		expect(JSON.stringify(failed.body)).not.toContain('sk-abc123');
	});
	test('an unreadable or unknown answer is the Agent\'s', () => {
		expect(intentOf('not json')).toEqual({ agent: true, moves: [] });
		expect(intentOf(JSON.stringify({ agent: false, moves: [{ name: 'render_it' }] }))).toEqual({ agent: true, moves: [] });
		expect(intentOf(JSON.stringify({ agent: false, moves: [] }))).toEqual({ agent: true, moves: [] });
		expect(intentOf(JSON.stringify({ agent: false, moves: [{ name: 'select_take', take: 'last', code: null, codes: [] }] }))).toEqual({ agent: false, moves: [{ name: 'select_take', arguments: { take: 'last' } }] });
	});
	test('put_marker carries its kind and note (Editor 2); a kind outside the four is unreadable', () => {
		expect(intentOf(JSON.stringify({ agent: false, moves: [{ name: 'put_marker', kind: 'continuity', note: 'the cup jumps', code: null }] }))).toEqual({ agent: false, moves: [{ name: 'put_marker', arguments: { kind: 'continuity', note: 'the cup jumps' } }] });
		expect(intentOf(JSON.stringify({ agent: false, moves: [{ name: 'put_marker', kind: 'praise' }] }))).toEqual({ agent: true, moves: [] });
	});
	test('#159: music asks are score moves, and Cut steps are go_to_step with its step', () => {
		const ask = (score: unknown, moves: unknown[] = []) => intentOf(JSON.stringify({ agent: false, moves, score }));
		expect(ask({ type: 'open', note: null, take: null, against_cut: null })).toEqual({ agent: false, moves: [], score: { type: 'open' } });
		expect(ask({ type: 'rewrite', note: ' more trailer, less pop ', take: null, against_cut: null })).toEqual({ agent: false, moves: [], score: { type: 'rewrite', note: 'more trailer, less pop' } });
		expect(ask({ type: 'play', note: null, take: 2, against_cut: true })).toEqual({ agent: false, moves: [], score: { type: 'play', take: 2, against_cut: true } });
		expect(ask({ type: 'use', note: null, take: 3, against_cut: null })).toEqual({ agent: false, moves: [], score: { type: 'use', take: 3 } });
		// A take move with no take is nobody's: the Agent's.
		expect(ask({ type: 'use', note: null, take: null, against_cut: null })).toEqual({ agent: true, moves: [] });
		expect(ask(null, [{ name: 'go_to_step', step: 'sound' }])).toEqual({ agent: false, moves: [{ name: 'go_to_step', arguments: { step: 'sound' } }] });
	});
	test('#159: the catalog says the Cut step and whether Score takes and Details are open', () => {
		const catalog = intentCatalog({ ...tr130, stage: 'cut', tab: 'cuts', panels: { score: false, details: true } } as SteerState);
		expect(catalog).toContain('step: Picture');
		expect(catalog).toContain('Score takes closed');
		expect(catalog).toContain('Details open');
	});
	test('the request puts the fixed rules first, so repeat calls reuse the cached prefix', () => {
		const a = intentRequest('one', 'list'), b = intentRequest('two', 'list');
		expect(a.messages[0]).toEqual(b.messages[0]);
		expect(String(a.messages[0].content)).toContain('- latest cut: Open the latest cut on the Cut stage.');
	});
});
