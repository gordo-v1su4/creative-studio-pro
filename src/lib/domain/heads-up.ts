import type { Cut, Project, ScoreRequest } from './schemas';
import type { WorkspaceTab } from './stages';
import { cutLength, cutsOf } from './cuts';
import { isEditorCopy } from './editor-notes';
import { renderState } from './render-queue';
import { shotCode, shortName } from './shot-card';

/**
 * Heads-up (#145 / V1S-615; CONTEXT.md, spec `agent-heads-up-and-score-by-voice.md`): something the Agent wants to tell
 * the operator without being asked. Fixed rules here decide when one is due, from the project alone; nothing is stored
 * in the project. A heads-up whose reason is gone is simply no longer produced, so it drops away by itself. It only
 * suggests: its action opens a place in the app, and anything that spends or writes still waits for the operator's yes
 * there.
 *
 * The first rules: score takes came back; a cut was locked with no score; a job the operator asked for finished (an
 * Editor pass, a render, a mix); a length looks off (the cut against the episode's target, a score take against its cut).
 */

/** How much the Agent speaks up (Q20): On, Quiet (heads-ups collect on the mark), Only when I ask (none at all). */
export type TalkLevel = 'on' | 'quiet' | 'ask';
export const TALK_LEVELS: { level: TalkLevel; label: string; hint: string }[] = [
	{ level: 'on', label: 'On', hint: 'Heads-ups show by the Agent, and are spoken when live chat is on' },
	{ level: 'quiet', label: 'Quiet', hint: 'Heads-ups collect on the mark: no line, no shimmer, no voice' },
	{ level: 'ask', label: 'Only when I ask', hint: 'No heads-ups: the Agent answers only when spoken to' }
];
export const isTalkLevel = (value: unknown): value is TalkLevel => value === 'on' || value === 'quiet' || value === 'ask';

export type HeadsUpKind = 'score_takes' | 'locked_no_score' | 'edit_pass_done' | 'render_done' | 'mix_done' | 'cut_length' | 'take_length';

/** Where the action takes the operator. Opening never spends or writes. */
export type HeadsUpMove =
	/** The cut's Sound step with the Score panel open. */
	| { type: 'score'; cut_id: string; version: number | null }
	/** The cut on a Cut step. */
	| { type: 'cut'; cut_id: string; version: number | null; tab: Extract<WorkspaceTab, 'cuts' | 'sound'> }
	/** The shot in the viewer. */
	| { type: 'shot'; card_id: string };

export type HeadsUp = {
	/** Stable for one reason: a new reason (another request, another version) is a new heads-up. */
	id: string;
	kind: HeadsUpKind;
	/** The short line by "Agent" in the bar and the chat message. */
	line: string;
	action: { label: string; move: HeadsUpMove };
	/** When its reason arose (RFC3339), newest first in lists. */
	at: string;
	/** The screen that answers it: the operator looking at the thing is having done it. */
	answered_by?: { cut_id?: string; card_id?: string; tab?: WorkspaceTab };
};

/** What the rules read besides the project. */
export type HeadsUpClock = {
	now: number;
	/** When this app session started watching (ms): a job counts as just finished only after it. */
	since: number;
};

/** A condition (takes waiting, a locked cut with no score, a length) is worth saying only while this fresh. */
export const FRESH_MS = 48 * 60 * 60 * 1000;
/** The cut against the episode's target: off when it misses by more than this share. */
export const TARGET_SLACK = 0.15;
/** A score take against its cut: off when it differs by more than this many seconds. */
export const TAKE_SLACK_S = 1;

const ms = (at: string | undefined) => (at ? Date.parse(at) : Number.NaN);
const fresh = (at: string | undefined, clock: HeadsUpClock) => clock.now - ms(at) <= FRESH_MS;
const after = (at: string | undefined, clock: HeadsUpClock) => ms(at) > clock.since;
const clockOf = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;
const secs = (seconds: number) => `${(Math.round(seconds * 10) / 10).toFixed(1)} s`;

/** The score takes stored and playable, numbered as the Score panel numbers them (1-based, in request order). */
function readyTakes(request: ScoreRequest) {
	return request.takes.map((take, index) => ({ take, n: index + 1 })).filter(({ take }) => take.status === 'ready' && take.music);
}

/** True once one of the request's takes is the project's score or a cut's music. */
function takeUsed(project: Project, request: ScoreRequest): boolean {
	const urls = new Set(request.takes.flatMap((take) => (take.music ? [take.music.url] : [])));
	return (!!project.production.score && urls.has(project.production.score.url)) || cutsOf(project.production).some((cut) => !!cut.music && urls.has(cut.music.url));
}

