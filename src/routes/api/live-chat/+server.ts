import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { getAppSettingsStore, getGeminiKey, getLiveChatLedger, getOpenAIKey } from '$lib/server/config';
import { handleLiveStatus } from '$lib/server/live-chat';

/**
 * Live chat (ADR 0014): whether it is offered (the chosen voice's key is set, never the key itself), today's total,
 * the warning amount, and which voice it uses (R&D: GPT-Live or Gemini Live).
 */
async function status() {
	const apiKey = getOpenAIKey();
	const geminiKey = getGeminiKey();
	const settings = await getAppSettingsStore().read();
	const result = await handleLiveStatus({ apiKey, geminiKey, engine: settings.live_chat.engine, ledger: apiKey || geminiKey ? getLiveChatLedger() : null, dailyWarnUsd: settings.live_chat.daily_warn_usd });
	return json(result.body, { status: result.status });
}
export const GET: RequestHandler = status;

/** The settings: `{ daily_warn_usd?: number | null, engine?: 'gpt-live' | 'gemini-live' }` (daily_warn_usd null: back to the default). */
export const POST: RequestHandler = async ({ request }) => {
	const parsed = z.object({
		daily_warn_usd: z.number().min(0).max(1000).nullable().optional(),
		engine: z.enum(['gpt-live', 'gemini-live']).optional()
	}).refine((body) => body.daily_warn_usd !== undefined || body.engine !== undefined).safeParse(await request.json().catch(() => null));
	if (!parsed.success) return json({ ok: false, error: { message: 'Send daily_warn_usd (0 to 1000, or null) and/or engine (gpt-live or gemini-live)' } }, { status: 400 });
	const { daily_warn_usd, engine } = parsed.data;
	await getAppSettingsStore().update((settings) => ({
		...settings,
		live_chat: { ...settings.live_chat, ...(daily_warn_usd !== undefined ? { daily_warn_usd } : {}), ...(engine ? { engine } : {}) }
	}));
	return status();
};
