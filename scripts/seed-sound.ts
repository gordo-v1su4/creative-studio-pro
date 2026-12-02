/**
 * Load or reset the sound seed project (#137), so Cut → Sound can be checked on a dev server:
 *
 *   bun run seed:sound            # into CSP_PROJECT_ROOT (bun reads .env.local), default data/projects
 *
 * It writes one project, `sound-seed`, with four takes (two with sound), a cut whose v1 is locked, a 120 bpm song
 * with beats and sections, an ambience bed and three placed effects. Its media are the small files in
 * tests/fixtures/sound-seed/ (make.sh rebuilds them), copied into the project's own `files/` folder: no studio-store
 * key, no Review Room or Notion link, so nothing in it reaches an outside service. Running it again replaces that
 * one folder; any other folder, and a `sound-seed` folder it did not write, are left alone. Building the mix in the
 * app writes the mix to the studio store, like any project's mix.
 */
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { applyLockCut, applyPushCut, applySetCutMusic, applySetSoundPlan } from '../src/lib/domain/cuts';
import { defaultSoundPlan } from '../src/lib/domain/sound';
import { projectSchema, type CanvasLayout, type CutMusic, type LedgerEvent, type ProductionState, type Project, type SoundPlan } from '../src/lib/domain/schemas';
import type { TakeResult } from '../src/lib/domain/takes';

export const SEED_PROJECT_ID = 'sound-seed';
const MADE_BY = 'seed:sound';
const FIXTURES = resolve(import.meta.dir, '../tests/fixtures/sound-seed');
const NOW = '2026-12-02T12:00:00.000Z';
const url = (path: string) => `/api/projects/${SEED_PROJECT_ID}/files/${path}`;

/** The takes: which fixture, its beat's text, and the trim the cut uses. Take 1 and 3 carry sound, 2 and 4 none. */
const TAKES = [
	{ file: 'take-01.mp4', title: 'Line', beat: 'A held tone, like a spoken line.', in_s: 0.5, out_s: 3.5 },
	{ file: 'take-02.mp4', title: 'Bars', beat: 'Colour bars, no sound.', in_s: 0, out_s: 2.5 },
	{ file: 'take-03.mp4', title: 'Hit', beat: 'A low hit two seconds in.', in_s: 0.8, out_s: 3.8 },
	{ file: 'take-04.mp4', title: 'Pattern', beat: 'A test pattern, no sound.', in_s: 0.5, out_s: 3.5 }
];

const beatId = (i: number) => `seed-beat-${i + 1}`;
const takeId = (i: number) => `seed-take-${i + 1}`;
/** Each fixture and where it goes under the project's files/ folder; the project's urls are made from this too. */
const FILES = {
	...Object.fromEntries(TAKES.map((take) => [take.file, `takes/${take.file}`])),
	'song.mp3': 'sound/song.mp3',
	'ambience.mp3': 'sound/ambience.mp3',
	'fx-whoosh.mp3': 'sound/sfx/fx-whoosh.mp3',
	'fx-riser.mp3': 'sound/sfx/fx-riser.mp3',
	'fx-hit.mp3': 'sound/sfx/fx-hit.mp3'
} as Record<string, string>;
const urlOf = (fixture: string) => url(FILES[fixture]);

function orThrow(result: TakeResult): ProductionState {
	if (!result.ok) throw new Error(`Seed project could not be built: ${result.message}`);
	return result.production;
}

