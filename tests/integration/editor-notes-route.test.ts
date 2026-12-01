import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { cutsOf } from '../../src/lib/domain/cuts';
import type { Cut, Marker, Project, ProductionAsset, StoryCard } from '../../src/lib/domain/schemas';
import { handleCutCommand } from '../../src/lib/server/cut-commands';

/**
 * Keep, Revert, Deny and Undo on an Editor's note (Editor 8, #111) through the cuts route: the handler the route
 * passes its gateway to, on a real store in a temp folder. The copy here drops the operator's second entry.
 */

const root = await mkdtemp(join(tmpdir(), 'csp-editor-notes-'));
afterAll(() => rm(root, { recursive: true, force: true }));
const store = new ProjectStore({ root });
const gateway = new ProjectCommandGateway(store);
const NOW = '2026-11-30T10:00:00.000Z';
const beat = (id: string, order: number): StoryCard => ({
	card_id: id, order, title: id, beat: `${id} happens`, purpose: 'Story', duration_ms: 5000, image_prompt: 'still', video_prompt: 'clip', status: 'draft'
});
const take = (id: string, cardId: string): ProductionAsset => ({
	asset_id: id, card_id: cardId, kind: 'video', name: id, mime_type: 'video/mp4', url: `/files/${id}`, created_at: '2026-10-01T07:00:00.000Z'
});

type Outcome = { ok: true; data: Project } | { ok: false; error: { code: string; message: string } };
async function post(projectId: string, body: Record<string, unknown>): Promise<{ status: number; outcome: Outcome }> {
	const request = new Request('http://app.test/cuts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	const response = await handleCutCommand(request, projectId, gateway);
	return { status: response.status, outcome: (await response.json()) as Outcome };
}
function must(result: { outcome: Outcome }): Project {
	if (!result.outcome.ok) throw new Error(result.outcome.error.message);
	return result.outcome.data;
}
const cutOf = (project: Project, id: string): Cut => cutsOf(project.production).find((cut) => cut.cut_id === id)!;
const noteOf = (project: Project, copyId: string, id: string): Marker => cutOf(project, copyId).markers!.find((marker) => marker.marker_id === id)!;

/** "Trailer" locked at v1 (a, b), and the Editor's copy of v1 with b dropped and two notes: the drop, and a plain note. */
async function setup() {
	const created = await gateway.createProject({ command: 'create_project', title: 'Notes', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	const saved = await gateway.saveProduction({
		command: 'save_production', project_id: created.data.project_id, expected_version: created.data.version,
		production: { status: 'draft', title: 'Notes', logline: '', premise: '', theme: '', cards: [beat('a', 0), beat('b', 1)], assets: [take('a1', 'a'), take('b1', 'b')], updated_at: null }
	});
	if (!saved.ok) throw new Error(saved.error.message);
	const id = saved.data.project_id;
	let project = must(await post(id, { command: 'push_cut', expected_version: saved.data.version, name: 'Trailer', entries: [{ card_id: 'a', asset_id: 'a1', in_s: 0, out_s: 2 }, { card_id: 'b', asset_id: 'b1', in_s: 0, out_s: 3 }] }));
	const mine = cutsOf(project.production)[0];
	project = must(await post(id, { command: 'lock_cut', expected_version: project.version, cut_id: mine.cut_id }));
	project = must(await post(id, { command: 'duplicate_cut', expected_version: project.version, cut_id: mine.cut_id, version: 1 }));
	const copyId = cutsOf(project.production).find((cut) => cut.cut_id !== mine.cut_id)!.cut_id;
	// Made by hand here as an edit pass would leave it (the pass itself has its own tests).
	project = await store.updateProject(id, project.version, (current) => {
		const cuts = cutsOf(current.production).map((cut) => {
			if (cut.cut_id !== copyId) return cut;
			const [a, b] = cut.entries;
			const note = (marker_id: string, frame: number, extra: Partial<Marker>): Marker => ({ marker_id, version: 1, frame, fps: 24, kind: 'note', author: 'editor', note: 'Tighter without b', state: 'open', created_at: NOW, updated_at: NOW, ...extra });
			return {
				...cut, name: 'Trailer · Editor', copied_from: { cut_id: mine.cut_id, version: 1, by: 'editor' as const }, entries: [a],
				markers: [note('drop', 48, { kind: 'change', change: { from: { entries: [b], after: [a.entry_id] }, to: { entries: [], after: [a.entry_id] } } }), note('plain', 12, { note: 'Lovely' })]
			};
		});
		return { ...current, production: { ...current.production, cuts } };
	}, 'project.cut_editor_copy_added.v1');
	return { id, project, mineId: mine.cut_id, copyId };
}

describe('answering an Editor’s note through the cuts route', () => {
	test('Keep puts the change into the operator’s cut as its next working version; Undo takes it back out', async () => {
		const { id, project, mineId, copyId } = await setup();
		const kept = must(await post(id, { command: 'answer_editor_note', expected_version: project.version, cut_id: copyId, marker_id: 'drop', action: 'keep' }));
		const mine = cutOf(kept, mineId);
		expect(mine).toMatchObject({ version: 2, locked: false });
		expect(mine.entries.map((entry) => entry.card_id)).toEqual(['a']);
		expect(noteOf(kept, copyId, 'drop')).toMatchObject({ state: 'kept', kept_in: { cut_id: mineId, version: 2 } });
		const undone = must(await post(id, { command: 'answer_editor_note', expected_version: kept.version, cut_id: copyId, marker_id: 'drop', action: 'undo' }));
		expect(cutOf(undone, mineId).entries.map((entry) => entry.card_id)).toEqual(['a', 'b']);
		expect(noteOf(undone, copyId, 'drop').state).toBe('open');
		expect((await store.readProject(id))!.version).toBe(undone.version);
	});

	test('Revert undoes it in the copy only; Deny dismisses a plain note; a plain note cannot be reverted', async () => {
		const { id, project, mineId, copyId } = await setup();
		const reverted = must(await post(id, { command: 'answer_editor_note', expected_version: project.version, cut_id: copyId, marker_id: 'drop', action: 'revert' }));
		expect(cutOf(reverted, copyId).entries.map((entry) => entry.card_id)).toEqual(['a', 'b']);
		expect(cutOf(reverted, mineId)).toMatchObject({ version: 1, locked: true });
		const denied = must(await post(id, { command: 'answer_editor_note', expected_version: reverted.version, cut_id: copyId, marker_id: 'plain', action: 'deny' }));
		expect(noteOf(denied, copyId, 'plain').state).toBe('denied');
		const refused = await post(id, { command: 'answer_editor_note', expected_version: denied.version, cut_id: copyId, marker_id: 'plain', action: 'revert' });
		expect(refused.outcome.ok).toBe(false);
	});

	test('a bad action or a note on a cut that is not the Editor’s copy is refused', async () => {
		const { id, project, mineId, copyId } = await setup();
		const bad = await post(id, { command: 'answer_editor_note', expected_version: project.version, cut_id: copyId, marker_id: 'drop', action: 'approve' });
		expect(bad.outcome.ok).toBe(false);
		expect(bad.status).toBeGreaterThanOrEqual(400);
		const notCopy = await post(id, { command: 'answer_editor_note', expected_version: project.version, cut_id: mineId, marker_id: 'drop', action: 'keep' });
		expect(notCopy.outcome.ok).toBe(false);
	});
});
