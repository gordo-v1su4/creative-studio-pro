import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STRIP_FRAMES, STRIP_TILE_WIDTH } from '../../src/lib/media/strips';
import { createDerivedMaker, derivedFolderOf, storedDerivedFolder, storedTakeSha, isVideoKey } from '../../src/lib/server/studio-derived';
import { CLIP, memoryStore } from '../helpers/studio-store-fake';

/**
 * Posters, strips and playback copies are made once and kept in the studio store (ADR 0016, #118). Real ffmpeg
 * on a generated clip; the store is an in-memory fake that counts every write.
 */

const SHA = 'f1596f1a159d0750af349d5af86a668734b40ddb67b7b388bbed31c416de44e1';
const KEY = `tests/media-uploads/2026/12_01/${SHA}/original.mp4`;
const FOLDER = `tests/media-uploads/2026/12_01/${SHA}/`;

const probe = (bytes: Uint8Array, entries: string) => {
	const path = join(tmpdir(), `csp-probe-${crypto.randomUUID()}`);
	return Bun.write(path, bytes).then(() => {
		try { return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', entries, '-of', 'json', path]).toString()); }
		finally { void rm(path, { force: true }); }
	});
};

describe('a file arriving gets its poster, strip and playback copy once', () => {
	test('all three land beside the original in the store', async () => {
		const { store, objects, puts } = memoryStore({ [KEY]: CLIP });
		const maker = createDerivedMaker(store);
		const made = await maker.derive(FOLDER, async () => CLIP);
		expect(puts.sort()).toEqual([`${FOLDER}poster.jpg`, `${FOLDER}proxy.mp4`, `${FOLDER}strip.jpg`]);
		expect(made['poster.jpg']).toEqual(objects.get(`${FOLDER}poster.jpg`)!);
		const strip = (await probe(objects.get(`${FOLDER}strip.jpg`)!, 'stream=width,height')).streams[0];
		expect(strip).toEqual({ width: STRIP_FRAMES * STRIP_TILE_WIDTH, height: 90 });
		const proxy = (await probe(objects.get(`${FOLDER}proxy.mp4`)!, 'stream=codec_type,height')).streams;
		expect(proxy.map((stream: { codec_type: string }) => stream.codec_type).sort()).toEqual(['audio', 'video']);
		expect(proxy.find((stream: { codec_type: string }) => stream.codec_type === 'video').height).toBe(480);
	});

	test('asking again, or twice at once, makes nothing new', async () => {
		const { store, puts } = memoryStore({ [KEY]: CLIP });
		const maker = createDerivedMaker(store);
		let sourced = 0;
		const source = async () => { sourced++; return CLIP; };
		await Promise.all([maker.derive(FOLDER, source), maker.derive(FOLDER, source)]);
		expect(puts).toHaveLength(3);
		expect(await maker.derive(FOLDER, source)).toEqual({});
		expect(puts).toHaveLength(3);
		expect(sourced).toBe(1);
	});

	test('a stored take gets only what Review Room lacks: strip and playback copy', async () => {
		const { store, puts } = memoryStore();
		const maker = createDerivedMaker(store);
		const folder = storedDerivedFolder(SHA, true);
		expect(folder).toBe(`tests/media-derived/${SHA}/`);
		await maker.derive(folder, async () => CLIP, ['strip.jpg', 'proxy.mp4']);
		expect(puts.sort()).toEqual([`${folder}proxy.mp4`, `${folder}strip.jpg`]);
	});

	test('a missing strip is made from the playback copy already in the store, not the original', async () => {
		const { store, objects, puts } = memoryStore({ [KEY]: CLIP });
		const maker = createDerivedMaker(store);
		await maker.derive(FOLDER, async () => CLIP);
		objects.delete(`${FOLDER}strip.jpg`);
		puts.length = 0;
		const made = await maker.derive(FOLDER, async () => { throw new Error('the original is not needed'); });
		expect(Object.keys(made)).toEqual(['strip.jpg']);
		expect(puts).toEqual([`${FOLDER}strip.jpg`]);
	});

	test('a poster at a trimmed in-point is made once and kept under its own name', async () => {
		const { store, puts } = memoryStore({ [KEY]: CLIP });
		const maker = createDerivedMaker(store);
		const first = await maker.posterAt(FOLDER, 1.25, async () => CLIP);
		expect(puts).toEqual([`${FOLDER}poster-1.25.jpg`]);
		const again = await maker.posterAt(FOLDER, 1.25, async () => { throw new Error('not made twice'); });
		expect(again).toEqual(first);
		expect(puts).toHaveLength(1);
	});
});

describe('keys', () => {
	test('the folder beside an original, the sha256 in a Review Room link, video keys only', () => {
		expect(derivedFolderOf(KEY)).toBe(FOLDER);
		expect(storedTakeSha('https://s3.v1su4.dev/review-room-svelte/assets/a/videos/b9185fd360226e46cbb3d85605501ad17205354d01b3cc65d30175ea5b99b3f2/original.mp4?X-Amz-Signature=x')).toBe('b9185fd360226e46cbb3d85605501ad17205354d01b3cc65d30175ea5b99b3f2');
		expect(storedTakeSha('https://example.test/no-hash/original.mp4')).toBeNull();
		expect(isVideoKey(KEY)).toBe(true);
		expect(isVideoKey(KEY.replace('.mp4', '.png'))).toBe(false);
	});
});
