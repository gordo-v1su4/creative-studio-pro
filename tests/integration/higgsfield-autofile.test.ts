import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { uuid7ish } from '../../src/lib/domain/ids';
import type { Project } from '../../src/lib/domain/schemas';
import { SeriesStore, type SeriesRecord } from '../../src/lib/server/series';
import { createHiggsfieldProjects } from '../../src/lib/server/higgsfield-projects';
import { fileAfterLanding, filingStatus } from '../../src/lib/server/higgsfield-autofile';
import type { CliRunner } from '../../src/lib/server/higgsfield';
import { assetAddReply, fakeHiggsfieldCli, folderCreateReply, folderListReply } from '../helpers/higgsfield-cli-fake';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const JOB = 'd78c4489-4deb-4bbd-9625-177f0ac6703f';
const check = { ok: true, missing: [], wrongType: [], optionalMissing: [] };

/** A fake Higgsfield that can be told to fail every call; it records what was attached where. */
function fakeHiggsfield() {
	const state = { failing: false, hold: null as Promise<void> | null, calls: [] as string[][], attached: new Map<string, string>(), folders: new Map<string, string>(), parents: new Map<string, string>() };
	let next = 0;
	const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];
	const parentOf = (args: string[]) => (args.includes('--parent') ? flag(args, '--parent') : 'root');
	const cli = fakeHiggsfieldCli({
		'project folders create': (args) => { const id = `f${++next}`; state.folders.set(id, flag(args, '--name')); state.parents.set(id, parentOf(args)); return folderCreateReply({ folder_id: null }); },
		'project folders list': (args) => folderListReply([...state.folders].filter(([id]) => state.parents.get(id) === parentOf(args)).map(([id, name]) => ({ id, name, parent_id: parentOf(args) }))),
		'project assets add': (args) => { state.attached.set(flag(args, '--source'), state.folders.get(flag(args, '--folder'))!); return assetAddReply(); }
	});
	const run: CliRunner = async (args) => {
		state.calls.push(args);
		if (state.hold) await state.hold;
		if (state.failing) throw new Error('Higgsfield CLI: spawn higgsfield ENOENT');
		return cli(args);
	};
	return { run, state };
}

async function setup(linked: boolean) {
	const root = await mkdtemp(join(tmpdir(), 'csp-hf-auto-')); roots.push(root);
	const projects = new ProjectStore({ root: join(root, 'projects') });
	const series = new SeriesStore(join(root, 'series'));
	const gateway = new ProjectCommandGateway(projects);
	const created = await gateway.createProject({ command: 'create_project', title: 'EP101', brief: '', creative_focus: 'full room', created_by: 'test' });
	if (!created.ok) throw new Error(created.error.message);
	const imported = await gateway.importEpisode(created.data.project_id, created.data.version, {
		series: { series_id: 'ser1', episode_page_id: 'ep1', episode_number: 1, season: 1, episode_title: 'EP101', summary: '', twist: '', cliffhanger: '', imported_at: '2026-11-25T00:00:00.000Z', outline: '',
			scenes: [{ page_id: 's1', number: 10, title: 'Parking lot', act: 'Act 1', summary: '', story_beats: '', dialogue: '', timecode: '', location: '', characters: [], group_id: 'g1', reference_ids: [], story_beat_ids: [], seconds: 0, shot_count: 0, code: 'PAR' }] },
		groups: [{ group_id: 'g1', name: 'Parking lot', created_at: '2026-11-25T00:00:00.000Z' }], cards: [], title: 'EP101', logline: ''
	});
	if (!imported.ok) throw new Error(imported.error.message);
	const record: SeriesRecord = {
		schema_version: 1, series_id: 'ser1', title: 'Blood Rush', notion_root_id: 'ser1', show_code: 'BLR',
		sources: { episodes: null, scenes: null, shots: null }, checks: { episodes: check, scenes: check, shots: check }, story: null,
		episodes: [], runtime_min: 10, episode_projects: { ep1: created.data.project_id },
		...(linked ? { higgsfield: { project_id: 'hf-blr', folders: {}, filed: {}, linked_at: '2026-11-29T00:00:00.000Z' } } : {}),
		checked_at: '2026-11-25T00:00:00.000Z', created_at: '2026-11-25T00:00:00.000Z'
	};
	await series.write(record);
	const fake = fakeHiggsfield();
	const logs: string[] = [];
	const deps = { projects: createHiggsfieldProjects(fake.run), store: series, readProject: (id: string) => projects.readProject(id), listProjectIds: async () => (await projects.listProjects()).map((s) => s.project_id), log: (m: string) => logs.push(m) };
	// What the server wires: every landing starts filing and is never held by it.
	let filing: Promise<void> = Promise.resolve();
	gateway.onTakeLanded = (project: Project) => { filing = fileAfterLanding(deps, project); };
	const land = () => gateway.addBeat({
		command: 'add_beat', project_id: imported.data.project_id, expected_version: imported.data.version, card_id: uuid7ish(), title: 'Shot', group_id: 'g1', benched: false,
		take: { asset_id: uuid7ish(), kind: 'video', name: `hf_20261122_190222_${JOB}.mp4`, mime_type: 'video/mp4', url: '/f/a.mp4', created_at: '2026-11-29T00:00:00.000Z' }
	});
	return { land, fake, series, logs, filing: () => filing, projects };
}

