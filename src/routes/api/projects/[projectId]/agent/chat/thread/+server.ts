import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getProjectRoot, getProjectStore } from '$lib/server/config';
import { ConversationStore, handleConversation } from '$lib/server/conversation-store';

/** The project's saved Agent conversation (Live chat 2, #89): GET loads the current thread, POST starts a new chat. */
const deps = () => ({ store: new ConversationStore(getProjectRoot()), exists: async (id: string) => Boolean(await getProjectStore().readProject(id)) });

export const GET: RequestHandler = async ({ params }) => {
	const result = await handleConversation('GET', params.projectId, deps());
	return json(result.body, { status: result.status });
};

export const POST: RequestHandler = async ({ params }) => {
	const result = await handleConversation('POST', params.projectId, deps());
	return json(result.body, { status: result.status });
};
