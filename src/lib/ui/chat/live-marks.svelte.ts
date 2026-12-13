/**
 * Marks for Gemini Live (R&D, 2026-12-11): while a Gemini Live call is on, the operator can draw on the picture
 * ("this right here", a circle round a hand) and the voice sees the marks on the frames it gets. Strokes are kept in
 * screen coordinates as drawn and mapped onto the picture when a frame is grabbed. They fade after a while, so an old
 * circle never points at a new shot.
 */
export type MarkPoint = { x: number; y: number };

/** How long marks stay after the last stroke. */
export const MARKS_LAST_MS = 20_000;

class LiveMarks {
	/** Offered only during a Gemini Live call (set by the call). */
	offered = $state(false);
	/** The pen is on: pointer drags on the picture draw instead of clicking through. */
	pen = $state(false);
	strokes = $state<MarkPoint[][]>([]);
	/** When the last stroke ended (0: none); the call starts frames when the operator draws. */
	drawnAt = $state(0);
	private timer: ReturnType<typeof setTimeout> | null = null;

	start(point: MarkPoint) { this.strokes = [...this.strokes, [point]]; }
	extend(point: MarkPoint) {
		const last = this.strokes.at(-1);
		if (!last) return;
		this.strokes = [...this.strokes.slice(0, -1), [...last, point]];
	}
	end() {
		this.drawnAt = Date.now();
		if (this.timer) clearTimeout(this.timer);
		this.timer = setTimeout(() => this.clear(), MARKS_LAST_MS);
	}
	clear() {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.strokes = [];
	}
	/** The call ended: no pen, no marks. */
	reset() { this.offered = false; this.pen = false; this.clear(); this.drawnAt = 0; }
}

export const liveMarks = new LiveMarks();
