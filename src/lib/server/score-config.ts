import { getGateway, getProjectMedia, getProjectStore } from './config';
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
			keep: (fileName, bytes) => getProjectMedia().keep(projectId, fileName, bytes, 'audio/mpeg'),
			grid: songGrid,
			fetch: ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: AbortSignal.timeout(120_000) })) as typeof fetch,
			now: () => new Date()
		})
	};
}
