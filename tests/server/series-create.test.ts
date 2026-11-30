import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { createNotionApi } from '../../src/lib/server/notion';
import { SeriesStore } from '../../src/lib/server/series';
import { SeriesCreateError, createSeriesFromTemplate, findExistingSeries, makeSeriesForProject, storyBlocks, useSeriesForProject } from '../../src/lib/server/series-create';
import { sameShow, seriesCard } from '../../src/lib/domain/story-card';
import type { NotionApi } from '../../src/lib/server/notion';
import { TEMPLATE_V3, TEMPLATE_V3_ORDER, createProperties, templateGaps } from '../../src/lib/domain/notion-template-v3';
import { notionTemplateFake } from '../helpers/notion-template-fake';
import episodesCaptured from '../fixtures/notion/template-v3/episodes.json';
import scenesCaptured from '../fixtures/notion/template-v3/scenes.json';

/**
 * Live chat 5 (V1S-570): making a series in Notion from template v3. Every reply is the captured template's
 * (tests/fixtures/notion/template-v3/), answered behind the real Notion client.
 */

const PARENT = '3ed8a00676508100800000000000c0de';
const INPUT = { title: 'Quiet Heist', story: '# Logline\nA locksmith robs the bank that ruined her father.\n\n# Characters\n- Mara Voss, the locksmith', episode_title: 'The Vault Tour', episode_summary: 'Mara takes the tour.' };
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const titleOfWrite = (call: { body: Record<string, unknown> | null }) => ((call.body?.title as Array<{ text: { content: string } }>) ?? []).map((part) => part.text.content).join('');

describe('template v3 as data', () => {
	test('matches the captured template, property for property', () => {
		const captured = { episodes: episodesCaptured.reply.properties, scenes: scenesCaptured.reply.properties } as Record<string, Record<string, { type: string }>>;
		for (const key of ['episodes', 'scenes'] as const) {
			expect(Object.keys(TEMPLATE_V3[key].props).toSorted()).toEqual(Object.keys(captured[key]).toSorted());
			for (const [name, prop] of Object.entries(TEMPLATE_V3[key].props)) expect(prop.type).toBe(captured[key][name].type as never);
		}
	});

	test('a database makes only the relations into databases made before it, with the template\'s synced names', () => {
		const props = createProperties('scenes', { references: 'ds-refs', episodes: 'ds-eps' }) as Record<string, { relation?: unknown; rollup?: unknown }>;
		expect(props.Episode.relation).toEqual({ data_source_id: 'ds-eps', type: 'dual_property', dual_property: { synced_property_name: 'Scenes' } });
		expect(props.References.relation).toEqual({ data_source_id: 'ds-refs', type: 'dual_property', dual_property: { synced_property_name: 'Scenes' } });
		expect(props.Shots).toBeUndefined();
		expect(props['Season Beats']).toBeUndefined();
		expect(props['Shot Count']).toBeUndefined();
		expect(() => createProperties('scenes', {})).toThrow('Episodes has to be made before Scenes');
	});

	test('the check names what is missing or wrong', () => {
		const gaps = templateGaps('references', { Name: { type: 'title' }, Kind: { type: 'rich_text' } }, {}, { made: ['references'], rollups: false });
		expect(gaps).toContain('Kind is rich_text, not select');
		expect(gaps).toContain('Handles is missing');
		expect(gaps.some((gap) => gap.startsWith('Scenes'))).toBe(false);
	});
});

describe('the season story as Notion blocks', () => {
	test('headings, bullets, quotes and paragraphs; long lines split under Notion\'s 2000', () => {
		const blocks = storyBlocks(`# Logline\n## Act\n- one\n> draft\nplain\n\n${'x'.repeat(4000)}`) as Array<{ type: string; [key: string]: unknown }>;
		expect(blocks.map((block) => block.type)).toEqual(['heading_1', 'heading_2', 'bulleted_list_item', 'quote', 'paragraph', 'paragraph']);
		expect((blocks[5].paragraph as { rich_text: unknown[] }).rich_text.length).toBe(3);
	});
});

