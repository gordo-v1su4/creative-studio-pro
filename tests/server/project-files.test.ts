import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import versionMedia from '../fixtures/review-room/version-media.json';
import type { ProductionAsset } from '../../src/lib/domain/schemas';
import { createFileLocator, createVersionMediaCache, locateTake, serveProjectFile, type ProjectFileDeps } from '../../src/lib/server/project-files';
import type { StudioStore } from '../../src/lib/server/studio-store';
import { createDerivedMaker } from '../../src/lib/server/studio-derived';
import { CLIP, memoryStore } from '../helpers/studio-store-fake';

/**
 * The media route plays from the server (ADR 0016, #116): a stored take from Review Room, an unstored take from the
 * studio store, with no `files/` folder on disk. Review Room is faked from its captured reply
 * (tests/fixtures/review-room/version-media.json); the store is an in-memory fake.
 */

const root = await mkdtemp(join(tmpdir(), 'csp-project-files-'));
afterAll(() => rm(root, { recursive: true, force: true }));
const PROJECT = '01a2067a-6cdc-7d1f-b28c-19429297cb80';
const base = `/api/projects/${PROJECT}/files/`;
const STORED = 'board/90c827f3-DRP-up-the-service-stairs-split-1-of-TR110-opening-.mp4';
const UNSTORED = 'board/unstored take.mp4';
const KEY = 'tests/media-uploads/2026/12_01/f1596f1a159d0750af349d5af86a668734b40ddb67b7b388bbed31c416de44e1/original.mp4';
const BYTES = new Uint8Array(4096).map((_, index) => index % 251);
const take = (id: string, url: string, extra: Partial<ProductionAsset> = {}): ProductionAsset => ({
	asset_id: id, card_id: 'c1', kind: 'video', name: id, mime_type: 'video/mp4', url, created_at: '2026-11-01T00:00:00.000Z', ...extra
});
const assets = [
	take('stored', base + encodeURI(STORED), { review_room: { asset_id: versionMedia.assetId, version_id: versionMedia.versionId, version: 1, code: 'BLR_TR130_DRP_0010' } }),
	take('unstored', base + encodeURI(UNSTORED), { store_key: KEY }),
	take('old', base + 'board/only-on-disk.mp4')
];

function fakeStore(): StudioStore & { reads: Array<{ key: string; range: string | null }> } {
	const objects = new Map([[KEY, BYTES]]);
	const reads: Array<{ key: string; range: string | null }> = [];
	return {
		reads,
		async put() { throw new Error('this ticket never writes'); },
		async delete() { throw new Error('this ticket never deletes'); },
		async read(key, range = null) {
			reads.push({ key, range });
			const bytes = objects.get(key);
			if (!bytes) return null;
			const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
			if (!match) return new Response(bytes, { headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) } });
			const [start, end] = [Number(match[1]), Number(match[2])];
			return new Response(bytes.slice(start, end + 1), { status: 206, headers: { 'content-type': 'video/mp4', 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${bytes.length}` } });
		}
	};
}

function setup() {
	let mediaCalls = 0;
	const presigned: string[] = [];
	const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		presigned.push(url);
		// Review Room's bucket honours Range on the presigned link (captured: 206, bytes 1000-1999/1816232).
		const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '');
		if (url === versionMedia.poster.url) return new Response(new Uint8Array([0xff, 0xd8]), { headers: { 'content-type': 'image/jpeg' } });
		if (!range) return new Response(new Uint8Array(10), { headers: { 'content-type': 'video/mp4', 'content-length': '10' } });
		const [start, end] = [Number(range[1]), Number(range[2])];
		return new Response(new Uint8Array(end - start + 1), { status: 206, headers: { 'content-type': 'video/mp4', 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${versionMedia.original.sizeBytes}` } });
	}) as typeof globalThis.fetch;
	const store = fakeStore();
	const deps: ProjectFileDeps = {
		projectRoot: root,
		locate: async (_project, fileUrl) => locateTake(assets, fileUrl),
		media: createVersionMediaCache(async (id) => { mediaCalls++; expect(id).toBe(versionMedia.versionId); return versionMedia; }, () => versionMedia.original.expiresAt - 600_000),
		store, fetch, variants: null
	};
	return { deps, store, presigned, mediaCalls: () => mediaCalls };
}

