import { describe, expect, test } from 'bun:test';
import { STEERING_TOOLS, joinUndos, movesHere, parseSteering, scenesNamed, shotsNamed, steer, steerStateOf, steeringBrief, steeringCommentary, type SteerState, type SteerUndo, type SteeringCall } from '../../src/lib/domain/live-steering';
import { projectSchema, productionStateSchema, type Project } from '../../src/lib/domain/schemas';

/** Live chat 8 (#95 / V1S-573): the voice's moves, read from the operator's words and checked against the app. */

const NOW = '2026-11-30T08:00:00.000Z';
const card = (id: string, order: number, extra: object = {}) => ({ card_id: id, group_id: 'g', order, title: `Shot ${id}`, beat: `Kai ${id}`, purpose: 'Story', duration_ms: 2500, image_prompt: 'x', video_prompt: 'x', status: 'draft' as const, ...extra });
const video = (id: string, cardId: string, extra: object = {}) => ({ asset_id: id, card_id: cardId, kind: 'video' as const, name: `${id}.mp4`, mime_type: 'video/mp4', url: `/files/${id}.mp4`, created_at: NOW, ...extra });

function project(): Project {
	return projectSchema.parse({
		schema_version: 1, project_id: 'p1', title: 'Blood Rush trailer', created_at: NOW, updated_at: NOW, version: 3,
		stage: { id: 'S0', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's1', title: 'TR130', brief: '', creative_focus: 'full room', created_by: 'test', created_at: NOW },
		review_room: {
			project_id: 'room', folder_id: 'f', code: 'TR130', show_code: 'BLR',
			shots: { a: { code: 'BLR_TR130_DRP_0040', folder_id: 'f' }, b: { code: 'BLR_TR130_DRP_0050', folder_id: 'f' }, c: { code: 'BLR_TR130_VHS_0010', folder_id: 'f' }, d: { code: 'BLR_TR130_VHS_0040', folder_id: 'f' } },
			scenes: { g: { code: 'DRP', folder_id: 'f' } }
		},
		production: productionStateSchema.parse({
			groups: [{ group_id: 'g', name: 'The sealed drop', created_at: NOW }],
			cards: [card('a', 0, { pick_take_id: 'a2' }), card('b', 1), card('c', 2, { pick_take_id: 'c1' }), card('d', 3)],
			assets: [video('a1', 'a'), video('a2', 'a'), video('a3', 'a'), video('a4', 'a', { rejected: true }), video('c1', 'c', { review_room: { asset_id: 'ra', version_id: 'rv', version: 1, code: 'BLR_TR130_VHS_0010' } }), video('c2', 'c')]
		})
	});
}

const screen = { stage: 'shots' as const, shot_id: 'a', scene_id: null, take_id: 'a2', viewer: true };
const playback = { surface: 'viewer' as const, playing: true, time_s: 42, length_s: 60 };
const state = (over: Partial<SteerState> = {}): SteerState => ({ ...steerStateOf(project(), screen, playback, null), ...over });
const call = (name: SteeringCall['name'], args: Record<string, unknown> = {}): SteeringCall => ({ name, arguments: args });
const reason = (result: ReturnType<typeof steer>) => (result.ok ? null : result.reason);

describe('the tool list holds only the moves', () => {
	test('twenty-four moves, each a function tool, nothing that renders, writes to Notion or Review Room, or spends', () => {
		expect(STEERING_TOOLS.map((tool) => tool.name)).toEqual(['play', 'pause', 'seek', 'go_to_stage', 'open_shot', 'open_scene', 'select_take', 'next_take', 'previous_take', 'next_shot', 'previous_shot', 'mark_pick', 'find_shot', 'select_entries', 'loop', 'mute', 'latest_cut', 'put_marker', 'answer_note', 'go_to_step', 'open_score', 'open_build_mix', 'open_details', 'undo']);
		for (const tool of STEERING_TOOLS) expect(tool.type).toBe('function');
		expect(JSON.stringify(STEERING_TOOLS)).not.toMatch(/render|notion|review room|higgsfield|credit/i);
		expect(steeringBrief().split('\n')).toHaveLength(24);
	});
});

describe('the state', () => {
	test('shots in board order with their codes, takes numbered, picks and Review Room takes; coded scenes', () => {
		const s = state();
		expect(s.where).toBe('TR130');
		expect(s.shots.map((shot) => [shot.code, shot.takes, shot.pick_id])).toEqual([
			['BLR_TR130_DRP_0040', ['a1', 'a2', 'a3', 'a4'], 'a2'], ['BLR_TR130_DRP_0050', [], null], ['BLR_TR130_VHS_0010', ['c1', 'c2'], 'c1'], ['BLR_TR130_VHS_0040', [], null]
		]);
		expect(s.shots[2].room_takes).toEqual(['c1']);
		expect(s.shots[0].rejected).toEqual(['a4']);
		expect(s.scenes).toEqual([{ group_id: 'g', code: 'DRP', title: 'The sealed drop' }]);
	});
	test('a shot is named by its whole code, its short code, or its letters and number', () => {
		const shots = state().shots;
		expect(shotsNamed(shots, 'BLR_TR130_DRP_0040').map((shot) => shot.card_id)).toEqual(['a']);
		expect(shotsNamed(shots, 'DRP_0040').map((shot) => shot.card_id)).toEqual(['a']);
		expect(shotsNamed(shots, 'DRP40').map((shot) => shot.card_id)).toEqual(['a']);
		expect(shotsNamed(shots, '40').map((shot) => shot.card_id)).toEqual(['a', 'd']);
		expect(shotsNamed(shots, 'DRP0041')).toEqual([]);
	});
});

