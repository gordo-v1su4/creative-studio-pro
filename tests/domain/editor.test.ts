import { describe, expect, test } from 'bun:test';
import { applyLockCut, applyPushCut, cutsOf } from '../../src/lib/domain/cuts';
import { applyAddMarker, markersOf } from '../../src/lib/domain/markers';
import { applyEditorPass, editorCopyName, editorCost, editorEstimate, editorFields, editorPrompt, entryListText, markerPlace, readEditorReply, type EditorPassInput, type EditorReply, type WatchedEntry } from '../../src/lib/domain/editor';
import { cutSchema, type ProductionState, type StoryCard } from '../../src/lib/domain/schemas';
import type { TakeResult } from '../../src/lib/domain/takes';
import { programElapsed } from '../../src/lib/media/speed-curve';

const NOW = '2026-11-30T08:00:00.000Z';
const beat = (id: string): StoryCard => ({ card_id: id, order: 0, title: `Shot ${id}`, beat: `${id} happens`, purpose: 'Story', duration_ms: 3000, image_prompt: '', video_prompt: '', status: 'draft' });
const take = (id: string, card: string) => ({ asset_id: id, card_id: card, kind: 'video' as const, name: `${id}.mp4`, mime_type: 'video/mp4', url: `/files/${id}`, created_at: NOW, duration_s: 4 });
const base: ProductionState = {
	status: 'draft', title: 'T', logline: '', premise: '', theme: '', updated_at: null,
	cards: [beat('a'), beat('b'), beat('c')],
	assets: [take('a1', 'a'), take('b1', 'b'), take('c1', 'c'), take('c2', 'c')]
};
const ok = (result: TakeResult) => { if (!result.ok) throw new Error(result.message); return result.production; };
let n = 0;
const newId = () => `id${++n}`;
// Three 2 s entries at 24 fps: a 0–2 s, b 1–3 s, c 0–2 s. Locked as v1.
const pushed = ok(applyPushCut(base, { cut_id: 'cut', name: 'TRL01', entries: [
	{ card_id: 'a', asset_id: 'a1', in_s: 0, out_s: 2 },
	{ card_id: 'b', asset_id: 'b1', in_s: 1, out_s: 3 },
	{ card_id: 'c', asset_id: 'c1', in_s: 0, out_s: 2 }
] }, newId, NOW));
const locked = ok(applyLockCut(pushed, 'cut', NOW));
const watched: WatchedEntry[] = ['A_0010', 'B_0020', 'C_0030'].map((code, i) => ({ code, take: `${'abc'[i]}1.mp4`, fps: 24, duration_s: 4, slate: false }));
const run = { model: 'gemini-test', usd: 0.1, input_tokens: 1000, output_tokens: 500, seconds: 30 };
const pass = (reply: Partial<EditorReply>, production = locked): TakeResult =>
	applyEditorPass(production, { cut_id: 'cut', version: 1, new_cut_id: 'copy', fps: 24, watched, run, reply: { summary: 'Tighter.', moves: [], notes: [], ...reply } } satisfies EditorPassInput, newId, NOW);
const copyOf = (production: ProductionState) => cutsOf(production).find((cut) => cut.cut_id === 'copy')!;
const original = cutsOf(locked)[0];

describe('the edit pass makes its own copy', () => {
	test('a new cut "<name> v001 · Editor", unlocked at v1, from the version, the operator’s cut unchanged', () => {
		const production = ok(pass({}));
		const copy = copyOf(production);
		expect(copy).toMatchObject({ name: 'TRL01 v001 · Editor', version: 1, locked: false, copied_from: { cut_id: 'cut', version: 1, by: 'editor' } });
		expect(copy.edit_pass).toMatchObject({ model: 'gemini-test', usd: 0.1, summary: 'Tighter.', applied: 0, skipped: 0 });
		expect(cutsOf(production).find((cut) => cut.cut_id === 'cut')).toEqual(original);
		expect(cutSchema.safeParse(copy).success).toBe(true);
	});

	test('the name never repeats one the project has', () => {
		const once = ok(pass({}));
		const twice = applyEditorPass(once, { cut_id: 'cut', version: 1, new_cut_id: 'copy2', fps: 24, watched, run, reply: { summary: '', moves: [], notes: [] } }, newId, NOW);
		expect(cutsOf(ok(twice)).find((cut) => cut.cut_id === 'copy2')!.name).toBe('TRL01 v001 · Editor 2');
		expect(editorCopyName(locked, 'TRL01', 4)).toBe('TRL01 v004 · Editor');
	});

	test('an unlocked version is refused: the Editor only watches a locked one', () => {
		expect(applyEditorPass(pushed, { cut_id: 'cut', version: 1, new_cut_id: 'copy', fps: 24, watched, run, reply: { summary: '', moves: [], notes: [] } }, newId, NOW))
			.toMatchObject({ ok: false });
	});
});

