import { z } from 'zod';
import type { Cut, CutEntry, EntryPatch, Marker, MarkerKind, ProductionState, StoryCard } from './schemas';
import { deniedNotes } from './editor-notes';
import { keyframeOf, PROMPT_PENDING, SHOT_SIZES, SPEC_MAX_S, SPEC_MIN_S, specLine, type ShotSpec } from './shot-spec';
import { slateAssetId } from './slate';
import { defaultLinks } from './spine';
import type { TakeResult } from './takes';
import { cutsOf } from './cuts';
import { frameAt, markersOf } from './markers';
import { clampSpeed, fractionAtProgram, programElapsed } from '../media/speed-curve';
import { layRamp } from './cut-edits';

/**
 * The edit pass (Editor 5, ADR 0015): Gemini watches a locked cut version and answers moves and notes. The app makes a
 * new cut from the version, "<name> v<n> · Editor", applies the moves to it and pins the notes as markers. The
 * operator's cut is never touched. Everything here is pure: the server (server/editor) films the mp4, asks Gemini and
 * hands the reply to the gateway, which applies it in one command so a failure leaves nothing half-made.
 */

/** The Gemini model the key calls for an edit pass (confirmed against the key's models list, 2026-11-30). */
export const EDITOR_MODEL = 'gemini-3.1-pro-preview';

/** Gemini 3.1 Pro Preview, paid tier, USD per million tokens (aistudio.google.com/docs/pricing, 2026-11-30). */
export const EDITOR_PRICE = { input: 2, output: 12, input_long: 4, output_long: 18, long_from: 200_000 } as const;

/** Video at high media resolution, 1 frame a second (about 280 tokens a frame), plus 32 a second of sound. */
export const VIDEO_TOKENS_PER_S = 300;
/** What a reply costs, thinking included, as measured on the recorded pass (tests/fixtures/gemini-editor). */
export const OUTPUT_TOKENS_GUESS = 6_500;
/** Text the prompt carries besides the video: the template, story craft and the lists, as tokens. */
export const TEXT_TOKENS_GUESS = 8_500;

export type EditorUsage = { input_tokens: number; output_tokens: number };

/** What a pass costs, from Gemini's usage (output includes thinking). */
export function editorCost(usage: EditorUsage): number {
	const long = usage.input_tokens > EDITOR_PRICE.long_from;
	const input = long ? EDITOR_PRICE.input_long : EDITOR_PRICE.input;
	const output = long ? EDITOR_PRICE.output_long : EDITOR_PRICE.output;
	return (Math.max(0, usage.input_tokens) * input + Math.max(0, usage.output_tokens) * output) / 1_000_000;
}

/** The price shown before a pass runs: the video by its length, the text, and a typical reply. */
export function editorEstimate(duration_s: number, textTokens = TEXT_TOKENS_GUESS): { usd: number; input_tokens: number; output_tokens: number } {
	const input_tokens = Math.round(Math.max(0, duration_s) * VIDEO_TOKENS_PER_S + textTokens);
	const usage = { input_tokens, output_tokens: OUTPUT_TOKENS_GUESS };
	return { ...usage, usd: editorCost(usage) };
}

/** "$0.08", or "under $0.01". */
export const usdText = (usd: number) => (usd < 0.01 ? 'under $0.01' : `$${usd.toFixed(2)}`);

// --- The reply -------------------------------------------------------------------------------------------------

export const EDITOR_MOVE_OPS = ['trim', 'drop', 'move', 'split', 'speed', 'insert', 'swap'] as const;
export const EDITOR_NOTE_KINDS = ['note', 'technical', 'continuity'] as const;

const frame = z.number().int().min(1).max(1_000_000);
const why = z.string().trim().max(400).default('');

/** A missing shot the Editor wants (E6): its title and a shot spec, written from what it says the shot should show. */
export const missingShotSchema = z.object({
	title: z.string().trim().min(1).max(200),
	size: z.enum(SHOT_SIZES).catch('MS'),
	angle: z.string().trim().max(200).default('eye level'),
	subjects: z.array(z.string().trim().min(1).max(120)).max(8).default([]),
	action: z.string().trim().min(1).max(1500),
	dialogue: z.string().trim().max(2000).default(''),
	location: z.string().trim().max(300).default(''),
	light: z.string().trim().max(300).default(''),
	camera_move: z.string().trim().max(300).default(''),
	/** Its planned length in the cut, seconds. */
	duration_s: z.number().min(0.5).max(SPEC_MAX_S)
});
export type MissingShot = z.infer<typeof missingShotSchema>;

