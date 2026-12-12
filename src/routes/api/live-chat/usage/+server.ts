import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getGeminiKey, getLiveChatLedger, getOpenAIKey } from '$lib/server/config';
import { handleLiveUsage } from '$lib/server/live-chat';

/** Live chat usage as GPT-Live reported it to the browser, kept in the per-day cost ledger. */
export const POST: RequestHandler = async ({ request }) => {
	if (!getOpenAIKey() && !getGeminiKey()) return json({ ok: false, error: { message: 'Live chat is off' } }, { status: 404 });
	const result = await handleLiveUsage({ ledger: getLiveChatLedger() }, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
