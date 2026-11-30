import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { Project } from '$lib/domain/schemas';
import { cutVersionEntries, cutsOf } from '$lib/domain/cuts';
import { cutFps } from '$lib/domain/cut-edits';
import { frameGrid } from '$lib/domain/export';
import { counterBakePlan, counterJoinPlan, type CounterEntry } from '$lib/domain/frame-counter';
import { CLIP_MAX_S } from '$lib/domain/editor';
import { shortName, shotCode } from '$lib/domain/shot-card';
import { isSlateId } from '$lib/domain/slate';
import { runFfmpeg } from './ffmpeg';
import { ensureSlate, font } from './slate';

type Failure = { ok: false; message: string };

/** A video's frame rate and length, from ffprobe. */
export function probeVideo(file: string): Promise<{ fps: number; duration_s: number | null }> {
	return new Promise((done, fail) => execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate,r_frame_rate:format=duration', '-of', 'json', file], { timeout: 30_000, windowsHide: true }, (error, out) => {
		if (error) return fail(new Error(`ffprobe could not read ${file}`));
		const info = JSON.parse(out) as { streams?: Array<{ avg_frame_rate?: string; r_frame_rate?: string }>; format?: { duration?: string } };
		const stream = info.streams?.[0];
		let fps = 24;
		for (const rate of [stream?.avg_frame_rate, stream?.r_frame_rate]) {
			const [n, d] = (rate ?? '').split('/').map(Number);
			if (n > 0 && d > 0) { fps = n / d; break; }
		}
		const duration = Number(info.format?.duration);
		done({ fps, duration_s: Number.isFinite(duration) && duration > 0 ? duration : null });
	}));
}

/**
 * The low-res mp4 the Editor watches (ADR 0015): one cut version, each entry baked small with its shot code and take
 * frame burnt in, the cut's timecode over the whole, at the cut's frame rate (the rate most takes have, as the player
 * counts). `audio` is the version's mix when it has one. Writes `output`; nothing else in the project changes. Never
 * used for Deliver, which bakes from the full-resolution takes without a counter (server/export).
 */
export async function burnCounterCut(
	projectRoot: string, project: Project,
	input: { cut_id: string; version: number; output: string; audio?: string | null }
): Promise<{ ok: true; file: string; entries: CounterEntry[]; fps: number; frames: number } | Failure> {
	const cut = cutsOf(project.production).find((entry) => entry.cut_id === input.cut_id);
	if (!cut) return { ok: false, message: 'That cut is not in the project' };
	const entries = cutVersionEntries(cut, input.version);
	if (!entries?.length) return { ok: false, message: `The cut has no version ${input.version} with entries` };
	const fontFile = await font();
	if (!fontFile) return { ok: false, message: 'No font found to draw the frame counter (looked for DejaVu Sans, Segoe UI and Arial)' };

	const files = resolve(join(projectRoot, project.project_id, 'files'));
	const prefix = `/api/projects/${project.project_id}/files/`;
	const local = (url: string) => {
		if (!url.startsWith(prefix)) return null;
		const file = resolve(join(files, decodeURIComponent(url.slice(prefix.length))));
		return file.startsWith(files + sep) ? file : null;
	};

	const sources: string[] = [];
	const counted: CounterEntry[] = [];
	for (const entry of entries) {
		const card = project.production.cards.find((c) => c.card_id === entry.card_id);
		const code = card ? shortName(shotCode(project, card)) : entry.card_id;
		const slate = isSlateId(entry.asset_id);
		const take = slate ? null : project.production.assets.find((asset) => asset.asset_id === entry.asset_id);
		const source = slate ? (await ensureSlate(projectRoot, project, entry.card_id)).file : take ? local(take.url) : null;
		if (!source) return { ok: false, message: `${code}: its take isn't a file in the project` };
		const probed = await probeVideo(source);
		sources.push(source);
		counted.push({ code, in_s: entry.in_s, out_s: entry.out_s, speed: entry.speed, fps: probed.fps, duration_s: take?.duration_s ?? probed.duration_s, slate });
	}

	const fps = Math.round(cutFps(counted.filter((c) => !c.slate).map((c) => c.fps)));
	const grid = frameGrid(counted, fps);
	await mkdir(dirname(input.output), { recursive: true });
	const work = await mkdtemp(join(dirname(input.output), '.counter-'));
	try {
		const parts: string[] = [];
		for (const [i, entry] of counted.entries()) {
			const part = join(work, `${String(i + 1).padStart(3, '0')}.mp4`);
			await runFfmpeg(counterBakePlan({ file: sources[i], entry, frames: grid[i].frames, fps, output: part, font: fontFile }), 300_000);
			parts.push(part);
		}
		await runFfmpeg(counterJoinPlan({ intermediates: parts, audio: input.audio ?? null, fps, output: input.output, font: fontFile }), 600_000);
		return { ok: true, file: input.output, entries: counted, fps, frames: grid.reduce((sum, g) => sum + g.frames, 0) };
	} catch (cause) {
		return { ok: false, message: `The counter render failed: ${cause instanceof Error ? cause.message : 'ffmpeg error'}` };
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

/**
 * One take, small and short, with its own frame counter burnt in (Editor 7): the clip the Editor's second look watches
 * when it compares the other takes of a shot it flagged. The take's own trim, at most CLIP_MAX_S; no sound.
 */
export async function clipTake(projectRoot: string, project: Project, input: { asset_id: string; output: string }): Promise<{ ok: true; file: string } | Failure> {
	const take = project.production.assets.find((asset) => asset.asset_id === input.asset_id);
	if (!take || take.kind !== 'video') return { ok: false, message: 'That take is not a video in the project' };
	const fontFile = await font();
	if (!fontFile) return { ok: false, message: 'No font found to draw the frame counter' };
	const files = resolve(join(projectRoot, project.project_id, 'files'));
	const prefix = `/api/projects/${project.project_id}/files/`;
	if (!take.url.startsWith(prefix)) return { ok: false, message: `${take.name} isn't a file in the project` };
	const source = resolve(join(files, decodeURIComponent(take.url.slice(prefix.length))));
	if (!source.startsWith(files + sep)) return { ok: false, message: `${take.name} isn't a file in the project` };
	try {
		const probed = await probeVideo(source);
		const duration = take.duration_s ?? probed.duration_s ?? CLIP_MAX_S;
		const in_s = Math.min(take.in_s ?? 0, Math.max(0, duration - 0.5));
		const out_s = Math.max(in_s + 0.5, Math.min(take.out_s ?? duration, in_s + CLIP_MAX_S, duration));
		const entry: CounterEntry = { code: shortName(take.name.replace(/\.[a-z0-9]+$/i, '')), in_s, out_s, fps: probed.fps, duration_s: duration, slate: false };
		const fps = Math.round(probed.fps > 0 ? probed.fps : 24);
		await mkdir(dirname(input.output), { recursive: true });
		await runFfmpeg(counterBakePlan({ file: source, entry, frames: Math.ceil((out_s - in_s) * fps), fps, output: input.output, font: fontFile }), 120_000);
		return { ok: true, file: input.output };
	} catch (cause) {
		return { ok: false, message: `${take.name}: the clip failed (${cause instanceof Error ? cause.message : 'ffmpeg error'})` };
	}
}