describe('play and pause', () => {
	test('pause, undone by play; play, undone by pause', () => {
		expect(steer(call('pause'), state())).toEqual({ ok: true, action: [{ type: 'pause' }], undo: { actions: [{ type: 'play' }], what: 'the pause' }, say: 'Paused at 0:42.' });
		expect(steer(call('play'), state({ playback: { ...playback, playing: false } }))).toEqual({ ok: true, action: [{ type: 'play' }], undo: { actions: [{ type: 'pause' }], what: 'playing' }, say: 'Playing.' });
	});
	test('refused: nothing open, already playing, already paused', () => {
		expect(reason(steer(call('play'), state({ playback: null })))).toBe('Nothing is open to play. Open a cut on the Cut stage, or a shot in the viewer.');
		expect(reason(steer(call('play'), state()))).toBe('It is already playing.');
		expect(reason(steer(call('pause'), state({ playback: { ...playback, playing: false } })))).toBe('It is already paused.');
	});
});

describe('seek', () => {
	test('by seconds and to a time, undone by going back to where it was; held inside the length', () => {
		expect(steer(call('seek', { by_s: -10 }), state())).toEqual({ ok: true, action: [{ type: 'seek', to_s: 32 }], undo: { actions: [{ type: 'seek', to_s: 42 }], what: 'the move to 0:32' }, say: 'At 0:32.' });
		expect(steer(call('seek', { to_s: 80 }), state())).toMatchObject({ ok: true, action: [{ type: 'seek', to_s: 60 }], say: 'At 1:00, the end.' });
		expect(steer(call('seek', { by_s: -100 }), state())).toMatchObject({ ok: true, action: [{ type: 'seek', to_s: 0 }], say: 'At 0:00, the start.' });
	});
	test('refused: nothing open, no time given', () => {
		expect(reason(steer(call('seek', { by_s: 5 }), state({ playback: null })))).toContain('Nothing is open to seek in');
		expect(reason(steer(call('seek'), state()))).toBe('Say where to: a time, or how many seconds back or forward.');
	});
});

describe('go to a stage', () => {
	test('by id or label, undone by the stage it was on', () => {
		expect(steer(call('go_to_stage', { stage: 'cut' }), state())).toEqual({ ok: true, action: [{ type: 'stage', stage: 'cut' }], undo: { actions: [{ type: 'stage', stage: 'shots' }], what: 'going to Cut' }, say: 'On Cut.' });
		expect(steer(call('go_to_stage', { stage: 'Story' }), state())).toMatchObject({ ok: true, action: [{ type: 'stage', stage: 'story' }] });
	});
	test('refused: no such stage, already there', () => {
		expect(reason(steer(call('go_to_stage', { stage: 'timeline' }), state()))).toBe("There's no stage called timeline. The stages are Story, Prep, Shots and Cut.");
		expect(reason(steer(call('go_to_stage', { stage: 'shots' }), state()))).toBe("We're already on Shots.");
	});
});

describe('open a shot', () => {
	test('by code; undone by the shot that was open, and the stage when it came from another', () => {
		expect(steer(call('open_shot', { code: 'DRP_0050' }), state())).toEqual({ ok: true, action: [{ type: 'shot', card_id: 'b' }], undo: { actions: [{ type: 'shot', card_id: 'a' }], what: 'opening DRP_0050' }, say: 'DRP_0050 is open, "Shot b".' });
		expect(steer(call('open_shot', { code: 'DRP_0050' }), state({ stage: 'cut', viewer: false, shot_id: null }))).toMatchObject({ undo: { actions: [{ type: 'shot', card_id: null }, { type: 'stage', stage: 'cut' }] } });
	});
	test('refused: a misheard code (with the nearest), two shots match, no code, already open', () => {
		expect(reason(steer(call('open_shot', { code: 'DRP_0041' }), state()))).toBe("I can't find DRP_0041 in TR130. The nearest is DRP_0040.");
		expect(reason(steer(call('open_shot', { code: 'QQQ_9999' }), state()))).toBe("I can't find QQQ_9999 in TR130.");
		expect(reason(steer(call('open_shot', { code: '40' }), state()))).toBe('2 shots match 40: DRP_0040, VHS_0040. Which one?');
		expect(reason(steer(call('open_shot', { code: ' ' }), state()))).toBe('Which shot? Say its code.');
		expect(reason(steer(call('open_shot', { code: 'DRP_0040' }), state()))).toBe('DRP_0040 is already open.');
	});
});

describe('open a scene', () => {
	test('by code on the canvas; undone by the board and the stage it was on', () => {
		expect(steer(call('open_scene', { code: 'drp' }), state())).toEqual({ ok: true, action: [{ type: 'scene', group_id: 'g' }], undo: { actions: [{ type: 'scene', group_id: null }, { type: 'stage', stage: 'shots' }], what: 'opening scene DRP' }, say: 'Scene DRP, "The sealed drop", is open on the canvas.' });
	});
	test('refused: no such scene (with the nearest), no code, already open', () => {
		expect(reason(steer(call('open_scene', { code: 'DRQ' }), state()))).toBe("I can't find a scene DRQ in TR130. The nearest is DRP.");
		expect(reason(steer(call('open_scene', { code: '' }), state()))).toBe('Which scene? Say its code.');
		expect(reason(steer(call('open_scene', { code: 'DRP' }), state({ scene_id: 'g' })))).toBe('Scene DRP is already open.');
	});
});

