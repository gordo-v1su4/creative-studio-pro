import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { stepCountIs, tool, type LanguageModel, type ToolSet } from 'ai';
import { z } from 'zod';
import type { Project } from '$lib/domain/schemas';
import { SAVE_THE_CAT, TV_EPISODE } from '$lib/domain/structures';
import { readScreenState, screenContext } from '$lib/domain/screen-context';
import { loglinesCard } from '$lib/domain/logline-card';
import type { NotionApi } from './notion';
import type { ModelConnection } from './model-provider';
import type { SeriesRecord } from './series';
import { createStoryWriter, notionUrl } from './story-writer';
import { episodeOutlineInput, sceneInput, storyBeatInput } from './story-cards';
import { findExistingSeries, seriesInput } from './series-create';
import { seriesCard } from '$lib/domain/story-card';
import { readAgentVoice, readAppMap, readStoryCraft } from './agent-voice';
import { mapBrief } from '$lib/domain/app-map';
import { NOTE_KINDS, REVIEW_OFFER, reviewOffered, storyIsDown, type ReviewNote, type StoryReview } from '$lib/domain/story-review';
import { storyCardRequest } from './story-cards';
import { steeringBrief } from '$lib/domain/live-steering';

/**
 * One Agent chat turn's brief and tools (V1S-282, V1S-324, V1S-569), shared by the typed Story chat
 * (`agent/chat`) and by Live chat's delegated turns (ticket 7 #94 / V1S-572), so a request behaves the same spoken or
 * typed: the same skill, rules, screen context and tools.
 *
 * Every tool here only reads or hands back a card. Nothing spends credits or writes outside the app: Notion writes
 * are cards the operator clicks (the write route), loglines are a card, and there are no render tools.
 */
export const AGENT_CHAT_TOOLS = ['read_series', 'pitch_loglines', 'write_story_beat', 'write_episode_outline', 'write_scene', 'write_series', 'review_story'] as const;

/** The story-interview skill, the Agent chat's brief. */
export const AGENT_CHAT_SKILL = join(process.cwd(), '.agents', 'skills', 'story-interview', 'SKILL.md');

export type AgentChatDeps = {
	/** The story-interview skill's text ('' when missing). */
	skill: string;
	readSeries: (seriesId: string) => Promise<SeriesRecord | null>;
	/** The Notion API when a key is set, else null (then no card tools: the Agent hands back Markdown). */
	notion: NotionApi | null;
	/** Live chat 5 (V1S-570): the app's series list and the page new series go under (NOTION_SERIES_PARENT), for "Make the series". */
	series?: { list: () => Promise<SeriesRecord[]>; parent: string | null };
	/** The Agent's voice (`prompts/agent-voice.md`, '' when missing): shared with the Brief interview. */
	voice?: string;
	/** Live chat 12 (V1S-577): the story craft (`prompts/story-craft.md`, '' when missing), read with the skill. */
	craft?: string;
	/** #159: the app map (`prompts/app-map.md`, '' when missing), the same one the Live chat voice reads. */
	map?: string;
};

/**
 * Live chat 14 (#102 / V1S-579): what the app does when the operator asks the voice, so a delegated reply never
 * says "I can't" about a move that exists. The moves are the voice's own list (`STEERING_TOOLS`).
 */
export function liveAbilities(): string {
	return [
		'What the app does by voice, at once and undoably, when the operator asks the voice for it (in any words):',
		steeringBrief(),
		'The app also hands you the frame on screen when they ask what\'s in a shot, the stretch of the cut around the playhead when they want it watched or judged, and the frames either side of a cut point when they want a better place to cut; and it trims the takes when you find one.',
		'A move like these reaches you only when the app didn\'t catch the words as one. Then say in a line, plainly, that the app missed it and you can\'t make the move yourself from here ("The app didn\'t catch that as a move, so nothing opened."), then do any real work the ask also held. Never tell them which words to say, never script a command for them ("Say \'open Score takes\'"), and never tell them to click it (operator, 2026-12-03). Say plainly that the app can\'t do something only when no move above or tool of yours does it.',
		'You see what\'s on screen through the screen context below (the stage, the shot or cut and the playhead), and the pictures when the app sends them. Never say you can\'t see the screen.'
	].join('\n');
}