/** Cuts the operator works on (an Editor's copy is the Editor's). */
const ownCuts = (project: Project) => cutsOf(project.production).filter((cut) => !isEditorCopy(cut));

function scoreTakes(project: Project, clock: HeadsUpClock): HeadsUp[] {
	const request = project.production.score_request;
	if (!request || request.status === 'making' || !fresh(request.sent_at, clock)) return [];
	if (request.takes.some((take) => take.status === 'making')) return [];
	const ready = readyTakes(request);
	if (!ready.length || takeUsed(project, request)) return [];
	const both = ready.length === 2 && request.takes.length === 2;
	return [{
		id: `score_takes:${request.request_id}`,
		kind: 'score_takes',
		line: both ? 'Both score takes are ready' : ready.length === 1 ? `Score take ${ready[0].n} is ready` : `${ready.length} score takes are ready`,
		action: { label: ready.length === 1 ? 'Hear it' : 'Hear them', move: { type: 'score', cut_id: request.cut_id, version: null } },
		at: request.sent_at
	}];
}

function lockedNoScore(project: Project, clock: HeadsUpClock): HeadsUp[] {
	const asked = new Set([project.production.score_request?.cut_id].filter(Boolean));
	return ownCuts(project)
		.filter((cut) => cut.locked && !cut.music && !asked.has(cut.cut_id) && fresh(cut.locked_at, clock))
		.map((cut) => ({
			id: `locked_no_score:${cut.cut_id}:${cut.version}`,
			kind: 'locked_no_score' as const,
			line: `${cut.name} v${cut.version} is locked with no score. Want me to write one?`,
			action: { label: 'Write a score', move: { type: 'score' as const, cut_id: cut.cut_id, version: cut.version } },
			at: cut.locked_at!
		}));
}

function editPasses(project: Project, clock: HeadsUpClock): HeadsUp[] {
	const cuts = cutsOf(project.production);
	return cuts.filter((cut) => isEditorCopy(cut) && !!cut.edit_pass && after(cut.created_at, clock)).map((cut) => {
		const source = cuts.find((other) => other.cut_id === cut.copied_from?.cut_id);
		return {
			id: `edit_pass:${cut.cut_id}`,
			kind: 'edit_pass_done' as const,
			line: `The Editor's copy${source ? ` of ${source.name} v${cut.copied_from!.version}` : ''} is ready`,
			action: { label: 'Open it', move: { type: 'cut' as const, cut_id: cut.cut_id, version: null, tab: 'cuts' as const } },
			at: cut.created_at,
			answered_by: { cut_id: cut.cut_id }
		};
	});
}

function renders(project: Project, clock: HeadsUpClock): HeadsUp[] {
	const cards = new Map(project.production.cards.map((card) => [card.card_id, card]));
	return (project.production.generations ?? []).flatMap((render) => {
		const state = renderState(render);
		const card = cards.get(render.card_id);
		if ((state !== 'done' && state !== 'failed') || !card || !after(render.settled_at, clock)) return [];
		const short = shortName(shotCode(project, card));
		// A project without Review Room codes numbers its shots ("01"): said as "Shot 01".
		const code = /^\d+$/.test(short) ? `Shot ${short}` : short;
		return [{
			id: `render:${render.request_id}`,
			kind: 'render_done' as const,
			line: state === 'done' ? `${code}'s new take is in` : `${code}'s render failed`,
			action: { label: 'Show it', move: { type: 'shot' as const, card_id: card.card_id } },
			at: render.settled_at!,
			answered_by: { card_id: card.card_id }
		}];
	});
}

function mixes(project: Project, clock: HeadsUpClock): HeadsUp[] {
	return ownCuts(project).flatMap((cut) => (cut.versions ?? []).flatMap((version) => {
		const mix = version.sound?.mix;
		if (!mix || !after(mix.built_at, clock)) return [];
		return [{
			id: `mix:${cut.cut_id}:${version.version}:${mix.built_at}`,
			kind: 'mix_done' as const,
			line: `The mix of ${cut.name} v${version.version} is built`,
			action: { label: 'Hear it', move: { type: 'cut' as const, cut_id: cut.cut_id, version: version.version, tab: 'sound' as const } },
			at: mix.built_at,
			answered_by: { cut_id: cut.cut_id, tab: 'sound' as const }
		}];
	}));
}

