import { projectSchema, productionStateSchema, type Project } from '../../src/lib/domain/schemas';

/**
 * A small project with an Editor's copy (Editor 10 tests): A1 locked as v1 with three entries (DRP_0040, DRP_0050,
 * DRP_0060, two seconds each at 24 fps), and "A1 v001 · Editor", which dropped the middle entry. The copy has the drop
 * as a change marker at frame 48 (0:02) and a continuity note at frame 72 (0:03).
 */

const NOW = '2026-11-30T08:00:00.000Z';
const card = (id: string, order: number) => ({ card_id: id, group_id: 'g', order, title: `Shot ${id}`, beat: `Kai ${id}`, purpose: 'Story', duration_ms: 2000, image_prompt: 'x', video_prompt: 'x', status: 'draft' as const });
const video = (id: string, cardId: string) => ({ asset_id: id, card_id: cardId, kind: 'video' as const, name: `hf_${id}.mp4`, mime_type: 'video/mp4', url: `/files/${id}.mp4`, created_at: NOW, duration_s: 5 });
const entry = (id: string, cardId: string, assetId: string) => ({ entry_id: id, card_id: cardId, asset_id: assetId, in_s: 0, out_s: 2 });

export const E1 = entry('e1', 'a', 'a1');
export const E2 = entry('e2', 'b', 'b1');
export const E3 = entry('e3', 'c', 'c1');

export function editorProject(): Project {
	return projectSchema.parse({
		schema_version: 1, project_id: 'p1', title: 'Blood Rush trailer', created_at: NOW, updated_at: NOW, version: 7,
		stage: { id: 'S0', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's1', title: 'TR130', brief: '', creative_focus: 'full room', created_by: 'test', created_at: NOW },
		review_room: {
			project_id: 'room', folder_id: 'f', code: 'TR130', show_code: 'BLR',
			shots: { a: { code: 'BLR_TR130_DRP_0040', folder_id: 'f' }, b: { code: 'BLR_TR130_DRP_0050', folder_id: 'f' }, c: { code: 'BLR_TR130_DRP_0060', folder_id: 'f' } },
			scenes: { g: { code: 'DRP', folder_id: 'f' } }
		},
		production: productionStateSchema.parse({
			groups: [{ group_id: 'g', name: 'The sealed drop', created_at: NOW }],
			cards: [card('a', 0), card('b', 1), card('c', 2)],
			assets: [video('a1', 'a'), video('b1', 'b'), video('c1', 'c')],
			cuts: [
				{ cut_id: 'orig', name: 'A1', version: 1, locked: true, locked_at: NOW, versions: [{ version: 1, entries: [E1, E2, E3], locked_at: NOW }], entries: [E1, E2, E3], created_at: NOW, updated_at: NOW },
				{
					cut_id: 'copy', name: 'A1 v001 · Editor', version: 1, locked: false,
					copied_from: { cut_id: 'orig', version: 1, by: 'editor' },
					entries: [E1, E3],
					markers: [
						{ marker_id: 'm-drop', version: 1, frame: 48, fps: 24, kind: 'change', author: 'editor', note: 'Drop DRP_0050: it stalls the run', state: 'open', change: { from: { entries: [E2], after: ['e1'] }, to: { entries: [], after: ['e1'] } }, created_at: NOW, updated_at: NOW },
						{ marker_id: 'm-cup', version: 1, frame: 72, fps: 24, kind: 'continuity', author: 'editor', note: 'The cup jumps hands', state: 'open', created_at: NOW, updated_at: NOW },
						{ marker_id: 'm-op', version: 1, frame: 10, fps: 24, kind: 'note', author: 'operator', note: 'Tighten this open', state: 'open', created_at: NOW, updated_at: NOW }
					],
					edit_pass: { model: 'gemini-3.1-pro-preview', usd: 0.125, input_tokens: 40000, output_tokens: 3000, seconds: 80, at: NOW, summary: 'Tightened the drop: the middle beat stalls.', applied: 1, skipped: 0, notes: 1 },
					created_at: '2026-11-30T09:00:00.000Z', updated_at: NOW
				}
			]
		})
	});
}
