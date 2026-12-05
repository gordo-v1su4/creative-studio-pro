import { json } from '@sveltejs/kit';
import { convertToModelMessages, createUIMessageStreamResponse, streamText, type UIMessage } from 'ai';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { getNotionToken, getProjectRoot, getProjectStore, getSeriesParent, getSeriesStore, resolveProjectModel } from '$lib/server/config';
import { providerOptionsFor } from '$lib/server/model-provider';
import { ConversationStore, beginChatTurn, type Turn } from '$lib/server/conversation-store';
import { createNotionApi } from '$lib/server/notion';
import { agentChatTurn, chatModel, readAgentChatDeps } from '$lib/server/agent-chat';
import { suggestionReply, suggestionStream } from '$lib/server/chat-opening';

/**
 * The Agent's free chat (V1S-282) on the Vercel AI SDK: streamed replies through the project's model provider
 * (Hyper, custom endpoint, Kimi, Raycast bridge — any OpenAI-compatible connection), with the story-interview
 * skill as its brief. Its brief and tools (read the series, cards for loglines and Notion writes) live in
 * `agent-chat.ts`, shared with Live chat's delegated turns.
 */
export const POST: RequestHandler = async ({ params, request }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) return json({ ok: false, error: { message: 'Invalid project id' } }, { status: 400 });
	const project = await getProjectStore().readProject(projectId.data);
	if (!project) return json({ ok: false, error: { message: 'Project not found' } }, { status: 404 });
	const resolved = await resolveProjectModel(project);
	if (!resolved.ok) return json({ ok: false, error: { message: `No Agent model: ${resolved.message}` } }, { status: 503 });
	const body = (await request.json().catch(() => null)) as { messages?: UIMessage[]; thread_id?: string; screen?: unknown } | null;
	if (!Array.isArray(body?.messages)) return json({ ok: false, error: { message: 'Send the chat messages' } }, { status: 400 });

	// Live chat 2 (#89): every turn is saved in the project's conversation, and loads again on reload.
	const turn = await beginChatTurn(new ConversationStore(getProjectRoot()), projectId.data, body.messages as Turn[], body.thread_id);

	// "I don't know" to the opening: a few named next things from the project itself, no model call.
	const suggestions = suggestionReply(project, body.messages as Turn[]);
	if (suggestions) return createUIMessageStreamResponse({ stream: suggestionStream(suggestions, turn.stream) });

	const token = await getNotionToken();
	const setup = await agentChatTurn(project, body.screen, await readAgentChatDeps((id) => getSeriesStore().read(id), token ? createNotionApi(token) : null, { list: () => getSeriesStore().list(), parent: getSeriesParent() }), { history: body.messages as Turn[] });

	const result = streamText({
		model: chatModel(resolved.connection),
		providerOptions: providerOptionsFor(resolved.connection.choice),
		system: setup.system,
		messages: await convertToModelMessages(body.messages),
		stopWhen: setup.stopWhen,
		tools: setup.tools
	});
	return result.toUIMessageStreamResponse(turn.stream);
};
