import { z } from 'zod';
import { STAGES, viewsOfStage } from './stages';
import { shortName } from './shot-card';
import { MARKER_KINDS } from './schemas';
import { STEERING_TOOLS, clockOf, latestCut, steeringBrief, type SteerState, type SteeringCall, type SteeringName } from './live-steering';
import type { ScoreMove } from './score-voice';

const STEP_IDS = viewsOfStage('cut').map((view) => view.label.toLowerCase());

/**
 * Live chat 14 (#102 / V1S-579): a small, fast OpenAI model reads what the operator said, what's on screen and a
 * compact list of what can be acted on, and answers the moves to make, or that the ask is work for the Agent.
 *
 * The regex reader (`parseSteering`) still goes first, for free; this step reads the natural speech it misses ("can
 * we go to the cut, the latest cut", "find the part when he drinks the red vial in the bathroom"). Its moves are the
 * same calls the regex gives, checked by `steer` the same way, so nothing it answers can spend or write outside.
 */

/** The fast reader: gpt-6.1-terra, no reasoning (operator's pick of the 6.1 models, 2026-12-03). On the operator's own words from the live call it read 19 of 19 right in three runs, in about 1.6–1.9 s; gpt-6.1-sol (low at least) 18–19/19, at twice the price; nano read junk. */
export const INTENT_MODEL = 'gpt-6.1-terra';
/** gpt-6.1-terra's price, USD per million tokens (OpenAI pricing, 2026-12-03): input, cached input, output. */
export const INTENT_PRICE = { input: 1, cached: 0.05, output: 5 } as const;
/** The longest list sent: about 10k tokens, so a big board still fits and the call stays a fraction of a cent. */
export const CATALOG_MAX = 40_000;

export type IntentUsage = { input_tokens: number; cached_tokens: number; output_tokens: number };

/** One call's cost: cached input at its own rate, the rest at the input rate. */
export function intentCost(usage: Partial<IntentUsage>): number {
	const input = Math.max(0, usage.input_tokens ?? 0);
	const cached = Math.min(input, Math.max(0, usage.cached_tokens ?? 0));
	return ((input - cached) * INTENT_PRICE.input + cached * INTENT_PRICE.cached + Math.max(0, usage.output_tokens ?? 0) * INTENT_PRICE.output) / 1_000_000;
}

const clip = (text: string, max: number) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };

/**
 * What can be acted on, compactly: the screen, the stages, the scenes, every shot (short code, title, what happens,
 * its tags), the cuts, and the open cut's entries by number.
 */
export function intentCatalog(state: SteerState): string {
	const playback = state.playback;
	const shot = state.shots.find((entry) => entry.card_id === state.shot_id);
	const openCut = state.cuts.find((cut) => cut.cut_id === state.cut_id);
	const screen = [
		`Stage: ${state.stage ? STAGES.find((entry) => entry.id === state.stage)?.label : 'none'}`,
		openCut && state.stage === 'cut' ? `cut open: ${openCut.name}` : '',
		// The step and the open panels (operator, 2026-12-03), so nothing is a move to where they already are.
		state.stage === 'cut' && state.tab ? `step: ${viewsOfStage('cut').find((view) => view.tab === state.tab)?.label ?? state.tab}` : '',
		state.stage === 'cut' ? (state.panels?.score ? 'Score takes open' : 'Score takes closed') : '',
		state.panels?.details ? 'Details open' : '',
		shot && state.viewer ? `shot open in the viewer: ${shortName(shot.code)}${state.take_id ? `, take ${shot.takes.indexOf(state.take_id) + 1}` : ''}` : '',
		playback ? `${playback.surface} ${playback.playing ? 'playing' : 'paused'} at ${clockOf(playback.time_s)} of ${clockOf(playback.length_s)}${playback.looping ? ', looping' : ''}${playback.muted ? ', muted' : ''}` : 'nothing playing',
		playback?.picked?.length ? `${playback.picked.length} entries selected` : '',
		state.undo ? `undo would undo ${state.undo.what}` : '',
		state.editor_copy && state.editor_copy.cut_id === state.cut_id ? `the open cut is the Editor's copy, ${state.editor_copy.edit_pass?.notes ?? 0} notes` : ''
	].filter(Boolean).join('; ');
	const latest = latestCut(state.cuts);
	const entries = playback?.entries ?? [];
	const codeOf = new Map(state.shots.map((entry) => [entry.card_id, shortName(entry.code)]));
	return [
		`Project ${state.where}. ${screen}.`,
		`Stages: ${STAGES.map((stage) => stage.label).join(', ')}.`,
		state.scenes.length ? `Scenes:\n${state.scenes.map((scene) => `${scene.code} ${clip(scene.title, 60)}`).join('\n')}` : 'Scenes: none coded.',
		state.shots.length
			? `Shots (code | title | what happens | tags | scene):\n${state.shots.map((entry) => [shortName(entry.code), clip(entry.title, 50), clip(entry.beat, 110), clip(entry.tags, 70), clip(entry.scene, 40)].join(' | ')).join('\n')}`
			: 'Shots: none yet.',
		state.cuts.length ? `Cuts: ${state.cuts.map((cut) => `${cut.name}${cut === latest ? ' (latest)' : ''}`).join(', ')}.` : 'Cuts: none.',
		entries.length ? `The open ${playback?.surface}'s entries (number shot):\n${entries.map((entry, i) => `${i + 1} ${codeOf.get(entry.card_id) ?? '?'}`).join(', ')}` : ''
	].filter(Boolean).join('\n\n').slice(0, CATALOG_MAX);
}

