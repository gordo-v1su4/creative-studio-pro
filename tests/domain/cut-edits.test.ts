import { describe, expect, test } from 'bun:test';
import { cutEditsOpen, cutFps, dropPicked, edgeSnaps, edgeTargets, takeSecondsFor, inTrimStarts, joinRamps, layRamp, moveRun, pickedRun, pickEntries, placeEdge, rulerTicks, splitEntry, wholeFrame } from '../../src/lib/domain/cut-edits';
import { programElapsed, rateAt, type SpeedPoint } from '../../src/lib/media/speed-curve';

describe('cutFps', () => {
	test('24 when the takes say nothing', () => {
		expect(cutFps([])).toBe(24);
		expect(cutFps([0, undefined, NaN])).toBe(24);
	});
	test('the takes’ own rate when they agree', () => {
		expect(cutFps([30, 30, 30])).toBe(30);
	});
	test('the most common rate when they differ, ties to the first seen', () => {
		expect(cutFps([25, 30, 30])).toBe(30);
		expect(cutFps([25, 30])).toBe(25);
	});
});

describe('wholeFrame', () => {
	test('rounds to the nearest frame boundary', () => {
		expect(wholeFrame(1.01, 24)).toBe(1);
		expect(wholeFrame(1.03, 24)).toBeCloseTo(25 / 24, 9);
		expect(wholeFrame(12.34, 24) * 24).toBeCloseTo(296, 9);
	});
	test('never goes below zero', () => {
		expect(wholeFrame(-0.5, 24)).toBe(0);
	});
});

describe('edgeTargets', () => {
	const starts = [0, 2, 5];
	const lengths = [2, 3, 1.5];
	test('the other entries’ edges and the playhead, without the trimmed entry’s own', () => {
		expect(edgeTargets(starts, lengths, 1, 3.3)).toEqual([0, 2, 5, 6.5, 3.3]);
	});
	test('shared edges are listed once', () => {
		expect(edgeTargets(starts, lengths, 2, 0)).toEqual([0, 2, 5]);
	});
});

describe('edgeSnaps (trim snaps on ramped clips, PR #86 review)', () => {
	const twoX: SpeedPoint[] = [{ x: 0, rate: 2 }, { x: 1, rate: 2 }];
	const ramp: SpeedPoint[] = [{ x: 0, rate: 1 }, { x: 1, rate: 2 }];
	// Entry 1 keeps 4s of take (1s→5s); at 2× it plays for 2s of the cut, from 2s to 4s.
	const starts = [0, 2, 4];
	const lengths = [2, 2, 3];

	test('at 1× an edge moves one take second per program second, as before', () => {
		const clip = { in: 1, out: 3, speed: undefined };
		expect(edgeSnaps([0, 2, 4], [2, 2, 3], 1, 0, 'out', clip)).toEqual(edgeTargets([0, 2, 4], [2, 2, 3], 1, 0).map((at) => 3 + (at - 4)));
		expect(edgeSnaps([0, 2, 4], [2, 2, 3], 1, 0, 'in', clip)).toEqual(edgeTargets([0, 2, 4], [2, 2, 3], 1, 0).map((at) => 1 + (at - 2)));
		expect(takeSecondsFor(undefined, 1.5)).toBe(1.5);
	});

	test('on a 2× ramp a snapped out-edge ends the entry exactly on the target', () => {
		const clip = { in: 1, out: 5, speed: twoX };
		const targets = edgeTargets(starts, lengths, 1, 3.5);
		const snaps = edgeSnaps(starts, lengths, 1, 3.5, 'out', clip);
		targets.forEach((target, i) => {
			if (snaps[i] <= clip.in) return;
			expect(starts[1] + programElapsed(twoX, snaps[i] - clip.in)).toBeCloseTo(target, 9);
		});
		// The next entry's end (7s) is 3 program seconds past this end: 6 take seconds at 2×.
		expect(snaps[targets.indexOf(7)]).toBeCloseTo(11, 9);
	});

	test('on a 2× ramp a snapped in-edge starts the entry exactly on the target, its end held', () => {
		const clip = { in: 1, out: 5, speed: twoX };
		const end = starts[1] + lengths[1];
		const targets = edgeTargets(starts, lengths, 1, 3.5);
		const snaps = edgeSnaps(starts, lengths, 1, 3.5, 'in', clip);
		const at = targets.indexOf(3.5);
		expect(end - programElapsed(twoX, clip.out - snaps[at])).toBeCloseTo(3.5, 9);
		expect(snaps[at]).toBeCloseTo(4, 9);
	});

	test('a ramp from 1× to 2× is mapped through its own curve', () => {
		const clip = { in: 0, out: 4, speed: ramp };
		const length = programElapsed(ramp, 4);
		const snaps = edgeSnaps([0, 1], [1, length], 1, 0, 'out', clip);
		snaps.forEach((snap, i) => {
			const target = edgeTargets([0, 1], [1, length], 1, 0)[i];
			if (snap > clip.in) expect(1 + programElapsed(ramp, snap - clip.in)).toBeCloseTo(target, 9);
		});
	});

	test('a drag moves the edge by the take seconds its ramp plays in that many program seconds', () => {
		expect(takeSecondsFor(twoX, 1)).toBeCloseTo(2, 9);
		expect(takeSecondsFor(ramp, programElapsed(ramp, 1))).toBeCloseTo(1, 9);
	});
});

