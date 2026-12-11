import { z } from 'zod';
import type { Project, ProductionAsset } from './schemas';
import type { ScreenState } from './screen-context';
import { cutsOf } from './cuts';
import { shotCode, shortName } from './shot-card';
import { isSlateId } from './slate';
import { pickFor } from './takes';
import { SHOT_SIZES, SPEC_MAX_S, SPEC_MIN_S } from './shot-spec';
import { programElapsed } from '../media/speed-curve';

/**
 * Live chat 13 (#101 / V1S-578): the Agent looks at the screen for the voice.
 *
 * "Look at this": one frame from the app's own media (the frame under the cut's playhead, or the take on screen at
 * the viewer's playhead, or its still) goes to the Agent, which can see images, and its answer names the shot.
 *
 * "Find a better place to cut": the cut point (the two shots meeting there, their trims, and a few frames each side
 * from the takes' own files) goes to the Agent, which answers with a new out-point and/or in-point and a reason (the
 * app applies it as an undoable trim on the takes; a saved cut is never changed), or "this needs a new shot" (a
 * shot-spec card, never rendered on its own), or "keep it".
 */

/** The editing words the Agent and the voice share, kept short. */
export const EDIT_VOCAB = [
	'Editing words: cut on action (cut mid-movement so the move carries across); match cut (shape, motion or framing rhymes across the cut);',
	'eyeline (where a look lands must match the next shot); screen direction (keep movement and looks on the same side of the line);',
	'J cut (the next shot\'s sound starts first) and L cut (this shot\'s sound runs under the next); holding a beat (stay a moment longer so it lands);',
	'trimming dead air (cut the still frames before an action starts or after it ends).'
].join(' ');

const said = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ');