/** What the model is told. The moves come from the same list the voice's instructions name. */
export function intentSystem(): string {
	return [
		'You turn a film director\'s spoken words into moves in their editing app, or hand them to the Agent (the studio\'s writer and editor). Answer JSON only.',
		`The moves:\n${steeringBrief()}`,
		'Arguments: open_shot, open_scene and select_take take the code; go_to_stage the stage (${STAGES.map((stage) => stage.id).join(', ')}); select_take the take ("2" or "last"); seek to_s (seconds from the start) or by_s (seconds, negative goes back); select_entries from and to (entry numbers); loop and mute on (true turns it on: mute on silences, mute off brings the sound back); find_shot query (their words for the shot) and codes (the one code from the list that best fits, two only if torn between them, none if nothing fits); put_marker kind (note, change, technical or continuity: a bad render, morphing or artifacts is technical, a prop, wardrobe or screen direction that jumps is continuity) and note (what the marker says, in their words, or null); answer_note action (keep, revert or deny). Leave every other argument null.',
		[
			'Rules:',
			'- The words are transcribed speech, with fillers, repairs and earlier chat. Act on what they ask for now, at the end.',
			'- Use only codes from the list. Never invent a code.',
			'- "Go to the cut" is the Cut stage. "The latest cut", "our newest cut" or "the most recent cut" is latest_cut, which also goes to Cut. "This cut", "to this" or "in the cut" as what they are talking about is not a move.',
			'- Answer only what they ask for, usually one move. Never add moves they did not ask for (no open_details, latest_cut or go_to_stage on the side). A move to where they already are is still that move: the app tells them they are there.',
			'- Cut has four steps, Picture, Editor, Sound and Deliver: go_to_step with step. The music, the score and Suno are on Sound.',
			'- Anything about music, a score, a song, a track, Suno or the score takes is score (moves empty), never go_to_stage. Opening, looking at or asking where the score, Suno or the takes are is score open. Any words on how the music should sound or what is wrong with it ("not trailer enough", "I want it more trailer-like", "I did not like these", "more urgency, a build, hits on the action") is score rewrite, note = all their words about the music, even when they also ask for new takes, more versions or a resubmit: the app rewrites first and asks before Suno. "Change the prompt", "rewrite it" or "resubmit with my notes" with no new words on the sound is score rewrite with note null (the app uses their earlier notes). Asking for new or more takes and saying nothing about the sound is score ask_suno. While Score takes is open, "the first one", "the second one", "that one" and "play it" are score takes: score play. "Play take 2" is score play (against_cut true when with the picture or the cut). Use, pick or bring in take N is score use. The app says any price and waits for their yes.',
			'- "Let\'s do a mix" or "build the mix" is open_build_mix. "What can I say?" or "show me the details" is open_details.',
			'- Entries are the open cut\'s numbered pieces, from 1. "Isolate" or "select" entries is select_entries; "without sound" is mute on.',
			'- "Find the part where…", "the shot where…", "go to when he…" is find_shot, on its own: it already goes to the shot, so never add open_shot after it.',
			'- find_shot codes: only shots whose own title, what happens or tags in the list fit the words. The story can tell you which scene, but a shot whose words don\'t fit is no code: leave codes empty rather than guess, and the app asks.',
			'- Several moves go in the order asked: "isolate entries 4 to 6 and loop it without sound" is select_entries, loop, mute. Add play only when they ask for it to play.',
			'- Real work is for the Agent (agent true, no moves): writing or changing story, scenes or prompts; pitching loglines or ideas; judging whether something works ("let me watch it", "does this sequence work?"); looking at what\'s in a picture ("what\'s in this shot?"); a better cut point; questions about the story, the app or anything else; small talk.',
			'- A move and real work in the same breath goes to the Agent whole (agent true, no moves).',
			'- "Put a marker here", "mark this frame", "flag this: the cup jumps" is put_marker, at the playhead of the open cut.',
			'- On the Editor\'s copy, "keep that", "deny that one", "revert that change", "no, reject it" is answer_note, on the Editor\'s note under the playhead. A question about the Editor\'s notes ("why did you drop 49?") is the Agent\'s.',
			'- When unsure, it goes to the Agent.'
		].join('\n')
	].join('\n\n');
}