describe('making a series from template v3', () => {
	test('the root page, its Story page, the five databases in order, the counts and Episode 1, each checked', async () => {
		const fake = notionTemplateFake();
		const made = await createSeriesFromTemplate(createNotionApi('test-token', { fetch: fake.fetch }), PARENT, INPUT);
		const creates = fake.writes().filter((call) => call.method === 'POST');
		expect(creates.map((call) => call.path)).toEqual(['/pages', '/pages', '/databases', '/databases', '/databases', '/databases', '/databases', '/pages']);
		expect(creates.filter((call) => call.path === '/databases').map(titleOfWrite)).toEqual(TEMPLATE_V3_ORDER.map((key) => TEMPLATE_V3[key].title));
		expect((creates[0].body?.parent as { page_id: string }).page_id.replace(/-/g, '')).toBe(PARENT);
		// Every database ends with exactly the template's properties.
		for (const key of TEMPLATE_V3_ORDER) expect(fake.propsOf(TEMPLATE_V3[key].title).toSorted()).toEqual(Object.keys(TEMPLATE_V3[key].props).toSorted());
		expect(fake.rowsOf('Episodes')).toHaveLength(1);
		expect(made.url).toBe(`https://www.notion.so/${made.root_id}`);
		expect(fake.childrenOf(made.root_id).map((block) => block.type)).toEqual(['paragraph', 'child_page', 'child_database', 'child_database', 'child_database', 'child_database', 'child_database']);
	});

	test('a synced relation Notion named itself is renamed to the template\'s name, then checked again', async () => {
		const fake = notionTemplateFake({ ownSyncedNames: true });
		await createSeriesFromTemplate(createNotionApi('test-token', { fetch: fake.fetch }), PARENT, INPUT);
		const renames = fake.writes().filter((call) => call.method === 'PATCH' && call.path.startsWith('/data_sources') && Object.values((call.body?.properties ?? {}) as Record<string, { name?: string }>).some((change) => change.name));
		expect(renames.length).toBeGreaterThan(0);
		for (const key of TEMPLATE_V3_ORDER) expect(fake.propsOf(TEMPLATE_V3[key].title).toSorted()).toEqual(Object.keys(TEMPLATE_V3[key].props).toSorted());
	});

	test('a data source made without a title gets the template\'s', async () => {
		const fake = notionTemplateFake({ untitledSources: true });
		await createSeriesFromTemplate(createNotionApi('test-token', { fetch: fake.fetch }), PARENT, INPUT);
		const titled = fake.writes().filter((call) => call.method === 'PATCH' && call.body?.title).map(titleOfWrite);
		expect(titled).toEqual(TEMPLATE_V3_ORDER.map((key) => TEMPLATE_V3[key].title));
	});

	test('the first write Notion refuses stops the run, naming the step and the page made so far', async () => {
		// Writes: root page, Story page, References, Episodes, then Scenes (the 5th).
		const fake = notionTemplateFake({ failWrite: 5 });
		const error = await createSeriesFromTemplate(createNotionApi('test-token', { fetch: fake.fetch }), PARENT, INPUT).catch((cause) => cause);
		expect(error).toBeInstanceOf(SeriesCreateError);
		expect(error.step).toBe('the Scenes database');
		expect(error.message).toContain('https://www.notion.so/');
		expect(fake.writes()).toHaveLength(5);
	});
});