/** The episode's own target (V1S-277). A trailer, or an episode on its series' format, has none here. */
function cutAgainstTarget(project: Project, clock: HeadsUpClock): HeadsUp[] {
	const minutes = project.series?.target_min;
	if (!minutes) return [];
	const target = minutes * 60;
	const latest = ownCuts(project).filter((cut) => cut.locked && fresh(cut.locked_at, clock)).sort((a, b) => ms(b.locked_at) - ms(a.locked_at))[0];
	if (!latest) return [];
	const length = cutLength(latest);
	if (Math.abs(length - target) / target <= TARGET_SLACK) return [];
	return [{
		id: `cut_length:${latest.cut_id}:${latest.version}`,
		kind: 'cut_length',
		line: `${latest.name} v${latest.version} runs ${clockOf(length)}, ${length > target ? 'well over' : 'well under'} the ${minutes} min target`,
		action: { label: 'Open the cut', move: { type: 'cut', cut_id: latest.cut_id, version: latest.version, tab: 'cuts' } },
		at: latest.locked_at!
	}];
}

function takeAgainstCut(project: Project, clock: HeadsUpClock): HeadsUp[] {
	const request = project.production.score_request;
	if (!request || !fresh(request.sent_at, clock)) return [];
	const cut: Cut | undefined = cutsOf(project.production).find((each) => each.cut_id === request.cut_id);
	if (!cut) return [];
	const length = cutLength(cut);
	const off = readyTakes(request).map(({ take, n }) => ({ n, by: take.music!.duration_s - length })).filter(({ by }) => Math.abs(by) > TAKE_SLACK_S);
	if (!off.length) return [];
	const one = off.length === 1 ? off[0] : null;
	const line = one
		? `Score take ${one.n} runs ${secs(Math.abs(one.by))} ${one.by > 0 ? 'past' : 'short of'} ${cut.name}`
		: `${off.length === 2 ? 'Both score takes' : `${off.length} score takes`} differ from ${cut.name}'s length (${off.map(({ n, by }) => `${n}: ${by > 0 ? '+' : '−'}${secs(Math.abs(by))}`).join(', ')})`;
	return [{
		id: `take_length:${request.request_id}:${Math.round(length * 10)}`,
		kind: 'take_length',
		line,
		action: { label: one ? 'Hear it' : 'Hear them', move: { type: 'score', cut_id: cut.cut_id, version: null } },
		at: request.sent_at
	}];
}

/** Every heads-up the project gives now, newest first. Pure: the same project and clock give the same list. */
export function headsUpsFor(project: Project | null, clock: HeadsUpClock): HeadsUp[] {
	if (!project) return [];
	return [
		...scoreTakes(project, clock),
		...lockedNoScore(project, clock),
		...editPasses(project, clock),
		...renders(project, clock),
		...mixes(project, clock),
		...cutAgainstTarget(project, clock),
		...takeAgainstCut(project, clock)
	].sort((a, b) => ms(b.at) - ms(a.at));
}

/** What the operator has said to heads-ups: × (or acted) by id, and "I'll do it" by kind for the session. */
export type HeadsUpAnswers = { dismissed: ReadonlySet<string>; declined: ReadonlySet<HeadsUpKind> };

/** The heads-ups still waiting at this level. Only when I ask: none. */
export function waiting(all: HeadsUp[], level: TalkLevel, answers: HeadsUpAnswers): HeadsUp[] {
	if (level === 'ask') return [];
	return all.filter((item) => !answers.dismissed.has(item.id) && !answers.declined.has(item.kind));
}

/** What is on screen, for `answeredOnScreen`. */
export type HeadsUpScreen = { tab: WorkspaceTab | null; cut_id: string | null; card_id: string | null };

/** True when the operator is looking at what the heads-up is about (the new take, the Editor's copy, the mix). */
export function answeredOnScreen(item: HeadsUp, screen: HeadsUpScreen): boolean {
	const by = item.answered_by;
	if (!by) return false;
	if (by.card_id) return screen.card_id === by.card_id;
	if (by.cut_id && screen.cut_id !== by.cut_id) return false;
	if (by.tab && screen.tab !== by.tab) return false;
	return !!by.cut_id && (screen.tab === 'cuts' || screen.tab === 'editor' || screen.tab === 'sound' || screen.tab === 'deliver');
}