/** The seed project as written to the ledger: built with the same cut functions the app uses. */
export function buildSoundSeed(): Project {
	let production: ProductionState = {
		status: 'draft', title: 'Sound seed', logline: 'A test project for checking Cut → Sound locally.', premise: '', theme: '',
		cards: TAKES.map((take, i) => ({
			card_id: beatId(i), order: i, title: take.title, beat: take.beat, purpose: 'Sound check',
			duration_ms: 4000, image_prompt: take.beat, video_prompt: take.beat, status: 'approved' as const
		})),
		assets: TAKES.map((take, i) => ({
			asset_id: takeId(i), card_id: beatId(i), kind: 'video' as const, name: take.file,
			mime_type: 'video/mp4', url: urlOf(take.file), width: 320, height: 180, duration_s: 4, created_at: NOW
		})),
		updated_at: NOW
	};
	let n = 0;
	production = orThrow(applyPushCut(production, {
		cut_id: 'seed-cut', name: 'Sound seed cut',
		entries: TAKES.map((take, i) => ({ card_id: beatId(i), asset_id: takeId(i), in_s: take.in_s, out_s: take.out_s }))
	}, () => `seed-entry-${++n}`, NOW));
	production = orThrow(applyLockCut(production, 'seed-cut', NOW));

	// song.mp3: 16 s at 120 bpm, a kick on every half second; the pad rises through intro, verse, chorus and drops for the outro.
	const music: CutMusic = {
		url: urlOf('song.mp3'), name: 'song.mp3', duration_s: 16, bpm: 120,
		beats: Array.from({ length: 32 }, (_, i) => i * 0.5),
		sections: [
			{ start: 0, end: 4, label: 'intro', energy: 0.3 },
			{ start: 4, end: 8, label: 'verse', energy: 0.5 },
			{ start: 8, end: 12, label: 'chorus', energy: 0.9 },
			{ start: 12, end: 16, label: 'outro', energy: 0.2 }
		],
		analysis: { source: 'local', status: 'done', at: NOW }
	};
	production = orThrow(applySetCutMusic(production, 'seed-cut', music, NOW));

	// Cuts land at 3, 5.5 and 8.5 s; take 3's hit is 1.2 s into its trim, at 6.7 s.
	const plan: SoundPlan = {
		...defaultSoundPlan(),
		ambience: { url: urlOf('ambience.mp3'), name: 'ambience.mp3' },
		effects: [
			{ effect_id: 'seed-fx-whoosh', url: urlOf('fx-whoosh.mp3'), name: 'fx-whoosh.mp3', at_s: 2.5, gain_db: 0, note: 'Carries the first cut' },
			{ effect_id: 'seed-fx-riser', url: urlOf('fx-riser.mp3'), name: 'fx-riser.mp3', at_s: 6.5, gain_db: -3, note: 'Ends on the cut at 8.5 s' },
			{ effect_id: 'seed-fx-hit', url: urlOf('fx-hit.mp3'), name: 'fx-hit.mp3', at_s: 6.7, gain_db: 0, note: "On take 3's hit" }
		]
	};
	production = orThrow(applySetSoundPlan(production, 'seed-cut', 1, plan, NOW));

	return projectSchema.parse({
		schema_version: 1, project_id: SEED_PROJECT_ID, title: 'Sound seed (test)', created_at: NOW, updated_at: NOW, version: 0,
		archived_at: null, stage: { id: 'S0', state: 'BLOCKED', confidence: null },
		seed: { seed_id: 'seed-sound-seed', title: 'Sound seed (test)', brief: 'Local test project for Cut → Sound (#137). Not synced anywhere.', creative_focus: 'teaser', created_by: MADE_BY },
		series: null, production
	});
}

/** Refuse to replace a `sound-seed` folder this script did not write. */
async function checkOwned(dir: string): Promise<void> {
	const entries = await readdir(dir).catch(() => null);
	if (!entries) return;
	const first = (await readFile(join(dir, 'ledger.jsonl'), 'utf8').catch(() => '')).split('\n')[0];
	let payload: { project_id?: string; seed?: { created_by?: string } } | undefined;
	try { payload = (JSON.parse(first) as { payload?: typeof payload }).payload; } catch { payload = undefined; }
	if (payload?.project_id !== SEED_PROJECT_ID || payload.seed?.created_by !== MADE_BY) {
		throw new Error(`${dir} is not the sound seed project; left as it is (move it away by hand to seed here)`);
	}
}

export async function seedSoundProject(root: string): Promise<Project> {
	const dir = join(resolve(root), SEED_PROJECT_ID);
	await checkOwned(dir);
	const project = buildSoundSeed();
	await rm(dir, { recursive: true, force: true });
	for (const [from, to] of Object.entries(FILES)) {
		const target = join(dir, 'files', ...to.split('/'));
		await mkdir(join(target, '..'), { recursive: true });
		await copyFile(join(FIXTURES, from), target);
	}
	const event = { type: 'project.created.v1', event_id: 'seed-sound-created', project_id: SEED_PROJECT_ID, timestamp: NOW, payload: project } as LedgerEvent;
	await writeFile(join(dir, 'ledger.jsonl'), JSON.stringify(event) + '\n', 'utf8');
	const layout: CanvasLayout = {
		schema_version: 1, project_id: SEED_PROJECT_ID,
		nodes: [{ node_id: project.seed.seed_id, type: 'seed', lane: 'seeds', x: 0, y: 0, width: 320, height: 400 }],
		viewport: { x: 0, y: 0, zoom: 1 }, updated_at: NOW
	};
	await writeFile(join(dir, 'canvas-layout.json'), JSON.stringify(layout, null, '\t') + '\n', 'utf8');
	return project;
}

if (import.meta.main) {
	const root = resolve(process.env.CSP_PROJECT_ROOT || 'data/projects');
	await seedSoundProject(root);
	console.log(`Sound seed written to ${join(root, SEED_PROJECT_ID)}`);
	console.log(`Open it at <dev server>/?project=${SEED_PROJECT_ID}, then Cut → Sound (the Cut button's menu).`);
}
