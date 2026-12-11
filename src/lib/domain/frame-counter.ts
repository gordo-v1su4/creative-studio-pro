import { fractionAtProgram, programElapsed, type SpeedPoint } from '../media/speed-curve';
import { rampChunks } from './sound';
import { trimRange } from './export';

/**
 * The frame counter (Editor 3, ADR 0015): which shot is on screen and which frame of its take, counted from the take's
 * first frame (`PCK_0010 · 112/265`), plus the cut's timecode. The players draw it over the picture; the low-res mp4
 * the Editor watches has the same counter burnt in, so the operator and the Editor point at the same frames. Deliver
 * never draws it: it re-renders from the full-resolution takes (domain/export).
 */

/** One cut entry as the counter needs it: its shot code, kept span, ramp, and its take's frame rate and length. */
export interface CounterEntry {
	code: string;
	in_s: number;
	out_s: number;
	speed?: SpeedPoint[];
	/** The take's frame rate (the player reads it from the decoded frames, the server from ffprobe). */
	fps: number;
	/** The take's whole length; null when it is not known. */
	duration_s: number | null;
	/** A missing shot, played as its text card: it has no take, so no frame number. */
	slate?: boolean;
}

export interface CounterReading {
	index: number;
	code: string;
	/** 1-based frame within the take. */
	frame: number;
	/** Frames in the whole take, or null when its length is not known. */
	total: number | null;
	/** Seconds into the take. */
	source_s: number;
	slate: boolean;
}

const EPSILON = 1e-6;

/** The frame of a take at `source_s` seconds into it, counted from 1 at its first frame. */
export const takeFrame = (source_s: number, fps: number) => Math.floor(Math.max(0, source_s) * fps + EPSILON) + 1;

/** How many frames a take of `duration_s` has, or null when its length is not known. */
export const takeFrames = (duration_s: number | null | undefined, fps: number) =>
	duration_s && duration_s > 0 ? Math.max(1, Math.round(duration_s * fps)) : null;

/** The counter as it is drawn: `PCK_0010 · 112/265`. */
export function counterText(reading: Pick<CounterReading, 'code' | 'frame' | 'total' | 'slate'>): string {
	if (reading.slate) return `${reading.code} · missing shot`;
	return `${reading.code} · ${reading.frame}${reading.total === null ? '' : `/${reading.total}`}`;
}

/**
 * What the counter reads at `program_s` seconds into the cut. A cut point belongs to the entry that starts there; a
 * ramp is followed through its curve, so the frame is the take's own, not the program time's. Past the end it reads
 * the last kept frame.
 */
export function counterAt(entries: readonly CounterEntry[], program_s: number): CounterReading | null {
	if (!entries.length) return null;
	let start = 0;
	for (const [index, entry] of entries.entries()) {
		const span = Math.max(0, entry.out_s - entry.in_s);
		const length = programElapsed(entry.speed, span);
		const last = index === entries.length - 1;
		if (program_s < start + length || last) {
			const past = program_s >= start + length;
			const fps = entry.fps > 0 ? entry.fps : 24;
			const source = past ? Math.max(entry.in_s, entry.out_s - 0.5 / fps) : entry.in_s + fractionAtProgram(entry.speed, span, Math.max(0, program_s - start)) * span;
			const total = takeFrames(entry.duration_s, fps);
			const frame = total === null ? takeFrame(source, fps) : Math.min(total, takeFrame(source, fps));
			return { index, code: entry.code, frame, total, source_s: source, slate: !!entry.slate };
		}
		start += length;
	}
	return null;
}

// --- The burnt-in counter for the Editor's low-res mp4.

/** The size the Editor watches at: small, cheap to upload, still legible with the counter on. */
export const COUNTER_SIZE = { width: 640, height: 360 } as const;

