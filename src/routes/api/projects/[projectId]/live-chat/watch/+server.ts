import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { handleWatch } from '$lib/server/live-watch';
import { visionDeps } from '$lib/server/live-vision';
import { WATCH_WIDTH } from '$lib/domain/live-watch';

/** Live chat 9 (#96): "let me watch it", the stretch of the cut around the playhead judged by the Agent (`live-watch.ts`). */
export const POST: RequestHandler = async ({ params, request }) => {
	const result = await handleWatch(visionDeps(params.projectId, WATCH_WIDTH), params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
