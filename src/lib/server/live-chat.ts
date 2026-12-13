import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { LiveCreateParams, LiveCreateResponse } from 'openai/resources/live/live';
import { idSchema, type Project } from '$lib/domain/schemas';
import { readScreenState, screenContext } from '$lib/domain/screen-context';
import { STAGES } from '$lib/domain/stages';
import { steeringBrief } from '$lib/domain/live-steering';
import { TALK_LEVEL_BRIEF } from '$lib/domain/heads-up';
import { SCORE_VOICE_BRIEF } from '$lib/domain/score-voice';
import { mapBrief } from '$lib/domain/app-map';
import { intentCost, type IntentUsage } from '$lib/domain/live-intent';
import { LIVE_DEFAULT_DAILY_WARN_USD, LIVE_IDLE_TIMEOUT_S, liveSessionCost, type LiveEngine, type LiveStatus, type LiveUsage } from '$lib/domain/live-chat';
import { geminiLiveCost, maxTokens, noTokens, type GeminiTokens } from '$lib/domain/gemini-live';
import type { ConversationStore, Turn } from './conversation-store';
import type { SeriesRecord } from './series';
import { seriesFor, storyBrief } from './story-brief';

/**
 * Live chat (ADR 0014, ticket 6 #93 / V1S-571): the server side of turning a Live chat on and off.
 *
 * - **Session.** The browser sends its WebRTC offer; the server opens the GPT-Live session with the project key
 *   (`POST /v1/live/sessions` through the `openai` SDK) and hands back only the session id and the SDP answer.
 *   Audio then goes straight between the browser and OpenAI. The key never leaves the server.
 * - **Ledger.** Every session opened is written to a per-day cost ledger beside the app settings (never inside a
 *   project). The browser reports the usage GPT-Live gives it; the ledger keeps the highest it has heard for that
 *   session, and prices it with `liveSessionCost` (so a session never costs less than its 15 s start).
 * - **Spoken turns** go into the project's one conversation (ticket 2) as ordinary text with `metadata.spoken`.
 */

export const LIVE_MODEL = 'gpt-live-1.1';
export const LIVE_VOICE = 'gleam';

type LiveFields = { show: string; project: string; stage: string; screen_context: string; steering?: string; story?: string; app_map?: string };

/** What the voice is told when the project is in no connected series (or the series has no story yet). */
export const NO_STORY = 'This project is not in a connected series, so you have no story brief. For anything about the story, hand it to the Agent.';

/** What the voice is told when the app map could not be read (#159): it still moves the app by its moves. */
export const NO_MAP = 'The app map could not be read. Use the moves above; for where anything else is, hand it to the Agent.';

/**
 * The part of `prompts/live-chat.md` below its first `---`, with the `{{…}}` fields filled. `{{steering}}` is the
 * voice's moves (Live chat 8): the only things it may do itself, each handed to the app. `{{story}}` is the story
 * brief (Live chat 14). `{{app_map}}` is the app map (#159, `prompts/app-map.md`): where everything is.
 */
export function liveInstructions(promptFile: string, fields: LiveFields): string {
	// A Windows checkout reads the prompt with CRLF line ends; without this the `---` line isn't found and the header
	// (with its literal `{{…}}`) would go to the voice.
	const text = promptFile.replace(/\r\n/g, '\n');
	const at = text.indexOf('\n---\n');
	const body = at >= 0 ? text.slice(at + 5) : text;
	// Heads-up (#145) and Score by voice (#147): the talk level and the score moves are moves too, handled by the app before the others.
	const filled: Required<LiveFields> = { steering: `${steeringBrief()}\n${TALK_LEVEL_BRIEF}\n${SCORE_VOICE_BRIEF}`, ...fields, story: fields.story || NO_STORY, app_map: mapBrief(fields.app_map ?? '') || NO_MAP };
	return body.replace(/\{\{(show|project|stage|screen_context|steering|story|app_map)\}\}/g, (_, key: keyof LiveFields) => filled[key]).trim() + '\n';
}

/** The fields for one project: its show (with code once there is one), its project code or title, and what's on screen. */
export function liveFields(project: Project, screen: unknown) {
	const levels = project.production.story_levels;
	const showCode = levels?.show_code ?? project.review_room?.show_code ?? null;
	const show = showCode ?? 'not coded yet';
	const code = levels?.project_code ?? project.review_room?.code ?? null;
	const state = readScreenState(screen);
	const stage = state?.stage ? (STAGES.find((entry) => entry.id === state.stage)?.label ?? 'none') : 'none';
	return { show, project: code ? `${code} (${project.title})` : project.title, stage, screen_context: screenContext(project, state) };
}