describe('a scene named loosely (the call of 2026-11-30)', () => {
	const scenes = [
		{ group_id: 'g1', code: 'PCK', title: 'Red and the pickup deadline' },
		{ group_id: 'g2', code: 'PTY', title: 'Amber at the wrong party' },
		{ group_id: 'g3', code: 'DRP', title: 'The sealed drop and the hood' },
		{ group_id: 'g4', code: 'RFS', title: 'The woods into the rainy roofs' }
	];
	const ids = (spoken: string) => scenesNamed(scenes, spoken).map((scene) => scene.code);
	test('"PACK", "P C K", "pick", a stammer and a title word all find PCK', () => {
		expect(ids('PCK')).toEqual(['PCK']);
		expect(ids('PACK')).toEqual(['PCK']);
		expect(ids('PICK')).toEqual(['PCK']);
		expect(ids('PAPCAAPCK')).toEqual(['PCK']);
		expect(ids('pickup')).toEqual(['PCK']);
		expect(ids('party')).toEqual(['PTY']);
		expect(ids('roofs')).toEqual(['RFS']);
		expect(ids('drop')).toEqual(['DRP']);
	});
	test('nothing like it finds nothing', () => {
		expect(ids('loglines')).toEqual([]);
		expect(ids('XYZ')).toEqual([]);
	});
	test('steered: "PACK" opens PCK; two matches ask which', () => {
		const s = state({ scenes });
		expect(steer(call('open_scene', { code: 'PACK', loose: true }), s)).toMatchObject({ ok: true, action: [{ type: 'scene', group_id: 'g1' }], say: 'Scene PCK, "Red and the pickup deadline", is open on the canvas.' });
		const both = state({ scenes: [...scenes, { group_id: 'g5', code: 'PKS', title: 'The parks' }] });
		expect(reason(steer(call('open_scene', { code: 'PACKS' }), both))).toBe('2 scenes could be PACKS: PCK, "Red and the pickup deadline"; PKS, "The parks". Which one?');
	});
	test('a bare word that names no scene is not a move (it goes to the Agent)', () => {
		const s = state({ scenes });
		expect(movesHere(parseSteering('Open PACK.')!, s)).toBe(true);
		expect(movesHere(parseSteering('Open loglines.')!, s)).toBe(false);
		expect(movesHere(parseSteering('Open scene XYZ.')!, s)).toBe(true); // asked for a scene by name: refused, not handed on
	});
});

describe('next and previous take', () => {
	test('from the take on screen, skipping rejected takes, round the ends; undone by the take that was on screen', () => {
		// Shot a: takes a1, a2 (the pick, on screen), a3, a4 (rejected).
		expect(steer(call('next_take'), state())).toEqual({ ok: true, action: [{ type: 'take', card_id: 'a', take_id: 'a3' }], undo: { actions: [{ type: 'take', card_id: 'a', take_id: 'a2' }], what: 'showing take 3' }, say: 'Take 3 of 4 of DRP_0040.' });
		expect(steer(call('previous_take'), state())).toMatchObject({ ok: true, action: [{ type: 'take', card_id: 'a', take_id: 'a1' }], say: 'Take 1 of 4 of DRP_0040.' });
		expect(steer(call('next_take'), state({ take_id: 'a3' }))).toMatchObject({ action: [{ take_id: 'a1' }], say: 'Back to the first: take 1 of 4 of DRP_0040.' });
		expect(steer(call('previous_take'), state({ take_id: 'a1' }))).toMatchObject({ action: [{ take_id: 'a3' }], say: 'Round to the last: take 3 of 4 of DRP_0040.' });
		// The viewer closed: from the pick.
		expect(steer(call('next_take'), state({ viewer: false, take_id: null }))).toMatchObject({ action: [{ take_id: 'a3' }] });
		expect(steer(call('previous_take'), state({ take_id: 'a3' }))).toMatchObject({ action: [{ take_id: 'a2' }], say: 'Take 2 of 4 of DRP_0040, the pick.' });
	});
	test('refused: no shot open, no takes', () => {
		expect(reason(steer(call('next_take'), state({ shot_id: null })))).toBe('No shot is open. Open one by its code first.');
		expect(reason(steer(call('previous_take'), state({ shot_id: 'b', take_id: null })))).toBe('DRP_0050 has no takes yet.');
	});
});

describe('next and previous shot', () => {
	test('along the board; undone by the shot that was open', () => {
		expect(steer(call('next_shot'), state())).toEqual({ ok: true, action: [{ type: 'shot', card_id: 'b' }], undo: { actions: [{ type: 'shot', card_id: 'a' }], what: 'opening DRP_0050' }, say: 'DRP_0050 is open, "Shot b".' });
		expect(steer(call('previous_shot'), state({ shot_id: 'c', take_id: null }))).toMatchObject({ action: [{ type: 'shot', card_id: 'b' }] });
		expect(steer(call('next_shot'), state({ shot_id: null, viewer: false, take_id: null }))).toMatchObject({ action: [{ type: 'shot', card_id: 'a' }] });
	});
	test('refused at the ends of the board', () => {
		expect(reason(steer(call('previous_shot'), state()))).toBe('DRP_0040 is the first shot on the board.');
		expect(reason(steer(call('next_shot'), state({ shot_id: 'd', take_id: null })))).toBe('VHS_0040 is the last shot on the board.');
	});
});