/** One GET through the route's handler; SvelteKit's thrown error(…) comes back as its status, as the route would answer. */
const get = (deps: ProjectFileDeps, path: string, headers: Record<string, string> = {}, query = '') =>
	serveProjectFile(deps, { projectId: PROJECT, path, request: new Request(`http://app.test${base}${encodeURI(path)}${query}`, { headers }), url: new URL(`http://app.test${base}${encodeURI(path)}${query}`) })
		.catch((thrown: { status?: number }) => { if (typeof thrown?.status !== 'number') throw thrown; return new Response(null, { status: thrown.status }); });

describe('a stored take plays from Review Room', () => {
	test('a video element is sent to the presigned original', async () => {
		const { deps } = setup();
		const response = await get(deps, STORED, { 'sec-fetch-dest': 'video', range: 'bytes=0-' });
		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe(versionMedia.original.url);
		expect(response.headers.get('cache-control')).toContain('no-store');
	});
	test('a fetch (the GPU decoder) gets the bytes through the app, seeking by range, because that bucket sends no CORS', async () => {
		const { deps, presigned } = setup();
		const response = await get(deps, STORED, { 'sec-fetch-dest': 'empty', range: 'bytes=1000-1999' }, '?proxy=1');
		expect(response.status).toBe(206);
		expect(response.headers.get('content-range')).toBe('bytes 1000-1999/1816232');
		expect(response.headers.get('accept-ranges')).toBe('bytes');
		expect((await response.arrayBuffer()).byteLength).toBe(1000);
		expect(presigned).toEqual([versionMedia.original.url]);
	});
	test('the poster comes from the same reply', async () => {
		const { deps } = setup();
		const response = await get(deps, STORED, { 'sec-fetch-dest': 'image' }, '?poster=1');
		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe(versionMedia.poster.url);
	});
	test('links are asked for again only when close to expiring', async () => {
		const { deps, mediaCalls } = setup();
		await get(deps, STORED, { 'sec-fetch-dest': 'video' });
		await get(deps, STORED, { 'sec-fetch-dest': 'video' });
		expect(mediaCalls()).toBe(1);
		const now = versionMedia.original.expiresAt - 60_000; // a minute left: too close to hand out
		let calls = 0;
		const counting = createVersionMediaCache(async () => { calls++; return versionMedia; }, () => now);
		await counting.get('v'); await counting.get('v');
		expect(calls).toBe(2);
	});
});

describe('an unstored take streams from the studio store', () => {
	test('with byte ranges, for players and the GPU decoder alike', async () => {
		const { deps, store } = setup();
		for (const dest of ['video', 'empty']) {
			const response = await get(deps, UNSTORED, { 'sec-fetch-dest': dest, range: 'bytes=100-199' });
			expect(response.status).toBe(206);
			expect(response.headers.get('content-range')).toBe('bytes 100-199/4096');
			expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES.slice(100, 200));
		}
		expect(store.reads.map((read) => read.range)).toEqual(['bytes=100-199', 'bytes=100-199']);
	});
	test('a proxy request plays the original until a proxy sits beside it', async () => {
		const { deps, store } = setup();
		const response = await get(deps, UNSTORED, { range: 'bytes=0-9' }, '?proxy=1');
		expect(response.status).toBe(206);
		expect(store.reads.map((read) => read.key)).toEqual([KEY.replace('original.mp4', 'proxy.mp4'), KEY]);
	});
	test('no poster beside it yet is a 404, not a disk write', async () => {
		const { deps } = setup();
		expect((await get(deps, UNSTORED, {}, '?poster=1')).status).toBe(404);
	});
});

