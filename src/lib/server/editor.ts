import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { idSchema, type Project } from '$lib/domain/schemas';
import type { SeriesRecord } from './series';
import type { ProjectCommandGateway } from '$lib/application/gateway';
import { cutLength, cutsOf } from '$lib/domain/cuts';
import { EDITOR_MODEL, EDITOR_REPLY_JSON_SCHEMA, EDITOR_SWAP_JSON_SCHEMA, SECOND_LOOK_GUESS, editorCost, editorEstimate, editorFields, editorPrompt, readEditorReply, readSwapReply, secondLookEstimate, swapAsk, swapCandidates, usdText, type EditorMove, type WatchedEntry } from '$lib/domain/editor';
import type { CounterEntry } from '$lib/domain/frame-counter';
import type { GeminiClient } from './gemini';
import { seriesFor, storyBrief } from './story-brief';
import type { ProjectMedia } from './project-media';

/**
 * The edit pass (Editor 5, #108, ADR 0015). GET quotes a locked version: what a pass costs, before anything runs.
 * POST runs one: the low-res mp4 with the counter burnt in (E3), sent to Gemini Pro with the entry list, story brief,
 * shot specs, story craft, editing words, other takes and the operator's markers; its moves and notes come back as
 * JSON and the gateway makes the Editor's copy in one command. The operator's cut is never touched; nothing renders and
 * nothing is written outside the app. Every run, failed ones too, gets a line in the run log with what it cost.
 */

type Result = { status: number; body: unknown };
const fail = (status: number, message: string, code?: string): Result => ({ status, body: { ok: false, error: { message, ...(code ? { code } : {}) } } });

export type EditorRunLine = {
	at: string; project_id: string; cut_id: string; version: number; model: string; ok: boolean;
	usd: number; input_tokens: number; output_tokens: number; seconds: number; copy_cut_id: string | null; message: string;
};

/** One JSON line per edit pass, beside the app settings (never inside a project). */
export class EditorRunLog {
	constructor(readonly path: string) {}
	async append(line: EditorRunLine): Promise<void> {
		await mkdir(dirname(this.path), { recursive: true });
		await appendFile(this.path, `${JSON.stringify(line)}\n`);
	}
	async lines(): Promise<EditorRunLine[]> {
		const text = await readFile(this.path, 'utf8').catch(() => '');
		return text.split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line) as EditorRunLine]; } catch { return []; } });
	}
	/** Today's spend (local day), for the price line. */
	async today(now = new Date()): Promise<number> {
		const day = now.toDateString();
		return (await this.lines()).filter((line) => new Date(line.at).toDateString() === day).reduce((sum, line) => sum + line.usd, 0);
	}
}

export type BurnCut = (media: ProjectMedia, project: Project, input: { cut_id: string; version: number; output: string; audio?: string | null }) =>
	Promise<{ ok: true; file: string; entries: CounterEntry[]; fps: number; frames: number } | { ok: false; message: string }>;

/** A short low-res clip of one take, with its own frame counter burnt in, for the second look (E7). */
export type ClipTake = (media: ProjectMedia, project: Project, input: { asset_id: string; output: string }) => Promise<{ ok: true; file: string; /** The take's own frame rate, as its counter was drawn. */ fps?: number } | { ok: false; message: string }>;

export type EditorDeps = {
	/** Null when GEMINI_API_KEY isn't set: no Editor. */
	gemini: GeminiClient | null;
	readProject: (projectId: string) => Promise<Project | null>;
	gateway: Pick<ProjectCommandGateway, 'handle'>;
	projectRoot: string;
	/** The project's files (#124): takes and the mix read wherever their bytes are. */
	media: ProjectMedia;
	burn: BurnCut;
	/** The second look's clips (E7); without it, flags are ignored. */
	clip?: ClipTake;
	readPrompt: () => Promise<string>;
	readStoryCraft: () => Promise<string>;
	series?: { read: (id: string) => Promise<SeriesRecord | null>; list: () => Promise<SeriesRecord[]> };
	log: EditorRunLog;
	now?: () => Date;
	/** How long one look (upload, Gemini's processing and the answer) may take; EDITOR_WATCH_TIMEOUT_MS by default. */
	timeoutMs?: number;
};

/**
 * One look gives up after this long (CODING_STANDARDS.md). Longer than a spoken ask (EDITOR_ASK_TIMEOUT_MS, 90 s):
 * a look uploads the whole cut and waits up to two minutes for Gemini to take it before Gemini starts to think.
 */
export const EDITOR_WATCH_TIMEOUT_MS = 300_000;

const target = z.object({ cut_id: idSchema, version: z.coerce.number().int().positive() });

function lockedVersion(project: Project, cutId: string, version: number) {
	const cut = cutsOf(project.production).find((entry) => entry.cut_id === cutId);
	if (!cut) return { ok: false as const, result: fail(404, 'That cut is not in the project') };
	const record = cut.versions?.find((entry) => entry.version === version);
	if (!record) return { ok: false as const, result: fail(409, `${cut.name} v${version} isn't locked. Lock it in Picture first: the Editor watches a locked version`, 'NOT_LOCKED') };
	return { ok: true as const, cut, record };
}