describe('placeEdge', () => {
	test('lands on a whole frame with nothing to snap to', () => {
		expect(placeEdge(1.01, { fps: 24 })).toBe(1);
	});
	test('snaps to a target within the tolerance, on a whole frame', () => {
		expect(placeEdge(2.04, { fps: 24, snaps: [2.1], tolerance: 0.1 })).toBeCloseTo(50 / 24, 9);
	});
	test('takes the nearest of several targets', () => {
		expect(placeEdge(3, { fps: 24, snaps: [2.95, 3.08], tolerance: 0.1 })).toBeCloseTo(71 / 24, 9);
	});
	test('ignores targets outside the tolerance', () => {
		expect(placeEdge(3, { fps: 24, snaps: [3.5], tolerance: 0.1 })).toBe(3);
	});
	test('free (Alt) turns snapping off but keeps whole frames', () => {
		expect(placeEdge(2.04, { fps: 24, snaps: [2.1], tolerance: 0.1, free: true }) * 24).toBeCloseTo(49, 9);
	});
});

describe('rulerTicks', () => {
	test('a tick per frame when frames are far enough apart, labels sparser', () => {
		const ruler = rulerTicks({ from: 0, to: 0.5, pxPerSecond: 240, fps: 24 });
		expect(ruler.minor).toBe(1);
		expect(ruler.ticks.length).toBe(13);
		const labels = ruler.ticks.filter((t) => t.label).map((t) => t.frame);
		expect(labels).toEqual([0, 6, 12]);
	});
	test('zoomed out: whole-second labels at least, no per-frame ticks', () => {
		const ruler = rulerTicks({ from: 0, to: 60, pxPerSecond: 15, fps: 24 });
		expect(ruler.minor).toBeGreaterThan(1);
		expect(ruler.label % 24).toBe(0);
		expect(ruler.label * (15 / 24)).toBeGreaterThanOrEqual(56);
	});
	test('labels never sit closer than the minimum spacing', () => {
		for (const px of [5, 20, 60, 200, 900]) {
			const { label } = rulerTicks({ from: 0, to: 10, pxPerSecond: px, fps: 24 });
			expect(label * (px / 24)).toBeGreaterThanOrEqual(56);
		}
	});
	test('only the visible window is ticked, on the step grid', () => {
		const ruler = rulerTicks({ from: 10, to: 11, pxPerSecond: 240, fps: 24 });
		expect(ruler.ticks[0].frame).toBe(240);
		expect(ruler.ticks.at(-1)!.frame).toBe(264);
		expect(ruler.ticks.every((t) => t.frame % ruler.minor === 0)).toBe(true);
	});
});

describe('pickEntries', () => {
	const ids = ['a', 'b', 'c', 'd', 'e'];
	const none = { picked: [], anchor: null, selected: null };
	test('a click picks only that entry and makes it the selected one', () => {
		expect(pickEntries({ picked: ['a', 'b'], anchor: 'a', selected: 'b' }, ids, 'd', 'only')).toEqual({ picked: ['d'], anchor: 'd', selected: 'd' });
	});
	test('shift-click picks every entry from the last clicked to this one, either way', () => {
		const one = pickEntries(none, ids, 'b', 'only');
		expect(pickEntries(one, ids, 'd', 'run')).toEqual({ picked: ['b', 'c', 'd'], anchor: 'b', selected: 'd' });
		expect(pickEntries(pickEntries(none, ids, 'd', 'only'), ids, 'a', 'run').picked).toEqual(['a', 'b', 'c', 'd']);
	});
	test('a second shift-click runs from the same last click, not the end of the run', () => {
		const run = pickEntries(pickEntries(none, ids, 'c', 'only'), ids, 'e', 'run');
		expect(pickEntries(run, ids, 'a', 'run').picked).toEqual(['a', 'b', 'c']);
	});
	test('shift-click with nothing clicked yet picks just that entry', () => {
		expect(pickEntries(none, ids, 'c', 'run')).toEqual({ picked: ['c'], anchor: 'c', selected: 'c' });
	});
	test('Cmd/Ctrl-click adds an entry, kept in cut order', () => {
		const one = pickEntries(none, ids, 'd', 'only');
		expect(pickEntries(one, ids, 'b', 'toggle')).toEqual({ picked: ['b', 'd'], anchor: 'b', selected: 'b' });
	});
	test('Cmd/Ctrl-click on a picked entry removes it; the selected one falls back to another picked entry', () => {
		const two = { picked: ['b', 'd'], anchor: 'b', selected: 'b' };
		expect(pickEntries(two, ids, 'b', 'toggle')).toEqual({ picked: ['d'], anchor: 'd', selected: 'd' });
		expect(pickEntries({ picked: ['d'], anchor: 'd', selected: 'd' }, ids, 'd', 'toggle')).toEqual(none);
	});
	test('entries no longer in the cut drop out of the picking', () => {
		expect(pickEntries({ picked: ['x', 'b'], anchor: 'x', selected: 'x' }, ids, 'c', 'toggle').picked).toEqual(['b', 'c']);
	});
});

