import { SAVE_THE_CAT, TV_EPISODE, sectionRank } from './structures';
import type { StoryCard } from './story-card';

/**
 * Live chat 11 (V1S-576): what the Agent proposes lands on the Story page, broken down there (story beats by
 * Save the Cat section, the episode outline, the scenes in order); the chat keeps only a line saying so.
 * Nothing here writes: each item keeps its Write to Notion (ticket 4's rule).
 */

/** The page's three sections. Series cards stay in the chat (they come before the page has a series). */
export type LiveKind = 'story beat' | 'episode' | 'scene';
export const onPage = (card: StoryCard): card is StoryCard & { kind: LiveKind } => card.kind === 'story beat' || card.kind === 'episode' || card.kind === 'scene';

const before = (where: string) => where.split(' · ')[0] ?? '';
const sceneNumber = (where: string) => Number(/Scene (\d+)/.exec(where)?.[1] ?? Infinity);

/** A proposal's page sections, each in story order: beats by section, scenes by act then Scene #. */
export function liveSections<T extends { card: StoryCard }>(items: T[]) {
	const shown = items.filter((item) => onPage(item.card));
	return {
		beats: shown.filter((item) => item.card.kind === 'story beat').toSorted((a, b) => sectionRank(SAVE_THE_CAT, before(a.card.where)) - sectionRank(SAVE_THE_CAT, before(b.card.where))),
		outlines: shown.filter((item) => item.card.kind === 'episode'),
		scenes: shown.filter((item) => item.card.kind === 'scene').toSorted((a, b) => sectionRank(TV_EPISODE, before(a.card.where)) - sectionRank(TV_EPISODE, before(b.card.where)) || sceneNumber(a.card.where) - sceneNumber(b.card.where))
	};
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const count = (n: number, one: string, many: string) => `${(WORDS[n] ?? String(n)).toLowerCase()} ${n === 1 ? one : many}`;

/** The chat's one line for a reply's proposals: "Six story beats, the outline and two scenes are on the page". */
export function pageNote(cards: StoryCard[]): string | null {
	const beats = cards.filter((card) => card.kind === 'story beat').length;
	const outlines = cards.filter((card) => card.kind === 'episode').length;
	const scenes = cards.filter((card) => card.kind === 'scene').length;
	const parts = [
		beats && count(beats, 'story beat', 'story beats'),
		outlines && (outlines === 1 ? 'the outline' : count(outlines, 'outline', 'outlines')),
		scenes && count(scenes, 'scene', 'scenes')
	].filter(Boolean) as string[];
	if (!parts.length) return null;
	const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
	const one = beats + outlines + scenes === 1;
	return `${list.charAt(0).toUpperCase()}${list.slice(1)} ${one ? 'is' : 'are'} on the page`;
}
