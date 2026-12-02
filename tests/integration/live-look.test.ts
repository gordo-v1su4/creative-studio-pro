import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { projectSchema, productionStateSchema, type Project } from '../../src/lib/domain/schemas';
import { cutFrameTimes, cutPointOf, cutSpoken, isCutAsk, isCutCard, isLookAsk, lookRefusal, trimsFor, type CutCard } from '../../src/lib/domain/live-look';
import { applySetTakeTrim } from '../../src/lib/domain/takes';
import { ConversationStore } from '../../src/lib/server/conversation-store';
import { handleCut, handleLook, type LookDeps } from '../../src/lib/server/live-look';
import type { AgentModelClient, ModelImage } from '../../src/lib/server/model-provider';
import { testMedia } from '../helpers/media-copy';
/** A take's address as a path under the old files/ folder (the grab is faked, so the file need not exist). */
const projectFile = (root: string, id: string, url: string) => { const path = testMedia(root).pathOf(id, url); return path ? join(root, id, 'files', path) : null; };

/**
 * Live chat 13 (#101 / V1S-578): the Agent looks at the screen. "What's in this shot?" sends the frame on screen,
 * "find a better place to cut" the cut point with frames each side; a fake model client answers. No OpenAI calls.
 */

const NOW = '2026-11-30T08:00:00.000Z';
const card = (id: string, order: number, title: string, extra: object = {}) => ({ card_id: id, group_id: 'g', order, title, beat: 'x', purpose: 'Story', duration_ms: 2500, image_prompt: 'x', video_prompt: 'x', status: 'draft' as const, ...extra });
const video = (id: string, cardId: string, extra: object = {}) => ({ asset_id: id, card_id: cardId, kind: 'video' as const, name: `${id}.mp4`, mime_type: 'video/mp4', url: `/api/projects/p1/files/${id}.mp4`, duration_s: 6, created_at: NOW, ...extra });

function project(): Project {
	return projectSchema.parse({
		schema_version: 1, project_id: 'p1', title: 'TR130', created_at: NOW, updated_at: NOW, version: 3,
		stage: { id: 'S0', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's1', title: 'TR130', brief: '', creative_focus: 'full room', created_by: 'test', created_at: NOW },
		review_room: { project_id: 'room', folder_id: 'f', code: 'TR130', show_code: 'BLR', shots: { a: { code: 'BLR_TR130_PCK_0030', folder_id: 'f' }, b: { code: 'BLR_TR130_PCK_0040', folder_id: 'f' }, c: { code: 'BLR_TR130_PCK_0050', folder_id: 'f' } } },
		production: productionStateSchema.parse({
			cards: [card('a', 0, 'Kai runs the stairs', { pick_take_id: 'a1' }), card('b', 1, 'The door', { pick_take_id: 'b1' }), card('c', 2, 'No take yet')],
			assets: [video('a1', 'a', { out_s: 5 }), video('a2', 'a'), video('b1', 'b', { in_s: 1 })],
			cuts: [{ cut_id: 'cut1', name: 'Main', version: 1, locked: false, created_at: NOW, updated_at: NOW, entries: [
				{ entry_id: 'e1', card_id: 'a', asset_id: 'a1', in_s: 0, out_s: 4 }, { entry_id: 'e2', card_id: 'b', asset_id: 'b1', in_s: 1, out_s: 5 }
			] }]
		})
	});
}

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

type Seen = { system: string; prompt: string; images?: ModelImage[] };

async function setup(model: { reply?: unknown; vision?: boolean | null } = {}) {
	const root = await mkdtemp(join(tmpdir(), 'csp-look-')); roots.push(root);
	const store = new ConversationStore(root);
	const seen: Seen[] = [];
	const grabs: { file: string; seconds: number }[] = [];
	const client: AgentModelClient = {
		choice: { provider: 'kimi', model: 'k3.1-pro' } as AgentModelClient['choice'],
		async generate(input) { seen.push(input); return JSON.stringify(model.reply ?? { answer: 'Kai takes the stairs two at a time, lit from above.' }); }
	};
	const deps: LookDeps = {
		readProject: async (id) => (id === 'p1' ? project() : null),
		store,
		model: async () => ({ ok: true, client, vision: model.vision === undefined ? true : model.vision }),
		frames: {
			sourceFor: (asset) => projectFile(root, 'p1', asset.url),
			grab: async (source, seconds) => { grabs.push({ file: source.split('/').at(-1)!, seconds: Math.round(seconds * 100) / 100 }); return new Uint8Array([0xff, 0xd8, grabs.length]); }
		}
	};
	return { store, deps, seen, grabs };
}

