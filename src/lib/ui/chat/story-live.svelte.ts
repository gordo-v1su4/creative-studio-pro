import type { StoryCard, StoryCardWrite } from '$lib/domain/story-card';

/**
 * Live chat 11 (V1S-576): the Story chat's proposals, shared with the Story page (which shows them in its own
 * sections) and the folded chat's dock. The Story chat owns the chat and the writes; it keeps this up to date and
 * lends the page and the dock its `write` and `send`. Nothing is written except by a Write to Notion click.
 */
export interface LiveItem {
	id: string;
	card: StoryCard & { written?: Extract<StoryCardWrite, { ok: true }> };
	writing: boolean;
	error?: string;
}

class StoryLive {
	/** The project whose chat these came from. */
	projectId = $state<string | null>(null);
	items = $state<LiveItem[]>([]);
	/** The newest "on the page" line, and what the Agent is doing now (null at rest). */
	line = $state<string | null>(null);
	/** 'page': the line says what landed on the page; 'said': the newest reply had none, so it is that reply's first line. */
	lineKind = $state<'page' | 'said'>('page');
	activity = $state<string | null>(null);
	busy = $state(false);
	/** The chat is folded to the dock: the Agent keeps going, the page has the room. */
	folded = $state(false);
	write: ((id: string) => void) | null = null;
	writeAll: (() => void) | null = null;
	send: ((text: string) => void) | null = null;
}

export const storyLive = new StoryLive();