describe('the "Make the series" card', () => {
	const setup = async (options: Parameters<typeof notionTemplateFake>[0] = {}) => {
		const root = await mkdtemp(join(tmpdir(), 'csp-make-series-')); roots.push(root);
		const projects = new ProjectStore({ root: join(root, 'projects') });
		const gateway = new ProjectCommandGateway(projects);
		const store = new SeriesStore(join(root, 'series'));
		const created = await gateway.createProject({ command: 'create_project', title: 'Quiet Heist', brief: 'A locksmith robs a bank.', creative_focus: 'full room', created_by: 'test' });
		if (!created.ok) throw new Error(created.error.message);
		const fake = notionTemplateFake(options);
		const deps = { notion: createNotionApi('test-token', { fetch: fake.fetch }), parent: `https://www.notion.so/Creative-Studio-Pro-${PARENT}`, readProject: (id: string) => projects.readProject(id), store, gateway };
		return { deps, fake, projects, store, projectId: created.data.project_id };
	};

	test('makes the series, reads it back, and links this project as Episode 1', async () => {
		const { deps, fake, projects, store, projectId } = await setup();
		const result = await makeSeriesForProject(deps, projectId, INPUT);
		if (!result.ok) throw new Error(result.error);
		const project = await projects.readProject(projectId);
		expect(project?.series?.series_id).toBe(result.record.series_id);
		expect(project?.series?.episode_number).toBe(1);
		expect(project?.series?.episode_title).toBe('The Vault Tour');
		const record = await store.read(result.record.series_id);
		expect(record?.title).toBe('Quiet Heist');
		expect(record?.checks.episodes.ok && record.checks.scenes.ok && record.checks.shots.ok).toBe(true);
		expect(record?.story?.text).toContain('A locksmith robs the bank');
		expect(Object.values(record?.episode_projects ?? {})).toEqual([projectId]);
		expect(record?.show_code).toMatch(/^[A-Z]{3}$/);
		expect(fake.writes().length).toBeGreaterThan(8);
	});

	test('writes nothing for a project already in a series, one with shots, or with no parent page set', async () => {
		const { deps, fake, projectId } = await setup();
		expect(await makeSeriesForProject({ ...deps, parent: null }, projectId, INPUT)).toMatchObject({ ok: false, status: 503 });
		expect(await makeSeriesForProject({ ...deps, notion: null }, projectId, INPUT)).toMatchObject({ ok: false, status: 503 });
		const first = await makeSeriesForProject(deps, projectId, INPUT);
		expect(first.ok).toBe(true);
		const writes = fake.writes().length;
		expect(await makeSeriesForProject(deps, projectId, INPUT)).toMatchObject({ ok: false, status: 409 });
		expect(fake.writes()).toHaveLength(writes);
	});

	test('a refused write comes back as the card\'s error and the project stays unlinked', async () => {
		const { deps, projects, projectId } = await setup({ failWrite: 3 });
		const result = await makeSeriesForProject(deps, projectId, INPUT);
		expect(result).toMatchObject({ ok: false, status: 502 });
		if (!result.ok) expect(result.error).toContain('Stopped at the References database');
		expect((await projects.readProject(projectId))?.series).toBeNull();
	});
});

