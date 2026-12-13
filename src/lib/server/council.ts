import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import type { ChatCompletion, ChatCompletionContentPart, ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions';
import { idSchema, type CutVersion, type Project } from '$lib/domain/schemas';
import { cutLength, cutsOf } from '$lib/domain/cuts';
import { EDITOR_MODEL, editorCost } from '$lib/domain/editor';
import { shortName } from '$lib/domain/shot-card';
import {
	CHAIR_SYSTEM, COUNCIL_CLAUDE_MODEL, clockOf, COUNCIL_GPT_MODEL, MEMBER_REPLY_JSON_SCHEMA, VERDICT_JSON_SCHEMA, VOTE_REPLY_JSON_SCHEMA,
	applyVotes, chairText, claudeCost, councilEstimate, councilSeats, dollars, entrySpans, gptSolCost, mergeNotes, needsRound2,
	noteResult, plainVerdict, readMemberReply, readVerdict, readVoteReply, round1Text, round2Text, seatSystem, stillCount,
	type CouncilAnswer, type CouncilBrief, type CouncilSeatResult, type MemberReply, type MergedNote, type SeatId, type SeatPlan, type Verdict, type VoteReply
} from '$lib/domain/council';
import type { GeminiClient } from './gemini';
import type { BurnCut } from './editor';
import type { ProjectMedia } from './project-media';
import type { ModelImage } from './model-provider';
import type { WatchModel } from './live-watch';
import { grabCutFrames, type CutFrame, type CutFrameDeps } from './cut-frames';

/**
 * The council (R&D, ADR 0019). GET quotes a locked version: who sits, what a run costs, today's council spend and the
 * daily budget. POST runs one: round 1 in parallel (Gemini Pro on the burnt-counter mp4; GPT Sol and Claude Opus, or
 * the Agent model, on stills), the notes merged, round 2 (text only) where they don't all agree, then Gemini chairs
 * and writes the verdict. There is no per-run price question: it runs while today's council spend is under
 * `council.daily_usd` (Settings), and refuses with OVER_BUDGET past it. Nothing is written to the project; each run,
 * failed ones too, gets a line in the council run log beside the app settings.
 */

type Result = { status: number; body: unknown };
const fail = (status: number, message: string, code?: string): Result => ({ status, body: { ok: false, error: { message, ...(code ? { code } : {}) } } });

// --- The run log ---------------------------------------------------------------------------------------------------------

export type CouncilRunLine = {
	at: string; project_id: string; cut_id: string; version: number; ok: boolean;
	seats: Array<{ seat: SeatId; model: string; ok: boolean; usd: number }>;
	rounds: number; usd: number; seconds: number; message: string;
};

/** One JSON line per council run, beside the app settings (never inside a project): the Editor's run log, for the council. */
export class CouncilRunLog {
	constructor(readonly path: string) {}
	async append(line: CouncilRunLine): Promise<void> {
		await mkdir(dirname(this.path), { recursive: true });
		await appendFile(this.path, `${JSON.stringify(line)}\n`);
	}
	async lines(): Promise<CouncilRunLine[]> {
		const text = await readFile(this.path, 'utf8').catch(() => '');
		return text.split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line) as CouncilRunLine]; } catch { return []; } });
	}
	/** Today's council spend (local day), for the budget. */
	async today(now = new Date()): Promise<number> {
		const day = now.toDateString();
		return (await this.lines()).filter((line) => new Date(line.at).toDateString() === day).reduce((sum, line) => sum + (Number.isFinite(line.usd) ? line.usd : 0), 0);
	}
}

// --- Talking to each seat ---------------------------------------------------------------------------------------------------

export type SeatAsk = {
	system: string;
	text: string;
	/** The cut, for the seat that watches it. */
	video?: string;
	/** Labelled stills, in order, for the seats that see stills. */
	stills?: Array<{ label: string; image: ModelImage }>;
	schema: Record<string, unknown>;
	effort: 'low' | 'medium';
	maxTokens: number;
	timeoutMs: number;
};
export type SeatAnswer = { text: string; usd: number; model: string };
export type SeatCall = (ask: SeatAsk) => Promise<SeatAnswer>;