/** The `client.live.create` request: GPT-Live, the house voice, client delegation and Standby. */
export function liveSessionRequest(instructions: string, sdp: string): LiveCreateParams {
	return {
		session: {
			model: LIVE_MODEL,
			instructions,
			audio: { output: { voice: LIVE_VOICE } },
			delegation: { type: 'client' },
			wake_policy: { type: 'speech' },
			idle_timeout_s: LIVE_IDLE_TIMEOUT_S
		},
		transport: { type: 'webrtc', sdp }
	};
}

// --- The cost ledger ------------------------------------------------------------------------------------------

const usageSchema = z.object({ active_seconds: z.number().nonnegative().default(0), paused_seconds: z.number().nonnegative().default(0) });
const tokensSchema = z.object({ text_in: z.number().nonnegative().default(0), audio_in: z.number().nonnegative().default(0), image_in: z.number().nonnegative().default(0), text_out: z.number().nonnegative().default(0), audio_out: z.number().nonnegative().default(0) });
/** A session's entry. `engine` (R&D): GPT-Live sessions are priced by the second, Gemini Live sessions by their tokens. */
const entrySchema = z.object({
	project_id: z.string(), started_at: z.string(), closed_at: z.string().nullable().default(null),
	engine: z.enum(['gpt-live', 'gemini-live']).default('gpt-live'), tokens: tokensSchema.default(noTokens())
}).merge(usageSchema);
/** Live chat 14: the fast model's calls on a day, per model, kept apart from the sessions (its own ledger line). */
const intentLineSchema = z.object({ calls: z.number().int().nonnegative(), input_tokens: z.number().nonnegative(), cached_tokens: z.number().nonnegative(), output_tokens: z.number().nonnegative() });
const ledgerSchema = z.object({
	schema_version: z.literal(1).default(1),
	days: z.record(z.string(), z.record(z.string(), entrySchema)).default({}),
	intents: z.record(z.string(), z.record(z.string(), intentLineSchema)).default({})
});
type LedgerFile = z.infer<typeof ledgerSchema>;

/** One session's cost, by how its engine bills. */
export const entryCost = (entry: { engine?: LiveEngine; tokens?: Partial<GeminiTokens> } & Partial<LiveUsage>) =>
	entry.engine === 'gemini-live' ? geminiLiveCost(entry.tokens) : liveSessionCost(entry);
export type LedgerEntry = z.infer<typeof entrySchema>;
export type IntentLine = z.infer<typeof intentLineSchema>;
/** A day's total: the sessions and the fast model's calls together; `intent_usd` is the fast model's share. */
export type LiveDay = { day: string; usd: number; sessions: number; intent_usd: number; intent_calls: number };

/** The local calendar day, `YYYY-MM-DD`. */
export const dayOf = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** One session's entry, on whichever day it started. */
const entryOf = (file: LedgerFile, sessionId: string) => Object.values(file.days).find((day) => day[sessionId])?.[sessionId];

/** A day's total from the ledger as read: its sessions and the fast model's line. */
function dayTotal(file: LedgerFile, day: string): LiveDay {
	const sessions = Object.values(file.days[day] ?? {});
	const intents = Object.values(file.intents[day] ?? {});
	const intentUsd = intents.reduce((sum, line) => sum + intentCost(line), 0);
	return {
		day, usd: sessions.reduce((sum, entry) => sum + entryCost(entry), 0) + intentUsd, sessions: sessions.length,
		intent_usd: intentUsd, intent_calls: intents.reduce((sum, line) => sum + line.calls, 0)
	};
}

/** Live chat cost per day: each session on the day it started, priced from the usage heard for it. */
export class LiveChatLedger {
	private queue: Promise<unknown> = Promise.resolve();

	constructor(readonly path: string, private readonly now: () => Date = () => new Date()) {}

	private async read(): Promise<LedgerFile> {
		const text = await readFile(this.path, 'utf8').catch((cause) => {
			if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
			throw cause;
		});
		return ledgerSchema.parse(text ? JSON.parse(text) : {});
	}

	private update<T>(mutate: (file: LedgerFile) => T): Promise<T> {
		const run = this.queue.then(async () => {
			const file = await this.read();
			const result = mutate(file);
			await mkdir(dirname(this.path), { recursive: true });
			await writeFile(`${this.path}.tmp`, JSON.stringify(file, null, '\t') + '\n');
			await rename(`${this.path}.tmp`, this.path);
			return result;
		});
		this.queue = run.catch(() => undefined);
		return run;
	}

	/** A session was opened: it costs its 15 s start from now on, even if the browser never reports again. */
	open(sessionId: string, projectId: string, engine: LiveEngine = 'gpt-live'): Promise<void> {
		const now = this.now();
		return this.update((file) => {
			const day = (file.days[dayOf(now)] ??= {});
			day[sessionId] ??= { project_id: projectId, started_at: now.toISOString(), closed_at: null, engine, tokens: noTokens(), active_seconds: 0, paused_seconds: 0 };
		});
	}

