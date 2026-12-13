import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getCouncilDeps } from '$lib/server/config';
import { handleCouncilQuote, handleCouncilRun } from '$lib/server/council';

/** The council (R&D, ADR 0019): who sits and what a run costs on a locked version (GET), and a run (POST, `server/council.ts`). */
export const GET: RequestHandler = async ({ params, url }) => {
	const result = await handleCouncilQuote(getCouncilDeps(), params.projectId, url.searchParams);
	return json(result.body, { status: result.status });
};

export const POST: RequestHandler = async ({ params, request }) => {
	const result = await handleCouncilRun(getCouncilDeps(), params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
