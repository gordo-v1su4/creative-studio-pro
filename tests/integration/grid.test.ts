import { existsSync } from 'node:fs';
import { memoryStore } from '../helpers/studio-store-fake';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { gridChunks, gridPrompt } from '../../src/lib/domain/grid';
import { quoteGrids, sendGrid, settleGrid, type GridDeps } from '../../src/lib/server/grid';
import type { StoryCard } from '../../src/lib/domain/schemas';
import type { GenerationStatus } from '../../src/lib/server/higgsfield';
import { testStudio } from '../helpers/media-copy';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('grid prompt', () => {
	test('square grids (2x2 up to four shots, else 3x3), spare cells are closer angles; ten shots make two grids', () => {
		const prompt = gridPrompt({ scene: 'P02 — Parking Lot', location: 'campus lot', summary: 'Kai waits.', characters: ['Kai'], shots: [{ card_id: 'a', title: 'A', image_prompt: 'Kai by the car, wide.', description: 'x' }, { card_id: 'b', title: 'B', image_prompt: 'None yet (from Notion).', description: 'Close on the keys.' }] });
		// Two shots → a 2x2 (square, so 16:9 overall); the spare cells are closer angles, never black.
		expect(prompt.split('\n')[0]).toBe('Create a 2x2 grid of four cinematic film stills from one scene.');
		expect(prompt).toContain('Shot 1. Kai by the car, wide.');
		expect(prompt).toContain('Shot 2. Close on the keys.');
		expect(prompt).toContain('Shot 3. A closer angle on the moment in shot 1.');
		expect(prompt).toContain('Shot 4. A closer angle on the moment in shot 2.');
		expect(prompt).not.toMatch(/black|no borders|left to right/i);
		const six = gridPrompt({ scene: 's', location: '', summary: '', characters: [], shots: Array.from({ length: 6 }, (_, i) => ({ card_id: String(i), title: 't', image_prompt: `Beat ${i + 1}.`, description: '' })) });
		expect(six.split('\n')[0]).toBe('Create a 3x3 grid of nine cinematic film stills from one scene.');
		expect(six).toContain('Shot 9. A closer angle on the moment in shot 3.');
		// No first-name cast list or summary: those are what the linter flags as partial names and pronouns.
		expect(prompt).not.toContain('Kai waits.');
		expect(prompt).not.toMatch(/same characters/i);
		expect(gridChunks(Array.from({ length: 10 }, (_, i) => i)).map((chunk) => chunk.length)).toEqual([9, 1]);
	});
});

