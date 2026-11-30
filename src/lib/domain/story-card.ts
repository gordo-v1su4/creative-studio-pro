/**
 * Live chat 4 (V1S-569, ADR 0014): what the Story chat's Notion tools hand back instead of writing. The card
 * says what one write would do; nothing reaches Notion until the operator clicks it (the write route).
 */

export type StoryCardTool = 'write_story_beat' | 'write_episode_outline' | 'write_scene';

export interface StoryCard {
	ok: true;
	card: true;
	tool: StoryCardTool;
	/** A new page or an update of one. */
	action: 'create' | 'update';
	kind: 'story beat' | 'episode' | 'scene';
	/** The section or episode it lands in ("Catalyst · Episode 101", "Act 1 · Scene 020"). */
	where: string;
	title: string;
	/** The text it would write, in order. */
	fields: Array<{ label: string; text: string }>;
}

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
