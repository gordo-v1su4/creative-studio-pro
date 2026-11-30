import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getProjectRoot, getProjectStore } from '$lib/server/config';
import { ConversationStore } from '$lib/server/conversation-store';
import { handleSpokenTurns } from '$lib/server/live-chat';

/** Live chat's spoken turns, saved into the project's conversation as ordinary chat text marked spoken. */
export const POST: RequestHandler = async ({ params, request }) => {
	const result = await handleSpokenTurns({
		store: new ConversationStore(getProjectRoot()),
		exists: async (id) => Boolean(await getProjectStore().readProject(id))
	}, params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