/**
 * The Agent bar while heads-ups wait. `mark`: lit. `count`: how many (Quiet shows it on the mark). `line`: the words by
 * "Agent" (On only, for the ones not yet seen). `choices`: the one heads-up whose action, I'll do it and × sit on the
 * bar line. `shimmer`: "Agent" sweeps once (On only).
 */
export type HeadsUpBar = { mark: boolean; count: number; line: string | null; choices: HeadsUp | null; shimmer: boolean };

export function headsUpBar(items: HeadsUp[], level: TalkLevel, seen: ReadonlySet<string>): HeadsUpBar {
	const unseen = items.filter((item) => !seen.has(item.id));
	if (level === 'ask' || !items.length) return { mark: false, count: 0, line: null, choices: null, shimmer: false };
	if (level === 'quiet') return { mark: true, count: items.length, line: null, choices: null, shimmer: false };
	if (!unseen.length) return { mark: true, count: items.length, line: null, choices: null, shimmer: false };
	if (unseen.length === 1) return { mark: true, count: items.length, line: unseen[0].line, choices: unseen[0], shimmer: true };
	return { mark: true, count: items.length, line: `${unseen.length} heads-ups`, choices: null, shimmer: true };
}

/** The voice says a heads-up only when On, live chat is on, nothing plays or records, and nobody is talking. */
export function canSpeak(level: TalkLevel, state: { live: boolean; playing: boolean; recording?: boolean; quiet_ms: number }): boolean {
	return level === 'on' && state.live && !state.playing && !state.recording && state.quiet_ms >= SPEAK_AFTER_QUIET_MS;
}
/** The quiet a heads-up waits for in a call: the operator has stopped talking and the voice has finished. */
export const SPEAK_AFTER_QUIET_MS = 3000;

/** What the voice is told: the rule's line, said in its own words, as an offer it doesn't act on. */
export function headsUpCommentary(item: HeadsUp): string {
	// Revising by voice (#159): once the takes are heard, the voice asks how they feel; a complaint is a free rewrite.
	if (item.kind === 'score_takes') return `A heads-up from the app (not something the operator asked): "${item.line}". At this quiet moment, tell the operator in one short sentence of your own and offer to play them. Once they have heard them, ask how they feel. If something is off ("not trailer enough"), hand their words over: the app has GHOSTSUNO rewrite Suno's styles and lyrics for free. Then say the change in a sentence, and only then the price question the app gives you. Do nothing about it unless they say yes; nothing goes to Suno without their yes after the price.`;
	return `A heads-up from the app (not something the operator asked): "${item.line}". At this quiet moment, tell the operator in one short sentence of your own and offer "${item.action.label.toLowerCase()}". Do nothing about it unless they say yes; anything that spends or changes real data still needs their yes on screen.`;
}

/** The spoken level moves ("be quiet", "only when I ask", "speak up"), or null when the words are not one. */
export function talkLevelSaid(text: string): TalkLevel | null {
	const said = text.toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:ok(?:ay)? |hey |agent |please )+/, '').replace(/ please$/, '');
	if (/^(?:(?:only|just) (?:speak |talk )?when i ask(?: you)?|(?:don't|do not) (?:speak|talk)(?: up)? (?:unless|until) (?:i ask|asked)|only when asked|no (?:more )?heads ?ups)$/.test(said)) return 'ask';
	if (/^(?:be quiet|(?:keep|stay|go) quiet|quiet(?: (?:down|mode|please))?|hush|shh+|shush|less talking|stop talking|keep it down)$/.test(said)) return 'quiet';
	if (/^(?:speak up|you can (?:speak|talk)(?: up)?(?: again)?|talk to me|heads ?ups on|(?:turn )?heads ?ups (?:back )?on|tell me (?:things|when something happens))$/.test(said)) return 'on';
	return null;
}

/** What the app says back once the level is set. */
export function talkLevelSay(level: TalkLevel): string {
	return level === 'on' ? "Heads-ups are on: I'll speak up when something's worth knowing."
		: level === 'quiet' ? "Quiet: I'll keep heads-ups on my mark and won't say them."
			: "Only when you ask: no heads-ups from me.";
}

/** The talk level as one of the voice's moves, listed with the others (`{{steering}}` in `prompts/live-chat.md`). */
/** The talk level's name among the voice's moves (the app map's `move:talk_level`). */
export const TALK_LEVEL_MOVE = 'talk_level';

export const TALK_LEVEL_BRIEF = '- talk level: How much you speak up with heads-ups, as the operator says it: "be quiet" (they collect on the mark, unspoken), "only when I ask" (none at all), or "speak up" (on). Hand it over like any move.';
