import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getProjectStore, getSeriesStore } from '$lib/server/config';
import { filingStatus } from '$lib/server/higgsfield-autofile';

/** ADR 0013 (#71): whether the project's show has a Higgsfield project, and which of its takes are not filed. Reads only. */
export const GET: RequestHandler = async ({ params }) => {
	const project = await getProjectStore().readProject(params.projectId);
	if (!project) return json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, { status: 404 });
	return json({ ok: true, data: await filingStatus(getSeriesStore(), project) });
};
