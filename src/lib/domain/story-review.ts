import { dialogueLines } from './scene-check';
import type { StoryCard, StoryCardTool } from './story-card';

/**
 * Live chat 12 (V1S-577): the Agent's story craft in code. Two kinds of check against `prompts/story-craft.md`:
 * filming limits, which the Agent fixes itself and lists on the card ("Trimmed Mara's line to 9 words"), and
 * story notes, which are suggestions in a review the operator takes or skips. Nothing here writes anything.
 */

/** The line the Agent offers the review with, once per chat, when the season is down. */
export const REVIEW_OFFER = 'Want me to look over the whole thing?';

/** The longest spoken line the video models keep in sync (story-craft.md, "What the models can film"). */
export const MAX_LINE_WORDS = 10;

export const wordCount = (text: string) => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

/** Dialogue lines over the limit, by speaker, in the order spoken. */
export function longLines(dialogue: string): Array<{ speaker: string; words: number; line: string }> {
	return dialogueLines(dialogue).map((line) => ({ speaker: line.speaker, words: wordCount(line.line), line: line.line })).filter((line) => line.words > MAX_LINE_WORDS);
}

/** Why a card with a long line comes back to the Agent: it trims the line itself and says so in `fixes`. */
export function longLineRefusal(dialogue: string): string | null {
	const long = longLines(dialogue);
	if (!long.length) return null;
	const named = long.map((line) => `${line.speaker} (${line.words} words)`).join(', ');
	return `Over the filming limit: lines over ${MAX_LINE_WORDS} words drift out of lip sync. Too long: ${named}. Trim each to ${MAX_LINE_WORDS} words or fewer yourself, keep its meaning, and list each change in fixes ({ what: "Trimmed ${long[0].speaker}'s line to 9 words", why: "lines over ${MAX_LINE_WORDS} drift" }).`;
}

/** A change the Agent made to keep within a filming limit, shown highlighted on the card. */
export interface CardFix { what: string; why: string }

/** What a review note is about (story-craft.md, "What makes it work"). */
export const NOTE_KINDS = ['payoff', 'hold back', 'repeat', 'early twist', 'missing character', 'other'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export const NOTE_KIND_LABEL: Record<NoteKind, string> = {
	payoff: 'Plant a payoff', 'hold back': 'Hold it back', repeat: 'Same job twice', 'early twist': 'Twist too early', 'missing character': 'Someone disappears', other: 'Note'
};

/** One note of a review. `card` is the Write to Notion card its change would make (none when it needs a talk first). */
export interface ReviewNote {
	id: string;
	kind: NoteKind;
	title: string;
	note: string;
	people: string[];
	/** The story beat or scene it points at, by name ("Catalyst · Bryce arrives", "Scene 020 · Morning Quad"). */
	where: string;
	change?: { tool: Exclude<StoryCardTool, 'write_series'>; input: unknown };
	card?: StoryCard;
	/** The change could not be made into a card (the writer refused it): the Agent can draft it when taken. */
	error?: string;
	/** The operator's answer, kept on the note so it survives a reload. Nothing is written by either. */
	answer?: 'taken' | 'skipped';
}

export interface StoryReview { ok: true; review: true; notes: ReviewNote[] }

export const isStoryReview = (output: unknown): output is StoryReview =>
	!!output && typeof output === 'object' && (output as { review?: unknown }).review === true && Array.isArray((output as { notes?: unknown }).notes);

/** The season is down: story beats, this episode's outline and its scenes all exist (on Notion, written). */
export function storyIsDown(story: { beats: number; outline: string; scenes: number }): boolean {
	return story.beats > 0 && !!story.outline.trim() && story.scenes > 0;
}

type Message = { role: string; parts: Array<{ type: string; text?: string }> };

/** The review was offered (or run) in this chat already, so it is not offered again. */
export function reviewOffered(messages: Message[]): boolean {
	return messages.some((message) => message.role === 'assistant' && message.parts.some((part) => part.type === 'tool-review_story' || (part.type === 'text' && !!part.text?.includes(REVIEW_OFFER))));
}

/** The operator's answer to a note: the review's notes with that one marked. */
export function answerNote(review: StoryReview, noteId: string, answer: 'taken' | 'skipped'): StoryReview {
	return { ...review, notes: review.notes.map((note) => (note.id === noteId ? { ...note, answer } : note)) };
}

/** What the chat sends when a note with no card is taken: the Agent drafts its card. */
export const takeNoteAsk = (note: ReviewNote) => `Let's do your note "${note.title}" (${note.where}). Propose it as a card.`;
