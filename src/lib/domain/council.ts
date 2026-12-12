import { z } from 'zod';
import type { CutEntry, Project } from './schemas';
import { EDITOR_MODEL, VIDEO_TOKENS_PER_S, editorCost } from './editor';
import { shotCode, shortName } from './shot-card';
import { programElapsed } from '../media/speed-curve';

/**
 * The council (R&D, ADR 0019): three models from three companies judge one locked cut version, each from its own
 * seat. Gemini watches the mp4 with the counter burnt in; the other two seats see stills. Round 1, each gives its two
 * cents (notes, a score out of 10, a summary); the notes are merged where they point at the same moment; round 2,
 * each seat says agree or disagree to every merged note (text only, cheap); then a chair writes the verdict the
 * voice can say. The council only leaves words: it never edits the cut, renders or writes outside the app.
 *
 * Everything here is pure: the server (server/council) films, grabs, asks and logs.
 */

// --- Seats ---------------------------------------------------------------------------------------------------------

export const SEAT_IDS = ['gemini', 'gpt', 'claude', 'agent'] as const;
export type SeatId = (typeof SEAT_IDS)[number];

export const SEAT_LABEL: Record<SeatId, string> = { gemini: 'Gemini Pro', gpt: 'GPT Sol', claude: 'Claude Opus', agent: 'Agent model' };

/** The GPT seat: OpenAI's stronger 6.1 model (live-intent.ts: gpt-6.1-sol, "about twice" terra). */
export const COUNCIL_GPT_MODEL = 'gpt-6.1-sol';
/** The Claude seat: Claude Opus 5.5 (Anthropic's model table, read through the claude-api skill, 2026-12-11). */
export const COUNCIL_CLAUDE_MODEL = 'claude-opus-5-5';

/** ESTIMATE: gpt-6.1-sol, USD per million tokens, taken as twice gpt-6.1-terra's $1 / $0.05 / $5 (not checked against OpenAI's page). */
export const GPT_SOL_PRICE = { input: 2, cached: 0.1, output: 10 } as const;
/** Claude Opus 5.5, USD per million tokens (Anthropic first-party rates, skill table cached 2026-11-03): cache reads $0.20, writes 1.25x input. */
export const CLAUDE_OPUS_PRICE = { input: 4, cached: 0.2, cache_write: 5, output: 20 } as const;
/** ESTIMATE: what a request served by a fallback model costs when the reply names another Claude model (Opus 5 / 4.8 rates). */
export const CLAUDE_FALLBACK_PRICE = { input: 5, cached: 0.5, cache_write: 6.25, output: 25 } as const;

export type SeatSees = 'video' | 'stills';
export type SeatPlan = { seat: SeatId; label: string; model: string; sees: SeatSees };
/** A seat that cannot sit this time, and why (reported, never silently swapped). */
export type SeatMissing = { seat: SeatId; label: string; model: string; why: string };

/** What the server knows before a run: which keys are set, and the project's Agent model if one resolves. */
export type SeatInputs = {
	gemini: boolean;
	openai: boolean;
	anthropic: boolean;
	/** The project's Agent model; vision null when its provider doesn't say. */
	agent: { ok: true; model: string; vision: boolean | null } | { ok: false; message: string };
};

/**
 * Who sits. Gemini (watching the mp4) and GPT Sol (stills) each need their key; a missing key is reported, not
 * replaced. The third seat is Claude Opus when CSP_ANTHROPIC_API_KEY is set, otherwise the project's Agent model if it
 * can take images (unknown counts as worth a try: a refusal is then reported as that seat's error).
 */
