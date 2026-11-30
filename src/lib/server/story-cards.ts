import { z } from 'zod';
import { SAVE_THE_CAT, TV_EPISODE } from '$lib/domain/structures';
import type { StoryCardWrite } from '$lib/domain/story-card';
import type { NotionApi } from './notion';
import type { SeriesRecord } from './series';
import { createStoryWriter } from './story-writer';

/**
 * Live chat 4 (V1S-569, ADR 0014): the Story chat's Notion write tools. Their inputs are checked here once,
 * for the chat's tools (which return a card) and for the write route (which the card's click calls).
 */

/** Live chat 12 (V1S-577): what the Agent changed to keep within a filming limit; shown highlighted on the card, never written. */
export const cardFixes = z.array(z.object({ what: z.string().trim().min(1).max(200), why: z.string().trim().min(1).max(200) })).max(10).optional();

export const storyBeatInput = z.object({
	page_id: z.string().optional(), title: z.string().min(1).max(200), section: z.enum(SAVE_THE_CAT.sections as [string, ...string[]]),
	order: z.number().int().optional(), summary: z.string().max(4000), episode_page_id: z.string().optional(), fixes: cardFixes
});
export const episodeOutlineInput = z.object({
	episode_page_id: z.string(), outline: z.string().min(1).max(20_000), summary: z.string().max(4000).optional(),
	twist: z.string().max(4000).optional(), cliffhanger: z.string().max(4000).optional(), fixes: cardFixes
});
export const sceneInput = z.object({
	page_id: z.string().optional(), episode_page_id: z.string(), title: z.string().min(1).max(200), number: z.number().int(),
	section: z.enum(TV_EPISODE.sections as [string, ...string[]]), summary: z.string().max(4000), action: z.string().max(20_000), dialogue: z.string().max(20_000),
	location: z.string().max(400).optional(), characters: z.array(z.string().max(100)).max(40).optional(),
	story_beat_page_ids: z.array(z.string()).max(40).optional(), reference_page_ids: z.array(z.string()).max(40).optional(), fixes: cardFixes
});
export type StoryBeatInput = z.infer<typeof storyBeatInput>;
export type EpisodeOutlineInput = z.infer<typeof episodeOutlineInput>;
export type SceneInput = z.infer<typeof sceneInput>;

export const storyCardRequest = z.discriminatedUnion('tool', [
	z.object({ tool: z.literal('write_story_beat'), input: storyBeatInput }),
	z.object({ tool: z.literal('write_episode_outline'), input: episodeOutlineInput }),
	z.object({ tool: z.literal('write_scene'), input: sceneInput })
]);
export type StoryCardRequest = z.infer<typeof storyCardRequest>;

export interface StoryCardDeps {
	readProject(projectId: string): Promise<{ series?: { series_id?: string | null; episode_page_id?: string | null } | null } | null>;
	readSeries(seriesId: string): Promise<SeriesRecord | null>;
	notion: NotionApi | null;
}

/** One card's write, sent by the operator's click. Notion's own refusal comes back as the card's error. */
export async function writeStoryCard(deps: StoryCardDeps, projectId: string, body: unknown): Promise<{ status: number; result: StoryCardWrite }> {
	const request = storyCardRequest.safeParse(body);
	if (!request.success) return { status: 400, result: { ok: false, error: 'Send one card: its tool and input' } };
	const project = await deps.readProject(projectId);
	if (!project) return { status: 404, result: { ok: false, error: 'Project not found' } };
	const seriesId = project.series?.series_id;
	const record = seriesId ? await deps.readSeries(seriesId) : null;
	if (!record) return { status: 409, result: { ok: false, error: 'This project is not connected to a series' } };
	if (!deps.notion) return { status: 503, result: { ok: false, error: 'No Notion connection (set the Notion key in Settings)' } };
	const writer = createStoryWriter({ api: deps.notion, record, episodePageId: project.series?.episode_page_id ?? null });
	try {
		const result = await writer.write(request.data);
		return { status: result.ok ? 200 : 422, result };
	} catch (error) {
		return { status: 502, result: { ok: false, error: `Notion: ${error instanceof Error ? error.message : String(error)}` } };
	}
}
