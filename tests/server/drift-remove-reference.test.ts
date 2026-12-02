import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { SeriesStore, type SeriesRecord } from '../../src/lib/server/series';
import type { NotionApi } from '../../src/lib/server/notion';
import { readPrep, prepView } from '../../src/lib/server/prep';
import { removeReference } from '../../src/lib/server/drift';
import { testMedia } from '../helpers/media-copy';

/**
 * Prep look 4 (GitHub #59 / V1S-537): "Remove reference…" moves its Notion References page to Notion's Trash first,
 * then takes it out of the series record and this project's Prep. The sheets stay in Review Room. Notion is faked.
 */

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
const check = { ok: true, missing: [], wrongType: [], optionalMissing: [] };

function fakeNotion(failTrash?: Error) {
	const calls: string[] = [];
	const api = {
		query: async () => ({ results: [], next_cursor: null, has_more: false }),
		createPage: async () => ({ id: 'x' }),
		updatePage: async () => { calls.push('update'); },
		trashPage: async (id: string) => { calls.push(`trash ${id}`); if (failTrash) throw failTrash; }
	} as unknown as NotionApi;
	return { api, calls };
}

async function setup(notion: NotionApi | null) {
	const root = await mkdtemp(join(tmpdir(), 'csp-drift-remove-')); roots.push(root);
	const projectRoot = join(root, 'projects');
	const store = new ProjectStore({ root: projectRoot });
	const gateway = new ProjectCommandGateway(store);
	const series = new SeriesStore(join(root, 'series'));
	const created = await gateway.createProject({ command: 'create_project', title: 'Pilot', brief: '', creative_focus: 'full room', created_by: 'test' });
	if (!created.ok) throw new Error(created.error.message);
	const imported = await gateway.importEpisode(created.data.project_id, created.data.version, {
		series: { series_id: 'ser1', episode_page_id: 'ep1', episode_number: 1, season: 1, episode_title: 'Pilot', summary: '', twist: '', cliffhanger: '', imported_at: '2026-11-25T00:00:00.000Z', outline: '',
			scenes: [{ page_id: 's1', number: 10, title: 'Dorm', act: 'Act 1', summary: '', story_beats: '', dialogue: '', timecode: '', location: "Mara's dorm room", characters: ['Mara'], group_id: 'g1', reference_ids: [], story_beat_ids: [], seconds: 0, shot_count: 0 }] },
		groups: [{ group_id: 'g1', name: 'Dorm', created_at: '2026-11-25T00:00:00.000Z' }], cards: [], title: 'Pilot', logline: ''
	});
	if (!imported.ok) throw new Error(imported.error.message);
	const record: SeriesRecord = {
		schema_version: 1, series_id: 'ser1', title: 'Blood Rush', notion_root_id: 'ser1',
		sources: { episodes: 'src-ep', scenes: 'src-sc', shots: 'src-sh' }, checks: { episodes: check, scenes: check, shots: check }, story: null,
		episodes: [{ page_id: 'ep1', number: 1, title: 'Pilot', status: '', act: '', season: 1, summary: '', twist: '', cliffhanger: '', scene_ids: ['s1'], scene_count: 1 }],
		references: { database: 'db-refs', source: 'src-refs', check, items: [
			{ page_id: 'r-mara', name: 'Mara Voss', kind: 'Character', role: '', handles: ['@Mara'], file_name: '', name_on_sheet: false, scene_ids: ['s1'] },
			{ page_id: 'r-gym', name: 'Campus gym', kind: 'Location', role: '', handles: [], file_name: '', name_on_sheet: false, scene_ids: [] }
		] },
		runtime_min: 10, episode_projects: { ep1: created.data.project_id }, notion_trash: ['keep-me'],
		checked_at: '2026-11-25T00:00:00.000Z', created_at: '2026-11-25T00:00:00.000Z'
	};
	await series.write(record);
	const project = (await store.readProject(created.data.project_id))!;
	await writeFile(join(projectRoot, project.project_id, 'prep.json'), JSON.stringify({ schema_version: 1, props: ['Red vial'], custom_entries: [{ kind: 'location', name: 'Campus gym', reference_page_id: 'r-gym' }], entries: { 'r-gym': { prompt: 'gym prompt' }, 'r-mara': { prompt: 'mara prompt' } } }));
	return { deps: { store, projectRoot, media: testMedia(projectRoot), series, notion }, project, series };
}

const keys = async (deps: Awaited<ReturnType<typeof setup>>['deps'], project: Awaited<ReturnType<typeof setup>>['project']) => {
	const view = await prepView(deps, project);
	if (!view.ok) throw new Error(view.message);
	return view.items.map((item) => item.entry.key);
};

describe('removing a reference (Prep look 4)', () => {
	test('trashes its Notion page first, then drops it from the series record and Prep', async () => {
		const fake = fakeNotion();
		const { deps, project, series } = await setup(fake.api);
		expect(await keys(deps, project)).toContain('r-gym');
		const removed = await removeReference(deps, project, 'r-gym');
		if (!removed.ok) throw new Error(removed.message);
		expect(fake.calls).toEqual(['trash r-gym']);
		const record = (await series.read('ser1'))!;
		expect(record.references!.items.map((item) => item.page_id)).toEqual(['r-mara']);
		expect(record.notion_trash).toEqual(['keep-me']);
		const prep = await readPrep(deps.projectRoot, project.project_id);
		expect(prep.custom_entries).toEqual([]);
		expect(prep.entries['r-gym']).toBeUndefined();
		expect(prep.entries['r-mara'].prompt).toBe('mara prompt');
		expect(await keys(deps, project)).not.toContain('r-gym');
	});

	test('a Notion refusal removes nothing anywhere', async () => {
		const fake = fakeNotion(new Error('timed out'));
		const { deps, project, series } = await setup(fake.api);
		const removed = await removeReference(deps, project, 'r-gym');
		expect(removed.ok).toBeFalse();
		if (!removed.ok) expect(removed.message).toContain('Nothing was removed');
		expect((await series.read('ser1'))!.references!.items).toHaveLength(2);
		expect((await readPrep(deps.projectRoot, project.project_id)).entries['r-gym'].prompt).toBe('gym prompt');
	});

	test('a reference with a Notion page needs Notion connected', async () => {
		const { deps, project } = await setup(null);
		const removed = await removeReference(deps, project, 'r-gym');
		expect(removed.ok).toBeFalse();
		expect(await keys(deps, project)).toContain('r-gym');
	});

	test('a prop added by name only leaves Prep; Notion is not asked', async () => {
		const fake = fakeNotion();
		const { deps, project } = await setup(fake.api);
		const removed = await removeReference(deps, project, 'prop:Red vial');
		if (!removed.ok) throw new Error(removed.message);
		expect(fake.calls).toEqual([]);
		expect((await readPrep(deps.projectRoot, project.project_id)).props).toEqual([]);
		expect(await keys(deps, project)).not.toContain('prop:Red vial');
	});

	test('an unknown key is refused', async () => {
		const { deps, project } = await setup(fakeNotion().api);
		const removed = await removeReference(deps, project, 'nope');
		expect(removed.ok).toBeFalse();
	});
});
