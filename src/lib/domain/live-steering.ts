import type { FunctionTool } from 'openai/resources/live/live';
import type { Project } from './schemas';
import { STAGES, viewsOfStage, type StageId, type WorkspaceTab } from './stages';
import { groupsOf } from './groups';
import { shotCode, shortName } from './shot-card';
import { projectCodes, sceneCodeOfGroup } from './story-levels';
import { pickFor, takesFor } from './takes';
import { cutsOf } from './cuts';
import { frameAt, markerSeconds } from './markers';
import { MARKER_KINDS, type Cut, type MarkerKind } from './schemas';
import { editorNotesOf, isEditorCopy, noteAt, type NoteAction } from './editor-notes';

/**
 * Live chat 8 (#95 / V1S-573, ADR 0014): the voice steers the app. Play, pause, seek, go to a stage, open a shot or
 * scene by its code, select a take, mark a pick, and undo the last of these. Nothing here spends or writes outside
 * the app: a pick on a take stored in Review Room is refused (setting it would set Review Room's current version).
 *
 * How a move reaches the app: `gpt-live-1.1` takes no function tools of its own (the `openai` SDK's Live types give
 * tools only to the Responses and Decisions backends, which would run the move on an OpenAI model and bill it). So
 * the voice hands a move over the same way it hands work to the Agent, with client delegation, and the app reads the
 * operator's words into one of the calls below (`parseSteering`) before anything goes to the Agent. The calls are
 * kept in OpenAI's function-tool shape, and their list is what the voice's instructions name as its moves.
 *
 * `steer` is pure: a call and the app state give an action (and the actions that undo it), or a reason it can't
 * ("I can't find DRP_0041 in TR130"). The client applies the action (ui/live-steering).
 */

export type SteeringName = 'play' | 'pause' | 'seek' | 'go_to_stage' | 'open_shot' | 'open_scene' | 'select_take' | 'next_take' | 'previous_take' | 'next_shot' | 'previous_shot' | 'mark_pick' | 'find_shot' | 'select_entries' | 'loop' | 'mute' | 'latest_cut' | 'put_marker' | 'answer_note' | 'go_to_step' | 'open_score' | 'open_build_mix' | 'open_details' | 'undo';
export type SteeringCall = { name: SteeringName; arguments: Record<string, unknown> };

const stageEnum = STAGES.map((stage) => stage.id);
/** Cut's steps (#159): Picture, Editor, Sound, Deliver, in the Cut button's menu. */
const CUT_STEPS = viewsOfStage('cut');
const stepEnum = CUT_STEPS.map((view) => view.label.toLowerCase());
/** What the voice asks once Build mix is on screen (#159); the spoken yes builds it (ui/cut/score-voice). */
export const BUILD_MIX_QUESTION = 'Want me to build it?';
/** The panels a move opens: Score takes and Build mix on Sound, and Details on the right. */
export type SteerPanel = 'score' | 'build_mix' | 'details';

