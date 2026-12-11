import { programElapsed, type SpeedPoint } from '../media/speed-curve';
import { rampChunks } from './sound';
import type { ProductionAsset } from './schemas';

/**
 * Export (V1S-130), pure: render plans (ffmpeg arguments) for the per-entry
 * intermediates with trims and speed ramps baked in and for the MP4, and the
 * FCPXML that DaVinci Resolve imports as a timeline. Everything is on one
 * frame grid so the timeline and the files agree exactly.
 */

export const EXPORT_FPS = 24;
export const EXPORT_SIZE = { width: 1920, height: 1080 } as const;

/** Seconds → whole frames at the export rate. */
export const toFrames = (seconds: number) => Math.max(1, Math.round(seconds * EXPORT_FPS));
/**
 * Each entry on the export frame grid: its first frame and its length. The cut points are the
 * plan's running times rounded to whole frames, so rounding never piles up along a cut: every
 * cut point stays within half a frame of the plan, and the picture (bakes) and the sound (mix)
 * use the same points. Rounding each entry's own length instead drifted up to half a frame per
 * entry, which put the sound out of sync further into a long cut.
 */
export function frameGrid(entries: ReadonlyArray<{ in_s: number; out_s: number; speed?: SpeedPoint[] }>, fps: number = EXPORT_FPS): Array<{ start: number; frames: number }> {
	let planned = 0, previous = 0;
	return entries.map((entry) => {
		planned += programElapsed(entry.speed, entry.out_s - entry.in_s);
		const end = Math.max(previous + 1, Math.round(planned * fps));
		const row = { start: previous, frames: end - previous };
		previous = end;
		return row;
	});
}

/**
 * A time written into ffmpeg's trim filter. trim keeps a frame whose timestamp is at or past `start` and before `end`,
 * so a time rounded up drops the frame that sits on it (frame 7 at 23.976 is 0.2919583 s; 0.2920 dropped it). Floored
 * to the 4 decimals written, a time never lands after a frame it should keep, and a point shared by two ramp pieces
 * (one's end, the next one's start) splits them the same way on both sides.
 */
export const trimTime = (seconds: number) => (Math.floor(Math.max(0, seconds) * 1e4) / 1e4).toFixed(4);

/**
 * The in-point as trim's start. With the take's frame rate: the start of the frame the in-point falls in (the frame the
 * counter shows, domain/frame-counter takeFrame) less a quarter frame, so a timestamp the file's time base rounded down
 * still keeps the in-frame and the frame before it stays out. Without it, the in-point floored (trimTime).
 */
export function trimIn(seconds: number, fps?: number): string {
	if (!fps || !(fps > 0)) return trimTime(seconds);
	const frameStart = Math.floor(Math.max(0, seconds) * fps + 1e-6) / fps;
	return trimTime(frameStart - 0.25 / fps);
}

/** One ramp piece's trim: the first piece starts on the in-frame (trimIn), every other point is floored (trimTime). */
export const trimRange = (chunk: { from: number; to: number }, first: boolean, fps?: number) =>
	`trim=start=${first ? trimIn(chunk.from, fps) : trimTime(chunk.from)}:end=${trimTime(chunk.to)}`;

/** Frames → an FCPXML rational time. */
const t = (frames: number) => (frames === 0 ? '0s' : `${frames}/${EXPORT_FPS}s`);

/**
 * One entry baked to an intermediate: its kept span, its ramp rendered in
 * (each piece retimed), scaled and padded to the export frame, every frame a
 * keyframe so Resolve scrubs and cuts it cleanly. Its last frame is held for up
 * to two frames so a length rounded up on the grid never comes out short. Video only; sound comes
 * from the mix and stems.
 */
export function bakePlan(input: { file: string; in_s: number; out_s: number; speed?: SpeedPoint[]; output: string; frames?: number; /** The take's own frame rate, when known: the in-point starts on its frame. */ fps?: number }): { args: string[]; frames: number } {
	// Its length on the frame grid (frameGrid) when given, else its own played length rounded.
	const frames = input.frames ?? toFrames(programElapsed(input.speed, input.out_s - input.in_s));
	const chunks = rampChunks(input, 0.25).map((chunk, i) => ({ ...chunk, label: `p${i}` }));
	const { width, height } = EXPORT_SIZE;
	const pieces = chunks.map((chunk, i) => `[0:v]${trimRange(chunk, i === 0, input.fps)},setpts=(PTS-STARTPTS)/${chunk.rate}[${chunk.label}]`);
	const joined = chunks.length > 1 ? `${chunks.map((c) => `[${c.label}]`).join('')}concat=n=${chunks.length}:v=1:a=0[joined]` : null;
	const graph = [...pieces, ...(joined ? [joined] : []), `[${joined ? 'joined' : chunks[0].label}]fps=${EXPORT_FPS},tpad=stop_mode=clone:stop=2,scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v]`].join(';');
	return {
		frames,
		args: ['-y', '-v', 'error', '-i', input.file, '-filter_complex', graph, '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-g', '1', '-r', String(EXPORT_FPS), '-frames:v', String(frames), input.output]
	};
}

