import type { RequestHandler } from './$types';
import { clearRoute } from '$lib/server/score-routes';
import { scoreRouteDeps } from '$lib/server/score-config';

/** #160: the answer to the one offer to clear the other takes; on yes their files leave our storage (never Suno's library). */
export const POST: RequestHandler = ({ params, request, url }) => clearRoute(scoreRouteDeps(url.origin), params.projectId, request);