describe('select a take', () => {
	test('by number or the last, of the open shot or the shot named; undone by the take that was on screen', () => {
		expect(steer(call('select_take', { take: 1 }), state())).toEqual({ ok: true, action: [{ type: 'take', card_id: 'a', take_id: 'a1' }], undo: { actions: [{ type: 'take', card_id: 'a', take_id: 'a2' }], what: 'showing take 1' }, say: 'Take 1 of DRP_0040.' });
		expect(steer(call('select_take', { take: 'last' }), state())).toMatchObject({ action: [{ type: 'take', card_id: 'a', take_id: 'a4' }], say: 'Take 4 of DRP_0040.' });
		expect(steer(call('select_take', { take: 2, code: 'VHS_0010' }), state())).toMatchObject({ action: [{ type: 'take', card_id: 'c', take_id: 'c2' }], undo: { actions: [{ type: 'shot', card_id: 'a' }] } });
	});
	test('refused: no number, no shot open, no takes, no such take, already on screen, misheard shot', () => {
		expect(reason(steer(call('select_take'), state()))).toBe('Which take? Say its number.');
		expect(reason(steer(call('select_take', { take: 1 }), state({ shot_id: null, viewer: false })))).toBe('No shot is open. Open one by its code first.');
		expect(reason(steer(call('select_take', { take: 1 }), state({ shot_id: 'b' })))).toBe('DRP_0050 has no takes yet.');
		expect(reason(steer(call('select_take', { take: 5 }), state()))).toBe("DRP_0040 has 4 takes; there's no take 5.");
		expect(reason(steer(call('select_take', { take: 2 }), state()))).toBe('Take 2 of DRP_0040 is already on screen.');
		expect(reason(steer(call('select_take', { take: 1, code: 'DRP_0041' }), state()))).toBe("I can't find DRP_0041 in TR130. The nearest is DRP_0040.");
	});
});

describe('mark a pick', () => {
	test('the take on screen, or take N; undone by the pick it had', () => {
		expect(steer(call('mark_pick'), state({ take_id: 'a3' }))).toEqual({ ok: true, action: [{ type: 'pick', card_id: 'a', take_id: 'a3' }], undo: { actions: [{ type: 'pick', card_id: 'a', take_id: 'a2' }], what: 'the pick of take 3' }, say: 'Take 3 is the pick for DRP_0040 now.' });
		expect(steer(call('mark_pick', { take: 1 }), state())).toMatchObject({ ok: true, action: [{ type: 'pick', card_id: 'a', take_id: 'a1' }] });
	});
	test('refused: already the pick, no take on screen, no such take, a rejected take, a take in Review Room (a write outside)', () => {
		expect(reason(steer(call('mark_pick'), state()))).toBe('Take 2 is already the pick for DRP_0040.');
		expect(reason(steer(call('mark_pick'), state({ viewer: false })))).toBe('Which take of DRP_0040? Open one in the viewer, or say its number.');
		expect(reason(steer(call('mark_pick', { take: 5 }), state()))).toBe("DRP_0040 has 4 takes; there's no take 5.");
		expect(reason(steer(call('mark_pick', { take: 4 }), state()))).toBe("Take 4 of DRP_0040 is rejected, so it can't be the pick. Restore it on screen first.");
		expect(reason(steer(call('mark_pick'), state({ shot_id: 'c', take_id: 'c2' })))).toBe("VHS_0010's takes are in Review Room, so a pick there changes Review Room too. Click Pick on screen for that one.");
		expect(reason(steer(call('mark_pick'), state({ shot_id: null, viewer: false })))).toBe('No shot is open. Open one by its code first.');
	});
});

describe('undo', () => {
	test('applies the last move\'s inverse, with no redo', () => {
		const undo = { actions: [{ type: 'seek' as const, to_s: 42 }], what: 'the move to 0:32' };
		expect(steer(call('undo'), state({ undo }))).toEqual({ ok: true, action: undo.actions, undo: null, say: 'Undone: the move to 0:32.', undoing: true });
	});
	test('refused: nothing to undo; an unknown move is refused too', () => {
		expect(reason(steer(call('undo'), state()))).toBe('There is nothing to undo.');
		expect(reason(steer({ name: 'render' as never, arguments: {} }, state()))).toBe("That isn't something the app can do by voice.");
	});
});

describe('what the voice is told', () => {
	test('done, or done up to a refusal', () => {
		expect(steeringCommentary([steer(call('pause'), state())])).toBe('The app did it: Paused at 0:42. Say so in a word or two.');
		expect(steeringCommentary([steer(call('open_shot', { code: 'DRP_0041' }), state())])).toBe("The app couldn't do it: I can't find DRP_0041 in TR130. The nearest is DRP_0040. Tell the operator plainly, in a few words, and offer the nearest thing if there is one.");
		expect(steeringCommentary([steer(call('go_to_stage', { stage: 'cut' }), state()), steer(call('open_shot', { code: 'DRP_0041' }), state())]))
			.toBe("The app did: On Cut. Then it couldn't do the rest: I can't find DRP_0041 in TR130. The nearest is DRP_0040. Tell the operator plainly, in a few words, and offer the nearest thing if there is one.");
	});
});

