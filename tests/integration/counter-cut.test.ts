import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { burnCounterCut, probeVideo } from '../../src/lib/server/counter-cut';
import { testMedia } from '../helpers/media-copy';

const hasFfmpeg = Bun.spawnSync(['ffmpeg', '-version']).exitCode === 0;

/** Pixels of one frame of a video, small and grey, to see whether something is drawn in a corner. */
function grey(file: string, at_s: number, w = 640, h = 360): Uint8Array {
	const run = Bun.spawnSync(['ffmpeg', '-v', 'error', '-ss', at_s.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
	if (run.exitCode) throw new Error(run.stderr.toString());
	return new Uint8Array(run.stdout);
}

/**
 * The Editor's low-res mp4 of a short cut (Editor 3): two takes, the second ramped to 2×, each baked small with its
 * counter burnt in, the cut's timecode over the whole, on the cut's frame grid.
 */
test.skipIf(!hasFfmpeg)('a short cut burns to a low-res mp4 with the frame counter on it', async () => {
	const root = await mkdtemp(join(tmpdir(), 'csp-counter-'));
	try {
		const store = new ProjectStore({ root });
		const gateway = new ProjectCommandGateway(store);
		const must = <T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): T => { if (!r.ok) throw new Error(r.error.message); return r.data; };
		let project = must(await gateway.createProject({ command: 'create_project', title: 'Counter', brief: '', creative_focus: 'full room', created_by: 'test' }));
		const files = join(root, project.project_id, 'files');
		await mkdir(files, { recursive: true });
		// A flat grey take, so anything drawn on it shows.
		const encode = Bun.spawnSync(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x808080:s=1280x720:r=24:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(files, 'take.mp4')]);
		if (encode.exitCode) throw new Error(encode.stderr.toString());
		const prefix = `/api/projects/${project.project_id}/files/`;
		const take = (id: string) => ({ asset_id: id, kind: 'video' as const, name: 'take.mp4', url: `${prefix}take.mp4`, mime_type: 'video/mp4', created_at: new Date().toISOString(), duration_s: 6 });
		project = must(await gateway.addBeat({ command: 'add_beat', project_id: project.project_id, expected_version: project.version, card_id: 'one', title: 'One', take: take('a') }));
		project = must(await gateway.addBeat({ command: 'add_beat', project_id: project.project_id, expected_version: project.version, card_id: 'two', title: 'Two', take: take('b') }));
		const entries = [
			{ card_id: 'one', asset_id: 'a', in_s: 0.5, out_s: 2 },
			{ card_id: 'two', asset_id: 'b', in_s: 1, out_s: 3, speed: [{ x: 0, rate: 2 }, { x: 1, rate: 2 }] }
		];
		project = must(await gateway.pushCut({ command: 'push_cut', project_id: project.project_id, expected_version: project.version, name: 'Short cut', entries }));
		const cut = project.production.cuts!.at(-1)!;
		project = must(await gateway.lockCut({ command: 'lock_cut', project_id: project.project_id, expected_version: project.version, cut_id: cut.cut_id }));

		const output = join(root, 'editor', 'short-v1-counter.mp4');
		const burnt = await burnCounterCut(testMedia(root), project, { cut_id: cut.cut_id, version: 1, output });
		if (!burnt.ok) throw new Error(burnt.message);
		// 1.5 s at 1×, then 2 s of take at 2× (1 s): 2.5 s of program, 60 frames at 24 fps.
		expect(burnt.fps).toBe(24);
		expect(burnt.frames).toBe(60);
		expect(burnt.entries.map((e) => e.fps)).toEqual([24, 24]);

		const probe = Bun.spawnSync(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'csv=p=0', output]);
		expect(probe.stdout.toString().trim()).toBe('640,360,60');
		expect((await probeVideo(output)).fps).toBe(24);

		// The counter sits top left and the timecode top right, drawn over the flat grey; the middle stays grey.
		for (const at of [0.2, 1.8]) {
			const pixels = grey(output, at);
			const corner = (x0: number, x1: number) => { let dark = 0; for (let y = 8; y < 34; y++) for (let x = x0; x < x1; x++) if (pixels[y * 640 + x] < 60) dark++; return dark; };
			expect(corner(8, 140)).toBeGreaterThan(200);
			expect(corner(560, 632)).toBeGreaterThan(200);
			expect(Math.abs(pixels[180 * 640 + 320] - 128)).toBeLessThan(12);
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}, 120_000);
