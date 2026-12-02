import { afterEach, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { SeriesStore, type SeriesRecord } from '../../src/lib/server/series';
import type { NotionApi } from '../../src/lib/server/notion';
import type { NotionPage } from '../../src/lib/domain/notion-series';
import type { AgentModelClient } from '../../src/lib/server/model-provider';
import { addPrepEntry, prepView, readPrep, type PrepDeps } from '../../src/lib/server/prep';
import { acceptIntake, addFound, addIntake, findProps, intakeView, placeIntake, removeIntake, sortIntake } from '../../src/lib/server/prep-intake';
import { testStudio } from '../helpers/media-copy';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

/** The first bytes of a PNG of this size: enough for intake to measure it. */
const png = (width: number, height: number) => { const bytes = new Uint8Array(40); bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]); new DataView(bytes.buffer).setUint32(16, width); new DataView(bytes.buffer).setUint32(20, height); return bytes; };

/** Eleven mixed images, as an operator would drop them: six with telling names, five straight from Higgsfield. */
const DROPPED: Array<[string, number, number]> = [
	['Kai_headshot.png', 800, 1000], ['mara portrait.png', 800, 1000], ['Malachi_sheet.png', 2048, 1152],
	['Video Haven - wide.png', 1600, 900], ['video_haven_reverse.png', 1600, 900], ['red vial.png', 1600, 1200],
	['hf_001.png', 1600, 900], ['hf_002.png', 1024, 1024], ['hf_003.png', 1600, 900], ['hf_004.png', 800, 1000], ['hf_005.png', 640, 640]
];
/** What the stand-in model says of each file it is shown. */
const SEEN: Record<string, object> = {
	'Video Haven - wide.png': { kind: 'location', name: 'Video Haven', form: 'still', why: 'A video shop front' },
	'video_haven_reverse.png': { kind: 'location', name: 'Video Haven', form: 'still', why: 'The same shop from behind the counter' },
	'red vial.png': { kind: 'prop', name: 'Red vial', form: 'still', why: 'A small glass vial of red liquid' },
	'hf_001.png': { kind: 'location', name: 'Video Haven', form: 'still', why: 'Shelves of tapes; the sign reads Video Haven' },
	'hf_002.png': { kind: 'prop', name: 'CRT monitor', form: 'still', why: 'An old tube monitor' },
	'hf_003.png': { kind: 'location', name: 'campus quad', form: 'still', why: 'A lawn between brick buildings' },
	'hf_004.png': { kind: 'character', name: '', form: 'headshot', why: 'A woman; nothing says who' },
	'hf_005.png': { kind: 'unplaced', name: '', form: 'still', why: 'A colour swatch' }
};

const check = { ok: true, missing: [], wrongType: [], optionalMissing: [] };
/** A fake Notion References database: new references are written here first (Drift 02). Nothing real is touched. */
function fakeNotion() {
	const created: string[] = [];
	const pages: NotionPage[] = [];
	const api = {
		query: async () => ({ results: pages, next_cursor: null, has_more: false }),
		createPage: async (_source: string, props: Record<string, unknown>) => {
			const p = props as { Name: { title: Array<{ text: { content: string } }> }; Kind: { select: { name: string } } };
			const name = p.Name.title[0].text.content;
			created.push(name);
			const id = `new${created.length}`;
			pages.push({ id, properties: { Name: { type: 'title', title: [{ plain_text: name }] }, Kind: { type: 'select', select: { name: p.Kind.select.name } } } as NotionPage['properties'] });
			return { id };
		},
		updatePage: async () => {}, trashPage: async () => {}
	} as unknown as NotionApi;
	return { api, created };
}

