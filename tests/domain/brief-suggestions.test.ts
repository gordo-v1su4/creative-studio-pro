import { describe, expect, test } from 'bun:test';
import { projectSchema } from '../../src/lib/domain/schemas';
import { SUGGESTION_PROMPT, isUnsure, suggestNext, suggestionQuestion } from '../../src/lib/domain/brief-suggestions';
import { fallbackQuestion } from '../../src/lib/server/stage-agent';

const card = (id: string, order: number, title: string, extra: Record<string, unknown> = {}) => ({
	card_id: id, order, title, beat: title, purpose: 'Story', duration_ms: 3000, image_prompt: 'still', video_prompt: 'move', ...extra
});
const take = (id: string, cardId: string) => ({ asset_id: id, card_id: cardId, kind: 'video', name: `${id}.mp4`, mime_type: 'video/mp4', url: `/files/${id}.mp4`, created_at: 'now' });

function project(cards: unknown[], assets: unknown[] = []) {
	return projectSchema.parse({ schema_version: 1, project_id: 'p', title: 'Party night', created_at: 'now', updated_at: 'now', version: 2,
		stage: { id: 'S1', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's', title: 'Party night', brief: '', creative_focus: 'full room', created_by: 'gordo' },
		catalog_snapshot: null, creative_room: null, voices: [],
		production: { status: 'empty', title: '', logline: '', premise: '', theme: '', cards, assets, updated_at: null } });
}

describe('Brief suggestions for "I don’t know"', () => {
	test('reads an answer that hands the choice back, and leaves a real answer alone', () => {
		for (const answer of ["I don't know", 'not sure', "what's next?", 'You pick', 'idk', 'No idea tbh']) expect(isUnsure(answer)).toBeTrue();
		for (const answer of ['The party scene', 'Make Mara meaner', "I don't know if Kai should win, but the party scene needs work and the roof run is too long"]) expect(isUnsure(answer)).toBeFalse();
	});

	test('names two or three concrete next things from the project, one line each', () => {
		const lines = suggestNext(project([
			card('c1', 0, 'Amber changes hands'),
			card('c2', 1, 'Mara corners Lucian', { fit: { target_min: 1, at: 'now', lint: { rounds: 0, fixed: 0, remaining: 0 }, characters: ['Mara', 'Lucian'] } }),
			card('c3', 2, 'The blackout')
		], [take('t1', 'c1'), take('t2', 'c1'), take('t3', 'c2')]), fallbackQuestion);
		expect(lines).toEqual([
			'“Amber changes hands” has 2 takes waiting for review. Pick one?',
			'“The blackout” has no take yet.',
			'“Mara corners Lucian” has no dialogue yet.'
		]);
		expect(suggestionQuestion(lines).split('\n')).toEqual([SUGGESTION_PROMPT, `A. ${lines[0]}`, `B. ${lines[1]}`, `C. ${lines[2]}`]);
	});

	test('falls back to the brief’s own open question only when the project has little to point at', () => {
		const lines = suggestNext(project([]), fallbackQuestion);
		expect(lines[0]).toBe('There is no brief yet. Write it together?');
		expect(lines[1]).toBe(fallbackQuestion('story_beats'));
		expect(lines).toHaveLength(2);
	});
});
