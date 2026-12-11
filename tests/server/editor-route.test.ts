import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { cutsOf } from '../../src/lib/domain/cuts';
import { markersOf } from '../../src/lib/domain/markers';
import { editorCost, readEditorReply } from '../../src/lib/domain/editor';
import type { CounterEntry } from '../../src/lib/domain/frame-counter';
import type { Cut, CutEntry, Project } from '../../src/lib/domain/schemas';
import { geminiUsage, type GeminiClient, type GeminiReply } from '../../src/lib/server/gemini';
import { EditorRunLog, handleEditorPass, handleEditorQuote, type EditorDeps } from '../../src/lib/server/editor';
import { testMedia } from '../helpers/media-copy';

/**
 * Editor 5 (#108) through its route, with a fake Gemini built from the one real pass recorded in Editor 1
 * (tests/fixtures/gemini-editor: the locked version it watched, and Gemini's reply). The mp4 burn is faked too:
 * it answers what the real one measured for that version. Nothing here calls Gemini or ffmpeg.
 */

const FIXTURES = join(import.meta.dir, '..', 'fixtures', 'gemini-editor');
const recorded = JSON.parse(readFileSync(join(FIXTURES, 'cut.json'), 'utf8')) as {
	fps: number; frames: number; counter: CounterEntry[]; entries: CutEntry[];
	cards: Array<{ card_id: string; title: string }>; takes: Array<{ asset_id: string; card_id: string; name: string; duration_s?: number }>;
};
const replyBody = JSON.parse(readFileSync(join(FIXTURES, 'reply.json'), 'utf8')) as GeminiReply['body'] & { candidates: Array<{ content: { parts: Array<{ text?: string; thought?: boolean }> }; finishReason: string }> };
const replyText = replyBody.candidates[0].content.parts.filter((part) => !part.thought).map((part) => part.text ?? '').join('');
const recordedReply = (() => { const read = readEditorReply(replyText); if (!read.ok) throw new Error(read.message); return read.reply; })();

let root: string;
let store: ProjectStore;
let gateway: ProjectCommandGateway;
let project: Project;
let cut: Cut;
let log: EditorRunLog;
let asked = 0;

const must = <T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): T => { if (!r.ok) throw new Error(r.error.message); return r.data; };
const fakeGemini = (reply: Partial<GeminiReply> = {}): GeminiClient => ({
	async generate() { asked += 1; return { text: replyText, usage: geminiUsage(replyBody as never), finish: replyBody.candidates[0].finishReason, body: replyBody, ...reply }; }
});
const deps = (extra: Partial<EditorDeps> = {}): EditorDeps => ({
	gemini: fakeGemini(), readProject: (id) => store.readProject(id), gateway, projectRoot: root, media: testMedia(root),
	burn: async (_media, _project, input) => ({ ok: true, file: input.output, entries: recorded.counter, fps: recorded.fps, frames: recorded.frames }),
	readPrompt: () => readFile('prompts/editor.md', 'utf8'), readStoryCraft: () => readFile('prompts/story-craft.md', 'utf8'),
	log, ...extra
});