	/**
	 * Usage heard for a session (`session.usage.updated`, or `session.closed` with `closed`). Counts only grow, so a
	 * late or repeated report can't lower the total. False when the ledger never opened that session.
	 */
	async record(sessionId: string, usage: LiveUsage, closed = false): Promise<boolean> {
		return (await this.report(sessionId, usage, closed)) !== null;
	}

	/**
	 * `record`, answering the session's cost and today's total from the same write (one read of the ledger, not
	 * three). Null when the ledger never opened that session.
	 */
	report(sessionId: string, usage: LiveUsage | { tokens: Partial<GeminiTokens> }, closed = false): Promise<{ chat_usd: number; today_usd: number } | null> {
		const now = this.now();
		return this.update((file) => {
			const entry = entryOf(file, sessionId);
			if (!entry) return null;
			if ('tokens' in usage) entry.tokens = maxTokens(entry.tokens, usage.tokens);
			else {
				entry.active_seconds = Math.max(entry.active_seconds, usage.active_seconds);
				entry.paused_seconds = Math.max(entry.paused_seconds, usage.paused_seconds);
			}
			if (closed) entry.closed_at ??= now.toISOString();
			return { chat_usd: entryCost(entry), today_usd: dayTotal(file, dayOf(now)).usd };
		});
	}

	/** One session's entry and cost, or null. */
	async session(sessionId: string): Promise<(LedgerEntry & { usd: number }) | null> {
		const entry = entryOf(await this.read(), sessionId);
		return entry ? { ...entry, usd: entryCost(entry) } : null;
	}

	/** One fast-model call (Live chat 14), added to today's line for its model. Priced when read. */
	recordIntent(model: string, usage: IntentUsage): Promise<void> {
		const now = this.now();
		return this.update((file) => {
			const day = (file.intents[dayOf(now)] ??= {});
			const line = (day[model] ??= { calls: 0, input_tokens: 0, cached_tokens: 0, output_tokens: 0 });
			line.calls += 1;
			line.input_tokens += Math.max(0, usage.input_tokens);
			line.cached_tokens += Math.max(0, usage.cached_tokens);
			line.output_tokens += Math.max(0, usage.output_tokens);
		});
	}

	/** Today's total (or another day's): the sessions, plus the fast model's line. */
	async day(day = dayOf(this.now())): Promise<LiveDay> {
		return dayTotal(await this.read(), day);
	}
}

// --- Route handlers -------------------------------------------------------------------------------------------

type Result = { status: number; body: unknown };
const fail = (status: number, message: string): Result => ({ status, body: { ok: false, error: { message } } });

/** GET `/api/live-chat`: whether Live chat is offered (the key is set), today's total and the warning amount. */
export async function handleLiveStatus(deps: { apiKey: string | null; geminiKey?: string | null; engine?: LiveEngine; ledger: LiveChatLedger | null; dailyWarnUsd: number | null }): Promise<Result> {
	const engines: Record<LiveEngine, boolean> = { 'gpt-live': Boolean(deps.apiKey), 'gemini-live': Boolean(deps.geminiKey) };
	const engine = liveEngineFor(deps.engine ?? 'gpt-live', engines);
	const available = engines[engine];
	const today = available && deps.ledger ? (await deps.ledger.day()).usd : 0;
	const data: LiveStatus = { available, today_usd: today, daily_warn_usd: deps.dailyWarnUsd ?? LIVE_DEFAULT_DAILY_WARN_USD, engine, engines };
	return { status: 200, body: { ok: true, data } };
}

/** The engine a call uses: the one chosen in Settings, or the other when only the other has its key. */
export function liveEngineFor(chosen: LiveEngine, engines: Record<LiveEngine, boolean>): LiveEngine {
	if (engines[chosen]) return chosen;
	const other: LiveEngine = chosen === 'gpt-live' ? 'gemini-live' : 'gpt-live';
	return engines[other] ? other : chosen;
}

export type LiveSessionDeps = {
	apiKey: string | null;
	/** `client.live.create` from the `openai` SDK, or a fake in tests. */
	createSession: (request: LiveCreateParams) => Promise<LiveCreateResponse>;
	ledger: LiveChatLedger;
	readProject: (projectId: string) => Promise<Project | null>;
	readPrompt: () => Promise<string>;
	/** The app map's body (#159, `prompts/app-map.md` below its `---`); absent or '': the voice is told it's missing. */
	readMap?: () => Promise<string>;
	store: ConversationStore;
	/** The series store, for the story brief (Live chat 14); absent: no brief. */
	series?: { read: (id: string) => Promise<SeriesRecord | null>; list: () => Promise<SeriesRecord[]> };
};

