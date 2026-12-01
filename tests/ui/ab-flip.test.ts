import { describe, expect, test } from 'bun:test';
import { abFlip, abFrame, abOther } from '../../src/lib/ui/cut/ab-flip';
import type { Cut, CutEntry } from '../../src/lib/domain/schemas';

const entry = (id: string, out_s: number): CutEntry => ({ entry_id: id, card_id: `c${id}`, asset_id: `a${id}`, in_s: 0, out_s });
const cut = (id: string, entries: CutEntry[], over: Partial<Cut> = {}): Cut => ({
	cut_id: id, name: id, version: 1, locked: false, entries,
	created_at: '2026-11-20T10:00:00.000Z', updated_at: '2026-11-20T10:00:00.000Z', ...over
});

const mine = cut('mine', [entry('1', 4), entry('2', 4)], { version: 3 });
const older = cut('copy-a', [entry('1', 4), entry('2', 4)], { copied_from: { cut_id: 'mine', version: 1, by: 'editor' }, created_at: '2026-11-21T10:00:00.000Z' });
const newer = cut('copy-b', [entry('1', 4)], { copied_from: { cut_id: 'mine', version: 2, by: 'editor' }, created_at: '2026-11-22T10:00:00.000Z' });
const duplicate = cut('dup', [entry('1', 4)], { copied_from: { cut_id: 'mine', version: 2, by: 'operator' }, created_at: '2026-11-23T10:00:00.000Z' });
const cuts = [mine, older, newer, duplicate];

describe('the A/B flip', () => {
	test("from an Editor's copy the other side is the operator's cut it was made from", () => {
		expect(abOther(cuts, older)?.cut_id).toBe('mine');
		expect(abOther(cuts, newer)?.cut_id).toBe('mine');
	});

	test("from the operator's cut: the copy last flipped from, else its newest Editor's copy (never a plain duplicate)", () => {
		expect(abOther(cuts, mine)?.cut_id).toBe('copy-b');
		expect(abOther(cuts, mine, 'copy-a')?.cut_id).toBe('copy-a');
		expect(abOther(cuts, mine, 'dup')?.cut_id).toBe('copy-b');
	});

	test('nothing to flip to: a cut with no Editor copy, a duplicate, a copy whose cut is gone', () => {
		expect(abOther([older], older)).toBeNull();
		expect(abOther(cuts, duplicate)).toBeNull();
		expect(abOther([mine, duplicate], mine)).toBeNull();
	});

	test('the frame stays the same, or lands on the last frame of a shorter cut', () => {
		expect(abFrame(30, mine, 24)).toBe(30);
		expect(abFrame(150, newer, 24)).toBe(95);
		expect(abFrame(-3, newer, 24)).toBe(0);
	});

	test('a flip keeps the playhead on its frame, in program seconds', () => {
		const flipped = abFlip(cuts, older, 2.51, 24);
		expect(flipped?.cut.cut_id).toBe('mine');
		expect(flipped?.seconds).toBeCloseTo(60.5 / 24);
		expect(abFlip(cuts, mine, 6, 24, 'copy-b')?.seconds).toBeCloseTo(95.5 / 24);
		expect(abFlip([older], older, 1, 24)).toBeNull();
	});
});
