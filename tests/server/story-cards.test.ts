import { describe, expect, test } from 'bun:test';
import { createNotionApi } from '../../src/lib/server/notion';
import { createStoryWriter, richText } from '../../src/lib/server/story-writer';
import { writeStoryCard, type StoryCardRequest } from '../../src/lib/server/story-cards';
import { writeInOrder } from '../../src/lib/domain/story-card';
import type { SeriesRecord } from '../../src/lib/server/series';
import { notionFetchFake } from '../helpers/notion-fetch-fake';

/**
 * Live chat 4 (gordo-v1su4/creative-studio-pro#91, V1S-569; ADR 0014): the Story chat's Notion tools return cards
 * and write nothing; a card's click writes it through the write route. Notion is the real client answered with
 * replies captured from the real API (tests/fixtures/notion/); nothing live is touched.
 */

const id = (n: number) => `00000000000040008000${String(n).padStart(12, '0')}`;
const EP1 = id(101), EP2 = id(102), SC1 = id(201), BEAT = id(301), REF = id(401);
const check = { ok: true, missing: [], wrongType: [], optionalMissing: [] };
const record: SeriesRecord = {
	schema_version: 1, series_id: 'root', title: 'Blood Rush', notion_root_id: id(1),
	sources: { episodes: id(11), scenes: id(12), shots: id(13) }, checks: { episodes: check, scenes: check, shots: check }, story: null,
	episodes: [
		{ page_id: EP1, number: 101, title: 'Pilot', status: '', act: '', season: 1, summary: '', twist: '', cliffhanger: '', scene_ids: [SC1], scene_count: 1 },
		{ page_id: EP2, number: 102, title: 'Two', status: '', act: '', season: 1, summary: '', twist: '', cliffhanger: '', scene_ids: [], scene_count: 0 }
	],
	story_beats: { database: id(14), check, beats: [{ page_id: BEAT, title: 'Catalyst moment', section: 'Catalyst', order: 4, summary: '', episode_ids: [EP1], scene_ids: [] }] },
	references: { database: id(15), source: id(16), check, items: [{ page_id: REF, name: 'Kai', kind: 'Character', role: '', handles: ['@Kai'], file_name: '', name_on_sheet: true, scene_ids: [] }] },
	runtime_min: 10, episode_projects: {}, checked_at: '2026-10-17T00:00:00Z', created_at: '2026-10-17T00:00:00Z'
};
const scene = { episode_page_id: EP1, title: 'Morning Quad', number: 20, section: 'Act 1', summary: 'Kai meets Mara.', action: '1. Kai crosses the quad.', dialogue: 'MARA (sharp): "You dropped this."' };
const sceneCard: StoryCardRequest = { tool: 'write_scene', input: { ...scene, story_beat_page_ids: [BEAT], reference_page_ids: [REF] } };
const outlineCard: StoryCardRequest = { tool: 'write_episode_outline', input: { episode_page_id: EP2, outline: 'Act 1: Bryce arrives.', cliffhanger: 'Bryce smiles.' } };
const beatCard: StoryCardRequest = { tool: 'write_story_beat', input: { title: 'Bryce arrives', section: 'B Story', summary: 'Bryce walks into Video Haven.', episode_page_id: EP2 } };

function deps(fake: ReturnType<typeof notionFetchFake> | null, series: SeriesRecord | null = record) {
	return {
		readProject: async (projectId: string) => (projectId === 'p1' ? { series: { series_id: 'root', episode_page_id: EP1 } } : null),
		readSeries: async () => series,
		notion: fake ? createNotionApi('test-token', { fetch: fake.fetch }) : null
	};
}