/** `client.chat.completions.create` from the `openai` SDK, or a fake in tests. */
export type OpenAIComplete = (body: ChatCompletionCreateParamsNonStreaming, options: { signal: AbortSignal }) => Promise<ChatCompletion>;
/** One POST to Anthropic's Messages API with this body, answering the parsed reply; a fake in tests. */
export type AnthropicPost = (body: Record<string, unknown>, signal: AbortSignal) => Promise<AnthropicReply>;
export type AnthropicReply = {
	model?: string;
	stop_reason?: string | null;
	content?: Array<{ type: string; text?: string }>;
	usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
};

/** Gemini's `responseJsonSchema` without `additionalProperties`, which the strict providers need and Gemini needn't. */
export function looseSchema(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(looseSchema);
	if (!schema || typeof schema !== 'object') return schema;
	return Object.fromEntries(Object.entries(schema).filter(([key]) => key !== 'additionalProperties').map(([key, value]) => [key, looseSchema(value)]));
}

export function geminiSeat(client: GeminiClient): SeatCall {
	return async (ask) => {
		const reply = await client.generate({ model: EDITOR_MODEL, system: ask.system, text: ask.text, video: ask.video, responseJsonSchema: looseSchema(ask.schema) }, AbortSignal.timeout(ask.timeoutMs));
		if (reply.finish && reply.finish !== 'STOP') throw new Error(`Gemini stopped early (${reply.finish})`);
		return { text: reply.text, usd: editorCost(reply.usage), model: EDITOR_MODEL };
	};
}

const dataUrl = (image: ModelImage) => `data:${image.mediaType};base64,${Buffer.from(image.data).toString('base64')}`;

/** The GPT seat's request: the stills after their labels, then the words; strict JSON out. */
export function gptRequest(ask: SeatAsk): ChatCompletionCreateParamsNonStreaming {
	const parts: ChatCompletionContentPart[] = [
		...(ask.stills ?? []).flatMap((still): ChatCompletionContentPart[] => [{ type: 'text', text: still.label }, { type: 'image_url', image_url: { url: dataUrl(still.image), detail: 'high' } }]),
		{ type: 'text', text: ask.text }
	];
	return {
		model: COUNCIL_GPT_MODEL,
		reasoning_effort: ask.effort,
		max_completion_tokens: ask.maxTokens,
		response_format: { type: 'json_schema', json_schema: { name: 'council', strict: true, schema: ask.schema } },
		messages: [{ role: 'system', content: ask.system }, { role: 'user', content: parts }]
	};
}

export function gptSeat(complete: OpenAIComplete): SeatCall {
	return async (ask) => {
		const completion = await complete(gptRequest(ask), { signal: AbortSignal.timeout(ask.timeoutMs) });
		const usage = completion.usage;
		const usd = gptSolCost({ input_tokens: usage?.prompt_tokens ?? 0, cached_tokens: usage?.prompt_tokens_details?.cached_tokens ?? 0, output_tokens: usage?.completion_tokens ?? 0 });
		const message = completion.choices[0]?.message;
		if (message?.refusal) throw new Error(`GPT declined: ${message.refusal.slice(0, 200)}`);
		return { text: message?.content ?? '', usd, model: completion.model || COUNCIL_GPT_MODEL };
	};
}

/**
 * The Claude seat's request (Messages API, plain fetch): adaptive thinking is always on for Opus 5.5, so depth is set
 * by effort; JSON through structured outputs; the server-side fallback on a refusal ("default" routing).
 */
export function claudeRequest(ask: SeatAsk): Record<string, unknown> {
	const content = [
		...(ask.stills ?? []).flatMap((still) => [
			{ type: 'text', text: still.label },
			{ type: 'image', source: { type: 'base64', media_type: still.image.mediaType, data: Buffer.from(still.image.data).toString('base64') } }
		]),
		{ type: 'text', text: ask.text }
	];
	return {
		model: COUNCIL_CLAUDE_MODEL,
		max_tokens: ask.maxTokens,
		system: ask.system,
		thinking: { type: 'adaptive' },
		output_config: { effort: ask.effort, format: { type: 'json_schema', schema: ask.schema } },
		fallbacks: 'default',
		messages: [{ role: 'user', content }]
	};
}

