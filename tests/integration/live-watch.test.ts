import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { projectSchema, productionStateSchema, type Project } from '../../src/lib/domain/schemas';
import { slateAssetId } from '../../src/lib/domain/slate';
import { WATCH_FRAMES, isVerdictCard, isWatchAsk, watchRefusal, watchStretch } from '../../src/lib/domain/live-watch';
import { ConversationStore } from '../../src/lib/server/conversation-store';
import { frameArgs } from '../../src/lib/server/cut-frames';
import { handleWatch, verdictSpoken, type WatchDeps } from '../../src/lib/server/live-watch';
import type { AgentModelClient, ModelImage } from '../../src/lib/server/model-provider';
import { testMedia } from '../helpers/media-copy';
/** A take's address as a path under the old files/ folder (the grab is faked, so the file need not exist). */
const projectFile = (root: string, id: string, url: string) => { const path = testMedia(root).pathOf(id, url); return path ? join(root, id, 'files', path) : null; };

/**
 * Live chat 9 (#96 / V1S-574): "let me watch it". The stills and what's on screen reach the Agent's model (a fake
 * model client here), and its verdict comes back as a card naming the shots by code. No OpenAI or model calls.
 */

const NOW = '2026-11-30T08:00:00.000Z';
const card = (id: string, order: number) => ({ card_id: id, group_id: 'g', order, title: `Shot ${id}`, beat: `Kai ${id}`, purpose: 'Story', duration_ms: 2500, image_prompt: 'x', video_prompt: 'x', status: 'draft' as const });
const video = (id: string, cardId: string) => ({ asset_id: id, card_id: cardId, kind: 'video' as const, name: `${id}.mp4`, mime_type: 'video/mp4', url: `/api/projects/p1/files/${id}.mp4`, created_at: NOW });

function project(): Project {
	return projectSchema.parse({
		schema_version: 1, project_id: 'p1', title: 'TR130', created_at: NOW, updated_at: NOW, version: 3,
		stage: { id: 'S0', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's1', title: 'TR130', brief: '', creative_focus: 'full room', created_by: 'test', created_at: NOW },
		review_room: { project_id: 'room', folder_id: 'f', code: 'TR130', show_code: 'BLR', shots: { a: { code: 'BLR_TR130_DRP_0040', folder_id: 'f' }, b: { code: 'BLR_TR130_DRP_0050', folder_id: 'f' }, c: { code: 'BLR_TR130_DRP_0060', folder_id: 'f' } } },
		production: productionStateSchema.parse({
			cards: [card('a', 0), card('b', 1), card('c', 2)],
			assets: [video('a1', 'a'), video('b1', 'b')],
			cuts: [{
				cut_id: 'cut1', name: 'Rough', version: 1, locked: false, created_at: NOW, updated_at: NOW,
				entries: [
					{ entry_id: 'e1', card_id: 'a', asset_id: 'a1', in_s: 0, out_s: 12 },
					{ entry_id: 'e2', card_id: 'b', asset_id: 'b1', in_s: 2, out_s: 14 },
					{ entry_id: 'e3', card_id: 'c', asset_id: slateAssetId('c'), in_s: 0, out_s: 6 }
				]
			}]
		})
	});
}

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const VERDICT = { verdict: 'mostly', summary: 'The drop reads, but DRP_0050 jumps the eyeline.', notes: [{ codes: ['DRP_0050'], note: 'Flip the angle so Kai looks screen right.' }, { codes: ['DRP_0040', 'XYZ_9999'], note: 'Hold two frames longer.' }] };

type Seen = { system: string; prompt: string; images?: ModelImage[]; maxOutputTokens?: number };