export function councilSeats(input: SeatInputs): { seats: SeatPlan[]; missing: SeatMissing[] } {
	const seats: SeatPlan[] = [];
	const missing: SeatMissing[] = [];
	const plan = (seat: SeatId, model: string, sees: SeatSees) => seats.push({ seat, label: SEAT_LABEL[seat], model, sees });
	const miss = (seat: SeatId, model: string, why: string) => missing.push({ seat, label: SEAT_LABEL[seat], model, why });
	if (input.gemini) plan('gemini', EDITOR_MODEL, 'video'); else miss('gemini', EDITOR_MODEL, 'GEMINI_API_KEY is not set');
	if (input.openai) plan('gpt', COUNCIL_GPT_MODEL, 'stills'); else miss('gpt', COUNCIL_GPT_MODEL, 'CSP_OPENAI_API_KEY is not set');
	if (input.anthropic) plan('claude', COUNCIL_CLAUDE_MODEL, 'stills');
	else if (!input.agent.ok) miss('agent', 'none', `no Claude key (CSP_ANTHROPIC_API_KEY) and no Agent model: ${input.agent.message}`);
	else if (input.agent.vision === false) miss('agent', input.agent.model, `no Claude key (CSP_ANTHROPIC_API_KEY), and the Agent model (${input.agent.model}) can't take images`);
	else plan('agent', input.agent.model, 'stills');
	return { seats, missing };
}

// --- Cost ------------------------------------------------------------------------------------------------------------

export type SeatUsage = { input_tokens: number; output_tokens: number; cached_tokens?: number; cache_write_tokens?: number };

const perMillion = (tokens: number | undefined, rate: number) => (Math.max(0, tokens ?? 0) * rate) / 1_000_000;

/** One GPT Sol call: cached input at its own rate (an estimate: see GPT_SOL_PRICE). */
export function gptSolCost(usage: SeatUsage): number {
	const input = Math.max(0, usage.input_tokens);
	const cached = Math.min(input, Math.max(0, usage.cached_tokens ?? 0));
	return perMillion(input - cached, GPT_SOL_PRICE.input) + perMillion(cached, GPT_SOL_PRICE.cached) + perMillion(usage.output_tokens, GPT_SOL_PRICE.output);
}

/** One Claude call. Anthropic counts input_tokens apart from cache reads and writes, so they add. */
export function claudeCost(usage: SeatUsage, model = COUNCIL_CLAUDE_MODEL): number {
	const price = model === COUNCIL_CLAUDE_MODEL ? CLAUDE_OPUS_PRICE : CLAUDE_FALLBACK_PRICE;
	return perMillion(usage.input_tokens, price.input) + perMillion(usage.cached_tokens, price.cached) + perMillion(usage.cache_write_tokens, price.cache_write) + perMillion(usage.output_tokens, price.output);
}

/**
 * What one call of a seat costs. The Agent model's price isn't known to the app (it is the operator's own provider,
 * which the app never prices), so it counts $0 here.
 */
export function seatCost(seat: SeatId, usage: SeatUsage, model?: string): number {
	if (seat === 'gemini') return editorCost(usage);
	if (seat === 'gpt') return gptSolCost(usage);
	if (seat === 'claude') return claudeCost(usage, model);
	return 0;
}

/** ESTIMATES for the price before a run: a still at about 1024x576 (OpenAI tiles ~765 tokens, Claude w*h/750 ~790). */
export const STILL_TOKENS = 800;
export const COUNCIL_GUESS = {
	/** Round 1's text besides the picture: rules, entry list, brief, question. */
	text_tokens: 3_000,
	/** Round 1's answer, thinking included. */
	round1_output: 4_000,
	round2_input: 3_500,
	round2_output: 1_500,
	chair_input: 3_500,
	chair_output: 2_000
} as const;

/** How many stills the still seats get for a stretch: about one every 2.5 s, 6 to 24. */
export const stillCount = (seconds: number) => Math.max(6, Math.min(24, Math.round(seconds / 2.5)));