describe('pickedRun', () => {
	const ids = ['a', 'b', 'c', 'd', 'e'];
	test('side-by-side picked entries are a run: where it starts and how many', () => {
		expect(pickedRun(ids, ['b', 'c', 'd'])).toEqual({ from: 1, count: 3 });
		expect(pickedRun(ids, ['e'])).toEqual({ from: 4, count: 1 });
	});
	test('a gap, or nothing picked, is no run', () => {
		expect(pickedRun(ids, ['a', 'c'])).toBeNull();
		expect(pickedRun(ids, [])).toBeNull();
		expect(pickedRun(ids, ['z'])).toBeNull();
	});
});

describe('moveRun', () => {
	const list = ['a', 'b', 'c', 'd', 'e'];
	test('moves a run as one block to a place among the other entries', () => {
		expect(moveRun(list, 1, 2, 3)).toEqual(['a', 'd', 'e', 'b', 'c']);
		expect(moveRun(list, 3, 2, 0)).toEqual(['d', 'e', 'a', 'b', 'c']);
	});
	test('a run of one moves like a single entry', () => {
		expect(moveRun(list, 0, 1, 2)).toEqual(['b', 'c', 'a', 'd', 'e']);
	});
	test('dropping a run back where it was changes nothing', () => {
		expect(moveRun(list, 1, 2, 1)).toEqual(list);
	});
	test('places past the end land at the end; the input is left alone', () => {
		const copy = [...list];
		expect(moveRun(copy, 0, 2, 99)).toEqual(['c', 'd', 'e', 'a', 'b']);
		expect(copy).toEqual(list);
	});
});

describe('dropPicked', () => {
	const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
	test('drops every picked entry', () => {
		expect(dropPicked(list, ['b', 'd']).map((e) => e.id)).toEqual(['a', 'c']);
	});
	test('never drops the last entry: with everything picked, the first stays', () => {
		expect(dropPicked(list, ['a', 'b', 'c', 'd']).map((e) => e.id)).toEqual(['a']);
		expect(dropPicked([{ id: 'a' }], ['a']).map((e) => e.id)).toEqual(['a']);
	});
	test('nothing picked drops nothing', () => {
		expect(dropPicked(list, []).map((e) => e.id)).toEqual(['a', 'b', 'c', 'd']);
	});
});

describe('inTrimStarts', () => {
	const starts = [0, 2, 5, 9];
	test('trimming in: the entry’s start follows the edge, its end and every later entry stay put', () => {
		// Entry 1 was 3s long (2..5); trimmed to 2s its block sits 3..5, leaving a 1s gap before it.
		expect(inTrimStarts(starts, 1, 3, 2)).toEqual([0, 3, 5, 9]);
	});
	test('pulled out past where it started: the entry keeps its start and the later entries make room', () => {
		expect(inTrimStarts(starts, 1, 3, 4)).toEqual([0, 2, 6, 10]);
	});
	test('unchanged length leaves the layout as it was', () => {
		expect(inTrimStarts(starts, 2, 4, 4)).toEqual(starts);
	});
	test('earlier entries never move', () => {
		expect(inTrimStarts(starts, 3, 2, 0.5).slice(0, 3)).toEqual([0, 2, 5]);
	});
});

