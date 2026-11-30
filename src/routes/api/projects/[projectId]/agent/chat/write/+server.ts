import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { getNotionToken, getProjectStore, getSeriesStore } from '$lib/server/config';
import { createNotionApi } from '$lib/server/notion';
import { writeStoryCard } from '$lib/server/story-cards';

/** Live chat 4 (V1S-569, ADR 0014): a Story chat card's "Write to Notion". The only place the chat writes to Notion. */
export const POST: RequestHandler = async ({ params, request }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) return json({ ok: false, error: 'Invalid project id' }, { status: 400 });
	const token = await getNotionToken();
	const { status, result } = await writeStoryCard({
		readProject: (id) => getProjectStore().readProject(id),
		readSeries: (id) => getSeriesStore().read(id),
		notion: token ? createNotionApi(token) : null
	}, projectId.data, await request.json().catch(() => null));
	return json(result, { status });
};