/** The label for the activity line and the copy: "TRL01 v004". */
export const versionLabel = (name: string, version: number) => `${name} v${String(version).padStart(3, '0')}`;

/** GET `/api/projects/[projectId]/cuts/editor?cut_id&version`: the price of a pass, before anything runs. */
export async function handleEditorQuote(deps: EditorDeps, projectId: string, query: URLSearchParams): Promise<Result> {
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id');
	const parsed = target.safeParse({ cut_id: query.get('cut_id'), version: query.get('version') });
	if (!parsed.success) return fail(400, 'Send ?cut_id&version');
	const project = await deps.readProject(projectId);
	if (!project) return fail(404, 'Project not found');
	const found = lockedVersion(project, parsed.data.cut_id, parsed.data.version);
	if (!found.ok) return found.result;
	const duration_s = cutLength(found.record);
	const estimate = editorEstimate(duration_s);
	// A second look is possible only where a shot in the version has other takes; the price allows for a typical one.
	const used = new Set(found.record.entries.map((entry) => entry.asset_id));
	const shots = new Set(found.record.entries.map((entry) => entry.card_id));
	const others = project.production.assets.some((asset) => shots.has(asset.card_id) && asset.kind === 'video' && !asset.rejected && !used.has(asset.asset_id));
	const second = others && deps.clip ? secondLookEstimate(SECOND_LOOK_GUESS.clips_s).usd : 0;
	const usd = estimate.usd + second;
	return {
		status: 200,
		body: { ok: true, data: { available: Boolean(deps.gemini), model: EDITOR_MODEL, duration_s, usd, second_look_usd: second, price: `about ${usdText(usd)}`, today_usd: await deps.log.today(deps.now?.()), label: versionLabel(found.cut.name, parsed.data.version) } }
	};
}

const runBody = target.extend({ version: z.number().int().positive() });

/** The words sent with the video: what to do, short (the system instruction carries the rest). */
export const EDITOR_ASK = 'Here is the locked version. Watch all of it, sound included, then answer with your edit pass as JSON: summary, moves, notes.';

