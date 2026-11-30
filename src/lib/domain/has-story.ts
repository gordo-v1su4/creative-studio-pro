import type { Project } from './schemas';

/**
 * A project "has its story" (operator, 2026-11-30: "Hide when story exists"): it is an episode of a connected
 * series, its story plan holds scenes or story beats, a story plan level is approved, or shots are on the board.
 * Such a project is never re-interviewed: the Agent opens straight into the Story chat and the Brief tab is hidden.
 * The Brief (the S1 interview) is only for a bare project with none of these.
 */
export function hasStory(project: Pick<Project, 'series' | 'production'>): boolean {
	if (project.series) return true;
	const production = project.production;
	if (production.cards.length > 0) return true;
	const plan = production.story_plan;
	if (plan?.sections.some((section) => section.scenes.length > 0 || section.moments.length > 0)) return true;
	const approved = production.story_levels?.approved;
	return Boolean(approved && Object.values(approved).some(Boolean));
}
