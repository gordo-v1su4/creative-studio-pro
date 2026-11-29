/**
 * Edits on a cut's entries, in whole frames (spec: Cut editing tools, #75). Pure: the player and the
 * timeline call it, nothing here touches the DOM. Later tickets add split, run moves, drops and ramps.
 */

/** The cut's frame rate: the rate most of its takes report, 24 when they report none. */
export function cutFps(rates: Array<number | undefined>): number {
	const counts = new Map<number, number>();
	for (const rate of rates) if (rate && Number.isFinite(rate) && rate > 0) counts.set(rate, (counts.get(rate) ?? 0) + 1);
	let best = 24;
	let most = 0;
	for (const [rate, count] of counts) if (count > most) { best = rate; most = count; }
	return best;
}

/** A time put on the nearest frame boundary, never below zero. */
export function wholeFrame(seconds: number, fps: number): number {
	return Math.max(0, Math.round(seconds * fps + 1e-9)) / fps;
}

/** What a trimmed edge can snap to, in program time: every other entry's start and end, and the playhead. */
export function edgeTargets(starts: number[], lengths: number[], skip: number, playhead: number): number[] {
	const targets: number[] = [];
	const add = (t: number) => { if (Number.isFinite(t) && !targets.some((have) => Math.abs(have - t) < 1e-6)) targets.push(t); };
	starts.forEach((start, i) => { if (i !== skip) { add(start); add(start + lengths[i]); } });
	add(playhead);
	return targets;
}

/**
 * Where a dragged edge lands: on a whole frame, then on the nearest snap target within the tolerance (itself put on a
 * frame). `free` (Alt held) turns snapping off; the frame stays whole. Snaps and tolerance are in the edge's own seconds.
 */
export function placeEdge(seconds: number, { fps, snaps = [], tolerance = 0, free = false }: { fps: number; snaps?: number[]; tolerance?: number; free?: boolean }): number {
	const framed = wholeFrame(seconds, fps);
	if (free || tolerance <= 0) return framed;
	let best: number | null = null;
	for (const snap of snaps) if (Math.abs(snap - seconds) <= tolerance && (best === null || Math.abs(snap - seconds) < Math.abs(best - seconds))) best = snap;
	return best === null ? framed : wholeFrame(best, fps);
}

/** The smallest gap between ruler labels, in pixels. */
const LABEL_PX = 56;
/** The smallest gap between ruler ticks; a tick per frame once frames are this far apart. */
const TICK_PX = 6;

/** Steps in frames a ruler can count in: whole divisors of a second, then whole seconds. */
function steps(fps: number): number[] {
	const second = Math.max(1, Math.round(fps));
	const divisors = Array.from({ length: second }, (_, i) => i + 1).filter((n) => second % n === 0);
	return [...divisors, ...[2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].map((n) => n * second)];
}

/**
 * The frame ruler for a stretch of the cut: a label every `label` frames (never closer than 56px), a tick every
 * `minor` frames (a tick per frame when zoomed in far enough), and the ticks inside `from`..`to` seconds.
 */
export function rulerTicks({ from, to, pxPerSecond, fps }: { from: number; to: number; pxPerSecond: number; fps: number }): {
	label: number;
	minor: number;
	ticks: Array<{ frame: number; label: boolean }>;
} {
	const pxPerFrame = pxPerSecond / fps;
	const all = steps(fps);
	const label = all.find((n) => n * pxPerFrame >= LABEL_PX) ?? all.at(-1)!;
	const minor = all.find((n) => n * pxPerFrame >= TICK_PX && label % n === 0) ?? label;
	const first = Math.ceil((from * fps - 1e-6) / minor) * minor;
	const last = Math.floor((to * fps + 1e-6) / minor) * minor;
	const ticks: Array<{ frame: number; label: boolean }> = [];
	for (let frame = Math.max(0, first); frame <= last; frame += minor) ticks.push({ frame, label: frame % label === 0 });
	return { label, minor, ticks };
}
