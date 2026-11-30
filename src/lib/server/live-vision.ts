import { getProjectRoot, getProjectStore, resolveProjectModel } from './config';
import { ConversationStore } from './conversation-store';
import { createOpenAICompatibleClient, fetchProviderModels } from './model-provider';
import { grabFrame } from './cut-frames';
import { projectFile, type WatchDeps } from './live-watch';

/**
 * What the Live chat routes that send pictures to the Agent share (watch, look, cut): the project's Agent model,
 * whether it takes images (from the provider's own listing; unknown when it can't be read), and frames from the
 * project's own files at `width` px.
 */
export function visionDeps(projectId: string, width: number): WatchDeps {
	const root = getProjectRoot();
	return {
		readProject: (id) => getProjectStore().readProject(id),
		store: new ConversationStore(root),
		model: async (project) => {
			const resolved = await resolveProjectModel(project);
			if (!resolved.ok) return { ok: false, message: resolved.message };
			const { connection } = resolved;
			const listed = await fetchProviderModels(connection.baseURL, connection.apiKey).catch(() => null);
			const entry = listed?.find((model) => model.id === connection.choice.model);
			return { ok: true, client: createOpenAICompatibleClient(connection), vision: entry ? entry.vision : null };
		},
		frames: {
			sourceFor: (asset) => projectFile(root, projectId, asset.url),
			grab: (source, seconds) => grabFrame(source, seconds, width)
		}
	};
}
