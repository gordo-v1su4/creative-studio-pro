import { handOffLine, referenceSpecSchema } from '../../src/lib/domain/prep';
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, test } from 'bun:test';
import { copyFile, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { SeriesStore } from '../../src/lib/server/series';
import type { AgentModelClient } from '../../src/lib/server/model-provider';
import { uploadReferences, type GenerationStatus, type StillRequest } from '../../src/lib/server/higgsfield';
import { addPrepEntry, setPrepWorkflow, useCurrentAsSource, setSheetInputs, editPrompt, setPrepVersionRemoved } from '../../src/lib/server/prep';
import { characterSheetInputsSchema, fillCharacterSheet } from '../../src/lib/domain/character-sheet';
import { RETIRED_IMAGE_MODELS } from '../../src/lib/domain/image-models';
import { addSource, aspectOf, attachOutside, usePrepVersion, draftSpec, readPrep, removeSource, prepQc, prepUnsent, prepView, sendLandedSheet, quotePrep, saveSpec, sendPrep, setBodySource, setImageModel, settlePrep, writePrompt, type PrepDeps } from '../../src/lib/server/prep';
import { testStudio } from '../helpers/media-copy';
import { projectPathOfFile } from '../../src/lib/server/project-media';

/** A file prep.json names, read wherever its bytes are (#124: the studio store; nothing under files/). */
const bytesOf = async (deps: PrepDeps, projectId: string, file: string) => { const bytes = await deps.media.bytes(projectId, projectPathOfFile(deps.projectRoot, projectId, file) ?? file); return bytes && Buffer.from(bytes); };

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const SPEC = { name: 'x', kind: 'character', template: 'T1', identity: { sex: 'female', age: 19, height_cm: 168, build: 'slim', face: 'pale, watchful', eyes: 'amber-gold eyes', hair: 'dark bob', marks: 'cross choker' } };
/** The hand-off line the app builds for that spec (the prompt must end with it). */
const HAND_OFF = handOffLine(referenceSpecSchema.parse({ ...SPEC, name: 'Mara Voss' }));
const PROMPT = 'Create a photorealistic character key art plate: ONE character, Mara Voss, shown in three panels on a near-white seamless studio backdrop. PANEL LEFT: tight close-up of the head and upper shoulders, straight-on, face square to the camera, looking directly into the lens. PANEL CENTRE: front at full-person scale, head omitted above the collarbones, empty background above the shoulders. She is 168 cm tall.\nGRADE: full natural colour, gently muted, one amber accent.\nCAMERA: 100mm, chest height, straight on.\nREALISM: real skin pores, real fabric.\nLOCKS: same person in all three panels.\nAVOID: fangs, leg lengthening, text, watermark.\n' + HAND_OFF;

async function setup() {
	const root = await mkdtemp(join(tmpdir(), 'csp-prep-')); roots.push(root);
	const projectRoot = join(root, 'projects');
	const store = new ProjectStore({ root: projectRoot });
	const gateway = new ProjectCommandGateway(store);
	const series = new SeriesStore(join(root, 'series'));
	const created = await gateway.createProject({ command: 'create_project', title: 'Prep', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	const seriesId = 'ser1';
	const imported = await gateway.importEpisode(created.data.project_id, created.data.version, {
		series: { series_id: seriesId, episode_page_id: 'ep1', episode_number: 1, season: 1, episode_title: 'Pilot', summary: '', twist: '', cliffhanger: '', imported_at: '2026-10-25T00:00:00.000Z', outline: '',
			scenes: [{ page_id: 's1', number: 10, title: 'Dorm', act: 'Act 1', summary: 'Mara writes in her notebook.', story_beats: 'Mara writes.', dialogue: '', timecode: '', location: "Mara's dorm room", characters: ['Mara'], group_id: 'g1', reference_ids: [], story_beat_ids: [], seconds: 0, shot_count: 0 }] },
		groups: [{ group_id: 'g1', name: 'Dorm', created_at: '2026-10-25T00:00:00.000Z' }], cards: [], title: 'Pilot', logline: ''
	});
	if (!imported.ok) throw new Error(imported.error.message);
	await series.write({ schema_version: 1, series_id: seriesId, title: 'Blood Rush', notion_root_id: 'root', sources: { episodes: null, scenes: null, shots: null },
		checks: { episodes: { ok: true, missing: [], wrongType: [], optionalMissing: [] }, scenes: { ok: true, missing: [], wrongType: [], optionalMissing: [] }, shots: { ok: true, missing: [], wrongType: [], optionalMissing: [] } },
		story: { page_id: 'story', title: 'Story', text: 'Look: anamorphic lens, light haze.' }, episodes: [], runtime_min: 10, episode_projects: { ep1: created.data.project_id },
		references: { database: null, source: null, check: null, items: [{ page_id: 'r-mara', name: 'Mara Voss', kind: 'Character', role: 'a freshman', handles: ['@Mara'], file_name: 'Mara_Voss.png', name_on_sheet: true, scene_ids: ['s1'] }] },
		checked_at: '2026-10-25T00:00:00.000Z', created_at: '2026-10-25T00:00:00.000Z' } as never);
	const asks: string[] = [];
	let status: GenerationStatus = 'queued';
	const submitted: StillRequest[] = [];
	const estimated: StillRequest[] = [];
	const agent: AgentModelClient = { choice: { provider: 'kimi', model: 'k3' } as never, generate: async ({ prompt }) => { asks.push(prompt); return prompt.includes('THE FACTS (what the pictures cannot say)') ? JSON.stringify({ prompt: PROMPT }) : JSON.stringify(SPEC); } };
	const deps: PrepDeps = {
		store, gateway, projectRoot, ...testStudio(projectRoot), series, references: null, notion: null,
		images: { estimate: async (request) => { estimated.push(request); return { credits: 2.75 }; }, submit: async (request) => { submitted.push(request); return { job_id: 'job-ref-1' }; }, status: async () => ({ status, url: status === 'completed' ? 'https://files.test/ref.png' : undefined }) },
		download: async () => new Uint8Array([137, 80, 78, 71]), agent: async () => agent,
		stamp: async (file, _name, out) => { await copyFile(file, out).catch(async () => { const { mkdir } = await import('node:fs/promises'); await mkdir(join(out, '..'), { recursive: true }); await copyFile(file, out); }); return out; }
	};
	return { deps, projectId: created.data.project_id, asks, submitted, estimated, setStatus: (next: GenerationStatus) => { status = next; } };
}

test('Prep look 4: a version added from the open reference waits beside the others until "Use this"', async () => {
	const { deps } = await setup();
	const created = await deps.gateway.createProject({ command: 'create_project', title: 'Local trailer', brief: '', creative_focus: 'full room', created_by: 'test' });
	if (!created.ok) throw new Error(created.error.message);
	const project = created.data;
	await addPrepEntry(deps, project.project_id, 'location', 'Campus gym');
	const first = await attachOutside(deps, project, 'location:Campus gym', { file_name: 'Gym - master.webp', bytes: new Uint8Array([1, 2, 3]) });
	if (!first.ok) throw new Error(first.message);
	const inUse = first.prep.entries['location:Campus gym'].result!.file;
	const kept = await attachOutside(deps, project, 'location:Campus gym', { file_name: 'Gym - night.jpg', bytes: new Uint8Array([4, 5, 6]), use: false });
	if (!kept.ok) throw new Error(kept.message);
	expect(kept.prep.entries['location:Campus gym'].result!.file).toBe(inUse);
	const view = await prepView(deps, project);
	if (!view.ok) throw new Error(view.message);
	const gym = view.items.find(item => item.entry.key === 'location:Campus gym')!;
	expect(gym.versions).toHaveLength(2);
	expect(gym.versions.find(version => version.name === 'Gym - night.jpg')!.current).toBeFalse();
});

test('local location attachments retain every named image without the series stamping gate', async () => {
	const { deps } = await setup();
	const created = await deps.gateway.createProject({ command: 'create_project', title: 'Local trailer', brief: '', creative_focus: 'full room', created_by: 'test' });
	if (!created.ok) throw new Error(created.error.message);
	const project = created.data;
	await addPrepEntry(deps, project.project_id, 'location', 'Campus gym');
	deps.stamp = async () => { throw new Error('Legacy 2K stamp must not run for local attachments'); };
	const images = [{ file_name: 'Gym - master.webp', bytes: new Uint8Array([1, 2, 3]) }, { file_name: 'Gym - reverse.jpg', bytes: new Uint8Array([4, 5, 6]) }];
	for (const image of images) {
		const uploaded = await attachOutside(deps, project, 'location:Campus gym', image);
		if (!uploaded.ok) throw new Error(uploaded.message);
		expect(await bytesOf(deps, project.project_id, uploaded.prep.entries['location:Campus gym'].result!.file)).toEqual(Buffer.from(image.bytes));
	}
	const view = await prepView(deps, project);
	if (!view.ok) throw new Error(view.message);
	const gym = view.items.find(item => item.entry.key === 'location:Campus gym')!;
	expect(gym.versions).toHaveLength(2);
	expect(new Set(gym.versions.map(version => version.id)).size).toBe(2);
	expect(gym.versions.map(version => version.name).sort()).toEqual(images.map(image => image.file_name).sort());
	const master = gym.versions.find(version => version.name === images[0].file_name)!;
	const selected = await usePrepVersion(deps, project, gym.entry.key, master.id);
	if (!selected.ok) throw new Error(selected.message);
	expect(selected.prep.entries[gym.entry.key].result!.file).toEndWith('.webp');
	expect(await bytesOf(deps, project.project_id, selected.prep.entries[gym.entry.key].result!.file)).toEqual(Buffer.from(images[0].bytes));
	const removed = await setPrepVersionRemoved(deps, project, gym.entry.key, master.id, true);
	if (!removed.ok) throw new Error(removed.message);
	expect(removed.prep.entries[gym.entry.key].result).toBeNull();
	expect(await bytesOf(deps, project.project_id, selected.prep.entries[gym.entry.key].result!.file)).not.toBeNull();
	expect((await readPrep(deps.projectRoot, project.project_id)).entries[gym.entry.key].removed_versions).toContain(master.id);
	const afterRemoval = await prepView(deps, project);
	if (!afterRemoval.ok) throw new Error(afterRemoval.message);
	expect(afterRemoval.items.find(item => item.entry.key === gym.entry.key)!.versions.filter(version => !version.removed)).toHaveLength(1);
	expect((await usePrepVersion(deps, project, gym.entry.key, master.id)).ok).toBeFalse();
	await addPrepEntry(deps, project.project_id, 'location', 'Other room');
	expect((await setPrepVersionRemoved(deps, project, 'location:Other room', master.id, true)).ok).toBeFalse();
	const restored = await setPrepVersionRemoved(deps, project, gym.entry.key, master.id, false);
	if (!restored.ok) throw new Error(restored.message);
	expect(restored.prep.entries[gym.entry.key].removed_versions).not.toContain(master.id);
	expect((await usePrepVersion(deps, project, gym.entry.key, master.id)).ok).toBeTrue();
});

test('source uploads and landed sheets automatically prepare variants, retaining original bytes', async () => {
	const { deps } = await setup();
	const made = await deps.gateway.createProject({ command: 'create_project', title: 'Thumbnail import', brief: '', creative_focus: 'full room', created_by: 'test' });
	if (!made.ok) throw new Error(made.error.message);
	await addPrepEntry(deps, made.data.project_id, 'character', 'Mara');
	const prepared: string[] = [];
	deps.prepareReference = async (file) => { prepared.push(file); expect(await readFile(file, 'utf8')).toBe('source pixels'); };
	const input = { file_name: 'Mara.png', bytes: new TextEncoder().encode('source pixels') };
	expect((await addSource(deps, made.data.project_id, 'character:Mara', input)).ok).toBe(true);
	expect((await attachOutside(deps, made.data, 'character:Mara', input)).ok).toBe(true);
	expect(prepared).toHaveLength(3); // source, landed sheet, saved version
});

test('a standalone trailer derives required identities and reuses a show image without modifying its source', async () => {
	const { deps, projectId } = await setup();
	const source = (await deps.store.readProject(projectId))!;
	const attached = await attachOutside(deps, source, 'r-mara', { file_name: 'mara.png', bytes: new Uint8Array([1,2,3]) });
	if (!attached.ok) throw new Error(attached.message);
	await saveSpec(deps, source, 'r-mara', { spec: referenceSpecSchema.parse({ ...SPEC, notes: 'Existing reviewed character facts.' }), approve: false });
	const before = JSON.stringify(await readPrep(deps.projectRoot, projectId));
	const created = await deps.gateway.createProject({command:'create_project',title:'Trailer',brief:'',creative_focus:'full room',created_by:'test'});
	if (!created.ok) throw new Error(created.error.message);
	const saved = await deps.gateway.saveProduction({command:'save_production',project_id:created.data.project_id,expected_version:created.data.version,production:{...created.data.production,story_plan:{title:'Trailer',prep_source_project_id:projectId,sections:[{id:'act',title:'Act 1',summary:'',moments:[{id:'moment',title:'Tears',beat:'Mara notices the tears.',duration_s:8,characters:['Mara Voss'],location:'Dorm',approved:false,shots:[]}]}]}}});
	if (!saved.ok) throw new Error(saved.error.message);
	const trailer = saved.data;
	const view = await prepView(deps, trailer);
	if (!view.ok) throw new Error(view.message);
	expect(view.items.find(item => item.entry.key === 'r-mara')?.current).not.toBeNull();
	expect(view.items.find(item => item.entry.key === 'r-mara')?.state.spec?.notes).toBe('Existing reviewed character facts.');
	expect(view.items[0].state.workflow?.builder).toBe('castkit-v1');
	const reused = await useCurrentAsSource(deps, trailer, 'r-mara');
	if (!reused.ok) throw new Error(reused.message);
	expect(reused.prep.entries['r-mara'].sources).toHaveLength(1);
	expect(JSON.stringify(await readPrep(deps.projectRoot, projectId))).toBe(before);
	await addPrepEntry(deps, trailer.project_id, 'character', 'Bryson Vane');
	const updated = await prepView(deps, trailer);
	if (!updated.ok) throw new Error(updated.message);
	expect(updated.items.some(item => item.entry.name === 'Bryson Vane')).toBeTrue();
	const confirmed = await setPrepWorkflow(deps, trailer, 'r-mara', {stage:'sheet',confirm:true});
	expect(confirmed.ok).toBeFalse();
	await saveSpec(deps, trailer, 'r-mara', {spec:referenceSpecSchema.parse({...SPEC,name:'Mara Voss'}),approve:false});
	const ready = await setPrepWorkflow(deps, trailer, 'r-mara', {stage:'face_lock',confirm:true});
	if (!ready.ok) throw new Error(ready.message);
	expect(ready.prep.entries['r-mara'].workflow?.confirmed).toBeTrue();
	let selectedSkill = '';
	deps.agent = async () => ({choice:{provider:'kimi',model:'k3'} as never,generate:async ({system}) => { selectedSkill = system; return JSON.stringify({prompt:'Photoreal face lock on a flat 18% neutral gray field with shadowless lighting. Preserve the supplied face identity, skin texture and expression at a straight-on camera angle.'}); }});
	const written = await writePrompt(deps,trailer,'r-mara');
	if (!written.ok) throw new Error(written.message);
	expect(selectedSkill).toContain('castkit-v1');
	expect(written.prep.entries['r-mara'].prompt).toContain('face lock');
	const quoted = await quotePrep(deps,trailer,'r-mara');
	if (!quoted.ok) throw new Error(quoted.message);
	expect((await readPrep(deps.projectRoot,trailer.project_id)).entries['r-mara'].workflow?.confirmed).toBeTrue();
	const changed = await addSource(deps, trailer.project_id, 'r-mara', {file_name:'new.png',bytes:new Uint8Array([5,6,7])});
	if (!changed.ok) throw new Error(changed.message);
	expect(changed.prep.entries['r-mara'].workflow?.confirmed).toBeFalse();
	const afterImageSwap = await prepView(deps, trailer);
	if (!afterImageSwap.ok) throw new Error(afterImageSwap.message);
	expect(afterImageSwap.items.find(item => item.entry.key === 'r-mara')?.state.spec?.name).toBe('Mara Voss');
	expect(JSON.stringify(await readPrep(deps.projectRoot, projectId))).toBe(before);
});

test('empty location facts are rejected and previous notes remain saved', async () => {
	const { deps, projectId } = await setup();
	const project = (await deps.store.readProject(projectId))!;
	await addPrepEntry(deps, projectId, 'location', 'Roof');
	const key = 'location:Roof';
	await saveSpec(deps, project, key, { spec: referenceSpecSchema.parse({ name: 'Roof', kind: 'location', template: 'W3', notes: 'Keep the known roof facts.' }), approve: false });
	let calls = 0;
	deps.agent = async () => ({ choice: { provider: 'kimi', model: 'test' } as never, generate: async () => { calls++; return JSON.stringify({ name: 'Roof', kind: 'location', template: 'W3', notes: '' }); } });
	await expect(draftSpec(deps, project, key)).rejects.toThrow('non-empty');
	expect(calls).toBe(2);
	expect((await readPrep(deps.projectRoot, projectId)).entries[key].spec?.notes).toBe('Keep the known roof facts.');
});

test('fixed sheets need no Agent and preserve reference roles; rewritten prose is blocked before spend', async () => {
	const {deps,projectId,submitted} = await setup();
	const project = (await deps.store.readProject(projectId))!;
	// Upload order deliberately differs from the declared role order.
	await addSource(deps,projectId,'r-mara',{file_name:'outfit.png',bytes:new Uint8Array([1])});
	const attached = await addSource(deps,projectId,'r-mara',{file_name:'scene.png',bytes:new Uint8Array([2])});
	if (!attached.ok) throw new Error(attached.message);
	const [outfit,identity] = attached.prep.entries['r-mara'].sources;
	await setPrepWorkflow(deps,project,'r-mara',{stage:'sheet',approved_source_url:identity.url});
	expect((await setPrepWorkflow(deps,project,'r-mara',{confirm:true})).ok).toBeFalse();
	const inputs = characterSheetInputsSchema.parse({subject:'the foreground woman with the dark bob',direction:'Use the supplied black suit and boots; remove temporary injuries.',wardrobe_source_url:outfit.url,coverage_confirmed:true});
	const saved = await setSheetInputs(deps,project,'r-mara',inputs);
	if (!saved.ok) throw new Error(saved.message);
	deps.agent = async () => { throw new Error('Fixed sheet must not call an Agent'); };
	const confirmed = await setPrepWorkflow(deps,project,'r-mara',{confirm:true});
	if (!confirmed.ok) throw new Error(confirmed.message);
	const first = await writePrompt(deps,project,'r-mara');
	if (!first.ok) throw new Error(first.message);
	const second = await writePrompt(deps,project,'r-mara');
	if (!second.ok) throw new Error(second.message);
	const expected = fillCharacterSheet(await readFile('agent-skills/castkit-v1/references/character-sheet.txt','utf8'),inputs);
	expect(first.prep.entries['r-mara'].prompt).toBe(expected);
	expect(second.prep.entries['r-mara'].prompt).toBe(expected);
	const quote = await quotePrep(deps,project,'r-mara');
	if (!quote.ok) throw new Error(quote.message);
	expect(quote.approval.blocked).toEqual([]);
	expect(quote.approval.references.map(ref=>ref.file)).toEqual([identity.file,outfit.file]);
	await editPrompt(deps,projectId,'r-mara',expected+' Extra improvised prose.');
	const blocked = await quotePrep(deps,project,'r-mara');
	if (!blocked.ok) throw new Error(blocked.message);
	expect(blocked.approval.blocked.join(' ')).toContain('fixed template');
	expect((await sendPrep(deps,project,'r-mara',{approval_key:quote.approval.approval_key,confirmed_credits:2.75})).ok).toBeFalse();
	expect(submitted).toHaveLength(0);
});

describe('references go up before the job (CLI upload fix)', () => {
	test('local files are uploaded with one retry and passed by id; ids pass through', async () => {
		const calls: string[][] = [];
		let failures = 1;
		const run = async (args: string[]) => {
			calls.push(args);
			if (args[0] === 'upload') {
				if (failures-- > 0) throw new Error('SignatureDoesNotMatch');
				return { id: '471f5554-ee1b-4573-ac3e-19157f6c7e3a' };
			}
			return {};
		};
		const ids = await uploadReferences(run, ['C:/refs/kai.png', '11111111-2222-3333-4444-555555555555']);
		expect(ids).toEqual(['471f5554-ee1b-4573-ac3e-19157f6c7e3a', '11111111-2222-3333-4444-555555555555']);
		expect(calls).toEqual([['upload', 'create', 'C:/refs/kai.png'], ['upload', 'create', 'C:/refs/kai.png']]);
		const dead = async () => { throw new Error('SignatureDoesNotMatch'); };
		expect(uploadReferences(dead, ['C:/refs/kai.png'])).rejects.toThrow('Uploading a reference failed');
	});
});

describe('Prep end to end against fakes (V1S-374)', () => {
	test('saved alternatives remain available and switching versions refreshes the displayed URL', async () => {
		const { deps, projectId } = await setup();
		const project = async () => (await deps.store.readProject(projectId))!;
		const attached = await attachOutside(deps, await project(), 'r-mara', { file_name: 'mara.png', bytes: new Uint8Array([1, 2, 3]) });
		if (!attached.ok) throw new Error(attached.message);
		const original = attached.prep.entries['r-mara'].result!;
		await deps.media.put(projectId, 'prep/made/Mara_Voss_sheet-previous.png', new Uint8Array([4, 5, 6]));
		const before = await prepView(deps, await project());
		if (!before.ok) throw new Error(before.message);
		expect(before.items[0].versions).toHaveLength(2);
		expect(before.items[0].state.result?.url).toContain('?v=');
		expect(before.items[0].versions.filter((version) => version.current)).toHaveLength(1);
		expect((await usePrepVersion(deps, await project(), 'r-mara', '../prep.json')).ok).toBeFalse();
		expect((await usePrepVersion(deps, await project(), 'r-mara', 'Another_sheet-previous.png')).ok).toBeFalse();
		const restored = await usePrepVersion(deps, await project(), 'r-mara', 'Mara_Voss_sheet-previous.png');
		if (!restored.ok) throw new Error(restored.message);
		const after = await prepView(deps, await project());
		if (!after.ok) throw new Error(after.message);
		expect(after.items[0].state.result?.url).not.toBe(before.items[0].state.result?.url);
		expect(await bytesOf(deps, projectId, restored.prep.entries['r-mara'].result!.file)).toEqual(Buffer.from([4, 5, 6]));
		expect(await bytesOf(deps, projectId, original.source_file!)).toEqual(Buffer.from([1, 2, 3]));
		expect(after.items[0].versions.find((version) => version.current)?.id).toBe('Mara_Voss_sheet-previous.png');
	});
	test('a reference renamed in Notion keeps its saved versions, and its next sheet carries the new name', async () => {
		const { deps, projectId } = await setup();
		const project = async () => (await deps.store.readProject(projectId))!;
		const attached = await attachOutside(deps, await project(), 'r-mara', { file_name: 'mara.png', bytes: new Uint8Array([1, 2, 3]) });
		if (!attached.ok) throw new Error(attached.message);
		await deps.media.put(projectId, 'prep/made/Mara_Voss_sheet-previous.png', new Uint8Array([4, 5, 6]));
		const record = (await deps.series.read('ser1'))!;
		await deps.series.write({ ...record, references: { ...record.references!, items: record.references!.items.map((item) => ({ ...item, name: 'Mara Quinn' })) } });
		const renamed = await prepView(deps, await project());
		if (!renamed.ok) throw new Error(renamed.message);
		expect(renamed.items[0].entry.name).toBe('Mara Quinn');
		expect(renamed.items[0].versions.map((version) => version.id).toSorted()).toEqual([basename(attached.prep.entries['r-mara'].result!.source_file!), 'Mara_Voss_sheet-previous.png'].toSorted());
		// Switching to an older version still lists every version, and the sheet is stamped with the new name.
		const restored = await usePrepVersion(deps, await project(), 'r-mara', 'Mara_Voss_sheet-previous.png');
		if (!restored.ok) throw new Error(restored.message);
		expect(basename(restored.prep.entries['r-mara'].result!.file)).toBe('Mara_Quinn_sheet.png');
		const after = await prepView(deps, await project());
		if (!after.ok) throw new Error(after.message);
		expect(after.items[0].versions).toHaveLength(2);
	});
	test.each(['nano_banana_pro', 'gpt_image_2_6'] as const)('%s selection persists, prices and sends the selected model, and rejects a stale approval', async (model) => {
		const { deps, projectId, submitted, estimated } = await setup();
		const project = async () => (await deps.store.readProject(projectId))!;
		await draftSpec(deps, await project(), 'r-mara');
		await writePrompt(deps, await project(), 'r-mara');
		// Start from the other model, so the change makes the earlier approval stale.
		await setImageModel(deps, await project(), 'r-mara', model === 'gpt_image_2_6' ? 'nano_banana_pro' : 'gpt_image_2_6');
		const before = await quotePrep(deps, await project(), 'r-mara');
		if (!before.ok) throw new Error(before.message);
		const changed = await setImageModel(deps, await project(), 'r-mara', model);
		if (!changed.ok) throw new Error(changed.message);
		expect(changed.prep.entries['r-mara'].prompt).toBe(PROMPT);
		const view = await prepView(deps, await project());
		if (!view.ok) throw new Error(view.message);
		expect(view.items[0].state.image_model).toBe(model);
		const stale = await sendPrep(deps, await project(), 'r-mara', { approval_key: before.approval.approval_key, confirmed_credits: 2.75 });
		expect(stale.ok).toBeFalse();
		expect(submitted).toHaveLength(0);
		const after = await quotePrep(deps, await project(), 'r-mara');
		if (!after.ok) throw new Error(after.message);
		expect(after.approval.model).toBe(model === 'gpt_image_2_6' ? 'ChatGPT Image 2.6 Sunburst' : 'Nano Banana Pro');
		expect(after.approval.aspect_ratio).toBe('16:9');
		expect(estimated.at(-1)?.model).toBe(model);
		expect(estimated.at(-1)?.aspect_ratio).toBe('16:9');
		const sent = await sendPrep(deps, await project(), 'r-mara', { approval_key: after.approval.approval_key, confirmed_credits: 2.75 });
		expect(sent.ok).toBeTrue();
		expect(submitted[0].model).toBe(model);
		expect(submitted[0].aspect_ratio).toBe('16:9');
		expect((await project()).production.still_sends?.[0].model).toBe(model);
		expect((await setImageModel(deps, await project(), 'r-mara', Object.keys(RETIRED_IMAGE_MODELS)[0] as never)).ok).toBeFalse();
	});
	test('an explicit original body omits physique facts and blocks their reintroduction, while portraits keep the design path', async () => {
		const { deps, projectId, asks } = await setup();
		const project = async () => (await deps.store.readProject(projectId))!;
		await draftSpec(deps, await project(), 'r-mara');
		const added = await addSource(deps, projectId, 'r-mara', { file_name: 'original.png', bytes: new Uint8Array([1, 2, 3]) });
		if (!added.ok) throw new Error(added.message);
		const url = added.prep.entries['r-mara'].sources[0].url;
		// Attaching an image does not claim that a portrait supplies a body.
		expect(added.prep.entries['r-mara'].body_source_url).toBeNull();
		expect((await setBodySource(deps, projectId, 'r-mara', '/some-other-source')).ok).toBeFalse();
		await setBodySource(deps, projectId, 'r-mara', url);
		const spec = referenceSpecSchema.parse({ ...SPEC, name: 'Mara Voss' });
		const handoff = handOffLine(spec, true);
		const corrected = PROMPT.replace(' She is 168 cm tall.', '').replace(HAND_OFF, handoff) + '\nImage 1 controls the body. Match the body shape and proportions exactly like image 1.';
		deps.agent = async () => ({ choice: { provider: 'kimi', model: 'k3' } as never, generate: async ({ prompt }) => { asks.push(prompt); return JSON.stringify({ prompt: corrected }); } });
		await saveSpec(deps, await project(), 'r-mara', { spec: { ...spec, identity: { ...spec.identity!, height_cm: null, build: '' } }, approve: false });
		const written = await writePrompt(deps, await project(), 'r-mara');
		expect(written.ok).toBeTrue();
		expect(asks.at(-1)).not.toContain('168 cm');
		expect(asks.at(-1)).not.toContain('slim');
		expect(asks.at(-1)).toContain('image 1 is the sole body baseline');
		expect(asks.at(-1)).toContain('without enlarging the body or moving it upward');
		expect(asks.at(-1)).toContain('Leave empty background above the shoulders');
		const view = await prepView(deps, await project());
		if (!view.ok) throw new Error(view.message);
		expect(prepQc(corrected, view.items[0])).toEqual([]);
		for (const description of ['168 cm', 'slim', 'tall', 'skinny', 'athletic']) expect(prepQc(corrected + '\nSUBJECT: ' + description, view.items[0]).join(' ')).toContain('remove height, build and figure');
		const quoted = await quotePrep(deps, await project(), 'r-mara');
		expect(quoted.ok && quoted.approval.blocked).toEqual([]);
		await removeSource(deps, projectId, 'r-mara', url);
		const removed = await prepView(deps, await project());
		expect(removed.ok && removed.items[0].state.body_source_url).toBeNull();
		expect(removed.ok && removed.items[0].state.prompt).toBeNull();
	});

	test('facts → prompt in one pass → approval card → make → stamped sheet', async () => {
		const { deps, projectId, asks, submitted, setStatus } = await setup();
		const project = async () => (await deps.store.readProject(projectId))!;
		const listed = await prepView(deps, await project());
		if (!listed.ok) throw new Error(listed.message);
		expect(listed.items.map((item) => [item.entry.name, item.entry.reference_page_id, item.template])).toEqual([['Mara Voss', 'r-mara', 'T1'], ["Mara's dorm room", null, 'W3']]);

		// No prompt before the facts exist.
		expect((await writePrompt(deps, await project(), 'r-mara')).ok).toBeFalse();
		// The Agent drafts the facts only (never a description of the pictures); the exact name and template are the app's.
		const drafted = await draftSpec(deps, await project(), 'r-mara');
		if (!drafted.ok) throw new Error(drafted.message);
		expect([drafted.spec.name, drafted.spec.kind, drafted.spec.template, drafted.spec.description, drafted.spec.must_hold]).toEqual(['Mara Voss', 'character', 'T1', '', []]);
		expect(asks[0]).toContain('Draft the FACTS');
		// A character missing age or height cannot be written.
		await saveSpec(deps, await project(), 'r-mara', { spec: { ...drafted.spec, identity: { ...drafted.spec.identity!, height_cm: null } }, approve: false });
		const gap = await writePrompt(deps, await project(), 'r-mara');
		expect(gap.ok === false && gap.message).toContain('height (cm)');
		// No spec approval: the facts complete, the prompt is written in one pass, the price card is the approval.
		await saveSpec(deps, await project(), 'r-mara', { spec: drafted.spec, approve: false });
		const written = await writePrompt(deps, await project(), 'r-mara');
		if (!written.ok) throw new Error(written.message);
		expect(asks.at(-1)).toContain('straight-on face close-up');
		expect(asks.at(-1)).toContain('IDENTITY: female, 19, 168 cm, slim');

		const quoted = await quotePrep(deps, await project(), 'r-mara');
		if (!quoted.ok) throw new Error(quoted.message);
		expect([quoted.approval.blocked, quoted.approval.credits, quoted.approval.aspect_ratio]).toEqual([[], 2.75, '16:9']);
		const sent = await sendPrep(deps, await project(), 'r-mara', { approval_key: quoted.approval.approval_key, confirmed_credits: 2.75 });
		if (!sent.ok) throw new Error(sent.message);
		expect(submitted[0]).toEqual({ prompt: PROMPT, references: [], aspect_ratio: '16:9', model: 'gpt_image_2_6' });
		expect((await project()).production.still_sends?.map((s) => [s.purpose, s.credits])).toEqual([['reference', 2.75]]);

		expect(await settlePrep(deps, await project(), 'r-mara')).toEqual({ ok: true, pending: true });
		setStatus('completed');
		const settled = await settlePrep(deps, await project(), 'r-mara');
		if (!settled.ok || settled.pending) throw new Error('not settled');
		const result = settled.prep.entries['r-mara'].result!;
		expect(result.url).toBe(`/api/projects/${projectId}/files/prep/references/Mara_Voss_sheet.png`);
		expect(result.note).toContain('Review Room is not configured');
		expect(await bytesOf(deps, projectId, result.file)).toEqual(Buffer.from([137, 80, 78, 71]));
	});

	test('a source image switches the template to T5a, keeps the spec, and must be named in the prompt', async () => {
		const { deps, projectId } = await setup();
		const project = async () => (await deps.store.readProject(projectId))!;
		await draftSpec(deps, await project(), 'r-mara');
		const added = await addSource(deps, projectId, 'r-mara', { file_name: 'old-sheet.png', bytes: new Uint8Array([1, 2, 3]) });
		if (!added.ok) throw new Error(added.message);
		// The spec stays when images change (Redraft gives a fresh one); only the prompt is rewritten.
		expect(added.prep.entries['r-mara'].spec).not.toBeNull();
		expect(added.prep.entries['r-mara'].prompt).toBeNull();
		const listed = await prepView(deps, await project());
		const view = listed.ok ? listed.items[0] : null;
		expect(view?.template).toBe('T5a');
		expect(prepQc(PROMPT, view!).join(' ')).toContain('never names "image 1"');
		expect(prepQc(PROMPT.replace('Mara Voss', 'Mara'), view!).join(' ')).toContain('exact name');
		expect(prepQc(PROMPT.replace(/\nAVOID:[^\n]*/, ''), view!).join(' ')).toContain('The AVOID section is missing');
		expect(prepQc(PROMPT.replace('full natural colour', 'desaturated near-monochrome'), view!).join(' ')).toContain('full natural colour');
		expect(prepQc(PROMPT.replace('fangs, ', ''), view!).join(' ')).toContain('Fangs must be listed under AVOID');
		expect(prepQc(PROMPT.replace(' She is 168 cm tall.', '').replace(HAND_OFF, ''), view!).join(' ')).toContain('true height');
		expect(prepQc(PROMPT.replace('168 cm tall', '168 cm (5\'6") tall'), view!).join(' ')).toContain('cm only');
		expect(prepQc(PROMPT.replace('168 cm tall', '1.68 m tall'), view!).join(' ')).toContain('cm only');
		expect(prepQc(PROMPT.replace('collarbones', 'chin'), view!).join(' ')).toContain('collarbones');
		expect(prepQc(PROMPT.replace(HAND_OFF, ''), view!).join(' ')).toContain('CHARACTER hand-off line');
		expect(prepQc(PROMPT.replace('near-white seamless studio backdrop', 'rainy street at night'), view!).join(' ')).toContain('near-white seamless studio backdrop');
		// Two sources: only one is attached to the render (one reference beats several, V1S-522), so the prompt names image 1 only.
		const second = await addSource(deps, projectId, 'r-mara', { file_name: 'body.png', bytes: new Uint8Array([4, 5, 6]) });
		if (!second.ok) throw new Error(second.message);
		const two = await prepView(deps, await project());
		const twoView = two.ok ? two.items[0] : null;
		expect(prepQc(PROMPT.replace('Create a', 'Using image 1, create a'), twoView!)).toEqual([]);
		await removeSource(deps, projectId, 'r-mara', second.prep.entries['r-mara'].sources[1].url);
		// Removing the source takes it (and its copy) off the entry and back to T1, spec cleared.
		const removed = await removeSource(deps, projectId, 'r-mara', added.prep.entries['r-mara'].sources[0].url);
		if (!removed.ok) throw new Error(removed.message);
		expect(removed.prep.entries['r-mara'].sources).toEqual([]);
		expect(existsSync(added.prep.entries['r-mara'].sources[0].file)).toBeFalse();
		expect((await removeSource(deps, projectId, 'r-mara', 'nope')).ok).toBeFalse();
		expect(prepQc(`${PROMPT} image 1 neon glow`, view!).join(' ')).toContain('"neon"');
		// The skill's SETTINGS line names the canvas; without one the kind's default applies.
		// Character sheets are always 16:9 (the drawer's headshot frame); other kinds take the skill's SETTINGS aspect.
		expect(aspectOf(`${PROMPT}\nSETTINGS: ChatGPT Image 2.6, 3:2 landscape, high quality.`, 'character')).toBe('16:9');
		expect(aspectOf('SETTINGS: ChatGPT Image 2.6, 3:2 landscape.', 'location')).toBe('3:2');
		expect(aspectOf(PROMPT, 'character')).toBe('16:9');
	});
	test('prep.json stores paths relative to the project, and a project made on another machine still finds its files', async () => {
		const { deps, projectId } = await setup();
		const attached = await attachOutside(deps, (await deps.store.readProject(projectId))!, 'r-mara', { file_name: 'mara.png', bytes: new Uint8Array([1, 2, 3]) });
		if (!attached.ok) throw new Error(attached.message);
		const local = attached.prep.entries['r-mara'].result!.source_file!;
		const stored = JSON.parse(await readFile(join(deps.projectRoot, projectId, 'prep.json'), 'utf8'));
		const relative = stored.entries['r-mara'].result.source_file;
		expect(relative.startsWith('files/prep/made/')).toBeTrue();
		// #124: the name stays, the bytes are in the studio store.
		expect(await bytesOf(deps, projectId, local)).toEqual(Buffer.from([1, 2, 3]));
		// A prep.json written on the Windows desktop before paths were relative.
		stored.entries['r-mara'].result.source_file = `C:\\Users\\Gordo\\data\\projects\\${projectId}\\${relative.split('/').join('\\')}`;
		await writeFile(join(deps.projectRoot, projectId, 'prep.json'), JSON.stringify(stored), 'utf8');
		expect((await readPrep(deps.projectRoot, projectId)).entries['r-mara'].result!.source_file).toBe(local);
	});
});

test('a project with no story beats lists every reference of its reference project, read in place', async () => {
	const { deps, projectId } = await setup();
	await addPrepEntry(deps, projectId, 'location', 'Video Haven');
	const source = (await deps.store.readProject(projectId))!;
	const own = await prepView(deps, source);
	if (!own.ok) throw new Error(own.message);
	const before = JSON.stringify(await readPrep(deps.projectRoot, projectId));
	const created = await deps.gateway.createProject({command:'create_project',title:'Teaser',brief:'',creative_focus:'full room',created_by:'test'});
	if (!created.ok) throw new Error(created.error.message);
	const saved = await deps.gateway.saveProduction({command:'save_production',project_id:created.data.project_id,expected_version:created.data.version,production:{...created.data.production,story_plan:{title:'Teaser',prep_source_project_id:projectId,sections:[{id:'act',title:'Act 1',summary:'',scenes:[{id:'s1',title:'The drop'}],moments:[]}]}}});
	if (!saved.ok) throw new Error(saved.error.message);
	const view = await prepView(deps, saved.data);
	if (!view.ok) throw new Error(view.message);
	expect(view.reference_project).toEqual({ project_id: projectId, title: source.title });
	expect(view.items.map(item => item.entry.key).toSorted()).toEqual(own.items.map(item => item.entry.key).toSorted());
	expect(view.items.some(item => item.entry.name === 'Video Haven')).toBeTrue();
	expect(JSON.stringify(await readPrep(deps.projectRoot, projectId))).toBe(before);
	expect((await readPrep(deps.projectRoot, saved.data.project_id)).entries).toEqual({});
});

describe('Drift 07: a Prep sheet larger than 2K (V1S-509)', () => {
	test('goes to Review Room as its 2K and the full-size file it was made from is kept as the source image', async () => {
		const { deps, projectId } = await setup();
		const record = (await deps.series.read('ser1'))!;
		await deps.series.write({ ...record, show_code: 'BLR', review_room: { project_id: 'rr', folders: { 'refs:characters': 'f-chr' }, synced_at: null } } as never);
		const sent: Uint8Array[] = [];
		const client = {
			beginUpload: async () => ({ sessionId: 's', url: 'u', posterUrl: 'p', assetId: 'a1' }),
			putSigned: async (url: string, bytes: Uint8Array) => { if (url === 'u') sent.push(bytes); },
			completeUpload: async () => ({ assetId: 'a1', jobId: 'j' }), setVersionOriginalFilename: async () => ({}), putMetadata: async () => {}, setCurrentVersion: async () => {},
			changes: async () => ({ cursor: '1', assets: [], versions: [{ versionId: 'v1', assetId: 'a1', version: 1, isCurrent: true, processingState: 'ready', mimeType: 'image/png', createdAt: 1 }], removedAssets: [] })
		} as never;
		const root = join(deps.projectRoot, '..');
		// Fake scaler and probe: the saved version (a working copy under its own name) is 4K, everything scaled is 2K.
		const normalizeSheet = async (_input: string, output: string) => { await writeFile(output, '2K PNG'); return output; };
		const probe = async (file: string) => (basename(file).includes('-outside-') ? { width: 4096, height: 2304 } : { width: 2048, height: 1152 }) as never;
		deps.normalizeSheet = normalizeSheet;
		deps.references = { client, store: deps.series, cacheDir: join(root, 'cache'), sourceDir: join(root, 'sources'), probe, poster: async (_input, output) => { await writeFile(output, 'jpg'); }, normalizeSheet };
		const project = (await deps.store.readProject(projectId))!;
		const attached = await attachOutside(deps, project, 'r-mara', { file_name: 'mara-4k.png', bytes: new Uint8Array([4, 0, 9, 6]) });
		if (!attached.ok) throw new Error(attached.message);
		expect(attached.prep.entries['r-mara'].result!.uploaded).toBeTrue();
		expect(sent).toEqual([new Uint8Array(Buffer.from('2K PNG'))]);
		const file = (await deps.series.read('ser1'))!.reference_files!['r-mara'];
		expect(file).toMatchObject({ width: 2048, height: 1152 });
		expect(file.source_image).toMatchObject({ file_name: basename(attached.prep.entries['r-mara'].result!.source_file!), width: 4096, height: 2304 });
		expect(new Uint8Array(await readFile(join(root, 'sources', file.source_image!.folder, file.source_image!.file_name)))).toEqual(new Uint8Array([4, 0, 9, 6]));
	});
});

describe('one reference, text-only locations, 2.6 wording (V1S-522)', () => {
	test('a Prep render attaches one reference, the body reference when one is chosen', async () => {
		const { deps, projectId, submitted } = await setup();
		const project = async () => (await deps.store.readProject(projectId))!;
		await draftSpec(deps, await project(), 'r-mara');
		await addSource(deps, projectId, 'r-mara', { file_name: 'face.png', bytes: new Uint8Array([1]) });
		const added = await addSource(deps, projectId, 'r-mara', { file_name: 'body.png', bytes: new Uint8Array([2]) });
		if (!added.ok) throw new Error(added.message);
		const [face, body] = added.prep.entries['r-mara'].sources;
		const named = PROMPT.replace('Create a', 'Image 1 controls the face. Create a');
		deps.agent = async () => ({ choice: { provider: 'kimi', model: 'k3' } as never, generate: async ({ prompt, images }) => { expect(images).toHaveLength(1); expect(prompt).toContain('1 source image is attached'); return JSON.stringify({ prompt: named }); } });
		const written = await writePrompt(deps, await project(), 'r-mara');
		if (!written.ok) throw new Error(written.message);
		const quoted = await quotePrep(deps, await project(), 'r-mara');
		if (!quoted.ok) throw new Error(quoted.message);
		expect(quoted.approval.references.map((ref) => ref.file)).toEqual([face.file]);
		expect(quoted.approval.blocked).toEqual([]);
		const sent = await sendPrep(deps, await project(), 'r-mara', { approval_key: quoted.approval.approval_key, confirmed_credits: 2.75 });
		if (!sent.ok) throw new Error(sent.message);
		expect(submitted[0].references).toEqual([face.file]);
		// A chosen body reference is the one attached instead.
		const prep = await readPrep(deps.projectRoot, projectId);
		await writeFile(join(deps.projectRoot, projectId, 'prep.json'), JSON.stringify({ ...prep, entries: { ...prep.entries, 'r-mara': { ...prep.entries['r-mara'], job: null } } }), 'utf8');
		await setBodySource(deps, projectId, 'r-mara', body.url);
		await editPrompt(deps, projectId, 'r-mara', named);
		const again = await quotePrep(deps, await project(), 'r-mara');
		if (!again.ok) throw new Error(again.message);
		expect(again.approval.references.map((ref) => ref.file)).toEqual([body.file]);
	});

	test('a prompt for 2.6 with high-frequency wording is blocked before spend; Nano Banana Pro is not held to it', async () => {
		const { deps, projectId, asks } = await setup();
		const project = async () => (await deps.store.readProject(projectId))!;
		await draftSpec(deps, await project(), 'r-mara');
		await writePrompt(deps, await project(), 'r-mara');
		expect(asks.at(-1)).toContain('splotchy');
		const listed = await prepView(deps, await project());
		if (!listed.ok) throw new Error(listed.message);
		const view = listed.items[0];
		expect(view.state.image_model).toBe('gpt_image_2_6');
		expect(prepQc(PROMPT, view)).toEqual([]);
		const gritty = PROMPT.replace('REALISM: real skin pores, real fabric.', 'REALISM: razor texture, heavy film grain, micro detail.');
		expect(prepQc(gritty, view).join(' ')).toContain('high-frequency');
		await editPrompt(deps, projectId, 'r-mara', gritty);
		const quoted = await quotePrep(deps, await project(), 'r-mara');
		expect(quoted.ok && quoted.approval.blocked.join(' ')).toContain('high-frequency');
		await setImageModel(deps, await project(), 'r-mara', 'nano_banana_pro');
		const banana = await prepView(deps, await project());
		if (!banana.ok) throw new Error(banana.message);
		expect(prepQc(gritty, banana.items[0])).toEqual([]);
	});

	test('a Scenecraft environment master sends no source images to the render; coverage attaches only the approved master', async () => {
		const { deps } = await setup();
		const created = await deps.gateway.createProject({ command: 'create_project', title: 'Trailer', brief: '', creative_focus: 'full room', created_by: 'test' });
		if (!created.ok) throw new Error(created.error.message);
		const saved = await deps.gateway.saveProduction({ command: 'save_production', project_id: created.data.project_id, expected_version: created.data.version, production: { ...created.data.production, story_plan: { title: 'Trailer', sections: [{ id: 'act', title: 'Act 1', summary: '', moments: [{ id: 'm', title: 'Gym', beat: 'The gym at night.', duration_s: 8, characters: [], location: 'Campus gym', approved: false, shots: [] }] }] } } });
		if (!saved.ok) throw new Error(saved.error.message);
		const trailer = saved.data;
		const listed = await prepView(deps, trailer);
		if (!listed.ok) throw new Error(listed.message);
		const key = listed.items.find((item) => item.entry.kind === 'location')!.entry.key;
		await saveSpec(deps, trailer, key, { spec: referenceSpecSchema.parse({ name: 'Campus gym', kind: 'location', template: 'W3', notes: 'A college gym, bleachers on the left.' }), approve: false });
		await addSource(deps, trailer.project_id, key, { file_name: 'plate-a.png', bytes: new Uint8Array([1]) });
		const added = await addSource(deps, trailer.project_id, key, { file_name: 'plate-b.png', bytes: new Uint8Array([2]) });
		if (!added.ok) throw new Error(added.message);
		const ready = await setPrepWorkflow(deps, trailer, key, { stage: 'environment', confirm: true });
		if (!ready.ok) throw new Error(ready.message);
		const finish = 'A wide view of the college gym, bleachers on the left. Color-negative motion-picture film rendition, heavy fine grain across the entire frame and heaviest in the lifted shadows. Low macro contrast with blacks lifted at every depth; high micro contrast with razor texture in every surface — wood, metal, glass.\nNO ON-SCREEN TEXT: no captions, no logos.';
		let ask = '';
		deps.agent = async () => ({ choice: { provider: 'kimi', model: 'k3' } as never, generate: async ({ prompt }) => { ask = prompt; return JSON.stringify({ prompt: finish }); } });
		const written = await writePrompt(deps, trailer, key);
		if (!written.ok) throw new Error(written.ok === false ? written.message + (written.reasons ?? []).join('; ') : '');
		expect(ask).toContain('splotchy');
		expect(ask).toContain('text only');
		const prompt = written.prep.entries[key].prompt!;
		expect(prompt).not.toMatch(/grain|razor|micro contrast/i);
		const quoted = await quotePrep(deps, trailer, key);
		if (!quoted.ok) throw new Error(quoted.message);
		expect(quoted.approval.references).toEqual([]);
		expect(quoted.approval.blocked).toEqual([]);
		const [, master] = added.prep.entries[key].sources;
		const coverage = await setPrepWorkflow(deps, trailer, key, { stage: 'coverage', approved_source_url: master.url, confirm: true });
		if (!coverage.ok) throw new Error(coverage.message);
		await editPrompt(deps, trailer.project_id, key, 'A reverse angle of the same college gym, from the bleachers toward the doors, the same light and colour as the master.\nNO ON-SCREEN TEXT: none.');
		const angle = await quotePrep(deps, trailer, key);
		if (!angle.ok) throw new Error(angle.message);
		expect(angle.approval.references.map((ref) => ref.file)).toEqual([master.file]);
	});
});

test('#117: a source image goes to the studio store; its working copy is re-made from there when this computer has none', async () => {
	const { deps, projectId } = await setup();
	const { memoryStore } = await import('../helpers/studio-store-fake');
	const memory = memoryStore();
	const { rm: remove, readFile: read } = await import('node:fs/promises');
	const { existsSync } = await import('node:fs');
	const stored = { ...deps, studio: memory.store, testCopy: true };
	const added = await addSource(stored, projectId, 'r-mara', { file_name: 'Mara front.png', bytes: new Uint8Array([9, 8, 7]) });
	if (!added.ok) throw new Error(added.message);
	const source = added.prep.entries['r-mara'].sources[0];
	expect(source.store_key).toMatch(/^tests\/media-uploads\/\d{4}\/\d{2}_\d{2}\/[0-9a-f]{64}\/original\.png$/);
	expect(source.url).toContain('/files/stored/tests/');
	expect(memory.puts).toEqual([source.store_key!]);
	expect(existsSync(join(deps.projectRoot, projectId, 'files'))).toBeFalse();
	// Another machine, or a cleared temp folder: the view re-makes the copy every reader uses.
	await remove(source.file, { force: true });
	const project = (await deps.store.readProject(projectId))!;
	const view = await prepView(stored, project);
	if (!view.ok) throw new Error(view.message);
	const again = view.prep.entries['r-mara'].sources[0];
	expect(new Uint8Array(await read(again.file))).toEqual(new Uint8Array([9, 8, 7]));
});

describe('#120: a trailer reaches its series the way Prep does, so its sheets take the series path', () => {
	async function trailer(seriesId: string | undefined) {
		const { deps, projectId } = await setup();
		const record = (await deps.series.read('ser1'))!;
		await deps.series.write({ ...record, show_code: 'BLR', references: { ...record.references!, source: 'src' }, review_room: { project_id: 'rr', folders: { 'refs:characters': 'f-chr' }, synced_at: null } } as never);
		const calls: string[] = [];
		const client = {
			beginUpload: async (input: { assetCode: string; folderId: string }) => { calls.push(`begin ${input.assetCode} ${input.folderId}`); return { sessionId: 's', url: 'u', posterUrl: 'p', assetId: 'a1' }; },
			putSigned: async () => {}, completeUpload: async () => ({ assetId: 'a1', jobId: 'j' }), setVersionOriginalFilename: async () => ({}), putMetadata: async () => {}, setCurrentVersion: async () => {},
			changes: async () => ({ cursor: '1', assets: [], versions: [{ versionId: 'v1', assetId: 'a1', version: 1, isCurrent: true, processingState: 'ready', mimeType: 'image/png', createdAt: 1 }], removedAssets: [] })
		} as never;
		const root = join(deps.projectRoot, '..');
		deps.references = { client, store: deps.series, cacheDir: join(root, 'cache'), sourceDir: join(root, 'sources'), probe: async () => ({ width: 2048, height: 1152 }) as never, poster: async (_input, output) => { await writeFile(output, 'jpg'); } };
		const stamped: string[] = [];
		const stamp = deps.stamp;
		deps.stamp = async (file, name, out) => { stamped.push(name); return stamp(file, name, out); };
		const notion: string[] = [];
		deps.notion = { updatePage: async (id: string, props: Record<string, unknown>) => { notion.push(`${id} ${Object.keys(props).join(',')}`); } } as never;
		const created = await deps.gateway.createProject({ command: 'create_project', title: 'TR130', brief: '', creative_focus: 'full room', created_by: 'test' });
		if (!created.ok) throw new Error(created.error.message);
		const saved = await deps.gateway.saveProduction({ command: 'save_production', project_id: created.data.project_id, expected_version: created.data.version, production: { ...created.data.production, story_plan: { title: 'Trailer', ...(seriesId ? { source: { series_id: seriesId, title: 'Blood Rush', text: '', imported_at: '2026-11-23T00:00:00.000Z', references: [] } } : {}), sections: [{ id: 'act', title: 'Act 1', summary: '', moments: [{ id: 'moment', title: 'Tears', beat: 'Mara notices the tears.', duration_s: 8, characters: ['Mara Voss'], location: 'Dorm', approved: false, shots: [] }] }] } } });
		if (!saved.ok) throw new Error(saved.error.message);
		return { deps, project: saved.data, calls, stamped, notion, projectId };
	}

	test('a sheet landed in a trailer is stamped and goes to the series _References as the next version, Notion ticked', async () => {
		const { deps, project, calls, stamped, notion } = await trailer('ser1');
		expect(project.series ?? null).toBeNull();
		const landed = await attachOutside(deps, project, 'r-mara', { file_name: 'mara-grey.png', bytes: new Uint8Array([1, 2, 3]) });
		if (!landed.ok) throw new Error(landed.message);
		expect(landed.prep.entries['r-mara'].result).toMatchObject({ uploaded: true });
		expect(stamped).toEqual(['Mara Voss']);
		expect(calls).toEqual(['begin BLR_REF_CHR_MARA_VOSS f-chr']);
		expect(notion).toEqual(['r-mara Name on sheet,File name']);
		expect((await deps.series.read('ser1'))!.reference_files!['r-mara']).toMatchObject({ code: 'BLR_REF_CHR_MARA_VOSS', version: 1 });
	});

	test('a trailer entry with no Notion row still gets the Notion note and uploads nothing', async () => {
		const { deps, project, calls } = await trailer('ser1');
		await addPrepEntry(deps, project.project_id, 'character', 'Bryson Vane');
		const landed = await attachOutside(deps, project, 'character:Bryson Vane', { file_name: 'bryson.png', bytes: new Uint8Array([1]) });
		if (!landed.ok) throw new Error(landed.message);
		expect(landed.prep.entries['character:Bryson Vane'].result).toMatchObject({ uploaded: false });
		expect(landed.prep.entries['character:Bryson Vane'].result!.note).toContain('row to the series\' References in Notion');
		expect(calls).toEqual([]);
	});

	test('a trailer that reaches no series keeps the sheet in its own Prep', async () => {
		const { deps, project, calls } = await trailer(undefined);
		await addPrepEntry(deps, project.project_id, 'character', 'Bryson Vane');
		const landed = await attachOutside(deps, project, 'character:Bryson Vane', { file_name: 'bryson.png', bytes: new Uint8Array([1]) });
		if (!landed.ok) throw new Error(landed.message);
		expect(landed.prep.entries['character:Bryson Vane'].result!.note).toContain('Saved to this project');
		expect(calls).toEqual([]);
	});
});

describe('#125: a landed sheet that never reached Review Room', () => {
	test('is counted, and sending it puts it in Review Room as it is (nothing rendered) and clears the count', async () => {
		const { deps, projectId } = await setup();
		const record = (await deps.series.read('ser1'))!;
		await deps.series.write({ ...record, show_code: 'BLR', review_room: { project_id: 'rr', folders: { 'refs:characters': 'f-chr' }, synced_at: null } } as never);
		const project = (await deps.store.readProject(projectId))!;
		// Review Room is not configured when it lands: the sheet stays in Prep, uploaded: false.
		const normalizeSheet = async (_input: string, output: string) => { await writeFile(output, '2K PNG'); return output; };
		deps.normalizeSheet = normalizeSheet;
		const attached = await attachOutside(deps, project, 'r-mara', { file_name: 'mara.png', bytes: new Uint8Array([1, 2, 3]) });
		if (!attached.ok) throw new Error(attached.message);
		expect(attached.prep.entries['r-mara'].result!.uploaded).toBeFalse();
		const unsent = async () => { const p = (await deps.store.readProject(projectId))!; const view = await prepView(deps, p); if (!view.ok) throw new Error(view.message); return prepUnsent(deps, p, view.items); };
		expect((await unsent()).map((sheet) => `${sheet.name} ${sheet.reason}`)).toEqual(['Mara Voss not_sent']);

		const sent: Uint8Array[] = [];
		const client = {
			beginUpload: async () => ({ sessionId: 's', url: 'u', posterUrl: 'p', assetId: 'a1' }),
			putSigned: async (url: string, bytes: Uint8Array) => { if (url === 'u') sent.push(bytes); },
			completeUpload: async () => ({ assetId: 'a1', jobId: 'j' }), setVersionOriginalFilename: async () => ({}), putMetadata: async () => {}, setCurrentVersion: async () => {},
			changes: async () => ({ cursor: '1', assets: [], versions: [{ versionId: 'v1', assetId: 'a1', version: 1, isCurrent: true, processingState: 'ready', mimeType: 'image/png', createdAt: 1 }], removedAssets: [] })
		} as never;
		const root = join(deps.projectRoot, '..');
		const probe = async () => ({ width: 2048, height: 1152 }) as never;
		deps.references = { client, store: deps.series, cacheDir: join(root, 'cache'), sourceDir: join(root, 'sources'), probe, poster: async (_input, output) => { await writeFile(output, 'jpg'); }, normalizeSheet };
		const done = await sendLandedSheet(deps, (await deps.store.readProject(projectId))!, 'r-mara');
		if (!done.ok) throw new Error(done.message);
		expect(done.prep.entries['r-mara'].result!.uploaded).toBeTrue();
		expect(sent).toEqual([new Uint8Array(Buffer.from('2K PNG'))]);
		expect((await deps.series.read('ser1'))!.reference_files!['r-mara']).toMatchObject({ asset_id: 'a1', version_id: 'v1' });
		expect(await unsent()).toEqual([]);
	});
});