const sessionBody = z.object({ sdp: z.string().min(10).max(100_000), screen: z.unknown().optional() });

/**
 * POST `/api/projects/[projectId]/live-chat`: opens one GPT-Live session for the browser's offer. Answers the
 * session id, the SDP answer, the conversation thread spoken turns go into, and today's total.
 */
export async function handleLiveSession(deps: LiveSessionDeps, projectId: string, raw: unknown): Promise<Result> {
	if (!deps.apiKey) return fail(404, 'Live chat is off: CSP_OPENAI_API_KEY is not set');
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id');
	const body = sessionBody.safeParse(raw);
	if (!body.success) return fail(400, 'Send the WebRTC offer as { sdp }');
	const project = await deps.readProject(projectId);
	if (!project) return fail(404, 'Project not found');

	// A series that can't be read leaves the voice without a brief; the call still opens.
	const series = deps.series ? await seriesFor(project, deps.series).catch(() => null) : null;
	const story = series ? storyBrief(series, project) : '';
	const app_map = deps.readMap ? await deps.readMap().catch(() => '') : '';
	const instructions = liveInstructions(await deps.readPrompt(), { ...liveFields(project, body.data.screen), story, app_map });
	let reply: LiveCreateResponse;
	try {
		reply = await deps.createSession(liveSessionRequest(instructions, body.data.sdp));
	} catch (cause) {
		const status = (cause as { status?: number })?.status;
		const message = cause instanceof Error ? cause.message : String(cause);
		// The SDK's message never holds the key, but strip anything key-shaped all the same.
		return fail(502, `GPT-Live would not open the session${status ? ` (${status})` : ''}: ${message.replace(/sk-[A-Za-z0-9_-]+/g, 'sk-…')}`);
	}
	if (!reply?.session?.id || !reply?.transport?.sdp) return fail(502, 'GPT-Live answered without a session or an SDP answer');
	await deps.ledger.open(reply.session.id, projectId);
	const thread = await deps.store.current(projectId);
	const today = await deps.ledger.day();
	return { status: 201, body: { ok: true, data: { session_id: reply.session.id, sdp: reply.transport.sdp, thread_id: thread.thread_id, today_usd: today.usd } } };
}

const usageBody = z.object({ session_id: z.string().min(1).max(200), usage: usageSchema.optional(), tokens: tokensSchema.optional(), closed: z.boolean().default(false) })
	.refine((body) => Boolean(body.usage) !== Boolean(body.tokens), 'Send usage (GPT-Live) or tokens (Gemini Live)');

/** POST `/api/live-chat/usage`: the usage GPT-Live reported to the browser. Answers this chat's and today's totals. */
export async function handleLiveUsage(deps: { ledger: LiveChatLedger }, raw: unknown): Promise<Result> {
	const body = usageBody.safeParse(raw);
	if (!body.success) return fail(400, 'Send { session_id, usage: { active_seconds, paused_seconds } } or { session_id, tokens }');
	const totals = await deps.ledger.report(body.data.session_id, body.data.tokens ? { tokens: body.data.tokens } : body.data.usage!, body.data.closed);
	if (!totals) return fail(404, 'No such Live chat session');
	return { status: 200, body: { ok: true, data: totals } };
}

const turnsBody = z.object({
	thread_id: z.string().min(1),
	turns: z.array(z.object({ id: z.string().regex(/^live-[\w-]+$/).max(200), role: z.enum(['user', 'assistant']), text: z.string().max(20_000) })).max(200)
});

/** POST `/api/projects/[projectId]/live-chat/turns`: spoken turns saved (or grown in place) in the thread. */
export async function handleSpokenTurns(deps: { store: ConversationStore; exists: (projectId: string) => Promise<boolean> }, projectId: string, raw: unknown): Promise<Result> {
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id');
	const body = turnsBody.safeParse(raw);
	if (!body.success) return fail(400, 'Send { thread_id, turns: [{ id, role, text }] }');
	if (!(await deps.exists(projectId))) return fail(404, 'Project not found');
	if (!(await deps.store.read(projectId, body.data.thread_id))) return fail(404, 'No such conversation thread');
	const turns: Turn[] = body.data.turns.filter((turn) => turn.text.trim()).map((turn) => ({
		id: turn.id, role: turn.role, parts: [{ type: 'text', text: turn.text.trim() }], metadata: { spoken: true }
	}));
	const thread = await deps.store.saveTurns(projectId, body.data.thread_id, turns);
	return { status: 200, body: { ok: true, data: { saved: turns.length, turns: thread.turns.length } } };
}
