import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SeriesStore, type SeriesRecord } from '../../src/lib/server/series';
import { createHiggsfieldProjects } from '../../src/lib/server/higgsfield-projects';
import { fileShowTakes, previewFiling } from '../../src/lib/server/higgsfield-filing';
import { assetAddReply, fakeHiggsfieldCli, folderCreateReply, folderListReply, projectListReply } from '../helpers/higgsfield-cli-fake';
import type { Project } from '../../src/lib/domain/schemas';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const PROJECT = 'hf-blr';
const ALLOWED = ['project list', 'project folders list', 'project folders create', 'project assets add'];

/** A fake Higgsfield project: folders by id, attachments, and every call made. Attaching to a folder that is gone fails. */
function fakeHiggsfield() {
	const folders = new Map<string, { name: string; parent: string }>();
	const attached = new Map<string, string>();
	const failOnce = new Set<string>();
	/** How the real CLI answers a folder create: action results, with or without an id we can read. */
	const reply = { createNamesId: true, createLost: false };
	let next = 0;
	const flag = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
	const run = fakeHiggsfieldCli({
		'project list': () => projectListReply([{ id: PROJECT, name: 'Bloodrush' }]),
		'project folders list': (args) => {
			const parent = flag(args, '--parent') ?? args[3];
			return folderListReply([...folders].filter(([, f]) => f.parent === parent).map(([id, f]) => ({ id, name: f.name, parent_id: f.parent })));
		},
		'project folders create': (args) => {
			const id = `f${++next}`;
			if (!reply.createLost) folders.set(id, { name: flag(args, '--name')!, parent: flag(args, '--parent') ?? args[3] });
			return folderCreateReply({ folder_id: reply.createNamesId ? id : null });
		},
		'project assets add': (args) => {
			expect(flag(args, '--type')).toBe('job');
			const job = flag(args, '--source')!, folder = flag(args, '--folder')!;
			if (failOnce.delete(job)) throw new Error('Higgsfield CLI: temporary failure');
			if (!folders.has(folder)) throw new Error('Higgsfield CLI: folder not found');
			attached.set(job, folder);
			return assetAddReply();
		}
	});
	const calls = run.calls;
	/** A folder's path from the project root, by names. */
	const pathOf = (id: string): string => { const f = folders.get(id); return f ? (f.parent === PROJECT ? f.name : `${pathOf(f.parent)}/${f.name}`) : '(gone)'; };
	const where = () => Object.fromEntries([...attached].map(([job, folder]) => [job, pathOf(folder)]));
	return { run, folders, attached, calls, failOnce, reply, where, attaches: () => calls.filter((c) => c[1] === 'assets').length, creates: () => calls.filter((c) => c[2] === 'create').length };
}

const check = { ok: true, missing: [], wrongType: [], optionalMissing: [] };
const record: SeriesRecord = {
	schema_version: 1, series_id: 'ser1', title: 'Blood Rush', notion_root_id: 'ser1', show_code: 'BLR',
	sources: { episodes: null, scenes: null, shots: null }, checks: { episodes: check, scenes: check, shots: check }, story: null,
	episodes: [], runtime_min: 10, episode_projects: { ep1: 'ep101' },
	higgsfield: { project_id: PROJECT, project_name: 'Bloodrush', folders: {}, filed: {}, linked_at: '2026-11-29T00:00:00.000Z' },
	checked_at: '2026-11-25T00:00:00.000Z', created_at: '2026-11-25T00:00:00.000Z'
};