/** The price shown before a run, for the seats that will sit: round 1, a round 2, and the chair. */
export function councilEstimate(seats: readonly SeatPlan[], duration_s: number, stretch_s = duration_s): { usd: number; by_seat: Array<{ seat: SeatId; usd: number }> } {
	const stills = stillCount(stretch_s);
	const by_seat = seats.map((plan) => {
		const round1: SeatUsage = plan.sees === 'video'
			? { input_tokens: Math.round(Math.max(0, duration_s) * VIDEO_TOKENS_PER_S) + COUNCIL_GUESS.text_tokens, output_tokens: COUNCIL_GUESS.round1_output }
			: { input_tokens: stills * STILL_TOKENS + COUNCIL_GUESS.text_tokens, output_tokens: COUNCIL_GUESS.round1_output };
		const round2: SeatUsage = { input_tokens: COUNCIL_GUESS.round2_input, output_tokens: COUNCIL_GUESS.round2_output };
		const chair: SeatUsage = { input_tokens: COUNCIL_GUESS.chair_input, output_tokens: COUNCIL_GUESS.chair_output };
		const usd = seatCost(plan.seat, round1, plan.model) + seatCost(plan.seat, round2, plan.model) + (plan.seat === 'gemini' ? seatCost('gemini', chair) : 0);
		return { seat: plan.seat, usd };
	});
	return { usd: by_seat.reduce((sum, entry) => sum + entry.usd, 0), by_seat };
}

// --- The cut, as the council sees it -----------------------------------------------------------------------------------

/** One entry of the version in program time, with its shot code ("DRP_0010"). */
export type EntrySpan = { entry: number; code: string; title: string; start_s: number; end_s: number };

export function entrySpans(project: Project, entries: readonly CutEntry[]): EntrySpan[] {
	let start = 0;
	return entries.map((entry, i) => {
		const length = programElapsed(entry.speed, entry.out_s - entry.in_s);
		const card = project.production.cards.find((item) => item.card_id === entry.card_id);
		const span = { entry: i + 1, code: card ? shortName(shotCode(project, card)) : 'unknown shot', title: card?.title ?? '', start_s: start, end_s: start + length };
		start += length;
		return span;
	});
}

/** The entry playing at `at_s` (the last one past the end). */
export function spanAt(spans: readonly EntrySpan[], at_s: number): EntrySpan | null {
	if (!spans.length) return null;
	return spans.find((span) => at_s < span.end_s) ?? spans[spans.length - 1];
}

/** "1:04.2" */
export const clockOf = (seconds: number) => {
	const s = Math.max(0, seconds);
	return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};

// --- Round 1: each seat's two cents ----------------------------------------------------------------------------------

export const COUNCIL_NOTE_KINDS = ['note', 'technical', 'continuity', 'pacing', 'story', 'sound'] as const;
export type CouncilNoteKind = (typeof COUNCIL_NOTE_KINDS)[number];

export const councilNoteSchema = z.object({
	at_s: z.coerce.number().min(0).max(36_000),
	kind: z.enum(COUNCIL_NOTE_KINDS).catch('note'),
	note: z.string().trim().min(1).transform((text) => text.slice(0, 600)),
	severity: z.coerce.number().catch(2).transform((value) => Math.max(1, Math.min(3, Math.round(value))))
});
export type CouncilNote = z.infer<typeof councilNoteSchema>;

export type MemberReply = { notes: CouncilNote[]; score: number | null; summary: string };

/**
 * JSON schema for a round-1 answer (OpenAI strict mode and Claude structured outputs want every property required and
 * no others; Gemini takes the same shape). No numeric limits: not every provider takes them, and the reader clamps.
 */
export const MEMBER_REPLY_JSON_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['notes', 'score', 'summary'],
	properties: {
		notes: {
			type: 'array',
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['at_s', 'kind', 'note', 'severity'],
				properties: {
					at_s: { type: 'number', description: 'Seconds from the start of the cut (program time) where the note points.' },
					kind: { type: 'string', enum: [...COUNCIL_NOTE_KINDS] },
					note: { type: 'string', description: 'One or two plain sentences: what is wrong or could be better, and what to do.' },
					severity: { type: 'integer', description: '1 a nicety, 2 worth fixing, 3 it hurts the cut.' }
				}
			}
		},
		score: { type: 'number', description: 'The cut, out of 10.' },
		summary: { type: 'string', description: 'Two or three sentences: your view of the cut, and your answer to the operator if they asked something.' }
	}
} as const;

