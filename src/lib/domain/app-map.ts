import { STAGES, type StageId } from './stages';
import { STEERING_TOOLS } from './live-steering';
import { TALK_LEVEL_MOVE } from './heads-up';
import { BUILD_MIX_MOVE, SCORE_MOVE_NAMES } from './score-voice';

/**
 * The app map (#159 / V1S-619): one hand-written outline of the app in `prompts/app-map.md`, read by the Live chat
 * voice and the typed Agent, so neither has to look up where anything is. Its marks (`move:<name>`, `control:<name>`)
 * are checked against the app (`tests/domain/app-map.test.ts`), and Details' "Talk to the Agent" list is drawn from its
 * per-stage "Say:" lists and the bar's lines, so the cheat sheet and the voice never disagree. Pure: the server reads
 * the file (`server/agent-voice` `readAppMap`).
 */

/** A line of the bar for the cheat sheet: "More", "Heads-up", "Quiet" and what each does. */
export type MapLine = { name: string; text: string };

export type AppMap = {
	/** The part below the file's first `---`: what the voice and the Agent are given. */
	body: string;
	/** Every `move:` and `control:` mark, in the order they appear. */
	moves: string[];
	controls: string[];
	/** Each stage's "Say:" list, as written (no quotes). */
	say: Record<StageId, string[]>;
	/** The bar's lines (More, Heads-up, Quiet). */
	bar: MapLine[];
};

/** What Details shows for the stage on screen. */
export type TalkSheet = { stage: string; say: string[]; bar: MapLine[] };

/** Every move the voice can hand to the app: the steering moves, the talk level, the score moves and Build mix. */
export function voiceMoves(): string[] {
	return [...STEERING_TOOLS.map((tool) => tool.name), TALK_LEVEL_MOVE, ...Object.values(SCORE_MOVE_NAMES), BUILD_MIX_MOVE];
}

/**
 * The controls the map may name, each with the words that put it on screen and the file that holds them. The map test
 * reads each file, so a control renamed or taken away fails it.
 */
export const APP_CONTROLS: Record<string, { file: string; has: string[] }> = {
	cut_steps: { file: 'src/lib/domain/stages.ts', has: ["label: 'Picture'", "label: 'Editor'", "label: 'Sound'", "label: 'Deliver'"] },
	score_takes: { file: 'src/lib/ui/cut/SoundStep.svelte', has: ["'Score takes'"] },
	build_mix: { file: 'src/lib/ui/cut/SoundStep.svelte', has: ["'Build mix'"] },
	more: { file: 'src/lib/ui/chat/AgentChat.svelte', has: ["'More'"] },
	talk_level: { file: 'src/lib/domain/heads-up.ts', has: ["label: 'On'", "label: 'Quiet'", "label: 'Only when I ask'"] },
	details: { file: 'src/routes/+page.svelte', has: ['aria-label="Details"'] }
};

const MARK = /`(move|control):([a-z_]+)`/g;

/** Strips the marks for reading aloud or on screen: "Build mix `control:build_mix`" → "Build mix". */
export const unmarked = (text: string) => text.replace(/\s*`(?:move|control):[a-z_]+`/g, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

export function parseAppMap(file: string): AppMap {
	const text = file.replace(/\r\n/g, '\n');
	const rule = text.search(/^---$/m);
	const body = (rule < 0 ? text : text.slice(rule + 3)).trim();
	const moves: string[] = [];
	const controls: string[] = [];
	for (const [, kind, name] of body.matchAll(MARK)) (kind === 'move' ? moves : controls).push(name);

	const say = Object.fromEntries(STAGES.map((stage) => [stage.id, [] as string[]])) as Record<StageId, string[]>;
	const bar: MapLine[] = [];
	for (const section of body.split(/^## /m).slice(1)) {
		const [title, ...rest] = section.split('\n');
		const name = title.trim();
		const stage = STAGES.find((entry) => entry.label === name);
		if (stage) {
			const at = rest.findIndex((line) => line.trim() === 'Say:');
			if (at >= 0) {
				for (const line of rest.slice(at + 1)) {
					const said = /^- "(.+)"\s*$/.exec(line.trim());
					if (said) say[stage.id].push(said[1]);
					else if (line.trim()) break;
				}
			}
		} else if (name === 'The bar') {
			// "- **More** `control:more`: what it does", carried on onto indented lines.
			for (const line of rest) {
				const item = /^- \*\*(.+?)\*\*(.*)$/.exec(line);
				if (item) bar.push({ name: item[1], text: item[2] });
				else if (/^\s+\S/.test(line) && bar.length) bar.at(-1)!.text += ` ${line.trim()}`;
			}
		}
	}
	return { body, moves, controls, say, bar: bar.map((line) => ({ name: line.name, text: unmarked(line.text).replace(/^:\s*/, '') })) };
}

/** The "Talk to the Agent" list for a stage (Story when none is open). */
export function talkSheet(map: Pick<AppMap, 'say' | 'bar'>, stage: StageId | null): TalkSheet {
	const id = stage ?? 'story';
	return { stage: STAGES.find((entry) => entry.id === id)!.label, say: map.say[id] ?? [], bar: map.bar };
}

/** The map as the voice and the Agent are told it, under one line saying what it is. */
export function mapBrief(body: string): string {
	return body ? `Where everything is in the app. A \`move:\` mark is a move the voice hands to the app (by its name, underscores for spaces), done at once; a \`control:\` mark is a button or panel on screen.\n\n${body}` : '';
}
