import { afterEach, expect, test } from 'bun:test';
import { appendFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function setup() {
	const root = await mkdtemp(join(tmpdir(), 'csp-project-store-')); roots.push(root);
	const store = new ProjectStore({ root });
	const project = await store.createProject({ title: 'Pilot', brief: '', creative_focus: 'full room', created_by: 'test' });
	return { root, store, project };
}

test('a half-written last ledger line (an append under way) is left out, so the project still reads', async () => {
	const { root, store, project } = await setup();
	const updated = await store.updateProject(project.project_id, 0, (p) => ({ ...p, title: 'Pilot v2' }));
	await appendFile(join(root, project.project_id, 'ledger.jsonl'), '{"type":"project.updated.v1","event_id":"x","payl', 'utf8');
	const read = await store.readProject(project.project_id);
	expect(read?.title).toBe('Pilot v2');
	expect(read?.version).toBe(updated.version);
});

test('reads after appends see each new version, and a ledger written anew is folded in full', async () => {
	const { root, store, project } = await setup();
	expect((await store.readProject(project.project_id))?.version).toBe(0);
	await store.updateProject(project.project_id, 0, (p) => ({ ...p, title: 'One' }));
	await store.updateProject(project.project_id, 1, (p) => ({ ...p, title: 'Two' }));
	expect((await store.readProject(project.project_id))?.title).toBe('Two');
	// A copy each time: changing what a read hands out does not change the next read.
	const handed = (await store.readProject(project.project_id))!;
	handed.title = 'changed by a caller';
	expect((await store.readProject(project.project_id))?.title).toBe('Two');
	// A pull rewrites the ledger: an unreadable record in it still fails closed.
	await writeFile(join(root, project.project_id, 'ledger.jsonl'), '{"type":"project.unknown.v9"}\n', 'utf8');
	await expect(store.readProject(project.project_id)).rejects.toThrow('Uninterpretable ledger record');
});

test('two layout changes at once both land, written whole with no part file left', async () => {
	const { root, store, project } = await setup();
	const node = (id: string) => ({ node_id: id, type: 'story_card' as const, lane: 'storyboard' as const, x: 1, y: 2, width: 320, height: 400 });
	await Promise.all(['a', 'b', 'c'].map((id) => store.updateCanvasLayout(project.project_id, (layout) => ({ ...layout!, nodes: [...layout!.nodes, node(id)] }))));
	const layout = await store.readCanvasLayout(project.project_id);
	expect(layout?.nodes.map((n) => n.node_id).slice(1).sort()).toEqual(['a', 'b', 'c']);
	expect((await readdir(join(root, project.project_id))).filter((name) => name.endsWith('.tmp'))).toEqual([]);
});

test('a missing layout is null; a broken one is an error, not "no layout"', async () => {
	const { root, store, project } = await setup();
	await rm(join(root, project.project_id, 'canvas-layout.json'));
	expect(await store.readCanvasLayout(project.project_id)).toBeNull();
	await writeFile(join(root, project.project_id, 'canvas-layout.json'), '{"schema_version":', 'utf8');
	await expect(store.readCanvasLayout(project.project_id)).rejects.toThrow();
});
