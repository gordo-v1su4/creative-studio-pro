import { expect, test } from 'bun:test';
import { bandPush, pickByKey, pushedLine } from '../../src/lib/domain/band';
import { projectSchema, productionStateSchema, type Project } from '../../src/lib/domain/schemas';

const NOW = '2026-11-22T08:00:00.000Z';
const card = (id: string, order: number, extra: object = {}) => ({ card_id: id, group_id: 'g', order, title: `Shot ${id}`, beat: `Kai ${id}`, purpose: 'Story', duration_ms: 2500, image_prompt: 'x', video_prompt: 'x', status: 'draft' as const, ...extra });
function project(): Project {
	return projectSchema.parse({
		schema_version: 1, project_id: 'p1', title: 'TR999', created_at: NOW, updated_at: NOW, version: 3,
		stage: { id: 'S0', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's1', title: 'TR999', brief: '', creative_focus: 'full room', created_by: 'test', created_at: NOW },
		production: productionStateSchema.parse({
			groups: [{ group_id: 'g', name: 'TR999 08 · Red', created_at: NOW }],
			// a: a video pick; b: no take yet (plays as its text card); c: benched; d: a still pick.
			cards: [card('a', 0), card('b', 1), card('c', 2, { benched: true }), card('d', 3)],
			assets: [
				{ asset_id: 'a1', card_id: 'a', kind: 'video', name: 'a1.mp4', mime_type: 'video/mp4', url: '/files/a1.mp4', created_at: NOW },
				{ asset_id: 'd1', card_id: 'd', kind: 'image', name: 'd1.png', mime_type: 'image/png', url: '/files/d1.png', created_at: NOW }
			]
		})
	});
}

test('Push to cut sends the scene in order and names every shot it leaves out', () => {
	const p = project();
	const push = bandPush(p, p.production.cards, []);
	expect(push.items.map((item) => item.id)).toEqual(['a', 'b']);
	expect(push.left).toHaveLength(2);
	expect(pushedLine('Cut 3', push.left)).toBe(`Pushed as Cut 3 · left out ${push.left.join(', ')} (no video take)`);
	expect(pushedLine('Cut 3', [])).toBe('Pushed as Cut 3');
});

test('a scene where nothing plays pushes nothing, so the button is off', () => {
	const p = project();
	const [, , c, d] = p.production.cards;
	expect(bandPush(p, [c, d], []).items).toEqual([]);
	expect(bandPush(p, [], []).items).toEqual([]);
});

test('gathered shots are pushed as gathered, with nothing left out', () => {
	const p = project();
	const gathered = [{ id: 'a', title: 'Shot a', src: '/files/a1.mp4', assetId: 'a1' }];
	expect(bandPush(p, p.production.cards, gathered)).toEqual({ items: gathered, left: [] });
});

test('P makes the watched take the pick only when the Make pick button would', () => {
	const watched = { asset_id: 't2' };
	expect(pickByKey({ busy: false, pickId: 't1', watched })).toBe('t2');
	expect(pickByKey({ busy: true, pickId: 't1', watched })).toBeNull();
	expect(pickByKey({ busy: false, pickId: 't2', watched })).toBeNull();
	expect(pickByKey({ busy: false, pickId: 't1', watched: { asset_id: 't2', rejected: true } })).toBeNull();
	expect(pickByKey({ busy: false, pickId: 't1', watched: null })).toBeNull();
});