/** A path inside an ffmpeg filter argument: forward slashes, colons and quotes escaped. */
const filterPath = (path: string) => path.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
/** A shot code made safe to sit inside drawtext's quoted text (no quotes, colons, percent signs or backslashes). */
const safeCode = (code: string) => code.replace(/[^A-Za-z0-9_. -]/g, '') || 'no code';

const box = (font: string) => `fontfile='${filterPath(font)}':fontsize=15:fontcolor=0xe8e4de:box=1:boxcolor=0x000000@0.6:boxborderw=5`;

/**
 * One entry baked small for the Editor: its kept span, its ramp rendered in, the counter drawn on every frame from the
 * take's own timestamp (before the ramp retimes it, so the number is the source frame whatever the curve does), on the
 * frame grid the join uses. The same shape as the Deliver bake (domain/export bakePlan), but small and labelled.
 */
export function counterBakePlan(input: { file: string; entry: CounterEntry; frames: number; fps: number; output: string; font: string }): string[] {
	const { entry, fps } = input;
	const takeFps = entry.fps > 0 ? entry.fps : 24;
	const total = takeFrames(entry.duration_s, takeFps);
	const code = safeCode(entry.code);
	// The same sum as takeFrame, at the full rate: 23.976 written for 24000/1001 read one frame low from frame 2 on.
	const text = entry.slate ? `${code} · missing shot` : `${code} · %{eif\\:floor(t*${takeFps}+${EPSILON.toFixed(6)})+1\\:d}${total === null ? '' : `/${total}`}`;
	const label = `drawtext=${box(input.font)}:x=10:y=10:text='${text}'`;
	const chunks = rampChunks(entry, 0.25).map((chunk, i) => ({ ...chunk, label: `p${i}` }));
	const { width, height } = COUNTER_SIZE;
	// Made small first, so the counter is drawn at the size it is watched at.
	const small = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
	const pieces = chunks.map((chunk, i) => `[0:v]${trimRange(chunk, i === 0, takeFps)},${small},${label},setpts=(PTS-STARTPTS)/${chunk.rate}[${chunk.label}]`);
	const joined = chunks.length > 1 ? `${chunks.map((c) => `[${c.label}]`).join('')}concat=n=${chunks.length}:v=1:a=0[joined]` : null;
	const graph = [...pieces, ...(joined ? [joined] : []), `[${joined ? 'joined' : chunks[0].label}]fps=${fps},tpad=stop_mode=clone:stop=2,format=yuv420p[v]`].join(';');
	return ['-y', '-v', 'error', '-i', input.file, '-filter_complex', graph, '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-r', String(fps), '-frames:v', String(input.frames), input.output];
}

/**
 * The Editor's mp4: the small bakes back to back with the cut's timecode (mm:ss:ff, as the player's transport shows
 * it) drawn top right, and the given sound (the version's mix) or none.
 */
export function counterJoinPlan(input: { intermediates: string[]; audio?: string | null; fps: number; output: string; font: string }): string[] {
	const k = input.intermediates.length;
	const fps = Math.max(1, Math.round(input.fps));
	const args = ['-y', '-v', 'error'];
	for (const file of input.intermediates) args.push('-i', file);
	if (input.audio) args.push('-i', input.audio);
	const pad = (expr: string) => `%{eif\\:${expr}\\:d\\:2}`;
	const clock = `${pad(`floor(n/${fps * 60})`)}\\:${pad(`mod(floor(n/${fps}),60)`)}\\:${pad(`mod(n,${fps})`)}`;
	const graph = `${input.intermediates.map((_, i) => `[${i}:v]`).join('')}concat=n=${k}:v=1:a=0,drawtext=${box(input.font)}:x=w-tw-10:y=10:text='${clock}'[v]`;
	args.push('-filter_complex', graph, '-map', '[v]');
	if (input.audio) args.push('-map', `${k}:a`, '-c:a', 'aac', '-b:a', '96k', '-shortest');
	else args.push('-an');
	args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart', input.output);
	return args;
}
