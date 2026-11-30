// Record one real edit pass (Editor 1, #104) for the route tests: runs the pass the app runs (server/editor) on a
// locked cut version in a THROWAWAY copy of the projects, and saves the request and Gemini's reply, scrubbed, to
// tests/fixtures/gemini-editor/. Spends real money (about $0.10 for a minute or two of cut): run it only with the
// operator's yes.
//
//   bun scripts/record-editor-pass.ts --root <throwaway projects folder> --project <id> --cut <id> [--lock]
//
// --lock locks the cut's current picture first (in the throwaway copy only). Refuses a root inside data/projects.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ProjectStore } from '../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../src/lib/application/gateway';
import { burnCounterCut } from '../src/lib/server/counter-cut';
import { createGeminiClient, geminiBody, type GeminiClient } from '../src/lib/server/gemini';
import { EditorRunLog, handleEditorPass } from '../src/lib/server/editor';
import { SeriesStore } from '../src/lib/server/series';
import { cutsOf } from '../src/lib/domain/cuts';

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const root = flag('root'), projectId = flag('project'), cutId = flag('cut');
if (!root || !projectId || !cutId) { console.error('usage: bun scripts/record-editor-pass.ts --root <dir> --project <id> --cut <id> [--lock]'); process.exit(2); }
if (resolve(root).includes(`${resolve('data')}/`) || resolve(root) === resolve('data/projects')) { console.error('Refusing: --root must be a throwaway copy, not data/projects'); process.exit(2); }
const key = process.env.GEMINI_API_KEY?.trim();
if (!key) { console.error('GEMINI_API_KEY is not set'); process.exit(2); }

const store = new ProjectStore({ root });
const gateway = new ProjectCommandGateway(store);
let project = await store.readProject(projectId);
if (!project) { console.error('No such project'); process.exit(2); }
let cut = cutsOf(project.production).find((entry) => entry.cut_id === cutId);
if (!cut) { console.error('No such cut'); process.exit(2); }
if (args.includes('--lock') && !cut.locked) {
	const locked = await gateway.handle({ command: 'lock_cut', project_id: projectId, expected_version: project.version, cut_id: cutId });
	if (!locked.ok) { console.error(locked.error.message); process.exit(1); }
	project = locked.data as typeof project;
	cut = cutsOf(project.production).find((entry) => entry.cut_id === cutId)!;
}
const version = cut.versions?.at(-1)?.version;
if (!version) { console.error(`${cut.name} has no locked version (pass --lock)`); process.exit(1); }

const real = createGeminiClient(key);
const captured: { request?: unknown; reply?: unknown; video_bytes?: number; cut?: unknown } = {};
const recording: GeminiClient = {
	async generate(request, signal) {
		captured.video_bytes = (await readFile(request.video)).length;
		captured.request = geminiBody(request, { inline: '<video: the low-res mp4 with the counter burnt in, not kept>' });
		const reply = await real.generate(request, signal);
		captured.reply = reply.body;
		return reply;
	}
};

const out = resolve('tests/fixtures/gemini-editor');
const started = Date.now();
const result = await handleEditorPass({
	gemini: recording, readProject: (id) => store.readProject(id), gateway, projectRoot: root,
	burn: async (r, p, input) => {
		const burnt = await burnCounterCut(r, p, input);
		if (burnt.ok) {
			const entries = cut!.versions!.find((v) => v.version === input.version)!.entries;
			const cards = [...new Set(entries.map((e) => e.card_id))].map((id) => p.production.cards.find((c) => c.card_id === id)!).map(({ card_id, order, title, beat, purpose, duration_ms, scene_code, shot_number }) => ({ card_id, order, title, beat, purpose, duration_ms, scene_code, shot_number }));
			const takes = [...new Set(entries.map((e) => e.asset_id))].map((id) => p.production.assets.find((a) => a.asset_id === id)).filter(Boolean).map((a) => ({ asset_id: a!.asset_id, card_id: a!.card_id, name: a!.name, duration_s: a!.duration_s }));
			captured.cut = { fps: burnt.fps, frames: burnt.frames, counter: burnt.entries, entries, cards, takes };
		}
		return burnt;
	},
	readPrompt: () => readFile('prompts/editor.md', 'utf8'), readStoryCraft: () => readFile('prompts/story-craft.md', 'utf8'),
	series: SeriesStore.beside(root), log: new EditorRunLog(join(root, '..', 'editor-runs.jsonl'))
}, projectId, { cut_id: cutId, version });

const body = result.body as { ok: boolean; data?: { usd: number; copy_name: string; summary: string }; error?: { message: string } };
await mkdir(out, { recursive: true });
const scrub = (value: unknown) => JSON.parse(JSON.stringify(value ?? null).replaceAll(key, '<GEMINI_API_KEY>').replaceAll(resolve(root), '<projects>'));
if (captured.request) await writeFile(join(out, 'request.json'), JSON.stringify(scrub(captured.request), null, '\t') + '\n');
if (captured.cut) await writeFile(join(out, 'cut.json'), JSON.stringify(scrub(captured.cut), null, '\t') + '\n');
if (captured.reply) await writeFile(join(out, 'reply.json'), JSON.stringify(scrub(captured.reply), null, '\t') + '\n');
await writeFile(join(out, 'recording.json'), JSON.stringify(scrub({
	recorded_at: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 1000), project_id: projectId, cut_id: cutId, version,
	cut_name: cut.name, entries: cut.versions!.at(-1)!.entries.length, video_bytes: captured.video_bytes ?? null,
	outcome: body.ok ? { usd: body.data!.usd, copy: body.data!.copy_name } : { error: body.error?.message }
}), null, '\t') + '\n');
console.log(body.ok ? `ok: ${body.data!.copy_name}, $${body.data!.usd.toFixed(4)}\n${body.data!.summary}` : `failed: ${body.error?.message}`);
