import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SeriesStore, type SeriesRecord } from '../../src/lib/server/series';
import { createHiggsfieldProjects, linkHiggsfieldProject, lookUpHiggsfieldProject } from '../../src/lib/server/higgsfield-projects';
import type { CliRunner } from '../../src/lib/server/higgsfield';
import type { Project } from '../../src/lib/domain/schemas';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const check = { ok: true, missing: [], wrongType: [], optionalMissing: [] };
const record: SeriesRecord = {
	schema_version: 1, series_id: 'ser1', title: 'Blood Rush', notion_root_id: 'ser1',
	sources: { episodes: null, scenes: null, shots: null }, checks: { episodes: check, scenes: check, shots: check }, story: null,
	episodes: [], runtime_min: 10, episode_projects: { ep1: 'tr110', ep2: 'tr130' },
	checked_at: '2026-11-25T00:00:00.000Z', created_at: '2026-11-25T00:00:00.000Z'
};

const take = (job: string | null, provider?: string) => ({ asset_id: `a-${job}`, kind: 'video', ...(job ? { job_id: job } : {}), ...(provider ? { generation: { provider } } : {}) });
/** Two episodes: three Higgsfield takes (one listed twice), a fal.ai take and a dropped file. */
const projects: Record<string, Project> = {
	tr110: { project_id: 'tr110', series: { season: 1, episode_number: 1, scenes: [] }, production: { cards: [], assets: [take('j1', 'higgsfield'), take('j2', 'higgsfield'), take('f1', 'fal'), take(null)] } } as unknown as Project,
	tr130: { project_id: 'tr130', series: { season: 1, episode_number: 2, scenes: [] }, production: { cards: [], assets: [take('j3', 'higgsfield'), take('j1', 'higgsfield')] } } as unknown as Project
};

function fakeCli(): CliRunner & { calls: string[][] } {
	const calls: string[][] = [];
	const run = (async (args: string[]) => {
		calls.push(args);
		if (args.join(' ') !== 'project list --limit 50') throw new Error(`unexpected call: ${args.join(' ')}`);
		return { items: [{ id: 'p-new', name: 'New project' }, { id: 'p-blr', name: 'Bloodrush' }, { id: 'p-test', name: 'CSP Test' }], has_more: false, cursor: null };
	}) as CliRunner & { calls: string[][] };
	run.calls = calls;
	return run;
}

async function setup() {
	const root = await mkdtemp(join(tmpdir(), 'csp-hf-link-')); roots.push(root);
	const store = new SeriesStore(root);
	await store.write(record);
	const cli = fakeCli();
	return { store, cli, deps: { projects: createHiggsfieldProjects(cli), store, readProject: async (id: string) => projects[id] ?? null, listProjectIds: async () => Object.keys(projects) } };
}

test('looking up suggests the show\'s project, lists the others and counts the takes not filed', async () => {
	const { deps } = await setup();
	const found = await lookUpHiggsfieldProject(deps, record);
	expect(found.suggested).toEqual({ id: 'p-blr', name: 'Bloodrush' });
	expect(found.projects.map((project) => project.name)).toEqual(['New project', 'Bloodrush', 'CSP Test']);
	expect(found.name).toBe('Blood Rush');
	expect(found.linked).toBeNull();
	expect(found.not_filed).toBe(3);
});

test('linking saves the chosen project on the show\'s record, files nothing, and only lists projects', async () => {
	const { deps, store, cli } = await setup();
	const linked = await linkHiggsfieldProject(deps, 'ser1', 'p-test');
	if (!linked.ok) throw new Error(linked.message);
	expect(linked.not_filed).toBe(3);
	const saved = (await store.read('ser1'))!;
	expect(saved.higgsfield).toMatchObject({ project_id: 'p-test', project_name: 'CSP Test', folders: {}, filed: {} });
	expect((await lookUpHiggsfieldProject(deps, saved)).linked).toEqual({ id: 'p-test', name: 'CSP Test' });
	// Nothing but `project list` reached the CLI: no folder made, no take attached.
	expect(cli.calls.every((args) => args[0] === 'project' && args[1] === 'list')).toBe(true);
});

test('a project not on the account is refused; relinking the same project keeps what was filed', async () => {
	const { deps, store } = await setup();
	expect(await linkHiggsfieldProject(deps, 'ser1', 'p-elsewhere')).toEqual({ ok: false, message: 'That Higgsfield project is not on your account' });
	expect((await store.read('ser1'))!.higgsfield).toBeUndefined();
	await store.update('ser1', (current) => ({ ...current, higgsfield: { project_id: 'p-blr', folders: { 'ep:ep1': 'f1' }, filed: { j1: 'ep:ep1' }, linked_at: '2026-11-28T00:00:00.000Z' } }));
	const again = await linkHiggsfieldProject(deps, 'ser1', 'p-blr');
	if (!again.ok) throw new Error(again.message);
	expect(again.record.higgsfield).toMatchObject({ folders: { 'ep:ep1': 'f1' }, filed: { j1: 'ep:ep1' } });
	expect(again.not_filed).toBe(2);
	const other = await linkHiggsfieldProject(deps, 'ser1', 'p-new');
	expect(other.ok && other.record.higgsfield).toMatchObject({ folders: {}, filed: {} });
});

test('a record saved before the link still loads', async () => {
	const { store } = await setup();
	expect((await store.read('ser1'))!.higgsfield).toBeUndefined();
});
