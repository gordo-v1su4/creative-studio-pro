import { json } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RequestHandler } from './$types';
import { getGeminiKey, getLiveChatLedger, getProjectRoot, getProjectStore, getSeriesStore } from '$lib/server/config';
import { ConversationStore } from '$lib/server/conversation-store';
import { createTokenMinter, handleGeminiSession } from '$lib/server/gemini-live';
import { readAppMap } from '$lib/server/agent-voice';

/** Gemini Live (R&D): a short-lived token for the browser's own socket to Google, and the call's setup. */
const PROMPT = join(process.cwd(), 'prompts', 'gemini-live.md');

export const POST: RequestHandler = async ({ params, request }) => {
	const apiKey = getGeminiKey();
	const result = await handleGeminiSession({
		apiKey,
		mint: apiKey ? createTokenMinter(apiKey) : async () => { throw new Error('no key'); },
		ledger: getLiveChatLedger(),
		readProject: (id) => getProjectStore().readProject(id),
		readPrompt: () => readFile(PROMPT, 'utf8'),
		readMap: () => readAppMap(),
		store: new ConversationStore(getProjectRoot()),
		series: { read: (id) => getSeriesStore().read(id), list: () => getSeriesStore().list() }
	}, params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