export function claudeSeat(post: AnthropicPost): SeatCall {
	return async (ask) => {
		const reply = await post(claudeRequest(ask), AbortSignal.timeout(ask.timeoutMs));
		const model = reply.model || COUNCIL_CLAUDE_MODEL;
		const usage = reply.usage ?? {};
		const usd = claudeCost({ input_tokens: usage.input_tokens ?? 0, cached_tokens: usage.cache_read_input_tokens ?? 0, cache_write_tokens: usage.cache_creation_input_tokens ?? 0, output_tokens: usage.output_tokens ?? 0 }, model);
		if (reply.stop_reason === 'refusal') throw new Error('Claude declined to answer');
		if (reply.stop_reason === 'max_tokens') throw new Error('Claude ran out of room before it finished');
		const text = (reply.content ?? []).filter((block) => block.type === 'text').map((block) => block.text ?? '').join('');
		return { text, usd, model };
	};
}

/** Anthropic's Messages API over fetch (no SDK in the repo for it). */
export function createAnthropicPost(apiKey: string, fetcher: typeof fetch = fetch): AnthropicPost {
	return async (body, signal) => {
		const response = await fetcher('https://api.anthropic.com/v1/messages', {
			method: 'POST', signal,
			headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
			body: JSON.stringify(body)
		});
		const text = await response.text();
		if (!response.ok) {
			let message = text.slice(0, 300);
			try { message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message; } catch { /* plain text */ }
			throw new Error(`Claude failed (${response.status}): ${message}`);
		}
		return JSON.parse(text) as AnthropicReply;
	};
}

/** The project's Agent model: it has no JSON mode here, so the shape goes in the words; its price is not known ($0). */
export function agentSeat(client: Extract<WatchModel, { ok: true }>['client']): SeatCall {
	return async (ask) => {
		const labels = ask.stills?.length ? `\n\nThe ${ask.stills.length} pictures attached are, in order: ${ask.stills.map((still) => still.label).join('; ')}.` : '';
		const text = await client.generate({
			system: ask.system,
			prompt: `${ask.text}${labels}\n\nAnswer one JSON object only, matching this JSON schema:\n${JSON.stringify(looseSchema(ask.schema))}`,
			images: ask.stills?.map((still) => still.image),
			maxOutputTokens: ask.maxTokens,
			timeoutMs: ask.timeoutMs
		});
		return { text, usd: 0, model: client.choice.model };
	};
}

// --- The deps -------------------------------------------------------------------------------------------------------------

export type CouncilDeps = {
	/** Null when GEMINI_API_KEY isn't set: no council (Gemini watches and chairs). */
	gemini: GeminiClient | null;
	/** Null when CSP_OPENAI_API_KEY isn't set: the GPT seat is reported empty. */
	openai: OpenAIComplete | null;
	/** Null when CSP_ANTHROPIC_API_KEY isn't set: the Agent model takes the third seat. */
	anthropic: AnthropicPost | null;
	/** The project's Agent model and whether it takes images (asked only when there is no Claude key). */
	agent: (project: Project) => Promise<WatchModel>;
	readProject: (projectId: string) => Promise<Project | null>;
	media: ProjectMedia;
	burn: BurnCut;
	/** Where the stills come from, for one project. */
	frames: (projectId: string) => CutFrameDeps;
	/** The story brief, '' when none. */
	story?: (project: Project) => Promise<string>;
	/** Settings' council.daily_usd. */
	budget: () => Promise<number>;
	log: CouncilRunLog;
	now?: () => Date;
	timeouts?: Partial<typeof COUNCIL_TIMEOUTS>;
};

/**
 * Each call gives up after this long (CODING_STANDARDS.md). The video seat waits like an Editor look (upload and
 * Gemini's processing first); a stills seat less; round 2 and the chair are short text calls.
 */
export const COUNCIL_TIMEOUTS = { video: 300_000, stills: 180_000, round2: 90_000, chair: 60_000 } as const;

const target = z.object({ cut_id: idSchema, version: z.coerce.number().int().positive() });
const runBody = z.object({
	cut_id: idSchema,
	version: z.number().int().positive(),
	question: z.string().trim().max(1000).optional(),
	from_s: z.number().min(0).max(36_000).optional(),
	to_s: z.number().min(0).max(36_000).optional()
});

function lockedVersion(project: Project, cutId: string, version: number): { ok: true; name: string; record: CutVersion } | { ok: false; result: Result } {
	const cut = cutsOf(project.production).find((entry) => entry.cut_id === cutId);
	if (!cut) return { ok: false, result: fail(404, 'That cut is not in the project') };
	const record = cut.versions?.find((entry) => entry.version === version);
	if (!record) return { ok: false, result: fail(409, `${cut.name} v${version} isn't locked. Lock it in Picture first: the council judges a locked version`, 'NOT_LOCKED') };
	return { ok: true, name: cut.name, record };
}