const hf = (job: string, card: string, extra: Record<string, unknown> = {}) => ({ asset_id: `a-${job}`, card_id: card, kind: 'video', name: `hf_${job}.mp4`, job_id: job, generation: { provider: 'higgsfield' }, ...extra });
function showProjects(): Record<string, Project> {
	return {
		// An imported episode: scene PAR has a code, scene g-cls none yet.
		ep101: { project_id: 'ep101', series: { season: 1, episode_number: 1, scenes: [{ group_id: 'g-par', code: 'PAR' }, { group_id: 'g-cls' }] },
			production: { cards: [{ card_id: 'c1', group_id: 'g-par' }, { card_id: 'c2', group_id: 'g-cls' }],
				assets: [hf('j-shot', 'c1'), { asset_id: 'a-grid0', card_id: 'c1', kind: 'image', name: 'grid-j-grid-01.jpg', url: '/f/g0.jpg', job_id: 'j-grid', grid: { url: 'g.png', panel: 0 } },
					{ asset_id: 'a-grid1', card_id: 'c1', kind: 'image', name: 'grid-j-grid-02.jpg', url: '/f/g1.jpg', job_id: 'j-grid', grid: { url: 'g.png', panel: 1 } }, hf('j-loose', 'c2'),
					{ asset_id: 'a-fal', card_id: 'c1', kind: 'video', name: 'fal.mp4', job_id: 'f-1', generation: { provider: 'fal' } },
					{ asset_id: 'a-drop', card_id: 'c1', kind: 'video', name: 'dropped.mp4', url: '/f/dropped.mp4' },
					// Brought in as files: one keeps its Higgsfield name (the job id is in it), one was renamed down to a time.
					{ asset_id: 'a-named', card_id: 'c1', kind: 'video', name: 'hf_20261122_190222_d78c4489-4deb-4bbd-9625-177f0ac6703f.mp4', url: '/f/x.mp4' },
					{ asset_id: 'a-timed', card_id: 'c1', kind: 'video', name: 'MRN0040-walkway-hf_20261122_213527.mp4', url: '/f/y.mp4' }] } } as unknown as Project,
		// A standalone trailer of the show: a teaser in its Teasers group, a shot in scene RUN.
		tr130: { project_id: 'tr130', review_room: { code: 'TR130', show_code: 'BLR', scenes: { 'g-run': { code: 'RUN', folder_id: 'x' } } },
			production: { cards: [{ card_id: 't1', group_id: 'g-teasers' }, { card_id: 't2', group_id: 'g-run' }], assets: [hf('j-teaser', 't1'), hf('j-run', 't2')] } } as unknown as Project,
		// Another show's trailer: never filed here.
		other: { project_id: 'other', review_room: { code: 'TR900', show_code: 'XYZ', scenes: {} }, production: { cards: [{ card_id: 'o1' }], assets: [hf('j-other', 'o1')] } } as unknown as Project
	};
}

async function setup() {
	const root = await mkdtemp(join(tmpdir(), 'csp-hf-file-')); roots.push(root);
	const store = new SeriesStore(root);
	await store.write(record);
	const fake = fakeHiggsfield();
	const projects = showProjects();
	const deps = { projects: createHiggsfieldProjects(fake.run), store, readProject: async (id: string) => projects[id] ?? null, listProjectIds: async () => Object.keys(projects) };
	return { store, fake, projects, deps };
}

test('the preview shows the count and the folders before anything reaches Higgsfield', async () => {
	const { deps, fake } = await setup();
	const preview = await previewFiling(record, deps);
	expect(preview).toEqual({
		not_filed: 6,
		folders: [{ path: 'EP101', takes: 1 }, { path: 'EP101/Shots/PAR', takes: 3 }, { path: 'TR130', takes: 1 }, { path: 'TR130/Shots/RUN', takes: 1 }],
		new_folders: 6
	});
	expect(fake.calls).toEqual([]);
});

test('each kind of take goes to its folder; takes not from Higgsfield, and other shows\', are left alone', async () => {
	const { deps, fake, store } = await setup();
	const outcome = await fileShowTakes(deps, 'ser1');
	if (!outcome.ok) throw new Error(outcome.message);
	expect(fake.where()).toEqual({ 'j-shot': 'EP101/Shots/PAR', 'j-grid': 'EP101/Shots/PAR', 'd78c4489-4deb-4bbd-9625-177f0ac6703f': 'EP101/Shots/PAR', 'j-loose': 'EP101', 'j-teaser': 'TR130', 'j-run': 'TR130/Shots/RUN' });
	expect(outcome).toMatchObject({ filed: 6, folders_made: 6, failed: [], not_filed: 0 });
	const saved = (await store.read('ser1'))!.higgsfield!;
	expect(saved.filed).toEqual({ 'j-shot': 'ep:EP101:scene:PAR', 'j-grid': 'ep:EP101:scene:PAR', 'd78c4489-4deb-4bbd-9625-177f0ac6703f': 'ep:EP101:scene:PAR', 'j-loose': 'ep:EP101', 'j-teaser': 'ep:TR130', 'j-run': 'ep:TR130:scene:RUN' });
	expect(Object.keys(saved.folders).sort()).toEqual(['ep:EP101', 'ep:EP101:scene:PAR', 'ep:EP101:shots', 'ep:TR130', 'ep:TR130:scene:RUN', 'ep:TR130:shots']);
	expect(fake.calls.every((args) => ALLOWED.some((verb) => args.join(' ').startsWith(verb)))).toBe(true);
});

test('a second run files nothing and makes nothing', async () => {
	const { deps, fake } = await setup();
	await fileShowTakes(deps, 'ser1');
	const before = fake.calls.length;
	const again = await fileShowTakes(deps, 'ser1');
	expect(again.ok && again.filed).toBe(0);
	expect(fake.calls.length).toBe(before);
});