/** The first JSON object in a reply: fences and prose around it are dropped. Null when there is none. */
export function jsonIn(text: string): unknown {
	const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
	try { return JSON.parse(trimmed); } catch { /* look inside */ }
	const start = trimmed.indexOf('{');
	const end = trimmed.lastIndexOf('}');
	if (start < 0 || end <= start) return null;
	try { return JSON.parse(trimmed.slice(start, end + 1)); } catch { return null; }
}

const scoreOf = (value: unknown): number | null => {
	const n = typeof value === 'string' ? Number.parseFloat(value) : typeof value === 'number' ? value : Number.NaN;
	return Number.isFinite(n) ? Math.max(0, Math.min(10, Math.round(n * 10) / 10)) : null;
};
const textOf = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/**
 * A round-1 answer, read leniently: a bad note is dropped on its own, a score is clamped to 0-10 (null when there is
 * none), a summary is cut to length. Not ok only when there is no JSON, or nothing usable in it.
 */
export function readMemberReply(text: string): { ok: true; reply: MemberReply } | { ok: false; message: string } {
	const raw = jsonIn(text);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: text.trim() ? 'the answer is not JSON' : 'the answer was empty' };
	const body = raw as Record<string, unknown>;
	const notes = (Array.isArray(body.notes) ? body.notes : []).slice(0, 40).flatMap((item) => {
		const parsed = councilNoteSchema.safeParse(item);
		return parsed.success ? [parsed.data] : [];
	});
	const score = scoreOf(body.score);
	const summary = textOf(body.summary, 800);
	if (!notes.length && score === null && !summary) return { ok: false, message: 'the answer has no notes, score or summary' };
	return { ok: true, reply: { notes, score, summary } };
}

// --- Merging -----------------------------------------------------------------------------------------------------------

/** Notes this close in time, on the same entry, are one note. */
export const MERGE_WINDOW_S = 1.0;

export type MergedNote = {
	id: string;
	at_s: number;
	entry: number;
	code: string;
	kind: CouncilNoteKind;
	note: string;
	/** The seats that raised it in round 1. */
	members: SeatId[];
	/** How many seats agree with it (the raisers, then round 2's votes). */
	agree: number;
	severity: number;
	/** Every raiser's own words, for round 2 and the chair (not in the answer). */
	said: Array<{ seat: SeatId; note: string }>;
	/** Round 2: who disagreed, and why. */
	against: Array<{ seat: SeatId; why: string }>;
};

const seatOrder = (seat: SeatId) => SEAT_IDS.indexOf(seat);

/**
 * Round 1's notes as one list. A note joins an earlier one when both are on the same entry, within MERGE_WINDOW_S of
 * it, and that note doesn't already hold one from the same seat (a seat's two notes are two notes). The merged note
 * keeps the most severe wording (ties: the seat first in SEAT_IDS), the commonest kind, the highest severity and the
 * mean time. Ordered by time; ids n1, n2… in that order.
 */
