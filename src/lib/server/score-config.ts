import { getGateway, getProjectMedia, getProjectStore, getStudioStore } from './config';
import { storeKeyOfPath } from './project-files';
import type { ScoreRouteDeps } from './score-routes';
import { songGrid } from './song-grid';
import { openSunoSession, SunoAuthStore } from './suno';

/** The Score routes' real reach: the project store and gateway, Suno with the stored sign-in, the studio store. */
export function scoreRouteDeps(origin: string): ScoreRouteDeps {
	return {
		readProject: (projectId) => getProjectStore().readProject(projectId),
		gateway: getGateway(),
		score: (projectId) => ({
			openSession: () => openSunoSession(new SunoAuthStore(), origin),
			keep: (fileName, bytes, type) => getProjectMedia().keep(projectId, fileName, bytes, type ?? 'audio/mpeg'),
			async drop(url) {
				// Only a kept `stored/` file of this project, by its own key; nothing else is ever deleted from here.
				const path = getProjectMedia().pathOf(projectId, url);
				const key = path ? storeKeyOfPath(path) : null;
				if (key) await getStudioStore()?.delete(key);
			},
			grid: songGrid,
			fetch: ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: AbortSignal.timeout(120_000) })) as typeof fetch,
			now: () => new Date()
		})
	};
}
