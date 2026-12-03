import type { InstructionsAppendEvent } from 'openai/resources/live/live';
import type { Project } from './schemas';
import { panelWords, stepLabel, type ScreenState } from './screen-context';
import { STAGES } from './stages';
import { cutsOf } from './cuts';
import { groupsOf } from './groups';
import { shotCode, shortName } from './shot-card';
import { sceneCodeOfGroup } from './story-levels';
import { pickFor, takesFor } from './takes';
import { programElapsed } from '../media/speed-curve';

/**
 * Live chat 13 (#101 / V1S-578): the voice follows the screen during a call. GPT-Live's instructions are fixed when
 * the session opens, so on the operator's first call the voice only ever knew "Shots, nothing selected". Now, when the
 * stage, the selection, the take or the playhead settles, the app adds one short line to the session with
 * `session.instructions.append` (session-wide, `delegation_id: null`). The prompt says the newest "On screen now"
 * line is what's on screen. Lines are kept short: appended instructions stay in the session for the whole call.
 */

/** How long the screen has to stay still before its line is sent. */
export const SETTLE_MS = 1000;
/** A line is cut to this; the event takes up to 500 tokens, but every line stays in the session. */
export const LINE_MAX = 240;

const clock = (seconds: number) => {
	const whole = Math.max(0, Math.round(seconds));
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/** The take as the operator sees it: "take 2 of 4, the pick". */
function takeWords(project: Project, takeId: string): { card_id: string; words: string } | null {
	const take = project.production.assets.find((asset) => asset.asset_id === takeId);
	if (!take || take.kind === 'audio') return null;
	const card = project.production.cards.find((entry) => entry.card_id === take.card_id);
	if (!card) return null;
	const takes = takesFor(project.production, card.card_id, true);
	const n = takes.findIndex((entry) => entry.asset_id === takeId) + 1;
	const marks = [pickFor(project.production, card)?.asset_id === takeId ? 'the pick' : null, take.rejected ? 'rejected' : null, take.kind === 'image' ? 'a still' : null].filter(Boolean);
	return { card_id: card.card_id, words: `take ${n} of ${takes.length}${marks.length ? `, ${marks.join(', ')}` : ''}` };
}

/**
 * One line saying what's on screen, or null with no project screen. `take_time_s` is the viewer's playhead in the
 * take on screen; the cut's playhead is in `cut.time_s`.
 */
export function screenLine(project: Project, state: ScreenState | null): string | null {
	if (!state?.stage) return null;
	const parts: string[] = [STAGES.find((entry) => entry.id === state.stage)?.label ?? state.stage];
	// #159: Cut's step and the open panels first, so "here" and "this" resolve and a long line never cuts them off.
	if (state.stage === 'cut' && state.step) parts.push(`${stepLabel(state.step)} step`);
	for (const panel of panelWords(state)) parts.push(`${panel} open`);
	const cardOf = (id: string | null | undefined) => (id ? project.production.cards.find((entry) => entry.card_id === id) ?? null : null);

	if (state.stage === 'cut' && state.cut) {
		const cut = cutsOf(project.production).find((entry) => entry.cut_id === state.cut!.cut_id);
		if (cut) {
			const version = state.cut.version ?? cut.version;
			const entries = version === cut.version ? cut.entries : cut.versions?.find((entry) => entry.version === version)?.entries ?? cut.entries;
			parts.push(`cut "${cut.name}" v${version} at ${clock(state.cut.time_s)}`);
			let start = 0;
			for (const [index, entry] of entries.entries()) {
				const end = start + programElapsed(entry.speed, entry.out_s - entry.in_s);
				if (state.cut.time_s < end || index === entries.length - 1) {
					const card = cardOf(entry.card_id);
					if (card) parts.push(`in ${shortName(shotCode(project, card))} "${card.title}", shot ${index + 1} of ${entries.length}`);
					break;
				}
				start = end;
			}
		}
	} else {
		const card = cardOf(state.shot_id);
		const group = state.scene_id ? groupsOf(project.production).find((entry) => entry.group_id === state.scene_id) : null;
		if (group) {
			const code = sceneCodeOfGroup(project, group.group_id);
			parts.push(`scene ${code ? `${code} ` : ''}"${group.name}"`);
		}
		if (card) parts.push(`${shortName(shotCode(project, card))} "${card.title}"`);
		const take = state.take_id ? takeWords(project, state.take_id) : null;
		if (take && (!card || take.card_id === card.card_id)) {
			parts.push(`${take.words}${typeof state.take_time_s === 'number' ? ` at ${clock(state.take_time_s)}` : ''}`);
		} else if (card) {
			// No take open: which one is the pick (a click on the takes under the grid sets it).
			const takes = takesFor(project.production, card.card_id, true);
			const pick = pickFor(project.production, card);
			parts.push(!takes.length ? 'no takes yet' : pick ? `the pick is take ${takes.findIndex((entry) => entry.asset_id === pick.asset_id) + 1} of ${takes.length}` : `${takes.length} ${takes.length === 1 ? 'take' : 'takes'}, no pick`);
		}
		if (!card && !group) parts.push('nothing selected');
	}
	const line = `On screen now: ${parts.join(', ')}.`;
	return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;
}

/** What the follower remembers between ticks. */
export type FollowState = { sent: string | null; line: string | null; since: number };

export const followStart = (sent: string | null, now: number): FollowState => ({ sent, line: sent, since: now });

/**
 * One tick of the follower: the newest line goes out once it has held still for `SETTLE_MS` and nothing plays.
 * A line already sent isn't sent again; one superseded before it settled is never sent.
 */
export function followScreen(state: FollowState, input: { line: string | null; playing: boolean; now: number }): { state: FollowState; send: string | null } {
	const changed = input.line !== state.line;
	const next: FollowState = { ...state, line: input.line, since: changed || input.playing ? input.now : state.since };
	if (input.playing || !input.line || input.line === state.sent || input.now - next.since < SETTLE_MS) return { state: next, send: null };
	return { state: { ...next, sent: input.line }, send: input.line };
}

/** The event that carries a line: session-wide context, not tied to a delegation. */
export const screenAppend = (line: string, eventId: string): InstructionsAppendEvent => ({ type: 'session.instructions.append', event_id: eventId, delegation_id: null, content: line });
