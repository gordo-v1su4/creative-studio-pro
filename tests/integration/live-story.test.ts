import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { LiveCreateParams, LiveCreateResponse } from 'openai/resources/live/live';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { ConversationStore } from '../../src/lib/server/conversation-store';
import { LiveChatLedger, NO_STORY, handleLiveSession } from '../../src/lib/server/live-chat';
import { STORY_BRIEF_MAX, seriesFor, storyBrief } from '../../src/lib/server/story-brief';
import { seriesRecordSchema, type SeriesRecord } from '../../src/lib/server/series';
import { agentChatTurn, liveAbilities } from '../../src/lib/server/agent-chat';
import type { Project } from '../../src/lib/domain/schemas';

/**
 * Live chat 14 (#102 / V1S-579): the voice knows the story from the start (a brief built from the connected series,
 * within its budget), and a delegated Agent turn knows what the app does by voice. Fake GPT-Live (ticket 1's captured
 * reply); no model calls.
 */
const PROMPT = readFileSync(join(import.meta.dir, '../../prompts/live-chat.md'), 'utf8');
const captured = JSON.parse(readFileSync(join(import.meta.dir, '../fixtures/openai-live/session-create.json'), 'utf8')) as { request: LiveCreateParams; reply: LiveCreateResponse };
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const STORY = `> Status: v3 current.
# Logline
Fall 2001 at a Catholic college in Portland. Kai Santana deals Amber to students and vampires. On a late delivery under the chapel he sees a hooded girl turned. When Mara starts crying black tears, she needs the one witness who would rather pretend he was never there.
# World
- Portland in fall 2001: rain-dark pavement, a campus that looks ordinary by day.
# Characters
## Kai Santana
A former champion who swims and runs rooftops. **Closeted**, charming, and hiding the money in VHS cases. He wants to stay invisible.
## Mara Voss
A freshman who notices too much. She wants to find whoever turned her.
# The rules
- Black tears are the visible sign of a split: turned by someone inside the family, which is forbidden.
- The Rush (the red vial) strips away Amber's restraint.
# The truth
Mara was made to walk down smiling; Blue was in her blood.
# Episodes
## RUSH
${'Long episode notes. '.repeat(400)}`;

function series(over: Partial<SeriesRecord> = {}): SeriesRecord {
	const check = { ok: true, missing: [], wrongType: [], optionalMissing: [] };
	return seriesRecordSchema.parse({
		schema_version: 1, series_id: 's1', title: 'Blood Rush', notion_root_id: 'root',
		sources: { episodes: null, scenes: null, shots: null }, checks: { episodes: check, scenes: check, shots: check },
		story: { page_id: 'story', title: 'Season story', text: STORY },
		episodes: [
			{ page_id: 'ep2', number: 2, title: 'EP02 — Mono', status: '', act: 'RUSH', season: 1, summary: 'Cover story: mono. Mara buys double Amber from Kai.', twist: '', cliffhanger: '', scene_ids: [], scene_count: 0 },
			{ page_id: 'ep1', number: 1, title: 'EP01 — The Drop', status: '', act: 'RUSH', season: 1, summary: 'The drop under the chapel and the bite nobody sees.', twist: '', cliffhanger: '', scene_ids: [], scene_count: 0 }
		],
		story_beats: { database: null, check: null, beats: [
			{ page_id: 'b2', title: 'She walks into class', section: 'Catalyst', order: 2, summary: 'Mara walks into Kai\'s lecture alive.', episode_ids: [], scene_ids: [] },
			{ page_id: 'b1', title: '2:47 AM under the chapel', section: 'Opening Image', order: 1, summary: 'Kai watches a hooded circle turn a girl.', episode_ids: [], scene_ids: [] }
		] },
		references: { database: null, source: null, check: null, items: [{ page_id: 'r1', name: 'Bryson Vane', kind: 'Character', role: 'the dean\'s son', handles: [], file_name: '', name_on_sheet: false, scene_ids: [] }] },
		runtime_min: 30, episode_projects: {}, show_code: 'BLR', checked_at: '2026-11-30T00:00:00.000Z', created_at: '2026-11-01T00:00:00.000Z',
		...over
	});
}

