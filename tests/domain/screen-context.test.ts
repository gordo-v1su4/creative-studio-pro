import { expect, test } from 'bun:test';
import { readScreenState, screenContext } from '../../src/lib/domain/screen-context';
import { slateAssetId } from '../../src/lib/domain/slate';
import { projectSchema, productionStateSchema, type Project } from '../../src/lib/domain/schemas';

const NOW = '2026-11-29T08:00:00.000Z';
const card = (id: string, order: number, extra: object = {}) => ({ card_id: id, group_id: 'g', order, title: `Shot ${id}`, beat: `Kai ${id}`, purpose: 'Story', duration_ms: 2500, image_prompt: 'x', video_prompt: 'x', status: 'draft' as const, ...extra });
const video = (id: string, cardId: string) => ({ asset_id: id, card_id: cardId, kind: 'video' as const, name: `${id}.mp4`, mime_type: 'video/mp4', url: `/files/${id}.mp4`, created_at: NOW });

function project(): Project {
	return projectSchema.parse({
		schema_version: 1, project_id: 'p1', title: 'TR999', created_at: NOW, updated_at: NOW, version: 3,
		stage: { id: 'S0', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's1', title: 'TR999', brief: '', creative_focus: 'full room', created_by: 'test', created_at: NOW },
		review_room: { project_id: 'room', folder_id: 'f', code: 'TR999', show_code: 'ZZZ', shots: { a: { code: 'ZZZ_TR999_DRP_0040', folder_id: 'f' }, b: { code: 'ZZZ_TR999_DRP_0050', folder_id: 'f' } } },
		production: productionStateSchema.parse({
			groups: [{ group_id: 'g', name: 'The sealed drop', created_at: NOW }],
			cards: [card('a', 0, { pick_take_id: 'a2' }), card('b', 1)],
			assets: [video('a1', 'a'), video('a2', 'a')],
			cuts: [{
				cut_id: 'cut1', name: 'Rough', version: 1, locked: false, created_at: NOW, updated_at: NOW,
				entries: [
					{ entry_id: 'e1', card_id: 'a', asset_id: 'a2', in_s: 1, out_s: 3 },
					{ entry_id: 'e2', card_id: 'b', asset_id: slateAssetId('b'), in_s: 0, out_s: 2.5 }
				]
			}]
		})
	});
}

test('Story stage with nothing selected says so', () => {
	expect(screenContext(project(), { stage: 'story' })).toBe([
		'# On screen now',
		'What the operator is looking at as they write this. "This shot", "this take", "here" and "this scene" mean these. Use the codes as written.',
		'- Stage: Story',
		'- Nothing is selected.'
	].join('\n'));
});

test('Prep stage names the stage only', () => {
	const block = screenContext(project(), { stage: 'prep', shot_id: null });
	expect(block).toContain('- Stage: Prep');
	expect(block).toContain('- Nothing is selected.');
});

test('Shots stage names the selected shot by its code, and the selected take', () => {
	const block = screenContext(project(), { stage: 'shots', shot_id: 'a', take_id: 'a1' });
	expect(block).toContain('- Stage: Shots');
	expect(block).toContain('- Selected shot: ZZZ_TR999_DRP_0040 "Shot a" (2 takes, has a pick)');
	expect(block).toContain('- Selected take: take 1 of 2 of ZZZ_TR999_DRP_0040 (video)');
	expect(block).not.toContain('Nothing is selected');
	expect(screenContext(project(), { stage: 'shots', take_id: 'a2' })).toContain('take 2 of 2 of ZZZ_TR999_DRP_0040 (video, the pick)');
});

test('a selected scene is named the way the screen names it', () => {
	expect(screenContext(project(), { stage: 'shots', scene_id: 'g' })).toContain('- Selected scene: The sealed drop');
});

test('Cut stage says where the playhead is and what is under it', () => {
	const block = screenContext(project(), { stage: 'cut', cut: { cut_id: 'cut1', time_s: 1.5 } });
	expect(block).toContain('- Stage: Cut');
	expect(block).toContain('- Cut: "Rough" v1 (2 shots, 0:04.5 long)');
	expect(block).toContain('- Playhead: 0:01.5, in shot 1 of 2: ZZZ_TR999_DRP_0040 "Shot a", 0:01.5 into it. Showing take 2 of 2 of ZZZ_TR999_DRP_0040 (video, the pick).');
	expect(screenContext(project(), { stage: 'cut', cut: { cut_id: 'cut1', time_s: 3 } })).toContain('in shot 2 of 2: ZZZ_TR999_DRP_0050 "Shot b", 0:01.0 into it. Showing a slate (this shot has no take yet).');
});

test('a playhead past the last shot is on a gap', () => {
	expect(screenContext(project(), { stage: 'cut', cut: { cut_id: 'cut1', time_s: 9 } })).toContain('- Playhead: 0:09.0, past the end of the cut: nothing is under it (a gap).');
});

test('ids that are gone, and no screen at all, add nothing', () => {
	expect(screenContext(project(), null)).toBe('');
	expect(screenContext(project(), { stage: null })).toBe('');
	const block = screenContext(project(), { stage: 'shots', shot_id: 'gone', take_id: 'gone' });
	expect(block).toContain('- Nothing is selected.');
	expect(screenContext(project(), { stage: 'cut', cut: { cut_id: 'gone', time_s: 1 } })).toContain('- Nothing is selected.');
});

test('a malformed screen is read as nothing on screen', () => {
	expect(readScreenState({ stage: 'nowhere' })).toBeNull();
	expect(readScreenState(undefined)).toBeNull();
	expect(readScreenState({ stage: 'cut', cut: { cut_id: 'cut1', time_s: 2 } })).toEqual({ stage: 'cut', cut: { cut_id: 'cut1', time_s: 2 } });
});
