/**
 * The Shots grid in sections (Shots look 6, GitHub #52 / V1S-531): one per scene, in the story plan's scene order,
 * then the groups that are not scenes and still hold shots (Main first). Scene view shows one section; All shows
 * them all under sticky headings.
 */
import type { Project, ProductionState, StoryCard } from './schemas';
import { groupOf, groupsOf, MAIN_GROUP } from './groups';
import { placedGroups } from './story-levels';

export type ShotSection = {
	groupId: string;
	/** The scene's three-letter code, or null for a group that is not a scene. */
	code: string | null;
	/** The scene's title, or the group's own name ("Unplaced" for Main). */
	title: string;
	/** Its shots in story order. */
	cards: StoryCard[];
};

export function shotSections(project: Project, production: ProductionState): ShotSection[] {
	const { scenes, unplaced } = placedGroups(project, groupsOf(production));
	const cardsOf = (groupId: string) => production.cards.filter((card) => groupOf(card) === groupId).toSorted((a, b) => a.order - b.order);
	return [
		...scenes.map((scene) => ({ groupId: scene.group_id, code: scene.code, title: scene.title ?? scene.name, cards: cardsOf(scene.group_id) })),
		...unplaced
			.map((group) => ({ groupId: group.group_id, code: null, title: group.group_id === MAIN_GROUP ? 'Unplaced' : group.name, cards: cardsOf(group.group_id) }))
			.filter((section) => section.cards.length > 0)
	];
}

/**
 * The section Scene view shows: the open group's, else (Main open with nothing in it, as before any scene is
 * picked) the first section that holds shots, else the open group's empty one.
 */
export function openSection(sections: ShotSection[], openGroupId: string): ShotSection | null {
	const open = sections.find((section) => section.groupId === openGroupId);
	if (open && (open.cards.length || openGroupId !== MAIN_GROUP)) return open;
	return sections.find((section) => section.cards.length) ?? open ?? sections[0] ?? null;
}

/** A length for the work bar: `1.8s` under ten seconds, `34s` under a minute, `1:05` from a minute on. */
export function workLength(ms: number): string {
	const s = ms / 1000;
	if (s < 10) return `${Math.round(s * 10) / 10}s`;
	if (s < 60) return `${Math.round(s)}s`;
	const whole = Math.round(s);
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** `15 shots · 34s` for a list of shots. */
export const shotsLine = (cards: Pick<StoryCard, 'duration_ms'>[]) =>
	`${cards.length} ${cards.length === 1 ? 'shot' : 'shots'} · ${workLength(cards.reduce((sum, card) => sum + card.duration_ms, 0))}`;
