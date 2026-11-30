import type { ConfidenceDimension, Project, StoryCard } from './schemas';
import { groupOf, groupsOf } from './groups';
import { takesFor } from './takes';
import { shotCodeOf } from './story-levels';
import { cutsOf } from './cuts';
import { shortName } from './shot-card';

/**
 * "I don't know" after the Brief's opening question (operator, 2026-11-30): the Agent answers with two or three
 * concrete next things worked out from the project's state, each one line and named, and the operator picks one or
 * says something else. The brief's open questions are only a fallback source here, never fired unprompted.
 */

/** "don't know", "not sure", "what's next?", "you pick"… a short answer that hands the choice back. */
export function isUnsure(answer: string): boolean {
	const text = answer.trim().toLowerCase().replace(/[’]/g, "'");
	if (!text || text.length > 80) return false;
	return /\b(i\s*)?(don'?t|do not|dont)\s+know\b|\bnot sure\b|\bno idea\b|\bunsure\b|\bdunno\b|\bidk\b|\bwhat'?s next\b|\bwhat (should|do) (i|we) do\b|\byou (pick|choose|decide|tell me)\b|\bsuggest\b|\bsurprise me\b|\bno clue\b/.test(text);
}

/** The line that opens the suggestions; an answer to it counts as an answer to the opening question. */
export const SUGGESTION_PROMPT = 'Here’s what’s open. Pick one, or tell me something else:';

const named = (project: Project, card: StoryCard) => {
	const code = shotCodeOf(project, card);
	return code ? `“${card.title}” (${shortName(code)})` : `“${card.title}”`;
};

const dialogueOf = (card: StoryCard) => (card.fit?.dialogue ?? card.source?.dialogue ?? '').trim();

/** Up to three one-line suggestions, one of each kind first, in story order. */
export function suggestNext(project: Project, fallback: (dimension: ConfidenceDimension) => string): string[] {
	const production = project.production;
	const order = new Map(groupsOf(production).map((group, index) => [group.group_id, index]));
	const cards = production.cards.filter((card) => !card.benched)
		.sort((a, b) => (order.get(groupOf(a)) ?? 0) - (order.get(groupOf(b)) ?? 0) || a.order - b.order);

	// In order of how close each is to a finished picture.
	const kinds: string[][] = [[], [], [], [], [], [], []];
	for (const card of cards) {
		const takes = takesFor(production, card.card_id);
		// Several live takes and no pick yet: the shot is waiting for review.
		if (!card.pick_take_id && takes.length > 1) kinds[0].push(`${named(project, card)} has ${takes.length} takes waiting for review. Pick one?`);
		else if (takes.length === 0) kinds[1].push(`${named(project, card)} has no take yet.`);
		const characters = card.fit?.characters ?? card.source?.characters ?? [];
		if ((card.fit || card.source) && characters.length > 0 && !dialogueOf(card)) kinds[2].push(`${named(project, card)} has no dialogue yet.`);
		if (takes.length === 1) kinds[5].push(`${named(project, card)} has only one take. Try another?`);
	}
	const cut = cutsOf(production).at(-1);
	if (cut && !cut.music) kinds[3].push(`The cut “${cut.name}” has no music yet.`);
	const unapproved = cards.filter((card) => card.status !== 'approved' && takesFor(production, card.card_id).length > 0);
	if (unapproved.length) kinds[4].push(unapproved.length === cards.length
		? `None of the ${cards.length} shots is approved yet. Start with ${named(project, unapproved[0])}?`
		: `${unapproved.length} shots with takes aren't approved yet, starting with ${named(project, unapproved[0])}.`);
	const brief = project.brief_state.versions.at(-1);
	if (!brief) kinds[6].push('There is no brief yet. Write it together?');

	// One of each kind first, then more; never the same shot twice.
	const picked: string[] = [];
	const shotOf = (line: string) => /“[^”]+”/.exec(line)?.[0] ?? null;
	const fresh = (line: string) => !picked.includes(line) && !picked.some((other) => shotOf(other) && shotOf(other) === shotOf(line));
	for (const kind of kinds) { const line = kind.find(fresh); if (line && picked.length < 3) picked.push(line); }
	for (const kind of kinds) for (const line of kind) if (picked.length < 3 && fresh(line)) picked.push(line);
	// Only when the project has little to point at: the brief's own open question, then a story one.
	const latest = project.interview.rounds.at(-1);
	for (const dimension of [latest?.lowest_dimension ?? 'story_beats', 'story_beats', 'visual_intent'] as ConfidenceDimension[]) {
		const line = fallback(dimension);
		if (picked.length < 2 && !picked.includes(line)) picked.push(line);
	}
	return picked.slice(0, 3);
}

/** The suggestions as the question the panel shows: lettered lines the operator can click. */
export function suggestionQuestion(lines: string[]): string {
	return [SUGGESTION_PROMPT, ...lines.map((line, index) => `${'ABC'[index]}. ${line}`)].join('\n');
}