const LOOK_WORDS = [
	/\bwhat(?:'s| is) (?:going on |happening )?in (?:this|that|the) (?:shot|take|frame|picture|still)\b/, /\bwhat(?:'s| is) (?:going on|happening) (?:here|in this|in that)\b/,
	/\bwhat am i looking at\b/, /\bwhat do you see\b/, /\b(?:can|could) you see (?:this|that|it|what i'm|my screen)\b/, /\bare you able to see\b/,
	/\b(?:look|looking) at (?:this|that) (?:shot|take|frame)\b/, /\btake a look at (?:this|that) (?:shot|take|frame)\b/, /^(?:look at this|look at that|have a look)$/,
	/\bdoes (?:this|that) (?:shot|take|frame) work\b/, /\bhow does (?:this|that) (?:shot|take|frame) look\b/, /\bwhat do you think of (?:this|that) (?:shot|take|frame)\b/,
	/\btake a picture of (?:my|the) screen\b/
];

/** Whether the ask is about the picture on screen ("what's in this shot?", "does this take work?"). */
export const isLookAsk = (text: string) => { const words = said(text).trim(); return LOOK_WORDS.some((pattern) => pattern.test(words)); };

const CUT_WORDS = [
	/\b(?:find|is there|get|pick|choose|suggest) (?:me )?(?:a )?(?:better|different|cleaner|nicer|good) (?:place|spot|point|moment|frame) (?:for (?:that|this|it|the cut) )?to cut\b/, /\b(?:better|different|cleaner) (?:cut point|place to cut|spot to cut|edit point)\b/,
	/\b(?:that|this|the) cut (?:is|feels|looks|seems) (?:weird|wrong|off|bad|clunky|awkward|jarring|late|early|abrupt|rough)\b/, /\b(?:fix|improve|smooth|tighten|clean up) (?:that|this|the) cut\b/,
	/\bwhere (?:should|do|would) (?:i|we|you) cut\b/, /\b(?:trim|tighten) (?:the )?(?:end|start|head|tail|out|in)(?:-| )?(?:point)? of (?:this|that) (?:shot|take)\b/,
	/\b(?:do|does) (?:we|it|this|that) need (?:a )?(?:new|another|extra) shot\b/, /\bneed(?:s)? (?:a )?(?:new|another) shot (?:here|there|in between|between)\b/,
	/\bdoes (?:this|that|the) cut work\b/, /\bhow(?:'s| is) (?:this|that|the) cut\b/
];

/** Whether the ask is about a cut point ("that cut is weird, find a better place to cut", "do we need a new shot here?"). */
export const isCutAsk = (text: string) => CUT_WORDS.some((pattern) => pattern.test(said(text)));

/** "Into this shot" / "before this one": the cut coming in, not going out. */
export const cutComingIn = (text: string) => /\b(?:into|before|coming in(?:to)?|leading in(?:to)?|the start of|the head of) (?:this|that|it)\b/.test(said(text));

// --- The cut point ----------------------------------------------------------------------------------------------

export type CutSide = {
	card_id: string;
	/** The shot's short code (`DRP_0040`). */
	code: string;
	title: string;
	/** The take; null for a slate (no take yet). */
	take_id: string | null;
	kind: ProductionAsset['kind'] | null;
	in_s: number;
	out_s: number;
	/** The take's whole length, when known. */
	length_s: number | null;
};

export type CutPoint = {
	/** Where it was found: a saved cut on the Cut stage, or the board order on Shots. */
	from: 'cut' | 'board';
	/** "cut "Main" v2 at 0:42" or "the board". */
	where: string;
	outgoing: CutSide;
	incoming: CutSide;
};

const sideOf = (project: Project, cardId: string, takeId: string | null, trim: { in_s?: number; out_s?: number } | null): CutSide | null => {
	const card = project.production.cards.find((entry) => entry.card_id === cardId);
	if (!card) return null;
	const take = takeId && !isSlateId(takeId) ? project.production.assets.find((asset) => asset.asset_id === takeId) ?? null : null;
	const length = take?.duration_s ?? (take?.kind === 'image' ? card.duration_ms / 1000 : null);
	const inS = trim?.in_s ?? take?.in_s ?? 0;
	const outS = trim?.out_s ?? take?.out_s ?? length ?? card.duration_ms / 1000;
	return { card_id: cardId, code: shortName(shotCode(project, card)), title: card.title, take_id: take?.asset_id ?? null, kind: take?.kind ?? null, in_s: inS, out_s: outS, length_s: length };
};

/** m:ss.s, rounded to tenths before the minutes are split off (59.97 s reads 1:00.0, not 0:60.0). */
export const clockOf = (seconds: number) => { const tenths = Math.round(Math.max(0, seconds) * 10); return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`; };

/**
 * The cut point the operator means. On the Cut stage: the cut nearest the playhead in the cut on screen. On Shots:
 * the selected shot and the next on the board (or the one before, for "the cut into this shot"), each with the take
 * on screen or its pick and that take's own trim.
 */
export function cutPointOf(project: Project, screen: ScreenState | null, ask: string): { ok: true; point: CutPoint } | { ok: false; message: string } {
	if (screen?.stage === 'cut' && screen.cut) {
		const cut = cutsOf(project.production).find((entry) => entry.cut_id === screen.cut!.cut_id);
		if (!cut) return { ok: false, message: 'that cut is not in the project any more' };
		const version = screen.cut.version ?? cut.version;
		const entries = version === cut.version ? cut.entries : cut.versions?.find((entry) => entry.version === version)?.entries ?? cut.entries;
		if (entries.length < 2) return { ok: false, message: 'that cut has only one shot, so there is no cut point' };
		let end = 0;
		let best = { index: 0, distance: Infinity, at: 0 };
		for (let i = 0; i < entries.length - 1; i++) {
			end += programElapsed(entries[i].speed, entries[i].out_s - entries[i].in_s);
			const distance = Math.abs(end - screen.cut.time_s);
			if (distance < best.distance) best = { index: i, distance, at: end };
		}
		const a = entries[best.index];
		const b = entries[best.index + 1];
		const outgoing = sideOf(project, a.card_id, a.asset_id, a);
		const incoming = sideOf(project, b.card_id, b.asset_id, b);
		if (!outgoing || !incoming) return { ok: false, message: 'a shot in that cut is not on the board any more' };
		return { ok: true, point: { from: 'cut', where: `cut "${cut.name}" v${version}, the cut at ${clockOf(best.at)}`, outgoing, incoming } };
	}
	if (screen?.stage === 'shots' && screen.shot_id) {
		const cards = project.production.cards.toSorted((a, b) => a.order - b.order);
		const at = cards.findIndex((card) => card.card_id === screen.shot_id);
		if (at < 0) return { ok: false, message: 'the selected shot is not on the board' };
		const coming = cutComingIn(ask);
		const [first, second] = coming ? [cards[at - 1], cards[at]] : [cards[at], cards[at + 1]];
		if (!first || !second) return { ok: false, message: coming ? 'that is the first shot on the board, so nothing cuts into it' : 'that is the last shot on the board, so it cuts to nothing' };
		const takeOf = (card: (typeof cards)[number]) => (card.card_id === screen.shot_id && screen.take_id ? screen.take_id : pickFor(project.production, card)?.asset_id ?? null);
		const outgoing = sideOf(project, first.card_id, takeOf(first), null);
		const incoming = sideOf(project, second.card_id, takeOf(second), null);
		if (!outgoing || !incoming) return { ok: false, message: 'a shot there is not on the board' };
		return { ok: true, point: { from: 'board', where: 'the board', outgoing, incoming } };
	}
	return { ok: false, message: 'no cut point is on screen: open a cut on the Cut stage and play to the cut, or select a shot on Shots' };
}

/** Where the frames each side of a cut are taken, in seconds into each take: about three kept, and one trimmed off
 * where the take runs on, so the Agent can see what an extended trim would show. */
export function cutFrameTimes(point: CutPoint): { side: 'outgoing' | 'incoming'; at_s: number; kept: boolean }[] {
	const times: { side: 'outgoing' | 'incoming'; at_s: number; kept: boolean }[] = [];
	const near = (side: CutSide, at: number) => Math.max(side.in_s, Math.min(side.out_s - 0.04, at));
	const out = point.outgoing;
	if (out.take_id && out.kind === 'video') {
		for (const back of [1, 0.5, 0.04]) times.push({ side: 'outgoing', at_s: near(out, out.out_s - back), kept: true });
		if (out.length_s !== null && out.length_s - out.out_s > 0.3) times.push({ side: 'outgoing', at_s: Math.min(out.length_s - 0.04, out.out_s + 0.5), kept: false });
	} else if (out.take_id) times.push({ side: 'outgoing', at_s: 0, kept: true });
	const inc = point.incoming;
	if (inc.take_id && inc.kind === 'video') {
		if (inc.in_s > 0.3) times.push({ side: 'incoming', at_s: Math.max(0, inc.in_s - 0.5), kept: false });
		for (const on of [0, 0.5, 1]) times.push({ side: 'incoming', at_s: near(inc, inc.in_s + on), kept: true });
	} else if (inc.take_id) times.push({ side: 'incoming', at_s: 0, kept: true });
	// Two times that land on the same frame (a very short trim) are one frame.
	return times.filter((time, i) => times.findIndex((other) => other.side === time.side && Math.abs(other.at_s - time.at_s) < 0.04) === i);
}

// --- What the Agent is asked, and what it answers ---------------------------------------------------------------

export const LOOK_SYSTEM = `You are the Agent of Creative Studio Pro, the director's editor. You are looking at one frame from the screen the operator is looking at. Say what is in it and answer their question about it, briefly and specifically, using the house names (show, episode, scene, shot codes, take, pick, cut). Never invent a shot code. ${EDIT_VOCAB}`;

export const lookSchema = z.object({
	/** One to three plain sentences, said aloud. */
	answer: z.string().trim().min(1).max(600)
});

export function lookPrompt(input: { ask: string; what: string; screen: string }): string {
	return [
		`The operator asked: "${input.ask}"`,
		`The image is ${input.what}.`,
		input.screen,
		'Answer with one JSON object and nothing else: {"answer": "one to three plain sentences to say aloud"}.'
	].filter(Boolean).join('\n');
}

export const CUT_SYSTEM = `You are the Agent of Creative Studio Pro, the director's editor. You are judging one cut point from frames each side of it, and you may move it by trimming the takes. Be specific and brief, use the house names, and never invent a shot code. ${EDIT_VOCAB}`;

const seconds = z.number().nonnegative().finite();
export const cutAdviceSchema = z.object({
	/** trim: move the cut; new_shot: no trim fixes it, a shot is missing; keep: it works as it is. */
	call: z.enum(['trim', 'new_shot', 'keep']),
	/** One or two plain sentences, said aloud: what to change and why, in editing words. */
	say: z.string().trim().min(1).max(500),
	/** The outgoing take's new out-point, seconds into that take. */
	out_s: seconds.nullable().optional(),
	/** The incoming take's new in-point, seconds into that take. */
	in_s: seconds.nullable().optional(),
	/** For new_shot: the missing shot. */
	shot: z.object({
		title: z.string().trim().min(1).max(120),
		size: z.enum(SHOT_SIZES).catch('MS'),
		action: z.string().trim().min(1).max(600),
		why: z.string().trim().min(1).max(400),
		duration_s: z.number().catch(SPEC_MIN_S).transform((value) => Math.max(SPEC_MIN_S, Math.min(SPEC_MAX_S, value)))
	}).nullable().optional()
});
export type CutAdvice = z.infer<typeof cutAdviceSchema>;

export function cutPrompt(input: { ask: string; point: CutPoint; frames: { side: 'outgoing' | 'incoming'; at_s: number; kept: boolean; image: number | null }[]; screen: string }): string {
	const side = (label: string, s: CutSide) => `${label}: ${s.code} "${s.title}", ${s.take_id ? `${s.kind} take, plays ${s.in_s.toFixed(2)}–${s.out_s.toFixed(2)} s of it${s.length_s !== null ? ` (the take is ${s.length_s.toFixed(2)} s long)` : ''}` : 'a slate (no take yet)'}`;
	const lines = input.frames.map((frame) => `- ${frame.image ? `image ${frame.image}` : 'no image'}: ${frame.side === 'outgoing' ? input.point.outgoing.code : input.point.incoming.code} at ${frame.at_s.toFixed(2)} s${frame.kept ? '' : ' (trimmed off now)'}`);
	return [
		`The operator asked: "${input.ask}"`,
		`The cut point (${input.point.where}):`,
		side('Outgoing', input.point.outgoing),
		side('Incoming', input.point.incoming),
		'The images, in order:',
		...lines,
		input.screen,
		'Judge the cut. If moving it fixes it, call "trim" with a new out_s on the outgoing take and/or in_s on the incoming take, in seconds into each take, inside its length. If no trim can fix it (a jump in eyeline, screen direction or action that needs coverage), call "new_shot" and describe the missing shot. If it works, call "keep".',
		'Answer with one JSON object and nothing else: {"call": "trim" | "new_shot" | "keep", "say": "one or two plain sentences to say aloud", "out_s": number | null, "in_s": number | null, "shot": {"title": "...", "size": "ECU" | "CU" | "MCU" | "MS" | "WS", "action": "what happens", "why": "what is missing and why it doesn\'t cut", "duration_s": 4} | null}.'
	].filter(Boolean).join('\n');
}

// --- The card ---------------------------------------------------------------------------------------------------

/** One take's trim, before and after. */
export type TakeTrim = {
	take_id: string; code: string; side: 'outgoing' | 'incoming';
	/** The cut point on this side, seconds into the take: where it was, and where it is now. */
	was: number; now: number;
	/** The take's own trim before (what "undo" puts back) and after; null is the whole clip. */
	before: { in_s: number | null; out_s: number | null }; after: { in_s: number | null; out_s: number | null };
};

export interface CutCard {
	ok: true;
	card: 'cut';
	where: string;
	outgoing: { code: string; title: string };
	incoming: { code: string; title: string };
	call: CutAdvice['call'];
	say: string;
	/** The trims the app applies (undoable); empty unless the call is trim. */
	trims: TakeTrim[];
	/** For a new shot: the shot spec to add. It never renders without the price card and a click. */
	shot: NonNullable<CutAdvice['shot']> | null;
	frames: number;
}

export const isCutCard = (value: unknown): value is CutCard =>
	!!value && typeof value === 'object' && (value as { card?: unknown }).card === 'cut' && Array.isArray((value as { trims?: unknown }).trims);

export const CUT_CALL_LABEL: Record<CutAdvice['call'], string> = { trim: 'Trim', new_shot: 'Needs a shot', keep: 'Keep' };

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * The trims an answer asks for, held to sense: a real move (more than a frame), inside the take, at least a fifth of
 * a second left. Only the side that moves changes on the take's own trim (a new out-point keeps the take's in-point);
 * a slate or a still has no trim, and a take that is on both sides of the cut (one take split in two) is trimmed
 * once. The cut itself is never changed.
 */
export function trimsFor(point: CutPoint, advice: CutAdvice, takes: { asset_id: string; in_s?: number; out_s?: number }[]): TakeTrim[] {
	const trims: TakeTrim[] = [];
	const consider = (side: 'outgoing' | 'incoming', s: CutSide, value: number | null | undefined) => {
		if (value === null || value === undefined || !s.take_id || s.kind !== 'video' || trims.some((trim) => trim.take_id === s.take_id)) return;
		const take = takes.find((entry) => entry.asset_id === s.take_id);
		const at = round(value);
		const length = s.length_s ?? Infinity;
		const current = side === 'outgoing' ? s.out_s : s.in_s;
		const before = { in_s: take?.in_s ?? null, out_s: take?.out_s ?? null };
		const range = side === 'outgoing' ? { in_s: before.in_s ?? 0, out_s: at } : { in_s: at, out_s: before.out_s ?? length };
		// Room left both on the take and in the shot as the cut plays it.
		const played = side === 'outgoing' ? at - s.in_s : s.out_s - at;
		if (Math.abs(at - current) < 0.04 || range.out_s > length + 0.01 || range.in_s < 0 || range.out_s - range.in_s < 0.2 || played < 0.2) return;
		const after = side === 'outgoing' ? { in_s: before.in_s, out_s: at < length - 0.01 ? at : null } : { in_s: at > 0 ? at : null, out_s: before.out_s };
		trims.push({ take_id: s.take_id, code: s.code, side, was: round(current), now: at, before, after });
	};
	if (advice.call === 'trim') {
		consider('outgoing', point.outgoing, advice.out_s);
		consider('incoming', point.incoming, advice.in_s);
	}
	return trims;
}

/** What the voice is told when the app can't look (nothing on screen, no cut point, a model that can't see). */
export const lookRefusal = (message: string) => `The app can't look at it: ${message.slice(0, 400)}. Tell the operator that plainly, in a sentence.`;

/** The answer for the voice: the call, what changed, and how to put it back. */
export function cutSpoken(card: CutCard, applied: boolean | null): string {
	const head = `The cut from ${card.outgoing.code} to ${card.incoming.code} (${card.where}).`;
	if (card.call === 'new_shot' && card.shot) return `${head} No trim fixes it: it needs a new shot. A shot-spec card is up: "${card.shot.title}", ${card.shot.action} Why: ${card.shot.why} It is only a card; nothing renders until the operator clicks it through the price card.\n${card.say}`;
	if (card.call === 'trim' && card.trims.length) {
		const moves = card.trims.map((trim) => `${trim.code} now ${trim.side === 'outgoing' ? 'ends' : 'starts'} at ${trim.now.toFixed(2)} s (was ${trim.was.toFixed(2)})`).join('; ');
		if (applied === false) return `${head} The Agent proposed a trim (${moves}) but the app could not apply it. The card on screen has it.\n${card.say}`;
		return `${head} Trimmed on the board: ${moves}. "Undo that" puts it back. A saved cut is unchanged; the operator pushes again when happy.\n${card.say}`;
	}
	return `${head} ${card.call === 'keep' ? 'It works as it is.' : 'No change.'}\n${card.say}`;
}