describe('moves', () => {
	test('trim takes take frames (1-based, last frame kept) to seconds', () => {
		const copy = copyOf(ok(pass({ moves: [{ op: 'trim', entry: 2, in_frame: 37, out_frame: 60, why: 'dead air' }] })));
		expect(copy.entries[1]).toMatchObject({ in_s: 1.5, out_s: 2.5 });
		expect(copy.entries[1].entry_id).toBe(original.entries[1].entry_id);
	});

	test('drop, move before another, and move to the end', () => {
		const dropped = copyOf(ok(pass({ moves: [{ op: 'drop', entry: 1, why: '' }] })));
		expect(dropped.entries.map((e) => e.card_id)).toEqual(['b', 'c']);
		const moved = copyOf(ok(pass({ moves: [{ op: 'move', entry: 3, before: 1, why: 'open on trouble' }] })));
		expect(moved.entries.map((e) => e.card_id)).toEqual(['c', 'a', 'b']);
		const last = copyOf(ok(pass({ moves: [{ op: 'move', entry: 1, before: null, why: '' }] })));
		expect(last.entries.map((e) => e.card_id)).toEqual(['b', 'c', 'a']);
	});

	test('split cuts an entry in two at a take frame; the second half is a new entry', () => {
		const copy = copyOf(ok(pass({ moves: [{ op: 'split', entry: 1, at_frame: 25, why: 'insert here' }] })));
		expect(copy.entries.map((e) => [e.card_id, e.in_s, e.out_s])).toEqual([['a', 0, 1], ['a', 1, 2], ['b', 1, 3], ['c', 0, 2]]);
		expect(new Set(copy.entries.map((e) => e.entry_id)).size).toBe(4);
	});

	test('split divides a ramp: each half plays its own part of it, and together they play as the whole did', () => {
		const ramp = [{ x: 0, rate: 1 }, { x: 1, rate: 3 }];
		const copy = copyOf(ok(pass({ moves: [
			{ op: 'speed', entry: 1, points: ramp, why: 'push it' },
			{ op: 'split', entry: 1, at_frame: 25, why: 'insert here' }
		] })));
		const [first, second] = copy.entries;
		expect([first.in_s, first.out_s, second.in_s, second.out_s]).toEqual([0, 1, 1, 2]);
		// The first half runs 1x → 2x, the second 2x → 3x; neither carries the whole 1x → 3x ramp.
		expect(first.speed?.at(0)?.rate).toBeCloseTo(1, 2);
		expect(first.speed?.at(-1)?.rate).toBeCloseTo(2, 1);
		expect(second.speed?.at(0)?.rate).toBeCloseTo(2, 1);
		expect(second.speed?.at(-1)?.rate).toBeCloseTo(3, 2);
		const played = (e: typeof first) => programElapsed(e.speed, e.out_s - e.in_s);
		expect(played(first) + played(second)).toBeCloseTo(programElapsed(ramp, 2), 2);
	});

	test('swap reads the frames it names at the swapped-in take’s own rate', () => {
		const at30 = copyOf(ok(pass({ moves: [{ op: 'swap', entry: 3, take: 'c2.mp4', take_fps: 30, in_frame: 31, out_frame: 60, why: 'cleaner' }] })));
		expect(at30.entries[2]).toMatchObject({ asset_id: 'c2', in_s: 1, out_s: 2 });
		// Without the take's own rate, the entry's take's rate (24) still stands.
		const at24 = copyOf(ok(pass({ moves: [{ op: 'swap', entry: 3, take: 'c2.mp4', in_frame: 25, out_frame: 48, why: 'cleaner' }] })));
		expect(at24.entries[2]).toMatchObject({ asset_id: 'c2', in_s: 1, out_s: 2 });
	});

	test('speed is a speed-up only, as ramp points', () => {
		const copy = copyOf(ok(pass({ moves: [{ op: 'speed', entry: 3, points: [{ x: 0, rate: 1 }, { x: 1, rate: 2 }], why: 'push it' }] })));
		expect(copy.entries[2].speed).toEqual([{ x: 0, rate: 1 }, { x: 1, rate: 2 }]);
		const slow = ok(pass({ moves: [{ op: 'speed', entry: 3, points: [{ x: 0, rate: 0.5 }], why: '' }] }));
		expect(copyOf(slow).entries[2].speed).toBeUndefined();
		expect(copyOf(slow).edit_pass?.skipped).toBe(1);
	});

	test('a move that can’t apply is left out and pinned as a note saying why', () => {
		const copy = copyOf(ok(pass({ moves: [{ op: 'trim', entry: 9, in_frame: 2, why: 'x' }, { op: 'trim', entry: 1, out_frame: 500, why: 'too far' }] })));
		expect(copy.edit_pass).toMatchObject({ applied: 0, skipped: 2 });
		expect(markersOf(copy, 1).map((m) => m.note)).toEqual(["Not applied (frame 500 is past the take's end): Trim, too far", 'Not applied (there is no entry 9): Trim, x']);
	});

	test('moves that would leave nothing are refused whole', () => {
		expect(pass({ moves: [1, 2, 3].map((entry) => ({ op: 'drop' as const, entry, why: '' })) })).toMatchObject({ ok: false });
	});
});