async function setup(model: { reply?: string; vision?: boolean | null; error?: Error } = {}) {
	const root = await mkdtemp(join(tmpdir(), 'csp-watch-')); roots.push(root);
	const store = new ConversationStore(root);
	const seen: Seen[] = [];
	const grabs: { source: string; seconds: number }[] = [];
	const client: AgentModelClient = {
		choice: { provider: 'kimi', model: 'k3.1-pro' } as AgentModelClient['choice'],
		async generate(input) { seen.push(input); if (model.error) throw model.error; return model.reply ?? JSON.stringify(VERDICT); }
	};
	const deps: WatchDeps = {
		readProject: async (id) => (id === 'p1' ? project() : null),
		store,
		model: async () => ({ ok: true, client, vision: model.vision === undefined ? true : model.vision }),
		frames: {
			sourceFor: (asset) => projectFile(root, 'p1', asset.url),
			grab: async (source, seconds) => { grabs.push({ source, seconds }); return new Uint8Array([0xff, 0xd8, grabs.length]); }
		}
	};
	return { root, store, deps, seen, grabs };
}

const onCut = (time_s: number) => ({ stage: 'cut', cut: { cut_id: 'cut1', version: 1, time_s } });
const ask = (screen: unknown) => ({ delegation_id: 'deleg_1', task: 'Let me watch it. Does this sequence work?', turn_ids: ['live-1'], screen });

describe('the watch route', () => {
	test('the stills of the stretch and what is on screen reach the model; the verdict lands as a card naming the shots by code', async () => {
		const { root, store, deps, seen, grabs } = await setup();
		const result = await handleWatch(deps, 'p1', ask(onCut(20)));
		expect(result.status).toBe(200);

		// Stills: WATCH_FRAMES spread over 10..30 s (20 s around the playhead, held inside the cut); each a take's file in the project.
		expect(grabs.length).toBe(6); // the 2 stills on DRP_0060's slate have no picture
		expect(grabs.every((grab) => grab.source.startsWith(join(root, 'p1', 'files')))).toBe(true);
		expect(seen).toHaveLength(1);
		expect(seen[0].images).toHaveLength(6);
		expect(seen[0].images!.every((image) => image.mediaType === 'image/jpeg')).toBe(true);
		// Context: the ask, the stretch, the shots by code in order, and the screen block.
		expect(seen[0].prompt).toContain('The operator asked: "Let me watch it. Does this sequence work?"');
		expect(seen[0].prompt).toContain('Watch "Rough" v1 from 0:10.0 to 0:30.0');
		expect(seen[0].prompt).toContain('DRP_0040 "Shot a" (image 1)');
		expect(seen[0].prompt).toContain('DRP_0060 "Shot c" (a slate or an unreadable take: no image)');
		expect(seen[0].prompt).toContain('# On screen now');
		expect(seen[0].prompt).toContain('- Stage: Cut');
		expect(seen[0].system).toContain('never invent a shot code');

		const data = (result.body as { data: { turn: { id: string; parts: { type: string; data?: unknown; text?: string }[] }; summary: string; cards: number } }).data;
		const verdict = data.turn.parts.find((part) => part.type === 'data-verdict')!.data;
		expect(isVerdictCard(verdict)).toBe(true);
		expect(verdict).toMatchObject({ card: 'verdict', verdict: 'mostly', shots: ['DRP_0040', 'DRP_0050', 'DRP_0060'], frames: 6, from_s: 10, to_s: 30 });
		// A code the model made up is dropped from its note.
		expect((verdict as { notes: { codes: string[] }[] }).notes.map((note) => note.codes)).toEqual([['DRP_0050'], ['DRP_0040']]);
		expect(data.turn.parts[0]).toEqual({ type: 'text', text: VERDICT.summary });
		expect(data.summary).toContain('A verdict card on DRP_0040, DRP_0050, DRP_0060 (6 stills). It mostly works.');
		expect(data.cards).toBe(1);
		// Saved as one Agent turn in the project's conversation.
		const thread = await store.current('p1');
		expect(thread.turns.map((turn) => turn.id)).toEqual(['agent-watch-deleg_1']);
	});

	test('a model that can\'t take images is told plainly, before any still is taken', async () => {
		const { deps, seen, grabs } = await setup({ vision: false });
		const result = await handleWatch(deps, 'p1', ask(onCut(14)));
		expect(result).toEqual({ status: 422, body: { ok: false, error: { code: 'NO_IMAGES', message: "the Agent's model (k3.1-pro) can't take images, so it can't watch the cut. A model that can see is picked in Settings, Agent model" } } });
		expect(grabs).toHaveLength(0);
		expect(seen).toHaveLength(0);
		expect(watchRefusal((result.body as { error: { message: string } }).error.message)).toStartWith("The app can't watch it: the Agent's model (k3.1-pro) can't take images");
	});

	test('a provider that turns the images away is reported the same way', async () => {
		const { deps } = await setup({ vision: null, error: new Error('Invalid request: image_url is not supported by this model') });
		const result = await handleWatch(deps, 'p1', ask(onCut(14)));
		expect(result.status).toBe(422);
		expect((result.body as { error: { code: string } }).error.code).toBe('NO_IMAGES');
	});

	test('nothing to watch off the Cut stage, or when the stretch has no picture', async () => {
		const { deps, seen } = await setup();
		expect(await handleWatch(deps, 'p1', ask({ stage: 'shots', shot_id: 'a' }))).toMatchObject({ status: 409, body: { error: { code: 'NO_CUT' } } });
		const blind = await handleWatch({ ...deps, frames: { sourceFor: () => null } }, 'p1', ask(onCut(29)));
		expect(blind.status).toBe(422);
		expect(seen).toHaveLength(0);
	});

	test('bad input', async () => {
		const { deps } = await setup();
		expect((await handleWatch(deps, 'p1', {})).status).toBe(400);
		expect((await handleWatch(deps, 'nope', ask(onCut(1)))).status).toBe(404);
		expect((await handleWatch(deps, 'p/../x', ask(onCut(1)))).status).toBe(400);
	});
});