test('a failed attach stays not filed, and a later run files it', async () => {
	const { deps, fake, store } = await setup();
	fake.failOnce.add('j-run');
	const first = await fileShowTakes(deps, 'ser1');
	if (!first.ok) throw new Error(first.message);
	expect(first.failed.map((f) => f.job_id)).toEqual(['j-run']);
	expect(first.stopped).toContain('j-run');
	expect(first.not_filed).toBe(1);
	expect((await store.read('ser1'))!.higgsfield!.filed['j-run']).toBeUndefined();
	const second = await fileShowTakes(deps, 'ser1');
	expect(second.ok && second.filed).toBe(1);
	expect(fake.where()['j-run']).toBe('TR130/Shots/RUN');
});

test('a folder deleted on Higgsfield is made again; a renamed one is reused by its id', async () => {
	const { deps, fake, projects, store } = await setup();
	await fileShowTakes(deps, 'ser1');
	const folders = (await store.read('ser1'))!.higgsfield!.folders;
	fake.folders.delete(folders['ep:TR130:scene:RUN']);
	fake.folders.get(folders['ep:EP101:scene:PAR'])!.name = 'Parking lot (renamed)';
	projects.tr130.production.assets.push(hf('j-run2', 't2') as never);
	projects.ep101.production.assets.push(hf('j-shot2', 'c1') as never);
	const creates = fake.creates();
	const outcome = await fileShowTakes(deps, 'ser1');
	expect(outcome.ok && outcome.failed).toEqual([]);
	expect(fake.creates() - creates).toBe(1);
	expect(fake.where()['j-run2']).toBe('TR130/Shots/RUN');
	expect(fake.attached.get('j-shot2')).toBe(folders['ep:EP101:scene:PAR']);
	expect((await store.read('ser1'))!.higgsfield!.folders['ep:TR130:scene:RUN']).not.toBe(folders['ep:TR130:scene:RUN']);
});

test('a show with no linked project files nothing', async () => {
	const { deps, store, fake } = await setup();
	await store.update('ser1', (current) => ({ ...current, higgsfield: undefined }));
	expect(await fileShowTakes(deps, 'ser1')).toEqual({ ok: false, message: 'No Higgsfield project linked' });
	expect(fake.calls).toEqual([]);
});

test('runs for one show never overlap, and a take that lands during a run is filed by the run queued after it', async () => {
	const { deps, fake, projects } = await setup();
	let active = 0, most = 0;
	const inner = deps.projects.attachJob;
	deps.projects.attachJob = async (...args) => { active++; most = Math.max(most, active); await new Promise((r) => setTimeout(r, 2)); try { return await inner(...args); } finally { active--; } };
	const first = fileShowTakes(deps, 'ser1');
	projects.tr130.production.assets.push(hf('j-late', 't2') as never);
	const second = fileShowTakes(deps, 'ser1');
	const third = fileShowTakes(deps, 'ser1');
	expect(third).toBe(second);
	await Promise.all([first, second]);
	expect(most).toBe(1);
	expect(fake.where()['j-late']).toBe('TR130/Shots/RUN');
});

test('reference sheets made in Prep are filed in the episode\'s References', async () => {
	const { deps, fake } = await setup();
	const withPrep = { ...deps, readPrepJobs: async (id: string) => (id === 'tr130' ? ['j-sheet'] : []) };
	await fileShowTakes(withPrep, 'ser1');
	expect(fake.where()['j-sheet']).toBe('TR130/References');
});

test('a grid is filed once, by its job id, though its stills carry no generation record', async () => {
	const { deps, fake } = await setup();
	await fileShowTakes(deps, 'ser1');
	expect(fake.calls.filter((args) => args[1] === 'assets' && args.includes('j-grid')).length).toBe(1);
	expect(fake.where()['j-grid']).toBe('EP101/Shots/PAR');
});

test('a create reply with no readable id still makes each folder once, found again by listing its parent', async () => {
	const { deps, fake, projects } = await setup();
	fake.reply.createNamesId = false;
	for (let i = 0; i < 20; i++) projects.tr130.production.assets.push(hf(`j-many-${i}`, 't2') as never);
	const outcome = await fileShowTakes(deps, 'ser1');
	expect(outcome.ok && outcome.stopped).toBeNull();
	const names = [...fake.folders.values()].map((f) => f.name).sort();
	expect(names).toEqual(['EP101', 'PAR', 'RUN', 'Shots', 'Shots', 'TR130']);
	expect(fake.where()['j-many-19']).toBe('TR130/Shots/RUN');
});