describe('reading the operator\'s words', () => {
	const cases: [string, SteeringCall[] | null][] = [
		['Play.', [call('play')]],
		['Um, pause it.', [call('pause')]],
		['Stop there.', [call('pause')]],
		['Okay, go back ten seconds.', [call('seek', { by_s: -10 })]],
		['Skip ahead 5 seconds', [call('seek', { by_s: 5 })]],
		['rewind 2.5 seconds', [call('seek', { by_s: -2.5 })]],
		['Go forward a minute', [call('seek', { by_s: 60 })]],
		['Jump to 1:20.', [call('seek', { to_s: 80 })]],
		['go to one minute twenty', [call('seek', { to_s: 80 })]],
		['Go to 30 seconds in', [call('seek', { to_s: 30 })]],
		['Play it from the top.', [call('seek', { to_s: 0 }), call('play')]],
		['Go to Shots.', [call('go_to_stage', { stage: 'shots' })]],
		['Take me to the cut stage', [call('go_to_stage', { stage: 'cut' })]],
		['Can you open the story?', [call('go_to_stage', { stage: 'story' })]],
		['Open DRP_0040.', [call('open_shot', { code: 'DRP_0040' })]],
		['Open D-R-P zero zero four zero.', [call('open_shot', { code: 'DRP_0040' })]],
		['Pull up shot forty', [call('open_shot', { code: '40' })]],
		['open DRP oh oh forty', [call('open_shot', { code: 'DRP_0040' })]],
		['Open scene DRP.', [call('open_scene', { code: 'DRP' })]],
		['Show me take two.', [call('select_take', { take: 2 })]],
		['Select the second take', [call('select_take', { take: 2 })]],
		['Show me the last take of VHS_0010', [call('select_take', { take: 'last', code: 'VHS_0010' })]],
		['Mark that one.', [call('mark_pick')]],
		["That's the pick.", [call('mark_pick')]],
		['Make it the pick', [call('mark_pick')]],
		['Make take 2 the pick.', [call('mark_pick', { take: 2 })]],
		['Undo that.', [call('undo')]],
		['Go to Shots and open DRP_0040.', [call('go_to_stage', { stage: 'shots' }), call('open_shot', { code: 'DRP_0040' })]],
		['Yeah, that looks good. Pause.', [call('pause')]],
		// The call of 2026-11-30.
		['Open PACK.', [call('open_scene', { code: 'PACK', loose: true })]],
		['Open P C K', [call('open_scene', { code: 'PCK', loose: true })]],
		['open P-C-K', [call('open_scene', { code: 'PCK', loose: true })]],
		['Um, can we look at the P-C-K sequence', [call('open_scene', { code: 'PCK', loose: true })]],
		['Go to the pack scene.', [call('open_scene', { code: 'PACK', loose: true })]],
		['Open the PCK sequence', [call('open_scene', { code: 'PCK', loose: true })]],
		['Next take.', [call('next_take')]],
		['Show me the next take', [call('next_take')]],
		['The other one.', [call('next_take')]],
		['Previous take', [call('previous_take')]],
		['Go back a take.', [call('previous_take')]],
		['the take before', [call('previous_take')]],
		['Next shot.', [call('next_shot')]],
		['Go to the previous shot', [call('previous_shot')]],
		['Next take then mark it', [call('next_take'), call('mark_pick')]],
		['Open it.', null],
		// Work for the Agent, not a move.
		['Write the prompt for DRP_0040.', null],
		['Open DRP_0040 and write its prompt.', null],
		['Pitch me three loglines', null],
		['Let me watch it.', null],
		['Does this sequence work?', null],
		['Go back.', null],
		['', null]
	];
	for (const [said, expected] of cases) test(JSON.stringify(said), () => expect(parseSteering(said)).toEqual(expected));
});

// --- Live chat 14 (#102 / V1S-579): find, entries, loop, mute, the latest cut ---------------------------------

const shotRow = (card_id: string, code: string, title: string, beat = title, scene = '', tags = '') => ({ card_id, code, title, takes: [], pick_id: null, room_takes: [], rejected: [], beat, scene, tags });
const party = [
	shotRow('p1', 'BLR_TR130_PTY_0010', 'Amber at the party', 'Kai pours Amber into a cup at the party', 'PTY Amber at the wrong party'),
	shotRow('k1', 'BLR_TR130_PCK_0010', 'Restraint slips', 'In the bathroom after the party Kai drinks the red Blood Rush vial', 'PCK Red and the pickup deadline'),
	shotRow('k2', 'BLR_TR130_PCK_0020', 'Across the boundary', 'Kai lands on the far roof', 'PCK Red and the pickup deadline'),
	shotRow('m1', 'BLR_TR130_TER_0010', 'The first tear', 'Mara cries a black tear in the mirror', 'TER The first tear and the bet', 'bathroom mirror; woman; black tear')
];
/** A cut of 55 entries: k1 is entry 47 (it plays at 92 s), each entry 2 s long. */
const cutEntries = Array.from({ length: 55 }, (_, i) => ({ id: `e${i + 1}`, card_id: i === 46 ? 'k1' : i === 47 ? 'k2' : 'p1', start_s: i * 2 }));
const cutPlayback = { surface: 'cut' as const, playing: false, time_s: 10, length_s: 110, looping: false, muted: false, entries: cutEntries, picked: [] as string[] };
const cuts = [{ cut_id: 'c1', name: 'Cut 1', created_at: '2026-11-20T08:00:00.000Z' }, { cut_id: 'c3', name: 'Cut 3', created_at: '2026-11-29T08:00:00.000Z' }, { cut_id: 'c2', name: 'Cut 2', created_at: '2026-11-25T08:00:00.000Z' }];
const onCut = (over: Partial<SteerState> = {}) => state({ stage: 'cut', viewer: false, shot_id: null, take_id: null, shots: party, playback: cutPlayback, cuts, cut_id: 'c1', ...over });