export function mergeNotes(answers: ReadonlyArray<{ seat: SeatId; notes: readonly CouncilNote[] }>, spans: readonly EntrySpan[], length_s: number): MergedNote[] {
	const flat = answers.flatMap((answer) => answer.notes.map((note) => ({ seat: answer.seat, note })))
		.filter(({ note }) => note.at_s <= length_s + MERGE_WINDOW_S)
		.map(({ seat, note }) => ({ seat, note: { ...note, at_s: Math.min(note.at_s, Math.max(0, length_s - 0.01)) } }))
		.sort((a, b) => a.note.at_s - b.note.at_s || seatOrder(a.seat) - seatOrder(b.seat));
	const groups: Array<{ entry: number; code: string; first_s: number; items: Array<{ seat: SeatId; note: CouncilNote }> }> = [];
	for (const item of flat) {
		const span = spanAt(spans, item.note.at_s);
		const entry = span?.entry ?? 0;
		const group = groups.find((g) => g.entry === entry && Math.abs(g.first_s - item.note.at_s) <= MERGE_WINDOW_S + 1e-9 && !g.items.some((i) => i.seat === item.seat));
		if (group) group.items.push(item);
		else groups.push({ entry, code: span?.code ?? 'unknown shot', first_s: item.note.at_s, items: [item] });
	}
	const merged = groups.map((group) => {
		const lead = [...group.items].sort((a, b) => b.note.severity - a.note.severity || seatOrder(a.seat) - seatOrder(b.seat))[0];
		const counts = new Map<CouncilNoteKind, number>();
		for (const item of group.items) counts.set(item.note.kind, (counts.get(item.note.kind) ?? 0) + 1);
		const kind = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] === lead.note.kind ? -1 : b[0] === lead.note.kind ? 1 : 0))[0][0];
		const members = [...new Set(group.items.map((item) => item.seat))].sort((a, b) => seatOrder(a) - seatOrder(b));
		return {
			id: '',
			at_s: Math.round((group.items.reduce((sum, item) => sum + item.note.at_s, 0) / group.items.length) * 10) / 10,
			entry: group.entry,
			code: group.code,
			kind,
			note: lead.note.note,
			members,
			agree: members.length,
			severity: Math.max(...group.items.map((item) => item.note.severity)),
			said: group.items.map((item) => ({ seat: item.seat, note: item.note.note })),
			against: []
		} satisfies MergedNote;
	}).sort((a, b) => a.at_s - b.at_s);
	return merged.map((note, i) => ({ ...note, id: `n${i + 1}` }));
}

// --- Round 2: agree or disagree ----------------------------------------------------------------------------------------

export type VoteReply = { votes: Array<{ id: string; agree: boolean; why: string }>; score: number | null };

export const VOTE_REPLY_JSON_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['votes', 'score'],
	properties: {
		votes: {
			type: 'array',
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['id', 'agree', 'why'],
				properties: {
					id: { type: 'string', description: 'The note id, as listed (n1, n2…).' },
					agree: { type: 'boolean' },
					why: { type: 'string', description: 'When you disagree: one short sentence why. Otherwise empty.' }
				}
			}
		},
		score: { type: 'number', description: 'Your score for the cut out of 10, revised now you have read the others.' }
	}
} as const;

export function readVoteReply(text: string): { ok: true; reply: VoteReply } | { ok: false; message: string } {
	const raw = jsonIn(text);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: text.trim() ? 'the answer is not JSON' : 'the answer was empty' };
	const body = raw as Record<string, unknown>;
	const votes = (Array.isArray(body.votes) ? body.votes : []).flatMap((item) => {
		if (!item || typeof item !== 'object') return [];
		const vote = item as Record<string, unknown>;
		const id = textOf(vote.id, 20);
		const agree = vote.agree === true || vote.agree === 'true' ? true : vote.agree === false || vote.agree === 'false' ? false : null;
		return id && agree !== null ? [{ id, agree, why: textOf(vote.why, 240) }] : [];
	});
	const score = scoreOf(body.score);
	if (!votes.length && score === null) return { ok: false, message: 'the answer has no votes or score' };
	return { ok: true, reply: { votes, score } };
}

/** Round 2 runs only when it can change something: two seats or more answered, and some note lacks one of them. */
export const needsRound2 = (notes: readonly MergedNote[], answered: number) => answered >= 2 && notes.some((note) => note.agree < answered);

/**
 * Round 2's votes on the merged notes: a raiser stays agreeing unless it now says no; any other seat that says yes
 * joins. Only seats that answered round 2 change anything.
 */
