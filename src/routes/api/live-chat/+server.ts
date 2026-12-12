import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { getAppSettingsStore, getLiveChatLedger, getOpenAIKey } from '$lib/server/config';
import { handleLiveStatus } from '$lib/server/live-chat';

/** Live chat (ADR 0014): whether it is offered (the key is set, never the key itself), today's total and the warning amount. */
async function status() {
	const apiKey = getOpenAIKey();
	const settings = await getAppSettingsStore().read();
	const result = await handleLiveStatus({ apiKey, ledger: apiKey ? getLiveChatLedger() : null, dailyWarnUsd: settings.live_chat.daily_warn_usd });
	return json(result.body, { status: result.status });
}
export const GET: RequestHandler = status;

/** The daily warning amount (a setting): `{ daily_warn_usd: number | null }`, null back to the default. */
export const POST: RequestHandler = async ({ request }) => {
	const parsed = z.object({ daily_warn_usd: z.number().min(0).max(1000).nullable() }).safeParse(await request.json().catch(() => null));
	if (!parsed.success) return json({ ok: false, error: { message: 'daily_warn_usd must be a dollar amount from 0 to 1000, or null' } }, { status: 400 });
	await getAppSettingsStore().update((settings) => ({ ...settings, live_chat: { ...settings.live_chat, daily_warn_usd: parsed.data.daily_warn_usd } }));
	return status();
};
