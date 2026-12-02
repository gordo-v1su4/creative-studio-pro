import type { RequestHandler } from './$types';
import { advanceRoute, sendRoute } from '$lib/server/score-routes';
import { scoreRouteDeps } from '$lib/server/score-config';

/** #131: send one score request to Suno (SPENDS credits; only from the priced button's click), or follow the latest. */
export const POST: RequestHandler = ({ params, request, url }) => sendRoute(scoreRouteDeps(url.origin), params.projectId, request);
export const GET: RequestHandler = ({ params, url }) => advanceRoute(scoreRouteDeps(url.origin), params.projectId);