export function applyVotes(notes: readonly MergedNote[], votes: ReadonlyArray<{ seat: SeatId; reply: VoteReply }>): MergedNote[] {
	return notes.map((note) => {
		const agreeing = new Set<SeatId>(note.members);
		const against: MergedNote['against'] = [];
		for (const { seat, reply } of votes) {
			const vote = reply.votes.find((entry) => entry.id === note.id);
			if (!vote) continue;
			if (vote.agree) agreeing.add(seat);
			else { agreeing.delete(seat); against.push({ seat, why: vote.why }); }
		}
		return { ...note, agree: agreeing.size, against };
	});
}

// --- The prompts -------------------------------------------------------------------------------------------------------

export type CouncilBrief = {
	cut: string;
	length_s: number;
	from_s: number;
	to_s: number;
	question: string | null;
	spans: readonly EntrySpan[];
	story: string;
	has_sound: boolean;
};

const entryLines = (spans: readonly EntrySpan[]) => spans.map((span) => `${span.entry}. ${span.code}${span.title ? ` "${span.title}"` : ''} · ${clockOf(span.start_s)}–${clockOf(span.end_s)}`).join('\n');

const COUNCIL_ROLE = [
	'You sit on a council of three film editors from three different companies, judging one locked version of a cut for its director. Each of you gives your own notes and a score; then you read each other\'s and say where you agree.',
	'Be a good editor: pacing, story clarity, the payoff of each moment, continuity (wardrobe, props, screen direction), technical faults in AI-generated takes (morphing, melting faces, extra limbs, flicker, bad renders), and where a shot is missing.',
	'Notes are read-only advice: you change nothing. Say each note plainly, in one or two sentences, with what to do about it. No more than 12 notes; fewer, better notes beat many small ones. Times are seconds from the start of the cut (program time).',
	'Answer JSON only, in the shape asked.'
].join('\n');

/** What each seat is told about how it sees, so the notes stay within what it can know. */
export function seatSystem(plan: Pick<SeatPlan, 'sees'>, brief: Pick<CouncilBrief, 'has_sound'>): string {
	const sees = plan.sees === 'video'
		? `You watch the whole cut as video${brief.has_sound ? ', sound included' : ' (it has no mix yet, so it is silent)'}. A frame counter is burnt in at the corner; use the cut's own clock for times. You are the council's eyes on motion, timing and sound.`
		: 'You see numbered stills taken across the stretch, each labelled with its time and shot code; you cannot hear it or see the motion between stills. Judge what stills can show (composition, continuity, story, faces and hands, renders) and do not guess about sound or motion: leave those to the seat that watches the video. Never use the kind "sound".';
	return `${COUNCIL_ROLE}\n\n${sees}`;
}

/** Round 1's words: the cut, its entries, the stretch, the story, and the operator's question. */
export function round1Text(brief: CouncilBrief, stills: ReadonlyArray<{ at_s: number; code: string; title: string; seen: boolean }> = []): string {
	const whole = brief.from_s <= 0.05 && brief.to_s >= brief.length_s - 0.05;
	return [
		`The cut: ${brief.cut}, ${brief.length_s.toFixed(1)} s, ${brief.spans.length} entries.`,
		`Entries (number, shot code, title, program time):\n${entryLines(brief.spans)}`,
		whole ? 'Judge the whole cut.' : `Judge only ${clockOf(brief.from_s)}–${clockOf(brief.to_s)}; the rest is context. Every note's time falls inside that stretch.`,
		brief.story ? `The story, for what the cut has to land:\n${brief.story.slice(0, 6000)}` : '',
		stills.length ? `The stills, in order:\n${stills.map((still, i) => `Still ${i + 1}: ${clockOf(still.at_s)} ${still.code}${still.title ? ` "${still.title}"` : ''}${still.seen ? '' : ' (no picture: a slate or a missing file)'}`).join('\n')}` : '',
		brief.question ? `The director asks: """${brief.question}"""\nAnswer that first, in your summary.` : 'The director asks for your honest view of the cut.',
		'Answer with your notes, your score out of 10, and a two or three sentence summary.'
	].filter(Boolean).join('\n\n');
}

