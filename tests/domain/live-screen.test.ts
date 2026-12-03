import { describe, expect, test } from 'bun:test';
import { SETTLE_MS, followScreen, followStart, screenAppend, screenLine, type FollowState } from '../../src/lib/domain/live-screen';
import { projectSchema, productionStateSchema, type Project } from '../../src/lib/domain/schemas';
import type { ScreenState } from '../../src/lib/domain/screen-context';

/**
 * Live chat 13 (#101 / V1S-578): the voice follows the screen during a call. One short line per settled screen goes
 * to the session as `session.instructions.append`; nothing while playing, only the newest line, never twice.
 */

const NOW = '2026-11-30T08:00:00.000Z';
const card = (id: string, order: number, extra: object = {}) => ({ card_id: id, group_id: 'g', order, title: id === 'a' ? 'Kai runs the stairs' : `Shot ${id}`, beat: 'x', purpose: 'Story', duration_ms: 2500, image_prompt: 'x', video_prompt: 'x', status: 'draft' as const, ...extra });
const video = (id: string, cardId: string) => ({ asset_id: id, card_id: cardId, kind: 'video' as const, name: `${id}.mp4`, mime_type: 'video/mp4', url: `/files/${id}.mp4`, duration_s: 5, created_at: NOW });

function project(): Project {
	return projectSchema.parse({
		schema_version: 1, project_id: 'p1', title: 'TR130', created_at: NOW, updated_at: NOW, version: 3,
		stage: { id: 'S0', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's1', title: 'TR130', brief: '', creative_focus: 'full room', created_by: 'test', created_at: NOW },
		review_room: { project_id: 'room', folder_id: 'f', code: 'TR130', show_code: 'BLR', shots: { a: { code: 'BLR_TR130_PCK_0030', folder_id: 'f' }, b: { code: 'BLR_TR130_PCK_0040', folder_id: 'f' } }, scenes: { g: { code: 'PCK', folder_id: 'f' } } },
		production: productionStateSchema.parse({
			groups: [{ group_id: 'g', name: 'Red and the pickup deadline', created_at: NOW }],
			cards: [card('a', 0, { pick_take_id: 'a1' }), card('b', 1)],
			assets: [video('a1', 'a'), video('a2', 'a'), video('a3', 'a'), video('a4', 'a'), video('b1', 'b')],
			cuts: [{ cut_id: 'cut1', name: 'Main', version: 2, locked: false, created_at: NOW, updated_at: NOW, entries: [
				{ entry_id: 'e1', card_id: 'a', asset_id: 'a1', in_s: 0, out_s: 4 }, { entry_id: 'e2', card_id: 'b', asset_id: 'b1', in_s: 0, out_s: 5 }
			] }]
		})
	});
}

const shots = (over: Partial<ScreenState> = {}): ScreenState => ({ stage: 'shots', shot_id: 'a', scene_id: null, take_id: 'a2', take_time_s: 3.2, cut: null, ...over });

describe('the line', () => {
	test('the shot, the take and the viewer playhead, short codes', () => {
		expect(screenLine(project(), shots())).toBe('On screen now: Shots, PCK_0030 "Kai runs the stairs", take 2 of 4 at 0:03.');
		expect(screenLine(project(), shots({ take_id: 'a1', take_time_s: null }))).toBe('On screen now: Shots, PCK_0030 "Kai runs the stairs", take 1 of 4, the pick.');
		expect(screenLine(project(), shots({ take_id: null, take_time_s: null }))).toBe('On screen now: Shots, PCK_0030 "Kai runs the stairs", the pick is take 1 of 4.');
		expect(screenLine(project(), shots({ shot_id: 'b', take_id: null, take_time_s: null }))).toBe('On screen now: Shots, PCK_0040 "Shot b", the pick is take 1 of 1.');
	});
	test('a scene, nothing selected, another stage, the cut and its playhead', () => {
		expect(screenLine(project(), shots({ shot_id: null, take_id: null, scene_id: 'g' }))).toBe('On screen now: Shots, scene PCK "Red and the pickup deadline".');
		expect(screenLine(project(), shots({ shot_id: null, take_id: null }))).toBe('On screen now: Shots, nothing selected.');
		expect(screenLine(project(), { stage: 'story', shot_id: null, scene_id: null, take_id: null, cut: null })).toBe('On screen now: Story, nothing selected.');
		expect(screenLine(project(), { stage: 'cut', cut: { cut_id: 'cut1', version: null, time_s: 6.4 } })).toBe('On screen now: Cut, cut "Main" v2 at 0:06, in PCK_0040 "Shot b", shot 2 of 2.');
		expect(screenLine(project(), null)).toBeNull();
	});
	test("Cut's step and the open panels come first (#159), so \"here\" resolves", () => {
		expect(screenLine(project(), { stage: 'cut', step: 'sound', panels: ['score', 'details'], cut: { cut_id: 'cut1', version: null, time_s: 6.4 } })).toBe('On screen now: Cut, Sound step, Score takes open, Details open, cut "Main" v2 at 0:06, in PCK_0040 "Shot b", shot 2 of 2.');
		// Score takes lives on Cut: off it, only Details is named.
		expect(screenLine(project(), { stage: 'story', panels: ['score', 'details'], cut: null })).toBe('On screen now: Story, Details open, nothing selected.');
	});
	test('kept short: every line stays in the session for the call', () => {
		expect(screenLine(project(), shots())!.length).toBeLessThan(120);
	});
});

