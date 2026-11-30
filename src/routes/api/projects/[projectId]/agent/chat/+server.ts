import { json } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { convertToModelMessages, stepCountIs, streamText, tool, type ToolSet, type UIMessage } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { getNotionToken, getProjectRoot, getProjectStore, getSeriesParent, getSeriesStore, resolveProjectModel } from '$lib/server/config';
import { ConversationStore, beginChatTurn, type Turn } from '$lib/server/conversation-store';
import { SAVE_THE_CAT, TV_EPISODE } from '$lib/domain/structures';
import { createNotionApi } from '$lib/server/notion';
import { createStoryWriter, notionUrl } from '$lib/server/story-writer';
import { readScreenState, screenContext } from '$lib/domain/screen-context';
import { episodeOutlineInput, sceneInput, storyBeatInput } from '$lib/server/story-cards';
import { findExistingSeries, seriesInput } from '$lib/server/series-create';
import { seriesCard } from '$lib/domain/story-card';

/**
 * The Agent's free chat (V1S-282) on the Vercel AI SDK: streamed replies through the project's model provider
 * (Hyper, custom endpoint, Kimi, Raycast bridge — any OpenAI-compatible connection), with the story-interview
 * skill as its brief. With a connected series it reads the series and (V1S-324) writes story beats, episode
 * outlines and this episode's scenes (Action, Dialogue, links) into Notion through checked tools that never
 * touch codes. Without a Notion connection it hands back the same structure as Markdown.
 */
