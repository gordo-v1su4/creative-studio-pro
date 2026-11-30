import { describe, expect, test } from 'bun:test';
import { editorAnswerCommentary, editorAskContext, editorCopyFor, isEditorAsk, passEndCommentary } from '../../src/lib/domain/live-editor';
import { parseSteering, steer, steerStateOf, type SteerPlayback, type SteeringCall } from '../../src/lib/domain/live-steering';
import { intentOf } from '../../src/lib/domain/live-intent';
import { applyEditorNote } from '../../src/lib/domain/editor-notes';
import { cutsOf } from '../../src/lib/domain/cuts';
import { editorProject } from '../helpers/editor-copy';

/** Editor 10 (#113 / V1S-590): the Editor's notes, talked over in a Live chat. */

const onCopy = (time_s: number, project = editorProject(), cut_id = 'copy') => steerStateOf(
	project,
	{ stage: 'cut', shot_id: null, scene_id: null, take_id: null, viewer: false, cut_id, cut_version: 1 },
	{ surface: 'cut', playing: false, time_s, length_s: 4, fps: 24 } satisfies SteerPlayback,
	null
);
const call = (action: string): SteeringCall => ({ name: 'answer_note', arguments: { action } });

describe('questions about the Editor\'s notes', () => {
	test.each([
		['why did you drop 49?', true],
		['Why did the Editor cut DRP 50?', true],
		['what does that note mean', true],
		['Explain the editor\'s change at two seconds', true],
		['why did it trim the opening', true],
		['keep that', false],
		['why is the sky red in this shot?', false],
		['the editor is great', false]
	])('%p → %p', (said, yes) => expect(isEditorAsk(said)).toBe(yes));

	test('the copy asked about: the open one, else the newest made from the open cut, else the newest', () => {
		const { production } = editorProject();
		expect(editorCopyFor(production, 'copy')?.cut_id).toBe('copy');
		expect(editorCopyFor(production, 'orig')?.cut_id).toBe('copy');
		expect(editorCopyFor(production, null)?.cut_id).toBe('copy');
		expect(editorCopyFor({ ...production, cuts: cutsOf(production).filter((cut) => cut.cut_id === 'orig') }, 'orig')).toBeNull();
	});

	test('the context holds the summary, the Editor\'s notes with their state (not the operator\'s), both entry lists and the playhead', () => {
		const project = editorProject();
		const context = editorAskContext(project, cutsOf(project.production).find((cut) => cut.cut_id === 'copy')!, 2.5);
		expect(context).toContain('Your copy: A1 v001 · Editor, made from A1 v001.');
		expect(context).toContain('Your summary: Tightened the drop: the middle beat stalls.');
		expect(context).toContain('- 0:02 (frame 48) · entry 2 · change · open: Drop DRP_0050: it stalls the run');
		expect(context).toContain('- 0:03 (frame 72) · entry 2 · continuity · open: The cup jumps hands');
		expect(context).not.toContain('Tighten this open');
		expect(context).toContain('The version you watched, A1 v001 (number · shot · take · kept seconds of the take · speed):\n1. DRP_0040 · hf_a1.mp4 · 0.00–2.00 s\n2. DRP_0050 · hf_b1.mp4 · 0.00–2.00 s\n3. DRP_0060 · hf_c1.mp4 · 0.00–2.00 s');
		expect(context).toContain('Your copy, A1 v001 · Editor, as it is now:\n1. DRP_0040 · hf_a1.mp4 · 0.00–2.00 s\n2. DRP_0060 · hf_c1.mp4 · 0.00–2.00 s');
		expect(context).toContain('The director\'s playhead is at 0:02 of A1 v001 · Editor, entry 2');
	});

	test('what the voice is told: the Editor\'s answer, or why it could not', () => {
		expect(editorAnswerCommentary({ ok: true, copy_name: 'A1 v001 · Editor', answer: 'Entry 2 stalled the run.' })).toContain('Entry 2 stalled the run.');
		expect(editorAnswerCommentary({ ok: false, error: 'it took too long' })).toStartWith('The Editor could not answer: it took too long.');
	});
});