/** The voice's only moves. Each can be undone, and none spends or writes outside the app. */
export const STEERING_TOOLS: (FunctionTool & { name: SteeringName })[] = [
	{ type: 'function', name: 'play', description: 'Play the cut, selection or take on screen.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
	{ type: 'function', name: 'pause', description: 'Pause what is playing.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
	{ type: 'function', name: 'seek', description: 'Move the playhead: to a time, or back or forward a number of seconds.', parameters: { type: 'object', properties: { to_s: { type: 'number', description: 'Seconds from the start' }, by_s: { type: 'number', description: 'Seconds to move; negative goes back' } }, additionalProperties: false } },
	{ type: 'function', name: 'go_to_stage', description: 'Go to a stage: Story, Prep, Shots or Cut.', parameters: { type: 'object', properties: { stage: { type: 'string', enum: stageEnum } }, required: ['stage'], additionalProperties: false } },
	{ type: 'function', name: 'open_shot', description: 'Open a shot in the viewer by its code, such as DRP_0040.', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'], additionalProperties: false } },
	{ type: 'function', name: 'open_scene', description: 'Open a scene on the Shots canvas by its code or title, such as DRP or "PACK" for PCK.', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'], additionalProperties: false } },
	{ type: 'function', name: 'select_take', description: 'Show a take of the open shot (or of the shot named) by its number, or the last.', parameters: { type: 'object', properties: { take: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'string', enum: ['last'] }] }, code: { type: 'string' } }, required: ['take'], additionalProperties: false } },
	{ type: 'function', name: 'next_take', description: 'Show the next take of the open shot.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
	{ type: 'function', name: 'previous_take', description: 'Show the previous take of the open shot.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
	{ type: 'function', name: 'next_shot', description: 'Open the next shot on the board.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
	{ type: 'function', name: 'previous_shot', description: 'Open the previous shot on the board.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
	{ type: 'function', name: 'mark_pick', description: 'Make the take on screen (or take N of the open shot) the pick for its shot.', parameters: { type: 'object', properties: { take: { type: 'integer', minimum: 1 } }, additionalProperties: false } },
	{ type: 'function', name: 'find_shot', description: 'Find a shot by what is in it ("the bathroom shot where he drinks the red vial"): in the open cut it goes to that entry, else it opens the shot.', parameters: { type: 'object', properties: { query: { type: 'string' }, codes: { type: 'array', items: { type: 'string' }, maxItems: 2 } }, required: ['query'], additionalProperties: false } },
	{ type: 'function', name: 'select_entries', description: 'Select a run of the open cut\'s entries by their numbers, such as entries 47 to 51.', parameters: { type: 'object', properties: { from: { type: 'integer', minimum: 1 }, to: { type: 'integer', minimum: 1 } }, required: ['from', 'to'], additionalProperties: false } },
	{ type: 'function', name: 'loop', description: 'Loop the selected entries (or the entry under the playhead), or stop looping.', parameters: { type: 'object', properties: { on: { type: 'boolean' } }, additionalProperties: false } },
	{ type: 'function', name: 'mute', description: 'Mute the playback, or unmute it.', parameters: { type: 'object', properties: { on: { type: 'boolean' } }, additionalProperties: false } },
	{ type: 'function', name: 'latest_cut', description: 'Open the latest cut on the Cut stage.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
	{ type: 'function', name: 'put_marker', description: 'Put a marker on the open cut at the playhead, with its kind (note, change, technical or continuity) and what it says.', parameters: { type: 'object', properties: { kind: { type: 'string', enum: [...MARKER_KINDS] }, note: { type: 'string' } }, additionalProperties: false } },
	{ type: 'function', name: 'answer_note', description: 'Answer the Editor\'s note under the playhead, on the Editor\'s copy: keep it (its change goes into the operator\'s cut), revert its change in the copy, or deny it.', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['keep', 'revert', 'deny'] } }, required: ['action'], additionalProperties: false } },
	{ type: 'function', name: 'go_to_step', description: 'Go to a step of the Cut stage: Picture, Editor, Sound or Deliver.', parameters: { type: 'object', properties: { step: { type: 'string', enum: stepEnum } }, required: ['step'], additionalProperties: false } },
	{ type: 'function', name: 'open_score', description: 'Open Score takes (the score from Suno), on Cut, Sound: from anywhere, it goes to Sound first.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
	{ type: 'function', name: 'open_build_mix', description: 'Go to Build mix on Cut, Sound (the lanes mixed into one file), ready to build; it builds only on a yes.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
	{ type: 'function', name: 'open_details', description: 'Open Details, the column on the right with what is selected and what the operator can say; or close it.', parameters: { type: 'object', properties: { open: { type: 'boolean' } }, additionalProperties: false } },
	{ type: 'function', name: 'undo', description: 'Undo the last move.', parameters: { type: 'object', properties: {}, additionalProperties: false } }
];

/** The moves as the voice's instructions list them. */
export function steeringBrief(): string {
	return STEERING_TOOLS.map((tool) => `- ${tool.name.replace(/_/g, ' ')}: ${tool.description}`).join('\n');
}

// --- The app state a move is checked against -------------------------------------------------------------------

/** `beat` (what happens), `scene` (its scene's code and title) and `tags` (the pick's words) are what "find" reads. */
export type SteerShot = { card_id: string; code: string; title: string; takes: string[]; pick_id: string | null; room_takes: string[]; rejected: string[]; beat: string; scene: string; tags: string };
export type SteerScene = { group_id: string; code: string; title: string };
export type SteerCut = { cut_id: string; name: string; created_at: string };
/** One entry of the cut playing, numbered from 1 by its place; `id` is the player's entry id. */
export type SteerEntry = { id: string; card_id: string; start_s: number };
/**
 * What is playing. A cut or selection player also says whether it loops, its entries and the picked ones; any
 * player that has sound says whether it is muted. Absent: that player can't do it.
 */
export type SteerPlayback = {
	surface: 'cut' | 'selection' | 'viewer';
	playing: boolean;
	time_s: number;
	length_s: number;
	looping?: boolean;
	muted?: boolean;
	/** The cut's frame rate, where the player knows it (markers land on its frames). */
	fps?: number;
	entries?: SteerEntry[];
	picked?: string[];
};

/** The inverse of the last move, and what it would undo. */
export type SteerUndo = { actions: SteerAction[]; what: string };

export type SteerState = {
	/** The project as it is named aloud: its code (`TR130`) or its title. */
	where: string;
	stage: StageId | null;
	/** The view on screen (#159: which of Cut's steps), and which panels are open. */
	tab?: WorkspaceTab | null;
	panels?: Partial<Record<SteerPanel, boolean>>;
	shots: SteerShot[];
	scenes: SteerScene[];
	shot_id: string | null;
	scene_id: string | null;
	/** The take on screen (the viewer's), if any. */
	take_id: string | null;
	/** Whether the viewer is open (a take is on screen in it). */
	viewer: boolean;
	playback: SteerPlayback | null;
	undo: SteerUndo | null;
	/** The project's cuts, and the one open on the Cut stage. */
	cuts: SteerCut[];
	cut_id: string | null;
	/** The open cut's version on screen (markers go on it). */
	cut_version?: number | null;
	/** The open cut, when it is an Editor's copy (Editor 10: its notes are answered by voice). */
	editor_copy?: Cut | null;
};

export type SteerAction =
	| { type: 'play' }
	| { type: 'pause' }
	| { type: 'seek'; to_s: number }
	| { type: 'stage'; stage: StageId }
	/** A view of a stage (#159: one of Cut's steps). */
	| { type: 'view'; tab: WorkspaceTab }
	/** Open (or close) a panel: Score takes and Build mix go to Sound first; Details is the column on the right. */
	| { type: 'panel'; panel: SteerPanel; open: boolean }
	/** Open the shot in the viewer; null closes the viewer. */
	| { type: 'shot'; card_id: string | null }
	/** Show the scene's group on the canvas; null shows the whole board. */
	| { type: 'scene'; group_id: string | null }
	/** Show a take of the shot in the viewer; null follows the pick. */
	| { type: 'take'; card_id: string; take_id: string | null }
	| { type: 'pick'; card_id: string; take_id: string }
	/** A video take's own trim on the board (Live chat 13: a better cut point); null is the whole clip. */
	| { type: 'trim'; take_id: string; in_s: number | null; out_s: number | null }
	/** Pick these entries of the cut playing (none: no pick). */
	| { type: 'entries'; ids: string[] }
	| { type: 'loop'; on: boolean }
	| { type: 'mute'; on: boolean }
	/** Open the cut on the Cut stage's Picture step; null leaves the cut as it is. */
	| { type: 'cut'; cut_id: string | null }
	/** A marker on a cut version at a frame (Editor 2), and taking it off again. */
	| { type: 'add_marker'; cut_id: string; version: number; marker_id: string; frame: number; fps: number; kind: MarkerKind; note: string }
	| { type: 'remove_marker'; cut_id: string; marker_id: string }
	/** Keep, revert or deny an Editor's note on its copy, or undo that answer (Editor 8 and 10). */
	| { type: 'note'; cut_id: string; marker_id: string; action: NoteAction };

export type SteerResult =
	| { ok: true; action: SteerAction[]; undo: SteerUndo | null; say: string; undoing?: true }
	| { ok: false; reason: string };

/** The state from the project and what's on screen. Cards in board order; takes numbered as the viewer numbers them. */
export function steerStateOf(
	project: Project,
	screen: { stage: StageId | null; tab?: WorkspaceTab | null; panels?: Partial<Record<SteerPanel, boolean>>; shot_id: string | null; scene_id: string | null; take_id: string | null; viewer: boolean; cut_id?: string | null; cut_version?: number | null },
	playback: SteerPlayback | null,
	undo: SteerUndo | null
): SteerState {
	const { production } = project;
	const groups = groupsOf(production);
	const sceneOf = (groupId: string | undefined) => {
		const group = groups.find((entry) => entry.group_id === groupId);
		if (!group) return '';
		const code = sceneCodeOfGroup(project, group.group_id);
		return code ? `${code} ${group.name}` : group.name;
	};
	const shots = production.cards.toSorted((a, b) => a.order - b.order).map((card) => {
		const takes = takesFor(production, card.card_id, true);
		const pick = pickFor(production, card);
		const tags = pick?.tags;
		return {
			card_id: card.card_id,
			code: shotCode(project, card),
			title: card.title,
			takes: takes.map((take) => take.asset_id),
			pick_id: pick?.asset_id ?? null,
			room_takes: takes.filter((take) => take.review_room).map((take) => take.asset_id),
			rejected: takes.filter((take) => take.rejected).map((take) => take.asset_id),
			beat: card.beat,
			scene: sceneOf(card.group_id),
			tags: tags ? [tags.place, tags.action, tags.subjects.join(', '), tags.caption].filter(Boolean).join('; ') : ''
		};
	});
	const scenes = groups.flatMap((group) => {
		const code = sceneCodeOfGroup(project, group.group_id);
		return code ? [{ group_id: group.group_id, code, title: group.name }] : [];
	});
	const cuts = cutsOf(production).map((cut) => ({ cut_id: cut.cut_id, name: cut.name, created_at: cut.created_at }));
	const { cut_id = null, cut_version = null, ...rest } = screen;
	const open = cut_id ? cutsOf(production).find((cut) => cut.cut_id === cut_id) : undefined;
	const editor_copy = open && isEditorCopy(open) ? open : null;
	return { where: projectCodes(project).project ?? project.title, ...rest, shots, scenes, playback, undo, cuts, cut_id, cut_version, editor_copy };
}

// --- Steering ---------------------------------------------------------------------------------------------------

const refuse = (reason: string): SteerResult => ({ ok: false, reason });
const done = (action: SteerAction[], undo: SteerUndo | null, say: string): SteerResult => ({ ok: true, action, undo, say });

/** `1:05`, `0:42.5`. */
export function clockOf(seconds: number): string {
	const whole = Math.max(0, seconds);
	const m = Math.floor(whole / 60);
	const s = Math.round((whole - m * 60) * 10) / 10;
	return `${m}:${String(Math.floor(s)).padStart(2, '0')}${s % 1 ? `.${Math.round((s % 1) * 10)}` : ''}`;
}

const alnum = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');
/** A code split into its letters and its number: `DRP_0040` → DRP, 40. */
const parts = (text: string) => { const match = /^([A-Z]*)(\d+)$/.exec(alnum(text)); return match ? { letters: match[1], number: Number(match[2]) } : null; };

/** Shots the spoken code names: the whole code or its short form, else the same letters and number ("DRP 40", "shot 40"). */
export function shotsNamed(shots: SteerShot[], spoken: string): SteerShot[] {
	const said = alnum(spoken);
	if (!said) return [];
	const exact = shots.filter((shot) => alnum(shot.code) === said || alnum(shortName(shot.code)) === said);
	if (exact.length) return exact;
	const want = parts(said);
	if (!want) return [];
	return shots.filter((shot) => {
		const have = parts(shortName(shot.code));
		return have !== null && have.number === want.number && (!want.letters || have.letters === want.letters);
	});
}

const VOWELS = /[AEIOUY]/g;
/** Letters in order inside the spoken word, the first one first: PCK in "PACK", "PICK", "PAPCAAPCK". */
const within = (code: string, said: string) => {
	if (!said.startsWith(code[0])) return false;
	let at = 0;
	for (const letter of said) if (letter === code[at]) at += 1;
	return at === code.length;
};

/**
 * Scenes the spoken name means, matched loosely (the call of 2026-11-30: "PACK" and "P C K" for PCK). The first
 * rule that finds any wins: the code itself; the code with its vowels dropped ("PACK" → PCK); the code's letters in
 * order inside the word, starting with its first; a word of the title ("pickup" → "Red and the pickup deadline").
 */
export function scenesNamed(scenes: SteerScene[], spoken: string): SteerScene[] {
	const said = alnum(spoken);
	if (!said) return [];
	const code = (scene: SteerScene) => alnum(scene.code);
	const rules: ((scene: SteerScene) => boolean)[] = [
		(scene) => code(scene) === said,
		(scene) => said.length > 1 && (said[0] + said.slice(1).replace(VOWELS, '')) === code(scene).replace(/(.)\1+/g, '$1'),
		(scene) => said.length >= code(scene).length && said.length <= code(scene).length * 3 && within(code(scene), said),
		(scene) => said.length >= 4 && scene.title.toUpperCase().split(/[^A-Z0-9]+/).some((word) => word === said || (word.length >= 5 && word.startsWith(said)))
	];
	for (const rule of rules) {
		const found = scenes.filter(rule);
		if (found.length) return found;
	}
	return [];
}

/** The code closest to what was said, for "the nearest is …". */
function nearest(codes: string[], spoken: string): string | null {
	const said = alnum(spoken);
	let best: { code: string; cost: number } | null = null;
	for (const code of codes) {
		const cost = distance(alnum(shortName(code)), said);
		if (!best || cost < best.cost) best = { code, cost };
	}
	return best && best.cost <= Math.max(2, Math.ceil(said.length / 3)) ? shortName(best.code) : null;
}

function distance(a: string, b: string): number {
	const row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		let previous = row[0];
		row[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const kept = row[j];
			row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
			previous = kept;
		}
	}
	return row[b.length];
}

const stageLabel = (stage: StageId) => STAGES.find((entry) => entry.id === stage)!.label;

/** Back to the view (or else the stage) on screen before a move. */
function backView(state: SteerState, what: string): SteerUndo | null {
	if (state.tab) return { actions: [{ type: 'view', tab: state.tab }], what };
	return state.stage ? { actions: [{ type: 'stage', stage: state.stage }], what } : null;
}

/** A move to a Sound panel (Score takes, Build mix): the cut on screen, else the latest; null with no cut at all. */
function soundPanel(state: SteerState, panel: 'score' | 'build_mix', what: string): { action: SteerAction[]; undo: SteerUndo | null } | null {
	const cutId = state.cut_id ?? latestCut(state.cuts)?.cut_id ?? null;
	if (!cutId) return null;
	const action: SteerAction[] = [...(state.cut_id ? [] : [{ type: 'cut', cut_id: cutId } as SteerAction]), { type: 'panel', panel, open: true }];
	// Undo goes back to where they were; on Sound already, the panel stays (closing it is a click away).
	return { action, undo: state.stage === 'cut' && state.tab === 'sound' ? null : backView(state, what) };
}
const short = (shot: SteerShot) => shortName(shot.code);

/** Where the screen goes back to when a move is undone: the shot that was open (or none), and the stage it was on. */
function backTo(state: SteerState, stageToo: boolean): SteerAction[] {
	const back: SteerAction[] = [{ type: 'shot', card_id: state.viewer ? state.shot_id : null }];
	if (stageToo && state.stage) back.push({ type: 'stage', stage: state.stage });
	return back;
}

function findShot(state: SteerState, code: string): { shot: SteerShot } | { reason: string } {
	const named = shotsNamed(state.shots, code);
	if (named.length === 1) return { shot: named[0] };
	if (named.length > 1) return { reason: `${named.length} shots match ${code}: ${named.slice(0, 4).map(short).join(', ')}. Which one?` };
	const close = nearest(state.shots.map((shot) => shot.code), code);
	return { reason: `I can't find ${code} in ${state.where}.${close ? ` The nearest is ${close}.` : ''}` };
}

const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'into', 'when', 'where', 'while', 'he', 'she', 'they', 'it', 'his', 'her', 'their', 'him', 'part', 'bit', 'moment', 'shot', 'scene', 'one', 'that', 'this', 'with', 'from', 'find', 'show', 'me', 'for', 'and', 'is', 'was', 'who', 'what', 'take', 'some', 'there', 'then', 'up', 'out', 'by', 'as', 'its', 'about']);
/** "drinks", "drinking", "drank" → "drink"-ish: plural and tense endings off, so a spoken word meets the written one. */
const stem = (word: string) => (word.length > 4 ? word.replace(/(?:ing|ed|es|s)$/, '') : word);
const wordsOf = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((word) => word.length > 1 && !STOP_WORDS.has(word)).map(stem);

/**
 * Shots whose words meet what was said ("the bathroom shot where he drinks the red vial"), best first: its title
 * counts most, then what happens in it and the pick's tags, then its scene. Only shots that meet at least two words
 * (or the one word said) are kept; the rest are left out.
 */
function rankLike(shots: SteerShot[], query: string): { shot: SteerShot; score: number }[] {
	const asked = [...new Set(wordsOf(query))];
	if (!asked.length) return [];
	const meets = (field: string) => { const have = new Set(wordsOf(field)); return asked.filter((word) => have.has(word)).length; };
	const need = Math.min(2, asked.length);
	return shots.flatMap((shot) => {
		const hits = meets(`${shot.title} ${shot.beat} ${shot.tags} ${shot.scene}`);
		return hits >= need ? [{ shot, score: meets(shot.title) * 3 + meets(shot.beat) * 2 + meets(shot.tags) * 2 + meets(shot.scene) + hits }] : [];
	}).sort((a, b) => b.score - a.score);
}

export function shotsLike(shots: SteerShot[], query: string): SteerShot[] {
	return rankLike(shots, query).map((entry) => entry.shot);
}

/** Whether any word of the ask is in the shot's title, what happens, tags or scene. */
const wordsMeet = (shot: SteerShot, query: string) => { const have = new Set(wordsOf(`${shot.title} ${shot.beat} ${shot.tags} ${shot.scene}`)); return wordsOf(query).some((word) => have.has(word)); };

/**
 * The shot "find" lands on. The fast model's codes count when the shot's own words meet the ask (one, or two to ask
 * between); a code nothing in the list supports is only a guess (the call of 2026-11-30: two party shots for "the red
 * vial"), so it is asked about, never opened. With no codes, the words: a clear winner is one shot; when the second
 * best is within a point of it, both, to ask which.
 */
function foundShots(state: SteerState, query: string, codes: string[]): SteerShot[] | { reason: string } {
	const named = [...new Map(codes.flatMap((code) => shotsNamed(state.shots, code)).map((shot) => [shot.card_id, shot])).values()].slice(0, 2);
	const backed = query ? named.filter((shot) => wordsMeet(shot, query)) : named;
	if (backed.length) return backed;
	const ranked = rankLike(state.shots, query);
	if (!ranked.length) {
		const guess = named.map((shot) => `${short(shot)}, "${shot.title}"`).join(', or ');
		return { reason: guess ? `I'm not sure. Maybe ${guess}? Nothing in ${named.length > 1 ? 'their names' : 'its name'} says so; say the code to open one.` : `I can't find a shot like "${query}" in ${state.where}. Say a word from its title, or its code.` };
	}
	return ranked.length > 1 && ranked[0].score - ranked[1].score <= 1 ? [ranked[0].shot, ranked[1].shot] : [ranked[0].shot];
}

/** The newest cut by when it was made, or undefined with none. */
export const latestCut = <T extends { created_at: string }>(cuts: T[]): T | undefined => cuts.toSorted((a, b) => b.created_at.localeCompare(a.created_at))[0];

/** "Entries 47 to 51", "entry 47". */
const entryRange = (from: number, to: number) => (from === to ? `entry ${from}` : `entries ${from} to ${to}`);

/** The picked entries as said back: "entries 47 to 51", "entry 3", or "4 entries" when they aren't side by side. */
function pickedSaid(entries: SteerEntry[], picked: string[]): string {
	const at = entries.flatMap((entry, i) => (picked.includes(entry.id) ? [i + 1] : []));
	if (!at.length) return 'the entry under the playhead';
	return at.at(-1)! - at[0] === at.length - 1 ? entryRange(at[0], at.at(-1)!) : `${at.length} entries`;
}

const takeArg = (value: unknown): number | 'last' | null => (value === 'last' ? 'last' : typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null);

/** One move against the app state. */
export function steer(call: SteeringCall, state: SteerState): SteerResult {
	const args = call.arguments ?? {};
	switch (call.name) {
		case 'play':
		case 'pause': {
			const playback = state.playback;
			if (!playback) return refuse('Nothing is open to play. Open a cut on the Cut stage, or a shot in the viewer.');
			const play = call.name === 'play';
			if (playback.playing === play) return refuse(play ? 'It is already playing.' : 'It is already paused.');
			return done([{ type: play ? 'play' : 'pause' }], { actions: [{ type: play ? 'pause' : 'play' }], what: play ? 'playing' : 'the pause' }, play ? 'Playing.' : `Paused at ${clockOf(playback.time_s)}.`);
		}
		case 'seek': {
			const playback = state.playback;
			if (!playback) return refuse('Nothing is open to seek in. Open a cut on the Cut stage, or a shot in the viewer.');
			const to = typeof args.to_s === 'number' ? args.to_s : typeof args.by_s === 'number' ? playback.time_s + args.by_s : null;
			if (to === null || !Number.isFinite(to)) return refuse('Say where to: a time, or how many seconds back or forward.');
			const at = Math.max(0, Math.min(playback.length_s, to));
			return done([{ type: 'seek', to_s: at }], { actions: [{ type: 'seek', to_s: playback.time_s }], what: `the move to ${clockOf(at)}` }, `At ${clockOf(at)}${to > playback.length_s ? ', the end' : to < 0 ? ', the start' : ''}.`);
		}
		case 'go_to_stage': {
			const said = String(args.stage ?? '').trim().toLowerCase();
			const stage = STAGES.find((entry) => entry.id === said || entry.label.toLowerCase() === said);
			if (!stage) return refuse(`There's no stage called ${said || 'that'}. The stages are Story, Prep, Shots and Cut.`);
			if (state.stage === stage.id) return refuse(`We're already on ${stage.label}.`);
			return done([{ type: 'stage', stage: stage.id }], state.stage ? { actions: [{ type: 'stage', stage: state.stage }], what: `going to ${stage.label}` } : null, `On ${stage.label}.`);
		}
		case 'open_shot': {
			const code = String(args.code ?? '').trim();
			if (!code) return refuse('Which shot? Say its code.');
			const found = findShot(state, code);
			if ('reason' in found) return refuse(found.reason);
			if (state.viewer && state.shot_id === found.shot.card_id) return refuse(`${short(found.shot)} is already open.`);
			return done([{ type: 'shot', card_id: found.shot.card_id }], { actions: backTo(state, state.stage !== 'shots'), what: `opening ${short(found.shot)}` }, `${short(found.shot)} is open, "${found.shot.title}".`);
		}
		case 'open_scene': {
			const code = String(args.code ?? '').trim();
			if (!code) return refuse('Which scene? Say its code.');
			const named = scenesNamed(state.scenes, code);
			if (named.length > 1) return refuse(`${named.length} scenes could be ${code}: ${named.slice(0, 4).map((entry) => `${entry.code}, "${entry.title}"`).join('; ')}. Which one?`);
			const scene = named[0];
			if (!scene) {
				const close = nearest(state.scenes.map((entry) => entry.code), code);
				return refuse(`I can't find a scene ${code} in ${state.where}.${close ? ` The nearest is ${close}.` : state.scenes.length ? '' : ' No scene has a code yet.'}`);
			}
			if (state.scene_id === scene.group_id) return refuse(`Scene ${scene.code} is already open.`);
			const back: SteerAction[] = [{ type: 'scene', group_id: state.scene_id }];
			if (state.stage) back.push({ type: 'stage', stage: state.stage });
			return done([{ type: 'scene', group_id: scene.group_id }], { actions: back, what: `opening scene ${scene.code}` }, `Scene ${scene.code}, "${scene.title}", is open on the canvas.`);
		}
		case 'next_take':
		case 'previous_take': {
			const shot = state.shots.find((entry) => entry.card_id === state.shot_id);
			if (!shot) return refuse('No shot is open. Open one by its code first.');
			// Rejected takes are left out of cycling, as on screen.
			const takes = shot.takes.filter((id) => !shot.rejected.includes(id));
			if (!takes.length) return refuse(`${short(shot)} has no takes yet.`);
			const shown = state.viewer ? state.take_id : null;
			const from = takes.indexOf(shown ?? shot.pick_id ?? '');
			const step = call.name === 'next_take' ? 1 : -1;
			if (takes.length === 1 && from === 0 && shown) return refuse(`${short(shot)} has only the one take.`);
			// Round the ends: past the last is the first again. With nothing shown yet, "next" is the first take.
			const at = from < 0 ? (step > 0 ? 0 : takes.length - 1) : (from + step + takes.length) % takes.length;
			const takeId = takes[at];
			const n = shot.takes.indexOf(takeId) + 1;
			const back: SteerAction[] = state.viewer && state.shot_id === shot.card_id ? [{ type: 'take', card_id: shot.card_id, take_id: shown }] : backTo(state, state.stage !== 'shots');
			const wrapped = from >= 0 && ((step > 0 && at === 0) || (step < 0 && at === takes.length - 1));
			return done([{ type: 'take', card_id: shot.card_id, take_id: takeId }], { actions: back, what: `showing take ${n}` }, `${wrapped ? (step > 0 ? 'Back to the first: t' : 'Round to the last: t') : 'T'}ake ${n} of ${shot.takes.length} of ${short(shot)}${shot.pick_id === takeId ? ', the pick' : ''}.`);
		}
		case 'next_shot':
		case 'previous_shot': {
			if (!state.shots.length) return refuse(`${state.where} has no shots on the board yet.`);
			const step = call.name === 'next_shot' ? 1 : -1;
			const from = state.shots.findIndex((entry) => entry.card_id === state.shot_id);
			const at = from < 0 ? (step > 0 ? 0 : state.shots.length - 1) : from + step;
			if (at < 0) return refuse(`${short(state.shots[0])} is the first shot on the board.`);
			if (at >= state.shots.length) return refuse(`${short(state.shots.at(-1)!)} is the last shot on the board.`);
			const shot = state.shots[at];
			return done([{ type: 'shot', card_id: shot.card_id }], { actions: backTo(state, state.stage !== 'shots'), what: `opening ${short(shot)}` }, `${short(shot)} is open, "${shot.title}".`);
		}
		case 'select_take':
		case 'mark_pick': {
			const pick = call.name === 'mark_pick';
			const number = takeArg(args.take);
			if (!pick && number === null) return refuse('Which take? Say its number.');
			let shot: SteerShot | undefined;
			if (typeof args.code === 'string' && args.code.trim()) {
				const found = findShot(state, args.code.trim());
				if ('reason' in found) return refuse(found.reason);
				shot = found.shot;
			} else shot = state.shots.find((entry) => entry.card_id === state.shot_id);
			if (!shot) return refuse('No shot is open. Open one by its code first.');
			if (!shot.takes.length) return refuse(`${short(shot)} has no takes yet.`);
			const shown = state.viewer && state.shot_id === shot.card_id ? state.take_id : null;
			let takeId: string | null;
			if (number === null) takeId = shown;
			else if (number === 'last') takeId = shot.takes.at(-1)!;
			else takeId = shot.takes[number - 1] ?? null;
			if (!takeId) {
				if (number === null) return refuse(`Which take of ${short(shot)}? Open one in the viewer, or say its number.`);
				return refuse(`${short(shot)} has ${shot.takes.length === 1 ? 'one take' : `${shot.takes.length} takes`}; there's no take ${number}.`);
			}
			const n = shot.takes.indexOf(takeId) + 1;
			if (!pick) {
				if (shown === takeId) return refuse(`Take ${n} of ${short(shot)} is already on screen.`);
				const back: SteerAction[] = state.viewer && state.shot_id === shot.card_id ? [{ type: 'take', card_id: shot.card_id, take_id: shown }] : backTo(state, state.stage !== 'shots');
				return done([{ type: 'take', card_id: shot.card_id, take_id: takeId }], { actions: back, what: `showing take ${n}` }, `Take ${n} of ${short(shot)}.`);
			}
			if (shot.pick_id === takeId) return refuse(`Take ${n} is already the pick for ${short(shot)}.`);
			if (shot.rejected.includes(takeId)) return refuse(`Take ${n} of ${short(shot)} is rejected, so it can't be the pick. Restore it on screen first.`);
			// Setting the pick of a take stored in Review Room sets Review Room's current version: a write outside.
			if (shot.room_takes.includes(takeId) || (shot.pick_id && shot.room_takes.includes(shot.pick_id))) {
				return refuse(`${short(shot)}'s takes are in Review Room, so a pick there changes Review Room too. Click Pick on screen for that one.`);
			}
			const undo = shot.pick_id ? { actions: [{ type: 'pick', card_id: shot.card_id, take_id: shot.pick_id } as SteerAction], what: `the pick of take ${n}` } : null;
			return done([{ type: 'pick', card_id: shot.card_id, take_id: takeId }], undo, `Take ${n} is the pick for ${short(shot)} now.`);
		}
		case 'find_shot': {
			const query = String(args.query ?? '').trim();
			const codes = Array.isArray(args.codes) ? args.codes.filter((code): code is string => typeof code === 'string' && !!code.trim()) : [];
			if (!query && !codes.length) return refuse('Which shot? Say what happens in it, or its code.');
			const found = foundShots(state, query, codes);
			if ('reason' in found) return refuse(found.reason);
			if (found.length > 1) return refuse(`Two shots could be it: ${found.map((shot) => `${short(shot)}, "${shot.title}"`).join(', or ')}. Which one?`);
			const shot = found[0];
			// In the cut playing, go to that shot's entry (picked, the playhead at its start); else open the shot.
			const playback = state.playback;
			const entries = playback?.entries ?? [];
			const at = entries.findIndex((entry) => entry.card_id === shot.card_id);
			if (playback && at >= 0) {
				const entry = entries[at];
				const others = entries.filter((other, i) => other.card_id === shot.card_id && i !== at).length;
				return done(
					[{ type: 'entries', ids: [entry.id] }, { type: 'seek', to_s: entry.start_s }],
					{ actions: [{ type: 'entries', ids: playback.picked ?? [] }, { type: 'seek', to_s: playback.time_s }], what: `going to entry ${at + 1}` },
					`Found it: entry ${at + 1}, ${short(shot)}, "${shot.title}"${others ? ` (it's in the cut ${others + 1} times; this is the first)` : ''}.`
				);
			}
			if (state.viewer && state.shot_id === shot.card_id) return done([], null, `That's ${short(shot)}, "${shot.title}", already open.`);
			return done([{ type: 'shot', card_id: shot.card_id }], { actions: backTo(state, state.stage !== 'shots'), what: `opening ${short(shot)}` }, `Found it: ${short(shot)}, "${shot.title}", is open.`);
		}
		case 'select_entries': {
			const entries = state.playback?.entries;
			if (!entries?.length) return refuse('No cut is open to select from. Open one on the Cut stage; its entries are numbered from 1.');
			const first = typeof args.from === 'number' ? Math.round(args.from) : NaN;
			const last = typeof args.to === 'number' ? Math.round(args.to) : first;
			if (!Number.isFinite(first) || !Number.isFinite(last)) return refuse('Which entries? Say their numbers, such as 47 to 51.');
			const [from, to] = first <= last ? [first, last] : [last, first];
			if (from < 1 || to > entries.length) return refuse(`The cut has ${entries.length} entries; there's no ${from < 1 ? `entry ${from}` : `entry ${to}`}.`);
			const ids = entries.slice(from - 1, to).map((entry) => entry.id);
			return done(
				[{ type: 'entries', ids }, { type: 'seek', to_s: entries[from - 1].start_s }],
				{ actions: [{ type: 'entries', ids: state.playback!.picked ?? [] }, { type: 'seek', to_s: state.playback!.time_s }], what: `the selection of ${entryRange(from, to)}` },
				`${entryRange(from, to).replace(/^e/, 'E')} ${from === to ? 'is' : 'are'} selected.`
			);
		}
		case 'loop': {
			const playback = state.playback;
			if (!playback || playback.looping === undefined) return refuse('Only a cut or a selection loops. Open a cut on the Cut stage first.');
			const on = args.on !== false;
			const what = on ? pickedSaid(playback.entries ?? [], playback.picked ?? []) : '';
			if (playback.looping === on) return done([], null, on ? `Already looping ${what}.` : 'The loop is already off.');
			return done([{ type: 'loop', on }], { actions: [{ type: 'loop', on: !on }], what: on ? 'the loop' : 'turning the loop off' }, on ? `Looping ${what}.` : 'Loop off.');
		}
		case 'mute': {
			const playback = state.playback;
			if (!playback || playback.muted === undefined) return refuse('Nothing with sound is open to mute.');
			const on = args.on !== false;
			if (playback.muted === on) return done([], null, on ? 'Already muted.' : 'The sound is already on.');
			return done([{ type: 'mute', on }], { actions: [{ type: 'mute', on: !on }], what: on ? 'the mute' : 'the sound coming back' }, on ? 'Muted.' : 'Sound on.');
		}
		case 'latest_cut': {
			const latest = latestCut(state.cuts);
			if (!latest) return refuse(`${state.where} has no cuts yet. Make one from a selection on Shots.`);
			if (state.stage === 'cut' && state.cut_id === latest.cut_id) return done([], null, `${latest.name}, the latest cut, is already open.`);
			const back: SteerAction[] = state.cut_id ? [{ type: 'cut', cut_id: state.cut_id }] : [];
			if (state.stage && state.stage !== 'cut') back.push({ type: 'stage', stage: state.stage });
			return done([{ type: 'cut', cut_id: latest.cut_id }], back.length ? { actions: back, what: `opening ${latest.name}` } : null, `${latest.name}, the latest cut, is open on Cut.`);
		}
		case 'put_marker': {
			const playback = state.playback;
			const cut = state.cuts.find((entry) => entry.cut_id === state.cut_id);
			if (!cut || playback?.surface !== 'cut' || !state.cut_version) return refuse('Markers go on a cut. Open one on the Cut stage first.');
			const fps = playback.fps ?? 24;
			const kind = (MARKER_KINDS as readonly string[]).includes(String(args.kind)) ? (args.kind as MarkerKind) : 'note';
			const note = String(args.note ?? '').trim().slice(0, 400);
			const marker_id = crypto.randomUUID();
			const label = kind === 'note' ? 'Marker' : `${kind[0].toUpperCase()}${kind.slice(1)} marker`;
			return done(
				[{ type: 'add_marker', cut_id: cut.cut_id, version: state.cut_version, marker_id, frame: frameAt(playback.time_s, fps), fps, kind, note }],
				{ actions: [{ type: 'remove_marker', cut_id: cut.cut_id, marker_id }], what: `the marker at ${clockOf(playback.time_s)}` },
				`${label} at ${clockOf(playback.time_s)}${note ? `: "${note}"` : ''}.`
			);
		}
		case 'answer_note': {
			const action = (['keep', 'revert', 'deny'] as const).find((entry) => entry === args.action);
			if (!action) return refuse('Keep it, revert it or deny it?');
			const copy = state.editor_copy;
			const playback = state.playback;
			if (!copy || copy.cut_id !== state.cut_id || playback?.surface !== 'cut') return refuse('The Editor\'s notes are on its copy. Open the Editor\'s copy on the Cut stage first.');
			const notes = editorNotesOf(copy);
			const fps = notes[0]?.fps ?? playback.fps ?? 24;
			const note = noteAt(copy, frameAt(playback.time_s, fps));
			if (!note) {
				const open = notes.filter((entry) => entry.state === 'open');
				if (!open.length) return refuse(notes.length ? `Every note of the Editor's on ${copy.name} is answered already.` : `The Editor left no notes on ${copy.name}.`);
				const near = open.toSorted((a, b) => Math.abs(markerSeconds(a) - playback.time_s) - Math.abs(markerSeconds(b) - playback.time_s))[0];
				return refuse(`No open note of the Editor's at ${clockOf(playback.time_s)}. The nearest is at ${clockOf(markerSeconds(near))}.`);
			}
			if (action === 'revert' && !note.change) return refuse('That note changed nothing, so there is nothing to revert. Keep it or deny it.');
			const at = clockOf(markerSeconds(note));
			const said = note.note.length > 90 ? `${note.note.slice(0, 89)}…` : note.note;
			const into = state.cuts.find((cut) => cut.cut_id === copy.copied_from?.cut_id)?.name;
			const say = action === 'keep' ? `Kept the note at ${at}${note.change && into ? `, into ${into}` : ''}: "${said}".`
				: action === 'deny' ? `Denied the note at ${at}: "${said}". The next pass won't suggest it again.`
					: `Reverted the change at ${at} in the copy: "${said}".`;
			const verb = action === 'keep' ? 'keep' : action === 'deny' ? 'denial' : 'revert';
			return done(
				[{ type: 'note', cut_id: copy.cut_id, marker_id: note.marker_id, action }],
				{ actions: [{ type: 'note', cut_id: copy.cut_id, marker_id: note.marker_id, action: 'undo' }], what: `the ${verb} of the note at ${at}` },
				say
			);
		}
		case 'go_to_step': {
			const said = String(args.step ?? '').trim().toLowerCase();
			const view = CUT_STEPS.find((entry) => entry.label.toLowerCase() === said || entry.tab === said);
			if (!view) return refuse(`There's no Cut step called ${said || 'that'}. Cut's steps are Picture, Editor, Sound and Deliver.`);
			if (state.stage === 'cut' && state.tab === view.tab) return refuse(`We're already on ${view.label}.`);
			return done([{ type: 'view', tab: view.tab }], backView(state, `going to ${view.label}`), `On Cut, ${view.label}.`);
		}
		case 'open_score': {
			if (state.panels?.score) return done([], null, 'Score takes is already open.');
			const move = soundPanel(state, 'score', 'opening Score takes');
			if (!move) return refuse(`${state.where} has no cut yet, and the score is made from a cut. Make one from a selection on Shots.`);
			return done(move.action, move.undo, 'Score takes is open, on Cut, Sound.');
		}
		case 'open_build_mix': {
			const move = soundPanel(state, 'build_mix', 'going to Build mix');
			if (!move) return refuse(`${state.where} has no cut yet to mix. Make one from a selection on Shots.`);
			return done(move.action, move.undo, `Here's Build mix, on Cut, Sound. ${BUILD_MIX_QUESTION}`);
		}
		case 'open_details': {
			const open = args.open !== false;
			if (!!state.panels?.details === open) return done([], null, open ? 'Details is already open, on the right.' : 'Details is already closed.');
			return done([{ type: 'panel', panel: 'details', open }], { actions: [{ type: 'panel', panel: 'details', open: !open }], what: open ? 'opening Details' : 'closing Details' }, open ? `Details is open on the right, with what you can say on ${state.stage ? stageLabel(state.stage) : 'this stage'}.` : 'Details is closed.');
		}
		case 'undo': {
			if (!state.undo) return refuse('There is nothing to undo.');
			return { ok: true, action: state.undo.actions, undo: null, say: `Undone: ${state.undo.what}.`, undoing: true };
		}
		default:
			return refuse("That isn't something the app can do by voice.");
	}
}

/**
 * Whether the moves are moves in this state. A scene named loosely by a bare word ("open PACK") that names no scene
 * isn't one: the words go to the Agent instead of a refusal ("open loglines" is work, not a scene).
 */
export function movesHere(calls: SteeringCall[], state: SteerState | null): boolean {
	if (!state) return true;
	return calls.every((call) => call.name !== 'open_scene' || !call.arguments.loose || scenesNamed(state.scenes, String(call.arguments.code ?? '')).length > 0);
}

/** The undo steps one ask added (from `from` on) as one: the last move's undo first. */
export function joinUndos(undos: SteerUndo[], from: number): SteerUndo[] {
	const added = undos.slice(from);
	if (added.length < 2 || from < 0) return undos;
	const what = added.map((undo) => undo.what);
	return [...undos.slice(0, from), { actions: added.toReversed().flatMap((undo) => undo.actions), what: `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` }];
}

/** What the voice is told after a move (`session.commentary.append`). */
export function steeringCommentary(results: SteerResult[]): string {
	const said = results.filter((result) => result.ok).map((result) => (result as { say: string }).say);
	const refused = results.find((result) => !result.ok) as { reason: string } | undefined;
	if (refused) return `${said.length ? `The app did: ${said.join(' ')} Then it couldn't do the rest` : "The app couldn't do it"}: ${refused.reason} Tell the operator plainly, in a few words, and offer the nearest thing if there is one.`;
	// A move that leaves a question (#159: Build mix's "Want me to build it?") is said with it, and waits for the answer.
	if (said.some((say) => say.endsWith('?'))) return `The app did it: ${said.join(' ')} Say that in a line, ending with the question, and hand over their yes or no like any move.`;
	return `The app did it: ${said.join(' ')} Say so in a word or two.`;
}

// --- Reading the operator's words ------------------------------------------------------------------------------

const UNITS: Record<string, number> = { zero: 0, oh: 0, o: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };

/** Spoken numbers to digits, word by word: "zero zero four zero" → "0 0 4 0", "forty two" → "42", "a" stays. */
function digitsOf(text: string): string {
	const words = text.split(/\s+/).filter(Boolean);
	const out: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const word = words[i];
		if (word in TENS) {
			const next = words[i + 1];
			if (next && next in UNITS && UNITS[next] > 0 && UNITS[next] < 10) { out.push(String(TENS[word] + UNITS[next])); i++; }
			else out.push(String(TENS[word]));
		} else if (word === 'hundred' && out.length && /^\d+$/.test(out.at(-1)!)) out.push(String(Number(out.pop()) * 100));
		else if (word in UNITS && word !== 'o' && word !== 'oh') out.push(String(UNITS[word]));
		else out.push(word);
	}
	return out.join(' ');
}

/** A code as said: letters spelled out or not, numbers as digits or words ("D-R-P zero zero four zero" → "DRP0040"). */
function codeOf(text: string): string | null {
	const words = text.split(/\s+/).filter(Boolean).map((word) => (word === 'oh' || word === 'o' ? '0' : word));
	const spoken = digitsOf(words.join(' ')).replace(/\s+/g, '');
	const code = spoken.toUpperCase().replace(/[^A-Z0-9]/g, '');
	if (!/\d/.test(code) || !/^[A-Z0-9]{1,24}$/.test(code)) return null;
	// Written the house way, so a misheard one is said back as a code: "DRP0041" → "DRP_0041".
	return code.replace(/^([A-Z]{2,})(\d+)$/, '$1_$2');
}

/** A number as said: "10", "ten", "a", "a few". */
function amountOf(text: string): number | null {
	const said = text.trim();
	if (said === 'a' || said === 'one' || said === 'a single') return 1;
	if (said === 'a few' || said === 'a couple of' || said === 'a couple') return said.startsWith('a few') ? 5 : 2;
	const digits = digitsOf(said).replace(/\s+/g, '');
	const number = Number(digits.replace(/,/g, ''));
	return Number.isFinite(number) && /^\d+(\.\d+)?$/.test(digits) ? number : null;
}

/** A time to seek to: "1:20", "80 seconds", "one minute twenty", "the start". */
function timeOf(text: string): number | null {
	const said = text.trim().replace(/^the /, '');
	if (/^(start|beginning|top)$/.test(said)) return 0;
	if (/^end$/.test(said)) return Number.MAX_SAFE_INTEGER;
	const clock = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(said);
	if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
	const both = /^(.+?) minutes?(?: and)?(?: (.+?)(?: seconds?)?)?$/.exec(said);
	if (both) {
		const minutes = amountOf(both[1]);
		const seconds = both[2] ? amountOf(both[2]) : 0;
		return minutes !== null && seconds !== null ? minutes * 60 + seconds : null;
	}
	const seconds = /^(.+?) (?:seconds?|secs?)(?: in)?$/.exec(said);
	return seconds ? amountOf(seconds[1]) : null;
}

const FILLERS = /\b(?:um+|uh+|er+|erm|hmm+|mm+|hey|okay|ok|alright|all right|so|please|now|just|actually|real quick|for me|could you|can you|would you|will you|let's|lets|let us|can we|could we|i want to|i'd like to|i wanna|go ahead and|maybe)\b/g;

/** Lowercased, fillers and repairs gone, codes' separators kept (`_`), letters spelled out joined ("d r p" → "drp"). */
function normalise(text: string): string {
	let said = ` ${text.toLowerCase()} `
		.replace(/[‘’]/g, "'")
		.replace(/(\d)\.(\d)/g, '$1§$2')
		.replace(/[,;!?"“”()]|(?<!\w)-|-(?!\w)/g, ' ')
		.replace(/\./g, ' ')
		.replace(/§/g, '.')
		.replace(FILLERS, ' ');
	// "d-r-p-0040" → "d r p 0040"; then two or more single letters in a row are a spelled code ("d r p" → "drp").
	said = said.replace(/(\w)-(?=\w)/g, '$1 ').replace(/\b[a-z]\b(?: [a-z]\b)+/g, (run) => run.replace(/ /g, ''));
	return said.replace(/\s+/g, ' ').trim().replace(/^(?:and|then|and then) /, '');
}

const STAGE_WORDS = '(story|prep|shots|cut)';
/** Words after "open" that are never a scene's name. */
const NOT_NAMES = new Set(['it', 'that', 'this', 'them', 'those', 'these', 'one', 'up', 'everything', 'all', 'viewer', 'canvas', 'board', 'grid', 'chat', 'agent', 'panel', 'settings', 'notion', 'takes', 'take', 'selection', 'door', 'menu', 'next', 'previous', 'last', 'first', 'pick', 'scene', 'sequence', 'whole', 'thing', 'shot', 'shots']);
const ONE = '(?:that|this|it)(?: one| take)?';

/** One clause of the operator's words as a move, or null when it isn't one. */
function clauseCall(clause: string): SteeringCall[] | null {
	let m: RegExpExecArray | null;
	if (/^(?:undo|undo (?:that|it|the last one)|take (?:that|it) back|put it back)$/.test(clause)) return [{ name: 'undo', arguments: {} }];
	if (/^(?:pause|stop|stop (?:it|that|playing|playback|there)|pause (?:it|that|there|playback|the cut)|freeze(?: it)?)$/.test(clause)) return [{ name: 'pause', arguments: {} }];
	if ((m = /^(?:play|start|run|roll)(?: (?:it|that|this|the cut))? (?:from|at) (.+)$/.exec(clause))) {
		const at = timeOf(m[1]);
		return at === null ? null : [{ name: 'seek', arguments: { to_s: at } }, { name: 'play', arguments: {} }];
	}
	if (/^(?:play|resume|keep playing|play (?:it|that|this|the cut|on)(?: again)?|start playing|roll it|carry on)$/.test(clause)) return [{ name: 'play', arguments: {} }];

	if ((m = /^(?:go |skip |jump |move |step )?(back|backward|backwards|forward|forwards|ahead|on)(?: by)? (.+?) (seconds?|secs?|minutes?)$/.exec(clause)) || (m = /^(rewind)(?: by)? (.+?) (seconds?|secs?|minutes?)$/.exec(clause))) {
		const amount = amountOf(m[2]);
		if (amount === null) return null;
		const seconds = m[3].startsWith('min') ? amount * 60 : amount;
		return [{ name: 'seek', arguments: { by_s: /^(back|backward|backwards|rewind)$/.test(m[1]) ? -seconds : seconds } }];
	}
	if ((m = new RegExp(`^(?:go(?: back)? to|go over to|open|show(?: me)?|take me to|switch to|jump to|back to|over to)(?: the)? ${STAGE_WORDS}(?: stage| page| view)?$`).exec(clause)) || (m = new RegExp(`^(?:the )?${STAGE_WORDS} stage$`).exec(clause))) {
		return [{ name: 'go_to_stage', arguments: { stage: m[1] } }];
	}
	// #159: Cut's steps, Build mix and Details. (Score takes is read by ui/cut/score-voice first.)
	if ((m = /^(?:go(?: back)? to|go over to|open|show(?: me)?|take me to|switch to|jump to|back to|over to)(?: the)? (picture|editor|sound|deliver)(?: step| page| view| tab)?$/.exec(clause)) || (m = /^(?:the )?(picture|editor|sound|deliver) step$/.exec(clause))) {
		return [{ name: 'go_to_step', arguments: { step: m[1] } }];
	}
	if (/^(?:(?:do|make|build|render|start|open|show(?: me)?|go to|get(?: me)?|see|bring up|pull up|work on|time for)(?: up)? )?(?:a |the |me a |us a |our )?(?:mix|mixdown|final mix|sound mix|build mix)$|^mix (?:it|this|the sound|the cut)(?: down)?$/.test(clause)) return [{ name: 'open_build_mix', arguments: {} }];
	if (/^(?:open|show(?: me)?|bring up|pull up)(?: the)? details(?: panel| column)?$|^what (?:can|do) i (?:say|ask)(?: you)?(?: here)?$/.test(clause)) return [{ name: 'open_details', arguments: { open: true } }];
	if (/^(?:close|hide)(?: the)? details(?: panel| column)?$/.test(clause)) return [{ name: 'open_details', arguments: { open: false } }];
	if ((m = /^(?:go|jump|skip|seek|move)(?: back| ahead| forward)? to (.+)$/.exec(clause))) {
		const at = timeOf(m[1]);
		if (at !== null) return [{ name: 'seek', arguments: { to_s: at } }];
	}
	if ((m = /^(?:open|show(?: me)?|go to|jump to|pull up|bring up|look at|take a look at|have a look at|see)(?: up)?(?: the)? (?:scene|sequence) (.+)$/.exec(clause))) {
		const code = m[1].replace(/\s+/g, '').toUpperCase();
		return /^[A-Z0-9_]{1,24}$/.test(code) ? [{ name: 'open_scene', arguments: { code } }] : null;
	}
	// "the PCK sequence", "look at the pack scene": a name, then the word.
	if ((m = /^(?:open|show(?: me)?|go to|jump to|pull up|bring up|look at|take a look at|have a look at|see)(?: up)?(?: the)? ([a-z0-9 ]{1,30}?) (?:scene|sequence)$/.exec(clause))) {
		const name = m[1].replace(/\s+/g, '');
		return NOT_NAMES.has(name) ? null : [{ name: 'open_scene', arguments: { code: name.toUpperCase(), loose: true } }];
	}
	if ((m = /^(?:(?:go|skip|jump|move|step)(?: on)? to |show(?: me)? |open |play |give me |try )?(?:the )?(next|previous|prev|last|other) (take|shot|one)$/.exec(clause)) || (m = /^(?:go |skip |step |move )?(forward|back|ahead|on) (?:a|one) (take|shot)$/.exec(clause))) {
		// "last take" is the last of them (select_take last); "previous", "back a take" step back.
		if (m[1] === 'last') return m[2] === 'take' ? [{ name: 'select_take', arguments: { take: 'last' } }] : null;
		const forward = /^(next|forward|ahead|on|other)$/.test(m[1]);
		return [{ name: `${forward ? 'next' : 'previous'}_${m[2] === 'shot' ? 'shot' : 'take'}` as SteeringName, arguments: {} }];
	}
	if (/^(?:the )?(?:take|shot) before$/.test(clause)) return [{ name: clause.includes('shot') ? 'previous_shot' : 'previous_take', arguments: {} }];

	// Live chat 14: the cut's entries, the loop, the sound, the latest cut.
	const numbered = digitsOf(clause);
	if ((m = /^(?:(select|isolate|pick|grab|highlight|play|loop|show(?: me)?|go to) )?(?:the )?entr(?:y|ies) (\d+)(?: (?:to|through|thru|till|until|and) (?:entry )?(\d+))?$/.exec(numbered))) {
		const calls: SteeringCall[] = [{ name: 'select_entries', arguments: { from: Number(m[2]), to: Number(m[3] ?? m[2]) } }];
		if (m[1] === 'loop') calls.push({ name: 'loop', arguments: { on: true } });
		if (m[1] === 'play') calls.push({ name: 'play', arguments: {} });
		return calls;
	}
	const SOUNDLESS = '(?:without|with no|no) (?:sound|audio)';
	if ((m = new RegExp(`^(?:loop|start looping|keep looping)(?: (?:it|that|this|them|those|these|the selection|the entries))?(?: ${SOUNDLESS})?$`).exec(clause))) {
		return [{ name: 'loop', arguments: { on: true } }, ...(new RegExp(SOUNDLESS).test(clause) ? [{ name: 'mute' as const, arguments: { on: true } }] : [])];
	}
	if (/^(?:stop looping|loop off|(?:turn|switch) (?:the )?loop off|(?:turn|switch) off the loop|no (?:more )?loop(?:ing)?|unloop(?: it)?)$/.test(clause)) return [{ name: 'loop', arguments: { on: false } }];
	if (/^(?:unmute(?: it| that| this)?|(?:turn|switch|put) (?:the )?(?:sound|audio) (?:back )?on|(?:turn|switch) on the (?:sound|audio)|sound (?:back )?on|bring (?:the )?(?:sound|audio) back|with sound)$/.test(clause)) return [{ name: 'mute', arguments: { on: false } }];
	if (new RegExp(`^(?:mute(?: (?:it|that|this|the sound|the audio|sound|audio|playback))?|(?:turn|switch) (?:the )?(?:sound|audio) off|(?:turn|switch) off the (?:sound|audio)|kill the (?:sound|audio)|silence(?: it)?|${SOUNDLESS})$`).test(clause)) return [{ name: 'mute', arguments: { on: true } }];
	if (/^(?:(?:go to|open|show(?: me)?|pull up|bring up|take me to|switch to|back to|load|see|play)(?: up)?(?: the| our| my)? )?(?:the |our |my )?(?:latest|newest|most recent) cut$/.test(clause)) return [{ name: 'latest_cut', arguments: {} }];

	// Editor 2: "put a marker here", "drop a continuity marker", "marker here saying the cup jumps".
	if ((m = /^(?:(?:put|drop|add|place|set|leave|make|stick)(?: (?:a|an|the))? )?(?:(note|change|technical|continuity) )?marker(?: (?:here|there|on (?:this|that|it)(?: frame)?|at the playhead|on (?:this|the) frame))?(?:(?::? (?:saying|that says|says|for|about)|:) ?(.+))?$/.exec(clause)) || (m = /^mark (?:this|the|that) frame()(?::? (?:saying|for|about) (.+))?$/.exec(clause))) {
		const args: Record<string, unknown> = {};
		if (m[1]) args.kind = m[1];
		if (m[2]?.trim()) args.note = m[2].trim();
		return [{ name: 'put_marker', arguments: args }];
	}
	// Editor 10: "keep that", "deny that note", "revert the editor's change": the Editor's note under the playhead.
	if ((m = /^(keep|accept|approve|deny|reject|dismiss|decline|refuse|revert|roll back|restore) (?:(?:that|this|it|the)(?: editor's)?(?: one| note| change| edit| suggestion)?|the editor's (?:note|change|edit|suggestion))$/.exec(clause))) {
		const action = /^(keep|accept|approve)$/.test(m[1]) ? 'keep' : /^(revert|roll back|restore)$/.test(m[1]) ? 'revert' : 'deny';
		return [{ name: 'answer_note', arguments: { action } }];
	}
	const take = (word: string): number | 'last' | null => (word === 'last' ? 'last' : word in ORDINALS ? ORDINALS[word] : amountOf(word));
	// "mark that one", "make that the pick", "that's the pick", "pick take two", "make take 2 the pick".
	if (new RegExp(`^(?:mark|pick|choose|use)(?: ${ONE})?(?: as)?(?: the)?(?: pick)?$`).test(clause)
		|| new RegExp(`^(?:make|set|mark) ${ONE} (?:as )?the pick$`).test(clause)
		|| new RegExp(`^${ONE}(?:'s| is) (?:the|my) pick$`).test(clause)) {
		return [{ name: 'mark_pick', arguments: {} }];
	}
	if ((m = /^(?:mark|pick|make|set|keep|choose|use) (?:the )?(?:take (\w+)|(\w+) take)(?: as)?(?: the)?(?: pick)?$/.exec(clause))) {
		const n = take(m[1] ?? m[2]);
		return n === null || n === 'last' ? null : [{ name: 'mark_pick', arguments: { take: n } }];
	}
	if ((m = /^(?:select|show(?: me)?|play|open|go to|try|see|switch to|give me)(?: the)? (?:take (\w+)|(\w+) take)(?: (?:of|on|for|in)(?: shot)? (.+))?$/.exec(clause))) {
		const n = take(m[1] ?? m[2]);
		if (n === null) return null;
		const code = m[3] ? codeOf(m[3]) : null;
		if (m[3] && !code) return null;
		return [{ name: 'select_take', arguments: code ? { take: n, code } : { take: n } }];
	}
	if ((m = /^(?:open|show(?: me)?|go to|jump to|pull up|bring up|select|load)(?: up)?(?: the)?(?: shot)? (.+)$/.exec(clause)) || (m = /^shot (.+)$/.exec(clause))) {
		const code = codeOf(m[1]);
		if (code) return [{ name: 'open_shot', arguments: { code } }];
		// No number: a scene by its letters or a word of its title ("open PACK", "open P C K").
		const name = m[1].replace(/^the /, '').replace(/\s+/g, '');
		return !/shot/.test(clause) && /^[a-z]{2,16}$/.test(name) && !NOT_NAMES.has(name) ? [{ name: 'open_scene', arguments: { code: name.toUpperCase(), loose: true } }] : null;
	}
	return null;
}

/**
 * The operator's words as moves, or null when they aren't (then the ask goes to the Agent). Only the last sentence
 * counts (what came before was talk the voice already answered), and every part of it has to be a move:
 * "go to Shots and open DRP_0040" is two, "open DRP_0040 and write its prompt" is work for the Agent.
 */
export function parseSteering(text: string): SteeringCall[] | null {
	const sentences = text.split(/(?<!\d)[.!?]+(?=\s|$)/).map((sentence) => sentence.trim()).filter(Boolean);
	const last = sentences.at(-1);
	if (!last || last.split(/\s+/).length > 16) return null;
	const said = normalise(last);
	if (!said) return null;
	const clauses = said.split(/ (?:and then|then|and) /).map((clause) => clause.trim()).filter(Boolean);
	const calls: SteeringCall[] = [];
	for (const clause of clauses) {
		const call = clauseCall(clause);
		if (!call) return null;
		calls.push(...call);
	}
	return calls.length ? calls : null;
}