const label = (name: string, version: number) => `${name} v${String(version).padStart(3, '0')}`;

async function seatsFor(deps: CouncilDeps, project: Project) {
	const agent = deps.anthropic ? null : await deps.agent(project).catch((cause): WatchModel => ({ ok: false, message: cause instanceof Error ? cause.message : String(cause) }));
	const plan = councilSeats({
		gemini: Boolean(deps.gemini), openai: Boolean(deps.openai), anthropic: Boolean(deps.anthropic),
		agent: agent?.ok ? { ok: true, model: agent.client.choice.model, vision: agent.vision } : { ok: false, message: agent && !agent.ok ? agent.message : 'not asked' }
	});
	const call = (seat: SeatId): SeatCall | null => {
		if (seat === 'gemini' && deps.gemini) return geminiSeat(deps.gemini);
		if (seat === 'gpt' && deps.openai) return gptSeat(deps.openai);
		if (seat === 'claude' && deps.anthropic) return claudeSeat(deps.anthropic);
		if (seat === 'agent' && agent?.ok) return agentSeat(agent.client);
		return null;
	};
	return { ...plan, call };
}

const stretchOf = (length: number, from?: number, to?: number) => {
	const from_s = Math.max(0, Math.min(from ?? 0, length));
	const to_s = Math.max(0, Math.min(to ?? length, length));
	return { from_s, to_s };
};

/** GET `/api/projects/[projectId]/cuts/council?cut_id&version(&from_s&to_s)`: who sits, the estimate, today's spend and the budget. */
export async function handleCouncilQuote(deps: CouncilDeps, projectId: string, query: URLSearchParams): Promise<Result> {
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id', 'BAD_REQUEST');
	const parsed = target.safeParse({ cut_id: query.get('cut_id'), version: query.get('version') });
	if (!parsed.success) return fail(400, 'Send ?cut_id&version', 'BAD_REQUEST');
	const project = await deps.readProject(projectId);
	if (!project) return fail(404, 'Project not found');
	const found = lockedVersion(project, parsed.data.cut_id, parsed.data.version);
	if (!found.ok) return found.result;
	const duration_s = cutLength(found.record);
	const num = (key: string) => { const value = query.get(key); return value === null || value === '' ? undefined : Number(value); };
	const stretch = stretchOf(duration_s, num('from_s'), num('to_s'));
	const { seats, missing } = await seatsFor(deps, project);
	const estimate = councilEstimate(seats, duration_s, stretch.to_s - stretch.from_s);
	const [today, budget] = await Promise.all([deps.log.today(deps.now?.()), deps.budget()]);
	return {
		status: 200,
		body: {
			ok: true,
			data: {
				available: Boolean(deps.gemini) && today < budget,
				seats: seats.map(({ seat, label: name, model, sees }) => ({ seat, label: name, model, sees })),
				missing,
				duration_s,
				usd: estimate.usd,
				price: `about ${dollars(estimate.usd)}`,
				today_usd: today,
				budget_usd: budget,
				label: label(found.name, parsed.data.version)
			}
		}
	};
}

type Sitting = {
	plan: SeatPlan;
	call: SeatCall | null;
	ok: boolean;
	error?: string;
	usd: number;
	model: string;
	round1: MemberReply | null;
	round2: VoteReply | null;
};

const why = (cause: unknown) => {
	const timedOut = (cause as { name?: string })?.name === 'TimeoutError' || (cause as { name?: string })?.name === 'AbortError';
	return timedOut ? 'it took too long' : (cause instanceof Error ? cause.message : String(cause)).replace(/sk-[A-Za-z0-9_-]+/g, 'sk-…').slice(0, 300);
};

/**
 * POST `/api/projects/[projectId]/cuts/council` `{ cut_id, version, question?, from_s?, to_s? }`: run the council on a
 * locked version (or a stretch of it) and answer the verdict, the merged notes and each seat's scores.
 */