describe('Story chat Notion cards', () => {
	test('a card says what would be written and touches nothing', () => {
		const fake = notionFetchFake();
		const writer = createStoryWriter({ api: createNotionApi('test-token', { fetch: fake.fetch }), record, episodePageId: EP1 });
		expect(writer.card(sceneCard)).toEqual({
			ok: true, card: true, tool: 'write_scene', action: 'create', kind: 'scene', where: 'Act 1 · Scene 020', title: 'Morning Quad',
			fields: [
				{ label: 'Summary', text: 'Kai meets Mara.' }, { label: 'Action', text: '1. Kai crosses the quad.' },
				{ label: 'Dialogue', text: 'MARA (sharp): "You dropped this."' }, { label: 'Links', text: '1 story beats, 1 references' }
			]
		});
		expect(writer.card(outlineCard)).toMatchObject({ action: 'update', kind: 'episode', where: 'Episode 102', title: 'Two', fields: [{ label: 'Outline' }, { label: 'Cliffhanger' }] });
		expect(writer.card(beatCard)).toMatchObject({ action: 'create', kind: 'story beat', where: 'B Story · Episode 102', title: 'Bryce arrives' });
		expect(writer.card({ tool: 'write_scene', input: { ...scene, page_id: SC1 } })).toMatchObject({ action: 'update' });
		expect(fake.calls).toEqual([]);
	});

	test('a card the writer would refuse comes back as the refusal, so the Agent can fix it', () => {
		const fake = notionFetchFake();
		const writer = createStoryWriter({ api: createNotionApi('test-token', { fetch: fake.fetch }), record, episodePageId: EP1 });
		expect(writer.card({ tool: 'write_scene', input: { ...scene, number: 25 } })).toEqual({ ok: false, error: 'Scene # goes in tens: 10, 20, 30…' });
		expect(writer.card({ tool: 'write_scene', input: { ...scene, episode_page_id: EP2 } })).toMatchObject({ ok: false });
		expect(writer.card({ tool: 'write_story_beat', input: { ...beatCard.input as object, page_id: id(999) } as never })).toEqual({ ok: false, error: 'That story beat is not in this series' });
		expect(fake.calls).toEqual([]);
	});

	test('the click writes the card: a new scene, linked to its story beat, with the page link from Notion\'s reply', async () => {
		const fake = notionFetchFake();
		const out = await writeStoryCard(deps(fake), 'p1', sceneCard);
		expect(out.status).toBe(200);
		expect(out.result).toEqual({ ok: true, action: 'created', kind: 'scene', title: 'Morning Quad', page_id: '00000000000040008000000000000901', url: 'https://www.notion.so/00000000000040008000000000000901' });
		const writes = fake.writes();
		expect(writes.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /pages', `PATCH /pages/${BEAT}`]);
		expect(writes[0].body).toMatchObject({ parent: { type: 'data_source_id', data_source_id: id(12) }, properties: { 'Scene #': richText('020') } });
		expect(writes[1].body).toEqual({ properties: { Scenes: { relation: [{ id: '00000000000040008000000000000901' }] } } });
	});

	test('a new scene whose story beat link fails is still reported written, so it is never made twice', async () => {
		const fake = notionFetchFake({ failWrite: 2 });
		const out = await writeStoryCard(deps(fake), 'p1', sceneCard);
		expect(out.status).toBe(200);
		expect(out.result).toMatchObject({ ok: true, action: 'created', page_id: '00000000000040008000000000000901' });
		expect((out.result as { warning?: string }).warning).toStartWith('Its story beat link was not written: Could not find page');
	});

	test('a story beat goes to the Story Beats data source the database names', async () => {
		const fake = notionFetchFake({ beatsSource: id(17) });
		const out = await writeStoryCard(deps(fake), 'p1', beatCard);
		expect(out.result).toMatchObject({ ok: true, action: 'created', kind: 'story beat' });
		expect(fake.calls[0]).toMatchObject({ method: 'GET', path: `/databases/${id(14)}` });
		expect(fake.writes()[0].body).toMatchObject({ parent: { data_source_id: id(17) } });
	});

	test('Notion\'s refusal is the card\'s error, so it can be tried again', async () => {
		const out = await writeStoryCard(deps(notionFetchFake({ failWrite: 1 })), 'p1', outlineCard);
		expect(out.status).toBe(502);
		expect(out.result).toMatchObject({ ok: false });
		expect((out.result as { error: string }).error).toStartWith('Notion: Could not find page with ID');
		const again = await writeStoryCard(deps(notionFetchFake()), 'p1', outlineCard);
		expect(again.result).toMatchObject({ ok: true, action: 'updated', kind: 'episode', page_id: EP2 });
	});

	test('Write all goes in order and stops at the first failure', async () => {
		const fake = notionFetchFake({ failWrite: 2, beatsSource: id(17) });
		const cards = [outlineCard, beatCard, sceneCard];
		const sent: string[] = [];
		const run = await writeInOrder(cards, async (card) => { sent.push(card.tool); return (await writeStoryCard(deps(fake), 'p1', card)).result; });
		expect(run).toEqual({ written: 1, failed: beatCard });
		expect(sent).toEqual(['write_episode_outline', 'write_story_beat']);
		expect(fake.writes()).toHaveLength(2);
	});

	test('a bad card, an unknown project, no series and no Notion key write nothing', async () => {
		const fake = notionFetchFake();
		expect((await writeStoryCard(deps(fake), 'p1', { tool: 'delete_everything', input: {} })).status).toBe(400);
		expect((await writeStoryCard(deps(fake), 'nope', sceneCard)).status).toBe(404);
		expect((await writeStoryCard(deps(fake, null), 'p1', sceneCard)).status).toBe(409);
		expect((await writeStoryCard(deps(null), 'p1', sceneCard)).status).toBe(503);
		expect((await writeStoryCard(deps(fake), 'p1', { tool: 'write_scene', input: { ...scene, number: 25 } })).result).toEqual({ ok: false, error: 'Scene # goes in tens: 10, 20, 30…' });
		expect(fake.calls).toEqual([]);
	});
});
