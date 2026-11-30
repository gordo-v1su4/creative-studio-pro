import { describe, expect, test } from 'bun:test';
import { applyLockCut, applyPushCut, applyUnlockCut, cutsOf } from '../../src/lib/domain/cuts';
import { applyAddMarker, applyEditMarker, applyRemoveMarker, copyMarkers, frameAt, markerSeconds, markersOf, type MarkerInput } from '../../src/lib/domain/markers';
import { markerSchema, type ProductionState, type StoryCard } from '../../src/lib/domain/schemas';
import type { TakeResult } from '../../src/lib/domain/takes';

const NOW = '2026-11-30T08:00:00.000Z';
const LATER = '2026-11-30T09:00:00.000Z';
const beat = (id: string): StoryCard => ({ card_id: id, order: 0, title: id, beat: id, purpose: 'Story', duration_ms: 3000, image_prompt: '', video_prompt: '', status: 'draft' });
const base: ProductionState = {
	status: 'draft', title: 'T', logline: '', premise: '', theme: '', updated_at: null,
	cards: [beat('a')],
	assets: [{ asset_id: 'a1', card_id: 'a', kind: 'video', name: 'a1', mime_type: 'video/mp4', url: '/files/a1', created_at: NOW }]
};

const ok = (result: TakeResult) => { if (!result.ok) throw new Error(result.message); return result.production; };
let n = 0;
const newId = () => `m${++n}`;
const pushed = ok(applyPushCut(base, { cut_id: 'cut-1', name: 'Trailer', entries: [{ card_id: 'a', asset_id: 'a1', in_s: 0, out_s: 4 }] }, newId, NOW));
const input = (extra: Partial<MarkerInput> = {}): MarkerInput => ({ marker_id: 'mk1', version: 1, frame: 48, fps: 24, kind: 'note', author: 'operator', note: ' their foot looks weird ', ...extra });
const cut = (production: ProductionState) => cutsOf(production)[0];

describe('markers on a cut version', () => {
	test('adding pins an open marker at a frame of the version, note trimmed, and it is a valid marker', () => {
		const marked = cut(ok(applyAddMarker(pushed, 'cut-1', input(), NOW)));
		const [marker] = markersOf(marked, 1);
		expect(marker).toMatchObject({ marker_id: 'mk1', version: 1, frame: 48, kind: 'note', author: 'operator', note: 'their foot looks weird', state: 'open' });
		expect(markerSchema.safeParse(marker).success).toBe(true);
		expect(markerSeconds(marker)).toBe(2);
	});

	test('a version the cut does not have, a duplicate id or an unknown cut is refused', () => {
		expect(applyAddMarker(pushed, 'cut-1', input({ version: 3 }), NOW)).toMatchObject({ ok: false, message: 'Trailer has no v3' });
		const once = ok(applyAddMarker(pushed, 'cut-1', input(), NOW));
		expect(applyAddMarker(once, 'cut-1', input(), NOW).ok).toBe(false);
		expect(applyAddMarker(pushed, 'nope', input(), NOW).ok).toBe(false);
	});

	test('a locked version takes markers: they are not picture', () => {
		const locked = ok(applyLockCut(pushed, 'cut-1', NOW));
		expect(applyAddMarker(locked, 'cut-1', input(), NOW).ok).toBe(true);
	});

	test('markers read in frame order, per version', () => {
		let production = ok(applyAddMarker(pushed, 'cut-1', input({ marker_id: 'late', frame: 90 }), NOW));
		production = ok(applyAddMarker(production, 'cut-1', input({ marker_id: 'early', frame: 10, author: 'editor', kind: 'continuity' }), NOW));
		expect(markersOf(cut(production), 1).map((m) => m.marker_id)).toEqual(['early', 'late']);
		expect(markersOf(cut(production), 2)).toEqual([]);
	});

	test('editing changes kind, note, frame and state, and nothing else', () => {
		const added = ok(applyAddMarker(pushed, 'cut-1', input(), NOW));
		const edited = cut(ok(applyEditMarker(added, 'cut-1', 'mk1', { kind: 'technical', note: ' morphing hand ', frame: 50 }, LATER)));
		expect(markersOf(edited, 1)[0]).toMatchObject({ kind: 'technical', note: 'morphing hand', frame: 50, author: 'operator', state: 'open', created_at: NOW, updated_at: LATER });
		expect(applyEditMarker(added, 'cut-1', 'nope', { note: 'x' }, LATER).ok).toBe(false);
	});

	test('state goes open → kept, reverted or denied, and back', () => {
		let production = ok(applyAddMarker(pushed, 'cut-1', input({ author: 'editor', kind: 'change' }), NOW));
		for (const state of ['kept', 'reverted', 'denied', 'open'] as const) {
			production = ok(applyEditMarker(production, 'cut-1', 'mk1', { state }, LATER));
			expect(markersOf(cut(production), 1)[0].state).toBe(state);
		}
	});

	test('deleting removes only that marker; the last one leaves no markers field', () => {
		let production = ok(applyAddMarker(pushed, 'cut-1', input(), NOW));
		production = ok(applyAddMarker(production, 'cut-1', input({ marker_id: 'mk2', frame: 5 }), NOW));
		production = ok(applyRemoveMarker(production, 'cut-1', 'mk1', LATER));
		expect(markersOf(cut(production), 1).map((m) => m.marker_id)).toEqual(['mk2']);
		production = ok(applyRemoveMarker(production, 'cut-1', 'mk2', LATER));
		expect(cut(production).markers).toBeUndefined();
		expect(applyRemoveMarker(production, 'cut-1', 'mk2', LATER).ok).toBe(false);
	});

	test('copying a version gives new ids on the new version, same frames, kinds, authors, notes and states', () => {
		let production = ok(applyAddMarker(pushed, 'cut-1', input(), NOW));
		production = ok(applyEditMarker(production, 'cut-1', 'mk1', { state: 'kept' }, NOW));
		production = ok(applyAddMarker(production, 'cut-1', input({ marker_id: 'mk2', frame: 5, author: 'editor', kind: 'continuity' }), NOW));
		const copies = copyMarkers(cut(production), 1, 4, () => 'copy', LATER);
		expect(copies.map(({ marker_id, version, frame, kind, author, state }) => ({ marker_id, version, frame, kind, author, state }))).toEqual([
			{ marker_id: 'copy', version: 4, frame: 5, kind: 'continuity', author: 'editor', state: 'open' },
			{ marker_id: 'copy', version: 4, frame: 48, kind: 'note', author: 'operator', state: 'kept' }
		]);
		expect(markersOf(cut(production), 1)).toHaveLength(2);
	});

	test('unlocking starts the next version with a copy of the locked version\'s markers; the locked ones stay', () => {
		let production = ok(applyAddMarker(pushed, 'cut-1', input(), NOW));
		production = ok(applyLockCut(production, 'cut-1', NOW));
		production = ok(applyUnlockCut(production, 'cut-1', LATER, () => 'next'));
		expect(markersOf(cut(production), 1).map((m) => m.marker_id)).toEqual(['mk1']);
		expect(markersOf(cut(production), 2)).toMatchObject([{ marker_id: 'next', frame: 48, note: 'their foot looks weird' }]);
	});

	test('frameAt floors to the whole frame without losing one to float error', () => {
		expect(frameAt(2, 24)).toBe(48);
		expect(frameAt(0.1 * 3, 30)).toBe(9);
		expect(frameAt(-1, 24)).toBe(0);
	});
});