const ask = (task: string, screen: unknown) => ({ delegation_id: 'deleg_1', task, screen });
const onShots = { stage: 'shots', shot_id: 'a', scene_id: null, take_id: 'a2', take_time_s: 3.2, cut: null };
const onCut = (time_s: number) => ({ stage: 'cut', cut: { cut_id: 'cut1', version: 1, time_s } });

describe('the asks', () => {
	test('look: the operator\'s words from the call, and the usual ones', () => {
		for (const said of ["What's in this shot?", "What's going on in this shot?", 'Are you able to see what I\'m looking at right now?', 'Can you take a picture of my screen and then look at it?', 'Does this take work?', 'What do you see?']) expect(isLookAsk(said)).toBe(true);
		for (const said of ['Pitch me three loglines', 'Open PACK', 'Let me watch it.']) expect(isLookAsk(said)).toBe(false);
	});
	test('cut: a better place to cut, a weird cut, a new shot', () => {
		for (const said of ["That's a little weird, can you find a better place for that to cut?", 'That cut feels late.', 'Find a better spot to cut.', 'Do we need a new shot here?', 'Fix that cut', 'Where should we cut?']) expect(isCutAsk(said)).toBe(true);
		for (const said of ['Open the cut stage', "What's in this shot?", 'Cut to the chase and pitch me loglines']) expect(isCutAsk(said)).toBe(false);
	});
});

describe('look at this', () => {
	test('the take on screen at the viewer\'s playhead goes to the Agent; the answer names the shot', async () => {
		const { store, deps, seen, grabs } = await setup();
		const result = await handleLook(deps, 'p1', ask("What's going on in this shot?", onShots));
		expect(result.status).toBe(200);
		expect(grabs).toEqual([{ file: 'a2.mp4', seconds: 3.2 }]);
		expect(seen).toHaveLength(1);
		expect(seen[0].images).toHaveLength(1);
		expect(seen[0].prompt).toContain('The operator asked: "What\'s going on in this shot?"');
		expect(seen[0].prompt).toContain('The image is PCK_0030 "Kai runs the stairs", take 2 at 0:03.');
		expect(seen[0].system).toContain('cut on action');
		const data = (result.body as { data: { turn: { id: string; parts: { type: string; text?: string }[] }; summary: string; cards: number } }).data;
		expect(data.summary).toBe('PCK_0030 "Kai runs the stairs", take 2 at 0:03: Kai takes the stairs two at a time, lit from above.');
		expect(data.cards).toBe(0);
		expect((await store.current('p1')).turns.map((turn) => turn.id)).toEqual(['agent-look-deleg_1']);
	});
	test('on the Cut stage, the frame under the playhead', async () => {
		const { deps, seen, grabs } = await setup();
		const result = await handleLook(deps, 'p1', ask('What do you see?', onCut(5)));
		expect(result.status).toBe(200);
		// 5 s into the cut is 1 s into PCK_0040, whose take starts at 1 s: 2 s into b1.
		expect(grabs).toEqual([{ file: 'b1.mp4', seconds: 2 }]);
		expect(seen[0].prompt).toContain('the frame under the playhead: PCK_0040 "The door", in cut "Main" at 0:05');
	});
	test('a selected shot with no take, nothing selected, a model that can\'t see: said plainly, nothing grabbed', async () => {
		const { deps, grabs } = await setup();
		expect(await handleLook(deps, 'p1', ask('What do you see?', { ...onShots, shot_id: 'c', take_id: null }))).toEqual({ status: 409, body: { ok: false, error: { code: 'NO_FRAME', message: 'PCK_0050 has no take to look at yet' } } });
		expect((await handleLook(deps, 'p1', ask('What do you see?', { stage: 'story' }))).status).toBe(409);
		const blind = await setup({ vision: false });
		const result = await handleLook(blind.deps, 'p1', ask('What do you see?', onShots));
		expect((result.body as { error: { code: string } }).error.code).toBe('NO_IMAGES');
		expect(blind.grabs).toHaveLength(0);
		expect(grabs).toHaveLength(0);
		expect(lookRefusal('x')).toStartWith("The app can't look at it: x.");
	});
});

