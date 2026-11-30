import { describe, expect, test } from 'bun:test';
import { projectSchema } from '../../src/lib/domain/schemas';
import { hasStory } from '../../src/lib/domain/has-story';

const bare = () => projectSchema.parse({ schema_version: 1, project_id: 'p', title: 'Bare', created_at: 'now', updated_at: 'now', version: 1,
	stage: { id: 'S0', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's', title: 'Bare', brief: '', creative_focus: 'full room', created_by: 'gordo' },
	catalog_snapshot: null, creative_room: null, voices: [] });
const card = { card_id: 'c1', order: 0, title: 'The knock', beat: 'Knock', purpose: 'Story', duration_ms: 3000, image_prompt: 'still', video_prompt: 'move' };

describe('hasStory: the Brief tab hides once a project has its story', () => {
	test('a bare project has none, so the Brief stays', () => {
		expect(hasStory(bare())).toBeFalse();
	});

	test('a connected series, shots on the board, a story plan with scenes or beats, or an approved level each count', () => {
		const project = bare();
		const series = { series_id: 's', episode_page_id: 'e', episode_number: 1, episode_title: 'Pilot', summary: '', twist: '', cliffhanger: '', imported_at: 'now', scenes: [] };
		expect(hasStory({ ...project, series })).toBeTrue();
		expect(hasStory({ ...project, production: { ...project.production, cards: [projectSchema.shape.production.parse({ ...project.production, cards: [card] }).cards[0]] } })).toBeTrue();
		const plan = (moments: unknown[], scenes: unknown[] = []) => projectSchema.shape.production.parse({ ...project.production, story_plan: { title: 'Plan', sections: [{ id: 'a1', title: 'Act 1', summary: '', scenes, moments }] } });
		expect(hasStory({ ...project, production: plan([]) })).toBeFalse();
		expect(hasStory({ ...project, production: plan([], [{ id: 'sc1', title: 'The party' }]) })).toBeTrue();
		expect(hasStory({ ...project, production: plan([{ id: 'm1', title: 'Mara arrives', beat: 'She walks in', duration_s: 3 }]) })).toBeTrue();
		expect(hasStory({ ...project, production: { ...project.production, story_levels: { approved: { brief: 'now' } } } })).toBeTrue();
		expect(hasStory({ ...project, production: { ...project.production, story_levels: { approved: {} } } })).toBeFalse();
	});
});
