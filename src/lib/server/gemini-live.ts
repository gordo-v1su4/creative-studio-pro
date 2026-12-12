import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { idSchema, type Project } from '$lib/domain/schemas';
import { GEMINI_LIVE_MODEL, GEMINI_LIVE_VOICE, GEMINI_LIVE_WS } from '$lib/domain/gemini-live';
import type { ConversationStore } from './conversation-store';
import type { SeriesRecord } from './series';
import { seriesFor, storyBrief } from './story-brief';
import { liveFields, liveInstructions, type LiveChatLedger } from './live-chat';

/**
 * Gemini Live (R&D, 2026-12-11): the server side of opening a call. The browser talks to Google over a WebSocket of
 * its own, so the server's only job is to mint a short-lived token for it (`POST v1beta/auth_tokens`), locked to the
 * model, and to hand back the instructions, the thread spoken turns go into and today's total. The key never leaves
 * the server. One token opens one session, and the same token resumes it after Google ends a connection (about every
 * ten minutes) until it expires.
 */

/** How long the token can carry a session: a long review call, with room to resume after each ten-minute reset. */
export const TOKEN_LIFE_MS = 60 * 60_000;
/** How long the browser has to open the session with it. */
export const TOKEN_START_MS = 2 * 60_000;

export type TokenRequest = { uses: number; expireTime: string; newSessionExpireTime: string; liveConnectConstraints: { model: string } };

/** The `auth_tokens` body: one session, locked to Gemini Live. The setup (instructions, tools) is sent by the browser. */
export function tokenRequest(now: Date, model = GEMINI_LIVE_MODEL): TokenRequest {
	return {
		uses: 1,
		expireTime: new Date(now.getTime() + TOKEN_LIFE_MS).toISOString(),
		newSessionExpireTime: new Date(now.getTime() + TOKEN_START_MS).toISOString(),
		liveConnectConstraints: { model: `models/${model}` }
	};
}

/** `auth_tokens` over fetch: the token's name is what the browser passes as `access_token`. */
export function createTokenMinter(apiKey: string, fetcher: typeof fetch = fetch) {
	return async (body: TokenRequest, signal?: AbortSignal): Promise<string> => {
		const response = await fetcher('https://generativelanguage.googleapis.com/v1beta/auth_tokens', {
			method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey }, body: JSON.stringify(body)
		});
		const text = await response.text();
		if (!response.ok) {
			let message = text.slice(0, 300);
			try { message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message; } catch { /* plain text */ }
			throw Object.assign(new Error(message), { status: response.status });
		}
		const name = (JSON.parse(text) as { name?: unknown }).name;
		if (typeof name !== 'string' || !name) throw new Error('Google answered without a token');
		return name;
	};
}

type Result = { status: number; body: unknown };
const fail = (status: number, message: string, code?: string): Result => ({ status, body: { ok: false, error: { message, ...(code ? { code } : {}) } } });

export type GeminiSessionDeps = {
	apiKey: string | null;
	mint: (body: TokenRequest, signal?: AbortSignal) => Promise<string>;
	ledger: LiveChatLedger;
	readProject: (projectId: string) => Promise<Project | null>;
	readPrompt: () => Promise<string>;
	readMap?: () => Promise<string>;
	store: ConversationStore;
	series?: { read: (id: string) => Promise<SeriesRecord | null>; list: () => Promise<SeriesRecord[]> };
	now?: () => Date;
};

const sessionBody = z.object({ screen: z.unknown().optional() });

/**
 * POST `/api/projects/[projectId]/live-chat/gemini`: a token for one Gemini Live session, and what the browser sends
 * in its setup. Answers { session_id, token, ws_url, model, voice, instructions, thread_id, today_usd }.
 */
export async function handleGeminiSession(deps: GeminiSessionDeps, projectId: string, raw: unknown): Promise<Result> {
	if (!deps.apiKey) return fail(404, 'Gemini Live is off: GEMINI_API_KEY is not set', 'NO_KEY');
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id');
	const body = sessionBody.safeParse(raw ?? {});
	if (!body.success) return fail(400, 'Send { screen }');
	const project = await deps.readProject(projectId);
	if (!project) return fail(404, 'Project not found');

	const series = deps.series ? await seriesFor(project, deps.series).catch(() => null) : null;
	const story = series ? storyBrief(series, project) : '';
	const app_map = deps.readMap ? await deps.readMap().catch(() => '') : '';
	const instructions = liveInstructions(await deps.readPrompt(), { ...liveFields(project, body.data.screen), story, app_map });
	let token: string;
	try {
		token = await deps.mint(tokenRequest((deps.now ?? (() => new Date()))()), AbortSignal.timeout(15_000));
	} catch (cause) {
		const status = (cause as { status?: number })?.status;
		const message = cause instanceof Error ? cause.message : String(cause);
		return fail(502, `Google would not give a Gemini Live token${status ? ` (${status})` : ''}: ${message.replace(/AIza[\w-]+/g, 'AIza…')}`, 'TOKEN');
	}
	// Our own id for the ledger: Google's session id isn't known until the socket opens.
	const sessionId = `gl_${randomUUID()}`;
	await deps.ledger.open(sessionId, projectId, 'gemini-live');
	const thread = await deps.store.current(projectId);
	const today = await deps.ledger.day();
	return {
		status: 201,
		body: { ok: true, data: { session_id: sessionId, token, ws_url: GEMINI_LIVE_WS, model: GEMINI_LIVE_MODEL, voice: GEMINI_LIVE_VOICE, instructions, thread_id: thread.thread_id, today_usd: today.usd } }
	};
}
