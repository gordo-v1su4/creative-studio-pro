import { expect, test } from 'bun:test';
import { counterAt, counterBakePlan, counterJoinPlan, counterText, takeFrame, takeFrames, type CounterEntry } from '../../src/lib/domain/frame-counter';
import { bakePlan, mp4Plan } from '../../src/lib/domain/export';
import { programElapsed } from '../../src/lib/media/speed-curve';

const shot = (over: Partial<CounterEntry> = {}): CounterEntry => ({ code: 'PCK_0010', in_s: 0, out_s: 4, fps: 24, duration_s: 11.04, ...over });

test('a take is counted from its first frame, 1-based, against all of its frames', () => {
	expect(takeFrame(0, 24)).toBe(1);
	expect(takeFrame(1 / 24, 24)).toBe(2);
	expect(takeFrame(4.625, 24)).toBe(112);
	expect(takeFrames(11.04, 24)).toBe(265);
	expect(takeFrames(null, 24)).toBeNull();
	expect(counterText({ code: 'PCK_0010', frame: 112, total: 265, slate: false })).toBe('PCK_0010 · 112/265');
	expect(counterText({ code: 'PCK_0010', frame: 112, total: null, slate: false })).toBe('PCK_0010 · 112');
	expect(counterText({ code: 'PCK_0020', frame: 1, total: null, slate: true })).toBe('PCK_0020 · missing shot');
});

test('at an entry start the counter reads the trimmed-in frame of that take', () => {
	const entries = [shot({ in_s: 1.5, out_s: 3.5 }), shot({ code: 'PCK_0020', in_s: 2.25, out_s: 5 })];
	const first = counterAt(entries, 0)!;
	expect(first).toMatchObject({ index: 0, code: 'PCK_0010', frame: 37, total: 265 });
	// The cut point (2 s of program) belongs to the entry that starts there.
	const second = counterAt(entries, 2)!;
	expect(second).toMatchObject({ index: 1, code: 'PCK_0020', frame: 55 });
});

test('mid-entry the frame follows the take at 1×', () => {
	const entries = [shot({ in_s: 1.5, out_s: 3.5 }), shot({ code: 'PCK_0020', in_s: 2.25, out_s: 5 })];
	// 1 s into the first entry: source 2.5 s → frame 61.
	expect(counterAt(entries, 1.01)).toMatchObject({ index: 0, frame: 61 });
	// 0.5 s into the second: source 2.75 s → frame 67.
	expect(counterAt(entries, 2.51)).toMatchObject({ index: 1, frame: 67 });
});

test('across a speed ramp the counter reads the source frame, not the program time', () => {
	const fast = shot({ in_s: 0.52, out_s: 4.52, speed: [{ x: 0, rate: 2 }, { x: 1, rate: 2 }] });
	// At 2× one second of program is two seconds of take: source 2.52 s → frame 61, not 37.
	expect(counterAt([fast], 1)).toMatchObject({ frame: 61 });
	const ramp = shot({ in_s: 0.01, out_s: 4.01, speed: [{ x: 0, rate: 1 }, { x: 1, rate: 3 }] });
	const halfway = programElapsed(ramp.speed, 4, 0.5);
	expect(halfway).toBeLessThan(2);
	// Halfway through the kept span (source 2.01 s) whatever the curve did to program time.
	expect(counterAt([ramp], halfway)).toMatchObject({ frame: 49 });
	// The next entry starts where the ramped one's (shorter) program length ends.
	const next = shot({ code: 'PCK_0030', in_s: 0, out_s: 2 });
	expect(counterAt([ramp, next], programElapsed(ramp.speed, 4))).toMatchObject({ index: 1, code: 'PCK_0030', frame: 1 });
});

test('the end of the cut reads the last kept frame; an empty cut reads nothing', () => {
	expect(counterAt([shot({ in_s: 0, out_s: 2 })], 99)).toMatchObject({ frame: 48 });
	expect(counterAt([], 0)).toBeNull();
});

test('a missing shot reads as a slate', () => {
	expect(counterAt([shot({ code: 'PCK_0040', slate: true, duration_s: null })], 0.5)).toMatchObject({ code: 'PCK_0040', slate: true, total: null });
});

test('the low-res bake draws the counter from each frame of the take, before the ramp retimes it', () => {
	const plan = counterBakePlan({ file: 'take.mp4', entry: shot({ in_s: 0.5, out_s: 2.5 }), frames: 48, fps: 24, output: 'out.mp4', font: '/f/DejaVuSans.ttf' });
	const graph = plan[plan.indexOf('-filter_complex') + 1];
	// The take's own timestamp (t) drives the number, so a ramp never needs its own maths here.
	expect(graph).toContain('drawtext=');
	expect(graph).toContain('PCK_0010 · %{eif\\:floor(t*24+0.000001)+1\\:d}/265');
	expect(graph.indexOf('drawtext')).toBeLessThan(graph.indexOf('setpts'));
	expect(graph).toContain('scale=640:360');
	expect(plan).toContain('48');
	const slate = counterBakePlan({ file: 'slate.mp4', entry: shot({ code: 'PCK_0040', slate: true }), frames: 24, fps: 24, output: 's.mp4', font: '/f.ttf' });
	expect(slate[slate.indexOf('-filter_complex') + 1]).toContain('PCK_0040 · missing shot');
});

