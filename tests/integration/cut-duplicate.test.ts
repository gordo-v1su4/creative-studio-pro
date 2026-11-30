import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { cutsOf } from '../../src/lib/domain/cuts';
import type { Project, ProductionAsset, StoryCard } from '../../src/lib/domain/schemas';
import { handleCutCommand } from '../../src/lib/server/cut-commands';

/**
 * Duplicate cut (#107) through its route: the cuts route's handler (the route passes it the app's gateway) on a real
 * store in a temp folder. The copy is a new cut, "<name> · copy", unlocked at v1, made from the version asked for,
 * and independent of the original.
 */

const root = await mkdtemp(join(tmpdir(), 'csp-cut-dup-'));
afterAll(() => rm(root, { recursive: true, force: true }));
const store = new ProjectStore({ root });
const gateway = new ProjectCommandGateway(store);
const beat = (id: string, order: number): StoryCard => ({
	card_id: id, order, title: id, beat: `${id} happens`, purpose: 'Story', duration_ms: 5000,
	image_prompt: 'still', video_prompt: 'clip', status: 'draft'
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

/** A project with a cut "Trailer" locked at v1 (two entries, a song), unlocked into v2 and trimmed to one entry. */
async function setup() {
	const created = await gateway.createProject({ command: 'create_project', title: 'Dup', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	const saved = await gateway.saveProduction({
		command: 'save_production', project_id: created.data.project_id, expected_version: created.data.version,
		production: { status: 'draft', title: 'Dup', logline: '', premise: '', theme: '', cards: [beat('a', 0), beat('b', 1)], assets: [take('a1', 'a'), take('b1', 'b')], updated_at: null }
	});
	if (!saved.ok) throw new Error(saved.error.message);
	const id = saved.data.project_id;
	let project = must(await post(id, {
		command: 'push_cut', expected_version: saved.data.version, name: 'Trailer',
		music: { url: '/files/song.mp3', name: 'Song', duration_s: 30, bpm: 120, beats: [0, 0.5] },
		entries: [{ card_id: 'a', asset_id: 'a1', in_s: 0, out_s: 2 }, { card_id: 'b', asset_id: 'b1', in_s: 0, out_s: 3 }]
	}));
	const cut = cutsOf(project.production)[0];
	project = must(await post(id, { command: 'lock_cut', expected_version: project.version, cut_id: cut.cut_id }));
	project = must(await post(id, { command: 'unlock_cut', expected_version: project.version, cut_id: cut.cut_id }));
	const v2 = cutsOf(project.production)[0];
	project = must(await post(id, { command: 'edit_cut', expected_version: project.version, cut_id: cut.cut_id, entries: [v2.entries[1]] }));
	return { project, cutId: cut.cut_id };
}

describe('Duplicate cut through the cuts route', () => {
	test('copies a locked version into a new unlocked cut named "<name> · copy", with its entries and song', async () => {
		const { project, cutId } = await setup();
		const result = await post(project.project_id, { command: 'duplicate_cut', expected_version: project.version, cut_id: cutId, version: 1 });
		expect(result.status).toBe(200);
		const after = must(result);
		const cuts = cutsOf(after.production);
		expect(cuts).toHaveLength(2);
		const original = cuts.find((cut) => cut.cut_id === cutId)!;
		const copy = cuts.find((cut) => cut.cut_id !== cutId)!;
		expect(copy.name).toBe('Trailer · copy');
		expect(copy.version).toBe(1);
		expect(copy.locked).toBe(false);
		expect(copy.versions).toBeUndefined();
		expect(copy.copied_from).toEqual({ cut_id: cutId, version: 1, by: 'operator' });
		// v1's two entries, not the one the current v2 kept.
		expect(copy.entries).toEqual(original.versions!.find((v) => v.version === 1)!.entries);
		expect(copy.music?.name).toBe('Song');
		// The original is untouched.
		expect(original).toEqual(cutsOf(project.production).find((cut) => cut.cut_id === cutId)!);
		const ledger = (await readFile(join(root, project.project_id, 'ledger.jsonl'), 'utf8')).trim().split('\n');
		expect(JSON.parse(ledger.at(-1)!).type).toBe('project.cut_duplicated.v1');
	});

	test('the copy is independent: editing it leaves the original as it was', async () => {
		const { project, cutId } = await setup();
		const after = must(await post(project.project_id, { command: 'duplicate_cut', expected_version: project.version, cut_id: cutId, version: 2 }));
		const copy = cutsOf(after.production).find((cut) => cut.cut_id !== cutId)!;
		expect(copy.entries).toHaveLength(1);
		const trimmed = { ...copy.entries[0], out_s: 1 };
		const edited = must(await post(project.project_id, { command: 'edit_cut', expected_version: after.version, cut_id: copy.cut_id, entries: [trimmed] }));
		const original = cutsOf(edited.production).find((cut) => cut.cut_id === cutId)!;
		expect(original.entries[0].out_s).toBe(3);
		expect(cutsOf(edited.production).find((cut) => cut.cut_id === copy.cut_id)!.entries[0].out_s).toBe(1);
	});

	test('a version the cut never had is refused', async () => {
		const { project, cutId } = await setup();
		const result = await post(project.project_id, { command: 'duplicate_cut', expected_version: project.version, cut_id: cutId, version: 9 });
		expect(result.outcome.ok).toBe(false);
		expect(result.status).toBe(400);
		if (!result.outcome.ok) expect(result.outcome.error.message).toBe('Trailer has no v9');
	});
});

describe('Duplicate cut carries what is pinned to the version', () => {
	test("a version's extra fields (its markers, E2) come along; its sound and lock stay behind", async () => {
		const { applyDuplicateCut } = await import('../../src/lib/domain/cuts');
		const { project, cutId } = await setup();
		const marker = { marker_id: 'm1', frame: 12, kind: 'note', note: 'foot looks weird' };
		const production = { ...project.production, cuts: cutsOf(project.production).map((cut) => ({
			...cut, versions: cut.versions!.map((v) => ({ ...v, markers: [marker], sound: { layers: [] } }))
		})) } as unknown as Project['production'];
		const result = applyDuplicateCut(production, cutId, 1, 'copy-1', '2026-11-30T10:00:00.000Z');
		if (!result.ok) throw new Error(result.message);
		const copy = cutsOf(result.production).find((cut) => cut.cut_id === 'copy-1') as unknown as Record<string, unknown>;
		expect(copy.markers).toEqual([marker]);
		expect(copy.markers).not.toBe((production as unknown as { cuts: { versions: { markers: unknown }[] }[] }).cuts[0].versions[0].markers);
		expect(copy.sound).toBeUndefined();
		expect(copy.locked_at).toBeUndefined();
	});
});