describe('the cut point', () => {
	test('on the Cut stage: the cut nearest the playhead, with each entry\'s trims', () => {
		const found = cutPointOf(project(), { stage: 'cut', cut: { cut_id: 'cut1', version: 1, time_s: 3.6 } }, 'that cut is weird');
		expect(found).toMatchObject({ ok: true, point: { from: 'cut', where: 'cut "Main" v1, the cut at 0:04.0', outgoing: { code: 'PCK_0030', take_id: 'a1', in_s: 0, out_s: 4, length_s: 6 }, incoming: { code: 'PCK_0040', take_id: 'b1', in_s: 1, out_s: 5 } } });
	});
	test('on Shots: the selected shot and the next on the board, or the one before for "into this shot"', () => {
		expect(cutPointOf(project(), { stage: 'shots', shot_id: 'b', take_id: null }, 'find a better place to cut')).toMatchObject({ ok: true, point: { from: 'board', outgoing: { code: 'PCK_0040' }, incoming: { code: 'PCK_0050', take_id: null } } });
		expect(cutPointOf(project(), { stage: 'shots', shot_id: 'b', take_id: null }, 'the cut into this shot is weird')).toMatchObject({ ok: true, point: { outgoing: { code: 'PCK_0030', take_id: 'a1', out_s: 5 }, incoming: { code: 'PCK_0040', in_s: 1 } } });
		expect(cutPointOf(project(), { stage: 'story' }, 'x')).toEqual({ ok: false, message: 'no cut point is on screen: open a cut on the Cut stage and play to the cut, or select a shot on Shots' });
	});
	test('about three frames each side, and one trimmed off where the take runs on', () => {
		const found = cutPointOf(project(), onCut(4) as never, 'x');
		if (!found.ok) throw new Error(found.message);
		expect(cutFrameTimes(found.point).map((time) => [time.side, Math.round(time.at_s * 100) / 100, time.kept])).toEqual([
			['outgoing', 3, true], ['outgoing', 3.5, true], ['outgoing', 3.96, true], ['outgoing', 4.5, false],
			['incoming', 0.5, false], ['incoming', 1, true], ['incoming', 1.5, true], ['incoming', 2, true]
		]);
	});
});

describe('find a better place to cut', () => {
	test('the cut point and its frames go to the Agent; a better point comes back as trims to apply, and is spoken', async () => {
		const { store, deps, seen, grabs } = await setup({ reply: { call: 'trim', say: 'Cut on action: end PCK_0030 as Kai turns.', out_s: 4.5, in_s: 1.5 } });
		const result = await handleCut(deps, 'p1', ask("That's a little weird, can you find a better place for that to cut?", onCut(4.1)));
		expect(result.status).toBe(200);
		expect(grabs.map((grab) => grab.file)).toEqual(['a1.mp4', 'a1.mp4', 'a1.mp4', 'a1.mp4', 'b1.mp4', 'b1.mp4', 'b1.mp4', 'b1.mp4']);
		expect(seen[0].images).toHaveLength(8);
		expect(seen[0].prompt).toContain('Outgoing: PCK_0030 "Kai runs the stairs", video take, plays 0.00–4.00 s of it (the take is 6.00 s long)');
		expect(seen[0].prompt).toContain('- image 4: PCK_0030 at 4.50 s (trimmed off now)');
		expect(seen[0].system).toContain('screen direction');

		const data = (result.body as { data: { card: CutCard; summary: string; cards: number; turn: { parts: { type: string; data?: unknown }[] } } }).data;
		expect(isCutCard(data.turn.parts.find((part) => part.type === 'data-cut')?.data)).toBe(true);
		expect(data.card.call).toBe('trim');
		// The takes' own trims: before (what undo puts back) and after (what the cut played, with the new point).
		expect(data.card.trims).toEqual([
			{ take_id: 'a1', code: 'PCK_0030', side: 'outgoing', was: 4, now: 4.5, before: { in_s: null, out_s: 5 }, after: { in_s: null, out_s: 4.5 } },
			{ take_id: 'b1', code: 'PCK_0040', side: 'incoming', was: 1, now: 1.5, before: { in_s: 1, out_s: null }, after: { in_s: 1.5, out_s: null } }
		]);
		expect(cutSpoken(data.card, true)).toContain('Trimmed on the board: PCK_0030 now ends at 4.50 s (was 4.00); PCK_0040 now starts at 1.50 s (was 1.00). "Undo that" puts it back. A saved cut is unchanged');
		expect(cutSpoken(data.card, false)).toContain('could not apply it');
		// Nothing in the project changed here: the browser applies the trims, and the saved cut is never touched.
		expect(project().production.cuts![0].entries[0].out_s).toBe(4);
		expect((await store.current('p1')).turns.map((turn) => turn.id)).toEqual(['agent-cut-deleg_1']);
	});
	test('"this needs a new shot": a shot-spec card, no trims, said as a card that never renders on its own', async () => {
		const shot = { title: 'Kai looks back', size: 'MCU', action: 'Kai glances over his shoulder at the door.', why: 'The eyeline jumps: we never see him notice the door.', duration_s: 3 };
		const { deps } = await setup({ reply: { call: 'new_shot', say: 'The eyeline jumps; it needs a look.', shot } });
		const result = await handleCut(deps, 'p1', ask('Do we need a new shot here?', onCut(4)));
		const card = (result.body as { data: { card: CutCard } }).data.card;
		expect(card).toMatchObject({ call: 'new_shot', trims: [], shot: { ...shot, duration_s: 4 } });
		expect(cutSpoken(card, null)).toContain('nothing renders until the operator clicks it through the price card');
	});
	test('a trim outside the takes changes nothing and is said as such', async () => {
		const { deps } = await setup({ reply: { call: 'trim', say: 'Hold longer.', out_s: 9 } });
		const card = ((await handleCut(deps, 'p1', ask('Fix that cut', onCut(4)))).body as { data: { card: CutCard } }).data.card;
		expect(card.call).toBe('keep');
		expect(card.trims).toEqual([]);
		expect(card.say).toContain('outside the takes');
	});
	test('no cut point on screen: refused before anything is grabbed', async () => {
		const { deps, grabs, seen } = await setup();
		const result = await handleCut(deps, 'p1', ask('Fix that cut', { stage: 'prep' }));
		expect((result.body as { error: { code: string } }).error.code).toBe('NO_CUT_POINT');
		expect(grabs).toHaveLength(0);
		expect(seen).toHaveLength(0);
	});
});