test('the join draws the cut timecode, and carries sound when there is some', () => {
	const silent = counterJoinPlan({ intermediates: ['a.mp4', 'b.mp4'], fps: 24, output: 'cut.mp4', font: '/f.ttf' });
	const graph = silent[silent.indexOf('-filter_complex') + 1];
	expect(graph).toContain('concat=n=2');
	expect(graph).toContain('floor(n/1440)');
	expect(silent).toContain('-an');
	const loud = counterJoinPlan({ intermediates: ['a.mp4'], audio: 'mix.m4a', fps: 24, output: 'cut.mp4', font: '/f.ttf' });
	expect(loud).toContain('1:a');
});

test('Deliver never draws the counter', () => {
	const bake = bakePlan({ file: 'take.mp4', in_s: 0, out_s: 2, output: 'x.mp4' });
	expect(bake.args.join(' ')).not.toContain('drawtext');
	expect(mp4Plan({ intermediates: ['x.mp4'], mix: 'mix.m4a', output: 'cut.mp4' }).join(' ')).not.toContain('drawtext');
});

// --- Cut time vs source time: the burnt-in counter and the bakes' trims land on the frames the player shows.

/** The common rates, each with the time base its files carry (pts per frame k is k * step). */
const RATES = [
	{ name: '24', fps: 24, tb: 1 / 12288, step: 512 },
	{ name: '23.976', fps: 24000 / 1001, tb: 1 / 24000, step: 1001 },
	{ name: '29.97', fps: 30000 / 1001, tb: 1 / 30000, step: 1001 },
	{ name: '30', fps: 30, tb: 1 / 15360, step: 512 }
];

/** The drawtext sum the bake writes, evaluated as ffmpeg does at a frame's timestamp t. */
const burnt = (graph: string, t: number) => {
	const [, rate, eps] = /floor\(t\*([0-9.]+)\+([0-9.]+)\)\+1/.exec(graph)!;
	return Math.floor(t * Number(rate) + Number(eps)) + 1;
};

/** The first frame ffmpeg's trim keeps: it reads start to the microsecond, rounds it to the time base, keeps pts at or past it. */
const firstKept = (start: string, tb: number, step: number) => {
	const startPts = Math.round(Math.round(Number(start) * 1e6) / 1e6 / tb);
	return Math.ceil(startPts / step - 1e-9) + 0;
};
const trimStart = (graph: string) => /trim=start=([0-9.]+)/.exec(graph)![1];

test('the burnt-in counter reads the frame the player shows, at 24, 23.976, 29.97 and 30', () => {
	for (const { name, fps, tb, step } of RATES) {
		const plan = counterBakePlan({ file: 'take.mp4', entry: shot({ fps, duration_s: null }), frames: 96, fps: 24, output: 'o.mp4', font: '/f.ttf' });
		const graph = plan[plan.indexOf('-filter_complex') + 1];
		for (let k = 0; k < 3000; k++) {
			const t = k * step * tb;
			expect({ name, k, frame: burnt(graph, t) }).toEqual({ name, k, frame: takeFrame(t, fps) });
			expect(takeFrame(t, fps)).toBe(k + 1);
		}
	}
});

test('a bake starts on the in-frame: never a frame late from rounding the start up, never a frame early', () => {
	for (const { name, fps, tb, step } of RATES) {
		for (let k = 0; k < 400; k++) {
			const in_s = k / fps;
			const plan = counterBakePlan({ file: 'take.mp4', entry: shot({ fps, in_s, out_s: in_s + 2 }), frames: 48, fps: 24, output: 'o.mp4', font: '/f.ttf' });
			expect({ name, k, first: firstKept(trimStart(plan[plan.indexOf('-filter_complex') + 1]), tb, step) }).toEqual({ name, k, first: k });
			// Deliver's bake, with the take's rate and without it.
			for (const rate of [fps, undefined]) {
				const bake = bakePlan({ file: 'a.mp4', in_s, out_s: in_s + 2, output: 'o.mp4', fps: rate });
				expect({ name, k, rate, first: firstKept(trimStart(bake.args[bake.args.indexOf('-filter_complex') + 1]), tb, step) }).toEqual({ name, k, rate, first: k });
			}
		}
	}
	// 23.976, frame 7 (0.2919583 s): rounding to 0.2920 dropped it.
	const seventh = bakePlan({ file: 'a.mp4', in_s: 7 / (24000 / 1001), out_s: 2, output: 'o.mp4' });
	expect(seventh.args.join(' ')).toContain('trim=start=0.2919:');
	// An in-point stored inside its frame (0.042 at 24 fps is frame 2's 0.041667) still starts on that frame.
	const inside = bakePlan({ file: 'a.mp4', in_s: 0.042, out_s: 2, output: 'o.mp4', fps: 24 });
	expect(firstKept(trimStart(inside.args[inside.args.indexOf('-filter_complex') + 1]), 1 / 12288, 512)).toBe(1);
	// The frame count is the played length, as before.
	expect(seventh.frames).toBe(bakePlan({ file: 'a.mp4', in_s: 0.2919583, out_s: 2, output: 'o.mp4' }).frames);
});

test('a ramp’s pieces meet on the same floored point, so no frame is kept twice or lost between them', () => {
	const ramp = [{ x: 0, rate: 1 }, { x: 1, rate: 2 }];
	const bake = bakePlan({ file: 'a.mp4', in_s: 0.3, out_s: 3.3, speed: ramp, output: 'o.mp4', fps: 24 });
	const graph = bake.args[bake.args.indexOf('-filter_complex') + 1];
	const pieces = [...graph.matchAll(/trim=start=([0-9.]+):end=([0-9.]+)/g)].map((m) => [m[1], m[2]]);
	expect(pieces.length).toBeGreaterThan(1);
	for (let i = 1; i < pieces.length; i++) expect(pieces[i][0]).toBe(pieces[i - 1][1]);
});
