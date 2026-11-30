import { json } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { RequestHandler } from './$types';
import { getNotionToken, getProjectRoot, getProjectStore, getSeriesStore, resolveProjectModel } from '$lib/server/config';
import { ConversationStore } from '$lib/server/conversation-store';
import { createNotionApi } from '$lib/server/notion';
import { AGENT_CHAT_SKILL } from '$lib/server/agent-chat';
import { handleDelegation } from '$lib/server/live-delegation';

/** Live chat 7 (#94): a job the voice handed over, run as an ordinary Agent turn (`live-delegation.ts`). */
export const POST: RequestHandler = async ({ params, request }) => {
	const token = await getNotionToken();
	const result = await handleDelegation({
		readProject: (id) => getProjectStore().readProject(id),
		store: new ConversationStore(getProjectRoot()),
		model: async (project) => {
			const resolved = await resolveProjectModel(project);
			if (!resolved.ok) return { ok: false, message: resolved.message };
			const provider = createOpenAICompatible({ name: resolved.connection.choice.provider, apiKey: resolved.connection.apiKey, baseURL: resolved.connection.baseURL });
			return { ok: true, model: provider(resolved.connection.choice.model) };
		},
		chat: {
			skill: await readFile(AGENT_CHAT_SKILL, 'utf8').catch(() => ''),
			readSeries: (id) => getSeriesStore().read(id),
			notion: token ? createNotionApi(token) : null
		}
	}, params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