/** POST `/api/projects/[projectId]/cuts/editor` `{ cut_id, version }`: run one pass and make the Editor's copy. */
export async function handleEditorPass(deps: EditorDeps, projectId: string, raw: unknown): Promise<Result> {
	if (!deps.gemini) return fail(503, 'The Editor is off: GEMINI_API_KEY is not set', 'NO_KEY');
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id');
	const body = runBody.safeParse(raw);
	if (!body.success) return fail(400, 'Send { cut_id, version }');
	const project = await deps.readProject(projectId);
	if (!project) return fail(404, 'Project not found');
	const found = lockedVersion(project, body.data.cut_id, body.data.version);
	if (!found.ok) return found.result;
	const { cut, record } = found;
	const { version } = body.data;
	const now = deps.now ?? (() => new Date());
	const started = now();
	const run = { model: EDITOR_MODEL, usd: 0, input_tokens: 0, output_tokens: 0 };
	const log = (ok: boolean, message: string, copy: string | null) => deps.log.append({
		at: started.toISOString(), project_id: projectId, cut_id: cut.cut_id, version, ...run,
		seconds: Math.round((now().getTime() - started.getTime()) / 100) / 10, ok, copy_cut_id: copy, message
	}).catch(() => undefined);
	const stop = async (status: number, message: string, code?: string) => { await log(false, message, null); return fail(status, message, code); };

	// 1. The mp4 the Editor watches: made in the system temp folder (it only goes to Gemini), never the project's files (#124).
	const mix = record.sound?.mix?.url ? await deps.media.local(projectId, record.sound.mix.url, project).catch(() => null) : null;
	const work = join(tmpdir(), 'csp-editor', projectId);
	const output = join(work, `${cut.cut_id.slice(-8)}-v${version}-counter.mp4`);
	const burnt = await deps.burn(deps.media, project, { cut_id: cut.cut_id, version, output, audio: mix });
	if (!burnt.ok) return stop(500, `The Editor's mp4 could not be made: ${burnt.message}`, 'EXPORT');

	// 2. What goes with it.
	const watched: WatchedEntry[] = burnt.entries.map((entry, i) => {
		const take = project.production.assets.find((asset) => asset.asset_id === record.entries[i].asset_id);
		return { code: entry.code, take: take?.name ?? 'missing shot', fps: entry.fps, duration_s: entry.duration_s, slate: Boolean(entry.slate) };
	});
	const series = deps.series ? await seriesFor(project, deps.series).catch(() => null) : null;
	const fields = editorFields(project.production, {
		cut, version, entries: record.entries, watched, fps: burnt.fps, has_sound: Boolean(mix),
		brief: series ? storyBrief(series, project) : '', story_craft: await deps.readStoryCraft()
	});
	const system = editorPrompt(await deps.readPrompt(), fields);

	// 3. Ask, and read the reply.
	let text: string;
	try {
		const reply = await deps.gemini.generate({ model: EDITOR_MODEL, system, text: EDITOR_ASK, video: burnt.file, responseJsonSchema: EDITOR_REPLY_JSON_SCHEMA }, AbortSignal.timeout(deps.timeoutMs ?? EDITOR_WATCH_TIMEOUT_MS));
		run.input_tokens = reply.usage.input_tokens;
		run.output_tokens = reply.usage.output_tokens;
		run.usd = editorCost(reply.usage);
		text = reply.text;
		if (reply.finish && reply.finish !== 'STOP') return stop(502, `The Editor stopped early (${reply.finish}); nothing was made`, 'PARTIAL');
	} catch (cause) {
		const timedOut = (cause as { name?: string })?.name === 'TimeoutError';
		return stop(502, `The Editor could not watch it: ${timedOut ? 'it took too long' : cause instanceof Error ? cause.message : 'Gemini failed'}`, 'GEMINI');
	}
	const read = readEditorReply(text);
	if (!read.ok) return stop(502, `${read.message}; nothing was made`, 'BAD_REPLY');

	// 3b. The second look (E7): clips of the other takes of the shots it flagged, and only those. A second look that
	// fails leaves the first look's pass as it is.
	const candidates = deps.clip ? swapCandidates(project.production, record.entries, watched, read.reply.flags) : [];
	let secondLook: string | null = null;
	if (candidates.length && deps.clip) {
		const ask = swapAsk(candidates);
		const clips: Array<{ label: string; file: string }> = [];
		const clipFps = new Map<string, number>();
		for (const candidate of candidates) for (const take of candidate.takes) {
			const made = await deps.clip(deps.media, project, { asset_id: take.asset_id, output: join(work, 'takes', `${take.asset_id.slice(-12)}.mp4`) });
			if (made.ok) clips.push({ label: ask.labels.get(take.asset_id)!, file: made.file });
			if (made.ok && made.fps && made.fps > 0) clipFps.set(take.asset_id, made.fps);
		}
		// The frames a swap names are counted on the other take's clip, at that take's own rate.
		const swapFps = (entry: number, name: string) => {
			const other = candidates.find((c) => c.entry === entry)?.takes.find((t) => t.name === name || t.asset_id === name);
			return other ? clipFps.get(other.asset_id) : undefined;
		};
		if (clips.length) {
			try {
				const second = await deps.gemini.generate({ model: EDITOR_MODEL, system, text: ask.text, clips, responseJsonSchema: EDITOR_SWAP_JSON_SCHEMA, mediaResolution: 'MEDIA_RESOLUTION_LOW' }, AbortSignal.timeout(deps.timeoutMs ?? EDITOR_WATCH_TIMEOUT_MS));
				run.input_tokens += second.usage.input_tokens;
				run.output_tokens += second.usage.output_tokens;
				run.usd += editorCost(second.usage);
				const swaps = second.finish && second.finish !== 'STOP' ? null : readSwapReply(second.text);
				if (swaps?.ok) {
					const moves: EditorMove[] = swaps.reply.swaps.map((swap) => ({ op: 'swap', entry: swap.entry, take: swap.take, take_fps: swapFps(swap.entry, swap.take), in_frame: swap.in_frame, out_frame: swap.out_frame, why: swap.why }));
					read.reply.moves.push(...moves);
					secondLook = `second look at ${clips.length} take${clips.length === 1 ? '' : 's'}: ${moves.length} swap${moves.length === 1 ? '' : 's'}`;
				} else secondLook = `second look unreadable (${swaps ? swaps.message : `stopped early, ${second.finish}`})`;
			} catch (cause) {
				secondLook = `second look failed: ${cause instanceof Error ? cause.message : 'Gemini failed'}`;
			}
		} else secondLook = 'second look skipped: no clip could be made';
	}

	// 4. The copy, made in one command against the project as it is now.
	const latest = (await deps.readProject(projectId)) ?? project;
	const seconds = Math.round((now().getTime() - started.getTime()) / 100) / 10;
	const before = new Set(cutsOf(latest.production).map((entry) => entry.cut_id));
	const made = await deps.gateway.handle({
		command: 'add_editor_copy', project_id: projectId, expected_version: latest.version, cut_id: cut.cut_id, version,
		fps: burnt.fps, watched, reply: read.reply, run: { ...run, seconds }
	});
	if (!made.ok) return stop(409, `The Editor's copy could not be made: ${made.error.message}`, 'APPLY');
	const saved = made.data as Project;
	const copy = cutsOf(saved.production).find((entry) => !before.has(entry.cut_id));
	await log(true, `${secondLook ? `${secondLook}. ` : ''}${read.reply.summary}`.slice(0, 300), copy?.cut_id ?? null);
	return { status: 200, body: { ok: true, data: { project: saved, copy_cut_id: copy?.cut_id ?? null, copy_name: copy?.name ?? null, usd: run.usd, summary: read.reply.summary } } };
}