describe('the pass is done', () => {
	test('the voice says the copy is ready, with its changes and notes, or that the pass failed', () => {
		expect(passEndCommentary({ ok: true, project_id: 'p1', label: 'A1 v001', copy_name: 'A1 v001 · Editor', changes: 8, notes: 7, usd: 0.125 }))
			.toStartWith('The Editor\'s copy of A1 v001 is ready (A1 v001 · Editor): 8 changes, 7 notes, for $0.13.');
		expect(passEndCommentary({ ok: true, project_id: 'p1', label: 'A1 v001', copy_name: null, changes: 1, notes: 1, usd: 0.1 })).toContain(': 1 change, 1 note,');
		expect(passEndCommentary({ ok: false, project_id: 'p1', label: 'A1 v001', message: 'The Editor stopped early' })).toStartWith('The Editor\'s pass on A1 v001 failed: The Editor stopped early.');
	});
});

describe('keep that, deny that, by voice', () => {
	test('"keep that", "deny that note", "revert the editor\'s change" read as answers to the note', () => {
		expect(parseSteering('Keep that.')).toEqual([call('keep')]);
		expect(parseSteering('okay, accept that one')).toEqual([call('keep')]);
		expect(parseSteering('deny that note')).toEqual([call('deny')]);
		expect(parseSteering('reject it')).toEqual([call('deny')]);
		expect(parseSteering("revert the editor's change")).toEqual([call('revert')]);
		expect(parseSteering('keep that and play')).toEqual([call('keep'), { name: 'play', arguments: {} }]);
		expect(parseSteering('undo that')).toEqual([{ name: 'undo', arguments: {} }]);
		expect(parseSteering('keep playing')).toEqual([{ name: 'play', arguments: {} }]);
	});

	test('keep: the note under the playhead, into the operator\'s cut; undone by undoing the answer', () => {
		const result = steer(call('keep'), onCopy(2.1));
		if (!result.ok) throw new Error(result.reason);
		expect(result.action).toEqual([{ type: 'note', cut_id: 'copy', marker_id: 'm-drop', action: 'keep' }]);
		expect(result.undo).toEqual({ actions: [{ type: 'note', cut_id: 'copy', marker_id: 'm-drop', action: 'undo' }], what: 'the keep of the note at 0:02' });
		expect(result.say).toBe('Kept the note at 0:02, into A1: "Drop DRP_0050: it stalls the run".');
	});

	test('deny: the nearest open note at or before the playhead; a plain note can be denied but not reverted', () => {
		const result = steer(call('deny'), onCopy(3.5));
		if (!result.ok) throw new Error(result.reason);
		expect(result.action).toEqual([{ type: 'note', cut_id: 'copy', marker_id: 'm-cup', action: 'deny' }]);
		expect(result.say).toBe('Denied the note at 0:03: "The cup jumps hands". The next pass won\'t suggest it again.');
		const revert = steer(call('revert'), onCopy(3.5));
		expect(revert.ok ? null : revert.reason).toBe('That note changed nothing, so there is nothing to revert. Keep it or deny it.');
	});

	test('an answered note is passed over for the next open one; with none near, the nearest is named', () => {
		const project = editorProject();
		const kept = applyEditorNote(project.production, 'copy', 'm-drop', 'keep', () => 'new', '2026-11-30T10:00:00.000Z');
		if (!kept.ok) throw new Error(kept.message);
		const after = { ...project, production: kept.production };
		const next = steer(call('keep'), onCopy(2.1, after));
		expect(next.ok && next.action).toEqual([{ type: 'note', cut_id: 'copy', marker_id: 'm-cup', action: 'keep' }]);
		const far = steer(call('keep'), onCopy(0.2, after));
		expect(far.ok ? null : far.reason).toBe('No open note of the Editor\'s at 0:00.2. The nearest is at 0:03.');
	});

	test('only on the Editor\'s copy, open on Cut', () => {
		const result = steer(call('keep'), onCopy(2.1, editorProject(), 'orig'));
		expect(result.ok ? null : result.reason).toBe('The Editor\'s notes are on its copy. Open the Editor\'s copy on the Cut stage first.');
	});

	test('the fast model can answer it too, with its action', () => {
		expect(intentOf(JSON.stringify({ agent: false, moves: [{ name: 'answer_note', action: 'deny', code: null }] }))).toEqual({ agent: false, moves: [call('deny')] });
		expect(intentOf(JSON.stringify({ agent: false, moves: [{ name: 'answer_note', action: 'maybe' }] }))).toEqual({ agent: true, moves: [] });
	});
});