export async function handleCouncilRun(deps: CouncilDeps, projectId: string, raw: unknown): Promise<Result> {
	if (!deps.gemini) return fail(503, 'The council is off: GEMINI_API_KEY is not set (Gemini watches the cut and chairs)', 'NO_KEY');
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id', 'BAD_REQUEST');
	const body = runBody.safeParse(raw);
	if (!body.success) return fail(400, 'Send { cut_id, version, question?, from_s?, to_s? }', 'BAD_REQUEST');
	const project = await deps.readProject(projectId);
	if (!project) return fail(404, 'Project not found');
	const found = lockedVersion(project, body.data.cut_id, body.data.version);
	if (!found.ok) return found.result;
	const { record } = found;
	const { cut_id, version } = body.data;

	const now = deps.now ?? (() => new Date());
	const [today, budget] = await Promise.all([deps.log.today(now()), deps.budget()]);
	if (today >= budget) return fail(429, `Today's council spend is ${dollars(today)}, at the ${dollars(budget)} daily budget. It runs again tomorrow, or raise council.daily_usd in Settings.`, 'OVER_BUDGET');

	const length_s = cutLength(record);
	const { from_s, to_s } = stretchOf(length_s, body.data.from_s, body.data.to_s);
	if (!(to_s > from_s)) return fail(400, 'That stretch is not inside the cut', 'BAD_REQUEST');

	const started = now();
	const timeouts = { ...COUNCIL_TIMEOUTS, ...deps.timeouts };
	const spans = entrySpans(project, record.entries);
	const mix = record.sound?.mix?.url ? await deps.media.local(projectId, record.sound.mix.url, project).catch(() => null) : null;
	const brief: CouncilBrief = {
		cut: label(found.name, version), length_s, from_s, to_s, question: body.data.question || null, spans,
		story: deps.story ? await deps.story(project).catch(() => '') : '', has_sound: Boolean(mix)
	};

	const { seats: plans, missing, call } = await seatsFor(deps, project);
	const sitting: Sitting[] = [
		...plans.map((plan) => ({ plan, call: call(plan.seat), ok: false, usd: 0, model: plan.model, round1: null, round2: null })),
		...missing.map((miss) => ({ plan: { seat: miss.seat, label: miss.label, model: miss.model, sees: 'stills' as const }, call: null, ok: false, error: miss.why, usd: 0, model: miss.model, round1: null, round2: null }))
	];

	// The picture each kind of seat gets, made once and only if a seat needs it. A failure here sinks only those seats.
	let video: Promise<string> | null = null;
	const videoFile = () => video ??= (async () => {
		const output = join(tmpdir(), 'csp-council', projectId, `${cut_id.slice(-8)}-v${version}-counter.mp4`);
		const burnt = await deps.burn(deps.media, project, { cut_id, version, output, audio: mix });
		if (!burnt.ok) throw new Error(`the mp4 could not be made: ${burnt.message}`);
		return burnt.file;
	})();
	let frames: Promise<CutFrame[]> | null = null;
	const stillFrames = () => frames ??= (async () => {
		const grabbed = await grabCutFrames(deps.frames(projectId), project, { cut_id, version, from_s, to_s, count: stillCount(to_s - from_s) });
		if (!grabbed.ok) throw new Error(`the stills could not be taken: ${grabbed.message}`);
		if (!grabbed.frames.some((frame) => frame.image)) throw new Error('none of those shots has a picture yet (slates or missing files)');
		return grabbed.frames;
	})();

	// Round 1: every seat at once; a seat that fails is reported and the others go on.
	await Promise.all(sitting.filter((seat) => seat.call).map(async (seat) => {
		try {
			let ask: SeatAsk;
			const system = seatSystem(seat.plan, brief);
			if (seat.plan.sees === 'video') {
				ask = { system, text: round1Text(brief), video: await videoFile(), schema: MEMBER_REPLY_JSON_SCHEMA as unknown as Record<string, unknown>, effort: 'medium', maxTokens: 16_000, timeoutMs: timeouts.video };
			} else {
				const shots = await stillFrames();
				const listed = shots.map((frame) => ({ at_s: frame.at_s, code: shortName(frame.code), title: frame.title, seen: Boolean(frame.image) }));
				const stills = shots.flatMap((frame, i) => (frame.image ? [{ label: `Still ${i + 1}: ${clockOf(frame.at_s)} ${shortName(frame.code)}`, image: frame.image }] : []));
				ask = { system, text: round1Text(brief, listed), stills, schema: MEMBER_REPLY_JSON_SCHEMA as unknown as Record<string, unknown>, effort: 'medium', maxTokens: 16_000, timeoutMs: timeouts.stills };
			}
			const answer = await seat.call!(ask);
			seat.usd += answer.usd;
			seat.model = answer.model;
			const read = readMemberReply(answer.text);
			if (!read.ok) throw new Error(read.message);
			seat.round1 = read.reply;
			seat.ok = true;
		} catch (cause) {
			seat.error = why(cause);
		}
	}));

	const answered = sitting.filter((seat) => seat.ok);
	let notes: MergedNote[] = mergeNotes(answered.map((seat) => ({ seat: seat.plan.seat, notes: seat.round1!.notes.filter((note) => note.at_s >= from_s - 1 && note.at_s <= to_s + 1) })), spans, length_s);

	// Round 2: only when it can change something. Text only; a seat that fails keeps its round-1 notes.
	let rounds = answered.length ? 1 : 0;
	if (needsRound2(notes, answered.length)) {
		rounds = 2;
		const members = answered.map((seat) => ({ seat: seat.plan.seat, score: seat.round1!.score, summary: seat.round1!.summary }));
		await Promise.all(answered.map(async (seat) => {
			try {
				const answer = await seat.call!({ system: seatSystem(seat.plan, brief), text: round2Text(brief, notes, members, seat.plan.seat), schema: VOTE_REPLY_JSON_SCHEMA as unknown as Record<string, unknown>, effort: 'low', maxTokens: 6_000, timeoutMs: timeouts.round2 });
				seat.usd += answer.usd;
				const read = readVoteReply(answer.text);
				if (!read.ok) throw new Error(read.message);
				seat.round2 = read.reply;
			} catch (cause) {
				seat.error = `round 2: ${why(cause)}`;
			}
		}));
		notes = applyVotes(notes, answered.flatMap((seat) => (seat.round2 ? [{ seat: seat.plan.seat, reply: seat.round2 }] : [])));
	}

	const seats: CouncilSeatResult[] = sitting.map((seat) => ({
		seat: seat.plan.seat, model: seat.model, score_round1: seat.round1?.score ?? null, score_round2: seat.round2?.score ?? null, ok: seat.ok,
		...(seat.error ? { error: seat.error } : {})
	}));

	// The chair: Gemini, text only. If it can't, the verdict is built from the counts.
	let chairUsd = 0;
	let verdict: Verdict | null = null;
	let chairNote = '';
	if (answered.length) {
		try {
			const chair = await geminiSeat(deps.gemini)({
				system: CHAIR_SYSTEM,
				text: chairText(brief, notes, answered.map((seat) => ({ seat: seat.plan.seat, score_round1: seat.round1!.score, score_round2: seat.round2?.score ?? null, summary: seat.round1!.summary })), answered.length),
				schema: VERDICT_JSON_SCHEMA as unknown as Record<string, unknown>, effort: 'low', maxTokens: 4_000, timeoutMs: timeouts.chair
			});
			chairUsd = chair.usd;
			const read = readVerdict(chair.text);
			if (read.ok) verdict = read.verdict; else chairNote = `chair: ${read.message}`;
		} catch (cause) {
			chairNote = `chair: ${why(cause)}`;
		}
		verdict ??= plainVerdict(notes, seats);
	}

	const usd = sitting.reduce((sum, seat) => sum + seat.usd, 0) + chairUsd;
	const seconds = Math.round((now().getTime() - started.getTime()) / 100) / 10;
	const message = answered.length ? `${answered.length} of ${sitting.length} seats, ${notes.length} notes${chairNote ? `; ${chairNote}` : ''}` : `no seat answered: ${sitting.map((seat) => `${seat.plan.seat} ${seat.error ?? 'failed'}`).join('; ')}`;
	await deps.log.append({
		at: started.toISOString(), project_id: projectId, cut_id, version, ok: answered.length > 0,
		seats: sitting.map((seat) => ({ seat: seat.plan.seat, model: seat.model, ok: seat.ok, usd: seat.usd })), rounds, usd, seconds, message: message.slice(0, 500)
	}).catch((cause) => console.error('Council run log: the line was not written', cause));

	if (!answered.length || !verdict) {
		return { status: 502, body: { ok: false, error: { message: `No seat of the council could answer: ${seats.map((seat) => `${seat.seat}: ${seat.error ?? 'failed'}`).join('; ')}`, code: 'NO_SEATS' }, data: { seats, usd } } };
	}

	const answer: CouncilAnswer = {
		verdict: verdict.verdict, agreed: verdict.agreed, differ: verdict.differ,
		notes: notes.map(noteResult), seats, rounds, usd,
		today_usd: await deps.log.today(now()), budget_usd: budget
	};
	return { status: 200, body: { ok: true, data: answer } };
}
