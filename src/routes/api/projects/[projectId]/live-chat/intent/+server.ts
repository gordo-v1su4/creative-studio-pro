import { json } from '@sveltejs/kit';
import OpenAI from 'openai';
import type { RequestHandler } from './$types';
import { getLiveChatLedger, getOpenAIKey, getProjectStore, getSeriesStore } from '$lib/server/config';
import { seriesFor, storyBrief } from '$lib/server/story-brief';
import { handleLiveIntent } from '$lib/server/live-intent';

/** Live chat 14 (#102): the fast model reads a spoken ask into moves (`live-intent.ts`). Reads only. */
export const POST: RequestHandler = async ({ params, request }) => {
	const apiKey = getOpenAIKey();
	const client = apiKey ? new OpenAI({ apiKey }) : null;
	const result = await handleLiveIntent({
		apiKey,
		complete: (body, options) => client!.chat.completions.create(body, options),
		ledger: getLiveChatLedger(),
		exists: async (id) => (await getProjectStore().readProject(id)) !== null,
		story: async (id) => {
			const project = await getProjectStore().readProject(id);
			const series = project ? await seriesFor(project, getSeriesStore()) : null;
			return project && series ? storyBrief(series, project) : '';
		}
	}, params.projectId, await request.json().catch(() => null));
	return json(result.body, { status: result.status });
};