describe('the cap and the ask', () => {
	test('8 stills at most, 640 px wide', async () => {
		expect(WATCH_FRAMES).toBe(8);
		expect(frameArgs('/x.mp4', 1, 640)).toContain("scale='min(640,iw)':-2");
	});
	test('the stretch is 20 s around the playhead, held inside the cut', () => {
		expect(watchStretch(14, 30)).toEqual({ from_s: 4, to_s: 24 });
		expect(watchStretch(2, 30)).toEqual({ from_s: 0, to_s: 20 });
		expect(watchStretch(29, 30)).toEqual({ from_s: 10, to_s: 30 });
		expect(watchStretch(3, 8)).toEqual({ from_s: 0, to_s: 8 });
	});
	test('the watch asks', () => {
		for (const said of ['Let me watch it.', 'Okay, watch this.', 'Does this sequence work?', "Does it cut together?", 'Do these shots work?', 'How does this play?']) expect(isWatchAsk(said)).toBe(true);
		for (const said of ['Pitch me three loglines.', 'Write the prompt for DRP_0040.', 'Play.', 'I watched the dailies.']) expect(isWatchAsk(said)).toBe(false);
	});
	test('the files a still is taken from stay inside the project', () => {
		expect(projectFile('/root', 'p1', '/api/projects/p1/files/takes/a.mp4')).toBe('/root/p1/files/takes/a.mp4');
		expect(projectFile('/root', 'p1', '/api/projects/p1/files/../../etc/passwd')).toBeNull();
		expect(projectFile('/root', 'p1', 'https://example.com/a.mp4')).toBeNull();
	});
	test('the spoken form names the shots', () => {
		expect(verdictSpoken({ ok: true, card: 'verdict', cut: '"Rough" v1', from_s: 0, to_s: 20, shots: ['DRP_0040'], frames: 6, verdict: 'works', summary: 'Clean.', notes: [] })).toBe('A verdict card on DRP_0040 (6 stills). It works. Clean.');
	});
});