const SKILL = join(process.cwd(), '.agents', 'skills', 'story-interview', 'SKILL.md');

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

	const skill = await readFile(SKILL, 'utf8').catch(() => '');
	const provider = createOpenAICompatible({ name: resolved.connection.choice.provider, apiKey: resolved.connection.apiKey, baseURL: resolved.connection.baseURL });
	const seriesId = project.series?.series_id ?? null;
	const record = seriesId ? await getSeriesStore().read(seriesId) : null;
	const token = await getNotionToken();
	const writer = record && token ? createStoryWriter({ api: createNotionApi(token), record, episodePageId: project.series?.episode_page_id ?? null }) : null;

	// Live chat 5 (V1S-570): a project in no series can have one made, when Notion and a parent page are set.
	const canMakeSeries = !record && !!token && !!getSeriesParent() && project.production.cards.length === 0;
	const picked = project.trailer_house?.picked ? project.trailer_house.rounds[project.trailer_house.picked.round]?.pitches[project.trailer_house.picked.index] ?? null : null;

	const tools: ToolSet = {};
	if (canMakeSeries) {
		tools.write_series = tool({
			description: 'Propose making this show\'s series in Notion from the template: the show title, the season story (Markdown: # Logline, # World, # Characters, # The rules, # The truth, # Episodes with each episode\'s acts, twist and cliffhanger) and Episode 1\'s title and summary. Shows as a card; clicking it makes the series and makes this project Episode 1.',
			inputSchema: seriesInput,
			// Read-only: a series already there for this show turns the card into "Use it / Make a new one".
			execute: async (input) => {
				const { existing, note } = await findExistingSeries({ store: getSeriesStore(), notion: token ? createNotionApi(token) : null, parent: getSeriesParent() }, input.title);
				return seriesCard(input, existing, note);
			}
		});
	}
	if (record) {
		tools.read_series = tool({
			description: 'Read the connected Notion series: the season story, its story beats by section (with page ids), every episode (page id, summary, outline), this episode\'s scenes (Action, Dialogue, linked story beats and references) and the References (exact names, @handles, kinds, page ids).',
			inputSchema: z.object({}),
			execute: async () => {
				const fresh = (await getSeriesStore().read(record.series_id)) ?? record;
				return {
					title: fresh.title,
					story: fresh.story?.text.slice(0, 12_000) ?? '',
					story_beats: (fresh.story_beats?.beats ?? []).map((beat) => ({ page_id: beat.page_id, section: beat.section, order: beat.order, title: beat.title, summary: beat.summary, episode_page_ids: beat.episode_ids, scene_page_ids: beat.scene_ids })),
					episodes: fresh.episodes.map((episode) => ({ page_id: episode.page_id, number: episode.number, title: episode.title, summary: episode.summary, outline: episode.outline ?? '', twist: episode.twist, cliffhanger: episode.cliffhanger, scenes: episode.scene_count, this_project: episode.page_id === project.series?.episode_page_id })),
					this_episode_scenes: (project.series?.scenes ?? []).map((scene) => ({ page_id: scene.page_id, number: scene.number, title: scene.title, section: scene.act, summary: scene.summary, action: scene.story_beats, dialogue: scene.dialogue ?? '', location: scene.location, characters: scene.characters, story_beat_page_ids: scene.story_beat_ids ?? [], reference_page_ids: scene.reference_ids ?? [] })),
					references: (fresh.references?.items ?? []).map((ref) => ({ page_id: ref.page_id, name: ref.name, kind: ref.kind, role: ref.role, handles: ref.handles }))
				};
			}
		});
	}
	if (writer) {
		// V1S-569 (ADR 0014): these write nothing. Each returns a card the operator clicks to write (agent/chat/write).
		tools.write_story_beat = tool({
			description: 'Propose a season story beat: new (omit page_id) or an update (page_id). One Save the Cat section; a one-sentence summary where one thing clearly happens. Shows as a card the operator writes to Notion.',
			inputSchema: storyBeatInput,
			execute: async (input) => writer.card({ tool: 'write_story_beat', input })
		});
		tools.write_episode_outline = tool({
			description: 'Propose an episode\'s outline (its main story points in order, section-tagged, flashbacks marked) and optionally its summary, mid-episode twist and cliffhanger. Shows as a card the operator writes to Notion.',
			inputSchema: episodeOutlineInput,
			execute: async (input) => writer.card({ tool: 'write_episode_outline', input })
		});
		tools.write_scene = tool({
			description: 'Propose a scene of THIS project\'s episode, new (omit page_id) or an update: name-only title, Scene # in tens, section, summary, Action (what happens, in order), Dialogue (one line each: SPEAKER (delivery): "line"), and links to its story beats and references by page id. Never codes. Shows as a card the operator writes to Notion.',
			inputSchema: sceneInput,
			execute: async (input) => writer.card({ tool: 'write_scene', input })
		});
	}

	const result = streamText({
		model: provider(resolved.connection.choice.model),
		system: [
			'You are the Agent in Creative Studio Pro, running the story-interview skill below. Keep it short: at most three rounds of questions, and decide anything with a sensible default.',
			`Save the Cat sections: ${SAVE_THE_CAT.sections.join(', ')}. TV episode sections: ${TV_EPISODE.sections.join(', ')}.`,
			writer
				? `You can propose Notion writes with write_story_beat, write_episode_outline and write_scene (only this project's episode gets scenes). Each call shows the operator a card; nothing is written until they click Write to Notion on it, so never say a page was written. Call read_series first. Propose writes only after the user agrees to the structure; then propose everything, and end with a short line saying the cards are ready to write. Series page: ${notionUrl(record!.notion_root_id)}.`
				: canMakeSeries ? '' : 'You cannot write to Notion from here (no Notion connection); finish with the filled structure as Markdown (season story beats by section, episode outlines, then this episode\'s scenes with Action and Dialogue) for the writer to put into the Notion template.',
			record ? 'This project is an episode of a connected series: call read_series before suggesting changes to it.' : 'This project is not connected to a series; work from what the user tells you.',
			canMakeSeries
				? 'No series exists for this show yet. When the user agrees to the structure, call write_series once with the title, the season story and Episode 1; it shows a card, and nothing is made until they click it. After it is made you can read the series and propose the story beat, outline and scene cards.'
				: '',
			picked ? `The direction is already picked (skip offering three directions): ${picked.logline}\n${picked.description}` : '',
			skill,
			screenContext(project, readScreenState(body.screen))
		].filter(Boolean).join('\n\n'),
		messages: await convertToModelMessages(body.messages),
		stopWhen: stepCountIs(writer ? 60 : canMakeSeries ? 8 : 4),
		tools: Object.keys(tools).length ? tools : undefined
	});
	return result.toUIMessageStreamResponse(turn.stream);
};