beforeEach(async () => {
	asked = 0;
	root = await mkdtemp(join(tmpdir(), 'csp-editor-'));
	store = new ProjectStore({ root });
	gateway = new ProjectCommandGateway(store);
	log = new EditorRunLog(join(root, 'editor-runs.jsonl'));
	project = must(await gateway.createProject({ command: 'create_project', title: 'Editor', brief: '', creative_focus: 'full room', created_by: 'test' }));
	const take = (t: (typeof recorded.takes)[number]) => ({ asset_id: t.asset_id, kind: 'video' as const, name: t.name, url: `/api/projects/${project.project_id}/files/${t.asset_id}.mp4`, mime_type: 'video/mp4', created_at: new Date().toISOString(), ...(t.duration_s ? { duration_s: t.duration_s } : {}) });
	for (const card of recorded.cards) {
		const [first, ...more] = recorded.takes.filter((t) => t.card_id === card.card_id);
		project = must(await gateway.handle({ command: 'add_beat', project_id: project.project_id, expected_version: project.version, card_id: card.card_id, title: card.title, take: take(first) })) as Project;
		for (const t of more) project = must(await gateway.handle({ command: 'add_take', project_id: project.project_id, expected_version: project.version, card_id: card.card_id, take: take(t) })) as Project;
	}
	project = must(await gateway.handle({ command: 'push_cut', project_id: project.project_id, expected_version: project.version, name: 'A1', entries: recorded.entries.map(({ entry_id: _id, ...entry }) => entry) })) as Project;
	cut = cutsOf(project.production)[0];
	project = must(await gateway.handle({ command: 'lock_cut', project_id: project.project_id, expected_version: project.version, cut_id: cut.cut_id })) as Project;
	project = must(await gateway.handle({ command: 'add_marker', project_id: project.project_id, expected_version: project.version, cut_id: cut.cut_id, marker_id: 'op-1', version: 1, frame: 48, fps: recorded.fps, kind: 'note', author: 'operator', note: 'Tighten this open' })) as Project;
	cut = cutsOf(project.production)[0];
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const run = (extra: Partial<EditorDeps> = {}) => handleEditorPass(deps(extra), project.project_id, { cut_id: cut.cut_id, version: 1 });

describe('the edit pass route, on the recorded reply', () => {
	test('makes the Editor’s copy: moves applied, notes and moves pinned, the operator’s cut unchanged, cost logged', async () => {
		const result = await run();
		expect(result.status).toBe(200);
		const after = (await store.readProject(project.project_id))!;
		const cuts = cutsOf(after.production);
		expect(cuts).toHaveLength(2);
		expect(cuts.find((c) => c.cut_id === cut.cut_id)).toEqual(cut);

		const copy = cuts.find((c) => c.cut_id !== cut.cut_id)!;
		expect(copy).toMatchObject({ name: 'A1 v001 · Editor', version: 1, locked: false, copied_from: { cut_id: cut.cut_id, version: 1, by: 'editor' } });
		const pass = copy.edit_pass!;
		expect(pass.applied + pass.skipped).toBe(recordedReply.moves.length);
		expect(pass.applied).toBeGreaterThan(0);
		expect(pass.notes).toBe(recordedReply.notes.length);
		const usd = editorCost(geminiUsage(replyBody as never));
		expect(pass.usd).toBeCloseTo(usd, 9);
		// The copy differs from the version where the moves changed it.
		expect(copy.entries).not.toEqual(cut.entries);

		const markers = markersOf(copy, 1);
		expect(markers.filter((m) => m.author === 'operator').map((m) => m.note)).toEqual(['Tighten this open']);
		expect(markers.filter((m) => m.kind === 'change')).toHaveLength(pass.applied);
		expect(markers.filter((m) => m.author === 'editor')).toHaveLength(pass.applied + pass.notes + pass.skipped);
		expect(markers.every((m) => m.state === 'open' && m.version === 1 && m.fps === recorded.fps)).toBe(true);

		const [line] = await log.lines();
		expect(line).toMatchObject({ ok: true, cut_id: cut.cut_id, version: 1, copy_cut_id: copy.cut_id });
		expect(line.usd).toBeCloseTo(usd, 9);
	});

	test('the price comes before anything runs', async () => {
		const quote = await handleEditorQuote(deps(), project.project_id, new URLSearchParams({ cut_id: cut.cut_id, version: '1' }));
		expect(quote.status).toBe(200);
		expect((quote.body as { data: { price: string; usd: number; available: boolean } }).data).toMatchObject({ available: true, price: expect.stringMatching(/^about \$\d+\.\d\d$/) });
		expect(asked).toBe(0);
	});

	test('a cut-short reply makes nothing, says why, and still logs what it cost', async () => {
		const result = await run({ gemini: fakeGemini({ text: replyText.slice(0, Math.floor(replyText.length / 2)) }) });
		expect(result.status).toBe(502);
		expect(JSON.stringify(result.body)).toContain('cut short');
		expect(cutsOf((await store.readProject(project.project_id))!.production)).toHaveLength(1);
		const [line] = await log.lines();
		expect(line).toMatchObject({ ok: false, copy_cut_id: null });
		expect(line.usd).toBeGreaterThan(0);
	});

	test('a reply that stopped early (out of tokens) makes nothing', async () => {
		const result = await run({ gemini: fakeGemini({ finish: 'MAX_TOKENS' }) });
		expect(result).toMatchObject({ status: 502, body: { error: { code: 'PARTIAL' } } });
		expect(cutsOf((await store.readProject(project.project_id))!.production)).toHaveLength(1);
	});

	test('a look that hangs is given up after its timeout, and nothing is made', async () => {
		// A real look keeps the event loop busy with its upload; this stand-in holds a timer open the same way, since an
		// abort timer alone can leave Bun on Windows waiting forever (the CI run hung here).
		const hanging: GeminiClient = { generate: (_request, signal) => new Promise((_, fail) => {
			const busy = setInterval(() => {}, 10);
			const give = () => { clearInterval(busy); fail(signal?.reason); };
			if (signal?.aborted) give(); else signal?.addEventListener('abort', give);
		}) };
		const result = await run({ gemini: hanging, timeoutMs: 20 });
		expect(result).toMatchObject({ status: 502, body: { error: { code: 'GEMINI', message: 'The Editor could not watch it: it took too long' } } });
		expect(cutsOf((await store.readProject(project.project_id))!.production)).toHaveLength(1);
	});

	test('Gemini failing, no key, or an unlocked version: nothing is made', async () => {
		const failing: GeminiClient = { generate: async () => { throw new Error('quota'); } };
		expect(await run({ gemini: failing })).toMatchObject({ status: 502, body: { error: { code: 'GEMINI' } } });
		expect(await run({ gemini: null })).toMatchObject({ status: 503, body: { error: { code: 'NO_KEY' } } });
		const unlocked = await handleEditorPass(deps(), project.project_id, { cut_id: cut.cut_id, version: 2 });
		expect(unlocked).toMatchObject({ status: 409, body: { error: { code: 'NOT_LOCKED' } } });
		expect(cutsOf((await store.readProject(project.project_id))!.production)).toHaveLength(1);
	});
});

/** The recorded reply with extra moves, hand-made in the same shape (E6, E7). */
const variant = (extra: { moves?: unknown[]; flags?: unknown[] }) => JSON.stringify({ ...recordedReply, moves: [...recordedReply.moves, ...(extra.moves ?? [])], ...(extra.flags ? { flags: extra.flags } : {}) });

describe('missing shots (E6)', () => {
	const missing = {
		op: 'insert', entry: 3, before: 4, why: 'We never see Kai find the drop.',
		shot: { title: 'Kai finds the drop', size: 'CU', angle: 'high angle', subjects: ['Kai'], action: 'Kai lifts the grate and finds the bag.', location: 'chapel undercroft', duration_s: 2.5 }
	};

	test('an insert makes a slate entry in the copy and a board shot with its spec, nothing rendered', async () => {
		const result = await run({ gemini: fakeGemini({ text: variant({ moves: [missing] }) }) });
		expect(result.status).toBe(200);
		const after = (await store.readProject(project.project_id))!;
		const card = after.production.cards.find((c) => c.title === 'Kai finds the drop')!;
		expect(card).toBeDefined();
		expect(card.fit?.spec).toMatchObject({ size: 'CU', angle: 'high angle', subjects: ['Kai'], action: 'Kai lifts the grate and finds the bag.', duration_s: 4 });
		expect(card.fit?.approved_at).toBeUndefined();
		expect(card.duration_ms).toBe(2500);
		expect(card.benched).toBeUndefined();
		// In the scene of the entry it sits before, and off the spine.
		const neighbour = after.production.cards.find((c) => c.card_id === cut.versions![0].entries[3].card_id)!;
		expect(card.group_id).toBe(neighbour.group_id);
		expect(after.production.links?.some((l) => l.from === card.card_id || l.to === card.card_id) ?? false).toBe(false);
		// No take, no render: the shot is missing until one is made.
		expect(after.production.assets.some((a) => a.card_id === card.card_id)).toBe(false);
		expect(after.production.generations?.some((g) => g.card_id === card.card_id) ?? false).toBe(false);

		const copy = cutsOf(after.production).find((c) => c.copied_from?.by === 'editor')!;
		const at = copy.entries.findIndex((e) => e.card_id === card.card_id);
		expect(copy.entries[at]).toMatchObject({ asset_id: `slate-${card.card_id}`, in_s: 0, out_s: 2.5 });
		expect(copy.entries[at + 1].entry_id).toBe(cut.versions![0].entries[3].entry_id);
		expect(markersOf(copy, 1).some((m) => m.kind === 'change' && m.note.startsWith('Missing shot “Kai finds the drop”'))).toBe(true);
		// The operator's cut has no slate.
		expect(cutsOf(after.production).find((c) => c.cut_id === cut.cut_id)!.entries.some((e) => e.card_id === card.card_id)).toBe(false);
	});

	test('an insert with no shot, or before an entry that is not there, is left out and said why', async () => {
		const result = await run({ gemini: fakeGemini({ text: variant({ moves: [{ ...missing, shot: null }, { ...missing, before: 99 }] }) }) });
		expect(result.status).toBe(200);
		const after = (await store.readProject(project.project_id))!;
		expect(after.production.cards.some((c) => c.title === 'Kai finds the drop')).toBe(false);
		const copy = cutsOf(after.production).find((c) => c.copied_from?.by === 'editor')!;
		expect(markersOf(copy, 1).filter((m) => m.note.startsWith('Not applied') && m.note.includes('Missing shot'))).toHaveLength(2);
	});
});

describe('the second look: take swaps (E7)', () => {
	/** Other takes for entries 23 and 5; only 23 is flagged. */
	const addOther = async (entry: number, name: string) => {
		const e = cut.versions![0].entries[entry - 1];
		project = must(await gateway.handle({ command: 'add_take', project_id: project.project_id, expected_version: project.version, card_id: e.card_id, take: { asset_id: `alt-${entry}-${name.length}`, kind: 'video', name, url: `/api/projects/${project.project_id}/files/${name}`, mime_type: 'video/mp4', created_at: new Date().toISOString(), duration_s: 6 } })) as Project;
	};
	const twoLooks = (second: string) => {
		const requests: Array<Parameters<GeminiClient['generate']>[0]> = [];
		const gemini: GeminiClient = {
			async generate(request) {
				requests.push(request);
				asked += 1;
				if (requests.length === 1) return { text: variant({ flags: [{ entry: 23, why: 'The wide reads flat.' }, { entry: 1, why: 'No other takes; never sent.' }] }), usage: geminiUsage(replyBody as never), finish: 'STOP', body: replyBody };
				return { text: second, usage: { input_tokens: 4_000, output_tokens: 1_000, thought_tokens: 500 }, finish: 'STOP', body: {} };
			}
		};
		return { gemini, requests };
	};
	const clipped: string[] = [];
	const clip: EditorDeps['clip'] = async (_root, _project, input) => { clipped.push(input.asset_id); return { ok: true, file: input.output }; };

	beforeEach(async () => {
		clipped.length = 0;
		await addOther(23, 'School-encounter-wide-owner-source.mp4');
		await addOther(23, 'School-encounter-wide-v2.mp4');
		await addOther(5, 'Kai-shock-v2.mp4');
	});

	test('only the flagged shot’s other takes are clipped and shown; the swap names the take and leaves a change marker; both looks are logged', async () => {
		const { gemini, requests } = twoLooks(JSON.stringify({ swaps: [{ entry: 23, take: 'School-encounter-wide-owner-source.mp4', why: 'Mara enters on a cleaner wide.' }] }));
		const result = await run({ gemini, clip });
		expect(result.status).toBe(200);
		expect(requests).toHaveLength(2);
		expect(clipped.toSorted()).toEqual(['alt-23-38', 'alt-23-28'].toSorted());
		expect(requests[1].clips?.map((c) => c.label)).toEqual(expect.arrayContaining([expect.stringContaining('School-encounter-wide-owner-source.mp4')]));
		expect(requests[1].clips?.some((c) => c.label.includes('Kai-shock'))).toBe(false);
		expect(requests[1].video).toBeUndefined();
		expect(requests[1].mediaResolution).toBe('MEDIA_RESOLUTION_LOW');

		const after = (await store.readProject(project.project_id))!;
		const copy = cutsOf(after.production).find((c) => c.copied_from?.by === 'editor')!;
		const swappedEntry = copy.entries.find((e) => e.entry_id === cut.versions![0].entries[22].entry_id)!;
		expect(swappedEntry.asset_id).toBe('alt-23-38');
		expect(markersOf(copy, 1).some((m) => m.kind === 'change' && m.note.includes('to School-encounter-wide-owner-source.mp4: Mara enters'))).toBe(true);

		const first = editorCost(geminiUsage(replyBody as never));
		const second = editorCost({ input_tokens: 4_000, output_tokens: 1_000 });
		expect(copy.edit_pass!.usd).toBeCloseTo(first + second, 9);
		const [line] = await log.lines();
		expect(line.usd).toBeCloseTo(first + second, 9);
		expect(line.message).toContain('second look at 2 takes: 1 swap');
	});

	test('no flags, no second look; a swap to a take that is not the shot’s is left out', async () => {
		const quiet = await run({ clip });
		expect(quiet.status).toBe(200);
		expect(asked).toBe(1);
		expect(clipped).toHaveLength(0);

		const { gemini } = twoLooks(JSON.stringify({ swaps: [{ entry: 23, take: 'Kai-shock-v2.mp4', why: 'wrong shot' }] }));
		const result = await run({ gemini, clip });
		expect(result.status).toBe(200);
		const copies = cutsOf((await store.readProject(project.project_id))!.production).filter((c) => c.copied_from?.by === 'editor');
		const copy = copies.at(-1)!;
		expect(markersOf(copy, 1).some((m) => m.note.startsWith('Not applied') && m.note.includes('is not another take'))).toBe(true);
	});

	test('the price shown before a pass includes a second look when shots have other takes', async () => {
		const quote = await handleEditorQuote(deps({ clip }), project.project_id, new URLSearchParams({ cut_id: cut.cut_id, version: '1' }));
		const data = (quote.body as { data: { usd: number; second_look_usd: number } }).data;
		expect(data.second_look_usd).toBeGreaterThan(0);
		const without = await handleEditorQuote(deps(), project.project_id, new URLSearchParams({ cut_id: cut.cut_id, version: '1' }));
		expect(data.usd).toBeCloseTo((without.body as { data: { usd: number } }).data.usd + data.second_look_usd, 9);
	});
});
