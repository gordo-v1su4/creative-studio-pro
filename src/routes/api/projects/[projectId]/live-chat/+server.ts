import { json } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import OpenAI from 'openai';
import type { RequestHandler } from './$types';
import { getLiveChatLedger, getOpenAIKey, getProjectRoot, getProjectStore, getSeriesStore } from '$lib/server/config';
import { ConversationStore } from '$lib/server/conversation-store';
import { handleLiveSession } from '$lib/server/live-chat';
import { readAppMap } from '$lib/server/agent-voice';

/**
 * Live chat (ADR 0014, #93): the browser's WebRTC offer in, GPT-Live's answer out. The server opens the session with
 * the project key, so the key never reaches the browser; audio then flows straight between browser and OpenAI.
 */
const PROMPT = join(process.cwd(), 'prompts', 'live-chat.md');

export const POST: RequestHandler = async ({ params, request }) => {
	const apiKey = getOpenAIKey();
	const client = apiKey ? new OpenAI({ apiKey }) : null;
	const result = await handleLiveSession({
		apiKey,
		// One try with a short timeout: a retry could open (and bill) a second session for the same offer, and the
		// browser gives up on this route after 20 s.
		createSession: (body) => client!.live.create(body, { timeout: 15_000, maxRetries: 0 }),
		ledger: getLiveChatLedger(),
		readProject: (id) => getProjectStore().readProject(id),
		readPrompt: () => readFile(PROMPT, 'utf8'),
		readMap: () => readAppMap(),
		store: new ConversationStore(getProjectRoot()),
		series: { read: (id) => getSeriesStore().read(id), list: () => getSeriesStore().list() }
	}, params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
