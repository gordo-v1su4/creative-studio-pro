import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getEditorDeps } from '$lib/server/config';
import { handleEditorAsk } from '$lib/server/editor-ask';

/** Editor 10 (#113): a spoken question about the Editor's notes, put to the Editor with the pass's context. Reads only. */
export const POST: RequestHandler = async ({ params, request }) => {
	const { gemini, readProject, log } = getEditorDeps();
	const result = await handleEditorAsk({ gemini, readProject, log }, params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
