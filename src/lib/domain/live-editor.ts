import type { Cut, CutEntry, Project, ProductionState } from './schemas';
import { cutsOf } from './cuts';
import { editorNotesOf, isEditorCopy } from './editor-notes';
import { markerSeconds } from './markers';
import { shotCode, shortName } from './shot-card';
import { programElapsed } from '$lib/media/speed-curve';
import { COMMENTARY_MAX } from './live-delegation';

/**
 * Editor 10 (#113 / V1S-590, ADR 0015): the Editor's notes, talked over in a Live chat.
 * - **Done:** when an edit pass ends, the voice is told (`passEndCommentary`, sent as session-wide commentary).
 * - **Questions:** "why did you drop 49?" (`isEditorAsk`) goes to Gemini, the Editor, with that pass's context
 *   (`editorAskContext`): the copy's summary, its notes and change markers, and the entries of the copy and of the
 *   version it watched. Text only, no video. Its answer is what the voice says (`editorAnswerCommentary`).
 * - **Moves:** "keep that", "deny that", "revert that" are steering moves (live-steering `answer_note`).
 */

const flat = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();

const QUESTION = /\b(?:why|what|how|which|where|explain|tell me|talk me through|walk me through|what's|whats|reason)\b/;
const EDITORISH = [
	/\b(?:the )?editor(?:'s)?\b/,
	/\bgemini\b/,
	/\b(?:your|its|the|this|that|these|those) (?:notes?|changes?|edits?|pass|flags?|suggestions?)\b/,
	/\bwhy (?:did|do|would|does) (?:you|it|they|he|she) (?:drop|cut|trim|move|split|speed|slow|keep|flag|mark|change|take out|remove|lose|pull|shorten|tighten|swap|put)\b/
];

/** A question about the Editor's notes or changes ("why did you drop 49?", "what does the Editor mean here?"). */
export function isEditorAsk(text: string): boolean {
	const said = flat(text);
	return QUESTION.test(said) && EDITORISH.some((pattern) => pattern.test(said));
}

const newest = (cuts: Cut[]) => cuts.toSorted((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;

/**
 * The Editor's copy a question is about: the open cut when it is one; else the newest copy made from the open cut;
 * else the newest copy in the project. Null when the Editor has made none.
 */
export function editorCopyFor(production: ProductionState, cutId: string | null | undefined): Cut | null {
	const cuts = cutsOf(production);
	const open = cutId ? cuts.find((cut) => cut.cut_id === cutId) : undefined;
	if (open && isEditorCopy(open)) return open;
	const copies = cuts.filter(isEditorCopy);
	return (open ? newest(copies.filter((cut) => cut.copied_from?.cut_id === open.cut_id)) : null) ?? newest(copies);
}

/** "A1 v001". */
export const versionName = (name: string, version: number) => `${name} v${String(version).padStart(3, '0')}`;

/** `1:05`. */
const clock = (seconds: number) => `${Math.floor(Math.max(0, seconds) / 60)}:${String(Math.floor(Math.max(0, seconds) % 60)).padStart(2, '0')}`;

/** Entries as the Editor reads them: number, shot, take, kept seconds of the take, speed. */
function entryLines(project: Project, entries: readonly CutEntry[]): string {
	const { production } = project;
	return entries.map((entry, i) => {
		const card = production.cards.find((item) => item.card_id === entry.card_id);
		const take = production.assets.find((asset) => asset.asset_id === entry.asset_id);
		const speed = entry.speed?.length ? ` · ${entry.speed.map((p) => `${p.rate}x@${p.x}`).join(' ')}` : '';
		return `${i + 1}. ${card ? shortName(shotCode(project, card)) : 'missing shot'} · ${take?.name ?? 'missing take'} · ${entry.in_s.toFixed(2)}–${entry.out_s.toFixed(2)} s${speed}`;
	}).join('\n');
}

/** Which entry of a cut plays at a program time (from 1). */
function entryAt(entries: readonly CutEntry[], seconds: number): number {
	let start = 0;
	for (const [i, entry] of entries.entries()) {
		start += programElapsed(entry.speed, entry.out_s - entry.in_s);
		if (seconds < start) return i + 1;
	}
	return entries.length;
}

/** The pass's context for a question: what it did, its notes, the copy's entries and the watched version's. */
export function editorAskContext(project: Project, copy: Cut, playhead_s?: number | null): string {
	const { production } = project;
	const from = copy.copied_from;
	const original = from ? cutsOf(production).find((cut) => cut.cut_id === from.cut_id) : undefined;
	const watched = from && original ? original.versions?.find((version) => version.version === from.version)?.entries ?? [] : [];
	const watchedName = from ? versionName(original?.name ?? 'the operator’s cut', from.version) : 'the operator’s cut';
	const pass = copy.edit_pass;
	const notes = editorNotesOf(copy);
	return [
		`Your copy: ${copy.name}, made from ${watchedName}.`,
		pass ? `Your pass: ${pass.applied} changes made, ${pass.skipped} not applied, ${pass.notes} notes (${pass.model}).\nYour summary: ${pass.summary || '(none)'}` : 'No pass record.',
		notes.length
			? `Your notes and changes on the copy (time in the copy · copy entry · kind · the director's answer: note):\n${notes.map((marker) => {
				const at = markerSeconds(marker);
				return `- ${clock(at)} (frame ${marker.frame}) · entry ${entryAt(copy.entries, at)} · ${marker.kind} · ${marker.state}: ${marker.note}`;
			}).join('\n')}`
			: 'You left no notes.',
		`The version you watched, ${watchedName} (number · shot · take · kept seconds of the take · speed):\n${watched.length ? entryLines(project, watched) : '(gone)'}`,
		`Your copy, ${copy.name}, as it is now:\n${entryLines(project, copy.entries)}`,
		typeof playhead_s === 'number' ? `The director's playhead is at ${clock(playhead_s)} of ${copy.name}, entry ${entryAt(copy.entries, playhead_s)}; "this" or "that" note means the one nearest it.` : ''
	].filter(Boolean).join('\n\n');
}

/** What the Editor is told when asked about its pass. Short: it answers out loud, through the voice. */
export const EDITOR_ASK_SYSTEM = [
	'You are the Editor: you watched a locked version of the director\'s cut and made an edit pass, an Editor\'s copy with changes and notes. The director is asking about it now, by voice.',
	'Answer from what you did and why, in the context below. Two or three short spoken sentences, plain words, no lists, no markdown. Name entries by number and shot code, as the director does ("49" is entry 49).',
	'If the context doesn\'t hold the answer, say so plainly; never make up a reason. Don\'t offer new changes unless asked.'
].join('\n');

/** The words sent with the context. */
export const editorAskText = (context: string, question: string) => `${context}\n\nThe director asks:\n"""${question}"""`;

/** What the voice is told about the Editor's answer. */
export function editorAnswerCommentary(result: { ok: true; copy_name: string; answer: string } | { ok: false; error: string }): string {
	if (!result.ok) return `The Editor could not answer: ${result.error.slice(0, 300)}. Tell the operator in a few words; they can ask again.`;
	return `The Editor answered about ${result.copy_name}. Say its answer in your own words, short, as the Editor's ("the Editor says…").\n\n${result.answer.trim() || 'It gave no answer.'}`.slice(0, COMMENTARY_MAX);
}

/** How an edit pass ended (ui/cut/editor-pass), for the voice. */
export type PassEnd =
	| { ok: true; project_id: string; label: string; copy_name: string | null; changes: number; notes: number; usd: number }
	| { ok: false; project_id: string; label: string; message: string };

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What the voice says when an edit pass ends: "The Editor's copy of A1 v001 is ready: 8 changes, 7 notes." */
export function passEndCommentary(end: PassEnd): string {
	if (!end.ok) return `The Editor's pass on ${end.label} failed: ${end.message.slice(0, 300)}. Tell the operator in a few words, now, even mid-talk.`;
	return `The Editor's copy of ${end.label} is ready${end.copy_name ? ` (${end.copy_name})` : ''}: ${count(end.changes, 'change')}, ${count(end.notes, 'note')}, for $${end.usd.toFixed(2)}. Tell the operator in one short sentence; they can open it on Cut and answer its notes by voice ("keep that", "deny that").`;
}