describe('splitEntry (V1S-560)', () => {
	const fps = 24;
	const entry = { id: 'e1', in: 1, out: 4, speed: undefined as SpeedPoint[] | undefined };

	test('cuts the trim in two at the playhead, on the frame it shows', () => {
		const halves = splitEntry(entry, (48 + 0.5) / fps, fps, 'e2')!;
		expect(halves[0]).toEqual({ id: 'e1', in: 1, out: 2, speed: undefined });
		expect(halves[1]).toEqual({ id: 'e2', in: 2, out: 4, speed: undefined });
	});

	test('is refused within 2 frames of either edge', () => {
		expect(splitEntry(entry, 1 + 1.5 / fps, fps, 'e2')).toBeNull();
		expect(splitEntry(entry, 4 - 0.5 / fps, fps, 'e2')).toBeNull();
		expect(splitEntry(entry, 4 - 1.5 / fps, fps, 'e2')).not.toBeNull();
		expect(splitEntry(entry, 1 + 2 / fps, fps, 'e2')).not.toBeNull();
	});

	test('divides a ramp so the halves play as the whole did', () => {
		const speed = [{ x: 0, rate: 1 }, { x: 0.5, rate: 3 }, { x: 1, rate: 1.5 }];
		const ramped = { ...entry, speed };
		const [a, b] = splitEntry(ramped, 2.2, fps, 'e2')!;
		const whole = programElapsed(speed, 3);
		expect(programElapsed(a.speed, a.out - a.in) + programElapsed(b.speed, b.out - b.in)).toBeCloseTo(whole, 2);
		// The rate at every moment is the same as before.
		for (const t of [1.1, 1.6, 2.1, 2.5, 3, 3.9]) {
			const half = t < a.out ? a : b;
			expect(rateAt(half.speed, (t - half.in) / (half.out - half.in))).toBeCloseTo(rateAt(speed, (t - 1) / 3), 1);
		}
	});

	test('a flat half stays flat', () => {
		const speed = [{ x: 0, rate: 1 }, { x: 0.5, rate: 1 }, { x: 0.75, rate: 2.5 }, { x: 1, rate: 2.5 }];
		const [a, b] = splitEntry({ ...entry, speed }, 2.4, fps, 'e2')!;
		expect(a.speed).toBeUndefined();
		expect(b.speed).toBeDefined();
	});
});

describe('layRamp and joinRamps (V1S-561)', () => {
	const curve = [{ x: 0, rate: 1 }, { x: 0.4, rate: 2.5 }, { x: 1, rate: 1 }];

	test('a ramp laid across a run plays the same through each entry', () => {
		const spans = [2, 1, 3];
		const pieces = layRamp(curve, spans);
		expect(pieces).toHaveLength(3);
		const whole = programElapsed(curve, 6);
		expect(pieces.reduce((sum, piece, i) => sum + programElapsed(piece, spans[i]), 0)).toBeCloseTo(whole, 2);
		expect(rateAt(pieces[1], 0.4)).toBeCloseTo(rateAt(curve, (2 + 0.4) / 6), 1);
	});

	test('joined back, the pieces give the curve again', () => {
		const spans = [2, 1, 3];
		const joined = joinRamps(layRamp(curve, spans), spans)!;
		for (const x of [0, 0.1, 0.33, 0.4, 0.5, 0.8, 1]) expect(rateAt(joined, x)).toBeCloseTo(rateAt(curve, x), 1);
		expect(joined.length).toBeLessThanOrEqual(6);
	});

	test('a flat run lays flat pieces and joins to no ramp', () => {
		expect(layRamp(undefined, [1, 2])).toEqual([undefined, undefined]);
		expect(joinRamps([undefined, undefined], [1, 2])).toBeUndefined();
	});

	test('one ramped entry beside a flat one joins into one curve', () => {
		const joined = joinRamps([[{ x: 0, rate: 2 }, { x: 1, rate: 2 }], undefined], [1, 1])!;
		expect(rateAt(joined, 0.25)).toBeCloseTo(2, 1);
		expect(rateAt(joined, 0.75)).toBeCloseTo(1, 1);
	});
});

describe('cutEditsOpen (V1S-558, V1S-560, V1S-561)', () => {
	const open = { cut: true, frozen: false, readOnly: false, matchPreview: false, modifying: false };

	test('an open, unlocked cut can be undone, redone and split', () => {
		expect(cutEditsOpen(open)).toBe(true);
	});

	test('not while the Modify window is open: Keep is one undo step and Cancel puts back what it held', () => {
		expect(cutEditsOpen({ ...open, modifying: true })).toBe(false);
	});

	test('not on a locked, read-only or previewed cut, nor on anything that is not a cut', () => {
		expect(cutEditsOpen({ ...open, frozen: true })).toBe(false);
		expect(cutEditsOpen({ ...open, readOnly: true })).toBe(false);
		expect(cutEditsOpen({ ...open, matchPreview: true })).toBe(false);
		expect(cutEditsOpen({ ...open, cut: false })).toBe(false);
	});
});
