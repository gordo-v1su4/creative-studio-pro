import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getGateway, getOperatorId, getProjectStore, getSeriesStore, resolveStageAgent } from '$lib/server/config';
import { handleStageAgent } from '$lib/server/stage-agent-handler';
import { showOf } from '$lib/server/higgsfield-autofile';

export const POST: RequestHandler = async ({ params, request }) => {
	let body: unknown;
	try { body = await request.json(); }
	catch { return json({ ok: false, error: { code: 'INVALID_COMMAND', message: 'Request body is not JSON', retryable: false, source: 'stage-agent' } }, { status: 400 }); }
	const result = await handleStageAgent(params.projectId, body, {
		store: getProjectStore(),
		gateway: getGateway(),
		agent: resolveStageAgent,
		operator: getOperatorId(),
		// The show's References by name, so the Agent says "Mara" and "Video Haven", not "the lead" and "the store".
		readCast: async (project) => {
			const show = await showOf(getSeriesStore(), project);
			if (!show) return null;
			const items = show.references?.items ?? [];
			const named = (kind: string) => items.filter((item) => item.kind.toLowerCase() === kind).map((item) => item.name);
			return { show: show.title, characters: named('character'), places: named('location') };
		}
	});
	return json(result.body, { status: result.status });
};