describe('the debounced appends', () => {
	/** A call: ticks every 250 ms; returns the events that would go to the session, with when. */
	function run(ticks: { at: number; screen: ScreenState | null; playing?: boolean }[], opened: string | null = null) {
		let state: FollowState = followStart(opened, 0);
		const sent: { at: number; event: ReturnType<typeof screenAppend> }[] = [];
		for (const tick of ticks) {
			const step = followScreen(state, { line: tick.screen ? screenLine(project(), tick.screen) : null, playing: tick.playing ?? false, now: tick.at });
			state = step.state;
			if (step.send) sent.push({ at: tick.at, event: screenAppend(step.send, `csp_screen_${sent.length + 1}`) });
		}
		return sent;
	}
	const every = (from: number, to: number, screen: ScreenState, playing = false) => Array.from({ length: Math.floor((to - from) / 250) + 1 }, (_, i) => ({ at: from + i * 250, screen, playing }));

	test('a new selection goes out about a second after it settles, as a session-wide instructions append', () => {
		const opened = screenLine(project(), shots({ shot_id: null, take_id: null }));
		const sent = run([...every(0, 1000, shots({ shot_id: null, take_id: null })), ...every(1250, 3000, shots({ take_id: 'a2', take_time_s: 0 }))], opened);
		expect(sent).toEqual([{ at: 2250, event: { type: 'session.instructions.append', event_id: 'csp_screen_1', delegation_id: null, content: 'On screen now: Shots, PCK_0030 "Kai runs the stairs", take 2 of 4 at 0:00.' } }]);
		expect(sent[0].at - 1250).toBeGreaterThanOrEqual(SETTLE_MS);
		expect(sent[0].at - 1250).toBeLessThanOrEqual(2000);
	});
	test('nothing while it plays; the paused playhead goes out a second after it stops', () => {
		const playing = Array.from({ length: 12 }, (_, i) => ({ at: i * 250, screen: shots({ take_time_s: i * 0.25 }), playing: true }));
		const sent = run([...playing, ...every(3000, 5000, shots({ take_time_s: 2.75 }))]);
		expect(sent.map((entry) => [entry.at, entry.event.content])).toEqual([[3750, 'On screen now: Shots, PCK_0030 "Kai runs the stairs", take 2 of 4 at 0:03.']]);
	});
	test('only the newest line: flicking through takes sends just the one it lands on', () => {
		const sent = run([
			{ at: 0, screen: shots({ take_id: 'a1', take_time_s: 0 }) }, { at: 250, screen: shots({ take_id: 'a2', take_time_s: 0 }) },
			{ at: 500, screen: shots({ take_id: 'a3', take_time_s: 0 }) }, ...every(750, 2500, shots({ take_id: 'a4', take_time_s: 0 }))
		]);
		expect(sent.map((entry) => entry.event.content)).toEqual(['On screen now: Shots, PCK_0030 "Kai runs the stairs", take 4 of 4 at 0:00.']);
	});
	test('the screen the session opened with, or one already sent, is not sent again', () => {
		const opened = screenLine(project(), shots());
		expect(run(every(0, 5000, shots()), opened)).toEqual([]);
		const back = run([...every(0, 2000, shots({ take_id: 'a3' })), ...every(2250, 4000, shots({ take_id: 'a3' }))]);
		expect(back).toHaveLength(1);
	});
});
