/**
 * The bottom band's two decisions that change things (Shots look 8, GitHub #54): what Push to cut sends, and
 * whether P makes the watched take the pick. Kept here so they are tested by behaviour, not by reading markup.
 */
import type { Project, StoryCard } from './schemas';
import type { SelectionItem } from './selection';
import { playItemFor } from './slate';
import { shotCardFacts, shotCode } from './shot-card';
import { pickFor } from './takes';

export type BandPush = {
	/** What is pushed, in order. */
	items: SelectionItem[];
	/** Short codes (DRP_0030) of the scene's shots left out because nothing of theirs plays (a still pick, or benched). */
	left: string[];
};

/** Push to cut sends the gathered shots when there are any, else the scene in order, minus shots that cannot play. */
export function bandPush(project: Project, sceneCards: StoryCard[], gathered: SelectionItem[]): BandPush {
	if (gathered.length) return { items: gathered, left: [] };
	const items: SelectionItem[] = [];
	const left: string[] = [];
	for (const card of sceneCards) {
		const item = playItemFor(project, card);
		if (item) items.push(item);
		else left.push(shotCardFacts(card, project.production.assets, pickFor(project.production, card)?.asset_id ?? null, shotCode(project, card)).short);
	}
	return { items, left };
}

/** The line said after a push: the cut's name, and which shots it left out. */
export function pushedLine(name: string, left: string[]): string {
	return left.length ? `Pushed as ${name} · left out ${left.join(', ')} (no video take)` : `Pushed as ${name}`;
}

/** P in the grid: the take to make the pick, or null when the Make pick button would not be there or not work. */
export function pickByKey(state: { busy: boolean; pickId: string | null; watched: { asset_id: string; rejected?: boolean } | null }): string | null {
	const { busy, pickId, watched } = state;
	if (busy || !watched || watched.rejected || watched.asset_id === pickId) return null;
	return watched.asset_id;
}
