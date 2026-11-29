/**
 * Clip speed ramps for review cuts. A ramp is a curve of playback rate over the kept span
 * (x = 0 at the in-point, 1 at the out-point). Rates only speed up — 1× to 3× — because
 * drafts often render in slow motion and the cut needs parts of them faster, never slower.
 * Interpolation is the monotone cubic beatsmaxxer-pro's timing curve uses, so the curve
 * never overshoots between anchors.
 */
export interface SpeedPoint {
	x: number;
	rate: number;
}

export const MIN_RATE = 1;
/** A ramp is made from 1× to 3× (V1S-561). */
export const MAX_RATE = 3;
/**
 * Ramps made before the 3× limit went up to 4×. They are read and played as they are; only keeping one in the Modify
 * window brings it into 1×–3× (clampSpeed), so nothing in a cut changes by itself.
 */
const PLAY_MAX = 4;
const STEPS = 256;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));

/** Sorted, clamped, de-duplicated, with anchors pinned at both ends of the span. */
export function normalizeSpeed(points: readonly SpeedPoint[] | null | undefined): SpeedPoint[] {
	const sorted = (points ?? []).map((p) => ({ x: clamp(p.x, 0, 1), rate: clamp(p.rate, MIN_RATE, PLAY_MAX) })).sort((a, b) => a.x - b.x);
	const result: SpeedPoint[] = [];
	for (const point of sorted) {
		if (result.length && Math.abs(result[result.length - 1].x - point.x) < 1e-6) result[result.length - 1] = point;
		else result.push(point);
	}
	if (!result.length || result[0].x > 0) result.unshift({ x: 0, rate: result[0]?.rate ?? 1 });
	if (result[result.length - 1].x < 1) result.push({ x: 1, rate: result[result.length - 1].rate });
	return result;
}

/** A ramp brought into the 1×–3× range, as it is kept from the Modify window. */
export function clampSpeed(points: readonly SpeedPoint[] | null | undefined): SpeedPoint[] {
	return normalizeSpeed(points).map((p) => ({ x: p.x, rate: Math.min(MAX_RATE, p.rate) }));
}

/** A rate as the curve editor sets it: on a quarter step, or (Alt held) anywhere, always within 1×–3×. */
export function snapRate(rate: number, free = false): number {
	return clamp(free ? rate : Math.round(rate * 4) / 4, MIN_RATE, MAX_RATE);
}

export function isFlat(points: readonly SpeedPoint[] | null | undefined): boolean {
	return normalizeSpeed(points).every((p) => Math.abs(p.rate - 1) < 1e-6);
}

function tangent(points: SpeedPoint[], i: number): number {
	if (i === 0 || i === points.length - 1) return 0;
	const h0 = points[i].x - points[i - 1].x;
	const h1 = points[i + 1].x - points[i].x;
	if (h0 <= 0 || h1 <= 0) return 0;
	const d0 = (points[i].rate - points[i - 1].rate) / h0;
	const d1 = (points[i + 1].rate - points[i].rate) / h1;
	if (d0 * d1 <= 0) return 0;
	const w0 = 2 * h1 + h0;
	const w1 = h1 + 2 * h0;
	return (w0 + w1) / (w0 / d0 + w1 / d1);
}

/** Playback rate at x (0..1 of the kept span). */
export function rateAt(points: readonly SpeedPoint[] | null | undefined, x: number): number {
	const p = normalizeSpeed(points);
	const at = clamp(x, 0, 1);
	let i = 0;
	while (i < p.length - 2 && at >= p[i + 1].x) i++;
	const a = p[i];
	const b = p[i + 1];
	const h = b.x - a.x;
	if (h <= 0) return a.rate;
	const t = (at - a.x) / h;
	const m0 = tangent(p, i) * h;
	const m1 = tangent(p, i + 1) * h;
	const delta = b.rate - a.rate;
	const rate = a.rate + t * (m0 + t * (3 * delta - 2 * m0 - m1 + t * (-2 * delta + m0 + m1)));
	return clamp(rate, MIN_RATE, PLAY_MAX);
}