/** One move, as Gemini writes it: an entry of the list it watched (1-based) and what to do to it. */
export const editorMoveSchema = z.object({
	op: z.enum(EDITOR_MOVE_OPS),
	entry: z.number().int().min(1).max(200),
	in_frame: frame.nullish(),
	out_frame: frame.nullish(),
	before: z.number().int().min(1).max(200).nullish(),
	at_frame: frame.nullish(),
	points: z.array(z.object({ x: z.number().min(0).max(1), rate: z.number().min(0).max(10) })).max(8).nullish(),
	shot: missingShotSchema.nullish(),
	/** swap (E7): the other take to put in, by its name. */
	take: z.string().trim().min(1).max(500).nullish(),
	/** swap (E7): that take's own frame rate, as its clip was counted (set by the app from the probe, never by Gemini). */
	take_fps: z.number().positive().max(240).nullish(),
	why
});
export type EditorMove = z.infer<typeof editorMoveSchema>;

export const editorNoteSchema = z.object({
	entry: z.number().int().min(1).max(200),
	frame: frame,
	kind: z.enum(EDITOR_NOTE_KINDS),
	note: z.string().trim().min(1).max(1000),
	answers: z.number().int().min(1).max(500).nullish()
});
export type EditorNote = z.infer<typeof editorNoteSchema>;

/** E7: an entry whose take the Editor wants to compare with that shot's other takes, in a second look. */
export const editorFlagSchema = z.object({ entry: z.number().int().min(1).max(200), why });

export const editorReplySchema = z.object({
	summary: z.string().trim().max(2000).default(''),
	moves: z.array(editorMoveSchema).max(100).default([]),
	notes: z.array(editorNoteSchema).max(100).default([]),
	flags: z.array(editorFlagSchema).max(20).default([])
});
/** The reply as applied: the flags (E7) are for the second look, and a reply made by hand may leave them out. */
export type EditorReply = Omit<z.infer<typeof editorReplySchema>, 'flags'> & { flags?: z.infer<typeof editorFlagSchema>[] };

/** The reply's shape as Gemini's `responseJsonSchema` (the zod schema above checks it again when it lands). */
export const EDITOR_REPLY_JSON_SCHEMA = {
	type: 'object',
	properties: {
		summary: { type: 'string', description: 'Two or three sentences on the cut and what this pass does to it.' },
		moves: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					op: { type: 'string', enum: [...EDITOR_MOVE_OPS] },
					entry: { type: 'integer', description: 'The entry number in the list as watched.' },
					in_frame: { type: 'integer', description: 'trim: first take frame to keep.' },
					out_frame: { type: 'integer', description: 'trim: last take frame to keep.' },
					before: { type: ['integer', 'null'], description: 'move: the entry to put it just before; null for the end. insert: the entry the missing shot goes just before; null for the end (then entry is the one it follows).' },
					at_frame: { type: 'integer', description: 'split: the first take frame of the second half.' },
					points: { type: 'array', description: 'speed: x 0..1 across the kept span, rate 1..4.', items: { type: 'object', properties: { x: { type: 'number' }, rate: { type: 'number' } }, required: ['x', 'rate'] } },
					shot: {
						type: 'object',
						description: 'insert: the missing shot, as a shot spec.',
						properties: {
							title: { type: 'string' },
							size: { type: 'string', enum: [...SHOT_SIZES] },
							angle: { type: 'string' },
							subjects: { type: 'array', items: { type: 'string' } },
							action: { type: 'string', description: 'One or two sentences: what happens, in order.' },
							dialogue: { type: 'string' },
							location: { type: 'string' },
							light: { type: 'string' },
							camera_move: { type: 'string' },
							duration_s: { type: 'number', description: 'Its length in the cut, seconds.' }
						},
						required: ['title', 'size', 'action', 'duration_s']
					},
					why: { type: 'string' }
				},
				required: ['op', 'entry', 'why']
			}
		},
		flags: {
			type: 'array',
			description: 'Entries whose take you want to compare with the other takes of that shot (listed under Other takes).',
			items: { type: 'object', properties: { entry: { type: 'integer' }, why: { type: 'string' } }, required: ['entry', 'why'] }
		},
		notes: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					entry: { type: 'integer' },
					frame: { type: 'integer', description: 'The take frame from the top-left counter.' },
					kind: { type: 'string', enum: [...EDITOR_NOTE_KINDS] },
					note: { type: 'string' },
					answers: { type: 'integer', description: "The operator's marker number this note answers." }
				},
				required: ['entry', 'frame', 'kind', 'note']
			}
		}
	},
	required: ['summary', 'moves', 'notes']
} as const;

/** Gemini's reply text read as an edit pass: JSON (fenced or not) in the shape above, or why it isn't. */
export function readEditorReply(text: string): { ok: true; reply: EditorReply } | { ok: false; message: string } {
	const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
	let raw: unknown;
	try {
		raw = JSON.parse(body);
	} catch {
		return { ok: false, message: body ? 'The Editor’s reply was cut short or is not JSON' : 'The Editor sent back nothing' };
	}
	const parsed = editorReplySchema.safeParse(raw);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return { ok: false, message: `The Editor’s reply is not in the shape asked for (${issue?.path.join('.') || 'reply'}: ${issue?.message ?? 'invalid'})` };
	}
	return { ok: true, reply: parsed.data };
}

// --- The second look (E7) -----------------------------------------------------------------------------------------

