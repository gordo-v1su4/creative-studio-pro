import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { uuid7ish } from '$lib/domain/ids';
import { getGateway, getProjectMedia, getProjectStore } from '$lib/server/config';
import { commandStatus } from '$lib/server/http';
import { saveVerifiedSplit } from '$lib/server/split-shots';
import { createSplitter } from '$lib/server/splitter';

const requestSchema = z.object({ take_id: idSchema, name: z.string().trim().min(1).max(120).optional() });
const fail = (status: number, message: string) => json({ ok: false, error: { code: status === 404 ? 'NOT_FOUND' : 'INVALID_COMMAND', message, retryable: status >= 500, source: 'splitter' } }, { status });

/**
 * Split a take into shots (V1S-131): the splitter scene-detects it, the shot
 * clips are put in the studio store as shots/<group>/ (#124), and a new group of shot beats is made.
 */
export const POST: RequestHandler = async ({ params, request }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) return fail(400, 'Invalid project id');
	const parsed = requestSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? 'Invalid split request');
	const project = await getProjectStore().readProject(projectId.data);
	if (!project) return fail(404, 'Project not found');
	const take = project.production.assets.find((asset) => asset.asset_id === parsed.data.take_id);
	if (!take || take.kind !== 'video') return fail(400, 'Only a video take can be split into shots');
	const media = getProjectMedia();
	const source = await media.local(projectId.data, take.url, project);
	if (!source) return fail(400, 'The take is not a file in the project');

	const splitter = createSplitter({ url: env.CSP_SPLITTER_URL || 'https://splitter.serving.cloud', pin: env.SPLITTER_APP_ACCESS_PIN || null });
	const groupId = uuid7ish();
	let split;
	try {
		split = await saveVerifiedSplit({ source, splitter, media, projectId: projectId.data, groupId });
	} catch (cause) {
		return fail(502, cause instanceof Error ? cause.message : 'The splitter failed');
	}
	const { paths } = split;
	const forget = () => Promise.all(paths.map((path) => media.remove(projectId.data, path).catch(() => undefined)));
	// Re-read: the project may have moved on while the splitter worked (and each put bumped its version).
	const current = await getProjectStore().readProject(projectId.data);
	const currentTake = current?.production.assets.find((asset) => asset.asset_id === take.asset_id && asset.url === take.url);
	if (!current || !currentTake) {
		await forget();
		return fail(404, 'The source take is no longer in the project');
	}
	const name = parsed.data.name ?? `${take.name.replace(/\.[^.]+$/, '')} — shots`;
	const outcome = await getGateway().splitIntoShots(projectId.data, current.version, { group_id: groupId, name, source: currentTake, shots: split.saved, ids: uuid7ish });
	if (!outcome.ok) {
		const status = commandStatus(outcome.error);
		if (status < 500) await forget();
		return json(outcome, { status });
	}
	return json({ ok: true, data: outcome.data, group_id: groupId, shots: split.saved.length, coverage: split.coverage });
};
