import { describe, expect, test } from 'bun:test';
import { applyLockCut, applyPushCut, cutsOf } from '../../src/lib/domain/cuts';
import { applyEditorPass, editorFields, type EditorReply, type WatchedEntry } from '../../src/lib/domain/editor';
import { applyEditorNote, deniedNotes, editorNotesOf, noteAt, playPatch } from '../../src/lib/domain/editor-notes';
import { markersOf } from '../../src/lib/domain/markers';
import { cutSchema, type CutEntry, type ProductionState, type StoryCard } from '../../src/lib/domain/schemas';
import type { TakeResult } from '../../src/lib/domain/takes';

const NOW = '2026-11-30T08:00:00.000Z';
const LATER = '2026-11-30T09:00:00.000Z';
const beat = (id: string): StoryCard => ({ card_id: id, order: 0, title: `Shot ${id}`, beat: `${id} happens`, purpose: 'Story', duration_ms: 3000, image_prompt: '', video_prompt: '', status: 'draft' });
const take = (id: string, card: string) => ({ asset_id: id, card_id: card, kind: 'video' as const, name: `${id}.mp4`, mime_type: 'video/mp4', url: `/files/${id}`, created_at: NOW, duration_s: 4 });
const base: ProductionState = {
	status: 'draft', title: 'T', logline: '', premise: '', theme: '', updated_at: null,
	cards: [beat('a'), beat('b'), beat('c'), beat('d')],
	assets: [take('a1', 'a'), take('b1', 'b'), take('c1', 'c'), take('c2', 'c'), take('d1', 'd')]
};
const ok = (result: TakeResult) => { if (!result.ok) throw new Error(result.message); return result.production; };
let n = 0;
const newId = () => `id${++n}`;
const locked = ok(applyLockCut(ok(applyPushCut(base, { cut_id: 'cut', name: 'TRL01', entries: [
	{ card_id: 'a', asset_id: 'a1', in_s: 0, out_s: 2 },
	{ card_id: 'b', asset_id: 'b1', in_s: 1, out_s: 3 },
	{ card_id: 'c', asset_id: 'c1', in_s: 0, out_s: 2 },
	{ card_id: 'd', asset_id: 'd1', in_s: 0, out_s: 2 }
] }, newId, NOW)), 'cut', NOW));
const version = cutsOf(locked)[0].entries;
const watched: WatchedEntry[] = ['A_0010', 'B_0020', 'C_0030', 'D_0040'].map((code, i) => ({ code, take: `${'abcd'[i]}1.mp4`, fps: 24, duration_s: 4, slate: false }));
const run = { model: 'gemini-test', usd: 0.1, input_tokens: 1000, output_tokens: 500, seconds: 30 };
const reply: EditorReply = {
	summary: 'Tighter.',
	moves: [
		{ op: 'trim', entry: 1, in_frame: 13, why: 'late start' },
		{ op: 'drop', entry: 2, why: 'stalls' },
		{ op: 'move', entry: 4, before: 3, why: 'reveal later' },
		{ op: 'split', entry: 3, at_frame: 25, why: 'room for a beat' },
		{ op: 'swap', entry: 3, take: 'c2.mp4', why: 'cleaner' },
		{ op: 'insert', entry: 1, before: 2, why: 'missing beat', shot: { title: 'Kai looks back', size: 'CU', angle: 'eye level', subjects: ['Kai'], action: 'Kai looks back.', dialogue: '', location: '', light: '', camera_move: '', duration_s: 1.5 } }
	],
	notes: [{ entry: 1, frame: 30, kind: 'continuity', note: 'The cup jumps hands' }]
};
const passed = ok(applyEditorPass(locked, { cut_id: 'cut', version: 1, new_cut_id: 'copy', fps: 24, watched, run, reply }, newId, NOW));
const copyOf = (p: ProductionState) => cutsOf(p).find((cut) => cut.cut_id === 'copy')!;
const operatorOf = (p: ProductionState) => cutsOf(p).find((cut) => cut.cut_id === 'cut')!;
const changes = (p: ProductionState) => editorNotesOf(copyOf(p)).filter((m) => m.kind === 'change');
const noteOf = (p: ProductionState, start: string) => editorNotesOf(copyOf(p)).find((m) => m.note.startsWith(start))!;
const ids = (entries: readonly CutEntry[]) => entries.map((e) => e.entry_id);

describe('every change the pass made carries its patch', () => {
	test('one change marker per applied move, each with a patch the schema takes', () => {
		const copy = copyOf(passed);
		// The split is refused (its take was swapped), so five moves apply.
		expect(changes(passed)).toHaveLength(5);
		expect(changes(passed).every((m) => m.change)).toBe(true);
		expect(cutSchema.safeParse(copy).success).toBe(true);
	});

	test('reverting every change, newest first, gives back the version exactly', () => {
		let p = passed;
		for (const marker of changes(passed).toReversed()) p = ok(applyEditorNote(p, 'copy', marker.marker_id, 'revert', newId, LATER));
		expect(copyOf(p).entries).toEqual(version);
		expect(changes(p).every((m) => m.state === 'reverted')).toBe(true);
		// Undoing every revert gives the Editor's copy back.
		for (const marker of changes(passed)) p = ok(applyEditorNote(p, 'copy', marker.marker_id, 'undo', newId, LATER));
		expect(ids(copyOf(p).entries)).toEqual(ids(copyOf(passed).entries));
	});

	test('playPatch puts entries after the first anchor still there, else where the old ones were', () => {
		const [a, b, c] = version;
		expect(ids(playPatch([a, b, c], { from: { entries: [c], after: [b.entry_id] }, to: { entries: [c], after: ['gone', a.entry_id] } }))).toEqual(ids([a, c, b]));
		expect(ids(playPatch([a, b, c], { from: { entries: [b], after: [a.entry_id] }, to: { entries: [], after: [] } }))).toEqual(ids([a, c]));
		expect(ids(playPatch([a, b, c], { from: { entries: [b], after: ['x'] }, to: { entries: [{ ...b, entry_id: 'n' }], after: ['y'] } }))).toEqual([a.entry_id, 'n', c.entry_id]);
	});
});

