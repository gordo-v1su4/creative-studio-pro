import { execFile } from 'node:child_process';
import type { Cut, Project, ProductionAsset } from '$lib/domain/schemas';
import { cutsOf } from '$lib/domain/cuts';
import { isSlateId } from '$lib/domain/slate';
import { shotCode } from '$lib/domain/shot-card';
import { fractionAtProgram, programElapsed } from '$lib/media/speed-curve';
import type { ModelImage } from './model-provider';

/**
 * Frames of the playing cut, for "let me watch it" (Live chat, ADR 0014; sent to the Agent in ticket 9). Frames
 * are taken only when asked: nothing here runs with an ordinary Agent turn. `count` stills are spread evenly over
 * a stretch of program time; each is the source frame the cut shows at that moment (trims and ramps applied).
 */
export const MAX_FRAMES = 24;

export type FrameSample = {
	/** Program seconds in the cut. */
	at_s: number;
	entry_index: number;
	card_id: string;
	asset_id: string;
	/** Seconds into the take's own file. */
	source_s: number;
	/** The shot has no take yet: the cut shows its slate, which has no frame to grab. */
	slate: boolean;
};

type Failure = { ok: false; message: string };

function entriesOf(cut: Cut, version: number | null | undefined) {
	if (!version || version === cut.version) return cut.entries;
	return cut.versions?.find((entry) => entry.version === version)?.entries ?? null;
}

/** Where each still is taken: pure, so the spread and the ramp maths are tested without video. */
export function framePlan(project: Project, input: { cut_id: string; version?: number | null; from_s: number; to_s: number; count: number }): { ok: true; samples: FrameSample[] } | Failure {
	const cut = cutsOf(project.production).find((entry) => entry.cut_id === input.cut_id);
	if (!cut) return { ok: false, message: 'That cut is not in the project' };
	const entries = entriesOf(cut, input.version);
	if (!entries) return { ok: false, message: `The cut has no version ${input.version}` };
	const count = Math.round(input.count);
	if (count < 1 || count > MAX_FRAMES) return { ok: false, message: `Ask for 1 to ${MAX_FRAMES} frames` };
	const lengths = entries.map((entry) => programElapsed(entry.speed, entry.out_s - entry.in_s));
	const total = lengths.reduce((sum, length) => sum + length, 0);
	const from = Math.max(0, input.from_s);
	const to = Math.min(total, input.to_s);
	if (!(to > from)) return { ok: false, message: 'That stretch is not inside the cut' };
	// Centred in equal slices, so one frame is the middle of the stretch and none sits on a cut point at the end.
	const times = Array.from({ length: count }, (_, i) => from + ((i + 0.5) * (to - from)) / count);
	const samples: FrameSample[] = [];
	for (const at of times) {
		let start = 0;
		for (const [index, entry] of entries.entries()) {
			const end = start + lengths[index];
			if (at < end || index === entries.length - 1) {
				const span = entry.out_s - entry.in_s;
				const fraction = fractionAtProgram(entry.speed, span, Math.min(at - start, lengths[index]));
				samples.push({ at_s: at, entry_index: index, card_id: entry.card_id, asset_id: entry.asset_id, source_s: entry.in_s + fraction * span, slate: isSlateId(entry.asset_id) });
				break;
			}
			start = end;
		}
	}
	return { ok: true, samples };
}

export type CutFrame = { at_s: number; code: string; title: string; image: ModelImage | null };

export interface CutFrameDeps {
	/** The take's file, as a path or URL ffmpeg can read; null when it can't be found. */
	sourceFor: (asset: ProductionAsset) => Promise<string | null> | string | null;
	/** One frame of `source` at `seconds`, as a JPEG. */
	grab?: (source: string, seconds: number) => Promise<Uint8Array>;
}

/** How many ffmpeg grabs run at once: quicker than one after another, without a burst of 24 processes. */
export const GRAB_PARALLEL = 4;

/**
 * Stills for a stretch of the cut, labelled by shot code, in program order. A slate or a take that can't be found
 * or read gives no image; the other stills still come back.
 */
export async function grabCutFrames(deps: CutFrameDeps, project: Project, input: Parameters<typeof framePlan>[1]): Promise<{ ok: true; frames: CutFrame[] } | Failure> {
	const plan = framePlan(project, input);
	if (!plan.ok) return plan;
	const grab = deps.grab ?? grabFrame;
	const still = async (sample: FrameSample): Promise<CutFrame> => {
		const card = project.production.cards.find((entry) => entry.card_id === sample.card_id);
		const label = { at_s: sample.at_s, code: card ? shotCode(project, card) : 'unknown shot', title: card?.title ?? '' };
		const asset = sample.slate ? null : project.production.assets.find((entry) => entry.asset_id === sample.asset_id);
		try {
			const source = asset && asset.kind !== 'audio' ? await deps.sourceFor(asset) : null;
			if (!asset || !source) return { ...label, image: null };
			const data = await grab(source, asset.kind === 'image' ? 0 : sample.source_s);
			return { ...label, image: { data, mediaType: 'image/jpeg' } };
		} catch {
			return { ...label, image: null };
		}
	};
	const frames: CutFrame[] = new Array(plan.samples.length);
	let next = 0;
	const worker = async () => {
		while (next < plan.samples.length) {
			const index = next++;
			frames[index] = await still(plan.samples[index]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(GRAB_PARALLEL, plan.samples.length) }, worker));
	return { ok: true, frames };
}

/** ffmpeg arguments for one frame at `seconds`, as a JPEG on stdout, at most `width` px wide (1024 is enough for a model). */
export const frameArgs = (source: string, seconds: number, width = 1024) => ['-v', 'error', '-ss', seconds.toFixed(3), '-i', source, '-frames:v', '1', '-vf', `scale='min(${Math.round(width)},iw)':-2`, '-q:v', '4', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'];

export function grabFrame(source: string, seconds: number, width = 1024): Promise<Uint8Array> {
	return new Promise((resolve, reject) => {
		execFile('ffmpeg', frameArgs(source, seconds, width), { encoding: 'buffer', timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
			if (error) reject(new Error(`ffmpeg failed: ${(stderr.toString() || error.message).trim().split('\n').slice(-3).join(' ')}`));
			else if (!stdout.length) reject(new Error(`No frame at ${seconds.toFixed(2)}s`));
			else resolve(new Uint8Array(stdout));
		});
	});
}