describe('find a shot by what is in it', () => {
	test('the words meet its title, what happens and its scene: in the cut playing it goes to that entry, picked', () => {
		const result = steer(call('find_shot', { query: 'the part when he drinks the red vial in the bathroom' }), onCut());
		expect(result).toEqual({
			ok: true,
			action: [{ type: 'entries', ids: ['e47'] }, { type: 'seek', to_s: 92 }],
			undo: { actions: [{ type: 'entries', ids: [] }, { type: 'seek', to_s: 10 }], what: 'going to entry 47' },
			say: 'Found it: entry 47, PCK_0010, "Restraint slips".'
		});
	});
	test('the fast model\'s code wins over the words; off the cut it opens the shot, undone by what was open', () => {
		const result = steer(call('find_shot', { query: 'the red vial', codes: ['PCK_0010'] }), state({ shots: party, shot_id: null, viewer: false }));
		expect(result.ok && result.action).toEqual([{ type: 'shot', card_id: 'k1' }]);
		expect(result.ok && result.say).toBe('Found it: PCK_0010, "Restraint slips", is open.');
	});
	test('a code no word of the ask supports is a guess: asked about, never opened', () => {
		const bare = onCut({ shots: party.map((entry) => (entry.card_id === 'k1' ? { ...entry, beat: 'Restraint slips' } : entry)) });
		expect(reason(steer(call('find_shot', { query: 'the vial in the bathroom', codes: ['PCK_0010'] }), bare))).toBe('I\'m not sure. Maybe PCK_0010, "Restraint slips"? Nothing in its name says so; say the code to open one.');
	});
	test('two close matches, or two codes, are asked between', () => {
		expect(reason(steer(call('find_shot', { query: 'bathroom', codes: ['PCK_0010', 'TER_0010'] }), onCut()))).toBe('Two shots could be it: PCK_0010, "Restraint slips", or TER_0010, "The first tear". Which one?');
		expect(reason(steer(call('find_shot', { query: 'the bathroom' }), onCut()))).toMatch(/^Two shots could be it: /);
	});
	test('refused: nothing like it, or nothing said', () => {
		expect(reason(steer(call('find_shot', { query: 'the car chase on the bridge' }), onCut()))).toBe('I can\'t find a shot like "the car chase on the bridge" in TR130. Say a word from its title, or its code.');
		expect(reason(steer(call('find_shot', {}), onCut()))).toBe('Which shot? Say what happens in it, or its code.');
	});
});

describe('select a range of the cut', () => {
	test('entries 47 to 51 are picked and the playhead goes to 47; undone by the picks and the playhead before', () => {
		const result = steer(call('select_entries', { from: 47, to: 51 }), onCut());
		expect(result).toEqual({
			ok: true,
			action: [{ type: 'entries', ids: ['e47', 'e48', 'e49', 'e50', 'e51'] }, { type: 'seek', to_s: 92 }],
			undo: { actions: [{ type: 'entries', ids: [] }, { type: 'seek', to_s: 10 }], what: 'the selection of entries 47 to 51' },
			say: 'Entries 47 to 51 are selected.'
		});
		expect(steer(call('select_entries', { from: 51, to: 47 }), onCut())).toEqual(result);
		expect(steer(call('select_entries', { from: 3, to: 3 }), onCut()).ok && 'Entry 3 is selected.').toBeTruthy();
	});
	test('refused: past the end, or no cut open', () => {
		expect(reason(steer(call('select_entries', { from: 50, to: 60 }), onCut()))).toBe('The cut has 55 entries; there\'s no entry 60.');
		expect(reason(steer(call('select_entries', { from: 1, to: 2 }), state()))).toBe('No cut is open to select from. Open one on the Cut stage; its entries are numbered from 1.');
	});
});

describe('loop', () => {
	test('loops the picked entries, said back by their numbers; undone by turning it off', () => {
		const picked = onCut({ playback: { ...cutPlayback, picked: ['e47', 'e48', 'e49', 'e50', 'e51'] } });
		expect(steer(call('loop', { on: true }), picked)).toEqual({ ok: true, action: [{ type: 'loop', on: true }], undo: { actions: [{ type: 'loop', on: false }], what: 'the loop' }, say: 'Looping entries 47 to 51.' });
		expect(steer(call('loop', {}), onCut()).ok && (steer(call('loop', {}), onCut()) as { say: string }).say).toBe('Looping the entry under the playhead.');
	});
	test('off, already on (no move, nothing to undo), and refused on the viewer', () => {
		expect(steer(call('loop', { on: false }), onCut({ playback: { ...cutPlayback, looping: true } }))).toMatchObject({ ok: true, action: [{ type: 'loop', on: false }], say: 'Loop off.' });
		expect(steer(call('loop', {}), onCut({ playback: { ...cutPlayback, looping: true } }))).toEqual({ ok: true, action: [], undo: null, say: 'Already looping the entry under the playhead.' });
		expect(reason(steer(call('loop', {}), state()))).toBe('Only a cut or a selection loops. Open a cut on the Cut stage first.');
	});
});

describe('mute and unmute', () => {
	test('mutes, undone by the sound coming back; unmutes', () => {
		expect(steer(call('mute', { on: true }), onCut())).toEqual({ ok: true, action: [{ type: 'mute', on: true }], undo: { actions: [{ type: 'mute', on: false }], what: 'the mute' }, say: 'Muted.' });
		expect(steer(call('mute', { on: false }), onCut({ playback: { ...cutPlayback, muted: true } }))).toMatchObject({ ok: true, action: [{ type: 'mute', on: false }], say: 'Sound on.' });
	});
	test('already muted is no move; refused with no player that has sound', () => {
		expect(steer(call('mute', {}), onCut({ playback: { ...cutPlayback, muted: true } }))).toEqual({ ok: true, action: [], undo: null, say: 'Already muted.' });
		expect(reason(steer(call('mute', {}), state()))).toBe('Nothing with sound is open to mute.');
		expect(reason(steer(call('mute', {}), state({ playback: null })))).toBe('Nothing with sound is open to mute.');
	});
});