describe('keep', () => {
	test('keep plays the change on the operator’s cut as its next working version; the copy is unchanged', () => {
		const drop = noteOf(passed, 'Drop');
		const p = ok(applyEditorNote(passed, 'copy', drop.marker_id, 'keep', newId, LATER));
		const op = operatorOf(p);
		expect(op).toMatchObject({ version: 2, locked: false });
		expect(op.versions?.[0].entries).toEqual(version);
		expect(ids(op.entries)).toEqual(ids([version[0], version[2], version[3]]));
		expect(noteOf(p, 'Drop')).toMatchObject({ state: 'kept', kept_in: { cut_id: 'cut', version: 2 } });
		expect(copyOf(p).entries).toEqual(copyOf(passed).entries);

		// A second keep goes into the same working version, not another.
		const trim = noteOf(p, 'Trim');
		const q = ok(applyEditorNote(p, 'copy', trim.marker_id, 'keep', newId, LATER));
		expect(operatorOf(q).version).toBe(2);
		expect(operatorOf(q).entries[0]).toMatchObject({ entry_id: version[0].entry_id, in_s: 0.5, out_s: 2 });

		// Undo takes it back out of v2 and reopens the note.
		const r = ok(applyEditorNote(q, 'copy', drop.marker_id, 'undo', newId, LATER));
		expect(ids(operatorOf(r).entries)).toEqual(ids(version));
		expect(noteOf(r, 'Drop').state).toBe('open');
		expect(noteOf(r, 'Drop').kept_in).toBeUndefined();
	});

	test('keeping a missing shot puts its slate in the operator’s cut; keeping a swap swaps the take there', () => {
		const p = ok(applyEditorNote(passed, 'copy', noteOf(passed, 'Missing shot').marker_id, 'keep', newId, LATER));
		const slate = operatorOf(p).entries.find((e) => e.asset_id.startsWith('slate-'))!;
		expect(operatorOf(p).entries.indexOf(slate)).toBe(1);
		const q = ok(applyEditorNote(p, 'copy', noteOf(p, 'Swap').marker_id, 'keep', newId, LATER));
		expect(operatorOf(q).entries.find((e) => e.entry_id === version[2].entry_id)!.asset_id).toBe('c2');
	});

	test('a note with no change is just kept; a note already answered must be undone first', () => {
		const cup = noteOf(passed, 'The cup');
		const p = ok(applyEditorNote(passed, 'copy', cup.marker_id, 'keep', newId, LATER));
		expect(noteOf(p, 'The cup').state).toBe('kept');
		expect(operatorOf(p)).toEqual(operatorOf(passed));
		expect(applyEditorNote(p, 'copy', cup.marker_id, 'deny', newId, LATER)).toMatchObject({ ok: false });
	});
});

describe('revert and deny', () => {
	test('revert undoes the change in the copy only', () => {
		const p = ok(applyEditorNote(passed, 'copy', noteOf(passed, 'Drop').marker_id, 'revert', newId, LATER));
		expect(copyOf(p).entries.some((e) => e.entry_id === version[1].entry_id)).toBe(true);
		expect(operatorOf(p)).toEqual(operatorOf(passed));
		expect(noteOf(p, 'Drop').state).toBe('reverted');
	});

	test('a note with no change can’t be reverted', () => {
		expect(applyEditorNote(passed, 'copy', noteOf(passed, 'The cup').marker_id, 'revert', newId, LATER)).toMatchObject({ ok: false });
	});

	test('deny dismisses it, and the next pass on that cut is told not to suggest it', () => {
		const p = ok(applyEditorNote(passed, 'copy', noteOf(passed, 'The cup').marker_id, 'deny', newId, LATER));
		expect(noteOf(p, 'The cup').state).toBe('denied');
		expect(deniedNotes(p, 'cut')).toEqual(['continuity: The cup jumps hands']);
		const fields = editorFields(p, { cut: operatorOf(p), version: 1, entries: version, watched, fps: 24, brief: '', story_craft: '', has_sound: false });
		expect(fields.denied).toContain('The cup jumps hands');
		// Undo brings it back, and it is no longer denied.
		const q = ok(applyEditorNote(p, 'copy', noteOf(p, 'The cup').marker_id, 'undo', newId, LATER));
		expect(deniedNotes(q, 'cut')).toEqual([]);
	});

	test('only the Editor’s notes on its copy are answered', () => {
		const withOperator = ok(applyEditorPass(locked, { cut_id: 'cut', version: 1, new_cut_id: 'copy', fps: 24, watched, run, reply: { summary: '', moves: [], notes: [] } }, newId, NOW));
		expect(markersOf(copyOf(withOperator), 1)).toHaveLength(0);
		expect(applyEditorNote(passed, 'cut', 'x', 'keep', newId, LATER)).toMatchObject({ ok: false });
		expect(applyEditorNote(passed, 'copy', 'nope', 'keep', newId, LATER)).toMatchObject({ ok: false });
	});
});

describe('the note under the playhead', () => {
	test('the nearest open Editor note at or before the frame, within reach', () => {
		const copy = copyOf(passed);
		const cup = noteOf(passed, 'The cup');
		expect(noteAt(copy, cup.frame + 3)?.marker_id).toBe(cup.marker_id);
		expect(noteAt(copy, 10_000)).toBeNull();
	});
});
