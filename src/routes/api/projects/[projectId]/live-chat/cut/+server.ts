import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { handleCut } from '$lib/server/live-look';
import { visionDeps } from '$lib/server/live-vision';
import { WATCH_WIDTH } from '$lib/domain/live-watch';

/** Live chat 13 (#101): "find a better place to cut", the cut point and frames each side judged by the Agent (`live-look.ts`). */
export const POST: RequestHandler = async ({ params, request }) => {
	const result = await handleCut(visionDeps(params.projectId, WATCH_WIDTH), params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