describe('notes and markers', () => {
	test('every move pins a change marker, every note a marker of its kind, by the Editor, open', () => {
		const copy = copyOf(ok(pass({
			moves: [{ op: 'drop', entry: 1, why: 'slow open' }],
			notes: [{ entry: 3, frame: 13, kind: 'technical', note: 'Her hand warps.' }]
		})));
		const markers = markersOf(copy, 1);
		expect(markers.map((m) => [m.kind, m.author, m.state, m.frame, m.note])).toEqual([
			['change', 'editor', 'open', 0, 'Drop A_0010: slow open'],
			// c starts at 2 s in the copy (a is gone, b runs 2 s); take frame 13 is 0.5 s in: 2.5 s, frame 60.
			['technical', 'editor', 'open', 60, 'Her hand warps.']
		]);
	});

	test('the operator’s markers go along, moved to where their frames went', () => {
		const marked = ok(applyAddMarker(locked, 'cut', { marker_id: 'op1', version: 1, frame: 108, fps: 24, kind: 'note', author: 'operator', note: 'foot looks weird' }, NOW));
		// Frame 108 = 4.5 s: c, 0.5 s in. Dropping a puts c at 2 s, so it lands at 2.5 s, frame 60.
		const copy = copyOf(ok(pass({ moves: [{ op: 'drop', entry: 1, why: '' }], notes: [{ entry: 3, frame: 13, kind: 'note', note: 'Fixed by trimming.', answers: 1 }] }, marked)));
		const markers = markersOf(copy, 1);
		expect(markers.find((m) => m.author === 'operator')).toMatchObject({ frame: 60, note: 'foot looks weird', state: 'open' });
		expect(markers.find((m) => m.note.startsWith('Re your marker 1'))).toBeTruthy();
	});
});

describe('reading the reply and the price', () => {
	test('JSON (fenced or not) in shape reads; cut-short or wrong-shape replies say why', () => {
		expect(readEditorReply('```json\n{"summary":"s","moves":[],"notes":[]}\n```')).toMatchObject({ ok: true });
		expect(readEditorReply('{"summary":"s","moves":[{"op":"tr')).toMatchObject({ ok: false, message: expect.stringContaining('cut short') });
		expect(readEditorReply('{"moves":[{"op":"zoom","entry":1}]}')).toMatchObject({ ok: false, message: expect.stringContaining('moves.0.op') });
		expect(readEditorReply('')).toMatchObject({ ok: false, message: 'The Editor sent back nothing' });
	});

	test('cost from tokens at the ≤200k price, and an estimate from the length', () => {
		expect(editorCost({ input_tokens: 1_000_000, output_tokens: 0 })).toBe(4);
		expect(editorCost({ input_tokens: 100_000, output_tokens: 10_000 })).toBeCloseTo(0.32, 6);
		const two = editorEstimate(120);
		expect(two.usd).toBeGreaterThan(0.05);
		expect(two.usd).toBeLessThan(0.3);
	});
});

describe('the prompt', () => {
	test('fields fill the template below its line; empty ones read (none)', () => {
		expect(editorPrompt('# Title\n\nabout\n\n---\n\nCut: {{cut}}\nBrief: {{brief}}', { cut: 'TRL01 v1' })).toBe('Cut: TRL01 v1\nBrief: (none)');
	});

	test('the entry list numbers entries with take frames and cut timecode', () => {
		const lines = entryListText(original.entries, watched, 24).split('\n');
		expect(lines[1]).toBe('2. B_0020 · b1.mp4 · 25–72 of 96 · 1x · 00:02:00–00:04:00');
	});

	test('the operator’s markers read by entry and take frame; other takes are listed', () => {
		const marked = ok(applyAddMarker(locked, 'cut', { marker_id: 'op1', version: 1, frame: 108, fps: 24, kind: 'technical', author: 'operator', note: 'redo the foot' }, NOW));
		const cut = cutsOf(marked)[0];
		expect(markerPlace(original.entries, watched, { frame: 108, fps: 24 })).toEqual({ entry: 3, frame: 13 });
		const fields = editorFields(marked, { cut, version: 1, entries: original.entries, watched, fps: 24, brief: 'B', story_craft: 'intro\n---\nCraft', has_sound: false });
		expect(fields.markers).toBe('1. entry 3 (C_0030) frame 13, technical: redo the foot');
		expect(fields.alternates).toBe('C_0030: c2.mp4');
		expect(fields.story_craft).toBe('Craft');
		expect(fields.cut).toContain('no sound');
	});
});