/** The deps both routes give a turn: the skill file, the series store, and Notion when a key is set. */
export async function readAgentChatDeps(readSeries: AgentChatDeps['readSeries'], notion: NotionApi | null, series?: AgentChatDeps['series']): Promise<AgentChatDeps> {
	return { skill: await readFile(AGENT_CHAT_SKILL, 'utf8').catch(() => ''), readSeries, notion, series, voice: await readAgentVoice(), craft: await readStoryCraft(), map: await readAppMap() };
}

/** The project's model connection as an AI SDK model (any OpenAI-compatible provider). */
export function chatModel(connection: ModelConnection): LanguageModel {
	return createOpenAICompatible({ name: connection.choice.provider, apiKey: connection.apiKey, baseURL: connection.baseURL })(connection.choice.model);
}

export const loglinesInput = z.object({
	pitches: z.array(z.object({
		logline: z.string().trim().min(1).max(400),
		description: z.string().trim().max(800).optional()
	})).min(1).max(5)
});

/** Live chat 12 (V1S-577): one story review's notes; each names people and points at a story beat or scene. */
export const reviewInput = z.object({
	notes: z.array(z.object({
		kind: z.enum(NOTE_KINDS),
		title: z.string().trim().min(1).max(120),
		note: z.string().trim().min(1).max(800),
		people: z.array(z.string().trim().min(1).max(100)).max(8),
		where: z.string().trim().min(1).max(160),
		change: storyCardRequest.optional()
	})).min(1).max(6)
});

/**
 * The system prompt and tools for one turn. `delegated`: the turn came from Live chat, so its reply is also spoken.
 * `history`: the chat so far, so the story review is offered once (without it, the review runs only when asked).
 */
