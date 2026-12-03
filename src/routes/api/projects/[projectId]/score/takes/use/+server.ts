import type { RequestHandler } from './$types';
import { useRoute } from '$lib/server/score-routes';
import { scoreRouteDeps } from '$lib/server/score-config';

/** #160: Use this take, on the operator's yes to its price. SPENDS a download credit (if Suno asks one) and the stem split's credits. */
export const POST: RequestHandler = ({ params, request, url }) => useRoute(scoreRouteDeps(url.origin), params.projectId, request);
