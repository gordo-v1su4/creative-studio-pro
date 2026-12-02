import { z } from 'zod';
import type { RequestHandler } from './$types';
import { advanceRoute } from '$lib/server/score-routes';
import { scoreRouteDeps } from '$lib/server/score-config';

/** #131: the operator's click approving one take's download credit (Suno answered `requires_credit`). SPENDS one. */
export const POST: RequestHandler = async ({ params, request, url }) => {
	const body = z.object({ clip_id: z.string().min(1).max(200) }).safeParse(await request.json().catch(() => null));
	return advanceRoute(scoreRouteDeps(url.origin), params.projectId, body.success ? body.data.clip_id : '\u0000');
};