async function project(): Promise<{ project: Project; projects: ProjectStore; root: string }> {
	const root = await mkdtemp(join(tmpdir(), 'csp-story-')); roots.push(root);
	const projects = new ProjectStore({ root: join(root, 'projects') });
	const created = await new ProjectCommandGateway(projects).createProject({ command: 'create_project', title: 'Episode two', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	return { project: (await projects.readProject(created.data.project_id))!, projects, root };
}
const inSeries = (p: Project) => ({ ...p, series: { ...(p.series ?? {}), series_id: 's1', episode_page_id: 'ep2' } }) as Project;

describe('the story brief', () => {
	test('built from the series: where this project sits, the logline, the people, the rules, the plot points in order, the episodes', async () => {
		const { project: p } = await project();
		const brief = storyBrief(series(), inSeries(p));
		expect(brief).toStartWith('Blood Rush.');
		expect(brief).toContain('This project, Episode two, is episode 2 of Blood Rush, "EP02 — Mono": Cover story: mono.');
		expect(brief).toContain('Logline:\n- Fall 2001 at a Catholic college in Portland.');
		expect(brief).toContain('- Kai Santana: A former champion who swims and runs rooftops. Closeted, charming');
		expect(brief).toContain('- Mara Voss: A freshman who notices too much. She wants to find whoever turned her.');
		expect(brief).toContain('- Black tears are the visible sign of a split: turned by someone inside the family, which is forbidden.');
		expect(brief).toContain('- The Rush (the red vial) strips away Amber\'s restraint.');
		expect(brief.indexOf('Opening Image · 2:47 AM under the chapel')).toBeLessThan(brief.indexOf('Catalyst · She walks into class'));
		expect(brief.indexOf('1. EP01 — The Drop')).toBeLessThan(brief.indexOf('2. EP02 — Mono'));
		expect(brief).toContain('The truth underneath:\n- Mara was made to walk down smiling');
		expect(brief).not.toContain('Status: v3');
		expect(brief).not.toContain('**');
		expect(brief).not.toContain('Long episode notes');
	});
	test('stays within its budget, cutting whole lines from the end', async () => {
		const { project: p } = await project();
		const many = Array.from({ length: 80 }, (_, i) => ({ page_id: `b${i}`, title: `Beat ${i}`, section: 'Fun and Games', order: i, summary: 'Something happens that matters a great deal to everyone. '.repeat(3), episode_ids: [], scene_ids: [] }));
		const brief = storyBrief(series({ story_beats: { database: null, check: null, beats: many } }), inSeries(p));
		expect(brief.length).toBeLessThanOrEqual(STORY_BRIEF_MAX);
		expect(brief.length).toBeGreaterThan(STORY_BRIEF_MAX - 400);
		expect(brief).toContain('Logline:');
		expect(brief.split('\n').at(-1)).toMatch(/^- /);
		expect(storyBrief(series(), inSeries(p), 900).length).toBeLessThanOrEqual(900);
	});
	test('no character sections: the References\' characters and their roles; a trailer is said to be one', async () => {
		const { project: p } = await project();
		const brief = storyBrief(series({ story: { page_id: 's', title: 's', text: '# Logline\nA witness.' } }), { ...p, review_room: { code: 'TR130' } } as unknown as Project);
		expect(brief).toContain('- Bryson Vane: the dean\'s son');
		expect(brief).toContain('This project, TR130 (Episode two), is a trailer for Blood Rush.');
	});
	test('the series is the project\'s own, else the one with its show code', async () => {
		const { project: p } = await project();
		const record = series();
		const store = { read: async (id: string) => (id === 's1' ? record : null), list: async () => [record] };
		expect(await seriesFor(inSeries(p), store)).toBe(record);
		expect(await seriesFor({ ...p, review_room: { show_code: 'BLR' } } as unknown as Project, store)).toBe(record);
		expect(await seriesFor(p, store)).toBeNull();
	});
});

describe('the voice opens knowing the story', () => {
	async function open(withSeries: boolean) {
		const { project: p, projects, root } = await project();
		const requests: LiveCreateParams[] = [];
		const result = await handleLiveSession({
			apiKey: 'sk-test', createSession: async (request) => { requests.push(request); return captured.reply; },
			ledger: new LiveChatLedger(join(root, 'ledger.json')), readProject: async (id) => (id === p.project_id ? inSeries((await projects.readProject(id))!) : null),
			readPrompt: async () => PROMPT, store: new ConversationStore(join(root, 'projects')),
			...(withSeries ? { series: { read: async () => series(), list: async () => [series()] } } : {})
		}, p.project_id, { sdp: captured.request.transport.sdp });
		expect(result.status).toBe(201);
		return requests[0].session.instructions as string;
	}
	test('in a connected series: the brief is in the instructions, under "The story"', async () => {
		const text = await open(true);
		const story = text.split('## The story\n')[1].split('## Where we are')[0];
		expect(story).toContain('Blood Rush.');
		expect(story).toContain('Black tears are the visible sign of a split');
		expect(text).not.toContain('{{');
	});
	test('in none: the voice is told to ask the Agent', async () => {
		expect(await open(false)).toContain(NO_STORY);
	});
});

describe('the Agent knows what the app does by voice', () => {
	test('a delegated turn lists the moves and never "I can\'t"; a typed turn doesn\'t carry it', async () => {
		const { project: p } = await project();
		const deps = { skill: 'SKILL', readSeries: async () => null, notion: null };
		const spoken = (await agentChatTurn(p, null, deps, { delegated: true })).system;
		expect(spoken).toContain(liveAbilities());
		expect(spoken).toContain('- latest cut: Open the latest cut on the Cut stage.');
		expect(spoken).toContain('- select entries: Select a run of the open cut\'s entries by their numbers');
		expect(spoken).toContain('Never tell them which words to say, never script a command for them');
		expect(spoken).toContain('Never say you can\'t see the screen.');
		expect((await agentChatTurn(p, null, deps)).system).not.toContain('What the app does by voice');
	});
});