export async function agentChatTurn(project: Project, screen: unknown, deps: AgentChatDeps, options: { delegated?: boolean; history?: Array<{ role: string; parts: Array<{ type: string; text?: string }> }> } = {}) {
	const seriesId = project.series?.series_id ?? null;
	const record = seriesId ? await deps.readSeries(seriesId) : null;
	const writer = record && deps.notion ? createStoryWriter({ api: deps.notion, record, episodePageId: project.series?.episode_page_id ?? null }) : null;

	// Live chat 5 (V1S-570): a project in no series can have one made (or a show already in Notion used), with Notion and a parent page set.
	const series = deps.series;
	const canMakeSeries = !record && !!deps.notion && !!series?.parent && project.production.cards.length === 0;
	const house = project.trailer_house;
	const picked = house?.picked ? house.rounds[house.picked.round]?.pitches[house.picked.index] ?? null : null;

	const tools: ToolSet = {
		pitch_loglines: tool({
			description: 'Pitch loglines (three unless asked otherwise): each one sentence, with a line on how it plays. Shows as a card of loglines; nothing is saved or made.',
			inputSchema: loglinesInput,
			execute: async (input) => loglinesCard(input.pitches)
		})
	};
	if (record) {
		tools.read_series = tool({
			description: 'Read the connected Notion series: the season story, its story beats by section (with page ids), every episode (page id, summary, outline), this episode\'s scenes (Action, Dialogue, linked story beats and references) and the References (exact names, @handles, kinds, page ids).',
			inputSchema: z.object({}),
			execute: async () => {
				const fresh = (await deps.readSeries(record.series_id)) ?? record;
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
	if (record) {
		// Live chat 12 (V1S-577): notes the operator takes (a Write to Notion card) or skips. Nothing is written by it.
		tools.review_story = tool({
			description: 'Give your review of the whole story: at most six short notes (payoffs to plant or hold back, story beats doing the same job, a twist that lands too early, someone who disappears). Each names the people and the story beat or scene it points at. Give a note a change (one write_story_beat, write_episode_outline or write_scene request) when it can be made as a card. Shows as notes the operator takes or skips; nothing is changed or written.',
			inputSchema: reviewInput,
			execute: async (input): Promise<StoryReview> => ({
				ok: true, review: true,
				notes: input.notes.map((note, index): ReviewNote => {
					const base: ReviewNote = { id: `n${index + 1}`, kind: note.kind, title: note.title, note: note.note, people: note.people, where: note.where };
					if (!note.change) return base;
					const card = writer?.card(note.change);
					if (!card) return { ...base, error: 'No Notion connection: no card for this note' };
					return card.ok ? { ...base, change: note.change, card } : { ...base, error: card.error };
				})
			})
		});
	}
	const story = record ? {
		beats: record.story_beats?.beats.length ?? 0,
		outline: record.episodes.find((episode) => episode.page_id === project.series?.episode_page_id)?.outline ?? '',
		scenes: project.series?.scenes?.length ?? 0
	} : null;
	const offerReview = !!story && storyIsDown(story) && !!options.history && !reviewOffered(options.history);

	if (canMakeSeries) {
		tools.write_series = tool({
			description: 'Propose making this show\'s series in Notion from the template: the show title, the season story (Markdown: # Logline, # World, # Characters, # The rules, # The truth, # Episodes with each episode\'s acts, twist and cliffhanger) and Episode 1\'s title and summary. Shows as a card; clicking it makes the series (or uses one already in Notion under that name) and makes this project its episode.',
			inputSchema: seriesInput,
			// Read-only: a series already there for this show turns the card into "Use it / Make a new one".
			execute: async (input) => {
				const { existing, note } = await findExistingSeries({ store: { list: series!.list }, notion: deps.notion, parent: series!.parent }, input.title);
				return seriesCard(input, existing, note);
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

	const system = [
		'You are the Agent in Creative Studio Pro, running the story-interview skill below. Keep it short: at most three rounds of questions, and decide anything with a sensible default.',
		'The chat opens with a short summary of the project and "What do you want to work on?". Their answer leads: work on that, in names (people, scenes and shots by their titles, a code in brackets at most), and never mention scores, dimensions or stage ids. When they pick one of the next things offered, start on it. Run the skill\'s idea-and-directions steps only when they want a new story or show. When they settle something ("yes", "love it", "lock that"), confirm it in a line and end with one idea of your own, lightly, as the voice below describes.',
		`Save the Cat sections: ${SAVE_THE_CAT.sections.join(', ')}. TV episode sections: ${TV_EPISODE.sections.join(', ')}.`,
		'When asked for loglines (or pitches, or ideas for the show), call pitch_loglines with them, so they show as a card; keep your own text to a line.',
		writer
			? `You can propose Notion writes with write_story_beat, write_episode_outline and write_scene (only this project's episode gets scenes). Each call shows the operator a card; nothing is written until they click Write to Notion on it, so never say a page was written. Call read_series first. Propose writes only after the user agrees to the structure; then propose everything, and end with a short line saying the cards are ready to write. Series page: ${notionUrl(record!.notion_root_id)}.`
			: canMakeSeries ? '' : 'You cannot write to Notion from here (no Notion connection); finish with the filled structure as Markdown (season story beats by section, episode outlines, then this episode\'s scenes with Action and Dialogue) for the writer to put into the Notion template.',
		record ? 'This project is an episode of a connected series: call read_series before suggesting changes to it.' : 'This project is not connected to a series; work from what the user tells you.',
		canMakeSeries
			? 'No series exists for this show yet. When the user agrees to the structure, call write_series once with the title, the season story and Episode 1; it shows a card, and nothing is made until they click it. After it is made you can read the series and propose the story beat, outline and scene cards.'
			: '',
		record
			? `Story review: when they ask you to look over the story (or the whole thing), call read_series, read it all against the story craft below, then call review_story once with a short set of notes in your voice. Never change anything in the same turn: a note becomes a card only when they take it. Keep your own text to a line.${offerReview ? ` The season is down (story beats, this episode's outline and its scenes). Once, at the end of this reply, offer it in these words: "${REVIEW_OFFER}"` : ''}`
			: '',
		'Filming limits (the story craft\'s "What the models can film"): fix anything you write that breaks one yourself, and list each change in that card\'s fixes ({ what, why }), so it shows highlighted. A card refused for a filming limit: fix it and propose it again. Story notes are suggestions you give lightly; nothing waits on them.',
		picked ? `The direction is already picked (skip offering three directions): ${picked.logline}\n${picked.description}` : '',
		options.delegated
			? 'This request was said aloud in a Live chat: the voice handed it to you and will speak a short version of your answer. Do the work in this one turn without asking questions back; pick sensible defaults. Your reply and cards land on screen. You never spend credits or write outside the app; anything like that is a card the operator clicks.'
			: '',
		options.delegated ? liveAbilities() : '',
		deps.skill,
		deps.craft ?? '',
		deps.voice ?? '',
		deps.map ? `# The app\n\n${mapBrief(deps.map)}\n\nWhen they ask where something is, say it in a line by these names; never send them hunting.` : '',
		screenContext(project, readScreenState(screen))
	].filter(Boolean).join('\n\n');

	return { system, tools, stopWhen: stepCountIs(writer ? 60 : canMakeSeries ? 8 : 4) };
}