/** The MP4: the intermediates back to back, with the mix. */
export function mp4Plan(input: { intermediates: string[]; mix: string; output: string }): string[] {
	const k = input.intermediates.length;
	const args = ['-y', '-v', 'error'];
	for (const file of input.intermediates) args.push('-i', file);
	args.push('-i', input.mix);
	const graph = `${input.intermediates.map((_, i) => `[${i}:v]`).join('')}concat=n=${k}:v=1:a=0[v]`;
	args.push('-filter_complex', graph, '-map', '[v]', '-map', `${k}:a`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', input.output);
	return args;
}

const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** A local path as a file:// URL (Windows drive letters included). */
export function fileUrl(path: string): string {
	const slashed = path.replace(/\\/g, '/');
	return `file://${slashed.startsWith('/') ? '' : '/'}${slashed.split('/').map((part, i) => (i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join('/')}`;
}

export interface TimelineClip { name: string; file: string; frames: number }
export interface TimelineAudio { name: string; file: string; frames: number }

/**
 * FCPXML 1.9 for Resolve: one sequence on the export frame grid, the baked
 * clips in order on the spine (their trims and ramps are in the files), and
 * the mix and stems as connected audio under the first clip, each on its own
 * lane, running the length of the cut.
 */
export function buildFcpxml(input: { title: string; clips: TimelineClip[]; audio: TimelineAudio[] }): string {
	const { width, height } = EXPORT_SIZE;
	const total = input.clips.reduce((sum, clip) => sum + clip.frames, 0);
	const lines: string[] = [];
	lines.push('<?xml version="1.0" encoding="UTF-8"?>', '<!DOCTYPE fcpxml>', '<fcpxml version="1.9">', '\t<resources>');
	lines.push(`\t\t<format id="r0" name="FFVideoFormat${height}p${EXPORT_FPS}" frameDuration="1/${EXPORT_FPS}s" width="${width}" height="${height}"/>`);
	input.clips.forEach((clip, i) => {
		lines.push(`\t\t<asset id="v${i + 1}" name="${escapeXml(clip.name)}" start="0s" duration="${t(clip.frames)}" hasVideo="1" format="r0" hasAudio="0">`);
		lines.push(`\t\t\t<media-rep kind="original-media" src="${escapeXml(fileUrl(clip.file))}"/>`, '\t\t</asset>');
	});
	input.audio.forEach((track, i) => {
		lines.push(`\t\t<asset id="a${i + 1}" name="${escapeXml(track.name)}" start="0s" duration="${t(track.frames)}" hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000">`);
		lines.push(`\t\t\t<media-rep kind="original-media" src="${escapeXml(fileUrl(track.file))}"/>`, '\t\t</asset>');
	});
	lines.push('\t</resources>', '\t<library>', '\t\t<event name="Creative Studio Pro export">', `\t\t\t<project name="${escapeXml(input.title)}">`);
	lines.push(`\t\t\t\t<sequence format="r0" duration="${t(total)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`, '\t\t\t\t\t<spine>');
	let offset = 0;
	input.clips.forEach((clip, i) => {
		const open = `\t\t\t\t\t\t<asset-clip ref="v${i + 1}" name="${escapeXml(clip.name)}" offset="${t(offset)}" start="0s" duration="${t(clip.frames)}" format="r0" tcFormat="NDF"`;
		if (i === 0 && input.audio.length) {
			lines.push(`${open}>`);
			input.audio.forEach((track, a) => lines.push(`\t\t\t\t\t\t\t<asset-clip ref="a${a + 1}" lane="-${a + 1}" name="${escapeXml(track.name)}" offset="0s" start="0s" duration="${t(Math.min(track.frames, total))}"/>`));
			lines.push('\t\t\t\t\t\t</asset-clip>');
		} else lines.push(`${open}/>`);
		offset += clip.frames;
	});
	lines.push('\t\t\t\t\t</spine>', '\t\t\t\t</sequence>', '\t\t\t</project>', '\t\t</event>', '\t</library>', '</fcpxml>', '');
	return lines.join('\n');
}

/** The lines a render was asked for ("720p" → 720), or NaN when the resolution does not say. */
const renderedLines = (resolution: string | undefined) => Number(/^(\d+)p$/i.exec(resolution ?? '')?.[1] ?? Number.NaN);

/** Takes in the cut that aren't at full resolution yet: rendered under 1080p, or under 1080 lines. */
export function draftTakes(entries: Array<{ title: string; take: Pick<ProductionAsset, 'name' | 'height' | 'width' | 'generation'> | undefined }>): Array<{ title: string; name: string; why: string }> {
	return entries.flatMap(({ title, take }) => {
		if (!take) return [{ title, name: '(missing take)', why: 'the take is missing' }];
		if (renderedLines(take.generation?.resolution) < 1080) return [{ title, name: take.name, why: `rendered at ${take.generation?.resolution}; a 1080p take is a new render` }];
		const lines = Math.min(take.width ?? Infinity, take.height ?? Infinity);
		if (Number.isFinite(lines) && lines < 1080) return [{ title, name: take.name, why: `${take.width}×${take.height}, under 1080` }];
		return [];
	});
}