const NAMES = STEERING_TOOLS.map((tool) => tool.name) as [SteeringName, ...SteeringName[]];
const nullable = (type: string | string[]) => ({ type: [...(Array.isArray(type) ? type : [type]), 'null'] });

/** The answer's shape, strict: every field present, the ones a move doesn't use null. */
export const INTENT_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['agent', 'moves', 'score'],
	properties: {
		agent: { type: 'boolean' },
		score: {
			type: ['object', 'null'],
			additionalProperties: false,
			required: ['type', 'note', 'take', 'against_cut'],
			properties: {
				type: { type: 'string', enum: ['open', 'rewrite', 'ask_suno', 'play', 'use'] },
				note: nullable('string'),
				take: nullable('integer'),
				against_cut: nullable('boolean')
			}
		},
		moves: {
			type: 'array',
			maxItems: 6,
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['name', 'code', 'stage', 'step', 'take', 'to_s', 'by_s', 'from', 'to', 'on', 'query', 'codes', 'kind', 'note', 'action'],
				properties: {
					name: { type: 'string', enum: NAMES },
					code: nullable('string'),
					stage: { type: ['string', 'null'], enum: [...STAGES.map((stage) => stage.id), null] },
					step: { type: ['string', 'null'], enum: [...STEP_IDS, null] },
					take: nullable('string'),
					to_s: nullable('number'),
					by_s: nullable('number'),
					from: nullable('integer'),
					to: nullable('integer'),
					on: nullable('boolean'),
					query: nullable('string'),
					codes: { type: ['array', 'null'], items: { type: 'string' }, maxItems: 2 },
					kind: { type: ['string', 'null'], enum: [...MARKER_KINDS, null] },
					note: nullable('string'),
					action: { type: ['string', 'null'], enum: ['keep', 'revert', 'deny', null] }
				}
			}
		}
	}
} as const;

const moveSchema = z.object({
	name: z.enum(NAMES),
	code: z.string().nullish(), stage: z.string().nullish(), step: z.string().nullish(), take: z.union([z.string(), z.number()]).nullish(),
	to_s: z.number().nullish(), by_s: z.number().nullish(), from: z.number().nullish(), to: z.number().nullish(),
	on: z.boolean().nullish(), query: z.string().nullish(), codes: z.array(z.string()).nullish(),
	kind: z.enum(MARKER_KINDS).nullish(), note: z.string().nullish(), action: z.enum(['keep', 'revert', 'deny']).nullish()
});
const scoreSchema = z.object({ type: z.enum(['open', 'rewrite', 'ask_suno', 'play', 'use']), note: z.string().nullish(), take: z.number().int().positive().nullish(), against_cut: z.boolean().nullish() });
const answerSchema = z.object({ agent: z.boolean(), moves: z.array(moveSchema).max(6), score: scoreSchema.nullish() });

/** The score move the fast model answered (operator, 2026-12-03), checked: a play or a use needs its take. */
function scoreOf(raw: z.infer<typeof scoreSchema> | null | undefined): ScoreMove | null {
	if (!raw) return null;
	if (raw.type === 'open' || raw.type === 'ask_suno') return { type: raw.type };
	if (raw.type === 'rewrite') return { type: 'rewrite', note: (raw.note ?? '').trim() };
	if (!raw.take) return null;
	return raw.type === 'use' ? { type: 'use', take: raw.take } : { type: 'play', take: raw.take, against_cut: !!raw.against_cut };
}

export type Intent = { agent: true; moves: []; score?: null } | { agent: false; moves: SteeringCall[]; score?: ScoreMove | null };

/** The model's answer as calls, or "the Agent's" when it said so, gave no moves, or answered something unreadable. */
export function intentOf(text: string | null | undefined): Intent {
	const agent: Intent = { agent: true, moves: [] };
	let raw: unknown;
	try { raw = JSON.parse(text ?? ''); } catch { return agent; }
	const answer = answerSchema.safeParse(raw);
	if (!answer.success) return agent;
	// A score move goes to the Score panel (its price and the spoken yes), ahead of anything else the model said.
	const score = scoreOf(answer.data.score);
	if (score) return { agent: false, moves: [], score };
	if (answer.data.agent || !answer.data.moves.length) return agent;
	const moves = answer.data.moves.map(({ name, ...rest }): SteeringCall => {
		const args: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(rest)) if (value !== null && value !== undefined) args[key] = value;
		if (typeof args.take === 'string') args.take = args.take === 'last' ? 'last' : Number(args.take);
		if (Array.isArray(args.codes) && !args.codes.length) delete args.codes;
		// open_details takes `open`; the shared shape calls it `on`.
		if (name === 'open_details' && 'on' in args) { args.open = args.on; delete args.on; }
		return { name, arguments: args };
	});
	return { agent: false, moves };
}