describe('posters, strips and playback copies are made once and kept in the studio store (#118)', () => {
	const RR_SHA = 'b9185fd360226e46cbb3d85605501ad17205354d01b3cc65d30175ea5b99b3f2';
	const FOLDER = KEY.replace('original.mp4', '');
	const STORED_FOLDER = `tests/media-derived/${RR_SHA}/`;
	function withMaker() {
		const memory = memoryStore({ [KEY]: CLIP });
		const fetch = (async (input: string | URL | Request) => {
			const url = String(input);
			if (url === versionMedia.original.url) return new Response(CLIP as BodyInit, { headers: { 'content-type': 'video/mp4' } });
			if (url === versionMedia.poster.url) return new Response(new Uint8Array([0xff, 0xd8]), { headers: { 'content-type': 'image/jpeg' } });
			throw new Error(`unexpected fetch ${url}`);
		}) as typeof globalThis.fetch;
		const deps: ProjectFileDeps = {
			projectRoot: root,
			locate: async (_project, fileUrl) => locateTake(assets, fileUrl),
			media: createVersionMediaCache(async () => versionMedia, () => versionMedia.original.expiresAt - 600_000),
			store: memory.store, fetch, variants: null, derived: createDerivedMaker(memory.store), testCopy: true
		};
		return { deps, ...memory };
	}
	const settle = async (memory: { puts: string[] }, count: number) => {
		for (let tries = 0; tries < 200 && memory.puts.length < count; tries++) await Bun.sleep(25);
	};

	test('an unstored take: the poster comes back alone, its strip and playback copy follow, and a second ask makes nothing', async () => {
		const memory = withMaker();
		const poster = await get(memory.deps, UNSTORED, { 'sec-fetch-dest': 'image' }, '?poster=1');
		expect(poster.status).toBe(200);
		expect(poster.headers.get('content-type')).toBe('image/jpeg');
		expect(memory.puts).toEqual([`${FOLDER}poster.jpg`]);
		await settle(memory, 3);
		expect(memory.puts.sort()).toEqual([`${FOLDER}poster.jpg`, `${FOLDER}proxy.mp4`, `${FOLDER}strip.jpg`]);
		for (const query of ['?poster=1', '?strip=1']) expect((await get(memory.deps, UNSTORED, {}, query)).status).toBe(200);
		const proxy = await get(memory.deps, UNSTORED, { range: 'bytes=0-99' }, '?proxy=1');
		expect(proxy.status).toBe(206);
		expect(proxy.headers.get('content-type')).toBe('video/mp4');
		expect(memory.reads.at(-1)).toEqual({ key: `${FOLDER}proxy.mp4`, range: 'bytes=0-99' });
		expect(memory.puts).toHaveLength(3);
	});

	test('an unstored take asked for its playback copy first plays the original while the copy is made', async () => {
		const memory = withMaker();
		const first = await get(memory.deps, UNSTORED, { range: 'bytes=0-9' }, '?proxy=1');
		expect(first.status).toBe(206);
		expect(memory.reads.at(-1)?.key).toBe(KEY);
		await settle(memory, 3);
		expect(memory.puts).toContain(`${FOLDER}proxy.mp4`);
		await get(memory.deps, UNSTORED, { range: 'bytes=0-9' }, '?proxy=1');
		expect(memory.reads.at(-1)?.key).toBe(`${FOLDER}proxy.mp4`);
	});

	test('a stored take keeps Review Room\'s poster and gets the strip and playback copy it lacks, under its sha256', async () => {
		const memory = withMaker();
		const poster = await get(memory.deps, STORED, { 'sec-fetch-dest': 'image' }, '?poster=1');
		expect(poster.headers.get('location')).toBe(versionMedia.poster.url);
		const strip = await get(memory.deps, STORED, { 'sec-fetch-dest': 'image' }, '?strip=1');
		expect(strip.status).toBe(200);
		expect(memory.puts.sort()).toEqual([`${STORED_FOLDER}proxy.mp4`, `${STORED_FOLDER}strip.jpg`]);
		expect((await get(memory.deps, STORED, {}, '?strip=1')).status).toBe(200);
		const proxy = await get(memory.deps, STORED, { 'sec-fetch-dest': 'video', range: 'bytes=0-' }, '?proxy=1');
		expect(proxy.status).toBe(206);
		expect(memory.puts).toHaveLength(2);
	});

	test('a trimmed clip\'s poster (t=) is made once from the playback copy and kept by its in-point', async () => {
		const memory = withMaker();
		await get(memory.deps, STORED, {}, '?strip=1');
		const first = await get(memory.deps, STORED, { 'sec-fetch-dest': 'image' }, '?poster=1&t=1.5');
		expect(first.status).toBe(200);
		expect(memory.puts.at(-1)).toBe(`${STORED_FOLDER}poster-1.5.jpg`);
		const count = memory.puts.length;
		expect((await get(memory.deps, STORED, { 'sec-fetch-dest': 'image' }, '?poster=1&t=1.5')).status).toBe(200);
		expect((await get(memory.deps, UNSTORED, {}, '?poster=1&t=1.5')).status).toBe(200);
		expect(memory.puts.slice(count)).toEqual([`${FOLDER}poster-1.5.jpg`]);
	});
});

