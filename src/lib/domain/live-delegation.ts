import type { SpokenTurn } from './live-chat';
import { isStoryCard } from './story-card';
import { isLoglinesCard } from './logline-card';

/**
 * Live chat 7 (#94 / V1S-572, ADR 0014): GPT-Live hands real work to the Agent with `session.delegation.created`,
 * which carries no task text. The app builds the task from the transcript, runs it as an ordinary Agent turn, and
 * answers with `session.commentary.append` (at most 500 tokens) once the result is on screen.
 */

/** The task is at most this long; a long ramble keeps its end, which is where the ask usually is. */
export const TASK_MAX = 4000;
/** Commentary is capped at 500 tokens; ~4 characters a token, with room to spare. */
export const COMMENTARY_MAX = 1800;
/** The Agent's part of it; the rest is what the voice is told to do with it. */
const SUMMARY_MAX = 1400;

/**
 * What the operator asked since the last hand-over: their turns that ended after `sinceMs` (the previous
 * delegation's offset, 0 for the first), joined. If none (the words came before the last one), their newest turn.
 */
export function delegationTask(turns: SpokenTurn[], sinceMs: number): { task: string; turn_ids: string[] } {
	const mine = turns.filter((turn) => turn.role === 'user' && turn.text.trim());
	const recent = mine.filter((turn) => turn.end_ms > sinceMs);
	const asked = recent.length ? recent : mine.slice(-1);
	const text = asked.map((turn) => turn.text.trim()).join(' ');
	return { task: text.length > TASK_MAX ? text.slice(-TASK_MAX) : text, turn_ids: asked.map((turn) => turn.id) };
}

/** A chat turn's part, as much of it as the summary reads. */
export type TurnPart = { type: string; text?: string; output?: unknown };

/** The Agent turn in a few lines for the voice: its words, then each card by what it is. */
export function spokenSummary(parts: TurnPart[]): { text: string; cards: number } {
	const lines: string[] = [];
	let cards = 0;
	for (const part of parts) {
		if (part.type === 'text' && part.text?.trim()) lines.push(part.text.trim());
		else if (isLoglinesCard(part.output)) {
			cards += 1;
			lines.push(`A card of ${part.output.pitches.length} loglines: ${part.output.pitches.map((pitch, i) => `${i + 1}, ${pitch.logline}`).join('; ')}.`);
		} else if (isStoryCard(part.output)) {
			cards += 1;
			lines.push(`A ${part.output.kind} card, "${part.output.title}" (${part.output.where}), for the operator to write to Notion with a click.`);
		} else if (part.type.startsWith('tool-write_') && (part.output as { ok?: boolean } | undefined)?.ok === false) {
			lines.push(`One card could not be drafted: ${(part.output as { error?: string }).error ?? 'refused'}.`);
		}
	}
	const text = lines.join('\n');
	return { text: text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX - 1)}…` : text, cards };
}

/** What the voice is told, by whether the result reached the screen. The prompt says "up" only once it has. */
export function commentaryFor(result: { ok: true; summary: string; cards: number; landed: boolean } | { ok: false; error: string }): string {
	if (!result.ok) return `The Agent could not do it: ${result.error.slice(0, 300)}. Nothing landed on screen. Tell the operator in a few words; they can ask again or type it to the Agent.`;
	const where = result.landed
		? `The Agent's answer has landed on screen now${result.cards ? ` (${result.cards === 1 ? 'one card' : `${result.cards} cards`})` : ''}.`
		: 'The Agent answered, but the Agent panel is closed, so it is saved in the Agent chat and not on screen. Say so; it is not up.';
	return `${where} Say it in your own words, short; don't read it all out.\n\n${result.summary || 'It gave no text.'}`.slice(0, COMMENTARY_MAX);
}
