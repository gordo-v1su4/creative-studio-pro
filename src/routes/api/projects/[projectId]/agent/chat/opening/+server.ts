import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { readScreenState, screenContext } from '$lib/domain/screen-context';
import { getProjectRoot, getProjectStore, getSeriesStore, resolveProjectModel } from '$lib/server/config';
import { ConversationStore } from '$lib/server/conversation-store';
import { showOf } from '$lib/server/higgsfield-autofile';
import { createOpenAICompatibleClient } from '$lib/server/model-provider';
import { writeOpeningSummary } from '$lib/server/stage-agent';
import { castOf, openThread } from '$lib/server/chat-opening';

/**
 * The Story chat's opening: POST with the thread on screen. An empty thread gets the Agent's first turn (a plain
 * summary in names, then "What do you want to work on?"); a thread with turns comes back as it is, so a reload
 * never opens it again. Without a model the summary is written from the same facts in plain sentences.
 */
export const POST: RequestHandler = async ({ params, request }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) return json({ ok: false, error: { message: 'Invalid project id' } }, { status: 400 });
	const project = await getProjectStore().readProject(projectId.data);
	if (!project) return json({ ok: false, error: { message: 'Project not found' } }, { status: 404 });
	const body = (await request.json().catch(() => null)) as { thread_id?: string; screen?: unknown } | null;
	const threadId = body?.thread_id && idSchema.safeParse(body.thread_id).success ? body.thread_id : null;

	const thread = await openThread(new ConversationStore(getProjectRoot()), projectId.data, threadId, async () => {
		const cast = castOf(await showOf(getSeriesStore(), project).catch(() => null));
		const screen = screenContext(project, readScreenState(body?.screen));
		const resolved = await resolveProjectModel(project);
		// No model: the client below fails at once, and the summary falls back to plain sentences.
		const client = resolved.ok ? createOpenAICompatibleClient(resolved.connection) : { choice: { provider: 'kimi' as const, model: 'none', base_url: null }, generate: async () => { throw new Error('No Agent model'); } };
		return writeOpeningSummary(client, project, { cast, screen });
	});
	return json({ ok: true, data: { thread } });
};
