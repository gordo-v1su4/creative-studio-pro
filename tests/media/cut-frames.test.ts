import { afterAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { framePlan, grabCutFrames } from '../../src/lib/server/cut-frames';
import { slateAssetId } from '../../src/lib/domain/slate';
import { projectSchema, productionStateSchema, type Project } from '../../src/lib/domain/schemas';

const NOW = '2026-11-29T08:00:00.000Z';
const card = (id: string, order: number) => ({ card_id: id, group_id: 'g', order, title: `Shot ${id}`, beat: `Kai ${id}`, purpose: 'Story', duration_ms: 2500, image_prompt: 'x', video_prompt: 'x', status: 'draft' as const });
const root = await mkdtemp(join(tmpdir(), 'csp-cut-frames-'));
afterAll(() => rm(root, { recursive: true, force: true }));
// A short local clip: two seconds of test pattern.
const clip = join(root, 'clip.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24:duration=2', '-pix_fmt', 'yuv420p', clip]);

function project(): Project {
	return projectSchema.parse({
		schema_version: 1, project_id: 'p1', title: 'TR999', created_at: NOW, updated_at: NOW, version: 3,
		stage: { id: 'S0', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's1', title: 'TR999', brief: '', creative_focus: 'full room', created_by: 'test', created_at: NOW },
		review_room: { project_id: 'room', folder_id: 'f', code: 'TR999', show_code: 'ZZZ', shots: { a: { code: 'ZZZ_TR999_DRP_0040', folder_id: 'f' } } },
		production: productionStateSchema.parse({
			groups: [{ group_id: 'g', name: 'Drop', created_at: NOW }],
			cards: [card('a', 0), card('b', 1)],
			assets: [{ asset_id: 'a1', card_id: 'a', kind: 'video', name: 'clip.mp4', mime_type: 'video/mp4', url: '/files/clip.mp4', created_at: NOW }],
			cuts: [{
				cut_id: 'cut1', name: 'Rough', version: 1, locked: false, created_at: NOW, updated_at: NOW,
				entries: [
					{ entry_id: 'e1', card_id: 'a', asset_id: 'a1', in_s: 0.5, out_s: 1.5 },
					{ entry_id: 'e2', card_id: 'b', asset_id: slateAssetId('b'), in_s: 0, out_s: 1 }
				]
			}]
		})
	});
}

test('stills are spread evenly over the stretch, each at the source frame the cut shows', () => {
	const plan = framePlan(project(), { cut_id: 'cut1', from_s: 0, to_s: 2, count: 4 });
	if (!plan.ok) throw new Error(plan.message);
	expect(plan.samples.map((s) => [s.at_s, s.entry_index, Number(s.source_s.toFixed(3)), s.slate])).toEqual([
		[0.25, 0, 0.75, false], [0.75, 0, 1.25, false], [1.25, 1, 0.25, true], [1.75, 1, 0.75, true]
	]);
});

test('a stretch outside the cut, or too many frames, is refused', () => {
	expect(framePlan(project(), { cut_id: 'cut1', from_s: 5, to_s: 6, count: 2 })).toEqual({ ok: false, message: 'That stretch is not inside the cut' });
	expect(framePlan(project(), { cut_id: 'cut1', from_s: 0, to_s: 1, count: 99 }).ok).toBe(false);
	expect(framePlan(project(), { cut_id: 'gone', from_s: 0, to_s: 1, count: 1 }).ok).toBe(false);
});

test('grabs JPEG stills from a short local clip; the slate has none', async () => {
	const result = await grabCutFrames({ sourceFor: () => clip }, project(), { cut_id: 'cut1', from_s: 0, to_s: 2, count: 4 });
	if (!result.ok) throw new Error(result.message);
	expect(result.frames.map((frame) => frame.code)).toEqual(['ZZZ_TR999_DRP_0040', 'ZZZ_TR999_DRP_0040', expect.any(String), expect.any(String)]);
	for (const frame of result.frames.slice(0, 2)) {
		expect(frame.image?.mediaType).toBe('image/jpeg');
		expect([...frame.image!.data.slice(0, 2)]).toEqual([0xff, 0xd8]);
	}
	expect(result.frames.slice(2).map((frame) => frame.image)).toEqual([null, null]);
});

test('an unreadable take gives that still no image; the others still come back', async () => {
	let calls = 0;
	const grab = async (_source: string, seconds: number) => {
		calls += 1;
		if (seconds < 1) throw new Error('ffmpeg failed: moov atom not found');
		return new Uint8Array([0xff, 0xd8, 1]);
	};
	const result = await grabCutFrames({ sourceFor: () => clip, grab }, project(), { cut_id: 'cut1', from_s: 0, to_s: 2, count: 4 });
	if (!result.ok) throw new Error(result.message);
	expect(calls).toBe(2);
	expect(result.frames.map((frame) => frame.image ? 'seen' : null)).toEqual([null, 'seen', null, null]);
});

test('grabs run at most four at a time and come back in program order', async () => {
	let running = 0;
	let most = 0;
	const grab = async (_source: string, seconds: number) => {
		running += 1;
		most = Math.max(most, running);
		// Later stills answer first, so order can only come from the plan.
		await new Promise((resolve) => setTimeout(resolve, Math.round(20 - seconds * 10)));
		running -= 1;
		return new Uint8Array([Math.round(seconds * 100)]);
	};
	const result = await grabCutFrames({ sourceFor: () => clip, grab }, project(), { cut_id: 'cut1', from_s: 0, to_s: 1, count: 10 });
	if (!result.ok) throw new Error(result.message);
	expect(most).toBe(4);
	const order = result.frames.map((frame) => frame.image!.data[0]);
	expect(order).toEqual([...order].sort((a, b) => a - b));
	expect(result.frames.map((frame) => frame.at_s)).toEqual(result.frames.map((frame) => frame.at_s).sort((a, b) => a - b));
});