describe('the take\'s own trim (the board command behind a spoken trim)', () => {
	test('set, cleared to the whole clip, and held inside the take', () => {
		const production = project().production;
		const set = applySetTakeTrim(production, 'a1', 0.5, 4.5);
		expect(set.ok && set.production.assets.find((asset) => asset.asset_id === 'a1')).toMatchObject({ in_s: 0.5, out_s: 4.5 });
		const cleared = applySetTakeTrim(production, 'a1', null, null);
		const whole = cleared.ok ? cleared.production.assets.find((asset) => asset.asset_id === 'a1')! : null;
		expect(whole && 'in_s' in whole).toBe(false);
		expect(whole && 'out_s' in whole).toBe(false);
		expect(applySetTakeTrim(production, 'a1', 0, 7)).toEqual({ ok: false, message: 'That trim is outside the take (6.00 s long)' });
		expect(applySetTakeTrim(production, 'a1', 2, 2.1)).toEqual({ ok: false, message: 'That trim leaves almost nothing of the take' });
		// The cut's own entries are another thing: untouched.
		expect(set.ok && set.production.cuts![0].entries[0]).toMatchObject({ in_s: 0, out_s: 4 });
	});
	test('trimsFor keeps only real moves inside the takes', () => {
		const found = cutPointOf(project(), onCut(4) as never, 'x');
		if (!found.ok) throw new Error(found.message);
		expect(trimsFor(found.point, { call: 'trim', say: 'x', out_s: 4.01 }, project().production.assets)).toEqual([]);
		expect(trimsFor(found.point, { call: 'keep', say: 'x', out_s: 3 }, project().production.assets)).toEqual([]);
		expect(trimsFor(found.point, { call: 'trim', say: 'x', in_s: 4.9 }, project().production.assets)).toEqual([]);
		// One take on both sides of the cut (split in two): trimmed once, by the outgoing side.
		const split = { ...found.point, incoming: { ...found.point.incoming, take_id: 'a1', code: 'PCK_0030' } };
		expect(trimsFor(split, { call: 'trim', say: 'x', out_s: 3.5, in_s: 4.5 }, project().production.assets).map((trim) => [trim.side, trim.after])).toEqual([['outgoing', { in_s: null, out_s: 3.5 }]]);
	});
});
