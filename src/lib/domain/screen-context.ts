import { z } from 'zod';
import type { Cut, Project } from './schemas';
import { STAGES } from './stages';
import { cutsOf } from './cuts';
import { groupsOf } from './groups';
import { shotCode } from './shot-card';
import { sceneLabel } from './story-levels';
import { pickFor, takesFor } from './takes';
import { isSlateId, slateCardId } from './slate';
import { programElapsed } from '../media/speed-curve';

/**
 * What's on screen (Live chat, ADR 0014): the stage, the selected shot or scene, the selected take and the cut's
 * playhead. The browser sends ids; the server reads the codes and what is under the playhead from the project, so
 * the Agent hears the house names ("BLR_TR100_VHS_0010", "DRP · The sealed drop") without the operator typing them.
 */
export const screenStateSchema = z.object({
	stage: z.enum(['story', 'prep', 'shots', 'cut']).nullable(),
	/** The selected shot: its card id. */
	shot_id: z.string().max(64).nullable().optional(),
	/** The selected scene: its board group id. */
	scene_id: z.string().max(64).nullable().optional(),
	/** The selected take: its asset id. */
	take_id: z.string().max(64).nullable().optional(),
	/** The viewer's playhead in the take on screen, in seconds into the take (Live chat 13: "look at this"). */
	take_time_s: z.number().nonnegative().nullable().optional(),
	/** #159: which of Cut's steps is on screen, and the panels open (Score takes on Sound, Details on the right). */
	step: z.enum(['picture', 'editor', 'sound', 'deliver']).nullable().optional(),
	panels: z.array(z.enum(['score', 'details'])).max(4).optional(),
	/** The cut open on the Cut stage, the version shown, and the playhead in program seconds. */
	cut: z.object({ cut_id: z.string().max(64), version: z.number().int().positive().nullable().optional(), time_s: z.number().nonnegative() }).nullable().optional()
});
export type ScreenState = z.infer<typeof screenStateSchema>;

const STEP_LABELS = { picture: 'Picture', editor: 'Editor', sound: 'Sound', deliver: 'Deliver' } as const;
/** "Sound", for a step id. */
export const stepLabel = (step: keyof typeof STEP_LABELS) => STEP_LABELS[step];
/** The open panels as the app names them: "Score takes", "Details". Score takes only shows on Cut. */
export function panelWords(state: Pick<ScreenState, 'stage' | 'panels'>): string[] {
	return (state.panels ?? []).filter((panel) => panel !== 'score' || state.stage === 'cut').map((panel) => (panel === 'score' ? 'Score takes' : 'Details'));
}

/** Reads the screen state a request carries; anything malformed is treated as nothing on screen. */
export function readScreenState(raw: unknown): ScreenState | null {
	const parsed = screenStateSchema.safeParse(raw);
	return parsed.success ? parsed.data : null;
}

const clock = (seconds: number) => {
	const whole = Math.max(0, seconds);
	const m = Math.floor(whole / 60);
	const s = whole - m * 60;
	return `${m}:${s.toFixed(1).padStart(4, '0')}`;
};

/** The entries of the version shown: an earlier locked version keeps its own. */
function entriesOf(cut: Cut, version: number | null | undefined) {
	if (!version || version === cut.version) return cut.entries;
	return cut.versions?.find((entry) => entry.version === version)?.entries ?? cut.entries;
}

function takeLabel(project: Project, takeId: string): string | null {
	const take = project.production.assets.find((asset) => asset.asset_id === takeId);
	if (!take || take.kind === 'audio') return null;
	const card = project.production.cards.find((entry) => entry.card_id === take.card_id);
	if (!card) return null;
	const takes = takesFor(project.production, card.card_id, true);
	const number = takes.findIndex((entry) => entry.asset_id === takeId) + 1;
	const marks = [take.kind, pickFor(project.production, card)?.asset_id === takeId ? 'the pick' : null, take.rejected ? 'rejected' : null].filter(Boolean).join(', ');
	return `take ${number} of ${takes.length} of ${shotCode(project, card)} (${marks})`;
}

function underPlayhead(project: Project, state: NonNullable<ScreenState['cut']>): string[] {
	const cut = cutsOf(project.production).find((entry) => entry.cut_id === state.cut_id);
	if (!cut) return [];
	const entries = entriesOf(cut, state.version);
	const lengths = entries.map((entry) => programElapsed(entry.speed, entry.out_s - entry.in_s));
	const total = lengths.reduce((sum, length) => sum + length, 0);
	const lines = [`Cut: "${cut.name}" v${state.version ?? cut.version} (${entries.length} shots, ${clock(total)} long)`];
	let start = 0;
	for (const [index, entry] of entries.entries()) {
		const end = start + lengths[index];
		if (state.time_s < end || (index === entries.length - 1 && state.time_s <= end + 1e-6)) {
			const card = project.production.cards.find((candidate) => candidate.card_id === entry.card_id);
			const code = card ? shotCode(project, card) : 'an unknown shot';
			const title = card ? ` "${card.title}"` : '';
			const what = isSlateId(entry.asset_id) && slateCardId(entry.asset_id) === entry.card_id
				? 'a slate (this shot has no take yet)'
				: takeLabel(project, entry.asset_id) ?? 'a take that is no longer in the project';
			lines.push(`Playhead: ${clock(state.time_s)}, in shot ${index + 1} of ${entries.length}: ${code}${title}, ${clock(state.time_s - start)} into it. Showing ${what}.`);
			return lines;
		}
		start = end;
	}
	lines.push(`Playhead: ${clock(state.time_s)}, past the end of the cut: nothing is under it (a gap).`);
	return lines;
}

/**
 * The short block for the Agent's system prompt. Empty when nothing is on screen, so a prompt never carries a
 * "what's on screen" heading with nothing under it.
 */
export function screenContext(project: Project, state: ScreenState | null): string {
	if (!state) return '';
	const lines: string[] = [];
	const stage = state.stage ? STAGES.find((entry) => entry.id === state.stage) : null;
	if (stage) lines.push(`Stage: ${stage.label}`);
	const step = state.stage === 'cut' && state.step ? stepLabel(state.step) : null;
	if (step) lines.push(`Cut step: ${step}`);
	const panels = panelWords(state);
	if (panels.length) lines.push(`Open: ${panels.join(', ')}`);

	const card = state.shot_id ? project.production.cards.find((entry) => entry.card_id === state.shot_id) : null;
	if (card) {
		const takes = takesFor(project.production, card.card_id).length;
		lines.push(`Selected shot: ${shotCode(project, card)} "${card.title}" (${takes} ${takes === 1 ? 'take' : 'takes'}${pickFor(project.production, card) ? ', has a pick' : ', no pick yet'})`);
	}
	const group = state.scene_id ? groupsOf(project.production).find((entry) => entry.group_id === state.scene_id) : null;
	if (group) lines.push(`Selected scene: ${sceneLabel(project, group)}`);
	const take = state.take_id ? takeLabel(project, state.take_id) : null;
	if (take) lines.push(`Selected take: ${take}`);
	const playhead = state.stage === 'cut' && state.cut ? underPlayhead(project, state.cut) : [];
	lines.push(...playhead);
	if (lines.length && !card && !group && !take && !playhead.length) lines.push('Nothing is selected.');
	if (!lines.length) return '';
	return [
		'# On screen now',
		'What the operator is looking at as they write this. "This shot", "this take", "here" and "this scene" mean these. Use the codes as written.',
		...lines.map((line) => `- ${line}`)
	].join('\n');
}
