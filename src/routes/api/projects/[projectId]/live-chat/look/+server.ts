import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { handleLook } from '$lib/server/live-look';
import { visionDeps } from '$lib/server/live-vision';

/** Live chat 13 (#101): "what's in this shot?", the frame on screen looked at by the Agent (`live-look.ts`). */
export const POST: RequestHandler = async ({ params, request }) => {
	const result = await handleLook(visionDeps(params.projectId, 1024), params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
