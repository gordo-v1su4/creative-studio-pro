import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { getGateway, getNotionToken, getProjectStore, getSeriesParent, getSeriesStore } from '$lib/server/config';
import { createNotionApi } from '$lib/server/notion';
import { writeStoryCard } from '$lib/server/story-cards';
import { makeSeriesForProject, seriesInput } from '$lib/server/series-create';

/**
 * Live chat 4 (V1S-569, ADR 0014): a Story chat card's "Write to Notion". The only place the chat writes to Notion.
 * Live chat 5 (V1S-570): the "Make the series" card makes a new series from template v3 and links this project.
 */
export const POST: RequestHandler = async ({ params, request }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) return json({ ok: false, error: 'Invalid project id' }, { status: 400 });
	const token = await getNotionToken();
	const body = (await request.json().catch(() => null)) as { tool?: unknown; input?: unknown } | null;
	if (body?.tool === 'write_series') {
		const input = seriesInput.safeParse(body.input);
		if (!input.success) return json({ ok: false, error: input.error.issues[0]?.message ?? 'Send the series: title, story and Episode 1' }, { status: 400 });
		const made = await makeSeriesForProject({
			notion: token ? createNotionApi(token) : null, parent: getSeriesParent(), readProject: (id) => getProjectStore().readProject(id), store: getSeriesStore(), gateway: getGateway()
		}, projectId.data, input.data);
		if (!made.ok) return json({ ok: false, error: made.error }, { status: made.status });
		return json({ ok: true, action: made.action, kind: made.kind, title: made.title, page_id: made.page_id, url: made.url, project: made.project });
	}
	const { status, result } = await writeStoryCard({
		readProject: (id) => getProjectStore().readProject(id),
		readSeries: (id) => getSeriesStore().read(id),
		notion: token ? createNotionApi(token) : null
	}, projectId.data, body);
	return json(result, { status });
};