async function setup(withAgent = true) {
	const root = await mkdtemp(join(tmpdir(), 'csp-intake-')); roots.push(root);
	const projectRoot = join(root, 'projects');
	const store = new ProjectStore({ root: projectRoot });
	const gateway = new ProjectCommandGateway(store);
	const series = new SeriesStore(join(root, 'series'));
	const created = await gateway.createProject({ command: 'create_project', title: 'Blood Rush', brief: '', creative_focus: 'full room', created_by: 'test' });
	if (!created.ok) throw new Error(created.error.message);
	const scene = (page_id: string, number: number, title: string, summary: string, location: string, characters: string[]) => ({ page_id, number, title, act: 'Act 1', summary, story_beats: '', dialogue: '', timecode: '', location, characters, group_id: 'g1', reference_ids: [], story_beat_ids: [], seconds: 0, shot_count: 0 });
	const imported = await gateway.importEpisode(created.data.project_id, created.data.version, {
		series: { series_id: 'ser1', episode_page_id: 'ep1', episode_number: 1, season: 1, episode_title: 'Teaser', summary: '', twist: '', cliffhanger: '', imported_at: '2026-11-25T00:00:00.000Z', outline: '',
			scenes: [
				scene('s1', 10, 'The late shift', 'Kai rewinds a tape as the landline phone rings. Mara slides a red vial across the counter.', 'Video Haven — counter', ['Kai', 'Mara', 'The customer']),
				scene('s2', 20, 'Morning quad', 'Malachi watches from the steps.', 'campus quad', ['Malachi'])
			] },
		groups: [{ group_id: 'g1', name: 'Teaser', created_at: '2026-11-25T00:00:00.000Z' }], cards: [], title: 'Teaser', logline: ''
	});
	if (!imported.ok) throw new Error(imported.error.message);
	// A story plan gives characters and places their CastKit / Scenecraft workflow.
	const planned = await gateway.saveProduction({ command: 'save_production', project_id: imported.data.project_id, expected_version: imported.data.version, production: { ...imported.data.production, story_plan: { title: 'Teaser', sections: [{ id: 'act', title: 'Act 1', summary: '', scenes: [], moments: [{ id: 'm1', title: 'The late shift', beat: 'Kai rewinds a tape.', duration_s: 8, characters: ['Kai'], location: 'Video Haven', approved: false, shots: [] }] }] } } });
	if (!planned.ok) throw new Error(planned.error.message);
	const record: SeriesRecord = {
		schema_version: 1, series_id: 'ser1', title: 'Blood Rush', notion_root_id: 'ser1',
		sources: { episodes: 'src-ep', scenes: 'src-sc', shots: 'src-sh' }, checks: { episodes: check, scenes: check, shots: check }, story: null,
		episodes: [{ page_id: 'ep1', number: 1, title: 'Teaser', status: '', act: '', season: 1, summary: '', twist: '', cliffhanger: '', scene_ids: ['s1', 's2'], scene_count: 2 }],
		references: { database: 'db-refs', source: 'src-refs', check, items: [] },
		runtime_min: 10, episode_projects: { ep1: created.data.project_id },
		checked_at: '2026-11-25T00:00:00.000Z', created_at: '2026-11-25T00:00:00.000Z'
	};
	await series.write(record);
	const notion = fakeNotion();
	const asks: Array<{ prompt: string; images: number }> = [];
	const agent: AgentModelClient = { choice: { provider: 'kimi', model: 'k3' } as never, generate: async ({ prompt, images }) => {
		asks.push({ prompt, images: images?.length ?? 0 });
		if (prompt.includes('List the props')) return JSON.stringify({ props: [{ name: 'Landline phone', scene: 'the late shift' }, { name: 'Red vial', scene: 'The late shift' }, { nope: 1 }] });
		const names = [...prompt.matchAll(/^Image (\d+): file name ("(?:[^"\\]|\\.)*")/gm)].map((match) => [Number(match[1]), JSON.parse(match[2]) as string] as const);
		return JSON.stringify({ images: names.map(([image, name]) => ({ image, ...SEEN[name] })) });
	} };
	const spent: string[] = [];
	const deps: PrepDeps = {
		store, gateway, projectRoot, ...testStudio(projectRoot), series, references: null, notion: notion.api,
		images: { estimate: async () => { spent.push('estimate'); return { credits: 1 }; }, submit: async () => { spent.push('submit'); return { job_id: 'x' }; }, status: async () => ({ status: 'queued' }) },
		download: async () => new Uint8Array(), agent: async () => (withAgent ? agent : null),
		stamp: async (file, _name, out) => { await mkdir(dirname(out), { recursive: true }); await copyFile(file, out); return out; }
	};
	const project = (await store.readProject(created.data.project_id))!;
	await addPrepEntry(deps, project.project_id, 'prop', 'Red vial');
	return { deps, project, asks, spent, notion: notion.created };
}

async function dropAll(deps: PrepDeps, project: Awaited<ReturnType<typeof setup>>['project']) {
	for (const [file_name, width, height] of DROPPED) { const added = await addIntake(deps, project, { file_name, bytes: png(width, height) }); if (!added.ok) throw new Error(added.message); }
}

test('eleven mixed images dropped at once end up sorted, with only the unplaceable ones left for the operator', async () => {
	const { deps, project, asks, spent, notion } = await setup();
	await dropAll(deps, project);

	// File names alone place six; nothing has touched a reference yet.
	const first = await intakeView(deps, project);
	expect(first.counts).toEqual({ total: 11, sorted: 6, unplaced: 5 });
	expect(first.images[0]).toMatchObject({ name: 'Kai_headshot.png', width: 800, height: 1000, placement: { kind: 'character', name: 'Kai', form: 'headshot', by: 'name' }, step: { do: 'source', sheet: true } });
	expect(first.images[2]).toMatchObject({ placement: { name: 'Malachi', form: 'sheet' }, step: { do: 'reference' } });
	expect(first.found.map((entry) => entry.name)).toEqual(['The customer', 'Campus quad']);

	// The Agent is shown only what the names left open, six images to a question.
	const sorted = await sortIntake(deps, project);
	expect(sorted).toMatchObject({ ok: true, asked: 8 });
	expect(asks.map((ask) => ask.images)).toEqual([6, 2]);
	expect(asks[0].prompt).toContain('"Video Haven"');
	expect(asks[0].prompt).toContain('"Campus quad"');
	expect(asks[0].prompt).not.toContain('Kai_headshot.png');
	const second = await intakeView(deps, project);
	expect(second.counts).toEqual({ total: 11, sorted: 9, unplaced: 2 });
	const at = (name: string) => second.images.find((image) => image.name === name)!.placement;
	expect(at('hf_001.png')).toMatchObject({ kind: 'location', key: 'location:Video Haven', by: 'agent' });
	expect(at('hf_002.png')).toMatchObject({ kind: 'prop', key: null, name: 'CRT monitor' });
	// A new reference the story already names is spelt the story's way.
	expect(at('hf_003.png')).toMatchObject({ kind: 'location', key: null, name: 'Campus quad' });
	expect(at('hf_004.png')).toMatchObject({ kind: 'unplaced', why: 'A woman; nothing says who' });

	const accepted = await acceptIntake(deps, project);
	expect(accepted).toEqual({ ok: true, accepted: 9, left: 2, failed: [] });
	// New references went to Notion first, once each, before any image was filed (Drift 02).
	expect(notion).toEqual(['CRT monitor', 'Campus quad']);
	const view = await prepView(deps, project);
	if (!view.ok) throw new Error(view.message);
	const item = (name: string) => view.items.find((entry) => entry.entry.name === name)!;
	// Plain headshots: source images, and the character goes to the CastKit sheet step with the headshot as subject.
	expect(item('Kai').state.sources.map((source) => source.name)).toEqual(['Kai_headshot.png']);
	expect(item('Kai').state.workflow).toMatchObject({ builder: 'castkit-v1', stage: 'sheet', approved_source_url: item('Kai').state.sources[0].url, confirmed: false });
	expect(item('Kai').state.result).toBeNull();
	expect(item('Mara').state.workflow).toMatchObject({ stage: 'sheet' });
	// A sheet already in the house format is the reference as it is.
	expect(item('Malachi').state.result).toMatchObject({ outside: true });
	expect(item('Malachi').state.sources).toEqual([]);
	expect(item('Video Haven').state.sources).toHaveLength(3);
	expect(item('Red vial').state.sources).toHaveLength(1);
	expect(item('CRT monitor').entry.kind).toBe('prop');
	expect(item('Campus quad').state.sources).toHaveLength(1);
	// Accepted images leave the tray and its folder; the two the Agent could not place stay.
	const left = (await readPrep(deps.projectRoot, project.project_id)).intake!;
	expect(left.map((image) => image.name)).toEqual(['hf_004.png', 'hf_005.png']);
	// #124: their bytes are in the studio store; an accepted image's file is forgotten, a waiting one's is kept.
	const stored = (await deps.store.readProject(project.project_id))!.stored_files ?? {};
	expect(stored[`prep/intake/${first.images[0].file.split('/').pop()}`]).toBeUndefined();
	expect(stored[`prep/intake/${left[0].file.split('/').pop()}`]).toBeDefined();
	expect(existsSync(join(deps.projectRoot, project.project_id, 'files'))).toBe(false);
	// Nothing was priced and nothing was sent.
	expect(spent).toEqual([]);

	// The operator handles the exceptions: one is Mara, the other is thrown away.
	expect((await placeIntake(deps, project, [left[0].id], { key: 'character:Mara' })).ok).toBe(true);
	expect(await acceptIntake(deps, project)).toMatchObject({ accepted: 1, left: 1 });
	expect((await removeIntake(deps, project.project_id, [left[1].id])).ok).toBe(true);
	expect(existsSync(left[1].file)).toBe(false);
	const done = await prepView(deps, project);
	if (!done.ok) throw new Error(done.message);
	expect(done.items.find((entry) => entry.entry.name === 'Mara')!.state.sources).toHaveLength(2);
	expect((await intakeView(deps, project)).counts.total).toBe(0);
});

test('accepting only some images leaves the rest waiting', async () => {
	const { deps, project } = await setup();
	await dropAll(deps, project);
	const waiting = (await intakeView(deps, project)).images;
	expect(await acceptIntake(deps, project, [waiting[0].id, waiting[6].id])).toMatchObject({ accepted: 1, left: 10 });
});

test('with no Agent the names still sort what they can, and the rest is the operator\'s to drag', async () => {
	const { deps, project } = await setup(false);
	await dropAll(deps, project);
	const sorted = await sortIntake(deps, project);
	expect(sorted).toMatchObject({ ok: false, status: 503 });
	expect((await intakeView(deps, project)).counts).toEqual({ total: 11, sorted: 6, unplaced: 5 });
	const held = (await intakeView(deps, project)).images.find((image) => image.name === 'hf_002.png')!;
	await placeIntake(deps, project, [held.id], { kind: 'prop', name: 'CRT monitor' });
	expect((await placeIntake(deps, project, [held.id], { key: 'prop:Nothing' })).ok).toBe(false);
	expect(await acceptIntake(deps, project)).toMatchObject({ accepted: 7, left: 4 });
});

test('only pictures are taken in', async () => {
	const { deps, project } = await setup();
	expect(await addIntake(deps, project, { file_name: 'clip.mp4', bytes: new Uint8Array([1]) })).toMatchObject({ ok: false, status: 400 });
});

test('found in the story: places and people from the scenes, props the Agent reads out, each added in one go', async () => {
	const { deps, project, notion } = await setup();
	expect(await findProps(deps, project)).toEqual({ ok: true, found: 2 });
	// The red vial is already a reference, so only the phone is offered.
	expect((await intakeView(deps, project)).found).toEqual([
		{ kind: 'character', name: 'The customer', scene: 'The late shift' }, { kind: 'location', name: 'Campus quad', scene: 'Morning quad' }, { kind: 'prop', name: 'Landline phone', scene: 'The late shift' }
	]);
	await addFound(deps, project, [{ kind: 'prop', name: 'Landline phone' }, { kind: 'location', name: 'Campus quad' }]);
	expect((await intakeView(deps, project)).found.map((entry) => entry.name)).toEqual(['The customer']);
	expect(notion).toEqual(['Landline phone', 'Campus quad']);
	const view = await prepView(deps, project);
	if (!view.ok) throw new Error(view.message);
	// Added with no image: its reference is made from its spec alone.
	expect(view.items.find((entry) => entry.entry.name === 'Landline phone')).toMatchObject({ template: 'W6', state: { sources: [], spec: null } });
	expect(view.items.find((entry) => entry.entry.name === 'Campus quad')).toMatchObject({ template: 'W3' });
});

test('with Notion not connected, accepting keeps images for new references waiting and adds nothing', async () => {
	const { deps, project } = await setup();
	await dropAll(deps, project);
	const held = (await intakeView(deps, project)).images.find((image) => image.name === 'hf_002.png')!;
	await placeIntake(deps, project, [held.id], { kind: 'prop', name: 'CRT monitor' });
	const accepted = await acceptIntake({ ...deps, notion: null }, project);
	if (!accepted.ok) throw new Error(accepted.message);
	// The six placed by name are on existing references and are filed; the new prop is refused and stays.
	expect(accepted.accepted).toBe(6);
	expect(accepted.failed).toEqual(['hf_002.png: Notion is not connected, so nothing was added. Add the Notion key in Settings and try again.']);
	expect((await readPrep(deps.projectRoot, project.project_id)).intake!.map((image) => image.name)).toContain('hf_002.png');
	expect(await addFound({ ...deps, notion: null }, project, [{ kind: 'prop', name: 'Landline phone' }])).toMatchObject({ ok: false, status: 503 });
});