describe('a show already in Notion (V1S-570): look first, then Use it or Make a new one', () => {
	const setup = async (options: Parameters<typeof notionTemplateFake>[0] = {}) => {
		const root = await mkdtemp(join(tmpdir(), 'csp-use-series-')); roots.push(root);
		const projects = new ProjectStore({ root: join(root, 'projects') });
		const gateway = new ProjectCommandGateway(projects);
		const store = new SeriesStore(join(root, 'series'));
		const fake = notionTemplateFake(options);
		const deps = { notion: createNotionApi('test-token', { fetch: fake.fetch }), parent: PARENT, readProject: (id: string) => projects.readProject(id), store, gateway };
		const project = async (title: string) => {
			const created = await gateway.createProject({ command: 'create_project', title, brief: 'A heist.', creative_focus: 'full room', created_by: 'test' });
			if (!created.ok) throw new Error(created.error.message);
			return created.data.project_id;
		};
		return { deps, fake, projects, store, project };
	};

	test('names match when only case, spacing or punctuation differ; different names never do', () => {
		expect(sameShow('Quiet Heist', '  quiet   HEIST! ')).toBe(true);
		expect(sameShow('Neon Aftermath ', 'Neon Aftermath')).toBe(true);
		expect(sameShow('Quiet Heist', 'Quiet Heists')).toBe(false);
		expect(sameShow('Quiet Heist', 'The Quiet Heist')).toBe(false);
		expect(sameShow('', '')).toBe(false);
	});

	test('found in Notion: a page under the Creative Studio Pro page, read-only', async () => {
		const { deps, fake } = await setup({ pagesUnder: { [PARENT]: ['Blood Rush', 'Archive', 'quiet  heist'] } });
		const { existing } = await findExistingSeries(deps, 'Quiet Heist');
		expect(existing).toMatchObject({ title: 'quiet  heist', found_in: 'notion' });
		expect(existing?.url).toBe(`https://www.notion.so/${existing?.root_id}`);
		expect(fake.writes()).toHaveLength(0);
		expect((await findExistingSeries(deps, 'Quiet Heists')).existing).toBeNull();
	});

	test('found in the app\'s series list before Notion is asked', async () => {
		const { deps, fake, project } = await setup();
		const made = await makeSeriesForProject(deps, await project('Quiet Heist'), INPUT);
		if (!made.ok) throw new Error(made.error);
		const before = fake.calls.length;
		const { existing } = await findExistingSeries(deps, 'QUIET HEIST');
		expect(existing).toMatchObject({ root_id: made.page_id, found_in: 'app' });
		expect(fake.calls.length).toBe(before);
	});

	test('when Notion can\'t be read the card says so instead of claiming nothing is there', async () => {
		const { deps } = await setup();
		const refusing = { children: async () => { throw new Error('rate limited'); } } as unknown as NotionApi;
		const found = await findExistingSeries({ ...deps, notion: refusing }, 'Quiet Heist');
		expect(found.existing).toBeNull();
		const card = seriesCard(INPUT, found.existing, found.note);
		expect(card.fields[0]).toEqual({ label: 'Note', text: expect.stringContaining('rate limited') });
	});

	test('the card asks "Use it?" for a show already there', () => {
		const card = seriesCard(INPUT, { root_id: 'abc', title: 'Quiet Heist', url: 'https://www.notion.so/abc', found_in: 'notion' });
		expect(card.existing?.root_id).toBe('abc');
		expect(card.fields[0].text).toBe('Quiet Heist is already in Notion. Use it?');
	});

	test('Use it links this project to that series\' free episode, writing nothing in Notion', async () => {
		const { deps, fake, projects, store, project } = await setup();
		// The series exists in Notion (made earlier) but nothing in the app knows it.
		const made = await createSeriesFromTemplate(deps.notion, PARENT, INPUT);
		const id = await project('Quiet Heist');
		const writes = fake.writes().length;
		const used = await useSeriesForProject(deps, id, made.root_id, 'Quiet Heist');
		if (!used.ok) throw new Error(used.error);
		expect(fake.writes()).toHaveLength(writes);
		const linked = await projects.readProject(id);
		expect(linked?.series?.episode_page_id.replace(/-/g, '')).toBe(made.episode_page_id);
		expect((await store.read(used.record.series_id))?.episode_projects).toEqual({ [used.record.episodes[0].page_id]: id });
	});

	test('Use it refuses, writing nothing, when every episode already has a project', async () => {
		const { deps, fake, project } = await setup();
		const made = await makeSeriesForProject(deps, await project('Quiet Heist'), INPUT);
		if (!made.ok) throw new Error(made.error);
		const writes = fake.writes().length;
		const used = await useSeriesForProject(deps, await project('Quiet Heist 2'), made.page_id, 'Quiet Heist');
		expect(used).toMatchObject({ ok: false, status: 409 });
		if (!used.ok) expect(used.error).toContain('Every episode of Quiet Heist already has a project');
		expect(fake.writes()).toHaveLength(writes);
	});
});

describe('the shared Agent turn offers the series card (typed or spoken, V1S-570)', () => {
	test('only for a project in no series, with Notion and the parent page set', async () => {
		const { agentChatTurn } = await import('../../src/lib/server/agent-chat');
		const root = await mkdtemp(join(tmpdir(), 'csp-turn-series-')); roots.push(root);
		const gateway = new ProjectCommandGateway(new ProjectStore({ root: join(root, 'projects') }));
		const created = await gateway.createProject({ command: 'create_project', title: 'Quiet Heist', brief: 'A heist.', creative_focus: 'full room', created_by: 'test' });
		if (!created.ok) throw new Error(created.error.message);
		const notion = createNotionApi('test-token', { fetch: notionTemplateFake().fetch });
		const deps = { skill: '', readSeries: async () => null, notion, series: { list: async () => [], parent: PARENT } };
		const typed = await agentChatTurn(created.data, null, deps);
		const spoken = await agentChatTurn(created.data, null, deps, { delegated: true });
		expect(Object.keys(typed.tools)).toContain('write_series');
		expect(Object.keys(spoken.tools)).toContain('write_series');
		expect(typed.system).toContain('call write_series once');
		expect(Object.keys((await agentChatTurn(created.data, null, { ...deps, series: { list: async () => [], parent: null } })).tools)).not.toContain('write_series');
		expect(Object.keys((await agentChatTurn(created.data, null, { ...deps, notion: null })).tools)).not.toContain('write_series');
	});
});
