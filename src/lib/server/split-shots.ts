import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shotsOf } from '$lib/domain/groups';
import { probeDecodedVideo } from './media-probe';
import type { ProjectMedia } from './project-media';
import type { Splitter } from './splitter';

/**
 * Stage all clips in the system temp folder until every range and clip passes, then put each one in the studio
 * store as `shots/<group>/<file>` (#124): nothing lands under the project's `files/`. `paths` lets a caller forget
 * the clips again when the shots are not kept.
 */
export async function saveVerifiedSplit(input: {
	source: string;
	splitter: Pick<Splitter, 'split'>;
	media: ProjectMedia;
	projectId: string;
	groupId: string;
}) {
	const source = await probeDecodedVideo(input.source);
	const result = await input.splitter.split(input.source);
	const shots = shotsOf(result.manifest, source);
	const stage = await mkdtemp(join(tmpdir(), 'csp-split-'));
	const verified = [];
	const segments = [];
	let outputFrames = 0;
	try {
		for (const shot of shots) {
			const file = join(stage, shot.file_name);
			await writeFile(file, await result.download(shot.clip_path));
			const clip = await probeDecodedVideo(file).catch(() => {
				throw new Error(`Split segment ${shot.index} is unreadable or corrupt`);
			});
			if (clip.frames !== shot.frame_count) {
				throw new Error(`Split segment ${shot.index} decoded ${clip.frames} frames; expected ${shot.frame_count}`);
			}
			outputFrames += clip.frames;
			segments.push({ index: shot.index, start_frame: shot.start_frame, end_frame: shot.end_frame, frame_count: clip.frames });
			verified.push({ shot, file, width: clip.width, height: clip.height });
		}
		const saved = [];
		const paths: string[] = [];
		try {
			for (const { shot, file, width, height } of verified) {
				const path = `shots/${input.groupId}/${shot.file_name}`;
				const put = await input.media.put(input.projectId, path, new Uint8Array(await readFile(file)), 'video/mp4');
				paths.push(path);
				saved.push({ ...shot, url: put.url, width, height });
			}
		} catch (error) {
			await Promise.all(paths.map((path) => input.media.remove(input.projectId, path).catch(() => undefined)));
			throw error;
		}
		return { saved, paths, coverage: { source_fps: source.fps, source_frames: source.frames, output_frames: outputFrames, segments } };
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}