/** Clips of other takes are watched at low media resolution: about 70 tokens a frame at 1 fps, plus no sound. */
export const CLIP_TOKENS_PER_S = 70;
/** A clip of another take is at most this long. */
export const CLIP_MAX_S = 12;
/** At most this many flagged entries, and this many other takes each, go to the second look. */
export const SECOND_LOOK_MAX = { entries: 6, takes: 4 } as const;
/** The price shown before a pass allows for a typical second look: three flagged shots with two other takes of 6 s. */
export const SECOND_LOOK_GUESS = { clips_s: 3 * 2 * 6, text_tokens: 2_500, output_tokens: 3_000 } as const;

export type SwapCandidate = { entry: number; code: string; why: string; current: string; takes: Array<{ asset_id: string; name: string; seconds: number }> };

/**
 * The entries the Editor flagged that have other takes to compare, each with those takes (not the one in the cut,
 * never a rejected one, newest first). Only flagged shots get the second look, and only up to `SECOND_LOOK_MAX`.
 */
export function swapCandidates(production: ProductionState, entries: readonly CutEntry[], watched: readonly WatchedEntry[], flags: EditorReply['flags']): SwapCandidate[] {
	const seen = new Set<number>();
	const out: SwapCandidate[] = [];
	for (const flag of flags ?? []) {
		const orig = flag.entry - 1;
		if (orig < 0 || orig >= entries.length || seen.has(orig) || watched[orig]?.slate) continue;
		seen.add(orig);
		const entry = entries[orig];
		const takes = production.assets
			.filter((asset) => asset.card_id === entry.card_id && asset.kind === 'video' && !asset.rejected && asset.asset_id !== entry.asset_id)
			.toReversed()
			.slice(0, SECOND_LOOK_MAX.takes)
			.map((asset) => ({ asset_id: asset.asset_id, name: asset.name, seconds: Math.min(CLIP_MAX_S, asset.duration_s ?? CLIP_MAX_S) }));
		if (!takes.length) continue;
		out.push({ entry: flag.entry, code: watched[orig].code, why: flag.why, current: watched[orig].take, takes });
		if (out.length >= SECOND_LOOK_MAX.entries) break;
	}
	return out;
}

/** The price of a second look on these candidates, from the clips' lengths. */
export function secondLookEstimate(clipSeconds: number): { usd: number; input_tokens: number; output_tokens: number } {
	const usage = { input_tokens: Math.round(clipSeconds * CLIP_TOKENS_PER_S + SECOND_LOOK_GUESS.text_tokens), output_tokens: SECOND_LOOK_GUESS.output_tokens };
	return { ...usage, usd: editorCost(usage) };
}

export const editorSwapSchema = z.object({
	entry: z.number().int().min(1).max(200),
	take: z.string().trim().min(1).max(500),
	in_frame: frame.nullish(),
	out_frame: frame.nullish(),
	why
});
export const editorSwapReplySchema = z.object({ swaps: z.array(editorSwapSchema).max(20).default([]) });
export type EditorSwapReply = z.infer<typeof editorSwapReplySchema>;

export const EDITOR_SWAP_JSON_SCHEMA = {
	type: 'object',
	properties: {
		swaps: {
			type: 'array',
			description: 'Only where another take is clearly better; none is a fine answer.',
			items: {
				type: 'object',
				properties: {
					entry: { type: 'integer' },
					take: { type: 'string', description: 'The other take’s name, exactly as labelled.' },
					in_frame: { type: 'integer', description: 'First frame of that take to keep (its own counter).' },
					out_frame: { type: 'integer', description: 'Last frame of that take to keep.' },
					why: { type: 'string' }
				},
				required: ['entry', 'take', 'why']
			}
		}
	},
	required: ['swaps']
} as const;

/** What goes with the clips: the flagged entries and why, and the label each clip carries. */
export function swapAsk(candidates: readonly SwapCandidate[]): { text: string; labels: Map<string, string> } {
	const labels = new Map<string, string>();
	const lines = candidates.map((c) => {
		const takes = c.takes.map((t) => { const label = `Entry ${c.entry} (${c.code}), other take “${t.name}”:`; labels.set(t.asset_id, label); return `   - ${t.name}`; }).join('\n');
		return `Entry ${c.entry} (${c.code}), in the cut as “${c.current}”. You flagged it: ${c.why || '(no reason given)'}\n${takes}`;
	});
	return {
		labels,
		text: `Here are the other takes of the shots you flagged, each clip labelled, with its own frame counter top left.\n\n${lines.join('\n\n')}\n\nFor each flagged entry, swap in another take only if it is clearly better for the cut, and say why. Give the frames to keep when the take's own trim won't do. Answer as JSON: swaps.`
	};
}

/** The second look's reply read as swaps, or why it isn't. */
export function readSwapReply(text: string): { ok: true; reply: EditorSwapReply } | { ok: false; message: string } {
	const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
	let raw: unknown;
	try { raw = JSON.parse(body); } catch { return { ok: false, message: 'The Editor’s second look was cut short or is not JSON' }; }
	const parsed = editorSwapReplySchema.safeParse(raw);
	return parsed.success ? { ok: true, reply: parsed.data } : { ok: false, message: 'The Editor’s second look is not in the shape asked for' };
}

