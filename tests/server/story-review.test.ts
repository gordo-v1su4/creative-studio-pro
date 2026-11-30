import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { agentChatTurn, type AgentChatDeps } from '../../src/lib/server/agent-chat';
import { readStoryCraft } from '../../src/lib/server/agent-voice';
import { createNotionApi } from '../../src/lib/server/notion';
import { createStoryWriter } from '../../src/lib/server/story-writer';
import { REVIEW_OFFER, answerNote, isStoryReview, longLines, reviewOffered, type StoryReview } from '../../src/lib/domain/story-review';
import type { Project } from '../../src/lib/domain/schemas';
import type { SeriesRecord } from '../../src/lib/server/series';
import { notionFetchFake } from '../helpers/notion-fetch-fake';

/**
 * Live chat 12 (gordo-v1su4/creative-studio-pro#100, V1S-577): the Agent reads the story craft, offers a review of the
 * whole story once the season is down, gives notes the operator takes (a Write to Notion card) or skips, and fixes
 * filming limits itself. The model is not called: the turn's brief and tools are checked directly, and Notion is the
 * real client answered by captured replies (nothing live is touched).
 */

const id = (n: number) => `00000000000040008000${String(n).padStart(12, '0')}`;
const EP1 = id(101), SC1 = id(201), BEAT = id(301);
const check = { ok: true, missing: [], wrongType: [], optionalMissing: [] };
const record: SeriesRecord = {
	schema_version: 1, series_id: 'root', title: 'Blood Rush', notion_root_id: id(1),
	sources: { episodes: id(11), scenes: id(12), shots: id(13) }, checks: { episodes: check, scenes: check, shots: check }, story: null,
	episodes: [{ page_id: EP1, number: 101, title: 'Pilot', status: '', act: '', season: 1, summary: '', twist: '', cliffhanger: '', scene_ids: [SC1], scene_count: 1, outline: 'Teaser: Kai wakes at 2:47.' }],
	story_beats: { database: id(14), check, beats: [{ page_id: BEAT, title: 'Catalyst moment', section: 'Catalyst', order: 4, summary: '', episode_ids: [EP1], scene_ids: [] }] },
	references: { database: id(15), source: id(16), check, items: [] },
	runtime_min: 10, episode_projects: {}, checked_at: '2026-10-17T00:00:00Z', created_at: '2026-10-17T00:00:00Z'
};
const scene = { episode_page_id: EP1, title: 'Morning Quad', number: 20, section: 'Act 1', summary: 'Kai meets Mara.', action: '1. Kai crosses the quad.', dialogue: 'MARA (sharp): "You dropped this."' };

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function episodeProject(scenes = 1): Promise<Project> {
	const root = await mkdtemp(join(tmpdir(), 'csp-review-')); roots.push(root);
	const created = await new ProjectCommandGateway(new ProjectStore({ root })).createProject({ command: 'create_project', title: 'Pilot', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	return {
		...created.data,
		series: {
			series_id: 'root', episode_page_id: EP1, episode_number: 101, episode_title: 'Pilot', summary: '', twist: '', cliffhanger: '', imported_at: '2026-10-17T00:00:00Z',
			scenes: Array.from({ length: scenes }, () => ({ page_id: SC1, number: 10, title: 'Morning Quad', act: 'Act 1', summary: '', story_beats: '', timecode: '', location: '', characters: [], group_id: 'grp_one', seconds: 0, shot_count: 0 }))
		}
	} as Project;
}

function deps(fake = notionFetchFake()): AgentChatDeps & { fake: typeof fake } {
	return { skill: 'SKILL', readSeries: async () => record, notion: createNotionApi('test-token', { fetch: fake.fetch }), craft: 'CRAFT', fake };
}
const user = (text: string) => ({ role: 'user', parts: [{ type: 'text', text }] });
const run = (tool: unknown, input: unknown) => (tool as { execute: (input: unknown, options: unknown) => Promise<unknown> }).execute(input, { toolCallId: 't1', messages: [] });

describe('Story craft and the story review', () => {
	test('the Story chat reads story-craft.md with the skill, and so does a delegated Live chat job', async () => {
		const craft = await readStoryCraft();
		expect(craft).toContain('What the models can film');
		expect(craft).not.toContain('Sources:');
		const project = await episodeProject();
		for (const delegated of [false, true]) {
			const turn = await agentChatTurn(project, null, { ...deps(), craft }, { delegated });
			expect(turn.system).toContain(craft);
			expect(turn.system.indexOf('SKILL')).toBeLessThan(turn.system.indexOf(craft));
		}
	});

	test('the review is offered once the season is down, once per chat, and runs whenever asked', async () => {
		const project = await episodeProject();
		expect((await agentChatTurn(project, null, deps(), { history: [user('Lock the scenes')] })).system).toContain(REVIEW_OFFER);

		const offered = [user('Lock the scenes'), { role: 'assistant', parts: [{ type: 'text', text: `Locked. ${REVIEW_OFFER}` }] }, user('Not yet')];
		expect(reviewOffered(offered)).toBeTrue();
		const after = await agentChatTurn(project, null, deps(), { history: offered });
		expect(after.system).not.toContain(REVIEW_OFFER);
		// Asked any time: the tool is there and the brief says how to run it.
		expect(after.tools.review_story).toBeDefined();
		expect(after.system).toContain('call review_story once');

		// Not before the scenes exist, and not on a turn with no history (a Live chat job runs it only when asked).
		expect((await agentChatTurn(await episodeProject(0), null, deps(), { history: [user('Hi')] })).system).not.toContain(REVIEW_OFFER);
		expect((await agentChatTurn(project, null, deps())).system).not.toContain(REVIEW_OFFER);
	});

	test('a note with a change comes with its Write to Notion card; taking or skipping it writes nothing', async () => {
		const project = await episodeProject();
		const d = deps();
		const turn = await agentChatTurn(project, null, d, { history: [user('Look over the whole thing')] });
		const review = await run(turn.tools.review_story, {
			notes: [
				{ kind: 'hold back', title: "Hold Kai's secret", note: 'The 2:47 reveal pays off better in Episode 4.', people: ['Kai', 'Mara'], where: 'Scene 020 · Morning Quad', change: { tool: 'write_scene', input: { ...scene, summary: 'Kai meets Mara and hides the watch.' } } },
				{ kind: 'missing character', title: 'Where is Bryce?', note: 'Bryce vanishes after the Catalyst.', people: ['Bryce'], where: 'Catalyst · Catalyst moment' }
			]
		}) as StoryReview;
		expect(isStoryReview(review)).toBeTrue();
		expect(review.notes[0]).toMatchObject({ id: 'n1', people: ['Kai', 'Mara'], where: 'Scene 020 · Morning Quad', card: { card: true, tool: 'write_scene', title: 'Morning Quad' } });
		expect(review.notes[1].card).toBeUndefined();

		const taken = answerNote(review, 'n1', 'taken');
		expect(taken.notes[0].answer).toBe('taken');
		const skipped = answerNote(taken, 'n2', 'skipped');
		expect(skipped.notes.map((note) => note.answer)).toEqual(['taken', 'skipped']);
		expect(review.notes[0].answer).toBeUndefined();
		expect(d.fake.calls).toEqual([]);
	});

	test('a note whose change the writer refuses keeps the note and says why, with no card', async () => {
		const turn = await agentChatTurn(await episodeProject(), null, deps(), {});
		const review = await run(turn.tools.review_story, {
			notes: [{ kind: 'repeat', title: 'Two scenes, one job', note: 'Both raise the stakes.', people: ['Kai'], where: 'Scene 020', change: { tool: 'write_scene', input: { ...scene, number: 25 } } }]
		}) as StoryReview;
		expect(review.notes[0].card).toBeUndefined();
		expect(review.notes[0].error).toContain('tens');
	});

	test('a line over 10 words comes back for the Agent to trim; its fix shows on the card', () => {
		const fake = notionFetchFake();
		const writer = createStoryWriter({ api: createNotionApi('test-token', { fetch: fake.fetch }), record, episodePageId: EP1 });
		const long = 'MARA (sharp): "You dropped this on the quad last night, and I know why."';
		expect(longLines(long)).toEqual([{ speaker: 'MARA', words: 12, line: 'You dropped this on the quad last night, and I know why.' }]);
		const refused = writer.card({ tool: 'write_scene', input: { ...scene, dialogue: long } });
		expect(refused).toMatchObject({ ok: false });
		expect((refused as { error: string }).error).toContain('MARA (12 words)');

		const fixes = [{ what: "Trimmed Mara's line to 7 words", why: 'lines over 10 drift' }];
		const card = writer.card({ tool: 'write_scene', input: { ...scene, dialogue: 'MARA (sharp): "You dropped this. I know why."', fixes } });
		expect(card).toMatchObject({ ok: true, fixes });
		// Fixes are shown, never written: the card's fields are the same as without them.
		expect(card).toMatchObject({ fields: [{ label: 'Summary' }, { label: 'Action' }, { label: 'Dialogue' }] });
		expect(fake.calls).toEqual([]);
	});

	test('filming limits are fixed by the Agent; story notes never block', async () => {
		const turn = await agentChatTurn(await episodeProject(), null, deps());
		expect(turn.system).toContain('fix anything you write that breaks one yourself');
		expect(turn.system).toContain('nothing waits on them');
	});
});
