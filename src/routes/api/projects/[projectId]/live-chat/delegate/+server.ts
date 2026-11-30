import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getNotionToken, getProjectRoot, getProjectStore, getSeriesParent, getSeriesStore, resolveProjectModel } from '$lib/server/config';
import { ConversationStore } from '$lib/server/conversation-store';
import { createNotionApi } from '$lib/server/notion';
import { chatModel, readAgentChatDeps } from '$lib/server/agent-chat';
import { handleDelegation } from '$lib/server/live-delegation';

/** Live chat 7 (#94): a job the voice handed over, run as an ordinary Agent turn (`live-delegation.ts`). */
export const POST: RequestHandler = async ({ params, request }) => {
	const token = await getNotionToken();
	const result = await handleDelegation({
		readProject: (id) => getProjectStore().readProject(id),
		store: new ConversationStore(getProjectRoot()),
		model: async (project) => {
			const resolved = await resolveProjectModel(project);
			return resolved.ok ? { ok: true, model: chatModel(resolved.connection) } : { ok: false, message: resolved.message };
		},
		chat: await readAgentChatDeps((id) => getSeriesStore().read(id), token ? createNotionApi(token) : null, { list: () => getSeriesStore().list(), parent: getSeriesParent() })
	}, params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
