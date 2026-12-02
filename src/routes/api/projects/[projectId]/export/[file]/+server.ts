import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { getProjectRoot } from '$lib/server/config';
import { exportFile, isExportFile } from '$lib/server/pulled-copy';

/**
 * One of a project's JSON files, as held here, for `bun run pull-project` (GitHub #123): `ledger.jsonl`,
 * `prep.json`, `canvas-layout.json`, or `series.json` (the series cache it needs). Read only; never media.
 * On Hosted Studio the sign-in hook lets it through only for the operator (a session, or the operator token).
 */
export const GET: RequestHandler = async ({ params }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success || !isExportFile(params.file)) return json({ ok: false, error: { code: 'NOT_FOUND', message: 'No such project file' } }, { status: 404 });
	const file = await exportFile(getProjectRoot(), projectId.data, params.file);
	if (!file) return json({ ok: false, error: { code: 'NOT_FOUND', message: `Project ${projectId.data} has no ${params.file}` } }, { status: 404 });
	return new Response(file.body, { headers: { 'content-type': `${file.type}; charset=utf-8`, 'cache-control': 'private, no-store' } });
};
