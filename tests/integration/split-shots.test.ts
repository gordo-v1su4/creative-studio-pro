import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { saveVerifiedSplit } from '../../src/lib/server/split-shots';
import type { SplitterManifest } from '../../src/lib/domain/groups';
import { mediaCopy } from '../helpers/media-copy';

const hasFfmpeg = Bun.spawnSync(['ffmpeg', '-version']).exitCode === 0;
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map((cleanup) => cleanup())); });

/** A copy whose source take lives in the studio store, plus clips of 5, 3, 2 and 1 frames to split it into. */
async function splitCopy() {
	const t = await mediaCopy();
	const clips = await mkdtemp(join(tmpdir(), 'csp-split-clips-'));
	cleanups.push(t.cleanup, () => rm(clips, { recursive: true, force: true }));
	const encode = (name: string, frames: number) => {
		const path = join(clips, name);
		const made = Bun.spawnSync(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=24', '-frames:v', String(frames), '-c:v', 'libx264', path]);
		if (made.exitCode) throw new Error(made.stderr.toString());
		return path;
	};
	const sourceBytes = new Uint8Array(await readFile(encode('source.mp4', 5)));
	const clip = { first: encode('first.mp4', 3), second: encode('second.mp4', 2), short: encode('short.mp4', 1) };
	await t.moved('renders/source.mp4', sourceBytes);
	const source = (await t.media.local(t.projectId, 'renders/source.mp4'))!;
	const project = await t.project();
	const take = { asset_id: 'source', kind: 'video' as const, name: 'source.mp4', url: `/api/projects/${t.projectId}/files/renders/source.mp4`, mime_type: 'video/mp4', created_at: new Date().toISOString() };
	const added = await t.gateway.addBeat({ command: 'add_beat', project_id: t.projectId, expected_version: project.version, card_id: 'main', title: 'Source', take });
	if (!added.ok) throw new Error(added.error.message);
	const split = (second: 'second' | 'short') => {
		const manifest: SplitterManifest = { job_id: 'job', frame_rate: 24, frame_count: 5, segment_count: 2, segments: [
			{ index: 1, start_frame: 0, end_frame: 3, frame_count: 3, clip_path: 'first' },
			{ index: 2, start_frame: 3, end_frame: 5, frame_count: 2, clip_path: second }
		] };
		return saveVerifiedSplit({
			source, media: t.media, projectId: t.projectId, groupId: 'test-split',
			splitter: { split: async () => ({ manifest, download: async (path) => readFile(clip[path as keyof typeof clip]) }) }
		});
	};
	return { t, source, sourceBytes, added: added.data, split };
}

test.skipIf(!hasFfmpeg)('a short second clip keeps nothing: no stored clip, the project and source untouched', async () => {
	const { t, sourceBytes, added, split } = await splitCopy();
	const objectsBefore = t.objects.size;
	await expect(split('short')).rejects.toThrow('Split segment 2 decoded 1 frames; expected 2');
	expect(await t.store.readProject(t.projectId)).toEqual(added);
	expect(await t.media.bytes(t.projectId, 'renders/source.mp4')).toEqual(sourceBytes);
	expect(t.objects.size).toBe(objectsBefore);
	expect(await t.hasFilesFolder()).toBeFalse();
});

test.skipIf(!hasFfmpeg)('verified clips go to the studio store as shots/<group>/ and play at their addresses; no files/ folder (#124)', async () => {
	const { t, split } = await splitCopy();
	const { saved, paths } = await split('second');
	expect(paths).toEqual(saved.map((shot) => `shots/test-split/${shot.file_name}`));
	const stored = (await t.project()).stored_files ?? {};
	for (const shot of saved) {
		expect(shot.url).toBe(`/api/projects/${t.projectId}/files/shots/test-split/${shot.file_name}`);
		expect(stored[`shots/test-split/${shot.file_name}`]).toMatch(/^tests\/media-uploads\//);
		expect((await t.media.bytes(t.projectId, shot.url))?.length).toBeGreaterThan(0);
	}
	const current = await t.project();
	const outcome = await t.gateway.splitIntoShots(t.projectId, current.version, { group_id: 'test-split', name: 'Split', source: current.production.assets[0], shots: saved, ids: () => crypto.randomUUID() });
	expect(outcome.ok).toBeTrue();
	expect(await t.hasFilesFolder()).toBeFalse();
});