// --- The prompt ------------------------------------------------------------------------------------------------

/** One entry of the watched version, as the prompt lists it and the pass reads frames: its take's rate and length. */
export type WatchedEntry = { code: string; take: string; fps: number; duration_s: number | null; slate: boolean };

const tc = (seconds: number, fps: number) => {
	const f = Math.max(0, Math.floor(seconds * fps + 1e-6));
	const r = Math.max(1, Math.round(fps));
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${pad(Math.floor(f / (r * 60)))}:${pad(Math.floor(f / r) % 60)}:${pad(f % r)}`;
};

const firstFrame = (seconds: number, fps: number) => Math.floor(seconds * fps + 1e-6) + 1;
const lastFrame = (seconds: number, fps: number) => Math.max(1, Math.ceil(seconds * fps - 1e-6));

/** The entry list for the prompt: `#`, shot code, take, kept take frames, speed, cut timecode. */
export function entryListText(entries: readonly CutEntry[], watched: readonly WatchedEntry[], fps: number): string {
	let start = 0;
	return entries.map((entry, i) => {
		const w = watched[i];
		const span = entry.out_s - entry.in_s;
		const length = programElapsed(entry.speed, span);
		const total = w.duration_s ? Math.max(1, Math.round(w.duration_s * w.fps)) : null;
		const frames = w.slate ? 'missing shot (text card)' : `${firstFrame(entry.in_s, w.fps)}–${lastFrame(entry.out_s, w.fps)}${total ? ` of ${total}` : ''}`;
		const speed = entry.speed?.length ? entry.speed.map((p) => `${p.rate}x@${p.x}`).join(' ') : '1x';
		const line = `${i + 1}. ${w.code} · ${w.slate ? 'no take' : w.take} · ${frames} · ${speed} · ${tc(start, fps)}–${tc(start + length, fps)}`;
		start += length;
		return line;
	}).join('\n');
}

/** Fill the template's `{{field}}`s; an empty field reads "(none)". */
export function editorPrompt(template: string, fields: Record<string, string>): string {
	const body = template.split(/\n---\n/).slice(1).join('\n---\n').trim() || template;
	return body.replace(/\{\{(\w+)\}\}/g, (_, key: string) => fields[key]?.trim() || '(none)');
}

/** "TRL01 v004 · Editor", short enough for a cut name, and not one the project already has. */
export function editorCopyName(production: ProductionState, name: string, version: number): string {
	const tail = ` v${String(version).padStart(3, '0')} · Editor`;
	const base = `${name.trim().slice(0, 112 - tail.length)}${tail}`;
	const taken = new Set(cutsOf(production).map((cut) => cut.name));
	let candidate = base;
	for (let n = 2; taken.has(candidate); n += 1) candidate = `${base} ${n}`;
	return candidate;
}

// --- Applying a pass ---------------------------------------------------------------------------------------------

export type EditorPassInput = {
	cut_id: string;
	version: number;
	new_cut_id: string;
	/** The cut's frame rate, as the counter and the markers count. */
	fps: number;
	/** Each entry of the version, in order: its take's frame rate and length, so take frames become seconds. */
	watched: WatchedEntry[];
	reply: EditorReply;
	/** The run, kept on the copy: model, cost and tokens. */
	run: { model: string; usd: number; input_tokens: number; output_tokens: number; seconds: number };
};

type Piece = { orig: number; entry: CutEntry };
type Spot = { orig: number; source_s: number };

const NOTE_MAX = 400;
const clip = (text: string) => (text.length > NOTE_MAX ? `${text.slice(0, NOTE_MAX - 1)}…` : text);
const OP_LABEL: Record<EditorMove['op'], string> = { trim: 'Trim', drop: 'Drop', move: 'Move', split: 'Split', speed: 'Speed', insert: 'Missing shot', swap: 'Swap' };

/** The board shot for a missing shot (E6): off the spine, in the scene it sits in, with its spec waiting for approval. */
export function missingShotCard(production: ProductionState, shot: MissingShot, input: { card_id: string; group_id: string | undefined; why: string; now: string }): StoryCard {
	const spec: ShotSpec = {
		size: shot.size, angle: shot.angle || 'eye level', subjects: shot.subjects, action: shot.action, dialogue: shot.dialogue,
		location: shot.location, light: shot.light || 'night', camera_move: shot.camera_move,
		duration_s: Math.min(SPEC_MAX_S, Math.max(SPEC_MIN_S, Math.round(shot.duration_s * 2) / 2))
	};
	return {
		card_id: input.card_id,
		order: production.cards.reduce((max, card) => Math.max(max, card.order + 1), 0),
		title: shot.title,
		beat: specLine(spec).slice(0, 4000),
		purpose: (input.why || 'The Editor found this shot missing from the cut.').slice(0, 1000),
		duration_ms: Math.round(Math.min(120, Math.max(0.5, shot.duration_s)) * 1000),
		image_prompt: keyframeOf(spec).slice(0, 5000),
		video_prompt: PROMPT_PENDING,
		status: 'draft',
		...(input.group_id ? { group_id: input.group_id } : {}),
		fit: { target_min: 1, at: input.now, lint: { rounds: 0, fixed: 0, remaining: 0 }, spec, ...(shot.dialogue ? { dialogue: shot.dialogue } : {}) }
	};
}

/** Where a program time of a cut falls: which entry, and how far into its take. */
function spotAt(entries: readonly CutEntry[], program_s: number): Spot {
	let start = 0;
	for (const [i, entry] of entries.entries()) {
		const span = entry.out_s - entry.in_s;
		const length = programElapsed(entry.speed, span);
		if (program_s < start + length || i === entries.length - 1) {
			const fraction = fractionAtProgram(entry.speed, span, Math.min(length, Math.max(0, program_s - start)));
			return { orig: i, source_s: entry.in_s + fraction * span };
		}
		start += length;
	}
	return { orig: 0, source_s: entries[0]?.in_s ?? 0 };
}

/** Where a spot of the watched version lands in the copy, in program seconds (a dropped entry: where it was). */
function landAt(pieces: readonly Piece[], spot: Spot): number {
	let start = 0;
	const starts = pieces.map((piece) => {
		const at = start;
		start += programElapsed(piece.entry.speed, piece.entry.out_s - piece.entry.in_s);
		return at;
	});
	const own = pieces.map((piece, i) => ({ piece, at: starts[i] })).filter(({ piece }) => piece.orig === spot.orig);
	if (own.length) {
		const hit = own.find(({ piece }) => spot.source_s >= piece.entry.in_s && spot.source_s < piece.entry.out_s)
			?? (spot.source_s < own[0].piece.entry.in_s ? own[0] : own.at(-1)!);
		const span = hit.piece.entry.out_s - hit.piece.entry.in_s;
		const fraction = Math.min(1, Math.max(0, (spot.source_s - hit.piece.entry.in_s) / span));
		return hit.at + Math.min(programElapsed(hit.piece.entry.speed, span, fraction), programElapsed(hit.piece.entry.speed, span) - 1e-3);
	}
	// Gone from the copy: the first surviving entry after it in the watched order, else the very end.
	const next = pieces.map((piece, i) => ({ piece, at: starts[i] })).find(({ piece }) => piece.orig > spot.orig);
	return next ? next.at : start;
}

/**
 * Make the Editor's copy of one locked version: the version's entries with the moves applied, the operator's markers
 * carried to where their frames went, one change marker per move with its reason, and the notes. A move that can't be
 * applied (an entry that isn't there, a trim outside the take) is left out and pinned as a note saying why, so a
 * slightly wrong reply still gives a copy; a copy that would end up empty is refused.
 */
export function applyEditorPass(production: ProductionState, input: EditorPassInput, newId: () => string, now: string): TakeResult {
	const cut = cutsOf(production).find((entry) => entry.cut_id === input.cut_id);
	if (!cut) return { ok: false, message: `Cut ${input.cut_id} not found` };
	const record = cut.versions?.find((v) => v.version === input.version);
	if (!record) return { ok: false, message: `${cut.name} v${input.version} is not locked; the Editor only watches a locked version` };
	if (cutsOf(production).some((existing) => existing.cut_id === input.new_cut_id)) return { ok: false, message: `Cut ${input.new_cut_id} already exists` };
	const watched = record.entries;
	if (input.watched.length !== watched.length) return { ok: false, message: 'The Editor watched a different number of entries than the version has' };

	const work = watched.map((entry) => ({ ...entry, ...(entry.speed ? { speed: entry.speed.map((p) => ({ ...p })) } : {}) }));
	const dropped = new Set<number>();
	const splits = new Map<number, number>();
	const reorders: Array<{ orig: number; before: number | null }> = [];
	const inserts: Array<{ at: number; before: number | null; card: StoryCard; entry: CutEntry }> = [];
	const changes: Array<{ move: EditorMove; orig: number; at_s: number | null }> = [];
	const skipped: Array<{ move: EditorMove; reason: string }> = [];
	const toSeconds = (orig: number, take_frame: number) => (take_frame - 1) / input.watched[orig].fps;

	// Trims and speeds first (on the watched entries), then splits inside what's kept, then drops and moves.
	const order = (op: EditorMove['op']) => (op === 'swap' ? -1 : op === 'trim' || op === 'speed' ? 0 : op === 'split' ? 1 : 2);
	const swapped = new Set<number>();
	const moves = input.reply.moves.map((move, i) => ({ move, i })).toSorted((a, b) => order(a.move.op) - order(b.move.op) || a.i - b.i).map(({ move }) => move);
	for (const move of moves) {
		const orig = move.entry - 1;
		const skip = (reason: string) => skipped.push({ move, reason });
		if (orig < 0 || orig >= work.length) { skip(`there is no entry ${move.entry}`); continue; }
		const entry = work[orig];
		const take = input.watched[orig];
		if (move.op === 'insert') {
			if (!move.shot) { skip('a missing shot needs its shot'); continue; }
			const before = move.before ?? null;
			if (before !== null && (before < 1 || before > work.length)) { skip(`there is no entry ${before} to put it before`); continue; }
			const neighbour = before === null ? orig : before - 1;
			const card_id = newId();
			const group_id = production.cards.find((card) => card.card_id === watched[neighbour].card_id)?.group_id;
			const card = missingShotCard({ ...production, cards: [...production.cards, ...inserts.map((i) => i.card)] }, move.shot, { card_id, group_id, why: move.why, now });
			const at = -1 - inserts.length;
			inserts.push({ at, before: before === null ? null : before - 1, card, entry: { entry_id: newId(), card_id, asset_id: slateAssetId(card_id), in_s: 0, out_s: card.duration_ms / 1000 } });
			changes.push({ move, orig: at, at_s: 0 });
		} else if (move.op === 'swap') {
			if (take.slate) { skip('a missing shot has no take to swap'); continue; }
			if (swapped.has(orig)) { skip('that entry is already swapped'); continue; }
			const wanted = move.take?.trim();
			const other = wanted ? production.assets.find((asset) => asset.card_id === entry.card_id && asset.kind === 'video' && !asset.rejected && asset.asset_id !== entry.asset_id && (asset.name === wanted || asset.asset_id === wanted)) : undefined;
			if (!other) { skip(`${wanted ? `“${wanted}” is not another take of ${take.code}` : 'the swap named no take'}`); continue; }
			const span = entry.out_s - entry.in_s;
			const end = other.duration_s ?? other.out_s ?? Number.POSITIVE_INFINITY;
			// The frames named are the swapped-in take's own (its clip's counter), at its own rate when the clip read it.
			const otherFps = move.take_fps && move.take_fps > 0 ? move.take_fps : take.fps;
			let in_s = move.in_frame ? (move.in_frame - 1) / otherFps : other.in_s ?? 0;
			let out_s = move.out_frame ? move.out_frame / otherFps : Math.min(other.out_s ?? end, in_s + span);
			if (!Number.isFinite(out_s)) out_s = in_s + span;
			out_s = Math.min(out_s, end);
			if (out_s - in_s < 1 / otherFps) { in_s = other.in_s ?? 0; out_s = Math.min(other.out_s ?? end, in_s + span); }
			if (!Number.isFinite(out_s) || out_s - in_s < 1 / otherFps) { skip(`“${other.name}” has no frames to keep there`); continue; }
			entry.asset_id = other.asset_id;
			entry.in_s = in_s;
			entry.out_s = out_s;
			swapped.add(orig);
			changes.push({ move: { ...move, take: other.name }, orig, at_s: null });
		} else if ((move.op === 'trim' || move.op === 'split') && swapped.has(orig)) {
			skip('its take was swapped, so those frames are another take’s');
		} else if (move.op === 'trim') {
			if (take.slate) { skip('a missing shot has no take to trim'); continue; }
			const end = take.duration_s ?? Number.POSITIVE_INFINITY;
			const in_s = move.in_frame ? toSeconds(orig, move.in_frame) : entry.in_s;
			const out_s = move.out_frame ? move.out_frame / take.fps : entry.out_s;
			if (!move.in_frame && !move.out_frame) { skip('the trim named no frames'); continue; }
			if (out_s > end + 0.5 / take.fps) { skip(`frame ${move.out_frame} is past the take's end`); continue; }
			if (out_s - in_s < 1 / take.fps) { skip('the trim keeps no frames'); continue; }
			entry.in_s = in_s;
			entry.out_s = Math.min(out_s, end);
			changes.push({ move, orig, at_s: null });
		} else if (move.op === 'speed') {
			const points = (move.points ?? []).filter((p) => p.rate >= 1);
			if (!points.length) { skip('a speed change needs a rate of 1x or more (never slower)'); continue; }
			const speed = clampSpeed(points.toSorted((a, b) => a.x - b.x));
			const flat = speed.every((p) => p.rate === 1);
			if (flat) delete entry.speed; else entry.speed = speed;
			changes.push({ move, orig, at_s: null });
		} else if (move.op === 'split') {
			if (!move.at_frame) { skip('the split named no frame'); continue; }
			if (splits.has(orig)) { skip('that entry is already split'); continue; }
			const at_s = toSeconds(orig, move.at_frame);
			if (at_s <= entry.in_s + 0.5 / take.fps || at_s >= entry.out_s - 0.5 / take.fps) { skip(`frame ${move.at_frame} is not inside what the entry keeps`); continue; }
			splits.set(orig, at_s);
			changes.push({ move, orig, at_s });
		} else if (move.op === 'drop') {
			dropped.add(orig);
			changes.push({ move, orig, at_s: entry.in_s });
		} else {
			const before = move.before ?? null;
			if (before !== null && (before < 1 || before > work.length)) { skip(`there is no entry ${before} to put it before`); continue; }
			if (before === move.entry) { skip('an entry can’t go before itself'); continue; }
			reorders.push({ orig, before: before === null ? null : before - 1 });
			changes.push({ move, orig, at_s: null });
		}
	}

	// The pieces, in the watched order, split where asked; then moves, then drops.
	let pieces: Piece[] = work.flatMap((entry, orig) => {
		const at = splits.get(orig);
		if (at === undefined) return [{ orig, entry }];
		// Each half gets its own part of the ramp, so the two play as the whole did (as the timeline's split does).
		const [first, second] = layRamp(entry.speed, [at - entry.in_s, entry.out_s - at]);
		const { speed: _whole, ...rest } = entry;
		return [{ orig, entry: { ...rest, out_s: at, ...(first ? { speed: first } : {}) } }, { orig, entry: { ...rest, entry_id: newId(), in_s: at, ...(second ? { speed: second } : {}) } }];
	});
	for (const { orig, before } of reorders) {
		const moving = pieces.filter((piece) => piece.orig === orig);
		const rest = pieces.filter((piece) => piece.orig !== orig);
		let index = rest.length;
		if (before !== null) {
			const target = rest.findIndex((piece) => piece.orig === before);
			index = target >= 0 ? target : rest.length;
		}
		pieces = [...rest.slice(0, index), ...moving, ...rest.slice(index)];
	}
	// Missing shots go just before the entry named (wherever it moved to, even if it is dropped next), else at the end.
	for (const insert of inserts) {
		const target = insert.before === null ? -1 : pieces.findIndex((piece) => piece.orig === insert.before);
		const index = target >= 0 ? target : pieces.length;
		pieces = [...pieces.slice(0, index), { orig: insert.at, entry: insert.entry }, ...pieces.slice(index)];
	}
	pieces = pieces.filter((piece) => !dropped.has(piece.orig));
	if (!pieces.length) return { ok: false, message: 'The Editor’s moves would leave the cut empty; nothing was made' };

	const fps = input.fps;
	const pin = (spot: Spot) => frameAt(landAt(pieces, spot), fps);
	const markers: Marker[] = [];
	const add = (frame: number, kind: MarkerKind, author: Marker['author'], note: string, state: Marker['state'] = 'open', change?: EntryPatch) =>
		markers.push({ marker_id: newId(), version: 1, frame, fps, kind, author, note: clip(note.trim()), state, ...(change ? { change } : {}), created_at: now, updated_at: now });

	// Each change as an entry patch (E8): the watched entry (or, for a missing shot, nothing) becomes what the copy has.
	const final = pieces.map((piece) => piece.entry);
	const anchors = (list: readonly CutEntry[], index: number) => list.slice(0, index).toReversed().slice(0, 12).map((entry) => entry.entry_id);
	const patchFor = (orig: number): EntryPatch => {
		const at = pieces.findIndex((piece) => piece.orig === orig);
		const copied = pieces.filter((piece) => piece.orig === orig).map((piece) => structuredClone(piece.entry));
		if (orig < 0) {
			const insert = inserts.find((entry) => entry.at === orig)!;
			const slot = insert.before === null ? watched.length : insert.before;
			return { from: { entries: [], after: anchors(watched, slot) }, to: { entries: copied, after: anchors(final, at) } };
		}
		const from = { entries: [structuredClone(watched[orig])], after: anchors(watched, orig) };
		return { from, to: { entries: copied, after: at >= 0 ? anchors(final, at) : from.after } };
	};

	// The operator's markers, carried to where their frames went.
	const operatorMarkers = markersOf(cut, input.version);
	for (const marker of operatorMarkers) add(pin(spotAt(watched, marker.frame / marker.fps)), marker.kind, marker.author, marker.note, marker.state);
	for (const { move, orig, at_s } of changes) {
		const spot = { orig, source_s: at_s ?? work[orig].in_s };
		const name = orig < 0 ? `“${move.shot?.title ?? 'untitled'}”` : input.watched[orig].code;
		const to = move.op === 'swap' ? ` to ${move.take}` : '';
		add(pin(spot), 'change', 'editor', `${OP_LABEL[move.op]} ${name}${to}${move.why ? `: ${move.why}` : ''}`, 'open', patchFor(orig));
	}
	for (const note of input.reply.notes) {
		const orig = note.entry - 1;
		if (orig < 0 || orig >= watched.length) { add(pin({ orig: 0, source_s: watched[0].in_s }), note.kind, 'editor', `(entry ${note.entry}) ${note.note}`); continue; }
		const answers = note.answers && note.answers <= operatorMarkers.length ? `Re your marker ${note.answers}: ` : '';
		add(pin({ orig, source_s: toSeconds(orig, note.frame) }), note.kind, 'editor', `${answers}${note.note}`);
	}
	for (const { move, reason } of skipped) {
		const orig = Math.min(Math.max(0, move.entry - 1), watched.length - 1);
		add(pin({ orig, source_s: work[orig].in_s }), 'note', 'editor', `Not applied (${reason}): ${OP_LABEL[move.op]}${move.why ? `, ${move.why}` : ''}`);
	}

	const copy: Cut = {
		cut_id: input.new_cut_id,
		name: editorCopyName(production, cut.name, input.version),
		version: 1,
		locked: false,
		...(cut.music ? { music: structuredClone(cut.music) } : {}),
		copied_from: { cut_id: cut.cut_id, version: input.version, by: 'editor' },
		entries: pieces.map((piece) => piece.entry),
		...(markers.length ? { markers } : {}),
		edit_pass: {
			...input.run, at: now, summary: input.reply.summary.slice(0, 2000),
			applied: changes.length, skipped: skipped.length, notes: input.reply.notes.length
		},
		created_at: now,
		updated_at: now
	};
	const cards = inserts.map((insert) => insert.card);
	return {
		ok: true,
		production: {
			...production,
			// Pin the spine first, so the new shots stay off it (as a dropped file's do).
			...(cards.length ? { links: production.links ?? defaultLinks(production.cards), cards: [...production.cards, ...cards] } : {}),
			cuts: [...cutsOf(production), copy]
		}
	};
}


// --- The context the Editor gets -------------------------------------------------------------------------------

const cap = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Where a marker of the watched version sits, as the Editor points: entry number and take frame. */
export function markerPlace(entries: readonly CutEntry[], watched: readonly WatchedEntry[], marker: Pick<Marker, 'frame' | 'fps'>): { entry: number; frame: number } {
	const spot = spotAt(entries, marker.frame / marker.fps);
	return { entry: spot.orig + 1, frame: Math.floor(spot.source_s * watched[spot.orig].fps + 1e-6) + 1 };
}

/**
 * The prompt's fields for one locked version: the cut line, the entry list, the operator's markers (numbered, by
 * entry and take frame), each shot's spec, and the takes of those shots the cut doesn't use. The story brief and story
 * craft come from the server, which reads them.
 */
export function editorFields(
	production: ProductionState,
	input: { cut: Cut; version: number; entries: readonly CutEntry[]; watched: readonly WatchedEntry[]; fps: number; brief: string; story_craft: string; has_sound: boolean }
): Record<string, string> {
	const { cut, version, entries, watched, fps } = input;
	const length = entries.reduce((sum, entry) => sum + programElapsed(entry.speed, entry.out_s - entry.in_s), 0);
	const operator = markersOf(cut, version).filter((marker) => marker.author === 'operator' && marker.state !== 'denied');
	const markers = operator.map((marker, i) => {
		const place = markerPlace(entries, watched, marker);
		return `${i + 1}. entry ${place.entry} (${watched[place.entry - 1].code}) frame ${place.frame}, ${marker.kind}: ${cap(marker.note || '(no words)', 400)}`;
	}).join('\n');

	const seen = new Set<string>();
	const specs: string[] = [];
	const alternates: string[] = [];
	const used = new Set(entries.map((entry) => entry.asset_id));
	for (const [i, entry] of entries.entries()) {
		if (seen.has(entry.card_id)) continue;
		seen.add(entry.card_id);
		const card = production.cards.find((c) => c.card_id === entry.card_id);
		if (!card) continue;
		const code = watched[i].code;
		const spec = card.fit?.spec;
		const said = spec
			? `${spec.size}, ${spec.angle}; ${spec.subjects.join(', ') || 'no one named'}; ${spec.action}${spec.dialogue ? ` Dialogue: ${spec.dialogue}` : ''}${spec.camera_move ? ` Camera: ${spec.camera_move}.` : ''}`
			: `${card.title}. ${card.beat}${card.source?.dialogue ? ` Dialogue: ${card.source.dialogue}` : ''}`;
		specs.push(`${code}: ${cap(said.replace(/\s+/g, ' ').trim(), 500)}`);
		const others = production.assets.filter((asset) => asset.card_id === entry.card_id && asset.kind === 'video' && !asset.rejected && !used.has(asset.asset_id));
		if (others.length) alternates.push(`${code}: ${others.slice(0, 8).map((asset) => asset.name).join(', ')}${others.length > 8 ? ` and ${others.length - 8} more` : ''}`);
	}

	return {
		cut: `${cut.name} v${version}: ${entries.length} entries, ${length.toFixed(1)} s at ${fps} fps, ${input.has_sound ? 'with its mix' : 'no sound (no mix yet)'}.`,
		entries: entryListText(entries, watched, fps),
		markers: markers || 'None on this version.',
		brief: input.brief,
		story_craft: input.story_craft.split(/\n---\n/).slice(1).join('\n---\n').trim() || input.story_craft,
		shot_specs: specs.join('\n'),
		alternates: alternates.join('\n') || 'None.',
		denied: deniedNotes(production, cut.cut_id).map((note) => `- ${cap(note, 400)}`).join('\n') || 'None yet.'
	};
}
