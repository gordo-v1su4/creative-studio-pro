import { z } from 'zod';
import { EDIT_VOCAB } from './live-look';

/**
 * Live chat 9 (#96 / V1S-574, ADR 0014): "let me watch it". The voice hands over a watch job; the app takes stills
 * of the stretch of the cut around the playhead, sends them with what's on screen to the Agent's model, and the
 * Agent's verdict lands as a card naming the shots by code. The voice says it in short.
 */

/** Stills per watch job, and how wide each is: 8 stills at 640 px, about 0.3 MB of JPEG. Enough to judge continuity
 * and pacing across a 20 s stretch. Kimi k3.1-pro took about 3 minutes over 12 stills (2026-11-30), so 8 keeps a
 * job inside its time limit. */
export const WATCH_FRAMES = 8;
export const WATCH_WIDTH = 640;
/** The stretch watched: this many seconds either side of the playhead (held inside the cut). */
export const WATCH_HALF_SPAN_S = 10;

const WATCH_WORDS = [
	/\blet me watch\b/, /\bwatch (?:it|this|that|the cut|this bit|this stretch|this part)\b/, /\b(?:have|take) a look at (?:this|it|the cut)\b/,
	/\bdoes (?:this|that|the|it) (?:sequence|stretch|bit|part|cut|scene) (?:work|play|flow)\b/, /\bdoes (?:this|that|it) (?:work|play|flow|cut together)\b/,
	/\bdo (?:these|the|those) shots (?:work|cut|play|flow)\b/, /\bhow does (?:this|that|it|the cut) (?:play|flow|look)\b/, /\bwhat do you think of (?:this|the) (?:cut|sequence|stretch)\b/
];

/** Whether the operator's ask is to watch the cut ("let me watch it", "does this sequence work?"). */
export function isWatchAsk(text: string): boolean {
	const said = text.toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ');
	return WATCH_WORDS.some((pattern) => pattern.test(said));
}

/** The stretch around the playhead, held inside the cut. */
export function watchStretch(timeS: number, lengthS: number): { from_s: number; to_s: number } {
	const span = Math.min(lengthS, WATCH_HALF_SPAN_S * 2);
	const from = Math.max(0, Math.min(lengthS - span, timeS - WATCH_HALF_SPAN_S));
	return { from_s: from, to_s: from + span };
}

// --- The verdict ----------------------------------------------------------------------------------------------

export const verdictSchema = z.object({
	verdict: z.enum(['works', 'mostly', 'not_yet']),
	/** One or two sentences, said aloud. */
	summary: z.string().trim().min(1).max(400),
	notes: z.array(z.object({ codes: z.array(z.string().trim().min(1).max(40)).max(4), note: z.string().trim().min(1).max(300) })).max(6).default([])
});
export type Verdict = z.infer<typeof verdictSchema>;

export interface VerdictCard extends Verdict {
	ok: true;
	card: 'verdict';
	cut: string;
	from_s: number;
	to_s: number;
	/** The shots the stretch shows, by code, in order. */
	shots: string[];
	/** Stills the model saw (slates and unreadable takes have none). */
	frames: number;
}

export const isVerdictCard = (value: unknown): value is VerdictCard =>
	!!value && typeof value === 'object' && (value as { card?: unknown }).card === 'verdict' && Array.isArray((value as { shots?: unknown }).shots);

export const VERDICT_LABEL: Record<Verdict['verdict'], string> = { works: 'Works', mostly: 'Mostly works', not_yet: 'Not yet' };

/** The prompt that goes with the stills. */
export function watchPrompt(input: { cut: string; from_s: number; to_s: number; frames: { at_s: number; code: string; title: string; seen: boolean }[]; ask: string; screen: string }): string {
	const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
	const lines = input.frames.map((frame, i) => `${i + 1}. ${clock(frame.at_s)} ${frame.code}${frame.title ? ` "${frame.title}"` : ''}${frame.seen ? ` (image ${input.frames.slice(0, i + 1).filter((f) => f.seen).length})` : ' (a slate or an unreadable take: no image)'}`);
	return [
		`The operator asked: "${input.ask}"`,
		`Watch ${input.cut} from ${clock(input.from_s)} to ${clock(input.to_s)}. The images are stills taken evenly across that stretch, in order:`,
		...lines,
		input.screen,
		'Judge whether these shots cut together: continuity (screen direction, eyelines, wardrobe, light, props), pacing, and whether each cut lands. Name shots only by the codes above.',
		'Answer with one JSON object and nothing else: {"verdict": "works" | "mostly" | "not_yet", "summary": "one or two plain sentences to say aloud", "notes": [{"codes": ["DRP_0040"], "note": "what to change or keep"}]} with at most 6 notes.'
	].filter(Boolean).join('\n');
}

export const WATCH_SYSTEM = `You are the Agent of Creative Studio Pro, the director's editor. You are watching a stretch of the cut from its stills. Be specific and brief, use the house names (show, episode, scene, shot codes, take, pick, cut), and never invent a shot code. ${EDIT_VOCAB}`;

/** What the voice is told when the app can't watch (no cut open, a model that can't see): plainly, no retry offer. */
export const watchRefusal = (message: string) => `The app can't watch it: ${message.slice(0, 400)}. Tell the operator that plainly, in a sentence.`;