async function setup(prompts: string[]) {
	const root = await mkdtemp(join(tmpdir(), 'csp-grid-')); roots.push(root);
	const store = new ProjectStore({ root });
	const gateway = new ProjectCommandGateway(store);
	const created = await gateway.createProject({ command: 'create_project', title: 'Grid', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	const cards: StoryCard[] = prompts.map((prompt, i) => ({ card_id: `c${i}`, order: i, title: `Shot ${i}`, beat: 'x', purpose: 'y', duration_ms: 5000, image_prompt: prompt, video_prompt: 'v', status: 'draft', group_id: 'g1' }));
	const saved = await gateway.saveProduction({ command: 'save_production', project_id: created.data.project_id, expected_version: created.data.version,
		production: { ...created.data.production, cards, assets: [], groups: [{ group_id: 'g1', name: 'Scene 010', created_at: '2026-10-17T00:00:00.000Z' }] } });
	if (!saved.ok) throw new Error(saved.error.message);
	const calls: string[] = [];
	let status: GenerationStatus = 'queued';
	const deps: GridDeps = {
		store, gateway, projectRoot: root, ...testStudio(root),
		images: { estimate: async () => ({ credits: 4 }), submit: async () => { calls.push('submit'); return { job_id: 'job-grid-1' }; }, status: async () => ({ status, url: status === 'completed' ? 'https://files.test/grid.png' : undefined }) },
		splitter: { split: async () => { throw new Error('unused'); }, splitGrid: async (_file, rows, cols) => ({ panels: Array.from({ length: rows * cols }, (_, i) => ({ index: i + 1, label: `${i + 1}` })), download: async () => new Uint8Array([255, 216, 255]) }) },
		download: async () => new Uint8Array([137, 80, 78, 71]), probe: async () => ({ width: 1280, height: 720 }),
		// The grid and its stills land in the studio store (#117); here, memory.
		studio: memoryStore().store, testCopy: true
	};
	return { deps, project: saved.data, calls, setStatus: (next: GenerationStatus) => { status = next; } };
}

describe('grid stills against fakes', () => {
	test('a blocked prompt stops the grid before any spend', async () => {
		const { deps, project, calls } = await setup(['Cut to @Image 1 on the roof']);
		const quoted = await quoteGrids(deps, project, 'g1');
		if (!quoted.ok) throw new Error(quoted.message);
		const sent = await sendGrid(deps, { project_id: project.project_id, group_id: 'g1', chunk: 0, confirmed_credits: 4, approval_key: quoted.grids[0].approval.approval_key });
		expect(quoted.grids[0].blocked.length > 0 === !sent.ok).toBeTrue();
		if (!sent.ok) expect(calls).toEqual([]);
	});

	test('send after approval, wait while pending, then one still per shot remembering its grid panel', async () => {
		const { deps, project, setStatus } = await setup(['Kai by the car, wide.', 'Close on the keys.']);
		const quoted = await quoteGrids(deps, project, 'g1');
		if (!quoted.ok) throw new Error(quoted.message);
		const approval = quoted.grids[0].approval;
		expect([approval.model, approval.resolution, approval.aspect_ratio, approval.credits, approval.episode_spent, approval.episode_after]).toEqual(['ChatGPT Image 2.6 Sunburst', '2K', '16:9', 4, 0, 4]);
		const sent = await sendGrid(deps, { project_id: project.project_id, group_id: 'g1', chunk: 0, confirmed_credits: 4, approval_key: approval.approval_key });
		if (!sent.ok) throw new Error(sent.message);
		expect(sent.card_ids).toEqual(['c0', 'c1']);
		// The spend is logged on the project, so the next approval shows the episode's running total.
		const logged = (await deps.store.readProject(project.project_id))!;
		expect(logged.production.still_sends?.map((send) => [send.job_id, send.purpose, send.model, send.credits])).toEqual([['job-grid-1', 'grid', 'gpt_image_2_6', 4]]);
		expect((await settleGrid(deps, { project_id: project.project_id, job_id: sent.job_id, card_ids: sent.card_ids }))).toEqual({ ok: true, pending: true });
		setStatus('completed');
		const settled = await settleGrid(deps, { project_id: project.project_id, job_id: sent.job_id, card_ids: sent.card_ids });
		if (!settled.ok || settled.pending) throw new Error('not settled');
		expect(settled.added).toBe(2);
		const stills = settled.project.production.assets;
		expect(stills.map((asset) => [asset.card_id, asset.kind, asset.grid?.panel, asset.width])).toEqual([['c0', 'image', 0, 1280], ['c1', 'image', 1, 1280]]);
		// ADR 0013: each still keeps its grid's Higgsfield job id for filing, and no generation record (so Review Room keeps the shot's image prompt).
		expect(stills.map((asset) => [asset.job_id, asset.generation])).toEqual([[sent.job_id, undefined], [sent.job_id, undefined]]);
		// #117: the grid and its stills are in the studio store, named as before; nothing under the project's files/.
		expect(stills.every((asset) => /^tests\/media-uploads\/.+\/original\.(jpg|png)$/.test(asset.store_key ?? ''))).toBeTrue();
		expect(stills.map((asset) => asset.name)).toEqual([`grid-${sent.job_id.slice(0, 12)}-01.jpg`, `grid-${sent.job_id.slice(0, 12)}-02.jpg`]);
		expect(stills[0].grid?.url).toMatch(/\/files\/stored\/tests\/\d{4}\/\d{2}_\d{2}\/[0-9a-f]{64}\/grid-.+\.png$/);
		expect(existsSync(join(deps.projectRoot, project.project_id, 'files'))).toBeFalse();
		const again = await quoteGrids(deps, settled.project, 'g1');
		expect(again.ok && again.grids).toEqual([]);
	});

	test('a price above the confirmed one is refused', async () => {
		const { deps, project } = await setup(['Kai by the car, wide.']);
		const quoted = await quoteGrids(deps, project, 'g1');
		if (!quoted.ok) throw new Error(quoted.message);
		const sent = await sendGrid(deps, { project_id: project.project_id, group_id: 'g1', chunk: 0, confirmed_credits: 2, approval_key: quoted.grids[0].approval.approval_key });
		expect(sent.ok).toBeFalse();
		if (!sent.ok) expect(sent.reasons?.join(' ')).toContain('above the 2');
	});

	test('approved Ghost shots become 2×2 keyframes; a wide shot renders alone and is kept whole', async () => {
		const { deps, project, setStatus } = await setup(['a', 'b', 'c']);
		const spec = (size: 'MS' | 'WS', action: string) => ({ size, angle: 'eye level', subjects: [], action, dialogue: '', location: 'the store', light: 'night', camera_move: '', duration_s: 6 });
		const cards = project.production.cards.map((card, i) => ({ ...card, fit: { target_min: 10, at: '2026-10-25T00:00:00.000Z', lint: { rounds: 0, fixed: 0, remaining: 0 }, spec: spec(i === 2 ? 'WS' : 'MS', `Beat ${i + 1}.`), approved_at: '2026-10-25T00:00:00.000Z' } }));
		const saved = await deps.gateway.saveProduction({ command: 'save_production', project_id: project.project_id, expected_version: project.version, production: { ...project.production, cards } });
		if (!saved.ok) throw new Error(saved.error.message);
		const quoted = await quoteGrids(deps, saved.data, 'g1');
		if (!quoted.ok) throw new Error(quoted.message);
		expect(quoted.grids.map((g) => g.card_ids)).toEqual([['c0', 'c1'], ['c2']]);
		expect(quoted.grids[0].prompt.split('\n')[0]).toContain('2x2 grid of four cinematic 16:9 film stills');
		expect(quoted.grids[1].prompt.split('\n')[0]).toBe('Create one cinematic 16:9 film still from the scene "Scene 010".');
		const sent = await sendGrid(deps, { project_id: project.project_id, group_id: 'g1', chunk: 1, confirmed_credits: 4, approval_key: quoted.grids[1].approval.approval_key });
		if (!sent.ok) throw new Error(sent.message);
		setStatus('completed');
		const settled = await settleGrid(deps, { project_id: project.project_id, job_id: sent.job_id, card_ids: sent.card_ids });
		if (!settled.ok || settled.pending) throw new Error('not settled');
		expect(settled.project.production.assets.map((a) => [a.card_id, a.mime_type, a.name])).toEqual([['c2', 'image/png', 'grid-job-grid-1.png']]);
	});

	test('the same approved grid is never sent twice: a second press is refused, with the first job named', async () => {
		const { deps, project, calls } = await setup(['Kai by the car, wide.']);
		const quoted = await quoteGrids(deps, project, 'g1');
		if (!quoted.ok) throw new Error(quoted.message);
		const input = { project_id: project.project_id, group_id: 'g1', chunk: 0, confirmed_credits: 4, approval_key: quoted.grids[0].approval.approval_key };
		expect((await sendGrid(deps, input)).ok).toBeTrue();
		const again = await sendGrid(deps, input);
		expect(again.ok).toBeFalse();
		if (!again.ok) expect(again.message).toContain('Already sent');
		expect(calls).toEqual(['submit']);
	});

	test('a prompt changed since the approval is refused before any spend', async () => {
		const { deps, project, calls } = await setup(['Kai by the car, wide.']);
		const quoted = await quoteGrids(deps, project, 'g1');
		if (!quoted.ok) throw new Error(quoted.message);
		const edited = project.production.cards.map((card) => ({ ...card, image_prompt: 'Kai on the roof, wide.' }));
		const saved = await deps.gateway.saveProduction({ command: 'save_production', project_id: project.project_id, expected_version: project.version, production: { ...project.production, cards: edited } });
		expect(saved.ok).toBeTrue();
		const sent = await sendGrid(deps, { project_id: project.project_id, group_id: 'g1', chunk: 0, confirmed_credits: 4, approval_key: quoted.grids[0].approval.approval_key });
		expect(sent.ok).toBeFalse();
		if (!sent.ok) expect(sent.reasons?.join(' ')).toContain('changed since you approved');
		expect(calls).toEqual([]);
	});
});