const noteLine = (note: MergedNote) => `${note.id} · ${clockOf(note.at_s)} · entry ${note.entry} ${note.code} · ${note.kind} · severity ${note.severity} · raised by ${note.members.map((seat) => SEAT_LABEL[seat]).join(', ')}: ${note.said.map((said) => said.note).join(' / ')}`;

/** Round 2's words, text only: the merged notes, everyone's scores and summaries, and this seat's own round-1 score. */
export function round2Text(brief: CouncilBrief, notes: readonly MergedNote[], members: ReadonlyArray<{ seat: SeatId; score: number | null; summary: string }>, me: SeatId): string {
	const mine = members.find((member) => member.seat === me);
	return [
		`Round 2 on ${brief.cut}. You are ${SEAT_LABEL[me]}${mine?.score !== null && mine?.score !== undefined ? `; you scored it ${mine.score}/10` : ''}.`,
		brief.question ? `The director asked: """${brief.question}"""` : '',
		`What each seat said:\n${members.map((member) => `${SEAT_LABEL[member.seat]} (${member.score ?? 'no score'}/10): ${member.summary || '(no summary)'}`).join('\n')}`,
		`The council's notes, merged where they point at the same moment:\n${notes.map(noteLine).join('\n')}`,
		'For every note id, say agree (it is right and worth doing) or disagree (with one short sentence why). Agree with your own notes unless the others changed your mind. Then give your score again out of 10. Do not add new notes.'
	].filter(Boolean).join('\n\n');
}

// --- The chair and the verdict -------------------------------------------------------------------------------------------

/** The verdict the voice says: at most this long. */
export const VERDICT_MAX = 400;

export type Verdict = { verdict: string; agreed: string[]; differ: string[] };

export const VERDICT_JSON_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['verdict', 'agreed', 'differ'],
	properties: {
		verdict: { type: 'string', description: 'Two or three plain sentences the voice can say aloud, under 400 characters: the call on the cut, the answer to the director, the most important fix.' },
		agreed: { type: 'array', items: { type: 'string' }, description: 'What the council agrees on, a short line each, most important first.' },
		differ: { type: 'array', items: { type: 'string' }, description: 'Where they still differ, a short line each, naming who thinks what.' }
	}
} as const;

export const CHAIR_SYSTEM = 'You chair a council of three film editors who judged one cut for its director. Write the council\'s verdict from what they said: plain words a voice can say aloud, no lists, no markdown, no times read out as numbers unless they matter. Do not add opinions of your own. Answer JSON only.';

export function chairText(brief: CouncilBrief, notes: readonly MergedNote[], seats: ReadonlyArray<{ seat: SeatId; score_round1: number | null; score_round2: number | null; summary: string }>, answered: number): string {
	return [
		`The cut: ${brief.cut}, ${brief.length_s.toFixed(1)} s.`,
		brief.question ? `The director asked: """${brief.question}"""` : 'The director asked for the council\'s view.',
		`The seats (round 1 → round 2 scores):\n${seats.map((seat) => `${SEAT_LABEL[seat.seat]}: ${seat.score_round1 ?? '–'} → ${seat.score_round2 ?? '–'}. ${seat.summary}`).join('\n')}`,
		`The notes (agree count of ${answered}):\n${notes.map((note) => `${note.id} ${clockOf(note.at_s)} ${note.code} [${note.kind}, severity ${note.severity}, ${note.agree} of ${answered}]: ${note.note}${note.against.length ? ` — against: ${note.against.map((a) => `${SEAT_LABEL[a.seat]}${a.why ? ` (${a.why})` : ''}`).join('; ')}` : ''}`).join('\n') || 'None.'}`,
		`Write the verdict (2–3 sentences, under ${VERDICT_MAX} characters), what they agreed (at most 6 lines) and where they still differ (at most 6 lines).`
	].join('\n\n');
}