describe('go to the latest cut', () => {
	test('the newest cut by when it was made, on Cut; undone by the cut and the stage before', () => {
		expect(steer(call('latest_cut'), onCut({ stage: 'shots' }))).toEqual({
			ok: true, action: [{ type: 'cut', cut_id: 'c3' }],
			undo: { actions: [{ type: 'cut', cut_id: 'c1' }, { type: 'stage', stage: 'shots' }], what: 'opening Cut 3' },
			say: 'Cut 3, the latest cut, is open on Cut.'
		});
	});
	test('already open is no move; no cuts is refused', () => {
		expect(steer(call('latest_cut'), onCut({ cut_id: 'c3' }))).toEqual({ ok: true, action: [], undo: null, say: 'Cut 3, the latest cut, is already open.' });
		expect(reason(steer(call('latest_cut'), onCut({ cuts: [] })))).toBe('TR130 has no cuts yet. Make one from a selection on Shots.');
	});
	test('the state lists the project\'s cuts and the one open', () => {
		const s = steerStateOf(project(), { ...screen, cut_id: 'c9' }, null, null);
		expect(s.cuts).toEqual([]);
		expect(s.cut_id).toBe('c9');
		expect(s.shots[0]).toMatchObject({ beat: 'Kai a', scene: 'DRP The sealed drop', tags: '' });
	});
});

describe('one ask is one undo step', () => {
	test('the moves it added join, the last one undone first', () => {
		const one: SteerUndo = { actions: [{ type: 'seek', to_s: 1 }], what: 'the move to 0:01' };
		const select: SteerUndo = { actions: [{ type: 'entries', ids: [] }], what: 'the selection of entries 47 to 51' };
		const loop: SteerUndo = { actions: [{ type: 'loop', on: false }], what: 'the loop' };
		const mute: SteerUndo = { actions: [{ type: 'mute', on: false }], what: 'the mute' };
		expect(joinUndos([one, select, loop, mute], 1)).toEqual([one, { actions: [{ type: 'mute', on: false }, { type: 'loop', on: false }, { type: 'entries', ids: [] }], what: 'the selection of entries 47 to 51, the loop and the mute' }]);
		expect(joinUndos([one, select], 1)).toEqual([one, select]);
	});
});

describe('reading the new moves from the operator\'s words', () => {
	const cases: [string, SteeringCall[] | null][] = [
		['Isolate entries forty-seven through fifty-one and loop it without sound.', [
			{ name: 'select_entries', arguments: { from: 47, to: 51 } }, { name: 'loop', arguments: { on: true } }, { name: 'mute', arguments: { on: true } }
		]],
		['entries 47 to 51', [{ name: 'select_entries', arguments: { from: 47, to: 51 } }]],
		['loop entries 3 to 5', [{ name: 'select_entries', arguments: { from: 3, to: 5 } }, { name: 'loop', arguments: { on: true } }]],
		['Loop it.', [{ name: 'loop', arguments: { on: true } }]],
		['Stop looping.', [{ name: 'loop', arguments: { on: false } }]],
		['Mute.', [{ name: 'mute', arguments: { on: true } }]],
		['Turn the sound back on.', [{ name: 'mute', arguments: { on: false } }]],
		['Unmute it.', [{ name: 'mute', arguments: { on: false } }]],
		['Go to the latest cut.', [{ name: 'latest_cut', arguments: {} }]],
		['Can we open our most recent cut?', [{ name: 'latest_cut', arguments: {} }]],
		// Natural speech the regex leaves to the fast model.
		['find the part when he drinks the red vial in the bathroom', null]
	];
	for (const [said, expected] of cases) test(JSON.stringify(said), () => expect(parseSteering(said)).toEqual(expected));
	test('"can we go to the cut, the latest cut" reads as a loose scene name that names no scene, so it is no move here', () => {
		const calls = parseSteering('can we go to the cut, the latest cut')!;
		expect(calls.map((entry) => entry.name)).toEqual(['open_scene']);
		expect(movesHere(calls, onCut())).toBe(false);
	});
});