/** Seconds of program time that the first `fraction` of a kept span of `span` seconds plays for. */
export function programElapsed(points: readonly SpeedPoint[] | null | undefined, span: number, fraction = 1): number {
	if (isFlat(points)) return span * clamp(fraction, 0, 1);
	const end = clamp(fraction, 0, 1);
	const steps = Math.max(1, Math.ceil(STEPS * end));
	const dx = end / steps;
	let sum = 0;
	for (let i = 0; i < steps; i++) sum += dx / rateAt(points, (i + 0.5) * dx);
	return span * sum;
}

/** Inverse of programElapsed: the span fraction reached after `seconds` of program time. */
export function fractionAtProgram(points: readonly SpeedPoint[] | null | undefined, span: number, seconds: number): number {
	if (span <= 0) return 0;
	if (isFlat(points)) return clamp(seconds / span, 0, 1);
	const dx = 1 / STEPS;
	let elapsed = 0;
	for (let i = 0; i < STEPS; i++) {
		const step = (span * dx) / rateAt(points, (i + 0.5) * dx);
		if (elapsed + step >= seconds) return clamp((i + (seconds - elapsed) / step) * dx, 0, 1);
		elapsed += step;
	}
	return 1;
}

/** Points spread over a span to measure how far one curve strays from another. */
const FIT_GRID = Array.from({ length: 129 }, (_, i) => i / 128);
/** How far a fitted curve may stray from what it stands for, in rate (×). */
const FIT_TOLERANCE = 0.01;
/** A ramp holds at most this many points (the cut entry schema's limit). */
const MAX_POINTS = 64;

function worstMiss(points: SpeedPoint[], target: (x: number) => number, xs: readonly number[] = FIT_GRID): { x: number; miss: number } {
	let worst = { x: 0, miss: 0 };
	for (const x of xs) {
		const miss = Math.abs(rateAt(points, x) - target(x));
		if (miss > worst.miss) worst = { x, miss };
	}
	return worst;
}

/**
 * A curve that plays like `target` (a rate for every x in 0..1): its points at `seeds` and both ends, plus as few
 * more as it takes to stay within a hundredth of a × of it everywhere. How a ramp is cut at a split or laid across a run.
 */
export function fitSpeed(target: (x: number) => number, seeds: readonly number[] = []): SpeedPoint[] {
	const at = (x: number) => ({ x, rate: target(x) });
	let points = normalizeSpeed([0, ...seeds.filter((x) => x > 0 && x < 1), 1].map(at));
	for (;;) {
		const worst = worstMiss(points, target);
		if (worst.miss <= FIT_TOLERANCE || points.length >= MAX_POINTS) return points;
		points = normalizeSpeed([...points, at(worst.x)]);
	}
}

/**
 * The fewest of `points` that still play like `target`: from the two ends, the point that brings the curve closest to
 * it is added, again and again, until the curve stays within a few hundredths of a × everywhere.
 */
export function simplifySpeed(points: readonly SpeedPoint[], target: (x: number) => number, tolerance = FIT_TOLERANCE * 3): SpeedPoint[] {
	const all = normalizeSpeed(points);
	const xs = [...FIT_GRID, ...all.map((p) => p.x)];
	let kept = [all[0], all[all.length - 1]];
	let rest = all.slice(1, -1);
	let miss = worstMiss(kept, target, xs).miss;
	while (miss > tolerance && rest.length) {
		let best = { at: 0, miss: Infinity };
		rest.forEach((point, at) => {
			const tried = worstMiss(normalizeSpeed([...kept, point]), target, xs).miss;
			if (tried < best.miss) best = { at, miss: tried };
		});
		kept = normalizeSpeed([...kept, rest[best.at]]);
		rest = rest.filter((_, n) => n !== best.at);
		miss = best.miss;
	}
	return kept;
}
