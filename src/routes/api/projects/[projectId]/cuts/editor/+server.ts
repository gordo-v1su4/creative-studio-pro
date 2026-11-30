import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getEditorDeps } from '$lib/server/config';
import { handleEditorPass, handleEditorQuote } from '$lib/server/editor';

/** Editor 5 (#108): the price of an edit pass on a locked version (GET), and the pass itself (POST, `server/editor.ts`). */
export const GET: RequestHandler = async ({ params, url }) => {
	const result = await handleEditorQuote(getEditorDeps(), params.projectId, url.searchParams);
	return json(result.body, { status: result.status });
};

export const POST: RequestHandler = async ({ params, request }) => {
	const result = await handleEditorPass(getEditorDeps(), params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