test('folders already on Higgsfield with the right name are reused, never made twice', async () => {
	const { deps, fake } = await setup();
	fake.folders.set('old-tr130', { name: 'TR130', parent: PROJECT });
	fake.folders.set('old-tr130-dup', { name: 'TR130', parent: PROJECT });
	await fileShowTakes(deps, 'ser1');
	expect([...fake.folders.values()].filter((f) => f.name === 'TR130').length).toBe(2);
	expect(fake.attached.get('j-teaser')).toBe('old-tr130');
});

test('a folder that cannot be found again stops the run after one try, and nothing is filed past it', async () => {
	const { deps, fake, store } = await setup();
	fake.reply.createNamesId = false;
	fake.reply.createLost = true;
	const outcome = await fileShowTakes(deps, 'ser1');
	if (!outcome.ok) throw new Error(outcome.message);
	expect(outcome.stopped).toContain('could not find it again');
	expect(fake.creates()).toBe(1);
	expect(fake.attaches()).toBe(0);
	expect((await store.read('ser1'))!.higgsfield!.filed).toEqual({});
});

test('a folder create that throws (a timeout: result unknown) stops the run, so no folder is made per take', async () => {
	const { deps, fake, store } = await setup();
	const inner = deps.projects.createFolder;
	let creates = 0;
	deps.projects.createFolder = async (...args) => { creates++; if (creates === 1) throw new Error('Higgsfield CLI timed out'); return inner(...args); };
	const outcome = await fileShowTakes(deps, 'ser1');
	if (!outcome.ok) throw new Error(outcome.message);
	expect(outcome.stopped).toContain('timed out');
	expect(creates).toBe(1);
	expect(outcome.failed.length).toBe(1);
	expect(fake.attaches()).toBe(0);
	expect((await store.read('ser1'))!.higgsfield!.filed).toEqual({});
});

test('an attach that still fails after the folder is checked stops the run there', async () => {
	const { deps, fake } = await setup();
	const inner = deps.projects.attachJob;
	let attaches = 0;
	deps.projects.attachJob = async (...args) => { attaches++; if (attaches === 1) throw new Error('Higgsfield CLI timed out'); return inner(...args); };
	const outcome = await fileShowTakes(deps, 'ser1');
	if (!outcome.ok) throw new Error(outcome.message);
	expect(outcome.stopped).toContain('timed out');
	expect(outcome.filed).toBe(0);
	expect(attaches).toBe(1);
	expect(fake.attached.size).toBe(0);
});

/** A clip bank like Blood Rush's TR100: a standalone trailer of the show, kept for shots that might be used. */
function withBank(projects: Record<string, Project>) {
	projects.tr100 = { project_id: 'tr100', review_room: { code: 'TR100', show_code: 'BLR', scenes: {} },
		production: { cards: [{ card_id: 'b1' }, { card_id: 'b2' }], assets: [hf('j-bank', 'b1'), hf('j-run', 'b2'), hf('j-bank2', 'b2')] } } as unknown as Project;
}

test('a clip bank files into one Clip bank folder, never a folder of its own code; a bank take a TR130 shot uses files with that shot, once', async () => {
	const { deps, fake, store, projects } = await setup();
	withBank(projects);
	await store.update('ser1', (current) => ({ ...current, clip_bank_project_id: 'tr100' }));
	const preview = await previewFiling((await store.read('ser1'))!, deps);
	expect(preview.folders.find((f) => f.path === 'Clip bank')).toEqual({ path: 'Clip bank', takes: 2 });
	expect(preview.folders.some((f) => f.path.startsWith('TR100'))).toBe(false);
	const outcome = await fileShowTakes(deps, 'ser1');
	expect(outcome.ok && outcome.failed).toEqual([]);
	expect(fake.where()['j-bank']).toBe('Clip bank');
	expect(fake.where()['j-bank2']).toBe('Clip bank');
	expect(fake.where()['j-run']).toBe('TR130/Shots/RUN');
	expect(fake.calls.filter((args) => args[1] === 'assets' && args.includes('j-run')).length).toBe(1);
	expect([...fake.folders.values()].some((f) => f.name === 'TR100')).toBe(false);
	expect((await store.read('ser1'))!.higgsfield!.filed['j-bank']).toBe('bank');
});

test('without a clip bank set, the same project is filed under its own code, as before', async () => {
	const { deps, fake, projects } = await setup();
	withBank(projects);
	await fileShowTakes(deps, 'ser1');
	expect(fake.where()['j-bank']).toBe('TR100');
	expect([...fake.folders.values()].some((f) => f.name === 'Clip bank')).toBe(false);
});