describe('put a marker here (Editor 2)', () => {
	test('a marker at the playhead\'s frame of the open cut version, undone by taking it off', () => {
		const result = steer(call('put_marker', { kind: 'continuity', note: ' the cup jumps ' }), onCut({ cut_version: 2, playback: { ...cutPlayback, time_s: 10, fps: 25 } }));
		if (!result.ok) throw new Error(result.reason);
		const [action] = result.action;
		expect(action).toMatchObject({ type: 'add_marker', cut_id: 'c1', version: 2, frame: 250, fps: 25, kind: 'continuity', note: 'the cup jumps' });
		const id = action.type === 'add_marker' ? action.marker_id : '';
		expect(id).toBeTruthy();
		expect(result.undo).toEqual({ actions: [{ type: 'remove_marker', cut_id: 'c1', marker_id: id }], what: 'the marker at 0:10' });
		expect(result.say).toBe('Continuity marker at 0:10: "the cup jumps".');
	});
	test('a plain note at 24 fps when the player gives no rate; an unknown kind is a note', () => {
		const result = steer(call('put_marker', { kind: 'praise' }), onCut({ cut_version: 1 }));
		expect(result.ok && result.action[0]).toMatchObject({ kind: 'note', frame: 240, fps: 24, note: '' });
		expect(result.ok && result.say).toBe('Marker at 0:10.');
	});
	test('refused with no cut open', () => {
		expect(reason(steer(call('put_marker'), state()))).toBe('Markers go on a cut. Open one on the Cut stage first.');
		expect(reason(steer(call('put_marker'), onCut({ cut_version: null })))).toBe('Markers go on a cut. Open one on the Cut stage first.');
	});
	const said: [string, SteeringCall[] | null][] = [
		['Put a marker here.', [{ name: 'put_marker', arguments: {} }]],
		['Mark this frame', [{ name: 'put_marker', arguments: {} }]],
		['drop a continuity marker', [{ name: 'put_marker', arguments: { kind: 'continuity' } }]],
		['Put a technical marker here: her hand morphs', [{ name: 'put_marker', arguments: { kind: 'technical', note: 'her hand morphs' } }]],
		['marker here saying the cup moved', [{ name: 'put_marker', arguments: { note: 'the cup moved' } }]],
		['Mark that one.', [{ name: 'mark_pick', arguments: {} }]],
		['markers please', null]
	];
	for (const [words, expected] of said) test(JSON.stringify(words), () => expect(parseSteering(words)).toEqual(expected));
});

describe('the app map moves (#159): Cut\'s steps, Score takes, Build mix, Details', () => {
	test('read from the words', () => {
		expect(parseSteering('Go to Sound.')).toEqual([call('go_to_step', { step: 'sound' })]);
		expect(parseSteering('take me to the deliver step')).toEqual([call('go_to_step', { step: 'deliver' })]);
		expect(parseSteering('open the editor')).toEqual([call('go_to_step', { step: 'editor' })]);
		for (const said of ["Let's do a mix.", 'build the mix', 'mix it', 'can we do the mix', 'show me build mix']) expect(parseSteering(said)).toEqual([call('open_build_mix')]);
		for (const said of ['open details', 'What can I say here?']) expect(parseSteering(said)).toEqual([call('open_details', { open: true })]);
		expect(parseSteering('close the details')).toEqual([call('open_details', { open: false })]);
		// Sound as a step is not the sound being turned on.
		expect(parseSteering('sound on')).toEqual([call('mute', { on: false })]);
	});

	test('go to a step: the view, undone back to the view before; refused on the step already open', () => {
		expect(steer(call('go_to_step', { step: 'sound' }), onCut({ tab: 'cuts' }))).toEqual({
			ok: true, action: [{ type: 'view', tab: 'sound' }], undo: { actions: [{ type: 'view', tab: 'cuts' }], what: 'going to Sound' }, say: 'On Cut, Sound.'
		});
		expect(steer(call('go_to_step', { step: 'picture' }), state({ tab: 'beats' }))).toMatchObject({ ok: true, action: [{ type: 'view', tab: 'cuts' }] });
		expect(reason(steer(call('go_to_step', { step: 'sound' }), onCut({ tab: 'sound' })))).toBe("We're already on Sound.");
		expect(reason(steer(call('go_to_step', { step: 'mixdown' }), onCut()))).toBe("There's no Cut step called mixdown. Cut's steps are Picture, Editor, Sound and Deliver.");
	});

	test('open Score takes from anywhere: the latest cut when none is open, then the panel on Sound', () => {
		expect(steer(call('open_score'), state({ cuts, cut_id: null, tab: 'beats' }))).toEqual({
			ok: true, action: [{ type: 'cut', cut_id: 'c3' }, { type: 'panel', panel: 'score', open: true }],
			undo: { actions: [{ type: 'view', tab: 'beats' }], what: 'opening Score takes' }, say: 'Score takes is open, on Cut, Sound.'
		});
		expect(steer(call('open_score'), onCut({ tab: 'sound' }))).toMatchObject({ ok: true, action: [{ type: 'panel', panel: 'score', open: true }], undo: null });
		expect(steer(call('open_score'), onCut({ panels: { score: true } }))).toEqual({ ok: true, action: [], undo: null, say: 'Score takes is already open.' });
		expect(reason(steer(call('open_score'), state({ cuts: [], cut_id: null })))).toBe('TR130 has no cut yet, and the score is made from a cut. Make one from a selection on Shots.');
	});

	test('open Build mix: it goes there and asks; the voice is told to ask the question and wait', () => {
		const result = steer(call('open_build_mix'), onCut({ tab: 'cuts' }));
		expect(result).toMatchObject({ ok: true, action: [{ type: 'panel', panel: 'build_mix', open: true }], say: "Here's Build mix, on Cut, Sound. Want me to build it?" });
		expect(steeringCommentary([result])).toContain('ending with the question, and hand over their yes or no');
		expect(JSON.stringify(result)).not.toMatch(/build_mix_now|"type":"build"/);
	});

	test('open and close Details, each undone by the other', () => {
		expect(steer(call('open_details', { open: true }), state())).toEqual({
			ok: true, action: [{ type: 'panel', panel: 'details', open: true }], undo: { actions: [{ type: 'panel', panel: 'details', open: false }], what: 'opening Details' }, say: 'Details is open on the right, with what you can say on Shots.'
		});
		expect(steer(call('open_details', { open: true }), state({ panels: { details: true } }))).toMatchObject({ ok: true, action: [] });
		expect(steer(call('open_details', { open: false }), state({ panels: { details: true } }))).toMatchObject({ ok: true, action: [{ type: 'panel', panel: 'details', open: false }] });
	});
});
