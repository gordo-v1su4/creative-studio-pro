import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { getProjectFileDeps } from '$lib/server/config';
import { serveProjectFile } from '$lib/server/project-files';

/**
 * Read-only media route. A take keeps this address wherever its bytes live: Review Room for a stored take, the
 * studio store for an unstored one, a local `files/` copy only as a fallback (ADR 0016; `project-files.ts`).
 */
export const GET: RequestHandler = async ({ params, request, url }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) error(400, 'Invalid project id');
	return serveProjectFile(getProjectFileDeps(), { projectId: projectId.data, path: params.path, request, url });
};
