import { describe, expect, test } from 'bun:test';
import { applyLockCut, applyPushCut, applyUnlockCut } from '../../src/lib/domain/cuts';
import { applyAddMarker, applyEditMarker, type MarkerInput } from '../../src/lib/domain/markers';
import { fixesForTake, fixReason, needsNewTake, takeFixes } from '../../src/lib/domain/new-take';
import type { ProductionState, StoryCard } from '../../src/lib/domain/schemas';
import { slateAssetId } from '../../src/lib/domain/slate';
import { applySetPick, type TakeResult } from '../../src/lib/domain/takes';

const NOW = '2026-11-30T08:00:00.000Z';
const beat = (id: string): StoryCard => ({ card_id: id, order: 0, title: id, beat: id, purpose: 'Story', duration_ms: 3000, image_prompt: '', video_prompt: '', status: 'draft' });
const video = (id: string, card: string) => ({ asset_id: id, card_id: card, kind: 'video' as const, name: id, mime_type: 'video/mp4', url: `/files/${id}`, created_at: NOW, duration_s: 10 });
const base: ProductionState = {
	status: 'draft', title: 'T', logline: '', premise: '', theme: '', updated_at: null,
	cards: [beat('a'), beat('b')],
	assets: [video('a1', 'a'), video('a2', 'a'), video('b1', 'b')]
};
const ok = (result: TakeResult) => { if (!result.ok) throw new Error(result.message); return result.production; };
let n = 0;
const newId = () => `id${++n}`;
// a2 is a's pick (its newest video). The cut: a2 from 2 s to 6 s (4 s, program 0–4), then b1 from 0 to 3 s (program 4–7).
const pushed = ok(applyPushCut(base, { cut_id: 'cut-1', name: 'Trailer', entries: [{ card_id: 'a', asset_id: 'a2', in_s: 2, out_s: 6 }, { card_id: 'b', asset_id: 'b1', in_s: 0, out_s: 3 }] }, newId, NOW));
const mark = (production: ProductionState, extra: Partial<MarkerInput>) =>
	ok(applyAddMarker(production, 'cut-1', { marker_id: newId(), version: 1, frame: 24, fps: 24, kind: 'technical', author: 'operator', note: 'hand morphs', ...extra }, NOW));

describe('needs a new take', () => {
	test('a technical marker flags the shot under it with the reason at the take\'s own frame', () => {
		// Program frame 24 = 1 s into the cut = 3 s into a2 = take frame 73.
		const flagged = needsNewTake(mark(pushed, {}));
		expect([...flagged.keys()]).toEqual(['a']);
		expect(flagged.get('a')![0]).toMatchObject({ asset_id: 'a2', frame: 73, at_s: 3, kind: 'technical', author: 'operator', reason: 'Hand morphs at frame 73' });
	});

	test('a continuity marker from the Editor flags the shot it lands on', () => {
		const flagged = needsNewTake(mark(pushed, { frame: 120, kind: 'continuity', author: 'editor', note: 'jacket switches sides' }));
		expect([...flagged.keys()]).toEqual(['b']);
		expect(flagged.get('b')![0]).toMatchObject({ asset_id: 'b1', frame: 25, author: 'editor', reason: 'Jacket switches sides at frame 25' });
	});

	test('notes and changes flag nothing; nor does a marker the operator reverted or denied', () => {
		let production = mark(pushed, { kind: 'note' });
		production = mark(production, { kind: 'change', author: 'editor' });
		expect(needsNewTake(production).size).toBe(0);
		const marked = mark(pushed, { marker_id: 'm-t' });
		expect(needsNewTake(ok(applyEditMarker(marked, 'cut-1', 'm-t', { state: 'denied' }, NOW))).size).toBe(0);
		expect(needsNewTake(ok(applyEditMarker(marked, 'cut-1', 'm-t', { state: 'reverted' }, NOW))).size).toBe(0);
		expect(needsNewTake(ok(applyEditMarker(marked, 'cut-1', 'm-t', { state: 'kept' }, NOW))).size).toBe(1);
	});

	test('the flag clears once another take is picked, and stays on the take it was marked on', () => {
		const marked = mark(pushed, {});
		const repicked = ok(applySetPick(marked, 'a', 'a1'));
		expect(needsNewTake(repicked).size).toBe(0);
		expect(fixesForTake(repicked, 'a2').map((fix) => fix.reason)).toEqual(['Hand morphs at frame 73']);
	});

	test('a marker on a missing shot’s text card asks for no new take: there is no take under it', () => {
		const withSlate = ok(applyPushCut(base, { cut_id: 'cut-1', name: 'Trailer', entries: [{ card_id: 'a', asset_id: slateAssetId('a'), in_s: 0, out_s: 2 }, { card_id: 'b', asset_id: 'b1', in_s: 0, out_s: 3 }] }, newId, NOW));
		expect(takeFixes(mark(withSlate, { frame: 12 }))).toEqual([]);
		// The take after it is still flagged.
		expect(takeFixes(mark(withSlate, { frame: 72 })).map((fix) => [fix.asset_id, fix.frame])).toEqual([['b1', 25]]);
	});

	test('a new take landing as the pick clears it too', () => {
		const marked = mark(pushed, {});
		const landed = { ...marked, assets: [...marked.assets, video('a3', 'a')] };
		expect(needsNewTake(landed).size).toBe(0);
	});

	test('the same marker carried into the next version is listed once', () => {
		const marked = mark(pushed, {});
		const next = ok(applyUnlockCut(ok(applyLockCut(marked, 'cut-1', NOW)), 'cut-1', NOW, newId));
		expect(takeFixes(next)).toHaveLength(1);
	});

	test('the reason keeps a frame the note already names, and says the kind when there is no note', () => {
		expect(fixReason('foot clips the kerb at frame 12.', 'technical', 40)).toBe('Foot clips the kerb at frame 12');
		expect(fixReason('  ', 'continuity', 40)).toBe('Continuity problem at frame 40');
	});
});
