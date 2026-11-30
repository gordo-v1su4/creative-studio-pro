/**
 * Live chat 4 (V1S-569, ADR 0014): what the Story chat's Notion tools hand back instead of writing. The card
 * says what one write would do; nothing reaches Notion until the operator clicks it (the write route).
 */

export type StoryCardTool = 'write_story_beat' | 'write_episode_outline' | 'write_scene' | 'write_series';

export interface StoryCard {
	ok: true;
	card: true;
	tool: StoryCardTool;
	/** A new page or an update of one. */
	action: 'create' | 'update';
	/** 'series' (Live chat 5, V1S-570): a whole new series from template v3, the card that comes before the rest. */
	kind: 'story beat' | 'episode' | 'scene' | 'series';
	/** The section or episode it lands in ("Catalyst · Episode 101", "Act 1 · Scene 020"). */
	where: string;
	title: string;
	/** The text it would write, in order. */
	fields: Array<{ label: string; text: string }>;
	/** Live chat 5: a series card whose show is already in Notion. The operator picks Use it or Make a new one. */
	existing?: ExistingSeries;
	/** Live chat 12 (V1S-577): what the Agent changed to keep within a filming limit, and why (shown highlighted). */
	fixes?: Array<{ what: string; why: string }>;
}

/** A series already there for this show: in the app's series list, or a page under the Creative Studio Pro page. */
export interface ExistingSeries { root_id: string; title: string; url: string; found_in: 'app' | 'notion' }

/** A show's name for matching: case, spacing and punctuation don't count; nothing else is guessed. */
export const showKey = (name: string) => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const sameShow = (a: string, b: string) => !!showKey(a) && showKey(a) === showKey(b);

/** What the write route answers: the page once written, or why not. */
export type StoryCardWrite =
	| { ok: true; action: 'created' | 'updated'; kind: string; title: string; page_id: string; url: string; warning?: string }
	| { ok: false; error: string };

export const isStoryCard = (output: unknown): output is StoryCard =>
	!!output && typeof output === 'object' && (output as { card?: unknown }).card === true && (output as { ok?: unknown }).ok === true;

/** Write all: in order, stopping at the first write that fails (CODING_STANDARDS: stop on the first unconfirmed write). */
export async function writeInOrder<T>(items: T[], write: (item: T) => Promise<StoryCardWrite>): Promise<{ written: number; failed: T | null }> {
	let written = 0;
	for (const item of items) {
		const result = await write(item);
		if (!result.ok) return { written, failed: item };
		written += 1;
	}
	return { written, failed: null };
}

/** Live chat 5 (V1S-570): the "Make the series" card, for a project not yet in a series. */
export function seriesCard(input: { title: string; story: string; episode_title: string; episode_summary?: string }, existing?: ExistingSeries | null, lookup?: string): StoryCard {
	if (existing) {
		return {
			ok: true, card: true, tool: 'write_series', action: 'update', kind: 'series', where: existing.found_in === 'app' ? 'Already in the app\'s series' : 'Already in Notion', title: existing.title, existing,
			fields: [
				{ label: 'Found', text: `${existing.title} is already in Notion. Use it?` },
				{ label: 'Use it', text: 'This project becomes its next episode without a project, and the cards write into that series.' },
				{ label: 'New one', text: `Makes a fresh ${input.title.trim()} series from the template instead.` }
			]
		};
	}
	return {
		ok: true, card: true, tool: 'write_series', action: 'create', kind: 'series', where: 'Creative Studio Pro · template v3', title: input.title.trim(),
		fields: [
			...(lookup ? [{ label: 'Note', text: lookup }] : []),
			{ label: 'Makes', text: 'The series page, its Season 1 Story page, the References, Episodes, Scenes, Story Beats and Shots databases, and Episode 1. This project becomes Episode 1.' },
			{ label: 'Episode 1', text: [input.episode_title.trim(), input.episode_summary?.trim()].filter(Boolean).join(' — ') },
			{ label: 'Story', text: input.story.trim() }
		]
	};
}

/** After the series card is written, the chat goes on by itself: this is what it says. */
export const seriesUsedFollowUp = (title: string) => `This project is now an episode of ${title}, the series already in Notion. Read it, then propose the story beats, the episode outline and this episode's scenes as cards, building on what is there.`;
export const SERIES_MADE_FOLLOW_UP = 'The series is made in Notion and this project is Episode 1. Read it, then propose the story beats, the episode outline and Episode 1\'s scenes as cards.';
