import type { RequestHandler } from './$types';
import { quoteRoute } from '$lib/server/score-routes';
import { scoreRouteDeps } from '$lib/server/score-config';

/** #131: the score request's price and what the live schema takes. Reads only. */
export const POST: RequestHandler = ({ params, request, url }) => quoteRoute(scoreRouteDeps(url.origin), params.projectId, request);