describe('the local file is a fallback only', () => {
	test('a take with only a files/ path and no file is 404', async () => {
		const { deps } = setup();
		expect((await get(deps, 'board/only-on-disk.mp4')).status).toBe(404);
	});
	test('nothing was written to disk', async () => {
		expect(await readdir(root)).toEqual([]);
	});
});

describe('locating a take by its file address', () => {
	test('matches encoded and decoded addresses, ignoring a query', () => {
		expect(locateTake(assets, base + STORED)).toEqual({ review_room: versionMedia.versionId });
		expect(locateTake([{ ...assets[1], url: base + encodeURI(UNSTORED) + '?v=2' }], base + UNSTORED)).toEqual({ store_key: KEY });
		expect(locateTake(assets, base + 'board/only-on-disk.mp4')).toBeNull();
	});
});

describe('files moved off the computer (#119) are found through stored_files', () => {
	const project = {
		production: { assets: [take('linked', base + encodeURI(STORED), { review_room: { asset_id: versionMedia.assetId, version_id: versionMedia.versionId, version: 1, code: 'BLR_TR130_DRP_0010' } })] },
		stored_files: {
			'prep/made/Mara sheet.png': KEY.replace('.mp4', '.png'),
			'trailer/pool/same bytes as a version.mp4': `rr:${versionMedia.versionId}`,
			[STORED]: KEY
		}
	};
	const locate = createFileLocator(async () => project, async () => 1);
	test('a file that is not a take gets its store key, encoded address or not', async () => {
		expect(await locate(PROJECT, base + encodeURI('prep/made/Mara sheet.png'))).toEqual({ store_key: KEY.replace('.mp4', '.png') });
	});
	test('bytes Review Room already holds point at that version', async () => {
		expect(await locate(PROJECT, base + 'trailer/pool/same bytes as a version.mp4')).toEqual({ review_room: versionMedia.versionId });
	});
	test("a take's own link wins over the moved file's", async () => {
		expect(await locate(PROJECT, base + STORED)).toEqual({ review_room: versionMedia.versionId, fallback: { store_key: KEY } });
	});
	test('an unknown path is still unknown', async () => {
		expect(await locate(PROJECT, base + 'board/nowhere.mp4')).toBeNull();
	});
	test("a take's moved bytes stand in when Review Room refuses its version", async () => {
		const { deps } = setup();
		deps.locate = locate;
		deps.media = createVersionMediaCache(async () => { throw new Error('Automation scope denied'); });
		const response = await get(deps, STORED, { range: 'bytes=0-99' });
		expect(response.status).toBe(206);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES.slice(0, 100));
	});
	test('a moved file plays from the store with no files/ folder', async () => {
		const { deps } = setup();
		deps.locate = locate;
		const response = await get(deps, 'trailer/pool/same bytes as a version.mp4', { 'sec-fetch-dest': 'video' });
		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe(versionMedia.original.url);
	});
});
