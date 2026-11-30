import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { cutsOf } from '../../src/lib/domain/cuts';
import { markersOf } from '../../src/lib/domain/markers';
import type { Project, StoryCard } from '../../src/lib/domain/schemas';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const beat = (id: string): StoryCard => ({ card_id: id, order: 0, title: id, beat: id, purpose: 'Story', duration_ms: 5000, image_prompt: 'still', video_prompt: 'clip', status: 'draft' });

async function setup() {
	const root = await mkdtemp(join(tmpdir(), 'csp-markers-')); roots.push(root);
	const store = new ProjectStore({ root });
	const gateway = new ProjectCommandGateway(store);
	const created = await gateway.createProject({ command: 'create_project', title: 'Markers', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	const saved = await gateway.saveProduction({
		command: 'save_production', project_id: created.data.project_id, expected_version: created.data.version,
		production: { status: 'draft', title: 'M', logline: '', premise: '', theme: '', updated_at: null, cards: [beat('a')],
			assets: [{ asset_id: 'a1', card_id: 'a', kind: 'video', name: 'a1', mime_type: 'video/mp4', url: '/files/a1', created_at: '2026-11-30T07:00:00.000Z' }] }
	});
	if (!saved.ok) throw new Error(saved.error.message);
	const pushed = ok(await gateway.handle({ command: 'push_cut', project_id: saved.data.project_id, expected_version: saved.data.version, name: 'Trailer', entries: [{ card_id: 'a', asset_id: 'a1', in_s: 0, out_s: 4 }] }));
	return { store, gateway, project: pushed, cut_id: cutsOf(pushed.production)[0].cut_id };
}

function ok(outcome: unknown): Project {
	const result = outcome as { ok: true; data: Project } | { ok: false; error: { message: string } };
	if (!result.ok) throw new Error(result.error.message);
	return result.data;
}

describe('marker commands', () => {
	test('add, edit and remove persist on the cut version, through the gateway', async () => {
		const { store, gateway, project, cut_id } = await setup();
		const at = { project_id: project.project_id, cut_id };
		const added = ok(await gateway.handle({ command: 'add_marker', ...at, expected_version: project.version, marker_id: 'mk1', version: 1, frame: 30, fps: 24, note: 'bad hand' }));
		expect(markersOf(cutsOf(added.production)[0], 1)).toMatchObject([{ marker_id: 'mk1', frame: 30, kind: 'note', author: 'operator', state: 'open', note: 'bad hand' }]);
		const edited = ok(await gateway.handle({ command: 'edit_marker', ...at, expected_version: added.version, marker_id: 'mk1', kind: 'technical', state: 'kept' }));
		expect(markersOf(cutsOf(edited.production)[0], 1)[0]).toMatchObject({ kind: 'technical', state: 'kept', note: 'bad hand' });
		const stored = await store.readProject(project.project_id);
		expect(cutsOf(stored!.production)[0].markers?.[0].kind).toBe('technical');
		const removed = ok(await gateway.handle({ command: 'remove_marker', ...at, expected_version: edited.version, marker_id: 'mk1' }));
		expect(cutsOf(removed.production)[0].markers).toBeUndefined();
	});

	test('the gateway makes an id when none is given; a bad kind or a missing marker is refused', async () => {
		const { gateway, project, cut_id } = await setup();
		const at = { project_id: project.project_id, cut_id };
		const added = ok(await gateway.handle({ command: 'add_marker', ...at, expected_version: project.version, version: 1, frame: 0, fps: 24, kind: 'continuity', author: 'editor' }));
		expect(markersOf(cutsOf(added.production)[0], 1)[0].marker_id).toBeTruthy();
		expect((await gateway.handle({ command: 'add_marker', ...at, expected_version: added.version, version: 1, frame: 0, fps: 24, kind: 'praise' })).ok).toBe(false);
		expect((await gateway.handle({ command: 'remove_marker', ...at, expected_version: added.version, marker_id: 'nope' })).ok).toBe(false);
	});

	test('a locked version takes markers, and unlocking copies them into the next version', async () => {
		const { gateway, project, cut_id } = await setup();
		const at = { project_id: project.project_id, cut_id };
		const locked = ok(await gateway.handle({ command: 'lock_cut', ...at, expected_version: project.version }));
		const marked = ok(await gateway.handle({ command: 'add_marker', ...at, expected_version: locked.version, version: 1, frame: 12, fps: 24, note: 'redo' }));
		const unlocked = ok(await gateway.handle({ command: 'unlock_cut', ...at, expected_version: marked.version }));
		const cut = cutsOf(unlocked.production)[0];
		expect(markersOf(cut, 1)).toHaveLength(1);
		expect(markersOf(cut, 2)).toMatchObject([{ frame: 12, note: 'redo', version: 2 }]);
		expect(markersOf(cut, 2)[0].marker_id).not.toBe(markersOf(cut, 1)[0].marker_id);
	});
});