/** Cut to `max` at a sentence end where there is one, else at a word, with an ellipsis. */
export function clampSpoken(text: string, max = VERDICT_MAX): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	if (flat.length <= max) return flat;
	const cut = flat.slice(0, max);
	const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
	if (sentence > max * 0.4) return cut.slice(0, sentence + 1);
	return `${cut.slice(0, Math.max(0, cut.lastIndexOf(' '))).trim()}…`;
}

export function readVerdict(text: string): { ok: true; verdict: Verdict } | { ok: false; message: string } {
	const raw = jsonIn(text);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'the chair\'s answer is not JSON' };
	const body = raw as Record<string, unknown>;
	const verdict = clampSpoken(textOf(body.verdict, 2000));
	if (!verdict) return { ok: false, message: 'the chair wrote no verdict' };
	const lines = (value: unknown) => (Array.isArray(value) ? value : []).map((line) => textOf(line, 240)).filter(Boolean).slice(0, 6);
	return { ok: true, verdict: { verdict, agreed: lines(body.agreed), differ: lines(body.differ) } };
}

const short = (text: string, max = 140) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const scoreText = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** The verdict when the chair can't be asked or fails: built from the scores and agree counts alone. */
export function plainVerdict(notes: readonly MergedNote[], seats: ReadonlyArray<{ seat: SeatId; ok: boolean; score_round1: number | null; score_round2: number | null }>): Verdict {
	const answered = seats.filter((seat) => seat.ok);
	const scores = answered.map((seat) => seat.score_round2 ?? seat.score_round1).filter((score): score is number => score !== null);
	const mean = scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null;
	const n = answered.length;
	const all = notes.filter((note) => n > 0 && note.agree >= n);
	const split = notes.filter((note) => !(n > 0 && note.agree >= n));
	const top = [...(all.length ? all : notes)].sort((a, b) => b.severity - a.severity || b.agree - a.agree || a.at_s - b.at_s)[0];
	const sentences = [
		`${n === 1 ? 'One seat' : `${n} seats`} answered${mean !== null ? `, scoring it ${scoreText(Math.round(mean * 10) / 10)} out of 10` : ''}.`,
		n > 1 ? `They agree on ${all.length} note${all.length === 1 ? '' : 's'} and differ on ${split.length}.` : '',
		top ? `First fix: ${top.code}, ${short(top.note, 160)}` : 'No notes.'
	].filter(Boolean);
	const line = (note: MergedNote) => `${clockOf(note.at_s)} ${note.code}: ${short(note.note)}${n > 1 ? ` (${note.agree} of ${n})` : ''}`;
	const differ = split.map(line);
	if (scores.length > 1 && Math.max(...scores) - Math.min(...scores) >= 3) {
		differ.unshift(`Scores range from ${scoreText(Math.min(...scores))} to ${scoreText(Math.max(...scores))}`);
	}
	return { verdict: clampSpoken(sentences.join(' ')), agreed: all.map(line).slice(0, 6), differ: differ.slice(0, 6) };
}

// --- The answer --------------------------------------------------------------------------------------------------------

export type CouncilSeatResult = { seat: SeatId; model: string; score_round1: number | null; score_round2: number | null; ok: boolean; error?: string };
export type CouncilNoteResult = { id: string; at_s: number; code: string; kind: CouncilNoteKind; note: string; members: SeatId[]; agree: number; severity: number };
export type CouncilAnswer = {
	verdict: string;
	agreed: string[];
	differ: string[];
	notes: CouncilNoteResult[];
	seats: CouncilSeatResult[];
	rounds: number;
	usd: number;
	today_usd: number;
	budget_usd: number;
};

export const noteResult = (note: MergedNote): CouncilNoteResult => ({ id: note.id, at_s: note.at_s, code: note.code, kind: note.kind, note: note.note, members: note.members, agree: note.agree, severity: note.severity });

/** "$0.42" (cents shown, so small spends still read). */
export const dollars = (usd: number) => `$${usd.toFixed(2)}`;
