/**
 * Edits on a cut's entries, in whole frames (spec: Cut editing tools, #75). Pure: the player and the
 * timeline call it, nothing here touches the DOM.
 */
import { fitSpeed, isFlat, normalizeSpeed, programElapsed, rateAt, simplifySpeed, type SpeedPoint } from '../media/speed-curve';

/** The cut's frame rate when no take reports one (spec: Cut editing tools). */
export const DEFAULT_FPS = 24;

/** The cut's frame rate: the rate most of its takes report, DEFAULT_FPS when they report none. */
export function cutFps(rates: Array<number | undefined>): number {
	const counts = new Map<number, number>();
	for (const rate of rates) if (rate && Number.isFinite(rate) && rate > 0) counts.set(rate, (counts.get(rate) ?? 0) + 1);
	let best = DEFAULT_FPS;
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
 * Take seconds that play in `program` seconds of the cut on an entry with this ramp. A ramp is laid over the kept span,
 * so trimming stretches it, and the entry's length moves by the same factor everywhere: at 2× an edge moved 2 take
 * seconds moves the entry's edge 1 program second.
 */
export function takeSecondsFor(speed: readonly SpeedPoint[] | null | undefined, program: number): number {
	if (isFlat(speed)) return program;
	return program / programElapsed(speed, 1);
}

/**
 * The snap targets for trimming entry `clip`'s edge, as take seconds for that edge: each lands the entry's edge exactly
 * on a target in program time, through the entry's ramp. Trimming out, the entry's start holds; trimming in, its end
 * holds (inTrimStarts), so either way the edge is moved by the program distance to the target.
 */
export function edgeSnaps(starts: number[], lengths: number[], clip: number, playhead: number, edge: 'in' | 'out', take: { in: number; out: number; speed?: readonly SpeedPoint[] | null }): number[] {
	const origin = starts[clip] + (edge === 'out' ? lengths[clip] : 0);
	return edgeTargets(starts, lengths, clip, playhead).map((at) => take[edge] + takeSecondsFor(take.speed, at - origin));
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

/**
 * Where the entries sit, in program seconds, while entry `clip`'s in-edge is dragged (V1S-557). `before` is its length
 * when the drag started and `now` its length under the pointer. Trimming in, the edge moves with the pointer: the
 * entry's end and every later entry stay put, leaving a gap the release closes. Pulled out past where it started there
 * is no room on the left, so the entry keeps its start and the later entries make room.
 */
export function inTrimStarts(starts: number[], clip: number, before: number, now: number): number[] {
	const shift = now - before;
	return starts.map((start, i) => (i === clip ? start + Math.max(0, -shift) : i > clip ? start + Math.max(0, shift) : start));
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

/**
 * Picked entries (CONTEXT.md): the entry ids picked on the timeline in cut order, the entry a shift-click runs from
 * (the last one clicked without Shift), and the selected entry (the last one clicked, whose speed ramp shows).
 */
export type Picking = { picked: string[]; anchor: string | null; selected: string | null };

/**
 * A click on an entry. 'only' (a plain click) picks just it; 'run' (Shift) picks every entry from the anchor to it;
 * 'toggle' (Cmd/Ctrl) adds or removes it. Ids not in the cut fall out of the picking.
 */
export function pickEntries(state: Picking, ids: string[], clicked: string, mode: 'only' | 'run' | 'toggle'): Picking {
	const inCut = (picked: Iterable<string>) => { const set = new Set(picked); return ids.filter((id) => set.has(id)); };
	if (!ids.includes(clicked)) return { ...state, picked: inCut(state.picked) };
	if (mode === 'run' && state.anchor && ids.includes(state.anchor)) {
		const [a, b] = [ids.indexOf(state.anchor), ids.indexOf(clicked)].sort((x, y) => x - y);
		return { picked: ids.slice(a, b + 1), anchor: state.anchor, selected: clicked };
	}
	if (mode === 'toggle') {
		const had = state.picked.includes(clicked);
		const picked = inCut(had ? state.picked.filter((id) => id !== clicked) : [...state.picked, clicked]);
		// Removing one keeps the selection when it is still picked, else falls to the last picked; adding selects it.
		// The anchor follows the selection either way, so a later Shift-run starts from a picked entry.
		let selected: string | null = clicked;
		if (had) {
			const keep = state.selected !== null && state.selected !== clicked && picked.includes(state.selected);
			selected = keep ? state.selected : picked.at(-1) ?? null;
		}
		return { picked, anchor: selected, selected };
	}
	return { picked: [clicked], anchor: clicked, selected: clicked };
}

/** The picked entries as one side-by-side run: where it starts and how many, or null when there is a gap or none. */
export function pickedRun(ids: string[], picked: string[]): { from: number; count: number } | null {
	const at = picked.map((id) => ids.indexOf(id)).filter((i) => i >= 0).sort((a, b) => a - b);
	if (!at.length || at.length !== picked.length) return null;
	return at.every((i, n) => i === at[0] + n) ? { from: at[0], count: at.length } : null;
}

/** Move `count` entries starting at `from` as one block, to place `to` among the entries left once the run is lifted out. */
export function moveRun<T>(list: T[], from: number, count: number, to: number): T[] {
	const next = [...list];
	const run = next.splice(from, count);
	next.splice(Math.min(Math.max(0, to), next.length), 0, ...run);
	return next;
}

/** The entries left once the picked ones are dropped. A cut keeps at least one: with every entry picked, the first stays. */
export function dropPicked<T extends { id: string }>(list: T[], picked: string[]): T[] {
	const gone = new Set(picked);
	const kept = list.filter((entry) => !gone.has(entry.id));
	return kept.length ? kept : list.slice(0, 1);
}

/**
 * Whether Undo, Redo and Split are open: only on a cut that is unlocked, writable and not a match preview, and never
 * while the Modify window is open, so the entries can't change under what it will keep or put back.
 */
export function cutEditsOpen({ cut, frozen, readOnly, matchPreview, modifying }: { cut: boolean; frozen: boolean; readOnly: boolean; matchPreview: boolean; modifying: boolean }): boolean {
	return cut && !frozen && !readOnly && !matchPreview && !modifying;
}

/** Nearest an entry can be split to either of its edges, in frames. */
export const SPLIT_MARGIN = 2;

/**
 * Split an entry in two at `at` (take seconds, where the playhead stands): the first half keeps the entry's id and ends
 * on the frame boundary before the frame shown, the second (`newId`) starts there. Both play the same take, and a ramp
 * is divided so the halves play as the whole did. Null within 2 frames of either edge (V1S-560).
 */
export function splitEntry<T extends { id: string; in: number; out: number; speed?: SpeedPoint[] | undefined }>(entry: T, at: number, fps: number, newId: string): [T, T] | null {
	const cut = splitPoint(entry, at, fps);
	if (cut === null) return null;
	const round = (n: number) => Math.round(n * 1e6) / 1e6;
	const [first, second] = layRamp(entry.speed, [cut - entry.in, entry.out - cut]);
	return [
		{ ...entry, out: round(cut), speed: first },
		{ ...entry, id: newId, in: round(cut), speed: second }
	];
}

/** Where a split at `at` (take seconds) would cut the entry, or null within 2 frames of an edge. Cheap: no ramp work. */
export function splitPoint(entry: { in: number; out: number }, at: number, fps: number): number | null {
	const cut = Math.floor(at * fps + 1e-6) / fps;
	if (entry.out - entry.in <= 0 || cut - entry.in < SPLIT_MARGIN / fps - 1e-6 || entry.out - cut < SPLIT_MARGIN / fps - 1e-6) return null;
	return cut;
}

/** Where each of a run's entries sits in the run's curve (x 0..1 over their kept spans laid end to end). */
function runBounds(spans: number[]): Array<[number, number]> {
	const total = spans.reduce((sum, span) => sum + Math.max(0, span), 0);
	let from = 0;
	return spans.map((span) => {
		const to = total > 0 ? from + Math.max(0, span) / total : from;
		const bounds: [number, number] = [from, to];
		from = to;
		return bounds;
	});
}

/**
 * One ramp laid across a run of entries (their kept spans `spans`, in take seconds): each entry's own piece of it,
 * undefined where the piece is flat (V1S-561). Split uses it too, with the two halves as the run.
 */
export function layRamp(curve: SpeedPoint[] | undefined, spans: number[]): Array<SpeedPoint[] | undefined> {
	if (isFlat(curve)) return spans.map(() => undefined);
	const anchors = normalizeSpeed(curve).map((p) => p.x);
	return runBounds(spans).map(([from, to]) => {
		const width = to - from;
		if (width <= 0) return undefined;
		const piece = fitSpeed((x) => rateAt(curve, from + x * width), anchors.map((x) => (x - from) / width));
		return isFlat(piece) ? undefined : piece;
	});
}

/** A run's pieces joined back into the one curve shown across the run; undefined when every piece is flat. */
export function joinRamps(pieces: Array<SpeedPoint[] | undefined>, spans: number[]): SpeedPoint[] | undefined {
	if (pieces.every((piece) => isFlat(piece))) return undefined;
	const bounds = runBounds(spans);
	const target = (x: number) => {
		const i = Math.max(0, bounds.findIndex(([from, to], n) => x < to || n === bounds.length - 1));
		const [from, to] = bounds[i];
		return rateAt(pieces[i], to > from ? (x - from) / (to - from) : 0);
	};
	// A jump between two pieces is kept as a steep step just before the boundary.
	const STEP = 0.002;
	const points = pieces.flatMap((piece, i) => {
		const [from, to] = bounds[i];
		const last = i === pieces.length - 1;
		return normalizeSpeed(piece).map((p) => ({ x: p.x === 1 && !last ? Math.max(from, to - STEP) : from + p.x * (to - from), rate: p.rate }));
	});
	const joined = simplifySpeed(points, target);
	return isFlat(joined) ? undefined : joined;
}
