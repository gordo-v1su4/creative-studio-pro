import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getProjectRoot, getProjectStore, resolveProjectModel } from '$lib/server/config';
import { ConversationStore } from '$lib/server/conversation-store';
import { createOpenAICompatibleClient, fetchProviderModels } from '$lib/server/model-provider';
import { grabFrame } from '$lib/server/cut-frames';
import { handleWatch, projectFile } from '$lib/server/live-watch';
import { WATCH_WIDTH } from '$lib/domain/live-watch';

/** Live chat 9 (#96): "let me watch it", the stretch of the cut around the playhead judged by the Agent (`live-watch.ts`). */
export const POST: RequestHandler = async ({ params, request }) => {
	const root = getProjectRoot();
	const result = await handleWatch({
		readProject: (id) => getProjectStore().readProject(id),
		store: new ConversationStore(root),
		model: async (project) => {
			const resolved = await resolveProjectModel(project);
			if (!resolved.ok) return { ok: false, message: resolved.message };
			const { connection } = resolved;
			// Whether the model takes images, from the provider's own listing; unknown when it can't be read.
			const listed = await fetchProviderModels(connection.baseURL, connection.apiKey).catch(() => null);
			const entry = listed?.find((model) => model.id === connection.choice.model);
			return { ok: true, client: createOpenAICompatibleClient(connection), vision: entry ? entry.vision : null };
		},
		frames: {
			sourceFor: (asset) => projectFile(root, params.projectId, asset.url),
			grab: (source, seconds) => grabFrame(source, seconds, WATCH_WIDTH)
		}
	}, params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
