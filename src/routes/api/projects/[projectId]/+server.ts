import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getProjectRoot, getProjectStore } from '$lib/server/config';
import { readPulledMark } from '$lib/server/pulled-copy';

/** Thin same-origin query route (AD-1): read one project + canvas layout, and its pull mark in a local copy (#123). */
export const GET: RequestHandler = async ({ params }) => {
	const store = getProjectStore();
	const project = await store.readProject(params.projectId);
	if (!project) {
		return json({ error: { code: 'NOT_FOUND', message: `Project ${params.projectId} not found`, retryable: false, source: 'project-store' } }, { status: 404 });
	}
	const layout = await store.readCanvasLayout(params.projectId);
	const pulled = await readPulledMark(getProjectRoot(), params.projectId);
	return json({ project, layout, pulled: pulled && { origin: pulled.origin, pulled_at: pulled.pulled_at, version: pulled.version } });
};
