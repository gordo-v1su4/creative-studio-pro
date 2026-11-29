import { describe, expect, test } from 'bun:test';
import { cutFps, edgeTargets, placeEdge, rulerTicks, wholeFrame } from '../../src/lib/domain/cut-edits';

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