test('a landed take is filed in its scene\'s folder in the background', async () => {
	const { land, fake, series, filing } = await setup(true);
	const landed = await land();
	expect(landed.ok).toBe(true);
	await filing();
	expect(fake.state.attached.get(JOB)).toBe('PAR');
	expect((await series.read('ser1'))!.higgsfield!.filed).toEqual({ [JOB]: 'ep:EP101:scene:PAR' });
});

test('a failing CLI leaves the landing unchanged, logs, and leaves the take not filed', async () => {
	const failing = await setup(true);
	failing.fake.state.failing = true;
	const landed = await failing.land();
	await failing.filing();
	const working = await setup(true);
	const reference = await working.land();
	await working.filing();
	expect(landed.ok && reference.ok).toBe(true);
	if (!landed.ok || !reference.ok) return;
	expect(landed.data.production.assets.map((a) => a.name)).toEqual(reference.data.production.assets.map((a) => a.name));
	expect(landed.data.version).toBe(reference.data.version);
	expect((await failing.series.read('ser1'))!.higgsfield!.filed).toEqual({});
	expect(failing.logs.join(' ')).toContain('next run tries again');
});

test('a landing never waits for filing', async () => {
	const { land, fake, filing } = await setup(true);
	let release!: () => void;
	fake.state.hold = new Promise<void>((resolve) => { release = resolve; });
	const landed = await land();
	// The take is saved and returned while every Higgsfield call is still held.
	expect(landed.ok).toBe(true);
	expect(fake.state.attached.size).toBe(0);
	release();
	await filing();
	expect(fake.state.attached.get(JOB)).toBe('PAR');
});

test('an unlinked show files nothing, and nothing errors', async () => {
	const { land, fake, logs, filing } = await setup(false);
	expect((await land()).ok).toBe(true);
	await filing();
	expect(fake.state.calls).toEqual([]);
	expect(logs).toEqual([]);
});

test('the board\'s status: a Higgsfield take not filed is marked until it is filed; an unlinked show only says so', async () => {
	const failing = await setup(true);
	failing.fake.state.failing = true;
	const landed = await failing.land();
	await failing.filing();
	if (!landed.ok) throw new Error('not landed');
	const take = landed.data.production.assets[0].asset_id;
	const status = await filingStatus(failing.series, landed.data);
	expect(status).toEqual({ show: { series_id: 'ser1', title: 'Blood Rush', name: 'Blood Rush', linked: true, project_name: null }, not_filed: [take] });
	failing.fake.state.failing = false;
	await fileAfterLanding({ projects: createHiggsfieldProjects(failing.fake.run), store: failing.series, readProject: (id) => failing.projects.readProject(id), listProjectIds: async () => (await failing.projects.listProjects()).map((s) => s.project_id) }, landed.data);
	expect((await filingStatus(failing.series, landed.data)).not_filed).toEqual([]);

	const unlinked = await setup(false);
	const other = await unlinked.land();
	if (!other.ok) throw new Error('not landed');
	expect(await filingStatus(unlinked.series, other.data)).toEqual({ show: { series_id: 'ser1', title: 'Blood Rush', name: 'Blood Rush', linked: false, project_name: null }, not_filed: [] });
	expect(await filingStatus(unlinked.series, { ...other.data, series: undefined } as unknown as Project)).toEqual({ show: null, not_filed: [] });
});
